const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
const { OWNER_ID } = require("./wake-contract.cjs");
const c = require("./lifecycle-contract.cjs");
const { CI_WORKFLOW_BLOB, QUALIFICATION_CI_WORKFLOW_BLOB, RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB, DURABLE_CI_WORKFLOW_BLOB, PUBLICATION_CI_WORKFLOW_BLOB, isManualTrialCI, numericId, positive } = require("./native-ci-index.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");

function isFactoryPullForIssue(pr, issue) {
  return (
    positive(issue) &&
    pr?.head?.ref === `agent/factory-${issue}` &&
    pr.user?.id === FACTORY_APP_ID &&
    pr.user.login === FACTORY_APP &&
    pr.user.type === "Bot"
  );
}

function admittedTicket(lifecycle, state) {
  return Boolean(lifecycle?.kind === "ticket" && lifecycle.legacy === null &&
    !lifecycle.dependencyOrigin && !lifecycle.observationTrial &&
    positive(lifecycle.issue) && lifecycle.sourceKey === "issue:" + lifecycle.issue &&
    state?.sources?.[lifecycle.sourceKey] === lifecycle.id &&
    state?.mutations?.["ordinary-admit:" + c.hash(lifecycle.sourceKey)]?.lifecycleId === lifecycle.id);
}

// On a protected synchronization the original publication still owns the
// patch. The new CI actor only attests the update of its branch. Do not treat
// an owner PR, a new patch, or an arbitrary historical review as a publication.
function measuredVerdictOrigin(lifecycle, prior, state, grantId) {
  const ix = require("./native-ci-index.cjs");
  const gate = require("./initial-review-check.cjs");
  if (prior?.target?.workflowBlob !== PUBLICATION_CI_WORKFLOW_BLOB || prior.reviewRetry ||
      prior.initialReview?.workflowBlob !== gate.PUBLICATION_REVIEW_WORKFLOW_BLOB ||
      prior.target.pullRequest !== null || !c.exact(prior.attempts, ["1"]) ||
      prior.attempts[1]?.triggeringActorId !== String(FACTORY_APP_ID) ||
      !positive(prior.attempts[1]?.pullRequest) || !c.stringMatch(c.MUTATION, grantId) ||
      !normalReviewPublicationMatches({ ...lifecycle, head: prior.target.head }, prior, state))
    return false;
  const key = ix.routeKey(prior.target);
  const grants = lifecycle.runnerBudget.grants;
  const check = grants[ix.runnerGrantId(key, 1)];
  const failed = grants[grantId];
  return prior.initialReview.grantId === gate.grantIdFor(key) &&
    check?.phase === "ci" && check.status === "settled" &&
    check.run?.runId === prior.attempts[1].runId && check.run.runAttempt === 1 &&
    check.run.workflowSha === prior.target.workflowSha && check.run.head === prior.target.head &&
    failed?.phase === "review" && failed.status === "settled" &&
    failed.run?.head === prior.target.head && failed.run.workflowSha === prior.target.workflowSha &&
    failed.run.requestKey === grantId && failed.run.runAttempt === 1 &&
    require("./resource-policy.cjs").hasReportedModelUsage(failed);
}

function measuredContinuation(lifecycle, route, state) {
  const ix = require("./native-ci-index.cjs");
  const target = route.target;
  const retry = route.reviewRetry;
  const previous = state?.nativeCI?.[retry?.priorKey];
  const gate = require("./initial-review-check.cjs");
  const rework = target.workflowBlob === ix.REWORK_CI_WORKFLOW_BLOB;
  if (!previous || (!rework && target.workflowBlob !== ix.VERDICT_CI_WORKFLOW_BLOB) ||
      route.initialReview?.workflowBlob !== (rework ? gate.REWORK_REVIEW_WORKFLOW_BLOB : gate.VERDICT_REVIEW_WORKFLOW_BLOB) ||
      target.actorId !== String(OWNER_ID) || target.event !== "pull_request" ||
      target.head !== lifecycle.head || target.repositoryId !== previous.target.repositoryId ||
      target.headBranch !== previous.target.headBranch ||
      previous.target.workflowSha === target.workflowSha || previous.target.head === target.head ||
      !c.stringMatch(c.DIGEST, retry.patchDigest) || retry.priorKey !== ix.routeKey(previous.target) ||
      !(rework
        ? retry.priorKey === require("./published-rework.cjs").priorKey &&
          require("./published-rework.cjs").reviewedPublication(lifecycle, state, retry.grantId)
        : measuredVerdictOrigin(lifecycle, previous, state, retry.grantId)) ||
      previous.attempts[1].pullRequest !== target.pullRequest ||
      c.json(route.publication) !== c.json(previous.publication)) return false;
  return Boolean(require("./stopped-review-retry.cjs").authorizedRetry(
    state, lifecycle, target.workflowSha, retry.grantId
  ));
}

