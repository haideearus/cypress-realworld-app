const { randomBytes } = require("node:crypto");
const { readDispatchedRun, knownRunStatus } = require("./read-after-write.cjs");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const {
  WORKFLOW,
  runName,
  hasBounds,
  receiverIdentity,
} = require("./metered-completion-contract.cjs");
const {
  STAGE_WORKFLOW,
  numericId,
  publicRepository,
  stageTag,
  validDispatch,
} = require("./stage-dispatch-contract.cjs");
const {
  createStageTransport,
  immutableStageTag,
  observationTrialTagPolicy,
} = require("./stage-transport.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const {
  observationTrialWindowOpen, parseObservationTrialPolicy, readObservationTrialPolicy,
  serializeObservationTrialPolicy,
} = require("./observation-trial-policy.cjs");
const {
  assertObservationStageCost, readObservationTrialCostReceipt,
} = require("./observation-trial-cost.cjs");

const hold = (reason) => ({ ok: false, reason });
const exactAttempt = (api, runId) => api.request("GET", `${ROOT}/actions/runs/${runId}/attempts/1`);
const permits = new WeakMap();
const same = (left, right) => c.json(left) === c.json(right);

const trialCompletionDeadline = (trial, receipt) =>
  new Date(Math.min(Date.parse(trial.expiresAt), Date.parse(receipt.validUntil))).toISOString();
const trialCompletionArmWitness = (mark, evidence, deadlineAt) => ({
  version: 1,
  authorizedAt: mark.requestedAt,
  deadlineAt,
  dispatchDigest: c.hash(mark),
  receiptDigest: evidence.policyDigest,
  trialPolicyDigest: evidence.trialPolicyDigest,
  resourcePolicyDigest: evidence.resourcePolicyDigest,
});

async function readTrialCompletionArm({ store, snapshot, entry, lifecycle }) {
  const trial = parseObservationTrialPolicy(lifecycle.observationTrial);
  const stage = lifecycle.runnerBudget?.grants?.[entry.stageGrantId];
  const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
  if (
    !trial || lifecycle.phase !== "triage" || lifecycle.head !== trial.controllerSha ||
    lifecycle.runnerBudget?.profile.scope !== "observation-trial" ||
    !validDispatch(entry.dispatch) || entry.dispatch.repositoryId !== trial.repositoryId ||
    stage?.phase !== "triage" || stage.identity.requestKey !== entry.stageGrantId ||
    grant?.phase !== "completion" || !same(grant.identity, receiverIdentity(stage.identity))
  )
    return null;
  const mutationId = `completion-arm:${c.hash([entry.grantId, entry.dispatch.nonce])}`;
  const pointer = snapshot.state.mutations[mutationId];
  if (pointer?.lifecycleId !== lifecycle.id || pointer.operation !== "update") return null;
  const record = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  const witness = record?.completionArmWitness;
  const authorizedAt = Date.parse(entry.dispatch.requestedAt);
  const deadline = Date.parse(witness?.deadlineAt);
  if (
    record?.mutationId !== mutationId || record.operation !== "update" ||
    record.lifecycle?.id !== lifecycle.id || record.lifecycle.observationTrial !== lifecycle.observationTrial ||
    record.lifecycle.policyId !== lifecycle.policyId ||
    !same(record.lifecycle.runnerBudget?.grants?.[entry.grantId]?.identity, grant.identity) ||
    !c.stringMatch(c.DIGEST, witness?.receiptDigest) ||
    !observationTrialWindowOpen(trial, authorizedAt) || !Number.isSafeInteger(deadline) ||
    new Date(deadline).toISOString() !== witness.deadlineAt || deadline <= authorizedAt ||
    deadline > Date.parse(trial.expiresAt) ||
    !same(witness, trialCompletionArmWitness(entry.dispatch, {
      policyDigest: witness.receiptDigest, trialPolicyDigest: trial.digest,
      resourcePolicyDigest: lifecycle.policyId,
    }, witness.deadlineAt))
  )
    return null;
  return witness;
}

function authorizeTransition(store, snapshot, action, data = {}) {
  const proof = Object.freeze({});
  permits.set(proof, {
    store,
    ref: snapshot.ref,
    entry: snapshot.state.meteredCompletion,
    action,
    ...data,
  });
  return store.updateMeteredCompletion(proof);
}

