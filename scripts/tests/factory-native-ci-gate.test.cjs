const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { runInNewContext } = require("node:vm");
const { load } = require("js-yaml");
const { CI_WORKFLOW_BLOB, CI_CLEANUP_MS, CI_TIMEOUTS } = require("../factory/native-ci-index.cjs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const r = require("../factory/resource-policy.cjs");
const fixtures = require("./helpers/lifecycle-fixture.cjs");

const head = "a".repeat(40);
const workflowSha = "b".repeat(40);
const observedWorkflow = "c".repeat(40);
const blob = CI_WORKFLOW_BLOB;
const workflowPath = ".github/workflows/factory-ci.yml";
const repo = { id: 100, full_name: "haideearus/cypress-realworld-app", private: false };
const target = {
  event: "pull_request",
  head,
  headBranch: "agent/factory-10",
  pullRequest: 18,
  repositoryId: "100",
  actorId: "900",
  workflowSha,
  workflowBlob: blob,
};
const pr = {
  number: 18,
  state: "open",
  head: { sha: head, ref: target.headBranch, repo },
  base: { ref: "main", repo },
};
const run = {
  id: 123,
  run_attempt: 1,
  status: "in_progress",
  event: target.event,
  head_sha: head,
  head_branch: target.headBranch,
  workflow_id: 42,
  path: workflowPath,
  repository: repo,
  head_repository: repo,
  actor: { id: 900 },
  triggering_actor: { id: 900 },
  pull_requests: [pr],
};
const asPath = (attempt) => ROOT + "/actions/runs/123/attempts/" + attempt;
const context = { runId: "123", runAttempt: 1, workflowSha: observedWorkflow };
const budget = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 12000000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("fixture"),
};
const current = () => require("../factory/ci-admission.cjs");

