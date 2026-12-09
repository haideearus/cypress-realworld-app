const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { isNormalReview } = require("./normal-review-context.cjs");
const { matchesStageRun, numericId } = require("./stage-dispatch-contract.cjs");
const { companionId, receiverIdentity } = require("./metered-completion-contract.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const witness = require("./trial-provider-witness.json");
const cancellationProofs = new WeakMap();
const pendingRun = new Set(["requested", "queued", "pending", "waiting", "in_progress"]);
const quotaApp = { id: 363868726, login: "haide-factory-quota[bot]", type: "Bot" };

const same = (left, right) => c.json(left) === c.json(right);
const empty = (value) => value === null || value === "";
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const noRunner = (job) =>
  [null, 0].includes(job?.runner_id) &&
  [null, 0].includes(job.runner_group_id) &&
  empty(job.runner_name) &&
  empty(job.runner_group_name) &&
  Array.isArray(job.steps) &&
  job.steps.length === 0;
const samePerson = (row, person) =>
  row?.id === person.id && row.login === person.login && row.type === person.type;

async function readExpiredReviewObserver({ store, api, snapshot, owner }) {
  const { trialRoles } = require("./trial-protection.cjs");
  const stage = trialRoles["trial-stage"];
  const observer = trialRoles["trial-observe"];
  if (
    snapshot.legacy ||
    snapshot.state.stopped ||
    !owner ||
    !numericId(owner.runId) ||
    owner.runAttempt !== 1 ||
    !same(snapshot.state.activeTickets[owner.lifecycleId], owner)
  )
    return null;
  const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
  const grant = lifecycle.runnerBudget?.grants[owner.grantId];
  const entry = snapshot.state.meteredCompletion;
  const companion = lifecycle.runnerBudget?.grants[entry?.grantId];
  if (
    !isNormalReview(lifecycle) ||
    !require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) ||
    lifecycle.status !== "running" ||
    lifecycle.legacy !== null ||
    lifecycle.observationTrial ||
    lifecycle.normalReviewGrantId !== owner.grantId ||
    grant?.phase !== "review" ||
    grant.status !== "reserved" ||
    grant.run?.runId !== owner.runId ||
    grant.run.runAttempt !== 1 ||
    grant.run.head !== lifecycle.head ||
    entry?.lifecycleId !== lifecycle.id ||
    entry.stageGrantId !== owner.grantId ||
    entry.dispatch !== null ||
    entry.grantId !== companionId(owner.grantId) ||
    companion?.status !== "reserved" ||
    companion.phase !== "completion" ||
    companion.run !== null ||
    !same(companion.identity, receiverIdentity(grant.identity))
  )
    return null;

  const claimPath =
    "trial-job-protection/" + c.hash([lifecycle.id, owner.grantId, "trial-observe"]) + ".json";
  const claim = await store.readJson(claimPath, snapshot.ref);
  const { dispatch, runId } = owner;
  const { run } = grant;
  const bound = lifecycle.runnerBudget.profile.jobs.review.find(({ key }) => key === observer.job);
  if (
    !bound ||
    !validId(claim?.jobId) ||
    !validId(claim.deploymentId) ||
    !validId(claim.deploymentStatusId) ||
    !c.stringMatch(/^[a-f0-9-]{36}$/, claim.claimId) ||
    !Number.isSafeInteger(claim.approvalDeadlineMs) ||
    claim.approvalDeadlineMs <= Date.parse(dispatch?.requestedAt) ||
    claim.approvalDeadlineMs > store.now() ||
    !same(claim, {
      version: 1,
      claimId: claim.claimId,
      lifecycleId: lifecycle.id,
      policyId: lifecycle.policyId,
      grantId: owner.grantId,
      runId,
      runAttempt: 1,
      phase: "review",
      workflowId: dispatch.workflowId,
      workflowBlob: dispatch.workflowBlob,
      repositoryId: dispatch.repositoryId,
      actorId: String(witness.deploymentCreator.id),
      providerEvidenceRunId: witness.evidenceRunId,
      head: run.workflowSha,
      environment: observer.environment,
      environmentId: observer.id,
      runnerMs: bound.timeoutMinutes * 60000 + bound.cleanupMs,
      approvalDeadlineMs: claim.approvalDeadlineMs,
      ordinary: true,
      jobId: claim.jobId,
      deploymentId: claim.deploymentId,
      deploymentStatusId: claim.deploymentStatusId,
      authorizationSource: "github-rest",
    }) ||
    dispatch.actorId !== claim.actorId
  )
    return null;

  const read = (suffix) => api.request("GET", ROOT + suffix);
  const page = async (suffix) => {
    const { value, link } = await api.readPage(ROOT + suffix + "?per_page=100");
    if (link !== null) throw Error("Incomplete expired review evidence");
    return value;
  };
  const runPath = "/actions/runs/" + runId;
  const deploymentPath = "/deployments/" + claim.deploymentId;
  const [current, attempt, roster, approvals, deployment, status, definition] = await Promise.all([
    read(runPath),
    read(runPath + "/attempts/1"),
    page(runPath + "/attempts/1/jobs"),
    page(runPath + "/approvals"),
    read(deploymentPath),
    read(deploymentPath + "/statuses/" + claim.deploymentStatusId),
    read("/contents/" + run.workflowPath + "?ref=" + run.workflowSha),
  ]);
  if (
    !matchesStageRun(attempt, run, dispatch) ||
    !matchesStageRun(current, run, dispatch) ||
    current.status !== attempt.status ||
    current.conclusion !== attempt.conclusion ||
    roster?.total_count !== 2 ||
    roster.jobs?.length !== 2 ||
    definition?.type !== "file" ||
    definition.path !== run.workflowPath ||
    definition.sha !== dispatch.workflowBlob ||
    !Array.isArray(approvals) ||
    approvals.length !== 1 ||
    approvals[0]?.state !== "approved" ||
    !samePerson(approvals[0].user, quotaApp) ||
    approvals[0].environments?.length !== 1 ||
    approvals[0].environments[0]?.id !== stage.id ||
    approvals[0].environments[0].name !== stage.environment ||
    deployment?.id !== claim.deploymentId ||
    deployment.sha !== run.workflowSha ||
    deployment.environment !== observer.environment ||
    deployment.production_environment !== false ||
    !samePerson(deployment.creator, witness.deploymentCreator) ||
    status?.id !== claim.deploymentStatusId ||
    status.state !== "waiting" ||
    status.environment !== observer.environment ||
    !samePerson(status.creator, witness.statusCreator) ||
    status.deployment_url !== "https://api.github.com" + ROOT + deploymentPath ||
    status.log_url !== "https://github.com/" + ROOT.slice(7) + runPath + "/job/" + claim.jobId
  )
    return null;

  const producer = roster.jobs.find(({ name }) => name === stage.job);
  const waitingJob = roster.jobs.find(({ name }) => name === observer.job);
  const sameAttempt = (job) =>
    validId(job?.id) &&
    job.run_id === Number(runId) &&
    job.run_attempt === 1 &&
    job.head_sha === run.workflowSha;
  if (
    !sameAttempt(producer) ||
    !sameAttempt(waitingJob) ||
    producer.id === waitingJob.id ||
    producer.status !== "completed" ||
    producer.conclusion !== "success" ||
    !validId(producer.runner_id) ||
    waitingJob.id !== claim.jobId ||
    !noRunner(waitingJob)
  )
    return null;

  const evidence = {
    claimDigest: c.hash(c.json(claim)),
    observerJobId: String(claim.jobId),
    deadline: claim.approvalDeadlineMs,
    companionGrantId: entry.grantId,
  };
  if (attempt.status === "completed" && ["cancelled", "failure"].includes(attempt.conclusion)) {
    const jobs = readAttemptJobs({
      roster,
      run,
      keys: new Set([stage.job, observer.job]),
      hostHead: run.workflowSha,
    });
    const terminal = jobs?.find(({ key }) => key === observer.job);
    if (terminal && (terminal.conclusion === "skipped" || terminal.runnerless === true))
      return { ...evidence, state: "terminal" };
  }
  if (
    !pendingRun.has(attempt.status) ||
    attempt.conclusion !== null ||
    waitingJob.status !== "waiting" ||
    waitingJob.conclusion !== null ||
    waitingJob.completed_at !== null ||
    !same(waitingJob.labels, ["ubuntu-latest"])
  )
    return null;
  const [pending, statuses] = await Promise.all([
    read(runPath + "/pending_deployments"),
    page(deploymentPath + "/statuses"),
  ]);
  if (
    pending?.length !== 1 ||
    pending[0].environment?.id !== observer.id ||
    pending[0].environment.name !== observer.environment ||
    statuses?.[0]?.id !== claim.deploymentStatusId
  )
    return null;
  const proof = Object.freeze({ ...evidence, state: "waiting" });
  cancellationProofs.set(proof, { store, api, snapshot, owner, run, dispatch });
  return proof;
}

async function authorizeExpiredReviewCancellation(proof, api) {
  const scope = cancellationProofs.get(proof);
  if (!scope || scope.api !== api) return null;
  const next = await readExpiredReviewObserver(scope);
  if (!same(next, proof) || (await scope.store.read()).ref !== scope.snapshot.ref) return null;
  // GitHub cancels the current run by ID, never a specified historical attempt.
  if (
    (await observeReviewCancellation(proof, api)) !== "pending" ||
    (await scope.store.read()).ref !== scope.snapshot.ref
  )
    return null;
  return scope.run.runId;
}

async function observeReviewCancellation(proof, api) {
  const scope = cancellationProofs.get(proof);
  if (!scope || scope.api !== api) return null;
  const latest = await api.request("GET", ROOT + "/actions/runs/" + scope.run.runId);
  if (!matchesStageRun(latest, scope.run, scope.dispatch)) return null;
  if (pendingRun.has(latest.status) && latest.conclusion === null) return "pending";
  return latest.status === "completed" && ["cancelled", "failure"].includes(latest.conclusion)
    ? "terminal"
    : null;
}

module.exports = {
  readExpiredReviewObserver,
  authorizeExpiredReviewCancellation,
  observeReviewCancellation,
};
