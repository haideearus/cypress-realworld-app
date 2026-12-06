const c = require("./lifecycle-contract.cjs");
const { numericId, STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
const { verifyReviewUsage, verifyReviewProviderWait, maxResultBytes } = require("./dependency-review-evidence.cjs");
const { identity: usageIdentity } = require("./usage-receipts.cjs");

const marker = "Factory normal review result ";
const failureMarker = "Factory normal review failed usage ";
const failureReasons = new Set([
  "HOLD_NORMAL_REVIEW_VERDICT",
  "HOLD_NORMAL_REVIEW_USAGE",
  "HOLD_NORMAL_REVIEW_SCAN",
  "HOLD_NORMAL_REVIEW_PACKET",
  "HOLD_NORMAL_REVIEW_RUNTIME",
  "HOLD_NORMAL_REVIEW_PROVIDER_WAIT",
]);
const hostedTimestamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)[ \t]+/;
const identityFields = [
  "version",
  "lifecycleId",
  "grantId",
  "head",
  "base",
  "pullRequest",
  "criteriaHash",
  "ciRunId",
  "ciRunAttempt",
  "ciTerminalDigest",
  "runId",
  "runAttempt",
  "jobId",
  "observerJobId",
];
const fields = [...identityFields, "outcome", "reviewDigest", "resultDigest"];
const positive = (value) => Number.isSafeInteger(value) && value > 0;

function normalReviewIdentity({ lifecycle, grant, jobId, ci }) {
  return {
    version: 1,
    lifecycleId: lifecycle.id,
    grantId: grant.run.requestKey,
    head: lifecycle.head,
    base: ci.base,
    pullRequest: ci.pullRequest,
    criteriaHash: lifecycle.criteriaHash,
    ciRunId: ci.runId,
    ciRunAttempt: ci.runAttempt,
    ciTerminalDigest: ci.terminalDigest,
    runId: grant.run.runId,
    runAttempt: grant.run.runAttempt,
    jobId,
  };
}

function validNormalReviewIdentity(result, expected) {
  return (
    result.version === 1 &&
    c.stringMatch(c.ID, result.lifecycleId) &&
    c.stringMatch(c.MUTATION, result.grantId) &&
    [result.head, result.base].every((value) => c.stringMatch(c.SHA, value)) &&
    result.head !== result.base &&
    [result.pullRequest, result.ciRunAttempt, result.runAttempt].every(positive) &&
    [result.ciRunId, result.runId, result.jobId, result.observerJobId].every(numericId) &&
    result.jobId !== result.observerJobId &&
    [result.criteriaHash, result.ciTerminalDigest].every(
      (value) => c.stringMatch(c.DIGEST, value)
    ) &&
    Object.entries(expected).every(([key, value]) => result[key] === value)
  );
}

function validateNormalReviewResult(result, expected = {}) {
  return (
    c.exact(result, fields) &&
    validNormalReviewIdentity(result, expected) &&
    [result.reviewDigest, result.resultDigest].every((value) => c.stringMatch(c.DIGEST, value)) &&
    ["passed", "rework"].includes(result.outcome)
  );
}

function normalReviewSummary(result) {
  const { receipts, ...summary } = result;
  return { ...summary, resultDigest: c.hash(result) };
}

function validFailureUsage(receipts, identity, run, start, end) {
  return (
    Array.isArray(receipts) && receipts.length > 0 &&
    verifyReviewUsage(receipts, identity, run, start, end, { partial: receipts.at(-1)?.kind !== "final" })
  );
}

function encodeNormalReviewUsage({ reason, receipts }) {
  try {
    if (failureReasons.has(reason) && Array.isArray(receipts) && receipts.length > 0) {
      const first = receipts[0];
      const run = usageIdentity(first.identity);
      const { lifecycleId, grantId } = first;
      if (
        run.workflowPath === STAGE_WORKFLOW && c.stringMatch(c.ID, lifecycleId) &&
        c.stringMatch(c.MUTATION, grantId) &&
        validFailureUsage(receipts, { lifecycleId, grantId, jobId: run.jobId }, run,
          Date.parse(first.observedAt), Date.parse(receipts.at(-1).observedAt))
      ) {
        const line = failureMarker + JSON.stringify({ version: 1, reason, receipts });
        if (Buffer.byteLength(line) <= maxResultBytes) return line;
      }
    }
  } catch {
    // Nothing from an invalid receipt belongs in a hosted log.
  }
  throw Error("Invalid normal review usage");
}

