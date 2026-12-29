const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { numericId, positive } = require("./native-ci-index.cjs");
const { PICKUP_TOTAL_CAP_MS } = require("./recovery-pr-qualification.cjs");
const evidence = require("./owner-pr-evidence.cjs");

const activePath = "owner-pr/active.json";
const claimPath = (runId) => `owner-pr/claim-${runId}.json`;
const historyPath = ({ pull, head }) => `owner-pr/history/${pull}/${head}.json`;
const receiptPath = ({ pull, head }) => `owner-pr/settled/${pull}/${head}.json`;
const accountPath = (pull) => `owner-pr/account/${pull}.json`;
const approvalMs = 24 * 60 * 60 * 1000;
const kinds = ["verify", "review"];
const reservedMs = kinds.reduce((total, kind) => total + evidence.specs[kind].runnerMs, 0);
const requiredChecks = [
  ["Factory review gate", 15368],
  ["verify", 15368],
];
const requiredVariables = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};
const hold = (reason) => ({ ok: false, reason });
const same = (left, right) => c.json(left) === c.json(right);
const runnerMs = (value) => Number.isSafeInteger(value) && value >= 0;
const exceedsBudget = (checks, total) =>
  total > PICKUP_TOTAL_CAP_MS ||
  kinds.some((kind) => checks[kind].runnerMs > evidence.specs[kind].runnerMs);

async function optional(read) {
  try {
    return await read();
  } catch (error) {
    if (error?.status !== 404) throw error;
    return undefined;
  }
}

function validPlan(plan, validTarget = evidence.validOwnerTarget, { allowShorterWindow = false } = {}) {
  if (!c.isCanonicalDate(plan?.issuedAt) || !c.isCanonicalDate(plan?.expiresAt)) return false;
  const durationMs = Date.parse(plan?.expiresAt) - Date.parse(plan?.issuedAt);
  return (
    c.exact(plan, ["version", "target", "jobs", "issuedAt", "expiresAt"]) &&
    plan.version === 1 &&
    validTarget(plan.target) &&
    c.exact(plan.jobs, kinds) &&
    kinds.every(
      (kind) =>
        evidence.validOwnerJob(plan.jobs[kind], kind, "waiting") &&
        plan.jobs[kind].head === plan.target.head
    ) &&
    plan.jobs.verify.runId !== plan.jobs.review.runId &&
    plan.jobs.verify.jobId !== plan.jobs.review.jobId &&
    (allowShorterWindow
      ? durationMs > reservedMs && durationMs <= approvalMs
      : durationMs === approvalMs)
  );
}

async function readOwnerPlan(store, snapshot) {
  if (snapshot.legacy) return null;
  const active = await optional(() => store.readJson(activePath, snapshot.ref));
  if (active == null) return null;
  if (!validPlan(active)) c.fail("Invalid owner PR reservation");
  const immutable = await store.readJson(historyPath(active.target), snapshot.ref, c.hash(active));
  if (!same(immutable, active)) c.fail("Owner PR reservation history changed");
  return active;
}

async function checkOwnerMode(api, snapshot, queued) {
  if (snapshot.state.stageIntent || snapshot.state.meteredCompletion) return false;
  if (queued === undefined) return checkPausedControls(api, snapshot);
  // Actions captures repository variables at queue time. A later pause does
  // not retroactively put a waiting run into owner mode. Reject ties, too.
  try {
    const ids = [queued.verifyRunId, queued.reviewRunId];
    if (!ids.every(numericId) || ids[0] === ids[1] || !c.stringMatch(c.SHA, queued.head))
      return false;
    const starts = await Promise.all(ids.map(async id => {
      const row = await api.request("GET", ROOT + "/actions/runs/" + id);
      if (String(row?.id) !== id || row?.run_attempt !== 1 || row.event !== "pull_request" ||
          row.head_sha !== queued.head || typeof row.created_at !== "string") return NaN;
      return Date.parse(row.created_at);
    }));
    if (!starts.every(Number.isFinite)) return false;
    return checkPausedControls(api, snapshot, Math.min(...starts));
  } catch {
    return false;
  }
}