async function setup({
  jobTimeout = 30,
  ciCleanup = CI_CLEANUP_MS,
  observationProfile = false,
} = {}) {
  const job = (key, timeoutMinutes = 1) => ({
    key,
    timeoutMinutes,
    cleanupMs: Object.hasOwn(CI_TIMEOUTS, key) ? ciCleanup : 1000,
    recordsTokens: false,
  });
  const profile = {
    ...budget,
    jobs: {
      ...(observationProfile ? { triage: [job("stage"), job("observe")] } : {}),
      ci: [
        job("admission", 2),
        job("app", jobTimeout),
        job("discovery_image", 25),
        job("verify", 2),
      ],
      code: [job("code")],
      review: [job("review")],
      merge: [job("merge")],
    },
  };
  const s = await fixtures.setup({
    selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }),
  });
  const first = r.initializeRunnerBudget(fixtures.lifecycle("issue:10"), profile);
  const other = r.initializeRunnerBudget(fixtures.lifecycle("issue:11"), profile);
  await fixtures.admit(s.store, first);
  await fixtures.admit(s.store, other, "admit-11");
  const stopped = await s.store.read();
  await s.store.mutateLifecycle(
    { expectedRef: stopped.ref, id: first.id, mutationId: "owner-resume" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const data = {
    request: structuredClone(run),
    currentPR: structuredClone(pr),
    workflowBlob: blob,
    calls: [],
  };
  const api = {
    async request(method, endpoint) {
      assert.equal(method, "GET");
      data.calls.push(endpoint);
      if (endpoint.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?")) {
        const query = new URLSearchParams(endpoint.split("?")[1]);
        assert.equal(query.get("head_sha"), head);
        assert.equal(query.get("event"), target.event);
        const workflow_runs = data.listed ?? [data.request];
        return structuredClone({ workflow_runs, total_count: workflow_runs.length });
      }
      if (endpoint === asPath(1) && data.previous) return structuredClone(data.previous.request);
      if (endpoint === asPath(1) + "/jobs?per_page=100" && data.previous)
        return structuredClone({
          jobs: data.previous.jobs,
          total_count: data.previous.jobs.length,
        });
      if (endpoint === asPath(data.request.run_attempt))
        return structuredClone(data.onAttempt?.() ?? data.request);
      if (endpoint === ROOT + "/actions/runs/123") return structuredClone(data.request);
      if (endpoint === asPath(data.request.run_attempt) + "/jobs?per_page=100") {
        await data.onJobs?.();
        return structuredClone({ jobs: data.jobs || [], total_count: data.jobs?.length || 0 });
      }
      if (endpoint === ROOT + "/pulls/18") return structuredClone(data.currentPR);
      if (endpoint === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: 42, path: workflowPath, state: "active" };
      if (endpoint === ROOT + "/git/ref/heads/main") return { object: { sha: workflowSha } };
      if (endpoint === ROOT + "/contents/" + workflowPath + "?ref=" + head)
        return { type: "file", path: workflowPath, sha: data.candidateBlob ?? blob };
      if (endpoint === ROOT + "/contents/" + workflowPath + "?ref=" + observedWorkflow)
        return { type: "file", path: workflowPath, sha: data.workflowBlob };
      if (endpoint === ROOT + "/contents/" + workflowPath + "?ref=" + workflowSha)
        return { type: "file", path: workflowPath, sha: blob };
      throw Error("Unexpected API path: " + endpoint);
    },
  };
  return {
    ...s,
    first,
    other,
    data,
    nativeAPI: api,
    reserve: (root = first, expected = target) =>
      current().reserveExpectedCI({
        store: s.store,
        api,
        lifecycleId: root.id,
        target: expected,
      }),
    bind: (overrides = {}) =>
      current().bindNativeCI({ store: s.store, api, runId: "123", runAttempt: 1, ...overrides }),
    authorize: (overrides = {}) =>
      current().authorizeNativeCI({ store: s.store, api, context: { ...context, ...overrides } }),
    observe: () => s.store.load(first.id),
    settle: (runAttempt = 1) =>
      current().settleNativeCI({ store: s.store, api, runId: "123", runAttempt }),
  };
}

test("normal ticket enters review once whether CI settles before or after code releases", async () => {
  for (const ciFinishesFirst of [false, true]) {
    const s = await setup();
    assert.equal((await s.reserve()).ok, true);
    assert.equal((await s.bind()).ok, true);
    s.data.request = { ...run, status: "completed", conclusion: "success" };
    s.data.jobs = Object.keys(CI_TIMEOUTS).map((name, i) => ({
      id: 200 + i,
      name,
      run_id: 123,
      run_attempt: 1,
      head_sha: head,
      status: "completed",
      conclusion: "success",
      started_at: "2026-11-29T21:00:00.000Z",
      completed_at: "2026-11-29T21:00:02.000Z",
    }));
    if (ciFinishesFirst) {
      assert.equal((await s.settle()).ok, true);
      assert.equal((await s.observe()).lifecycle.phase, "code");
    }
    const { ref } = await s.observe();
    await s.store.mutateLifecycle(
      { expectedRef: ref, id: s.first.id, mutationId: "fixture-code-released" },
      ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "ci", status: "waiting-ci" } })
    );
    if (ciFinishesFirst) {
      const resumed = await current().advanceWaitingPullCI({
        store: s.store,
        api: s.nativeAPI,
        lifecycleId: s.first.id,
      });
      assert.equal(resumed.ok, true);
    } else {
      assert.equal((await s.settle()).reviewQueued, true);
    }
    assert.equal((await s.observe()).lifecycle.phase, "review");
    assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 8000);
    assert.equal((await s.settle()).ok, true);
    assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 8000);
  }
});

test("gate holds without a run grant and admits only its fresh, bound exact attempt", async () => {
  const s = await setup();
  assert.equal((await s.authorize()).ok, false);
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.authorize()).ok, false);
  assert.equal((await s.bind()).ok, true);
  assert.equal((await s.authorize()).ok, true);
  assert.equal((await s.authorize()).attempt, "1");
  assert.equal((await s.reserve()).reason, "HOLD_CI_ATTEMPT");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  s.data.workflowBlob = "e".repeat(40);
  assert.equal((await s.authorize()).ok, false);
  s.data.workflowBlob = blob;
  s.data.currentPR = { ...pr, head: { ...pr.head, sha: "f".repeat(40) } };
  assert.equal((await s.authorize()).ok, false);
});

