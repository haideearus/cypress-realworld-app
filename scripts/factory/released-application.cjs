// A read-only replay. No lifecycle mutation, pilot permit, model or deployment hook.
const c = require("./lifecycle-contract.cjs");
const ix = require("./native-ci-index.cjs");
const { ROOT } = require("./github.cjs");
const { initialLifecycle } = require("./ordinary-admission.cjs");
const { reservedIssue } = require("./qualification-exercise.cjs");
const { hasReportedModelUsage } = require("./resource-policy.cjs");

function pinned(state, id, issue) {
  const link = state.mutations["ordinary-admit:" + c.hash("issue:" + issue)];
  return link?.operation === "admit" && link.lifecycleId === id;
}

function busy(state, id) {
  return Boolean(state.activeTickets[id] || state.stageIntent?.lifecycleId === id ||
    state.meteredCompletion?.lifecycleId === id);
}

async function admitted({ store, snapshot, issue, criteria }, ticket) {
  if (!pinned(snapshot.state, ticket.id, issue)) return false;
  const mutationId = "ordinary-admit:" + c.hash("issue:" + issue);
  const link = snapshot.state.mutations[mutationId];
  if (link.path !== "mutations/" + c.hash(mutationId) + ".json" ||
      !c.stringMatch(c.DIGEST, link.digest)) return false;
  const receipt = await store.readJson(link.path, snapshot.ref, link.digest);
  if (!c.stringMatch(c.SHA, receipt?.lifecycle?.head) || c.hash(receipt) !== link.digest) return false;
  // A refresh can change the final base. Reconstruct the original queued
  // lifecycle from the accepted criteria and profile at the admitted head.
  const lifecycle = initialLifecycle(issue, criteria, receipt.lifecycle.head, ticket.runnerBudget.profile);
  return ticket.id === lifecycle.id && link.digest === c.hash({
    mutationId, operation: "admit", lifecycle, amendmentRequired: false,
    intentDigest: c.hash({ lifecycle, relatedRoots: [] }),
  });
}

function candidate(snapshot, issue) {
  const { state } = snapshot;
  const source = "issue:" + issue;
  const id = state.sources[source];
  if (state.stopped || snapshot.legacy || !ix.positive(issue) || reservedIssue(issue) ||
      !pinned(state, id, issue) || id !== "lc-" + c.hash(source) ||
      busy(state, id) || !state.lifecycleIndex[id]) return null;
  const matches = Object.entries(state.nativeMerges || {}).filter(([, m]) => m.ticketId === id);
  if (matches.length !== 1) return null;
  const [[pull, item]] = matches;
  if (!ix.numericId(pull) || !c.stringMatch(c.SHA, item.releaseSha) || item.resolution !== null ||
      item.actorId !== "356310548" || item.repositoryId !== "1453935262") return null;
  return { id, number: Number(pull), item };
}

function binding(snapshot, issue) {
  const entry = candidate(snapshot, issue);
  if (!entry) return null;
  const { id, number, item } = entry;
  const state = snapshot.state;
  const key = ix.routeKey({ event: "pull_request", head: item.head, headBranch: "agent/factory-" + issue });
  const landed = ix.routeKey({ event: "push", head: item.releaseSha, headBranch: "main" });
  const route = state.nativeCI?.[key], main = state.nativeCI?.[landed];
  const releaseId = state.sources["release:" + item.releaseSha];
  if (!releaseId || busy(state, releaseId) || !state.lifecycleIndex[releaseId] || route?.lifecycleId !== id ||
      main?.lifecycleId !== releaseId || route.target.workflowSha !== item.base ||
      main.target.workflowSha !== item.releaseSha || main.target.actorId !== item.actorId ||
      main.target.workflowBlob !== route.target.workflowBlob ||
      (route.target.actorId !== item.actorId &&
       !(route.target.actorId === "101267861" && route.target.pullRequest === number)) ||
      route.target.repositoryId !== item.repositoryId || route.attempts?.[1]?.pullRequest !== number ||
      !route.initialReview || !route.publication || !main.attempts?.[1]) return null;
  // Unrelated queue accounting is allowed to advance. No part of this ticket,
  // PR, admission, or release may change while a close is in flight.
  const digest = c.hash({ entry, ticket: state.lifecycleIndex[id], release: state.lifecycleIndex[releaseId],
    route, main, admission: state.mutations["ordinary-admit:" + c.hash("issue:" + issue)],
    mutations: Object.fromEntries(Object.entries(state.mutations).filter(([, pointer]) =>
      [id, releaseId].includes(pointer.lifecycleId))) });
  return { ...entry, key, landed, route, main, releaseId, digest };
}

