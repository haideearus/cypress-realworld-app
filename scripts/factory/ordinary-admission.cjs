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

// A stage releases its worker before the PR has necessarily finished. In
// ordinary mode choose a continuing ticket before admitting another issue.
// Read the bounded queue once per decision so late pages cannot lose priority.
async function ordinaryTurn({ reader, store, view, env, now, signal, head = env.GITHUB_WORKFLOW_SHA }) {
  const recovery = require("./ordinary-recovery.cjs");
  const { MAX_QUEUE_PAGES, readReadyIssues } = require("./automation.cjs");
  const { selectNextStage } = require("./lifecycle-engine.cjs");
  const { manualPilotRebased } = require("./manual-v3-pilot.cjs");
  const exercise = require("./qualification-exercise.cjs");
  const pages = [], seen = new Set(), yielded = new Set();
  const failed = [];
  let current = null, resume = null, uncertain = false, newIssue = false;
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    signal?.throwIfAborted();
    const rows = await readReadyIssues(reader, page);
    pages.push(rows);
    for (const issue of rows) {
      if (!Number.isSafeInteger(issue?.number) || issue.number < 1 || seen.has(issue.number))
        return { hold: "HOLD_QUEUE_EVIDENCE" };
      seen.add(issue.number);
      if (!ownerIssue(issue, Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER)) ||
          exercise.reservedIssue(issue.number)) continue;
      const id = view.state.sources["issue:" + issue.number];
      if (!isAdmitted(view, issue.number)) {
        if (!id) newIssue = true;
        continue;
      }
      if (!id || !Object.hasOwn(view.state.lifecycleIndex, id)) return { hold: "HOLD_QUEUE_EVIDENCE" };
      const { lifecycle } = await store.load(id, view);
      if (manualPilotRebased(view.state, lifecycle) || lifecycle.kind !== "ticket" ||
          lifecycle.issue !== issue.number || lifecycle.sourceKey !== "issue:" + issue.number)
        continue;
      if (lifecycle.phase === "ci" && lifecycle.status === "waiting-ci") {
        const saved = recovery.enabled(env) && recovery.savedPublication(view.state, lifecycle);
        if (saved) {
          const { plan } = saved;
          const git = require("./ordinary-recovery-evidence.cjs");
          // A lost response may have delivered the saved commit. Leave that
          // branch to CI. For an unsent update, check before funding a worker.
          const branch = await git.publicationState(reader, plan, head);
          if (branch === "changed") return { hold: "WORKER_BUSY" };
          // A reservation on an older main cannot be sent on the new base.
          // Yield only after proving the PR is still on its original head.
          if (branch === "withdrawn" || lifecycle.criteriaHash !== criteriaHash(issue) || saved.main !== head ||
              !recovery.nextAttempt(view.state, plan, "send") || await drillIssueReason(reader, issue)) {
            yielded.add(id);
            continue;
          }
          const origin = await git.source(reader, plan, head);
          if (!origin || !await git.provenHead(reader, plan, head, lifecycle.head, origin) ||
              !await git.publicationEvidence(reader, plan)) {
            uncertain = true;
            yielded.add(id);
            continue;
          }
          if (resume) return { hold: "WORKER_BUSY" };
          resume = lifecycle;
          continue;
        }
        if (!await require("./ci-admission.cjs").settledNegativePullCI(reader, view, lifecycle))
          return { hold: "WORKER_BUSY" };
        if (lifecycle.criteriaHash === criteriaHash(issue)) failed.push({ ticket: lifecycle, issue });
        continue;
      }
      if (!["triage", "code", "review", "merge"].includes(lifecycle.phase) ||
          lifecycle.criteriaHash !== criteriaHash(issue)) continue;
      const selection = selectNextStage({
        state: view.state, now: new Date(now()).toISOString(), queue: [lifecycle],
      });
      if (selection.ok && lifecycle.phase === "merge" &&
          await require("./initial-review-check.cjs").settledNegativeReview({
            api: reader, store, snapshot: view, lifecycle,
          })) {
        yielded.add(id);
        failed.push({ ticket: lifecycle, issue });
        continue;
      }
      if (selection.ok && !current) current = lifecycle;
    }
    if (rows.length < 100) {
      if (current) return { pages, current, yielded };
      // Publication is model-free, but the new head still needs a review.
      // Do not stack up repairs while the existing reviewer is paused.
      if (recovery.enabled(env) && (resume || failed.length)) {
        const paused = c.providerPauseReason(view.state, "review", now());
        if (paused) return { hold: paused };
      }
      const selected = resume ?? await recovery.select({ reader, store, view, env, head, failed, signal });
      if (!selected && uncertain && !newIssue) return { hold: "HOLD_ORDINARY_RECOVERY" };
      return { pages, current, yielded, ...(selected ? { recovery: selected } : {}) };
    }
  }
  return { hold: "HOLD_QUEUE_EVIDENCE" };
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
  initialLifecycle,
  ordinaryScope,
  ordinaryTurn,
  scopeAllows,
  ownerIssue,
  isAdmitted,
  fullTicket,
  pickupOrdinary,
  admissionCheck,
};
