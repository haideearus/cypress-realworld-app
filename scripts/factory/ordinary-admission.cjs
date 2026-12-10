const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { eligibleOwnerIssue } = require("./automation.cjs");
const { criteriaHash, drillIssueReason } = require("./controller.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
const { ROOT } = require("./github.cjs");
const { OWNER_ID, pickupWindowStart } = require("./wake-contract.cjs");

const admissionId = (issue) => "ordinary-admit:" + c.hash("issue:" + issue);

function isAdmitted(snapshot, issue) {
  return Number.isSafeInteger(issue) && Boolean(snapshot.state.mutations[admissionId(issue)]);
}

function ordinaryScope(env) {
  const pin = env.FACTORY_ORDINARY_PILOT_ISSUE;
  if (pin !== undefined && pin !== "")
    return typeof pin === "string" && /^[1-9]\d*$/.test(pin) && Number.isSafeInteger(Number(pin))
      ? Number(pin)
      : require("./ordinary-handoff.cjs").readHandoff(env)?.predecessor ?? null;
  return env.FACTORY_ORDINARY_PICKUP_ENABLED === "true" ? "all" : null;
}

function scopeAllows(scope, issue) {
  return Number.isSafeInteger(issue) && issue > 0 && (scope === "all" || scope === issue);
}

function ownerIssue(issue, activityIssue) {
  return (
    eligibleOwnerIssue(issue, activityIssue) &&
    issue.user.id === OWNER_ID &&
    issue.user.type === "User"
  );
}

function fullTicket(profile) {
  return (
    profile?.kind === "ticket" &&
    profile.scope === undefined &&
    profile.reviewReserveMs > 0 &&
    ["triage", "code", "ci", "review", "merge"].every((phase) => profile.jobs[phase]?.length)
  );
}

function initialLifecycle(number, criteria, head, profile) {
  const sourceKey = "issue:" + number;
  return r.initializeRunnerBudget(
    {
      id: "lc-" + c.hash(sourceKey),
      kind: "ticket",
      sourceKey,
      issue: number,
      criteriaHash: criteria,
      phase: "triage",
      status: "queued",
      head: head,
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

async function pickupOrdinary({ store, api, proof, snapshot, issue, claim }) {
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  if (
    !source ||
    !scopeAllows(source.ordinaryScope, issue.number) ||
    !ownerIssue(issue, source.activityIssue)
  )
    return null;
  const selected = (store.selectRunnerProfile || r.selectProfile)("ticket");
  if (!selected?.ok || !fullTicket(selected.profile))
    return { ok: false, reason: "HOLD_POLICY_NOT_SELECTED" };
  const lifecycle = initialLifecycle(
    issue.number,
    criteriaHash(issue),
    source.workflowSha,
    selected.profile
  );
  return claim(lifecycle, snapshot, async () => {
    const saved = await store.admit({
      expectedRef: snapshot.ref,
      mutationId: admissionId(issue.number),
      lifecycle,
      ordinaryPickup: { proof, api },
    });
    const fresh = await store.read();
    return saved.ref === fresh.ref ? fresh : null;
  });
}

// The same source check runs at admission and again immediately before moving the ledger ref.
function admissionCheck({ store, snapshot, ordinaryPickup, lifecycle, mutationId }) {
  const invalid = () =>
    c.fail("Current protected owner issue evidence required", "HOLD_ORDINARY_ADMISSION");
  if (!c.exact(ordinaryPickup, ["proof", "api"]) || !ordinaryPickup.api) invalid();
  const { proof, api } = ordinaryPickup;
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  const number = lifecycle.issue;
  if (
    !source ||
    !scopeAllows(source.ordinaryScope, number) ||
    mutationId !== admissionId(number) ||
    !fullTicket(lifecycle.runnerBudget?.profile) ||
    c.json(lifecycle) !==
      c.json(
        initialLifecycle(
          number,
          lifecycle.criteriaHash,
          source.workflowSha,
          lifecycle.runnerBudget.profile
        )
      ) ||
    snapshot.state.sources[lifecycle.sourceKey] ||
    snapshot.state.mutations[mutationId] ||
    snapshot.state.stageIntent ||
    Object.keys(snapshot.state.activeTickets).length
  )
    invalid();
  if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
  return async () => {
    const tested = await verifyWeeklyTestedMain(api, lifecycle.head);
    if (!tested.ok) c.fail("Tested main evidence changed", tested.reason);
    if (await productionIncident(api))
      c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
    const current = await api.request("GET", ROOT + "/issues/" + number);
    if (source.staged) {
      const { readPredecessor, readPickupWitness } = require("./ordinary-handoff.cjs");
      if (!source.handoff || !(await readPredecessor({ store, snapshot, plan: source.staged })) ||
          !(await readPickupWitness({ store, snapshot, plan: source.staged,
            env: { ...source.pickupVariables, GITHUB_WORKFLOW_SHA: source.workflowSha },
            runId: source.runId, tick: source.window }))) invalid();
    }
    if (source.handoff && !(await require("./ordinary-handoff.cjs").verifyHandoff({
      plan: source.handoff, store, api, snapshot, head: lifecycle.head, pickupVariables: source.pickupVariables,
    }))) invalid();
    if (
      current?.number !== number ||
      !ownerIssue(current, source.activityIssue) ||
      criteriaHash(current) !== lifecycle.criteriaHash ||
      (await drillIssueReason(api, current)) ||
      pickupWindowStart(store.now()) !== source.window
    )
      invalid();
  };
}

module.exports = {
  ordinaryScope,
  scopeAllows,
  ownerIssue,
  isAdmitted,
  fullTicket,
  pickupOrdinary,
  admissionCheck,
};
