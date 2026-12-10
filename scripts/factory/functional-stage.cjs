const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { weeklyMainMatches } = require("./feature-contract.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const CHARTER = "functional-browser";
const qualificationCharter = "functional-browser-qualification";
const qualificationProfileScope = "functional-qualification";
const qualificationVariable = "FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION";
const cadencePattern = /^\d{4}-\d{2}-\d{2}T(?:02|14)12Z$/;
const hold = (reason) => ({ ok: false, reason });
const minute = 60000;
const cadenceMs = 12 * 60 * minute;
const firstUtcRun = (2 * 60 + 12) * minute;

function functionalSource(head, time, charter = CHARTER) {
  if (!c.stringMatch(c.SHA, head) || !Number.isFinite(time)) return null;
  const start = Math.floor((time - firstUtcRun) / cadenceMs) * cadenceMs + firstUtcRun;
  const slot = new Date(start).toISOString().slice(0, 16).replace(":", "") + "Z";
  const sourceKey = "discover:" + head + ":" + charter + ":" + slot;
  return {
    sourceKey,
    criteriaHash: c.hash({ charter, coverage: "standard", head, slot }),
  };
}

function cadenceTime(slot) {
  return cadencePattern.test(slot || "") ? Date.parse(slot.slice(0, 13) + ":12:00.000Z") : NaN;
}

function readQualification(env) {
  const raw = env?.[qualificationVariable];
  if (!raw) return undefined;
  if (
    typeof raw !== "string" ||
    raw.length > 512 ||
    env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
    env.FACTORY_ENABLED !== "true" ||
    env.FACTORY_AUTOMATION_ENABLED !== "true" ||
    env.FACTORY_DEPLOYMENT_HOLD !== "true" ||
    env.FACTORY_ORDINARY_PICKUP_ENABLED !== "false" ||
    env.FACTORY_EXTERNAL_PICKUP_ENABLED !== "false" ||
    env.FACTORY_ORDINARY_PILOT_ISSUE ||
    env.FACTORY_OBSERVATION_TRIAL_POLICY
  ) return null;
  try {
    const plan = JSON.parse(raw);
    if (
      !c.exact(plan, ["version", "head", "cadence", "expiresAt"]) ||
      plan.version !== 1 ||
      !c.stringMatch(c.SHA, plan.head) ||
      !c.isCanonicalDate(plan.expiresAt) ||
      Date.parse(plan.expiresAt) <= cadenceTime(plan.cadence) ||
      functionalSource(plan.head, cadenceTime(plan.cadence))?.sourceKey.split(":")[3] !== plan.cadence ||
      (raw.match(/:/g) ?? []).length !== 6
    ) return null;
    return plan;
  } catch {
    return null;
  }
}

const qualificationSource = (plan) =>
  functionalSource(plan.head, cadenceTime(plan.cadence), qualificationCharter);
const qualificationMatches = (plan, head, now, dispatch = true) => Boolean(
  plan && plan.head === head && now >= cadenceTime(plan.cadence) && now < Date.parse(plan.expiresAt) &&
  (!dispatch || functionalSource(head, now, qualificationCharter)?.sourceKey === qualificationSource(plan).sourceKey)
);
const qualificationLifecycle = (lifecycle) =>
  lifecycle?.kind === "discovery" && lifecycle.sourceKey.split(":")[2] === qualificationCharter;
const lifecycleFunctionalSource = (lifecycle, now) =>
  functionalSource(lifecycle.head, now, qualificationLifecycle(lifecycle) ? qualificationCharter : CHARTER);

function qualificationWitness(plan, env, tick, now) {
  if (!qualificationMatches(plan, plan?.head, now)) return null;
  return require("./ordinary-handoff.cjs").scopeWitness({
    plan, selector: env[qualificationVariable], tick, now,
  });
}

function qualificationRunway(plan, profile, now, costDeadline) {
  return Boolean(plan && profile?.scope === qualificationProfileScope &&
    Number.isSafeInteger(costDeadline) &&
    now + profile.totalRunnerMs <= Math.min(costDeadline, Date.parse(plan.expiresAt)));
}

async function recoverableQualification({ store, view, qualification, head, now, costDeadline }) {
  const { state } = view;
  const { stageIntent: intent, meteredCompletion: entry } = state;
  if (!qualificationMatches(qualification, head, now) || view.legacy || state.stopped ||
      intent?.phase !== "discover" || Object.hasOwn(intent, "dispatch") ||
      Object.keys(state.activeTickets).length || !entry || entry.lifecycleId !== intent.lifecycleId ||
      entry.stageGrantId !== intent.grantId || entry.dispatch !== null || Object.hasOwn(entry, "attempt") ||
      state.sources[qualificationSource(qualification).sourceKey] !== intent.lifecycleId) return false;
  const { lifecycle } = await store.load(intent.lifecycleId, view);
  const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
  const { receiverIdentity, hasBounds } = require("./metered-completion-contract.cjs");
  if (!isFunctionalLifecycle(lifecycle) || !qualificationLifecycle(lifecycle) ||
      lifecycle.status !== "queued" || lifecycle.head !== head || !hasBounds(lifecycle)) return false;
  const { grants } = lifecycle.runnerBudget;
  const stage = grants[intent.grantId];
  if (stage?.status !== "reserved" || stage.phase !== "discover" || stage.run !== null ||
      stage.identity.workflowPath !== STAGE_WORKFLOW || stage.identity.workflowSha !== head ||
      stage.identity.head !== head) return false;
  const expected = receiverIdentity(stage.identity);
  const completion = grants[expected.requestKey];
  return entry.grantId === expected.requestKey && completion?.status === "reserved" &&
    completion.phase === "completion" && completion.run === null &&
    c.json(completion.identity) === c.json(expected) &&
    qualificationRunway(qualification, lifecycle.runnerBudget.profile, now, costDeadline);
}

function fixedBrowserProfile(profile) {
  const jobs = profile?.jobs?.discover;
  return (
    profile?.kind === "discovery" &&
    Array.isArray(jobs) &&
    jobs.length === 2 &&
    ["stage", "observe"].every((key) =>
      jobs.some((job) => job.key === key && job.recordsTokens === false)
    )
  );
}

function isFunctionalLifecycle(lifecycle) {
  if (
    lifecycle?.kind !== "discovery" ||
    lifecycle.phase !== "discover" ||
    !fixedBrowserProfile(lifecycle.runnerBudget?.profile)
  )
    return false;
  const [kind, head, charter, slot, ...extra] = lifecycle.sourceKey.split(":");
  if (
    kind !== "discover" ||
    head !== lifecycle.head ||
    ![CHARTER, qualificationCharter].includes(charter) ||
    (charter === qualificationCharter) !== (lifecycle.runnerBudget.profile.scope === qualificationProfileScope) ||
    extra.length ||
    !cadencePattern.test(slot || "")
  )
    return false;
  const canonical = functionalSource(head, cadenceTime(slot), charter);
  return (
    canonical?.sourceKey === lifecycle.sourceKey &&
    canonical.criteriaHash === lifecycle.criteriaHash
  );
}

async function checkFunctionalSource({ store, api, source, lifecycle }) {
  if (
    !isFunctionalLifecycle(lifecycle) ||
    source.workflowSha !== lifecycle.head ||
    pickupWindowStart(store.now()) !== source.window ||
    lifecycleFunctionalSource(lifecycle, store.now())?.sourceKey !== lifecycle.sourceKey ||
    (qualificationLifecycle(lifecycle) &&
      source.qualification?.sourceKey !== lifecycle.sourceKey)
  )
    c.fail("Fixed browser cadence changed", "HOLD_FUNCTIONAL_SOURCE");
  if (await productionIncident(api))
    c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
  if ((await weeklyMainMatches(api, lifecycle.head)) !== true)
    c.fail("Protected functional discovery head changed", "HOLD_FUNCTIONAL_SOURCE");
  if (
    pickupWindowStart(store.now()) !== source.window ||
    lifecycleFunctionalSource(lifecycle, store.now())?.sourceKey !== lifecycle.sourceKey
  )
    c.fail("Fixed browser cadence changed", "HOLD_FUNCTIONAL_SOURCE");
}

async function prepareFunctionalDiscovery({ store, api, env, services, proof, expectedRef }) {
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  if (!source || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
    return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const plan = readQualification(env);
  if (plan === null || (plan && (!source.funded || !qualificationMatches(plan, source.workflowSha, store.now()))))
    return hold("HOLD_FUNCTIONAL_SOURCE");
  const identity = plan ? qualificationSource(plan) : functionalSource(source.workflowSha, store.now());
  if (plan && source.qualification?.sourceKey !== identity.sourceKey)
    return hold("HOLD_FUNCTIONAL_SOURCE");
  if (!identity) return hold("HOLD_FUNCTIONAL_SOURCE");
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  if (snapshot.ref !== expectedRef) return hold("WEEKLY_PRIORITY_CHANGED");
  if (
    snapshot.state.stageIntent ||
    Object.keys(snapshot.state.activeTickets).length ||
    Object.values(snapshot.state.nativeMerges ?? {}).some(
      (effect) => effect.resolution === null && effect.releaseSha === null
    )
  )
    return hold("WORKER_BUSY");
  if (await productionIncident(api)) return hold("PRODUCTION_INCIDENT_ACTIVE");

  const { id } = c.resolveRoot(identity);
  if (snapshot.state.sources[identity.sourceKey]) {
    const { lifecycle } = await store.load(id, snapshot);
    if (!isFunctionalLifecycle(lifecycle)) return hold("HOLD_FUNCTIONAL_SOURCE");
    if (lifecycle.status === "completed") return hold("FUNCTIONAL_CADENCE_COMPLETE");
    if (lifecycle.status !== "queued") return hold(lifecycle.reason || "HOLD_LIFECYCLE_STATUS");
    return { ok: true, lifecycle, snapshot };
  }

  const lookup = store.selectRunnerProfile || r.selectProfile;
  const profile = lookup("discovery", plan ? qualificationProfileScope : undefined);
  if (!profile?.ok) return hold("HOLD_POLICY_NOT_SELECTED");
  if (!fixedBrowserProfile(profile.profile)) return hold("HOLD_STAGE_BOUNDS");
  if (plan && !qualificationRunway(plan, profile.profile, store.now(), Date.parse(services?.validUntil)))
    return hold("HOLD_SUPERVISION_WINDOW");
  const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(api, source.workflowSha);
  if (!tested.ok) return tested;
  assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
  const lifecycle = r.initializeRunnerBudget(
    {
      ...identity,
      id,
      kind: "discovery",
      phase: "discover",
      issue: null,
      head: source.workflowSha,
      status: "queued",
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
    profile.profile
  );

  const admit = async () => {
    const saved = await store.admit({
      expectedRef: snapshot.ref,
      mutationId: "functional-admit:" + c.hash(identity.sourceKey),
      lifecycle,
      functionalPickup: { proof, api, env, services },
    });
    const current = await store.read();
    return current.ref === saved.ref ? current : null;
  };
  return { ok: true, lifecycle, snapshot, admit };
}

module.exports = {
  CHARTER,
  functionalSource,
  lifecycleFunctionalSource,
  fixedBrowserProfile,
  isFunctionalLifecycle,
  qualificationVariable,
  qualificationProfileScope,
  readQualification,
  qualificationMatches,
  qualificationSource,
  qualificationWitness,
  qualificationRunway,
  qualificationLifecycle,
  recoverableQualification,
  checkFunctionalSource,
  prepareFunctionalDiscovery,
};
