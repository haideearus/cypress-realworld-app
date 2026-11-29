const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const resource = require("./resource-policy.cjs");
const { measureTerminalJob } = resource;
const index = require("./native-ci-index.cjs");

const WORKFLOW = index.CI_WORKFLOW;
const idPattern = /^[1-9]\d*$/;
const hold = (reason) => ({ ok: false, reason });

function matchesId(value, expected) {
  return Number.isSafeInteger(value) && value > 0 && String(value) === expected;
}

function sameRepository(raw, id) {
  return (
    matchesId(raw?.id, id) &&
    typeof raw?.full_name === "string" &&
    raw.full_name.toLowerCase() === REPOSITORY.toLowerCase()
  );
}

function approvedProvenance(provenance, run) {
  return (
    c.exact(provenance, [
      "workflowId",
      "workflowSha",
      "runPath",
      "repositoryId",
      "actorId",
      "triggeringActorId",
      "event",
      "pullRequest",
    ]) &&
    run.workflowPath === WORKFLOW &&
    provenance.workflowSha === run.workflowSha &&
    (provenance.runPath === WORKFLOW ||
      (typeof provenance.runPath === "string" &&
        provenance.runPath.startsWith(WORKFLOW + "@") &&
        !/[\s\\]/.test(provenance.runPath))) &&
    ["workflowId", "repositoryId", "actorId", "triggeringActorId"].every((key) =>
      c.stringMatch(idPattern, provenance[key])
    ) &&
    (provenance.event === "pull_request"
      ? Number.isSafeInteger(provenance.pullRequest) && provenance.pullRequest > 0
      : provenance.event === "push" && provenance.pullRequest === null)
  );
}

function matchesNativeRun(raw, run, proof, statuses = ["completed"]) {
  if (
    !matchesId(raw?.id, run.runId) ||
    raw.run_attempt !== run.runAttempt ||
    !matchesId(raw.workflow_id, proof.workflowId) ||
    raw.path !== proof.runPath ||
    raw.event !== proof.event ||
    raw.head_sha !== run.head ||
    !sameRepository(raw.repository, proof.repositoryId) ||
    !sameRepository(raw.head_repository, proof.repositoryId) ||
    !matchesId(raw.actor?.id, proof.actorId) ||
    !matchesId(raw.triggering_actor?.id, proof.triggeringActorId) ||
    !statuses.includes(raw.status) ||
    !Array.isArray(raw.pull_requests)
  )
    return false;
  if (proof.event === "push") return raw.head_branch === "main" && raw.pull_requests.length === 0;
  // GitHub can return the current PR head in this association on a historical attempt.
  // The attempt and job head_sha fields carry the pinned execution identity.
  const pr = raw.pull_requests[0];
  return (
    raw.pull_requests.length === 1 &&
    pr?.number === proof.pullRequest &&
    matchesId(pr.head?.repo?.id, proof.repositoryId) &&
    pr.base?.ref === "main" &&
    matchesId(pr.base?.repo?.id, proof.repositoryId)
  );
}

function readJob(raw, run, keys) {
  if (
    !Number.isSafeInteger(raw?.id) ||
    raw.id < 1 ||
    !matchesId(raw.run_id, run.runId) ||
    raw.run_attempt !== run.runAttempt ||
    raw.head_sha !== run.head ||
    !keys.has(raw.name) ||
    (raw.conclusion === "skipped" &&
      (raw.runner_id !== null || !Array.isArray(raw.steps) || raw.steps.length > 0))
  )
    return null;
  const job = {
    ...run,
    key: raw.name,
    jobId: String(raw.id),
    status: raw.status,
    conclusion: raw.conclusion,
    startedAt: raw.started_at,
    completedAt: raw.completed_at,
  };
  if (
    job.conclusion === "skipped" &&
    job.startedAt === job.completedAt &&
    measureTerminalJob({ ...job, conclusion: "neutral" }) !== null
  ) {
    // GitHub timestamps the gate decision even when no runner or step starts.
    job.startedAt = null;
    job.completedAt = null;
  }
  return measureTerminalJob(job) === null ? null : job;
}

