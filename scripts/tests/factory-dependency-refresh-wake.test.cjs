const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { fixture, sha } = require("./helpers/event-fixtures.cjs");
const c = require("../factory/wake-contract.cjs");
const { criteria } = require("../factory/dependency-contract.cjs");
const { handleWake } = require("../factory/wake-controller.cjs");

const REPAIR_HEAD = "a157cd416e489c7114534fed82ef2001dc85633b";
const PUSH_ID = 46259264886;
const refresh = {
  kind: "dependency-compatibility-refresh",
  lane: "dependency",
  number: 232,
  head: REPAIR_HEAD,
  revision: sha,
  criteriaHash: criteria(232),
  sourceRun: String(PUSH_ID),
  sourceAttempt: 1,
  actor: { login: c.OWNER, id: c.OWNER_ID },
};

function greenMain(t, candidate = refresh) {
  const s = fixture();
  s.context.event = s.run.event = "workflow_run";
  const ci = {
    ...s.run,
    id: PUSH_ID,
    workflow_id: 71,
    path: ".github/workflows/factory-ci.yml",
    event: "push",
    status: "completed",
    conclusion: "success",
  };
  s.main = sha;
  s.activeMain = sha;
  s.verify = {
    name: "verify",
    run_id: ci.id,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
  };
  s.event = { repository: ci.repository, action: "completed", workflow_run: ci };
  const request = s.api.request;
  s.api.request = async (method, path, body) => {
    if (path.endsWith(`/actions/runs/${PUSH_ID}/attempts/1`)) return ci;
    if (path.endsWith("/actions/workflows/factory-ci.yml")) return { id: 71, path: ci.path };
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: s.main } };
    if (path.endsWith("/actions/runs/60/attempts/1"))
      return { ...s.run, id: 60, head_sha: s.activeMain };
    if (path.endsWith("/actions/runs/801/attempts/1"))
      return { ...s.run, id: 801, event: "schedule", created_at: new Date().toISOString() };
    return request(method, path, body);
  };
  s.api.pages = async () => [s.verify];
  const found = t.mock.fn(async () => candidate);
  const load = Module._load;
  t.mock.method(Module, "_load", function (id, ...args) {
    return id === "./dependency-refresh-wake.cjs"
      ? { findCompatibilityRefresh: found }
      : load.call(this, id, ...args);
  });
  s.found = found;
  return s;
}

test("green main CI targets #232's exact old repair head and current base once", async (t) => {
  const s = greenMain(t);
  const result = await handleWake(s);
  assert.equal(result.outcome, "dispatched");
  assert.equal(result.lane, "dependency");
  assert.deepEqual(s.store.state.receipts[result.receiptId].signal, refresh);
  assert.deepEqual(s.dispatches, [
    { ref: "main", inputs: { wake_id: result.receiptId, preview: false } },
  ]);
  assert.equal((await handleWake(s)).outcome, "duplicate");
  s.found.mock.mockImplementation(async () => ({
    ...refresh,
    number: 223,
    criteriaHash: criteria(223),
  }));
  assert.deepEqual(await handleWake(s), { outcome: "duplicate", receiptId: result.receiptId });
  assert.equal(s.ledger.writes, 0);
  assert.equal(s.dispatches.length, 1);
  assert.throws(() => c.validateSignal({ ...refresh, lane: "app" }), /Invalid typed wake/);
  assert.throws(() => c.validateSignal({ ...refresh, sourceAttempt: 2 }), /Invalid typed wake/);
  assert.throws(() => c.validateSignal({ ...refresh, revision: "main" }), /Invalid typed wake/);
});

test("unverified or outdated main CI cannot ask for a branch refresh", async (t) => {
  const s = greenMain(t);
  s.verify.conclusion = "failure";
  assert.equal((await handleWake(s)).outcome, "ignored");
  s.verify.conclusion = "success";
  s.main = "e".repeat(40);
  assert.equal((await handleWake(s)).outcome, "ignored");
  assert.equal(s.found.mock.callCount(), 0);
  assert.equal(s.dispatches.length, 0);
});

test("a running parent on the previous revision keeps its wake ledger readable", async (t) => {
  const s = greenMain(t);
  s.activeMain = "e".repeat(40);
  s.ledger.state.active = { ticket: 60, runId: "60", runAttempt: 1 };
  assert.deepEqual(await handleWake(s), { outcome: "busy" });
  assert.deepEqual(s.store.state.receipts, {});
  assert.equal(s.dispatches.length, 0);
});

test("one busy slot defers a repaired dependency refresh until a scheduled wake", async (t) => {
  const s = greenMain(t);
  s.ledger.state.active = { ticket: 60, runId: "60", runAttempt: 1 };
  const first = await handleWake(s);
  assert.equal(first.outcome, "busy");
  assert.equal(s.store.state.receipts[first.receiptId].status, "pending");
  assert.equal(s.dispatches.length, 0);
  s.ledger.state.active = null;
  s.context = { ...s.context, event: "schedule", runId: "801" };
  const verified = t.mock.method(
    require("../factory/trusted-wake.cjs"),
    "verifySource",
    async () => {}
  );
  const next = await handleWake(s);
  assert.equal(next.outcome, "dispatched");
  assert.equal(next.receiptId, first.receiptId);
  assert.deepEqual(verified.mock.calls[0].arguments[1], refresh);
  assert.equal(s.dispatches.length, 1);
});

test("green main CI still wakes app pickup when no repaired dependency needs refresh", async (t) => {
  const s = greenMain(t, null);
  const result = await handleWake(s);
  assert.equal(result.outcome, "dispatched");
  assert.equal(result.lane, "app");
  assert.equal(c.isMainQueueCheck(s.store.state.receipts[result.receiptId].signal), true);
});

test("a replay of green main CI cannot hand off to the other lane after selection changes", async (t) => {
  const s = greenMain(t);
  const original = await handleWake(s);
  s.found.mock.mockImplementation(async () => null);
  const replay = await handleWake(s);
  assert.equal(replay.outcome, "duplicate");
  assert.equal(replay.receiptId, original.receiptId);
  assert.equal(s.dispatches.length, 1);
});
