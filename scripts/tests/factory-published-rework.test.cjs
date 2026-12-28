const test = require("node:test");
const assert = require("node:assert/strict");
const owner = require("../factory/owner-pr-evidence.cjs");
const ci = require("../factory/native-ci-index.cjs");
const gates = require("../factory/initial-review-check.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const base = "2b06ad9e82a0186565d3e9e94155e01328191f3f";
const head = "124ee4c4f528477137606f85496ddf9541bd6f27";

test("the published repair correction gets a distinct protected setup and measurement", () => {
  assert.ok(ci.REWORK_CI_WORKFLOW_BLOB && gates.REWORK_REVIEW_WORKFLOW_BLOB);
  assert.notEqual(ci.REWORK_CI_WORKFLOW_BLOB, ci.VERDICT_CI_WORKFLOW_BLOB);
  assert.notEqual(gates.REWORK_REVIEW_WORKFLOW_BLOB, gates.VERDICT_REVIEW_WORKFLOW_BLOB);
  assert.equal(ci.isQualificationCI(ci.REWORK_CI_WORKFLOW_BLOB), true);
  assert.equal(gates.protectedWorkflow(gates.REWORK_REVIEW_WORKFLOW_BLOB), true);
  assert.equal(owner.REWORK_LANE, "published-rework-439");
  assert.equal(owner.REWORK_PERMIT_LANE, "rework-measurement-439");
  assert.notEqual(owner.REWORK_LANE, owner.VERDICT_LANE);
  assert.notEqual(owner.REWORK_PERMIT_LANE, owner.VERDICT_PERMIT_LANE);
});

test("receipt-shaped input cannot jump a published repair to CI", async () => {
  const store = new LifecycleStore({}, { writeEnabled: true });
  assert.equal(typeof store.queuePublishedRework, "function");
  assert.equal((await store.queuePublishedRework({ head, base, outcome: "rework" })).ok, false);
});

test("only the reviewed form and its regression suite can change", () => {
  const plan = require("../factory/published-rework.cjs");
  const original = [
    { path:"src/components/TransactionCreateStepTwo.tsx", status:"modified",
      oldBlob:"65e44c5ec61d955b2d7f8415eb0c1d328dd52cbf", newBlob:"0b6f5b3fba7a9144b04d3aaf8e626fe7f1dc5654" },
    { path:"src/components/__tests__/TransactionCreateStepTwo.test.tsx", status:"added",
      oldBlob:null, newBlob:"d1e84ce3878bcf8bffa98c4e98fd5091cb57f8a2" },
  ];
  const corrected = structuredClone(original);
  corrected[0].newBlob = "f27e8864dbca17c88e05fb1dea6eb2ebe21bcbd4";
  corrected[1].newBlob = "1f498802324eed97f958d35651b6343a2be65bb1";
  assert.ok(plan.approvedDelta(original, corrected));
  assert.equal(plan.approvedDelta(corrected, original), false);
  assert.equal(plan.approvedDelta(original, original), false);
  for (const change of [{path:"src/utils/other.ts"}, {status:"added"}, {oldBlob:"a".repeat(40)}, {newBlob:"d".repeat(40)}]) {
    const changed = structuredClone(corrected);
    Object.assign(changed[0],change);
    assert.equal(plan.approvedDelta(original, changed), false);
  }
  assert.equal(plan.approvedDelta(original, [...corrected, ...original]), false);
  assert.equal(plan.approvedDelta(original, corrected.slice(0,1)), false);
});

test("the rework workflow can authorize only an independent review on its own measurement", () => {
  const c = require("../factory/lifecycle-contract.cjs");
  const upgrade = require("../factory/verdict-upgrade.cjs");
  const pilot = require("../factory/pilot-runtime-scope.cjs");
  const receipt = {
    head: "c".repeat(40), base, pull: 440, qualification: true, runId: "123", jobId: "345",
    protectionRuleId: 55, environmentId: 222, workflowBlob: ci.REWORK_CI_WORKFLOW_BLOB,
    terminalDigest: c.hash("terminal"), completedAt: Date.parse("2026-12-28T04:05:00Z"),
    costPolicyDigest: c.hash("test policy"), costPolicyExpiresAt: "2026-12-28T06:00:00.000Z",
  };
  const input = {
    rework: true, receipt, now: receipt.completedAt + 50000,
    lifecycle: { issue: 433, criteriaHash: c.hash("task"), policyId: require("../factory/resource-policy.cjs").selectProfile("ticket").digest },
    cost: { costPolicyDigest: receipt.costPolicyDigest, costPolicyExpiresAt: receipt.costPolicyExpiresAt },
    report: { source: { commit: receipt.head, controllerDigest: c.hash("controller"), sdkLockDigest: c.hash("sdk") },
      sdk: { normalCloseMs: 200, abortProcessExitMs: 700 } },
  };
  const record = upgrade.reviewRecord(input);
  assert.ok(record);
  assert.equal(record.digest, c.hash(record.proof));
  const options = { ...input.lifecycle, now: input.now };
  assert.ok(pilot.exactPilot(record.proof, "review", options));
  assert.equal(pilot.exactPilot(record.proof, "code", options), false);
  assert.equal(pilot.exactPilot(record.proof, "review", { ...options, issue: 432 }), false);
  assert.equal(pilot.exactPilot(record.proof, "review", { ...options, now: Date.parse(receipt.costPolicyExpiresAt) }), false);
  assert.equal(upgrade.reviewRecord({ ...input, rework: false }), null);
  for (const change of [{ pull: 437 }, { qualification: false }, { workflowBlob: ci.VERDICT_CI_WORKFLOW_BLOB }]) {
    assert.equal(upgrade.reviewRecord({ ...input, receipt: { ...receipt, ...change } }), null);
  }
});

test("exact protected owner chain is mandatory even if the old comparison looks plausible", async () => {
  const { ROOT } = require("../factory/github.cjs");
  const { comparisonBase } = require("../factory/verdict-upgrade.cjs");
  const a = "a".repeat(40), b = "b".repeat(40);
  const user = { id: 101267861, login: "haideearus", type: "User" };
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
  const merged = (number, ref, sha, commit) => ({
    number, merged: true, state: "closed", draft: false, merge_commit_sha: commit,
    user, merged_by: user, base: { ref: "main", sha, repo }, head: { ref, repo },
  });
  const data = {
    "/git/ref/heads/main": { ref: "refs/heads/main", object: { type: "commit", sha: b } },
    ["/git/commits/" + a]: { sha: a, parents: [{ sha: base }] },
    ["/git/commits/" + b]: { sha: b, parents: [{ sha: a }] },
    "/pulls/440": merged(440, "codex/439-published-rework", base, a),
    "/pulls/441": merged(441, "codex/439-review-measurement", a, b),
  };
  const api = {
    request: async (method, url) => { assert.equal(method, "GET"); return data[url.slice(ROOT.length)]; },
    readPage: async url => {
      assert.equal(url, ROOT + "/commits/" + b + "/pulls?per_page=100");
      return { value: [{ number: 441 }], link: null };
    },
  };
  for (const pinned of [base, a, b]) assert.ok(await comparisonBase(api, pinned, b, true, true));
  assert.equal(await comparisonBase(api, head, b, true, true), false);
  assert.equal(await comparisonBase(api, base, b, true, false), false);
  data["/pulls/441"].head.ref = "codex/436-review-measurement";
  assert.equal(await comparisonBase(api, base, b, true, true), false);
  data["/pulls/441"].head.ref = "codex/439-review-measurement";
  data["/git/ref/heads/main"].object.sha = "d".repeat(40);
  assert.equal(await comparisonBase(api, base, b, true, true), false);
});

test("an arbitrary settled review cannot produce a rework pickup by naming the new mutation", () => {
  const retry = require("../factory/stopped-review-retry.cjs");
  const c = require("../factory/lifecycle-contract.cjs");
  const id = "pickup:" + c.hash("wrong");
  const ticket = { id: "ticket", issue: 433, head, criteriaHash: c.hash("criteria"), policyId: c.hash("policy"),
    runnerBudget: { grants: { [id]: { phase: "review", run: { runAttempt: 1 }, status: "settled",
      actualRunnerMs: 10000, terminalDigest: c.hash("terminal"), terminalModelJobIds: ["1234"] } } } };
  const mid = retry.reworkMutationId(ticket, base, id);
  const receipt = { lifecycleId: ticket.id, operation: "update", path: "mutations/" + c.hash(mid) + ".json", digest: c.hash("fake") };
  assert.notEqual(mid, retry.heldRetryMutationId(ticket, base, id));
  assert.equal(retry.authorizedRetry({ mutations: { [mid]: receipt } }, ticket, base, id), null);
  assert.equal(owner.bootstrapKeyFor({ pull: 440, head, base, branch: "codex/439-published-rework" }), owner.REWORK_RETRY_LANE);
  assert.equal(owner.bootstrapKeyFor({ pull: 440, base: head, branch: "codex/439-published-rework" }), null);
});

test("a failed source scan stays bound to its old head and does not authorize its successor", async () => {
  const rework = require("../factory/published-rework.cjs");
  const target = { base, pull: 440, branch: "codex/439-published-rework" };
  const failed = { ...target, head: "4868dc2b68cc3f0cbb2855949d0a225431ce9f9e" };
  const revised = { ...target, head: "e".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(failed), owner.REWORK_LANE);
  assert.equal(owner.bootstrapKeyFor(revised), "published-rework-retry-439");
  assert.notEqual(owner.bootstrapKeyFor(revised), owner.bootstrapKeyFor(failed));
  assert.equal(owner.bootstrapKeyFor({ ...revised, pull: 441 }), null);
  assert.equal(owner.bootstrapKeyFor({ ...revised, base: head }), null);
  assert.equal(owner.bootstrapKeyFor({ ...revised, head: "bogus" }), null);
  assert.equal(rework.priorKey, ci.routeKey({ event: "pull_request", head, headBranch: "agent/factory-433" }));
  const missing = { snapshot: { state: { stopped: false, activeTickets: {} } }, store: { readJson: async () => null } };
  assert.equal(await rework.scannerFailureSettled(missing), false);
});
