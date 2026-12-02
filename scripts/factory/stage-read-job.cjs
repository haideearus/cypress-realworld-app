const { ROOT } = require("./github.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");

async function identifyStageJobs(api, run, permission, jobKey, now, usesModel = true) {
  const limits = permission.jobs;
  if (
    !Array.isArray(limits) ||
    limits.length !== 2 ||
    !limits.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === usesModel) ||
    !limits.some(({ key, recordsTokens }) => key === "observe" && recordsTokens === false)
  )
    return null;
  const roster = await api.request(
    "GET",
    ROOT + "/actions/runs/" + run.runId + "/attempts/" + run.runAttempt + "/jobs?per_page=100"
  );
  const rows = roster?.jobs;
  if (
    !Array.isArray(rows) ||
    roster.total_count !== rows.length ||
    rows.length > limits.length ||
    new Set(rows.map((job) => job?.name)).size !== rows.length ||
    new Set(rows.map((job) => job?.id)).size !== rows.length ||
    rows.some(
      (job) =>
        !Number.isSafeInteger(job?.id) ||
        !numericId(String(job.id)) ||
        !limits.some(({ key }) => key === job.name) ||
        job.run_id !== Number(run.runId) ||
        job.run_attempt !== run.runAttempt ||
        job.head_sha !== run.workflowSha
    )
  )
    return null;
  const current = rows.find(({ name }) => name === jobKey);
  const stage = rows.find(({ name }) => name === "stage");
  const startedAt = Date.parse(current?.started_at);
  if (
    current?.status !== "in_progress" ||
    current.conclusion !== null ||
    current.completed_at !== null ||
    !Number.isFinite(startedAt) ||
    startedAt > now
  )
    return null;
  if (jobKey === "observe") {
    const start = Date.parse(stage?.started_at);
    const end = Date.parse(stage?.completed_at);
    if (
      stage?.status !== "completed" ||
      stage.conclusion !== "success" ||
      !(start <= end && end <= startedAt)
    )
      return null;
  }
  const bound = limits.find(({ key }) => key === jobKey);
  return {
    jobId: String(stage.id),
    currentJobId: String(current.id),
    jobStartedAt: startedAt,
    jobDeadline: startedAt + bound.timeoutMinutes * 60000,
    jobCleanupMs: bound.cleanupMs,
    modelStartedAt: Date.parse(stage.started_at),
    modelEndedAt: jobKey === "observe" ? Date.parse(stage.completed_at) + 999 : now,
    modelTimeoutMs: limits.find(({ key }) => key === "stage").timeoutMinutes * 60000,
  };
}

module.exports = { identifyStageJobs };
