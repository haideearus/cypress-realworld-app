const test = require("node:test");
const assert = require("node:assert/strict");
const f = require("./helpers/lifecycle-fixture.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const { selectNextStage, claimStage } = require("../factory/lifecycle-engine.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const { controlV3 } = require("../factory/stop-v3.cjs");
const now = Date.parse("2026-11-30T05:00:00.000Z");
const host = "b".repeat(40);
const grantId = "fixture-review";
const job = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: key === "review" });
const profile = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 500000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("review fixture"),
  jobs: { code: [job("code")], ci: [job("ci")], review: [job("review")], merge: [job("merge")] },
};
const marker = {
  workflowId: "12",
  repositoryId: "30",
  actorId: "60",
  workflowBlob: "e".repeat(40),
  nonce: "f".repeat(64),
  requestedAt: new Date(now).toISOString(),
};
async function recordEarlierCodeUsage(store, root) {
  const oldGrant = "already-spent";
  const identity = {
    workflowPath: STAGE_WORKFLOW,
    workflowSha: host,
    head: root.head,
    requestKey: oldGrant,
  };
  const run = { ...identity, runId: "41", runAttempt: 1 };
  const terminalEvidence = {
    run,
    jobs: [
      {
        ...run,
        key: "code",
        jobId: "901",
        status: "completed",
        conclusion: "success",
        startedAt: "2026-11-30T04:59:38.000Z",
        completedAt: "2026-11-30T04:59:42.000Z",
      },
    ],
    evidenceDigest: c.hash("previous code runner timing"),
  };
  const transitions = [
    (lifecycle) =>
      r.reserveStage({ lifecycle, phase: "code", grantId: oldGrant, identity }).lifecycle,
    (lifecycle) => r.bindRunnerGrant(lifecycle, oldGrant, run),
    (lifecycle) => r.settleGrant({ lifecycle, grantId: oldGrant, terminalEvidence }).lifecycle,
  ];
  for (const [index, transition] of transitions.entries()) {
    await store.mutateLifecycle(
      { expectedRef: (await store.read()).ref, id: root.id, mutationId: "previous-usage-" + index },
      ({ lifecycle }) => ({ lifecycle: transition(lifecycle) })
    );
  }
}

