const { randomBytes } = require("node:crypto");
const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { ROOT } = require("./github.cjs");
const { publicRepository, numericId } = require("./stage-dispatch-contract.cjs");
const { CI_CLEANUP_MS } = require("./native-ci-index.cjs");
const { validWeek, weekKey } = require("./feature-contract.cjs");
const { PICKUP_WINDOW_MS, pickupWindowStart } = require("./wake-contract.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");

const hold = (reason) => ({ ok: false, reason });
const path = ".github/workflows/factory-funded-supervision.yml";
const same = (left, right) => c.json(left) === c.json(right);
const permissions = new WeakMap();
const get = (api, route) => api.request("GET", ROOT + route);
const runDetails = (api, runId) => get(api, `/actions/runs/${runId}/attempts/1`);
const grantFor = (tick) => `supervision-run:${tick}`;
const pendingWeeksPath = "supervision-funding/pending-weeks.json";

function readFundingProof(proof, store, snapshot) {
  const entry = permissions.get(proof);
  return entry?.store === store && entry.ref === snapshot.ref ? entry : null;
}

function transition(store, snapshot, tick, action, data) {
  const proof = Object.freeze({});
  permissions.set(proof, { store, ref: snapshot.ref, tick, action, ...data });
  return store.updateSupervisionFunding(proof);
}

function selectedAuthority(profile) {
  const registry = require("./supervision-authority.json");
  if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
  const records = registry.records.filter(({ policyId }) => policyId === profile.digest);
  return records.length === 1 ? records[0] : null;
}

function validAuthority(authority, profileId, { historical = false } = {}) {
  const withApp = !historical || Object.hasOwn(authority ?? {}, "appId");
  return (
    c.exact(authority, [
      "policyId",
      "workflowId",
      "workflowBlob",
      "repositoryId",
      "actorId",
      "actorLogin",
      ...(withApp ? ["appId"] : []),
    ]) &&
    authority.policyId === profileId &&
    /^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/.test(authority.actorLogin) &&
    [authority.workflowId, authority.repositoryId, authority.actorId].every(numericId) &&
    (!withApp || numericId(authority.appId)) &&
    c.stringMatch(c.SHA, authority.workflowBlob)
  );
}

function profileFits(profile) {
  const jobs = profile?.jobs?.triage;
  return (
    profile?.kind === "supervision" &&
    jobs?.length === 1 &&
    jobs[0].key === "pickup" &&
    jobs[0].timeoutMinutes === 5 &&
    jobs[0].cleanupMs >= CI_CLEANUP_MS &&
    jobs[0].recordsTokens === false
  );
}

function fundedTimerTitle(tick, nonce) {
  return `Funded supervision / ${tick} ${nonce}`;
}

function matchesStamp(raw, { stamp, dispatchArmedAt }, { late = false } = {}) {
  if (
    !numericId(String(raw?.id)) ||
    raw.path !== path ||
    raw.run_attempt !== 1 ||
    raw.head_branch !== "main"
  )
    return false;
  const started = Date.parse(raw.created_at);
  const requested = Date.parse(dispatchArmedAt ?? stamp.requestedAt);
  return (
    raw.event === "workflow_dispatch" &&
    raw.workflow_id === Number(stamp.authority.workflowId) &&
    raw.head_sha === stamp.workflowSha &&
    publicRepository(raw.repository, stamp.authority.repositoryId) &&
    publicRepository(raw.head_repository, stamp.authority.repositoryId) &&
    raw.display_title === fundedTimerTitle(stamp.tick, stamp.nonce) &&
    Number.isFinite(started) &&
    started >= Math.floor(requested / 1000) * 1000 &&
    (late || pickupWindowStart(started) === stamp.tick) &&
    [raw.actor, raw.triggering_actor].every(
      (actor) =>
        actor?.login === stamp.authority.actorLogin && actor.id === Number(stamp.authority.actorId)
    )
  );
}

async function controllerRevision(api, authority) {
  const [main, repository, workflow] = await Promise.all([
    get(api, "/branches/main"),
    get(api, ""),
    get(api, `/actions/workflows/${authority.workflowId}`),
  ]);
  const head = main?.commit?.sha;
  if (
    main?.name !== "main" ||
    main.protected !== true ||
    !c.stringMatch(c.SHA, head) ||
    !publicRepository(repository, authority.repositoryId) ||
    workflow?.id !== Number(authority.workflowId) ||
    workflow.path !== path ||
    workflow.state !== "active"
  )
    return null;
  const file = await get(api, `/contents/${path}?ref=${head}`);
  return file?.type === "file" && file.path === path && file.sha === authority.workflowBlob
    ? head
    : null;
}

