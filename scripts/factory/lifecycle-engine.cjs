const c = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const { STAGE_WORKFLOW, matchesPendingStage } = require("./stage-dispatch-contract.cjs");

const workerPhases = new Set([
  "triage",
  "code",
  "review",
  "merge",
  "verify-live",
  "plan",
  "discover",
]);
const nextStage = {
  triage: ["code", "queued"],
  code: ["ci", "waiting-ci"],
  ci: ["review", "queued"],
  review: ["merge", "queued"],
  merge: ["deployment", "awaiting-production-approval"],
  deployment: ["verify-live", "queued"],
};
const hold = (reason) => ({ ok: false, reason });
const mutation = (operation, ref) => "stage-" + operation + ":" + c.hash(ref);
const same = (a, b) => c.json(a) === c.json(b);
const busy = (state) =>
  Boolean(state.stageIntent || state.meteredCompletion || Object.keys(state.activeTickets).length);
const due = (lifecycle, now) =>
  Number.isFinite(now) &&
  (lifecycle.nextEligibleAt === null || Date.parse(lifecycle.nextEligibleAt) <= now);
const ready = (lifecycle, now) =>
  (lifecycle.status === "queued" && due(lifecycle, now)) || c.providerResetDue(lifecycle, now);

function stageFits(lifecycle) {
  return (
    resource.stageRunnerMs(lifecycle, lifecycle.phase) <=
      resource.available(lifecycle, lifecycle.phase) &&
    // Older queued retries may only have their protected review reserve left.
    resource.availableClaudeUsage(lifecycle.runnerBudget, lifecycle.phase) !== 0
  );
}

function selectNextStage({ state, now, queue }) {
  if (state?.version !== 3 || state.stopped !== false) return hold("FACTORY_STOPPED");
  if (busy(state)) return hold("WORKER_BUSY");
  const current = Date.parse(now);
  if (!Number.isFinite(current) || !Array.isArray(queue)) return hold("HOLD_QUEUE_EVIDENCE");
  let providerPause = null;
  for (const lifecycle of queue) {
    c.validateLifecycle(lifecycle);
    if (!lifecycle.runnerBudget || !workerPhases.has(lifecycle.phase) || !stageFits(lifecycle))
      continue;
    const paused = c.providerPauseReason(state, lifecycle.phase, current, lifecycle);
    if (paused && (lifecycle.status === "queued" || lifecycle.status === "waiting-provider")) {
      providerPause ||= paused;
      continue;
    }
    if (!ready(lifecycle, current)) continue;
    return {
      ok: true,
      lifecycleId: lifecycle.id,
      phase: lifecycle.phase,
      head: lifecycle.head,
      criteriaHash: lifecycle.criteriaHash,
      policyId: lifecycle.policyId,
      nextEligibleAt: lifecycle.nextEligibleAt,
    };
  }
  return hold(providerPause || "NO_ELIGIBLE_STAGE");
}

