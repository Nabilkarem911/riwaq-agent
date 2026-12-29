import { createRiwaqTerminal3 } from "./terminal3.js";

/**
 * Governance demo. Without owner credentials it runs in clearly labeled
 * simulation mode (no network). With T3N_API_KEY, AGENT_API_KEY and
 * RIWAQ_CONTRACT_ID set, the same flow runs live on Terminal 3 testnet.
 */
// Fictional simulation vault facts; live mode ignores these.
const t3 = createRiwaqTerminal3({ kyc_verified: true, age: 36 });

console.log(`mode: ${t3.mode}${t3.mode === "simulation" ? " (SIMULATION — no network, no credentials)" : ""}`);
console.log(`owner DID: ${await t3.ownerDid()}`);
console.log(`Riwaq DID: ${await t3.agentDid()}`);

try {
  await t3.check({ kyc_verified: true, min_age: 18 });
  console.log("check before grant: unexpectedly allowed");
} catch (e) {
  console.log(`check before grant: refused (${(e as Error).message})`);
}

await t3.grantRiwaqCheck();
console.log("owner granted Riwaq exactly one function: check (read-only, time-boxed, no egress)");

const result = await t3.check({ kyc_verified: true, min_age: 18 });
console.log(`Riwaq check -> answers=${JSON.stringify(result.answers)}, billed to ${result.billedTo}`);

for (const fn of ["store", "spend", "submit_application", "publish", "contact_people"]) {
  try {
    await t3.attempt(fn);
    console.log(`${fn}: unexpectedly allowed`);
  } catch (e) {
    console.log(`${fn}: refused — human-only`);
  }
}
