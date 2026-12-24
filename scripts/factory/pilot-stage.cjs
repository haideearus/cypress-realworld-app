const { matchesRetryClaim } = require("./stopped-review-retry.cjs");
const { validCodeContinuation, codeRebaseId, scopedCodeContinuation, watchdogCodeContinuation,
  watchdogRetryQueued, heldCodeOutcome, heldCodeQueuedReason } =
  require("./pilot-runtime-scope.cjs");
const c = require("./lifecycle-contract.cjs");
const meter = require("./metered-completion-contract.cjs");
const { manualPilotMode, manualPilotRebased } = require("./manual-v3-pilot.cjs");
const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");

function mutationPointer(state, lifecycle, id, digest) {
  const pointer = state.mutations[id];
  return pointer?.lifecycleId === lifecycle.id && pointer.operation === "update" &&
    pointer.path === "mutations/" + c.hash(id) + ".json" && c.stringMatch(c.DIGEST, pointer.digest) &&
    (digest === undefined || pointer.digest === digest) ? pointer : null;
}

function heldCodeReceiptIds(stageGrantId) {
  return {
    release: "stage-release:" + c.hash(stageGrantId),
    completion: "completion-settle:" + c.hash(meter.companionId(stageGrantId)),
  };
}

function heldCodeSuccessor(state, lifecycle, controllerSha, permit) {
  if (!validCodeContinuation(permit) || !scopedCodeContinuation(permit) || lifecycle.head !== controllerSha ||
    lifecycle.reason !== heldCodeQueuedReason || !c.stringMatch(c.SHA, controllerSha) ||
    controllerSha === permit.priorHead) return null;
  const rebase = codeRebaseId(lifecycle.id, controllerSha, permit);
  const pointer = mutationPointer(state, lifecycle, rebase);
  return pointer ? "pickup:" + c.hash([rebase, pointer.digest]) : null;
}

function heldCodePickupGrant(state, lifecycle, controllerSha, now) {
  if (lifecycle.phase !== "code" || lifecycle.status !== "queued" || lifecycle.reason !== heldCodeQueuedReason)
    return null;
  const permit = require("./runtime-authority.cjs").installedPilotCapability("code", {
    issue: lifecycle.issue, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId, now,
  })?.scope.codeContinuation;
  if (watchdogCodeContinuation(permit) && (!c.isCanonicalDate(lifecycle.nextEligibleAt) ||
      now < Date.parse(lifecycle.nextEligibleAt))) return null;
  const next = heldCodeSuccessor(state, lifecycle, controllerSha, permit);
  return next && !Object.hasOwn(lifecycle.runnerBudget.grants, next) &&
    matchesCodeContinuation({ state, lifecycle, permit, successorId: next }) ? next : null;
}

