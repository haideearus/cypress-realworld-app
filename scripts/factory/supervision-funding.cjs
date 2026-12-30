const { randomBytes } = require("node:crypto");
const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { ROOT } = require("./github.cjs");
const { publicRepository, numericId } = require("./stage-dispatch-contract.cjs");
const { CI_CLEANUP_MS } = require("./native-ci-index.cjs");
const { validWeek, weekKey } = require("./feature-contract.cjs");
const { PICKUP_WINDOW_MS, pickupWindowStart } = require("./wake-contract.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const { readObservationTrialPolicy, parseObservationTrialPolicy } = require("./observation-trial-policy.cjs");
const { assertObservationTrialCost, readObservationTrialCostReceipt } = require("./observation-trial-cost.cjs");
const {
  MANUAL_PILOT_ISSUE, REBASE_ID, manualPilotMode, manualPilotPhaseAvailable, manualPilotRebased,
} = require("./manual-v3-pilot.cjs");

const hold = (reason) => ({ ok: false, reason });
const path = ".github/workflows/factory-funded-supervision.yml";
const same = (left, right) => c.json(left) === c.json(right);
const permissions = new WeakMap();
const get = (api, route) => api.request("GET", ROOT + route);
const runDetails = (api, runId) => get(api, `/actions/runs/${runId}/attempts/1`);
const grantFor = (tick) => `supervision-run:${tick}`;
const pendingWeeksPath = "supervision-funding/pending-weeks.json";
const pendingRunStatuses = new Set(["waiting", "pending", "requested", "queued", "in_progress"]);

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

async function manualPilotWindowMode(store, snapshot, head) {
  if (snapshot.legacy) return null;
  const { state, ref } = snapshot;
  const id = state.sources["issue:" + MANUAL_PILOT_ISSUE];
  if (!id) return null;
  const { lifecycle } = await store.load(id, snapshot);
  if (!manualPilotRebased(state, lifecycle)) return null;
  const marker = state.mutations[REBASE_ID];
  const receipt = await store.readJson(marker.path, ref, marker.digest);
  if (receipt?.lifecycle?.head !== head || receipt.lifecycle.id !== id) return null;
  if (state.stopped) return "reconcile";

  const pickup = pendingManualCompletion(state, lifecycle, head) ||
    pendingManualCI(state, lifecycle, head) ||
    (lifecycle.status === "queued" && manualPilotPhaseAvailable(lifecycle, lifecycle.phase)) ||
    pendingManualInitialReview(state, lifecycle, head);
  return pickup ? "pickup" : "reconcile";
}

async function manualPilotWindowAvailable(store, snapshot, head) {
  return (await manualPilotWindowMode(store, snapshot, head)) === "pickup";
}

function pendingManualCompletion(state, lifecycle, controllerHead) {
  const { companionId, receiverIdentity } = require("./metered-completion-contract.cjs");
  const pending = state.meteredCompletion;
  if (pending?.lifecycleId !== lifecycle.id || pending.grantId !== companionId(pending.stageGrantId))
    return false;
  const grants = lifecycle.runnerBudget.grants;
  const pair = grants[pending.grantId];
  const stage = grants[pending.stageGrantId];
  if (pair?.phase !== "completion" || !["code", "review"].includes(stage?.phase) ||
      stage.identity?.workflowSha !== controllerHead || !same(pair.identity, receiverIdentity(stage.identity)) ||
      Object.values(grants).filter(({ phase }) => phase === stage.phase).length !== 1)
    return false;
  const owner = state.activeTickets?.[lifecycle.id];
  if (owner && (owner.grantId !== pending.stageGrantId || owner.runId !== stage.run?.runId ||
      owner.runAttempt !== stage.run?.runAttempt || owner.runAttempt !== 1))
    return false;
  if (pair.status === "reserved") return true;
  return pair.status === "settled" && pair.run?.runAttempt === 1 &&
    c.stringMatch(c.DIGEST, pair.terminalDigest);
}

function pendingManualCI(state, lifecycle, controllerHead) {
  if (lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci") return false;
  const { routeKey, runnerGrantId, CI_WORKFLOW, isManualTrialCI } = require("./native-ci-index.cjs");
  const key = routeKey({ event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + MANUAL_PILOT_ISSUE });
  const route = state.nativeCI?.[key];
  if (!isManualTrialCI(route?.target?.workflowBlob) || route.target.workflowSha !== controllerHead ||
      !require("./factory-pr-identity.cjs").normalReviewPublicationMatches(lifecycle, route, state))
    return false;
  const grantId = runnerGrantId(key, 1);
  const grant = lifecycle.runnerBudget.grants[grantId];
  const identity = { workflowPath: CI_WORKFLOW, workflowSha: controllerHead, head: lifecycle.head, requestKey: grantId };
  if (grant?.phase !== "ci" || !same(grant.identity, identity)) return false;
  const binding = route.attempts?.[1];
  if (!binding) return grant.status === "reserved" && grant.run === null;
  if (binding.triggeringActorId !== route.target.actorId ||
      grant.run?.runId !== binding.runId || grant.run.runAttempt !== 1)
    return false;
  return grant.status === "reserved" ||
    (grant.status === "settled" && c.stringMatch(c.DIGEST, grant.terminalDigest));
}

function pendingManualInitialReview(state, lifecycle, controllerHead) {
  const completedReview =
    (["merge", "code"].includes(lifecycle.phase) && lifecycle.status === "queued") ||
    (lifecycle.phase === "review" && ["held-evidence", "waiting-provider", "queued"].includes(lifecycle.status));
  if (!completedReview) return false;
  const { routeKey, isManualTrialCI } = require("./native-ci-index.cjs");
  const { normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");
  const initial = require("./initial-review-check.cjs");
  const key = routeKey({ event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + MANUAL_PILOT_ISSUE });
  const route = state.nativeCI?.[key];
  const target = route?.target;
  const grantId = initial.grantIdFor(key);
  const grants = lifecycle.runnerBudget.grants;
  const check = grants[grantId];
  const reviews = Object.values(grants).filter(({ phase }) => phase === "review");
  const [review] = reviews;
  return isManualTrialCI(target?.workflowBlob) && target.workflowSha === controllerHead &&
    normalReviewPublicationMatches(lifecycle, route, state) && route.initialReview?.grantId === grantId &&
    initial.isManualTrialReview(route.initialReview.workflowBlob) &&
    check?.phase === "review-check" && check.status === "reserved" && check.run === null &&
    same(check.identity, initial.identityFor(target, key)) &&
    !state.mutations["settle:" + c.hash(grantId)] &&
    reviews.length === 1 && review?.status === "settled" && review.run?.runAttempt === 1 &&
    review.identity?.head === lifecycle.head && review.identity.workflowSha === controllerHead;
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
    const value = await store.readJson(path, ref);
    // Only an authenticated 404 means absent. JSON null or any other scalar
    // must not erase a meter, a pending window or an earlier amendment.
    if (!value || typeof value !== "object") c.fail("Malformed supervision record");
    return value;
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

// The setup week allowed six worst-case jobs. A paid AI allowance is
// independent of this model-free meter. Accept only the reviewed transition
// between these exact profiles, in the same week, with no pending work.
const priorWeekly = "c53ab976d037ee92c4c2eb5c31cc926da156c326a8f074623d334d53bf97d2e3";
const regularWeekly = "9c6f61ced17dc3135e96352f3f128ae7e37edf1987cdb9270a8512c5fc02f98a";

async function weeklyAmendment(store, snapshot, tick, meter, profile, stamp) {
  if (meter.overrun || meter.committedMs !== 0 ||
      meter.policyId !== priorWeekly || meter.approvedMs !== 6 * 600999 ||
      stamp.authority.policyId !== regularWeekly || c.hash(profile) !== regularWeekly ||
      profile.totalRunnerMs !== 36 * 600999 || !profileFits(profile)) return null;
  const previous = selectedAuthority({ digest: priorWeekly });
  const next = selectedAuthority({ digest: regularWeekly });
  if (!validAuthority(previous, priorWeekly) || !validAuthority(next, regularWeekly) || !same(next, stamp.authority) ||
      !same(next, { ...previous, policyId: regularWeekly })) return null;
  const { week } = ledgerPaths(tick);
  const target = `supervision-funding/${week}/allowance.json`;
  const [{ ticks }, weeks, existing] = await Promise.all([
    loadPendingWeek(store, snapshot, week),
    loadPendingWeeks(store, snapshot),
    readOptional(store, target, snapshot.ref),
  ]);
  if (meter.week !== week || ticks.length || weeks.includes(week) || existing !== null) return null;
  return { [target]: c.json({
    version: 1, from: meter, priorRef: snapshot.ref, tick,
    workflowSha: stamp.workflowSha, policyId: regularWeekly, approvedMs: profile.totalRunnerMs,
  }) };
}

function allowanceAt(tick, meter, requiredMs) {
  // Always align on a real pickup window across daylight saving and year changes.
  const { week } = ledgerPaths(tick);
  let lo = 0, hi = 8 * 24 * 60 * 60000 / PICKUP_WINDOW_MS;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ledgerPaths(tick + mid * PICKUP_WINDOW_MS).week === week) lo = mid;
    else hi = mid;
  }
  return {
    availableMs: meter.approvedMs - meter.committedMs - meter.consumedMs,
    committedMs: meter.committedMs,
    requiredMs,
    nextWeek: new Date(tick + hi * PICKUP_WINDOW_MS).toISOString(),
  };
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
    !c.exact(stamp, ["tick", "nonce", "requestedAt", "workflowSha", "authority",
      ...(Object.hasOwn(stamp ?? {}, "manualPilotIssue") ? ["manualPilotIssue"] : [])]) ||
    (Object.hasOwn(stamp ?? {}, "manualPilotIssue") && stamp.manualPilotIssue !== MANUAL_PILOT_ISSUE) ||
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

// Read the same durable, registered sponsorship the started worker will admit.
async function readWaitingSupervisionReservation({ store, api, runId }) {
  if (!numericId(runId)) return null;
  const tick = pickupWindowStart(store.now());
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped !== false) return null;
  const selected = (store.selectRunnerProfile || r.selectProfile)("supervision");
  if (!selected?.ok || !profileFits(selected.profile)) return null;
  const authority = selectedAuthority(selected);
  if (!validAuthority(authority, selected.digest)) return null;

  const runPath = `/actions/runs/${runId}`;
  const [reservation, meter, head, run, attempt] = await Promise.all([
    loadWindow(store, snapshot, tick),
    loadMeter(store, snapshot, tick),
    controllerRevision(api, authority),
    get(api, runPath),
    get(api, runPath + "/attempts/1"),
  ]);
  if (!reservation || !meter || !head) return null;
  const { grant, stamp, lifecycle, dispatchArmedAt } = reservation;
  const runnerMs = r.stageRunnerMs(lifecycle, "triage");
  // GitHub timestamps the run and its first attempt separately. Check each against the signed window.
  const matches = (row) => matchesStamp(row, reservation) &&
    row.actor.type === "Bot" && row.triggering_actor.type === "Bot" &&
    Date.parse(row.created_at) <= store.now();
  if (
    !c.isCanonicalDate(dispatchArmedAt) ||
    head !== stamp.workflowSha ||
    !same(stamp.authority, authority) ||
    lifecycle.policyId !== selected.digest ||
    !same(lifecycle.runnerBudget.profile, selected.profile) ||
    grant.status !== "reserved" || grant.run !== null || grant.runnerMs !== runnerMs ||
    meter.policyId !== selected.digest || meter.approvedMs !== selected.profile.totalRunnerMs ||
    meter.overrun || meter.committedMs < runnerMs ||
    ![run, attempt].every((row) => matches(row) && row.id === Number(runId) &&
      pendingRunStatuses.has(row.status) && row.status === run.status && row.conclusion === null &&
      row.check_suite_id === run.check_suite_id) ||
    !Number.isSafeInteger(run.check_suite_id) || run.check_suite_id <= 0
  )
    return null;

  const { week } = ledgerPaths(tick);
  const params = new URLSearchParams({ event: "workflow_dispatch", head_sha: head,
    created: `${new Date(tick).toISOString()}..${new Date(tick + PICKUP_WINDOW_MS).toISOString()}`,
    per_page: "100" });
  const [weeks, { ticks }, { value: roster, link }] = await Promise.all([
    loadPendingWeeks(store, snapshot),
    loadPendingWeek(store, snapshot, week),
    api.readPage(`${ROOT}/actions/workflows/${authority.workflowId}/runs?${params}`),
  ]);
  if (
    !weeks.includes(week) || !ticks.includes(tick) || link !== null ||
    !Array.isArray(roster?.workflow_runs) || roster.workflow_runs.length > 100 ||
    roster.total_count !== roster.workflow_runs.length
  )
    return null;
  const exact = roster.workflow_runs.filter(matches);
  if (exact.length !== 1 || exact[0].id !== run.id || exact[0].check_suite_id !== run.check_suite_id ||
      exact[0].status !== run.status || exact[0].conclusion !== null || exact[0].created_at !== run.created_at)
    return null;
  return { ref: snapshot.ref, tick, head, authority, grantId: grantFor(tick), runnerMs,
    runCreatedAt: run.created_at, stampDigest: c.hash({ stamp, dispatchArmedAt }),
    ...(stamp.manualPilotIssue === MANUAL_PILOT_ISSUE ? { manualPilotIssue: MANUAL_PILOT_ISSUE } : {}) };
}

function createSupervisionFunding({
  authorityFor = selectedAuthority,
  checkCost = require("./cost-guard.cjs").assertZeroCostConfig,
  verifyEnvironment = (input) => require("./supervision-protection.cjs").verifyFundedSupervisionEnvironment(input),
} = {}) {
  async function request({ api, configApi = api, store, env, services, tick, signal, expectedControllerSha, manualPilotIssue }) {
    let unsent;
    try {
      if (
        env?.FACTORY_SUPERVISION_MODE !== "reserved" ||
        !Number.isSafeInteger(tick) ||
        pickupWindowStart(store.now()) !== tick
      )
        return hold("HOLD_SUPERVISION_WINDOW");
      if (signal?.aborted) return hold("HOLD_SUPERVISION_DEADLINE");
      if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
      const manual = manualPilotIssue === MANUAL_PILOT_ISSUE;
      if (manualPilotIssue !== undefined && (!manual || !manualPilotMode(env) ||
          !c.stringMatch(c.SHA, expectedControllerSha))) return hold("HOLD_MANUAL_V3_PILOT");
      const trial = readObservationTrialPolicy(env);
      const policySetting = env.FACTORY_OBSERVATION_TRIAL_POLICY;
      const receiptSetting = env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT;
      if (trial === null || (!trial && receiptSetting)) return hold("HOLD_COST_CONFIGURATION");
      const trialReceipt = trial ? readObservationTrialCostReceipt(env) : null;
      if (!trial) checkCost({ env, services, requiresModel: false, now: store.now() });
      const selected = (store.selectRunnerProfile || r.selectProfile)("supervision");
      if (!selected?.ok || !profileFits(selected.profile)) return hold("HOLD_POLICY_NOT_SELECTED");
      const authority = authorityFor(selected);
      if (
        !validAuthority(authority, selected.digest) ||
        authority.appId !== env.FACTORY_SUPERVISION_APP_ID
      )
        return hold("HOLD_SUPERVISION_AUTHORITY");
      const bindingSetting = env.FACTORY_SUPERVISION_PROTECTION_BINDING;
      const { parseFundedSupervisionBinding } = require("./supervision-protection.cjs");
      const binding = parseFundedSupervisionBinding(bindingSetting);
      if (!binding || binding.workflowBlob !== authority.workflowBlob)
        return hold("HOLD_SUPERVISION_ENVIRONMENT");

      async function inspectSource() {
        const [revision, environment, trialVariable] = await Promise.allSettled([
          controllerRevision(api, authority),
          Promise.resolve().then(() => verifyEnvironment({ api, configApi, binding, signal })),
          trial ? get(configApi, "/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY") : null,
        ]);
        const snapshot = await store.read();
        return {
          snapshot,
          scoped: manual && await manualPilotWindowAvailable(store, snapshot, expectedControllerSha),
          head: revision.status === "fulfilled" ? revision.value : null,
          environmentReady: environment.status === "fulfilled" && environment.value === true,
          trialSetting: trialVariable.status === "fulfilled" ? trialVariable.value : null,
        };
      }

      function admissionHold(source, expectedHead) {
        const now = store.now();
        if (signal?.aborted) return "HOLD_SUPERVISION_DEADLINE";
        if (pickupWindowStart(now) !== tick) return "HOLD_SUPERVISION_WINDOW";
        if (source.snapshot.legacy) return "HOLD_SUPERVISION_MODE";
        if (source.snapshot.state.stopped !== false) return "FACTORY_STOPPED";
        if (manual && !source.scoped) return "HOLD_MANUAL_V3_PILOT";
        if (!source.head || source.head !== expectedHead ||
          (expectedControllerSha !== undefined && source.head !== expectedControllerSha))
          return "HOLD_SUPERVISION_AUTHORITY";
        if (!source.environmentReady || env.FACTORY_SUPERVISION_PROTECTION_BINDING !== bindingSetting)
          return "HOLD_SUPERVISION_ENVIRONMENT";
        if (env.CLAUDE_CODE_OAUTH_TOKEN) return "PAID_PATH_FORBIDDEN";
        if (env.FACTORY_OBSERVATION_TRIAL_POLICY !== policySetting ||
            env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT !== receiptSetting)
          return "HOLD_COST_CONFIGURATION";
        if (!trial) return null;
        if (
          authority.repositoryId !== trial.repositoryId ||
          source.trialSetting?.name !== "FACTORY_OBSERVATION_TRIAL_POLICY" ||
          parseObservationTrialPolicy(source.trialSetting.value)?.digest !== trial.digest ||
          (env.GITHUB_WORKFLOW_SHA && env.GITHUB_WORKFLOW_SHA !== expectedHead)
        )
          return "HOLD_COST_CONFIGURATION";
        try {
          assertObservationTrialCost({
            env: { ...env, GITHUB_WORKFLOW_SHA: expectedHead },
            controllerSha: expectedHead, receipt: trialReceipt, now,
          });
        } catch (error) {
          return error?.code === "PAID_PATH_FORBIDDEN" ? error.code : "HOLD_COST_CONFIGURATION";
        }
        return null;
      }

      const initial = await inspectSource();
      const workflowSha = initial.head;
      const beforeReserve = admissionHold(initial, workflowSha);
      if (beforeReserve) return hold(beforeReserve);
      const grantId = grantFor(tick);
      const stamp = {
        tick,
        nonce: randomBytes(32).toString("hex"),
        requestedAt: new Date(store.now()).toISOString(),
        workflowSha,
        authority,
        ...(manual ? { manualPilotIssue } : {}),
      };
      const funded = await transition(store, initial.snapshot, tick, "reserve", {
        grantId,
        stamp,
        profile: selected.profile,
      });
      if (!funded.ok) return funded;
      unsent = { store, tick, grantId, nonce: stamp.nonce, armedAt: null };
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
      const unarmed = await inspectSource();
      const beforeArm = admissionHold(unarmed, workflowSha);
      if (beforeArm) return await withdraw(beforeArm, null);
      const armedAt = new Date(store.now()).toISOString();
      const armed = await transition(store, unarmed.snapshot, tick, "arm", {
        grantId,
        nonce: stamp.nonce,
        armedAt,
      });
      if (!armed.ok) return await withdraw(armed.reason, null);
      unsent.armedAt = armedAt;
      const source = await inspectSource();
      const beforeSend = admissionHold(source, workflowSha) ||
        (source.snapshot.ref !== armed.ref ? "HOLD_SUPERVISION_LEDGER_CHANGED" : null);
      if (beforeSend) return await withdraw(beforeSend, armedAt);
      // Only a known reservation and arm that were never submitted can be refunded.
      unsent = null;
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
      if (unsent) await withdrawBeforeSend({ ...unsent, reason: "SOURCE_EVIDENCE_UNAVAILABLE" });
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
        (reserved.stamp.manualPilotIssue === MANUAL_PILOT_ISSUE) !== manualPilotMode(env) ||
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
  configApi = api,
  env,
  services,
  tick,
  controller = createSupervisionFunding(),
  signal,
  recoverOnly = false,
  expectedControllerSha,
  manualPilotIssue,
}) {
  if (env?.FACTORY_SUPERVISION_MODE !== "reserved" || pickupWindowStart(store.now()) !== tick)
    return hold("HOLD_SUPERVISION_WINDOW");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  const manual = manualPilotIssue === MANUAL_PILOT_ISSUE;
  if (manualPilotIssue !== undefined && (!manual || !manualPilotMode(env) ||
      !c.stringMatch(c.SHA, expectedControllerSha))) return hold("HOLD_MANUAL_V3_PILOT");
  let settled = 0;
  let pending = 0;
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_SUPERVISION_MODE");
    if (manual && !(await manualPilotWindowMode(store, snapshot, expectedControllerSha)))
      return hold("HOLD_MANUAL_V3_PILOT");
    for (const priorTick of await dueWindows(store, snapshot, tick)) {
      if (signal?.aborted) return { ...hold("HOLD_SUPERVISION_DEADLINE"), settled, pending };
      if (manual) {
        const prior = await loadWindow(store, snapshot, priorTick);
        if (prior?.stamp.manualPilotIssue !== MANUAL_PILOT_ISSUE || prior.stamp.workflowSha !== expectedControllerSha)
          continue;
      }
      const result = await controller.settle({ store, api, tick: priorTick });
      if (result.ok) settled++;
      else if (result.reason !== "HOLD_RUNNER_OVERRUN") pending++;
    }
    if (signal?.aborted) return { ...hold("HOLD_SUPERVISION_DEADLINE"), settled, pending };
    if (recoverOnly) return { ok: true, reason: "SUPERVISION_RECONCILED", settled, pending };
    const requested = await controller.request({ store, api, configApi, env, services, tick, signal,
      ...(expectedControllerSha === undefined ? {} : { expectedControllerSha }),
      ...(manualPilotIssue === undefined ? {} : { manualPilotIssue }) });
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
  weeklyAmendment,
  allowanceAt,
  loadMeter,
  loadWindow,
  changePending,
  runSponsorTick,
  readWaitingSupervisionReservation,
  manualPilotWindowAvailable,
  manualPilotWindowMode,
};
