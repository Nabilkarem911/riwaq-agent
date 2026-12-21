import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HUMAN_ONLY_ACTIONS,
  buildRiwaqGrants,
  isDelegable,
} from "../src/governance.js";
import { SimulatedRiwaqTerminal3 } from "../src/terminal3.js";

test("grant is one read-only, time-boxed, no-egress row per function", () => {
  const grants = buildRiwaqGrants({
    agentDid: "did:t3n:agent",
    nowSecs: 1_700_000_000,
    validDays: 30,
  });
  assert.equal(grants.length, 1);
  const g = grants[0] as unknown as Record<string, unknown>;
  assert.equal(g.grantee, "did:t3n:agent");
  assert.equal(g.function, "check");
  assert.deepEqual(g.allowed_hosts, []);
  const scopes = g.scopes as { access: string[] }[];
  assert.ok(scopes.every((s) => s.access.length === 1 && s.access[0] === "read"));
  const window = g.window as { valid_from_secs: number; valid_until_secs: number };
  assert.equal(window.valid_until_secs - window.valid_from_secs, 30 * 86400);
});

test("human-only actions are never delegable", () => {
  for (const fn of HUMAN_ONLY_ACTIONS) assert.equal(isDelegable(fn), false);
  assert.equal(isDelegable("check"), true);
});

test("simulation: authentication alone grants nothing", async () => {
  const t3 = new SimulatedRiwaqTerminal3({ q: true });
  await assert.rejects(() => t3.check("q"), /function_not_delegated/);
});

test("simulation: granted check answers yes/no and bills the agent", async () => {
  const t3 = new SimulatedRiwaqTerminal3({ q: true });
  await t3.grantRiwaqCheck();
  const r = await t3.check("q");
  assert.equal(r.answer, true);
  assert.equal(r.billedTo, "agent");
  assert.equal(r.mode, "simulation");
  assert.equal(t3.creditsLeft(), 4);
});

test("simulation: store/spend/submit/publish/contact always refused", async () => {
  const t3 = new SimulatedRiwaqTerminal3();
  await t3.grantRiwaqCheck();
  for (const fn of HUMAN_ONLY_ACTIONS) {
    await assert.rejects(() => t3.attempt(fn), /never delegated/);
  }
});
