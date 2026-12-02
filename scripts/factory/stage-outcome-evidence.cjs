const c = require("./lifecycle-contract.cjs");
const { validStageFailure } = require("./lifecycle-recovery.cjs");

const outcomes = ["passed", "rework", "failed"];
const stepNames = outcomes.map((outcome) => "Factory result " + outcome);
const dependencyQuotaStep = "Factory dependency quota receipt";
const millis = (value) => (typeof value === "string" ? Date.parse(value) : NaN);

function readOutcomeWitness({ rawJob, jobs, phase, runConclusion, dependencyReview = false }) {
  const job = jobs.find(({ jobId }) => jobId === String(rawJob?.id));
  if (
    job?.conclusion !== "success" ||
    !Array.isArray(rawJob.steps) ||
    jobs.some(
      ({ jobId, completedAt }) =>
        jobId !== job.jobId &&
        completedAt !== null &&
        !(millis(completedAt) <= millis(job.startedAt))
    )
  )
    return null;

  const markers = rawJob.steps.filter((step) => step?.name?.startsWith?.("Factory result "));
  if (
    markers.length !== outcomes.length ||
    new Set(markers.map(({ name }) => name)).size !== outcomes.length ||
    new Set(markers.map(({ number }) => number)).size !== outcomes.length ||
    markers.some(
      ({ name, number, status, conclusion }) =>
        !stepNames.includes(name) ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        status !== "completed" ||
        !["success", "skipped"].includes(conclusion)
    )
  )
    return null;
  const successful = markers.filter(({ conclusion }) => conclusion === "success");
  if (successful.length !== 1) return null;
  const witness = successful[0];
  const outcome = outcomes[stepNames.indexOf(witness.name)];
  if (
    (outcome === "rework" && phase !== "review") ||
    (outcome === "failed"
      ? !["success", "failure"].includes(runConclusion)
      : runConclusion !== "success" || jobs.some(({ conclusion }) => conclusion !== "success")) ||
    !(
      millis(job.startedAt) <= millis(witness.started_at) &&
      millis(witness.started_at) <= millis(witness.completed_at) &&
      millis(witness.completed_at) <= millis(job.completedAt)
    )
  )
    return null;

  const labels = rawJob.steps.filter((step) => step?.name?.startsWith?.("Factory failure "));
  let failure;
  if (labels.length) {
    const [label] = labels;
    const parsed = /^Factory failure ([A-Z_]+) ([a-f0-9]{64})$/.exec(label?.name);
    failure = parsed && { errorCode: parsed[1], evidenceDigest: parsed[2] };
    if (
      labels.length !== 1 ||
      outcome !== "failed" ||
      !validStageFailure(failure) ||
      !Number.isSafeInteger(label.number) ||
      label.number <= witness.number ||
      markers.some((step) => step.number === label.number) ||
      label.status !== "completed" ||
      label.conclusion !== "success" ||
      !(
        millis(witness.completed_at) <= millis(label.started_at) &&
        millis(label.started_at) <= millis(label.completed_at) &&
        millis(label.completed_at) <= millis(job.completedAt)
      )
    )
      return null;
  }

  const quota = dependencyReview
    ? rawJob.steps.filter((step) => step?.name === dependencyQuotaStep)
    : [];
  const [quotaStep] = quota;
  if (
    quota.length &&
    (quota.length !== 1 ||
      quotaStep.status !== "completed" ||
      !["success", "skipped"].includes(quotaStep.conclusion) ||
      !Number.isSafeInteger(quotaStep.number) ||
      quotaStep.number <= witness.number ||
      markers.some(({ number }) => number === quotaStep.number) ||
      (quotaStep.conclusion === "success" &&
        (outcome !== "failed" ||
          failure ||
          jobs.some(({ conclusion }) => conclusion !== "success") ||
          !(
            millis(witness.completed_at) <= millis(quotaStep.started_at) &&
            millis(quotaStep.started_at) <= millis(quotaStep.completed_at) &&
            millis(quotaStep.completed_at) <= millis(job.completedAt)
          ))))
  )
    return null;
  const dependencyQuota = quotaStep?.conclusion === "success";
  return {
    outcome,
    runConclusion,
    ...(failure ? { failure } : {}),
    ...(dependencyQuota ? { dependencyQuota: true } : {}),
    outcomeDigest: c.hash({
      ...(failure ? { failure } : {}),
      ...(dependencyQuota
        ? {
            dependencyQuota: {
              number: quotaStep.number,
              startedAt: quotaStep.started_at,
              completedAt: quotaStep.completed_at,
            },
          }
        : {}),
      jobId: job.jobId,
      runId: job.runId,
      runAttempt: job.runAttempt,
      host: job.workflowSha,
      head: job.head,
      requestKey: job.requestKey,
      phase,
      runConclusion,
      steps: markers
        .map((item) => ({
          name: item.name,
          number: item.number,
          conclusion: item.conclusion,
          ...(item === witness
            ? { startedAt: item.started_at, completedAt: item.completed_at }
            : {}),
        }))
        .sort((a, b) => a.number - b.number),
    }),
  };
}

function validCompletion(receipt, owner) {
  return (
    owner &&
    c.exact(receipt, [
      "outcome",
      "runId",
      "runAttempt",
      "grantId",
      "outcomeDigest",
      "effectDigest",
      ...(Object.hasOwn(receipt ?? {}, "disposition") ? ["disposition", "pullRequest"] : []),
      ...(receipt?.disposition === "merge-recovered" ? ["releaseSha"] : []),
      ...(Object.hasOwn(receipt ?? {}, "failure") ? ["failure"] : []),
    ]) &&
    outcomes.includes(receipt.outcome) &&
    (!Object.hasOwn(receipt, "disposition") ||
      (["publication-recovered", "merge-recovered"].includes(receipt.disposition) &&
        receipt.outcome === "failed" &&
        Number.isSafeInteger(receipt.pullRequest) &&
        receipt.pullRequest > 0 &&
        (receipt.disposition !== "merge-recovered" || c.stringMatch(c.SHA, receipt.releaseSha)))) &&
    (!Object.hasOwn(receipt, "failure") ||
      (receipt.outcome === "failed" &&
        receipt.disposition === undefined &&
        validStageFailure(receipt.failure))) &&
    receipt.runId === owner.runId &&
    receipt.runAttempt === owner.runAttempt &&
    receipt.grantId === owner.grantId &&
    c.stringMatch(c.DIGEST, receipt.outcomeDigest) &&
    c.stringMatch(c.DIGEST, receipt.effectDigest)
  );
}
module.exports = { readOutcomeWitness, validCompletion };
