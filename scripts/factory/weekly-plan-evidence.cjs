const c = require("./lifecycle-contract.cjs");
const { assertTokenReceipt } = require("./resource-policy.cjs");
const { currentPlanWeek, validWeek } = require("./feature-contract.cjs");
const { validateOutput } = require("./feature-planner.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { secretLike } = require("./artifacts.cjs");

const MARKER = "Factory weekly result ";
const PROPOSAL_REASONS = ["PLAN_VERIFIED", "PLAN_NO_PROPOSALS", "PLAN_NO_ELIGIBLE_PROPOSALS"];
const FAILURE_REASONS = [
  "MODEL_STAGE_FAILED",
  "PLAN_OUTPUT_INVALID",
  "USAGE_INCOMPLETE",
  "HOLD_OUTPUT_EVIDENCE",
  "RUNNER_RESOURCES_EXHAUSTED",
  "CLAUDE_RUN_BUDGET_EXHAUSTED",
  "PROVIDER_QUOTA_EXHAUSTED",
  "QUOTA_RESET_UNKNOWN",
];
const fields = [
  "version",
  "lifecycleId",
  "grantId",
  "week",
  "head",
  "runId",
  "runAttempt",
  "jobId",
  "observerJobId",
  "proposals",
  "usageComplete",
  "receipts",
  "outcome",
  "reason",
  "evidenceDigest",
];

function weeklyPlanMarker(result) {
  return MARKER + c.hash(result);
}

function observedMarker(log) {
  if (typeof log !== "string" || Buffer.byteLength(log) > 262144) return null;
  const markers = log
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z[ \t]+/, ""))
    .filter((line) => line.startsWith(MARKER));
  return markers.length === 1 && c.stringMatch(c.DIGEST, markers[0].slice(MARKER.length))
    ? markers[0]
    : null;
}

function verifyWeeklyReceipt({ result, lifecycle, grant, evidence, witness, worker }) {
  if (
    !c.exact(result, fields) ||
    result.version !== 1 ||
    !validWeek(result.week) ||
    result.lifecycleId !== lifecycle.id ||
    lifecycle.sourceKey !== "plan:" + result.week ||
    result.grantId !== grant.run.requestKey ||
    result.head !== grant.run.head ||
    result.head !== lifecycle.head ||
    result.runId !== grant.run.runId ||
    result.runAttempt !== grant.run.runAttempt ||
    !numericId(result.jobId) ||
    !numericId(result.observerJobId) ||
    result.jobId === result.observerJobId ||
    !["passed", "failed"].includes(result.outcome) ||
    result.outcome !== witness.outcome ||
    !c.stringMatch(c.DIGEST, result.evidenceDigest) ||
    typeof result.usageComplete !== "boolean" ||
    !Array.isArray(result.receipts) ||
    Buffer.byteLength(c.json(result)) > 45000 ||
    secretLike(c.json(result))
  )
    return false;
  validateOutput({ proposals: result.proposals });
  if (
    result.outcome === "passed"
      ? !PROPOSAL_REASONS.includes(result.reason) ||
        result.proposals.length > 0 !== (result.reason === "PLAN_VERIFIED")
      : !FAILURE_REASONS.includes(result.reason) || result.proposals.length
  )
    return false;
  const model = evidence.jobs.find(({ key }) => key === "stage");
  const observer = evidence.jobs.find(({ key }) => key === worker.outcomeJob);
  if (
    !worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === true) ||
    worker.outcomeJob !== "observe" ||
    model?.jobId !== result.jobId ||
    observer?.jobId !== result.observerJobId ||
    model.conclusion !== "success" ||
    observer.conclusion !== "success" ||
    Date.parse(model.completedAt) > Date.parse(observer.startedAt)
  )
    return false;
  const events = new Set(),
    sessions = new Set();
  let last = Date.parse(model.startedAt),
    final = false;
  const ended = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
  for (const receipt of result.receipts) {
    assertTokenReceipt(receipt, { ...result, run: grant.run, modelJobIds: [result.jobId] });
    const at = Date.parse(receipt.observedAt);
    if (at < last || at > ended || final || events.has(receipt.eventId)) return false;
    last = at;
    events.add(receipt.eventId);
    sessions.add(receipt.sessionId);
    final = receipt.kind === "final";
  }
  return sessions.size <= 1 && result.usageComplete === (result.receipts.at(-1)?.complete === true);
}

function weeklyFailureState(lifecycle, grantId, reason, workflowBlob, sourceCurrent, now) {
  if (["PROVIDER_QUOTA_EXHAUSTED", "QUOTA_RESET_UNKNOWN"].includes(reason))
    return {
      ...lifecycle,
      status: "held-evidence",
      reason: "QUOTA_RESET_UNKNOWN",
      nextEligibleAt: null,
    };
  const { planRecovery } = require("./lifecycle-recovery.cjs");
  return planRecovery({
    lifecycle,
    grantId,
    workflowBlob,
    now,
    sourceCurrent: sourceCurrent && currentPlanWeek(lifecycle.sourceKey, now),
    failure: {
      errorCode: reason === "PLAN_OUTPUT_INVALID" ? "CHECK_FAILED" : "INFRASTRUCTURE_UNAVAILABLE",
      evidenceDigest: c.hash({ reason }),
    },
  });
}

module.exports = { weeklyPlanMarker, observedMarker, verifyWeeklyReceipt, weeklyFailureState };
