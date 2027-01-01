const c = require("./lifecycle-contract.cjs");
const { numericId, positive } = require("./native-ci-index.cjs");
const {
  BOOTSTRAP_PULL, TRIAL_BOOTSTRAP_KEY, REGISTRY_BOOTSTRAP_KEY,
  QUALIFICATION_LANE, EXERCISE_PERMIT_LANE, REGULAR_ROLES_LANE,
  RECOVERY_SETUP_LANE, RECOVERY_PERMIT_LANE, DURABLE_SETUP_LANE, DURABLE_PERMIT_LANE,
  PUBLICATION_ARCHIVE, PUBLICATION_SETUP_LANE, LIVE_BASE_LANE, ORDER_LANE, PUBLICATION_PERMIT_LANE,
  VERDICT_LANE, VERDICT_PERMIT_LANE,
  RENEW_LANE, RENEW_PERMIT_LANE, RENEW_ROLES_LANE,
  CLOSURE_LANE, COMPLETION_LANE,
  CORRECTION_LANE, CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE,
  RECEIPT_LANE, RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE,
  BOUNDS_LANE, BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE,
  WEEKLY_LANE, WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE,
  MEASUREMENT_LANE, TERMINAL_LANE, TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE,
  PAGINATION_LANE, PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE,
  CONTINUOUS_ARCHIVE, CONTINUOUS_LANE, BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE,
  REWORK_LANE, REWORK_RETRY_LANE, REWORK_PERMIT_LANE,
  CHECKPOINT_LANE,
  HANDOFF_LANE,
  PILOT_RENEWAL_LANE,
  REGISTRY_RECOVERY_BOOTSTRAP_KEY, REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY, REGISTRY_RETRY_BOOTSTRAP_KEY,
  bootstrapKeyFor, policyBoundBootstrapKey, specs, validOwnerJob,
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
  [REGISTRY_RECOVERY_BOOTSTRAP_KEY]: "owner-pr-bootstrap/registry-recovery-408",
  [REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY]: "owner-pr-bootstrap/registry-requalification-408",
  [QUALIFICATION_LANE]: "owner-pr-bootstrap/qualification-417",
  [EXERCISE_PERMIT_LANE]: "owner-pr-bootstrap/exercise-permit-418",
  [RECOVERY_SETUP_LANE]: "owner-pr-bootstrap/checkpoint-recovery-417",
  [RECOVERY_PERMIT_LANE]: "owner-pr-bootstrap/recovery-permit-418",
  [DURABLE_SETUP_LANE]: "owner-pr-bootstrap/durable-checkpoint-417",
  [DURABLE_PERMIT_LANE]: "owner-pr-bootstrap/durable-permit-418",
  [PUBLICATION_ARCHIVE]: "owner-pr-bootstrap/publication-recovery-417",
  [PUBLICATION_SETUP_LANE]: "owner-pr-bootstrap/publication-recheck-417",
  [LIVE_BASE_LANE]: "owner-pr-bootstrap/live-base-417",
  [ORDER_LANE]: "owner-pr-bootstrap/ticket-order-417",
  [CLOSURE_LANE]: "owner-pr-bootstrap/closure-502",
  [COMPLETION_LANE]: "owner-pr-bootstrap/completion-492",
  [CORRECTION_LANE]: "owner-pr-bootstrap/ordinary-recovery-510",
  [CORRECTION_PERMIT_LANE]: "owner-pr-bootstrap/ordinary-recovery-permit-510",
  [CORRECTION_ROLES_LANE]: "owner-pr-bootstrap/ordinary-recovery-install-510",
  [RECEIPT_LANE]: "owner-pr-bootstrap/receipt-setup-383",
  [RECEIPT_PERMIT_LANE]: "owner-pr-bootstrap/receipt-permit-383",
  [RECEIPT_ROLES_LANE]: "owner-pr-bootstrap/receipt-install-383",
  [BOUNDS_LANE]: "owner-pr-bootstrap/bounds-setup-487",
  [BOUNDS_PERMIT_LANE]: "owner-pr-bootstrap/bounds-permit-487",
  [BOUNDS_ROLES_LANE]: "owner-pr-bootstrap/bounds-install-487",
  [WEEKLY_LANE]: "owner-pr-bootstrap/weekly-setup-482",
  [WEEKLY_PERMIT_LANE]: "owner-pr-bootstrap/weekly-permit-482",
  [WEEKLY_ROLES_LANE]: "owner-pr-bootstrap/weekly-install-482",
  [MEASUREMENT_LANE]: "owner-pr-bootstrap/terminal-measurement-463",
  [TERMINAL_LANE]: "owner-pr-bootstrap/terminal-setup-463",
  [TERMINAL_PERMIT_LANE]: "owner-pr-bootstrap/terminal-permit-463",
  [TERMINAL_ROLES_LANE]: "owner-pr-bootstrap/terminal-install-463",
  [PAGINATION_LANE]: "owner-pr-bootstrap/pagination-setup-459",
  [PAGINATION_PERMIT_LANE]: "owner-pr-bootstrap/pagination-permit-459",
  [PAGINATION_ROLES_LANE]: "owner-pr-bootstrap/pagination-install-459",
  [CONTINUOUS_ARCHIVE]: "owner-pr-bootstrap/continuous-setup-455",
  [CONTINUOUS_LANE]: "owner-pr-bootstrap/continuous-setup-retry-455",
  [BALANCE_PERMIT_LANE]: "owner-pr-bootstrap/balance-permit-455",
  [CONTINUOUS_ROLES_LANE]: "owner-pr-bootstrap/continuous-install-455",
  [RENEW_LANE]: "owner-pr-bootstrap/regular-setup-442",
  [RENEW_PERMIT_LANE]: "owner-pr-bootstrap/label-permit-442",
  [RENEW_ROLES_LANE]: "owner-pr-bootstrap/regular-install-442",
  [REWORK_LANE]: "owner-pr-bootstrap/published-rework-439",
  [REWORK_RETRY_LANE]: "owner-pr-bootstrap/published-rework-retry-439",
  [REWORK_PERMIT_LANE]: "owner-pr-bootstrap/rework-measurement-439",
  [VERDICT_LANE]: "owner-pr-bootstrap/verdict-upgrade-436",
  [VERDICT_PERMIT_LANE]: "owner-pr-bootstrap/verdict-measurement-436",
  [PUBLICATION_PERMIT_LANE]: "owner-pr-bootstrap/publication-permit-418",
  [REGULAR_ROLES_LANE]: "owner-pr-bootstrap/regular-roles-417",
  [CHECKPOINT_LANE]: "owner-pr-bootstrap/capped-checkpoints-339",
  [HANDOFF_LANE]: "owner-pr-bootstrap/consistent-handoffs-342",
  [PILOT_RENEWAL_LANE]: "owner-pr-bootstrap/pilot-renewal-373",
  [REGISTRY_RETRY_BOOTSTRAP_KEY]: "owner-pr-bootstrap/runtime-proof-373-retry-408",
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
    bootstrapKeyFor(plan?.target) === key &&
    validPlan(plan, validBootstrapTarget, { allowShorterWindow: policyBoundBootstrapKey(key) });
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

// Match both records. A successful attempt, a changed charge or an unsettled
// job cannot open the recovery reservation.
async function settledFirstHandoff(store, snapshot) {
  try {
    const { plan, receipt } = await readBootstrap(store, snapshot, CONTINUOUS_ARCHIVE);
    return Boolean(plan && receipt &&
      c.hash(plan) === "77850d395b0711736b7a808b0da9d49a4d3207f26a41736f2372f8511c59dcca" &&
      c.hash(receipt) === "a27393fbe9daeeaeab17bea1be9e2853f830837c118effccfbaac9c6b1fa9afb");
  } catch {
    return false;
  }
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
  authorizeRegistryCost,
  now = store.now,
}) {
  const registry = policyBoundBootstrapKey(key);
  if (
    !c.stringMatch(c.SHA, expectedHead) ||
    !positive(reviewId) ||
    key === CONTINUOUS_ARCHIVE || key === PUBLICATION_ARCHIVE || !Object.hasOwn(bootstrapPaths, key) ||
    !positive(pull) ||
    (key === "initial" ? pull !== BOOTSTRAP_PULL : pull <= BOOTSTRAP_PULL || reviewSource !== "codex-check") ||
    !["github-review", "codex-check"].includes(reviewSource) ||
    !numericId(verifyRunId) ||
    !numericId(reviewRunId) ||
    verifyRunId === reviewRunId ||
    typeof now !== "function" ||
    typeof (registry ? authorizeRegistryCost : checkCost) !== "function"
  )
    return hold("INPUT");
  try {
    const { readBootstrapPR, readBootstrapJob, validBootstrapTarget, bootstrapChecksCurrent } =
      bootstrapEvidence();
    const snapshot = await store.read();
    const queued = [RECEIPT_LANE, RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE,
      CORRECTION_LANE, CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE,
      CLOSURE_LANE, COMPLETION_LANE,
      BOUNDS_LANE, BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE,
      WEEKLY_LANE, WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE,
      MEASUREMENT_LANE, TERMINAL_LANE, TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE,
      PAGINATION_LANE, PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE,
      CONTINUOUS_LANE, BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE].includes(key)
      ? { head: expectedHead, verifyRunId, reviewRunId } : undefined;
    if (!(await checkOwnerMode(api, snapshot, queued))) return hold(queued ? "PAUSED_BEFORE_QUEUE" : "PAUSED");
    if (await readOwnerPlan(store, snapshot)) return hold("ACTIVE");
    if ((await readBootstrap(store, snapshot, key)).plan) return hold("USED");
    if (await hasActiveBootstrap(store, snapshot)) return hold("ACTIVE");
    const currentCost = () => registry ? authorizeRegistryCost(now()) : checkCost(now() + reservedMs);
    const cost = await currentCost();
    if (
      registry
        ? !c.exact(cost, ["costPolicyDigest", "costPolicyExpiresAt"]) ||
          !c.stringMatch(c.DIGEST, cost.costPolicyDigest) || !c.isCanonicalDate(cost.costPolicyExpiresAt)
        : cost !== true
    ) return hold("COST");
    const costDeadline = registry ? Date.parse(cost?.costPolicyExpiresAt) : Infinity;
    if (now() + reservedMs >= costDeadline) return hold("COST");

    async function readEvidence() {
      const target = await readBootstrapPR(api, reviewId, reviewSource, key, pull, {
        store, snapshot, ...(registry ? { registryCost: cost } : {}),
      });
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
    if (issued + reservedMs >= costDeadline) return hold("COST");
    const plan = {
      version: 1,
      ...current,
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(Math.min(issued + approvalMs, costDeadline)).toISOString(),
    };
    if (!validBootstrapPlan(plan, key)) return hold("EVIDENCE");
    const record = c.json(plan);
    const ref = await store.save(snapshot.state, { [bootstrapPaths[key] + "/reservation.json"]: record }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (
          fresh.ref !== snapshot.ref ||
          !same(await currentCost(), cost) ||
          !(await checkOwnerMode(api, fresh, queued)) ||
          !same(await readEvidence(), current) ||
          (await store.read()).ref !== fresh.ref ||
          now() + reservedMs >= Date.parse(plan.expiresAt)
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
    const expiresAt = Date.parse(plan.expiresAt);
    if (!(store.now() < expiresAt)) return hold("EXPIRED");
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
    if (!(store.now() < expiresAt)) return hold("EXPIRED");
    return { ok: true, reason: "OWNER_PR_BOOTSTRAP_MERGE_READY", pull, head, base, ref: fresh.ref };
  } catch {
    return hold("EVIDENCE");
  }
}

module.exports = {
  reserveBootstrap,
  settledFirstHandoff,
  readBootstrap,
  readBootstrapPlan,
  hasActiveBootstrap,
  settleBootstrap,
  checkBootstrapMergeReady,
};
