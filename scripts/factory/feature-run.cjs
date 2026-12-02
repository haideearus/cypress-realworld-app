const fs = require("node:fs");
const p = require("./policy.cjs");
const c = require("./feature-contract.cjs");
const meter = require("./feature-meter.cjs");
const planner = require("./feature-planner.cjs");
const { GitHub, Ledger, ROOT } = require("./github.cjs");
const slots = require("./active-tickets.cjs");
const { runtimeContext, output, readJson } = require("./controller.cjs");
const { testedMain } = require("./discovery-run.cjs");
const { productionIncident, pendingRepairMerge } = require("./feature-priority.cjs");
const { verifyContinuation, validActor } = require("./feature-trigger.cjs");
const turns = require("./feature-turn.cjs");
const { readyFeature } = require("./feature-origin.cjs");
const { storeFor, nextPart, publishPart, stageTicket } = require("./feature-publication.cjs");
const { secretLike } = require("./artifacts.cjs");
const lifecycleContract = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const { selectNextStage } = require("./lifecycle-engine.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const weeklyPublicationProofs = new WeakMap();
function matchesWeeklyPublication(proof, api, lifecycles, env) {
  const source = weeklyPublicationProofs.get(proof);
  return Boolean(
    source && source.api === api && source.lifecycles === lifecycles && source.env === env
  );
}

const PRODUCTION_WAIT = "Feature turn is queued behind a production incident";
const workStillActive = (state) =>
  slots.usedCapacity(state) || slots.pendingIntent(state) || pendingRepairMerge(state);
class FeatureHold extends Error {
  constructor(message, retryAt) {
    super(message);
    this.retryAt = retryAt;
  }
}

async function verifyRun(api, context, publicOnly = false) {
  meter.assertContext(context);
  const run = await api.request("GET", ROOT + "/actions/runs/" + context.runId + "/attempts/1");
  if (publicOnly) {
    const { numericId, publicRepository } = require("./stage-dispatch-contract.cjs");
    const { OWNER_ID } = require("./wake-contract.cjs");
    const id = String(run.repository?.id);
    if (
      !numericId(id) ||
      !publicRepository(run.repository, id) ||
      !publicRepository(run.head_repository, id) ||
      (context.event !== "workflow_run" &&
        (run.actor?.id !== OWNER_ID ||
          run.triggering_actor?.id !== OWNER_ID ||
          run.actor.type !== "User" ||
          run.triggering_actor.type !== "User"))
    )
      throw Error("Untrusted public weekly workflow identity");
  }
  if (
    run.id !== Number(context.runId) ||
    run.run_attempt !== 1 ||
    run.path !== c.WORKFLOW ||
    run.head_branch !== "main" ||
    run.head_sha !== context.workflowSha ||
    run.actor?.login !== context.actor ||
    (run.triggering_actor && run.triggering_actor.login !== context.triggeringActor) ||
    (context.event === "workflow_run" && !validActor(run)) ||
    run.repository?.full_name !== p.REPOSITORY ||
    run.head_repository?.full_name !== p.REPOSITORY ||
    run.event !== context.event ||
    run.status !== "in_progress"
  )
    throw Error("Weekly feature workflow identity mismatch");
}
async function issues(api) {
  const collected = [];
  for (let page = 1; page <= 5; page++) {
    const rows = await api.request("GET", ROOT + "/issues?state=open&per_page=100&page=" + page);
    if (!Array.isArray(rows) || rows.length > 100) throw Error("Invalid feature issue inventory");
    collected.push(...rows.filter((row) => !row.pull_request && typeof row.title === "string"));
    if (rows.length < 100) return collected;
  }
  throw Error("Open issue inventory exceeds the safe feature lookup");
}

async function plannerEvidence(api, head, week, checkout, store = storeFor(api)) {
  const [openIssues, { state: registry }] = await Promise.all([
    issues(api),
    store.read({ allowMissing: true }),
  ]);
  const feedback = openIssues
    .filter((issue) => issue.user?.id === 101267861 && !c.marked(issue))
    .slice(0, 20)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      body: String(issue.body || "").slice(0, 500),
    }))
    .filter((issue) => !secretLike(issue.title + issue.body));
  return {
    week,
    product: planner.productSnapshot(head, week, checkout),
    issues: {
      openTitles: openIssues
        .map((issue) => issue.title)
        .filter((title) => !secretLike(title))
        .slice(0, 200),
      feedback,
    },
    previous: Object.values(registry.records)
      .slice(-30)
      .map((row) => row.proposal.title),
  };
}

