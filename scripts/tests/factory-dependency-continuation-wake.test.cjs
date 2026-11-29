const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { fixture } = require("./helpers/event-fixtures.cjs");
const c = require("../factory/wake-contract.cjs");
const { criteria } = require("../factory/dependency-contract.cjs");
const { handleWake } = require("../factory/wake-controller.cjs");

const continuationKinds = [
  "dependency-review-continuation",
  "dependency-ci-continuation",
  "dependency-ci-retry",
];

function continuationSignal(kind, base) {
  return {
    kind,
    lane: "dependency",
    number: 232,
    head: "d".repeat(40),
    criteriaHash: criteria(232),
    revision: base,
    sourceRun: "2320",
    sourceAttempt: 1,
    actor: { login: c.BOT, id: c.BOT_ID },
  };
}

test("a completed stage for PR #232 can be represented as one exact dependency continuation", () => {
  const { context } = fixture();
  const keys = continuationKinds.map((kind) => {
    const signal = continuationSignal(kind, context.workflowSha);
    assert.equal(c.validateSignal(signal), signal);
    assert.equal(c.isDependencyCI(signal), true);
    assert.equal(c.isDependencyContinuation(signal), true);
    assert.throws(() => c.validateSignal({ ...signal, lane: "app" }), /Invalid typed wake/);
    assert.throws(() => c.validateSignal({ ...signal, revision: "main" }), /Invalid typed wake/);
    return c.sourceKey(signal);
  });
  assert.equal(new Set(keys).size, keys.length);
});

function completedStage(t, options = {}) {
  const s = fixture();
  s.context.event = s.run.event = "workflow_run";
  const signal = continuationSignal("dependency-ci-continuation", s.context.workflowSha);
  const actor = { ...signal.actor, type: "Bot" };
  const previous = {
    ...s.run,
    id: Number(signal.sourceRun),
    workflow_id: 81,
    path: `.github/workflows/${c.LANES.dependency}`,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "failure",
    actor,
    triggering_actor: actor,
  };
  s.event = { repository: previous.repository, action: "completed", workflow_run: previous };
  s.ledger.state.grants.previous = {
    id: "previous",
    status: "finished",
    ticket: 232,
    runId: signal.sourceRun,
    runAttempt: 1,
  };
  const request = s.api.request;
  s.api.request = (method, route, body) => {
    if (method === "GET" && route.endsWith(`/actions/workflows/${c.LANES.dependency}`))
      return { id: previous.workflow_id, path: previous.path };
    if (method === "GET" && route.endsWith("/actions/runs/2320/attempts/1")) return previous;
    if (method === "GET" && route.endsWith("/actions/runs/60/attempts/1"))
      return { ...s.run, id: 60, head_sha: options.activeHead ?? s.context.workflowSha };
    if (method === "GET" && route.endsWith("/actions/runs/801/attempts/1"))
      return { ...s.run, id: 801, event: "schedule", created_at: new Date().toISOString() };
    return request(method, route, body);
  };
  const load = Module._load;
  const find = t.mock.fn(async () => signal);
  t.mock.method(Module, "_load", function (id, ...args) {
    return id === "./dependency-continuation.cjs"
      ? { findContinuation: find }
      : load.call(this, id, ...args);
  });
  return { ...s, signal, find };
}

test("a finished dependency parent dispatches the exact next stage once without a new reservation", async (t) => {
  const s = completedStage(t);
  const result = await handleWake(s);
  assert.equal(result.outcome, "dispatched");
  assert.deepEqual(s.store.state.receipts[result.receiptId].signal, s.signal);
  assert.equal((await handleWake(s)).outcome, "duplicate");
  assert.equal(s.dispatches.length, 1);
  assert.deepEqual(Object.keys(s.ledger.state.grants), ["previous"]);
  assert.equal(s.ledger.writes, 0);
});

