const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { claimStage, selectNextStage } = require("./lifecycle-engine.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { STAGE_WORKFLOW, numericId, publicRepository, matchesPendingStage } = require("./stage-dispatch-contract.cjs");
const { pickupWindowStart, PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
const { ownerRun, timerRun } = require("./pickup-timer.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const {
  assertObservationStageCost,
  assertObservationTrialCost,
  readObservationTrialCostReceipt,
} = require("./observation-trial-cost.cjs");
const { eligibleOwnerIssue, readReadyIssues } = require("./automation.cjs");
const { criteriaHash, drillIssueReason } = require("./controller.cjs");
const {
  weeklyFeatureCandidate,
  readWeeklyFeature,
  weeklyAdmissionId,
  acceptedTicketIssue,
} = require("./feature-origin.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const functionalFinding = require("./functional-finding.cjs");
const functionalStage = require("./functional-stage.cjs");
const observationRepair = require("./observation-repair.cjs");
const ordinary = require("./ordinary-admission.cjs");
const profiles = require("./qualification-exercise.cjs");
const {
  MANUAL_PILOT_ISSUE, manualPilotMode, manualPilotLifecycle, manualPilotPhaseAvailable, manualPilotRebased,
} = require("./manual-v3-pilot.cjs");
const {
  observationTrialWindowOpen,
  readObservationTrialPolicy,
  serializeObservationTrialPolicy,
} = require("./observation-trial-policy.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { ROOT } = require("./github.cjs");
const { reconcileUnsentStage } = require("./lifecycle-recovery.cjs");

const hold = (reason) => ({ ok: false, reason });
const mainRef = "refs/heads/main";
const pickupSources = new WeakMap();
const workflowFor = {
  issues: "factory-wake.yml",
  schedule: "factory-automatic.yml",
  timer: "factory-automatic.yml",
  funded: "factory-funded-supervision.yml",
  workflow_run: "factory-lifecycle-completion.yml",
};

function pickupContext(env, trigger) {
  return (
    Object.hasOwn(workflowFor, trigger) &&
    env.GITHUB_EVENT_NAME ===
      (["timer", "funded"].includes(trigger) ? "workflow_dispatch" : trigger) &&
    env.GITHUB_REPOSITORY === REPOSITORY &&
    env.GITHUB_REF === mainRef &&
    env.GITHUB_RUN_ATTEMPT === "1" &&
    env.GITHUB_WORKFLOW_REF ===
      REPOSITORY + "/.github/workflows/" + workflowFor[trigger] + "@" + mainRef &&
    c.stringMatch(c.SHA, env.GITHUB_WORKFLOW_SHA) &&
    env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA
  );
}

function assertPickupCost({ env, services, now }) {
  if (
    !Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT") ||
    !env.FACTORY_OBSERVATION_TRIAL_POLICY ||
    env.FACTORY_SUPERVISION_MODE !== "reserved" ||
    !pickupContext(env, "funded")
  )
    return assertZeroCostConfig({ env, services, requiresModel: false, now });
  return assertObservationTrialCost({
    env, controllerSha: env.GITHUB_WORKFLOW_SHA, receipt: readObservationTrialCostReceipt(env), now,
  });
}

function readPickupSource(proof, store, api, observation) {
  const source = pickupSources.get(proof);
  if (
    source?.data.source === "issues" &&
    (!api ||
      observation?.phase !== "triage" ||
      observation.issue !== source.data.issue ||
      observation.observationOrigin?.scopeDigest !== source.data.scopeDigest)
  )
    return null;
  return source && source.store === store && (api === undefined || source.api === api)
    ? structuredClone(source.data)
    : null;
}

function manualPilotWitness(env, tick, now) {
  if (!manualPilotMode(env)) return null;
  const { scopeWitness } = require("./ordinary-handoff.cjs");
  const expiresAt = new Date(tick + PICKUP_WINDOW_MS).toISOString();
  return scopeWitness({ plan: { expiresAt }, selector: "manual-v3-pilot:" + MANUAL_PILOT_ISSUE, tick, now });
}

async function verifiedManualPilot({ store, snapshot, head, runId, tick, env }) {
  const { readPickupScopeWitness } = require("./ordinary-handoff.cjs");
  return readPickupScopeWitness({
    store, snapshot, head, runId, tick, manualPilotIssue: MANUAL_PILOT_ISSUE,
    witness: () => manualPilotWitness(env, tick, store.now()),
  });
}

async function verifiedExercise({ store, snapshot, head, runId, tick, env }) {
  const exercise = profiles.forEnv(env);
  if ((!exercise.controls(env) && !exercise.mergeMode(env)) || !exercise.permitAt(store.now()) ||
      Object.keys(snapshot.state.activeTickets).some(id => id !== exercise.lifecycleId) ||
      [snapshot.state.stageIntent, snapshot.state.meteredCompletion].some(
        item => item && item.lifecycleId !== exercise.lifecycleId)) return false;
  return require("./ordinary-handoff.cjs").readPickupScopeWitness({
    store, snapshot, head, runId, tick, witness: () => exercise.pickupWitness(env, tick, store.now()),
  });
}

async function stagedPickupCurrent({ proof, store, api, env, snapshot }) {
  const { readHandoff, readPredecessor, readPickupWitness, readPickupScopeWitness } = require("./ordinary-handoff.cjs");
  const plan = readHandoff(env);
  const source = readPickupSource(proof, store, api);
  const qualification = functionalStage.readQualification(env);
  if (profiles.forEnv(env).pinned(env) || source?.exercise) {
    return Boolean(source?.exercise && source.funded && await verifiedExercise({
      store, snapshot, env, head: source.workflowSha, runId: source.runId, tick: source.window,
    }));
  }
  if (source?.manualPilot) {
    return Boolean(await verifiedManualPilot({
      store, snapshot, env, head: source.workflowSha, runId: source.runId, tick: source.window,
    }));
  }
  if (qualification || source?.qualification) {
    return Boolean(
      qualification && source?.qualification && source.funded &&
      source.qualification.sourceKey === functionalStage.qualificationSource(qualification).sourceKey &&
      await readPickupScopeWitness({
        store, snapshot, head: source.workflowSha, runId: source.runId, tick: source.window,
        witness: () => functionalStage.qualificationWitness(qualification, env, source.window, store.now()),
      })
    );
  }
  if (!plan) return !source?.staged;
  return Boolean(source?.staged && source.funded && c.json(source.staged) === c.json(plan) &&
    await readPredecessor({ plan, store, snapshot }) && await readPickupWitness({
    plan, store, snapshot, env, tick: source.window, runId: source.runId,
  }));
}

async function verifyPickupSource({ store, api, env, inputs, trigger, event }) {
  const runId = env.GITHUB_RUN_ID;
  if (!numericId(runId)) return null;
  const timer = trigger === "timer";
  const funded = trigger === "funded";
  const reserved = env.FACTORY_SUPERVISION_MODE === "reserved";
  if ((funded && !reserved) || (reserved && ["schedule", "timer"].includes(trigger))) return null;
  if (
    timer &&
    (env.FACTORY_EXTERNAL_PICKUP_ENABLED !== "true" ||
      env.FACTORY_MAX_CONCURRENT_TICKETS !== "1" ||
      inputs?.operation !== "run" ||
      ![false, "false"].includes(inputs.dry_run) ||
      !/^\d{13}$/.test(inputs.timer_tick || "") ||
      inputs.ticket ||
      inputs.fix_pr ||
      inputs.wake_id)
  )
    return null;
  if (
    funded &&
    (!/^\d{13}$/.test(inputs?.timer_tick || "") ||
      !c.stringMatch(c.DIGEST, inputs.supervision_nonce || "") ||
      inputs.supervision_sha !== env.GITHUB_WORKFLOW_SHA ||
      env.FACTORY_MAX_CONCURRENT_TICKETS !== "1")
  )
    return null;

  const opening = trigger === "issues";
  let observationScope, settings;
  if (opening) {
    settings = require("./observation-intake.cjs").readSettings(env);
    if (
      !settings ||
      !observationRepair.enabled(env) ||
      env.FACTORY_EVENT_PICKUP_ENABLED !== "true" ||
      event?.action !== "opened" ||
      !publicRepository(event.repository, settings.repositoryId) ||
      event.sender?.login !== settings.botLogin ||
      event.sender?.id !== settings.botId ||
      event.sender?.type !== "Bot"
    )
      return null;
    observationScope = require("./observation-intake.cjs").scopeForIssue(event.issue, settings);
    if (!observationScope) return null;
  }
  const raw = await api.request("GET", ROOT + "/actions/runs/" + runId);
  const repoId = String(raw?.repository?.id);
  const created = Date.parse(raw?.created_at);
  const now = store.now();
  const observed = opening || trigger === "workflow_run" ? now : created;
  const window = pickupWindowStart(observed);
  if (
    raw?.id !== Number(runId) ||
    raw.run_attempt !== 1 ||
    raw.status !== "in_progress" ||
    raw.event !== env.GITHUB_EVENT_NAME ||
    raw.path !== ".github/workflows/" + workflowFor[trigger] ||
    raw.head_branch !== "main" ||
    raw.head_sha !== env.GITHUB_WORKFLOW_SHA ||
    !numericId(repoId) ||
    !publicRepository(raw.repository, repoId) ||
    !publicRepository(raw.head_repository, repoId) ||
    !Number.isFinite(created) ||
    created > now ||
    pickupWindowStart(now) !== window ||
    (opening &&
      (repoId !== settings.repositoryId ||
        ![raw.actor, raw.triggering_actor].every(
          (actor) => actor?.id === settings.botId && actor.login === settings.botLogin
        ))) ||
    (!opening && !funded && trigger !== "workflow_run" && !ownerRun(raw)) ||
    (timer && (!timerRun(raw) || inputs.timer_tick !== String(window))) ||
    (funded && inputs.timer_tick !== String(window))
  )
    return null;
  if (funded) {
    const admission = await require("./supervision-funding.cjs").createSupervisionFunding().admit({
      store,
      api,
      env,
      tick: window,
      raw,
      nonce: inputs.supervision_nonce,
    });
    if (!admission.ok) return null;
  }

  const { readHandoff, readPredecessor, readPickupWitness, verifyHandoff, readPickupScopeWitness } = require("./ordinary-handoff.cjs");
  const staged = readHandoff(env);
  const qualification = functionalStage.readQualification(env);
  if (qualification === null || (qualification &&
    (!funded || !functionalStage.qualificationMatches(qualification, raw.head_sha, now)))) return null;
  const manualPilot = funded && manualPilotMode(env);
  const exercise = profiles.forEnv(env);
  const checking = exercise.pinned(env);
  const snapshot = staged || qualification || manualPilot || checking ? await store.read() : null;
  if (checking && (!funded || !await verifiedExercise({
    store, snapshot, env, head: raw.head_sha, runId, tick: window,
  }))) return null;
  if (manualPilot && !(await verifiedManualPilot({
    store, snapshot, head: raw.head_sha, runId, tick: window, env,
  }))) return null;
  if (qualification && !(await readPickupScopeWitness({
    store, snapshot, head: raw.head_sha, runId, tick: window,
    witness: () => functionalStage.qualificationWitness(qualification, env, window, store.now()),
  }))) return null;
  if (staged && (!funded || !(await readPredecessor({ plan: staged, store, snapshot })) ||
      !(await readPickupWitness({ store, snapshot, env, plan: staged, tick: window, runId })))) return null;
  // The protected pickup claim authenticates the queued selector before the worker uses it.
  const pickupVariables = staged ? {
    FACTORY_ORDINARY_PILOT_ISSUE: env.FACTORY_ORDINARY_PILOT_ISSUE,
    FACTORY_ORDINARY_PICKUP_ENABLED: env.FACTORY_ORDINARY_PICKUP_ENABLED,
    FACTORY_DEPLOYMENT_HOLD: env.FACTORY_DEPLOYMENT_HOLD,
    FACTORY_LIFECYCLE_MODE: env.FACTORY_LIFECYCLE_MODE,
  } : null;
  const handoff = staged && await verifyHandoff({ plan: staged, store, api, snapshot, head: raw.head_sha,
    pickupVariables }) ? staged : null;
  const proof = Object.freeze({});
  const ordinaryScope = !opening && (handoff?.successor ?? ordinary.ordinaryScope(env));
  pickupSources.set(proof, {
    store,
    api,
    data: {
      window,
      source: trigger === "workflow_run" ? "completion" : funded ? "timer" : trigger,
      ...(funded ? { funded: true } : {}),
      ...(manualPilot ? { manualPilot: true } : {}),
      ...(checking ? { exercise: true } : {}),
      ...(qualification ? { qualification: functionalStage.qualificationSource(qualification) } : {}),
      ...(staged ? { staged, pickupVariables, ...(handoff ? { handoff } : {}) } : {}),
      ...(ordinaryScope
        ? {
            ordinaryScope,
            activityIssue: Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER) || null,
          }
        : {}),
      runId,
      workflowSha: raw.head_sha,
      repositoryId: repoId,
      week: require("./feature-contract.cjs").weekKey(new Date(observed)),
      ...(opening ? { issue: observationScope.issue, scopeDigest: c.hash(observationScope) } : {}),
    },
  });
  return proof;
}

function matchesOwnerIssue(issue, lifecycle, env) {
  return (
    lifecycle.kind === "ticket" &&
    lifecycle.sourceKey === "issue:" + issue?.number &&
    lifecycle.issue === issue?.number &&
    eligibleOwnerIssue(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER)) &&
    criteriaHash(issue) === lifecycle.criteriaHash
  );
}

async function readCurrentIssue(api, issueNumber) {
  try {
    return await api.request("GET", ROOT + "/issues/" + issueNumber);
  } catch (error) {
    if (error?.status !== 404 && error?.status !== 410) throw error;
    return null;
  }
}

async function currentTicketIssueReason(
  api,
  store,
  lifecycle,
  env,
  services,
  observationFetch,
  ordinaryOwner = false,
  pendingManual = false
) {
  if (lifecycle.observationOrigin) {
    const verified = await observationRepair
      .verifySource({
        api,
        lifecycle,
        env,
        services,
        now: () => store.now(),
        fetch: observationFetch,
      })
      .catch(() => false);
    return verified ? null : "SOURCE_EVIDENCE_UNAVAILABLE";
  }
  const issue = await readCurrentIssue(api, lifecycle.issue);
  const incomplete =
    issue?.number !== lifecycle.issue ||
    !["open", "closed"].includes(issue.state) ||
    typeof issue.user?.login !== "string" ||
    (pendingManual && (!Number.isSafeInteger(issue.user.id) || typeof issue.user.type !== "string")) ||
    typeof issue.title !== "string" ||
    (issue.body !== null && typeof issue.body !== "string") ||
    !Number.isFinite(Date.parse(issue.created_at)) ||
    !Array.isArray(issue.labels) ||
    issue.labels.some((label) => typeof label?.name !== "string");
  // Do not mistake a truncated response for a change of owner or a removed
  // label. A missing issue (404/410) still follows the withdrawal path.
  if (pendingManual && issue != null && incomplete) return "SOURCE_EVIDENCE_UNAVAILABLE";
  if (ordinaryOwner && !ordinary.ownerIssue(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER)))
    return "SOURCE_EVIDENCE_CHANGED";
  if (incomplete) return "SOURCE_EVIDENCE_UNAVAILABLE";
  const accepted = await acceptedTicketIssue({
    api,
    store,
    lifecycle,
    issue,
    readyOwner: true,
    activityIssue: Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER),
  });
  return !accepted || (await drillIssueReason(api, issue)) ? "SOURCE_EVIDENCE_CHANGED" : null;
}

