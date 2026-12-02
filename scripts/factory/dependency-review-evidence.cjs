const c = require("./lifecycle-contract.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { assertTokenReceipt } = require("./resource-policy.cjs");

const marker = "Factory dependency review result ";
const maxResultBytes = 24000;

function dependencyReviewIdentity({ lifecycle, grant, jobId, ci }) {
  const origin = lifecycle.dependencyOrigin;
  return {
    version: 1,
    lifecycleId: lifecycle.id,
    grantId: grant.run.requestKey,
    head: lifecycle.head,
    base: origin.base,
    pullRequest: origin.pullRequest,
    criteriaHash: lifecycle.criteriaHash,
    ciRunId: ci.runId,
    ciRunAttempt: ci.runAttempt,
    runId: grant.run.runId,
    runAttempt: grant.run.runAttempt,
    jobId,
  };
}

function verifyReviewUsage(
  receipts,
  identity,
  run,
  start,
  end,
  { policyDigest, partial = false } = {}
) {
  if (
    !Array.isArray(receipts) ||
    (!partial && receipts.at(-1)?.kind !== "final") ||
    (partial && receipts.some((receipt) => receipt?.kind === "final")) ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start > end
  )
    return false;
  const { sessionId } = receipts[0] ?? {};
  const policy = policyDigest ?? receipts[0]?.policyDigest;
  const seen = new Set();
  let last = start;
  for (const [index, receipt] of receipts.entries()) {
    assertTokenReceipt(receipt, { ...identity, run, modelJobIds: [identity.jobId] });
    const time = Date.parse(receipt.observedAt);
    if (
      receipt.sessionId !== sessionId ||
      receipt.policyDigest !== policy ||
      time < last ||
      time > end ||
      seen.has(receipt.eventId) ||
      (receipt.kind === "final" && index !== receipts.length - 1)
    )
      return false;
    seen.add(receipt.eventId);
    last = time;
  }
  return true;
}

function verifyReviewProviderWait(wait, start, end) {
  if (!c.exact(wait, ["scope", "source", "observedAt", "resetAt"])) return false;
  const observed = Date.parse(wait.observedAt);
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    c.isCanonicalDate(wait.observedAt) &&
    start <= observed &&
    observed <= end &&
    c.validProviderScope(wait.scope) &&
    (wait.source === "sdk-retry-429"
      ? wait.scope === "unknown" && wait.resetAt === null
      : wait.source === "subscription-rate-limit" &&
        (wait.resetAt === null ||
          (wait.scope !== "unknown" &&
            c.isCanonicalDate(wait.resetAt) &&
            Date.parse(wait.resetAt) > observed)))
  );
}

function readDependencyReview({ log, lifecycle, grant, evidence, witness, worker }) {
  if (
    typeof log !== "string" ||
    Buffer.byteLength(log) > 262144 ||
    (!["passed", "rework"].includes(witness.outcome) && !witness.dependencyQuota) ||
    worker.outcomeJob !== "observe" ||
    !worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === true)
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
  const result = JSON.parse(lines[0].slice(marker.length));
  const ci = { runId: result?.ciRunId, runAttempt: result?.ciRunAttempt };
  const expected = dependencyReviewIdentity({ lifecycle, grant, jobId: model.jobId, ci });
  const start = Date.parse(model.startedAt);
  const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
  const quota = witness.outcome === "failed";
  if (
    !c.exact(result, [
      ...Object.keys(expected),
      "observerJobId",
      "outcome",
      quota ? "providerWait" : "reviewDigest",
      "receipts",
    ]) ||
    Object.keys(expected).some((key) => result[key] !== expected[key]) ||
    !numericId(ci.runId) ||
    !Number.isSafeInteger(ci.runAttempt) ||
    ci.runAttempt < 1 ||
    result.outcome !== witness.outcome ||
    result.observerJobId !== observer.jobId ||
    (quota
      ? !verifyReviewProviderWait(result.providerWait, start, end)
      : !c.stringMatch(c.DIGEST, result.reviewDigest)) ||
    !verifyReviewUsage(
      result.receipts,
      expected,
      grant.run,
      start,
      quota ? Date.parse(result.providerWait.observedAt) : end,
      { partial: quota }
    )
  )
    return null;
  return result;
}

module.exports = {
  marker,
  maxResultBytes,
  dependencyReviewIdentity,
  verifyReviewUsage,
  verifyReviewProviderWait,
  readDependencyReview,
};
