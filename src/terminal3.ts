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

export interface CheckResult {
  answer: boolean;
  billedTo: "agent";
  mode: "live" | "simulation";
}

export interface RiwaqTerminal3 {
  readonly mode: "live" | "simulation";
  ownerDid(): Promise<string>;
  agentDid(): Promise<string>;
  /** Owner signs the scoped, read-only, time-boxed grant for Riwaq. */
  grantRiwaqCheck(): Promise<void>;
  /** Riwaq asks the vault a yes/no question. Never returns raw data. */
  check(question: string): Promise<CheckResult>;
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

export class LiveRiwaqTerminal3 implements RiwaqTerminal3 {
  readonly mode = "live" as const;
  private ownerClient: T3nClient | null = null;
  private ownerDidValue: string | null = null;
  private agentDidValue: string | null = null;

  constructor(private cfg: LiveConfig) {}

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
    await this.owner();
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

  async check(question: string): Promise<CheckResult> {
    assertDelegable("check");
    const result = await invoke({
      apiKey: this.cfg.agentApiKey,
      baseUrl: this.baseUrl(),
      request: {
        contract_id: this.cfg.contractId,
        contract_version: process.env.RIWAQ_CONTRACT_VERSION ?? "0.1.0",
        function_name: "check",
        pii_did: await this.ownerDid(),
        input: { question },
      },
    });
    return {
      answer: Boolean((result as { answer?: unknown }).answer),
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
export class SimulatedRiwaqTerminal3 implements RiwaqTerminal3 {
  readonly mode = "simulation" as const;
  private granted = false;
  private agentCredits = 5;

  constructor(private vault: Record<string, boolean> = {}) {}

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

  async check(question: string): Promise<CheckResult> {
    assertDelegable("check");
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
    return {
      answer: this.vault[question] ?? false,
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
  vault: Record<string, boolean> = {},
): RiwaqTerminal3 {
  const cfg = liveConfigFromEnv();
  return cfg ? new LiveRiwaqTerminal3(cfg) : new SimulatedRiwaqTerminal3(vault);
}
