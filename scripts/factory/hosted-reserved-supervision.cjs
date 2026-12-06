const { setTimeout: delay } = require("node:timers/promises");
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
const { createStageTransport } = require("./stage-transport.cjs");
const { STAGE_WORKFLOW, runTitle, validDispatch } = require("./stage-dispatch-contract.cjs");
const { readReadyIssues, MAX_QUEUE_PAGES } = require("./automation.cjs");
const { ownerIssue } = require("./ordinary-admission.cjs");
const { drillIssueReason, criteriaHash } = require("./controller.cjs");
const { selectNextStage } = require("./lifecycle-engine.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { installedRoleCapability } = require("./runtime-authority.cjs");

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
const optional = ["FACTORY_AUTOMERGE_ENABLED", "FACTORY_ACTIVITY_ISSUE_NUMBER"];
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

async function superviseHostedWindow({ snapshot, reconcile, fundedRun, approveFunded, eligible, sponsor, waitForFunded, current }) {
  const accounting = await reconcile();
  if (accounting?.code) return accounting;
  const view = await snapshot();
  if (view.legacy) return { code: "HOLD_LEGACY_LEDGER" };
  if (view.state.stopped) return { code: "STOPPED" };
  if (!current()) return { code: "HOLD_SUPERVISION_WINDOW" };
  let run = await fundedRun(view);
  if (!run) {
    if (openWork(view.state)) return { code: "WORKER_BUSY" };
    if (!(await eligible(view))) return { code: "IDLE" };
    if (!current()) return { code: "HOLD_SUPERVISION_WINDOW" };
    const sent = await sponsor(view);
    if (!sent.ok && sent.reason !== "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED")
      return { code: sent.reason };
    run = await waitForFunded();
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

async function eligibleOrdinary({ reader, store, view, env, head, now, signal }) {
  if (!(await verifyWeeklyTestedMain(reader, head)).ok) return false;
  let incident;
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    signal.throwIfAborted();
    const rows = await readReadyIssues(reader, page);
    for (const issue of rows) {
      if (!ownerIssue(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER))) continue;
      const id = view.state.sources["issue:" + issue.number];
      if (id) {
        if (!Object.hasOwn(view.state.lifecycleIndex, id)) continue;
        const { lifecycle } = await store.load(id, view);
        if (lifecycle.criteriaHash === criteriaHash(issue) &&
          selectNextStage({ state: view.state, now: new Date(now()).toISOString(), queue: [lifecycle] }).ok)
          return true;
      } else {
        incident ??= await productionIncident(reader);
        if (!incident && !(await drillIssueReason(reader, issue))) return true;
      }
    }
    if (rows.length < 100) break;
  }
  return false;
}

async function bindPendingStage({ store, api, reader, view, transport }) {
  const stage = view.state.stageIntent;
  if (!validDispatch(stage?.dispatch)) return null;
  const { lifecycle } = await store.load(stage.lifecycleId, view);
  const grant = lifecycle.runnerBudget?.grants?.[stage.grantId];
  if (grant?.identity?.workflowPath !== STAGE_WORKFLOW || grant.status !== "reserved" ||
    grant.run !== null || stage.dispatch.actorId !== actorId) return null;
  const params = new URLSearchParams({ event: "workflow_dispatch", head_sha: grant.identity.workflowSha,
    created: ">=" + stage.dispatch.requestedAt, per_page: "100" });
  const { value, link } = await reader.readPage(ROOT + "/actions/workflows/" + stage.dispatch.workflowId + "/runs?" + params);
  if (link !== null || !Array.isArray(value.workflow_runs) || value.total_count !== value.workflow_runs.length)
    return { ok: false, reason: "HOLD_STAGE_DISPATCH_EVIDENCE" };
  const title = runTitle(stage.dispatch.nonce);
  const matches = value.workflow_runs.filter(item => item.display_title === title);
  if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id))
    return { ok: false, reason: "HOLD_STAGE_DISPATCH_UNCONFIRMED" };
  const runId = String(matches[0].id);
  return transport.reconcile({ store, api, grantId: stage.grantId, runId });
}

