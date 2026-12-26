const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { selectProfile, combinedCIBounds } = require("./resource-policy.cjs");
const ix = require("./native-ci-index.cjs");
const witness = require("./trial-provider-witness.json");

const actorId = 356310548;
const workflowId = 414781558;
const repositoryId = 1453935262;
const pending = new Set(["requested", "queued", "pending", "waiting", "in_progress"]);
const factoryBot = (value) => value?.id === actorId &&
  value.login === "haideearus-software-factory[bot]" && value.type === "Bot";
const publicRepository = (value) => value?.id === repositoryId &&
  value.full_name === REPOSITORY && value.private === false;
const configuration = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
  FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
  FACTORY_METERED_COMPLETION: "reserved",
};
async function offRunnerCISettingsMatch(read, { issue, requireDeploymentHold = false, requireStaged = false, verifyPrimary }) {
  const variables = Object.entries({
    ...configuration,
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    ...(requireDeploymentHold ? { FACTORY_DEPLOYMENT_HOLD: "true" } : {}),
  });
  const setting = (name) => read(ROOT + "/actions/variables/" + name);
  const optional = async (name) => {
    try {
      const row = await setting(name);
      return row?.name === name && typeof row.value === "string" ? row.value : null;
    } catch (error) {
      if (error?.status === 404) return "";
      throw error;
    }
  };
  const [settings, pin, enabled] = await Promise.all([
    Promise.all(variables.map(([name]) => setting(name))),
    optional("FACTORY_ORDINARY_PILOT_ISSUE"),
    optional("FACTORY_ORDINARY_PICKUP_ENABLED"),
  ]);
  if (pin === null || enabled === null ||
      !variables.every(([name, value], at) => settings[at]?.name === name && settings[at].value === value))
    return false;
  const { ordinaryScope, scopeAllows } = require("./ordinary-admission.cjs");
  const selector = { FACTORY_ORDINARY_PILOT_ISSUE: pin, FACTORY_ORDINARY_PICKUP_ENABLED: enabled };
  const staged = require("./ordinary-handoff.cjs").readHandoff(selector);
  return scopeAllows(ordinaryScope(selector), issue) &&
    (staged ? typeof verifyPrimary === "function" && await verifyPrimary(staged) : !requireStaged);
}
async function manualPilotCISettingsMatch(read) {
  const { readManualPilotMode } = require("./manual-v3-pilot.cjs");
  const [pilot, configured] = await Promise.all([
    readManualPilotMode({ request: (_method, path) => read(path) }),
    Promise.all(Object.entries(configuration).map(async ([name, value]) => {
      const row = await read(ROOT + "/actions/variables/" + name);
      return row?.name === name && row.value === value;
    })),
  ]);
  return Boolean(pilot) && configured.every(Boolean);
}

function factoryDeploymentScope() {
  if (witness.version !== 1 || !ix.numericId(witness.evidenceRunId) ||
      !factoryBot(witness.deploymentCreator) || !factoryBot(witness.statusCreator) ||
      witness.deploymentApp !== null) return null;
  return {
    creators: { deployment: factoryBot, status: factoryBot },
    matchesDeploymentApp: (app) => app === witness.deploymentApp,
  };
}
const matchesRun = (run, runId, head) => run?.id === Number(runId) &&
  run.run_attempt === 1 && run.workflow_id === workflowId && run.event === "push" &&
  run.path === ix.CI_WORKFLOW && run.head_branch === "main" && run.head_sha === head &&
  factoryBot(run.actor) && factoryBot(run.triggering_actor) &&
  publicRepository(run.repository) && publicRepository(run.head_repository) &&
  pending.has(run.status) && run.conclusion === null && ix.positive(run.check_suite_id);

