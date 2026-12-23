const c = require("./lifecycle-contract.cjs");
const { numericId, positive } = require("./native-ci-index.cjs");
const {
  BOOTSTRAP_PULL, TRIAL_BOOTSTRAP_KEY, REGISTRY_BOOTSTRAP_KEY, bootstrapKeyFor, specs, validOwnerJob,
} = require("./owner-pr-evidence.cjs");
const {
  checkOwnerMode,
  optional,
  readOwnerPlan,
  readTerminalJobs,
  validPlan,
} = require("./owner-pr-maintenance.cjs");

const bootstrapPaths = Object.freeze({
  initial: "owner-pr-bootstrap",
  [TRIAL_BOOTSTRAP_KEY]: "owner-pr-bootstrap/manual-trial-373",
  [REGISTRY_BOOTSTRAP_KEY]: "owner-pr-bootstrap/runtime-proof-373",
});
const kinds = ["verify", "review"];
const reservedMs = kinds.reduce((total, kind) => total + specs[kind].runnerMs, 0);
const approvalMs = 24 * 60 * 60 * 1000;
const hold = (reason) => ({ ok: false, reason: "HOLD_OWNER_PR_BOOTSTRAP_" + reason });
const same = (left, right) => c.json(left) === c.json(right);
const overBudget = (checks) => kinds.some((kind) => checks[kind].runnerMs > specs[kind].runnerMs);
const bootstrapEvidence = () => require("./owner-pr-bootstrap-evidence.cjs");

function jobIdentity({ runId, jobId, checkSuiteId, head, kind, action }) {
  return { runId, jobId, checkSuiteId, head, kind, ...(action === undefined ? {} : { action }) };
}

function validBootstrapPlan(plan, key) {
  const { validBootstrapTarget } = bootstrapEvidence();
  return typeof validBootstrapTarget === "function" &&
    bootstrapKeyFor(plan?.target) === key && validPlan(plan, validBootstrapTarget);
}

function validReceipt(receipt, plan) {
  return (
    c.exact(receipt, ["version", "planDigest", "checks", "actualRunnerMs", "overrun"]) &&
    receipt.version === 1 &&
    receipt.planDigest === c.hash(plan) &&
    c.exact(receipt.checks, kinds) &&
    kinds.every((kind) => {
      const terminal = receipt.checks[kind];
      return (
        validOwnerJob(terminal, kind, "completed") &&
        same(jobIdentity(terminal), jobIdentity(plan.jobs[kind]))
      );
    }) &&
    Number.isSafeInteger(receipt.actualRunnerMs) &&
    receipt.actualRunnerMs === receipt.checks.verify.runnerMs + receipt.checks.review.runnerMs &&
    receipt.overrun === overBudget(receipt.checks)
  );
}

async function readBootstrap(store, snapshot, key = "initial") {
  if (!Object.hasOwn(bootstrapPaths, key)) c.fail("Unknown owner PR bootstrap");
  if (snapshot.legacy) return {};
  const path = bootstrapPaths[key];
  const [plan, receipt] = await Promise.all([
    optional(() => store.readJson(path + "/reservation.json", snapshot.ref)),
    optional(() => store.readJson(path + "/settled.json", snapshot.ref)),
  ]);
  if (plan === undefined && receipt === undefined) return {};
  if (!validBootstrapPlan(plan, key) || (receipt !== undefined && !validReceipt(receipt, plan)))
    c.fail("Invalid owner PR bootstrap ledger record");
  return { plan, receipt };
}

async function readBootstrapPlan(store, snapshot, key) {
  const { plan, receipt } = await readBootstrap(store, snapshot, key);
  return plan && !receipt ? plan : null;
}

async function hasActiveBootstrap(store, snapshot) {
  const plans = await Promise.all(Object.keys(bootstrapPaths).map(key =>
    readBootstrapPlan(store, snapshot, key)));
  return plans.some(Boolean);
}

