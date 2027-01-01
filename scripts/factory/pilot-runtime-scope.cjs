const c = require("./lifecycle-contract.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { STAGE_WORKFLOW, numericId } = require("./stage-dispatch-contract.cjs");

const profiles = require("./qualification-exercise.cjs");
const kind = "ordinary-first-pass-pilot";
const runtime = "factory-supervisor-sdk@0.3.322";
const sha = (value) => c.stringMatch(c.SHA, value);
const digest = (value) => c.stringMatch(c.DIGEST, value);
const ms = (value) => Number.isSafeInteger(value) && value >= 0;
const utc = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

const codeRebaseNamespace = "pilot-code-rebase:";
const heldCodeOutcome = "HOLD_ORDINARY_CODE_OUTCOME";
const heldCodeQueuedReason = "PILOT_CODE_CONTINUATION";
const heldCodeContinuation = (permit) => permit?.kind === "held-outcome";
const watchdogCodeContinuation = (permit) => permit?.kind === "watchdog-timeout";
const scopedCodeContinuation = (permit) => heldCodeContinuation(permit) || watchdogCodeContinuation(permit);
const watchdogRetryQueued = (lifecycle) => lifecycle.phase === "code" && lifecycle.status === "queued" &&
  lifecycle.reason === "STAGE_RETRY_SCHEDULED" && c.isCanonicalDate(lifecycle.nextEligibleAt) &&
  lifecycle.stageFailure?.errorCode === "CODE_RUNNER_TIMEOUT";
const codeRebaseId = (id, head, permit) =>
  codeRebaseNamespace + c.hash([
    id, permit.priorHead, head, scopedCodeContinuation(permit) ? c.hash(permit) : permit.stopReceiptDigest,
  ]);

function validCodeContinuation(permit) {
  const scoped = scopedCodeContinuation(permit);
  const watchdog = watchdogCodeContinuation(permit);
  return (
    c.exact(permit, [
      "priorHead",
      "stageGrantId",
      "stageRunId",
      "stageActualMs",
      "stageTerminalDigest",
      "completionRunId",
      "completionActualMs",
      "completionTerminalDigest",
      ...(scoped ? ["kind", "historyDigest", "consumedRunnerMs", "stageReleaseDigest",
        "completionSettleDigest"] : ["stopReceiptDigest"]),
      ...(watchdog ? ["timeoutOutcomeDigest", "seedDigest"] : []),
    ]) &&
    sha(permit.priorHead) &&
    /^pickup:[a-f0-9]{64}$/.test(permit.stageGrantId) &&
    numericId(permit.stageRunId) &&
    numericId(permit.completionRunId) &&
    permit.stageRunId !== permit.completionRunId &&
    [permit.stageActualMs, permit.completionActualMs].every(
      (elapsed) => ms(elapsed) && elapsed > 0
    ) &&
    [permit.stageTerminalDigest, permit.completionTerminalDigest].every(digest) &&
    (!watchdog || (digest(permit.timeoutOutcomeDigest) && digest(permit.seedDigest))) &&
    (scoped
      ? [permit.historyDigest, permit.stageReleaseDigest, permit.completionSettleDigest].every(digest) &&
        ms(permit.consumedRunnerMs) && permit.consumedRunnerMs >= permit.stageActualMs + permit.completionActualMs
      : digest(permit.stopReceiptDigest))
  );
}

// A renewal changes the authorization for future work only. The original
// digest in hostedEvidence remains bound to the protected CI observation.
function pilotCostDigest(proof) {
  return proof?.scope?.renewal?.costPolicyDigest ?? proof?.hostedEvidence?.costPolicyDigest;
}

function exerciseWorkflow(scope, hosted) {
  const exercise = profiles.forScope(scope);
  if (exercise.receiverIdentity) return require("./native-ci-index.cjs").CORRECTION_CI_BLOB;
  if (exercise.displayName) return require("./native-ci-index.cjs").RECEIPT_CI_BLOB;
  if (exercise.amountBounds && scope.exercise === exercise.correction)
    return require("./native-ci-index.cjs").BOUNDS_CI_BLOB;
  if (exercise.amountBounds) return require("./native-ci-index.cjs").WEEKLY_CI_BLOB;
  if (exercise.calendarDate) return require("./native-ci-index.cjs").MEASURED_CI_BLOB;
  if (exercise.exactFunds) {
    // The superseded measurement is historical. Never accept its workflow on a new release.
    const index = require("./native-ci-index.cjs");
    return hosted.checkout === "3f912500a776b49cd771f10b17111f958c96a357"
      ? index.HANDOFF_CI_455_BLOB : index.PAGINATION_CI_BLOB;
  }
  if (exercise.label) return require("./native-ci-index.cjs").RENEW_CI_WORKFLOW_BLOB;
  const index = require("./native-ci-index.cjs");
  if (scope.exercise === exercise.formatted) return index.PUBLICATION_CI_WORKFLOW_BLOB;
  if (scope.exercise === exercise.submission) return index.DURABLE_CI_WORKFLOW_BLOB;
  return scope.exercise === exercise.recovery ? index.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB :
    index.QUALIFICATION_CI_WORKFLOW_BLOB;
}

const reviewMeasurement = (scope, hosted) =>
  scope?.issue === 433 && !Object.hasOwn(scope, "codeContinuation") &&
  !Object.hasOwn(scope, "exercise") &&
  [require("./native-ci-index.cjs").VERDICT_CI_WORKFLOW_BLOB,
    require("./native-ci-index.cjs").REWORK_CI_WORKFLOW_BLOB].includes(hosted?.workflowBlob);

function validRenewal(scope, hosted, now) {
  if (!Object.hasOwn(scope, "renewal")) return true;
  const renewal = scope.renewal;
  const { REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB, PILOT_RENEWAL_CI_WORKFLOW_BLOB } = require("./native-ci-index.cjs");
  const exerciseReceipt = profiles.forScope(scope).selected(scope) &&
    hosted.workflowBlob === exerciseWorkflow(scope, hosted);
  const manual = scope.issue === 373 && !Object.hasOwn(scope, "codeContinuation") &&
    [REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB, PILOT_RENEWAL_CI_WORKFLOW_BLOB].includes(hosted.workflowBlob);
  return (manual || exerciseReceipt || reviewMeasurement(scope, hosted)) &&
    c.exact(renewal, ["costPolicyDigest", "priorExpiresAt", "verifiedAt"]) &&
    digest(renewal.costPolicyDigest) && renewal.costPolicyDigest !== hosted.costPolicyDigest &&
    utc(renewal.verifiedAt) && utc(renewal.priorExpiresAt) &&
    Date.parse(hosted.observedAt) <= Date.parse(renewal.verifiedAt) &&
    Date.parse(renewal.verifiedAt) <= now &&
    Date.parse(hosted.observedAt) <= Date.parse(renewal.priorExpiresAt) &&
    Date.parse(renewal.priorExpiresAt) < Date.parse(scope.expiresAt);
}

function exactPilot(proof, role, { issue, criteriaHash, policyId, now }) {
  if (
    !["code", "review"].includes(role) ||
    !c.exact(proof, [
      "version",
      "kind",
      "runtime",
      "verified",
      "helperCoverage",
      "cleanupReserveMs",
      "controllerVersion",
      "sdkLockDigest",
      "roles",
      "scope",
      "hostedEvidence",
    ]) ||
    proof.version !== 3 ||
    proof.kind !== kind ||
    proof.runtime !== runtime ||
    proof.verified !== true ||
    proof.helperCoverage !== "unknown" ||
    !digest(proof.controllerVersion) ||
    !digest(proof.sdkLockDigest) ||
    !ms(proof.cleanupReserveMs) ||
    proof.cleanupReserveMs === 0 ||
    (issue === 433
      ? role !== "review" || !reviewMeasurement(proof.scope, proof.hostedEvidence) ||
        c.json(proof.roles) !== c.json(["review"])
      : c.json(proof.roles) !== c.json(["code", "review"])) ||
    !Number.isSafeInteger(issue) ||
    issue < 1 ||
    !Number.isFinite(now)
  )
    return false;
  const { scope, hostedEvidence: hosted } = proof;
  const exercise = profiles.forScope(scope);
  return (
    c.exact(scope, [
      "issue",
      "criteriaHash",
      "policyId",
      "expiresAt",
      ...(exercise.needsMeasurement ? ["measurementHead"] : []),
      ...(Object.hasOwn(scope ?? {}, "renewal") ? ["renewal"] : []),
      ...(Object.hasOwn(scope ?? {}, "codeContinuation") ? ["codeContinuation"] : []),
      ...(Object.hasOwn(scope ?? {}, "exercise") ? ["exercise"] : []),
    ]) &&
    (!Object.hasOwn(scope, "exercise") || exercise.selected(scope)) &&
    (!Object.hasOwn(scope, "codeContinuation") || validCodeContinuation(scope.codeContinuation)) &&
    scope.issue === issue &&
    digest(criteriaHash) &&
    scope.criteriaHash === criteriaHash &&
    digest(policyId) &&
    scope.policyId === policyId &&
    utc(scope.expiresAt) &&
    c.exact(hosted, [
      "repositoryId",
      "workflowId",
      "runId",
      "jobId",
      "environmentId",
      "protectionRuleId",
      "runAttempt",
      "checkout",
      "workflowBlob",
      "observedAt",
      "terminalDigest",
      "costPolicyDigest",
      "normalCloseMs",
      "abortProcessExitMs",
    ]) &&
    hosted.repositoryId === "1453935262" &&
    hosted.runAttempt === 1 &&
    [
      hosted.workflowId,
      hosted.runId,
      hosted.jobId,
      hosted.environmentId,
      hosted.protectionRuleId,
    ].every(numericId) &&
    sha(hosted.checkout) &&
    (!exercise.needsMeasurement || scope.measurementHead === hosted.checkout) &&
    sha(hosted.workflowBlob) &&
    (scope.issue !== exercise.issue || (exercise.selected(scope) &&
      hosted.workflowBlob === exerciseWorkflow(scope, hosted))) &&
    digest(hosted.terminalDigest) &&
    digest(hosted.costPolicyDigest) &&
    utc(hosted.observedAt) &&
    Date.parse(hosted.observedAt) <= now &&
    now < Date.parse(scope.expiresAt) &&
    validRenewal(scope, hosted, now) &&
    [hosted.normalCloseMs, hosted.abortProcessExitMs].every(ms) &&
    hosted.abortProcessExitMs > 0 &&
    Math.max(hosted.normalCloseMs, hosted.abortProcessExitMs) <= proof.cleanupReserveMs
  );
}

function pilotGrantMatches(proof, role, grant, env, policyDigest, now) {
  const { issue } = proof.scope ?? {};
  const exercise = profiles.forIssue(issue);
  const { runId, runAttempt, workflowPath, workflowSha } = grant.identity;
  const ref = `refs/tags/factory-stage-${workflowSha}`;
  return (
    exactPilot(proof, role, {
      issue,
      criteriaHash: grant.acceptanceDigest,
      policyId: grant.policyId,
      now,
    }) &&
    pilotCostDigest(proof) === policyDigest &&
    (!exercise.selected(proof.scope) || exercise.controls(env)) &&
    grant.lifecycleId === `lc-${c.hash("issue:" + issue)}` &&
    grant.role === role &&
    (role !== "code" || grant.head === workflowSha) &&
    workflowPath === STAGE_WORKFLOW &&
    runAttempt === 1 &&
    env.FACTORY_LIFECYCLE_MODE === "runner-time" &&
    require("./ordinary-admission.cjs").ordinaryScope(env) === issue &&
    [undefined, "", "false"].includes(env.FACTORY_ORDINARY_PICKUP_ENABLED) &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_JOB === "stage" &&
    env.GITHUB_RUN_ATTEMPT === "1" &&
    env.GITHUB_RUN_ID === runId &&
    env.GITHUB_ACTOR_ID === "356310548" &&
    env.GITHUB_WORKFLOW_SHA === workflowSha &&
    env.GITHUB_REF === ref &&
    env.GITHUB_WORKFLOW_REF === `${REPOSITORY}/${STAGE_WORKFLOW}@${ref}`
  );
}

module.exports = {
  kind,
  runtime,
  exactPilot,
  pilotGrantMatches,
  pilotCostDigest,
  validCodeContinuation,
  codeRebaseId,
  codeRebaseNamespace,
  heldCodeContinuation,
  watchdogCodeContinuation,
  scopedCodeContinuation,
  watchdogRetryQueued,
  heldCodeOutcome,
  heldCodeQueuedReason,
};