async function checkPlanProposals(api, proposals, head, week, snapshot) {
  if (!proposals.length) return [];
  const [openIssues, registry] = await Promise.all([
    issues(api),
    snapshot ??
      storeFor(api)
        .read({ allowMissing: true })
        .then(({ state }) => state),
  ]);
  return planner.availablePlan(
    await planner.filterPlan(
      api,
      proposals,
      registry,
      openIssues.map((row) => row.title),
      head
    ),
    registry,
    week
  );
}

async function featureCounts(api, state, ledger, week) {
  const planned = { major: 0, minor: 0 };
  const merged = { major: 0, minor: 0 };
  const deployed = { major: 0, minor: 0 };
  for (const [key, row] of Object.entries(state.records)) {
    if (row.week !== week) continue;
    planned[row.proposal.size]++;
    if (
      !row.stages.every(
        (_, index) => stageTicket(ledger, key, row, index)?.merge?.status === "merged"
      )
    )
      continue;
    merged[row.proposal.size]++;
    const index = row.parent ? -1 : 0;
    const number = row.parent?.issue || row.stages[0].issue;
    const issue = await api.request("GET", ROOT + "/issues/" + number);
    if (
      c.issueMatches(issue, key, row, index, index === 0, true) &&
      issue.state === "closed" &&
      issue.state_reason === "completed" &&
      issue.closed_by?.id === c.BOT.id
    )
      deployed[row.proposal.size]++;
  }
  return { planned, merged, deployed };
}

async function continueWeeklyPlan({ store, api = store.api, rootId, week, expectedRef }) {
  const hold = (reason) => ({ ok: false, reason });
  if (typeof week !== "string" || !c.validWeek(week)) return hold("HOLD_WEEKLY_PLAN_SCOPE");
  const sourceKey = "plan:" + week;
  if (rootId !== "lc-" + lifecycleContract.hash(sourceKey)) return hold("HOLD_WEEKLY_PLAN_SCOPE");
  const snapshot = await store.read();
  const { state, ref } = snapshot;
  if (expectedRef !== undefined && ref !== expectedRef) return hold("WEEKLY_PRIORITY_CHANGED");
  if (snapshot.legacy)
    return hold(state.featurePlans?.[week] ? "USAGE_UNAVAILABLE" : "HOLD_STAGE_MODE");
  if (!Object.hasOwn(state.sources, sourceKey)) return hold("NO_WEEKLY_PLAN");
  if (state.sources[sourceKey] !== rootId) return hold("HOLD_WEEKLY_PLAN_SCOPE");
  const { lifecycle } = await store.load(rootId, snapshot);
  if (lifecycle.kind !== "plan" || lifecycle.phase !== "plan" || lifecycle.sourceKey !== sourceKey)
    return hold("HOLD_WEEKLY_PLAN_SCOPE");
  if (lifecycle.legacy?.usageComplete === false) return hold("USAGE_UNAVAILABLE");

  const now = store.now();
  if (!c.currentPlanWeek(sourceKey, now)) return hold("WEEKLY_PLAN_WINDOW_CLOSED");
  if (state.stopped) return hold("FACTORY_STOPPED");
  if (state.stageIntent || Object.keys(state.activeTickets).length) return hold("WORKER_BUSY");
  if (lifecycle.status === "completed") return hold("PLAN_ALREADY_COMPLETED");
  if (!lifecycle.runnerBudget) return hold("HOLD_POLICY_NOT_SELECTED");
  if (lifecycle.status.startsWith("held-") || lifecycle.status === "stopped")
    return hold(lifecycle.reason || "HOLD_LIFECYCLE_STATUS");
  if (resource.stageRunnerMs(lifecycle, "plan") > resource.available(lifecycle, "plan"))
    return hold("RUN_RESOURCES_EXHAUSTED");
  const selection = selectNextStage({
    state,
    now: new Date(now).toISOString(),
    queue: [lifecycle],
  });
  if (!selection.ok) return selection;
  if ((await c.weeklyMainMatches(api, lifecycle.head)) !== true)
    return hold("HOLD_WEEKLY_PLAN_HEAD");
  if (!c.currentPlanWeek(sourceKey, store.now())) return hold("WEEKLY_PLAN_WINDOW_CLOSED");
  return { ok: true, rootId, ref, selection };
}