// Renewing an existing unsent pilot pair may leave it pending. All owner PR
// operations still require the completely idle ledger in checkOwnerMode.
async function checkPausedControls(api, snapshot, earliestRun) {
  const prior = row => earliestRun === undefined ||
    (typeof row?.updated_at === "string" && Date.parse(row.updated_at) < earliestRun);
  const { state } = snapshot;
  if (
    snapshot.legacy ||
    state.version !== 3 ||
    state.stopped !== false ||
    !c.record(state.activeTickets) ||
    Object.keys(state.activeTickets).length ||
    Object.values(state.nativeMerges ?? {}).some(
      (item) => item.releaseSha === null && item.resolution === null
    )
  )
    return false;

  const read = (path) => api.request("GET", ROOT + path);
  const ordinaryName = "FACTORY_ORDINARY_PICKUP_ENABLED";
  try {
    const [variables, ordinary, protection, caches] = await Promise.all([
      Promise.all(
        Object.entries(requiredVariables).map(async ([name, value]) => {
          const row = await read(`/actions/variables/${name}`);
          return row?.name === name && row.value === value && prior(row);
        })
      ),
      optional(() => read(`/actions/variables/${ordinaryName}`)),
      read("/branches/main/protection/required_status_checks"),
      read("/actions/cache/usage"),
    ]);
    return (
      variables.every(Boolean) &&
      prior(ordinary) && (ordinary === undefined || (ordinary?.name === ordinaryName && ordinary.value === "false")) &&
      protection?.strict === true &&
      same(
        protection.checks?.map(({ context, app_id }) => [context, app_id]).sort(),
        requiredChecks
      ) &&
      caches?.full_name === ROOT.slice(7) &&
      caches.active_caches_count === 0 &&
      caches.active_caches_size_in_bytes === 0
    );
  } catch {
    return false;
  }
}

async function readAccount(store, snapshot, pull) {
  const account = await optional(() => store.readJson(accountPath(pull), snapshot.ref));
  if (account === undefined) return { spentRunnerMs: 0, overrun: false };
  if (
    !c.exact(account, ["version", "pull", "head", "receiptDigest"]) ||
    account.version !== 1 ||
    account.pull !== pull ||
    !c.stringMatch(c.SHA, account.head) ||
    !c.stringMatch(c.DIGEST, account.receiptDigest)
  )
    c.fail("Invalid owner PR account");
  const receipt = await store.readJson(receiptPath(account), snapshot.ref, account.receiptDigest);
  if (
    !c.exact(receipt, [
      "version",
      "pull",
      "head",
      "planDigest",
      "checks",
      "actualRunnerMs",
      "totalRunnerMs",
      "overrun",
    ]) ||
    receipt.version !== 1 ||
    receipt.pull !== pull ||
    receipt.head !== account.head ||
    !c.stringMatch(c.DIGEST, receipt.planDigest) ||
    !c.exact(receipt.checks, kinds) ||
    !kinds.every(
      (kind) =>
        evidence.validOwnerJob(receipt.checks[kind], kind, "completed") &&
        receipt.checks[kind].head === receipt.head
    ) ||
    !runnerMs(receipt.actualRunnerMs) ||
    receipt.actualRunnerMs !== receipt.checks.verify.runnerMs + receipt.checks.review.runnerMs ||
    !runnerMs(receipt.totalRunnerMs) ||
    receipt.totalRunnerMs < receipt.actualRunnerMs ||
    receipt.overrun !== exceedsBudget(receipt.checks, receipt.totalRunnerMs)
  )
    c.fail("Invalid owner PR settlement receipt");
  return { spentRunnerMs: receipt.totalRunnerMs, overrun: receipt.overrun, receipt };
}