async function recoverPendingStage({ store, api, snapshot, env, transport, proof }) {
  const { stageIntent: intent } = snapshot.state;
  const source = readPickupSource(proof, store, api);
  if (!source) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const input = { store, api, grantId: intent.grantId };
  const found = await transport.findPendingAttempt(input);
  if (!found.ok) return found;
  if (found.run.workflowSha !== source.workflowSha || c.json(found.intent) !== c.json(intent))
    return hold("HOLD_STAGE_CHANGED");
  const { lifecycle } = await store.load(intent.lifecycleId, snapshot);
  const canBind = () => observationRepair.trialParentAllows(lifecycle, env, store.now());
  if (!canBind()) return hold("HOLD_OBSERVATION_TRIAL");
  const recovered = await transport.reconcile({ ...input, runId: found.run.runId, canBind });
  return recovered.ok ? { ...recovered, dispatched: false } : recovered;
}

async function sendUnarmed({
  store,
  api,
  snapshot,
  env,
  services,
  transport,
  now,
  observationFetch,
  proof,
}) {
  const { stageIntent: intent } = snapshot.state;
  if (intent.dispatch) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const { lifecycle } = await store.load(intent.lifecycleId, snapshot);
  const source = readPickupSource(proof, store, api);
  const { successorSelection, handoffTriageRunway } = require("./ordinary-handoff.cjs");
  const handoff = source?.handoff;
  const authorizedSuccessor = handoff && successorSelection({
    plan: handoff, state: snapshot.state, lifecycle, now: now(),
  });
  if (source?.staged?.successor === lifecycle.issue && lifecycle.phase === "triage") {
    if (!authorizedSuccessor) return hold("HOLD_SCOPED_SUPERVISION");
    if (!handoffTriageRunway(handoff, lifecycle, now(), Date.parse(services.validUntil)))
      return hold("HOLD_SUPERVISION_WINDOW");
  }
  const scope = authorizedSuccessor ? handoff.successor : ordinary.ordinaryScope(env);
  if (
    env.FACTORY_ORDINARY_PILOT_ISSUE &&
    (!ordinary.isAdmitted(snapshot, lifecycle.issue) ||
      !ordinary.scopeAllows(scope, lifecycle.issue))
  )
    return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
  const grant = lifecycle.runnerBudget?.grants[intent.grantId];
  if (!grant || grant.status !== "reserved" || grant.run !== null)
    return hold("HOLD_STAGE_CHANGED");
  if (!observationRepair.trialParentAllows(lifecycle, env, store.now()))
    return lifecycle.observationTrial
      ? reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" })
      : hold("HOLD_OBSERVATION_TRIAL");
  if (lifecycle.kind === "plan") {
    if (
      env.FACTORY_FEATURE_MODE !== "live" ||
      (await require("./feature-priority.cjs").productionIncident(api))
    )
      return reconcileUnsentStage({ store, snapshot, reason: "WEEKLY_PLAN_DEFERRED" });
    const { currentPlanWeek, weeklyMainMatches } = require("./feature-contract.cjs");
    if (!currentPlanWeek(lifecycle.sourceKey, now()))
      return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_CHANGED" });
    if (grant.identity.workflowSha !== env.GITHUB_WORKFLOW_SHA) {
      if ((await weeklyMainMatches(api, env.GITHUB_WORKFLOW_SHA)) !== true)
        return hold("HOLD_WEEKLY_PLAN_HEAD");
      return reconcileUnsentStage({ store, snapshot, reason: "WORKFLOW_REVISION_CHANGED" });
    }
    return transport.dispatch({ store, api, grantId: intent.grantId, env, services });
  }
  const f = require("./functional-stage.cjs");
  if (f.isFunctionalLifecycle(lifecycle)) {
    const matches = await require("./feature-contract.cjs").weeklyMainMatches(api, lifecycle.head);
    const sameCadence =
      f.lifecycleFunctionalSource(lifecycle, now())?.sourceKey === lifecycle.sourceKey;
    if (matches === false || !sameCadence)
      return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_CHANGED" });
    if (
      matches !== true ||
      env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
      (await productionIncident(api))
    )
      return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
    return transport.dispatch({ store, api, grantId: intent.grantId, env, services });
  }
  if (lifecycle.dependencyOrigin) {
    const { enabled } = require("./dependency-stage.cjs");
    if (
      !enabled(env) ||
      lifecycle.phase !== "review" ||
      env.FACTORY_GITHUB_APP_SLUG !== lifecycle.dependencyOrigin.appSlug
    )
      return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
    if (grant.identity.workflowSha !== env.GITHUB_WORKFLOW_SHA)
      return reconcileUnsentStage({ store, snapshot, reason: "WORKFLOW_REVISION_CHANGED" });
    return transport.dispatch({ store, api, grantId: intent.grantId, env, services });
  }
  if (lifecycle.kind !== "ticket" || lifecycle.sourceKey !== "issue:" + lifecycle.issue)
    return hold("HOLD_TRIAGE_SOURCE_AUTHORITY");
  if (grant.identity.workflowSha !== env.GITHUB_WORKFLOW_SHA) {
    const main = await api.request("GET", ROOT + "/branches/main");
    if (main?.protected !== true || main.commit?.sha !== env.GITHUB_WORKFLOW_SHA)
      return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
    return reconcileUnsentStage({ store, snapshot, reason: "WORKFLOW_REVISION_CHANGED" });
  }
  if (lifecycle.nextEligibleAt !== null && Date.parse(lifecycle.nextEligibleAt) > now())
    return hold("HOLD_STAGE_NOT_DUE");
  if (
    lifecycle.featureOrigin &&
    (env.FACTORY_FEATURE_MODE !== "live" || (await productionIncident(api)))
  )
    return reconcileUnsentStage({ store, snapshot, reason: "WEEKLY_FEATURE_DEFERRED" });
  if (
    lifecycle.functionalOrigin &&
    (env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" || (await productionIncident(api)))
  )
    return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
  const managed = ordinary.isAdmitted(snapshot, lifecycle.issue);
  const ordinaryPilot =
    env.FACTORY_ORDINARY_PILOT_ISSUE &&
    !lifecycle.featureOrigin &&
    !lifecycle.functionalOrigin &&
    !lifecycle.observationOrigin &&
    !lifecycle.dependencyOrigin;
  if (
    (managed || ordinaryPilot) &&
    !ordinary.scopeAllows(scope, lifecycle.issue)
  )
    return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
  const pendingManual = source?.manualPilot === true && manualPilotRebased(snapshot.state, lifecycle);
  const reason = await currentTicketIssueReason(
    api,
    store,
    lifecycle,
    env,
    services,
    observationFetch,
    managed,
    pendingManual
  );
  if (pendingManual && reason === "SOURCE_EVIDENCE_UNAVAILABLE") return hold("HOLD_MANUAL_V3_PILOT");
  if (reason) return reconcileUnsentStage({ store, snapshot, reason });
  return transport.dispatch({
    store,
    api,
    grantId: intent.grantId,
    env,
    services,
    observationFetch,
    pickupProof: proof,
  });
}

async function pickupWeekly({ store, api, env, services, proof, transport, now, expectedRef }) {
  if (await require("./feature-priority.cjs").productionIncident(api))
    return hold("PRODUCTION_INCIDENT_ACTIVE");
  const proposed = await require("./feature-run.cjs").prepareWeeklyPlan({
    store,
    api,
    env,
    services,
    proof,
    expectedRef,
  });
  if (!proposed.ok) return proposed;
  const snapshot = await store.read();
  if (snapshot.ref !== proposed.ref) return hold("WEEKLY_PRIORITY_CHANGED");
  const { lifecycle } = await store.load(proposed.rootId, snapshot);
  const grantId = "pickup:" + c.hash({ id: lifecycle.id, phase: "plan", ref: snapshot.ref });
  const identity = {
    workflowPath: STAGE_WORKFLOW,
    workflowSha: env.GITHUB_WORKFLOW_SHA,
    head: lifecycle.head,
    requestKey: grantId,
  };
  if (identity.workflowSha !== identity.head) return hold("HOLD_WEEKLY_PLAN_HEAD");
  const preview = r.reserveStage({ lifecycle, phase: "plan", grantId, identity });
  if (!preview.decision.ok) return preview.decision;
  const preflight = await transport.preflight({
    api,
    lifecycle,
    grant: preview.grant,
    env,
    services,
    store, snapshot,
    state: snapshot.state,
  });
  if (!preflight.ok) return preflight;
  if (await require("./feature-priority.cjs").productionIncident(api))
    return hold("PRODUCTION_INCIDENT_ACTIVE");
  assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
  const claim = await claimStage({
    store,
    api,
    selection: proposed.selection,
    expectedRef: snapshot.ref,
    grantId,
    identity,
    now: now(),
  });
  if (!claim.ok) return claim;
  const pending = await store.read();
  if (pending.state.stopped || !matchesPendingStage(pending, claim.stageIntent, claim.lifecycleDigest))
    return hold("HOLD_STAGE_CHANGED");
  const sent = await sendUnarmed({ store, api, snapshot: pending, env, services, transport, now });
  return sent.reason === "STAGE_UNSENT_RECONCILED" ? hold(sent.reason) : sent;
}

async function pickupScopedTicket({
  store,
  api,
  env,
  services,
  proof,
  snapshot,
  candidates,
  claim,
  candidateSource,
  functional = false,
  observation = false,
  observationFetch,
  observationTrial,
}) {
  if (await productionIncident(api)) return hold("PRODUCTION_INCIDENT_ACTIVE");
  if (
    Object.values(snapshot.state.nativeMerges ?? {}).some(
      (entry) => entry.resolution === null && entry.releaseSha === null
    )
  )
    return hold("WORKER_BUSY");
  const activity = Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER);
  const candidate = observation
    ? (issue, activityIssue) => issue?.number !== activityIssue
    : functional
      ? functionalFinding.readyCandidate
      : weeklyFeatureCandidate;
  const readOrigin = observation
    ? ({ api, issue }) => observationRepair.readOrigin(api, issue)
    : functional
      ? functionalFinding.readFunctionalOrigin
      : readWeeklyFeature;
  const originField = observation
    ? "observationOrigin"
    : functional
      ? "functionalOrigin"
      : "featureOrigin";
  const admissionId = observation
    ? observationRepair.admissionId
    : functional
      ? functionalFinding.admissionId
      : weeklyAdmissionId;
  const rootExists = (issue) => Boolean(snapshot.state.sources["issue:" + issue.number]);
  candidates.sort((left, right) => Number(rootExists(right)) - Number(rootExists(left)));
  for (const listed of candidates) {
    const issue = await readCurrentIssue(api, listed.number);
    if (issue?.number !== listed.number || !candidate(issue, activity)) continue;
    const origin = await readOrigin({ api, store, issue });
    if (!origin || (await drillIssueReason(api, issue))) continue;

    const sourceKey = "issue:" + issue.number;
    const existing = snapshot.state.sources[sourceKey];
    const mutationId = admissionId(origin);
    if (existing) {
      const { lifecycle } = await store.load(existing, snapshot);
      if (
        !lifecycle[originField] ||
        c.json(lifecycle[originField]) !== c.json(origin) ||
        lifecycle.observationTrial !== observationTrial ||
        lifecycle.criteriaHash !== criteriaHash(issue) ||
        snapshot.state.mutations[mutationId]?.lifecycleId !== lifecycle.id
      )
        continue;
      const sent = await claim(lifecycle, snapshot);
      if (sent) return sent;
      continue;
    }
    if (snapshot.state.mutations[mutationId]) continue;
    if (
      functional &&
      !(await functionalFinding.currentFinding(
        store,
        env.GITHUB_WORKFLOW_SHA,
        (key) => key === origin.key
      ))
    )
      continue;
    const scope = observationTrial ? r.OBSERVATION_TRIAL_SCOPE : undefined;
    const profile = (store.selectRunnerProfile || r.selectProfile)("ticket", scope);
    if (!profile?.ok || profile.profile?.scope !== scope) return hold("HOLD_POLICY_NOT_SELECTED");
    if (!profile.profile.jobs.triage) return hold("HOLD_STAGE_BOUNDS");
    const source = candidateSource ?? readPickupSource(proof, store, api);
    if (!source || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
      return hold("HOLD_STAGE_PICKUP_PROVENANCE");
    const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(
      api,
      source.workflowSha
    );
    if (!tested.ok) return tested;
    const lifecycle = {
      ...r.initializeRunnerBudget(
        {
          id: "lc-" + c.hash(sourceKey),
          kind: "ticket",
          sourceKey,
          issue: issue.number,
          criteriaHash: criteriaHash(issue),
          phase: "triage",
          status: "queued",
          head: source.workflowSha,
          policyId: "unselected",
          approved: c.zero(),
          consumed: c.zero(),
          reserved: c.zero(),
          reviewReserve: c.zero(),
          nextEligibleAt: null,
          reason: null,
          amendments: [],
          legacy: null,
        },
        profile.profile,
        observationTrial ? { policy: observationTrial, origin } : undefined
      ),
      [originField]: origin,
    };
    // Preflight can hold without creating an unfunded or undeliverable issue root.
    const admit = () =>
      claim(lifecycle, snapshot, async () => {
        assertObservationStageCost({ env, services, lifecycle, now: store.now() });
        const admitted = await store.admit({
          expectedRef: snapshot.ref,
          mutationId,
          lifecycle,
          ...(observation
            ? { observationRepair: { proof, api, env, services, fetch: observationFetch } }
            : functional
              ? { functionalRepair: { proof, api, env, services } }
              : { featurePickup: { proof, api } }),
        });
        const fresh = await store.read();
        return fresh.ref === admitted.ref ? fresh : null;
      });
    if (!observation) return admit();
    let result;
    try {
      result = await admit();
    } catch (error) {
      if (error?.code !== "HOLD_OBSERVATION_REPAIR" || (await store.read()).ref !== snapshot.ref)
        throw error;
      continue;
    }
    if (result?.reason === "HOLD_OBSERVATION_REPAIR" && (await store.read()).ref === snapshot.ref)
      continue;
    return result;
  }
  return null;
}

async function pickup({
  proof,
  store,
  api,
  env,
  services,
  trigger,
  observationFetch,
  now = Date.now,
  transport = createStageTransport({ now }),
}) {
  const pickupSource = readPickupSource(proof, store, api);
  const manualPilot = trigger === "funded" && pickupSource?.manualPilot === true && manualPilotMode(env);
  if (
    env?.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
    env.FACTORY_ENABLED !== "true" ||
    (env.FACTORY_AUTOMATION_ENABLED !== "true" && !manualPilot)
  )
    return hold("HOLD_STAGE_MODE");
  if (!pickupContext(env, trigger)) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const trial = readObservationTrialPolicy(env);
  if (trial === null) return hold("HOLD_OBSERVATION_TRIAL");
  const pinnedPilot = Boolean(env.FACTORY_ORDINARY_PILOT_ISSUE);
  const qualification = functionalStage.readQualification(env);
  if (qualification === null || (qualification && (!pickupSource?.funded || !pickupSource.qualification)))
    return hold("HOLD_FUNCTIONAL_SOURCE");
  const handoff = pickupSource?.handoff;
  const pilotIssue = pinnedPilot ? handoff?.successor ?? ordinary.ordinaryScope(env) : null;
  const exercise = profiles.forEnv(env);
  const checking = exercise.pinned(env);
  if (checking && (!pickupSource?.exercise || !pickupSource.funded || (!exercise.controls(env) && !exercise.mergeMode(env))))
    return hold("HOLD_QUALIFICATION_SCOPE");
  if (
    pinnedPilot &&
    (!Number.isSafeInteger(pilotIssue) ||
      trial ||
      ![undefined, "", "false"].includes(env.FACTORY_ORDINARY_PICKUP_ENABLED))
  )
    return hold("HOLD_ORDINARY_ADMISSION");
  try {
    assertPickupCost({ env, services, now: now() });
    let snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (Object.keys(snapshot.state.activeTickets).length) return hold("WORKER_BUSY");
    const eventSource = trigger === "issues" ? pickupSources.get(proof)?.data : null;
    if (trigger === "issues" && !eventSource?.issue) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
    if (snapshot.state.stageIntent) {
      if (eventSource) return hold("WORKER_BUSY");
      if (checking) {
        const { lifecycleId, grantId } = snapshot.state.stageIntent;
        if (lifecycleId !== exercise.lifecycleId || !await stagedPickupCurrent({ proof, store, api, env, snapshot }) ||
            !exercise.claimInMode(env, (await store.load(lifecycleId, snapshot)).lifecycle, grantId))
          return hold("HOLD_QUALIFICATION_SCOPE");
      }
      if (manualPilot) {
        const { lifecycle } = await store.load(snapshot.state.stageIntent.lifecycleId, snapshot);
        if (!manualPilotRebased(snapshot.state, lifecycle) || !["code", "review"].includes(lifecycle.phase) ||
            (!snapshot.state.stageIntent.dispatch && !(await stagedPickupCurrent({ proof, store, api, env, snapshot }))))
          return hold("HOLD_MANUAL_V3_PILOT");
      }
      if (qualification && (!await stagedPickupCurrent({ proof, store, api, env, snapshot }) ||
          !await functionalStage.recoverableQualification({
            store, view: snapshot, qualification, head: pickupSource.workflowSha, now: now(),
            costDeadline: Date.parse(services.validUntil),
          })))
        return hold("WORKER_BUSY");
      const resume = snapshot.state.stageIntent.dispatch ? recoverPendingStage : sendUnarmed;
      const pending = await resume({
        store,
        api,
        snapshot,
        env,
        services,
        transport,
        now,
        observationFetch,
        proof,
      });
      if (!pending.ok || pending.reason !== "STAGE_UNSENT_RECONCILED") return pending;
      snapshot = await store.read();
      if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
      if (snapshot.state.stageIntent || Object.keys(snapshot.state.activeTickets).length)
        return hold("WORKER_BUSY");
    }

    let unavailableWorker = false;
    let providerPause = null;
    const claim = async (lifecycle, view, admit) => {
      if ((!checking && profiles.reservedId(lifecycle.id)) ||
          (!manualPilot && manualPilotRebased(view.state, lifecycle))) return null;
      if (checking && !exercise.claimInMode(env, lifecycle)) return hold("HOLD_QUALIFICATION_SCOPE");
      if (handoff && (lifecycle.issue !== handoff.successor || lifecycle.phase !== "triage" ||
          lifecycle.criteriaHash !== handoff.successorCriteriaHash || now() >= Date.parse(handoff.expiresAt)))
        return hold("HOLD_ORDINARY_ADMISSION");
      if (!(await stagedPickupCurrent({ proof, store, api, env, snapshot: view })))
        return hold("HOLD_SCOPE_WITNESS");
      if (!observationRepair.trialParentAllows(lifecycle, env, store.now()))
        return hold("HOLD_OBSERVATION_TRIAL");
      if (
        eventSource &&
        lifecycle.issue === eventSource.issue &&
        !readPickupSource(proof, store, api, lifecycle)
      )
        return hold("HOLD_OBSERVATION_REPAIR");
      const tick = now();
      const selection = selectNextStage({
        state: view.state,
        now: new Date(tick).toISOString(),
        queue: [lifecycle],
      });
      if (!selection.ok) {
        if (["QUOTA_RESET_UNKNOWN", "PROVIDER_QUOTA_EXHAUSTED"].includes(selection.reason))
          providerPause ||= selection.reason;
        return admit ? selection : null;
      }
      if (manualPilot && (!manualPilotRebased(view.state, lifecycle) ||
          !manualPilotPhaseAvailable(lifecycle, selection.phase)))
        return hold("HOLD_MANUAL_V3_PILOT");
      if (
        selection.phase === "merge" &&
        !lifecycle.dependencyOrigin &&
        !lifecycle.observationTrial &&
        lifecycle.runnerBudget?.profile.jobs["review-check"] &&
        !(await require("./review-check-refresh.cjs").meteredGatePassed({ store, api, lifecycle }))
      )
        return admit ? hold("HOLD_NATIVE_REVIEW_REFRESH") : null;
      const retry = require("./stopped-review-retry.cjs");
      const retryGrantId = retry.retryPickupGrant(view.state, lifecycle, env.GITHUB_WORKFLOW_SHA);
      if (lifecycle.reason === retry.queuedReason && !retryGrantId)
        return hold("HOLD_STOPPED_REVIEW_RETRY");
      const { heldCodeQueuedReason } = require("./pilot-runtime-scope.cjs");
      const codeGrantId = lifecycle.reason === heldCodeQueuedReason
        ? require("./pilot-stage.cjs").heldCodePickupGrant(view.state, lifecycle, env.GITHUB_WORKFLOW_SHA, now())
        : null;
      if (lifecycle.reason === heldCodeQueuedReason && !codeGrantId)
        return hold("HOLD_PILOT_CODE_REBASE");
      const grantId =
        retryGrantId ||
        codeGrantId ||
        "pickup:" +
          c.hash({
            id: lifecycle.id,
            phase: selection.phase,
            ref: view.ref,
          });
      const identity = {
        workflowPath: STAGE_WORKFLOW,
        workflowSha: env.GITHUB_WORKFLOW_SHA,
        head: selection.head,
        requestKey: grantId,
      };
      const preview = r.reserveStage({ lifecycle, phase: selection.phase, grantId, identity });
      if (!preview.decision.ok) return admit ? preview.decision : null;
      const preflight = await transport.preflight({
        api,
        lifecycle,
        grant: preview.grant,
        env,
        services,
        store, snapshot: view,
        state: view.state,
      });
      if (preflight.reason === "HOLD_STAGE_WORKFLOW_AUTHORITY") {
        unavailableWorker = true;
        return admit ? preflight : null;
      }
      if (!preflight.ok) return preflight;
      if (
        lifecycle.kind === "ticket" &&
        !lifecycle.dependencyOrigin &&
        (await currentTicketIssueReason(api, store, lifecycle, env, services, observationFetch))
      )
        return admit
          ? hold(
              lifecycle.observationOrigin
                ? "HOLD_OBSERVATION_REPAIR"
                : lifecycle.functionalOrigin
                  ? "HOLD_FUNCTIONAL_SOURCE"
                  : "HOLD_FEATURE_ADMISSION"
            )
          : null;
      if (eventSource) {
        // A verified issue can only wake its own model-free triage. A preceding
        // eligible repair retains priority and is left for an ordinary pickup.
        if (lifecycle.issue !== eventSource.issue) return hold("HIGHER_PRIORITY_REPAIR");
        if (selection.phase !== "triage") return hold("HOLD_OBSERVATION_REPAIR");
      }
      assertObservationStageCost({ env, services, lifecycle, now: now() });
      if (admit) {
        view = await admit();
        if (!view) return hold("HOLD_STAGE_CHANGED");
      }
      const claimed = await claimStage({
        store,
        api,
        selection,
        expectedRef: view.ref,
        grantId,
        identity,
        env,
        services,
        observationFetch,
        pickupProof: proof,
        now: now(),
      });
      if (!claimed.ok) return claimed;
      if (
        ordinary.isAdmitted(view, lifecycle.issue) ||
        lifecycle.featureOrigin ||
        lifecycle.functionalOrigin ||
        lifecycle.observationOrigin ||
        lifecycle.dependencyOrigin ||
        require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle)
      ) {
        const pending = await store.read();
        if (pending.state.stopped || !matchesPendingStage(pending, claimed.stageIntent, claimed.lifecycleDigest))
          return hold("HOLD_STAGE_CHANGED");
        const sent = await sendUnarmed({
          store,
          api,
          snapshot: pending,
          env,
          services,
          transport,
          now,
          observationFetch,
          proof,
        });
        return sent.reason === "STAGE_UNSENT_RECONCILED" ? hold(sent.reason) : sent;
      }
      return transport.dispatch({ store, api, grantId, env, services });
    };

    if (pinnedPilot && eventSource) return hold("HOLD_ORDINARY_ADMISSION");

    if (manualPilot) {
      const issue = await readCurrentIssue(api, MANUAL_PILOT_ISSUE);
      const id = snapshot.state.sources["issue:" + MANUAL_PILOT_ISSUE];
      if (!id || !ordinary.isAdmitted(snapshot, MANUAL_PILOT_ISSUE)) return hold("HOLD_MANUAL_V3_PILOT");
      const { lifecycle } = await store.load(id, snapshot);
      if (!manualPilotLifecycle(lifecycle) || !matchesOwnerIssue(issue, lifecycle, env))
        return hold("HOLD_MANUAL_V3_PILOT");
      return await claim(lifecycle, snapshot) ?? hold(providerPause || "HOLD_MANUAL_V3_PILOT");
    }

    if (qualification) {
      const discovery = await functionalStage.prepareFunctionalDiscovery({
        store, api, env, services, proof, expectedRef: snapshot.ref,
      });
      if (!discovery.ok) return discovery;
      return await claim(discovery.lifecycle, discovery.snapshot, discovery.admit) ?? hold("NO_ELIGIBLE_STAGE");
    }

    if (trial) {
      if (
        !observationTrialWindowOpen(trial, store.now()) ||
        !observationRepair.enabled(env) ||
        trial.controllerSha !== env.GITHUB_WORKFLOW_SHA
      )
        return hold("HOLD_OBSERVATION_TRIAL");
      const candidates = await observationRepair.verifiedCandidates(api, env, trial);
      if (!candidates.length) return hold("HOLD_OBSERVATION_TRIAL");
      return (
        (await pickupScopedTicket({
          store,
          api,
          env,
          services,
          proof,
          snapshot,
          candidates,
          candidateSource: eventSource,
          claim,
          observation: true,
          observationFetch,
          observationTrial: serializeObservationTrialPolicy(trial),
        })) ?? hold("HOLD_OBSERVATION_TRIAL")
      );
    }

    const turn = !pinnedPilot && !checking && ordinary.ordinaryScope(env) === "all"
      ? await ordinary.ordinaryTurn({ reader: api, store, view: snapshot, env, now })
      : null;
    if (turn?.hold) return hold(turn.hold);
    if (turn?.current) {
      const sent = await claim(turn.current, snapshot);
      return sent ?? hold(providerPause || (unavailableWorker ? "HOLD_STAGE_WORKFLOW_AUTHORITY" : "NO_ELIGIBLE_STAGE"));
    }
    if (turn?.recovery) {
      if (eventSource || trigger !== "funded") return hold("HIGHER_PRIORITY_REPAIR");
      return await require("./ordinary-recovery.cjs").recover({
        proof, store, api, env, snapshot, ticket: turn.recovery, services,
      });
    }

    const seen = new Set();
    const featureCandidates = [];
    const functionalCandidates = [];
    const activity = Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER);
    for (let page = 1; ; page++) {
      const rows = turn ? turn.pages[page - 1] : await readReadyIssues(api, page);
      for (const issue of rows) {
        if (!Number.isSafeInteger(issue?.number) || issue.number < 1 || seen.has(issue.number))
          return hold("HOLD_QUEUE_EVIDENCE");
        seen.add(issue.number);
      }
      const order = (left, right) =>
        Date.parse(left.created_at) - Date.parse(right.created_at) || left.number - right.number;
      const eligible = rows.filter((issue) => eligibleOwnerIssue(issue, activity)).sort(order);
      for (const issue of eligible) {
        if (pinnedPilot && issue.number !== pilotIssue) continue;
        if (!checking && profiles.reservedIssue(issue.number)) continue;
        const id = snapshot.state.sources["issue:" + issue.number];
        if (!id) {
          if (pickupSource?.staged && !handoff) continue;
          const sent = await ordinary.pickupOrdinary({ store, api, proof, snapshot, issue, claim });
          if (sent) return sent;
          continue;
        }
        if (turn?.yielded.has(id)) continue;
        const scoped = ordinary.isAdmitted(snapshot, issue.number);
        if (pinnedPilot && !scoped) continue;
        if (scoped && !ordinary.scopeAllows(pilotIssue ?? ordinary.ordinaryScope(env), issue.number)) continue;
        const { lifecycle } = await store.load(id, snapshot);
        if (!matchesOwnerIssue(issue, lifecycle, env)) continue;
        const sent = await claim(lifecycle, snapshot);
        if (sent) return sent;
      }
      if (pinnedPilot) {
        if (rows.length < 100) return hold(providerPause || "HOLD_ORDINARY_ADMISSION");
        continue;
      }
      if (env.FACTORY_FEATURE_MODE === "live")
        featureCandidates.push(
          ...rows.filter((issue) => weeklyFeatureCandidate(issue, activity)).sort(order)
        );
      if (env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED === "true")
        functionalCandidates.push(
          ...rows.filter((issue) => functionalFinding.readyCandidate(issue, activity)).sort(order)
        );
      if (rows.length < 100) {
        const repair = functionalCandidates.length
          ? await pickupScopedTicket({
              store,
              api,
              env,
              services,
              proof,
              snapshot,
              candidates: functionalCandidates,
              candidateSource: eventSource,
              claim,
              functional: true,
            })
          : null;
        if (
          repair &&
          ![
            "HOLD_POLICY_NOT_SELECTED",
            "HOLD_STAGE_BOUNDS",
            "HOLD_STAGE_WORKFLOW_AUTHORITY",
            "RUN_RESOURCES_EXHAUSTED",
            "NO_ELIGIBLE_STAGE",
          ].includes(repair.reason)
        )
          return repair;
        let postponed;
        if (observationRepair.enabled(env)) {
          let repair;
          try {
            const observed = await observationRepair.verifiedCandidates(api, env);
            if (observed.length)
              repair = await pickupScopedTicket({
                store,
                api,
                env,
                services,
                proof,
                snapshot,
                candidates: observed,
                candidateSource: eventSource,
                claim,
                observation: true,
                observationFetch,
              });
          } catch (error) {
            if (
              [
                "PAID_PATH_FORBIDDEN",
                "HOLD_COST_CONFIGURATION",
                "PRODUCTION_INCIDENT_ACTIVE",
                "FACTORY_STOPPED",
                "REF_CONFLICT",
                "WORKER_BUSY",
              ].includes(error?.code) ||
              (await store.read()).ref !== snapshot.ref
            )
              throw error;
            repair = hold("HOLD_OBSERVATION_REPAIR");
          }
          if (repair) {
            if (
              ![
                "HOLD_POLICY_NOT_SELECTED",
                "HOLD_STAGE_BOUNDS",
                "HOLD_STAGE_WORKFLOW_AUTHORITY",
                "RUN_RESOURCES_EXHAUSTED",
                "NO_ELIGIBLE_STAGE",
                "HOLD_OBSERVATION_REPAIR",
              ].includes(repair.reason)
            )
              return repair;
            if ((await store.read()).ref !== snapshot.ref) return hold("HOLD_STAGE_CHANGED");
            postponed = repair;
          }
        }
        if (eventSource) return postponed ?? hold("HOLD_OBSERVATION_REPAIR");
        if (env.FACTORY_FEATURE_MODE === "live") {
          const feature = featureCandidates.length
            ? await pickupScopedTicket({
                store,
                api,
                env,
                services,
                proof,
                snapshot,
                candidates: featureCandidates,
                claim,
              })
            : null;
          if (
            feature &&
            ![
              "HOLD_POLICY_NOT_SELECTED",
              "HOLD_STAGE_BOUNDS",
              "HOLD_STAGE_WORKFLOW_AUTHORITY",
              "RUN_RESOURCES_EXHAUSTED",
              "NO_ELIGIBLE_STAGE",
            ].includes(feature.reason)
          )
            return feature;
          const weekly = await pickupWeekly({
            store,
            api,
            env,
            services,
            proof,
            transport,
            now,
            expectedRef: snapshot.ref,
          });
          postponed = feature && weekly.reason === "PLAN_ALREADY_COMPLETED" ? feature : weekly;
          if (
            (env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" &&
              env.FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED !== "true") ||
            ![
              "PLAN_ALREADY_COMPLETED",
              "NO_ELIGIBLE_STAGE",
              "HOLD_POLICY_NOT_SELECTED",
              "HOLD_STAGE_WORKFLOW_AUTHORITY",
              "HOLD_STAGE_BOUNDS",
              "RUN_RESOURCES_EXHAUSTED",
              "QUOTA_RESET_UNKNOWN",
              "PROVIDER_QUOTA_EXHAUSTED",
              "NO_PROGRESS",
            ].includes(postponed.reason)
          )
            return postponed;
        }
        if (env.FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED === "true") {
          const pendingReviews = [];
          for (const [sourceKey, id] of Object.entries(snapshot.state.sources)) {
            if (!sourceKey.startsWith("dependency-alert:")) continue;
            const { lifecycle } = await store.load(id, snapshot);
            if (
              lifecycle.sourceKey !== sourceKey ||
              lifecycle.phase !== "review" ||
              !lifecycle.dependencyOrigin ||
              lifecycle.dependencyOrigin.appSlug !== env.FACTORY_GITHUB_APP_SLUG
            )
              continue;
            if (lifecycle.pendingDependencyReview) {
              pendingReviews.push(lifecycle.id);
              continue;
            }
            if (lifecycle.dependencyOrigin.base !== env.GITHUB_WORKFLOW_SHA) continue;
            const review = await claim(lifecycle, snapshot);
            if (review) {
              if (review.ok || (await store.read()).ref !== snapshot.ref) return review;
              postponed = review;
            }
          }
          if (pendingReviews.length && transport.recoverDependencyReview) {
            // Share the regular pickup cadence across pending logs without making
            // delayed evidence block eligible foreground work.
            const window = Math.floor(pickupWindowStart(now()) / PICKUP_WINDOW_MS);
            const lifecycleId = pendingReviews[window % pendingReviews.length];
            const recovered = await transport.recoverDependencyReview({ store, api, lifecycleId });
            if (recovered.ok)
              return {
                ok: true,
                lifecycleId,
                dispatched: false,
                reason: recovered.reason || "DEPENDENCY_REVIEW_RECEIPT_RECOVERED",
              };
            if ((await store.read()).ref !== snapshot.ref) return hold("HOLD_STAGE_CHANGED");
          }
          const dependency = await store.admitDependencyCI({
            expectedRef: snapshot.ref,
            proof,
            api,
            env,
            services,
          });
          if (dependency.ok) return { ...dependency, dispatched: false };
          if (dependency.reason !== "NO_DEPENDENCY_CANDIDATE") postponed = dependency;
        }
        if (env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED === "true") {
          const discovery = await require("./functional-stage.cjs").prepareFunctionalDiscovery({
            store,
            api,
            env,
            services,
            proof,
            expectedRef: snapshot.ref,
          });
          if (!discovery.ok) return discovery;
          const result = await claim(discovery.lifecycle, discovery.snapshot, discovery.admit);
          if (result) return result;
          return (
            postponed ??
            hold(unavailableWorker ? "HOLD_STAGE_WORKFLOW_AUTHORITY" : "NO_ELIGIBLE_STAGE")
          );
        }
        if (postponed) return postponed;
        return hold(
          providerPause ||
            (unavailableWorker ? "HOLD_STAGE_WORKFLOW_AUTHORITY" : "NO_ELIGIBLE_STAGE")
        );
      }
    }
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    if (
      [
        "HOLD_COST_CONFIGURATION",
        "PAID_PATH_FORBIDDEN",
        "HOLD_FEATURE_ADMISSION",
        "HOLD_FUNCTIONAL_SOURCE",
        "HOLD_ORDINARY_ADMISSION",
        "CURRENT_MAIN_CI_REQUIRED",
        "HOLD_OBSERVATION_REPAIR",
        "HOLD_DEPENDENCY_SOURCE",
        "HOLD_CI_PROVENANCE",
        "HOLD_STAGE_MODE",
        "WORKER_BUSY",
        "HOLD_FEATURE_SCOPE_EXISTS",
        "HOLD_WEEKLY_PLAN_HEAD",
        "PRODUCTION_INCIDENT_ACTIVE",
        "FACTORY_STOPPED",
        "HOLD_POLICY_NOT_SELECTED",
      ].includes(error?.code)
    )
      return hold(error.code);
    return hold("HOLD_QUEUE_EVIDENCE");
  }
}