async function verifyWeeklyTestedMain(api, head) {
  const hold = (reason) => ({ ok: false, reason });
  if ((await c.weeklyMainMatches(api, head)) !== true) return hold("HOLD_WEEKLY_PLAN_HEAD");
  try {
    const { ciRunId } = await testedMain(api, { workflowSha: head }, {}, { exactHead: true });
    return { ok: true, ciRunId };
  } catch (error) {
    if (/^Current main changed/.test(error?.message)) return hold("HOLD_WEEKLY_PLAN_HEAD");
    if (
      /^Successful current-main push CI required|^Current-main verification job required/.test(
        error?.message
      )
    )
      return hold("CURRENT_MAIN_CI_REQUIRED");
    throw error;
  }
}

async function prepareWeeklyPlan({ store, api, proof, env, services, expectedRef }) {
  const hold = (reason) => ({ ok: false, reason });
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  if (!source || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
    return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  if (env.FACTORY_FEATURE_MODE !== "live") return hold("HOLD_STAGE_MODE");
  const { week } = source;
  const sourceKey = "plan:" + week;
  if (!c.currentPlanWeek(sourceKey, store.now())) return hold("WEEKLY_PLAN_WINDOW_CLOSED");
  const rootId = "lc-" + lifecycleContract.hash(sourceKey);
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  if (snapshot.ref !== expectedRef) return hold("WEEKLY_PRIORITY_CHANGED");
  if (snapshot.state.sources[sourceKey]) {
    if (snapshot.state.sources[sourceKey] !== rootId) return hold("HOLD_WEEKLY_PLAN_SCOPE");
    const { lifecycle } = await store.load(rootId, snapshot);
    if (lifecycle.head === source.workflowSha)
      return continueWeeklyPlan({ store, api, week, rootId, expectedRef });
    const refreshed = await store.refreshWeeklySource({
      expectedRef,
      proof,
      api,
      env,
      services,
    });
    return refreshed.ok
      ? continueWeeklyPlan({ store, api, week, rootId, expectedRef: refreshed.ref })
      : refreshed;
  }
  const lookup = store.selectRunnerProfile || resource.selectProfile;
  const selected = lookup("plan");
  if (selected?.ok !== true) return hold("HOLD_POLICY_NOT_SELECTED");
  const tested = await verifyWeeklyTestedMain(api, source.workflowSha);
  if (!tested.ok) return tested;
  assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });

  const lifecycle = resource.initializeRunnerBudget(
    {
      id: rootId,
      kind: "plan",
      sourceKey,
      issue: null,
      criteriaHash: lifecycleContract.hash({
        role: "weekly-feature-planning",
        week,
        limits: c.LIMITS,
      }),
      phase: "plan",
      status: "queued",
      head: source.workflowSha,
      policyId: "unselected",
      approved: lifecycleContract.zero(),
      consumed: lifecycleContract.zero(),
      reserved: lifecycleContract.zero(),
      reviewReserve: lifecycleContract.zero(),
      nextEligibleAt: null,
      reason: null,
      amendments: [],
      legacy: null,
    },
    selected.profile
  );
  let admitted;
  try {
    admitted = await store.admit({
      expectedRef: snapshot.ref,
      mutationId: "weekly-admit:" + lifecycleContract.hash(sourceKey),
      lifecycle,
      weeklyPickup: { proof, api },
    });
  } catch (error) {
    if (
      [
        "FACTORY_STOPPED",
        "HOLD_WEEKLY_PLAN_HEAD",
        "WEEKLY_PLAN_WINDOW_CLOSED",
        "HOLD_POLICY_NOT_SELECTED",
      ].includes(error?.code)
    )
      return hold(error.code);
    if (error?.code !== "REF_CONFLICT") throw error;
    return hold("WEEKLY_PRIORITY_CHANGED");
  }
  return continueWeeklyPlan({ store, api, week, rootId, expectedRef: admitted.ref });
}

