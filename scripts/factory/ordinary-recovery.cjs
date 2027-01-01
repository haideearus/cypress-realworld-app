const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const ix = require("./native-ci-index.cjs");
const admission = require("./ci-admission.cjs");
const gate = require("./initial-review-check.cjs");
const { normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");
const { lookup } = require("./ordinary-recovery-cases.cjs");

const keyFor = plan => ix.routeKey({
  event: "pull_request", head: plan.head, headBranch: "agent/factory-" + plan.issue,
});
const mutationId = plan => "ordinary-correction:" + keyFor(plan);
// Each external action gets one try and one retry for the original route.
// Counts survive restarts, changing main, and lost responses. Never reuse
// an attempt, even if a worker died before it could deliver the request.
function nextAttempt(state, plan, step) {
  if (!["cancel", "prepare", "send"].includes(step)) return null;
  const prefix = "ordinary-" + step + ":" + keyFor(plan) + ":";
  if (Object.hasOwn(state.mutations, prefix + "2")) return null;
  return prefix + (Object.hasOwn(state.mutations, prefix + "1") ? "2" : "1");
}

const idle = state => state.version === 3 && state.stopped === false && !state.stageIntent && !state.meteredCompletion &&
  !Object.values(state.nativeMerges ?? {}).some(m => m.releaseSha === null && m.resolution === null) &&
  !Object.keys(state.activeTickets).length;

function room(ticket, reserveChecks) {
  const ms = role => r.stageRunnerMs(ticket, role);
  const checks = reserveChecks ? ms("ci") + ms("review-check") : 0;
  // Leave the dedicated review and first-main reserves intact. Both review
  // and merge also need a metered completion worker.
  return r.availableClaudeUsage(ticket.runnerBudget, "review") > 0 &&
    r.available(ticket, "ci") >= checks + ms("merge") + 2 * ms("completion") &&
    r.available(ticket, "review") >= checks + ms("review") + ms("merge") + 2 * ms("completion");
}

function candidate(state, ticket) {
  const plan = lookup(ticket.issue);
  if (!plan || !idle(state) || ticket.head !== plan.head || ticket.criteriaHash !== plan.criteriaHash ||
      ticket.nextEligibleAt !== null || ticket.reason !== null || state.mutations[mutationId(plan)] ||
      ticket.policyId !== r.selectProfile("ticket").digest ||
      state.lifecycleIndex[ticket.id]?.digest !== c.hash(ticket)) return null;
  const key = keyFor(plan);
  const route = state.nativeCI?.[key];
  if (!route || c.hash(route) !== plan.routeHash ||
      !normalReviewPublicationMatches(ticket, route, state) ||
      Object.values(state.nativeCI).some(row => row.lifecycleId === ticket.id && row.correction)) return null;
  const grants = ticket.runnerBudget.grants;
  const ci = grants[ix.runnerGrantId(key, 1)];
  const check = grants[route.initialReview.grantId];
  const denial = plan.before === plan.after;
  if (!r.hasReportedModelUsage(grants[route.publication.grantId]) ||
      ci?.phase !== "ci" || ci.status !== "settled" || ci.run?.runId !== plan.verify ||
      ci.run.head !== plan.head || ci.run.runAttempt !== 1 ||
      check?.phase !== "review-check" || check.identity.head !== plan.head ||
      (check.status === "settled" ? check.run?.runId !== plan.gate || check.run.runAttempt !== 1 :
        denial || check.status !== "reserved" || check.run !== null) ||
      Object.values(grants).some(g => g !== check && !["settled", "unsent"].includes(g.status)) ||
      !room(ticket, true)) return null;
  if (!denial) return ticket.phase === "ci" && ticket.status === "waiting-ci" &&
    !ticket.normalReviewGrantId ? plan : null;
  const review = grants[ticket.normalReviewGrantId];
  return ticket.phase === "merge" && ticket.status === "queued" && review?.run?.head === plan.head &&
    r.hasReportedModelUsage(review) ? plan : null;
}

// A correction is separate from the human-only stopped review retry. It is
// always based on the original bot publication, never another correction.
function validCorrection(index, record) {
  const marker = record?.correction;
  if (!c.exact(marker, ["issue", "priorKey", "planDigest"])) return false;
  const plan = lookup(marker.issue);
  if (!plan || marker.priorKey !== keyFor(plan) || marker.planDigest !== c.hash(plan)) return false;
  const prior = index[marker.priorKey];
  const target = record.target;
  return Boolean(prior && c.hash(prior) === plan.routeHash && !prior.correction &&
    record.lifecycleId === prior.lifecycleId && !record.reviewRetry && !record.replacement &&
    record.publicationPull === undefined && c.hash(record.publication) === c.hash(prior.publication) &&
    ix.validTarget(target) && target.head !== plan.head && target.workflowSha !== plan.base &&
    target.head !== target.workflowSha && target.event === "pull_request" &&
    target.pullRequest === plan.pr && target.repositoryId === prior.target.repositoryId &&
    target.headBranch === prior.target.headBranch && target.actorId === prior.target.actorId &&
    target.workflowBlob === ix.CORRECTION_CI_BLOB &&
    record.initialReview?.workflowBlob === gate.CORRECTION_REVIEW_BLOB &&
    record.initialReview.grantId === gate.grantIdFor(ix.routeKey(target)));
}

function publicationMatches(ticket, record, state) {
  const plan = lookup(ticket.issue);
  if (!plan || !state?.nativeCI || !validCorrection(state.nativeCI, record) ||
      record.correction.issue !== ticket.issue || ticket.criteriaHash !== plan.criteriaHash ||
      ticket.head !== record.target.head ||
      c.hash(state.nativeCI[ix.routeKey(record.target)]) !== c.hash(record)) return false;
  const receipt = state.mutations[mutationId(plan)];
  return receipt?.lifecycleId === ticket.id && receipt.operation === "update" &&
    normalReviewPublicationMatches({ ...ticket, head: plan.head }, state.nativeCI[keyFor(plan)], state);
}

async function reservePair(api, state, ticket, plan, main, head) {
  if (!plan || candidate(state, ticket) !== plan || !c.stringMatch(c.SHA, main) ||
      !c.stringMatch(c.SHA, head) || head === plan.head || main === plan.base || head === main) return null;
  const priorKey = keyFor(plan);
  const prior = state.nativeCI[priorKey];
  if (ticket.runnerBudget.grants[prior.initialReview.grantId].status !== "settled") return null;
  const target = { ...prior.target, head, pullRequest: plan.pr, workflowSha: main,
    workflowBlob: ix.CORRECTION_CI_BLOB };
  const key = ix.routeKey(target);
  const id = ix.runnerGrantId(key, 1);
  if (state.nativeCI[key] || ticket.runnerBudget.grants[id] ||
      ticket.runnerBudget.grants[gate.grantIdFor(key)] ||
      !admission.hasCIJobBounds(ticket, target.workflowBlob) ||
      await admission.workflowAt(api, main) !== target.workflowBlob ||
      await admission.workflowAt(api, head) !== target.workflowBlob) return null;
  const next = { ...ticket, head, phase: "ci", status: "waiting-ci" };
  const verified = r.reserveStage({ lifecycle: next, phase: "ci", grantId: id,
    identity: admission.runnerIdentity(target, id) });
  if (!verified.decision.ok) return null;
  const pair = await gate.reserve({ api, lifecycle: verified.lifecycle, target, key });
  if (!pair.decision.ok || !room(pair.lifecycle, false)) return null;
  r.assertBudgetTransition(ticket, pair.lifecycle);
  const record = {
    lifecycleId: ticket.id, target, attempts: {}, publication: prior.publication,
    initialReview: pair.initialReview, correction: { issue: plan.issue, priorKey, planDigest: c.hash(plan) },
  };
  return validCorrection(state.nativeCI, record) ? { lifecycle: pair.lifecycle, record } : null;
}

const git = require("./ordinary-recovery-evidence.cjs");
const { ROOT } = require("./github.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

function enabled(env) {
  return env.FACTORY_ENABLED === "true" && env.FACTORY_AUTOMATION_ENABLED === "true" &&
    env.FACTORY_ORDINARY_PICKUP_ENABLED === "true" && !env.FACTORY_ORDINARY_PILOT_ISSUE &&
    env.FACTORY_MAX_CONCURRENT_TICKETS === "1" && env.FACTORY_DEPLOYMENT_HOLD === "true" &&
    env.FACTORY_LIFECYCLE_MODE === "runner-time" && env.FACTORY_SUPERVISION_MODE === "reserved" &&
    env.FACTORY_NATIVE_CI_SETTLEMENT === "supervised" && env.FACTORY_METERED_COMPLETION === "reserved";
}

function savedPublication(state, ticket) {
  const plan = lookup(ticket.issue);
  if (!plan || ticket.head === plan.head || !idle(state) || ticket.status !== "waiting-ci" ||
      ticket.phase !== "ci" || state.lifecycleIndex[ticket.id]?.digest !== c.hash(ticket)) return null;
  const key = ix.routeKey({ event: "pull_request", head: ticket.head, headBranch: "agent/factory-" + ticket.issue });
  const record = state.nativeCI?.[key];
  if (!record?.correction || Object.keys(record.attempts).length ||
      !publicationMatches(ticket, record, state)) return null;
  const grants = ticket.runnerBudget.grants;
  for (const id of [ix.runnerGrantId(key, 1), gate.grantIdFor(key)]) {
    if (grants[id]?.status !== "reserved" || grants[id].run !== null) return null;
  }
  return { plan, main: record.target.workflowSha };
}

function pending(state, ticket, main) {
  const saved = savedPublication(state, ticket);
  return saved && saved.main === main ? saved.plan : null;
}

// Called with a read-only client by the host and again by the funded worker.
// A moved or withdrawn proposal must not starve other eligible work.
async function select({ reader, store, view, env, head, failed, signal }) {
  if (!enabled(env) || !c.stringMatch(c.SHA, head)) return;
  const { drillIssueReason } = require("./controller.cjs");
  for (const { ticket, issue } of failed) {
    signal?.throwIfAborted();
    const plan = candidate(view.state, ticket);
    if (!plan || issue.number !== plan.issue || await drillIssueReason(reader, issue)) continue;
    const evidence = await git.evidence(reader, plan);
    if (!evidence || !nextAttempt(view.state, plan, evidence === "retire" ? "cancel" : "prepare")) continue;
    const key = keyFor(plan), route = view.state.nativeCI[key];
    const check = ticket.runnerBudget.grants[route.initialReview.grantId];
    if (evidence === "retire" && check.status !== "reserved") continue;
    if (evidence !== "gate" && !await exactGate(reader, view, plan, evidence)) continue;
    if (evidence === "retired" && check.status === "reserved" &&
        !await gate.canSettle({ api: reader, store, snapshot: view, key, route, lifecycle: ticket })) continue;
    if (await git.source(reader, plan, head)) return ticket;
  }
}

const permits = new WeakMap();
function takeReservation(proof, store) {
  const value = permits.get(proof);
  if (value?.store !== store) return;
  permits.delete(proof);
  return value;
}

const hold = () => ({ ok: false, reason: "HOLD_ORDINARY_RECOVERY" });
async function recover({ proof, store, api, env, snapshot, ticket, services }) {
  const { readPickupSource, assertPickupCost } = require("./stage-pickup.cjs");
  const { installedRoleCapability } = require("./runtime-authority.cjs");
  const source = readPickupSource(proof, store, api);
  if (!source?.funded || source.ordinaryScope !== "all" || source.staged || source.exercise ||
      source.manualPilot || source.qualification || source.workflowSha !== env.GITHUB_WORKFLOW_SHA ||
      !enabled(env) || snapshot.legacy || !idle(snapshot.state) ||
      c.providerPauseReason(snapshot.state, "review", store.now()) ||
      !installedRoleCapability("code") || !installedRoleCapability("review")) return hold();
  const main = source.workflowSha;
  // No await between this check and the write. A final provider or ledger
  // read can cross the pickup window or outlive the cost authorization.
  const authorize = () => {
    const now = store.now();
    if (pickupWindowStart(now) !== source.window || !enabled(env) || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
      c.fail("Pickup authority changed", "HOLD_ORDINARY_RECOVERY");
    assertPickupCost({ env, services, now });
  };
  const current = async (view, plan, { forPublication = false, cancelling = false } = {}) => {
    const { ownerIssue } = require("./ordinary-admission.cjs");
    const { criteriaHash, drillIssueReason } = require("./controller.cjs");
    if (pickupWindowStart(store.now()) !== source.window || !enabled(env) ||
        (await store.read()).ref !== view.ref ||
        !(await require("./feature-run.cjs").verifyWeeklyTestedMain(api, main)).ok ||
        await require("./feature-priority.cjs").productionIncident(api)) return false;
    const issue = await api.request("GET", ROOT + "/issues/" + plan.issue);
    if (issue?.number !== plan.issue || !ownerIssue(issue, source.activityIssue) ||
        criteriaHash(issue) !== plan.criteriaHash || await drillIssueReason(api, issue) ||
        !await git.current(api, plan, main)) return false;
    // Check after the slower main and ownership reads, at both write boundaries.
    if (forPublication && !await git.publicationEvidence(api, plan)) return false;
    if (cancelling && (await git.evidence(api, plan) !== "retire" ||
        !await exactGate(api, view, plan, "retire"))) return false;
    if ((await store.read()).ref !== view.ref) return false;
    authorize();
    return true;
  };
  try {
    return await runRecovery({ store, api, snapshot, ticket, main, current, authorize });
  } catch (error) {
    if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN", "REF_CONFLICT", "FACTORY_STOPPED"].includes(error?.code))
      throw error;
    return hold();
  }
}

// The gate for a failed verify was reserved before the first publication.
// It is not a failed review and cannot be written off as an unused grant.
// Ask GitHub to cancel that one waiting run, then use the existing protected
// settlement reader on a later pass. A missing or ambiguous receipt is a hold.
async function denial(api, store, snapshot, ticket, plan) {
  const key = keyFor(plan);
  const route = snapshot.state.nativeCI[key];
  const kind = await git.evidence(api, plan);
  if (!kind) return null;
  const input = { api, store, snapshot, key, route, lifecycle: ticket };
  if (kind === "gate")
    return await gate.settledNegativeReview(input) ? kind : null;
  if (!await admission.settledNegativePullCI(api, snapshot, ticket)) return null;
  return await exactGate(api, snapshot, plan, kind) ? kind : null;
}

async function exactGate(api, view, plan, kind) {
  const key = keyFor(plan);
  const exact = await gate.exactInitialRun(api, view.state.nativeCI[key], key);
  return exact?.identity?.runId === plan.gate && exact.scope?.pullRequest === plan.pr &&
    exact.raw.run_attempt === 1 && exact.raw.status === (kind === "retire" ? "waiting" : "completed") &&
    exact.raw.conclusion === (kind === "retire" ? null : "cancelled");
}

// Commit the attempt first, under the same CAS and live evidence as the
// protected pair. A replay, a lost ledger ACK or a competing owner cannot
// acquire permission to write using another worker's receipt.
async function claimAttempt({ store, snapshot, ticket, plan, main, current, authorize }, step) {
  if (!nextAttempt(snapshot.state, plan, step)) return null;
  const condition = step === "cancel" ? { cancelling: true } : { forPublication: true };
  const permit = Object.freeze({});
  permits.set(permit, {
    store, plan, main, step, expectedRef: snapshot.ref, lifecycleId: ticket.id, authorize,
    async check() {
      if (!await current(snapshot, plan, condition)) c.fail("Recovery evidence changed", "HOLD_ORDINARY_RECOVERY");
    },
  });
  const result = await store.reserveOrdinaryCorrection(permit);
  if (!result.ok) return null;
  const saved = await store.read();
  return saved.ref === result.ref && await current(saved, plan, condition) ? saved : null;
}

async function publish({ api, store, snapshot, ticket, main, current, authorize }) {
  const plan = pending(snapshot.state, ticket, main);
  if (!plan || !nextAttempt(snapshot.state, plan, "send")) return hold();
  const origin = await git.source(api, plan, main);
  if (!origin || !await git.provenHead(api, plan, main, ticket.head, origin) ||
      !await current(snapshot, plan, { forPublication: true }) ||
      !await claimAttempt({ store, snapshot, ticket, plan, main, current, authorize }, "send")) return hold();
  // Never update a ref until the ledger owns both required checks. A failed
  // response can mean the push succeeded. Re-observe the ref next window.
  authorize();
  const result = await api.request("PATCH", ROOT + "/git/refs/heads/agent/factory-" + ticket.issue,
    { sha: ticket.head, force: false }, { retryQuota: false });
  return result?.object?.sha === ticket.head
    ? { ok: true, reason: "ORDINARY_CORRECTION_PUBLISHED", recoveryId: ticket.id, dispatched: false } : hold();
}

async function runRecovery({ store, api, snapshot, ticket, main, current, authorize }) {
  const plan = candidate(snapshot.state, ticket);
  if (!plan) return publish({ store, api, snapshot, ticket, main, current, authorize });
  const origin = await git.source(api, plan, main);
  if (!origin || !await current(snapshot, plan)) return hold();
  const kind = await denial(api, store, snapshot, ticket, plan);
  if (!kind) return hold();
  const key = keyFor(plan);
  const route = snapshot.state.nativeCI[key];
  const check = ticket.runnerBudget.grants[route.initialReview.grantId];
  if (kind === "retire") {
    if (check.status !== "reserved" ||
        !await claimAttempt({ store, snapshot, ticket, plan, main, current, authorize }, "cancel")) return hold();
    authorize();
    await api.request("POST", ROOT + "/actions/runs/" + plan.gate + "/cancel", undefined, { retryQuota: false });
    return { ok: true, reason: "ORDINARY_GATE_RETIREMENT_REQUESTED", recoveryId: ticket.id, dispatched: false };
  }
  if (!nextAttempt(snapshot.state, plan, "prepare")) return hold();
  if (kind === "retired" && check.status === "reserved") {
    const settled = await gate.settle({ api, store, snapshot, key, route, lifecycle: ticket, authorize });
    if (!settled.ok) return hold();
    snapshot = await store.read();
    ticket = (await store.load(ticket.id, snapshot)).lifecycle;
    if (candidate(snapshot.state, ticket) !== plan ||
        ticket.runnerBudget.grants[route.initialReview.grantId].status !== "settled" ||
        !await current(snapshot, plan)) return hold();
  }
  snapshot = await claimAttempt({ store, snapshot, ticket, plan, main, current, authorize }, "prepare");
  if (!snapshot) return hold();
  const head = await git.prepare(api, plan, main, origin, authorize);
  if (!head) return hold();
  const permit = Object.freeze({});
  permits.set(permit, {
    store, api, plan, main, head, expectedRef: snapshot.ref, lifecycleId: ticket.id, authorize,
    async check() {
      if (!await current(snapshot, plan, { forPublication: true }))
        c.fail("Publication evidence changed", "HOLD_ORDINARY_RECOVERY");
    },
  });
  const saved = await store.reserveOrdinaryCorrection(permit);
  if (!saved.ok) return hold();
  const view = await store.read();
  if (view.ref !== saved.ref) return hold();
  const after = (await store.load(ticket.id, view)).lifecycle;
  return publish({ api, store, snapshot: view, ticket: after, main, current, authorize });
}

module.exports = {
  candidate, reservePair, validCorrection, publicationMatches, mutationId, savedPublication,
  pending, nextAttempt, select, enabled, recover, takeReservation,
};