test("the off-runner binder uses the authoritative run, binds only its existing grant and is replay safe", async () => {
  const s = await setup();
  const notification = {
    repositoryId: repo.id,
    workflowId: run.workflow_id,
    event: run.event,
    head: run.head_sha,
    branch: run.head_branch,
    actorId: run.actor.id,
    triggeringActorId: run.triggering_actor.id,
  };
  const bind = (fields = notification, runAttempt = 1) =>
    current().bindReservedNativeCI({
      store: s.store,
      api: s.nativeAPI,
      runId: "123",
      runAttempt,
      notification: fields,
    });
  assert.equal((await bind()).ok, false);
  assert.equal((await s.reserve()).ok, true);
  const reserved = await s.observe();
  assert.equal((await bind({ ...notification, actorId: 456 })).ok, false);
  s.data.request.repository = { ...s.data.request.repository, private: true };
  assert.equal((await bind()).ok, false);
  s.data.request.repository = repo;
  assert.equal((await s.observe()).ref, reserved.ref);
  assert.equal((await bind()).ok, true);
  const bound = await s.observe();
  assert.equal((await bind()).ok, true);
  assert.equal((await s.observe()).ref, bound.ref);
  assert.equal((await s.authorize()).ok, true);
  s.data.request = { ...s.data.request, run_attempt: 2 };
  assert.equal((await bind(notification, 2)).ok, false);
  assert.equal((await s.observe()).ref, bound.ref);
  const before = await s.store.read();
  await s.store.save({ ...before.state, stopped: true }, {}, before.ref);
  const stopped = await s.store.read();
  s.data.request = { ...s.data.request, run_attempt: 1 };
  assert.equal((await bind()).ok, false);
  assert.equal((await s.store.read()).ref, stopped.ref);
});

test("durable conflicts, dispatch and stopped ledger cannot grant permission", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.reserve(s.other)).ok, false);
  s.data.request = { ...run, event: "workflow_dispatch" };
  assert.equal((await s.bind()).ok, false);
  s.data.request = run;
  const both = await Promise.all([s.bind(), s.bind()]);
  assert.ok(both.some((result) => result.ok));
  assert.equal((await s.authorize()).ok, true);
  const active = await s.observe();
  assert.equal(Object.keys(active.lifecycle.runnerBudget.grants).length, 1);
  await s.store.mutateLifecycle(
    { expectedRef: active.ref, id: s.first.id, mutationId: "owner-stop" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  assert.equal((await s.authorize()).ok, false);
});

test("an undersized CI runner bound cannot be reserved", async () => {
  const s = await setup({ jobTimeout: 29 });
  assert.equal((await s.reserve()).ok, false);
  assert.equal((await s.observe()).lifecycle.reserved.runnerMs, 0);
  const cleanup = await setup({ ciCleanup: 1000 });
  assert.equal((await cleanup.reserve()).reason, "HOLD_CI_JOB_BOUNDS");
});

function markMissedAdmission(s, { attempt = 1 } = {}) {
  s.data.request = {
    ...structuredClone(run),
    status: "completed",
    conclusion: "failure",
    run_attempt: attempt,
  };
  s.data.jobs = require("./helpers/native-ci-fixture.cjs").deniedNativeJobs({
    runId: 123,
    runAttempt: attempt,
    head,
  });
}

test("a missed native admission settles gate-only time once and permits a full rerun", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.authorize()).ok, false);
  markMissedAdmission(s);
  const before = await s.observe();
  assert.equal((await s.settle()).reason, "CI_MISSED_ADMISSION_RECORDED");
  const updated = await s.observe();
  assert.equal(updated.lifecycle.consumed.runnerMs, 48000);
  assert.equal(updated.lifecycle.reserved.runnerMs, 0);
  assert.deepEqual(updated.lifecycle.approved, before.lifecycle.approved);
  const grant = Object.values(updated.lifecycle.runnerBudget.grants)[0];
  assert.equal(grant.status, "settled");
  assert.equal(grant.run.runId, "123");
  assert.equal(grant.run.runAttempt, 1);
  const snap = await s.store.read();
  const key = require("../factory/native-ci-index.cjs").routeKey(target);
  const grantId = require("../factory/native-ci-index.cjs").runnerGrantId(key, 1);
  const entry = snap.state.mutations["late-ci:" + grantId];
  const receipt = await s.store.readJson(entry.path, snap.ref, entry.digest);
  assert.equal(receipt.nativeAdmission.kind, "missed-admission");
  assert.equal((await s.settle()).ok, true);
  assert.equal((await s.store.read()).ref, snap.ref);
  s.data.request = { ...run };
  assert.equal((await s.authorize()).ok, false, "historical binding must never authorize the gate");

  s.data.request = { ...run, run_attempt: 2 };
  s.data.jobs = [{ ...s.data.jobs[0], run_attempt: 2, status: "in_progress" }];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_RESERVING");
  assert.equal((await s.bind({ runAttempt: 2 })).ok, true);
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, true);
  assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 48000);
});