async function runVerifiedWeeklyPublication(env, dependencies) {
  const result = (values) => {
    output(values, env);
    return values;
  };
  if (
    env.FACTORY_OPERATION !== "select" ||
    env.FACTORY_FEATURE_MODE !== "live" ||
    env.FACTORY_ENABLED !== "true" ||
    env.FACTORY_AUTOMATION_ENABLED !== "true"
  )
    return result({ ok: false, reason: "HOLD_STAGE_MODE" });
  const context = runtimeContext(env);
  if (env.CLAUDE_CODE_OAUTH_TOKEN || env.GITHUB_SHA !== context.workflowSha)
    return result({ ok: false, reason: "HOLD_WEEKLY_PUBLICATION_PROVENANCE" });
  const api = dependencies.api || new GitHub({ token: env.GH_TOKEN, retryReads: true });
  let services;
  try {
    if (
      context.event === "workflow_dispatch" &&
      JSON.parse(env.FACTORY_INPUTS || "{}").operation !== "run"
    )
      throw Error("Unexpected publication operation");
    if (
      context.event === "workflow_run" &&
      !(await verifyContinuation(
        api,
        context,
        dependencies.event || readJson(env.GITHUB_EVENT_PATH, 2000000)
      ))
    )
      throw Error("Unverified weekly wake");
    await verifyRun(api, context, true);
  } catch {
    return result({ ok: false, reason: "HOLD_WEEKLY_PUBLICATION_PROVENANCE" });
  }
  try {
    services = dependencies.services ?? JSON.parse(env.FACTORY_ZERO_COST_POLICY);
  } catch {
    return result({ ok: false, reason: "HOLD_COST_CONFIGURATION" });
  }
  const { LifecycleStore } = require("./lifecycle-store.cjs");
  const { publishWeeklyTurn } = require("./weekly-feature-publication.cjs");
  const lifecycles = dependencies.lifecycleStore || new LifecycleStore(api);
  const proof = Object.freeze({});
  weeklyPublicationProofs.set(proof, { api, lifecycles, env });
  return result(
    await publishWeeklyTurn({
      api,
      env,
      services,
      lifecycles,
      proof,
      registry: dependencies.store,
      verifyLive: dependencies.verifyLive,
    })
  );
}

