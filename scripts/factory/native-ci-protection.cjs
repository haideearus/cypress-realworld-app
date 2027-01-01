const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { selectProfile, combinedCIBounds } = require("./resource-policy.cjs");
const ix = require("./native-ci-index.cjs");
const { factoryBot, factoryDeploymentScope, observeFirstMainCI, offRunnerCISettingsMatch, manualPilotCISettingsMatch } =
  require("./main-ci-protection.cjs");
const { isFactoryPullForIssue, normalReviewPublicationMatches } =
  require("./factory-pr-identity.cjs");

const REPO_ID = 1453935262;
const OWNER_ID = 101267861;
const FACTORY_BOT_ID = 356310548;
const WORKFLOW_ID = 414781558;
const { claimAndApproveWaitingJob, owner } = require("./protected-job-claim.cjs");
const pendingRun = new Set(["requested", "queued", "pending", "waiting", "in_progress"]);
const roles = Object.freeze({
  "ci-admission": { job: "admission", environment: "factory-pr-quota-ci-admission", id: 29308502226, ruleId: 74914573 },
  "ci-app": { job: "app", environment: "factory-pr-quota-ci-app", id: 29289038801, ruleId: 74884403 },
  "ci-discovery": { job: "discovery_image", environment: "factory-pr-quota-ci-discovery", id: 29289062179, ruleId: 74884423 },
  "ci-verify": { job: "verify", environment: "factory-pr-quota-ci-verify", id: 29289083488, ruleId: 74884439 },
});
const hold = (reason) => ({ status: 503, code: reason });
const approvedPullAuthor = (pull, issue) =>
  owner(pull.user) || isFactoryPullForIssue(pull, issue);
const publicRepo = (repo) =>
  repo?.id === REPO_ID && repo.full_name === REPOSITORY && repo.private === false;

