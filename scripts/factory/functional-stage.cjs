const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { weeklyMainMatches } = require("./feature-contract.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const CHARTER = "functional-browser";
const hold = (reason) => ({ ok: false, reason });
const minute = 60000;
const cadenceMs = 12 * 60 * minute;
const firstUtcRun = (2 * 60 + 12) * minute;

function functionalSource(head, time) {
  if (!c.stringMatch(c.SHA, head) || !Number.isFinite(time)) return null;
  const start = Math.floor((time - firstUtcRun) / cadenceMs) * cadenceMs + firstUtcRun;
  const slot = new Date(start).toISOString().slice(0, 16).replace(":", "") + "Z";
  const sourceKey = "discover:" + head + ":" + CHARTER + ":" + slot;
  return {
    sourceKey,
    criteriaHash: c.hash({ charter: CHARTER, coverage: "standard", head, slot }),
  };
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
    charter !== CHARTER ||
    extra.length ||
    !/^\d{4}-\d{2}-\d{2}T(?:02|14)12Z$/.test(slot || "")
  )
    return false;
  const time = Date.parse(slot.slice(0, 13) + ":12:00.000Z");
  const canonical = functionalSource(head, time);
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
    functionalSource(lifecycle.head, store.now())?.sourceKey !== lifecycle.sourceKey
  )
    c.fail("Fixed browser cadence changed", "HOLD_FUNCTIONAL_SOURCE");
  if (await productionIncident(api))
    c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
  if ((await weeklyMainMatches(api, lifecycle.head)) !== true)
    c.fail("Protected functional discovery head changed", "HOLD_FUNCTIONAL_SOURCE");
  if (
    pickupWindowStart(store.now()) !== source.window ||
    functionalSource(lifecycle.head, store.now())?.sourceKey !== lifecycle.sourceKey
  )
    c.fail("Fixed browser cadence changed", "HOLD_FUNCTIONAL_SOURCE");
}

async function prepareFunctionalDiscovery({ store, api, env, services, proof, expectedRef }) {
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  if (!source || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
    return hold("HOLD_STAGE_PICKUP_PROVENANCE");
  const identity = functionalSource(source.workflowSha, store.now());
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
  const profile = lookup("discovery");
  if (!profile?.ok) return hold("HOLD_POLICY_NOT_SELECTED");
  if (!fixedBrowserProfile(profile.profile)) return hold("HOLD_STAGE_BOUNDS");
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
  fixedBrowserProfile,
  isFunctionalLifecycle,
  checkFunctionalSource,
  prepareFunctionalDiscovery,
};
