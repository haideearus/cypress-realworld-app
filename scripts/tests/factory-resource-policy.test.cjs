const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const fixtures = require("./helpers/lifecycle-fixture.cjs");
const get = () => require("../factory/resource-policy.cjs");
const sha = "a".repeat(40);
const digest = c.hash("fixture-evidence");
const time = (ms) => new Date(Date.UTC(2026, 10, 30) + ms).toISOString();
const one = (key, recordsTokens = false) => ({
  key,
  timeoutMinutes: 1,
  cleanupMs: 1000,
  recordsTokens,
});
function makeRoot({ capped = false } = {}) {
  const { initializeRunnerBudget } = get();
  const lifecycle = initializeRunnerBudget(fixtures.lifecycle("issue:10"), {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 183000,
    reviewReserveMs: 61000,
    evidenceDigest: digest,
    jobs: {
      code: [one("model", true)],
      review: [one("review", true)],
      ci: [one("app"), one("image")],
      merge: [one("merge")],
    },
  });
  if (capped) lifecycle.runnerBudget.claudeUsageCapMicroUsd = 1500000;
  return lifecycle;
}
test("the installed ordinary profile starts new tickets with the Claude cap and the same runner policy", () => {
  const { profile, digest } = get().selectProfile("ticket");
  const lifecycle = get().initializeRunnerBudget(fixtures.lifecycle("issue:10"), profile);
  assert.equal(lifecycle.policyId, digest);
  assert.equal(lifecycle.runnerBudget.claudeUsageCapMicroUsd, 1500000);
});
test("one Claude estimate funds coding, review and retries on a ticket", () => {
  const root = makeRoot({ capped: true });
  assert.equal(root.runnerBudget.claudeUsageCapMicroUsd, 1500000);
  const code = reserve(root, "code", "code-budget");
  assert.equal(code.decision.ok, true);
  assert.equal(code.grant.claudeUsageMicroUsd, 1200000);
  assert.equal(reserve(code.lifecycle, "code", "retry-before-settlement").decision.reason,
    "CLAUDE_RUN_BUDGET_EXHAUSTED");
  const id = "code-budget";
  const bound = get().bindRunnerGrant(code.lifecycle, id, run(id));
  const completed = settle(bound, id, [terminal(id, "model", "501", 0, 1000)]);
  assert.equal(completed.settled, true);
  assert.equal(reserve(completed.lifecycle, "review", "review-budget").grant.claudeUsageMicroUsd, 300000);
  const receipt = {
    eventId: c.hash("budget final"),
    lifecycleId: root.id,
    grantId: id,
    identity: { workflowPath: run(id).workflowPath, workflowSha: sha, head: sha,
      runId: "50", runAttempt: 1, jobId: "501" },
    sessionId: c.hash("budget session"),
    model: "all",
    sourceDigest: digest,
    kind: "final",
    delta: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    duplicate: false,
    reportedComplete: true,
    complete: true,
    accounting: "delta",
    observedAt: time(1000),
    policyDigest: digest,
    estimatedUsageMicroUsd: 650000,
  };
  receipt.values = receipt.delta;
  const accounted = get().recordTokenReceipts({ lifecycle: completed.lifecycle, grantId: id, receipts: [receipt] });
  assert.equal(reserve(accounted, "review", "review-budget").grant.claudeUsageMicroUsd, 850000);
  assert.equal(reserve(accounted, "code", "retry-after-settlement").grant.claudeUsageMicroUsd, 550000);
  const replay = get().recordTokenReceipts({ lifecycle: accounted, grantId: id, receipts: [receipt] });
  assert.deepEqual(replay, accounted);

  const partial = { ...receipt, complete: false, reportedComplete: false };
  const recordEstimate = estimatedUsageMicroUsd => get().recordTokenReceipts({
    lifecycle: completed.lifecycle, grantId: id, receipts: [{ ...partial, estimatedUsageMicroUsd }],
  });
  assert.equal(reserve(recordEstimate(650000), "review", "review-budget").grant.claudeUsageMicroUsd, 300000);
  assert.equal(reserve(recordEstimate(1500001), "review", "review-budget").decision.reason,
    "CLAUDE_RUN_BUDGET_EXHAUSTED");

  const secondSession = { ...receipt,
    eventId: c.hash("continuation final"), sessionId: c.hash("continuation session"),
    estimatedUsageMicroUsd: 200000 };
  const afterContinuation = get().recordTokenReceipts({ lifecycle: accounted, grantId: id,
    receipts: [secondSession] });
  assert.equal(afterContinuation.consumed.inputTokens, 2);
  assert.equal(reserve(afterContinuation, "review", "review-budget").grant.claudeUsageMicroUsd, 650000);

  const unsettledContinuation = { ...secondSession, kind: "snapshot", complete: false,
    reportedComplete: false };
  delete unsettledContinuation.estimatedUsageMicroUsd;
  const uncertain = get().recordTokenReceipts({ lifecycle: accounted, grantId: id,
    receipts: [unsettledContinuation] });
  assert.equal(get().hasReportedModelUsage(uncertain.runnerBudget.grants[id]), false);
  assert.equal(reserve(uncertain, "review", "review-budget").grant.claudeUsageMicroUsd, 300000);
});

