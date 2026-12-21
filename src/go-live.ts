import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  NODE_URLS,
  T3nClient,
  TenantClient,
  createEthAuthInput,
  eth_get_address,
  invoke,
  loadWasmComponent,
  metamask_sign,
  resolveTrustAnchor,
  toBaseUnits,
} from "@terminal3/t3n-sdk";
import { buildRiwaqGrants } from "./governance.js";

/**
 * One-command live provisioning for Riwaq on Terminal 3.
 *
 *   T3N_API_KEY=<owner key> npm run go-live
 *
 * The owner key is read from the environment only: never printed, never
 * written to a file. The agent API key minted during provisioning is kept
 * in memory for this run's check and is not printed either — re-running
 * mints a fresh organisation/agent unless the resume variables below are
 * set (RIWAQ_ORG_DID + AGENT_API_KEY + RIWAQ_CONTRACT_ID).
 *
 * Steps: authenticate owner -> create organisation -> create agent Riwaq
 * -> fund agent from owner credits -> register vault contract -> create
 * vault map -> owner stores a fictional demo record -> owner signs the
 * read-only `check` delegation -> Riwaq invokes `check` (billed to agent).
 * Prints only DIDs, the contract id, and the check answers.
 */

const env = process.env;
const ownerKey = env.T3N_API_KEY;
if (!ownerKey) {
  console.error(
    "T3N_API_KEY is not set. Run: T3N_API_KEY=<owner key> npm run go-live",
  );
  process.exit(2);
}

const t3Env = env.T3N_ENV === "production" ? "production" : "testnet";
const baseUrl = env.T3N_BASE_URL ?? NODE_URLS[t3Env];
const contractVersion = env.RIWAQ_CONTRACT_VERSION ?? "0.1.0";
const fundCredits = Number(env.RIWAQ_FUND_CREDITS ?? "5");

// Fictional demo record (Terminal 3 agent-vault-starter example shape).
// No real personal data is ever stored by this script.
const demoRecord = {
  full_name: "Riwaq Demo Owner",
  date_of_birth: "1990-04-12",
  nationality: "GB",
  residential_address: {
    line1: "1 Sample Street",
    city: "London",
    postcode: "EC1A 1AA",
    country: "GB",
  },
  email: "demo@example.com",
  phone: "+44 7700 900123",
  national_id: {
    type: "passport",
    number: "000000000",
    issuing_country: "GB",
    expires_on: "2031-04-11",
  },
  kyc: { status: "verified", verified_on: "2025-01-20" },
  account: {
    iban: "GB82WEST12345698765432",
    sort_code: "12-34-56",
    account_number: "98765432",
    type: "current",
    currency: "GBP",
    opened_on: "2019-06-03",
    balance_cents: 452300,
  },
  employment: {
    status: "employed",
    employer: "Example Ltd",
    monthly_net_income_cents: 385000,
  },
  tax_residency: "GB",
};

async function main(): Promise<void> {
  const address = eth_get_address(ownerKey!);
  const client = new T3nClient({
    baseUrl,
    wasmComponent: await loadWasmComponent(),
    trustAnchor: await resolveTrustAnchor(t3Env),
    handlers: { EthSign: metamask_sign(address, undefined, ownerKey!) },
  });
  await client.handshake();
  const ownerDid = (await client.authenticate(createEthAuthInput(address))).value;
  console.log(`owner DID: ${ownerDid}`);

  let orgDid = env.RIWAQ_ORG_DID;
  if (!orgDid) {
    orgDid = (await client.createOrganisation("Riwaq")).value;
  }
  console.log(`organisation DID: ${orgDid}`);

  let agentDid: string;
  let agentApiKey = env.AGENT_API_KEY;
  if (agentApiKey && env.RIWAQ_AGENT_DID) {
    agentDid = env.RIWAQ_AGENT_DID;
  } else {
    const agent = await client.createAgent(orgDid, "Riwaq");
    agentDid = agent.agentDid.value;
    agentApiKey = agent.apiKey; // memory only, never printed or stored
  }
  console.log(`Riwaq DID: ${agentDid}`);

  await client.fundAgent(agentDid, toBaseUnits(fundCredits), {
    note: "Riwaq initial funding",
  });
  console.log(`funded Riwaq with ${fundCredits} credits from owner balance`);

  const tenant = new TenantClient({ t3n: client, baseUrl, tenantDid: ownerDid });
  let contractId = env.RIWAQ_CONTRACT_ID;
  let contractNumericId: number | undefined;
  if (!contractId) {
    const wasmPath =
      env.RIWAQ_WASM_PATH ??
      fileURLToPath(new URL("../contracts/agent_vault_starter.wasm", import.meta.url));
    const wasm = await readFile(wasmPath);
    const registered = await tenant.contracts.register({
      tail: "vault",
      version: contractVersion,
      wasm: new Uint8Array(wasm),
    });
    contractId = registered.name;
    contractNumericId = registered.contract_id;
  }
  console.log(`vault contract: ${contractId}`);

  if (contractNumericId !== undefined) {
    await tenant.maps.create({
      tail: "vault",
      visibility: "private",
      writers: { only: [contractNumericId] },
      readers: { only: [contractNumericId] },
    });
    console.log("vault map created (contract-only read/write)");
  }

  await client.executeAndDecode({
    contract_id: contractId,
    contract_version: contractVersion,
    function_name: "store",
    input: demoRecord,
  });
  console.log("owner stored fictional demo record");

  await client.updateMemberDelegation(
    buildRiwaqGrants({ agentDid, contractId }),
    { discoverDids: [orgDid] },
  );
  console.log("owner signed read-only check delegation (30 days, no egress)");

  const result = await invoke({
    apiKey: agentApiKey!,
    baseUrl,
    request: {
      contract_id: contractId,
      contract_version: contractVersion,
      function_name: "check",
      pii_did: ownerDid,
      input: { rules: { kyc_verified: true, min_age: 18 } },
    },
  });
  console.log(`Riwaq check answers: ${JSON.stringify(result)}`);
  console.log("live provisioning complete");
}

main().catch((e: unknown) => {
  console.error(`go-live failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