function initialize(week, workflowSha, profile) {
  const sourceKey = `supervision:${week}`;
  const criteriaHash = c.hash("Factory shared model-free supervision");
  return r.initializeRunnerBudget(
    {
      id: `lc-${c.hash(sourceKey)}`,
      kind: "supervision",
      sourceKey,
      issue: null,
      criteriaHash,
      phase: "triage",
      status: "queued",
      head: workflowSha,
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
    profile
  );
}

function ledgerPaths(tick) {
  if (!Number.isSafeInteger(tick) || pickupWindowStart(tick) !== tick)
    c.fail("Invalid supervision window");
  const week = weekKey(new Date(tick));
  const parent = `supervision-funding/${week}`;
  return { week, meterPath: `${parent}/meter.json`, windowPath: `${parent}/${tick}.json` };
}

async function readOptional(store, path, ref) {
  try {
    return await store.readJson(path, ref);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function loadPendingWeeks(store, snapshot) {
  const weeks = (await readOptional(store, pendingWeeksPath, snapshot.ref)) ?? [];
  if (
    !Array.isArray(weeks) ||
    weeks.some((week, i) => !validWeek(week) || (i > 0 && week <= weeks[i - 1]))
  )
    c.fail("Invalid pending supervision weeks");
  return weeks;
}

async function loadPendingWeek(store, snapshot, week) {
  const path = `supervision-funding/${week}/pending.json`;
  const ticks = (await readOptional(store, path, snapshot.ref)) ?? [];
  if (
    !Array.isArray(ticks) ||
    ticks.some(
      (tick, i) =>
        !Number.isSafeInteger(tick) ||
        tick < 0 ||
        pickupWindowStart(tick) !== tick ||
        weekKey(new Date(tick)) !== week ||
        (i > 0 && tick <= ticks[i - 1])
    )
  )
    c.fail("Invalid pending supervision windows");
  return { path, ticks };
}

async function changePending(store, snapshot, tick, add) {
  const { week } = ledgerPaths(tick);
  const [weeks, { path, ticks }] = await Promise.all([
    loadPendingWeeks(store, snapshot),
    loadPendingWeek(store, snapshot, week),
  ]);
  if (weeks.includes(week) !== Boolean(ticks.length) || (add && ticks.includes(tick)))
    c.fail("Inconsistent pending supervision index");
  // Old receipts without a pending index can still be settled by exact tick.
  if (!add && !ticks.includes(tick)) return {};
  const windows = add
    ? [...ticks, tick].sort((a, b) => a - b)
    : ticks.filter((value) => value !== tick);
  const otherWeeks = weeks.filter((value) => value !== week);
  if (windows.length) otherWeeks.push(week);
  return { [path]: c.json(windows), [pendingWeeksPath]: c.json(otherWeeks.sort()) };
}

async function dueWindows(store, snapshot, tick) {
  const weeks = await loadPendingWeeks(store, snapshot);
  if (!weeks.length) return [];
  const round = Math.floor(tick / PICKUP_WINDOW_MS);
  const rotatingWeek = weeks[round % weeks.length];
  const immediate = tick - PICKUP_WINDOW_MS;
  const immediateWeek = weekKey(new Date(immediate));
  const [rotation, recent] = await Promise.all([
    loadPendingWeek(store, snapshot, rotatingWeek),
    rotatingWeek !== immediateWeek && weeks.includes(immediateWeek)
      ? loadPendingWeek(store, snapshot, immediateWeek)
      : null,
  ]);
  if (!rotation.ticks.length || (recent && !recent.ticks.length))
    c.fail("Inconsistent pending supervision weeks");
  const windows = rotation.ticks.filter((value) => value < tick);
  const rotating = windows[Math.floor(round / weeks.length) % windows.length];
  return [
    ...new Set(
      [
        (recent ?? (rotatingWeek === immediateWeek ? rotation : null))?.ticks.includes(immediate)
          ? immediate
          : undefined,
        rotating,
      ].filter((value) => value !== undefined)
    ),
  ];
}

async function loadMeter(store, snapshot, tick) {
  const { week, meterPath } = ledgerPaths(tick);
  const meter = await readOptional(store, meterPath, snapshot.ref);
  if (!meter) return null;
  const fields = ["approvedMs", "committedMs", "consumedMs"];
  if (
    !c.exact(meter, ["week", "policyId", "overrun", ...fields]) ||
    meter.week !== week ||
    !c.stringMatch(c.DIGEST, meter.policyId) ||
    typeof meter.overrun !== "boolean" ||
    fields.some((key) => !Number.isSafeInteger(meter[key]) || meter[key] < 0) ||
    meter.committedMs > meter.approvedMs - meter.consumedMs
  )
    c.fail("Invalid supervision balance");
  return meter;
}

async function loadWindow(store, snapshot, tick) {
  const { week, windowPath } = ledgerPaths(tick);
  const record = await readOptional(store, windowPath, snapshot.ref);
  if (!record) return null;
  const { stamp, lifecycle, grantId, dispatchArmedAt } = record;
  c.validateLifecycle(lifecycle);
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (
    !c.exact(stamp, ["tick", "nonce", "requestedAt", "workflowSha", "authority"]) ||
    !c.exact(record, [
      "stamp",
      "lifecycle",
      "grantId",
      ...(Object.hasOwn(record, "dispatchArmedAt") ? ["dispatchArmedAt"] : []),
    ]) ||
    grant?.phase !== "triage" ||
    stamp.tick !== tick ||
    grantId !== grantFor(tick) ||
    lifecycle.sourceKey !== `supervision:${week}` ||
    Object.keys(lifecycle.runnerBudget.grants).length !== 1 ||
    !profileFits(lifecycle.runnerBudget.profile) ||
    !c.stringMatch(c.DIGEST, stamp.nonce) ||
    !c.isCanonicalDate(stamp.requestedAt) ||
    stamp.workflowSha !== grant.identity.workflowSha ||
    grant.identity.workflowPath !== path ||
    !validAuthority(stamp.authority, lifecycle.policyId, {
      historical: dispatchArmedAt === undefined,
    }) ||
    (typeof dispatchArmedAt === "string" &&
      (!c.isCanonicalDate(dispatchArmedAt) ||
        Date.parse(dispatchArmedAt) < Date.parse(stamp.requestedAt) ||
        pickupWindowStart(Date.parse(dispatchArmedAt)) !== tick)) ||
    (dispatchArmedAt !== undefined &&
      dispatchArmedAt !== null &&
      typeof dispatchArmedAt !== "string")
  )
    c.fail("Invalid supervision window receipt");
  return { stamp, grant, lifecycle, dispatchArmedAt };
}

async function withdrawBeforeSend({ store, tick, grantId, nonce, armedAt, reason }) {
  try {
    const snapshot = await store.read();
    return await transition(store, snapshot, tick, "unsent", { grantId, nonce, armedAt, reason });
  } catch {
    return hold("HOLD_SUPERVISION_EVIDENCE");
  }
}

function createSupervisionFunding({
  authorityFor = selectedAuthority,
  checkCost = require("./cost-guard.cjs").assertZeroCostConfig,
} = {}) {
  async function request({ api, store, env, services, tick, signal }) {
    try {
      if (
        env?.FACTORY_SUPERVISION_MODE !== "reserved" ||
        !Number.isSafeInteger(tick) ||
        pickupWindowStart(store.now()) !== tick
      )
        return hold("HOLD_SUPERVISION_WINDOW");
      if (signal?.aborted) return hold("HOLD_SUPERVISION_DEADLINE");
      checkCost({ env, services, requiresModel: false, now: store.now() });
      if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
      const selected = (store.selectRunnerProfile || r.selectProfile)("supervision");
      if (!selected?.ok || !profileFits(selected.profile)) return hold("HOLD_POLICY_NOT_SELECTED");
      const authority = authorityFor(selected);
      if (
        !validAuthority(authority, selected.digest) ||
        authority.appId !== env.FACTORY_SUPERVISION_APP_ID
      )
        return hold("HOLD_SUPERVISION_AUTHORITY");
      const workflowSha = await controllerRevision(api, authority);
      if (!workflowSha) return hold("HOLD_SUPERVISION_AUTHORITY");
      const snapshot = await store.read();
      if (snapshot.legacy) return hold("HOLD_SUPERVISION_MODE");
      const grantId = grantFor(tick);
      const stamp = {
        tick,
        nonce: randomBytes(32).toString("hex"),
        requestedAt: new Date(store.now()).toISOString(),
        workflowSha,
        authority,
      };
      const funded = await transition(store, snapshot, tick, "reserve", {
        grantId,
        stamp,
        profile: selected.profile,
      });
      if (!funded.ok) return funded;
      const currentSha = await controllerRevision(api, authority).catch(() => null);
      const beforeSend = () =>
        signal?.aborted
          ? "HOLD_SUPERVISION_DEADLINE"
          : pickupWindowStart(store.now()) !== tick
            ? "HOLD_SUPERVISION_WINDOW"
            : currentSha !== workflowSha
              ? "HOLD_SUPERVISION_AUTHORITY"
              : null;
      const withdraw = async (reason, armedAt) => {
        await withdrawBeforeSend({
          store,
          tick,
          grantId,
          nonce: stamp.nonce,
          armedAt,
          reason:
            reason === "HOLD_SUPERVISION_AUTHORITY"
              ? "WORKFLOW_REVISION_CHANGED"
              : "SOURCE_EVIDENCE_UNAVAILABLE",
        });
        return hold(reason);
      };
      const unarmed = beforeSend();
      if (unarmed) return await withdraw(unarmed, null);
      const armSnapshot = await store.read();
      const armedAt = new Date(store.now()).toISOString();
      const beforeArm = beforeSend();
      if (beforeArm) return await withdraw(beforeArm, null);
      const armed = await transition(store, armSnapshot, tick, "arm", {
        grantId,
        nonce: stamp.nonce,
        armedAt,
      });
      if (!armed.ok) return armed;
      const final = beforeSend();
      if (final) return await withdraw(final, armedAt);
      try {
        await api.request(
          "POST",
          `${ROOT}/actions/workflows/${authority.workflowId}/dispatches`,
          {
            ref: "main",
            inputs: {
              timer_tick: String(tick),
              supervision_nonce: stamp.nonce,
              supervision_sha: workflowSha,
            },
          },
          { retryQuota: false }
        );
      } catch {
        return hold("HOLD_SUPERVISION_DISPATCH_UNCONFIRMED");
      }
      return { ok: true, reason: "SUPERVISION_DISPATCH_REQUESTED", tick, grantId };
    } catch (error) {
      return hold(
        error.code === "REF_CONFLICT" || [409, 422].includes(error.status)
          ? "HOLD_SUPERVISION_LEDGER_CHANGED"
          : (error.code ?? "HOLD_SUPERVISION_EVIDENCE")
      );
    }
  }

  async function admit({ store, api, env, tick, raw, nonce }) {
    try {
      if (
        env?.FACTORY_SUPERVISION_MODE !== "reserved" ||
        pickupWindowStart(store.now()) !== tick ||
        !numericId(String(raw?.id))
      )
        return hold("HOLD_SUPERVISION_WINDOW");
      const snapshot = await store.read();
      if (snapshot.legacy) return hold("HOLD_SUPERVISION_MODE");
      const grantId = grantFor(tick);
      const reserved = await loadWindow(store, snapshot, tick);
      const current = await runDetails(api, String(raw.id));
      if (
        !reserved ||
        reserved.dispatchArmedAt === null ||
        reserved.stamp.nonce !== nonce ||
        reserved.grant.status !== "reserved" ||
        !matchesStamp(current, reserved) ||
        current.id !== raw.id ||
        current.status !== "in_progress"
      )
        return hold("HOLD_SUPERVISION_FUNDING");
      const run = { ...reserved.grant.identity, runId: String(current.id), runAttempt: 1 };
      if (!reserved.grant.run)
        return await transition(store, snapshot, tick, "bind", { grantId, run });
      return same(reserved.grant.run, run) && (await store.read()).ref === snapshot.ref
        ? { ok: true, grantId }
        : hold("HOLD_SUPERVISION_FUNDING");
    } catch {
      return hold("HOLD_SUPERVISION_FUNDING");
    }
  }

  async function settle({ store, api, tick }) {
    try {
      let snapshot = await store.read();
      if (snapshot.legacy) return hold("HOLD_SUPERVISION_MODE");
      const grantId = grantFor(tick);
      let reserved = await loadWindow(store, snapshot, tick);
      if (!reserved) return hold("HOLD_SUPERVISION_TERMINAL");
      if (reserved.grant.status === "unsent")
        return { ok: true, reason: "SUPERVISION_UNSENT", grantId };
      if (reserved.dispatchArmedAt === null) {
        if (pickupWindowStart(store.now()) <= tick) return hold("HOLD_SUPERVISION_TERMINAL");
        return await transition(store, snapshot, tick, "unsent", {
          grantId,
          nonce: reserved.stamp.nonce,
          armedAt: null,
          reason: "SOURCE_EVIDENCE_UNAVAILABLE",
        });
      }
      if (!reserved.grant.run) {
        const params = new URLSearchParams({
          event: "workflow_dispatch",
          head_sha: reserved.stamp.workflowSha,
          created: `${new Date(reserved.stamp.tick).toISOString()}..${new Date(reserved.stamp.tick + 2 * PICKUP_WINDOW_MS).toISOString()}`,
          per_page: "100",
        });
        const result = await get(
          api,
          `/actions/workflows/${reserved.stamp.authority.workflowId}/runs?${params}`
        );
        if (
          !Array.isArray(result?.workflow_runs) ||
          result.total_count !== result.workflow_runs.length ||
          result.total_count > 100
        )
          return hold("HOLD_SUPERVISION_TERMINAL");
        const matches = result.workflow_runs.filter((run) =>
          matchesStamp(run, reserved, { late: true })
        );
        if (matches.length !== 1) return hold("HOLD_SUPERVISION_TERMINAL");
        const raw = await runDetails(api, String(matches[0].id));
        if (!matchesStamp(raw, reserved, { late: true }) || raw.id !== matches[0].id)
          return hold("HOLD_SUPERVISION_TERMINAL");
        const run = { ...reserved.grant.identity, runId: String(raw.id), runAttempt: 1 };
        const bound = await transition(store, snapshot, tick, "bind", { grantId, run });
        if (!bound.ok) return bound;
        snapshot = await store.read();
        reserved = await loadWindow(store, snapshot, tick);
      }
      const run = reserved?.grant.run;
      if (!run) return hold("HOLD_SUPERVISION_TERMINAL");
      const raw = await runDetails(api, run.runId);
      if (
        !matchesStamp(raw, reserved, { late: true }) ||
        raw.id !== Number(run.runId) ||
        raw.status !== "completed"
      )
        return hold("HOLD_SUPERVISION_TERMINAL");
      const roster = await get(api, `/actions/runs/${run.runId}/attempts/1/jobs?per_page=100`);
      const jobs = readAttemptJobs({
        roster,
        run,
        keys: new Set(["pickup"]),
        hostHead: run.workflowSha,
      });
      if (!jobs) return hold("HOLD_SUPERVISION_TERMINAL");
      return await transition(store, snapshot, tick, "settle", {
        grantId,
        evidence: { run, jobs, evidenceDigest: c.hash({ run, jobs }) },
      });
    } catch {
      return hold("HOLD_SUPERVISION_TERMINAL");
    }
  }

  return { request, admit, settle };
}

async function runSponsorTick({
  store,
  api,
  env,
  services,
  tick,
  controller = createSupervisionFunding(),
  signal,
}) {
  if (env?.FACTORY_SUPERVISION_MODE !== "reserved" || pickupWindowStart(store.now()) !== tick)
    return hold("HOLD_SUPERVISION_WINDOW");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  let settled = 0;
  let pending = 0;
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_SUPERVISION_MODE");
    for (const priorTick of await dueWindows(store, snapshot, tick)) {
      if (signal?.aborted) return { ...hold("HOLD_SUPERVISION_DEADLINE"), settled, pending };
      const result = await controller.settle({ store, api, tick: priorTick });
      if (result.ok) settled++;
      else if (result.reason !== "HOLD_RUNNER_OVERRUN") pending++;
    }
    if (signal?.aborted) return { ...hold("HOLD_SUPERVISION_DEADLINE"), settled, pending };
    const requested = await controller.request({ store, api, env, services, tick, signal });
    return { ...requested, settled, pending };
  } catch {
    return {
      ...hold(signal?.aborted ? "HOLD_SUPERVISION_DEADLINE" : "HOLD_SUPERVISION_EVIDENCE"),
      settled,
      pending,
    };
  }
}

module.exports = {
  createSupervisionFunding,
  fundedTimerTitle,
  readFundingProof,
  grantFor,
  path,
  initialize,
  ledgerPaths,
  loadMeter,
  loadWindow,
  changePending,
  runSponsorTick,
};
