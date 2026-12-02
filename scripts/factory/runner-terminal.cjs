const { measureTerminalJob } = require("./resource-policy.cjs");

const emptyName = (value) => value === undefined || value === null || value === "";

function readJob(raw, run, keys, hostHead) {
  if (
    !Number.isSafeInteger(raw?.id) ||
    raw.id < 1 ||
    String(raw.run_id) !== run.runId ||
    !Number.isSafeInteger(raw.run_id) ||
    raw.run_attempt !== run.runAttempt ||
    raw.head_sha !== hostHead ||
    !keys.has(raw.name)
  )
    return null;
  const job = {
    ...run,
    key: raw.name,
    jobId: String(raw.id),
    status: raw.status,
    conclusion: raw.conclusion,
    startedAt: raw.started_at,
    completedAt: raw.completed_at,
  };
  const noRunner = raw.runner_id === null || raw.runner_id === 0;
  if (job.conclusion === "skipped" || noRunner) {
    const needsExplicitIdentity = job.conclusion !== "skipped" || job.startedAt !== job.completedAt;
    if (
      !noRunner ||
      !["skipped", "cancelled", "failure"].includes(job.conclusion) ||
      !Array.isArray(raw.steps) ||
      raw.steps.length !== 0 ||
      !emptyName(raw.runner_name) ||
      !emptyName(raw.runner_group_name) ||
      ![undefined, null, 0].includes(raw.runner_group_id) ||
      (needsExplicitIdentity &&
        (raw.runner_name === undefined ||
          raw.runner_group_name === undefined ||
          raw.runner_group_id === undefined))
    )
      return null;

    // GitHub may timestamp a skip's scheduler decisions in reverse order. A
    // pre-run cancellation or protection rejection can span the queue wait.
    const schedulerTimes =
      job.conclusion === "skipped"
        ? { startedAt: job.completedAt, completedAt: job.startedAt }
        : { startedAt: job.startedAt, completedAt: job.completedAt };
    if (
      (job.startedAt !== null || job.completedAt !== null) &&
      measureTerminalJob({ ...job, ...schedulerTimes, conclusion: "neutral" }) === null
    )
      return null;
    job.startedAt = null;
    job.completedAt = null;
    if (job.conclusion !== "skipped") job.runnerless = true;
  }
  return measureTerminalJob(job) === null ? null : job;
}

function readAttemptJobs({ roster, run, keys, hostHead = run.head }) {
  if (
    roster?.total_count !== keys.size ||
    !Array.isArray(roster.jobs) ||
    roster.jobs.length !== keys.size
  )
    return null;
  const jobs = roster.jobs.map((value) => readJob(value, run, keys, hostHead));
  if (
    jobs.some((job) => job === null) ||
    new Set(jobs.map((job) => job.key)).size !== keys.size ||
    new Set(jobs.map((job) => job.jobId)).size !== keys.size
  )
    return null;
  return jobs.sort((a, b) => a.key.localeCompare(b.key));
}
module.exports = { readAttemptJobs };
