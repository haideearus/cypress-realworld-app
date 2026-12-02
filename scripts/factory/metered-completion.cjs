const { randomBytes } = require("node:crypto");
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
  numericId,
  publicRepository,
  stageTag,
  validDispatch,
} = require("./stage-dispatch-contract.cjs");
const { createStageTransport, immutableStageTag } = require("./stage-transport.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");

const hold = (reason) => ({ ok: false, reason });
const exactAttempt = (api, runId) => api.request("GET", `${ROOT}/actions/runs/${runId}/attempts/1`);
const permits = new WeakMap();
const same = (left, right) => c.json(left) === c.json(right);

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

function selectedAuthority(lifecycle) {
  const registry = require("./metered-completion-authority.json");
  if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
  const records = registry.records.filter(({ policyId }) => policyId === lifecycle.policyId);
  return records.length === 1 ? records[0] : null;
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

async function workerAuthority(api, sha, authority) {
  const [workflow, file, tag] = await Promise.all([
    api.request("GET", `${ROOT}/actions/workflows/${authority.workflowId}`),
    api.request("GET", `${ROOT}/contents/${WORKFLOW}?ref=${sha}`),
    immutableStageTag(api, sha, authority.rulesetId),
  ]);
  return (
    workflow?.id === Number(authority.workflowId) &&
    workflow.path === WORKFLOW &&
    workflow.state === "active" &&
    file?.type === "file" &&
    file.path === WORKFLOW &&
    file.sha === authority.workflowBlob &&
    tag
  );
}

async function preflightCompletion({
  api,
  lifecycle,
  identity,
  env,
  worker,
  authorityFor = selectedAuthority,
}) {
  try {
    const authority = authorityFor(lifecycle);
    return env?.FACTORY_METERED_COMPLETION === "reserved" &&
      hasBounds(lifecycle) &&
      validAuthority(authority, lifecycle) &&
      env.FACTORY_METERED_COMPLETION_ACTOR_ID === authority.actorId &&
      (!worker ||
        (worker.actorId === authority.actorId && worker.repositoryId === authority.repositoryId)) &&
      (await workerAuthority(api, identity.workflowSha, authority))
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
  const matches = listed.workflow_runs.filter((raw) =>
    matchesRun(raw, String(raw.id), grant, dispatch)
  );
  return matches.length === 1 ? String(matches[0].id) : null;
}

async function observeBound({ api, store, snapshot, entry, grant, raw }) {
  const { run } = grant;
  raw ??= await exactAttempt(api, run.runId);
  if (!matchesRun(raw, run.runId, grant, entry.dispatch) || raw.status !== "completed")
    return hold("HOLD_COMPLETION_RUNNING");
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
    const authority = selectedAuthority(lifecycle);
    if (
      !validAuthority(authority, lifecycle) ||
      !validDispatch(entry.dispatch) ||
      !["workflowId", "repositoryId", "actorId", "workflowBlob"].every(
        (key) => authority[key] === entry.dispatch[key]
      ) ||
      !(await workerAuthority(api, run.workflowSha, authority))
    )
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");

    const raw = await exactAttempt(api, run.runId);
    if (!matchesRun(raw, run.runId, grant, entry.dispatch))
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    if (raw.status === "completed") {
      const observed = recover
        ? await observeBound({ api, store, snapshot, entry, grant, raw })
        : hold("HOLD_COMPLETION_STOP_RECONCILIATION");
      return { ...observed, terminalRunId: run.runId };
    }
    if (!["queued", "in_progress", "waiting", "pending", "requested"].includes(raw.status))
      return hold("HOLD_COMPLETION_RUN_PROVENANCE");
    return {
      ...hold("HOLD_COMPLETION_STOP_RECONCILIATION"),
      run,
      completion: { ref: snapshot.ref, grant, dispatch: entry.dispatch },
    };
  } catch {
    return hold("HOLD_COMPLETION_STOP_EVIDENCE");
  }
}

function settleStageOwner({ store, api, transport, owner, lifecycle, stopped }) {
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
  return require("./stage-completion.cjs").completeOwnedStage({ store, api, owner, transport });
}

async function superviseCompletion({
  store,
  api,
  readApi = api,
  expectedActorId,
  transport = createStageTransport(),
  authorityFor = selectedAuthority,
}) {
  let unsent;
  try {
    const snapshot = await store.read();
    const entry = snapshot.state.meteredCompletion;
    if (snapshot.legacy || !entry) return hold("NO_METERED_COMPLETION");
    const { lifecycle } = await store.load(entry.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    if (grant?.phase !== "completion" || !hasBounds(lifecycle))
      return hold("HOLD_COMPLETION_RESERVATION");
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    if (grant.run) {
      if (grant.status !== "reserved") {
        if (!owner) return await authorizeTransition(store, snapshot, "close");
        if (grant.status === "settled" && owner.grantId === entry.stageGrantId) {
          // A trial uses its already funded supervisor to recover a failed
          // receiver rather than reserving another companion runner.
          if (lifecycle.observationTrial)
            return await settleStageOwner({
              store,
              api: readApi,
              transport,
              owner,
              lifecycle,
              stopped: snapshot.state.stopped,
            });
          return await authorizeTransition(store, snapshot, "retry");
        }
        return hold("HOLD_COMPLETION_RECONCILIATION");
      }
      return await observeBound({ api: readApi, store, snapshot, entry, grant });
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
    const terminalStage = await transport.readTerminal({ store, api: readApi, owner });
    if (!terminalStage.ok || !terminalStage.evidence)
      return hold(terminalStage.reason || "HOLD_COMPLETION_STAGE_TERMINAL");
    const authority = authorityFor(lifecycle);
    if (
      !validAuthority(authority, lifecycle) ||
      expectedActorId !== authority.actorId ||
      owner.dispatch?.actorId !== authority.actorId ||
      owner.dispatch?.repositoryId !== authority.repositoryId ||
      !(await workerAuthority(readApi, grant.identity.workflowSha, authority))
    )
      return hold("HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    const { workflowId, repositoryId, actorId, workflowBlob } = authority;
    const mark = {
      workflowId,
      repositoryId,
      actorId,
      workflowBlob,
      nonce: randomBytes(32).toString("hex"),
      requestedAt: new Date(store.now()).toISOString(),
    };
    unsent = { ...entry, dispatch: mark };
    const armed = await authorizeTransition(store, snapshot, "arm", { mark });
    if (!armed.ok) return armed;
    const fresh = await store.read();
    if (!same(fresh.state.meteredCompletion, { ...entry, dispatch: mark }))
      return hold("HOLD_COMPLETION_CHANGED");
    const { lifecycle: reloaded } = await store.load(entry.lifecycleId, fresh);
    if (
      !same(fresh.state.activeTickets[entry.lifecycleId], owner) ||
      !same(reloaded.runnerBudget?.grants?.[entry.grantId], grant)
    )
      return await authorizeTransition(store, fresh, "disarm", { mark });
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
    if (!numericId(runId) || !matchesRun(await exactAttempt(readApi, runId), runId, grant, mark))
      return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
    return await authorizeTransition(store, fresh, "bind", {
      run: { ...grant.identity, runId, runAttempt: 1 },
    });
  } catch (error) {
    if (unsent) {
      try {
        const fresh = await store.read();
        if (same(fresh.state.meteredCompletion, unsent))
          return await authorizeTransition(store, fresh, "disarm", { mark: unsent.dispatch });
      } catch {
        return hold("HOLD_COMPLETION_DISPATCH_UNCONFIRMED");
      }
    }
    return hold(
      error?.code === "REF_CONFLICT" ? "HOLD_COMPLETION_CHANGED" : "HOLD_COMPLETION_EVIDENCE"
    );
  }
}

async function runReceiver({ store, api, env, inputs, transport = createStageTransport() }) {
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
    return await settleStageOwner({
      store,
      api,
      transport,
      owner,
      lifecycle: current,
      stopped: fresh.state.stopped,
    });
  } catch {
    return hold("HOLD_COMPLETION_EVIDENCE");
  }
}

module.exports = {
  preflightCompletion,
  selectedAuthority,
  matchesRun,
  readTransition,
  stoppedTrialCompletion,
  superviseCompletion,
  runReceiver,
};