async function setup() {
  const s = await f.setup({ selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }) });
  const { store } = s;
  const root = r.initializeRunnerBudget({ ...f.lifecycle("issue:10"), phase: "review" }, profile);
  await f.admit(store, root);
  const seed = await store.read();
  await store.save({ ...seed.state, stopped: false }, {}, seed.ref);
  await recordEarlierCodeUsage(store, root);
  const before = await store.read();
  const selection = selectNextStage({
    state: before.state,
    now: new Date(now).toISOString(),
    queue: [(await store.load(root.id, before)).lifecycle],
  });
  const identity = {
    workflowPath: STAGE_WORKFLOW,
    workflowSha: host,
    head: root.head,
    requestKey: grantId,
  };
  assert.equal(
    (await claimStage({ store, selection, expectedRef: before.ref, grantId, identity, now })).ok,
    true
  );
  return { ...s, root, identity };
}
async function arm({ store, root }, snapshot) {
  return store.mutateLifecycle(
    { expectedRef: snapshot.ref, id: root.id, mutationId: "fixture-arm" },
    ({ lifecycle }) => ({
      lifecycle,
      stageIntent: { ...snapshot.state.stageIntent, dispatch: marker },
    })
  );
}
async function runStop({ store }, { execute = true, resume = false, armed = false } = {}) {
  const requests = [];
  const result = await controlV3({
    api: {
      async request(method, path) {
        requests.push([method, path]);
        if (armed && method === "GET" && path.includes("/actions/workflows/12/runs?"))
          return { total_count: 0, workflow_runs: [] };
        throw Error("Unexpected Actions call");
      },
    },
    store,
    snapshot: await store.read(),
    execute,
    resume,
    clock: () => now,
    sleep: async () => assert.fail("No wait expected"),
    started: now,
    activeWorkflows: [],
  });
  if (armed) {
    assert.equal(requests.length, 1);
    assert.equal(requests[0][0], "GET");
    assert.match(requests[0][1], /\/actions\/workflows\/12\/runs\?/);
  } else assert.deepEqual(requests, []);
  return result;
}
test("owner stop releases definitely unsent review time then resumes the same lifecycle balance", async () => {
  const s = await setup();
  const { store, root } = s;
  const pending = (await store.load(root.id)).lifecycle;
  assert.equal(pending.reviewReserve.runnerMs, 0);
  assert.equal((await runStop(s, { execute: false })).pendingDispatch, true);
  assert.equal((await store.load(root.id)).lifecycle.reserved.runnerMs, 61000);
  const result = await runStop(s);
  assert.equal(result.stopped, true);
  assert.equal(result.pendingDispatch, undefined);
  const { lifecycle } = await store.load(root.id);
  assert.equal(lifecycle.phase, "review");
  assert.equal(lifecycle.status, "queued");
  assert.deepEqual(lifecycle.approved, root.approved);
  assert.equal(pending.consumed.runnerMs, 4000);
  assert.deepEqual(lifecycle.consumed, pending.consumed);
  assert.deepEqual(
    lifecycle.runnerBudget.grants["already-spent"],
    pending.runnerBudget.grants["already-spent"]
  );
  assert.deepEqual(lifecycle.reviewReserve, root.reviewReserve);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.deepEqual(lifecycle.runnerBudget.grants[grantId], {
    ...pending.runnerBudget.grants[grantId],
    status: "unsent",
    unsentReason: "OWNER_STOP",
  });
  assert.equal((await runStop(s, { resume: true })).resumed, true);
  assert.deepEqual((await store.load(root.id)).lifecycle, lifecycle);
});
test("owner stop retains an armed request and its original reservation", async () => {
  const s = await setup();
  await arm(s, await s.store.read());
  const result = await runStop(s, { armed: true });
  assert.equal(result.stopped, false);
  assert.equal(result.pendingDispatch, true);
  assert.deepEqual((await s.store.read()).state.stageIntent.dispatch, marker);
  assert.equal(
    (await s.store.load(s.root.id)).lifecycle.runnerBudget.grants[grantId].status,
    "reserved"
  );
  assert.equal((await runStop(s, { resume: true })).resumed, false);
});
test("arming and recording definite unsent disposition race on the same compare-and-swap", async () => {
  const s = await setup();
  const snapshot = await s.store.read();
  const { reconcileUnsentStage } = require("../factory/lifecycle-recovery.cjs");
  const [armed, disposed] = await Promise.allSettled([
    arm(s, snapshot),
    reconcileUnsentStage({ store: s.store, snapshot, reason: "SOURCE_EVIDENCE_CHANGED" }),
  ]);
  assert.equal(Number(armed.status === "fulfilled") + Number(disposed.value?.ok === true), 1);
  const fresh = await s.store.read();
  const grant = (await s.store.load(s.root.id, fresh)).lifecycle.runnerBudget.grants[grantId];
  if (fresh.state.stageIntent) {
    assert.deepEqual(fresh.state.stageIntent.dispatch, marker);
    assert.equal(grant.status, "reserved");
    assert.equal(
      (
        await reconcileUnsentStage({
          store: s.store,
          snapshot: fresh,
          reason: "SOURCE_EVIDENCE_CHANGED",
        })
      ).reason,
      "HOLD_STAGE_DISPATCH_UNCONFIRMED"
    );
  } else {
    assert.equal(grant.status, "unsent");
  }
});

test("the generic lifecycle mutation cannot forge an unsent result for an armed stage", async () => {
  const s = await setup();
  await arm(s, await s.store.read());
  const snapshot = await s.store.read();
  const { store, root } = s;
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: root.id, mutationId: "forge-refund" },
      ({ lifecycle }) => ({
        lifecycle: r.withdrawUnsentGrant(lifecycle, grantId, "WORKFLOW_REVISION_CHANGED"),
        stageIntent: null,
      })
    ),
    /requires the protected stage transition/
  );
  await assert.rejects(
    store.withdrawUnsentStage({
      expectedRef: snapshot.ref,
      id: root.id,
      grantId,
      reason: "WORKFLOW_REVISION_CHANGED",
    }),
    /Unsent stage evidence changed/
  );
  assert.equal((await store.read()).ref, snapshot.ref);
});

test("a lost unsent-disposition response replays without withdrawing the same time twice", async () => {
  const s = await setup();
  const snapshot = await s.store.read();
  const { ROOT } = require("../factory/github.cjs");
  const { reconcileUnsentStage } = require("../factory/lifecycle-recovery.cjs");
  const attempt = () =>
    reconcileUnsentStage({ store: s.store, snapshot, reason: "WORKFLOW_REVISION_CHANGED" });
  const request = s.api.request.bind(s.api);
  let lost = false;
  s.api.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (!lost && method === "PATCH" && path === ROOT + "/git/refs/heads/factory/state") {
      lost = true;
      throw Error("Simulated lost write acknowledgment");
    }
    return result;
  };
  await assert.rejects(attempt(), /lost write acknowledgment/);
  const committed = await s.store.read();
  assert.equal(committed.state.stageIntent, null);
  assert.equal((await attempt()).replayed, true);
  assert.equal((await s.store.read()).ref, committed.ref);
  const { lifecycle } = await s.store.load(s.root.id);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.reviewReserve.runnerMs, s.root.reviewReserve.runnerMs);
  assert.equal(lifecycle.consumed.runnerMs, 4000);
});
