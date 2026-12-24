const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { hash, json } = require("../factory/lifecycle-contract.cjs");
const {
  checkOwnerMergeReady,
  reserveOwnerPR,
  settleOwnerPR,
  readOwnerPlan,
} = require("../factory/owner-pr-maintenance.cjs");
const evidence = require("../factory/owner-pr-evidence.cjs");
const protection = require("../factory/owner-pr-protection.cjs");

const now = Date.parse("2026-12-23T12:00:00.000Z");
const firstHead = "a".repeat(40);
const secondHead = "b".repeat(40);
const variables = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};

function fixture(t) {
  let head = firstHead;
  let waiting = true;
  let latestAttempt = 1;
  let spent = [0, 0];
  let conclusions = [];
  let version = 0;
  const files = new Map();
  const state = { version: 3, stopped: false, activeTickets: {}, stageIntent: null };
  const getRef = () => version.toString(16).padStart(40, "0");
  const store = {
    now: () => now,
    read: async () => ({ legacy: false, ref: getRef(), state: structuredClone(state) }),
    async readJson(path, ref, digest) {
      assert.equal(ref, getRef());
      if (!files.has(path)) throw Object.assign(Error("Fixture file absent"), { status: 404 });
      if (digest) assert.equal(hash(files.get(path)), digest);
      return JSON.parse(files.get(path));
    },
    async save(_state, records, parent, { beforeRef }) {
      assert.equal(parent, getRef());
      await beforeRef();
      assert.equal(parent, getRef());
      for (const [path, content] of Object.entries(records)) files.set(path, content);
      version++;
      return getRef();
    },
  };
  const settings = { ...variables };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      if (path === `${ROOT}/branches/main/protection/required_status_checks`)
        return {
          strict: true,
          checks: [
            { context: "verify", app_id: 15368 },
            { context: "Factory review gate", app_id: 15368 },
          ],
        };
      if (path === `${ROOT}/actions/cache/usage`)
        return { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 };
      const name = path.split("/").at(-1);
      if (!Object.hasOwn(settings, name))
        throw Object.assign(Error("No variable"), { status: 404 });
      return { name, value: settings[name] };
    },
  };
  t.mock.method(evidence, "readOwnerPR", async (_api, pull, reviewId) => ({
    pull,
    head,
    reviewId,
    base: "c".repeat(40),
    merge: "d".repeat(40),
    tree: "e".repeat(40),
    branch: "codex/maintenance",
    reviewerId: 7,
    reviewDigest: "f".repeat(64),
    workflowBlobs: {
      verify: evidence.specs.verify.workflowBlob,
      review: evidence.specs.review.workflowBlob,
    },
  }));
  t.mock.method(evidence, "readOwnerJob", async (_api, target, kind, runId, status, options) => {
    if (waiting !== (status === "waiting")) return null;
    if (latestAttempt > 1 && (status !== "completed" || options?.accounting !== true)) return null;
    const index = kind === "verify" ? 0 : 1;
    return {
      runId,
      jobId: Number(runId) * 2,
      checkSuiteId: Number(runId) * 3,
      head: target.head,
      kind,
      status,
      conclusion: waiting ? null : (conclusions[index] ?? (spent[index] ? "success" : "cancelled")),
      ...(kind === "review" ? { action: "opened" } : {}),
      ...(waiting ? {} : { runnerMs: spent[index] }),
    };
  });
  t.mock.method(protection, "matchesOwnerClaim", async () => true);
  return {
    api,
    store,
    files,
    state,
    settings,
    reserve: (overrides = {}) =>
      reserveOwnerPR({
        api,
        store,
        pull: 13,
        reviewId: 23,
        verifyRunId: "31",
        reviewRunId: "32",
        checkCost: () => true,
        ...overrides,
      }),
    settle: () => settleOwnerPR({ api, store, pull: 13 }),
    checkMerge: () => checkOwnerMergeReady({ api, store, pull: 13 }),
    complete(reportedMs = [0, 0], reportedConclusions = []) {
      waiting = false;
      spent = reportedMs;
      conclusions = reportedConclusions;
    },
    rerun() {
      latestAttempt++;
    },
    wait(nextHead = head) {
      head = nextHead;
      waiting = true;
    },
  };
}