async function observeFirstMainCI({ read, store, found, runId, spec, checkCost, api }) {
  const { snapshot, binding, lifecycle, grantId, raw, route } = found;
  const { head, policyId, runnerBudget } = lifecycle;
  const { target } = route;
  const timeouts = ix.ciTimeouts(target.workflowBlob);
  const combined = target.workflowBlob === ix.QUALIFICATION_CI_WORKFLOW_BLOB;
  if (combined && route.replacement) return null;
  const job = (combined ? combinedCIBounds(lifecycle, target.workflowBlob) : runnerBudget?.profile?.jobs?.ci)
    ?.find(({ key }) => key === spec.job);
  const grant = runnerBudget?.grants?.[grantId];
  if (
    snapshot.legacy || snapshot.state.stopped || lifecycle.kind !== "release" || lifecycle.phase !== "ci" ||
    lifecycle.legacy !== null || lifecycle.sourceKey !== "release:" + head ||
    snapshot.state.sources?.[lifecycle.sourceKey] !== lifecycle.id ||
    !matchesRun(raw, runId, head) ||
    target.event !== "push" || target.headBranch !== "main" || target.head !== head ||
    target.workflowSha !== head || target.pullRequest !== null || !timeouts ||
    target.actorId !== String(actorId) || target.repositoryId !== String(repositoryId) ||
    binding.runId !== runId || binding.pullRequest !== null || binding.workflowId !== String(workflowId) ||
    binding.triggeringActorId !== String(actorId) ||
    !grant || grant.phase !== "ci" || grant.status !== "reserved" ||
    grant.run?.runId !== runId || grant.run.runAttempt !== 1 || grant.run.head !== head ||
    !job || job.timeoutMinutes !== timeouts[spec.job] || job.cleanupMs < ix.CI_CLEANUP_MS || job.recordsTokens ||
    typeof checkCost !== "function" || !checkCost(store.now())
  ) return null;
  const selected = (store.selectRunnerProfile || selectProfile)("release");
  if (!selected?.ok || selected.digest !== policyId) return null;
  if (route.replacement) {
    if (!api || spec.job !== "verify") return null;
    const approval = await require("./ordinary-handoff.cjs").verifyReplacementReservation({
      store, api, snapshot, route, lifecycle,
    });
    if (!approval || approval.receipt.replacementRunnerMs !== grant.runnerMs) return null;
    const [latest, settings] = await Promise.all([
      read(ROOT + "/actions/runs/" + runId),
      offRunnerCISettingsMatch(read, { issue: approval.plan.predecessor, requireDeploymentHold: true, requireStaged: true,
        verifyPrimary: plan => c.hash(plan) === approval.receipt.planDigest }),
    ]);
    const scope = factoryDeploymentScope();
    if (!settings || !scope || !matchesRun(latest, runId, head) ||
        latest.check_suite_id !== raw.check_suite_id || !checkCost(store.now()) ||
        (await store.read()).ref !== snapshot.ref) return null;
    return {
      snapshot,
      identity: {
        repositoryId, phase: "ci", lifecycleId: lifecycle.id, grantId, policyId, workflowId,
        workflowBlob: target.workflowBlob, head, base: approval.receipt.replacement.originalHead,
        pull: approval.receipt.replacement.pullRequest, actorId, ticketId: approval.receipt.ticketId,
        ...(approval.receipt.approvedSelector === undefined ? {} : { selectorDigest: approval.receipt.planDigest }),
        replacementMutationId: route.replacement.mutationId, runId, runAttempt: 1,
        checkSuiteId: raw.check_suite_id, environment: spec.environment, environmentId: spec.id,
        stagedDeadline: Date.parse(approval.plan.expiresAt), runnerMs: grant.runnerMs,
      },
      scope: { ...scope, isPr: false },
    };
  }
  const matches = Object.entries(snapshot.state.nativeMerges ?? {}).filter(([, row]) => row.releaseSha === head);
  if (matches.length !== 1) return null;
  const [[number, merge]] = matches;
  if (
    !ix.numericId(number) || merge.resolution !== null || merge.profileId !== policyId ||
    merge.runnerMs !== grant.runnerMs || merge.actorId !== target.actorId || merge.repositoryId !== target.repositoryId ||
    !c.stringMatch(c.MUTATION, merge.mergeGrantId)
  ) return null;
  const { lifecycle: ticket } = await store.load(merge.ticketId, snapshot);
  if (!ix.protectedFirstMainReserve(ticket, merge) || !ix.protectedMergeOrigin(ticket, merge) ||
      (combined && !require("./factory-pr-identity.cjs").admittedTicket(ticket, snapshot.state)))
    return null;
  const pull = Number(number);
  const runPath = ROOT + "/actions/runs/" + runId;
  let stagedDeadline;
  const [main, latest, providerPull, commit, file, offRunner] = await Promise.all([
    read(ROOT + "/branches/main"),
    read(runPath),
    read(ROOT + "/pulls/" + number),
    read(ROOT + "/git/commits/" + head),
    read(ROOT + "/contents/" + ix.CI_WORKFLOW + "?ref=" + head),
    offRunnerCISettingsMatch(read, { issue: ticket.issue, requireDeploymentHold: true,
      verifyPrimary: plan => {
        stagedDeadline = Date.parse(plan.expiresAt);
        return require("./ordinary-handoff.cjs").stagedPrimaryCurrent({ plan, store, snapshot });
      },
    }),
  ]);
  const scope = factoryDeploymentScope();
  if (
    main?.name !== "main" || main.protected !== true || main.commit?.sha !== head ||
    !matchesRun(latest, runId, head) || latest.check_suite_id !== raw.check_suite_id ||
    providerPull?.number !== pull || providerPull.state !== "closed" || providerPull.merged !== true ||
    providerPull.draft !== false || !factoryBot(providerPull.merged_by) || providerPull.merge_commit_sha !== head ||
    providerPull.head?.sha !== merge.head || providerPull.head.ref !== "agent/factory-" + ticket.issue ||
    providerPull.base?.sha !== merge.base || providerPull.base.ref !== "main" ||
    !publicRepository(providerPull.head.repo) || !publicRepository(providerPull.base.repo) ||
    commit?.sha !== head || commit.parents?.length !== 1 || commit.parents[0]?.sha !== merge.base ||
    file?.type !== "file" || file.path !== ix.CI_WORKFLOW || file.sha !== target.workflowBlob ||
    !offRunner || !scope || !checkCost(store.now())
  ) return null;
  return {
    snapshot,
    identity: {
      repositoryId, phase: "ci", lifecycleId: lifecycle.id, grantId, policyId, workflowId,
      workflowBlob: target.workflowBlob, head, base: merge.base, pull, actorId,
      mergeGrantId: merge.mergeGrantId, ticketId: merge.ticketId,
      runId, runAttempt: 1, checkSuiteId: raw.check_suite_id,
      environment: spec.environment, environmentId: spec.id,
      ...(stagedDeadline === undefined ? {} : { stagedDeadline }),
      runnerMs: combined ? grant.runnerMs : job.timeoutMinutes * 60000 + job.cleanupMs,
    },
    scope: { ...scope, isPr: false },
  };
}

module.exports = { factoryBot, factoryDeploymentScope, observeFirstMainCI, offRunnerCISettingsMatch, manualPilotCISettingsMatch };
