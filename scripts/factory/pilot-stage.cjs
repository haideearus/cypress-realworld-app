const { matchesRetryClaim } = require("./stopped-review-retry.cjs");
const { validCodeContinuation, codeRebaseId } = require("./pilot-runtime-scope.cjs");
const c = require("./lifecycle-contract.cjs");
const meter = require("./metered-completion-contract.cjs");
const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");

function matchesCodeContinuation({ state, lifecycle, permit, successorId }) {
  if (
    !validCodeContinuation(permit) ||
    lifecycle.phase !== "code" ||
    lifecycle.reason !== "OWNER_STOP" ||
    successorId === permit.stageGrantId
  )
    return false;
  const { grants } = lifecycle.runnerBudget;
  const previous = Object.entries(grants).filter(
    ([id, grant]) => id !== successorId && grant.phase === "code"
  );
  if (previous.length !== 1 || previous[0][0] !== permit.stageGrantId) return false;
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
  const mutation = "stage-stop:" + c.hash([lifecycle.id, permit.stageGrantId]);
  const pointer = state.mutations[mutation];
  return (
    pointer?.lifecycleId === lifecycle.id &&
    pointer.operation === "update" &&
    pointer.path === "mutations/" + c.hash(mutation) + ".json" &&
    pointer.digest === permit.stopReceiptDigest &&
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
      if (
        !["preview", "armed", "bound"].includes(checkpoint) ||
        !Number.isSafeInteger(now) ||
        env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
        env.FACTORY_ENABLED !== "true" ||
        env.FACTORY_AUTOMATION_ENABLED !== "true" ||
        !disabled(env.FACTORY_ORDINARY_PICKUP_ENABLED) ||
        ![undefined, ""].includes(env.FACTORY_OBSERVATION_TRIAL_POLICY) ||
        state.stopped !== false ||
        !ordinaryWorker(lifecycle) ||
        !Number.isSafeInteger(lifecycle.issue) ||
        lifecycle.issue < 1 ||
        env.FACTORY_ORDINARY_PILOT_ISSUE !== String(lifecycle.issue) ||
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
      if (!capability || phase === "review") return capability || null;
      const permit = capability.scope?.codeContinuation;
      if (!permit) return previousPhase ? null : capability;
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
module.exports = { createPilotStageScope, firstPassStage, matchesCodeContinuation };
