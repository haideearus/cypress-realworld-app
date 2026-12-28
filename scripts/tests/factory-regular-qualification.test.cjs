const { test } = require("node:test");
const assert = require("node:assert/strict");
const profiles = require("../factory/qualification-exercise.cjs");
const e = require("../factory/qualification-evidence.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const owner = require("../factory/owner-pr-evidence.cjs");
const ix = require("../factory/native-ci-index.cjs");
const pilot = require("../factory/pilot-runtime-scope.cjs");
const a = require("../factory/runtime-authority.cjs");
const issue = require("./helpers/label-exercise.cjs");
const ticket = { issue: 443, criteriaHash: require("../factory/controller.cjs").criteriaHash(issue),
  policyId: profiles.policyId };
const id = "lc-" + c.hash("issue:443");
const controls = {
  FACTORY_ORDINARY_PILOT_ISSUE: "443", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "true", FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_MAX_CONCURRENT_TICKETS: "1",
  FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
};
const now = Date.parse("2026-12-28T07:00:00Z");
const base = "a".repeat(40);
function measurement() {
  const receipt = {
    head: base, base: "2b584bfcd784b0fd0a7fb865f57bca9cda57adc9", qualification: true, pull: 444, runAttempt: 1,
    environmentId: owner.specs.verify.id, protectionRuleId: owner.specs.verify.ruleId,
    runId: "100024", jobId: 30001, terminalDigest: c.hash("ci"), workflowBlob: ix.RENEW_CI_WORKFLOW_BLOB,
    completedAt: "2026-12-28T06:35:00Z", costPolicyDigest: c.hash("first-cost"),
    costPolicyExpiresAt: "2026-12-28T08:00:00.000Z", planDigest: c.hash("plan"),
  };
  return {
    receipt, now, report: {
      source: { commit: base, controllerDigest: a.controllerVersion(), sdkLockDigest: a.sdkLockDigest() },
      run: { id: receipt.runId, attempt: 1 }, sdk: { normalCloseMs: 21, abortProcessExitMs: 23 }, modelCalls: 0,
    },
    cost: { costPolicyDigest: c.hash("new-cost"), costPolicyExpiresAt: "2026-12-28T10:40:00.000Z" },
    verifiedAt: "2026-12-28T06:40:00.000Z",
  };
}

test("the recovery release has a new closed exercise and retains the original #418 profile", () => {
  const q = profiles.forEnv(controls);
  assert.equal(q.lifecycleId, id);
  assert.equal(q.issue, 443);
  assert.equal(q.criteriaHash, ticket.criteriaHash);
  assert.equal(profiles.forIssue(443), q);
  assert.equal(profiles.forId(id), q);
  assert.equal(profiles.issue, 418);
  for (const n of [418, 443]) assert.equal(profiles.reservedIssue(n), true);
  assert.equal(profiles.reservedIssue(444), false);
  assert.equal(profiles.reservedId(id), true);
  assert.equal(profiles.reservedId("lc-" + c.hash("issue:442")), false);
  assert.equal(q.controls(controls), true);
  for (const [k, value] of Object.entries(controls)) {
    assert.equal(q.controls({ ...controls, [k]: value === "false" ? "true" : "false" }), false, k);
  }
  assert.equal(q.mergeMode({ ...controls, FACTORY_AUTOMERGE_ENABLED: "true" }), true);
  assert.equal(q.controls({ ...controls, FACTORY_ORDINARY_PILOT_ISSUE: "418" }), false);
  assert.equal(q.validAllowance(1200000), true);
  assert.equal(q.validAllowance(profiles.formattedAllowance), false);
  assert.equal(q.firstAllocation({ exercise: q.exercise }), 900000);
  assert.equal(q.testFile, "src/utils/__tests__/amountRangeLabel.test.ts");
  assert.deepEqual(q.role(false, 1200000), { tools: [], testSubmission: true, editablePaths: [q.testFile] });
  assert.deepEqual(q.role(true).editablePaths, [q.sourceFile, ".factory-output/evidence.md"]);
  const prompt = q.openingPrompt("/tmp/test", 1200000);
  for (const part of ["submit_regression", "formatAmountRangeValues", "$20.07 - $20.10", "$0 - $1,000"])
    assert.ok(prompt.includes(part), part);
  assert.equal(q.validTest([{ path: profiles.testFile, content: "x", mode: "100644" }]), false);
});

test("one new receipt can permit only the label task, at its own policy and workflow", () => {
  const q = profiles.forIssue(443);
  const input = measurement();
  const record = e.renewal.permitRecord(input);
  const { proof } = record;
  assert.equal(record.digest, c.hash(proof));
  assert.equal(proof.version, 3);
  assert.equal(proof.scope.exercise, q.exercise);
  assert.equal(q.selected(proof.scope), true);
  assert.equal(profiles.selected(proof.scope), false);
  for (const role of ["code", "review"]) {
    assert.equal(pilot.exactPilot(proof, role, { ...ticket, now }), true);
    for (const change of [{ issue: 418 }, { issue: 433 }, { issue: 444 },
      { now: Date.parse(proof.scope.expiresAt) }, { criteriaHash: c.hash("changed") }, { policyId: c.hash("p") }])
      assert.equal(pilot.exactPilot(proof, role, { ...ticket, now, ...change }), false);
  }
  for (const edit of [
    x => delete x.scope.exercise, x => x.scope.exercise = profiles.formatted,
    x => x.hostedEvidence.workflowBlob = ix.REWORK_CI_WORKFLOW_BLOB,
    x => x.scope.codeContinuation = {}, x => x.roles.pop(),
  ]) {
    const changed = structuredClone(proof);
    edit(changed);
    assert.equal(pilot.exactPilot(changed, "code", { ...ticket, now }), false);
  }
  for (const edit of [
    x => x.receipt.base = owner.QUALIFICATION_BASE, x => x.receipt.runAttempt++,
    x => x.receipt.workflowBlob = ix.REWORK_CI_WORKFLOW_BLOB, x => x.report.modelCalls++,
    x => x.report.source.controllerDigest = c.hash("old"), x => x.report.source.sdkLockDigest = c.hash("old"),
    x => x.recovery = true, x => x.receipt.pull = 443,
  ]) {
    const changed = structuredClone(input);
    edit(changed);
    assert.equal(e.renewal.permitRecord(changed), null);
  }
  assert.equal(e.permitRecord(input), null);
});
