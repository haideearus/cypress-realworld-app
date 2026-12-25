const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");

const MANUAL_PILOT_ISSUE = 373;
const PREVIOUS_HEAD = "cad9a78e4a2f8fd3c47f6b073f7acd8759696f96";
const REBASE_ID = "manual-v3-pilot-rebase:373";
const LIFECYCLE_ID = "lc-" + c.hash("issue:" + MANUAL_PILOT_ISSUE);
const expected = Object.freeze({
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_ORDINARY_PILOT_ISSUE: String(MANUAL_PILOT_ISSUE),
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
  FACTORY_MAX_CONCURRENT_TICKETS: "1",
});
const competingScopes = [
  "FACTORY_OBSERVATION_TRIAL_POLICY",
  "FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION",
];
const hold = (reason = "HOLD_MANUAL_V3_PILOT") => ({ ok: false, reason });
const proofs = new WeakMap();

function manualPilotMode(env) {
  return Object.entries(expected).every(([name, value]) => env?.[name] === value) &&
    competingScopes.every((name) => env[name] === undefined || env[name] === "");
}

async function readManualPilotMode(api, { preparing = false } = {}) {
  const rows = await Promise.all([...Object.keys(expected), ...competingScopes].map(async (name) => {
    try {
      const row = await api.request("GET", ROOT + "/actions/variables/" + name);
      return [name, row?.name === name ? row.value : null];
    } catch (error) {
      if (error?.status === 404 && (competingScopes.includes(name) ||
          (preparing && name === "FACTORY_ORDINARY_PILOT_ISSUE"))) return [name, ""];
      throw error;
    }
  }));
  const env = Object.fromEntries(rows);
  // Inspection and renewal never arm a pilot. An existing handoff can stay parked.
  if (preparing && (env.FACTORY_ORDINARY_PILOT_ISSUE === "" ||
      require("./ordinary-handoff.cjs").readHandoff(env)))
    return manualPilotMode({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: String(MANUAL_PILOT_ISSUE) }) ? env : null;
  return manualPilotMode(env) ? env : null;
}

function manualPilotLifecycle(lifecycle) {
  return lifecycle?.id === LIFECYCLE_ID && lifecycle.issue === MANUAL_PILOT_ISSUE &&
    lifecycle.kind === "ticket" && lifecycle.sourceKey === "issue:" + MANUAL_PILOT_ISSUE &&
    !lifecycle.legacy && !lifecycle.featureOrigin && !lifecycle.functionalOrigin &&
    !lifecycle.observationOrigin && !lifecycle.observationTrial && !lifecycle.dependencyOrigin &&
    Number.isSafeInteger(lifecycle.runnerBudget?.profile?.firstMainReserveMs) &&
    lifecycle.runnerBudget.profile.firstMainReserveMs > 0;
}

function manualPilotPhaseAvailable(lifecycle, phase) {
  return manualPilotLifecycle(lifecycle) && ["code", "review"].includes(phase) &&
    lifecycle.phase === phase && Object.values(lifecycle.runnerBudget.grants).every((grant) => grant.phase !== phase);
}

function manualPilotRebased(state, lifecycle) {
  const receipt = state?.mutations?.[REBASE_ID];
  return manualPilotLifecycle(lifecycle) &&
    state.sources?.[lifecycle.sourceKey] === lifecycle.id &&
    receipt?.lifecycleId === lifecycle.id && receipt.operation === "update" &&
    receipt.path === "mutations/" + c.hash(REBASE_ID) + ".json" &&
    c.stringMatch(c.DIGEST, receipt.digest);
}

function rebaseAvailable(snapshot, lifecycle) {
  const { state } = snapshot;
  return !snapshot.legacy && state.stopped === false && !state.stageIntent && !state.meteredCompletion &&
    Object.keys(state.activeTickets).length === 0 && !Object.hasOwn(state.mutations, REBASE_ID) &&
    !Object.values(state.nativeCI ?? {}).some((route) => route.lifecycleId === lifecycle?.id) &&
    !Object.values(state.nativeMerges ?? {}).some((route) => !route.releaseSha && !route.resolution) &&
    manualPilotPhaseAvailable(lifecycle, "code") && lifecycle.status === "queued" &&
    lifecycle.head === PREVIOUS_HEAD && lifecycle.reason === null && lifecycle.nextEligibleAt === null &&
    !lifecycle.codeCheckpoint && lifecycle.reserved.runnerMs === 0 &&
    Object.values(lifecycle.runnerBudget.grants).every((grant) =>
      ["triage", "completion"].includes(grant.phase) && ["settled", "unsent"].includes(grant.status));
}