test("reserves one immutable plan and refuses a competing PR", async (t) => {
  const f = fixture(t);
  const reserved = await f.reserve();
  assert.equal(reserved.ok, true);
  const plan = await readOwnerPlan(f.store, await f.store.read());
  assert.equal(plan.target.head, firstHead);
  assert.equal(plan.jobs.verify.runId, "31");
  assert.equal(
    f.files.get("owner-pr/history/13/" + firstHead + ".json"),
    f.files.get("owner-pr/active.json")
  );
  assert.equal((await f.reserve({ pull: 14 })).ok, false);
});

test("rechecks maintenance controls before updating the state ref", async (t) => {
  const f = fixture(t);
  let checks = 0;
  const result = await f.reserve({
    checkCost: () => {
      if (++checks > 1) f.settings.FACTORY_AUTOMATION_ENABLED = "true";
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(f.files.size, 0);
});

test("funds the full pair before reservation and blocks active discovery", async (t) => {
  const f = fixture(t);
  const deadline = now + evidence.specs.verify.runnerMs;
  assert.equal(
    (await f.reserve({ checkCost: (through) => through < deadline })).reason,
    "HOLD_OWNER_PR_COST"
  );
  f.settings.FACTORY_DISCOVERY_ENABLED = "true";
  assert.equal((await f.reserve()).reason, "HOLD_OWNER_PR_PAUSED");
  assert.equal(f.files.size, 0);
});

test("only one concurrent reservation can claim the shared ledger ref", async (t) => {
  const f = fixture(t);
  const outcomes = await Promise.all([
    f.reserve(),
    f.reserve({ pull: 14, verifyRunId: "41", reviewRunId: "42" }),
  ]);
  assert.equal(outcomes.filter(({ ok }) => ok).length, 1);
  assert.equal(f.files.size, 2);
});

test("settles exact historical jobs after stop and retains a single use of the same head", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  assert.equal((await f.settle()).ok, false);
  f.state.stopped = true;
  f.complete([1000, 0]);
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(settled.receipt.actualRunnerMs, 1000);
  assert.equal((await f.settle()).replayed, true);
  assert.equal(await readOwnerPlan(f.store, await f.store.read()), null);
  f.state.stopped = false;
  f.wait();
  assert.equal((await f.reserve()).reason, "HOLD_OWNER_PR_HEAD_USED");
  f.wait(secondHead);
  assert.equal((await f.reserve({ verifyRunId: "41", reviewRunId: "42" })).ok, true);
});

test("later GitHub reruns cannot block settlement of the original reserved pair", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([1000, 0]);
  f.rerun();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(settled.receipt.actualRunnerMs, 1000);
  assert.equal(settled.receipt.checks.verify.jobId, 62);
  assert.equal(await readOwnerPlan(f.store, await f.store.read()), null);
});

test("concurrent settlement accounts for a runnerless failure only once", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([0, 0], ["failure", "cancelled"]);
  protection.matchesOwnerClaim.mock.mockImplementation(async () => false);
  const outcomes = await Promise.all([f.settle(), f.settle()]);
  assert.equal(outcomes.filter(({ ok, replayed }) => ok && !replayed).length, 1);
  const settled = await f.settle();
  assert.equal(settled.replayed, true);
  assert.equal(settled.receipt.actualRunnerMs, 0);
  assert.equal((await f.checkMerge()).reason, "HOLD_OWNER_PR_CURRENT_CHECKS");
});