test("a model-free stage uses no Claude allowance", () => {
  const root = makeRoot({ capped: true });
  const ci = reserve(root, "ci", "model-free");
  assert.equal(ci.decision.ok, true);
  assert.equal(ci.grant.claudeUsageMicroUsd, undefined);
});
const expected = (id) => ({
  workflowPath: ".github/workflows/factory-ci.yml",
  workflowSha: sha,
  head: sha,
  requestKey: id,
});
const run = (id) => ({ ...expected(id), runId: "50", runAttempt: 1 });
const terminal = (id, key, jobId, start, end, conclusion = "success") => ({
  ...run(id),
  key,
  jobId,
  status: "completed",
  conclusion,
  startedAt: time(start),
  completedAt: time(end),
});
const reserve = (root, phase, id) =>
  get().reserveStage({ lifecycle: root, phase, grantId: id, identity: expected(id) });
const settle = (root, id, jobs, receipts = []) => {
  const result = get().settleGrant({
    lifecycle: root,
    grantId: id,
    terminalEvidence: { run: run(id), jobs, evidenceDigest: digest },
  });
  return receipts.length
    ? {
        ...result,
        lifecycle: get().recordTokenReceipts({
          lifecycle: result.lifecycle,
          grantId: id,
          receipts,
        }),
      }
    : result;
};

function interruptedCoding(capped) {
  const grantId = "interrupted-code";
  const claimed = reserve(makeRoot({ capped }), "code", grantId);
  const bound = get().bindRunnerGrant(claimed.lifecycle, grantId, run(grantId));
  const { lifecycle } = settle(bound, grantId, [terminal(grantId, "model", "501", 0, 1000)]);
  assert.ok(get().available(lifecycle, "code") >= get().stageRunnerMs(lifecycle, "code"));
  return {
    lifecycle, grantId, workflowBlob: sha, sourceCurrent: true, now: Date.parse(time(1000)),
    failure: { errorCode: "CODE_RUNNER_TIMEOUT", evidenceDigest: digest },
  };
}