test("late CI can only reconcile the exact bounded gate footprint", async () => {
  const cases = [
    (s) => {
      s.data.request.conclusion = "success";
    },
    (s) => {
      s.data.jobs[1].runner_id = 90;
    },
    (s) => {
      s.data.jobs[1].steps = [{ name: "App work" }];
    },
    (s) => {
      s.data.jobs[0].steps = [];
    },
    (s) => {
      s.data.jobs[0].steps.push({ ...s.data.jobs[0].steps[0], name: "Unrelated step" });
    },
    (s) => {
      s.data.jobs[3].runner_id = null;
    },
    (s) => {
      s.data.jobs[0].completed_at = null;
    },
    (s) => {
      s.data.jobs.push({ ...s.data.jobs[0], id: 999 });
    },
    (s) => {
      s.data.jobs[3].conclusion = "success";
    },
    (s) => {
      s.data.request.actor.id = 700;
    },
    (s) => {
      s.data.currentPR.head.sha = "f".repeat(40);
    },
    (s) => {
      s.data.candidateBlob = "f".repeat(40);
    },
  ];
  for (const change of cases) {
    const s = await setup();
    assert.equal((await s.reserve()).ok, true);
    markMissedAdmission(s);
    change(s);
    const snapshot = await s.store.read();
    assert.equal((await s.settle()).ok, false);
    assert.equal((await s.store.read()).ref, snapshot.ref);
    assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 0);
  }
});

test("late native admission leaves a stopped or absent reserve unbound", async () => {
  const s = await setup();
  markMissedAdmission(s);
  assert.equal((await s.settle()).ok, false);
  assert.equal((await s.reserve()).ok, true);
  const before = await s.store.read();
  await s.store.save({ ...before.state, stopped: true }, {}, before.ref);
  const stopped = await s.store.read();
  assert.equal((await s.settle()).ok, false);
  assert.equal((await s.store.read()).ref, stopped.ref);
});

test("the funded supervisor settles exact bound CI even while stopped, once", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.bind()).ok, true);
  const before = await s.store.read();
  await s.store.save({ ...before.state, stopped: true }, {}, before.ref);
  s.data.request = { ...run, status: "completed", conclusion: "success" };
  s.data.jobs = Object.keys(CI_TIMEOUTS).map((name, i) => ({
    id: 200 + i,
    name,
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:02.000Z",
  }));
  const reconcile = () => current().reconcileNativeCI({ store: s.store, api: s.nativeAPI });
  assert.deepEqual(await reconcile(), { ok: true, settled: 1 });
  const settled = await s.observe();
  assert.equal((await s.store.read()).state.stopped, true);
  assert.equal(settled.lifecycle.consumed.runnerMs, 8000);
  assert.equal(settled.lifecycle.phase, "code");
  assert.deepEqual(await reconcile(), { ok: false, reason: "NO_SUPERVISED_NATIVE_CI" });
  assert.equal((await s.store.read()).ref, settled.ref);
  assert.equal(
    s.data.calls.some((endpoint) => endpoint.includes("/runs?")),
    false
  );
});

test("only opt-in supervision binds the reserved initial PR run while it waits for a runner", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  s.data.request = { ...run, status: "waiting", conclusion: null };
  s.data.jobs = [{
    id: 200, name: "admission", run_id: 123, run_attempt: 1, head_sha: head,
    status: "waiting", conclusion: null, runner_id: null, started_at: null, completed_at: null,
  }];
  const reconcile = (options = {}) =>
    current().reconcileNativeCI({ store: s.store, api: s.nativeAPI, ...options });
  const before = await s.store.read();
  assert.deepEqual(await reconcile(), { ok: false, reason: "HOLD_NATIVE_CI_RUNNING" });
  assert.equal((await s.store.read()).ref, before.ref);
  assert.deepEqual(await reconcile({ bindWaiting: true }), { ok: true, settled: 0, bound: 1 });
  const ledger = await s.store.read();
  const index = require("../factory/native-ci-index.cjs");
  const key = index.routeKey(target);
  const grant = (await s.observe()).lifecycle.runnerBudget.grants[index.runnerGrantId(key, 1)];
  assert.equal(ledger.state.nativeCI[key].attempts[1].runId, "123");
  assert.equal(grant.status, "reserved");
  assert.equal(grant.run.runId, "123");
  assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 0);
  assert.deepEqual(await reconcile({ bindWaiting: true }), { ok: false, reason: "HOLD_NATIVE_CI_RUNNING" });
  assert.equal((await s.store.read()).ref, ledger.ref);
});