async function claimStage({
  store,
  api = store.api,
  selection,
  expectedRef,
  grantId,
  identity,
  env,
  services,
  observationFetch,
  pickupProof,
  completionAuthorityFor,
  now = Date.now(),
}) {
  if (selection?.ok !== true || !workerPhases.has(selection.phase))
    return hold("HOLD_STAGE_SELECTION");
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  if (busy(snapshot.state)) return hold("WORKER_BUSY");
  if (snapshot.ref !== expectedRef) return hold("HOLD_STAGE_CHANGED");
  const { lifecycle } = await store.load(selection.lifecycleId, snapshot);
  const observation = require("./observation-repair.cjs");
  if (!observation.trialParentAllows(lifecycle, env, store.now()))
    return hold("HOLD_OBSERVATION_TRIAL");
  const providerPause = c.providerPauseReason(snapshot.state, selection.phase, now, lifecycle);
  if (providerPause) return hold(providerPause);
  if (
    !ready(lifecycle, now) ||
    ["phase", "head", "criteriaHash", "policyId", "nextEligibleAt"].some(
      (key) => lifecycle[key] !== selection[key]
    )
  )
    return hold("HOLD_STAGE_CHANGED");
  if (lifecycle.kind === "plan") {
    if (identity?.workflowPath !== STAGE_WORKFLOW)
      return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
    if (
      identity.workflowSha !== lifecycle.head ||
      (await require("./feature-contract.cjs").weeklyMainMatches(api, lifecycle.head)) !== true
    )
      return hold("HOLD_WEEKLY_PLAN_HEAD");
  }
  const observationGuard = lifecycle.observationOrigin
    ? observation.pickupGuard({
        store,
        api,
        proof: pickupProof,
        lifecycle,
        env,
        services,
        fetch: observationFetch,
      })
    : null;
  if (lifecycle.observationOrigin && !observationGuard) return hold("HOLD_OBSERVATION_REPAIR");
  let dependencyReviewProof;
  if (lifecycle.dependencyOrigin) {
    if (!env || identity?.workflowSha !== lifecycle.dependencyOrigin.base)
      return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
    dependencyReviewProof = await require("./dependency-stage.cjs").dependencyReviewEvidence({
      api,
      store,
      lifecycle,
      env,
    });
    if (!dependencyReviewProof.ok) return dependencyReviewProof;
  }
  let reserved = resource.reserveStage({ lifecycle, phase: lifecycle.phase, grantId, identity });
  if (!reserved.decision.ok) return reserved.decision;
  if (
    env?.FACTORY_METERED_COMPLETION === "reserved" ||
    lifecycle.runnerBudget.profile.jobs.completion
  ) {
    const completion = require("./metered-completion-contract.cjs");
    if (env?.FACTORY_METERED_COMPLETION !== "reserved" || !completion.hasBounds(lifecycle))
      return hold("HOLD_COMPLETION_PROFILE");
    const receiver = await require("./metered-completion.cjs").preflightCompletion({
      api,
      lifecycle,
      identity,
      env,
      authorityFor: completionAuthorityFor,
      allowTrialRuleset: true,
    });
    if (!receiver.ok) return receiver;
    const receive = completion.receiverIdentity(identity);
    reserved = resource.reserveStage({
      lifecycle: reserved.lifecycle,
      phase: "completion",
      grantId: receive.requestKey,
      identity: receive,
    });
    if (!reserved.decision.ok) return reserved.decision;
  }
  if (lifecycle.status === "waiting-provider") {
    delete reserved.lifecycle.providerWait;
    Object.assign(reserved.lifecycle, { status: "queued", reason: null, nextEligibleAt: null });
  }
  const stageIntent = { lifecycleId: lifecycle.id, grantId, phase: lifecycle.phase };
  const functional = require("./functional-stage.cjs");
  const stagedPickup = require("./manual-v3-pilot.cjs").manualPilotMode(env) ||
    require("./qualification-exercise.cjs").forEnv(env).pinned(env) ||
    (env && require("./ordinary-handoff.cjs").readHandoff(env)) ||
    functional.qualificationLifecycle(lifecycle)
    ? { proof: pickupProof, api, env, services } : undefined;
  try {
    const result = await store.mutateLifecycle(
      {
        expectedRef,
        id: lifecycle.id,
        mutationId: mutation("claim", grantId),
        ...(observationGuard ? { observationGuard } : {}),
        ...(stagedPickup ? { stagedPickup } : {}),
      },
      () => ({
        lifecycle: reserved.lifecycle,
        stageIntent,
        ...(dependencyReviewProof ? { dependencyReviewProof } : {}),
      })
    );
    if (result.replayed) return hold("HOLD_STAGE_CHANGED");
    const lifecycleDigest = c.hash(result.lifecycle);
    let fresh = await store.read();
    // An acknowledged update can be followed by a read from before the update.
    if (fresh.ref === expectedRef && result.ref !== expectedRef) fresh = await store.read();
    return !fresh.legacy && !fresh.state.stopped && matchesPendingStage(fresh, stageIntent, lifecycleDigest)
      ? { ok: true, stageIntent, lifecycleDigest, ref: fresh.ref }
      : hold("HOLD_STAGE_CHANGED");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    if (
      [
        "HOLD_PROVIDER_WAIT",
        "HOLD_STAGE_NOT_DUE",
        "HOLD_STOPPED_REVIEW_RETRY",
        "HOLD_DEPENDENCY_REVIEW_EVIDENCE",
        "HOLD_OBSERVATION_REPAIR",
        "WEEKLY_PLAN_WINDOW_CLOSED",
        "HOLD_WEEKLY_PLAN_HEAD",
        "HOLD_STAGE_WORKFLOW_PROVENANCE",
        "HOLD_SCOPE_WITNESS",
        "HOLD_SUPERVISION_WINDOW",
        "QUOTA_RESET_UNKNOWN",
        "PROVIDER_QUOTA_EXHAUSTED",
      ].includes(error?.code)
    )
      return hold(error.code);
    throw error;
  }
}