async function reserveOwnerPR({
  api,
  store,
  pull,
  reviewId,
  verifyRunId,
  reviewRunId,
  checkCost,
  now = store.now,
}) {
  if (
    !positive(pull) ||
    !positive(reviewId) ||
    !numericId(verifyRunId) ||
    !numericId(reviewRunId) ||
    verifyRunId === reviewRunId ||
    typeof now !== "function" ||
    typeof checkCost !== "function"
  )
    return hold("HOLD_OWNER_PR_INPUT");
  try {
    const snapshot = await store.read();
    if (!(await checkOwnerMode(api, snapshot))) return hold("HOLD_OWNER_PR_PAUSED");
    if (await readOwnerPlan(store, snapshot)) return hold("HOLD_OWNER_PR_ACTIVE");
    const { hasActiveBootstrap } = require("./owner-pr-bootstrap-state.cjs");
    if (await hasActiveBootstrap(store, snapshot)) return hold("HOLD_OWNER_PR_ACTIVE");
    const account = await readAccount(store, snapshot, pull);
    if (account.overrun || account.spentRunnerMs + reservedMs > PICKUP_TOTAL_CAP_MS)
      return hold("HOLD_OWNER_PR_BUDGET");

    const currentCost = () => checkCost(now() + reservedMs);
    if ((await currentCost()) !== true) return hold("HOLD_OWNER_PR_COST");
    async function readEvidence() {
      const target = await evidence.readOwnerPR(api, pull, reviewId);
      if (!target || target.pull !== pull || target.reviewId !== reviewId) return null;
      const [verify, review] = await Promise.all([
        evidence.readOwnerJob(api, target, "verify", verifyRunId, "waiting"),
        evidence.readOwnerJob(api, target, "review", reviewRunId, "waiting"),
      ]);
      if (verify?.runId !== verifyRunId || review?.runId !== reviewRunId) return null;
      return { target, jobs: { verify, review } };
    }
    const current = await readEvidence();
    if (!current) return hold("HOLD_OWNER_PR_EVIDENCE");
    const issued = now();
    const plan = {
      version: 1,
      ...current,
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + approvalMs).toISOString(),
    };
    if (!validPlan(plan)) return hold("HOLD_OWNER_PR_EVIDENCE");
    const history = historyPath(plan.target);
    if ((await optional(() => store.readJson(history, snapshot.ref))) !== undefined)
      return hold("HOLD_OWNER_PR_HEAD_USED");

    const record = c.json(plan);
    const ref = await store.save(
      snapshot.state,
      { [activePath]: record, [history]: record },
      snapshot.ref,
      {
        async beforeRef() {
          const fresh = await store.read();
          if (
            fresh.ref !== snapshot.ref ||
            (await currentCost()) !== true ||
            !(await checkOwnerMode(api, fresh)) ||
            !same(await readEvidence(), current) ||
            now() >= Date.parse(plan.expiresAt) ||
            (await store.read()).ref !== fresh.ref
          )
            c.fail("Owner PR reservation prerequisites changed");
        },
      }
    );
    return { ok: true, reason: "OWNER_PR_RESERVED", ref, planDigest: c.hash(record), plan };
  } catch {
    return hold("HOLD_OWNER_PR_EVIDENCE");
  }
}

function sameJob(original, terminal) {
  return ["runId", "jobId", "checkSuiteId", "head", "kind", "action"].every(
    (key) => original[key] === terminal[key]
  );
}

async function readTerminalJobs(
  api,
  store,
  snapshot,
  plan,
  options,
  readJob = evidence.readOwnerJob
) {
  const { matchesOwnerClaim } = require("./owner-pr-protection.cjs");
  const checks = await Promise.all(
    kinds.map(async (kind) => {
      const expected = plan.jobs[kind];
      const current = await readJob(api, plan.target, kind, expected.runId, "completed", options);
      if (!evidence.validOwnerJob(current, kind, "completed") || !sameJob(expected, current))
        return null;
      if (
        current.runnerMs === 0
          ? !["cancelled", "failure"].includes(current.conclusion)
          : !(await matchesOwnerClaim(store, snapshot, plan, kind, current))
      )
        return null;
      return current;
    })
  );
  const [verify, review] = checks;
  return verify && review ? { verify, review } : null;
}

function settlementResult(receipt, ref, replayed) {
  const result = receipt.overrun
    ? hold("HOLD_OWNER_PR_OVERRUN")
    : { ok: true, reason: "OWNER_PR_SETTLED" };
  return { ...result, ref, receipt, replayed };
}

