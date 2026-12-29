import {
  NODE_URLS,
  T3nClient,
  createEthAuthInput,
  discoverWhoami,
  eth_get_address,
  invoke,
  loadWasmComponent,
  metamask_sign,
  resolveTrustAnchor,
  type InvokeOptions,
} from "@terminal3/t3n-sdk";
import { assertDelegable, buildRiwaqGrants } from "./governance.js";

/**
 * Terminal 3 integration for Riwaq.
 *
 * Live mode needs credentials the owner claims personally (no approval
 * wait): a developer key + test credits from the Terminal 3 claim page,
 * then an organisation, an org-owned agent (Riwaq) funded with credits,
 * and the owner's member-delegation grant. See README "Go live".
 * Keys are read from the environment only and never logged or committed.
 *
 * Simulation mode is clearly labeled and makes no network calls: it
 * mirrors the documented semantics (agent DID, owner-signed scoped grant,
 * yes/no check billed to the agent, 403 for anything not delegated) so
 * the governance flow can be tested end to end without credentials.
 */

/**
 * The vault contract's `check` input schema — the single source of truth
 * shared by the live client and go-live provisioning. This is the shape
 * proven against the deployed contract on 2026-12-21, which answered
 * `{kyc_verified: true, min_age: true}` for exactly this input.
 */
export interface CheckRules {
  kyc_verified?: boolean;
  min_age?: number;
}

export function buildCheckInput(rules: CheckRules): { rules: CheckRules } {
  const clean: CheckRules = {};
  if (rules.kyc_verified !== undefined) {
    if (typeof rules.kyc_verified !== "boolean") {
      throw new Error("check rule kyc_verified must be a boolean");
    }
    clean.kyc_verified = rules.kyc_verified;
  }
  if (rules.min_age !== undefined) {
    if (!Number.isInteger(rules.min_age) || rules.min_age < 0 || rules.min_age > 150) {
      throw new Error("check rule min_age must be an integer between 0 and 150");
    }
    clean.min_age = rules.min_age;
  }
  if (Object.keys(clean).length === 0) {
    throw new Error("check needs at least one rule (kyc_verified and/or min_age)");
  }
  return { rules: clean };
}

export interface CheckResult {
  /** True only when every requested rule passed. */
  answer: boolean;
  /** Per-rule yes/no answers. Never raw private data. */
  answers: Record<string, boolean>;
  billedTo: "agent";
  mode: "live" | "simulation";
}

export interface RiwaqTerminal3 {
  readonly mode: "live" | "simulation";
  ownerDid(): Promise<string>;
  agentDid(): Promise<string>;
  /** Owner signs the scoped, read-only, time-boxed grant for Riwaq. */
  grantRiwaqCheck(): Promise<void>;
  /** Riwaq asks the vault yes/no rule checks. Never returns raw data. */
  check(rules: CheckRules): Promise<CheckResult>;
  /** Anything not delegated is refused before it can run. */
  attempt(fn: string): Promise<never>;
}

/* ------------------------------- live mode ------------------------------ */

export interface LiveConfig {
  /** Owner developer key (secp256k1 hex) from the claim page. */
  ownerKey: string;
  /** Org-owned agent API key, shown once when the agent was minted. */
  agentApiKey: string;
  contractId: string;
  env?: "testnet" | "production";
  baseUrl?: string;
}

export function liveConfigFromEnv(env = process.env): LiveConfig | null {
  const { T3N_API_KEY, AGENT_API_KEY, RIWAQ_CONTRACT_ID } = env;
  if (!T3N_API_KEY || !AGENT_API_KEY || !RIWAQ_CONTRACT_ID) {
    return null;
  }
  return {
    ownerKey: T3N_API_KEY,
    agentApiKey: AGENT_API_KEY,
    contractId: RIWAQ_CONTRACT_ID,
    env: env.T3N_ENV === "production" ? "production" : "testnet",
    baseUrl: env.T3N_BASE_URL,
  };
}

/** Injectable seams so the live request shape is unit-testable offline. */
export interface LiveDeps {
  invokeFn?: (opts: InvokeOptions) => Promise<unknown>;
  ownerDid?: string;
}

export class LiveRiwaqTerminal3 implements RiwaqTerminal3 {
  readonly mode = "live" as const;
  private ownerClient: T3nClient | null = null;
  private ownerDidValue: string | null;
  private agentDidValue: string | null = null;
  private invokeFn: (opts: InvokeOptions) => Promise<unknown>;

  constructor(private cfg: LiveConfig, deps: LiveDeps = {}) {
    this.invokeFn = deps.invokeFn ?? invoke;
    this.ownerDidValue = deps.ownerDid ?? null;
  }

  private baseUrl(): string {
    return this.cfg.baseUrl ?? NODE_URLS[this.cfg.env ?? "testnet"];
  }

