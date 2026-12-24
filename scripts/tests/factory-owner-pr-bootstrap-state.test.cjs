const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const ownerEvidence = require("../factory/owner-pr-evidence.cjs");
const bootstrapEvidence = require("../factory/owner-pr-bootstrap-evidence.cjs");
const { reserveOwnerPR } = require("../factory/owner-pr-maintenance.cjs");
const protection = require("../factory/owner-pr-protection.cjs");
const { main: bootstrapCLI } = require("../factory/owner-pr-bootstrap-cli.cjs");
const {
  reserveBootstrap,
  readBootstrapPlan,
  hasActiveBootstrap,
  settleBootstrap,
  checkBootstrapMergeReady,
} = require("../factory/owner-pr-bootstrap-state.cjs");

const controls = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};

test("the #408 retry has its own one-shot scope and leaves the original reservation addressable", () => {
  const failedBase = "a4c372cf66571f16a788936c47702df185ddf026";
  const recoveryBase = "7".repeat(40);
  const registry = { pull: 408, branch: "codex/v3-373-runtime-proof" };
  assert.equal(ownerEvidence.bootstrapKeyFor({ ...registry, base: failedBase }), "runtime-proof-373");
  assert.equal(ownerEvidence.bootstrapKeyFor({ ...registry, base: recoveryBase }), "runtime-proof-373-retry-408");
  assert.equal(ownerEvidence.bootstrapKeyFor({ ...registry, pull: 409, base: recoveryBase }), "runtime-proof-373");
  const recovery = { pull: 409, branch: "codex/v3-408-registry-recovery", base: failedBase };
  assert.equal(ownerEvidence.bootstrapKeyFor(recovery), "registry-recovery-408");
  assert.equal(ownerEvidence.bootstrapKeyFor({ ...recovery, pull: 408 }), null);
  assert.equal(ownerEvidence.bootstrapKeyFor({ ...recovery, base: recoveryBase }), null);
});
const now = Date.parse("2026-12-23T12:00:00.000Z");
const head = "a".repeat(40);
const target = {
  pull: 403,
  branch: "codex/v3-regular-runtime-qualification",
  base: "74439e05f533eca711f5188feeabd7ebc403bda8",
  head,
  merge: "b".repeat(40),
  tree: "c".repeat(40),
  reviewId: 23,
  reviewerId: 71,
  reviewDigest: "e".repeat(64),
  workflowBlobs: ownerEvidence.bootstrapWorkflowBlobs,
};

function fixture(t) {
  let stateEpoch = 0;
  const ref = () => stateEpoch.toString(16).padStart(40, "0");
  const files = new Map();
  const state = { version: 3, stopped: false, activeTickets: {} };
  const variables = { ...controls };
  const store = {
    now: () => now,
    read: async () => ({ legacy: false, ref: ref(), state: structuredClone(state) }),
    async readJson(path, sha) {
      assert.equal(sha, ref());
      if (!files.has(path)) throw Object.assign(Error("Fixture file absent"), { status: 404 });
      return JSON.parse(files.get(path));
    },
    async save(_state, records, parent, { beforeRef }) {
      await beforeRef();
      assert.equal(parent, ref(), "CAS forbids a second write from this parent");
      for (const [path, content] of Object.entries(records)) files.set(path, content);
      stateEpoch++;
      return ref();
    },
  };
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
      assert.ok(Object.hasOwn(variables, name), path);
      return { name, value: variables[name] };
    },
  };
  let current = target;
  let terminal;
  let rerun = false;
  t.mock.method(bootstrapEvidence, "readBootstrapPR", async (_api, reviewId) =>
    reviewId === current?.reviewId ? structuredClone(current) : null
  );
  t.mock.method(
    bootstrapEvidence,
    "readBootstrapJob",
    async (_api, subject, kind, runId, status, options) => {
      if (
        terminal ? status !== "completed" || (rerun && !options?.accounting) : status !== "waiting"
      )
        return null;
      return {
        runId,
        jobId: Number(runId) * 2,
        checkSuiteId: Number(runId) * 3,
        head: subject.head,
        kind,
        status,
        conclusion: terminal?.[kind].conclusion ?? null,
        ...(kind === "review" ? { action: "synchronize" } : {}),
        ...(terminal ? { runnerMs: terminal[kind].runnerMs } : {}),
      };
    }
  );
  t.mock.method(protection, "matchesOwnerClaim", async () => true);
  t.mock.method(bootstrapEvidence, "bootstrapChecksCurrent", async () => true);
  return {
    api,
    store,
    files,
    state,
    variables,
    reserve: (overrides = {}) =>
      reserveBootstrap({
        api,
        store,
        expectedHead: head,
        reviewId: 23,
        verifyRunId: "31",
        reviewRunId: "32",
        checkCost: () => true,
        ...overrides,
      }),
    settle: () => settleBootstrap({ api, store }),
    mergeReady: () => checkBootstrapMergeReady({ api, store }),
    async active() {
      return hasActiveBootstrap(store, await store.read());
    },
    changeReview(review) {
      current = review;
    },
    complete({ verifyMs = 1000, reviewMs = 1000, verify = "success", review = "success" } = {}) {
      terminal = {
        verify: { runnerMs: verifyMs, conclusion: verify },
        review: { runnerMs: reviewMs, conclusion: review },
      };
    },
    waitForChecks() {
      terminal = null;
    },
    rerun() {
      rerun = true;
    },
  };
}