test("merge readiness requires a settled success pair and a current independent approval", async (t) => {
  const f = fixture(t);
  assert.equal((await f.checkMerge()).ok, false);
  assert.equal((await f.reserve()).ok, true);
  assert.equal((await f.checkMerge()).ok, false);
  f.complete([1000, 1000]);
  assert.equal((await f.settle()).ok, true);
  const ref = (await f.store.read()).ref;
  const check = await f.checkMerge();
  assert.equal(check.ok, true);
  assert.equal(check.head, firstHead);
  assert.equal((await f.store.read()).ref, ref);
  evidence.readOwnerPR.mock.mockImplementation(async () => null);
  assert.equal((await f.checkMerge()).reason, "HOLD_OWNER_PR_CURRENT_REVIEW");
  assert.equal((await f.settle()).replayed, true);
});

test("merge readiness rejects reruns even after original accounting succeeds", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([1000, 1000]);
  f.rerun();
  assert.equal((await f.settle()).ok, true);
  assert.equal((await f.checkMerge()).reason, "HOLD_OWNER_PR_CURRENT_CHECKS");
});

test("owner merge readiness expires at the reserved deadline, including during evidence reads", async (t) => {
  const f = fixture(t);
  const reserved = await f.reserve();
  assert.equal(reserved.ok, true);
  f.complete([1000, 1000]);
  assert.equal((await f.settle()).ok, true);
  const ref = (await f.store.read()).ref;
  const expiresAt = Date.parse(reserved.plan.expiresAt);
  let time = expiresAt - 1;
  f.store.now = () => time;
  assert.equal((await f.checkMerge()).ok, true);
  time = expiresAt;
  assert.equal((await f.checkMerge()).reason, "HOLD_OWNER_PR_EXPIRED");

  time = expiresAt - 1;
  const read = f.store.read.bind(f.store);
  let reads = 0;
  f.store.read = async () => {
    const snapshot = await read();
    if (++reads === 3) time = expiresAt;
    return snapshot;
  };
  assert.equal((await f.checkMerge()).reason, "HOLD_OWNER_PR_EXPIRED");
  assert.equal((await read()).ref, ref);
});

test("holds a started run without its App claim and exhausts this PR's capacity on overrun", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([evidence.specs.verify.runnerMs + 1, 0]);
  protection.matchesOwnerClaim.mock.mockImplementation(async () => false);
  assert.equal((await f.settle()).ok, false);
  assert.ok(await readOwnerPlan(f.store, await f.store.read()));
  protection.matchesOwnerClaim.mock.mockImplementation(async () => true);
  const overrun = await f.settle();
  assert.equal(overrun.reason, "HOLD_OWNER_PR_OVERRUN");
  assert.equal(overrun.receipt.actualRunnerMs, evidence.specs.verify.runnerMs + 1);
  f.wait(secondHead);
  assert.equal((await f.reserve({ verifyRunId: "41", reviewRunId: "42" })).ok, false);
});

test("counts spent runner time against the whole PR after its head changes", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([2_200_000, 0]);
  assert.equal((await f.settle()).ok, true);
  f.wait(secondHead);
  assert.equal(
    (await f.reserve({ verifyRunId: "41", reviewRunId: "42" })).reason,
    "HOLD_OWNER_PR_BUDGET"
  );
});

test("fails closed if the stored settlement has inconsistent accounting", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete([1000, 0]);
  assert.equal((await f.settle()).ok, true);
  const receiptPath = `owner-pr/settled/13/${firstHead}.json`;
  const accountPath = "owner-pr/account/13.json";
  const receipt = { ...JSON.parse(f.files.get(receiptPath)), totalRunnerMs: 0 };
  f.files.set(receiptPath, json(receipt));
  f.files.set(
    accountPath,
    json({ ...JSON.parse(f.files.get(accountPath)), receiptDigest: hash(receipt) })
  );
  f.wait(secondHead);
  assert.equal((await f.reserve({ verifyRunId: "41", reviewRunId: "42" })).ok, false);
});
