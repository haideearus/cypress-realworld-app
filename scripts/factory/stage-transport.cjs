const { randomBytes } = require("node:crypto");
const { readDispatchedRun } = require("./read-after-write.cjs");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { assertObservationStageCost } = require("./observation-trial-cost.cjs");
const {
  parseObservationTrialPolicy,
  serializeObservationTrialPolicy,
} = require("./observation-trial-policy.cjs");
const { matchesTrialTagRuleset, trialRulesetId } = require("./trial-tag-ruleset.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { bindStage } = require("./lifecycle-engine.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const { readOutcomeWitness } = require("./stage-outcome-evidence.cjs");
const { currentPlanWeek, weeklyMainMatches } = require("./feature-contract.cjs");
const { reconcileUnsentStage } = require("./lifecycle-recovery.cjs");
const { isFunctionalLifecycle, lifecycleFunctionalSource, qualificationLifecycle, readQualification,
  qualificationMatches, qualificationSource, qualificationRunway } = require("./functional-stage.cjs");
const {
  isNormalReview,
  normalReviewEvidence,
  normalReviewRoute,
} = require("./normal-review-context.cjs");
const {
  STAGE_WORKFLOW,
  stageTag,
  runTitle,
  numericId,
  validDispatch,
  matchesStageRun,
  publicRepository,
  boundStageFingerprint,
  matchesPendingStage,
} = require("./stage-dispatch-contract.cjs");

const hold = (reason) => ({ ok: false, reason });
const same = (a, b) => c.json(a) === c.json(b);
const read = (api, path) => api.request("GET", ROOT + path);
const attemptPath = (runId) => "/actions/runs/" + runId + "/attempts/1";
const stoppedStageProofs = new WeakMap();
const weeklyReceiptProofs = new WeakMap();
const functionalReceiptProofs = new WeakMap();
const dependencyReviewProofs = new WeakMap();
const normalReviewProofs = new WeakMap();
const codeProofs = new WeakMap();
const codeTimeoutProofs = new WeakMap();
const codeWithheldProofs = new WeakMap();
function terminalUnobservedProducerFailure({ raw, roster, evidence }) {
  // An assigned producer failed before GitHub could run the observer.
  return (
    ["failure", "timed_out"].includes(raw.conclusion) &&
    evidence.jobs.some(
      (job) =>
        job.key === "stage" &&
        job.conclusion === raw.conclusion &&
        !job.runnerless &&
        roster.jobs.some((row) =>
          String(row.id) === job.jobId && Number.isSafeInteger(row.runner_id) && row.runner_id > 0
        )
    ) &&
    evidence.jobs.some(
      (job) =>
        job.key === "observe" && job.conclusion === "skipped" &&
        job.startedAt === null && job.completedAt === null
    )
  );
}
function readCodeProof(proof, store) {
  const entry = codeProofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}
function readCodeTimeoutProof(proof, store) {
  const entry = codeTimeoutProofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}
function readCodeWithheldProof(proof, store) {
  const entry = codeWithheldProofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}
function readNormalReviewProof(proof, store) {
  const entry = normalReviewProofs.get(proof);
  return entry?.store === store ? { ...structuredClone(entry.data), api: entry.api } : null;
}
function readDependencyReviewProof(proof, store) {
  const entry = dependencyReviewProofs.get(proof);
  return entry?.store === store ? { ...structuredClone(entry.data), api: entry.api } : null;
}
function readFunctionalReceiptProof(proof, store) {
  const entry = functionalReceiptProofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}
const unsentWeeklyDispatches = new WeakMap();
function readUnsentWeeklyDispatch(proof, store) {
  const observed = unsentWeeklyDispatches.get(proof);
  return observed?.store === store ? structuredClone(observed.data) : null;
}
function readWeeklyReceiptProof(proof, store) {
  const entry = weeklyReceiptProofs.get(proof);
  return entry?.store === store ? { ...structuredClone(entry.data), api: entry.api } : null;
}
const terminalRunConclusions = new Set([
  "success",
  "failure",
  "cancelled",
  "skipped",
  "timed_out",
  "neutral",
  "stale",
  "startup_failure",
  "action_required",
]);

function stoppedStageEvidence(proof, store) {
  const observed = stoppedStageProofs.get(proof);
  return observed?.store === store ? structuredClone(observed.data) : null;
}

async function readTerminalAttempt({ api, lifecycle, grant, run, dispatch }) {
  const path = attemptPath(run.runId);
  const raw = await read(api, path);
  if (!matchesStageRun(raw, run, dispatch, { terminal: true }))
    return hold("HOLD_STAGE_RUN_PROVENANCE");
  const roster = await read(api, path + "/jobs?per_page=100");
  const keys = new Set(lifecycle.runnerBudget.profile.jobs[grant.phase].map(({ key }) => key));
  const jobs = readAttemptJobs({ roster, run, keys, hostHead: run.workflowSha });
  return jobs
    ? {
        ok: true,
        raw,
        roster,
        evidence: { run, jobs, evidenceDigest: c.hash({ run, jobs, dispatch }) },
      }
    : hold("HOLD_STAGE_JOB_ROSTER");
}

async function readVerifiedWeeklyResult({
  api,
  candidate,
  lifecycle,
  grant,
  evidence,
  witness,
  worker,
}) {
  if (candidate === undefined || !witness) return null;
  try {
    const {
      verifyWeeklyReceipt,
      weeklyPlanMarker,
      observedMarker,
    } = require("./weekly-plan-evidence.cjs");
    const result = structuredClone(candidate);
    if (
      verifyWeeklyReceipt({ result, lifecycle, grant, evidence, witness, worker }) &&
      observedMarker(await api.readJobLog(result.observerJobId)) === weeklyPlanMarker(result)
    )
      return result;
  } catch {
    // Exact runner timing is usable without verified observations from Claude.
  }
  return null;
}

async function readAuthenticatedDependencyReview({
  api,
  lifecycle,
  grant,
  evidence,
  witness,
  worker,
}) {
  if (!witness || worker.outcomeJob !== "observe") return null;
  try {
    const observer = evidence.jobs.find(({ key }) => key === "observe");
    return require("./dependency-review-evidence.cjs").readDependencyReview({
      log: await api.readJobLog(observer.jobId),
      lifecycle,
      grant,
      evidence,
      witness,
      worker,
    });
  } catch {
    // Runner timing remains usable without independently verified model observations.
    return null;
  }
}

async function readAuthenticatedNormalReview({ api, lifecycle, grant, evidence, witness, worker }) {
  if (!witness || worker.outcomeJob !== "observe") return null;
  try {
    const observer = evidence.jobs.find(({ key }) => key === "observe");
    return require("./normal-review-evidence.cjs").readNormalReview({
      log: await api.readJobLog(observer.jobId),
      lifecycle,
      grant,
      evidence,
      witness,
      worker,
    });
  } catch {
    return null;
  }
}

async function readAuthenticatedNormalReviewUsage({ api, lifecycle, grant, evidence, worker }) {
  const stage = evidence.jobs.find(({ key }) => key === "stage");
  if (stage?.conclusion !== "failure") return null;
  try {
    return require("./normal-review-evidence.cjs").readNormalReviewUsage({
      log: await api.readJobLog(stage.jobId), lifecycle, grant, evidence, worker,
    });
  } catch {
    return null;
  }
}

async function readWorkerBlob(api, run, dispatch) {
  const file = await read(api, "/contents/" + STAGE_WORKFLOW + "?ref=" + run.workflowSha);
  return (
    file?.type === "file" && file.path === STAGE_WORKFLOW && file.sha === dispatch.workflowBlob
  );
}

function workerMatchesDispatch(worker, dispatch) {
  return ["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
    (key) => worker[key] === dispatch[key]
  );
}

function installedWorker(
  { lifecycle, grant, dispatch },
  registry = require("./stage-worker-authority.json")
) {
  if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
  if (!["triage", "plan", "discover", "code", "review", "merge"].includes(grant.phase)) return null;
  const matches = registry.records.filter(
    (record) =>
      (c.exact(record, ["policyId", "phase", "worker"]) ||
        (record?.historical === true && c.exact(record, ["policyId", "phase", "worker", "historical"]))) &&
      record.policyId === lifecycle.policyId &&
      record.phase === grant.phase &&
      (dispatch ? workerMatchesDispatch(record.worker ?? {}, dispatch) : !record.historical)
  );
  const worker = matches.length === 1 ? matches[0].worker : null;
  if (grant.phase === "discover")
    return isFunctionalLifecycle(lifecycle) &&
      worker?.outcomeJob === "observe" &&
      fitsAuthorizedWorkflow(worker, grant, lifecycle)
      ? worker
      : null;
  if (grant.phase === "plan" || grant.phase === "review") {
    return (grant.phase === "plan"
      ? lifecycle.kind === "plan"
      : Boolean(lifecycle.dependencyOrigin) || isNormalReview(lifecycle)) &&
      worker?.outcomeJob === "observe" &&
      fitsAuthorizedWorkflow(worker, grant, lifecycle) &&
      worker.jobs.length === 2 &&
      worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens === true)
      ? worker
      : null;
  }
  if (["code", "merge"].includes(grant.phase)) {
    return require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) &&
      worker?.outcomeJob === "observe" &&
      fitsAuthorizedWorkflow(worker, grant, lifecycle) &&
      worker.jobs.length === 2 &&
      ["stage", "observe"].every((key) =>
        worker.jobs.some(
          (job) =>
            job.key === key && job.recordsTokens === (key === "stage" && grant.phase === "code")
        )
      )
      ? worker
      : null;
  }
  return worker?.outcomeJob === "observe" &&
    fitsAuthorizedWorkflow(worker, grant, lifecycle) &&
    worker.jobs.length === 2 &&
    ["stage", "observe"].every((key) =>
      worker.jobs.some(
        (job) =>
          job?.key === key &&
          (!lifecycle.observationTrial || job.timeoutMinutes === 2) &&
          job.recordsTokens === false
      )
    )
    ? worker
    : null;
}