test("bootstrap reserves the one exact pair and excludes concurrent and ordinary reservations", async (t) => {
  const f = fixture(t);
  const outcomes = await Promise.all([
    f.reserve(),
    f.reserve({ verifyRunId: "41", reviewRunId: "42" }),
  ]);
  assert.equal(outcomes.filter(({ ok }) => ok).length, 1);
  const plan = await readBootstrapPlan(f.store, await f.store.read());
  assert.deepEqual(plan.target, target);
  assert.ok(await f.active());
  assert.equal(
    (
      await reserveOwnerPR({
        api: f.api,
        store: f.store,
        pull: 559,
        reviewId: 24,
        verifyRunId: "51",
        reviewRunId: "52",
        checkCost: () => true,
      })
    ).reason,
    "HOLD_OWNER_PR_ACTIVE"
  );
});

test("the trial bootstrap cannot reopen or overwrite the settled #403 reservation", async (t) => {
  const f = fixture(t);
  const initialReservationPath = "owner-pr-bootstrap/reservation.json";
  const initialSettlementPath = "owner-pr-bootstrap/settled.json";
  const trialPath = "owner-pr-bootstrap/manual-trial-373/reservation.json";
  const trialTarget = {
    ...target,
    pull: 404,
    branch: ownerEvidence.TRIAL_BOOTSTRAP_BRANCH,
    base: ownerEvidence.TRIAL_BOOTSTRAP_BASE,
    reviewSource: "codex-check",
    reviewerId: 6022589,
  };
  assert.equal((await f.reserve()).ok, true);
  f.changeReview(trialTarget);
  const options = { key: ownerEvidence.TRIAL_BOOTSTRAP_KEY, pull: 404, reviewSource: "codex-check" };
  assert.equal((await f.reserve(options)).reason, "HOLD_OWNER_PR_BOOTSTRAP_ACTIVE");
  f.complete();
  assert.equal((await f.settle()).ok, true);
  const reservation = f.files.get(initialReservationPath);
  const settlement = f.files.get(initialSettlementPath);

  f.waitForChecks();
  const trial = await f.reserve({ ...options, verifyRunId: "41", reviewRunId: "42" });
  assert.equal(trial.ok, true);
  assert.equal(f.files.get(initialReservationPath), reservation);
  assert.equal(f.files.get(initialSettlementPath), settlement);
  assert.equal(JSON.parse(f.files.get(trialPath)).target.pull, 404);
  assert.equal(await f.active(), true);
  assert.equal((await f.reserve(options)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
});

test("bootstrap controls, exact scope and sufficient zero-cost window are checked before reservation", async (t) => {
  const f = fixture(t);
  const held = await f.reserve({
    checkCost: (through) => through < now + ownerEvidence.specs.verify.runnerMs,
  });
  assert.equal(held.reason, "HOLD_OWNER_PR_BOOTSTRAP_COST");
  assert.equal((await f.reserve({ expectedHead: "e".repeat(40) })).ok, false);
  f.changeReview({ ...target, base: "d".repeat(40) });
  assert.equal((await f.reserve()).ok, false);
  f.changeReview(target);
  let reads = 0;
  const reservation = await f.reserve({
    checkCost: () => {
      if (++reads === 2) f.variables.FACTORY_EVENT_PICKUP_ENABLED = "true";
      return true;
    },
  });
  assert.equal(reservation.ok, false);
  assert.equal(f.files.size, 0);
});

test("bootstrap compares the live approval and head again at the shared ledger CAS boundary", async (t) => {
  const f = fixture(t);
  let costChecks = 0;
  const held = await f.reserve({
    checkCost() {
      if (++costChecks === 2) f.changeReview({ ...target, reviewDigest: "d".repeat(64) });
      return true;
    },
  });
  assert.equal(held.reason, "HOLD_OWNER_PR_BOOTSTRAP_EVIDENCE");
  assert.equal(f.files.size, 0);
  assert.equal(await f.active(), false);
});

test("the one-shot registry bootstrap requires the setup policy to cover both checks through reservation", async (t) => {
  const f = fixture(t);
  const key = ownerEvidence.REGISTRY_BOOTSTRAP_KEY;
  f.changeReview({
    ...target,
    pull: 405,
    branch: ownerEvidence.REGISTRY_BOOTSTRAP_BRANCH,
    base: "d".repeat(40),
    reviewSource: "codex-check",
    reviewerId: 6022589,
    workflowBlobs: {
      verify: require("../factory/native-ci-index.cjs").MANUAL_TRIAL_CI_WORKFLOW_BLOB,
      review: require("../factory/initial-review-check.cjs").MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
    },
  });
  const { verify, review } = ownerEvidence.specs;
  const runnerMs = verify.runnerMs + review.runnerMs;
  const cost = {
    costPolicyDigest: "6".repeat(64),
    costPolicyExpiresAt: new Date(now + runnerMs + 1000).toISOString(),
  };
  const reserve = (authorizeRegistryCost) => f.reserve({
    key, pull: 405, reviewSource: "codex-check", authorizeRegistryCost,
  });
  const nearExpiry = { ...cost, costPolicyExpiresAt: new Date(now + runnerMs).toISOString() };
  assert.equal((await reserve(() => nearExpiry)).reason, "HOLD_OWNER_PR_BOOTSTRAP_COST");
  assert.equal(f.files.size, 0);

  let costReads = 0;
  const changedCost = () => ++costReads === 1 ? cost : { ...cost, costPolicyDigest: "7".repeat(64) };
  assert.equal((await reserve(changedCost)).reason, "HOLD_OWNER_PR_BOOTSTRAP_EVIDENCE");
  assert.equal(f.files.size, 0);

  let clock = now;
  f.store.now = () => clock;
  let nativeReads = 0;
  t.mock.method(bootstrapEvidence, "bootstrapChecksCurrent", async () => {
    if (++nativeReads === 2) clock += 1000;
    return true;
  });
  assert.equal((await reserve(() => cost)).reason, "HOLD_OWNER_PR_BOOTSTRAP_EVIDENCE");
  assert.equal(f.files.size, 0);

  clock = now;
  assert.equal((await reserve(() => cost)).ok, true);
  assert.deepEqual(bootstrapEvidence.readBootstrapPR.mock.calls.at(-1).arguments[5].registryCost, cost);
  const plan = await readBootstrapPlan(f.store, await f.store.read(), key);
  assert.equal(plan.expiresAt, cost.costPolicyExpiresAt);
  assert.equal(f.files.size, 1);
});

for (const renewal of [false, true]) {
test("#408 keeps one retry and all prior receipts " + (renewal ? "with requalification" : "after #409"), async (t) => {
  const f = fixture(t);
  const {
    REGISTRY_BOOTSTRAP_BRANCH, REGISTRY_BOOTSTRAP_KEY,
    REGISTRY_RECOVERY_BOOTSTRAP_KEY, REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY, REGISTRY_RETRY_BOOTSTRAP_KEY,
  } = ownerEvidence;
  const originalWorkflows = {
    verify: require("../factory/native-ci-index.cjs").MANUAL_TRIAL_CI_WORKFLOW_BLOB,
    review: require("../factory/initial-review-check.cjs").MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
  };
  const recoveryWorkflows = {
    verify: require("../factory/native-ci-index.cjs").REGISTRY_RECOVERY_CI_WORKFLOW_BLOB,
    review: require("../factory/initial-review-check.cjs").REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB,
  };
  const original = {
    ...target, pull: 408, branch: REGISTRY_BOOTSTRAP_BRANCH,
    base: "a4c372cf66571f16a788936c47702df185ddf026",
    head: "36c52c1a2bfb7aa1eba6256cfd6a062bb7a43f5e",
    reviewSource: "codex-check", reviewerId: 6022589, workflowBlobs: originalWorkflows,
  };
  const recovery = {
    ...original, pull: 409, branch: "codex/v3-408-registry-recovery",
    head: "6".repeat(40), reviewId: 24, workflowBlobs: recoveryWorkflows,
  };
  const requalification = {
    ...original, pull: 410, branch: "codex/v3-408-protected-requalification",
    base: "c1710e2e01196c15cbda475ecf43a2ea4c10848b", head: "9".repeat(40), reviewId: 26,
    workflowBlobs: {
      verify: require("../factory/native-ci-index.cjs").REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
      review: require("../factory/initial-review-check.cjs").REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB,
    },
  };
  const retry = {
    ...original, base: renewal ? "d".repeat(40) : requalification.base, head: "7".repeat(40),
    reviewId: 25, workflowBlobs: renewal ? requalification.workflowBlobs : recoveryWorkflows,
  };
  const cost = {
    costPolicyDigest: "6".repeat(64),
    costPolicyExpiresAt: new Date(now + 4 * 60 * 60 * 1000).toISOString(),
  };
  function options(key, subject, verifyRunId, reviewRunId) {
    return {
      key, pull: subject.pull, expectedHead: subject.head, reviewId: subject.reviewId, reviewSource: "codex-check",
      verifyRunId, reviewRunId, authorizeRegistryCost: () => cost,
    };
  }
  const first = options(REGISTRY_BOOTSTRAP_KEY, original, "41", "42");
  const delivery = options(REGISTRY_RECOVERY_BOOTSTRAP_KEY, recovery, "43", "44");
  const successor = options(REGISTRY_RETRY_BOOTSTRAP_KEY, retry, "45", "46");
  f.changeReview(original);
  assert.ok((await f.reserve(first)).ok);
  f.changeReview(recovery);
  assert.equal((await f.reserve(delivery)).reason, "HOLD_OWNER_PR_BOOTSTRAP_ACTIVE");
  f.complete({ verify: "failure", review: "cancelled", reviewMs: 0 });
  assert.ok((await settleBootstrap({ api: f.api, store: f.store, key: REGISTRY_BOOTSTRAP_KEY })).ok);
  assert.equal((await f.reserve(first)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");

  f.waitForChecks();
  assert.ok((await f.reserve(delivery)).ok);
  f.changeReview(retry);
  assert.equal((await f.reserve(successor)).reason, "HOLD_OWNER_PR_BOOTSTRAP_ACTIVE");
  f.complete();
  assert.ok((await settleBootstrap({ api: f.api, store: f.store, key: REGISTRY_RECOVERY_BOOTSTRAP_KEY })).ok);
  if (renewal) {
    const earlier = new Map(f.files);
    const refresh = options(REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY, requalification, "47", "48");
    f.waitForChecks();
    f.changeReview(requalification);
    assert.ok((await f.reserve(refresh)).ok);
    assert.equal((await f.reserve(successor)).reason, "HOLD_OWNER_PR_BOOTSTRAP_ACTIVE");
    f.complete();
    assert.ok((await settleBootstrap({ api: f.api, store: f.store, key: REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY })).ok);
    assert.equal((await f.reserve(refresh)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
    for (const [file, contents] of earlier) assert.equal(f.files.get(file), contents);
    assert.equal(f.files.size, earlier.size + 2);
    f.changeReview(retry);
  }
  const history = new Map(f.files);
  f.waitForChecks();

  assert.ok((await f.reserve(successor)).ok);
  assert.equal((await f.reserve(successor)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
  assert.equal(await f.active(), true);
  f.complete();
  assert.ok((await settleBootstrap({ api: f.api, store: f.store, key: REGISTRY_RETRY_BOOTSTRAP_KEY })).ok);
  assert.equal((await f.reserve(successor)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
  const ready = await checkBootstrapMergeReady({ api: f.api, store: f.store, key: REGISTRY_RETRY_BOOTSTRAP_KEY });
  assert.equal(ready.reason, "OWNER_PR_BOOTSTRAP_MERGE_READY");
  assert.equal(ready.head, retry.head);
  assert.equal(await f.active(), false);
  for (const [file, contents] of history) assert.equal(f.files.get(file), contents);
  assert.equal(f.files.size, history.size + 2);
  assert.deepEqual(f.state, { version: 3, stopped: false, activeTickets: {} });

  const afterExpiry = Date.parse(cost.costPolicyExpiresAt);
  f.store.now = () => afterExpiry;
  assert.equal((await checkBootstrapMergeReady({ api: f.api, store: f.store, key: REGISTRY_RETRY_BOOTSTRAP_KEY })).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_EXPIRED");
});

}

test("bootstrap keeps App and human evidence distinct through reservation and merge readiness", async (t) => {
  const f = fixture(t);
  const appTarget = { ...target, reviewerId: 6022589, reviewSource: "codex-check" };
  assert.equal(
    (await f.reserve({ reviewSource: "other-app" })).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_INPUT"
  );
  assert.equal((await f.reserve({ reviewSource: "codex-check" })).ok, false);
  f.changeReview(appTarget);
  assert.equal((await f.reserve()).ok, false);
  assert.equal(f.files.size, 0);

  const reservation = await f.reserve({ reviewSource: "codex-check" });
  assert.equal(reservation.reason, "OWNER_PR_BOOTSTRAP_RESERVED");
  assert.deepEqual(reservation.plan.target, appTarget);
  assert.equal(bootstrapEvidence.readBootstrapPR.mock.calls.at(-1).arguments[2], "codex-check");
  f.complete();
  assert.equal((await f.settle()).ok, true);
  assert.equal((await f.mergeReady()).reason, "OWNER_PR_BOOTSTRAP_MERGE_READY");
  assert.equal(bootstrapEvidence.readBootstrapPR.mock.calls.at(-1).arguments[2], "codex-check");

  f.changeReview(null);
  assert.equal((await f.mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_REVIEW");
  f.changeReview(target);
  assert.equal((await f.mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_REVIEW");
});

test("the bootstrap operator CLI accepts a scoped App check ID and requires the operator host", async () => {
  const command = ["reserve-app", head, "23", "31", "32"];
  const env = { GITHUB_ACTIONS: "true" };
  assert.equal((await bootstrapCLI(command, env)).reason, "HOLD_OWNER_PR_BOOTSTRAP_OPERATOR_HOST");
  assert.equal(
    (await bootstrapCLI(["reserve-app", head, "23", "31"], env)).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_INPUT"
  );
  assert.equal(
    (await bootstrapCLI(["reserve-app", head, "23", "31", "31"], env)).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_INPUT"
  );
});

test("bootstrap settlement preserves exact runner accounting and can never be reissued", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  assert.equal((await f.settle()).ok, false);
  f.complete({ reviewMs: 0, review: "cancelled" });
  f.rerun();
  f.state.stopped = true;
  const settled = await f.settle();
  assert.equal(settled.reason, "OWNER_PR_BOOTSTRAP_SETTLED");
  assert.equal(settled.receipt.actualRunnerMs, 1000);
  assert.equal(await f.active(), false);
  assert.equal((await f.settle()).replayed, true);
  f.state.stopped = false;
  assert.equal((await f.reserve()).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
  assert.equal((await f.mergeReady()).ok, false);
});

test("bootstrap requires claim proof for charged work and keeps the failed overrun receipt", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete({ verifyMs: ownerEvidence.specs.verify.runnerMs + 1 });
  protection.matchesOwnerClaim.mock.mockImplementation(async () => false);
  assert.equal((await f.settle()).ok, false);
  assert.ok(await f.active());
  protection.matchesOwnerClaim.mock.mockImplementation(async () => true);
  const overrun = await f.settle();
  assert.equal(overrun.reason, "HOLD_OWNER_PR_BOOTSTRAP_OVERRUN");
  assert.equal(overrun.receipt.actualRunnerMs, ownerEvidence.specs.verify.runnerMs + 1001);
  assert.equal((await f.mergeReady()).ok, false);
  assert.equal((await f.reserve()).ok, false);
});

test("merge readiness rechecks exact native success and a live, independent approval", async (t) => {
  const f = fixture(t);
  assert.equal((await f.reserve()).ok, true);
  f.complete();
  assert.equal((await f.settle()).ok, true);
  const clean = await f.mergeReady();
  assert.equal(clean.reason, "OWNER_PR_BOOTSTRAP_MERGE_READY");
  assert.equal(clean.head, head);
  f.changeReview(null);
  assert.equal((await f.mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_REVIEW");
  f.changeReview(target);
  f.rerun();
  assert.equal((await f.mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_CHECKS");
});

test("bootstrap merge readiness holds at expiry and when expiry passes during the final ledger read", async (t) => {
  const cost = {
    costPolicyDigest: "6".repeat(64),
    costPolicyExpiresAt: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
  };
  const workflowBlobs = {
    verify: require("../factory/native-ci-index.cjs").MANUAL_TRIAL_CI_WORKFLOW_BLOB,
    review: require("../factory/initial-review-check.cjs").MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
  };
  for (const [key, branch, base] of [
    ["initial", target.branch, target.base],
    [ownerEvidence.TRIAL_BOOTSTRAP_KEY, ownerEvidence.TRIAL_BOOTSTRAP_BRANCH, ownerEvidence.TRIAL_BOOTSTRAP_BASE],
    [ownerEvidence.REGISTRY_BOOTSTRAP_KEY, ownerEvidence.REGISTRY_BOOTSTRAP_BRANCH, "d".repeat(40)],
  ]) {
    await t.test(key, async (t) => {
      const f = fixture(t);
      const scoped = key !== "initial";
      const options = scoped ? { key, pull: 406, reviewSource: "codex-check" } : { key };
      if (scoped) {
        f.changeReview({
          ...target, pull: options.pull, reviewSource: options.reviewSource, branch, base,
          reviewerId: 6022589, workflowBlobs,
        });
      }
      const { api, store } = f;
      let clock = now;
      store.now = () => clock;
      const reserve = () => f.reserve({ ...options, authorizeRegistryCost: () => cost });
      const reservation = await reserve();
      assert.equal(reservation.ok, true);
      f.complete();
      const settled = await settleBootstrap({ api, store, key });
      assert.equal(settled.ok, true);

      const expiresAt = Date.parse(reservation.plan.expiresAt);
      const mergeReady = () => checkBootstrapMergeReady({ api, store, key });
      clock = expiresAt - 1;
      assert.equal((await mergeReady()).ok, true);
      clock = expiresAt;
      assert.equal((await mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_EXPIRED");

      let finalRead = false;
      bootstrapEvidence.bootstrapChecksCurrent.mock.mockImplementation(async () => {
        finalRead = true;
        return true;
      });
      const read = store.read;
      store.read = async () => {
        if (finalRead) clock = expiresAt;
        return read();
      };
      clock = expiresAt - 1;
      assert.equal((await mergeReady()).reason, "HOLD_OWNER_PR_BOOTSTRAP_EXPIRED");
      assert.equal(clock, expiresAt);
      const replay = await settleBootstrap({ api, store, key });
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.receipt, settled.receipt);
      assert.equal((await reserve()).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
    });
  }
});