function matchesCodeContinuation({ state, lifecycle, permit, successorId }) {
  if (
    !validCodeContinuation(permit) ||
    lifecycle.phase !== "code" ||
    successorId === permit.stageGrantId
  )
    return false;
  const scoped = scopedCodeContinuation(permit);
  const watchdog = watchdogCodeContinuation(permit);
  const eligiblePredecessor = watchdog ? watchdogRetryQueued(lifecycle) :
    lifecycle.status === "held-evidence" && lifecycle.reason === heldCodeOutcome;
  if (scoped ? (successorId === undefined
    ? !eligiblePredecessor
    : heldCodeSuccessor(state, lifecycle, lifecycle.head, permit) !== successorId)
    : lifecycle.reason !== "OWNER_STOP") return false;
  if (watchdog && (lifecycle.stageFailure?.errorCode !== "CODE_RUNNER_TIMEOUT" ||
      lifecycle.stageFailure.grantId !== permit.stageGrantId ||
      lifecycle.stageFailure.evidenceDigest !== permit.timeoutOutcomeDigest)) return false;
  const { grants } = lifecycle.runnerBudget;
  if (scoped) {
    const companionId = successorId && meter.companionId(successorId);
    const previous = Object.fromEntries(Object.entries(grants).filter(([id]) =>
      id !== successorId && id !== companionId));
    const receipts = heldCodeReceiptIds(permit.stageGrantId);
    if (lifecycle.consumed.runnerMs !== permit.consumedRunnerMs || c.hash(previous) !== permit.historyDigest ||
      Object.values(previous).some(({ status }) => !["settled", "unsent"].includes(status)) ||
      !mutationPointer(state, lifecycle, receipts.release, permit.stageReleaseDigest) ||
      !mutationPointer(state, lifecycle, receipts.completion, permit.completionSettleDigest)) return false;
  } else {
    const previous = Object.entries(grants).filter(([id, grant]) => id !== successorId && grant.phase === "code");
    if (previous.length !== 1 || previous[0][0] !== permit.stageGrantId ||
      !mutationPointer(state, lifecycle, "stage-stop:" + c.hash([lifecycle.id, permit.stageGrantId]), permit.stopReceiptDigest))
      return false;
  }
  const oldIdentity = {
    workflowPath: STAGE_WORKFLOW,
    workflowSha: permit.priorHead,
    head: permit.priorHead,
    requestKey: permit.stageGrantId,
  };
  const completionIdentity = meter.receiverIdentity(oldIdentity);
  function matchesGrant(phase, identity, runId, actualRunnerMs, terminalDigest) {
    const grant = grants[identity.requestKey];
    return (
      grant?.phase === phase &&
      grant.status === "settled" &&
      grant.terminalDigest === terminalDigest &&
      grant.actualRunnerMs === actualRunnerMs &&
      c.json(grant.identity) === c.json(identity) &&
      c.json(grant.run) === c.json({ ...identity, runId, runAttempt: 1 })
    );
  }
  return (
    matchesGrant(
      "code",
      oldIdentity,
      permit.stageRunId,
      permit.stageActualMs,
      permit.stageTerminalDigest
    ) &&
    matchesGrant(
      "completion",
      completionIdentity,
      permit.completionRunId,
      permit.completionActualMs,
      permit.completionTerminalDigest
    ) &&
    !Object.values(state.nativeCI ?? {}).some(
      (route) => route.lifecycleId === lifecycle.id && route.publication
    )
  );
}

