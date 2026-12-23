const {
  readBootstrapPR,
  readBootstrapJob,
  validBootstrapTarget,
  BOOTSTRAP_PULL,
  BOOTSTRAP_BASE,
  BOOTSTRAP_BRANCH,
  TRIAL_BOOTSTRAP_KEY,
  TRIAL_BOOTSTRAP_BASE,
  TRIAL_BOOTSTRAP_BRANCH,
  bootstrapKeyFor,
  specs,
} = require("./owner-pr-evidence.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { positive } = require("./native-ci-index.cjs");

async function latestNativeCheck(api, head, name) {
  const { value, link } = await api.readPage(
    `${ROOT}/commits/${head}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`
  );
  const checks = value?.check_runs;
  if (
    link !== null ||
    !Array.isArray(checks) ||
    checks.length > 100 ||
    value.total_count !== checks.length ||
    new Set(checks.map((check) => check?.id)).size !== checks.length ||
    !checks.every((check) => positive(check?.id) && check.name === name && check.head_sha === head)
  )
    throw Error("Incomplete bootstrap check evidence");
  return checks
    .filter((check) => check.app?.id === 15368)
    .reduce((latest, check) => (!latest || check.id > latest.id ? check : latest), null);
}

async function bootstrapChecksCurrent(api, plan, phase) {
  if (!["verify", "review", "merge"].includes(phase)) return false;
  const { head, merge } = plan.target;
  const observed = await Promise.all(
    Object.entries(plan.jobs).map(async ([kind, job]) => {
      const name = specs[kind].job;
      const [headCheck, mergeCheck] = await Promise.all([
        latestNativeCheck(api, head, name),
        latestNativeCheck(api, merge, name),
      ]);
      // Native pull_request jobs are registered on the PR head. A different
      // check on GitHub's test merge can take precedence over the reserved one.
      const succeeded = phase === "merge" || (phase === "review" && kind === "verify");
      return (
        !mergeCheck &&
        headCheck?.id === job.jobId &&
        headCheck.check_suite?.id === job.checkSuiteId &&
        headCheck.status === (succeeded ? "completed" : "waiting") &&
        headCheck.conclusion === (succeeded ? "success" : null) &&
        headCheck.details_url ===
          `https://github.com/${REPOSITORY}/actions/runs/${job.runId}/job/${job.jobId}`
      );
    })
  );
  return observed.every(Boolean);
}

module.exports = {
  readBootstrapPR,
  readBootstrapJob,
  bootstrapChecksCurrent,
  validBootstrapTarget,
  BOOTSTRAP_PULL,
  BOOTSTRAP_BASE,
  BOOTSTRAP_BRANCH,
  TRIAL_BOOTSTRAP_KEY,
  TRIAL_BOOTSTRAP_BASE,
  TRIAL_BOOTSTRAP_BRANCH,
  bootstrapKeyFor,
};
