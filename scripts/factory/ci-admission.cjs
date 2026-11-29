const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { measureTerminalJob } = require("./resource-policy.cjs");

const WORKFLOW = ".github/workflows/factory-ci.yml";
const idPattern = /^[1-9]\d*$/;
const hold = (reason) => ({ ok: false, reason });

function matchesId(value, expected) {
  return Number.isSafeInteger(value) && value > 0 && String(value) === expected;
}

function sameRepository(raw, id) {
  return (
    matchesId(raw?.id, id) &&
    typeof raw?.full_name === "string" &&
    raw.full_name.toLowerCase() === REPOSITORY.toLowerCase()
  );
}

function approvedProvenance(provenance, run) {
  return (
    c.exact(provenance, [
      "workflowId",
      "workflowSha",
      "runPath",
      "repositoryId",
      "actorId",
      "triggeringActorId",
      "event",
      "pullRequest",
    ]) &&
    run.workflowPath === WORKFLOW &&
    provenance.workflowSha === run.workflowSha &&
    (provenance.runPath === WORKFLOW ||
      (typeof provenance.runPath === "string" &&
        provenance.runPath.startsWith(WORKFLOW + "@") &&
        !/[\s\\]/.test(provenance.runPath))) &&
    ["workflowId", "repositoryId", "actorId", "triggeringActorId"].every((key) =>
      c.stringMatch(idPattern, provenance[key])
    ) &&
    (provenance.event === "pull_request"
      ? Number.isSafeInteger(provenance.pullRequest) && provenance.pullRequest > 0
      : provenance.event === "push" && provenance.pullRequest === null)
  );
}

function matchesNativeRun(raw, run, proof) {
  if (
    !matchesId(raw?.id, run.runId) ||
    raw.run_attempt !== run.runAttempt ||
    !matchesId(raw.workflow_id, proof.workflowId) ||
    raw.path !== proof.runPath ||
    raw.event !== proof.event ||
    raw.head_sha !== run.head ||
    !sameRepository(raw.repository, proof.repositoryId) ||
    !sameRepository(raw.head_repository, proof.repositoryId) ||
    !matchesId(raw.actor?.id, proof.actorId) ||
    !matchesId(raw.triggering_actor?.id, proof.triggeringActorId) ||
    raw.status !== "completed" ||
    !Array.isArray(raw.pull_requests)
  )
    return false;
  if (proof.event === "push") return raw.head_branch === "main" && raw.pull_requests.length === 0;
  // GitHub can return the current PR head in this association on a historical attempt.
  // The attempt and job head_sha fields carry the pinned execution identity.
  const pr = raw.pull_requests[0];
  return (
    raw.pull_requests.length === 1 &&
    pr?.number === proof.pullRequest &&
    matchesId(pr.head?.repo?.id, proof.repositoryId) &&
    pr.base?.ref === "main" &&
    matchesId(pr.base?.repo?.id, proof.repositoryId)
  );
}

function readJob(raw, run, keys) {
  if (
    !Number.isSafeInteger(raw?.id) ||
    raw.id < 1 ||
    !matchesId(raw.run_id, run.runId) ||
    raw.run_attempt !== run.runAttempt ||
    raw.head_sha !== run.head ||
    !keys.has(raw.name) ||
    (raw.conclusion === "skipped" &&
      (raw.runner_id !== null || !Array.isArray(raw.steps) || raw.steps.length > 0))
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
  return measureTerminalJob(job) === null ? null : job;
}

// Only the protected binder may supply provenance, including workflowSha. The REST
// run payload does not attest that SHA. This reader can settle an existing grant.
async function readTerminalCI({ api, lifecycle, grantId, provenance }) {
  c.validateLifecycle(lifecycle);
  const budget = lifecycle.runnerBudget;
  const grant = budget && Object.hasOwn(budget.grants, grantId) ? budget.grants[grantId] : null;
  if (grant?.phase !== "ci" || !grant.run || !approvedProvenance(provenance, grant.run))
    return hold("HOLD_CI_PROVENANCE");
  const run = structuredClone(grant.run);
  const proof = structuredClone(provenance);
  const keys = new Set(budget.profile.jobs.ci.map(({ key }) => key));
  const path = ROOT + "/actions/runs/" + run.runId + "/attempts/" + run.runAttempt;
  let roster;
  try {
    const actual = await api.request("GET", path);
    if (!matchesNativeRun(actual, run, proof)) return hold("HOLD_CI_PROVENANCE");
    roster = await api.request("GET", path + "/jobs?per_page=100");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
  if (
    roster?.total_count !== keys.size ||
    !Array.isArray(roster.jobs) ||
    roster.jobs.length !== keys.size
  )
    return hold("HOLD_CI_JOB_ROSTER");
  const jobs = roster.jobs.map((job) => readJob(job, run, keys));
  if (
    jobs.some((job) => job === null) ||
    new Set(jobs.map((job) => job.key)).size !== keys.size ||
    new Set(jobs.map((job) => job.jobId)).size !== keys.size
  )
    return hold("HOLD_CI_JOB_ROSTER");
  jobs.sort((a, b) => a.key.localeCompare(b.key));
  return {
    ok: true,
    evidence: { run, jobs, evidenceDigest: c.hash({ run, proof, jobs }) },
  };
}

module.exports = { readTerminalCI };
