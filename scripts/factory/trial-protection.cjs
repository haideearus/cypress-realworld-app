const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const {
  STAGE_WORKFLOW,
  matchesStageRun,
  numericId,
  publicRepository,
} = require("./stage-dispatch-contract.cjs");
const { companionId, receiverIdentity, hasBounds } = require("./metered-completion-contract.cjs");
const {
  matchesRun,
  preflightCompletion,
  selectedAuthority,
  readTrialCompletionArm,
} = require("./metered-completion.cjs");
const {
  installedWorker,
  immutableStageTag,
  createStageTransport,
} = require("./stage-transport.cjs");
const { verifyTrialChild } = require("./observation-repair.cjs");
const {
  parseObservationTrialPolicy,
  observationTrialWindowOpen,
} = require("./observation-trial-policy.cjs");
const { stageRunnerMs, selectProfile, settleGrant } = require("./resource-policy.cjs");
const { claimAndApproveWaitingJob } = require("./protected-job-claim.cjs");
const { isProviderTimestamp } = require("./pr-protection-poll.cjs");
const installedWitness = require("./trial-provider-witness.json");

const REPO_ID = "1453935262";
const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const same = (left, right) => c.json(left) === c.json(right);
const hold = (code) => ({ status: 503, code });
const waiting = new Set(["requested", "queued", "pending", "waiting", "in_progress"]);
const trialRoles = Object.freeze({
  "trial-stage": {
    job: "stage",
    environment: "factory-ticket-trial-stage",
    id: 29313881120,
    ruleId: 74922490,
  },
  "trial-observe": {
    job: "observe",
    environment: "factory-ticket-trial-observe",
    id: 29313897916,
    ruleId: 74922511,
  },
  "trial-complete": {
    job: "complete",
    environment: "factory-ticket-trial-complete",
    id: 29313914361,
    ruleId: 74922533,
  },
});
const matchesPerson = (actual, expected) =>
  actual?.id === expected.id && actual.login === expected.login && actual.type === expected.type;
const exactPerson = (person) =>
  c.exact(person, ["id", "login", "type"]) &&
  Number.isSafeInteger(person.id) &&
  person.id > 0 &&
  typeof person.login === "string" &&
  /^[a-z0-9][a-z0-9-]*(\[bot\])?$/.test(person.login) &&
  ["User", "Bot"].includes(person.type);
const trial = (lifecycle) =>
  lifecycle.kind === "ticket" &&
  lifecycle.phase === "triage" &&
  lifecycle.status === "running" &&
  Boolean(lifecycle.observationTrial) &&
  lifecycle.runnerBudget?.profile?.scope === "observation-trial" &&
  c.hash(lifecycle.runnerBudget.profile) === lifecycle.policyId &&
  hasBounds(lifecycle);
function ordinary(store, snapshot, lifecycle) {
  if (
    !require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) ||
    !["triage", "code", "review", "merge"].includes(lifecycle.phase) ||
    lifecycle.status !== "running" ||
    !hasBounds(lifecycle) ||
    !require("./ordinary-admission.cjs").isAdmitted(snapshot, lifecycle.issue)
  )
    return false;
  const selected = (store.selectRunnerProfile || selectProfile)("ticket");
  return (
    selected?.ok === true &&
    selected.digest === lifecycle.policyId &&
    c.hash(lifecycle.runnerBudget.profile) === lifecycle.policyId &&
    !Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun")
  );
}

function qualification(store, lifecycle) {
  const functional = require("./functional-stage.cjs");
  if (!functional.qualificationLifecycle(lifecycle) || !functional.isFunctionalLifecycle(lifecycle) ||
      lifecycle.status !== "running" || !hasBounds(lifecycle)) return false;
  const selected = (store.selectRunnerProfile || selectProfile)("discovery", functional.qualificationProfileScope);
  return selected?.ok === true && selected.digest === lifecycle.policyId &&
    !Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun");
}

