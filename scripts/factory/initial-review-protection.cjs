const c = require("./lifecycle-contract.cjs");
const ix = require("./native-ci-index.cjs");
const initial = require("./initial-review-check.cjs");
const { ROOT } = require("./github.cjs");
const { matchesRun, gateBlob } = require("./review-check-refresh.cjs");
const { selectProfile } = require("./resource-policy.cjs");
const { matchesPublishedPullAuthor } = require("./factory-pr-identity.cjs");
const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
const { factoryDeploymentScope } = require("./main-ci-protection.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { claimAndApproveWaitingJob, owner } = require("./protected-job-claim.cjs");

const REPOSITORY_ID = "1453935262";
const WORKFLOW_ID = 417149120;
const ROLE = "review-status";
const spec = Object.freeze({
  job: "Factory review gate",
  environment: "factory-pr-quota-review-status",
  id: 29289116929,
  ruleId: 74884479,
});
const hold = () => ({ status: 503, code: "HOLD_INITIAL_REVIEW_PROTECTION" });
const waiting = (run) =>
  run?.conclusion === null &&
  ["requested", "queued", "pending", "waiting", "in_progress"].includes(run.status);
const actorMatches = (actor, id) =>
  String(actor?.id) === id &&
  (owner(actor) ||
    (actor.id === FACTORY_APP_ID && actor.login === FACTORY_APP && actor.type === "Bot"));

function waitingJob(roster, runId, head) {
  if (roster?.total_count !== 1 || !Array.isArray(roster.jobs) || roster.jobs.length !== 1)
    return null;
  const [job] = roster.jobs;
  if (
    !ix.positive(job?.id) ||
    job.name !== spec.job ||
    job.run_id !== Number(runId) ||
    job.run_attempt !== 1 ||
    job.head_sha !== head ||
    job.status !== "waiting" ||
    job.conclusion !== null ||
    job.completed_at !== null ||
    ![0, null].includes(job.runner_id) ||
    ![0, null].includes(job.runner_group_id) ||
    !["", null].includes(job.runner_name) ||
    !["", null].includes(job.runner_group_name) ||
    !Array.isArray(job.steps) ||
    job.steps.length ||
    !Array.isArray(job.labels) ||
    job.labels.length !== 1 ||
    job.labels[0] !== "ubuntu-latest"
  )
    return null;
  return { jobId: job.id };
}

// Inspect the original unallocated job. This path has no job-approval capability.
async function waitingInitialEvidence(api, route, key, runId) {
  const path = ROOT + "/actions/runs/" + runId;
  const [original, latest, roster, pending, approvals] = await Promise.all([
    initial.exactInitialRun(api, route, key),
    api.request("GET", path),
    api.readPage(path + "/attempts/1/jobs?per_page=100"),
    api.request("GET", path + "/pending_deployments"),
    api.readPage(path + "/approvals?per_page=100"),
  ]);
  if (original?.identity.runId !== runId || original.raw.status !== "waiting" ||
      original.raw.conclusion !== null || latest?.status !== "waiting" || latest.conclusion !== null ||
      latest.workflow_id !== WORKFLOW_ID || !matchesRun(latest, original.scope, original.identity) ||
      latest.display_title !== original.raw.display_title ||
      !actorMatches(latest.actor, route.target.actorId) || !actorMatches(latest.triggering_actor, route.target.actorId) ||
      !Array.isArray(pending) || pending.length !== 1 || pending[0]?.environment?.id !== spec.id ||
      pending[0].environment.name !== spec.environment || approvals.link !== null ||
      !Array.isArray(approvals.value) || approvals.value.length !== 0 || roster.link !== null)
    return null;
  const job = waitingJob(roster.value, runId, route.target.head);
  return job && { ...job, pullRequest: original.scope.pullRequest, checkSuiteId: original.identity.checkSuiteId };
}

async function protect(
  {
    store,
    api,
    runId,
    role,
    approveWaitingProtection,
    requestApproval,
    checkMainCost,
    confirmReviewApproval,
    signal,
    inspectOnly = false,
  },
  exactInitialRun
) {
  if (
    role !== ROLE ||
    !ix.numericId(runId) ||
    typeof approveWaitingProtection !== "function" ||
    typeof requestApproval !== "function" ||
    typeof checkMainCost !== "function"
  )
    return hold();
  const runPath = `${ROOT}/actions/runs/${runId}`;
  async function read(path) {
    signal?.throwIfAborted();
    if (!path.includes("per_page=")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete review evidence");
    return page.value;
  }
  const reader = {
    request: (method, path) => {
      if (method !== "GET") throw Error("Expected read-only provider evidence");
      return read(path);
    },
    pages(path, key) {
      signal?.throwIfAborted();
      return api.pages(path, key);
    },
  };
  async function observeBound() {
    const [snapshot, latest, mode] = await Promise.all([
      store.read(),
      read(runPath),
      read(ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE"),
    ]);
    if (
      snapshot.legacy ||
      snapshot.state.stopped ||
      Object.keys(snapshot.state.activeTickets).length ||
      snapshot.state.stageIntent ||
      snapshot.state.meteredCompletion ||
      mode?.name !== "FACTORY_LIFECYCLE_MODE" ||
      mode.value !== "runner-time" ||
      !waiting(latest) ||
      latest.run_attempt !== 1 ||
      latest.event !== "pull_request" ||
      latest.workflow_id !== WORKFLOW_ID ||
      latest.path !== initial.WORKFLOW ||
      !checkMainCost(store.now())
    )
      return null;
    const key = ix.routeKey({
      event: latest.event,
      head: latest.head_sha,
      headBranch: latest.head_branch,
    });
    const route = snapshot.state.nativeCI?.[key];
    if (
      !initial.protectedWorkflow(route?.initialReview?.workflowBlob) ||
      route.target.repositoryId !== REPOSITORY_ID ||
      !actorMatches(latest.actor, route.target.actorId) ||
      !actorMatches(latest.triggering_actor, route.target.actorId)
    )
      return null;
    const { lifecycle } = await store.load(route.lifecycleId, snapshot);
    const selected = (store.selectRunnerProfile || selectProfile)("ticket");
    const grantId = initial.grantIdFor(key);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      !selected?.ok ||
      selected.digest !== lifecycle.policyId ||
      lifecycle.kind !== "ticket" ||
      lifecycle.legacy !== null ||
      lifecycle.observationTrial ||
      lifecycle.dependencyOrigin ||
      lifecycle.status !== "queued" ||
      lifecycle.phase !== "merge" ||
      lifecycle.head !== route.target.head ||
      !initial.hasJobBounds(lifecycle) ||
      route.initialReview.grantId !== grantId ||
      grant?.phase !== "review-check" ||
      grant.status !== "reserved" ||
      grant.run !== null ||
      c.json(grant.identity) !== c.json(initial.identityFor(route.target, key)) ||
      Object.values(lifecycle.runnerBudget.grants).some((entry) => entry.status === "overrun")
    )
      return null;
    const job = lifecycle.runnerBudget.profile.jobs["review-check"][0];
    if (grant.runnerMs !== job.timeoutMinutes * 60000 + job.cleanupMs) return null;
    const exact = await exactInitialRun(reader, route, key);
    if (
      exact?.identity.runId !== runId ||
      !waiting(exact.raw) ||
      !actorMatches(exact.raw.actor, route.target.actorId) ||
      !actorMatches(exact.raw.triggering_actor, route.target.actorId) ||
      !matchesRun(latest, exact.scope, exact.identity) ||
      latest.display_title !== exact.raw.display_title
    )
      return null;
    const { pullRequest, head, base, branch } = exact.scope;
    const [main, pull] = await Promise.all([
      read(ROOT + "/branches/main"),
      read(ROOT + "/pulls/" + pullRequest),
    ]);
    const merge = pull?.merge_commit_sha;
    if (
      main?.name !== "main" ||
      main.protected !== true ||
      main.commit?.sha !== base ||
      pull?.number !== pullRequest ||
      pull.state !== "open" ||
      pull.draft !== false ||
      pull.merged !== false ||
      pull.head?.ref !== branch ||
      pull.head.sha !== head ||
      pull.base?.ref !== "main" ||
      pull.base.sha !== base ||
      !publicRepository(pull.base.repo, REPOSITORY_ID) ||
      !publicRepository(pull.head.repo, REPOSITORY_ID) ||
      !matchesPublishedPullAuthor(pull, route, lifecycle, snapshot.state) ||
      !c.stringMatch(c.SHA, merge) ||
      (await gateBlob(reader, merge)) !== route.initialReview.workflowBlob
    )
      return null;
    // Keep the first required check waiting until the authenticated review exists.
    // A rerun of this workflow is intentionally protected by a deny-only environment.
    const review = await require("./normal-review-gate.cjs").verifyNormalPRReview({
      api: reader,
      store,
      context: { number: pullRequest, head, base },
    });
    if (!review.ok || (await store.read()).ref !== snapshot.ref || !checkMainCost(store.now()))
      return null;
    return {
      snapshot,
      identity: {
        ...exact.identity,
        lifecycleId: lifecycle.id,
        grantId,
        phase: grant.phase,
        policyId: lifecycle.policyId,
        repositoryId: Number(REPOSITORY_ID),
        workflowBlob: route.initialReview.workflowBlob,
        base,
        merge,
        pull: pullRequest,
        action: exact.action,
        actorId: latest.actor.id,
        pullAuthorId: pull.user.id,
        environment: spec.environment,
        environmentId: spec.id,
        runnerMs: grant.runnerMs,
      },
    };
  }
  try {
    const first = await observeBound();
    if (!first) return hold();
    const { identity } = first;
    const appDeployment =
      identity.actorId === FACTORY_APP_ID ? factoryDeploymentScope() : undefined;
    if (identity.actorId === FACTORY_APP_ID && !appDeployment) return hold();
    const scope = {
      runId: Number(runId),
      runPath,
      runHead: identity.head,
      isPr: true,
      refSha: identity.merge,
      environments: { [spec.environment]: spec.id },
      roles: { [role]: { ...spec, runnerMs: identity.runnerMs } },
      ...appDeployment,
    };
    // A bot publication may have to survive a worker restart between the claim
    // and the first delivery attempt. Never infer non-delivery from "waiting".
    const durableSend = identity.actorId === FACTORY_APP_ID;
    const windowOpen = () => !signal?.aborted && checkMainCost(store.now());
    async function pendingOnly() {
      const [pending, approvals] = await Promise.all([
        read(runPath + "/pending_deployments"),
        read(runPath + "/approvals?per_page=100"),
      ]);
      return Array.isArray(pending) && pending.length === 1 &&
        pending[0]?.environment?.id === spec.id && pending[0].environment.name === spec.environment &&
        Array.isArray(approvals) && approvals.length === 0;
    }
    async function readWaitingJob() {
      const roster = await read(runPath + "/attempts/1/jobs?per_page=100");
      return waitingJob(roster, runId, identity.head);
    }
    if (durableSend && !(await pendingOnly())) return hold();
    return await claimAndApproveWaitingJob({
      scope,
      role,
      spec,
      identity,
      runPath,
      claimPath: initial.claimPathFor(identity.grantId),
      observeBound,
      store,
      read,
      signal,
      readWaitingJob,
      approveWaitingProtection,
      inspectOnly,
      durableSend,
      approvalWindowOpen: windowOpen,
      async checkApprovalSend() {
        if (!windowOpen() || !(await pendingOnly()) ||
            (confirmReviewApproval !== undefined && await confirmReviewApproval() !== true) || !windowOpen())
          throw Error("The original review gate is no longer pending");
      },
      matchesDeploymentCreator: (person) => actorMatches(person, String(identity.actorId)),
      requestApproval(path, body) {
        if (!checkMainCost(store.now())) throw Error("Review gate billing evidence expired");
        return requestApproval(path, body);
      },
    });
  } catch {
    return hold();
  }
}

module.exports = { protect, waitingInitialEvidence };
