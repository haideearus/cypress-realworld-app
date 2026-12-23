const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { matchesOwnerClaim } = require("../factory/owner-pr-protection.cjs");

const target = { head: "a".repeat(40), base: "b".repeat(40), merge: "c".repeat(40) };
const job = { runId: "101", jobId: 201, checkSuiteId: 301 };
const plan = { target, jobs: { verify: job, review: { runId: "102" } } };
const snapshot = { ref: "d".repeat(40) };
const receipt = {
  version: 1,
  claimId: "b4479c42-6295-4301-ab83-ae61778cb0a5",
  authorizationSource: "github-rest",
  role: "verify",
  head: target.head,
  base: target.base,
  merge: target.merge,
  planDigest: c.hash(plan),
  runId: job.runId,
  runAttempt: 1,
  checkSuiteId: job.checkSuiteId,
  runnerMs: 3720999,
  environment: "factory-pr-quota-ci-verify",
  jobId: job.jobId,
  deploymentId: 401,
  deploymentStatusId: 501,
};

test("the owner gate accepts only a native claim for the reserved plan and actual job", async () => {
  let record = structuredClone(receipt);
  let delivery = {
    version: 1,
    claimDigest: c.hash(record),
    status: "sending",
    sendId: receipt.claimId,
  };
  const store = {
    readJson: async (path, ref) => {
      assert.equal(ref, snapshot.ref);
      if (path === "owner-pr/claim-101-delivery.json") return delivery;
      assert.equal(path, "owner-pr/claim-101.json");
      return record;
    },
  };
  assert.equal(await matchesOwnerClaim(store, snapshot, plan, "verify", job), true);
  const savedDelivery = delivery;
  delivery = { version: 1, claimDigest: c.hash(record), status: "pending" };
  assert.equal(await matchesOwnerClaim(store, snapshot, plan, "verify", job), false);
  delivery = { ...savedDelivery, claimDigest: "d".repeat(64) };
  assert.equal(await matchesOwnerClaim(store, snapshot, plan, "verify", job), false);
  delivery = savedDelivery;
  assert.equal(
    await matchesOwnerClaim(store, snapshot, plan, "verify", { ...job, jobId: 209 }),
    false
  );
  for (const change of [
    { authorizationSource: "owner" },
    { planDigest: "e".repeat(64) },
    { deploymentStatusId: 0 },
    { runAttempt: 2 },
    { environment: "factory-pr-quota-review-status" },
    { claimId: "fake" },
    { unknown: true },
  ]) {
    record = { ...receipt, ...change };
    assert.equal(await matchesOwnerClaim(store, snapshot, plan, "verify", job), false);
  }
});

test("the owner gate fails closed without an App claim", async () => {
  const store = {
    readJson: async () => {
      throw Object.assign(Error("absent"), { status: 404 });
    },
  };
  assert.equal(await matchesOwnerClaim(store, snapshot, plan, "verify", job), false);
});
