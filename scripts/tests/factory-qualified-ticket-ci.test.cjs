const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const ix = require("../factory/native-ci-index.cjs");
const ci = require("../factory/ci-admission.cjs");
const initial = require("../factory/initial-review-check.cjs");
const effects = require("../factory/native-ci-effects.cjs");
const q = require("../factory/qualification-exercise.cjs");
const { lifecycle: ticket } = require("./helpers/lifecycle-fixture.cjs");
const { normalReviewPublicationMatches } = require("../factory/factory-pr-identity.cjs");

const current = ix.PUBLICATION_CI_WORKFLOW_BLOB;
const head = "b".repeat(40);
const base = "a".repeat(40);
const grantId = "ci-qualification-fixture";
function root(issue) {
  return r.initializeRunnerBudget({
    ...ticket("issue:" + issue), phase: "ci", head,
    ...(issue === q.issue ? { criteriaHash: q.criteriaHash } : {}),
  }, r.selectProfile("ticket").profile);
}

test("the pinned combined job fits fresh ordinary tickets and their reserved first main without changing either budget", () => {
  const release = effects.releaseRoot(head, c.hash("fixture"), r.selectProfile("release").profile);
  for (const before of [root(418), root(420), release]) {
    const identity = { workflowPath: ix.CI_WORKFLOW, workflowSha: before.kind === "release" ? head : base,
      head, requestKey: grantId };
    const run = { ...identity, runId: "51151", runAttempt: 1 };
    const reserve = r.reserveStage({ lifecycle: before, phase: "ci", grantId, identity });
    assert.equal(reserve.decision.ok, true);
    const bound = r.bindRunnerGrant(reserve.lifecycle, grantId, run);
    const evidence = {
      run, ciWorkflowBlob: current, evidenceDigest: "e".repeat(64),
      jobs: [{ ...run, key: "verify", jobId: "5511", status: "completed", conclusion: "success",
        startedAt: "2026-12-26T00:01:00Z", completedAt: "2026-12-26T00:01:37Z" }],
    };
    assert.equal(ci.hasCIJobBounds(bound, current), true, before.sourceKey);
    const settle = (lc, data) => r.settleGrant({ lifecycle: lc, grantId, terminalEvidence: data });
    const good = settle(bound, evidence);
    assert.equal(good.settled, true);
    assert.equal(good.lifecycle.consumed.runnerMs, 37999);
    assert.deepEqual(good.lifecycle.approved, before.approved);
    assert.deepEqual(good.lifecycle.runnerBudget.profile, before.runnerBudget.profile);
    assert.equal(good.lifecycle.runnerBudget.grants[grantId].runnerMs, 4743996);
    assert.equal(settle(good.lifecycle, evidence).replayed, true);
    assert.equal(settle(bound, { ...evidence, ciWorkflowBlob: ix.CHECKPOINT_CI_WORKFLOW_BLOB }).settled, false);
    assert.equal(settle(bound, { ...evidence, jobs: [{ ...evidence.jobs[0], key: "app" }] }).settled, false);
    const slow = { ...evidence, jobs: [{ ...evidence.jobs[0], completedAt: "2026-12-26T01:06:00Z" }] };
    assert.equal(settle(bound, slow).reason, "HOLD_RUNNER_OVERRUN");
    const smaller = structuredClone(bound);
    smaller.runnerBudget.profile.jobs.ci[0].timeoutMinutes--;
    assert.equal(ci.hasCIJobBounds(smaller, current), false);
  }
  assert.equal(ix.isCombinedCI(current), true);
  assert.equal(ix.isManualTrialCI(current), false);
  assert.equal(initial.isManualTrialReview(initial.PUBLICATION_REVIEW_WORKFLOW_BLOB), false);
  assert.equal(ci.hasCIJobBounds({ ...root(418), dependencyOrigin: {} }, current), false);
  assert.equal(ci.hasCIJobBounds({ ...root(418), policyId: "a".repeat(64) }, current), false);
  assert.equal(ci.hasCIJobBounds(root(418), "a".repeat(40)), false);
  assert.equal(ci.hasCIJobBounds(root(418), ix.MANUAL_TRIAL_CI_WORKFLOW_BLOB), false);
});

test("qualified app publication binds its own grant, issue, source and workflow pair", () => {
  const lifecycle = root(q.issue);
  const grantId = "pickup:" + c.hash("fixture");
  lifecycle.runnerBudget.grants[grantId] = {
    phase: "code", status: "settled", identity: { workflowSha: base, head: base },
    run: { runAttempt: 1, workflowSha: base, head: base, requestKey: grantId },
    claudeUsageMicroUsd: q.codingLimit,
  };
  const state = {
    sources: { [lifecycle.sourceKey]: lifecycle.id },
    mutations: { ["ordinary-admit:" + c.hash(lifecycle.sourceKey)]: { lifecycleId: lifecycle.id } },
  };
  const route = {
    lifecycleId: lifecycle.id,
    publication: { grantId, base },
    initialReview: { workflowBlob: initial.PUBLICATION_REVIEW_WORKFLOW_BLOB },
    target: { workflowSha: base, actorId: "356310548", repositoryId: "1453935262", event: "pull_request",
      headBranch: "agent/factory-418", head, workflowBlob: current },
  };
  const matches = () => normalReviewPublicationMatches(lifecycle, route, state);
  assert.equal(matches(), true);
  for (const [field, value] of Object.entries({ actorId: "13", repositoryId: "9", event: "push",
    headBranch: "agent/factory-1", head: base, workflowSha: head, workflowBlob: ix.CHECKPOINT_CI_WORKFLOW_BLOB })) {
    const old = route.target[field];
    route.target[field] = value;
    assert.equal(matches(), false, field);
    route.target[field] = old;
  }
  route.initialReview.workflowBlob = initial.RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB;
  assert.equal(matches(), false, "refuse outdated review");
  route.target.workflowBlob = ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB;
  assert.equal(matches(), true, "retain the recovery pair");
  route.initialReview.workflowBlob = initial.QUALIFICATION_REVIEW_WORKFLOW_BLOB;
  assert.equal(matches(), false, "cross-generation pair");
  route.target.workflowBlob = ix.QUALIFICATION_CI_WORKFLOW_BLOB;
  assert.equal(matches(), true, "retained original pair");
  route.target.workflowBlob = current;
  assert.equal(matches(), false);
  route.initialReview.workflowBlob = initial.CHECKPOINT_REVIEW_WORKFLOW_BLOB;
  assert.equal(matches(), false);
  route.initialReview.workflowBlob = initial.PUBLICATION_REVIEW_WORKFLOW_BLOB;
  state.mutations = {};
  assert.equal(matches(), false);
});
