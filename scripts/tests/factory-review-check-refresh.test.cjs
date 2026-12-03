const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const resource = require("../factory/resource-policy.cjs");
const { lifecycle: ticket } = require("./helpers/lifecycle-fixture.cjs");

const head = "a".repeat(40);
const base = "b".repeat(40);
const blob = "c".repeat(40);
const repo = { id: 501, full_name: "haideearus/cypress-realworld-app", private: false };
const branch = "agent/factory-10";
const path = ".github/workflows/factory-review-status.yml";
const pull = {
  number: 73,
  head: { sha: head, ref: branch, repo },
  base: { sha: base, ref: "main", repo },
};
const embeddedRepo = {
  id: repo.id,
  name: "cypress-realworld-app",
  url: "https://api.github.com" + ROOT,
};
const association = {
  number: 73,
  url: `https://api.github.com${ROOT}/pulls/73`,
  head: { sha: head, ref: branch, repo: embeddedRepo },
  base: { sha: base, ref: "main", repo: embeddedRepo },
};
const scope = {
  pullRequest: 73,
  head,
  base,
  branch,
  repositoryId: "501",
  publisherId: "502",
  workflowBlob: blob,
};

function snapshots({ conclusion = "failure", currentAttempt = 1, triggeringId = 502 } = {}) {
  const run = {
    id: 80,
    run_attempt: currentAttempt,
    workflow_id: 81,
    check_suite_id: 82,
    path,
    event: "pull_request",
    status: "completed",
    conclusion,
    head_sha: head,
    head_branch: branch,
    repository: repo,
    head_repository: repo,
    pull_requests: [structuredClone(association)],
    actor: { id: 502 },
    triggering_actor: { id: triggeringId },
  };
  const job = {
    id: 83,
    run_id: 80,
    run_attempt: currentAttempt,
    head_sha: head,
    name: "Factory review gate",
    status: "completed",
    conclusion,
    started_at: "2026-11-29T04:00:00Z",
    completed_at: "2026-11-29T04:00:03Z",
    runner_id: 97,
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion }],
    check_run_url: `https://api.github.com${ROOT}/check-runs/84`,
  };
  const check = {
    id: 84,
    name: job.name,
    head_sha: head,
    status: "completed",
    conclusion,
    app: { id: 15368 },
    check_suite: { id: 82 },
    pull_requests: [structuredClone(association)],
    details_url: "https://github.com/haideearus/cypress-realworld-app/actions/runs/80/job/83",
  };
  return { run, job, check };
}

test("preflight requires the current authenticated failed native gate and pins its next attempt", async () => {
  const refresh = require("../factory/review-check-refresh.cjs");
  const proof = await refresh.readPriorReviewCheck({
    api: fixtureApi(snapshots()),
    scope,
    runId: "80",
  });
  assert.equal(proof?.jobId, "83");
  assert.equal(proof?.runAttempt, 2);
  for (const change of [
    ({ check }) => (check.app.id = 900),
    ({ run }) => (run.pull_requests[0] = { ...pull, number: 15 }),
    ({ run }) => (run.triggering_actor.id = 900),
    ({ job }) => (job.steps[0].conclusion = "skipped"),
    ({ job }) => (job.run_attempt = 3),
  ]) {
    const changed = snapshots();
    change(changed);
    assert.equal(
      await refresh.readPriorReviewCheck({ api: fixtureApi(changed), scope, runId: "80" }),
      null
    );
  }
});

