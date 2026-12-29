import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DELEGABLE_FUNCTIONS,
  HUMAN_ONLY_ACTIONS,
  buildRiwaqGrants,
  isDelegable,
} from "../src/governance.js";
import {
  LiveRiwaqTerminal3,
  SimulatedRiwaqTerminal3,
  buildCheckInput,
} from "../src/terminal3.js";

test("grant is one read-only, time-boxed, no-egress row per function", () => {
  const grants = buildRiwaqGrants({
    agentDid: "did:t3n:agent",
    nowSecs: 1_700_000_000,
    validDays: 30,
  });
  assert.equal(grants.length, 1);
  const g = grants[0];
  assert.equal(g.grantee, "did:t3n:agent");
  assert.equal(g.function, "check");
  assert.deepEqual(g.allowed_hosts, []);
  assert.ok(
    g.scopes.every((s) => s.access.length === 1 && s.access[0] === "read"),
  );
  assert.equal(g.window?.valid_from_secs, 1_700_000_000);
  assert.equal(g.window?.valid_until_secs, 1_700_000_000 + 30 * 86400);
});

test("meaning: only check is delegable, nothing human-only leaks in", () => {
  assert.deepEqual([...DELEGABLE_FUNCTIONS], ["check"]);
  for (const fn of [
    "store",
    "spend",
    "publish",
    "submit_application",
    "contact_people",
    "open_account",
  ]) {
    assert.equal(isDelegable(fn), false, `${fn} must never be delegable`);
    assert.ok(
      (HUMAN_ONLY_ACTIONS as readonly string[]).includes(fn),
      `${fn} must be listed human-only`,
    );
  }
  const grants = buildRiwaqGrants({ agentDid: "did:t3n:agent" });
  assert.deepEqual(
    grants.map((g) => g.function),
    ["check"],
  );
  assert.ok(grants.every((g) => (g.allowed_hosts ?? []).length === 0));
});

test("check input schema is the one proven against the deployed contract", () => {
  assert.deepEqual(buildCheckInput({ kyc_verified: true, min_age: 18 }), {
    rules: { kyc_verified: true, min_age: 18 },
  });
  assert.throws(() => buildCheckInput({}), /at least one rule/);
  assert.throws(() => buildCheckInput({ min_age: -1 }), /min_age/);
  assert.throws(() => buildCheckInput({ min_age: 18.5 }), /min_age/);
});

test("live client sends the unified check schema to the node", async () => {
  const captured: { opts: { request: { function_name: string; pii_did?: string; input?: unknown } } | null } = { opts: null };
  const live = new LiveRiwaqTerminal3(
    { ownerKey: "unused", agentApiKey: "unused", contractId: "z:riwaq:vault" },
    {
      ownerDid: "did:t3n:owner",
      invokeFn: async (opts) => {
        captured.opts = opts;
        return { kyc_verified: true, min_age: true };
      },
    },
  );
  const r = await live.check({ kyc_verified: true, min_age: 18 });
  assert.equal(r.answer, true);
  assert.deepEqual(r.answers, { kyc_verified: true, min_age: true });
  assert.equal(r.mode, "live");
  if (!captured.opts) throw new Error("live check never reached invoke");
  const sent = captured.opts;
  assert.equal(sent.request.function_name, "check");
  assert.equal(sent.request.pii_did, "did:t3n:owner");
  assert.deepEqual(sent.request.input, {
    rules: { kyc_verified: true, min_age: 18 },
  });
});

test("simulation: authentication alone grants nothing", async () => {
  const t3 = new SimulatedRiwaqTerminal3({ kyc_verified: true, age: 36 });
  await assert.rejects(
    () => t3.check({ kyc_verified: true }),
    /function_not_delegated/,
  );
});

test("simulation: granted check answers per rule and bills the agent", async () => {
  const t3 = new SimulatedRiwaqTerminal3({ kyc_verified: true, age: 36 });
  await t3.grantRiwaqCheck();
  const r = await t3.check({ kyc_verified: true, min_age: 18 });
  assert.equal(r.answer, true);
  assert.deepEqual(r.answers, { kyc_verified: true, min_age: true });
  assert.equal(r.billedTo, "agent");
  assert.equal(r.mode, "simulation");
  assert.equal(t3.creditsLeft(), 4);
  const failed = await t3.check({ min_age: 40 });
  assert.equal(failed.answer, false);
  assert.deepEqual(failed.answers, { min_age: false });
});

test("simulation: store/spend/submit/publish/contact always refused", async () => {
  const t3 = new SimulatedRiwaqTerminal3();
  await t3.grantRiwaqCheck();
  for (const fn of HUMAN_ONLY_ACTIONS) {
    await assert.rejects(() => t3.attempt(fn), /never delegated/);
  }
});