async function settleTrialOwner({ store, api, publicationApi, transport }, trial) {
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return;
    const [owner] = Object.values(snapshot.state.activeTickets);
    if (owner?.dispatch?.repositoryId !== trial.repositoryId) return;
    const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
    if (
      lifecycle.observationTrial !== serializeObservationTrialPolicy(trial) ||
      lifecycle.phase !== "triage" ||
      lifecycle.head !== trial.controllerSha ||
      !trial.fingerprints.includes(lifecycle.observationOrigin?.key)
    )
      return;
    // The durable owner nominates the run. The completion path still verifies
    // the immutable workflow, exact attempt, job roster and terminal witness.
    const result = await require("./stage-completion.cjs").completeOwnedStage({
      store,
      api: publicationApi ?? api,
      owner,
      transport,
    });
    return { ok: result.ok, ...(result.reason ? { reason: result.reason } : {}) };
  } catch {
    return hold("HOLD_STAGE_EVIDENCE_UNAVAILABLE");
  }
}

function pickupCompletionAllowed(snapshot, { staged, qualification }) {
  const entry = snapshot?.state.meteredCompletion;
  if (!entry || (!staged && !qualification)) return true;
  if (qualification) {
    const key = functionalStage.qualificationSource(qualification).sourceKey;
    return snapshot.state.sources[key] === entry.lifecycleId;
  }
  return require("./ordinary-handoff.cjs").scopedLifecycles(snapshot, staged).has(entry.lifecycleId);
}