function fitsAuthorizedWorkflow(worker, grant, lifecycle) {
  if (
    !c.exact(worker, [
      "workflowId",
      "rulesetId",
      "repositoryId",
      "actorId",
      "workflowBlob",
      "jobs",
      ...(c.record(worker) && Object.hasOwn(worker, "outcomeJob") ? ["outcomeJob"] : []),
    ]) ||
    ![worker.workflowId, worker.rulesetId, worker.repositoryId, worker.actorId].every(numericId) ||
    !c.stringMatch(c.SHA, worker.workflowBlob) ||
    !Array.isArray(worker.jobs) ||
    grant.identity.workflowPath !== STAGE_WORKFLOW
  )
    return false;
  const planned = lifecycle.runnerBudget.profile.jobs[grant.phase];
  if (
    worker.jobs.length !== planned.length ||
    new Set(worker.jobs.map((job) => job?.key)).size !== planned.length
  )
    return false;
  if (
    Object.hasOwn(worker, "outcomeJob") &&
    (planned.length < 2 ||
      !planned.some(
        ({ key, recordsTokens }) => key === worker.outcomeJob && recordsTokens === false
      ))
  )
    return false;
  return worker.jobs.every((job) => {
    if (!c.exact(job, ["key", "timeoutMinutes", "cleanupMs", "recordsTokens"])) return false;
    const limit = planned.find(({ key }) => key === job.key);
    return (
      limit &&
      Number.isSafeInteger(job.timeoutMinutes) &&
      job.timeoutMinutes > 0 &&
      Number.isSafeInteger(job.cleanupMs) &&
      job.cleanupMs > 0 &&
      job.timeoutMinutes <= limit.timeoutMinutes &&
      job.cleanupMs <= limit.cleanupMs &&
      job.recordsTokens === limit.recordsTokens
    );
  });
}

async function pendingGrant(store, grantId, allowStopped = false) {
  const snapshot = await store.read();
  if (snapshot.legacy || (!allowStopped && snapshot.state.stopped)) return hold("FACTORY_STOPPED");
  const intent = snapshot.state.stageIntent;
  if (!intent || intent.grantId !== grantId) return hold("HOLD_STAGE_INTENT");
  const { lifecycle } = await store.load(intent.lifecycleId, snapshot);
  const grant = lifecycle.runnerBudget?.grants[grantId];
  if (
    lifecycle.status !== "queued" ||
    lifecycle.phase !== intent.phase ||
    grant?.status !== "reserved" ||
    grant.run !== null ||
    grant.identity.head !== lifecycle.head
  )
    return hold("HOLD_STAGE_CHANGED");
  return { ok: true, snapshot, intent, lifecycle, grant };
}

async function currentMainMatches(api, head) {
  const main = await read(api, "/branches/main");
  return main?.protected === true && main.commit?.sha === head;
}

async function currentRepositoryMatches(api, repositoryId) {
  const repository = await api.request("GET", ROOT);
  if (repository?.private === true)
    throw Object.assign(Error("Paid runner path"), { code: "PAID_PATH_FORBIDDEN" });
  return publicRepository(repository, repositoryId);
}

function observationTrialTagPolicy(lifecycle) {
  if (
    lifecycle?.kind !== "ticket" ||
    lifecycle.runnerBudget?.profile?.scope !== "observation-trial"
  )
    return null;
  const policy = parseObservationTrialPolicy(lifecycle.observationTrial);
  return policy?.repositoryId === "1453935262" && policy.controllerSha === lifecycle.head
    ? policy
    : null;
}

async function immutableStageTag(
  api,
  workflowSha,
  rulesetId,
  { trialPolicy, ordinary = false, requireReviewedOwner = false } = {}
) {
  const tag = stageTag(workflowSha);
  const ref = "refs/tags/" + tag;
  const [pointer, protection] = await Promise.all([
    read(api, "/git/ref/tags/" + tag),
    read(api, "/rulesets/" + rulesetId),
  ]);
  const filter = protection?.conditions?.ref_name;
  const protectedTag =
    pointer?.ref === ref &&
    pointer.object?.type === "commit" &&
    pointer.object.sha === workflowSha &&
    protection?.id === Number(rulesetId) &&
    protection.target === "tag" &&
    protection.source_type === "Repository" &&
    protection.source === REPOSITORY &&
    protection.enforcement === "active" &&
    Array.isArray(filter?.exclude) &&
    filter.exclude.length === 0 &&
    Array.isArray(filter.include) &&
    filter.include.length === 1 &&
    [ref, "refs/tags/factory-stage-*"].includes(filter.include[0]) &&
    Array.isArray(protection.rules) &&
    ["update", "deletion"].every((type) => protection.rules.some((rule) => rule?.type === type));
  if (!protectedTag) return false;
  const listsBypass = Object.hasOwn(protection, "bypass_actors");
  if (listsBypass && (!Array.isArray(protection.bypass_actors) || protection.bypass_actors.length))
    return false;
  if (ordinary)
    return listsBypass || (!requireReviewedOwner && rulesetId === trialRulesetId &&
      matchesTrialTagRuleset(protection));
  if (!trialPolicy && !requireReviewedOwner) return listsBypass;
  // Only protected trial callers may use this owner-reviewed record when GitHub
  // omits the list. The off-runner quota gate still requires the live full list.
  return (
    (!requireReviewedOwner || listsBypass) &&
    rulesetId === trialRulesetId &&
    trialPolicy?.controllerSha === workflowSha &&
    trialPolicy.repositoryId === "1453935262" &&
    serializeObservationTrialPolicy(trialPolicy) !== null &&
    matchesTrialTagRuleset(protection)
  );
}

async function withdrawArmedIntent({ store, snapshot, intent, lifecycleDigest, reason }) {
  // The caller must be the same sender and must still be before its first POST.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!matchesPendingStage(snapshot, intent, lifecycleDigest)) break;
    const disposition = snapshot.state.stopped ? "OWNER_STOP" : reason;
    if (!disposition) break;
    const proof = Object.freeze({});
    unsentWeeklyDispatches.set(proof, {
      store,
      data: { reason: disposition, intent: structuredClone(intent), lifecycleDigest },
    });
    const { MANUAL_PILOT_ISSUE, REBASE_ID } = require("./manual-v3-pilot.cjs");
    if (!snapshot.state.stopped &&
        snapshot.state.sources?.["issue:" + MANUAL_PILOT_ISSUE] === intent.lifecycleId &&
        snapshot.state.mutations?.[REBASE_ID]?.lifecycleId === intent.lifecycleId) {
      try {
        await store.parkManualDispatch({ expectedRef: snapshot.ref, unsentDispatch: proof });
        return hold("HOLD_MANUAL_DISPATCH_DEFERRED");
      } catch (error) {
        const transient = error?.name === "TimeoutError" || [500, 502, 503, 504].includes(error?.status) ||
          ["REF_CONFLICT", "ECONNRESET", "ETIMEDOUT"].includes(error?.cause?.code ?? error?.code);
        if (attempt || !transient) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
        // A failed ledger write may already have landed. Retry once only
        // after re-reading the exact same marked intent at the loop head.
        snapshot = await store.read();
        continue;
      }
    }
    const withdrawn = await reconcileUnsentStage({
      store,
      snapshot,
      reason: disposition,
      unsentDispatch: proof,
    });
    if (withdrawn.reason !== "HOLD_STAGE_CHANGED") return withdrawn;
    snapshot = await store.read();
  }
  return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
}