// approveWaitingProtection is supplied by the existing authenticated App host.
// This adapter cannot install that host, alter policy or authorize another phase.
async function approveNativeCI({
  store, api, runId, role, approveWaitingProtection, requestApproval, readBound, checkMainCost,
  signal, inspectOnly = false,
}) {
  const spec = Object.hasOwn(roles, role) && roles[role];
  if (!spec || !ix.numericId(runId) || typeof approveWaitingProtection !== "function" ||
      typeof requestApproval !== "function") return hold("HOLD_NATIVE_PROTECTION_ROLE");
  const runPath = `${ROOT}/actions/runs/${runId}`;
  const claimPath = `native-ci-protection/${runId}-${role}.json`;
  const ref = (sha) => `${ROOT}/contents/${ix.CI_WORKFLOW}?ref=${sha}`;
  const read = async (path) => {
    signal?.throwIfAborted();
    if (!path.includes("per_page=")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete protection evidence page");
    return page.value;
  };

  async function observeBound() {
    const found = await readBound({ store, api, runId });
    if (!found) return null;
    if (found.route.target.event === "push")
      return observeFirstMainCI({ read, store, found, runId, spec, checkCost: checkMainCost, api });
    const { snapshot, binding, lifecycle, grantId, raw, route } = found;
    const appPublication = route.target.actorId === String(FACTORY_BOT_ID);
    const reviewRebind = Boolean(route.reviewRetry);
    const requiresCost = appPublication || reviewRebind;
    const manualPilot = appPublication && !reviewRebind && ix.isManualTrialCI(route.target.workflowBlob) &&
      require("./manual-v3-pilot.cjs").manualPilotRebased(snapshot.state, lifecycle);
    const combined = ix.isQualificationCI(route.target.workflowBlob);
    // A synchronized bot proposal still needs an original publication and
    // a verified, charged, protected continuation. Never admit a generic rebase.
    const refreshed = combined && reviewRebind && !appPublication &&
      [ix.VERDICT_CI_WORKFLOW_BLOB, ix.REWORK_CI_WORKFLOW_BLOB].includes(route.target.workflowBlob) &&
      normalReviewPublicationMatches(lifecycle, route, snapshot.state);
    if (combined && !refreshed && (!appPublication || reviewRebind)) return null;
    const projected = combined || manualPilot;
    if (projected) {
      const code = lifecycle.runnerBudget?.grants?.[route.publication?.grantId];
      const ci = lifecycle.runnerBudget?.grants?.[grantId];
      if (spec.job !== "verify" || lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci" ||
          code?.phase !== "code" || code.status !== "settled" || code.run?.runAttempt !== 1 ||
          code.identity?.workflowSha !== (refreshed || route.correction ? route.publication.base : route.target.workflowSha) ||
          ci?.phase !== "ci" || ci.status !== "reserved" || ci.identity?.head !== lifecycle.head)
        return null;
    }
    const runActor = appPublication ? factoryBot : owner;
    if (route.target.event !== "pull_request" || lifecycle.kind !== "ticket" ||
        !["code", "ci"].includes(lifecycle.phase) || lifecycle.observationTrial ||
        !runActor(raw.actor) || !runActor(raw.triggering_actor) ||
        !publicRepo(raw.repository) || !publicRepo(raw.head_repository) ||
        raw.workflow_id !== WORKFLOW_ID) return null;
    const profile = lifecycle.runnerBudget.profile;
    const selected = (store.selectRunnerProfile || selectProfile)("ticket");
    const job = (projected ? combinedCIBounds(lifecycle, route.target.workflowBlob) : profile.jobs.ci)
      ?.find((item) => item.key === spec.job);
    const timeouts = ix.ciTimeouts(route.target.workflowBlob);
    if (!selected?.ok || selected.digest !== lifecycle.policyId || !job ||
        job.timeoutMinutes !== timeouts?.[spec.job] ||
        job.cleanupMs < ix.CI_CLEANUP_MS || job.recordsTokens) return null;
    const scope = appPublication ? factoryDeploymentScope() : undefined;
    if ((appPublication && !scope) || (reviewRebind && route.target.actorId !== String(OWNER_ID)))
      return null;
    if (requiresCost &&
        (!ix.positive(profile.firstMainReserveMs) ||
          lifecycle.legacy !== null || lifecycle.dependencyOrigin ||
          lifecycle.sourceKey !== "issue:" + lifecycle.issue ||
          route.target.headBranch !== "agent/factory-" + lifecycle.issue ||
          route.target.head !== lifecycle.head ||
          route.target.repositoryId !== String(REPO_ID) ||
          binding.triggeringActorId !== route.target.actorId ||
          !normalReviewPublicationMatches(lifecycle, route, snapshot.state) ||
          typeof checkMainCost !== "function" || !checkMainCost(store.now()))) return null;
    let stagedDeadline;
    const [main, pull, latest, mode] = await Promise.all([
      read(`${ROOT}/branches/main`), read(`${ROOT}/pulls/${binding.pullRequest}`), read(runPath),
      manualPilot ? manualPilotCISettingsMatch(read) : requiresCost ? offRunnerCISettingsMatch(read, {
        issue: lifecycle.issue, requireDeploymentHold: reviewRebind || combined,
        verifyPrimary: plan => {
          stagedDeadline = Date.parse(plan.expiresAt);
          return require("./ordinary-handoff.cjs").stagedPrimaryCurrent({ plan, store, snapshot });
        },
      }) :
        read(`${ROOT}/actions/variables/FACTORY_LIFECYCLE_MODE`).then(
          (setting) => setting?.name === "FACTORY_LIFECYCLE_MODE" && setting.value === "runner-time"
        ),
    ]);
    const base = route.target.workflowSha;
    const merge = pull?.merge_commit_sha;
    if (!mode ||
        main?.name !== "main" || main.protected !== true || main.commit?.sha !== base ||
        pull?.number !== binding.pullRequest || pull.state !== "open" || pull.draft !== false ||
        !(requiresCost ? isFactoryPullForIssue(pull, lifecycle.issue) : approvedPullAuthor(pull, lifecycle.issue)) ||
        pull.head?.sha !== lifecycle.head ||
        pull.base?.sha !== base || !publicRepo(pull.head.repo) || !publicRepo(pull.base.repo) ||
        !c.stringMatch(c.SHA, merge) || latest?.id !== raw.id || latest.run_attempt !== 1 ||
        latest.head_sha !== raw.head_sha || latest.head_branch !== raw.head_branch ||
        latest.workflow_id !== WORKFLOW_ID || latest.check_suite_id !== raw.check_suite_id ||
        !ix.positive(raw.check_suite_id) || latest.event !== raw.event || latest.path !== raw.path ||
        latest.conclusion !== null || !pendingRun.has(latest.status) ||
        !runActor(latest.actor) || !runActor(latest.triggering_actor) ||
        !publicRepo(latest.repository) || !publicRepo(latest.head_repository)) return null;
    const blobs = await Promise.all([base, lifecycle.head, merge].map((sha) => read(ref(sha))));
    if (blobs.some((row) => row?.type !== "file" || row.path !== ix.CI_WORKFLOW ||
        row.sha !== route.target.workflowBlob)) return null;
    if (requiresCost && !checkMainCost(store.now())) return null;
    const identity = {
      repositoryId: REPO_ID, phase: "ci", lifecycleId: lifecycle.id, grantId,
      policyId: lifecycle.policyId, workflowId: WORKFLOW_ID, workflowBlob: route.target.workflowBlob,
      head: lifecycle.head, base, merge, pull: binding.pullRequest, actorId: appPublication ? FACTORY_BOT_ID : OWNER_ID,
      pullAuthorId: pull.user.id,
      runId, runAttempt: 1, environment: spec.environment, environmentId: spec.id,
      ...(stagedDeadline === undefined ? {} : { stagedDeadline }),
      runnerMs: projected ? lifecycle.runnerBudget.grants[grantId].runnerMs : job.timeoutMinutes * 60000 + job.cleanupMs,
    };
    return { snapshot, identity, scope, requiresCost, manualPilot };
  }

  try {
    const first = await observeBound();
    if (!first) return hold("HOLD_NATIVE_PROTECTION_GRANT");
    const { identity } = first;
    const scope = {
      runId: Number(runId), runPath, runHead: identity.head, isPr: true, refSha: identity.merge,
      environments: { [spec.environment]: spec.id },
      roles: Object.fromEntries(Object.entries(roles).map(([name, value]) => [name, {
        ...value, runnerMs: name === role ? identity.runnerMs : 0,
      }])),
      ...first.scope,
    };
    async function readWaitingJob() {
      const roster = await read(`${runPath}/attempts/1/jobs?per_page=100`);
      const timeouts = ix.ciTimeouts(identity.workflowBlob);
      if (!timeouts) return null;
      if (!Array.isArray(roster?.jobs) || roster.jobs.length !== roster.total_count ||
          roster.jobs.length > Object.keys(timeouts).length ||
          new Set(roster.jobs.map(({ id }) => id)).size !== roster.jobs.length ||
          new Set(roster.jobs.map(({ name }) => name)).size !== roster.jobs.length ||
          roster.jobs.some((job) => !ix.positive(job.id) || !Object.hasOwn(timeouts, job.name) ||
            job.run_id !== Number(runId) || job.run_attempt !== 1 || job.head_sha !== identity.head))
        return null;
      const job = roster.jobs.find(({ name }) => name === spec.job);
      if (job?.status !== "waiting" || job.conclusion !== null || job.completed_at !== null ||
          ![0, null].includes(job.runner_id) || ![0, null].includes(job.runner_group_id) ||
          !["", null].includes(job.runner_name) || !["", null].includes(job.runner_group_name) ||
          !Array.isArray(job.steps) || job.steps.length !== 0 || !Array.isArray(job.labels) ||
          job.labels.length !== 1 || job.labels[0] !== "ubuntu-latest") return null;
      return { jobId: job.id };
    }
    return await claimAndApproveWaitingJob({
      scope, role, spec, identity, runPath, claimPath, observeBound, store, read, signal,
      readWaitingJob, approveWaitingProtection, inspectOnly,
      matchesDeploymentCreator: first.scope?.creators.deployment,
      async requestApproval(path, body) {
        if (ix.projectedCI(identity.workflowBlob) || identity.stagedDeadline !== undefined) {
          const latest = await observeBound();
          if (!latest || latest.manualPilot !== first.manualPilot || c.json(latest.identity) !== c.json(identity) ||
              (identity.stagedDeadline !== undefined && store.now() >= identity.stagedDeadline))
            throw Error("Scoped CI authority changed before runner approval");
        }
        signal?.throwIfAborted();
        if (first.requiresCost && !checkMainCost(store.now()))
          throw Error("The billing evidence expired before runner approval");
        return requestApproval(path, body);
      },
    });
  } catch {
    return hold("HOLD_NATIVE_PROTECTION_EVIDENCE");
  }
}

module.exports = { approveNativeCI, roles };
