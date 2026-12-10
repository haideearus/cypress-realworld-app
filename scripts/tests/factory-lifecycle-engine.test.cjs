const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const p = require("../factory/resource-policy.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");

const engine = () => require("../factory/lifecycle-engine.cjs");
const time = "2026-11-30T06:00:00.000Z";
const newHead = "c".repeat(40);
const job = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false });
const profile = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 610000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("p06 fixture"),
  jobs: {
    triage: [job("triage")],
    code: [job("code")],
    ci: [job("ci")],
    review: [job("review")],
    merge: [job("merge")],
  },
};
const root = (n) => p.initializeRunnerBudget(f.lifecycle("issue:" + n), profile);
const identity = (lifecycle, grantId) => ({
  workflowPath: ".github/workflows/factory-model.yml",
  workflowSha: "b".repeat(40),
  head: lifecycle.head,
  requestKey: grantId,
});
async function setup() {
  const s = await f.setup({ selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }) });
  const first = root(10);
  const second = root(11);
  await f.admit(s.store, first);
  await f.admit(s.store, second, "admit-11");
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: first.id, mutationId: "resume-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  return { ...s, first, second };
}

test("one pending dispatch reserves the worker lane across simultaneous wakes", async () => {
  const s = await setup();
  const before = await s.store.read();
  const [one, two] = [s.first, s.second].map((root) =>
    engine().selectNextStage({ state: before.state, now: time, queue: [root] })
  );
  const results = await Promise.all(
    [one, two].map((selection, i) => {
      const grantId = "dispatch-" + (i + 1);
      return engine().claimStage({
        store: s.store,
        selection,
        expectedRef: before.ref,
        grantId,
        identity: identity(i === 0 ? s.first : s.second, grantId),
      });
    })
  );
  assert.equal(results.filter(({ ok }) => ok).length, 1);
  const current = await s.store.read();
  assert.ok(current.state.stageIntent);
  const { lifecycleId } = current.state.stageIntent;
  await assert.rejects(
    () =>
      s.store.mutateLifecycle(
        { expectedRef: current.ref, id: lifecycleId, mutationId: "move-pending-head" },
        ({ lifecycle }) => ({ lifecycle: { ...lifecycle, head: newHead } })
      ),
    /dispatch.*exact stage and head/
  );
  assert.deepEqual(Object.keys(current.state.activeTickets), []);
  assert.equal(
    engine().selectNextStage({ state: current.state, now: time, queue: [s.second] }).reason,
    "WORKER_BUSY"
  );
});

test("an acknowledged stage claim survives one stale read of its parent", async t => {
  const { store, first } = await setup();
  const read = store.read.bind(store);
  const mutate = store.mutateLifecycle.bind(store);
  const before = await read();
  let stale = false;
  t.mock.method(store, "mutateLifecycle", async (...args) => {
    const saved = await mutate(...args);
    stale = true;
    return saved;
  });
  t.mock.method(store, "read", async () => {
    if (!stale) return read();
    stale = false;
    return before;
  });
  const grantId = "dispatch-stale-read";
  const claim = await engine().claimStage({
    store, selection: engine().selectNextStage({ state: before.state, now: time, queue: [first] }),
    expectedRef: before.ref, grantId, identity: identity(first, grantId),
  });
  const current = await read();
  assert.equal(claim.ok, true);
  assert.equal(claim.ref, current.ref);
  assert.equal(current.state.stageIntent.grantId, grantId);
  const { lifecycle } = await store.load(first.id, current);
  assert.deepEqual(Object.keys(lifecycle.runnerBudget.grants), [grantId]);
  assert.equal(lifecycle.consumed.runnerMs, 0);
});

test("a bound attempt owns the slot until proven terminal and next source remains queued", async () => {
  const s = await setup();
  const before = await s.store.read();
  const selection = engine().selectNextStage({
    state: before.state,
    now: time,
    queue: [s.first, s.second],
  });
  const grantId = "dispatch-1";
  const ids = identity(s.first, grantId);
  assert.equal(
    (
      await engine().claimStage({
        store: s.store,
        selection,
        expectedRef: before.ref,
        grantId,
        identity: ids,
      })
    ).ok,
    true
  );
  const run = { ...ids, runId: "907", runAttempt: 1 };
  assert.equal((await engine().bindStage({ store: s.store, grantId, run })).ok, true);
  const owner = (await s.store.read()).state.activeTickets[s.first.id];
  assert.equal(owner.runId, run.runId);
  const incomplete = await engine().releaseSlot({
    store: s.store,
    owner,
    terminalEvidence: null,
    outcome: "passed",
  });
  assert.equal(incomplete.ok, false);
  const receipt = {
    run,
    evidenceDigest: c.hash("trusted receipt"),
    jobs: [
      {
        ...run,
        key: "code",
        jobId: "908",
        status: "completed",
        conclusion: "success",
        startedAt: time,
        completedAt: "2026-11-30T06:00:05.000Z",
      },
    ],
  };
  const done = await engine().releaseSlot({
    store: s.store,
    owner,
    terminalEvidence: receipt,
    outcome: "passed",
    effectsReconciled: true,
  });
  assert.equal(done.ok, true);
  assert.equal(done.lifecycle.status, "waiting-ci");
  const after = await s.store.read();
  assert.equal(
    engine().selectNextStage({ state: after.state, now: time, queue: [done.lifecycle, s.second] })
      .lifecycleId,
    s.second.id
  );
});