async function supervisePickup(input) {
  const { store, env, services, trigger } = input;
  const manualRequested = trigger === "funded" && manualPilotMode(env);
  const exercise = profiles.forEnv(env);
  const checking = exercise.pinned(env);
  if (checking && (trigger !== "funded" || (!exercise.controls(env) && !exercise.mergeMode(env)) || env.FACTORY_METERED_COMPLETION !== "reserved"))
    return hold("HOLD_QUALIFICATION_SCOPE");
  const ordinaryPick = env?.FACTORY_ENABLED === "true" && env.FACTORY_AUTOMATION_ENABLED === "true";
  const metered =
    env?.FACTORY_METERED_COMPLETION === "reserved" &&
    ["schedule", "timer", "funded"].includes(trigger);
  if (env?.FACTORY_LIFECYCLE_MODE !== "runner-time" || (!ordinaryPick && !metered))
    return hold("HOLD_STAGE_MODE");
  if (manualRequested && !metered) return hold("HOLD_MANUAL_V3_PILOT");
  if (!pickupContext(env, trigger)) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  if (env.FACTORY_ORDINARY_PILOT_ISSUE && ordinary.ordinaryScope(env) === null) return hold("HOLD_ORDINARY_ADMISSION");
  const trial = readObservationTrialPolicy(env);
  if (trial === null) return hold("HOLD_OBSERVATION_TRIAL");
  const scopedTrial = metered && trial && trigger === "funded" &&
    Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT");
  const completion = metered ? require("./metered-completion.cjs") : null;
  const completionReadApi = input.publicationApi ?? input.api;

  let admitted, proof;
  try {
    assertPickupCost({ env, services, now: store.now() });
    proof = await verifyPickupSource(input);
    if (!proof) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
    if (scopedTrial) {
      try {
        assertPickupCost({ env, services, now: store.now() });
      } catch (error) {
        if (error?.code !== "HOLD_COST_CONFIGURATION") throw error;
        const completionAccounting = await completion.reconcileTrialCompletion({
          store, api: completionReadApi, trial, transport: input.transport,
        });
        return { ...hold(error.code), completionAccounting };
      }
    }
    admitted = await store.beginPickupWindow(proof);
  } catch (error) {
    if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
      return hold(error.code);
    return hold("HOLD_SUPERVISION_EVIDENCE");
  }
  if (!admitted.ok) return admitted;

  const source = readPickupSource(proof, store, input.api);
  const staged = source?.staged;
  const manualPilot = source?.manualPilot === true;
  const pick = ordinaryPick || manualPilot;
  const qualification = functionalStage.readQualification(env);
  const scopedView = staged || qualification || manualPilot || checking ? await store.read() : null;
  const { scopedLifecycles } = require("./ordinary-handoff.cjs");
  const lifecycleIds = checking ? new Set([exercise.lifecycleId]) : manualPilot
    ? new Set([scopedView.state.sources["issue:" + MANUAL_PILOT_ISSUE]].filter(Boolean))
    : staged ? scopedLifecycles(scopedView, staged, false) : undefined;
  const completionAllowed = pickupCompletionAllowed(scopedView, { staged, qualification });
  const qualificationIds = qualification
    ? new Set([scopedView.state.sources[functionalStage.qualificationSource(qualification).sourceKey]].filter(Boolean))
    : undefined;
  const completionAccounting = completion && completionAllowed
    ? await completion.superviseCompletion({
        store,
        api: input.api,
        readApi: completionReadApi,
        transport: input.transport,
        expectedActorId: env.FACTORY_METERED_COMPLETION_ACTOR_ID,
        env,
        services,
        lifecycleIds: manualPilot || checking ? lifecycleIds : qualificationIds,
        ...(scopedTrial ? { trial } : {}),
      })
    : null;
  let scopedCostHold;
  if (scopedTrial) {
    try {
      assertPickupCost({ env, services, now: store.now() });
    } catch (error) {
      scopedCostHold = hold(error?.code === "PAID_PATH_FORBIDDEN" ? error.code : "HOLD_COST_CONFIGURATION");
    }
  }
  const reviewAccounting = metered && !scopedTrial && !qualification
    ? await require("./review-check-refresh.cjs").superviseReviewCheck({
        store,
        api: input.api,
        env,
        services,
        allowRequests: ordinaryPick && !checking && trial === undefined,
        lifecycleIds,
      })
    : null;
  const nativeCIAccounting =
    metered && !scopedTrial && !qualification && env.FACTORY_NATIVE_CI_SETTLEMENT === "supervised"
      ? await require("./ci-admission.cjs").reconcileNativeCI({
          store,
          api: input.api,
          lifecycleIds: checking ? exercise.ciScope(scopedView.state) : lifecycleIds,
          bindWaiting: manualPilot || checking,
        })
      : null;
  const nativeCIResult =
    nativeCIAccounting && nativeCIAccounting.reason !== "NO_SUPERVISED_NATIVE_CI"
      ? { nativeCIAccounting }
      : {};
  if (!pick || scopedCostHold) {
    const result =
      scopedCostHold ??
      [completionAccounting, reviewAccounting, nativeCIAccounting].find(
        (accounting) =>
          accounting &&
          ![
            "NO_METERED_COMPLETION",
            "NO_METERED_REVIEW_REFRESH",
            "NO_SUPERVISED_NATIVE_CI",
          ].includes(accounting.reason)
      ) ?? hold("HOLD_STAGE_MODE");
    const accounting = scopedCostHold ? { completionAccounting } : nativeCIResult;
    try {
      await store.finishPickupWindow(admitted.lease, result);
    } catch {
      return { ...result, ...accounting, supervisionReason: "HOLD_SUPERVISION_RECEIPT" };
    }
    return { ...result, ...accounting };
  }
  const verifiedInput = { ...input, proof };
  let observationRecovery;
  let trialSettlement;
  if (trial && ["schedule", "timer", "funded"].includes(trigger)) {
    if (observationRepair.enabled(env))
      observationRecovery = await require("./observation-intake.cjs").runIntake({
        env,
        services,
        api: input.publicationApi ?? input.api,
        fetch: input.observationFetch,
        now: () => store.now(),
        supervision: { proof, store, api: input.api },
      });
    if (!metered) trialSettlement = await settleTrialOwner(input, trial);
  }
  let publication = null;
  if (!manualPilot && !staged && !qualification && trial === undefined && env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED === "true") {
    const publicationApi = input.publicationApi ?? input.api;
    if (publicationApi === input.api) {
      publication = await functionalFinding.publishFunctionalFinding(verifiedInput);
    } else {
      try {
        const scope = { ...verifiedInput, api: publicationApi };
        const authority = await verifyPickupSource(scope);
        publication = authority
          ? await functionalFinding.publishFunctionalFinding({ ...scope, proof: authority })
          : hold("HOLD_FUNCTIONAL_SOURCE");
      } catch {
        publication = hold("HOLD_FUNCTIONAL_SOURCE");
      }
    }
  }
  const withPublication = (result) => ({
    ...result,
    ...nativeCIResult,
    ...(publication && publication.reason !== "NO_FUNCTIONAL_PUBLICATION"
      ? { functionalPublication: publication }
      : {}),
    ...(observationRecovery ? { observationRecovery } : {}),
    ...(trialSettlement ? { trialSettlement } : {}),
    ...(completionAccounting?.reason !== "NO_METERED_COMPLETION" && completionAccounting
      ? { completionAccounting }
      : {}),
    ...(reviewAccounting?.reason !== "NO_METERED_REVIEW_REFRESH" && reviewAccounting
      ? { reviewAccounting }
      : {}),
  });
  let result = await pickup(verifiedInput);
  try {
    let recorded = await store.finishPickupWindow(admitted.lease, result, { recheck: true });
    if (recorded.reason === "SUPERVISION_QUEUE_CHANGED") {
      result = await pickup(verifiedInput);
      recorded = await store.finishPickupWindow(admitted.lease, result);
    }
    return withPublication(
      recorded.ok ? result : { ...result, supervisionReason: recorded.reason }
    );
  } catch {
    return withPublication({ ...result, supervisionReason: "HOLD_SUPERVISION_RECEIPT" });
  }
}

