const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { CI_WORKFLOW, numericId, runnerGrantId } = require("./native-ci-index.cjs");
const {
  STAGE_WORKFLOW,
  matchesStageRun,
  matchesPendingStage,
} = require("./stage-dispatch-contract.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { reconcileUnsentStage, reconcileStoppedStage } = require("./lifecycle-recovery.cjs");
const {
  matchesRun: matchesCompletionRun,
  stoppedTrialCompletion,
} = require("./metered-completion.cjs");

const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const elapsed = (clock, started) => Math.ceil(clock() - started);
const ascending = (ids) => [...ids].map(Number).sort((a, b) => a - b);
const conflict = (error) => [409, 422].includes(error?.status) || error?.code === "REF_CONFLICT";

function workflowPath(raw) {
  return typeof raw?.path === "string" ? raw.path.split("@")[0] : null;
}
function repositoryMatches(repo, repositoryId) {
  return (
    typeof repo?.full_name === "string" &&
    repo.full_name.toLowerCase() === REPOSITORY.toLowerCase() &&
    (repositoryId === undefined || String(repo.id) === repositoryId)
  );
}
function matchesRun(raw, owned, expectedWorkflowId) {
  const { run, native } = owned;
  if (owned.completion)
    return matchesCompletionRun(raw, run.runId, owned.completion.grant, owned.completion.dispatch);
  if (owned.dispatch) return matchesStageRun(raw, run, owned.dispatch);
  if (
    !Number.isSafeInteger(raw?.id) ||
    String(raw.id) !== run.runId ||
    raw.run_attempt !== run.runAttempt ||
    raw.workflow_id !== expectedWorkflowId ||
    workflowPath(raw) !== run.workflowPath ||
    raw.head_sha !== run.head ||
    !repositoryMatches(raw.repository, native?.target.repositoryId) ||
    !repositoryMatches(raw.head_repository, native?.target.repositoryId) ||
    !(ACTIVE.has(raw.status) || raw.status === "completed")
  )
    return false;
  if (!native) return true;
  const { target, binding } = native;
  return (
    raw.event === target.event &&
    raw.head_branch === target.headBranch &&
    String(raw.actor?.id) === target.actorId &&
    String(raw.triggering_actor?.id) === binding.triggeringActorId &&
    Array.isArray(raw.pull_requests) &&
    (target.event === "push"
      ? raw.pull_requests.length === 0
      : raw.pull_requests.length === 1 &&
        raw.pull_requests[0]?.number === binding.pullRequest &&
        raw.pull_requests[0]?.base?.ref === "main" &&
        String(raw.pull_requests[0]?.base?.repo?.id) === target.repositoryId &&
        String(raw.pull_requests[0]?.head?.repo?.id) === target.repositoryId)
  );
}

const READ_BATCH = 6;
const attemptKey = (runId, attempt) => runId + ":" + attempt;
const pendingSquashes = (state) =>
  Object.values(state.nativeMerges || {}).filter(
    ({ releaseSha, resolution }) => releaseSha === null && resolution == null
  ).length;

async function prioritizeNativeRuns(api, withinDeadline) {
  if (!withinDeadline()) return new Set();
  // List results are scheduling hints only. Every decision still needs an exact
  // ledger binding and direct workflow-attempt proof or durable settlement.
  const pages = await Promise.allSettled(
    [...ACTIVE].map((status) =>
      api.request(
        "GET",
        ROOT + "/actions/workflows/factory-ci.yml/runs?status=" + status + "&per_page=100"
      )
    )
  );
  const priorities = new Set();
  for (const response of pages) {
    if (response.status !== "fulfilled" || !Array.isArray(response.value?.workflow_runs)) continue;
    for (const run of response.value.workflow_runs) {
      if (Number.isSafeInteger(run?.id) && run.id > 0 && ACTIVE.has(run.status))
        priorities.add(String(run.id));
    }
  }
  return priorities;
}

async function inspectAttempts({
  api,
  store,
  snapshot,
  activeWorkflows,
  withinDeadline,
  cancel,
  runCache,
}) {
  const pending = new Set();
  const terminal = new Set();
  let errorCount = 0;
  const native = [];
  for (const [key, route] of Object.entries(snapshot.state.nativeCI || {})) {
    for (const [attempt, binding] of Object.entries(route.attempts)) {
      native.push({
        lifecycleId: route.lifecycleId,
        grantId: runnerGrantId(key, attempt),
        runId: binding.runId,
        runAttempt: Number(attempt),
        native: { target: route.target, binding },
      });
    }
  }
  const nativeByAttempt = new Map(
    native.map((item) => [attemptKey(item.runId, item.runAttempt), item])
  );
  const load = async (lifecycleId) => {
    const pointer = snapshot.state.lifecycleIndex[lifecycleId];
    if (!pointer) return store.load(lifecycleId, snapshot);
    const key = lifecycleId + ":" + pointer.digest;
    if (!runCache.roots.has(key)) {
      runCache.roots.set(
        key,
        store.load(lifecycleId, snapshot).catch((error) => {
          runCache.roots.delete(key);
          throw error;
        })
      );
    }
    return runCache.roots.get(key);
  };
  const inspect = async (item) => {
    if (!withinDeadline()) {
      pending.add(item.runId);
      return;
    }
    try {
      if (!numericId(item.runId)) throw Error("Unverified workflow run ID");
      const { lifecycle } = await load(item.lifecycleId);
      const grant = lifecycle.runnerBudget?.grants[item.grantId];
      const run = grant?.run;
      if (
        run?.runId !== item.runId ||
        run.runAttempt !== item.runAttempt ||
        run.workflowPath !== grant.identity.workflowPath ||
        (item.native
          ? run.workflowPath !== CI_WORKFLOW ||
            run.head !== item.native.target.head ||
            run.workflowSha !== item.native.target.workflowSha
          : item.dispatch
            ? run.workflowPath !== STAGE_WORKFLOW
            : !activeWorkflows.includes(run.workflowPath))
      )
        throw Error("Unverified workflow reservation");
      const key = attemptKey(item.runId, item.runAttempt);
      if (runCache.terminal.has(key) || (item.native && grant.status !== "reserved")) {
        terminal.add(item.runId);
        return;
      }
      if (!withinDeadline()) {
        pending.add(item.runId);
        return;
      }
      const path = ROOT + "/actions/runs/" + run.runId;
      const metadata =
        item.native || item.dispatch
          ? null
          : await api.request(
              "GET",
              ROOT + "/actions/workflows/" + run.workflowPath.split("/").at(-1)
            );
      const workflowId = item.native
        ? Number(item.native.binding.workflowId)
        : item.dispatch
          ? Number(item.dispatch.workflowId)
          : metadata?.id;
      if (
        !Number.isSafeInteger(workflowId) ||
        workflowId < 1 ||
        (!item.native && !item.dispatch && metadata?.path !== run.workflowPath)
      )
        throw Error("Unverified workflow");
      const exact = await api.request("GET", path + "/attempts/" + run.runAttempt);
      const owned = { ...item, run };
      if (!matchesRun(exact, owned, workflowId)) throw Error("Unverified run attempt");
      if (exact.status === "completed") {
        terminal.add(run.runId);
        runCache.terminal.add(key);
        return;
      }
      pending.add(run.runId);
      if (cancel && withinDeadline()) await cancel(path, owned, workflowId);
    } catch {
      pending.add(item.runId);
      errorCount++;
    }
  };
  const inspected = new Set();
  for (const worker of Object.values(snapshot.state.activeTickets)) {
    const key = attemptKey(worker.runId, worker.runAttempt);
    const route = nativeByAttempt.get(key);
    inspected.add(key);
    if (route && (route.lifecycleId !== worker.lifecycleId || route.grantId !== worker.grantId)) {
      pending.add(worker.runId);
      errorCount++;
      continue;
    }
    await inspect(route || worker);
  }
  if (native.length && !runCache.priorities)
    runCache.priorities = await prioritizeNativeRuns(api, withinDeadline);
  const likelyActive = [];
  const historical = [];
  for (const item of native) {
    if (inspected.has(attemptKey(item.runId, item.runAttempt))) continue;
    (runCache.priorities.has(item.runId) ? likelyActive : historical).push(item);
  }
  for (const entries of [likelyActive, historical]) {
    for (let offset = 0; offset < entries.length; offset += READ_BATCH)
      await Promise.all(entries.slice(offset, offset + READ_BATCH).map(inspect));
  }
  return { pending, terminal, errorCount };
}

async function persistStop(store, snapshot, withinDeadline, sleep) {
  for (;;) {
    if (!withinDeadline()) throw Error("Stop deadline reached before mutation");
    if (snapshot.legacy) throw Error("Lifecycle schema changed before stop");
    try {
      // A repeated owner's stop gets a new CAS revision even with the flag already set.
      return await store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
    } catch (error) {
      if (!conflict(error)) throw error;
      await sleep(100);
      snapshot = await store.read();
    }
  }
}

async function controlV3({
  api,
  store,
  snapshot,
  execute,
  resume,
  clock,
  sleep,
  started,
  activeWorkflows,
  stageTransport = createStageTransport(),
}) {
  const deadline = started + 55000;
  const withinDeadline = () => clock() < deadline;
  const runCache = { roots: new Map(), terminal: new Set(), priorities: null };
  const inspect = (state, cancel) =>
    inspectAttempts({
      api,
      store,
      snapshot: state,
      activeWorkflows,
      withinDeadline,
      cancel,
      runCache,
    });
  let unresolvedSquash = pendingSquashes(snapshot.state);
  let pendingDispatch = Boolean(snapshot.state.stageIntent);
  if (resume) {
    if (!snapshot.state.stopped) throw Error("Lifecycle ledger is already running");
    if (unresolvedSquash || pendingDispatch)
      return {
        preview: !execute,
        mode: "v3",
        resumable: false,
        resumed: false,
        unresolvedSquash,
        ...(pendingDispatch ? { pendingDispatch: true } : {}),
        reason: pendingDispatch
          ? "V3_DISPATCH_RECONCILIATION_REQUIRED"
          : "V3_SQUASH_RECONCILIATION_REQUIRED",
      };
    if (Object.keys(snapshot.state.activeTickets).length)
      throw Error("V3 worker slot still needs terminal reconciliation before resume");
    if (snapshot.state.meteredCompletion)
      throw Error("V3 completion still needs reconciliation before resume");
    const proof = await inspect(snapshot);
    if (proof.pending.size || !withinDeadline())
      throw Error("Active or unverified V3 workflow attempts still need reconciliation");
    if (!execute) return { preview: true, mode: "v3", resumable: true, unresolvedSquash };
    try {
      await store.save({ ...snapshot.state, stopped: false }, {}, snapshot.ref);
    } catch (error) {
      if (conflict(error)) throw Error("Lifecycle ledger changed before resume; stop retained");
      throw error;
    }
    return { preview: false, mode: "v3", resumed: true, unresolvedSquash };
  }
  if (!execute) {
    const proof = await inspect(snapshot);
    const completion = await stoppedTrialCompletion({ api, store, snapshot });
    if (completion?.run) proof.pending.add(completion.run.runId);
    const pendingCompletionRecovery = completion?.reason ??
      (snapshot.state.meteredCompletion ? "HOLD_COMPLETION_STOP_RECONCILIATION" : null);
    return {
      preview: true,
      mode: "v3",
      runIds: ascending(proof.pending),
      stopped: snapshot.state.stopped,
      unresolvedSquash,
      ...(pendingDispatch ? { pendingDispatch: true } : {}),
      ...(pendingCompletionRecovery ? { pendingCompletionRecovery } : {}),
    };
  }
  const stopRef = await persistStop(store, snapshot, withinDeadline, sleep);
  let proof = { pending: new Set(), terminal: new Set(), errorCount: 0 };
  let errorCount = 0;
  let inventoryComplete = false;
  let durableStop = true;
  let pendingDispatchReason = null;
  let pendingStageRecovery = null;
  let pendingCompletionRecovery = null;
  const attempts = new Map();
  while (withinDeadline()) {
    try {
      const current = await store.read();
      durableStop = !current.legacy && current.state.stopped;
      if (!durableStop) break;
      unresolvedSquash = pendingSquashes(current.state);
      pendingDispatch = Boolean(current.state.stageIntent);
      pendingDispatchReason = null;
      pendingStageRecovery = null;
      pendingCompletionRecovery = null;
      const cancel = async (path, attempt, workflowId) => {
        const { run } = attempt;
        const key = run.runId + ":" + run.runAttempt;
        const count = attempts.get(key) || 0;
        if (count >= 2 || !withinDeadline()) return;
        const ledger = await store.read();
        if (ledger.legacy || !ledger.state.stopped)
          throw Error("Durable stop changed before cancellation");
        if (attempt.intent && !matchesPendingStage(ledger, attempt.intent, attempt.lifecycleDigest))
          throw Error("Armed dispatch changed before cancellation");
        if (attempt.completion && ledger.ref !== attempt.completion.ref)
          throw Error("Completion reservation changed before cancellation");
        // GitHub cancels by run ID. Re-check the current attempt immediately
        // before the write, so a known predecessor never targets a later retry.
        const latest = await api.request("GET", path);
        if (!matchesRun(latest, attempt, workflowId) || !ACTIVE.has(latest.status))
          throw Error("Run attempt changed");
        if (!withinDeadline()) return;
        attempts.set(key, count + 1);
        await api.request("POST", path + (count ? "/force-cancel" : "/cancel"));
      };
      proof = await inspect(current, cancel);
      errorCount += proof.errorCount;
      let retryUnsent = false;
      const intent = current.state.stageIntent;
      let terminalStage;
      if (intent?.dispatch && withinDeadline()) {
        try {
          const found = await stageTransport.findPendingAttempt({
            store,
            api,
            grantId: intent.grantId,
            withinDeadline,
          });
          pendingDispatchReason = found.ok ? "HOLD_STAGE_RUN_PENDING" : found.reason;
          if (found.ok && found.stopped && withinDeadline()) {
            const { run, dispatch } = found;
            if (found.terminal) {
              proof.terminal.add(run.runId);
              terminalStage = {
                runId: run.runId,
                workflowSha: run.workflowSha,
                repositoryId: dispatch.repositoryId,
              };
            } else {
              proof.pending.add(run.runId);
              await cancel(ROOT + "/actions/runs/" + run.runId, found, Number(dispatch.workflowId));
            }
          }
        } catch {
          errorCount++;
        }
      }
      const [bound] = Object.values(current.state.activeTickets);
      if (bound?.dispatch && proof.terminal.has(bound.runId) && withinDeadline()) {
        pendingStageRecovery = "HOLD_STAGE_EVIDENCE_UNAVAILABLE";
        try {
          const { lifecycle } = await store.load(bound.lifecycleId, current);
          const run = lifecycle.runnerBudget?.grants[bound.grantId]?.run;
          const supported =
            lifecycle.phase === "triage" ||
            (lifecycle.phase === "plan" && lifecycle.kind === "plan") ||
            (lifecycle.phase === "code" && require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle)) ||
            require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle) ||
            require("./dependency-stage.cjs").isDependencyReview(lifecycle) ||
            require("./normal-review-context.cjs").isNormalReview(lifecycle);
          if (!supported) pendingStageRecovery = null;
          if (supported && run)
            terminalStage = {
              runId: run.runId,
              workflowSha: run.workflowSha,
              repositoryId: bound.dispatch.repositoryId,
            };
        } catch {
          errorCount++;
        }
      }
      if (terminalStage && withinDeadline()) {
        try {
          const recovered = await reconcileStoppedStage({
            store,
            api,
            transport: stageTransport,
            ...terminalStage,
          });
          if (intent?.dispatch) pendingDispatchReason = recovered.ok ? null : recovered.reason;
          if (bound) pendingStageRecovery = recovered.ok ? null : recovered.reason;
          if (recovered.ok || ["HOLD_STAGE_OWNER", "HOLD_RUNNER_OVERRUN"].includes(recovered.reason)) {
            const fresh = await store.read();
            durableStop = !fresh.legacy && fresh.state.stopped;
            if (!durableStop) break;
            pendingDispatch = Boolean(fresh.state.stageIntent);
            unresolvedSquash = pendingSquashes(fresh.state);
            if (bound && !fresh.state.activeTickets[bound.lifecycleId]) pendingStageRecovery = null;
            if (
              intent &&
              recovered.reason === "HOLD_RUNNER_OVERRUN" &&
              fresh.state.activeTickets[intent.lifecycleId]?.grantId === intent.grantId
            )
              pendingStageRecovery = recovered.reason;
          }
        } catch {
          errorCount++;
        }
      }
      // A ledger error retiring unused time must never delay cancellation of bound work.
      if (intent && !Object.hasOwn(intent, "dispatch") && withinDeadline()) {
        try {
          const disposition = await reconcileUnsentStage({
            store,
            snapshot: current,
            reason: "OWNER_STOP",
          });
          if (disposition.ok) {
            const fresh = await store.read();
            durableStop = !fresh.legacy && fresh.state.stopped;
            if (!durableStop) break;
            pendingDispatch = Boolean(fresh.state.stageIntent);
            unresolvedSquash = pendingSquashes(fresh.state);
          } else {
            retryUnsent = disposition.reason === "HOLD_STAGE_CHANGED";
          }
        } catch {
          errorCount++;
        }
      }
      if (current.state.meteredCompletion && withinDeadline()) {
        const fresh = await store.read();
        durableStop = !fresh.legacy && fresh.state.stopped;
        if (!durableStop) break;
        const completion = await stoppedTrialCompletion({ api, store, snapshot: fresh, recover: true });
        pendingCompletionRecovery = completion?.reason ??
          (!completion && fresh.state.meteredCompletion ? "HOLD_COMPLETION_STOP_RECONCILIATION" : null);
        if (completion?.terminalRunId) proof.terminal.add(completion.terminalRunId);
        if (completion?.run) {
          proof.pending.add(completion.run.runId);
          await cancel(
            ROOT + "/actions/runs/" + completion.run.runId,
            completion,
            Number(completion.completion.dispatch.workflowId)
          );
        }
      }
      inventoryComplete = withinDeadline();
      if (!proof.pending.size && !retryUnsent) break;
    } catch {
      errorCount++;
      inventoryComplete = false;
    }
    await sleep(Math.min(1000, Math.max(0, deadline - clock())));
  }
  const elapsedMs = elapsed(clock, started);
  const stopped =
    durableStop &&
    inventoryComplete &&
    proof.pending.size === 0 &&
    unresolvedSquash === 0 &&
    !pendingDispatch &&
    !pendingStageRecovery &&
    !pendingCompletionRecovery;
  return {
    preview: false,
    mode: "v3",
    stopped,
    durableStop,
    withinMinute: stopped && elapsedMs < 60000,
    elapsedMs,
    stopRef,
    unresolvedSquash,
    ...(pendingDispatch ? { pendingDispatch: true } : {}),
    ...(pendingDispatch && pendingDispatchReason ? { pendingDispatchReason } : {}),
    ...(pendingStageRecovery ? { pendingStageRecovery } : {}),
    ...(pendingCompletionRecovery ? { pendingCompletionRecovery } : {}),
    pendingRunIds: ascending(proof.pending),
    terminalRunIds: ascending([...proof.terminal].filter((id) => !proof.pending.has(id))),
    errorCount,
    reason: stopped ? "V3_WORKFLOWS_TERMINAL" : "V3_STOP_RECONCILIATION_REQUIRED",
  };
}

module.exports = { controlV3, pendingSquashes };