function readTransition(proof, store, snapshot) {
  const verified = permits.get(proof);
  return verified?.store === store &&
    verified.ref === snapshot.ref &&
    same(verified.entry, snapshot.state.meteredCompletion)
    ? verified
    : null;
}

function selectedAuthority(lifecycle, dispatch) {
  const registry = require("./metered-completion-authority.json");
  if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
  const records = registry.records.filter(record =>
    record.policyId === lifecycle.policyId &&
    (dispatch
      ? ["workflowId", "repositoryId", "actorId", "workflowBlob"].every(key => record[key] === dispatch[key])
      : record.historical !== true));
  if (records.length !== 1) return null;
  const { historical, ...record } = records[0];
  if (historical !== undefined && historical !== true) return null;
  return record;
}

const validAuthority = (record, lifecycle) =>
  c.exact(record, [
    "policyId",
    "workflowId",
    "workflowBlob",
    "repositoryId",
    "actorId",
    "rulesetId",
  ]) &&
  record.policyId === lifecycle.policyId &&
  [record.workflowId, record.repositoryId, record.actorId, record.rulesetId].every(numericId) &&
  c.stringMatch(c.SHA, record.workflowBlob);

const trialTagOptions = (lifecycle) => ({ trialPolicy: observationTrialTagPolicy(lifecycle),
  ordinary: require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) ||
    require("./functional-stage.cjs").qualificationLifecycle(lifecycle) });

async function workerWorkflow(api, sha, authority, requireActive) {
  const [workflow, file] = await Promise.all([
    api.request("GET", `${ROOT}/actions/workflows/${authority.workflowId}`),
    api.request("GET", `${ROOT}/contents/${WORKFLOW}?ref=${sha}`),
  ]);
  return (
    workflow?.id === Number(authority.workflowId) &&
    workflow.path === WORKFLOW &&
    (!requireActive || workflow.state === "active") &&
    file?.type === "file" &&
    file.path === WORKFLOW &&
    file.sha === authority.workflowBlob
  );
}

async function workerAuthority(api, sha, authority, tagOptions) {
  const [workflow, tag] = await Promise.all([
    workerWorkflow(api, sha, authority, true),
    immutableStageTag(api, sha, authority.rulesetId, tagOptions),
  ]);
  return workflow && tag;
}

async function preflightCompletion({
  api,
  lifecycle,
  identity,
  env,
  worker,
  authorityFor = selectedAuthority,
  allowTrialRuleset = false,
  requireReviewedOwner = false,
}) {
  try {
    const authority = authorityFor(lifecycle);
    const tagOptions = allowTrialRuleset || requireReviewedOwner
      ? { ...trialTagOptions(lifecycle), requireReviewedOwner }
      : undefined;
    return env?.FACTORY_METERED_COMPLETION === "reserved" &&
      hasBounds(lifecycle) &&
      validAuthority(authority, lifecycle) &&
      env.FACTORY_METERED_COMPLETION_ACTOR_ID === authority.actorId &&
      (!worker ||
        (worker.actorId === authority.actorId && worker.repositoryId === authority.repositoryId)) &&
      (await workerAuthority(api, identity.workflowSha, authority, tagOptions))
      ? { ok: true }
      : hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
  } catch {
    return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
  }
}

function matchesRun(raw, runId, grant, dispatch) {
  const { workflowSha } = grant.identity;
  const tag = stageTag(workflowSha);
  return (
    validDispatch(dispatch) &&
    numericId(runId) &&
    raw?.id === Number(runId) &&
    raw.run_attempt === 1 &&
    knownRunStatus(raw.status) &&
    raw.workflow_id === Number(dispatch.workflowId) &&
    [WORKFLOW, WORKFLOW + "@refs/tags/" + tag].includes(raw.path) &&
    raw.event === "workflow_dispatch" &&
    raw.head_sha === workflowSha &&
    raw.head_branch === tag &&
    publicRepository(raw.repository, dispatch.repositoryId) &&
    publicRepository(raw.head_repository, dispatch.repositoryId) &&
    raw.actor?.id === Number(dispatch.actorId) &&
    raw.triggering_actor?.id === Number(dispatch.actorId) &&
    raw.display_title === runName(dispatch.nonce) &&
    Number.isFinite(Date.parse(raw.created_at)) &&
    Date.parse(raw.created_at) >= Math.floor(Date.parse(dispatch.requestedAt) / 1000) * 1000
  );
}