async function pickupObservedIssue(input) {
  const { env, store, api, event, services, observationFetch } = input;
  if (
    !observationRepair.enabled(env) ||
    env.FACTORY_EVENT_PICKUP_ENABLED !== "true" ||
    env.FACTORY_ENABLED !== "true" ||
    env.FACTORY_AUTOMATION_ENABLED !== "true"
  )
    return hold("HOLD_STAGE_MODE");
  if (!pickupContext(env, "issues")) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const trial = readObservationTrialPolicy(env);
  if (trial !== undefined && !observationTrialWindowOpen(trial, store.now()))
    return hold("HOLD_OBSERVATION_TRIAL");
  try {
    assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
    const proof = await verifyPickupSource({ ...input, trigger: "issues" });
    if (!proof) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (snapshot.state.stageIntent || Object.keys(snapshot.state.activeTickets).length)
      return hold("WORKER_BUSY");
    const issue = event.issue;
    const lifecycle = {
      phase: "triage",
      head: env.GITHUB_WORKFLOW_SHA,
      issue: issue.number,
      criteriaHash: criteriaHash(issue),
      observationOrigin: await observationRepair.readOrigin(api, issue),
      ...(trial ? { observationTrial: serializeObservationTrialPolicy(trial) } : {}),
    };
    if (
      !readPickupSource(proof, store, api, lifecycle) ||
      !(await observationRepair.verifySource({
        api,
        lifecycle,
        env,
        services,
        now: () => store.now(),
        fetch: observationFetch,
      }))
    )
      return hold("HOLD_OBSERVATION_REPAIR");
    // This event cannot consume the periodic full-queue supervision check.
    // Competing admissions and stage claims use the same ledger CAS and slot.
    return pickup({ ...input, proof, trigger: "issues" });
  } catch (error) {
    return hold(
      ["PAID_PATH_FORBIDDEN", "HOLD_COST_CONFIGURATION"].includes(error?.code)
        ? error.code
        : "HOLD_OBSERVATION_REPAIR"
    );
  }
}

