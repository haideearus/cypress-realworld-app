const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const ix = require("./native-ci-index.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");
const { hasReportedModelUsage, selectProfile, stageRunnerMs, available } = require("./resource-policy.cjs");
const { companionId } = require("./metered-completion-contract.cjs");
const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");

const fields = [
  "version", "predecessor", "successor", "predecessorCriteriaHash", "successorCriteriaHash", "prior", "expiresAt",
];
const digest = value => c.stringMatch(c.DIGEST, value);
const disabled = value => [undefined, "", "false"].includes(value);
const source = issue => "issue:" + issue;

function readHandoff(env) {
  const raw = env.FACTORY_ORDINARY_PILOT_ISSUE;
  if (typeof raw !== "string" || raw.length > 4096 || raw[0] !== "{" ||
      !disabled(env.FACTORY_ORDINARY_PICKUP_ENABLED)) return null;
  try {
    const plan = JSON.parse(raw);
    if (JSON.stringify(plan) !== raw) return null;
    if (!c.exact(plan, fields) || plan.version !== 1 ||
        !ix.positive(plan.predecessor) || !ix.positive(plan.successor) || plan.predecessor === plan.successor ||
        !digest(plan.predecessorCriteriaHash) || !digest(plan.successorCriteriaHash) ||
        !c.isCanonicalDate(plan.expiresAt)) return null;
    const { prior } = plan;
    if (!c.exact(prior, ["grantIds", "grantsDigest", "runnerMs", "capMs"]) || !digest(prior.grantsDigest) ||
        !ix.positive(prior.runnerMs) || !ix.positive(prior.capMs) || prior.runnerMs > prior.capMs ||
        !Array.isArray(prior.grantIds) || !prior.grantIds.length ||
        prior.grantIds.length > 24 || new Set(prior.grantIds).size !== prior.grantIds.length ||
        prior.grantIds.some(id => !c.stringMatch(c.MUTATION, id))) return null;
    return plan;
  } catch {
    return null;
  }
}

function open(plan, state, now) {
  return plan && Number.isSafeInteger(now) && now < Date.parse(plan.expiresAt) && state.stopped === false;
}

function successorSelection({ plan, state, lifecycle, now }) {
  if (!open(plan, state, now) || lifecycle?.issue !== plan.successor || lifecycle.kind !== "ticket" ||
      lifecycle.sourceKey !== source(plan.successor) || lifecycle.id !== state.sources[lifecycle.sourceKey] ||
      lifecycle.criteriaHash !== plan.successorCriteriaHash || lifecycle.phase !== "triage") return false;
  const { activeTickets, stageIntent, meteredCompletion } = state;
  if (Object.keys(activeTickets).some(id => id !== lifecycle.id) ||
      (stageIntent && stageIntent.lifecycleId !== lifecycle.id) ||
      (meteredCompletion && meteredCompletion.lifecycleId !== lifecycle.id)) return false;
  const pending = activeTickets[lifecycle.id] ?? stageIntent;
  const grants = lifecycle.runnerBudget?.grants ?? {};
  if (!pending) return lifecycle.status === "queued" && !Object.keys(grants).length && !meteredCompletion;
  return grants[pending.grantId]?.phase === "triage" && grants[pending.grantId].status === "reserved" &&
    Object.keys(grants).every(id => id === pending.grantId ||
      (id === companionId(pending.grantId) && grants[id].phase === "completion"));
}

async function mutationReceipt(store, snapshot, id, lifecycleId) {
  const pointer = snapshot.state.mutations[id];
  if (pointer?.lifecycleId !== lifecycleId || pointer.operation !== "update" ||
      pointer.path !== "mutations/" + c.hash(id) + ".json" || !digest(pointer.digest)) return null;
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  return receipt?.mutationId === id && receipt.operation === "update" &&
    receipt.lifecycle?.id === lifecycleId && !receipt.interruption ? receipt : null;
}

function archivedGrant(receipt, grant, grantId) {
  return grant?.run?.runAttempt === 1 && grant.status === "settled" &&
    c.json(receipt?.lifecycle.runnerBudget?.grants?.[grantId]) === c.json(grant) &&
    validCompletion(receipt?.completion, { grantId, runId: grant.run.runId, runAttempt: 1 });
}

async function readPredecessor({ plan, store, snapshot }) {
  const sourceKey = source(plan.predecessor);
  const id = snapshot.state.sources[sourceKey];
  if (id !== "lc-" + c.hash(sourceKey)) return null;
  const { lifecycle } = await store.load(id, snapshot);
  const grants = lifecycle.runnerBudget?.grants ?? {};
  const history = Object.fromEntries(plan.prior.grantIds.map(key => [key, grants[key]]));
  if (snapshot.legacy || lifecycle.id !== id || lifecycle.sourceKey !== sourceKey || lifecycle.kind !== "ticket" ||
      lifecycle.legacy !== null || !require("./ordinary-admission.cjs").isAdmitted(snapshot, plan.predecessor) ||
      lifecycle.issue !== plan.predecessor || lifecycle.criteriaHash !== plan.predecessorCriteriaHash ||
      lifecycle.approved.runnerMs !== plan.prior.capMs || lifecycle.consumed.runnerMs < plan.prior.runnerMs ||
      Object.values(history).some(grant => !["settled", "unsent"].includes(grant?.status)) ||
      Object.values(grants).some(grant => grant.status === "overrun") || c.hash(history) !== plan.prior.grantsDigest) return null;
  return lifecycle;
}