// Only the protected binder may supply provenance, including workflowSha. The REST
// run payload does not attest that SHA. This reader can settle an existing grant.
async function readTerminalCI({ api, lifecycle, grantId, provenance }) {
  c.validateLifecycle(lifecycle);
  const budget = lifecycle.runnerBudget;
  const grant = budget && Object.hasOwn(budget.grants, grantId) ? budget.grants[grantId] : null;
  if (grant?.phase !== "ci" || !grant.run || !approvedProvenance(provenance, grant.run))
    return hold("HOLD_CI_PROVENANCE");
  const run = structuredClone(grant.run);
  const proof = structuredClone(provenance);
  const keys = new Set(budget.profile.jobs.ci.map(({ key }) => key));
  const path = ROOT + "/actions/runs/" + run.runId + "/attempts/" + run.runAttempt;
  let roster;
  try {
    const actual = await api.request("GET", path);
    if (!matchesNativeRun(actual, run, proof)) return hold("HOLD_CI_PROVENANCE");
    roster = await api.request("GET", path + "/jobs?per_page=100");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
  if (
    roster?.total_count !== keys.size ||
    !Array.isArray(roster.jobs) ||
    roster.jobs.length !== keys.size
  )
    return hold("HOLD_CI_JOB_ROSTER");
  const jobs = roster.jobs.map((job) => readJob(job, run, keys));
  if (
    jobs.some((job) => job === null) ||
    new Set(jobs.map((job) => job.key)).size !== keys.size ||
    new Set(jobs.map((job) => job.jobId)).size !== keys.size
  )
    return hold("HOLD_CI_JOB_ROSTER");
  jobs.sort((a, b) => a.key.localeCompare(b.key));
  return {
    ok: true,
    evidence: { run, jobs, evidenceDigest: c.hash({ run, proof, jobs }) },
  };
}

const read = (api, suffix) => api.request("GET", ROOT + suffix);
const isPending = ["requested", "queued", "pending", "waiting", "in_progress"];
const launchStates = new Set(["queued", "running", "waiting-ci"]);
const runnerIdentity = (target, grantId) => ({
  workflowPath: WORKFLOW,
  workflowSha: target.workflowSha,
  head: target.head,
  requestKey: grantId,
});

async function workflowAt(api, ref) {
  const file = await read(api, "/contents/" + WORKFLOW + "?ref=" + ref);
  return file?.type === "file" && file.path === WORKFLOW && c.stringMatch(c.SHA, file.sha)
    ? file.sha
    : null;
}

function hasCIJobBounds(root) {
  const jobs = root.runnerBudget?.profile.jobs.ci;
  return (
    jobs?.length === Object.keys(index.CI_TIMEOUTS).length &&
    jobs.every(
      ({ key, timeoutMinutes, cleanupMs, recordsTokens }) =>
        Object.hasOwn(index.CI_TIMEOUTS, key) &&
        timeoutMinutes >= index.CI_TIMEOUTS[key] &&
        cleanupMs >= index.CI_CLEANUP_MS &&
        !recordsTokens
    )
  );
}

async function reserveExpectedCI({
  store,
  api,
  lifecycleId,
  target,
  expectedHead,
  owner,
  mergeClaim,
}) {
  if (!index.validTarget(target) || target.workflowBlob !== index.CI_WORKFLOW_BLOB)
    return hold("HOLD_CI_PROVENANCE");
  const publishing = expectedHead !== undefined;
  if (
    publishing &&
    (target.event !== "pull_request" ||
      !c.stringMatch(c.SHA, expectedHead) ||
      expectedHead === target.head)
  )
    return hold("HOLD_CI_PROVENANCE");
  const key = index.routeKey(target);
  const grantId = index.runnerGrantId(key, 1);
  try {
    const main = await read(api, "/git/ref/heads/main");
    if (
      main?.object?.sha !== target.workflowSha ||
      (await workflowAt(api, target.workflowSha)) !== target.workflowBlob
    )
      return hold("HOLD_CI_PROVENANCE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    if (
      mergeClaim !== undefined &&
      (target.event !== "push" ||
        !index.numericId(mergeClaim.number) ||
        !c.record(mergeClaim.item) ||
        mergeClaim.item.releaseSha !== null ||
        c.json(snapshot.state.nativeMerges?.[mergeClaim.number]) !== c.json(mergeClaim.item))
    )
      return hold("HOLD_CI_MERGE_PENDING");
    const existing = snapshot.state.nativeCI?.[key];
    if (
      existing &&
      (existing.lifecycleId !== lifecycleId || c.json(existing.target) !== c.json(target))
    )
      return hold("HOLD_CI_ROUTE_CONFLICT");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    if (
      Object.values(lifecycle.runnerBudget?.grants || {}).some(({ status }) => status === "overrun")
    )
      return hold("HOLD_RUNNER_OVERRUN");
    if (!hasCIJobBounds(lifecycle)) return hold("HOLD_CI_JOB_BOUNDS");
    if (
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== (publishing ? expectedHead : target.head) ||
      (target.event === "push"
        ? lifecycle.sourceKey !== "release:" + target.head
        : lifecycle.kind !== "ticket")
    )
      return hold("HOLD_CI_PROVENANCE");
    if (
      publishing &&
      (existing ||
        lifecycle.status !== "running" ||
        lifecycle.phase !== "code" ||
        !owner ||
        c.json(snapshot.state.activeTickets[lifecycleId]) !== c.json(owner))
    )
      return hold("HOLD_CI_PUBLICATION");
    if (existing) {
      const prior = lifecycle.runnerBudget.grants[grantId];
      const fresh = await store.read();
      return prior?.status === "reserved" &&
        prior.run === null &&
        !existing.attempts[1] &&
        c.json(prior.identity) === c.json(runnerIdentity(target, grantId)) &&
        !fresh.legacy &&
        fresh.ref === snapshot.ref &&
        !fresh.state.stopped
        ? { ok: true, grantId }
        : hold("HOLD_CI_ATTEMPT");
    }
    const reserved = resource.reserveStage({
      lifecycle: publishing ? { ...lifecycle, head: target.head } : lifecycle,
      phase: "ci",
      grantId,
      identity: runnerIdentity(target, grantId),
    });
    if (!reserved.decision.ok) return reserved.decision;
    const mutation = await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycleId, mutationId: "reserve-" + grantId },
      ({ state }) => ({
        lifecycle: reserved.lifecycle,
        nativeCI: { ...state.nativeCI, [key]: { lifecycleId, target, attempts: {} } },
        ...(mergeClaim
          ? {
              nativeMerges: {
                ...state.nativeMerges,
                [mergeClaim.number]: { ...mergeClaim.item, releaseSha: target.head },
              },
            }
          : {}),
      })
    );
    const fresh = await store.read();
    return !fresh.legacy &&
      !fresh.state.stopped &&
      fresh.state.nativeCI?.[key]?.lifecycleId === lifecycleId &&
      (!publishing || (!mutation.replayed && fresh.ref === mutation.ref))
      ? { ok: true, grantId }
      : hold("HOLD_CI_LEDGER");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

function nativeInputs(runId, runAttempt) {
  return index.numericId(runId) && index.positive(runAttempt) && runAttempt <= 51;
}
async function exactAttempt(api, runId, runAttempt) {
  return read(api, "/actions/runs/" + runId + "/attempts/" + runAttempt);
}
function runBinding(raw) {
  return {
    runId: String(raw.id),
    workflowId: String(raw.workflow_id),
    triggeringActorId: String(raw.triggering_actor?.id),
    pullRequest: raw.event === "push" ? null : raw.pull_requests?.[0]?.number,
  };
}
function terminalProvenance(target, binding, runPath) {
  return {
    workflowId: binding.workflowId,
    workflowSha: target.workflowSha,
    runPath,
    repositoryId: target.repositoryId,
    actorId: target.actorId,
    triggeringActorId: binding.triggeringActorId,
    event: target.event,
    pullRequest: binding.pullRequest,
  };
}
async function matchesCurrentSource(api, target, pullRequest) {
  if (target.event === "push")
    return (await read(api, "/git/ref/heads/main"))?.object?.sha === target.head;
  if (
    !index.positive(pullRequest) ||
    (target.pullRequest !== null && target.pullRequest !== pullRequest)
  )
    return false;
  const pr = await read(api, "/pulls/" + pullRequest);
  return (
    pr?.number === pullRequest &&
    pr.state === "open" &&
    pr.head?.sha === target.head &&
    pr.head.ref === target.headBranch &&
    pr.base?.ref === "main" &&
    sameRepository(pr.head.repo, target.repositoryId) &&
    sameRepository(pr.base.repo, target.repositoryId)
  );
}
async function currentRequest({ store, api, runId, runAttempt, statuses, allowStopped = false }) {
  const raw = await exactAttempt(api, runId, runAttempt);
  if (!["push", "pull_request"].includes(raw?.event) || !statuses.includes(raw.status)) return null;
  const key = index.routeKey({ event: raw.event, head: raw.head_sha, headBranch: raw.head_branch });
  const snapshot = await store.read();
  if (snapshot.legacy || (snapshot.state.stopped && !allowStopped)) return null;
  const route = snapshot.state.nativeCI?.[key];
  if (!route) return null;
  const { target } = route;
  if (!allowStopped && target.workflowBlob !== index.CI_WORKFLOW_BLOB) return null;
  const binding = runBinding(raw);
  if (!index.numericId(binding.triggeringActorId)) return null;
  const active = await read(api, "/actions/workflows/factory-ci.yml");
  if (
    !matchesId(active?.id, binding.workflowId) ||
    active.path !== WORKFLOW ||
    (!allowStopped && active.state !== "active")
  )
    return null;
  const grantId = index.runnerGrantId(key, runAttempt);
  const identity = runnerIdentity(target, grantId);
  const boundRun = { ...identity, runId, runAttempt };
  const proof = terminalProvenance(target, binding, raw.path);
  if (!approvedProvenance(proof, boundRun) || !matchesNativeRun(raw, boundRun, proof, statuses))
    return null;
  // For the initial attempt only the publisher’s actual actor may trigger it.
  // Full reruns may be initiated by the publishing actor or this repo's owner.
  if (
    binding.triggeringActorId !== target.actorId &&
    (runAttempt === 1 || raw.triggering_actor?.login !== "haideearus")
  )
    return null;
  const { lifecycle } = await store.load(route.lifecycleId, snapshot);
  return { snapshot, route, key, binding, proof, lifecycle, grantId, identity, boundRun };
}

async function bindNativeCI({ store, api, runId, runAttempt }) {
  if (!nativeInputs(runId, runAttempt)) return hold("HOLD_CI_PROVENANCE");
  try {
    let found = await currentRequest({ store, api, runId, runAttempt, statuses: isPending });
    if (!found && runAttempt === 1) {
      const raw = await exactAttempt(api, runId, runAttempt);
      if (
        raw?.event === "push" &&
        raw.head_branch === "main" &&
        raw.path === WORKFLOW &&
        matchesId(raw.id, runId) &&
        raw.run_attempt === runAttempt &&
        isPending.includes(raw.status) &&
        sameRepository(raw.repository, String(raw.repository?.id)) &&
        sameRepository(raw.head_repository, String(raw.repository?.id)) &&
        raw.actor?.id === raw.triggering_actor?.id
      ) {
        const setup = await require("./native-ci-effects.cjs").materializeSquashCI({
          store,
          api,
          head: raw.head_sha,
          actorId: String(raw.actor?.id),
        });
        if (setup.ok)
          found = await currentRequest({ store, api, runId, runAttempt, statuses: isPending });
        else if (setup.reason === "HOLD_CI_LEDGER_CHANGED") return setup;
      }
    }
    if (!found) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, key, binding, lifecycle, grantId, identity, boundRun } = found;
    if (
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== route.target.head ||
      !hasCIJobBounds(lifecycle) ||
      !(await matchesCurrentSource(api, route.target, binding.pullRequest))
    )
      return hold("HOLD_CI_PROVENANCE");
    if (route.attempts[runAttempt]) {
      const existingGrant = lifecycle.runnerBudget.grants[grantId];
      return c.json(route.attempts[runAttempt]) === c.json(binding) &&
        existingGrant?.status === "reserved"
        ? { ok: true }
        : hold("HOLD_CI_ATTEMPT");
    }
    if (
      Object.entries(snapshot.state.nativeCI).some(
        ([other, record]) => other !== key && record.attempts[1]?.runId === runId
      )
    )
      return hold("HOLD_CI_ROUTE_CONFLICT");
    let reserved = lifecycle;
    if (runAttempt > 1) {
      const previous = route.attempts[runAttempt - 1];
      const priorGrant = lifecycle.runnerBudget.grants[index.runnerGrantId(key, runAttempt - 1)];
      if (previous?.runId !== runId || priorGrant?.status !== "settled")
        return hold("HOLD_CI_PREVIOUS_ATTEMPT");
      const roster = await read(
        api,
        "/actions/runs/" + runId + "/attempts/" + runAttempt + "/jobs?per_page=100"
      );
      if (
        !roster?.jobs?.some(
          (job) =>
            job.name === "admission" &&
            job.run_attempt === runAttempt &&
            matchesId(job.run_id, runId) &&
            job.head_sha === route.target.head &&
            isPending.includes(job.status)
        )
      )
        return hold("HOLD_CI_REQUIRES_FULL_RERUN");
      if (!lifecycle.runnerBudget.grants[grantId]) {
        const next = resource.reserveStage({ lifecycle, phase: "ci", grantId, identity });
        if (!next.decision.ok) return next.decision;
        reserved = next.lifecycle;
      }
    }
    const bound = resource.bindRunnerGrant(reserved, grantId, boundRun);
    const nextRoute = { ...route, attempts: { ...route.attempts, [runAttempt]: binding } };

    // The journal requires a persist-before-bind transition for every runner grant.
    if (runAttempt > 1 && !lifecycle.runnerBudget.grants[grantId]) {
      await store.mutateLifecycle(
        { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "reserve-" + grantId },
        () => ({ lifecycle: reserved })
      );
      return hold("HOLD_CI_RESERVING");
    }
    await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "bind-" + grantId },
      ({ state }) => ({ lifecycle: bound, nativeCI: { ...state.nativeCI, [key]: nextRoute } })
    );
    const fresh = await store.read();
    const persisted = fresh.state.nativeCI?.[key]?.attempts[runAttempt];
    return !fresh.legacy && !fresh.state.stopped && c.json(persisted) === c.json(binding)
      ? { ok: true }
      : hold("HOLD_CI_ATTEMPT");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function authorizeNativeCI({ store, api, context }) {
  const { runId, runAttempt, workflowSha } = context;
  if (!nativeInputs(runId, runAttempt) || !c.stringMatch(c.SHA, workflowSha))
    return hold("HOLD_CI_PROVENANCE");
  try {
    const found = await currentRequest({
      store,
      api,
      runId,
      runAttempt,
      statuses: ["in_progress"],
    });
    if (!found) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, binding, lifecycle, grantId, boundRun } = found;
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      c.json(route.attempts[runAttempt]) !== c.json(binding) ||
      grant?.status !== "reserved" ||
      c.json(grant.run) !== c.json(boundRun) ||
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== route.target.head ||
      Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun") ||
      !hasCIJobBounds(lifecycle) ||
      !(await matchesCurrentSource(api, route.target, binding.pullRequest)) ||
      (await workflowAt(api, workflowSha)) !== route.target.workflowBlob
    )
      return hold("HOLD_CI_AUTHORIZATION");
    const fresh = await store.read();
    return !fresh.legacy && fresh.ref === snapshot.ref && !fresh.state.stopped
      ? { ok: true, attempt: String(runAttempt), runId }
      : hold("HOLD_CI_LEDGER_CHANGED");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function settleNativeCI({ store, api, runId, runAttempt }) {
  if (!nativeInputs(runId, runAttempt)) return hold("HOLD_CI_PROVENANCE");
  try {
    const found = await currentRequest({
      store,
      api,
      runId,
      runAttempt,
      statuses: ["completed"],
      allowStopped: true,
    });
    if (!found) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, binding, lifecycle, proof, grantId } = found;
    if (c.json(route.attempts[runAttempt]) !== c.json(binding)) return hold("HOLD_CI_ATTEMPT");
    const readResult = await readTerminalCI({ api, lifecycle, grantId, provenance: proof });
    if (!readResult.ok) return readResult;
    const result = resource.settleGrant({
      lifecycle,
      grantId,
      terminalEvidence: readResult.evidence,
    });
    if (!result.replayed && result.lifecycle !== lifecycle) {
      await store.mutateLifecycle(
        { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "settle-" + grantId },
        () => ({ lifecycle: result.lifecycle })
      );
    }
    return result.settled ? { ok: true } : hold(result.reason || "HOLD_CI_SETTLEMENT");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function currentPullCI({ store, api, lifecycleId, head, branch, pullRequest }) {
  if (!index.positive(pullRequest)) return hold("HOLD_CI_PROVENANCE");
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const key = index.routeKey({ event: "pull_request", head, headBranch: branch });
    const route = snapshot.state.nativeCI?.[key];
    if (
      route?.lifecycleId !== lifecycleId ||
      lifecycle.head !== head ||
      Object.values(lifecycle.runnerBudget?.grants || {}).some(
        ({ status }) => status === "overrun"
      ) ||
      !(await matchesCurrentSource(api, route.target, pullRequest))
    )
      return hold("HOLD_CI_PROVENANCE");
    const first = route.attempts[1];
    if (first?.pullRequest !== pullRequest) return hold("HOLD_CI_RESERVATION");
    const raw = await read(api, "/actions/runs/" + first.runId);
    if (
      !index.positive(raw?.run_attempt) ||
      raw.status !== "completed" ||
      raw.conclusion !== "success"
    )
      return hold("HOLD_CI_PENDING");
    const binding = route.attempts[raw.run_attempt];
    const grantId = index.runnerGrantId(key, raw.run_attempt);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (!binding || c.json(binding) !== c.json(runBinding(raw)) || grant?.status !== "settled")
      return hold("HOLD_CI_ATTEMPT");
    const proof = terminalProvenance(route.target, binding, raw.path);
    if (!matchesNativeRun(raw, grant.run, proof)) return hold("HOLD_CI_PROVENANCE");
    const checked = await readTerminalCI({ api, lifecycle, grantId, provenance: proof });
    if (!checked.ok || checked.evidence.jobs.some(({ conclusion }) => conclusion !== "success"))
      return hold("HOLD_CI_EVIDENCE");
    const replay = resource.settleGrant({ lifecycle, grantId, terminalEvidence: checked.evidence });
    const fresh = await store.read();
    if (!replay.settled || !replay.replayed || fresh.ref !== snapshot.ref || fresh.state.stopped)
      return hold("HOLD_CI_LEDGER_CHANGED");
    return { ok: true, runId: grant.run.runId, runAttempt: grant.run.runAttempt, head };
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

module.exports = {
  readTerminalCI,
  reserveExpectedCI,
  bindNativeCI,
  authorizeNativeCI,
  settleNativeCI,
  currentPullCI,
  hasCIJobBounds,
  workflowAt,
};