async function findRun(api, grant, dispatch) {
  const params = new URLSearchParams({
    event: "workflow_dispatch",
    head_sha: grant.identity.workflowSha,
    created:
      ">=" + new Date(Math.floor(Date.parse(dispatch.requestedAt) / 1000) * 1000).toISOString(),
    per_page: "100",
  });
  const listed = await api.request(
    "GET",
    `${ROOT}/actions/workflows/${dispatch.workflowId}/runs?${params}`
  );
  if (
    !Array.isArray(listed?.workflow_runs) ||
    listed.total_count !== listed.workflow_runs.length ||
    listed.total_count > 100
  )
    return null;
  // A list row locates the run. The caller verifies the exact attempt before binding.
  const matches = listed.workflow_runs.filter((raw) => raw?.display_title === runName(dispatch.nonce));
  return matches.length === 1 && numericId(String(matches[0].id)) ? String(matches[0].id) : null;
}

async function observeBound({ api, store, snapshot, entry, grant, raw, recoverQueued }) {
  const { run } = grant;
  raw ??= await exactAttempt(api, run.runId);
  if (!matchesRun(raw, run.runId, grant, entry.dispatch)) return hold("HOLD_COMPLETION_RUNNING");
  // Only the hosted ordinary worker supplies this hook. A cancellation request
  // is never a terminal receipt. Reconciliation below still needs GitHub's result.
  if (raw.status === "queued" && recoverQueued && !snapshot.state.stopped &&
      !Object.hasOwn(entry, "attempt")) {
    const recovery = await recoverQueued({ snapshot, entry, grant });
    if (recovery) return recovery;
  }
  if (raw.status !== "completed") return hold("HOLD_COMPLETION_RUNNING");
  const roster = await api.request(
    "GET",
    `${ROOT}/actions/runs/${run.runId}/attempts/1/jobs?per_page=100`
  );
  const jobs = readAttemptJobs({
    roster,
    run,
    keys: new Set(["complete"]),
    hostHead: run.workflowSha,
  });
  if (!jobs) return hold("HOLD_COMPLETION_RECEIPT");
  const terminalEvidence = {
    run,
    jobs,
    evidenceDigest: c.hash({ workflow: entry.dispatch.workflowBlob, run, jobs }),
  };
  return authorizeTransition(store, snapshot, "settle", { terminalEvidence });
}

// Stop may have already settled and released the triage owner. Resolve only
// the paired trial entry. This path can retire a reservation, never send one.
async function stoppedTrialCompletion({ api, store, snapshot, recover = false }) {
  const entry = snapshot.state.meteredCompletion;
  if (snapshot.legacy || !entry) return null;
  try {
    const { lifecycle } = await store.load(entry.lifecycleId, snapshot);
    if (!lifecycle.observationTrial) return null;
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    const stage = lifecycle.runnerBudget?.grants?.[entry.stageGrantId];
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    const stoppedId = `stage-stop:${c.hash([entry.lifecycleId, entry.stageGrantId])}`;
    const stoppedTriage =
      snapshot.state.stopped &&
      lifecycle.reason === "OWNER_STOP" &&
      stage?.status === "settled" &&
      snapshot.state.mutations[stoppedId]?.lifecycleId === entry.lifecycleId;
    if (
      lifecycle.runnerBudget?.profile.scope !== "observation-trial" ||
      stage?.phase !== "triage" ||
      grant?.phase !== "completion" ||
      !hasBounds(lifecycle) ||
      !same(grant.identity, receiverIdentity(stage.identity)) ||
      (owner ? owner.grantId !== entry.stageGrantId : !stoppedTriage) ||
      (recover && !snapshot.state.stopped)
    )
      return hold("HOLD_COMPLETION_STOP_EVIDENCE");

    if (recover && !owner) {
      if (grant.status === "settled" || grant.status === "overrun")
        return authorizeTransition(store, snapshot, "close");
      if (grant.status === "reserved" && !grant.run && !entry.dispatch)
        return authorizeTransition(store, snapshot, "unused");
    }

    const run = grant.run;
    if (grant.status !== "reserved" || !run || run.runAttempt !== 1)
      return hold("HOLD_COMPLETION_STOP_RECONCILIATION");
    const authority = selectedAuthority(lifecycle, entry.dispatch);
    if (
      !validAuthority(authority, lifecycle) ||
      !validDispatch(entry.dispatch) ||
      !["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
        (key) => authority[key] === entry.dispatch[key]
      )
    )
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");

    const raw = await exactAttempt(api, run.runId);
    if (!matchesRun(raw, run.runId, grant, entry.dispatch))
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    if (raw.status === "completed") {
      if (!(await workerWorkflow(api, run.workflowSha, authority, false)))
        return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
      const observed = recover
        ? await observeBound({ api, store, snapshot, entry, grant, raw })
        : hold("HOLD_COMPLETION_STOP_RECONCILIATION");
      return { ...observed, terminalRunId: run.runId };
    }
    if (!["queued", "in_progress", "waiting", "pending", "requested"].includes(raw.status))
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    if (!(await workerAuthority(api, run.workflowSha, authority, trialTagOptions(lifecycle))))
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    return {
      ...hold("HOLD_COMPLETION_STOP_RECONCILIATION"),
      run,
      completion: { ref: snapshot.ref, grant, dispatch: entry.dispatch },
    };
  } catch {
    return hold("HOLD_COMPLETION_STOP_EVIDENCE");
  }
}

