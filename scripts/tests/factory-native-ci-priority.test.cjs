const test = require("node:test");
const assert = require("node:assert/strict");
const { reconcileNativeCI } = require("../factory/ci-admission.cjs");
const { runnerGrantId } = require("../factory/native-ci-index.cjs");
const { PICKUP_WINDOW_MS, pickupWindowStart } = require("../factory/wake-contract.cjs");

// Reproduce the 55 retained routes at the publication of the bank-account PR.
// The "load" stub returns no grants. A route hint alone never authorizes a run.
function fixture() {
  const keys = Array.from({ length: 55 }, (_, i) => String(i).padStart(64, "0"));
  const state = { nativeCI: {}, mutations: {}, stopped: false };
  const id = i => "ticket-" + i;
  const marker = (i, phase, attempt) => phase + "-" + runnerGrantId(keys[i], attempt);
  function set(i, mode) {
    const lifecycleId = id(i);
    const route = state.nativeCI[keys[i]] = {
      lifecycleId,
      target: { event: i % 2 === 0 ? "pull_request" : "push" },
      attempts: {},
    };
    for (const phase of ["reserve", "bind", "settle"])
      for (const attempt of [1, 2]) delete state.mutations[marker(i, phase, attempt)];
    state.mutations[marker(i, "reserve", 1)] = { lifecycleId };
    if (mode === "waiting") return;
    state.mutations[marker(i, "bind", 1)] = { lifecycleId };
    route.attempts[1] = { runId: String(10000 + i) };
    if (mode === "running") return;
    state.mutations[marker(i, "settle", 1)] = { lifecycleId };
    if (mode === "retry") state.mutations[marker(i, "reserve", 2)] = { lifecycleId };
  }
  for (let i = 0; i < keys.length; i++) set(i, "settled");
  const start = pickupWindowStart(Date.UTC(2026, 11, 28, 22, 45));
  async function scan(window, lifecycleIds) {
    const seen = [], calls = [];
    const result = await reconcileNativeCI({
      store: {
        now: () => start + window * PICKUP_WINDOW_MS,
        read: async () => ({ state }),
        async load(key) {
          seen.push(key);
          return { lifecycle: { runnerBudget: { grants: {} } } };
        },
      },
      api: { async request(method) { calls.push(method); throw Error("No API in this test"); } },
      bindWaiting: true,
      lifecycleIds,
    });
    assert.deepEqual(result, { ok: false, reason: "NO_SUPERVISED_NATIVE_CI" });
    assert.deepEqual(calls, []);
    assert.ok(seen.length <= 6);
    assert.equal(new Set(seen).size, seen.length);
    return seen;
  }
  return { id, set, state, scan, marker };
}

test("unbound, bound and retry reservations are checked before settled CI history", async () => {
  const { id, set, scan } = fixture();
  for (const mode of ["waiting", "running", "retry"]) {
    set(52, mode);
    for (let i = 0; i < 11; i++) assert.equal((await scan(i))[0], id(52), mode);
  }
  set(52, "settled");
  set(49, "running");
  assert.equal((await scan(0))[0], id(49), "post-merge CI");
});

test("several outstanding jobs rotate without starving older results", async () => {
  const { id, set, scan } = fixture();
  set(52, "waiting");
  set(53, "running");
  set(54, "retry");
  const history = new Set(), priority = new Set();
  for (let i = 0; i < 11; i++) {
    const batch = await scan(i);
    priority.add(batch[0]);
    batch.forEach(row => history.add(row));
  }
  assert.deepEqual(priority, new Set([id(52), id(53), id(54)]));
  assert.equal(history.size, 55);
});

test("stop, exact scope and mismatched reservation markers cannot widen the scan", async () => {
  const { id, set, scan, marker, state } = fixture();
  const ordinary = await scan(0);
  const outlier = ordinary.includes(id(52)) ? 0 : 52;
  set(outlier, "waiting");
  assert.deepEqual(await scan(0, new Set()), []);
  assert.deepEqual(await scan(0, new Set([id(3)])), [id(3)]);
  const selected = new Set(Array.from({ length: 55 }, (_, i) => id(i)));
  selected.delete(id(outlier));
  assert.ok(!(await scan(0, selected)).includes(id(outlier)));
  state.stopped = true;
  assert.deepEqual(await scan(0), ordinary);
  state.stopped = false;
  state.mutations[marker(outlier, "reserve", 1)].lifecycleId = id(4);
  assert.deepEqual(await scan(0), ordinary);
});