test("waiting native binding holds on ambiguous, running, unreserved, and stopped PR evidence", async () => {
  const s = await setup();
  const waiting = { ...run, status: "waiting", conclusion: null };
  s.data.request = waiting;
  const reconcile = () => current().reconcileNativeCI({ store: s.store, api: s.nativeAPI, bindWaiting: true });
  const unreserved = await s.store.read();
  assert.equal((await reconcile()).ok, false);
  assert.equal((await s.store.read()).ref, unreserved.ref);

  assert.equal((await s.reserve()).ok, true);
  const reserved = await s.store.read();
  s.data.listed = [waiting, { ...waiting, id: 124 }];
  assert.deepEqual(await reconcile(), { ok: false, reason: "HOLD_NATIVE_CI_DISCOVERY" });
  s.data.listed = undefined;
  s.data.request = { ...waiting, status: "in_progress" };
  assert.deepEqual(await reconcile(), { ok: false, reason: "HOLD_NATIVE_CI_RUNNING" });
  assert.equal((await s.store.read()).ref, reserved.ref);
  await s.store.save({ ...reserved.state, stopped: true }, {}, reserved.ref);
  const stopped = await s.store.read();
  s.data.request = waiting;
  assert.equal((await reconcile()).ok, false);
  assert.equal((await s.store.read()).ref, stopped.ref);
});

test("the native binder rereads waiting status before it binds a nominated run", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  s.data.request = { ...run, status: "waiting", conclusion: null };
  let reads = 0;
  s.data.onAttempt = () =>
    ++reads === 1 ? s.data.request : { ...s.data.request, status: "in_progress" };
  const before = await s.store.read();
  const result = await current().reconcileNativeCI({ store: s.store, api: s.nativeAPI, bindWaiting: true });
  assert.equal(result.ok, false);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("the supervisor refuses ambiguous native history and settles only a latest exact denial", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  markMissedAdmission(s);
  const first = s.data.request;
  s.data.listed = [first, { ...first, id: 124 }];
  const before = await s.store.read();
  const reconcile = () => current().reconcileNativeCI({ store: s.store, api: s.nativeAPI });
  assert.deepEqual(await reconcile(), { ok: false, reason: "HOLD_NATIVE_CI_DISCOVERY" });
  assert.equal((await s.store.read()).ref, before.ref);
  s.data.listed = [{ ...first, head_repository: { ...repo, private: true } }, first];
  assert.deepEqual(await reconcile(), { ok: true, settled: 1 });
  assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 48000);
  assert.equal((await s.authorize()).ok, false);
});

test("the supervisor retries a missed ticket handoff after its CI charge settles", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.bind()).ok, true);
  s.data.request = { ...run, status: "completed", conclusion: "success" };
  s.data.jobs = Object.keys(CI_TIMEOUTS).map((name, i) => ({
    id: 200 + i,
    name,
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:02.000Z",
  }));
  assert.equal((await s.settle()).ok, true);
  const { ref, lifecycle } = await s.observe();
  await s.store.mutateLifecycle(
    { expectedRef: ref, id: s.first.id, mutationId: "fixture-code-released-for-supervisor" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "ci", status: "waiting-ci" } })
  );
  const result = await current().reconcileNativeCI({ store: s.store, api: s.nativeAPI });
  assert.deepEqual(result, { ok: true, settled: 0, advanced: 1 });
  const advanced = await s.observe();
  assert.equal(advanced.lifecycle.phase, "review");
  assert.deepEqual(advanced.lifecycle.consumed, lifecycle.consumed);
});

test("the metered CI settlement switch only removes completed events and provisions periodic recovery", () => {
  const admission = readFileSync(
    path.join(__dirname, "../../.github/workflows/factory-ci-admission.yml"),
    "utf8"
  );
  const pickup = readFileSync(
    path.join(__dirname, "../../.github/workflows/factory-automatic.yml"),
    "utf8"
  );
  assert.match(
    admission,
    /github\.event\.action == 'completed' &&\s*\(vars\.FACTORY_NATIVE_CI_SETTLEMENT != 'supervised'/
  );
  assert.match(admission, /github\.run_attempt == 1/);
  assert.match(admission, /vars\.FACTORY_METERED_COMPLETION != 'reserved'/);
  assert.match(
    pickup,
    /FACTORY_NATIVE_CI_SETTLEMENT: \$\{\{ vars\.FACTORY_NATIVE_CI_SETTLEMENT \}\}/
  );
});

test("a full rerun can catch up a missed previous completion without buying another allowance", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  markMissedAdmission(s);
  s.data.previous = { request: s.data.request, jobs: s.data.jobs };
  s.data.request = { ...run, run_attempt: 2 };
  s.data.jobs = [{ ...s.data.previous.jobs[0], run_attempt: 2, status: "in_progress" }];
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_LEDGER_CHANGED");
  assert.equal((await s.observe()).lifecycle.consumed.runnerMs, 48000);
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_RESERVING");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  assert.equal((await s.bind({ runAttempt: 2 })).ok, true);
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, true);
  assert.deepEqual((await s.observe()).lifecycle.approved, s.first.approved);
});