function firstPassStage(input) {
  return createPilotStageScope({
    contract: require("./lifecycle-contract.cjs"),
    resources: require("./resource-policy.cjs"),
    meter: require("./metered-completion-contract.cjs"),
    ordinary: require("./ordinary-admission.cjs"),
    ordinaryWorker: require("./stage-ticket-code.cjs").ordinaryWorker,
    stageWorkflow: require("./stage-dispatch-contract.cjs").STAGE_WORKFLOW,
    installedPilotCapability: require("./runtime-authority.cjs").installedPilotCapability,
  })(input);
}
function createPilotStageScope({
  contract: c,
  resources,
  meter,
  ordinary,
  ordinaryWorker,
  stageWorkflow,
  installedPilotCapability,
}) {
  const hash = /^[a-f0-9]{64}$/;
  const sha = /^[a-f0-9]{40}$/;
  const disabled = (value) => value === undefined || value === "" || value === "false";
  const same = (left, right) => c.json(left) === c.json(right);
  return function firstPassStage({ checkpoint, env, state, lifecycle, grant, controllerSha, now }) {
    try {
      const manualPilot = manualPilotMode(env);
      if (
        !["preview", "armed", "bound"].includes(checkpoint) ||
        !Number.isSafeInteger(now) ||
        env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
        env.FACTORY_ENABLED !== "true" ||
        (env.FACTORY_AUTOMATION_ENABLED !== "true" && !manualPilot) ||
        !disabled(env.FACTORY_ORDINARY_PICKUP_ENABLED) ||
        ![undefined, ""].includes(env.FACTORY_OBSERVATION_TRIAL_POLICY) ||
        state.stopped !== false ||
        !ordinaryWorker(lifecycle) ||
        !Number.isSafeInteger(lifecycle.issue) ||
        lifecycle.issue < 1 ||
        ordinary.ordinaryScope(env) !== lifecycle.issue ||
        !["code", "review"].includes(lifecycle.phase) ||
        !hash.test(lifecycle.criteriaHash) ||
        lifecycle.id !== "lc-" + c.hash(lifecycle.sourceKey) ||
        state.sources[lifecycle.sourceKey] !== lifecycle.id ||
        !ordinary.isAdmitted({ state }, lifecycle.issue) ||
        c.providerPauseReason(state, lifecycle.phase, now, lifecycle)
      )
        return null;

      const { grants, profile } = lifecycle.runnerBudget;
      const selected = resources.selectProfile("ticket");
      if (
        !selected?.ok ||
        selected.digest !== lifecycle.policyId ||
        c.hash(profile) !== selected.digest ||
        profile.scope !== undefined ||
        !profile.reviewReserveMs ||
        !profile.firstMainReserveMs
      )
        return null;
      const { phase, identity } = grant;
      const key = identity?.requestKey;
      if (
        grant.status !== "reserved" ||
        phase !== lifecycle.phase ||
        !/^pickup:[a-f0-9]{64}$/.test(key) ||
        !sha.test(controllerSha) ||
        !sha.test(lifecycle.head) ||
        identity.workflowSha !== controllerSha ||
        (phase === "code" && lifecycle.head !== controllerSha) ||
        identity.workflowPath !== stageWorkflow ||
        identity.head !== lifecycle.head ||
        grant.runnerMs !== resources.stageRunnerMs(lifecycle, phase) ||
        Object.values(grants).some(({ status }) => status === "overrun")
      )
        return null;
      const previousPhase = Object.entries(grants).some(
        ([id, previous]) => id !== key && previous.phase === phase
      );
      if (manualPilot && (!manualPilotRebased(state, lifecycle) || previousPhase)) return null;
      if (
        phase === "review" &&
        previousPhase &&
        !matchesRetryClaim({ checkpoint, state, lifecycle, controllerSha, requestKey: key })
      )
        return null;

      const owners = Object.values(state.activeTickets);
      if (checkpoint === "preview") {
        if (
          lifecycle.status !== "queued" ||
          Object.hasOwn(grants, key) ||
          owners.length ||
          state.stageIntent != null ||
          state.meteredCompletion != null ||
          grant.run !== null
        )
          return null;
      } else {
        const receiver = state.meteredCompletion;
        const companion = grants[meter.companionId(key)];
        if (
          !same(grants[key], grant) ||
          receiver?.lifecycleId !== lifecycle.id ||
          receiver.stageGrantId !== key ||
          receiver.grantId !== meter.companionId(key) ||
          companion?.status !== "reserved" ||
          companion.phase !== "completion" ||
          !same(companion.identity, meter.receiverIdentity(identity)) ||
          companion.runnerMs !== resources.stageRunnerMs(lifecycle, "completion")
        )
          return null;
        if (checkpoint === "armed") {
          if (
            lifecycle.status !== "queued" ||
            grant.run !== null ||
            owners.length ||
            state.stageIntent?.grantId !== key ||
            state.stageIntent.lifecycleId !== lifecycle.id ||
            state.stageIntent.phase !== phase
          )
            return null;
        } else {
          const owner = state.activeTickets[lifecycle.id],
            run = grant.run;
          if (
            lifecycle.status !== "running" ||
            owners.length !== 1 ||
            state.stageIntent != null ||
            !owner ||
            owner.lifecycleId !== lifecycle.id ||
            owner.grantId !== key ||
            owner.runAttempt !== 1 ||
            !run ||
            run.runAttempt !== 1 ||
            !/^[1-9]\d*$/.test(run.runId) ||
            owner.runId !== run.runId ||
            !Object.entries(identity).every(([k, v]) => run[k] === v)
          )
            return null;
        }
      }
      const capability = installedPilotCapability(phase, {
        issue: lifecycle.issue,
        criteriaHash: lifecycle.criteriaHash,
        policyId: lifecycle.policyId,
        now,
      });
      if (manualPilot && capability?.scope?.codeContinuation) return null;
      if (!capability || phase === "review") return capability || null;
      const permit = capability.scope?.codeContinuation;
      if (!permit) return previousPhase || lifecycle.reason === heldCodeQueuedReason ? null : capability;
      if (watchdogCodeContinuation(permit) && (!c.isCanonicalDate(lifecycle.nextEligibleAt) ||
          now < Date.parse(lifecycle.nextEligibleAt))) return null;
      const rebase = codeRebaseId(lifecycle.id, controllerSha, permit);
      const pointer = state.mutations[rebase];
      return permit.priorHead !== controllerSha &&
        pointer?.lifecycleId === lifecycle.id &&
        pointer.operation === "update" &&
        pointer.path === "mutations/" + c.hash(rebase) + ".json" &&
        c.stringMatch(c.DIGEST, pointer.digest) &&
        matchesCodeContinuation({
          state,
          lifecycle,
          permit,
          successorId: key,
        })
        ? capability
        : null;
    } catch {
      return null;
    }
  };
}
module.exports = {
  createPilotStageScope, firstPassStage, matchesCodeContinuation, heldCodeReceiptIds, heldCodePickupGrant,
};