async function stagedPrimaryCurrent({ plan, store, snapshot }) {
  return Boolean(open(plan, snapshot.state, store.now()) &&
    await readPredecessor({ plan, store, snapshot }) && (await store.read()).ref === snapshot.ref &&
    open(plan, snapshot.state, store.now()));
}

function triageCeilingMs(profile) {
  const jobs = [...(profile.jobs.triage ?? []), ...(profile.jobs.completion ?? [])];
  return jobs.reduce((sum, job) => sum + job.timeoutMinutes * 60000 + job.cleanupMs, 0);
}

function triageRunway(profile, now, deadline) {
  const ceiling = triageCeilingMs(profile);
  return ix.positive(ceiling) && Number.isSafeInteger(now) && Number.isSafeInteger(deadline) && deadline - now >= ceiling;
}

async function verifyHandoff({ plan, store, api, snapshot, head, now = store.now }) {
  const { state } = snapshot;
  if (snapshot.legacy || !open(plan, state, now())) return null;
  const successorId = state.sources[source(plan.successor)];
  const successor = successorId ? (await store.load(successorId, snapshot)).lifecycle : null;
  const profile = (store.selectRunnerProfile || selectProfile)("ticket");
  const needsRunway = !state.stageIntent && !Object.keys(state.activeTickets).length;
  if (!profile?.ok || !require("./ordinary-admission.cjs").fullTicket(profile.profile) ||
      (needsRunway && !triageRunway(profile.profile, now(), Date.parse(plan.expiresAt))) ||
      (successor && successor.policyId !== profile.digest) ||
      (successor && !state.stageIntent && !Object.keys(state.activeTickets).length &&
        stageRunnerMs(successor, "triage") + stageRunnerMs(successor, "completion") > available(successor, "triage"))) return null;
  if (successor ? !successorSelection({ plan, state, lifecycle: successor, now: now() }) :
    state.stageIntent || state.meteredCompletion || Object.keys(state.activeTickets).length) return null;
  const ticket = await readPredecessor({ plan, store, snapshot });
  if (ticket?.phase !== "deployment" || ticket.status !== "awaiting-production-approval" ||
      ticket.reserved.runnerMs !== 0) return null;
  const predecessorId = ticket.id;
  const grants = ticket.runnerBudget.grants;

  const matches = Object.entries(state.nativeMerges ?? {}).filter(([, row]) => row.ticketId === predecessorId &&
    row.releaseSha === head && row.resolution === null);
  if (matches.length !== 1) return null;
  const [[number, merge]] = matches;
  const pull = Number(number);
  const key = ix.routeKey({ event: "push", head, headBranch: "main" });
  const route = state.nativeCI?.[key];
  const run = route?.attempts?.[1];
  if (!ix.numericId(number) || merge.actorId !== "356310548" || !ix.protectedMergeOrigin(ticket, merge) ||
      !ix.protectedFirstMainReserve(ticket, merge) || !c.stringMatch(c.MUTATION, ticket.normalReviewGrantId) ||
      !route || route.lifecycleId !== state.sources["release:" + head] || route.target?.head !== head ||
      route.target.actorId !== merge.actorId || route.target.workflowBlob !== ix.CI_WORKFLOW_BLOB ||
      !ix.numericId(run?.runId)) return null;
  const mergeGrant = grants[merge.mergeGrantId];
  const reviewGrant = grants[ticket.normalReviewGrantId];
  const companion = companionId(merge.mergeGrantId);
  const [released, reviewed, accounted, paired, main, issue] = await Promise.all([
    mutationReceipt(store, snapshot, "stage-release:" + c.hash(merge.mergeGrantId), predecessorId),
    mutationReceipt(store, snapshot, "stage-release:" + c.hash(ticket.normalReviewGrantId), predecessorId),
    mutationReceipt(store, snapshot, "settle-" + ix.runnerGrantId(key, 1), route.lifecycleId),
    mutationReceipt(store, snapshot, "completion-settle:" + c.hash(companion), predecessorId),
    api.request("GET", ROOT + "/branches/main"),
    api.request("GET", ROOT + "/issues/" + plan.successor),
  ]);
  if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== head ||
      issue?.number !== plan.successor || !require("./ordinary-admission.cjs").ownerIssue(issue) ||
      require("./controller.cjs").criteriaHash(issue) !== plan.successorCriteriaHash ||
      !archivedGrant(released, mergeGrant, merge.mergeGrantId) ||
      released.completion.effectDigest !== c.hash({
        kind: released.completion.disposition === "merge-recovered" ? "merge-recovered" : "merged",
        pullRequest: pull, head: merge.head, release: head,
      }) ||
      grants[companion]?.phase !== "completion" || grants[companion].status !== "settled" ||
      c.json(paired?.lifecycle.runnerBudget?.grants?.[companion]) !== c.json(grants[companion]) ||
      (released.completion.outcome !== "passed" &&
        !(released.completion.disposition === "merge-recovered" && released.completion.releaseSha === head)) ||
      reviewGrant?.phase !== "review" || !hasReportedModelUsage(reviewGrant) ||
      !require("./normal-review-gate.cjs").validReviewReceipt(reviewed,
        "stage-release:" + c.hash(ticket.normalReviewGrantId), ticket, { number: pull, head: merge.head, base: merge.base }, reviewGrant) ||
      !accounted || accounted.lifecycle.head !== head || accounted.lifecycle.kind !== "release") return null;
  const grantId = ix.runnerGrantId(key, 1);
  const { lifecycle: release } = await store.load(route.lifecycleId, snapshot);
  const grant = release.runnerBudget?.grants?.[grantId];
  if (release.reserved.runnerMs !== 0 || release.consumed.runnerMs > merge.runnerMs ||
      ticket.consumed.runnerMs + release.consumed.runnerMs > plan.prior.capMs ||
      grant?.status !== "settled" || grant.run?.runId !== run.runId ||
      c.json(grant) !== c.json(accounted.lifecycle.runnerBudget.grants[grantId])) return null;
  const [squashed, terminal] = await Promise.all([
    require("./native-ci-effects.cjs").verifiedSquash({ api, ticket, pullRequest: pull, item: merge, head }),
    require("./ci-admission.cjs").readHistoricalSettledCI({
      api, lifecycle: release, route, key, runId: run.runId, runAttempt: 1,
    }),
  ]);
  return squashed && terminal.ok && terminal.terminalDigest === grant.terminalDigest &&
    (await store.read()).ref === snapshot.ref && open(plan, state, now()) &&
    (!needsRunway || triageRunway(profile.profile, now(), Date.parse(plan.expiresAt)))
    ? { issue, head, pull, mainRun: run.runId } : null;
}