  private async owner(): Promise<T3nClient> {
    if (this.ownerClient) return this.ownerClient;
    const env = this.cfg.env ?? "testnet";
    const address = eth_get_address(this.cfg.ownerKey);
    const client = new T3nClient({
      baseUrl: this.baseUrl(),
      wasmComponent: await loadWasmComponent(),
      trustAnchor: await resolveTrustAnchor(env),
      handlers: { EthSign: metamask_sign(address, undefined, this.cfg.ownerKey) },
    });
    await client.handshake();
    const did = await client.authenticate(createEthAuthInput(address));
    this.ownerDidValue = did.value;
    this.ownerClient = client;
    return client;
  }

  async ownerDid(): Promise<string> {
    if (!this.ownerDidValue) await this.owner();
    return this.ownerDidValue!;
  }

  async agentDid(): Promise<string> {
    if (!this.agentDidValue) {
      const who = await discoverWhoami({
        apiKey: this.cfg.agentApiKey,
        baseUrl: this.baseUrl(),
      });
      this.agentDidValue = who.did;
    }
    return this.agentDidValue;
  }

  async grantRiwaqCheck(): Promise<void> {
    const owner = await this.owner();
    const grants = buildRiwaqGrants({
      agentDid: await this.agentDid(),
      contractId: this.cfg.contractId,
    });
    await owner.updateMemberDelegation(grants);
  }

  async check(rules: CheckRules): Promise<CheckResult> {
    assertDelegable("check");
    const result = await this.invokeFn({
      apiKey: this.cfg.agentApiKey,
      baseUrl: this.baseUrl(),
      request: {
        contract_id: this.cfg.contractId,
        contract_version: process.env.RIWAQ_CONTRACT_VERSION ?? "0.1.0",
        function_name: "check",
        pii_did: await this.ownerDid(),
        input: buildCheckInput(rules),
      },
    });
    const answers: Record<string, boolean> = {};
    if (result && typeof result === "object") {
      for (const [k, v] of Object.entries(result as Record<string, unknown>)) {
        if (typeof v === "boolean") answers[k] = v;
      }
    }
    return {
      answer: Object.keys(answers).length > 0 && Object.values(answers).every(Boolean),
      answers,
      billedTo: "agent",
      mode: "live",
    };
  }

  async attempt(fn: string): Promise<never> {
    assertDelegable(fn);
    throw new Error(`"${fn}" is delegable; use check() instead of attempt().`);
  }
}

/* ---------------------------- simulation mode --------------------------- */

/**
 * SIMULATION — no network, no credentials, no real DIDs or credits.
 * Mirrors the documented Terminal 3 semantics so governance is testable.
 */
/** Fictional vault facts the simulation evaluates rules against. */
export interface SimulatedVault {
  kyc_verified?: boolean;
  age?: number;
}

export class SimulatedRiwaqTerminal3 implements RiwaqTerminal3 {
  readonly mode = "simulation" as const;
  private granted = false;
  private agentCredits = 5;

  constructor(private vault: SimulatedVault = {}) {}

  async ownerDid(): Promise<string> {
    return "did:t3n:simulation-owner";
  }

  async agentDid(): Promise<string> {
    return "did:t3n:simulation-riwaq";
  }

  async grantRiwaqCheck(): Promise<void> {
    // Owner signs buildRiwaqGrants(...) in live mode; here we record that
    // the scoped grant exists. Authentication alone grants nothing.
    buildRiwaqGrants({ agentDid: await this.agentDid() });
    this.granted = true;
  }

  async check(rules: CheckRules): Promise<CheckResult> {
    assertDelegable("check");
    const { rules: clean } = buildCheckInput(rules);
    if (!this.granted) {
      throw Object.assign(
        new Error("Forbidden (function_not_delegated): check not granted"),
        { status: 403 },
      );
    }
    if (this.agentCredits <= 0) {
      throw Object.assign(new Error("Forbidden: agent out of credit"), {
        status: 403,
      });
    }
    this.agentCredits -= 1; // the agent pays for its own calls
    const answers: Record<string, boolean> = {};
    if (clean.kyc_verified !== undefined) {
      answers.kyc_verified = (this.vault.kyc_verified ?? false) === clean.kyc_verified;
    }
    if (clean.min_age !== undefined) {
      answers.min_age = (this.vault.age ?? 0) >= clean.min_age;
    }
    return {
      answer: Object.values(answers).every(Boolean),
      answers,
      billedTo: "agent",
      mode: "simulation",
    };
  }

  async attempt(fn: string): Promise<never> {
    assertDelegable(fn); // throws for store/spend/submit/publish/contact
    throw Object.assign(
      new Error(`Forbidden (function_not_delegated): ${fn}`),
      { status: 403 },
    );
  }

  creditsLeft(): number {
    return this.agentCredits;
  }
}

export function createRiwaqTerminal3(
  vault: SimulatedVault = {},
): RiwaqTerminal3 {
  const cfg = liveConfigFromEnv();
  return cfg ? new LiveRiwaqTerminal3(cfg) : new SimulatedRiwaqTerminal3(vault);
}