test("the current worker can retain a continuation while an older worker keeps the registry readable", async (t) => {
  for (const older of [false, true]) {
    await t.test(older ? "older worker" : "current worker", async (subtest) => {
      const s = completedStage(subtest, { activeHead: older ? "e".repeat(40) : undefined });
      s.ledger.state.active = { ticket: 60, runId: "60", runAttempt: 1 };
      const result = await handleWake(s);
      assert.equal(result.outcome, "busy");
      assert.equal(s.dispatches.length, 0);
      if (older) assert.deepEqual(s.store.state.receipts, {});
      else assert.equal(s.store.state.receipts[result.receiptId].status, "pending");
    });
  }
});

test("an unreleased dependency stage does not ask for a continuation", async (t) => {
  const s = completedStage(t);
  s.ledger.state.grants.previous.status = "reserved";
  assert.equal((await handleWake(s)).outcome, "ignored");
  assert.equal(s.find.mock.callCount(), 0);
  assert.equal(s.dispatches.length, 0);
});

test("a scheduled wake admits a retained continuation before unstarted work", async (t) => {
  const s = completedStage(t);
  const earlier = c.createWake({
    signal: {
      ...s.signal,
      kind: "dependency-ci",
      number: 236,
      criteriaHash: criteria(236),
      sourceRun: "2360",
    },
    producer: {
      runId: s.context.runId,
      runAttempt: 1,
      workflowSha: s.context.workflowSha,
      actor: { login: c.OWNER, id: c.OWNER_ID },
      event: s.context.event,
    },
  });
  s.store.state.receipts[earlier.id] = earlier;
  s.ledger.state.active = { ticket: 60, runId: "60", runAttempt: 1 };
  const pending = await handleWake(s);
  assert.equal(pending.outcome, "busy");
  s.ledger.state.active = null;
  s.context = { ...s.context, event: "schedule", runId: "801" };
  const verify = t.mock.method(
    require("../factory/trusted-wake.cjs"),
    "verifySource",
    async () => {}
  );
  const resumed = await handleWake(s);
  assert.equal(resumed.outcome, "dispatched");
  assert.equal(resumed.receiptId, pending.receiptId);
  assert.equal(verify.mock.callCount(), 1);
  assert.deepEqual(verify.mock.calls[0].arguments[1], s.signal);
  assert.equal(s.store.state.receipts[earlier.id].status, "pending");
  assert.equal(s.dispatches.length, 1);
});

test("an unfinished merge keeps a continuation pending until it is reconciled", async (t) => {
  const s = completedStage(t);
  s.ledger.state.tickets[259] = { merge: { status: "intent" } };
  const pending = await handleWake(s);
  assert.equal(pending.outcome, "busy");
  assert.equal(s.store.state.receipts[pending.receiptId].status, "pending");
  assert.equal(s.dispatches.length, 0);
  s.context = { ...s.context, event: "schedule", runId: "801" };
  assert.equal((await handleWake(s)).outcome, "merge_intent_pending");
  s.ledger.state.tickets[259].merge.status = "merged";
  t.mock.method(require("../factory/trusted-wake.cjs"), "verifySource", async () => {});
  assert.equal((await handleWake(s)).receiptId, pending.receiptId);
  assert.equal(s.dispatches.length, 1);
});

test("a proven stale retained continuation is retired after one verification", async (t) => {
  const s = completedStage(t);
  s.ledger.state.active = { ticket: 60, runId: "60", runAttempt: 1 };
  const pending = await handleWake(s);
  assert.equal(pending.outcome, "busy");
  s.ledger.state.active = null;
  s.context = { ...s.context, event: "schedule", runId: "801" };
  const verify = t.mock.method(require("../factory/trusted-wake.cjs"), "verifySource", async () => {
    throw new c.StaleWakeSource("Compatibility PR advanced");
  });
  assert.equal((await handleWake(s)).outcome, "idle");
  assert.equal(s.store.state.receipts[pending.receiptId].status, "observed");
  assert.equal((await handleWake(s)).outcome, "idle");
  assert.equal(verify.mock.callCount(), 1);
  assert.equal(s.dispatches.length, 0);
});