async function prepareManualPilotRebase({ api, store, head, env: operatorEnv = {} }) {
  const { criteriaHash } = require("./controller.cjs");
  const { boundedLifecycle, readManualAuthorization } = require("./manual-pilot-renewal.cjs");
  if (!c.stringMatch(c.SHA, head) || head === PREVIOUS_HEAD) return hold();
  const { isAdmitted, ownerIssue } = require("./ordinary-admission.cjs");
  const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
  const { installedPilotCapability } = require("./runtime-authority.cjs");
  const get = (path) => api.request("GET", ROOT + path);
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.sources["issue:" + MANUAL_PILOT_ISSUE] !== LIFECYCLE_ID ||
      !isAdmitted(snapshot, MANUAL_PILOT_ISSUE)) return hold();
  const { lifecycle } = await store.load(LIFECYCLE_ID, snapshot);
  if (!rebaseAvailable(snapshot, lifecycle)) return hold();

  const observe = async () => {
    const [main, protectedChecks, env, ticket, activity, ancestry, tested] = await Promise.all([
      get("/branches/main"),
      get("/branches/main/protection/required_status_checks"),
      readManualPilotMode(api),
      get("/issues/" + MANUAL_PILOT_ISSUE),
      get("/actions/variables/FACTORY_ACTIVITY_ISSUE_NUMBER"),
      get("/compare/" + PREVIOUS_HEAD + "..." + head),
      verifyWeeklyTestedMain(api, head),
    ]);
    const required = [["Factory review gate", 15368], ["verify", 15368]];
    if (!env || main?.name !== "main" || main.protected !== true || main.commit?.sha !== head ||
        protectedChecks?.strict !== true ||
        c.json(protectedChecks.checks?.map((row) => [row.context, row.app_id]).sort() ?? []) !== c.json(required) ||
        !ownerIssue(ticket, Number(activity?.value)) || criteriaHash(ticket) !== lifecycle.criteriaHash ||
        ancestry?.status !== "ahead" || ancestry.behind_by !== 0 ||
        ancestry.base_commit?.sha !== PREVIOUS_HEAD || ancestry.merge_base_commit?.sha !== PREVIOUS_HEAD) return null;
    if (!tested.ok) return tested;
    const scope = { issue: MANUAL_PILOT_ISSUE, criteriaHash: lifecycle.criteriaHash,
      policyId: lifecycle.policyId, now: store.now() };
    const code = installedPilotCapability("code", scope);
    const review = installedPilotCapability("review", scope);
    if (!code && !review) {
      const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(operatorEnv, scope.now);
      const renewed = await readManualAuthorization({ store, snapshot, head, lifecycle, cost, now: scope.now, operatorApi: api });
      if (!renewed || renewed.hostedEvidence.runId !== String(tested.ciRunId) || !boundedLifecycle(lifecycle, head))
        return hold("HOLD_RUNTIME_CAPABILITY");
      return { ok: true, ciRunId: tested.ciRunId, capabilityDigest: c.hash(renewed), renewed: true };
    }
    if (!code || !review || code.scope.codeContinuation || c.json(code) !== c.json(review))
      return hold("HOLD_RUNTIME_CAPABILITY");
    return { ok: true, ciRunId: tested.ciRunId, capabilityDigest: c.hash(code) };
  };
  const current = await observe();
  if (!current?.ok) return current || hold();
  const proof = Object.freeze({});
  proofs.set(proof, {
    store,
    expectedRef: snapshot.ref,
    lifecycle: current.renewed ? boundedLifecycle(lifecycle, head) : { ...lifecycle, head },
    renewed: current.renewed === true,
    intentDigest: c.hash({ mutation: REBASE_ID, head, evidence: current }),
    async check() {
      if (c.json(await observe()) !== c.json(current) || (await store.read()).ref !== snapshot.ref)
        c.fail("Manual pilot evidence changed", "HOLD_MANUAL_V3_PILOT");
    },
  });
  return { ok: true, proof, ciRunId: current.ciRunId };
}

function readManualPilotRebase(proof, store) {
  const data = proofs.get(proof);
  return data?.store === store ? data : null;
}

module.exports = {
  MANUAL_PILOT_ISSUE,
  REBASE_ID,
  manualPilotMode,
  readManualPilotMode,
  manualPilotLifecycle,
  manualPilotPhaseAvailable,
  manualPilotRebased,
  rebaseAvailable,
  prepareManualPilotRebase,
  readManualPilotRebase,
};