function normalReviewPublicationMatches(lifecycle, route, state) {
  if (route?.correction)
    return require("./ordinary-recovery.cjs").publicationMatches(lifecycle, route, state);
  const publication = route?.publication;
  const code = lifecycle.runnerBudget?.grants?.[publication?.grantId];
  const target = route?.target;
  const gate = require("./initial-review-check.cjs");
  const verdictPair = target?.workflowBlob === require("./native-ci-index.cjs").VERDICT_CI_WORKFLOW_BLOB &&
    route.initialReview?.workflowBlob === gate.VERDICT_REVIEW_WORKFLOW_BLOB;
  const reworkPair = target?.workflowBlob === require("./native-ci-index.cjs").REWORK_CI_WORKFLOW_BLOB &&
    route.initialReview?.workflowBlob === gate.REWORK_REVIEW_WORKFLOW_BLOB;
  if ((verdictPair || reworkPair) && route.reviewRetry)
    return route.lifecycleId === lifecycle.id && measuredContinuation(lifecycle, route, state);
  const pair = (target?.workflowBlob === require("./native-ci-index.cjs").CORRECTION_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.CORRECTION_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").RECEIPT_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.RECEIPT_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").CLOSURE_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.CLOSURE_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").BOUNDS_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.BOUNDS_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").WEEKLY_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.WEEKLY_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").MEASURED_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.MEASURED_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").TERMINAL_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.TERMINAL_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").PAGINATION_CI_BLOB &&
      route.initialReview?.workflowBlob === gate.PAGINATION_REVIEW_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").HANDOFF_CI_455_BLOB &&
      route.initialReview?.workflowBlob === gate.HANDOFF_REVIEW_455_BLOB) ||
    (target?.workflowBlob === require("./native-ci-index.cjs").RENEW_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.RENEW_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === QUALIFICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.QUALIFICATION_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === DURABLE_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.DURABLE_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === PUBLICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.PUBLICATION_REVIEW_WORKFLOW_BLOB) || verdictPair || reworkPair;
  const qualified = pair &&
    !route.reviewRetry && target.actorId === String(FACTORY_APP_ID) && target.repositoryId === "1453935262" &&
    target.event === "pull_request" && target.headBranch === "agent/factory-" + lifecycle.issue &&
    target.head === lifecycle.head && publication?.base === target.workflowSha &&
    code?.identity?.workflowSha === target.workflowSha && code.run?.runAttempt === 1 &&
    code.run.requestKey === publication.grantId && code.run.workflowSha === target.workflowSha &&
    code.run.head === publication.base && admittedTicket(lifecycle, state);
  const manual = isManualTrialCI(target?.workflowBlob) &&
    !route.reviewRetry && target.actorId === String(FACTORY_APP_ID) &&
    target.event === "pull_request" && target.headBranch === "agent/factory-" + lifecycle.issue &&
    target.head === lifecycle.head && code?.identity?.workflowSha === target.workflowSha &&
    require("./manual-v3-pilot.cjs").manualPilotRebased(state, lifecycle);
  return (
    route?.lifecycleId === lifecycle.id &&
    (target?.workflowBlob === CI_WORKFLOW_BLOB || manual || qualified) &&
    Boolean(
      publication &&
        code?.phase === "code" &&
        code.status === "settled" &&
        code.identity?.head === publication.base
    )
  );
}

function matchesPublishedPullAuthor(pr, route, lifecycle, state) {
  const target = route?.target;
  if (!numericId(target?.actorId)) return false;
  if (pr?.user?.id === Number(target.actorId)) {
    const ix = require("./native-ci-index.cjs");
    if (![ix.VERDICT_CI_WORKFLOW_BLOB, ix.REWORK_CI_WORKFLOW_BLOB, ix.RENEW_CI_WORKFLOW_BLOB,
        ix.HANDOFF_CI_455_BLOB, ix.PAGINATION_CI_BLOB, ix.TERMINAL_CI_BLOB, ix.MEASURED_CI_BLOB, ix.WEEKLY_CI_BLOB,
        ix.BOUNDS_CI_BLOB, ix.CLOSURE_CI_BLOB, ix.RECEIPT_CI_BLOB, ix.CORRECTION_CI_BLOB].includes(target.workflowBlob)) return true;
    return !route.reviewRetry && isFactoryPullForIssue(pr, lifecycle.issue);
  }

  // Synchronizing an existing repair branch changes the run actor, not the PR author.
  // The provider run must still match the reserved owner actor in each caller.
  return (
    Number(target.actorId) === OWNER_ID &&
    lifecycle.kind === "ticket" &&
    lifecycle.legacy === null &&
    !lifecycle.dependencyOrigin &&
    lifecycle.sourceKey === `issue:${lifecycle.issue}` &&
    isFactoryPullForIssue(pr, lifecycle.issue) &&
    target.event === "pull_request" &&
    positive(pr.number) &&
    target.pullRequest === pr.number &&
    [route.publicationPull, route.attempts?.[1]?.pullRequest].every(
      (known) => known == null || known === pr.number
    ) &&
    pr.state === "open" &&
    pr.draft === false &&
    pr.head.ref === target.headBranch &&
    pr.head.sha === target.head &&
    lifecycle.head === target.head &&
    pr.base?.ref === "main" &&
    pr.base.sha === target.workflowSha &&
    publicRepository(pr.head.repo, target.repositoryId) &&
    publicRepository(pr.base.repo, target.repositoryId) &&
    normalReviewPublicationMatches(lifecycle, route, state)
  );
}

module.exports = { admittedTicket, isFactoryPullForIssue, matchesPublishedPullAuthor, measuredVerdictOrigin, normalReviewPublicationMatches };
