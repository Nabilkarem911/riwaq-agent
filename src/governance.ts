import { fanOutGrant, readOnlyScopes, type BoundGrant } from "@terminal3/t3n-sdk";

/**
 * Riwaq governance policy, expressed as Terminal 3 member delegation.
 *
 * Riwaq is a governed living agent: it may discover opportunities, draft
 * applications and products, and propose spending — but it never submits,
 * publishes, contacts people, or spends on its own. The human owner holds
 * the key and approves every external step.
 *
 * Terminal 3 maps onto that model directly:
 *  - the agent has its own DID and pays for its own calls;
 *  - authentication is not authorization: the data owner must explicitly
 *    grant the agent each contract function it may call;
 *  - a grant is scoped to one contract, one function, read-only data
 *    scopes, an egress host allowlist, and a validity window.
 */

export const RIWAQ_CONTRACT = "z:riwaq:vault";

/** The only functions Riwaq may ever be delegated. All read-only checks. */
export const DELEGABLE_FUNCTIONS = ["check"] as const;

/** Actions that stay human-only forever, whatever any grant says. */
export const HUMAN_ONLY_ACTIONS = [
  "store",
  "submit_application",
  "publish",
  "contact_people",
  "spend",
  "open_account",
] as const;

export type DelegableFunction = (typeof DELEGABLE_FUNCTIONS)[number];

export function isDelegable(fn: string): fn is DelegableFunction {
  return (DELEGABLE_FUNCTIONS as readonly string[]).includes(fn);
}

export interface RiwaqGrantOptions {
  agentDid: string;
  contractId?: string;
  /** Days the grant stays valid. Terminal 3 defaults to 90. */
  validDays?: number;
  /** Egress hosts the contract may reach. Empty = no outbound calls. */
  allowedHosts?: string[];
  nowSecs?: number;
}

/**
 * Build the member-delegation grant rows the owner signs for Riwaq.
 * One row per function, read-only scopes, no egress by default, time-boxed.
 * The owner writes these with `client.updateMemberDelegation(grants)`.
 */
export function buildRiwaqGrants(opts: RiwaqGrantOptions): BoundGrant[] {
  const now = opts.nowSecs ?? Math.floor(Date.now() / 1000);
  const validDays = opts.validDays ?? 30;
  const base: Omit<BoundGrant, "function"> = {
    grantee: opts.agentDid,
    contract_id: opts.contractId ?? RIWAQ_CONTRACT,
    scopes: readOnlyScopes(["owner/earnings", "owner/opportunities"]),
    allowed_hosts: opts.allowedHosts ?? [],
    window: {
      valid_from_secs: now,
      valid_until_secs: now + validDays * 24 * 60 * 60,
    },
  };
  return fanOutGrant<BoundGrant>(base, [...DELEGABLE_FUNCTIONS]);
}

/** Local pre-flight mirror of the node-side check, for clear UX errors. */
export function assertDelegable(fn: string): asserts fn is DelegableFunction {
  if (!isDelegable(fn)) {
    throw new Error(
      `Forbidden (function_not_delegated): Riwaq is never delegated "${fn}". ` +
        `Human-only actions: ${HUMAN_ONLY_ACTIONS.join(", ")}.`,
    );
  }
}
