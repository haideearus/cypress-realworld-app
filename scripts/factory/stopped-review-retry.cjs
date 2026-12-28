const c = require("./lifecycle-contract.cjs");

const namespace = "review-retry:";
const heldNamespace = "held-review-retry:";
const reworkNamespace = "published-rework:";
const queuedReason = "STOPPED_REVIEW_RETRY";
const retryableReview = (lifecycle) =>
  lifecycle.kind === "ticket" &&
  lifecycle.phase === "review" &&
  lifecycle.legacy === null &&
  lifecycle.sourceKey === "issue:" + lifecycle.issue &&
  !lifecycle.dependencyOrigin &&
  !lifecycle.observationTrial &&
  lifecycle.status === "held-evidence";
const isStoppedReview = (lifecycle) => retryableReview(lifecycle) && lifecycle.reason === "OWNER_STOP";
const isHeldReview = (lifecycle) => retryableReview(lifecycle) &&
  !lifecycle.featureOrigin && !lifecycle.functionalOrigin && !lifecycle.observationOrigin &&
  lifecycle.reason === "NORMAL_REVIEW_RESULT_UNAVAILABLE";

function retryMutationId(lifecycle, base, grantId) {
  return (
    namespace +
    c.hash([
      lifecycle.id,
      lifecycle.criteriaHash,
      lifecycle.policyId,
      lifecycle.head,
      base,
      grantId,
    ])
  );
}

const heldRetryMutationId = (lifecycle, base, grantId) =>
  heldNamespace + retryMutationId(lifecycle, base, grantId).slice(namespace.length);

const reworkMutationId = (lifecycle, base, grantId) =>
  reworkNamespace + retryMutationId(lifecycle, base, grantId).slice(namespace.length);

function mutationReceipt(state, lifecycle, mutationId) {
  const pointer = state.mutations[mutationId];
  return pointer?.lifecycleId === lifecycle.id &&
    pointer.operation === "update" &&
    pointer.path === "mutations/" + c.hash(mutationId) + ".json" &&
    c.stringMatch(c.DIGEST, pointer.digest) ? pointer : null;
}

function authorizedRetry(state, lifecycle, base, priorGrantId) {
  const grants = lifecycle.runnerBudget?.grants;
  const prior = grants?.[priorGrantId];
  if (
    !c.stringMatch(c.SHA, base) ||
    !c.stringMatch(c.MUTATION, priorGrantId) ||
    prior?.phase !== "review" ||
    prior.status !== "settled" ||
    !c.stringMatch(c.DIGEST, prior.terminalDigest) ||
    prior.run?.runAttempt !== 1
  ) return null;

  // Both executed and skipped model steps can have `none` token coverage. The
  // protected receipt namespace, not that accounting value, identifies the proof.
  const authorizations = [
    ...(prior.tokenCoverage === "none" ? [retryMutationId(lifecycle, base, priorGrantId)] : []),
    ...(prior.terminalModelJobIds?.length === 1 && prior.actualRunnerMs > 0
      ? [heldRetryMutationId(lifecycle, base, priorGrantId)] : []),
    ...(lifecycle.issue === 433 && require("./published-rework.cjs").reviewedPublication(lifecycle, state, priorGrantId)
      ? [reworkMutationId(lifecycle, base, priorGrantId)] : []),
  ].flatMap((mutationId) => {
    const receipt = mutationReceipt(state, lifecycle, mutationId);
    return receipt ? [{ mutationId, receipt }] : [];
  });
  if (authorizations.length !== 1) return null;
  const [{ mutationId, receipt }] = authorizations;
  let previous = priorGrantId;
  let grantId = "pickup:" + c.hash([mutationId, receipt.digest]);
  // Only reservations with a protected, never-sent disposition can replace the same permission.
  for (let scanned = 0; scanned <= Object.keys(grants).length; scanned++) {
    const grant = grants[grantId];
    if (grant?.status !== "unsent") return { grantId, previous };
    if (grant.phase !== "review" || grant.run !== null || grant.unsentReason !== "OWNER_STOP")
      return null;
    const unused = mutationReceipt(state, lifecycle, "stage-unsent:" + c.hash([lifecycle.id, grantId]));
    if (!unused) return null;
    previous = grantId;
    grantId = "pickup:" + c.hash([grantId, unused.digest]);
  }
  return null;
}

function retryPickupGrant(state, lifecycle, base) {
  if (
    lifecycle.phase !== "review" ||
    lifecycle.status !== "queued" ||
    lifecycle.reason !== queuedReason ||
    !lifecycle.normalReviewGrantId
  ) return null;
  const matches = Object.keys(lifecycle.runnerBudget.grants)
    .map((prior) => authorizedRetry(state, lifecycle, base, prior))
    .filter((retry) => retry?.previous === lifecycle.normalReviewGrantId);
  return matches.length === 1 ? matches[0].grantId : null;
}

function matchesRetryClaim({ checkpoint, state, lifecycle, controllerSha, requestKey }) {
  if (lifecycle.reason !== queuedReason) return false;
  if (checkpoint === "preview") {
    return retryPickupGrant(state, lifecycle, controllerSha) === requestKey;
  }
  if (lifecycle.normalReviewGrantId !== requestKey) return false;
  return Object.keys(lifecycle.runnerBudget.grants).some(
    (previous) =>
      previous !== requestKey &&
      authorizedRetry(state, lifecycle, controllerSha, previous)?.grantId === requestKey
  );
}

function nativeCIReady(state, lifecycle) {
  if (lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci") return false;
  const { routeKey } = require("./native-ci-index.cjs");
  const key = routeKey({
    event: "pull_request",
    head: lifecycle.head,
    headBranch: "agent/factory-" + lifecycle.issue,
  });
  const route = state.nativeCI?.[key];
  return (
    route?.lifecycleId === lifecycle.id &&
    Boolean(route.reviewRetry) &&
    route.reviewRetry.grantId === lifecycle.normalReviewGrantId &&
    Boolean(authorizedRetry(state, lifecycle, route.target.workflowSha, route.reviewRetry.grantId))
  );
}

module.exports = {
  authorizedRetry,
  namespace,
  heldNamespace,
  reworkNamespace,
  reworkMutationId,
  queuedReason,
  isStoppedReview,
  isHeldReview,
  retryMutationId,
  heldRetryMutationId,
  retryPickupGrant,
  matchesRetryClaim,
  nativeCIReady,
};