test("a verified late gate overrun retains its reserve and blocks later CI", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  const initial = await s.observe();
  markMissedAdmission(s);
  s.data.jobs[0].completed_at = "2026-11-29T21:10:00.000Z";
  s.data.jobs[3].started_at = s.data.jobs[0].completed_at;
  s.data.jobs[3].completed_at = "2026-11-29T21:10:03.000Z";
  assert.equal((await s.settle()).reason, "HOLD_RUNNER_OVERRUN");
  const overrun = await s.observe();
  assert.equal(overrun.lifecycle.reserved.runnerMs, initial.lifecycle.reserved.runnerMs);
  assert.equal(overrun.lifecycle.consumed.runnerMs, 0);
  const record = Object.values(overrun.lifecycle.runnerBudget.grants)[0];
  assert.equal(record.status, "overrun");
  assert.equal(record.actualRunnerMs, 603000);
  assert.equal((await s.settle()).reason, "HOLD_RUNNER_OVERRUN");
  assert.equal((await s.observe()).ref, overrun.ref);
  s.data.request = { ...run, run_attempt: 2 };
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_PREVIOUS_ATTEMPT");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
});

test("forged and concurrent stopped recovery cannot create a historical binding", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  markMissedAdmission(s);
  const initial = await s.store.read();
  assert.equal((await s.store.settleMissedNativeAdmission({})).ok, false);
  assert.equal((await s.store.read()).ref, initial.ref);
  s.data.onJobs = async () => {
    s.data.onJobs = null;
    await s.store.save({ ...initial.state, stopped: true }, {}, initial.ref);
  };
  assert.equal((await s.settle()).ok, false);
  const after = await s.store.read();
  assert.equal(after.state.stopped, true);
  assert.deepEqual(Object.values(after.state.nativeCI)[0].attempts, {});
});

function workflowFile() {
  return readFileSync(path.join(__dirname, "../../.github/workflows/factory-ci.yml"), "utf8");
}

function workflowBlob(file) {
  const bytes = Buffer.from(file.replace(/\r\n/g, "\n"));
  return createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
}

test("the normal CI template binds its ticket grant and holds a source that masks the admission environment", async () => {
  const file = workflowFile();
  const actual = workflowBlob(file);
  const masked = workflowBlob(file.replace("'factory-pr-quota-ci-admission'", "'factory-bootstrap-ci-off'"));
  assert.notEqual(actual, masked);
  const s = await setup();
  assert.equal((await s.reserve(s.first, { ...target, workflowBlob: masked })).reason, "HOLD_CI_PROVENANCE");
  assert.equal((await s.reserve(s.first, { ...target, workflowBlob: actual })).ok, true);
  assert.equal((await s.bind()).ok, true);
  const reserved = await s.observe();
  s.data.workflowBlob = masked;
  assert.equal((await s.authorize()).reason, "HOLD_CI_AUTHORIZATION");
  assert.equal((await s.observe()).ref, reserved.ref);
  s.data.workflowBlob = actual;
  assert.equal((await s.authorize()).ok, true);
});