// The accounting job may have ended without a runner or before settlement.
// A retry has a fresh job identity, but the stage, head and all earlier
// terminal receipts must be the same. Never authorize a model job this way.
function terminalCompanions(entry, grants, stage, runId) {
  const count = entry.attempt;
  if (!Number.isSafeInteger(count) || count < 2 || count >= Object.keys(grants).length)
    return false;
  const seen = new Set([stage.run.runId, runId]);
  for (let n = 1; n < count; ++n) {
    const expected = receiverIdentity(stage.identity, n);
    const prior = grants[expected.requestKey];
    const id = prior?.run?.runId;
    if (prior?.phase !== "completion" || prior.status !== "settled" ||
        !c.stringMatch(c.DIGEST, prior.terminalDigest) || !numericId(id) || seen.has(id) ||
        !same(prior.identity, expected) ||
        !same(prior.run, { ...expected, runId: id, runAttempt: 1 }))
      return false;
    seen.add(id);
  }
  return true;
}

async function trialCandidates(store, snapshot, lifecycleIds) {
  const candidates = [];
  if (snapshot.state.stopped) return candidates;
  const [owner] = Object.values(snapshot.state.activeTickets ?? {});
  if (!owner?.dispatch || owner.runAttempt !== 1 || (lifecycleIds && !lifecycleIds.has(owner.lifecycleId))) return candidates;
  const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
  if (!trial(lifecycle) && !ordinary(store, snapshot, lifecycle) && !qualification(store, lifecycle)) return candidates;
  candidates.push({ runId: owner.runId, roles: ["trial-stage", "trial-observe"] });
  const entry = snapshot.state.meteredCompletion;
  const run =
    entry?.lifecycleId === owner.lifecycleId &&
    entry.stageGrantId === owner.grantId &&
    lifecycle.runnerBudget.grants[entry.grantId]?.run;
  if (run?.runAttempt === 1) candidates.push({ runId: run.runId, roles: ["trial-complete"] });
  return candidates;
}

// The read-only path shares the full authority, owner and terminal stage checks.
// It can see a queued accounting job, but it can never authorize a runner.
const approveTrialJob = (input) => checkTrialJob(input, false);
const readQueuedCompletion = (input) => checkTrialJob({ ...input, role: "trial-complete" }, true);

