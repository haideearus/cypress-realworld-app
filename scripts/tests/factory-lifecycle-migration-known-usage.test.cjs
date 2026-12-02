const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { resolve } = require("node:path");
const c = require("../factory/lifecycle-contract.cjs");
const { migrateV3 } = require("../factory/lifecycle-migrate.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const { available, reserveStage } = require("../factory/resource-policy.cjs");
const { ROOT } = require("../factory/github.cjs");
const policy = require("../factory/policy.cjs");
const { context, vars } = require("./helpers/factory-fixtures.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");

const source = "issue:333";
const commit = "cab06f981061aa155c8d5abd3fd2d9c595a75237";
const path = "issue-333.json";
const receipt = readFileSync(resolve(__dirname, "fixtures/legacy-usage-issue-333.json"), "utf8");
const runnerMs = 4496966;
const evidenceDigest = "beb2615ac789194debf43cf4b1512104aebc49f569ac8f66d282c170c1f1bfc9";

async function fixture(receiptContent = receipt) {
  const state = policy.reserve(
    policy.emptyState(policy.REPOSITORY),
    { ...context, ticket: 333 },
    policy.readConfig(vars)
  ).state;
  state.stop = f.stop;
  const { api, ref } = await f.seed(state);
  if (receiptContent !== null) {
    const blob = api.object({ content: Buffer.from(receiptContent).toString("base64") });
    const tree = api.object({ tree: [{ path, sha: blob }] });
    api.objects.set(commit, { tree });
  }
  const store = new LifecycleStore(api, { writeEnabled: true });
  const inventory = f.inventory(ref, {
    workers: [{ runId: context.runId, runAttempt: 1, status: "completed", evidenceDigest }],
  });
  const options = { store, expectedRef: ref, inventory, legacyUsage: {} };
  return { api, ref, store, options };
}

test("the normal migration imports omitted pinned usage once and holds the partial ticket", async () => {
  const { api, store, options } = await fixture();
  assert.equal(c.hash(receipt), evidenceDigest);
  const before = api.calls.filter(({ method }) => method !== "GET").length;
  const preview = await migrateV3(options);
  assert.equal(preview.report.consumed.runnerMs, runnerMs);
  assert.equal(api.calls.filter(({ method }) => method !== "GET").length, before);
  assert.ok(api.calls.some(({ method, path: requested }) => method === "GET" &&
    requested === `${ROOT}/contents/${path}?ref=${commit}`));

  const applied = await migrateV3({ ...options, dryRun: false });
  assert.equal(applied.reportDigest, preview.reportDigest);
  const { state } = await store.read();
  const { lifecycle } = await store.load(state.sources[source]);
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "LEGACY_USAGE_UNKNOWN");
  assert.equal(lifecycle.legacy.usageComplete, false);
  assert.equal(lifecycle.legacy.evidenceDigest, evidenceDigest);
  assert.deepEqual(lifecycle.consumed, { ...c.zero(), runnerMs });
  assert.deepEqual(lifecycle.approved, lifecycle.consumed);
  assert.deepEqual(lifecycle.reserved, c.zero());
  assert.equal(lifecycle.runnerBudget, undefined);
  assert.equal(available(lifecycle, "triage"), 0);
  assert.equal(reserveStage({ lifecycle, phase: "triage" }).decision.reason, "HOLD_POLICY_NOT_SELECTED");

  const wrote = api.calls.filter(({ method }) => method !== "GET").length;
  const replay = await migrateV3({ ...options, dryRun: false });
  assert.equal(replay.alreadyMigrated, true);
  assert.equal(replay.report.consumed.runnerMs, runnerMs);
  assert.equal(replay.ref, applied.ref);
  assert.equal(api.calls.filter(({ method }) => method !== "GET").length, wrote);
});

test("a caller cannot replace the anchor, and missing or altered published bytes block migration", async () => {
  const { api, ref, options } = await fixture();
  await assert.rejects(migrateV3({
    ...options,
    dryRun: false,
    legacyUsage: {
      [source]: { consumed: c.zero(), unknownAllocation: c.zero(), complete: true, evidenceDigest },
    },
  }), /anchored legacy usage/i);
  assert.equal(api.refs.get("factory/state"), ref);
  const damagedReceipts = [
    [null, /not found/i],
    [receipt.replace("4496966", "4496965"), /digest mismatch/i],
    [receipt.replaceAll("\n", "\r\n"), /digest mismatch/i],
  ];
  for (const [invalid, error] of damagedReceipts) {
    const missing = await fixture(invalid);
    await assert.rejects(migrateV3({ ...missing.options, dryRun: false }), error);
    assert.equal(missing.api.refs.get("factory/state"), missing.ref);
  }
});

test("an already recorded V3 migration retains its original replay identity", async () => {
  const expectedRef = "b".repeat(40);
  const ref = "c".repeat(40);
  const inventory = f.inventory(expectedRef);
  const oldUsage = {};
  const report = { roots: [{ sourceKey: source }] };
  const migration = {
    sourceRef: expectedRef,
    inventoryDigest: c.hash(inventory),
    usageDigest: c.hash(oldUsage),
    reportPath: `migrations/${expectedRef}.json`,
    reportDigest: c.hash(report),
  };
  const store = {
    read: async () => ({ legacy: false, state: { migration }, ref }),
    readJson: async (...args) => {
      assert.deepEqual(args, [migration.reportPath, ref, migration.reportDigest]);
      return report;
    },
  };
  const result = await migrateV3({ store, expectedRef, inventory, legacyUsage: oldUsage });
  assert.equal(result.alreadyMigrated, true);
  assert.equal(result.report, report);
});