async function bindStage({ store, grantId, run, dispatch, expectedRootDigest }) {
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  const pending = snapshot.state.stageIntent;
  if (pending?.grantId !== grantId) return hold("HOLD_STAGE_INTENT");
  if (!same(pending.dispatch, dispatch)) return hold("HOLD_STAGE_RUN_PROVENANCE");
  if (
    expectedRootDigest !== undefined &&
    snapshot.state.lifecycleIndex[pending.lifecycleId]?.digest !== expectedRootDigest
  )
    return hold("HOLD_STAGE_CHANGED");
  const { lifecycle } = await store.load(pending.lifecycleId, snapshot);
  const pendingGrant = lifecycle.runnerBudget?.grants[grantId];
  if (
    lifecycle.status !== "queued" ||
    lifecycle.phase !== pending.phase ||
    pendingGrant?.identity.head !== lifecycle.head
  )
    return hold("HOLD_STAGE_CHANGED");
  const next = resource.bindRunnerGrant(lifecycle, grantId, run);
  const owner = {
    lifecycleId: next.id,
    grantId,
    runId: run.runId,
    runAttempt: run.runAttempt,
    ...(dispatch ? { dispatch: structuredClone(dispatch) } : {}),
  };
  try {
    const stored = await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: next.id, mutationId: mutation("bind", grantId) },
      () => ({
        lifecycle: { ...next, status: "running" },
        stageIntent: null,
        activeTickets: { [next.id]: owner },
      })
    );
    const fresh = await store.read();
    return !stored.replayed &&
      !fresh.legacy &&
      !fresh.state.stopped &&
      fresh.state.lifecycleIndex[next.id]?.digest === c.hash(stored.lifecycle) &&
      same(fresh.state.activeTickets[next.id], owner)
      ? { ok: true, owner, ref: fresh.ref }
      : hold("HOLD_STAGE_CHANGED");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    throw error;
  }
}