function settleStageOwner({ store, api, transport, owner, lifecycle, stopped, codePublisher }) {
  if (stopped) {
    const stage = lifecycle.runnerBudget.grants[owner.grantId];
    return require("./lifecycle-recovery.cjs").reconcileStoppedStage({
      store,
      api,
      transport,
      runId: owner.runId,
      workflowSha: stage.run.workflowSha,
      repositoryId: owner.dispatch.repositoryId,
    });
  }
  return require("./stage-completion.cjs").completeOwnedStage({ store, api, owner, transport, codePublisher });
}

// Reconcile only the explicitly scoped trial. This path can record a proven
// historical send or terminal result, but cannot create or arm a new receiver.
async function reconcileTrialCompletion({ store, api, trial, transport = createStageTransport() }) {
  const expected = serializeObservationTrialPolicy(trial);
  if (!expected) return hold("HOLD_COMPLETION_TRIAL_SCOPE");
  const readApi = {
    async request(method, path) {
      if (method !== "GET") throw Error("Trial completion recovery requires read-only provider evidence");
      if (!path.includes("per_page=")) return api.request("GET", path);
      const { value, link } = await api.readPage(path);
      if (link !== null) throw Error("Incomplete trial completion recovery evidence");
      return value;
    },
    readJobLog: (jobId) => api.readJobLog(jobId),
  };
  try {
    const snapshot = await store.read();
    const entry = snapshot.state.meteredCompletion;
    if (snapshot.legacy || !entry) return hold("NO_METERED_COMPLETION");
    const { lifecycle } = await store.load(entry.lifecycleId, snapshot);
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    const stage = lifecycle.runnerBudget?.grants?.[entry.stageGrantId];
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    const run = stage?.run;
    if (
      lifecycle.observationTrial !== expected || lifecycle.phase !== "triage" ||
      lifecycle.head !== trial.controllerSha || lifecycle.runnerBudget?.profile.scope !== "observation-trial" ||
      stage?.phase !== "triage" || stage.identity.workflowPath !== STAGE_WORKFLOW ||
      stage.identity.workflowSha !== trial.controllerSha || stage.identity.head !== lifecycle.head ||
      stage.identity.requestKey !== entry.stageGrantId || run?.runAttempt !== 1 ||
      grant?.phase !== "completion" || !hasBounds(lifecycle) ||
      !same(grant.identity, receiverIdentity(stage.identity)) || grant.identity.requestKey !== entry.grantId
    )
      return hold("HOLD_COMPLETION_TRIAL_SCOPE");

    const released = snapshot.state.mutations[`stage-release:${c.hash(entry.stageGrantId)}`];
    const stoppedRelease = snapshot.state.mutations[`stage-stop:${c.hash([entry.lifecycleId, entry.stageGrantId])}`];
    const exactReceipt = (pointer) => pointer?.lifecycleId === lifecycle.id && pointer.operation === "update";
    const boundOwner = owner?.grantId === entry.stageGrantId && owner.runId === run.runId &&
      owner.runAttempt === run.runAttempt && validDispatch(owner.dispatch) &&
      owner.dispatch.repositoryId === trial.repositoryId;
    const releasedOwner = stage.status === "settled" && (exactReceipt(released) ||
      (snapshot.state.stopped && lifecycle.reason === "OWNER_STOP" && exactReceipt(stoppedRelease)));
    if (owner ? !boundOwner : !releasedOwner)
      return hold("HOLD_COMPLETION_STAGE_OWNER");

    if (!entry.dispatch) {
      if (snapshot.state.stopped && !owner && !grant.run && grant.status === "reserved")
        return (await stoppedTrialCompletion({ api: readApi, store, snapshot, recover: true })) ??
          hold("HOLD_COMPLETION_STOP_EVIDENCE");
      // The existing unused transition requires an exact owner-stopped release.
      // Releasing this owner without it would strand its paired reservation.
      return hold("HOLD_COMPLETION_TRIAL_UNARMED");
    }

    const authority = selectedAuthority(lifecycle, entry.dispatch);
    if (
      !validDispatch(entry.dispatch) || !validAuthority(authority, lifecycle) ||
      authority.repositoryId !== trial.repositoryId || (owner && owner.dispatch.actorId !== authority.actorId) ||
      !["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
        (key) => authority[key] === entry.dispatch[key]
      )
    )
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    if (grant.status === "settled" || grant.status === "overrun") {
      if (grant.run?.runAttempt !== 1) return hold("HOLD_COMPLETION_RUN_PROVENANCE");
      if (!owner) return await authorizeTransition(store, snapshot, "close");
      if (grant.status === "settled")
        return await settleStageOwner({ store, api: readApi, transport, owner, lifecycle,
          stopped: snapshot.state.stopped });
      return hold("HOLD_COMPLETION_RECONCILIATION");
    }

    if (grant.status !== "reserved") return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    if (grant.run && grant.run.runAttempt !== 1) return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    const runId = grant.run?.runId ?? await findRun(readApi, grant, entry.dispatch);
    if (!runId) return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
    const raw = await exactAttempt(readApi, runId);
    if (!matchesRun(raw, runId, grant, entry.dispatch))
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    // Historical settlement reads the exact provider attempt and the workflow
    // at its recorded commit. A ruleset change can bar new work without losing
    // the runner usage already incurred under the original reservation.
    const trusted = raw.status === "completed"
      ? await workerWorkflow(readApi, grant.identity.workflowSha, authority, false)
      : await workerAuthority(readApi, grant.identity.workflowSha, authority, trialTagOptions(lifecycle));
    if (!trusted) return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    if (grant.run) return await observeBound({ api: readApi, store, snapshot, entry, grant, raw });
    return await authorizeTransition(store, snapshot, "bind", {
      run: { ...grant.identity, runId, runAttempt: 1 },
    });
  } catch (error) {
    return hold(error?.code === "REF_CONFLICT" ? "HOLD_COMPLETION_CHANGED" : "HOLD_COMPLETION_EVIDENCE");
  }
}