async function checkTrialJob({
  api,
  store,
  runId,
  role,
  approveWaitingProtection,
  requestApproval,
  signal,
  inspectOnly = false,
  witness = installedWitness,
  workerFor = installedWorker,
  completionFor = selectedAuthority,
  verifyTrialChild: checkTrial = verifyTrialChild,
  readTerminal = (input) => createStageTransport().readTerminal(input),
  readCompletionArm = readTrialCompletionArm,
  trialGate,
  ordinaryCostDeadline,
  ordinaryCostAuthorization,
}, queued) {
  const spec = Object.hasOwn(trialRoles, role) && trialRoles[role];
  if (
    !spec ||
    !numericId(runId) ||
    (!queued && (typeof approveWaitingProtection !== "function" || typeof requestApproval !== "function"))
  )
    return hold("HOLD_TRIAL_INPUT");
  if (
    !c.exact(witness, [
      "version",
      "evidenceRunId",
      "deploymentCreator",
      "deploymentApp",
      "statusCreator",
    ]) ||
    witness.version !== 1 ||
    !numericId(witness.evidenceRunId) ||
    witness.deploymentApp !== null ||
    !exactPerson(witness.deploymentCreator) ||
    !exactPerson(witness.statusCreator) ||
    !matchesPerson(witness.deploymentCreator, bot) ||
    !matchesPerson(witness.statusCreator, bot)
  )
    return hold("HOLD_TRIAL_PROVIDER_IDENTITY");
  const creators = {
    deployment: (person) => matchesPerson(person, witness.deploymentCreator),
    status: (person) => matchesPerson(person, witness.statusCreator),
  };
  const completing = role === "trial-complete";
  const runPath = ROOT + "/actions/runs/" + runId;
  const read = async (path) => {
    signal?.throwIfAborted();
    if (!path.includes("per_page=")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete trial protection evidence");
    return page.value;
  };
  async function readVariable(name, optional = false) {
    try {
      const row = await read(ROOT + "/actions/variables/" + name);
      return row?.name === name ? row.value : null;
    } catch (error) {
      if (optional && error?.status === 404) return "";
      throw error;
    }
  }
  const switches = new Map();
  async function variable(name, optional = false) {
    const value = await readVariable(name, optional);
    if (queued) {
      if (switches.has(name) && switches.get(name).value !== value)
        throw Error("Completion controls changed");
      switches.set(name, { value, optional });
    }
    return value;
  }
  async function unchangedSwitches() {
    const matches = await Promise.all([...switches].map(async ([name, { value, optional }]) =>
      await readVariable(name, optional) === value
    ));
    return matches.every(Boolean);
  }
  // GitHub timestamps the run and its first attempt separately. Pin both
  // during the decision without changing the existing durable claim format.
  let runCreatedAt;
  let attemptCreatedAt;
  async function observeBound() {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return null;
    const [owner] = Object.values(snapshot.state.activeTickets);
    if (owner?.runAttempt !== 1 || !owner.dispatch || owner.dispatch.actorId !== String(bot.id))
      return null;
    const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
    const scopedTrial = trial(lifecycle);
    const scopedQualification = qualification(store, lifecycle);
    if (!scopedTrial && !scopedQualification && !ordinary(store, snapshot, lifecycle)) return null;
    if (queued) {
      // A switched-off pin does not turn an already admitted pilot or
      // qualification exercise into a regular ticket.
      const exercise = require("./qualification-exercise.cjs");
      if (!completing || scopedTrial || scopedQualification || lifecycle.observationTrial ||
          Object.keys(snapshot.state.activeTickets).length !== 1 ||
          exercise.reservedIssue(lifecycle.issue) || exercise.reservedId(lifecycle.id) ||
          lifecycle.issue === require("./manual-v3-pilot.cjs").MANUAL_PILOT_ISSUE ||
          lifecycle.reason === require("./pilot-runtime-scope.cjs").heldCodeQueuedReason)
        return null;
    }
    const policy = scopedTrial ? parseObservationTrialPolicy(lifecycle.observationTrial) : null;
    let approvalDeadlineMs;
    let ordinaryDeadlineMs;
    let ordinaryScopeEnv;
    let triageStartDeadlineMs;
    let qualificationStartDeadlineMs;
    if (scopedTrial) {
      if (
        !observationTrialWindowOpen(policy, store.now()) ||
        policy.controllerSha !== lifecycle.head ||
        policy.repositoryId !== REPO_ID
      )
        return null;
      approvalDeadlineMs = Date.parse(policy.expiresAt);
    } else {
      approvalDeadlineMs = ordinaryCostDeadline?.(store.now());
      if (!Number.isSafeInteger(approvalDeadlineMs) || store.now() >= approvalDeadlineMs)
        return null;
      ordinaryDeadlineMs = approvalDeadlineMs;
      const [pin, broad, enabled, automatic, automerge, scoped] = await Promise.all([
        variable("FACTORY_ORDINARY_PILOT_ISSUE", true),
        variable("FACTORY_ORDINARY_PICKUP_ENABLED", true),
        variable("FACTORY_ENABLED"),
        variable("FACTORY_AUTOMATION_ENABLED"),
        variable("FACTORY_AUTOMERGE_ENABLED", true),
        variable("FACTORY_OBSERVATION_TRIAL_POLICY", true),
      ]);
      if (queued && (pin !== "" || broad !== "true" || enabled !== "true" ||
          automatic !== "true" || scoped !== "")) return null;
      const { ordinaryScope, scopeAllows } = require("./ordinary-admission.cjs");
      ordinaryScopeEnv = {
        FACTORY_ORDINARY_PILOT_ISSUE: pin,
        FACTORY_ORDINARY_PICKUP_ENABLED: broad,
        FACTORY_ENABLED: enabled,
        FACTORY_AUTOMATION_ENABLED: automatic,
        FACTORY_OBSERVATION_TRIAL_POLICY: scoped,
      };
      const {
        MANUAL_PILOT_ISSUE, readManualPilotMode, manualPilotRebased,
      } = require("./manual-v3-pilot.cjs");
      const manualEnv = automatic === "false" && pin === String(MANUAL_PILOT_ISSUE)
        ? await readManualPilotMode(api)
        : null;
      const exercise = require("./qualification-exercise.cjs").forEnv(ordinaryScopeEnv);
      if (exercise.pinned(ordinaryScopeEnv)) {
        ordinaryScopeEnv = await exercise.readControls(variable);
        const cost = ordinaryCostAuthorization?.(store.now());
        if (!exercise.claimInMode(ordinaryScopeEnv, lifecycle, owner.grantId) ||
            !cost || !exercise.permitAt(store.now(), cost)) return null;
      } else if (manualEnv) {
        if (!manualPilotRebased(snapshot.state, lifecycle) || !["code", "review"].includes(lifecycle.phase) ||
            Object.values(lifecycle.runnerBudget.grants).filter(({ phase }) => phase === lifecycle.phase).length !== 1)
          return null;
        ordinaryScopeEnv = manualEnv;
      } else if (
        enabled !== "true" ||
        automatic !== "true" ||
        scoped !== "" ||
        (lifecycle.phase === "merge" && automerge !== "true")
      ) return null;
      const functional = require("./functional-stage.cjs");
      if (scopedQualification) {
        const [qualificationRaw, hold, external, functionalEnabled] = await Promise.all([
          variable(functional.qualificationVariable, true), variable("FACTORY_DEPLOYMENT_HOLD"), variable("FACTORY_EXTERNAL_PICKUP_ENABLED"),
          variable("FACTORY_FUNCTIONAL_DISCOVERY_ENABLED"),
        ]);
        const plan = functional.readQualification({
          ...ordinaryScopeEnv,
          [functional.qualificationVariable]: qualificationRaw,
          FACTORY_DEPLOYMENT_HOLD: hold,
          FACTORY_EXTERNAL_PICKUP_ENABLED: external,
          FACTORY_FUNCTIONAL_DISCOVERY_ENABLED: functionalEnabled,
        });
        if (!functional.qualificationMatches(plan, lifecycle.head, store.now(), false) ||
            functional.qualificationSource(plan).sourceKey !== lifecycle.sourceKey)
          return null;
        approvalDeadlineMs = Math.min(approvalDeadlineMs, Date.parse(plan.expiresAt));
        if (role === "trial-stage") {
          if (!functional.qualificationRunway(plan, lifecycle.runnerBudget.profile, store.now(), approvalDeadlineMs))
            return null;
          qualificationStartDeadlineMs = approvalDeadlineMs - lifecycle.runnerBudget.profile.totalRunnerMs;
        }
      }
      const { readHandoff, stagedPrimaryCurrent, verifyHandoff, triageRunway, triageCeilingMs } = require("./ordinary-handoff.cjs");
      const plan = readHandoff(ordinaryScopeEnv);
      if (plan) {
        if (await variable("FACTORY_DEPLOYMENT_HOLD") !== "true" ||
            !(await stagedPrimaryCurrent({ plan, store, snapshot }))) return null;
        approvalDeadlineMs = Math.min(approvalDeadlineMs, Date.parse(plan.expiresAt));
      }
      if (!scopedQualification && !scopeAllows(ordinaryScope(ordinaryScopeEnv), lifecycle.issue)) {
        if (lifecycle.phase !== "triage" || plan?.successor !== lifecycle.issue ||
            (role === "trial-stage" && !triageRunway(lifecycle.runnerBudget.profile, store.now(), approvalDeadlineMs)) ||
            !(await verifyHandoff({ plan, store, api, snapshot, head: lifecycle.head }))) return null;
        if (role === "trial-stage")
          triageStartDeadlineMs = approvalDeadlineMs - triageCeilingMs(lifecycle.runnerBudget.profile);
      }
    }
    const { grants, profile } = lifecycle.runnerBudget;
    const stage = grants[owner.grantId];
    const entry = snapshot.state.meteredCompletion;
    if (queued && (!entry || Object.hasOwn(entry, "attempt") ||
        profile.jobs.completion.length !== 1 || profile.jobs.completion[0].recordsTokens !== false)) return null;
    const companion =
      entry?.lifecycleId === lifecycle.id &&
      entry.stageGrantId === owner.grantId &&
      entry.grantId === companionId(owner.grantId, entry.attempt) &&
      grants[entry.grantId];
    // A previous receiver can record timing and then fail before releasing the slot.
    // Only its bound, model-free triage completion retry may replay that evidence.
    const timedTriage = completing && !scopedTrial && !scopedQualification &&
      entry?.attempt > 1 && stage?.status === "settled" && stage.phase === "triage" &&
      profile.jobs.triage?.every(job => job.recordsTokens === false) &&
      profile.jobs.completion?.every(job => job.recordsTokens === false);
    if (
      (stage?.status !== "reserved" && !timedTriage) ||
      stage.phase !== lifecycle.phase ||
      stage.run?.runId !== owner.runId ||
      stage.run.runAttempt !== 1 ||
      stage.run.workflowPath !== STAGE_WORKFLOW ||
      stage.run.head !== stage.identity.head ||
      (scopedTrial && stage.run.workflowSha !== lifecycle.head) ||
      stage.identity.requestKey !== owner.grantId ||
      !companion ||
      companion.status !== "reserved" ||
      companion.phase !== "completion" ||
      !same(companion.identity, receiverIdentity(stage.identity, entry.attempt)) ||
      (Object.hasOwn(entry, "attempt") &&
        (!completing || scopedTrial || !terminalCompanions(entry, grants, stage, runId))) ||
      companion.runnerMs !== stageRunnerMs(lifecycle, "completion") ||
      stage.runnerMs !== stageRunnerMs(lifecycle, lifecycle.phase)
    )
      return null;
    const grantId = completing ? entry.grantId : owner.grantId;
    const grant = completing ? companion : stage;
    const run = grant.run;
    const marker = completing ? entry.dispatch : owner.dispatch;
    if (
      run?.runId !== runId ||
      run.runAttempt !== 1 ||
      run.head !== grant.identity.head ||
      run.workflowSha !== grant.identity.workflowSha ||
      run.workflowPath !== grant.identity.workflowPath ||
      run.requestKey !== grantId ||
      marker?.actorId !== String(bot.id) ||
      marker.repositoryId !== REPO_ID
    )
      return null;
    const [mode, main, repository, latest, attempt] = await Promise.all([
      variable("FACTORY_LIFECYCLE_MODE"),
      read(ROOT + "/branches/main"),
      read(ROOT),
      read(runPath),
      read(runPath + "/attempts/1"),
    ]);
    const merged =
      !scopedTrial &&
      lifecycle.phase === "merge" &&
      role === "trial-observe" &&
      Object.values(snapshot.state.nativeMerges || {}).some(
        (intent) =>
          intent.ticketId === lifecycle.id &&
          intent.mergeGrantId === owner.grantId &&
          intent.resolution === null &&
          intent.releaseSha === main?.commit?.sha &&
          c.stringMatch(c.SHA, intent.releaseSha)
      );
    const match = (raw) =>
      (queued ? raw?.status === "queued" : waiting.has(raw?.status)) &&
      raw.conclusion === null &&
      matchesPerson(raw.actor, bot) &&
      matchesPerson(raw.triggering_actor, bot) &&
      (completing ? matchesRun(raw, runId, grant, marker) : matchesStageRun(raw, run, marker));
    if (
      mode !== "runner-time" ||
      main?.name !== "main" ||
      main.protected !== true ||
      (!completing && main.commit?.sha !== run.workflowSha && !merged) ||
      !publicRepository(repository, REPO_ID) ||
      ![latest, attempt].every(match) ||
      !isProviderTimestamp(latest.created_at) ||
      !isProviderTimestamp(attempt.created_at) ||
      Date.parse(attempt.created_at) < Date.parse(latest.created_at) ||
      !(Date.parse(attempt.created_at) <= store.now()) ||
      (runCreatedAt !== undefined &&
        (latest.created_at !== runCreatedAt || attempt.created_at !== attemptCreatedAt))
    )
      return null;
    runCreatedAt = latest.created_at;
    attemptCreatedAt = attempt.created_at;
    const manualPilot = require("./manual-v3-pilot.cjs").manualPilotMode(ordinaryScopeEnv);
    const scopedCode = lifecycle.phase === "code" &&
      lifecycle.reason === require("./pilot-runtime-scope.cjs").heldCodeQueuedReason;
    if (
      ordinaryScopeEnv &&
      role === "trial-stage" &&
      ["code", "review"].includes(lifecycle.phase) &&
      (manualPilot || scopedCode || !require("./runtime-authority.cjs").installedRoleCapability(lifecycle.phase))
    ) {
      const pilot = await require("./pilot-stage.cjs").authorizedFirstPassStage({
        store, snapshot, operatorApi: api, cost: manualPilot ? ordinaryCostAuthorization?.(store.now()) : undefined,
        checkpoint: "bound",
        state: snapshot.state,
        lifecycle,
        grant: stage,
        env: { ...ordinaryScopeEnv, FACTORY_LIFECYCLE_MODE: mode },
        controllerSha: run.workflowSha,
        now: store.now(),
      });
      if (!pilot) return null;
      const checkpointExercise = require("./qualification-exercise.cjs").forEnv(ordinaryScopeEnv).pinned(ordinaryScopeEnv);
      if (manualPilot || scopedCode || checkpointExercise) {
        const deadline = manualPilot || checkpointExercise
          ? require("./manual-pilot-renewal.cjs").manualStartDeadline(lifecycle, pilot.scope.expiresAt)
          : Date.parse(pilot.scope?.expiresAt);
        if (!Number.isSafeInteger(deadline) || store.now() >= deadline) return null;
        approvalDeadlineMs = Math.min(approvalDeadlineMs, deadline);
      }
    }
    if (completing) {
      const [completionMode, actorId, terminal, arm, currentPolicy] = await Promise.all([
        variable("FACTORY_METERED_COMPLETION"),
        variable("FACTORY_METERED_COMPLETION_ACTOR_ID"),
        readTerminal({ store, api, owner }),
        scopedTrial ? readCompletionArm({ store, snapshot, entry, lifecycle }) : null,
        scopedTrial ? variable("FACTORY_OBSERVATION_TRIAL_POLICY") : "",
      ]);
      if (!terminal.ok || !terminal.evidence) return null;
      if (timedTriage) {
        const replay = settleGrant({ lifecycle, grantId: owner.grantId, terminalEvidence: terminal.evidence });
        if (!replay.settled || !replay.replayed || replay.lifecycle !== lifecycle) return null;
      }
      if (scopedTrial) {
        const deadline = Date.parse(arm?.deadlineAt);
        if (
          arm?.trialPolicyDigest !== policy.digest ||
          parseObservationTrialPolicy(currentPolicy)?.digest !== policy.digest ||
          !Number.isSafeInteger(deadline) ||
          deadline > approvalDeadlineMs ||
          store.now() >= deadline
        )
          return null;
        approvalDeadlineMs = deadline;
      }
      const authorityFor = current => completionFor(current, marker);
      const preflight = await preflightCompletion({
        api,
        lifecycle,
        identity: grant.identity,
        authorityFor,
        worker: { actorId: marker.actorId, repositoryId: marker.repositoryId },
        allowTrialRuleset: true,
        requireReviewedOwner: scopedTrial,
        env: {
          FACTORY_METERED_COMPLETION: completionMode,
          FACTORY_METERED_COMPLETION_ACTOR_ID: actorId,
        },
      });
      if (!preflight.ok) return null;
      const registered = authorityFor(lifecycle);
      if (
        !registered ||
        !["workflowId", "workflowBlob", "repositoryId", "actorId"].every(
          (key) => registered[key] === marker[key]
        )
      )
        return null;
    } else {
      const now = store.now();
      if (scopedTrial) {
        const deadline = trialGate?.deadlineFor(
          { head: lifecycle.head, trialPolicyDigest: policy.digest },
          now
        );
        if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > approvalDeadlineMs)
          return null;
        approvalDeadlineMs = deadline;
      }
      const worker = workerFor({ lifecycle, grant, dispatch: marker });
      if (
        !worker ||
        !["workflowId", "workflowBlob", "repositoryId", "actorId"].every(
          (key) => worker[key] === marker[key]
        ) ||
        !same(worker.jobs, profile.jobs[lifecycle.phase])
      )
        return null;
      const [workflow, file, immutable, currentPolicy] = await Promise.all([
        read(ROOT + "/actions/workflows/" + marker.workflowId),
        read(ROOT + "/contents/" + run.workflowPath + "?ref=" + run.workflowSha),
        immutableStageTag(api, run.workflowSha, worker.rulesetId, {
          ordinary: !scopedTrial,
          trialPolicy: policy,
          requireReviewedOwner: scopedTrial,
        }),
        scopedTrial ? variable("FACTORY_OBSERVATION_TRIAL_POLICY") : "",
      ]);
      if (
        workflow?.id !== Number(marker.workflowId) ||
        workflow.path !== run.workflowPath ||
        workflow.state !== "active" ||
        file?.type !== "file" ||
        file.path !== run.workflowPath ||
        file.sha !== marker.workflowBlob ||
        !immutable ||
        (scopedTrial &&
          (!(await trialGate.verify()) ||
            !(await checkTrial({
              api,
              lifecycle,
              now: () => store.now(),
              env: {
                GITHUB_WORKFLOW_SHA: run.workflowSha,
                FACTORY_OBSERVATION_TRIAL_POLICY: currentPolicy,
              },
            }))))
      )
        return null;
    }
    const job = profile.jobs[grant.phase].find(({ key }) => key === spec.job);
    if (!job || ((scopedTrial || scopedQualification) && job.recordsTokens) || store.now() >= approvalDeadlineMs)
      return null;
    return {
      snapshot,
      ...(queued ? { latest, attempt, match } : {}),
      ordinaryDeadlineMs,
      identity: {
        lifecycleId: lifecycle.id,
        policyId: lifecycle.policyId,
        grantId,
        runId,
        runAttempt: 1,
        phase: grant.phase,
        workflowId: marker.workflowId,
        workflowBlob: marker.workflowBlob,
        repositoryId: REPO_ID,
        actorId: marker.actorId,
        providerEvidenceRunId: witness.evidenceRunId,
        head: run.workflowSha,
        environment: spec.environment,
        environmentId: spec.id,
        runnerMs: job.timeoutMinutes * 60000 + job.cleanupMs,
        approvalDeadlineMs,
        ...(triageStartDeadlineMs === undefined ? {} : { triageStartDeadlineMs }),
        ...(qualificationStartDeadlineMs === undefined ? {} : { qualificationStartDeadlineMs }),
        ...(scopedTrial ? {} : { ordinary: true }),
      },
    };
  }

  try {
    const first = await observeBound();
    if (!first) return hold("HOLD_TRIAL_RESERVATION");
    const { identity } = first;
    const approvalWindowOpen = () =>
      store.now() < identity.approvalDeadlineMs &&
      (identity.triageStartDeadlineMs === undefined || store.now() <= identity.triageStartDeadlineMs) &&
      (identity.qualificationStartDeadlineMs === undefined || store.now() <= identity.qualificationStartDeadlineMs) &&
      (!identity.ordinary || ordinaryCostDeadline?.(store.now()) === first.ordinaryDeadlineMs);
    const siblings = completing ? ["trial-complete"] : ["trial-stage", "trial-observe"];
    const expectedJobs = siblings.map((key) => trialRoles[key].job);
    const scope = {
      runId: Number(runId),
      runPath,
      runHead: identity.head,
      runCreatedAt,
      isPr: false,
      environments: { [spec.environment]: spec.id },
      creators,
      matchesDeploymentApp: (app) => app === witness.deploymentApp,
      roles: Object.fromEntries(
        siblings.map((key) => [
          key,
          {
            ...trialRoles[key],
            runnerMs: key === role ? identity.runnerMs : 0,
          },
        ])
      ),
    };
    async function readWaitingJob() {
      const roster = await read(runPath + "/attempts/1/jobs?per_page=100");
      if (
        !Array.isArray(roster?.jobs) ||
        roster.jobs.length !== roster.total_count ||
        roster.jobs.length > expectedJobs.length ||
        new Set(roster.jobs.map(({ id }) => id)).size !== roster.jobs.length ||
        new Set(roster.jobs.map(({ name }) => name)).size !== roster.jobs.length ||
        roster.jobs.some(
          (job) =>
            !expectedJobs.includes(job.name) ||
            !Number.isSafeInteger(job.id) ||
            job.id <= 0 ||
            job.run_id !== Number(runId) ||
            job.run_attempt !== 1 ||
            job.head_sha !== identity.head
        )
      )
        return null;
      const job = roster.jobs.find(({ name }) => name === spec.job);
      if (
        job?.status !== (queued ? "queued" : "waiting") ||
        job.conclusion !== null ||
        job.completed_at !== null ||
        ![null, 0].includes(job.runner_id) ||
        ![null, 0].includes(job.runner_group_id) ||
        ![null, ""].includes(job.runner_name) ||
        ![null, ""].includes(job.runner_group_name) ||
        !Array.isArray(job.steps) ||
        job.steps.length ||
        !same(job.labels, ["ubuntu-latest"])
      )
        return null;
      return queued ? job : { jobId: job.id };
    }
    const claimPath = "trial-job-protection/" + c.hash([identity.lifecycleId, identity.grantId, role]) + ".json";
    if (queued) {
      const job = await readWaitingJob();
      return job && approvalWindowOpen()
        ? { ...first, scope, job, claimPath, spec, readWaitingJob, approvalWindowOpen, unchangedSwitches }
        : null;
    }
    return await claimAndApproveWaitingJob({
      scope,
      role,
      spec,
      identity,
      runPath,
      claimPath,
      observeBound,
      store,
      read,
      signal,
      readWaitingJob,
      approveWaitingProtection(args) {
        return approveWaitingProtection({
          ...args,
          async claimAvailable(proof) {
            return (await args.claimAvailable(proof)) && approvalWindowOpen();
          },
        });
      },
      requestApproval(endpoint, body) {
        signal?.throwIfAborted();
        if (!approvalWindowOpen()) throw Error("Trial runner approval window ended");
        return requestApproval(endpoint, body);
      },
      inspectOnly,
      durableSend: true,
      approvalWindowOpen,
      matchesDeploymentCreator: creators.deployment,
    });
  } catch {
    return hold("HOLD_TRIAL_EVIDENCE");
  }
}

module.exports = { approveTrialJob, readQueuedCompletion, trialCandidates, trialRoles };