function createHostedSupervisor(host) {
  const { policy: services, binding, sponsorPrivateKey, quotaPrivateKey } = host;
  if (services?.controls?.cloudflare?.status !== "not-used" ||
    !sponsorPrivateKey || !quotaPrivateKey || !parseFundedSupervisionBinding(JSON.stringify(binding)))
    throw Error("Hosted supervisor settings or verified scheduler policy are unavailable");
  return async ({ tick, signal: incoming }) => {
    const now = Date.now;
    const windowMs = tick + PICKUP_WINDOW_MS - now();
    if (!Number.isSafeInteger(tick) || pickupWindowStart(now()) !== tick || windowMs < 1)
      return { code: "HOLD_SUPERVISION_WINDOW" };
    const signal = AbortSignal.any([incoming, AbortSignal.timeout(windowMs)]);
    const { makeHostedClients } = require("./hosted-supervision-github.cjs");
    const { api: provider, reader, configApi, openApproval, ensureStageTag } =
      await makeHostedClients({ sponsorPrivateKey, quotaPrivateKey }, { signal, now });
    const live = await settings(configApi);
    if (!Object.entries(expected).every(([name, value]) =>
      ["FACTORY_ENABLED", "FACTORY_AUTOMATION_ENABLED"].includes(name) ? ["true", "false"].includes(live[name]) : live[name] === value
    ) ||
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
    const api = { ...provider, request(method, path, body, options) {
      if (method === "POST" && path.endsWith("/dispatches") && !current())
        throw Error("Hosted workflow dispatch authorization ended");
      return provider.request(method, path, body, options);
    } };
    const store = new LifecycleStore(api, { writeEnabled: true, now });
    const decisionApi = { ...reader, request(method, path, body) {
      return method === "GET" ? reader.request(method, path, body) : api.request(method, path, body);
    } };
    const decision = ({ runId, role }) => decideProtection({
      api: decisionApi, store, runId, role, mode: "approve", env, signal,
      async openApproval() {
        if (!current()) throw Error("Hosted approval authorization ended");
        const approve = await openApproval({ runId, environment: scopes.get(role) });
        return (path, body) => {
          if (!current()) throw Error("Hosted approval authorization ended");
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
    return superviseHostedWindow({
      current, snapshot: () => store.read(), fundedRun,
      async reconcile() {
        await runSponsorTick({ ...sponsorInput, recoverOnly: true });
        const freshCost = costCurrent();
        const enabled = live.FACTORY_ENABLED === "true" && live.FACTORY_AUTOMATION_ENABLED === "true";
        await reconcileNativeCI({ store, api: decisionApi, bindWaiting: enabled && freshCost });
        const view = await store.read();
        const active = !view.state.stopped && enabled;
        const entry = view.state.meteredCompletion;
        const { lifecycle } = entry ? await store.load(entry.lifecycleId, view) : {};
        const companion = lifecycle?.runnerBudget?.grants?.[entry.grantId];
        const accountingOnly = companion?.run &&
          (companion.status === "reserved" ||
            (companion.status === "settled" && !view.state.activeTickets[entry.lifecycleId]));
        if (entry && ((active && freshCost) || accountingOnly))
          await superviseCompletion({ store, api, readApi: decisionApi, env, services, expectedActorId: actorId,
            transport });
        if (view.state.stopped || !active) return { code: "STOPPED" };
        if (!freshCost) return { code: "HOLD_COST_CONFIGURATION" };
        if (!installedRoleCapability("code") || !installedRoleCapability("review"))
          return { code: "HOLD_RUNTIME_CAPABILITY" };
        const pending = await bindPendingStage({ store, api: decisionApi, reader, view: await store.read(), transport });
        if (pending && !pending.ok) return { code: pending.reason };
        const scan = await scanOnce({ store, api: reader, decide: decision, signal });
        if (scan.status >= 400) return { code: "HOLD_PROTECTION_SCAN_EVIDENCE" };
      },
      eligible: view => eligibleOrdinary({ reader, store, view, env, head: main.commit.sha, now, signal }),
      async sponsor(view) {
        if (!current()) return { ok: false, reason: "HOLD_SUPERVISION_WINDOW" };
        await ensureStageTag(main.commit.sha);
        const latest = await store.read();
        if (!current() || latest.ref !== view.ref || latest.state.stopped || openWork(latest.state))
          return { ok: false, reason: "HOLD_SUPERVISION_LEDGER_CHANGED" };
        return runSponsorTick(sponsorInput);
      },
      approveFunded: runId => decision({ runId, role: "supervision-pickup" }),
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

module.exports = { createHostedSupervisor, superviseHostedWindow, waitingForStamp };