test("the actual workflow puts both heavy jobs and the required success behind an exact attempt", () => {
  const file = workflowFile();
  assert.equal(workflowBlob(file), CI_WORKFLOW_BLOB);
  const definition = load(file);
  const jobs = file.split(/\r?\n(?=  [a-z_]+:)/);
  const bootstrapBase = "fcca996cafa06f5bc2876f348b7742877c98eb26";
  const ownerRepository = { id: 1453935262, private: false };
  const owner = {
    repository: "haideearus/cypress-realworld-app",
    repository_id: String(ownerRepository.id),
    actor: "haideearus",
    actor_id: "101267861",
    triggering_actor: "haideearus",
    run_attempt: 1,
  };
  const bootstrapPR = {
    ...owner, event_name: "pull_request", ref: "refs/pull/347/merge", base_ref: "main",
    head_ref: "factory-calibration/p12-queue-disabled-20261202",
    event: { repository: ownerRepository, pull_request: {
      number: 347, base: { repo: ownerRepository, sha: bootstrapBase }, head: { repo: ownerRepository },
    } },
  };
  const bootstrapPush = {
    ...owner, event_name: "push", ref: "refs/heads/main", sha: head,
    event: { repository: ownerRepository, before: bootstrapBase, after: head,
      head_commit: { message: "Stage P12 disabled queue trial [factory-bootstrap-ci]" } },
  };
  const factoryPush = {
    ...bootstrapPush, actor: "haideearus-software-factory[bot]", actor_id: "356310548",
    triggering_actor: "haideearus-software-factory[bot]",
    event: { ...bootstrapPush.event, before: "a".repeat(40), forced: false, head_commit: { message: "Ordinary repair" } },
  };
  const factoryPR = {
    ...bootstrapPR, actor: factoryPush.actor, actor_id: factoryPush.actor_id,
    triggering_actor: factoryPush.actor, head_ref: "agent/factory-51", ref: "refs/pull/41/merge",
    event: { ...bootstrapPR.event, pull_request: { ...bootstrapPR.event.pull_request, number: 41 } },
  };
  const evaluateEnvironment = (value, github, mode) => runInNewContext(value.slice(3, -2), {
    github, vars: { FACTORY_LIFECYCLE_MODE: mode }, toJSON: JSON.stringify,
    format: (text, arg) => text.replace("{0}", arg),
    startsWith: (text, prefix) => String(text).startsWith(prefix),
    contains: (text, marker) => String(text).toLowerCase().includes(marker.toLowerCase()),
  });
  assert.equal(evaluateEnvironment(definition.env.FACTORY_PROTECTED_CI, factoryPush, "legacy"), true);
  assert.equal(evaluateEnvironment(definition.env.FACTORY_PROTECTED_CI, factoryPR, "legacy"), true);
  for (const [name, role] of Object.entries({
    admission: "admission", app: "app", discovery_image: "discovery", verify: "verify",
  })) {
    const value = definition.jobs[name].environment.name;
    assert.equal(evaluateEnvironment(value, factoryPush, "runner-time"), "factory-pr-quota-ci-" + role);
    assert.equal(evaluateEnvironment(value, factoryPush, "legacy"), "factory-pr-quota-rerun-denied");
    assert.equal(evaluateEnvironment(value, factoryPR, "runner-time"), "factory-pr-quota-ci-" + role);
    for (const mode of ["", "legacy"])
      assert.equal(evaluateEnvironment(value, factoryPR, mode), "factory-pr-quota-rerun-denied");
    const marked = { ...factoryPush, event: bootstrapPush.event };
    assert.equal(evaluateEnvironment(value, marked, "legacy"), "factory-pr-quota-rerun-denied");
    assert.equal(evaluateEnvironment(value, { ...factoryPush, run_attempt: 2 }, "runner-time"), "factory-pr-quota-rerun-denied");
  }
  const scopedTimeouts = { app: 15, discovery_image: 17 };
  for (const [name, timeout] of Object.entries(CI_TIMEOUTS)) {
    const job = jobs.find((block) => block.startsWith("  " + name + ":"));
    const value = definition.jobs[name]["timeout-minutes"];
    if (Object.hasOwn(scopedTimeouts, name)) {
      assert.match(value, /^\$\{\{[\s\S]+\}\}$/);
      const evaluate = (github, mode) => runInNewContext(value.slice(3, -2), {
        github, vars: { FACTORY_LIFECYCLE_MODE: mode }, toJSON: JSON.stringify,
        contains: (text, marker) => String(text).toLowerCase().includes(marker.toLowerCase()),
      });
      assert.equal(evaluate(bootstrapPR, ""), scopedTimeouts[name]);
      assert.equal(evaluate(bootstrapPush, "legacy"), scopedTimeouts[name]);
      assert.equal(evaluate(bootstrapPR, "runner-time"), timeout);
      assert.equal(evaluate(bootstrapPush, "runner-time"), timeout);
      assert.equal(evaluate({ ...bootstrapPR, head_ref: "agent/factory-10" }, ""), timeout);
      assert.equal(evaluate({ ...bootstrapPush, run_attempt: 2 }, ""), timeout);
    } else {
      assert.equal(value, timeout);
    }
    assert.match(job, /runs-on: ubuntu-latest/);
    assert.doesNotMatch(job, /continue-on-error:/);
  }
  assert.match(file, /upload-artifact[^\n]*\n\s*if: [^\n]*FACTORY_LIFECYCLE_MODE/);
  for (const name of ["app", "discovery_image"]) {
    const job = jobs.find((block) => block.startsWith("  " + name + ":"));
    assert.match(job, /needs:\s+admission/);
    assert.match(
      job,
      /needs\.admission\.outputs\.attempt == format\('\{0\}', github\.run_attempt\)/
    );
    assert.match(job, /needs\.admission\.outputs\.allowed == 'true'/);
  }
  const gate = jobs.find((block) => block.startsWith("  admission:"));
  assert.match(gate, /permissions:[\s\S]*actions: read/);
  assert.match(gate, /repository\.default_branch/);
  // The runner environment may match PR metadata before assignment. Its
  // checker must still use only protected main and never read PR-controlled source.
  const gateSteps = gate.slice(gate.indexOf("\n    steps:\n"));
  assert.doesNotMatch(gateSteps, /(?:pull_request\.head|head_sha|secrets\.)/);
  const verify = jobs.find((block) => block.startsWith("  verify:"));
  assert.match(verify, /needs: \[admission, app, discovery_image\]/);
  assert.match(verify, /needs\.app\.outputs\.completed_attempt/);
  assert.match(verify, /needs\.discovery_image\.outputs\.completed_attempt/);
  assert.match(verify, /needs\.admission\.outputs\.attempt/);
  assert.match(
    verify,
    /\[\[ "\$APP_RESULT" == success && "\$DISCOVERY_IMAGE_RESULT" == success \]\]/
  );
});