test("reviewed evidence is invalid after a head change and approval waiting does not hold the next ticket", () => {
  const { stageOutcome, selectNextStage } = engine();
  const before = { ...root(10), phase: "review", status: "running" };
  const rework = stageOutcome({ lifecycle: before, outcome: "head-changed", head: newHead });
  assert.equal(rework.head, newHead);
  assert.equal(rework.phase, "ci");
  assert.equal(rework.status, "waiting-ci");
  const deployment = stageOutcome({ lifecycle: { ...before, phase: "merge" }, outcome: "passed" });
  assert.equal(deployment.status, "awaiting-production-approval");
  assert.equal(
    selectNextStage({
      state: { ...c.emptyV3(), stopped: false },
      now: time,
      queue: [deployment, root(11)],
    }).lifecycleId,
    root(11).id
  );
});

test("stage overrun is durable and does not free the owner or refund the runner", async () => {
  const s = await setup();
  const snap = await s.store.read();
  const selection = engine().selectNextStage({ state: snap.state, now: time, queue: [s.first] });
  const grantId = "overrun-1";
  const ids = identity(s.first, grantId);
  assert.equal(
    (
      await engine().claimStage({
        store: s.store,
        selection,
        expectedRef: snap.ref,
        grantId,
        identity: ids,
      })
    ).ok,
    true
  );
  const run = { ...ids, runId: "912", runAttempt: 1 };
  const { owner } = await engine().bindStage({ store: s.store, grantId, run });
  const terminalEvidence = {
    run,
    evidenceDigest: c.hash("trusted overrun"),
    jobs: [
      {
        ...run,
        key: "code",
        jobId: "916",
        status: "completed",
        conclusion: "success",
        startedAt: time,
        completedAt: "2026-11-30T06:04:05.000Z",
      },
    ],
  };
  const result = await engine().releaseSlot({
    store: s.store,
    owner,
    terminalEvidence,
    outcome: "passed",
    effectsReconciled: true,
  });
  assert.equal(result.reason, "HOLD_RUNNER_OVERRUN");
  const now = await s.store.read();
  assert.deepEqual(now.state.activeTickets[s.first.id], owner);
  const { lifecycle } = await s.store.load(s.first.id, now);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "overrun");
  assert.ok(lifecycle.reserved.runnerMs > 0);
});
test("a queued root lacking stage allowance does not starve the next eligible ticket", () => {
  const first = { ...root(10), phase: "verify-live" };
  const second = root(11);
  assert.equal(
    engine().selectNextStage({
      state: { ...c.emptyV3(), stopped: false },
      now: time,
      queue: [first, second],
    }).lifecycleId,
    second.id
  );
});

test("a success-shaped response cannot advance a waiting ticket without native CI authority", async () => {
  const s = await setup();
  const loading = await s.store.read();
  await s.store.mutateLifecycle(
    { expectedRef: loading.ref, id: s.first.id, mutationId: "waiting-for-native-ci" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "ci", status: "waiting-ci" } })
  );
  let expected = { ok: false, reason: "HOLD_CI_PENDING" };
  const controller = {
    async ciLifecycle(input) {
      assert.equal(input.lifecycleId, s.first.id);
      assert.equal(input.pullRequest, 18);
      return expected;
    },
  };
  const advance = () =>
    engine().advanceNativeCI({
      store: s.store,
      controller,
      lifecycleId: s.first.id,
      pullRequest: 18,
    });
  assert.equal((await advance()).reason, "HOLD_CI_PENDING");
  expected = { ok: true, head: newHead, runId: "900", runAttempt: 1 };
  assert.equal((await advance()).reason, "HOLD_STAGE_HEAD_CHANGED");
  expected = { ...expected, head: s.first.head };
  const advanced = await advance();
  assert.equal(advanced.reason, "HOLD_CI_EVIDENCE_CHANGED");
  const { lifecycle } = await s.store.load(s.first.id);
  assert.equal(lifecycle.phase, "ci");
  assert.equal(lifecycle.status, "waiting-ci");
});
