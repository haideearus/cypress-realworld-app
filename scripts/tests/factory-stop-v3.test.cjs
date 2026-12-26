const test = require("node:test");
const assert = require("node:assert/strict");
const fixtures = require("./helpers/lifecycle-fixture.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const {
  CI_WORKFLOW,
  CI_WORKFLOW_BLOB,
  CI_CLEANUP_MS,
  CI_TIMEOUTS,
} = require("../factory/native-ci-index.cjs");
const { reserveExpectedCI, bindNativeCI } = require("../factory/ci-admission.cjs");
const {
  initializeRunnerBudget,
  reserveStage,
  bindRunnerGrant,
} = require("../factory/resource-policy.cjs");

const head = "a".repeat(40);
const workflowSha = "b".repeat(40);
const repo = { id: 100, full_name: "haideearus/cypress-realworld-app" };
const target = {
  event: "pull_request",
  head,
  headBranch: "agent/ticket",
  pullRequest: 18,
  repositoryId: "100",
  actorId: "900",
  workflowSha,
  workflowBlob: CI_WORKFLOW_BLOB,
};
const pr = {
  number: 18,
  state: "open",
  head: { sha: head, ref: target.headBranch, repo },
  base: { ref: "main", repo },
};
const ciRun = {
  id: 123,
  run_attempt: 1,
  status: "in_progress",
  event: target.event,
  head_sha: head,
  head_branch: target.headBranch,
  workflow_id: 42,
  path: CI_WORKFLOW,
  repository: repo,
  head_repository: repo,
  actor: { id: 900 },
  triggering_actor: { id: 900 },
  pull_requests: [pr],
};
const workerRun = {
  ...ciRun,
  id: 456,
  event: "workflow_dispatch",
  workflow_id: 47,
  path: ".github/workflows/factory-automatic.yml",
};