async function main(env = process.env, dependencies = {}) {
  if (env.FACTORY_LIFECYCLE_MODE === "runner-time")
    return runVerifiedWeeklyPublication(env, dependencies);
  const now = dependencies.now || (() => new Date());
  const context = runtimeContext(env);
  p.assertSubscriptionEnv(env);
  if (env.CLAUDE_CODE_OAUTH_TOKEN)
    throw Error("Unexpected Claude credential outside planner action");
  const config = p.readConfig(JSON.parse(env.FACTORY_VARIABLES || "{}"));
  const input = JSON.parse(env.FACTORY_INPUTS || "{}");
  const operation = env.FACTORY_OPERATION;
  const mode = config.featureMode;
  const api = dependencies.api || new GitHub({ token: env.GH_TOKEN, retryReads: true });
  const ledger = dependencies.ledger || new Ledger(api);
  const store = dependencies.store || storeFor(api);
  const week = c.weekKey(now());
  const readStore = () => store.read({ allowMissing: true });
  const result = (values) => {
    output(values, env);
    return values;
  };
  const continuation = context.event === "workflow_run";
  let event, turn;
  if (continuation) {
    if (operation === "select" && !turns.pending((await ledger.read()).state, config, now()))
      return result({ ready: false, reason: "No scheduled feature turn is waiting" });
    event = dependencies.event || readJson(env.GITHUB_EVENT_PATH, 2000000);
    if (!(await verifyContinuation(api, context, event)))
      return result({ ready: false, reason: "Pickup timer did not select from the queue" });
  }
  meter.assertContext(context);
  const changeTurn = async (change) => {
    await ledger.update((state) => ({ state, changed: turns.update(state, turn.runId, change) }));
  };
  const tested = () => testedMain(api, { workflowSha: context.workflowSha }, {});
  const beforeWrite = async () => {
    const main = await api.request("GET", ROOT + "/branches/main");
    if (main.commit?.sha !== context.workflowSha || c.weekKey(now()) !== week)
      throw new FeatureHold("Main or the Bucharest week changed; use a fresh run");
    const { state } = await ledger.read();
    if (state.stop) throw new FeatureHold("Durable stop active");
    if (operation === "select" && turns.pending(state, config, now())?.runId !== turn?.runId)
      throw new FeatureHold("Scheduled feature turn changed");
    if (operation !== "prepare" && workStillActive(state))
      throw new FeatureHold("Feature turn is queued until active work finishes");
    if (operation === "select" && (await productionIncident(api)))
      throw new FeatureHold(PRODUCTION_WAIT);
    if (
      p.dailyAdmissions(state, p.dayKey(now(), c.TIMEZONE)) >= config.daily &&
      operation !== "prepare"
    )
      throw new FeatureHold("Daily ticket limit reached");
    if (!meter.headroom(api.primaryQuota, now()))
      throw new FeatureHold(
        "GitHub API headroom not available",
        turns.retryTime(now(), api.primaryQuota)
      );
    return state;
  };
  const savePlan = async (proposals, head, mode, planWeek, openIssues) => {
    const { state: registry } = await readStore();
    const accepted = await planner.filterPlan(
      api,
      proposals,
      registry,
      openIssues.map((x) => x.title),
      head
    );
    if (!accepted.length) return 0;
    const saved = await store.update(
      (state) => {
        if (c.digest(state) !== c.digest(registry)) throw Error("Feature plan inventory changed");
        const available = planner.availablePlan(accepted, state, planWeek);
        if (!available.length) return { state, count: 0, unchanged: true };
        for (const proposal of available) {
          const key = c.proposalKey(proposal);
          state.records[key] = {
            week: planWeek,
            producer: { mode, head, runId: context.runId },
            proposal,
            parent: null,
            stages: proposal.steps.map(() => null),
          };
        }
        return { state, count: available.length };
      },
      { allowMissing: true }
    );
    return saved.count;
  };

  if (operation === "preview") {
    if (context.event !== "workflow_dispatch" || input.operation !== "preview")
      throw Error("Preview requires explicit read-only dispatch");
    const [{ state }, { state: registry }] = await Promise.all([ledger.read(), readStore()]);
    const pilot = planner.PILOT;
    const counts = await featureCounts(api, registry, state, week);
    if (env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        [
          "## Weekly feature preview",
          "",
          "Bucharest week " + week,
          "Configured mode " + mode,
          "Pilot proposal " + pilot.title,
          "Planned major / minor " + counts.planned.major + " / " + counts.planned.minor,
          "Merged major / minor " + counts.merged.major + " / " + counts.merged.minor,
          "Deployed major / minor " + counts.deployed.major + " / " + counts.deployed.minor,
          state.stop ? "Durable stop active." : "No model reservation or GitHub write requested.",
          "",
        ].join("\n")
      );
    return result({ ready: false, preview: true, modelCalls: 0 });
  }

  if (!["select", "prepare", "finish"].includes(operation))
    throw Error("Unknown weekly feature operation");
  if (
    operation !== "finish" &&
    (!config.enabled ||
      !config.automatic ||
      (mode === "pilot"
        ? operation !== "select" ||
          (!continuation && (context.event !== "workflow_dispatch" || input.operation !== "pilot"))
        : mode !== "live" ||
          (operation === "select" &&
            context.event === "workflow_dispatch" &&
            input.operation !== "run")))
  )
    return result({ ready: false, reason: "Weekly feature mode disabled for this operation" });
  await verifyRun(api, context);

  if (operation === "finish") {
    let outcome = "blocked";
    let accepted = 0;
    try {
      const { state } = await ledger.read();
      const grant = meter.preflight(state, context, config, input.grant, now());
      if (
        env.FACTORY_MODEL_SUCCESS !== "true" ||
        typeof env.FACTORY_MODEL_RESULT !== "string" ||
        env.FACTORY_MODEL_RESULT.length > 20000 ||
        secretLike(env.FACTORY_MODEL_RESULT)
      )
        throw new FeatureHold("Planner result unavailable");
      const proposals = planner.validateOutput(JSON.parse(env.FACTORY_MODEL_RESULT));
      const { head } = await tested();
      const openIssues = await issues(api);
      p.assertNotStopped((await ledger.read()).state);
      if (!meter.headroom(api.primaryQuota, now()))
        throw new FeatureHold("GitHub API headroom not available");
      accepted = await savePlan(proposals, head, mode, c.weekKey(new Date(grant.at)), openIssues);
      outcome = "accepted";
    } catch {
      // Output and errors can contain model or source text. Keep only a fixed status.
    }
    await ledger.update((state) => ({
      state: meter.finish(state, context, input.grant, outcome, now()),
    }));
    return result({ ready: false, accepted, reason: "Weekly planner finished " + outcome });
  }

  try {
    if (operation === "select") {
      let loaded = await ledger.read();
      if (loaded.state.stop) throw new FeatureHold("Durable stop active");
      loaded = await meter.reconcile(api, ledger, loaded);
      if (!continuation && !turns.pending(loaded.state, config, now())) {
        const scheduled = await ledger.update((state) => {
          p.assertNotStopped(state);
          return { state, queued: turns.enqueue(state, config, context.runId, now()) };
        });
        loaded = scheduled;
      }
      turn = turns.pending(loaded.state, config, now());
      if (!turn) return result({ ready: false, reason: "No scheduled feature turn is waiting" });
      const mainCI =
        event?.workflow_run?.path === ".github/workflows/factory-ci.yml" &&
        event.workflow_run.conclusion === "success" &&
        event.workflow_run.head_sha === context.workflowSha;
      if (!turns.eligible(loaded.state, config, now(), { ignoreDelay: mainCI }))
        throw new FeatureHold("Feature turn is waiting for its quota or daily budget");
      if (!workStillActive(loaded.state)) await changeTurn({ attemptAt: now().toISOString() });
    }
    const state = await beforeWrite();
    let head;
    try {
      ({ head } = await tested());
    } catch (error) {
      if (
        operation !== "select" ||
        !/Current main changed|current-main.*required/i.test(error.message)
      )
        throw error;
      throw new FeatureHold(turns.TESTED_MAIN, turns.retryTime(now()));
    }
    if (operation === "prepare") {
      meter.preflight(state, context, config, input.grant, now());
      const evidence = await plannerEvidence(api, head, week, env.GITHUB_WORKSPACE, store);
      await beforeWrite();
      return result({
        ready: true,
        promptJson: JSON.stringify(planner.prompt(evidence)),
        claudeArgs: planner.modelArgs(config),
        allowedBots: continuation && context.actor !== p.OWNER ? context.actor : "",
      });
    }

    let { state: registry } = await readStore();
    if (
      mode === "pilot" &&
      !Object.values(registry.records).some((row) => row.producer.mode === "pilot")
    ) {
      const openIssues = await issues(api);
      await beforeWrite();
      await savePlan([planner.PILOT], head, mode, week, openIssues);
      registry = (await readStore()).state;
    }
    const authorized = {
      ...registry,
      records: Object.fromEntries(
        Object.entries(registry.records).filter(
          ([, row]) =>
            !row.weeklyRoot &&
            (row.producer.mode === "pilot" ||
              (state.featurePlans?.[row.week]?.status === "accepted" &&
                state.featurePlans[row.week].runId === row.producer.runId &&
                state.featurePlans[row.week].head === row.producer.head))
        )
      ),
    };
    const ready = await readyFeature(api, state, mode, authorized);
    if (ready) {
      await changeTurn({ ticket: ready.number, retryAt: null, attemptAt: null });
      return result({ ready: false, reason: `Feature #${ready.number} has priority for pickup` });
    }
    const part = await nextPart(api, state, authorized, week, mode);
    if (part) {
      const publication = await publishPart({ api, store, beforeWrite }, part);
      await changeTurn(
        publication.phase === "ready"
          ? { ticket: publication.issue, retryAt: null, attemptAt: null }
          : { status: "finished" }
      );
      return result({
        ready: false,
        issue: publication.issue,
        reason: "Feature publication advanced " + publication.phase,
      });
    }
    if (mode !== "live" || state.featurePlans?.[week]) {
      await changeTurn({ status: "finished" });
      return result({
        ready: false,
        reason: "No feature publication ready and no new planning turn",
      });
    }
    const saved = await ledger.update(async (current) => {
      await beforeWrite();
      const reservation = meter.reserve(current, context, config, now());
      if (!turns.update(reservation.state, turn.runId, { status: "finished" }))
        throw new FeatureHold("Scheduled feature turn changed");
      return reservation;
    });
    return result({ ready: true, grant: saved.grant.id });
  } catch (error) {
    const expected = error instanceof FeatureHold;
    if (operation === "select" && turn && (error.retryAt || !expected))
      await changeTurn({ retryAt: error.retryAt || turns.retryTime(now()), attemptAt: null });
    if (!expected) throw error;
    if (operation === "select" && turn && error.message === PRODUCTION_WAIT)
      await changeTurn({ attemptAt: null });
    return result({ ready: false, reason: error.message });
  }
}

if (require.main === module)
  main().catch(() => {
    console.error(
      "Weekly feature workflow held. Check the stop, quota, repair queue and publication receipts."
    );
    process.exitCode = 1;
  });

module.exports = {
  main,
  continueWeeklyPlan,
  prepareWeeklyPlan,
  verifyWeeklyTestedMain,
  plannerEvidence,
  checkPlanProposals,
  matchesWeeklyPublication,
};