function createStageTransport({ lookupWorker = installedWorker, now = Date.now } = {}) {
  async function inspectPending({ store, api, grantId, runId }, newlySent = false) {
    if (!numericId(runId)) return hold("HOLD_STAGE_RUN_PROVENANCE");
    try {
      const pending = await pendingGrant(store, grantId, true);
      if (!pending.ok) return pending;
      const { lifecycle, intent, grant } = pending;
      if (!validDispatch(intent.dispatch)) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      const run = { ...grant.identity, runId, runAttempt: 1 };
      const readAttempt = () => read(api, attemptPath(runId));
      const metadata = newlySent
        ? await readDispatchedRun(readAttempt, {
            runId, mark: intent.dispatch, sha: run.workflowSha, title: runTitle(intent.dispatch.nonce),
            workflowName: "Factory lifecycle stage", workflowPath: STAGE_WORKFLOW,
          })
        : await readAttempt();
      if (!matchesStageRun(metadata, run, intent.dispatch))
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      const lifecycleDigest = c.hash(lifecycle);
      const fresh = await store.read();
      if (!matchesPendingStage(fresh, intent, lifecycleDigest)) return hold("HOLD_STAGE_CHANGED");
      return {
        ok: true,
        run,
        dispatch: intent.dispatch,
        lifecycleDigest,
        terminal: metadata.status === "completed",
        stopped: fresh.state.stopped,
      };
    } catch {
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }

  async function findPendingAttempt({ store, api, grantId, withinDeadline = () => true }) {
    try {
      const pending = await pendingGrant(store, grantId, true);
      if (!pending.ok) return pending;
      const { lifecycle, intent, grant } = pending;
      if (!validDispatch(intent.dispatch)) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      if (!withinDeadline()) return hold("HOLD_STAGE_RUN_UNAVAILABLE");
      const since = new Date(Math.floor(Date.parse(intent.dispatch.requestedAt) / 1000) * 1000);
      const query = new URLSearchParams({
        event: "workflow_dispatch",
        head_sha: grant.identity.workflowSha,
        created: ">=" + since.toISOString().replace(".000Z", "Z"),
        per_page: "100",
      });
      const route = "/actions/workflows/" + intent.dispatch.workflowId + "/runs?" + query;
      const { value: result, link } =
        typeof api.readPage === "function"
          ? await api.readPage(ROOT + route)
          : { value: await read(api, route), link: null };
      // The bounded list is a discovery hint. Only an exact attempt can authorize action.
      if (
        link !== null ||
        !Array.isArray(result?.workflow_runs) ||
        result.workflow_runs.length > 100 ||
        result.total_count !== result.workflow_runs.length
      )
        return hold("HOLD_STAGE_INVENTORY_INCOMPLETE");
      const matches = result.workflow_runs.filter(
        (run) => run?.display_title === runTitle(intent.dispatch.nonce)
      );
      if (!matches.length) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      if (matches.length !== 1) return hold("HOLD_STAGE_DISPATCH_AMBIGUOUS");
      if (!withinDeadline()) return hold("HOLD_STAGE_RUN_UNAVAILABLE");
      const inspected = await inspectPending({ store, api, grantId, runId: String(matches[0].id) });
      if (!inspected.ok) return inspected;
      if (
        !same(inspected.dispatch, intent.dispatch) ||
        inspected.lifecycleDigest !== c.hash(lifecycle)
      )
        return hold("HOLD_STAGE_CHANGED");
      return { ...inspected, intent };
    } catch {
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }

  async function reconcile(input, newlySent = false) {
    try {
      const inspected = await inspectPending(input, newlySent);
      if (!inspected.ok) return inspected;
      if (inspected.stopped) return hold("FACTORY_STOPPED");
      if (input.canBind?.() === false) return hold("HOLD_OBSERVATION_TRIAL");
      if (input.requireTerminal === true && !inspected.terminal)
        return hold("HOLD_STAGE_RUN_PENDING");
      return await bindStage({
        store: input.store,
        grantId: input.grantId,
        run: inspected.run,
        dispatch: inspected.dispatch,
        expectedRootDigest: inspected.lifecycleDigest,
      });
    } catch {
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }

  async function preflight({ api, lifecycle, grant, env, services, state, store, snapshot }) {
    if (env?.FACTORY_LIFECYCLE_MODE !== "runner-time") return hold("HOLD_STAGE_MODE");
    const observationRepair = require("./observation-repair.cjs");
    if (!observationRepair.trialParentAllows(lifecycle, env, now()))
      return hold("HOLD_OBSERVATION_TRIAL");
    try {
      const paused = state && c.providerPauseReason(state, grant.phase, now(), lifecycle);
      if (paused) return hold(paused);
      if (isFunctionalLifecycle(lifecycle) && env.CLAUDE_CODE_OAUTH_TOKEN)
        return hold("PAID_PATH_FORBIDDEN");
      const worker = lookupWorker({ lifecycle, grant });
      if (grant.phase !== lifecycle.phase || !fitsAuthorizedWorkflow(worker, grant, lifecycle))
        return hold("HOLD_STAGE_WORKFLOW_AUTHORITY");
      const scopedCode = grant.phase === "code" &&
        lifecycle.reason === require("./pilot-runtime-scope.cjs").heldCodeQueuedReason;
      if (
        ["code", "review"].includes(grant.phase) &&
        require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) &&
        (require("./manual-v3-pilot.cjs").manualPilotMode(env) || scopedCode ||
          require("./qualification-exercise.cjs").forEnv(env).pinned(env) ||
          !require("./runtime-authority.cjs").installedRoleCapability(grant.phase)) &&
        !(await require("./pilot-stage.cjs").authorizedFirstPassStage({
          store, snapshot, services,
          checkpoint: lifecycle.runnerBudget.grants[grant.identity.requestKey]
            ? "armed"
            : "preview",
          lifecycle,
          state,
          grant,
          env,
          controllerSha: grant.identity.workflowSha,
          now: now(),
        }))
      )
        return hold("HOLD_RUNTIME_CAPABILITY");
      if (
        env.FACTORY_METERED_COMPLETION === "reserved" ||
        lifecycle.runnerBudget.profile.jobs.completion
      ) {
        const receiver = await require("./metered-completion.cjs").preflightCompletion({
          api,
          lifecycle,
          identity: grant.identity,
          env,
          worker,
          allowTrialRuleset: true,
        });
        if (!receiver.ok) return receiver;
      }
      if (env?.FACTORY_CLAUDE_RUNTIME !== lifecycle.runnerBudget.profile.runtime)
        return hold("HOLD_COST_CONFIGURATION");
      assertObservationStageCost({ env, services, lifecycle, now: now() });

      const workflowSha = grant.identity.workflowSha;
      const [workflow, contents, repositoryMatches] = await Promise.all([
        read(api, "/actions/workflows/" + worker.workflowId),
        read(api, "/contents/" + STAGE_WORKFLOW + "?ref=" + workflowSha),
        currentRepositoryMatches(api, worker.repositoryId),
      ]);
      if (
        !repositoryMatches ||
        workflow?.id !== Number(worker.workflowId) ||
        workflow.path !== STAGE_WORKFLOW ||
        workflow.state !== "active" ||
        contents?.type !== "file" ||
        contents.path !== STAGE_WORKFLOW ||
        contents.sha !== worker.workflowBlob ||
        !(await currentMainMatches(api, workflowSha)) ||
        !(await immutableStageTag(api, workflowSha, worker.rulesetId, {
          trialPolicy: observationTrialTagPolicy(lifecycle),
          ordinary: require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) || qualificationLifecycle(lifecycle),
        }))
      )
        return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");

      assertObservationStageCost({ env, services, lifecycle, now: now() });
      return { ok: true, worker };
    } catch (error) {
      if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
        return hold(error.code);
      return hold("HOLD_STAGE_WORKFLOW_UNAVAILABLE");
    }
  }

  async function dispatch({ store, api, grantId, env, services, observationFetch, pickupProof }) {
    if (env?.FACTORY_LIFECYCLE_MODE !== "runner-time") return hold("HOLD_STAGE_MODE");
    let armed = false;
    let recoverableArm;
    let postStarted = false;
    try {
      const pending = await pendingGrant(store, grantId);
      if (!pending.ok) return pending;
      const { snapshot, intent, lifecycle, grant } = pending;
      if (intent.dispatch) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      const manual = require("./manual-v3-pilot.cjs").manualPilotRebased(snapshot.state, lifecycle);
      const exercise = require("./qualification-exercise.cjs").forEnv(env);
      const checking = require("./qualification-exercise.cjs").reservedId(lifecycle.id);
      if ((checking || exercise.pinned(env)) &&
          (!checking || !exercise.claimInMode(env, lifecycle, grantId) ||
           !await require("./stage-pickup.cjs").stagedPickupCurrent({ proof: pickupProof, store, api, env, snapshot })))
        return hold("HOLD_QUALIFICATION_SCOPE");
      const observationRepair = require("./observation-repair.cjs");
      if (!observationRepair.trialParentAllows(lifecycle, env, now()))
        return lifecycle.observationTrial
          ? reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" })
          : hold("HOLD_OBSERVATION_TRIAL");
      const checked = await preflight({
        api, store, snapshot,
        lifecycle,
        grant,
        env,
        services,
        state: snapshot.state,
      });
      const weekly = lifecycle.kind === "plan";
      const functional = isFunctionalLifecycle(lifecycle);
      const observation = Boolean(lifecycle.observationOrigin);
      const scopedRepair = lifecycle.featureOrigin || lifecycle.functionalOrigin || observation;
      const dependency = Boolean(lifecycle.dependencyOrigin);
      const reviewEvidence = () =>
        require("./dependency-stage.cjs").dependencyReviewEvidence({
          api,
          store,
          lifecycle,
          env,
        });
      if (functional && env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true")
        return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
      if (qualificationLifecycle(lifecycle)) {
        const qualification = readQualification(env);
        if (!qualificationMatches(qualification, lifecycle.head, now()) ||
            qualificationSource(qualification).sourceKey !== lifecycle.sourceKey)
          return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
      }
      if (weekly && (checked.ok || checked.reason === "HOLD_STAGE_WORKFLOW_PROVENANCE")) {
        const matches = await weeklyMainMatches(api, lifecycle.head);
        if (matches === false || !currentPlanWeek(lifecycle.sourceKey, now()))
          return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_CHANGED" });
        if (matches !== true) return hold("HOLD_WEEKLY_PLAN_HEAD");
      }
      if (!checked.ok && (manual || checking)) return checked;
      if (!checked.ok)
        return dependency || observation || checked.reason === "HOLD_COMPLETION_WORKFLOW_AUTHORITY"
          ? reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" })
          : checked;
      const dependencyReviewProof = dependency ? await reviewEvidence() : null;
      if (dependency && !dependencyReviewProof.ok)
        return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
      const repairReason = async () => {
        try {
          if (observation) {
            return (await observationRepair.verifySource({
              api,
              lifecycle,
              env,
              services,
              now,
              fetch: observationFetch,
            }))
              ? null
              : "SOURCE_EVIDENCE_UNAVAILABLE";
          }
          if (
            (lifecycle.functionalOrigin
              ? env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true"
              : env.FACTORY_FEATURE_MODE !== "live") ||
            (await require("./feature-priority.cjs").productionIncident(api))
          )
            return lifecycle.functionalOrigin
              ? "SOURCE_EVIDENCE_UNAVAILABLE"
              : "WEEKLY_FEATURE_DEFERRED";
          const issue = await read(api, "/issues/" + lifecycle.issue);
          if (!issue) return "SOURCE_EVIDENCE_UNAVAILABLE";
          const { acceptedTicketIssue } = require("./feature-origin.cjs");
          return (await acceptedTicketIssue({ api, store, lifecycle, issue })) &&
            !(await require("./controller.cjs").drillIssueReason(api, issue))
            ? null
            : "SOURCE_EVIDENCE_CHANGED";
        } catch {
          return "SOURCE_EVIDENCE_UNAVAILABLE";
        }
      };
      const observationGuard = observation
        ? observationRepair.pickupGuard({
            store,
            api,
            proof: pickupProof,
            lifecycle,
            env,
            services,
            fetch: observationFetch,
          })
        : null;
      if (observation && !observationGuard)
        return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
      const { worker } = checked;
      const workflowSha = grant.identity.workflowSha;
      const { readHandoff, handoffTriageRunway } = require("./ordinary-handoff.cjs");
      const handoff = readHandoff(env);
      const qualifying = qualificationLifecycle(lifecycle);
      const hasRunway = () => manual || checking
        ? now() < require("./manual-pilot-renewal.cjs").manualStartDeadline(lifecycle, services?.validUntil)
        : qualifying
        ? qualificationRunway(readQualification(env), lifecycle.runnerBudget.profile, now(), Date.parse(services?.validUntil))
        : !handoff || handoff.successor !== lifecycle.issue || lifecycle.phase !== "triage" ||
          handoffTriageRunway(handoff, lifecycle, now(), Date.parse(services.validUntil));
      if (!hasRunway()) return hold("HOLD_SUPERVISION_WINDOW");

      const marker = {
        workflowId: worker.workflowId,
        repositoryId: worker.repositoryId,
        actorId: worker.actorId,
        workflowBlob: worker.workflowBlob,
        nonce: randomBytes(32).toString("hex"),
        requestedAt: new Date(now()).toISOString(),
      };
      const stageIntent = { ...intent, dispatch: marker };
      const lifecycleDigest = c.hash(lifecycle);
      // The ledger update may succeed without a response. Only a readback
      // matching this sender's nonce can recover it before the workflow POST.
      if (dependency || observation || qualifying || manual || checking)
        recoverableArm = { intent: stageIntent, lifecycleDigest };
      let claim, unsent;
      try {
        claim = await store.mutateLifecycle(
          {
            expectedRef: snapshot.ref,
            id: lifecycle.id,
            mutationId: manual
              ? require("./manual-pilot-renewal.cjs").manualDispatchSlot(snapshot.state, grantId).dispatch
              : "stage-dispatch:" + c.hash(grantId),
            ...(observationGuard ? { observationGuard } : {}),
            ...(!observation && scopedRepair
              ? {
                  beforeFeatureDispatch: async () => {
                    unsent = await repairReason();
                    if (unsent) c.fail("Issue origin is no longer eligible", unsent);
                  },
                }
              : {}),
          },
          () => ({
            lifecycle,
            stageIntent,
            ...(dependencyReviewProof ? { dependencyReviewProof } : {}),
          })
        );
      } catch (error) {
        if (
          (dependency && error?.code === "HOLD_DEPENDENCY_REVIEW_EVIDENCE") ||
          (observation &&
            ["HOLD_OBSERVATION_REPAIR", "HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(
              error?.code
            ))
        )
          return reconcileUnsentStage({ store, snapshot, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
        if (unsent && error?.code === unsent)
          return reconcileUnsentStage({ store, snapshot, reason: unsent });
        throw error;
      }
      if (claim.replayed) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      armed = true;
      const [sameMain, sameTag, sameRepo] = await Promise.all([
        weekly || functional || lifecycle.functionalOrigin || observation
          ? weeklyMainMatches(api, workflowSha)
          : currentMainMatches(api, workflowSha),
        immutableStageTag(api, workflowSha, worker.rulesetId, {
          trialPolicy: observationTrialTagPolicy(lifecycle),
          ordinary: require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) || qualificationLifecycle(lifecycle),
        }),
        currentRepositoryMatches(api, worker.repositoryId),
      ]);
      let lateReason = scopedRepair ? await repairReason() : null;
      if (observation && !lateReason && (!sameMain || !sameTag || !sameRepo))
        lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
      if (lifecycle.functionalOrigin && !lateReason) {
        const protectedMain = await weeklyMainMatches(api, workflowSha);
        if (sameMain === false || protectedMain === false) lateReason = "WORKFLOW_REVISION_CHANGED";
        else if (sameMain === null || protectedMain === null)
          lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        else {
          try {
            if (await require("./feature-priority.cjs").productionIncident(api))
              lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
            else {
              const issue = await read(api, "/issues/" + lifecycle.issue);
              const { readyCandidate } = require("./functional-finding.cjs");
              if (!issue) lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
              else if (
                !readyCandidate(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER)) ||
                issue.number !== lifecycle.issue ||
                require("./controller.cjs").criteriaHash(issue) !== lifecycle.criteriaHash
              )
                lateReason = "SOURCE_EVIDENCE_CHANGED";
            }
          } catch {
            lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
          }
        }
      }
      if (weekly) {
        if (sameMain === false) lateReason = "SOURCE_EVIDENCE_CHANGED";
        else if (sameMain === null) lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        else {
          try {
            if (
              env.FACTORY_FEATURE_MODE !== "live" ||
              (await require("./feature-priority.cjs").productionIncident(api))
            )
              lateReason = "WEEKLY_PLAN_DEFERRED";
          } catch {
            lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
          }
          if (!lateReason) {
            const current = await weeklyMainMatches(api, workflowSha);
            if (current === false) lateReason = "SOURCE_EVIDENCE_CHANGED";
            if (current === null) lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
          }
        }
      }
      if (functional) {
        try {
          if (
            env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
            (await require("./feature-priority.cjs").productionIncident(api))
          )
            lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
          const current = await weeklyMainMatches(api, lifecycle.head);
          if (sameMain === false || current === false) lateReason = "SOURCE_EVIDENCE_CHANGED";
          else if (current === null || sameMain === null)
            lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        } catch {
          lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        }
      }
      if (
        dependency &&
        (env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
          !sameMain ||
          !sameTag ||
          !sameRepo ||
          !(await reviewEvidence()).ok)
      )
        lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
      let fresh = await store.read();
      if (
        lifecycle.observationTrial &&
        !lateReason &&
        !fresh.state.stopped &&
        matchesPendingStage(fresh, stageIntent, lifecycleDigest)
      ) {
        lateReason = await repairReason();
        if (!lateReason) {
          const [current, releaseMatches] = await Promise.all([
            store.read(),
            observationRepair.verifyCurrentTrialRelease(lifecycle, observationFetch),
          ]);
          fresh = current;
          if (!releaseMatches) lateReason = "SOURCE_EVIDENCE_CHANGED";
        }
      }
      if (!observationRepair.trialParentAllows(lifecycle, env, now()))
        lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
      if (functional && lifecycleFunctionalSource(lifecycle, now())?.sourceKey !== lifecycle.sourceKey)
        lateReason = "SOURCE_EVIDENCE_CHANGED";
      if (weekly && !currentPlanWeek(lifecycle.sourceKey, now()))
        lateReason = "SOURCE_EVIDENCE_CHANGED";
      if ((dependency || observation) && !lateReason && !fresh.state.stopped) {
        if (c.providerPauseReason(fresh.state, grant.phase, now(), lifecycle))
          lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        try {
          assertObservationStageCost({ env, services, lifecycle, now: now() });
        } catch {
          lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
        }
      }
      if ((manual || checking) && (!sameMain || !sameTag || !sameRepo || env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
          c.providerPauseReason(fresh.state, grant.phase, now(), lifecycle)))
        lateReason = "SOURCE_EVIDENCE_UNAVAILABLE";
      if (
        (weekly || functional || scopedRepair || dependency || manual || checking) &&
        (lateReason || fresh.state.stopped) &&
        matchesPendingStage(fresh, stageIntent, lifecycleDigest)
      ) {
        return await withdrawArmedIntent({
          store,
          snapshot: fresh,
          intent: stageIntent,
          lifecycleDigest,
          reason: lateReason,
        });
      }
      if (
        !sameMain ||
        !sameTag ||
        !sameRepo ||
        env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
        fresh.state.stopped ||
        (weekly && !currentPlanWeek(lifecycle.sourceKey, now())) ||
        !matchesPendingStage(fresh, stageIntent, lifecycleDigest)
      )
        return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      if (!dependency) {
        const paused = c.providerPauseReason(fresh.state, grant.phase, now(), lifecycle);
        if (paused) return hold(paused);
        assertObservationStageCost({ env, services, lifecycle, now: now() });
      }
      if (lifecycle.observationTrial && !observationRepair.trialParentAllows(lifecycle, env, now()))
        return withdrawArmedIntent({
          store,
          snapshot: fresh,
          intent: stageIntent,
          lifecycleDigest,
          reason: "SOURCE_EVIDENCE_CHANGED",
        });
      if (lifecycle.runnerBudget.profile.jobs.completion) {
        const receiver = await require("./metered-completion.cjs").preflightCompletion({
          api,
          lifecycle,
          identity: grant.identity,
          env,
          worker: checked.worker,
          allowTrialRuleset: true,
        });
        if (!receiver.ok)
          return await withdrawArmedIntent({
            store,
            snapshot: fresh,
            intent: stageIntent,
            lifecycleDigest,
            reason: "SOURCE_EVIDENCE_UNAVAILABLE",
          });
        const latest = await store.read();
        if (!matchesPendingStage(latest, stageIntent, lifecycleDigest))
          return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
        if (latest.state.stopped)
          return await withdrawArmedIntent({
            store,
            snapshot: latest,
            intent: stageIntent,
            lifecycleDigest,
            reason: "OWNER_STOP",
          });
        if (lifecycle.observationTrial) {
          const dispatchTime = now();
          if (!observationRepair.trialParentAllows(lifecycle, env, dispatchTime))
            return await withdrawArmedIntent({
              store,
              snapshot: latest,
              intent: stageIntent,
              lifecycleDigest,
              reason: "SOURCE_EVIDENCE_CHANGED",
            });
          assertObservationStageCost({ env, services, lifecycle, now: dispatchTime });
        }
      }
      if (handoff || qualifying || manual || checking) {
        const latest = await store.read();
        if (!matchesPendingStage(latest, stageIntent, lifecycleDigest))
          return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
        if (!(await require("./stage-pickup.cjs").stagedPickupCurrent({ proof: pickupProof, store, api, env, snapshot: latest })) ||
            !hasRunway())
          return await withdrawArmedIntent({ store, snapshot: latest, intent: stageIntent, lifecycleDigest,
            reason: latest.state.stopped ? "OWNER_STOP" : "SOURCE_EVIDENCE_CHANGED" });
      }
      postStarted = true;
      const response = await api.request(
        "POST",
        ROOT + "/actions/workflows/" + marker.workflowId + "/dispatches",
        {
          ref: "refs/tags/" + stageTag(workflowSha),
          return_run_details: true,
          inputs: { controller_sha: workflowSha, grant_id: grantId, nonce: marker.nonce },
        },
        { retryQuota: false }
      );
      if (!Number.isSafeInteger(response?.workflow_run_id) || response.workflow_run_id < 1)
        return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      return reconcile({ store, api, grantId, runId: String(response.workflow_run_id) }, true);
    } catch (error) {
      if (recoverableArm && !postStarted) {
        try {
          const snapshot = await store.read();
          if (matchesPendingStage(snapshot, recoverableArm.intent, recoverableArm.lifecycleDigest))
            return await withdrawArmedIntent({
              store,
              snapshot,
              ...recoverableArm,
              reason: "SOURCE_EVIDENCE_UNAVAILABLE",
            });
        } catch {
          return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
        }
      }
      if (armed) return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
      if (
        [
          "HOLD_COST_CONFIGURATION",
          "PAID_PATH_FORBIDDEN",
          "QUOTA_RESET_UNKNOWN",
          "PROVIDER_QUOTA_EXHAUSTED",
        ].includes(error?.code)
      )
        return hold(error.code);
      return hold(
        error?.code === "REF_CONFLICT" ? "HOLD_STAGE_CHANGED" : "HOLD_STAGE_WORKFLOW_UNAVAILABLE"
      );
    }
  }

  async function authorize({
    store,
    api,
    inputs,
    env,
    services,
    dependencyAccountingCI,
    observationFetch,
    waitForTriageRun = false,
  }) {
    if (
      !c.exact(inputs, ["grant_id", "controller_sha", "nonce"]) ||
      !c.stringMatch(c.MUTATION, inputs.grant_id) ||
      !c.stringMatch(c.SHA, inputs.controller_sha) ||
      !c.stringMatch(c.DIGEST, inputs.nonce) ||
      env?.GITHUB_REPOSITORY !== REPOSITORY ||
      env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      !numericId(env.GITHUB_RUN_ID)
    )
      return hold("HOLD_STAGE_RUN_PROVENANCE");
    const ref = "refs/tags/" + stageTag(inputs.controller_sha);
    if (
      env.GITHUB_REF !== ref ||
      env.GITHUB_WORKFLOW_REF !== REPOSITORY + "/" + STAGE_WORKFLOW + "@" + ref ||
      env.GITHUB_SHA !== inputs.controller_sha ||
      env.GITHUB_WORKFLOW_SHA !== inputs.controller_sha
    )
      return hold("HOLD_STAGE_RUN_PROVENANCE");
    try {
      const snapshot = await store.read();
      if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
      const [owner] = Object.values(snapshot.state.activeTickets);
      if (!owner) {
        const intent = snapshot.state.stageIntent;
        return hold(
          intent?.grantId === inputs.grant_id &&
            validDispatch(intent.dispatch) &&
            intent.dispatch.nonce === inputs.nonce &&
            intent.dispatch.actorId === env.GITHUB_ACTOR_ID
            ? "HOLD_STAGE_BIND_PENDING"
            : "HOLD_STAGE_INTENT"
        );
      }
      const marker = owner.dispatch;
      if (
        !validDispatch(marker) ||
        marker.nonce !== inputs.nonce ||
        marker.actorId !== env.GITHUB_ACTOR_ID ||
        owner.grantId !== inputs.grant_id ||
        owner.runId !== env.GITHUB_RUN_ID ||
        owner.runAttempt !== 1
      )
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
      const grant = lifecycle.runnerBudget?.grants[owner.grantId];
      if (
        lifecycle.status !== "running" ||
        grant?.status !== "reserved" ||
        grant.phase !== lifecycle.phase ||
        grant.run?.runId !== owner.runId ||
        grant.run.workflowSha !== inputs.controller_sha ||
        grant.run.head !== lifecycle.head
      )
        return hold("HOLD_STAGE_CHANGED");
      const worker = lookupWorker({ lifecycle, grant, dispatch: marker });
      if (
        !fitsAuthorizedWorkflow(worker, grant, lifecycle) ||
        ["workflowId", "repositoryId", "actorId", "workflowBlob"].some(
          (key) => worker[key] !== marker[key]
        )
      )
        return hold("HOLD_STAGE_WORKFLOW_AUTHORITY");
      const ordinary =
        ["code", "merge"].includes(grant.phase) &&
        require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle);
      if ((ordinary || qualificationLifecycle(lifecycle)) && !(await readWorkerBlob(api, grant.run, marker)))
        return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
      const raw = await read(api, attemptPath(owner.runId));
      if (!matchesStageRun(raw, grant.run, marker)) return hold("HOLD_STAGE_RUN_PROVENANCE");
      if (raw.status !== "in_progress") {
        const job = grant.phase === "triage" && worker.jobs.find(row => row.key === env.GITHUB_JOB);
        if (waitForTriageRun && raw.status !== "completed" && job?.recordsTokens === false)
          return { ...hold("HOLD_TRIAGE_RUN_METADATA_PENDING"), jobTimeoutMs: job.timeoutMinutes * 60_000 };
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      }
      if (
        !(await require("./observation-repair.cjs").verifyTrialChild({
          api,
          lifecycle,
          env,
          now,
          fetch: observationFetch,
        }))
      )
        return hold("HOLD_OBSERVATION_TRIAL");
      if (lifecycle.kind === "plan") {
        if ((await weeklyMainMatches(api, lifecycle.head)) !== true)
          return hold("HOLD_WEEKLY_PLAN_HEAD");
        if (!(await readWorkerBlob(api, grant.run, marker)))
          return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
      }
      if (
        isFunctionalLifecycle(lifecycle) &&
        ((await weeklyMainMatches(api, lifecycle.head)) !== true ||
          !(await readWorkerBlob(api, grant.run, marker)))
      )
        return hold("HOLD_FUNCTIONAL_SOURCE");
      if (
        (lifecycle.featureOrigin || lifecycle.functionalOrigin || lifecycle.observationOrigin) &&
        grant.phase !== "triage"
      ) {
        const issue = await read(api, "/issues/" + lifecycle.issue);
        if (
          !(await require("./feature-origin.cjs").acceptedTicketIssue({
            api,
            store,
            lifecycle,
            issue,
          }))
        )
          return hold("HOLD_FEATURE_ADMISSION");
      }
      let dependencyCI;
      if (
        dependencyAccountingCI !== undefined &&
        (!lifecycle.dependencyOrigin || !["stage", "observe"].includes(env.GITHUB_JOB))
      )
        return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
      if (lifecycle.dependencyOrigin) {
        if (!(await readWorkerBlob(api, grant.run, marker)))
          return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
        const dependency = require("./dependency-stage.cjs");
        if (dependencyAccountingCI !== undefined) {
          if (
            !dependency.enabled(env) ||
            env.FACTORY_GITHUB_APP_SLUG !== lifecycle.dependencyOrigin.appSlug ||
            env.GITHUB_WORKFLOW_SHA !== lifecycle.dependencyOrigin.base ||
            !(await dependency.settledDependencyReviewCI(
              api,
              snapshot,
              lifecycle,
              dependencyAccountingCI
            ))
          )
            return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
          dependencyCI = {
            runId: dependencyAccountingCI.runId,
            runAttempt: dependencyAccountingCI.runAttempt,
          };
        } else {
          const ci = await dependency.dependencyReviewEvidence({ api, store, lifecycle, env });
          if (!ci.ok) return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
          dependencyCI = { runId: ci.runId, runAttempt: ci.runAttempt };
        }
      }
      let normalCI;
      if (isNormalReview(lifecycle)) {
        if (lifecycle.normalReviewGrantId !== owner.grantId)
          return hold("HOLD_NORMAL_REVIEW_EVIDENCE");
        if (!(await readWorkerBlob(api, grant.run, marker)))
          return hold("HOLD_STAGE_WORKFLOW_PROVENANCE");
        normalCI = await normalReviewEvidence({ api, store, lifecycle, env });
        if (!normalCI.ok) return normalCI;
      }
      const ownership = boundStageFingerprint(snapshot, owner.lifecycleId);
      const fresh = await store.read();
      if (fresh.legacy || fresh.state.stopped) return hold("FACTORY_STOPPED");
      if (!ownership || boundStageFingerprint(fresh, owner.lifecycleId) !== ownership)
        return hold("HOLD_STAGE_CHANGED");
      if (lifecycle.kind === "plan" && !currentPlanWeek(lifecycle.sourceKey, now()))
        return hold("WEEKLY_PLAN_WINDOW_CLOSED");
      const paused = c.providerPauseReason(fresh.state, grant.phase, now(), lifecycle);
      if (paused && dependencyAccountingCI === undefined) return hold(paused);
      if (env.FACTORY_CLAUDE_RUNTIME !== lifecycle.runnerBudget.profile.runtime)
        return hold("HOLD_COST_CONFIGURATION");
      assertObservationStageCost({ env, services, lifecycle, now: now() });
      return {
        ok: true,
        lifecycleId: lifecycle.id,
        grantId: owner.grantId,
        head: lifecycle.head,
        phase: lifecycle.phase,
        ownership,
        ...(dependencyCI ? { dependencyCI } : {}),
        ...(normalCI ? { normalCI } : {}),
        ...(lifecycle.phase === "plan" ||
        ordinary ||
        isFunctionalLifecycle(lifecycle) ||
        lifecycle.dependencyOrigin ||
        normalCI
          ? { jobs: structuredClone(worker.jobs) }
          : {}),
      };
    } catch (error) {
      if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
        return hold(error.code);
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }

  async function readCompleted({ store, api, owner, planResult }, includeOutcome, pendingId) {
    if (
      !pendingId &&
      (!validDispatch(owner?.dispatch) || !numericId(owner.runId) || owner.runAttempt !== 1)
    )
      return hold("HOLD_STAGE_RUN_PROVENANCE");
    try {
      const snapshot = await store.read();
      if (
        snapshot.legacy ||
        (!pendingId && !same(snapshot.state.activeTickets[owner.lifecycleId], owner))
      )
        return hold("HOLD_STAGE_OWNER");
      if (pendingId && snapshot.state.stopped) return hold("FACTORY_STOPPED");
      const { lifecycle } = await store.load(pendingId ?? owner.lifecycleId, snapshot);
      let archive;
      if (pendingId) {
        const grantId = lifecycle.pendingDependencyReview;
        const releaseId = "stage-release:" + c.hash(grantId);
        const stopId = "stage-stop:" + c.hash([pendingId, grantId]);
        const id = snapshot.state.mutations[releaseId] ? releaseId : stopId;
        const pointer = snapshot.state.mutations[id];
        if (!grantId || pointer?.lifecycleId !== pendingId || pointer.operation !== "update")
          return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
        const record = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
        archive = record.dependencyReview;
        owner = archive?.owner;
        const corroborated =
          id === releaseId
            ? require("./stage-outcome-evidence.cjs").validCompletion(record.completion, owner) &&
              record.completion.outcome === "failed" &&
              record.completion.effectDigest === c.hash(archive)
            : archive?.quota === true &&
              owner &&
              validDispatch(owner.dispatch) &&
              record.interruption?.reason === "OWNER_STOP" &&
              record.interruption.grantId === owner.grantId &&
              record.interruption.runId === owner.runId &&
              record.interruption.runAttempt === owner.runAttempt &&
              record.interruption.evidenceDigest === archive.evidenceDigest &&
              record.interruption.dispatchDigest === c.hash(owner.dispatch) &&
              record.interruption.dependencyQuotaDigest === c.hash(archive);
        if (
          record.mutationId !== id ||
          record.operation !== "update" ||
          !same(record.lifecycle, lifecycle) ||
          archive?.recoverable !== true ||
          !corroborated ||
          owner?.lifecycleId !== pendingId ||
          owner.grantId !== grantId ||
          !c.stringMatch(c.DIGEST, archive.evidenceDigest) ||
          snapshot.state.activeTickets[pendingId]
        )
          return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
        if (!validDispatch(owner.dispatch) || !numericId(owner.runId) || owner.runAttempt !== 1)
          return hold("HOLD_STAGE_RUN_PROVENANCE");
      }
      const grant = lifecycle.runnerBudget?.grants[owner.grantId];
      const run = grant?.run;
      if (run?.runId !== owner.runId || run.runAttempt !== owner.runAttempt)
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      const observed = await readTerminalAttempt({
        api,
        lifecycle,
        grant,
        run,
        dispatch: owner.dispatch,
      });
      if (!observed.ok) return observed;
      const { evidence, raw, roster } = observed;
      if (
        archive &&
        (archive.evidenceDigest !== evidence.evidenceDigest ||
          archive.runConclusion !== raw.conclusion)
      )
        return hold("HOLD_STAGE_TERMINAL");
      const { jobs } = evidence;
      let witness = null,
        worker,
        verifiedWorker = false;
      if (includeOutcome) {
        worker = lookupWorker({ lifecycle, grant, dispatch: owner.dispatch });
        if (
          fitsAuthorizedWorkflow(worker, grant, lifecycle) &&
          worker.outcomeJob &&
          workerMatchesDispatch(worker, owner.dispatch)
        ) {
          try {
            if (await readWorkerBlob(api, run, owner.dispatch)) {
              verifiedWorker = true;
              witness = readOutcomeWitness({
                rawJob: roster.jobs.find(({ name }) => name === worker.outcomeJob),
                jobs,
                phase: lifecycle.phase,
                dependencyReview: require("./dependency-stage.cjs").isDependencyReview(lifecycle),
                runConclusion: raw.conclusion,
              });
            }
          } catch {
            // Exact terminal timing remains independently usable if the witness is unavailable.
          }
        }
      }
      let weeklyResult, weeklyResultReason, sourceCurrent;
      if (lifecycle.phase === "plan") weeklyResultReason = "HOLD_WEEKLY_PLAN_RESULT";
      if (lifecycle.phase === "plan") {
        const candidate = await readVerifiedWeeklyResult({
          api,
          candidate: planResult,
          lifecycle,
          grant,
          evidence,
          witness,
          worker,
        });
        if (candidate) {
          sourceCurrent = await weeklyMainMatches(api, lifecycle.head);
          weeklyResult = candidate;
          weeklyResultReason = undefined;
        }
      }
      const functional = includeOutcome && isFunctionalLifecycle(lifecycle);
      let functionalResult;
      if (functional && witness) {
        try {
          const observer = jobs.find(({ key }) => key === worker.outcomeJob);
          functionalResult = require("./stage-functional-browser.cjs").readFunctionalOutcome({
            log: await api.readJobLog(observer.jobId),
            lifecycle,
            evidence,
            witness,
          });
        } catch {
          // The timing proof still applies when the fixed-result log is unavailable.
        }
      }
      const reviewWorker =
        includeOutcome &&
        verifiedWorker &&
        require("./dependency-stage.cjs").isDependencyReview(lifecycle) &&
        worker.outcomeJob === "observe" &&
        worker.jobs.length === 2 &&
        worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens);
      if (
        archive?.outcomeDigest &&
        (!witness ||
          archive.outcome !== witness.outcome ||
          archive.outcomeDigest !== witness.outcomeDigest)
      )
        return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
      const dependencyResult = reviewWorker
        ? await readAuthenticatedDependencyReview({
            api,
            lifecycle,
            grant,
            evidence,
            witness,
            worker,
          })
        : null;
      const normalWorker =
        includeOutcome &&
        verifiedWorker &&
        normalReviewRoute(snapshot.state, lifecycle) &&
        lifecycle.normalReviewGrantId === owner.grantId &&
        worker.outcomeJob === "observe" &&
        worker.jobs.length === 2 &&
        worker.jobs.some(({ key, recordsTokens }) => key === "stage" && recordsTokens);
      const normalResult = normalWorker
        ? await readAuthenticatedNormalReview({ api, lifecycle, grant, evidence, witness, worker })
        : null;
      const failureUsage = normalWorker && !normalResult && raw.conclusion === "failure"
        ? await readAuthenticatedNormalReviewUsage({ api, lifecycle, grant, evidence, worker })
        : null;
      let codeResult;
      const codeStage =
        includeOutcome &&
        lifecycle.phase === "code" &&
        verifiedWorker &&
        require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle);
      if (codeStage && witness?.outcome === "passed") {
        try {
          const observer = jobs.find(({ key }) => key === worker.outcomeJob);
          codeResult = require("./stage-ticket-code.cjs").readCodeReceipt({
            lifecycle,
            grant,
            evidence,
            witness,
            publication: { state: snapshot.state, owner },
            dispatchNonce: owner.dispatch?.nonce,
            log: await api.readJobLog(observer.jobId),
          });
        } catch {
          // Keep the terminal timing available if the authenticated result is delayed.
        }
      }
      const ownership = boundStageFingerprint(snapshot, owner.lifecycleId);
      const fresh = await store.read();
      if (
        pendingId
          ? fresh.ref !== snapshot.ref || fresh.state.stopped
          : !ownership || boundStageFingerprint(fresh, owner.lifecycleId) !== ownership
      )
        return hold("HOLD_STAGE_CHANGED");
      if (!includeOutcome) return { ok: true, evidence };
      const unpublishedCode =
        codeStage &&
        !pendingId &&
        !fresh.state.stopped &&
        lifecycle.status === "running" &&
        ["reserved", "settled"].includes(grant.status) &&
        lifecycle.head === grant.identity.head &&
        !Object.values(fresh.state.nativeCI || {}).some(
          (route) => route.lifecycleId === lifecycle.id && route.publication?.grantId === owner.grantId
        );
      const unobservedFailure =
        unpublishedCode && !witness && terminalUnobservedProducerFailure({ raw, roster, evidence });
      if (unpublishedCode && (codeResult?.runnerTimeout === true || unobservedFailure)) {
        const codeTimeoutProof = Object.freeze({});
        codeTimeoutProofs.set(codeTimeoutProof, {
          store,
          data: { ref: fresh.ref, owner, evidence, result: codeResult ?? null, unobservedFailure },
        });
        return { ok: true, evidence, ref: fresh.ref, codeTimeoutProof };
      }
      if (unpublishedCode && require("./stage-ticket-code.cjs").isCodePublicationHold(codeResult?.publicationHold)) {
        const codeWithheldProof = Object.freeze({});
        codeWithheldProofs.set(codeWithheldProof, {
          store,
          data: { ref: fresh.ref, owner, evidence, result: codeResult },
        });
        return { ok: true, evidence, ref: fresh.ref, codeWithheldProof };
      }
      let codeProof, codeWaitProof;
      if (codeResult?.providerWait || codeResult?.bundle) {
        const proof = Object.freeze({});
        codeProofs.set(proof, {
          store,
          data: { ref: fresh.ref, owner, evidence, result: codeResult },
        });
        if (codeResult.providerWait) codeWaitProof = proof;
        else codeProof = proof;
      }
      if (codeWaitProof) return { ok: true, evidence, ref: fresh.ref, codeWaitProof };
      if (codeStage && witness?.outcome === "passed" && !codeProof)
        return { ...hold("HOLD_ORDINARY_CODE_RESULT"), evidence, ref: fresh.ref };
      const knownFailure = witness?.outcome === "failed" && !witness.dependencyQuota;
      if (pendingId && !dependencyResult && !(reviewWorker && knownFailure))
        return hold("DEPENDENCY_REVIEW_RECEIPT_PENDING");
      if (normalWorker && terminalRunConclusions.has(raw.conclusion)) {
        if (
          !normalResult &&
          jobs.every(({ conclusion }) => conclusion === "success") &&
          require("./normal-review-evidence.cjs").normalReviewQuotaWitness(witness)
        )
          return hold("HOLD_NORMAL_REVIEW_PROVIDER_RECEIPT");
        const normalReviewProof = Object.freeze({});
        normalReviewProofs.set(normalReviewProof, {
          store,
          api,
          data: { ref: fresh.ref, owner, evidence, result: normalResult, witness, failureUsage },
        });
        return { ok: true, evidence, ref: fresh.ref, normalReviewProof };
      }
      if (reviewWorker && terminalRunConclusions.has(raw.conclusion)) {
        const dependencyProof = Object.freeze({});
        const incomplete = dependencyResult
          ? null
          : {
              recoverable:
                (raw.conclusion === "success" || Boolean(witness?.dependencyQuota)) &&
                jobs.every(({ conclusion }) => conclusion === "success") &&
                !knownFailure,
              runConclusion: raw.conclusion,
              ...(witness?.dependencyQuota ? { quota: true } : {}),
              ...(witness
                ? { outcome: witness.outcome, outcomeDigest: witness.outcomeDigest }
                : {}),
            };
        dependencyReviewProofs.set(dependencyProof, {
          store,
          api,
          data: structuredClone({
            ref: fresh.ref,
            owner,
            result: dependencyResult,
            evidence,
            witness: dependencyResult ? witness : null,
            incomplete,
            late: Boolean(pendingId),
          }),
        });
        return { ok: true, evidence, ref: fresh.ref, dependencyProof };
      }
      if (
        functional &&
        verifiedWorker &&
        worker.outcomeJob === "observe" &&
        terminalRunConclusions.has(raw.conclusion)
      ) {
        const functionalProof = Object.freeze({});
        const incomplete = functionalResult
          ? null
          : {
              reason: "FUNCTIONAL_RESULT_UNAVAILABLE",
              runConclusion: raw.conclusion,
              evidenceDigest: evidence.evidenceDigest,
            };
        functionalReceiptProofs.set(functionalProof, {
          store,
          data: {
            ref: fresh.ref,
            owner,
            evidence,
            witness: functionalResult ? witness : null,
            result: functionalResult,
            incomplete,
          },
        });
        return { ok: true, evidence, ref: fresh.ref, functionalProof };
      }
      let weeklyProof;
      if (weeklyResult) {
        weeklyProof = Object.freeze({});
        weeklyReceiptProofs.set(weeklyProof, {
          store,
          api,
          data: {
            ref: fresh.ref,
            owner: structuredClone(owner),
            result: weeklyResult,
            evidence: structuredClone(evidence),
            witness: structuredClone(witness),
            sourceCurrent,
          },
        });
      }
      // These authorized trial jobs are read-only and can expire before their
      // observer runs. Exact timing still settles without asserting success.
      const trialFailure =
        includeOutcome && lifecycle.observationTrial && verifiedWorker && !witness
          ? {
              outcome: "failed",
              outcomeDigest: c.hash({
                trial: lifecycle.observationTrial,
                evidence: evidence.evidenceDigest,
              }),
            }
          : null;
      const triageFailure =
        !witness &&
        !pendingId &&
        !fresh.state.stopped &&
        !lifecycle.observationTrial &&
        lifecycle.kind === "ticket" &&
        lifecycle.phase === "triage" &&
        lifecycle.status === "running" &&
        ["reserved", "settled"].includes(grant.status) &&
        lifecycle.head === grant.identity.head &&
        verifiedWorker &&
        worker.outcomeJob === "observe" &&
        worker.jobs.length === 2 &&
        worker.jobs.every(({ recordsTokens }) => recordsTokens === false) &&
        terminalUnobservedProducerFailure({ raw, roster, evidence })
          ? {
              outcome: "failed",
              failure: {
                errorCode: "INFRASTRUCTURE_UNAVAILABLE",
                evidenceDigest: evidence.evidenceDigest,
              },
              outcomeDigest: c.hash({ phase: "triage", failure: evidence.evidenceDigest }),
            }
          : null;
      const outcome = witness || trialFailure || triageFailure;
      return outcome
        ? {
            ok: true,
            evidence,
            ref: fresh.ref,
            ...outcome,
            ...(codeProof ? { codeProof } : {}),
            weeklyProof,
            weeklyResultReason,
            ...(functional ? { functionalResultReason: "HOLD_FUNCTIONAL_RESULT" } : {}),
          }
        : { ...hold("HOLD_STAGE_OUTCOME_EVIDENCE"), evidence, ref: fresh.ref };
    } catch {
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }
  async function readStoppedStage({ store, api, runId, workflowSha, repositoryId, planResult }) {
    if (!numericId(runId) || !numericId(repositoryId) || !c.stringMatch(c.SHA, workflowSha))
      return hold("HOLD_STAGE_RUN_PROVENANCE");
    try {
      const snapshot = await store.read();
      if (snapshot.legacy || !snapshot.state.stopped) return hold("HOLD_STAGE_STOP_REQUIRED");
      const [bound] = Object.values(snapshot.state.activeTickets);
      const intent = snapshot.state.stageIntent;
      const owner =
        bound ||
        (intent && {
          lifecycleId: intent.lifecycleId,
          grantId: intent.grantId,
          runId,
          runAttempt: 1,
          dispatch: intent.dispatch,
        });
      if (
        !validDispatch(owner?.dispatch) ||
        owner.dispatch.repositoryId !== repositoryId ||
        owner.runId !== runId ||
        owner.runAttempt !== 1
      )
        return hold("HOLD_STAGE_OWNER");
      const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
      const grant = lifecycle.runnerBudget?.grants[owner.grantId];
      const phase = lifecycle.phase;
      const planner = phase === "plan" && lifecycle.kind === "plan";
      const dependency = require("./dependency-stage.cjs").isDependencyReview(lifecycle);
      const normal = isNormalReview(lifecycle);
      const coding =
        phase === "code" && require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle);
      const merging =
        phase === "merge" && require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle);
      const usesModel = planner || dependency || normal || coding;
      if (
        (!usesModel && !merging && phase !== "triage" && !isFunctionalLifecycle(lifecycle)) ||
        grant?.phase !== phase
      )
        return hold("HOLD_STAGE_RECOVERY_POLICY");
      if (
        grant.identity.workflowSha !== workflowSha ||
        grant.identity.head !== lifecycle.head ||
        (planner && lifecycle.head !== workflowSha) ||
        (bound
          ? lifecycle.status !== "running" ||
            grant.run?.runId !== runId ||
            grant.run.runAttempt !== 1
          : lifecycle.status !== "queued" ||
            intent.phase !== phase ||
            grant.status !== "reserved" ||
            grant.run !== null)
      )
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      const worker = lookupWorker({ lifecycle, grant, dispatch: owner.dispatch });
      if (
        !fitsAuthorizedWorkflow(worker, grant, lifecycle) ||
        !workerMatchesDispatch(worker, owner.dispatch) ||
        worker.outcomeJob !== "observe" ||
        worker.jobs.length !== 2 ||
        !["stage", "observe"].every((key) =>
          worker.jobs.some(
            (job) => job.key === key && job.recordsTokens === (usesModel && key === "stage")
          )
        )
      )
        return hold("HOLD_STAGE_WORKFLOW_AUTHORITY");
      const run = grant.run || { ...grant.identity, runId, runAttempt: 1 };
      const observed = await readTerminalAttempt({
        api,
        lifecycle,
        grant,
        run,
        dispatch: owner.dispatch,
      });
      if (!observed.ok) return observed;
      if (!terminalRunConclusions.has(observed.raw.conclusion))
        return hold("HOLD_STAGE_RUN_PROVENANCE");
      try {
        if (!(await readWorkerBlob(api, run, owner.dispatch)))
          return hold("HOLD_STAGE_WORKFLOW_AUTHORITY");
      } catch {
        return hold("HOLD_STAGE_WORKFLOW_AUTHORITY");
      }
      let tokens, quotaResult, pendingQuota, normalQuota, codeQuota, codeTimeout, codeWithheld;
      if (coding || dependency || normal || (planner && planResult !== undefined)) {
        const witness = readOutcomeWitness({
          rawJob: observed.roster.jobs.find(({ name }) => name === worker.outcomeJob),
          jobs: observed.evidence.jobs,
          phase,
          dependencyReview: dependency,
          runConclusion: observed.raw.conclusion,
        });
        const resultInput = {
          api,
          lifecycle,
          grant: { ...grant, run },
          evidence: observed.evidence,
          worker,
          witness,
        };
        const result = coding
          ? await (async () => {
              try {
                const observer = observed.evidence.jobs.find(
                  ({ key }) => key === worker.outcomeJob
                );
                return (
                  observer &&
                  witness?.outcome === "passed" &&
                  require("./stage-ticket-code.cjs").readCodeReceipt({
                    ...resultInput,
                    dispatchNonce: owner.dispatch?.nonce,
                    log: await api.readJobLog(observer.jobId),
                  })
                );
              } catch {
                return null;
              }
            })()
          : dependency
            ? await readAuthenticatedDependencyReview(resultInput)
            : normal
              ? await readAuthenticatedNormalReview(resultInput)
              : await readVerifiedWeeklyResult({ ...resultInput, candidate: planResult });
        if (result) tokens = { receipts: result.receipts, resultDigest: c.hash(result) };
        if (normal && result?.providerWait) normalQuota = result;
        if (coding && result?.providerWait) codeQuota = result;
        if (coding && result?.runnerTimeout === true) codeTimeout = result;
        if (coding && require("./stage-ticket-code.cjs").isCodePublicationHold(result?.publicationHold)) codeWithheld = result;
        if (dependency && witness?.dependencyQuota) {
          quotaResult = result;
          if (!quotaResult)
            pendingQuota = {
              quota: true,
              recoverable: true,
              runConclusion: observed.raw.conclusion,
              outcome: witness.outcome,
              outcomeDigest: witness.outcomeDigest,
            };
        }
      }
      const fresh = await store.read();
      const sameClaim = bound
        ? boundStageFingerprint(fresh, owner.lifecycleId) ===
          boundStageFingerprint(snapshot, owner.lifecycleId)
        : matchesPendingStage(fresh, intent, c.hash(lifecycle));
      if (fresh.legacy || !fresh.state.stopped || !sameClaim) return hold("HOLD_STAGE_CHANGED");

      // An opaque proof carries immutable observations even across the ledger API.
      const proof = Object.freeze({});
      const failedReviewRunnerId = normal && observed.raw.conclusion === "failure"
        ? observed.roster.jobs.find(({ name }) => name === "stage")?.runner_id
        : undefined;
      stoppedStageProofs.set(proof, {
        store,
        data: {
          expectedRef: fresh.ref,
          owner: structuredClone(owner),
          phase,
          evidence: observed.evidence,
          conclusion: observed.raw.conclusion,
          ...(Number.isSafeInteger(failedReviewRunnerId) && failedReviewRunnerId > 0
            ? { failedReviewRunnerId }
            : {}),
          ...(tokens ? { tokens } : {}),
          ...(quotaResult ? { quotaResult } : {}),
          ...(pendingQuota ? { pendingQuota } : {}),
          ...(normalQuota ? { normalQuota } : {}),
          ...(codeQuota ? { codeQuota } : {}),
          ...(codeTimeout ? { codeTimeout } : {}),
          ...(codeWithheld ? { codeWithheld } : {}),
          ...(coding && terminalUnobservedProducerFailure(observed) ? { codeUnobservedFailure: true } : {}),
        },
      });
      return { ok: true, proof };
    } catch {
      return hold("HOLD_STAGE_RUN_UNAVAILABLE");
    }
  }

  async function recoverDependencyReview({ store, api, lifecycleId }) {
    if (!c.stringMatch(c.ID, lifecycleId)) return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
    const observed = await readCompleted({ store, api }, true, lifecycleId);
    return observed.dependencyProof
      ? store.settleDependencyReview(observed.dependencyProof)
      : observed;
  }

  return {
    preflight,
    dispatch,
    reconcile,
    recoverDependencyReview,
    inspectPending,
    findPendingAttempt,
    readStoppedStage,
    authorize,
    readTerminal: (input) => readCompleted(input, false),
    readOutcome: (input) => readCompleted(input, true),
  };
}
module.exports = {
  readTerminalAttempt,
  readWorkerBlob,
  createStageTransport,
  stoppedStageEvidence,
  installedWorker,
  readWeeklyReceiptProof,
  readFunctionalReceiptProof,
  readDependencyReviewProof,
  readNormalReviewProof,
  readCodeProof,
  readCodeTimeoutProof,
  readCodeWithheldProof,
  readUnsentWeeklyDispatch,
  immutableStageTag,
  observationTrialTagPolicy,
};