function pickupStage(input) {
  if (input.env?.GITHUB_EVENT_NAME === "issues") return pickupObservedIssue(input);
  const trigger =
    input.env?.GITHUB_EVENT_NAME === "workflow_dispatch"
      ? pickupContext(input.env, "funded")
        ? "funded"
        : "timer"
      : "schedule";
  return supervisePickup({ ...input, trigger });
}

async function continueAfterStage(input) {
  if (!pickupContext(input.env, "workflow_run")) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const completion = await require("./stage-completion-cli.cjs").handleCompletion(input);
  if (!completion.ok || completion.interrupted) return completion;
  const next = await supervisePickup({ ...input, trigger: "workflow_run" });
  return {
    ...completion,
    nextDispatched: next.ok && next.dispatched !== false,
    nextReason: next.reason,
    ...(next.functionalPublication ? { functionalPublication: next.functionalPublication } : {}),
  };
}

async function pickupAfterRelease(input) {
  const { env, event, store, api, settled } = input;
  if (!pickupContext(env, "workflow_run")) return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const source = require("./stage-completion-cli.cjs").terminalEvent(env, event);
  if (
    !source ||
    !c.exact(settled, ["lifecycleId", "grantId"]) ||
    !c.stringMatch(c.ID, settled.lifecycleId) ||
    !c.stringMatch(c.MUTATION, settled.grantId)
  )
    return hold("HOLD_STAGE_RELEASE_RECEIPT");

  try {
    const { run, repoId } = source;
    const { lifecycleId, grantId } = settled;
    const mutationId = "stage-release:" + c.hash(grantId);
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const pointer = snapshot.state.mutations[mutationId];
    if (pointer?.lifecycleId !== lifecycleId || pointer.operation !== "update")
      return hold("HOLD_STAGE_RELEASE_RECEIPT");
    const archived = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const released = archived?.lifecycle?.runnerBudget?.grants?.[grantId];
    const current = lifecycle.runnerBudget?.grants?.[grantId];
    const numericRun = String(run.id);
    if (
      archived?.mutationId !== mutationId ||
      archived.operation !== "update" ||
      archived.interruption ||
      archived.lifecycle?.id !== lifecycleId ||
      !require("./stage-outcome-evidence.cjs").validCompletion(archived.completion, {
        runId: numericRun,
        runAttempt: run.run_attempt,
        grantId,
      }) ||
      released?.status !== "settled" ||
      current?.status !== "settled" ||
      !c.stringMatch(c.DIGEST, released.terminalDigest) ||
      current.terminalDigest !== released.terminalDigest ||
      released.run?.runId !== numericRun ||
      released.run.runAttempt !== run.run_attempt ||
      released.run.workflowSha !== run.head_sha ||
      released.run.workflowPath !== STAGE_WORKFLOW ||
      c.json(current.run) !== c.json(released.run) ||
      snapshot.state.activeTickets[lifecycleId]?.grantId === grantId ||
      snapshot.state.stageIntent?.grantId === grantId
    )
      return hold("HOLD_STAGE_RELEASE_RECEIPT");
    const actual = await api.request("GET", ROOT + "/actions/runs/" + numericRun + "/attempts/1");
    if (
      actual?.id !== run.id ||
      actual.run_attempt !== run.run_attempt ||
      actual.event !== "workflow_dispatch" ||
      actual.status !== "completed" ||
      actual.head_branch !== run.head_branch ||
      actual.head_sha !== run.head_sha ||
      ![STAGE_WORKFLOW, STAGE_WORKFLOW + "@refs/tags/" + run.head_branch].includes(actual.path) ||
      !publicRepository(actual.repository, repoId) ||
      !publicRepository(actual.head_repository, repoId)
    )
      return hold("HOLD_STAGE_RELEASE_RECEIPT");
  } catch {
    return hold("HOLD_STAGE_RELEASE_RECEIPT");
  }
  return supervisePickup({ ...input, trigger: "workflow_run" });
}

module.exports = {
  pickupStage,
  continueAfterStage,
  pickupAfterRelease,
  readPickupSource,
  pickupContext,
  assertPickupCost,
  stagedPickupCurrent,
  pickupCompletionAllowed,
  manualPilotWitness,
};