test("a funded native run can be refreshed when a same-head label event failed the latest check", async () => {
  const { readPriorReviewCheck } = require("../factory/review-check-refresh.cjs");
  const metadata = snapshots();
  const { run, check } = metadata;
  const alias = {
    ...run,
    id: 101,
    check_suite_id: 102,
    actor: { id: 901 },
    triggering_actor: { id: 901 },
    display_title: `Factory review PR #${pull.number} ${head} labeled`,
  };
  metadata.newerCheck = {
    ...check,
    id: 104,
    check_suite: { id: alias.check_suite_id },
    details_url: "https://github.com/haideearus/cypress-realworld-app/actions/runs/101/job/103",
  };
  const canonical = fixtureApi(metadata);
  const api = {
    async request(method, route) {
      if (route === ROOT + "/actions/runs/101/attempts/1") {
        assert.equal(method, "GET");
        return alias;
      }
      return canonical.request(method, route);
    },
  };
  const input = { api, scope, runId: "80" };
  assert.equal(await readPriorReviewCheck(input), null);
  const keepExact = { ...input, fundedInitialRun: true };
  assert.equal((await readPriorReviewCheck(keepExact))?.jobId, "83");
  alias.display_title = alias.display_title.replace("labeled", "synchronize");
  assert.equal(await readPriorReviewCheck(keepExact), null);
  alias.display_title = alias.display_title.replace("synchronize", "reopened");
  metadata.newerCheck.conclusion = "success";
  assert.equal(await readPriorReviewCheck(keepExact), null);
});

function reviewLifecycle() {
  const jobs = Object.fromEntries(
    ["code", "ci", "review", "merge"].map((phase) => [
      phase,
      [{ key: "job", timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: phase === "review" }],
    ])
  );
  const profile = {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 1_000_000,
    reviewReserveMs: 61_000,
    evidenceDigest: c.hash("fixture"),
    jobs: {
      ...jobs,
      "review-check": [{ key: "gate", timeoutMinutes: 5, cleanupMs: 300999, recordsTokens: false }],
    },
  };
  return resource.initializeRunnerBudget({ ...ticket(), head, phase: "merge" }, profile);
}

test("model-free required check time is reserved and settles on the same ticket", () => {
  const refresh = require("../factory/review-check-refresh.cjs");
  const lifecycle = reviewLifecycle();
  const prior = { jobId: "83", runId: "80", runAttempt: 2, workflowId: "81", checkSuiteId: "82" };
  const reservation = refresh.reserveCheck(lifecycle, scope, prior);
  assert.equal(reservation.decision.ok, true);
  assert.equal(reservation.lifecycle.reserved.runnerMs, 600_999);
  assert.equal(reservation.lifecycle.reviewReserve.runnerMs, 61_000);
  assert.equal(reservation.grant.run, null);
  assert.equal(reservation.run.runId, "80");
  assert.equal(reservation.run.runAttempt, 2);
  assert.equal(
    refresh.reserveCheck(reservation.lifecycle, scope, { ...prior, runId: "95" }).decision.ok,
    false
  );
  const { job } = snapshots({ conclusion: "failure", currentAttempt: 2 });
  const terminal = refresh.reviewTerminalEvidence(reservation.run, { total_count: 1, jobs: [job] });
  const bound = resource.bindRunnerGrant(
    reservation.lifecycle,
    reservation.run.requestKey,
    reservation.run
  );
  const result = resource.settleGrant({
    lifecycle: bound,
    grantId: reservation.run.requestKey,
    terminalEvidence: terminal,
  });
  assert.equal(result.settled, true);
  assert.equal(result.lifecycle.reserved.runnerMs, 0);
  assert.equal(result.lifecycle.consumed.runnerMs, 3999);
  assert.equal(result.lifecycle.phase, "merge");
  assert.equal(
    result.lifecycle.runnerBudget.grants[reservation.run.requestKey].tokenCoverage,
    "not-applicable"
  );
  assert.equal(
    refresh.reviewTerminalEvidence(reservation.run, {
      total_count: 2,
      jobs: [job, { ...job, id: 85 }],
    }),
    null
  );
});

