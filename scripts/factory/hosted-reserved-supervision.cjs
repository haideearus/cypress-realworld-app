const { setTimeout: delay } = require("node:timers/promises");
const { json } = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { decideProtection } = require("./pr-protection-host.cjs");
const { scanOnce } = require("./pr-protection-scan.cjs");
const { roles } = require("./native-ci-protection.cjs");
const { trialRoles } = require("./trial-protection.cjs");
const { supervisionProtectionEnvironment, parseFundedSupervisionBinding } = require("./supervision-protection.cjs");
const { runSponsorTick, loadWindow, fundedTimerTitle, readWaitingSupervisionReservation } =
  require("./supervision-funding.cjs");
const { pickupWindowStart, PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
const { reconcileNativeCI } = require("./ci-admission.cjs");
const { superviseCompletion } = require("./metered-completion.cjs");
const { receiverIdentity, hasBounds } = require("./metered-completion-contract.cjs");
const { reconcileExpiredReviewObserver } = require("./lifecycle-recovery.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { STAGE_WORKFLOW, validDispatch } = require("./stage-dispatch-contract.cjs");
const { readReadyIssues, MAX_QUEUE_PAGES } = require("./automation.cjs");
const { ownerIssue, ordinaryScope, ordinaryTurn } = require("./ordinary-admission.cjs");
const { drillIssueReason, criteriaHash } = require("./controller.cjs");
const { selectNextStage } = require("./lifecycle-engine.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { installedRoleCapability, installedPilotCapability } = require("./runtime-authority.cjs");
const { readHandoff, readPredecessor, verifyHandoff, scopedLifecycles, stagedPrimaryCurrent,
  reserveFirstMainReplacement, replacementMutationFor, successorSelection, handoffTriageRunway } =
  require("./ordinary-handoff.cjs");
const { heldCodeQueuedReason } = require("./pilot-runtime-scope.cjs");
const functional = require("./functional-stage.cjs");

const expected = {
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "true",
  FACTORY_DEPLOYMENT_HOLD: "true",
  FACTORY_SUPERVISION_MODE: "reserved",
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_METERED_COMPLETION: "reserved",
  FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
  FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
  FACTORY_EXTERNAL_PICKUP_ENABLED: "false",
  FACTORY_ORDINARY_PICKUP_ENABLED: "true",
  FACTORY_ORDINARY_PILOT_ISSUE: "",
  FACTORY_OBSERVATION_TRIAL_POLICY: "",
  FACTORY_MAX_CONCURRENT_TICKETS: "1",
};
const optional = ["FACTORY_AUTOMERGE_ENABLED", "FACTORY_ACTIVITY_ISSUE_NUMBER",
  "FACTORY_FUNCTIONAL_DISCOVERY_ENABLED", functional.qualificationVariable];
const scopes = new Map([
  ...Object.entries(roles).map(([role, spec]) => [role, spec.environment]),
  ...Object.entries(trialRoles).map(([role, spec]) => [role, spec.environment]),
  ["review-status", "factory-pr-quota-review-status"],
  ["supervision-pickup", supervisionProtectionEnvironment],
]);
const actorId = "356310548";
const openWork = state => state.stageIntent || state.meteredCompletion || Object.keys(state.activeTickets).length;
const waitingForStamp = (rows, stamp) => rows.filter(item =>
  item.display_title === fundedTimerTitle(stamp.tick, stamp.nonce) && item.status === "waiting"
);

async function superviseHostedWindow({ snapshot, reconcile, fundedRun, approveFunded, eligible, sponsor, waitForFunded,
  current, recoverable = async () => false }) {
  const accounting = await reconcile();
  if (accounting?.code) return accounting;
  let run;
  for (const allowSettlement of [true, false]) {
    const view = await snapshot();
    if (view.legacy) return { code: "HOLD_LEGACY_LEDGER" };
    if (view.state.stopped) return { code: "STOPPED" };
    if (!current()) return { code: "HOLD_SUPERVISION_WINDOW" };
    run = await fundedRun(view);
    if (run) break;
    if (openWork(view.state) && !(await recoverable(view))) return { code: "WORKER_BUSY" };
    const ready = await eligible(view, allowSettlement);
    if (ready === "INITIAL_REVIEW_SETTLED" && allowSettlement) continue;
    if (ready !== true) return { code: ready ? "WAITING_FOR_REVIEW_GATE" : "IDLE" };
    if (!current()) return { code: "HOLD_SUPERVISION_WINDOW" };
    const sent = await sponsor(view);
    if (!sent.ok && sent.reason !== "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED")
      return { code: sent.reason };
    run = await waitForFunded();
    break;
  }
  if (!run) return { code: "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED" };
  if (!current()) return { code: "HOLD_SUPERVISION_WINDOW" };
  const decision = await approveFunded(run);
  return { code: decision.status < 300 ? "SUPERVISION_APPROVED" : decision.code };
}

async function settings(configApi) {
  const names = [...Object.keys(expected), ...optional];
  return Object.fromEntries(await Promise.all(names.map(async name => {
    const row = await configApi.request("GET", ROOT + "/actions/variables/" + name).catch(error => {
      if (error.status === 404 && (expected[name] === "" || optional.includes(name))) return null;
      throw error;
    });
    if (row && (row.name !== name || typeof row.value !== "string")) throw Error("Repository variable changed");
    return [name, row?.value ?? ""];
  })));
}

async function readHostedCostPolicy(configApi, legacyPolicy) {
  const read = async name => {
    const row = await configApi.request("GET", ROOT + "/actions/variables/" + name);
    if (row?.name !== name || typeof row.value !== "string") throw Error("Invalid repository variable");
    return row.value;
  };
  try {
    const mode = await read("FACTORY_SHARED_ZERO_COST_POLICY_ENABLED").catch(error => {
      if (error?.status === 404) return "";
      throw error;
    });
    if (!mode || mode.toLowerCase() === "false") return legacyPolicy;
    if (mode.toLowerCase() !== "true") return null;
    const raw = await read("FACTORY_SHARED_ZERO_COST_POLICY");
    if (Buffer.byteLength(raw) > 24_000) return null;
    const policy = JSON.parse(raw);
    return policy?.controls?.cloudflare?.status === "not-used" ? policy : null;
  } catch {
    return null;
  }
}

// The initial approval can outlive a settings or budget change during a
// long proof read. Reuse the captured policy only if it is still authorized.
async function currentReviewAuthorization({ configApi, live, policy, legacyPolicy, current }) {
  try {
    if (!current() || !policy || live.FACTORY_ENABLED !== "true" ||
        live.FACTORY_AUTOMATION_ENABLED !== "true" || live.FACTORY_DEPLOYMENT_HOLD !== "true" ||
        live.FACTORY_MAX_CONCURRENT_TICKETS !== "1") return false;
    const names = Object.keys(live).filter(name => name !== "FACTORY_ACTIVITY_ISSUE_NUMBER");
    const [active, matches] = await Promise.all([
      readHostedCostPolicy(configApi, legacyPolicy),
      Promise.all(names.map(async name => {
        try {
          const row = await configApi.request("GET", ROOT + "/actions/variables/" + name);
          return row?.name === name && row.value === live[name];
        } catch (error) {
          return error?.status === 404 && live[name] === "" &&
            (expected[name] === "" || optional.includes(name));
        }
      })),
    ]);
    return !!active && matches.every(Boolean) && (active === legacyPolicy) === (policy === legacyPolicy) &&
      json(active) === json(policy) && current();
  } catch {
    return false;
  }
}

function eligiblePhase(lifecycle, phase, now) {
  if (!["code", "review"].includes(phase)) return true;
  if (lifecycle.reason !== heldCodeQueuedReason && installedRoleCapability(phase)) return true;
  return Boolean(installedPilotCapability(phase, {
    issue: lifecycle.issue, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId, now,
  }));
}

// Ordinary selection already chose this ticket ahead of new intake. Reconcile
// its exact native check before allocating a pickup job. Historical checks
// still use their normal rotation in the funded worker. A settled receipt,
// including a failed one, always requires a fresh selection.
async function prepareOrdinaryMerge({ reader, store, view, head, lifecycle, allowSettlement }) {
  const wait = "WAITING_FOR_REVIEW_GATE";
  const c = require("./lifecycle-contract.cjs");
  const ix = require("./native-ci-index.cjs");
  const initial = require("./initial-review-check.cjs");
  if (view.legacy || view.state.stopped || openWork(view.state) ||
      lifecycle.kind !== "ticket" || lifecycle.phase !== "merge" || lifecycle.status !== "queued" ||
      lifecycle.dependencyOrigin || lifecycle.observationTrial ||
      view.state.lifecycleIndex[lifecycle.id]?.digest !== c.hash(lifecycle) ||
      !initial.hasJobBounds(lifecycle)) return wait;
  const key = ix.routeKey({
    event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + lifecycle.issue,
  });
  const route = view.state.nativeCI?.[key];
  const id = initial.grantIdFor(key);
  const grant = lifecycle.runnerBudget?.grants?.[id];
  if (!route?.initialReview || route.lifecycleId !== lifecycle.id ||
      route.initialReview.grantId !== id || !initial.protectedWorkflow(route.initialReview.workflowBlob) ||
      !ix.validTarget(route.target) || route.target.event !== "pull_request" ||
      ix.routeKey(route.target) !== key || route.target.workflowSha !== head ||
      grant?.phase !== "review-check" || json(grant.identity) !== json(initial.identityFor(route.target, key)))
    return wait;
  if (grant.status === "settled")
    return await require("./review-check-refresh.cjs").meteredGatePassed({ store, api: reader, lifecycle }) || wait;
  if (!allowSettlement || grant.status !== "reserved" || grant.run !== null) return wait;
  const result = await initial.settle({ api: reader, store, snapshot: view, key, route, lifecycle });
  return result.ok ? "INITIAL_REVIEW_SETTLED" : wait;
}

async function eligibleOrdinary(input) {
  return (await ordinaryReadiness({ ...input, allowSettlement: false })) === true;
}

async function ordinaryReadiness({ reader, store, view, env, head, now, signal, staged, allowSettlement = false }) {
  if (!(await verifyWeeklyTestedMain(reader, head)).ok) return false;
  if (staged) {
    if (!(await readPredecessor({ plan: staged, store, snapshot: view }))) return false;
    const handoff = await verifyHandoff({ plan: staged, store, api: reader, snapshot: view, head, now });
    if (handoff) return !(await productionIncident(reader)) && !(await drillIssueReason(reader, handoff.issue));
  }
  if (openWork(view.state)) return false;
  const turn = !staged && ordinaryScope(env) === "all"
    ? await ordinaryTurn({ reader, store, view, env, now, signal, head })
    : null;
  if (turn?.hold) return false;
  if (turn?.current?.phase === "merge")
    return prepareOrdinaryMerge({ reader, store, view, head, lifecycle: turn.current, allowSettlement });
  if (turn?.current) return true;
  if (turn?.recovery) return !await productionIncident(reader);
  let incident;
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    signal.throwIfAborted();
    const rows = turn ? turn.pages[page - 1] : await readReadyIssues(reader, page);
    for (const issue of rows) {
      if ((staged && (issue.number !== staged.predecessor || criteriaHash(issue) !== staged.predecessorCriteriaHash)) ||
          !ownerIssue(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER))) continue;
      if (require("./qualification-exercise.cjs").reservedIssue(issue.number)) continue;
      const id = view.state.sources["issue:" + issue.number];
      if (id) {
        if (turn?.yielded.has(id) || !Object.hasOwn(view.state.lifecycleIndex, id)) continue;
        const { lifecycle } = await store.load(id, view);
        if (require("./manual-v3-pilot.cjs").manualPilotRebased(view.state, lifecycle)) continue;
        const selection = selectNextStage({ state: view.state, now: new Date(now()).toISOString(), queue: [lifecycle] });
        if (lifecycle.criteriaHash === criteriaHash(issue) && selection.ok &&
            (!staged || eligiblePhase(lifecycle, selection.phase, now()))) return true;
      } else if (!staged) {
        incident ??= await productionIncident(reader);
        if (!incident && !(await drillIssueReason(reader, issue))) return true;
      }
    }
    if (rows.length < 100) break;
  }
  return false;
}

async function eligibleQualification({ reader, store, view, qualification, head, now, costDeadline,
  recoverable = async () => false }) {
  if (!functional.qualificationMatches(qualification, head, now()) ||
      (openWork(view.state) && !(await recoverable(view))) ||
      Object.values(view.state.nativeMerges ?? {}).some((effect) => effect.resolution === null && effect.releaseSha === null))
    return false;
  const source = functional.qualificationSource(qualification);
  const id = view.state.sources[source.sourceKey];
  if (id) {
    const { lifecycle } = await store.load(id, view);
    if (!functional.isFunctionalLifecycle(lifecycle) || lifecycle.status !== "queued") return false;
  }
  const profile = (store.selectRunnerProfile || require("./resource-policy.cjs").selectProfile)(
    "discovery", functional.qualificationProfileScope
  );
  if (!profile.ok || !functional.qualificationRunway(qualification, profile.profile, now(), costDeadline))
    return false;
  return (await verifyWeeklyTestedMain(reader, head)).ok && !(await productionIncident(reader));
}

async function recoverableScopedTriage({ store, view, staged, head, now, costDeadline }) {
  const { state } = view;
  const intent = state.stageIntent;
  const entry = state.meteredCompletion;
  if (!staged || view.legacy || state.stopped || intent?.phase !== "triage" ||
      Object.hasOwn(intent, "dispatch") || Object.keys(state.activeTickets).length ||
      !entry || entry.lifecycleId !== intent.lifecycleId || entry.stageGrantId !== intent.grantId ||
      entry.dispatch !== null || Object.hasOwn(entry, "attempt") ||
      state.sources["issue:" + staged.successor] !== intent.lifecycleId) return false;
  const { lifecycle } = await store.load(intent.lifecycleId, view);
  if (!successorSelection({ plan: staged, state, lifecycle, now }) || lifecycle.status !== "queued" ||
      (lifecycle.nextEligibleAt !== null && Date.parse(lifecycle.nextEligibleAt) > now) ||
      lifecycle.head !== head || !hasBounds(lifecycle)) return false;
  const { grants, profile } = lifecycle.runnerBudget;
  const stage = grants[intent.grantId];
  if (stage.run !== null || stage.identity.workflowPath !== STAGE_WORKFLOW ||
      stage.identity.workflowSha !== head || stage.identity.head !== head ||
      !profile.jobs.triage?.length || profile.jobs.triage.some(job => job.recordsTokens !== false)) return false;
  const identity = receiverIdentity(stage.identity);
  const completion = grants[identity.requestKey];
  return entry.grantId === identity.requestKey && completion?.status === "reserved" && completion.run === null &&
    json(completion.identity) === json(identity) &&
    handoffTriageRunway(staged, lifecycle, now, costDeadline);
}

async function bindPendingStage({ store, api, reader, view, transport, signal }) {
  const stage = view.state.stageIntent;
  if (!validDispatch(stage?.dispatch)) return null;
  const { lifecycle } = await store.load(stage.lifecycleId, view);
  const grant = lifecycle.runnerBudget?.grants?.[stage.grantId];
  if (grant?.identity?.workflowPath !== STAGE_WORKFLOW || grant.status !== "reserved" ||
    grant.run !== null || stage.dispatch.actorId !== actorId) return null;
  const found = await transport.findPendingAttempt({ store, api: reader, grantId: stage.grantId,
    withinDeadline: () => !signal.aborted });
  if (!found.ok) return found;
  return transport.reconcile({ store, api, grantId: stage.grantId, runId: found.run.runId,
    canBind: () => !signal.aborted });
}

function createHostedSupervisor(host) {
  const { policy: legacyPolicy, binding, sponsorPrivateKey, quotaPrivateKey } = host;
  if ((legacyPolicy !== undefined && legacyPolicy?.controls?.cloudflare?.status !== "not-used") ||
    !sponsorPrivateKey || !quotaPrivateKey || !parseFundedSupervisionBinding(JSON.stringify(binding)))
    throw Error("Hosted supervisor settings or verified scheduler policy are unavailable");
  return async ({ tick, signal: incoming }) => {
    const now = Date.now;
    const windowMs = tick + PICKUP_WINDOW_MS - now();
    if (!Number.isSafeInteger(tick) || pickupWindowStart(now()) !== tick || windowMs < 1)
      return { code: "HOLD_SUPERVISION_WINDOW" };
    const signal = AbortSignal.any([incoming, AbortSignal.timeout(windowMs)]);
    const { makeHostedClients } = require("./hosted-supervision-github.cjs");
    const { api: provider, reader, configApi, openApproval, cancelExpiredReview, cancelStalledCompletion, ensureStageTag } =
      await makeHostedClients({ sponsorPrivateKey, quotaPrivateKey }, { signal, now });
    const [live, policy] = await Promise.all([settings(configApi), readHostedCostPolicy(configApi, legacyPolicy)]);
    // Accounting can still reconcile an already-bound run during a policy outage.
    const services = policy ?? {};
    const costDeadline = Date.parse(services.validUntil);
    const staged = readHandoff(live);
    const qualification = functional.readQualification(live);
    if (qualification === null) return { code: "HOLD_FUNCTIONAL_SOURCE" };
    if (!Object.entries(expected).every(([name, value]) => {
      if (["FACTORY_ENABLED", "FACTORY_AUTOMATION_ENABLED"].includes(name)) return ["true", "false"].includes(live[name]);
      if (staged && ["FACTORY_ORDINARY_PICKUP_ENABLED", "FACTORY_ORDINARY_PILOT_ISSUE"].includes(name)) return true;
      if (qualification && name === "FACTORY_ORDINARY_PICKUP_ENABLED") return live[name] === "false";
      return live[name] === value;
    }) ||
      !["true", "false"].includes(live.FACTORY_AUTOMERGE_ENABLED)) return { code: "HOLD_SUPERVISION_MODE" };
    const main = await reader.request("GET", ROOT + "/branches/main");
    if (main?.name !== "main" || main.protected !== true || !/^[a-f0-9]{40}$/.test(main?.commit?.sha ?? ""))
      return { code: "HOLD_SUPERVISION_EVIDENCE" };

    const env = {
      ...live, GITHUB_REPOSITORY: ROOT.slice(7), GITHUB_WORKFLOW_SHA: main.commit.sha,
      FACTORY_REPOSITORY_PRIVATE: "false", FACTORY_RUNNER_CLASS: "github-standard-public",
      FACTORY_CLAUDE_RUNTIME: "factory-supervisor-sdk@0.3.322", FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
      FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify(binding), FACTORY_METERED_COMPLETION_ACTOR_ID: actorId,
      FACTORY_SUPERVISION_APP_ID: "5746792",
    };
    const costCurrent = () => {
      try {
        return assertZeroCostConfig({ env, services, requiresModel: false }).verified === true;
      } catch {
        return false;
      }
    };
    const current = () => !signal.aborted && pickupWindowStart(now()) === tick && costCurrent();
    const confirmStaged = async () => !staged || (await Promise.all(
      ["FACTORY_ORDINARY_PILOT_ISSUE", "FACTORY_ORDINARY_PICKUP_ENABLED", "FACTORY_DEPLOYMENT_HOLD",
        "FACTORY_ENABLED", "FACTORY_AUTOMATION_ENABLED"].map(async name => {
        const row = await configApi.request("GET", ROOT + "/actions/variables/" + name);
        return row?.name === name && row.value === live[name];
      })
    )).every(Boolean);
    const qualificationKey = qualification && functional.qualificationSource(qualification).sourceKey;
    const allowed = view => qualification
      ? new Set([view.state.sources[qualificationKey]].filter(Boolean))
      : scopedLifecycles(view, staged);
    const foreground = view => qualification ? new Set() : scopedLifecycles(view, staged, false);
    const api = { ...provider, async request(method, path, body, options) {
      if (method === "POST" && path.endsWith("/dispatches") &&
          (!(await scopedForward()) || !current())) throw Error("Hosted workflow dispatch authorization ended");
      return provider.request(method, path, body, options);
    } };
    const store = new LifecycleStore(api, { writeEnabled: true, now });
    const scopedForward = async snapshot => {
      if (!qualification) return !staged ||
        (await confirmStaged() && await stagedPrimaryCurrent({ plan: staged, store, snapshot: snapshot ?? await store.read() }));
      const currentSettings = await settings(configApi);
      return currentSettings[functional.qualificationVariable] === live[functional.qualificationVariable] &&
        functional.qualificationMatches(functional.readQualification(currentSettings), main.commit.sha, now(), false);
    };
    const decisionApi = { ...reader, request(method, path, body) {
      return method === "GET" ? reader.request(method, path, body) : api.request(method, path, body);
    } };
    const confirmAuthorization = () =>
      currentReviewAuthorization({ configApi, live, policy, legacyPolicy, current });
    const decision = ({ runId, role }) => decideProtection({
      api: decisionApi, store, runId, role, mode: "approve", env, signal,
      confirmReviewApproval: confirmAuthorization,
      async openApproval() {
        if (!(await scopedForward()) || !current()) throw Error("Hosted approval authorization ended");
        const approve = await openApproval({ runId, environment: scopes.get(role) });
        return async (path, body) => {
          if (!(await scopedForward()) || !current()) throw Error("Hosted approval authorization ended");
          return approve(path, body);
        };
      },
    });
    const fundedRun = async view => {
      const row = await loadWindow(store, view, tick);
      if (!row?.dispatchArmedAt || row.grant.run || row.grant.status !== "reserved") return null;
      const params = new URLSearchParams({ event: "workflow_dispatch", head_sha: row.stamp.workflowSha,
        created: `${new Date(tick).toISOString()}..${new Date(tick + PICKUP_WINDOW_MS).toISOString()}`, per_page: "100" });
      const { value, link } = await reader.readPage(ROOT + "/actions/workflows/" + row.stamp.authority.workflowId + "/runs?" + params);
      if (link !== null || !Array.isArray(value.workflow_runs) || value.total_count !== value.workflow_runs.length)
        throw Error("Incomplete funded runner evidence");
      const matches = waitingForStamp(value.workflow_runs, row.stamp);
      if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id)) return null;
      const runId = String(matches[0].id);
      return await readWaitingSupervisionReservation({ store, api: reader, runId }) ? runId : null;
    };
    const sponsorInput = { api, configApi, store, env, services, tick, signal, expectedControllerSha: main.commit.sha };
    const transport = createStageTransport();
    const recoverable = view => qualification
      ? functional.recoverableQualification({ store, view, qualification, head: main.commit.sha,
        now: now(), costDeadline })
      : recoverableScopedTriage({ store, view, staged, head: main.commit.sha,
        now: now(), costDeadline });
    const eligible = (view, allowSettlement) => qualification
      ? eligibleQualification({ reader, store, view, qualification, head: main.commit.sha, now,
        costDeadline, recoverable })
      : ordinaryReadiness({ reader, store, view, env, head: main.commit.sha, now, signal, staged, allowSettlement });
    return superviseHostedWindow({
      current, snapshot: () => store.read(), fundedRun, recoverable,
      async reconcile() {
        await runSponsorTick({ ...sponsorInput, recoverOnly: true });
        const freshCost = costCurrent();
        const enabled = live.FACTORY_ENABLED === "true" && live.FACTORY_AUTOMATION_ENABLED === "true";
        const before = await store.read();
        const recovery = await reconcileExpiredReviewObserver({ store, api: reader, cancel: cancelExpiredReview,
          lifecycleIds: foreground(before), signal });
        if (recovery.ok) return { code: "EXPIRED_REVIEW_OBSERVER_SETTLED" };
        if (recovery.reason === "HOLD_EXPIRED_REVIEW_OBSERVER") return { code: recovery.reason };
        await reconcileNativeCI({ store, api: decisionApi, bindWaiting: enabled && freshCost && await scopedForward(before),
          lifecycleIds: foreground(before) });
        let view = await store.read();
        if (staged?.version === 2 && staged.replacement.head === main.commit.sha &&
            !view.state.mutations[replacementMutationFor(staged, view.state.sources["issue:" + staged.predecessor])] &&
            enabled && current() && await scopedForward(view)) {
          const reserved = await reserveFirstMainReplacement({
            store, api: decisionApi, expectedHead: main.commit.sha,
          });
          if (!reserved.ok) return { code: reserved.reason };
          view = await store.read();
          await reconcileNativeCI({ store, api: decisionApi, bindWaiting: current() && await scopedForward(view),
            lifecycleIds: scopedLifecycles(view, staged, false) });
          view = await store.read();
        }
        const active = !view.state.stopped && enabled;
        if (staged?.retry) {
          const { frozen, retryMutationId } = require("./failed-triage-recovery.cjs");
          if (staged.retry.head !== main.commit.sha) return { code: "HOLD_FAILED_TRIAGE_RECOVERY" };
          if (!view.state.mutations[retryMutationId(frozen.lifecycleId, staged.retry)] && active && freshCost) {
            const retry = await store.recoverFailedTriage({ expectedRef: view.ref, plan: staged, api: reader,
              async current() {
                if (!current() || !(await confirmStaged())) return false;
                const { lifecycle } = await store.load(frozen.lifecycleId, view);
                return handoffTriageRunway(staged, lifecycle, now() + PICKUP_WINDOW_MS, costDeadline) && current();
              } });
            if (!retry.ok) return { code: retry.reason };
            view = await store.read();
          }
        }
        const entry = view.state.meteredCompletion;
        const { lifecycle } = entry ? await store.load(entry.lifecycleId, view) : {};
        const companion = lifecycle?.runnerBudget?.grants?.[entry.grantId];
        const accountingOnly = companion?.run &&
          (companion.status === "reserved" ||
            (companion.status === "settled" && !view.state.activeTickets[entry.lifecycleId]));
        if (entry && ((!staged && !qualification) || allowed(view).has(entry.lifecycleId)) &&
            (accountingOnly || (active && freshCost && await scopedForward(view)))) {
          const recoverQueued = !staged && !qualification && active && freshCost && accountingOnly
            ? bound => require("./stalled-completion.cjs").recoverStalledCompletion({
                ...bound, store, api: reader, signal, current, confirmAuthorization, cancel: cancelStalledCompletion,
                ordinaryCostDeadline: () => current() ? costDeadline : null,
              })
            : undefined;
          const result = await superviseCompletion({
            store, api, readApi: decisionApi, env, services, expectedActorId: actorId,
            transport, lifecycleIds: qualification ? allowed(view) : undefined, recoverQueued,
          });
          if (["STALLED_COMPLETION_CANCEL_REQUESTED", "HOLD_STALLED_COMPLETION_RECOVERY"].includes(result.reason))
            return { code: result.reason };
        }
        if (view.state.stopped || !active) return { code: "STOPPED" };
        if (!freshCost) return { code: "HOLD_COST_CONFIGURATION" };
        if (!staged && !qualification && (!installedRoleCapability("code") || !installedRoleCapability("review")))
          return { code: "HOLD_RUNTIME_CAPABILITY" };
        let reconciled = await store.read();
        if (!(await scopedForward(reconciled))) return { code: "HOLD_SCOPED_SUPERVISION" };
        if (staged?.recovery?.head === main.commit.sha && reconciled.state.stageIntent &&
            reconciled.state.lifecycleIndex[reconciled.state.stageIntent.lifecycleId]?.digest === staged.recovery.claimDigest) {
          const transfer = await store.recoverUnarmedSuccessor({ expectedRef: reconciled.ref, plan: staged,
            api: reader, async current() {
              if (!current() || !(await confirmStaged())) return false;
              const { lifecycle } = await store.load(reconciled.state.stageIntent.lifecycleId, reconciled);
              return handoffTriageRunway(staged, lifecycle, now() + PICKUP_WINDOW_MS, costDeadline) && current();
            } });
          if (!transfer.ok) return { code: transfer.reason };
          reconciled = await store.read();
          if (!(await scopedForward(reconciled))) return { code: "HOLD_SCOPED_SUPERVISION" };
        }
        const pending = (!staged && !qualification) || allowed(reconciled).has(reconciled.state.stageIntent?.lifecycleId)
          ? await bindPendingStage({ store, api: decisionApi, reader, view: reconciled, transport, signal }) : null;
        if (pending && !pending.ok) return { code: pending.reason };
        const scanView = await store.read();
        if (!(await scopedForward(scanView))) return { code: "HOLD_SCOPED_SUPERVISION" };
        const scan = await scanOnce({ store, api: reader, decide: decision, signal,
          lifecycleIds: foreground(scanView), trialLifecycleIds: allowed(scanView) });
        if (scan.status >= 400) return { code: "HOLD_PROTECTION_SCAN_EVIDENCE" };
      },
      eligible,
      async sponsor(view) {
        if (!(await scopedForward(view)) || !current()) return { ok: false, reason: "HOLD_SUPERVISION_WINDOW" };
        await ensureStageTag(main.commit.sha);
        const latest = await store.read();
        if (latest.ref !== view.ref || latest.state.stopped ||
            (openWork(latest.state) && !(await recoverable(latest))) || !current())
          return { ok: false, reason: "HOLD_SUPERVISION_LEDGER_CHANGED" };
        const result = await runSponsorTick(sponsorInput);
        if (result.reason === "RUN_RESOURCES_EXHAUSTED" && result.allowance) {
          const { availableMs, requiredMs, committedMs, nextWeek } = result.allowance;
          console.info(`Factory pickup allowance availableMs=${availableMs} requiredMs=${requiredMs} committedMs=${committedMs} nextWeek=${nextWeek}`);
        }
        return result;
      },
      async approveFunded(runId) {
        if (staged || qualification) {
          const view = await store.read();
          if (view.state.stopped || (openWork(view.state) && !(await recoverable(view))) ||
            !(await scopedForward(view)) || (await eligible(view, false)) !== true || !current() ||
              (await store.read()).ref !== view.ref) return { status: 503, code: "HOLD_SCOPED_SUPERVISION" };
        }
        return decision({ runId, role: "supervision-pickup" });
      },
      async waitForFunded() {
        while (current()) {
          const runId = await fundedRun(await store.read());
          if (runId) return runId;
          await delay(4_000, undefined, { signal });
        }
        return null;
      },
    });
  };
}

module.exports = { createHostedSupervisor, readHostedCostPolicy, currentReviewAuthorization, superviseHostedWindow, waitingForStamp, eligiblePhase, scopedLifecycles,
  recoverableScopedTriage, eligibleQualification, eligibleOrdinary, prepareOrdinaryMerge };