// The caller obtains this exact stage log and terminal evidence from the provider.
function readNormalReviewUsage({ log, lifecycle, grant, evidence, worker }) {
  try {
    const { run } = grant;
    if (
      typeof log !== "string" || Buffer.byteLength(log) > 262144 ||
      lifecycle?.kind !== "ticket" || lifecycle.phase !== "review" || lifecycle.dependencyOrigin ||
      grant.phase !== "review" || run?.workflowPath !== STAGE_WORKFLOW || run.head !== lifecycle.head ||
      !c.stringMatch(c.ID, lifecycle.id) || !c.stringMatch(c.MUTATION, run.requestKey) ||
      !c.stringMatch(c.DIGEST, evidence?.evidenceDigest) || c.json(evidence.run) !== c.json(run) ||
      worker?.outcomeJob !== "observe" || worker.jobs?.length !== 2 ||
      !worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === true) ||
      !worker.jobs.some(({ key, recordsTokens }) => key === "observe" && recordsTokens === false) ||
      evidence.jobs?.length !== 2
    ) return null;

    const model = evidence.jobs.find(({ key }) => key === "stage");
    const observer = evidence.jobs.find(({ key }) => key === "observe");
    if (
      model?.status !== "completed" || model.conclusion !== "failure" || model.runnerless === true ||
      observer?.status !== "completed" || observer.conclusion !== "skipped" ||
      ![model.jobId, observer.jobId].every(numericId) || model.jobId === observer.jobId ||
      !Object.entries(run).every(([key, value]) => model[key] === value && observer[key] === value) ||
      typeof model.startedAt !== "string" || typeof model.completedAt !== "string"
    ) return null;

    const matching = log.split(/\r?\n/).filter((line) => line.replace(hostedTimestamp, "").startsWith(failureMarker));
    if (matching.length !== 1) return null;
    const dated = hostedTimestamp.exec(matching[0]);
    if (!dated) return null;
    const line = matching[0].slice(dated[0].length);
    if (Buffer.byteLength(line) > maxResultBytes) return null;
    const start = Date.parse(model.startedAt);
    const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
    const loggedAt = Date.parse(dated[1]);
    const packet = JSON.parse(line.slice(failureMarker.length));
    if (
      !Number.isFinite(loggedAt) || !(start <= loggedAt && loggedAt <= end) ||
      !c.exact(packet, ["version", "reason", "receipts"]) || packet.version !== 1 ||
      !failureReasons.has(packet.reason) ||
      JSON.stringify(packet) !== line.slice(failureMarker.length) ||
      !validFailureUsage(packet.receipts, { lifecycleId: lifecycle.id, grantId: run.requestKey, jobId: model.jobId }, run, start, loggedAt)
    ) return null;
    return { reason: packet.reason, receipts: packet.receipts };
  } catch {
    return null;
  }
}

function normalReviewQuotaWitness(witness) {
  return witness?.outcome === "failed" && witness.runConclusion === "success" && !witness.failure;
}

function readNormalReview({ log, lifecycle, grant, evidence, witness, worker }) {
  const quota = normalReviewQuotaWitness(witness);
  if (
    typeof log !== "string" ||
    Buffer.byteLength(log) > 262144 ||
    (!quota && !["passed", "rework"].includes(witness?.outcome)) ||
    worker.outcomeJob !== "observe" ||
    worker.jobs.length !== 2 ||
    !worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === true) ||
    !worker.jobs.some(({ key, recordsTokens }) => key === "observe" && recordsTokens === false)
  )
    return null;
  const model = evidence.jobs.find(({ key }) => key === "stage");
  const observer = evidence.jobs.find(({ key }) => key === "observe");
  if (model?.conclusion !== "success" || observer?.conclusion !== "success") return null;
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z[ \t]+/, ""))
    .filter((line) => line.startsWith(marker));
  if (lines.length !== 1 || Buffer.byteLength(lines[0]) > maxResultBytes) return null;
  try {
    const result = JSON.parse(lines[0].slice(marker.length));
    if (!c.exact(result, [...identityFields, "outcome", quota ? "providerWait" : "reviewDigest", "receipts"]))
      return null;
    const expected = normalReviewIdentity({
      lifecycle,
      grant,
      jobId: model.jobId,
      ci: {
        base: result.base,
        pullRequest: result.pullRequest,
        runId: result.ciRunId,
        runAttempt: result.ciRunAttempt,
        terminalDigest: result.ciTerminalDigest,
      },
    });
    if (!validNormalReviewIdentity(result, { ...expected, observerJobId: observer.jobId, outcome: witness.outcome }))
      return null;
    const start = Date.parse(model.startedAt);
    const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
    const valid = quota
      ? verifyReviewProviderWait(result.providerWait, start, end)
      : c.stringMatch(c.DIGEST, result.reviewDigest);
    const usageEnd = quota ? Date.parse(result.providerWait?.observedAt) : end;
    return valid && verifyReviewUsage(result.receipts, expected, grant.run, start, usageEnd, { partial: quota })
      ? result
      : null;
  } catch {
    return null;
  }
}

module.exports = {
  marker,
  normalReviewIdentity,
  validateNormalReviewResult,
  normalReviewSummary,
  normalReviewQuotaWitness,
  readNormalReview,
  encodeNormalReviewUsage,
  readNormalReviewUsage,
};
