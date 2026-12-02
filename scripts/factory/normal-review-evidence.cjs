const c = require("./lifecycle-contract.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { verifyReviewUsage, maxResultBytes } = require("./dependency-review-evidence.cjs");

const marker = "Factory normal review result ";
const fields = [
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
  "outcome",
  "reviewDigest",
  "resultDigest",
];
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

function validateNormalReviewResult(result, expected = {}) {
  return (
    c.exact(result, fields) &&
    result.version === 1 &&
    c.stringMatch(c.ID, result.lifecycleId) &&
    c.stringMatch(c.MUTATION, result.grantId) &&
    [result.head, result.base].every((value) => c.stringMatch(c.SHA, value)) &&
    result.head !== result.base &&
    [result.pullRequest, result.ciRunAttempt, result.runAttempt].every(positive) &&
    [result.ciRunId, result.runId, result.jobId, result.observerJobId].every(numericId) &&
    result.jobId !== result.observerJobId &&
    [result.criteriaHash, result.ciTerminalDigest, result.reviewDigest, result.resultDigest].every(
      (value) => c.stringMatch(c.DIGEST, value)
    ) &&
    ["passed", "rework"].includes(result.outcome) &&
    Object.entries(expected).every(([key, value]) => result[key] === value)
  );
}

function normalReviewSummary(result) {
  const { receipts, ...summary } = result;
  return { ...summary, resultDigest: c.hash(result) };
}

function readNormalReview({ log, lifecycle, grant, evidence, witness, worker }) {
  if (
    typeof log !== "string" ||
    Buffer.byteLength(log) > 262144 ||
    !["passed", "rework"].includes(witness?.outcome) ||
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
    if (!c.exact(result, [...fields.filter((field) => field !== "resultDigest"), "receipts"]))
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
    if (
      !validateNormalReviewResult(normalReviewSummary(result), {
        ...expected,
        observerJobId: observer.jobId,
        outcome: witness.outcome,
      })
    )
      return null;
    const start = Date.parse(model.startedAt);
    const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
    return verifyReviewUsage(result.receipts, expected, grant.run, start, end) ? result : null;
  } catch {
    return null;
  }
}

module.exports = {
  marker,
  normalReviewIdentity,
  validateNormalReviewResult,
  normalReviewSummary,
  readNormalReview,
};