async function setup({ worker = false, terminalOnCancel = true } = {}) {
  const plain = (key, timeoutMinutes = 1, cleanupMs = 1000) => ({
    key,
    timeoutMinutes,
    cleanupMs,
    recordsTokens: false,
  });
  const profile = {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 12000000,
    reviewReserveMs: 61000,
    evidenceDigest: c.hash("stop fixture"),
    jobs: {
      ci: Object.entries(CI_TIMEOUTS).map(([key, minutes]) => plain(key, minutes, CI_CLEANUP_MS)),
      code: [plain("code")],
      review: [plain("review")],
      merge: [plain("merge")],
    },
  };
  const { store } = await fixtures.setup({
    selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }),
  });
  const root = initializeRunnerBudget(fixtures.lifecycle(), profile);
  await fixtures.admit(store, root);
  const initial = await store.read();
  await store.save({ ...initial.state, stopped: false }, {}, initial.ref);

  const data = { ci: structuredClone(ciRun), worker: structuredClone(workerRun), requests: [] };
  const api = {
    async request(method, path) {
      data.requests.push({ method, path });
      if (path === ROOT + "/git/ref/heads/main") return { object: { sha: workflowSha } };
      if (path === ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + workflowSha)
        return { type: "file", path: CI_WORKFLOW, sha: CI_WORKFLOW_BLOB };
      if (path === ROOT + "/pulls/18") return pr;
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?")) {
        const status = new URL("https://api.github.com" + path).searchParams.get("status");
        return {
          workflow_runs:
            !data.omitActiveCI && data.ci.status === status ? [structuredClone(data.ci)] : [],
        };
      }
      if (path === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: 42, path: CI_WORKFLOW, state: "active" };
      if (path === ROOT + "/actions/workflows/factory-automatic.yml")
        return { id: 47, path: workerRun.path, state: "active" };
      for (const kind of ["ci", "worker"]) {
        const run = data[kind];
        const rootPath = ROOT + "/actions/runs/" + run.id;
        if (method === "GET" && path === rootPath + "/attempts/1") return structuredClone(run);
        if (method === "GET" && path === rootPath)
          return structuredClone(data[kind + "Latest"] || run);
        if (
          method === "POST" &&
          (path === rootPath + "/cancel" || path === rootPath + "/force-cancel")
        ) {
          assert.equal(
            (await store.read()).state.stopped,
            true,
            "durable stop must precede cancel"
          );
          if (terminalOnCancel) run.status = "completed";
          return null;
        }
      }
      throw Error("Unexpected isolated GitHub route: " + method + " " + path);
    },
  };
  assert.equal((await reserveExpectedCI({ store, api, lifecycleId: root.id, target })).ok, true);
  assert.equal((await bindNativeCI({ store, api, runId: "123", runAttempt: 1 })).ok, true);

  if (worker) {
    const grantId = "worker-fixture";
    const identity = {
      workflowPath: workerRun.path,
      workflowSha,
      head,
      requestKey: grantId,
    };
    const current = await store.read();
    await store.mutateLifecycle(
      { expectedRef: current.ref, id: root.id, mutationId: "reserve-worker" },
      ({ lifecycle }) => ({
        lifecycle: reserveStage({ lifecycle, phase: "code", grantId, identity }).lifecycle,
      })
    );
    const reserved = await store.read();
    await store.mutateLifecycle(
      { expectedRef: reserved.ref, id: root.id, mutationId: "bind-worker" },
      ({ lifecycle }) => ({
        lifecycle: {
          ...bindRunnerGrant(lifecycle, grantId, { ...identity, runId: "456", runAttempt: 1 }),
          status: "running",
        },
        activeTickets: {
          [root.id]: { lifecycleId: root.id, grantId, runId: "456", runAttempt: 1 },
        },
      })
    );
  }
  data.requests.length = 0;
  let now = 0;
  return {
    store,
    api,
    root,
    data,
    control(options = {}) {
      const { ownerControl } = require("../factory/stop.cjs");
      return ownerControl({
        store,
        api,
        actor: "haideearus",
        clock: () => now,
        sleep: async (ms) => {
          now += ms;
        },
        started: 0,
        ...options,
      });
    },
    cancels() {
      return data.requests.filter((r) => r.method === "POST").map((r) => r.path);
    },
  };
}

test("v3 owner stop persists before cancelling both exact attempts and preserves balances and slot", async () => {
  const f = await setup({ worker: true });
  const before = (await f.store.load(f.root.id)).lifecycle;
  const result = await f.control({ execute: true });
  assert.equal(result.stopped, true);
  assert.equal(result.withinMinute, true);
  assert.deepEqual(result.terminalRunIds, [123, 456]);
  assert.deepEqual(f.cancels().sort(), [
    ROOT + "/actions/runs/123/cancel",
    ROOT + "/actions/runs/456/cancel",
  ]);
  assert.equal((await f.store.read()).state.stopped, true);
  assert.deepEqual((await f.store.load(f.root.id)).lifecycle, before);
  assert.equal(Object.keys((await f.store.read()).state.activeTickets).length, 1);
  await assert.rejects(f.control({ execute: true, resume: true }), /worker slot/i);
});