async function settleOwnerPR({ api, store, pull }) {
  if (!positive(pull)) return hold("HOLD_OWNER_PR_INPUT");
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_OWNER_PR_STATE");
    const plan = await readOwnerPlan(store, snapshot);
    if (plan && plan.target.pull !== pull) return hold("HOLD_OWNER_PR_ACTIVE");
    const account = await readAccount(store, snapshot, pull);
    if (!plan)
      return account.receipt
        ? settlementResult(account.receipt, snapshot.ref, true)
        : hold("HOLD_OWNER_PR_RESERVATION");
    const readChecks = (view) => readTerminalJobs(api, store, view, plan, { accounting: true });
    const checks = await readChecks(snapshot);
    if (!checks) return hold("HOLD_OWNER_PR_TERMINAL");

    const actualRunnerMs = checks.verify.runnerMs + checks.review.runnerMs;
    const totalRunnerMs = account.spentRunnerMs + actualRunnerMs;
    if (!runnerMs(actualRunnerMs) || !runnerMs(totalRunnerMs))
      return hold("HOLD_OWNER_PR_TERMINAL");
    const head = plan.target.head;
    const receipt = {
      version: 1,
      pull,
      head,
      planDigest: c.hash(plan),
      checks,
      actualRunnerMs,
      totalRunnerMs,
      overrun: exceedsBudget(checks, totalRunnerMs),
    };
    const path = receiptPath(receipt);
    if ((await optional(() => store.readJson(path, snapshot.ref))) !== undefined)
      return hold("HOLD_OWNER_PR_TERMINAL");
    const record = c.json(receipt);
    const ref = await store.save(
      snapshot.state,
      {
        [activePath]: c.json(null),
        [path]: record,
        [accountPath(pull)]: c.json({ version: 1, pull, head, receiptDigest: c.hash(record) }),
      },
      snapshot.ref,
      {
        async beforeRef() {
          const fresh = await store.read();
          if (
            fresh.ref !== snapshot.ref ||
            !same(await readChecks(fresh), checks) ||
            (await store.read()).ref !== fresh.ref
          )
            c.fail("Owner PR terminal evidence changed");
        },
      }
    );
    return settlementResult(receipt, ref, false);
  } catch {
    return hold("HOLD_OWNER_PR_EVIDENCE");
  }
}

async function checkOwnerMergeReady({ api, store, pull }) {
  if (!positive(pull)) return hold("HOLD_OWNER_PR_INPUT");
  try {
    const snapshot = await store.read();
    if (!(await checkOwnerMode(api, snapshot))) return hold("HOLD_OWNER_PR_PAUSED");
    if ((await readOwnerPlan(store, snapshot))?.target.pull === pull)
      return hold("HOLD_OWNER_PR_ACTIVE");
    const { receipt, overrun } = await readAccount(store, snapshot, pull);
    if (!receipt) return hold("HOLD_OWNER_PR_RESERVATION");
    if (overrun) return hold("HOLD_OWNER_PR_OVERRUN");
    if (kinds.some((kind) => receipt.checks[kind].conclusion !== "success"))
      return hold("HOLD_OWNER_PR_CURRENT_CHECKS");

    const plan = await store.readJson(historyPath(receipt), snapshot.ref, receipt.planDigest);
    if (!validPlan(plan) || plan.target.pull !== pull || plan.target.head !== receipt.head)
      return hold("HOLD_OWNER_PR_EVIDENCE");
    const expiresAt = Date.parse(plan.expiresAt);
    if (!(store.now() < expiresAt)) return hold("HOLD_OWNER_PR_EXPIRED");
    const { base, head, reviewId } = plan.target;
    const currentTarget = () => evidence.readOwnerPR(api, pull, reviewId);
    const [target, checks] = await Promise.all([
      currentTarget(),
      readTerminalJobs(api, store, snapshot, plan),
    ]);
    if (!same(target, plan.target)) return hold("HOLD_OWNER_PR_CURRENT_REVIEW");
    if (!same(checks, receipt.checks)) return hold("HOLD_OWNER_PR_CURRENT_CHECKS");

    const fresh = await store.read();
    if (fresh.ref !== snapshot.ref) return hold("HOLD_OWNER_PR_STATE_CHANGED");
    if (!(await checkOwnerMode(api, fresh))) return hold("HOLD_OWNER_PR_PAUSED");
    if (!same(await currentTarget(), plan.target)) return hold("HOLD_OWNER_PR_CURRENT_REVIEW");
    if ((await store.read()).ref !== fresh.ref) return hold("HOLD_OWNER_PR_STATE_CHANGED");
    if (!(store.now() < expiresAt)) return hold("HOLD_OWNER_PR_EXPIRED");
    return { ok: true, reason: "OWNER_PR_MERGE_READY", pull, head, base, ref: fresh.ref };
  } catch {
    return hold("HOLD_OWNER_PR_EVIDENCE");
  }
}

module.exports = {
  reserveOwnerPR,
  settleOwnerPR,
  checkOwnerMergeReady,
  readOwnerPlan,
  readAccount,
  historyPath,
  checkOwnerMode,
  checkPausedControls,
  claimPath,
  optional,
  validPlan,
  readTerminalJobs,
};
