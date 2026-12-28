const { test } = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const ix = require("../factory/native-ci-index.cjs");
const pilot = require("../factory/pilot-runtime-scope.cjs");
const resource = require("../factory/resource-policy.cjs");
const upgrade = require("../factory/verdict-upgrade.cjs");

function measurement() {
  const criteriaHash = "812e7dcfc6b88c9d167e0c5efc24dd4ed0149f4e6799fc750db4a3772974bbe7";
  const policyId = resource.selectProfile("ticket").digest;
  const receipt = {
    head: "c".repeat(40), pull: 437, qualification: true, runId: "123", jobId: "345", protectionRuleId: 55, environmentId: 222,
    workflowBlob: ix.VERDICT_CI_WORKFLOW_BLOB, terminalDigest: c.hash("terminal"),
    completedAt: Date.parse("2026-12-28T04:05:00Z"),
    costPolicyDigest: c.hash("policy"), costPolicyExpiresAt: "2026-12-28T06:00:00.000Z",
  };
  return {
    receipt, now: receipt.completedAt + 50000, lifecycle: { issue: 433, criteriaHash, policyId },
    cost: { costPolicyDigest: receipt.costPolicyDigest, costPolicyExpiresAt: receipt.costPolicyExpiresAt },
    report: { source: { commit: receipt.head, controllerDigest: c.hash("controller"), sdkLockDigest: c.hash("sdk") },
      sdk: { normalCloseMs: 200, abortProcessExitMs: 700 } },
  };
}

test("the successor cannot give an ordinary worker or a repeated coding attempt permission", () => {
  const data = measurement();
  const record = upgrade.reviewRecord(data);
  assert.equal(record.digest, c.hash(record.proof));
  const options = { ...data.lifecycle, now: data.now };
  const exact = (proof, role = "review") => pilot.exactPilot(proof, role, options);
  assert.ok(exact(record.proof));
  assert.deepEqual(record.proof.roles, ["review"]);
  assert.equal(exact(record.proof, "code"), false);
  assert.equal(exact({ ...record.proof, roles: ["code", "review"] }), false);
  const proof = structuredClone(record.proof);
  proof.hostedEvidence.workflowBlob = ix.PUBLICATION_CI_WORKFLOW_BLOB;
  assert.equal(exact(proof), false);
  for (const change of [
    { issue: 432 }, { criteriaHash: c.hash("changed") }, { policyId: c.hash("other") },
    { now: Date.parse(data.cost.costPolicyExpiresAt) },
  ]) assert.equal(pilot.exactPilot(record.proof, "review", { ...options, ...change }), false);
  for (const change of [
    { receipt: { ...data.receipt, pull: 438 } },
    { receipt: { ...data.receipt, qualification: false } },
    { receipt: { ...data.receipt, qualification: undefined } },
    { receipt: { ...data.receipt, workflowBlob: ix.PUBLICATION_CI_WORKFLOW_BLOB } },
    { cost: { ...data.cost, costPolicyExpiresAt: "2026-12-28T10:00:00.000Z" } },
    { lifecycle: { ...data.lifecycle, issue: 432 } },
  ]) assert.equal(upgrade.reviewRecord({ ...data, ...change }), null);
});

test("renewing the authorization keeps the original measured run, and requires fresh evidence", () => {
  const data = measurement();
  const cost = { costPolicyDigest: c.hash("fresh verification"), costPolicyExpiresAt: "2026-12-28T08:00:00.000Z" };
  const now = Date.parse("2026-12-28T04:10:00Z");
  const input = { ...data, now, cost, verifiedAt: "2026-12-28T04:09:00.000Z" };
  const fresh = upgrade.reviewRecord(input);
  assert.equal(fresh.proof.hostedEvidence.costPolicyDigest, data.receipt.costPolicyDigest);
  assert.equal(pilot.pilotCostDigest(fresh.proof), cost.costPolicyDigest);
  assert.equal(upgrade.reviewRecord({ ...input, verifiedAt: "2026-12-28T04:01:00.000Z" }), null);
  assert.equal(upgrade.reviewRecord({ ...input, verifiedAt: "2026-12-28T05:01:00.000Z" }), null);
});

test("a stale #435 comparison must still point into the exact protected two-squash chain before update", async () => {
  const { ROOT } = require("../factory/github.cjs");
  const old = "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e", setup = "b".repeat(40), permit = "d".repeat(40);
  const owner = { id: 101267861, login: "haideearus", type: "User" };
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
  const landed = (number, ref, sha, release) => ({
    number, merged: true, draft: false, state: "closed", user: owner, merged_by: owner,
    merge_commit_sha: release, base: { ref: "main", sha, repo }, head: { ref, repo },
  });
  const values = {
    "/git/ref/heads/main": { ref: "refs/heads/main", object: { type: "commit", sha: permit } },
    ["/git/commits/" + permit]: { sha: permit, parents: [{ sha: setup }] },
    ["/git/commits/" + setup]: { sha: setup, parents: [{ sha: old }] },
    ["/commits/" + permit + "/pulls?per_page=100"]: [{ number: 438 }],
    "/pulls/437": landed(437, "codex/436-held-verdict-retry", old, setup),
    "/pulls/438": landed(438, "codex/436-review-measurement", setup, permit),
  };
  const api = {
    request: async (method, path) => {
      assert.equal(method, "GET");
      return values[path.slice(ROOT.length)];
    },
    readPage: async path => ({ value: values[path.slice(ROOT.length)], link: null }),
  };
  for (const recorded of [old, setup, permit])
    assert.equal(await upgrade.comparisonBase(api, recorded, permit, true), true);
  assert.equal(await upgrade.comparisonBase(api, "e".repeat(40), permit, true), false);
  const ref = values["/git/ref/heads/main"].object;
  assert.equal(await upgrade.comparisonBase(api, old, setup, false), false);
  ref.sha = setup;
  assert.equal(await upgrade.comparisonBase(api, old, setup, false), true);
  ref.sha = permit;
  values["/pulls/438"].head.ref = "other";
  assert.equal(await upgrade.comparisonBase(api, old, permit, true), false);
  values["/pulls/438"].head.ref = "codex/436-review-measurement";
  values["/git/commits/" + setup].parents.push({ sha: permit });
  assert.equal(await upgrade.comparisonBase(api, old, permit, true), false);
});

test("the held ticket and both verified predecessor receipts are mandatory", async () => {
  assert.equal(await upgrade.predecessor(undefined), false);
  const store = { readJson: async () => ({}), load: async () => ({ lifecycle: {} }) };
  const state = { stopped: false, activeTickets: {}, sources: {}, nativeMerges: {}, nativeCI: {} };
  const snapshot = { state };
  assert.equal(await upgrade.predecessor({ store, snapshot }), false);
  assert.equal(await upgrade.verifyCandidate({ files: [], context: { store, snapshot } }), false);
});