test("v3 stop cancels exact active CI even when an unrelated unsent reservation cannot yet be retired", async () => {
  const f = await setup();
  const snapshot = await f.store.read();
  const { lifecycle } = await f.store.load(f.root.id, snapshot);
  const { claimStage, selectNextStage } = require("../factory/lifecycle-engine.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const grantId = "before-stop-unsent";
  const selection = selectNextStage({
    state: snapshot.state,
    queue: [lifecycle],
    now: "2026-11-30T00:00:00.000Z",
  });
  assert.equal(
    (
      await claimStage({
        store: f.store,
        selection,
        expectedRef: snapshot.ref,
        grantId,
        identity: { workflowPath: STAGE_WORKFLOW, workflowSha, head, requestKey: grantId },
      })
    ).ok,
    true
  );
  f.store.withdrawUnsentStage = async () => {
    throw Error("Simulated ledger write unavailable");
  };
  const result = await f.control({ execute: true });
  assert.equal(result.durableStop, true);
  assert.equal(result.stopped, false);
  assert.equal(result.pendingDispatch, true);
  assert.deepEqual(result.terminalRunIds, [123]);
  assert.deepEqual(f.cancels(), [ROOT + "/actions/runs/123/cancel"]);
  assert.equal(
    (await f.store.load(f.root.id)).lifecycle.runnerBudget.grants[grantId].status,
    "reserved"
  );
});

test("v3 preview is read-only, validates owner and reports bound active CI", async () => {
  const f = await setup();
  const before = (await f.store.read()).ref;
  const preview = await f.control();
  assert.equal(preview.preview, true);
  assert.deepEqual(preview.runIds, [123]);
  assert.equal(preview.stopped, false);
  await assert.rejects(f.control({ actor: "untrusted", execute: true }), /owner/i);
  assert.equal((await f.store.read()).ref, before);
  assert.deepEqual(f.cancels(), []);
});

test("v3 stop will not cancel a later rerun of the exact native workflow", async () => {
  const f = await setup();
  f.data.ciLatest = { ...f.data.ci, run_attempt: 2 };
  const result = await f.control({ execute: true });
  assert.equal(result.stopped, false);
  assert.equal(result.durableStop, true);
  assert.deepEqual(result.pendingRunIds, [123]);
  assert.deepEqual(f.cancels(), []);
  assert.ok(f.data.requests.some((request) => request.path === ROOT + "/actions/runs/123"));
});

test("v3 stop and resume fail closed for an unrelated workflow posing as a bound attempt", async () => {
  const f = await setup();
  f.data.ci.workflow_id = 47;
  const result = await f.control({ execute: true });
  assert.equal(result.stopped, false);
  assert.deepEqual(result.pendingRunIds, [123]);
  assert.deepEqual(f.cancels(), []);
  await assert.rejects(f.control({ execute: true, resume: true }), /unverified|active/i);
});

test("v3 stop sends at most one cancel and one force-cancel per exact attempt", async () => {
  const f = await setup({ terminalOnCancel: false });
  const result = await f.control({ execute: true });
  assert.equal(result.stopped, false);
  assert.equal(result.durableStop, true);
  assert.deepEqual(result.pendingRunIds, [123]);
  assert.deepEqual(f.cancels(), [
    ROOT + "/actions/runs/123/cancel",
    ROOT + "/actions/runs/123/force-cancel",
  ]);
});

test("v3 resume after exact terminal CI evidence retains its held runner grant", async () => {
  const f = await setup();
  const before = (await f.store.load(f.root.id)).lifecycle;
  await f.control({ execute: true });
  assert.equal((await f.control({ resume: true })).preview, true);
  const result = await f.control({ execute: true, resume: true });
  assert.equal(result.resumed, true);
  assert.equal((await f.store.read()).state.stopped, false);
  assert.deepEqual((await f.store.load(f.root.id)).lifecycle.reserved, before.reserved);
});

test("a fresh stop racing v3 resume leaves the newer durable stop in place", async () => {
  const f = await setup();
  await f.control({ execute: true });
  const original = f.store.save.bind(f.store);
  f.store.save = async (state, files, ref) => {
    if (!state.stopped) await original({ ...state, stopped: true }, {}, ref);
    return original(state, files, ref);
  };
  await assert.rejects(f.control({ execute: true, resume: true }), /changed/i);
  assert.equal((await f.store.read()).state.stopped, true);
});

test("v3 stops the worker and active CI before reading older unavailable CI roots", async () => {
  const f = await setup({ worker: true });
  const ghost = "lc-" + c.hash("historical fixture");
  const beforeRead = f.store.read.bind(f.store);
  const beforeLoad = f.store.load.bind(f.store);
  f.store.read = async () => {
    const loaded = await beforeRead();
    if (!loaded.state.stopped) return loaded;
    const route = Object.values(loaded.state.nativeCI)[0];
    loaded.state.nativeCI = {
      older: {
        ...route,
        lifecycleId: ghost,
        attempts: { 1: { ...route.attempts[1], runId: "999" } },
      },
      ...loaded.state.nativeCI,
    };
    return loaded;
  };
  let observedHistory;
  f.store.load = async (id, snapshot) => {
    if (id !== ghost) return beforeLoad(id, snapshot);
    observedHistory ??= f.cancels().slice();
    throw Error("historical fixture is unreadable");
  };
  const result = await f.control({ execute: true });
  assert.deepEqual(observedHistory, [
    ROOT + "/actions/runs/456/cancel",
    ROOT + "/actions/runs/123/cancel",
  ]);
  assert.equal(result.durableStop, true);
  assert.deepEqual(result.pendingRunIds, [999]);
});

test("absence from startup active inventory is never terminal proof", async () => {
  const f = await setup();
  f.data.omitActiveCI = true;
  const result = await f.control({ execute: true });
  assert.equal(result.stopped, true);
  assert.deepEqual(f.cancels(), [ROOT + "/actions/runs/123/cancel"]);
  assert.ok(f.data.requests.some((r) => r.path.includes("/factory-ci.yml/runs?status=")));
});

test("an ambiguous squash is reported and fences owner resume until reconciled", async () => {
  const f = await setup();
  const before = await f.store.read();
  const item = {
    ticketId: f.root.id,
    head,
    base: workflowSha,
    actorId: "900",
    repositoryId: "100",
    profileId: c.hash("release fixture"),
    runnerMs: 1000,
    releaseSha: null,
    resolution: null,
  };
  await f.store.save({ ...before.state, nativeMerges: { 22: item } }, {}, before.ref);
  assert.equal((await f.control()).unresolvedSquash, 1);
  const stop = await f.control({ execute: true });
  assert.equal(stop.durableStop, true);
  assert.equal(stop.stopped, false);
  assert.equal(stop.unresolvedSquash, 1);
  const stopped = await f.store.read();
  for (const execute of [false, true]) {
    const resume = await f.control({ execute, resume: true });
    assert.equal(resume.resumable, false);
    assert.equal(resume.resumed, false);
    assert.equal(resume.unresolvedSquash, 1);
    assert.equal(resume.reason, "V3_SQUASH_RECONCILIATION_REQUIRED");
    assert.equal((await f.store.read()).ref, stopped.ref);
  }
  await f.store.save(
    {
      ...stopped.state,
      nativeMerges: {
        22: {
          ...item,
          resolution: { kind: "unsent", sha: null, evidenceDigest: c.hash("verified fixture") },
        },
      },
    },
    {},
    stopped.ref
  );
  const resume = await f.control({ execute: true, resume: true });
  assert.equal(resume.resumed, true);
  assert.equal(resume.unresolvedSquash, 0);
});

test("the larger state read gets extra latency tolerance without extending any stop or write deadline", () => {
  const { stopRequestTimeout } = require("../factory/stop.cjs");
  const url = new URL("https://api.github.com" + ROOT + "/contents/state.json?ref=" + "a".repeat(40));
  assert.equal(stopRequestTimeout(url, "GET", 0), 10000);
  assert.equal(stopRequestTimeout(url, "GET", 53123.8), 1876);
  assert.equal(stopRequestTimeout(url, "POST", 10), 5000);
  assert.equal(stopRequestTimeout(new URL("https://api.github.com" + ROOT + "/actions/runs"), "GET", 10), 5000);
  assert.throws(() => stopRequestTimeout(url, "GET", 55000), /deadline/);
  assert.throws(() => stopRequestTimeout(url, "GET", NaN), /deadline/);
});