function scopedLifecycles({ state }, plan, includeSuccessor = true) {
  if (!plan) return undefined;
  const primary = state.sources[source(plan.predecessor)];
  const successor = includeSuccessor ? state.sources[source(plan.successor)] : null;
  const releases = Object.values(state.nativeMerges ?? {}).filter(item => item.ticketId === primary && item.releaseSha)
    .map(item => state.sources["release:" + item.releaseSha]);
  return new Set([primary, successor, ...releases].filter(Boolean));
}

function scopeWitness({ plan, selector, tick, now }) {
  const expiresAt = Math.min(tick + PICKUP_WINDOW_MS, Date.parse(plan.expiresAt));
  return Number.isSafeInteger(tick) && Number.isSafeInteger(now) && now >= tick && now < expiresAt ?
    { selectorDigest: c.hash(selector), expiresAt: new Date(expiresAt).toISOString() } : null;
}

async function readPickupWitness({ store, snapshot, env, plan, runId, tick }) {
  if (snapshot.legacy || snapshot.state.stopped) return null;
  const witness = () => scopeWitness({ plan, selector: env.FACTORY_ORDINARY_PILOT_ISSUE, tick, now: store.now() });
  const expected = witness();
  if (!expected) return null;
  const funding = require("./supervision-funding.cjs");
  try {
    const [window, claim] = await Promise.all([
      funding.loadWindow(store, snapshot, tick),
      store.readJson("supervision-protection/" + tick + ".json", snapshot.ref),
    ]);
    if (!window || window.grant?.status !== "reserved" || window.grant.run?.runId !== runId ||
        window.grant.run.runAttempt !== 1 || claim?.version !== 1 || claim.tick !== tick ||
        claim.runId !== Number(runId) || claim.runAttempt !== 1 || claim.grantId !== funding.grantFor(tick) ||
        claim.head !== env.GITHUB_WORKFLOW_SHA || window.stamp.workflowSha !== claim.head ||
        claim.stampDigest !== c.hash({ stamp: window.stamp, dispatchArmedAt: window.dispatchArmedAt }) ||
        claim.authorizationSource !== "github-rest" || claim.environment !== "factory-funded-supervision-pickup" ||
        c.json(claim.stagedScope) !== c.json(expected) || (await store.read()).ref !== snapshot.ref || !witness()) return null;
    return expected;
  } catch {
    return null;
  }
}

module.exports = { readHandoff, readPredecessor, successorSelection, verifyHandoff,
  scopedLifecycles, scopeWitness, readPickupWitness, stagedPrimaryCurrent, triageRunway, triageCeilingMs };