async function exerciseRefresh(outcome, { protectedWorkflow = false } = {}) {
  const f = require("./helpers/lifecycle-fixture.cjs");
  const { routeKey, CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const {
    createReviewCheckRefresh,
    superviseReviewCheck,
    meteredGatePassed,
  } = require("../factory/review-check-refresh.cjs");
  const refresh = createReviewCheckRefresh({
    verifyReview: async () => ({ ok: true }),
    checkCost() {},
  });
  const lifecycle = reviewLifecycle();
  const { store } = await f.setup({
    selectRunnerProfile: () => ({
      ok: true,
      digest: lifecycle.policyId,
      profile: lifecycle.runnerBudget.profile,
    }),
  });
  await f.admit(store, lifecycle);
  const reviewId = "settled-review-fixture";
  await store.mutateLifecycle(
    {
      id: lifecycle.id,
      expectedRef: (await store.read()).ref,
      mutationId: "fixture-review-reservation",
    },
    ({ lifecycle }) => ({
      lifecycle: resource.reserveStage({
        lifecycle,
        phase: "review",
        grantId: reviewId,
        identity: {
          workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
          workflowSha: base,
          head,
          requestKey: reviewId,
        },
      }).lifecycle,
    })
  );
  // The actual independent verdict is covered by the normal-PR integration fixture.
  const loaded = await store.load(lifecycle.id);
  const review = loaded.lifecycle.runnerBudget.grants[reviewId];
  const boundReview = resource.bindRunnerGrant(loaded.lifecycle, reviewId, {
    ...review.identity,
    runId: "19",
    runAttempt: 1,
  });
  await store.mutateLifecycle(
    { id: lifecycle.id, expectedRef: loaded.ref, mutationId: "fixture-review-binding" },
    () => ({ lifecycle: boundReview })
  );
  const terminalReview = resource.settleGrant({
    lifecycle: boundReview,
    grantId: reviewId,
    terminalEvidence: {
      run: boundReview.runnerBudget.grants[reviewId].run,
      evidenceDigest: c.hash("observed model"),
      jobs: [
        {
          ...boundReview.runnerBudget.grants[reviewId].run,
          key: "job",
          jobId: "23",
          status: "completed",
          conclusion: "success",
          startedAt: "2026-11-29T04:00:00.000Z",
          completedAt: "2026-11-29T04:00:01.000Z",
        },
      ],
    },
  });
  await store.mutateLifecycle(
    {
      id: lifecycle.id,
      expectedRef: (await store.read()).ref,
      mutationId: "fixture-review-timing",
    },
    () => ({ lifecycle: terminalReview.lifecycle })
  );
  const before = await store.read();
  before.state.stopped = false;
  const target = {
    event: "pull_request",
    head,
    headBranch: branch,
    pullRequest: 73,
    repositoryId: "501",
    actorId: "502",
    workflowSha: base,
    workflowBlob: CI_WORKFLOW_BLOB,
  };
  before.state.nativeCI = {
    [routeKey(target)]: {
      lifecycleId: lifecycle.id,
      target,
      attempts: { 1: { runId: "90", workflowId: "91", triggeringActorId: "502", pullRequest: 73 } },
    },
  };
  await store.save(before.state, {}, before.ref);
  const active = await store.read();
  await assert.rejects(
    store.mutateLifecycle(
      { id: lifecycle.id, expectedRef: active.ref, mutationId: "forged-review-check" },
      () => ({
        lifecycle: require("../factory/review-check-refresh.cjs").reserveCheck(
          terminalReview.lifecycle,
          scope,
          {
            jobId: "83",
            runId: "80",
            runAttempt: 2,
            workflowId: "81",
            checkSuiteId: "82",
          }
        ).lifecycle,
      })
    ),
    { code: "HOLD_NATIVE_REVIEW_REFRESH" }
  );
  const metadata = snapshots({ conclusion: outcome });
  if (protectedWorkflow)
    metadata.workflowBlob = require("../factory/initial-review-check.cjs").WORKFLOW_BLOB;
  const reads = fixtureApi(metadata);
  let posts = 0;
  const api = {
    async request(method, route, body, options) {
      if (method === "POST") {
        posts++;
        assert.equal(route, `${ROOT}/actions/jobs/83/rerun`);
        assert.deepEqual(body, { enable_debug_logging: false });
        assert.equal(options?.retryQuota, false);
        assert.equal((await store.load(lifecycle.id)).lifecycle.reserved.runnerMs, 600_999);
        throw Error("lost local acknowledgment");
      }
      if (route === `${ROOT}/pulls/73`)
        return { ...pull, state: "open", draft: false, user: { id: 502 } };
      if (route === `${ROOT}/branches/main`)
        return { name: "main", protected: true, commit: { sha: base } };
      return reads.request(method, route, body);
    },
  };
  const env = {
    GITHUB_RUN_ID: "80",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_JOB: "gate",
    GITHUB_REPOSITORY: repo.full_name,
    GITHUB_WORKFLOW_SHA: base,
  };
  const request = { api, store, number: 73, runId: "80", env };
  const gate = { api, store, number: 73, head, base, env };
  assert.equal((await refresh.authorize(gate)).ok, false);
  const supervisor = () =>
    superviseReviewCheck({ api, store, env, allowRequests: true, driver: refresh });
  const sent = await supervisor();
  if (protectedWorkflow) {
    assert.equal(posts, 0);
    assert.equal(sent.ok, false);
    assert.equal((await refresh.request(request)).ok, false);
    assert.equal((await store.read()).ref, active.ref);
    return;
  }
  assert.equal(sent.reason, "REVIEW_REFRESH_DELIVERY_UNCERTAIN");
  assert.equal((await refresh.request(request)).ok, false);
  assert.equal(posts, 1);
  metadata.run.run_attempt = 2;
  metadata.run.status = "in_progress";
  assert.equal((await refresh.authorize(gate)).ok, true);
  metadata.run.triggering_actor.id = 900;
  assert.equal((await refresh.authorize(gate)).ok, false);
  metadata.run.triggering_actor.id = 502;
  metadata.run.status = "completed";
  metadata.job.run_attempt = 2;
  const finished = await supervisor();
  assert.equal(finished.ok, true, finished.reason);
  const { lifecycle: after } = await store.load(lifecycle.id);
  assert.equal(after.consumed.runnerMs, 4999);
  assert.equal(after.reserved.runnerMs, 0);
  assert.equal(after.phase, "merge");
  assert.equal((await refresh.authorize(gate)).ok, false);
  assert.equal(await meteredGatePassed({ api, store, lifecycle: after }), outcome === "success");
  if (outcome === "success") {
    assert.equal((await supervisor()).reason, "NO_METERED_REVIEW_REFRESH");
    assert.equal(posts, 1);
    metadata.newerCheck = {
      ...metadata.check,
      id: 85,
      details_url: "https://github.com/haideearus/cypress-realworld-app/actions/runs/181/job/183",
    };
    assert.equal(await meteredGatePassed({ api, store, lifecycle: after }), false);
  }
}

test("a lost rerun response retains one reservation, authenticates the gate, and charges terminal failure", () =>
  exerciseRefresh("failure"));

test("a green native gate can be refreshed once and only its metered attempt is accepted", () =>
  exerciseRefresh("success"));

test("the currently protected workflow never reserves or dispatches a deny-only rerun", () =>
  exerciseRefresh("failure", { protectedWorkflow: true }));

function fixtureApi(metadata) {
  const { run, job, check } = metadata;
  return {
    async request(method, route) {
      assert.equal(method, "GET");
      const local = route.slice(ROOT.length);
      if (local === "/actions/workflows/factory-review-status.yml")
        return { id: 81, path, state: "active" };
      if (local === "/actions/runs/80" || local === `/actions/runs/80/attempts/${run.run_attempt}`)
        return run;
      if (local === `/actions/runs/80/attempts/${run.run_attempt}/jobs?per_page=100`)
        return { total_count: 1, jobs: [job] };
      if (local === "/check-runs/84") return check;
      if (local.startsWith("/commits/" + head + "/check-runs?")) {
        const check_runs = [check, ...(metadata.newerCheck ? [metadata.newerCheck] : [])];
        return { total_count: check_runs.length, check_runs };
      }
      if (local.startsWith("/contents/" + path + "?ref="))
        return { type: "file", path, sha: metadata.workflowBlob ?? blob };
      assert.fail(`unexpected ${local}`);
    },
  };
}