function stageOutcome({ lifecycle, outcome, head }) {
  if (outcome === "head-changed") {
    if (
      !["code", "ci", "review", "merge"].includes(lifecycle.phase) ||
      !c.stringMatch(c.SHA, head) ||
      head === lifecycle.head
    )
      c.fail("Invalid lifecycle head transition");
    return c.validateLifecycle({
      ...lifecycle,
      head,
      phase: "ci",
      status: "waiting-ci",
      reason: null,
      nextEligibleAt: null,
    });
  }
  if (outcome === "rework" && lifecycle.phase === "review")
    return c.validateLifecycle({
      ...lifecycle,
      phase: "code",
      status: "queued",
      reason: null,
      nextEligibleAt: null,
    });
  if (outcome === "publication-recovered") {
    if (lifecycle.phase !== "code") c.fail("Recovered publication requires a code stage");
    return c.validateLifecycle({
      ...lifecycle,
      phase: "ci",
      status: "waiting-ci",
      reason: null,
      nextEligibleAt: null,
    });
  }
  if (outcome === "merge-recovered") {
    if (lifecycle.phase !== "merge") c.fail("Recovered squash requires a merge stage");
    return c.validateLifecycle({
      ...lifecycle,
      phase: "deployment",
      status: "waiting-ci",
      reason: "CURRENT_MAIN_CI_REQUIRED",
      nextEligibleAt: null,
    });
  }
  if (outcome === "failed")
    return c.validateLifecycle({
      ...lifecycle,
      status: "held-evidence",
      reason: "STAGE_FAILED",
      nextEligibleAt: null,
    });
  if (outcome !== "passed") c.fail("Invalid lifecycle stage outcome");
  if (lifecycle.observationTrial)
    return c.validateLifecycle({
      ...lifecycle,
      status: "held-evidence",
      reason: "OBSERVATION_TRIAL_TRIAGE_COMPLETE",
      nextEligibleAt: null,
    });
  const [phase, status] = nextStage[lifecycle.phase] || [lifecycle.phase, "completed"];
  return c.validateLifecycle({ ...lifecycle, phase, status, reason: null, nextEligibleAt: null });
}

async function releaseSlot({
  store,
  owner,
  terminalEvidence,
  effectsReconciled,
  outcome,
  head,
  expectedRef,
  completion,
  providerOutcome,
  checkpointProof,
  effectRecovery,
  failureProof,
}) {
  if (!owner || !terminalEvidence || effectsReconciled !== true) return hold("HOLD_STAGE_TERMINAL");
  const recovery = completion?.disposition;
  if (
    (recovery !== undefined) !== (effectRecovery !== undefined) ||
    (recovery && (!owner.dispatch || outcome !== "failed"))
  )
    return hold("HOLD_STAGE_OUTCOME_EVIDENCE");
  if (
    owner.dispatch &&
    (!c.stringMatch(c.SHA, expectedRef) ||
      !require("./stage-outcome-evidence.cjs").validCompletion(completion, owner) ||
      completion.outcome !== outcome)
  )
    return hold("HOLD_STAGE_OUTCOME_EVIDENCE");

  const snapshot = await store.read();
  if (snapshot.legacy || !same(snapshot.state.activeTickets[owner.lifecycleId], owner))
    return hold("HOLD_STAGE_OWNER");
  if (snapshot.state.stopped) return hold("FACTORY_STOPPED");
  if (expectedRef !== undefined && snapshot.ref !== expectedRef) return hold("HOLD_STAGE_CHANGED");
  const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
  const grant = lifecycle.runnerBudget?.grants[owner.grantId];
  if (
    grant?.phase !== lifecycle.phase ||
    grant.run?.runId !== owner.runId ||
    grant.run.runAttempt !== owner.runAttempt ||
    (outcome === "passed" &&
      (!Array.isArray(terminalEvidence.jobs) ||
        terminalEvidence.jobs.some(({ conclusion }) => conclusion !== "success")))
  )
    return hold("HOLD_STAGE_TERMINAL");
  const settled = resource.settleGrant({ lifecycle, grantId: owner.grantId, terminalEvidence });
  if (!settled.settled) {
    if (!settled.replayed && settled.lifecycle !== lifecycle) {
      try {
        await store.mutateLifecycle(
          {
            expectedRef: snapshot.ref,
            id: lifecycle.id,
            mutationId: mutation("overrun", owner.grantId),
          },
          () => ({ lifecycle: settled.lifecycle })
        );
      } catch (error) {
        if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
        throw error;
      }
    }
    return hold(settled.reason || "HOLD_STAGE_TERMINAL");
  }
  if (outcome !== "failed" && grant.identity.head !== lifecycle.head) {
    const published =
      lifecycle.phase === "code" &&
      outcome === "passed" &&
      Object.values(snapshot.state.nativeCI || {}).some(
        (route) =>
          route.lifecycleId === lifecycle.id &&
          route.target.event === "pull_request" &&
          route.target.head === lifecycle.head
      );
    if (!published) return hold("HOLD_STAGE_HEAD_CHANGED");
  }
  const next = stageOutcome({
    lifecycle: settled.lifecycle,
    outcome: recovery ?? outcome,
    head,
  });
  try {
    const stored = await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: next.id, mutationId: mutation("release", owner.grantId) },
      () => ({
        lifecycle: next,
        activeTickets: {},
        ...(completion ? { completion } : {}),
        ...(providerOutcome !== undefined ? { providerOutcome } : {}),
        ...(checkpointProof !== undefined ? { checkpointProof } : {}),
        ...(recovery ? { effectRecovery } : {}),
        ...(failureProof !== undefined ? { failureProof } : {}),
      })
    );
    return stored.replayed
      ? hold("HOLD_STAGE_OWNER")
      : {
          ok: true,
          lifecycle: stored.lifecycle,
          ref: stored.ref,
          ...(recovery
            ? {
                reason:
                  recovery === "merge-recovered" ? "MERGE_RECOVERED" : "PUBLICATION_RECOVERED",
              }
            : {}),
        };
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    if (error?.code === "HOLD_PROVIDER_WAIT_EVIDENCE") return hold(error.code);
    throw error;
  }
}