test("partial rerun holds and a full rerun receives a fresh grant against the same balance", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.bind()).ok, true);
  s.data.request = { ...run, status: "completed" };
  s.data.jobs = ["admission", "app", "discovery_image", "verify"].map((name, i) => ({
    id: 200 + i,
    name,
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:02.000Z",
  }));
  assert.equal((await s.settle()).ok, true);
  assert.equal((await s.settle()).ok, true);
  s.data.request = { ...run, run_attempt: 2 };
  s.data.jobs = [{ ...s.data.jobs[1], run_attempt: 2, status: "in_progress" }];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_REQUIRES_FULL_RERUN");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  s.data.jobs = [{ ...s.data.jobs[0], name: "admission" }];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_RESERVING");
  assert.equal((await s.bind({ runAttempt: 2 })).ok, true);
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, true);
  const balance = (await s.observe()).lifecycle;
  assert.equal(balance.consumed.runnerMs, 8000);
  assert.equal(Object.keys(balance.runnerBudget.grants).length, 2);
});

test("an observation CI rerun reserves against its original budget only after current native proof", async () => {
  const s = await setup({ observationProfile: true });
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.bind()).ok, true);
  s.data.request = { ...run, status: "completed" };
  s.data.jobs = ["admission", "app", "discovery_image", "verify"].map((name, i) => ({
    id: 200 + i,
    name,
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:02.000Z",
  }));
  assert.equal((await s.settle()).ok, true);

  // Load a historical observation root as it would appear after CI attempt one.
  // The protected observation admission fixture exercises creation of this origin.
  const snapshot = await s.store.read();
  const { lifecycle } = await s.observe();
  lifecycle.observationOrigin = {
    key: c.hash("fingerprint fixture"),
    id: "c2d90187-9d45-4f34-996e-b60832398017",
    scopeDigest: c.hash("immutable observation scope fixture"),
  };
  c.validateLifecycle(lifecycle);
  const pointer = snapshot.state.lifecycleIndex[lifecycle.id];
  pointer.digest = c.hash(lifecycle);
  await s.store.save(snapshot.state, { [pointer.path]: c.json(lifecycle) }, snapshot.ref);
  const before = (await s.store.read()).ref;

  s.data.request = { ...run, run_attempt: 2 };
  const gate = { ...s.data.jobs[0], run_attempt: 2, status: "in_progress" };
  s.data.jobs = [gate];
  let reads = 0;
  s.data.onJobs = () => {
    if (++reads === 2) s.data.jobs = [{ ...gate, name: "app" }];
  };
  assert.equal((await s.bind({ runAttempt: 2 })).ok, false);
  assert.equal(reads, 2);
  assert.equal((await s.store.read()).ref, before);
  s.data.onJobs = null;
  s.data.jobs = [gate];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_RESERVING");
  assert.equal((await s.bind({ runAttempt: 2 })).ok, true);
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, true);
  const next = (await s.observe()).lifecycle;
  assert.equal(next.id, lifecycle.id);
  assert.deepEqual(next.approved, lifecycle.approved);
  assert.deepEqual(next.consumed, lifecycle.consumed);
  assert.equal(Object.keys(next.runnerBudget.grants).length, 2);
});
