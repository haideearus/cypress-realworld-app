const test = require("node:test");
const assert = require("node:assert/strict");
const { readAttemptJobs } = require("../factory/runner-terminal.cjs");
const resource = require("../factory/resource-policy.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const fixture = require("./helpers/lifecycle-fixture.cjs");

const canary = {
  workflowPath: ".github/workflows/factory-controller-canary.yml",
  workflowSha: "fcca996cafa06f5bc2876f348b7742877c98eb26",
  head: "fcca996cafa06f5bc2876f348b7742877c98eb26",
  requestKey: "fixture-controller-canary",
  runId: "46686763880",
  runAttempt: 1,
};
const cancelled = {
  workflowPath: ".github/workflows/factory-deploy.yml",
  workflowSha: "e0660a39b05316eea211523f4e8157100ce25bb0",
  head: "e0660a39b05316eea211523f4e8157100ce25bb0",
  requestKey: "fixture-cancelled-job",
  runId: "46265466437",
  runAttempt: 1,
};
const observedSkip = {
  id: 142782970146,
  run_id: 46686763880,
  run_attempt: 1,
  head_sha: canary.head,
  name: "Canary stopped work",
  status: "completed",
  conclusion: "skipped",
  started_at: "2026-12-01T16:04:50Z",
  completed_at: "2026-12-01T16:04:49Z",
  runner_id: null,
  runner_name: null,
  runner_group_id: null,
  runner_group_name: null,
  steps: [],
};
const observedPreRunCancellation = {
  id: 141354395969,
  run_id: 46265466437,
  run_attempt: 1,
  head_sha: cancelled.head,
  name: "review",
  status: "completed",
  conclusion: "cancelled",
  started_at: "2026-11-29T13:04:01Z",
  completed_at: "2026-12-01T17:34:43Z",
  runner_id: 0,
  runner_name: "",
  runner_group_id: 0,
  runner_group_name: "",
  steps: [],
};
const protectionCalibration = {
  workflowPath: ".github/workflows/factory-v3-preallocation-calibration.yml",
  workflowSha: "c9ce55cdbabfd681c742fa4dfb2d64c1e98631c3",
  head: "c9ce55cdbabfd681c742fa4dfb2d64c1e98631c3",
  requestKey: "fixture-environment-denied",
  runId: "46831487595",
  runAttempt: 1,
};
const observedProtectionRejection = {
  id: 143289391170,
  run_id: 46831487595,
  run_attempt: 1,
  head_sha: protectionCalibration.head,
  name: "Calibration denied while waiting for environment review",
  status: "completed",
  conclusion: "failure",
  started_at: "2026-12-02T07:17:48Z",
  completed_at: "2026-12-02T07:19:34Z",
  runner_id: 0,
  runner_name: "",
  runner_group_id: 0,
  runner_group_name: "",
  steps: [],
};

const read = (run, raw) =>
  readAttemptJobs({ roster: { total_count: 1, jobs: [raw] }, run, keys: new Set([raw.name]) });

test("the hosted environment denial remains a failed job with zero runner time", () => {
  const jobs = read(protectionCalibration, observedProtectionRejection);
  assert.ok(jobs, "GitHub terminal failure had an explicit absent runner and zero steps");
  assert.equal(jobs[0].conclusion, "failure");
  assert.equal(jobs[0].runnerless, true);
  assert.equal(resource.measureTerminalJob(jobs[0]), 0);
  for (const change of [
    { runner_group_id: undefined },
    { runner_name: "allocated" },
    { steps: [{}] },
  ])
    assert.equal(read(protectionCalibration, { ...observedProtectionRejection, ...change }), null);
  const [allocated] = read(protectionCalibration, {
    ...observedProtectionRejection,
    runner_id: 1000009330,
    runner_name: "GitHub Actions 1000009330",
    steps: [{ name: "Set up job" }],
  });
  assert.equal(resource.measureTerminalJob(allocated), 106999);
});

test("the actual GitHub runnerless denial can settle despite reversed scheduler timestamps", () => {
  const jobs = read(canary, observedSkip);
  assert.ok(jobs);
  const [job] = jobs;
  assert.equal(job.conclusion, "skipped");
  assert.equal(job.startedAt, null);
  assert.equal(job.completedAt, null);
  assert.equal(resource.measureTerminalJob(job), 0);
  assert.equal(read(canary, { ...observedSkip, runner_name: undefined }), null);
});

test("a terminal pre-run cancellation consumes no time and expects no model usage", () => {
  const jobs = read(cancelled, observedPreRunCancellation);
  assert.equal(jobs[0].conclusion, "cancelled");
  assert.equal(jobs[0].runnerless, true);
  assert.equal(resource.measureTerminalJob(jobs[0]), 0);
  const job = (key, recordsTokens = false) => ({
    key,
    timeoutMinutes: 2,
    cleanupMs: 1000,
    recordsTokens,
  });
  const root = resource.initializeRunnerBudget(
    { ...fixture.lifecycle("issue:10"), head: cancelled.head },
    {
      version: 1,
      kind: "ticket",
      model: "claude-sonnet-5",
      runtime: "factory-supervisor-sdk@0.3.322",
      totalRunnerMs: 484000,
      reviewReserveMs: 121000,
      evidenceDigest: c.hash("observed pre-run cancellation evidence shape"),
      jobs: {
        code: [job("code")],
        ci: [job("ci")],
        review: [job("review", true)],
        merge: [job("merge")],
      },
    }
  );
  const { runId, runAttempt, ...identity } = cancelled;
  const grantId = identity.requestKey;
  const claim = resource.reserveStage({ lifecycle: root, phase: "review", grantId, identity });
  const result = resource.settleGrant({
    lifecycle: resource.bindRunnerGrant(claim.lifecycle, grantId, cancelled),
    grantId,
    terminalEvidence: { run: cancelled, jobs, evidenceDigest: c.hash("test evidence") },
  });
  assert.equal(result.settled, true);
  assert.equal(result.lifecycle.consumed.runnerMs, 0);
  assert.equal(result.lifecycle.reviewReserve.runnerMs, 121000);
  const grant = result.lifecycle.runnerBudget.grants[grantId];
  assert.equal(grant.tokenCoverage, "not-applicable");
  assert.deepEqual(grant.terminalModelJobIds, []);
});

test("partial or contradictory runnerless identity cannot erase allocated work", () => {
  for (const change of [
    { status: "in_progress" },
    { run_attempt: 2 },
    { runner_name: "unexpected runner" },
    { runner_group_name: "unexpected group" },
    { runner_group_id: 1 },
    { runner_group_id: undefined },
    { steps: [{ name: "Unexpected started step" }] },
    { started_at: "invalid" },
    { started_at: null },
  ])
    assert.equal(
      read(cancelled, { ...observedPreRunCancellation, ...change }),
      null,
      JSON.stringify(change)
    );

  const [allocated] = read(cancelled, {
    ...observedPreRunCancellation,
    runner_id: 1000009330,
    runner_name: "GitHub Actions 1000009330",
    runner_group_name: "GitHub Actions",
    started_at: "2026-11-29T21:19:22Z",
    completed_at: "2026-11-29T21:20:36Z",
    steps: [{ name: "Set up job" }],
  });
  assert.equal(resource.measureTerminalJob(allocated), 74999);
  assert.equal(
    resource.measureTerminalJob({ ...allocated, startedAt: null, completedAt: null }),
    null
  );
  assert.equal(resource.measureTerminalJob({ ...allocated, runnerless: true }), null);
});
