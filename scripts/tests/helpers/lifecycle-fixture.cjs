const { createHash } = require("node:crypto");
const { MetadataFixture } = require("./metadata-fixture.cjs");
const policy = require("../../factory/policy.cjs");
const { ROOT, Ledger } = require("../../factory/github.cjs");
const hash = (value) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
const resources = (n) => ({
  inputTokens: n,
  outputTokens: n,
  cacheReadTokens: n,
  cacheWriteTokens: n,
  runnerMs: n,
});
const stop = {
  actor: "haideearus",
  at: "2026-11-29T17:00:00.000Z",
  id: "12345678-1234-4234-8234-123456789012",
  reason: "Owner emergency stop",
  previous: {
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_AUTOMERGE_ENABLED: "true",
  },
};
async function seed(state = { ...policy.emptyState(policy.REPOSITORY), stop }) {
  const api = new MetadataFixture();
  const ledger = new Ledger(api);
  const ref = await ledger.commit(state, null);
  await api.request("POST", ROOT + "/git/refs", { ref: "refs/heads/factory/state", sha: ref });
  return { api, ledger, ref, state };
}
function inventory(ref, overrides = {}) {
  return {
    sourceRef: ref,
    mainRef: "a".repeat(40),
    admissionsStopped: true,
    workersComplete: true,
    deploymentsComplete: true,
    workers: [],
    deployments: [],
    evidenceDigest: hash("trusted fixture inventory"),
    ...overrides,
  };
}
async function setup(storeOptions = {}) {
  const { LifecycleStore } = require("../../factory/lifecycle-store.cjs");
  const { migrateV3 } = require("../../factory/lifecycle-migrate.cjs");
  const value = await seed();
  const store = new LifecycleStore(value.api, { writeEnabled: true, ...storeOptions });
  await migrateV3({
    store,
    expectedRef: value.ref,
    inventory: inventory(value.ref),
    legacyUsage: {},
    dryRun: false,
  });
  return { ...value, store, ref: (await store.read()).ref };
}
function lifecycle(sourceKey = "issue:10", criteriaHash = hash("accepted criteria")) {
  const { resolveRoot } = require("../../factory/lifecycle-contract.cjs");
  return {
    id: resolveRoot({ sourceKey, criteriaHash, relatedRoots: [] }).id,
    kind: "ticket",
    sourceKey,
    issue: Number(sourceKey.split(":")[1]),
    criteriaHash,
    phase: "code",
    status: "queued",
    head: "a".repeat(40),
    policyId: hash("fixture selected profile"),
    approved: resources(100),
    consumed: resources(0),
    reserved: resources(0),
    reviewReserve: resources(10),
    nextEligibleAt: null,
    reason: null,
    amendments: [],
    legacy: null,
  };
}
async function admit(store, record = lifecycle(), mutationId = "admit-10", relatedRoots = []) {
  return store.admit({
    expectedRef: (await store.read()).ref,
    mutationId,
    lifecycle: record,
    relatedRoots,
  });
}
module.exports = { hash, resources, seed, setup, inventory, lifecycle, admit, stop };