test("a timeout without final usage holds an exhausted coding stage and protects its review reserve", () => {
  const { planRecovery } = require("../factory/lifecycle-recovery.cjs");
  const input = interruptedCoding(true);
  const before = structuredClone(input.lifecycle.runnerBudget);
  const result = planRecovery(input);
  c.validateLifecycle(result);
  assert.equal(result.status, "held-resources");
  assert.equal(result.reason, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(result.nextEligibleAt, null);
  assert.equal(result.stageFailure.grantId, input.grantId);
  assert.deepEqual(result.runnerBudget, before);
  assert.equal(get().availableClaudeUsage(result.runnerBudget, "review"), 300000);
  assert.equal(planRecovery(interruptedCoding(false)).reason, "STAGE_RETRY_SCHEDULED");
});

test("a previously scheduled unfunded retry cannot monopolize the queue after its deadline", () => {
  const { selectNextStage } = require("../factory/lifecycle-engine.cjs");
  const { planRecovery } = require("../factory/lifecycle-recovery.cjs");
  const retry = {
    ...planRecovery(interruptedCoding(true)),
    status: "queued", reason: "STAGE_RETRY_SCHEDULED", nextEligibleAt: time(700000),
  };
  const before = structuredClone(retry);
  const next = { ...makeRoot({ capped: true }), id: fixtures.lifecycle("issue:11").id,
    issue: 11, sourceKey: "issue:11" };
  const state = { version: 3, stopped: false, activeTickets: {} };
  const choose = (queue) => selectNextStage({ state, queue, now: time(701000) });
  assert.equal(reserve(retry, "code", "unfunded").decision.reason, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(choose([retry]).reason, "NO_ELIGIBLE_STAGE");
  assert.equal(choose([retry, next]).lifecycleId, next.id);
  assert.deepEqual(retry, before);
  const otherPhase = { ...retry, reason: null, nextEligibleAt: null };
  assert.equal(choose([{ ...otherPhase, phase: "review" }]).phase, "review");
  assert.equal(choose([{ ...otherPhase, phase: "merge" }]).phase, "merge");
  state.activeTickets[retry.id] = { grantId: "bound" };
  assert.equal(choose([retry, next]).reason, "WORKER_BUSY");
});

test("parallel work reserves the sum and leaves the entire review allowance untouched", () => {
  const root = makeRoot();
  const ci = reserve(root, "ci", "ci-1");
  assert.equal(ci.decision.ok, true);
  assert.equal(ci.lifecycle.reserved.runnerMs, 122000);
  assert.equal(get().available(ci.lifecycle, "code"), 0);
  assert.equal(reserve(ci.lifecycle, "code", "code-1").decision.reason, "RUN_RESOURCES_EXHAUSTED");
  const review = reserve(ci.lifecycle, "review", "review-1");
  assert.equal(review.decision.ok, true);
  assert.equal(review.lifecycle.reviewReserve.runnerMs, 0);
});

test("settlement sums overlapping jobs, charges interrupted jobs, and retains incomplete evidence", () => {
  const id = "ci-1";
  const admitted = reserve(makeRoot(), "ci", id).lifecycle;
  const bound = get().bindRunnerGrant(admitted, id, run(id));
  const a = terminal(id, "app", "501", 0, 30000);
  const b = terminal(id, "image", "502", 10000, 40000, "cancelled");
  assert.equal(settle(bound, id, [a]).settled, false);
  assert.equal(bound.reserved.runnerMs, 122000);
  const result = settle(bound, id, [a, b]);
  assert.equal(result.settled, true);
  assert.equal(result.lifecycle.consumed.runnerMs, 60000);
  assert.equal(result.lifecycle.reserved.runnerMs, 0);
  assert.equal(result.lifecycle.runnerBudget.grants[id].tokenCoverage, "not-applicable");
  const replay = settle(result.lifecycle, id, [b, a]);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.lifecycle, result.lifecycle);
  assert.throws(
    () => settle(result.lifecycle, id, [a, { ...b, completedAt: time(39000) }]),
    /conflict/
  );
});

test("runner settlement records token observations without using them as a quota", () => {
  const id = "code-1";
  const root = get().bindRunnerGrant(reserve(makeRoot(), "code", id).lifecycle, id, run(id));
  const job = terminal(id, "model", "501", 0, 10000);
  const receipt = {
    eventId: digest,
    lifecycleId: root.id,
    grantId: id,
    identity: {
      workflowPath: job.workflowPath,
      workflowSha: job.workflowSha,
      head: job.head,
      runId: job.runId,
      runAttempt: 1,
      jobId: job.jobId,
    },
    values: { inputTokens: 30000000 },
    delta: { inputTokens: 30000000 },
    sessionId: digest,
    model: "all",
    sourceDigest: digest,
    duplicate: false,
    reportedComplete: false,
    policyDigest: digest,
    observedAt: time(1),
    kind: "final",
    complete: false,
    accounting: "delta",
  };
  const beforeTokens = settle(root, id, [job]).lifecycle;
  assert.equal(beforeTokens.runnerBudget.grants[id].tokenCoverage, "none");
  const afterTokens = get().recordTokenReceipts({
    lifecycle: beforeTokens,
    grantId: id,
    receipts: [receipt, receipt],
  });
  const result = {
    lifecycle: get().recordTokenReceipts({
      lifecycle: afterTokens,
      grantId: id,
      receipts: [receipt],
    }),
  };
  assert.equal(settle(result.lifecycle, id, [job]).replayed, true);
  assert.equal(result.lifecycle.consumed.inputTokens, 30000000);
  assert.equal(result.lifecycle.consumed.runnerMs, 10000);
  assert.equal(result.lifecycle.runnerBudget.grants[id].tokenCoverage, "incomplete");
  assert.equal(result.lifecycle.approved.inputTokens, 0);
  assert.equal(reserve(result.lifecycle, "code", "code-2").decision.ok, true);
});

test("suspicious timing evidence cannot refund a reservation or start new work after a breach", () => {
  const id = "code-1";
  const root = get().bindRunnerGrant(reserve(makeRoot(), "code", id).lifecycle, id, run(id));
  assert.equal(settle(root, id, [terminal(id, "model", "501", 5000, 0)]).settled, false);
  const exceeded = settle(root, id, [terminal(id, "model", "501", 0, 62000)]);
  assert.equal(exceeded.settled, false);
  assert.equal(exceeded.lifecycle.reserved.runnerMs, 61000);
  assert.equal(exceeded.lifecycle.runnerBudget.grants[id].actualRunnerMs, 62000);
  assert.equal(
    reserve(exceeded.lifecycle, "code", "code-2").decision.reason,
    "HOLD_RUNNER_OVERRUN"
  );
});

test("the CI-only release allowance cannot fund a hosted deployment or live check", () => {
  const { buildTicketRunnerCandidate } = require("../factory/ticket-runner-candidate.cjs");
  const plan = buildTicketRunnerCandidate({ stageTimeoutMinutes: 15, observeTimeoutMinutes: 8, evidenceDigest: digest });
  const profile = {
    version: 1, kind: "release", model: plan.profile.model, runtime: plan.profile.runtime,
    totalRunnerMs: plan.releaseFirstMainMs, reviewReserveMs: 0, evidenceDigest: digest,
    jobs: { ci: plan.profile.jobs.ci },
  };
  const release = get().initializeRunnerBudget({
    ...fixtures.lifecycle("release:" + sha), kind: "release", issue: null, phase: "ci",
  }, profile);
  assert.equal(reserve(release, "ci", "release-ci").decision.ok, true);
  assert.equal(reserve(release, "deployment", "release-deploy").decision.ok, false);
  assert.equal(reserve(release, "verify-live", "release-live").decision.ok, false);
  assert.equal(get().selectProfile("ticket", "unreviewed-test-scope").reason, "HOLD_POLICY_NOT_SELECTED");
});

test("retry gets a new grant against the same remaining allowance after a quota pause", () => {
  const id = "code-1";
  const root = get().bindRunnerGrant(reserve(makeRoot(), "code", id).lifecycle, id, run(id));
  const paused = { ...root, status: "waiting-provider", reason: "PROVIDER_QUOTA_EXHAUSTED" };
  const done = settle(paused, id, [terminal(id, "model", "501", 0, 61000)]).lifecycle;
  const resumed = { ...done, status: "queued", reason: null };
  assert.equal(resumed.consumed.runnerMs, 61000);
  assert.equal(reserve(resumed, "code", id).decision.reason, "RUNNER_GRANT_ALREADY_EXISTS");
  const retry = reserve(resumed, "code", "code-2");
  assert.equal(retry.decision.ok, true);
  assert.equal(retry.lifecycle.reserved.runnerMs, 61000);
  assert.equal(
    reserve(retry.lifecycle, "code", "code-3").decision.reason,
    "RUN_RESOURCES_EXHAUSTED"
  );
});

test("store cannot delete unresolved grants or retroactively enroll an existing root", async () => {
  const initial = makeRoot();
  const { store, api } = await fixtures.setup({
    selectRunnerProfile: () => ({ ok: true, digest: initial.policyId }),
  });
  const defaultStore = new (require("../factory/lifecycle-store.cjs").LifecycleStore)(api, {
    writeEnabled: true,
  });
  await assert.rejects(fixtures.admit(defaultStore, initial), { code: "HOLD_POLICY_NOT_SELECTED" });
  const admitted = await fixtures.admit(store, initial);
  const current = await store.mutateLifecycle(
    { expectedRef: admitted.ref, id: admitted.lifecycle.id, mutationId: "reserve-code" },
    ({ lifecycle }) => ({ lifecycle: reserve(lifecycle, "code", "code-1").lifecycle })
  );
  const old = current.lifecycle;
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: current.ref, id: old.id, mutationId: "erase-grant" },
      ({ lifecycle }) => ({
        lifecycle: {
          ...lifecycle,
          runnerBudget: { ...lifecycle.runnerBudget, grants: {} },
          reserved: c.zero(),
        },
      })
    ),
    /immutable|deleted|cannot/
  );
  const reader = new (require("../factory/lifecycle-store.cjs").LifecycleStore)(api);
  const restored = await reader.load(old.id);
  assert.equal(restored.lifecycle.reserved.runnerMs, 61000);
});