async function superviseCompletion({
  store,
  api,
  readApi = api,
  expectedActorId,
  transport = createStageTransport(),
  authorityFor = selectedAuthority,
  trial,
  env,
  services,
  lifecycleIds,
  recoverQueued,
}) {
  let unsent;
  try {
    const snapshot = await store.read();
    const entry = snapshot.state.meteredCompletion;
      if (snapshot.legacy || !entry || (lifecycleIds && !lifecycleIds.has(entry.lifecycleId)))
        return hold("NO_METERED_COMPLETION");
    const { lifecycle } = await store.load(entry.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    if (grant?.phase !== "completion" || !hasBounds(lifecycle))
      return hold("HOLD_COMPLETION_RESERVATION");
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    if (env && lifecycle.observationTrial) {
      const configured = readObservationTrialPolicy(env);
      if (!observationTrialWindowOpen(configured, store.now()) ||
          serializeObservationTrialPolicy(configured) !== lifecycle.observationTrial)
        return reconcileTrialCompletion({ store, api: readApi, transport,
          trial: parseObservationTrialPolicy(lifecycle.observationTrial) });
    }
    let assertTrialSend;
    if (trial !== undefined) {
      const expected = serializeObservationTrialPolicy(trial);
      if (!expected || lifecycle.observationTrial !== expected)
        return hold("HOLD_COMPLETION_TRIAL_SCOPE");
      if (entry.dispatch || grant.run || snapshot.state.stopped || !owner)
        return reconcileTrialCompletion({ store, api: readApi, trial, transport });
      if (!env || !Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT"))
        return hold("HOLD_COST_CONFIGURATION");
      assertTrialSend = (current, now = store.now()) =>
        assertObservationStageCost({ env, services, lifecycle: current, now });
      assertTrialSend(lifecycle);
    }
    if (grant.run) {
      if (grant.status !== "reserved") {
        if (!owner) return await authorizeTransition(store, snapshot, "close");
        if (grant.status === "settled" && owner.grantId === entry.stageGrantId) {
          // A scoped trial settles its original receiver from the funded supervisor.
          const { manualPilotMode, manualPilotRebased } = require("./manual-v3-pilot.cjs");
          if (lifecycle.observationTrial || (manualPilotMode(env) && manualPilotRebased(snapshot.state, lifecycle)))
            return await settleStageOwner({
              store,
              api: readApi,
              transport,
              owner,
              lifecycle,
              stopped: snapshot.state.stopped,
            });
          if (snapshot.state.stopped) return hold("FACTORY_STOPPED");
          return await authorizeTransition(store, snapshot, "retry");
        }
        return hold("HOLD_COMPLETION_RECONCILIATION");
      }
      return await observeBound({ api: readApi, store, snapshot, entry, grant, recoverQueued });
    }
    if (entry.dispatch) {
      const runId = await findRun(readApi, grant, entry.dispatch);
      if (!runId) return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
      const raw = await exactAttempt(readApi, runId);
      if (!matchesRun(raw, runId, grant, entry.dispatch))
        return hold("HOLD_COMPLETION_RUN_PROVENANCE");
      return await authorizeTransition(store, snapshot, "bind", {
        run: { ...grant.identity, runId, runAttempt: 1 },
      });
    }

    if (owner?.grantId !== entry.stageGrantId) {
      const stoppedId = `stage-stop:${c.hash([entry.lifecycleId, entry.stageGrantId])}`;
      if (
        snapshot.state.stopped &&
        snapshot.state.mutations[stoppedId]?.lifecycleId === entry.lifecycleId
      )
        return await authorizeTransition(store, snapshot, "unused");
      return hold("HOLD_COMPLETION_STAGE_OWNER");
    }
    if (snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const terminalStage = await transport.readTerminal({ store, api: readApi, owner });
    if (!terminalStage.ok || !terminalStage.evidence)
      return hold(terminalStage.reason || "HOLD_COMPLETION_STAGE_TERMINAL");
    const authority = authorityFor(lifecycle);
    if (
      !validAuthority(authority, lifecycle) ||
      expectedActorId !== authority.actorId ||
      owner.dispatch?.actorId !== authority.actorId ||
      owner.dispatch?.repositoryId !== authority.repositoryId ||
      !(await workerAuthority(readApi, grant.identity.workflowSha, authority, trialTagOptions(lifecycle)))
    )
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    const requestedAt = store.now();
    const costEvidence = assertTrialSend?.(lifecycle, requestedAt);
    const { workflowId, repositoryId, actorId, workflowBlob } = authority;
    const mark = {
      workflowId,
      repositoryId,
      actorId,
      workflowBlob,
      nonce: randomBytes(32).toString("hex"),
      requestedAt: new Date(requestedAt).toISOString(),
    };
    const completionArmWitness = costEvidence && trialCompletionArmWitness(mark, costEvidence,
      trialCompletionDeadline(trial, readObservationTrialCostReceipt(env)));
    const checkArmCost = (current) => {
      if (assertTrialSend(current).policyDigest !== completionArmWitness.receiptDigest)
        c.fail("Observation trial receipt changed during completion admission", "HOLD_COST_CONFIGURATION");
    };
    unsent = { ...entry, dispatch: mark };
    const armed = await authorizeTransition(store, snapshot, "arm", {
      mark,
      ...(completionArmWitness ? { completionArmWitness, checkArmCommit: () => checkArmCost(lifecycle) } : {}),
    });
    if (!armed.ok) return armed;
    const fresh = await store.read();
    if (!same(fresh.state.meteredCompletion, { ...entry, dispatch: mark }))
      return hold("HOLD_COMPLETION_CHANGED");
    const { lifecycle: reloaded } = await store.load(entry.lifecycleId, fresh);
    if (
      !same(fresh.state.activeTickets[entry.lifecycleId], owner) ||
      !same(reloaded.runnerBudget?.grants?.[entry.grantId], grant) ||
      fresh.state.stopped
    )
      return await authorizeTransition(store, fresh, "disarm", { mark });
    const receiverReady = !assertTrialSend || await workerAuthority(
      readApi, grant.identity.workflowSha, authority, trialTagOptions(reloaded)
    );
    const latest = await store.read();
    if (!same(latest.state.meteredCompletion, unsent)) return hold("HOLD_COMPLETION_CHANGED");
    if (latest.ref !== fresh.ref || latest.state.stopped)
      return await authorizeTransition(store, latest, "disarm", { mark });
    if (!receiverReady) {
      const withdrawn = await authorizeTransition(store, latest, "disarm", { mark });
      return { ...withdrawn, reason: "HOLD_COMPLETION_WORKFLOW_AUTHORITY" };
    }
    if (assertTrialSend) checkArmCost(reloaded);
    // The durable arm is a send-once marker. An ambiguous response is recovered from the pinned run.
    unsent = null;
    const raw = await api.request(
      "POST",
      `${ROOT}/actions/workflows/${workflowId}/dispatches`,
      {
        ref: `refs/tags/${stageTag(grant.identity.workflowSha)}`,
        return_run_details: true,
        inputs: {
          controller_sha: grant.identity.workflowSha,
          grant_id: entry.grantId,
          nonce: mark.nonce,
        },
      },
      { retryQuota: false }
    );
    const runId = String(raw?.workflow_run_id);
    if (!numericId(runId)) return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
    const observed = await readDispatchedRun(
      () => exactAttempt(readApi, runId),
      {
        runId, mark, sha: grant.identity.workflowSha, title: runName(mark.nonce),
        workflowName: "Factory metered completion", workflowPath: WORKFLOW,
      }
    );
    if (!matchesRun(observed, runId, grant, mark))
      return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
    return await authorizeTransition(store, fresh, "bind", {
      run: { ...grant.identity, runId, runAttempt: 1 },
    });
  } catch (error) {
    if (unsent) {
      try {
        const fresh = await store.read();
        if (same(fresh.state.meteredCompletion, unsent)) {
          const withdrawn = await authorizeTransition(store, fresh, "disarm", { mark: unsent.dispatch });
          if (withdrawn.ref && ["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
            return { ...withdrawn, reason: error.code };
          return withdrawn;
        }
      } catch {
        return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
      }
    }
    if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
      return hold(error.code);
    return hold(
      error?.code === "REF_CONFLICT" ? "HOLD_COMPLETION_CHANGED" : "HOLD_COMPLETION_EVIDENCE"
    );
  }
}

async function runReceiver({
  store,
  api,
  env,
  inputs,
  authorizeOrdinary,
  codePublisher,
  onTicketSettled,
  effectAdmission = false,
  transport = createStageTransport(),
}) {
  try {
    const sha = inputs?.controller_sha;
    const tag = `refs/tags/${stageTag(sha)}`;
    if (
      env.FACTORY_METERED_COMPLETION !== "reserved" ||
      env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
      env.GITHUB_REPOSITORY !== REPOSITORY ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      !c.stringMatch(c.SHA, sha) ||
      env.GITHUB_REF !== tag ||
      env.GITHUB_WORKFLOW_REF !== `${REPOSITORY}/${WORKFLOW}@${tag}` ||
      env.GITHUB_WORKFLOW_SHA !== sha ||
      !numericId(env.GITHUB_RUN_ID)
    )
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    const snapshot = await store.read();
    const entry = snapshot.state.meteredCompletion;
    if (
      snapshot.legacy ||
      !entry ||
      entry.grantId !== inputs.grant_id ||
      entry.dispatch?.nonce !== inputs.nonce
    )
      return hold("HOLD_COMPLETION_RESERVATION");
    const { lifecycle } = await store.load(entry.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    if (
      grant?.phase !== "completion" ||
      grant.status !== "reserved" ||
      !hasBounds(lifecycle) ||
      grant.identity.workflowSha !== sha ||
      (grant.run && grant.run.runId !== env.GITHUB_RUN_ID) ||
      owner?.grantId !== entry.stageGrantId ||
      !matchesRun(
        await exactAttempt(api, env.GITHUB_RUN_ID),
        env.GITHUB_RUN_ID,
        grant,
        entry.dispatch
      )
    )
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    if (lifecycle.observationTrial) {
      if (!Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT"))
        return hold("HOLD_COST_CONFIGURATION");
      const authority = selectedAuthority(lifecycle, entry.dispatch);
      if (!validAuthority(authority, lifecycle) ||
          !["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
            (key) => authority[key] === entry.dispatch[key]
          ) || !(await workerAuthority(api, sha, authority, trialTagOptions(lifecycle))))
        return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
      const witness = await readTrialCompletionArm({ store, snapshot, entry, lifecycle });
      if (!witness) return hold("HOLD_COMPLETION_TRIAL_ARM_WITNESS");
      const verified = assertObservationStageCost({
        env: { ...env, FACTORY_OBSERVATION_TRIAL_POLICY: lifecycle.observationTrial },
        lifecycle,
        now: Date.parse(witness.authorizedAt),
      });
      if (verified.policyDigest !== witness.receiptDigest ||
          witness.deadlineAt !== trialCompletionDeadline(parseObservationTrialPolicy(lifecycle.observationTrial),
            readObservationTrialCostReceipt(env)))
        return hold("HOLD_COMPLETION_TRIAL_ARM_WITNESS");
    } else authorizeOrdinary?.();
    const ordinaryCode =
      lifecycle.phase === "code" && require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle);
    if (effectAdmission) {
      const { manualPilotMode, manualPilotRebased } = require("./manual-v3-pilot.cjs");
      const manualCode = manualPilotMode(env) && manualPilotRebased(snapshot.state, lifecycle) &&
        Object.values(lifecycle.runnerBudget.grants).filter(({ phase }) => phase === "code").length === 1;
      if (
        snapshot.state.stopped ||
        !ordinaryCode ||
        env.FACTORY_ENABLED !== "true" ||
        (env.FACTORY_AUTOMATION_ENABLED !== "true" && !manualCode) ||
        env.CLAUDE_CODE_OAUTH_TOKEN
      )
        return hold("HOLD_ORDINARY_CODE_PUBLISHER");
      const authority = selectedAuthority(lifecycle, entry.dispatch);
      if (
        !validAuthority(authority, lifecycle) ||
        !["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
          (key) => authority[key] === entry.dispatch[key]
        ) ||
        !(await workerAuthority(api, sha, authority, trialTagOptions(lifecycle)))
      )
        return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
      const observed = await transport.readOutcome({ store, api, owner });
      if (!require("./stage-transport.cjs").readCodeProof(observed.codeProof, store))
        return hold(observed.reason || "HOLD_ORDINARY_CODE_RESULT");
      return { ok: true };
    }
    if (!grant.run) {
      await authorizeTransition(store, snapshot, "bind", {
        run: { ...grant.identity, runId: env.GITHUB_RUN_ID, runAttempt: 1 },
      });
    }
    const fresh = await store.read();
    const { lifecycle: current } = await store.load(entry.lifecycleId, fresh);
    if (
      !same(fresh.state.meteredCompletion, entry) ||
      !same(fresh.state.activeTickets[entry.lifecycleId], owner) ||
      current.runnerBudget?.grants?.[entry.grantId]?.run?.runId !== env.GITHUB_RUN_ID
    )
      return hold("HOLD_COMPLETION_CHANGED");
    const result = await settleStageOwner({
      store,
      api,
      transport,
      owner,
      lifecycle: current,
      stopped: fresh.state.stopped,
      codePublisher: ordinaryCode ? codePublisher : undefined,
    });
    if (result.ok && !fresh.state.stopped && current.kind === "ticket" &&
        current.sourceKey === "issue:" + current.issue && onTicketSettled) {
      try {
        await onTicketSettled({ id: current.id, issue: current.issue, runId: env.GITHUB_RUN_ID });
      } catch {
        console.warn("Ticket usage comment could not be updated.");
      }
    }
    return result;
  } catch {
    return hold("HOLD_COMPLETION_EVIDENCE");
  }
}

module.exports = {
  preflightCompletion,
  selectedAuthority,
  matchesRun,
  readTransition,
  readTrialCompletionArm,
  stoppedTrialCompletion,
  reconcileTrialCompletion,
  superviseCompletion,
  runReceiver,
};