async function reserveBootstrap({
  api,
  store,
  expectedHead,
  reviewId,
  reviewSource = "github-review",
  key = "initial",
  pull = BOOTSTRAP_PULL,
  verifyRunId,
  reviewRunId,
  checkCost,
  now = store.now,
}) {
  if (
    !c.stringMatch(c.SHA, expectedHead) ||
    !positive(reviewId) ||
    !Object.hasOwn(bootstrapPaths, key) ||
    !positive(pull) ||
    (key === "initial" ? pull !== BOOTSTRAP_PULL : pull <= BOOTSTRAP_PULL || reviewSource !== "codex-check") ||
    !["github-review", "codex-check"].includes(reviewSource) ||
    !numericId(verifyRunId) ||
    !numericId(reviewRunId) ||
    verifyRunId === reviewRunId ||
    typeof now !== "function" ||
    typeof checkCost !== "function"
  )
    return hold("INPUT");
  try {
    const { readBootstrapPR, readBootstrapJob, validBootstrapTarget, bootstrapChecksCurrent } =
      bootstrapEvidence();
    const snapshot = await store.read();
    if (!(await checkOwnerMode(api, snapshot))) return hold("PAUSED");
    if (await readOwnerPlan(store, snapshot)) return hold("ACTIVE");
    if ((await readBootstrap(store, snapshot, key)).plan) return hold("USED");
    if (await hasActiveBootstrap(store, snapshot)) return hold("ACTIVE");
    const currentCost = () => checkCost(now() + reservedMs);
    if ((await currentCost()) !== true) return hold("COST");

    async function readEvidence() {
      const target = await readBootstrapPR(api, reviewId, reviewSource, key, pull, { store, snapshot });
      if (
        !validBootstrapTarget(target) ||
        bootstrapKeyFor(target) !== key || target.pull !== pull ||
        target.head !== expectedHead ||
        target.reviewId !== reviewId ||
        (target.reviewSource ?? "github-review") !== reviewSource
      )
        return null;
      const [verify, review] = await Promise.all([
        readBootstrapJob(api, target, "verify", verifyRunId, "waiting"),
        readBootstrapJob(api, target, "review", reviewRunId, "waiting"),
      ]);
      if (verify?.runId !== verifyRunId || review?.runId !== reviewRunId) return null;
      const pair = { target, jobs: { verify, review } };
      return (await bootstrapChecksCurrent(api, pair, "verify")) ? pair : null;
    }
    const current = await readEvidence();
    if (!current) return hold("EVIDENCE");
    const issued = now();
    const plan = {
      version: 1,
      ...current,
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + approvalMs).toISOString(),
    };
    if (!validBootstrapPlan(plan, key)) return hold("EVIDENCE");
    const record = c.json(plan);
    const ref = await store.save(snapshot.state, { [bootstrapPaths[key] + "/reservation.json"]: record }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (
          fresh.ref !== snapshot.ref ||
          (await currentCost()) !== true ||
          !(await checkOwnerMode(api, fresh)) ||
          !same(await readEvidence(), current) ||
          now() + reservedMs >= Date.parse(plan.expiresAt) ||
          (await store.read()).ref !== fresh.ref
        )
          c.fail("Owner PR bootstrap prerequisites changed");
      },
    });
    return {
      ok: true,
      reason: "OWNER_PR_BOOTSTRAP_RESERVED",
      ref,
      planDigest: c.hash(record),
      plan,
    };
  } catch {
    return hold("EVIDENCE");
  }
}

function settlementResult(receipt, ref, replayed) {
  const result = receipt.overrun
    ? hold("OVERRUN")
    : { ok: true, reason: "OWNER_PR_BOOTSTRAP_SETTLED" };
  return { ...result, ref, receipt, replayed };
}

async function settleBootstrap({ api, store, key = "initial" }) {
  try {
    const snapshot = await store.read();
    const { plan, receipt } = await readBootstrap(store, snapshot, key);
    if (!plan) return hold("RESERVATION");
    if (receipt) return settlementResult(receipt, snapshot.ref, true);

    const { readBootstrapJob } = bootstrapEvidence();
    const readChecks = (view) =>
      readTerminalJobs(api, store, view, plan, { accounting: true }, readBootstrapJob);
    const checks = await readChecks(snapshot);
    if (!checks) return hold("TERMINAL");
    const settled = {
      version: 1,
      planDigest: c.hash(plan),
      checks,
      actualRunnerMs: checks.verify.runnerMs + checks.review.runnerMs,
      overrun: overBudget(checks),
    };
    if (!validReceipt(settled, plan)) return hold("TERMINAL");
    const ref = await store.save(
      snapshot.state,
      { [bootstrapPaths[key] + "/settled.json"]: c.json(settled) },
      snapshot.ref,
      {
        async beforeRef() {
          const fresh = await store.read();
          if (
            fresh.ref !== snapshot.ref ||
            !same(await readChecks(fresh), checks) ||
            (await store.read()).ref !== fresh.ref
          )
            c.fail("Owner PR bootstrap terminal evidence changed");
        },
      }
    );
    return settlementResult(settled, ref, false);
  } catch {
    return hold("EVIDENCE");
  }
}

async function checkBootstrapMergeReady({ api, store, key = "initial" }) {
  try {
    const snapshot = await store.read();
    if (!(await checkOwnerMode(api, snapshot))) return hold("PAUSED");
    const { plan, receipt } = await readBootstrap(store, snapshot, key);
    if (!receipt) return hold("RESERVATION");
    if (receipt.overrun) return hold("OVERRUN");
    if (kinds.some((kind) => receipt.checks[kind].conclusion !== "success"))
      return hold("CURRENT_CHECKS");
    const { readBootstrapPR, readBootstrapJob, bootstrapChecksCurrent } = bootstrapEvidence();
    const { pull, head, base, reviewId, reviewSource } = plan.target;
    const currentTarget = () => readBootstrapPR(api, reviewId, reviewSource, key, pull, { store, snapshot });
    const [target, checks] = await Promise.all([
      currentTarget(),
      readTerminalJobs(api, store, snapshot, plan, undefined, readBootstrapJob),
    ]);
    if (!same(target, plan.target)) return hold("CURRENT_REVIEW");
    if (!same(checks, receipt.checks)) return hold("CURRENT_CHECKS");
    const fresh = await store.read();
    if (fresh.ref !== snapshot.ref) return hold("STATE_CHANGED");
    if (!(await checkOwnerMode(api, fresh))) return hold("PAUSED");
    if (!same(await currentTarget(), plan.target)) return hold("CURRENT_REVIEW");
    if (!(await bootstrapChecksCurrent(api, plan, "merge"))) return hold("CURRENT_CHECKS");
    if ((await store.read()).ref !== fresh.ref) return hold("STATE_CHANGED");
    return { ok: true, reason: "OWNER_PR_BOOTSTRAP_MERGE_READY", pull, head, base, ref: fresh.ref };
  } catch {
    return hold("EVIDENCE");
  }
}

module.exports = {
  reserveBootstrap,
  readBootstrap,
  readBootstrapPlan,
  hasActiveBootstrap,
  settleBootstrap,
  checkBootstrapMergeReady,
};