test("contradictory skip evidence and incomplete token totals cannot pretend to be verified", () => {
  const id = "code-1";
  const root = get().bindRunnerGrant(reserve(makeRoot(), "code", id).lifecycle, id, run(id));
  const skipped = terminal(id, "model", "501", 0, 2000, "skipped");
  assert.equal(settle(root, id, [skipped]).settled, false);
  assert.equal(
    settle(root, id, [{ ...skipped, startedAt: null, completedAt: null }]).settled,
    true
  );
  const y = terminal(id, "model", "501", 0, 1000);
  const falseFinal = {
    eventId: digest,
    lifecycleId: root.id,
    grantId: id,
    identity: {
      workflowPath: y.workflowPath,
      workflowSha: y.workflowSha,
      head: y.head,
      runId: y.runId,
      runAttempt: y.runAttempt,
      jobId: y.jobId,
    },
    values: {},
    kind: "final",
    complete: true,
    accounting: "delta",
  };
  assert.throws(() => settle(root, id, [y], [falseFinal]), /token receipt/);
});

test("a controller-only supervision profile cannot admit model work", () => {
  const profile = {
    ...makeRoot().runnerBudget.profile,
    kind: "supervision",
    reviewReserveMs: 0,
    jobs: { triage: [one("triage")] },
  };
  assert.equal(get().validateProfile(profile).kind, "supervision");
  assert.throws(
    () =>
      get().validateProfile({
        ...profile,
        jobs: { ...profile.jobs, code: [one("model", true)] },
      }),
    /supervision|job bounds/
  );
  assert.throws(
    () =>
      get().validateProfile({
        ...profile,
        jobs: { triage: [one("triage", true)] },
      }),
    /supervision|job bounds/
  );
});

test("terminal monitor recovery cannot start another stage on the same root", () => {
  const root = { ...makeRoot(), status: "observed-recovered" };
  assert.equal(reserve(root, "ci", "ci-1").decision.reason, "HOLD_LIFECYCLE_STATUS");
});