async function evidence({ api, store, snapshot, issue, criteria }, { completedMerge, archivedPull, mutation }) {
  const b = binding(snapshot, issue);
  if (!b) return null;
  const { number, item, id, key, route, main, releaseId, landed, digest } = b;
  const [{ lifecycle }, { lifecycle: release }] = await Promise.all([
    store.load(id, snapshot), store.load(releaseId, snapshot),
  ]);
  if (lifecycle.kind !== "ticket" || lifecycle.issue !== issue || lifecycle.criteriaHash !== criteria ||
      lifecycle.sourceKey !== "issue:" + issue || lifecycle.legacy !== null ||
      lifecycle.dependencyOrigin || lifecycle.observationTrial ||
      !await admitted({ store, snapshot, issue, criteria }, lifecycle) ||
      lifecycle.phase !== "deployment" || lifecycle.status !== "awaiting-production-approval" ||
      lifecycle.head !== item.head || !ix.protectedMergeOrigin(lifecycle, item) ||
      !ix.protectedFirstMainReserve(lifecycle, item) ||
      !require("./factory-pr-identity.cjs").normalReviewPublicationMatches(lifecycle, route, snapshot.state) ||
      release.kind !== "release" || release.sourceKey !== "release:" + item.releaseSha ||
      release.head !== item.releaseSha || release.policyId !== item.profileId ||
      release.runnerBudget?.grants?.[ix.runnerGrantId(landed, 1)]?.runnerMs !== item.runnerMs) return null;

  const grants = lifecycle.runnerBudget.grants;
  const ci = grants[ix.runnerGrantId(key, 1)], gate = grants[route.initialReview.grantId];
  const review = grants[lifecycle.normalReviewGrantId];
  const code = grants[route.publication.grantId];
  if (ci?.phase !== "ci" || gate?.phase !== "review-check" || review?.phase !== "review" ||
      code?.phase !== "code" || ![ci, gate, review, code].every(g => g.status === "settled") ||
      !hasReportedModelUsage(review) || !hasReportedModelUsage(code) ||
      [lifecycle, release].some(t => Object.values(t.runnerBudget.grants)
        .some(g => !["settled", "unsent"].includes(g.status))) ||
      review.run.head !== item.head || review.run.workflowSha !== item.base ||
      review.run.requestKey !== lifecycle.normalReviewGrantId ||
      !await completedMerge(store, snapshot, lifecycle, release, item, number)) return null;
  const pr = await api.request("GET", ROOT + "/pulls/" + number);
  if (!require("./factory-pr-identity.cjs").isFactoryPullForIssue(pr, issue)) return null;
  const mergedProof = archivedPull(pr, item, number, { ci, gate }, route);
  if (!mergedProof || !await require("./native-ci-effects.cjs").verifiedSquash({
    api, ticket: lifecycle, pullRequest: number, item, head: item.releaseSha,
    pull: pr, workflowBlob: route.target.workflowBlob,
  })) return null;
  const reviewId = "stage-release:" + c.hash(lifecycle.normalReviewGrantId);
  const receipt = await mutation(store, snapshot, reviewId);
  if (!require("./normal-review-gate.cjs").validReviewReceipt(
    receipt, reviewId, lifecycle, { number, base: item.base, head: item.head }, review
  ) || receipt.normalReview.ciRunId !== ci.run.runId || receipt.normalReview.ciRunAttempt !== 1 ||
      receipt.normalReview.ciTerminalDigest !== ci.terminalDigest) return null;
  const historical = require("./ci-admission.cjs").readHistoricalSettledCI;
  const ctx = { api, store, snapshot, lifecycle, route, key, mergedProof };
  const [checked, passed, tested] = await Promise.all([
    historical({ ...ctx, runId: ci.run.runId, runAttempt: 1 }),
    require("./initial-review-check.cjs").readPassedCheck(ctx),
    require("./ci-admission.cjs").readLatestSettledCI({
      api, store, snapshot, lifecycle: release, route: main, key: landed, requireSuccess: true,
    }),
  ]);
  if (!checked?.ok || checked.terminalDigest !== ci.terminalDigest ||
      !passed || passed.runId !== gate.run.runId || !tested?.ok || tested.run.runAttempt !== 1 ||
      tested.run.runId !== main.attempts[1].runId ||
      tested.terminalDigest !== release.runnerBudget.grants[ix.runnerGrantId(landed, 1)].terminalDigest) return null;
  return { pr, digest, proof: { issue, pr: number, merge: item.releaseSha, ci: ci.run.runId,
    gate: gate.run.runId, review: review.run.runId, landing: main.attempts[1].runId } };
}

module.exports = { candidate, binding, evidence, admitted };