async function advanceNativeCI({ store, controller, lifecycleId, pullRequest }) {
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  const { lifecycle } = await store.load(lifecycleId, snapshot);
  const canAdvance = lifecycle.phase === "ci" && lifecycle.status === "waiting-ci";
  const canRefresh =
    !lifecycle.dependencyOrigin &&
    lifecycle.phase === "merge" &&
    lifecycle.status === "queued" &&
    Boolean(lifecycle.normalReviewGrantId);
  if (lifecycle.kind !== "ticket" || (!canAdvance && !canRefresh))
    return hold("HOLD_STAGE_CHANGED");
  const proof = await controller.ciLifecycle({ store, lifecycleId, pullRequest });
  if (!proof.ok) return proof;
  if (proof.head !== lifecycle.head) return hold("HOLD_STAGE_HEAD_CHANGED");
  if (
    !require("./native-ci-index.cjs").numericId(proof.runId) ||
    !Number.isSafeInteger(proof.runAttempt) ||
    proof.runAttempt < 1
  )
    return hold("HOLD_CI_PROVENANCE");
  const next = canRefresh
    ? { ...lifecycle, phase: "review", status: "queued", reason: null, nextEligibleAt: null }
    : stageOutcome({ lifecycle, outcome: "passed" });
  const retry = require("./stopped-review-retry.cjs");
  if (retry.nativeCIReady(snapshot.state, lifecycle)) next.reason = retry.queuedReason;
  try {
    const stored = await store.mutateLifecycle(
      {
        expectedRef: snapshot.ref,
        id: lifecycleId,
        mutationId: mutation("native-ci", [lifecycleId, proof.head, proof.runId, proof.runAttempt]),
      },
      () => ({
        lifecycle: next,
        ...(lifecycle.dependencyOrigin
          ? { dependencyReviewProof: proof }
          : { normalReviewCIProof: proof }),
      })
    );
    return stored.replayed
      ? hold("HOLD_STAGE_CHANGED")
      : { ok: true, lifecycle: next, ref: stored.ref };
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    if (["HOLD_DEPENDENCY_REVIEW_EVIDENCE", "HOLD_CI_EVIDENCE_CHANGED"].includes(error?.code))
      return hold(error.code);
    throw error;
  }
}

module.exports = {
  selectNextStage,
  claimStage,
  bindStage,
  releaseSlot,
  stageOutcome,
  advanceNativeCI,
};
