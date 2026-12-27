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

function normalReviewPublicationMatches(lifecycle, route, state) {
  const publication = route?.publication;
  const code = lifecycle.runnerBudget?.grants?.[publication?.grantId];
  const target = route?.target;
  const gate = require("./initial-review-check.cjs");
  const pair = (target?.workflowBlob === QUALIFICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.QUALIFICATION_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === DURABLE_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.DURABLE_REVIEW_WORKFLOW_BLOB) ||
    (target?.workflowBlob === PUBLICATION_CI_WORKFLOW_BLOB &&
      route.initialReview?.workflowBlob === gate.PUBLICATION_REVIEW_WORKFLOW_BLOB);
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
  if (pr?.user?.id === Number(target.actorId)) return true;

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

module.exports = { admittedTicket, isFactoryPullForIssue, matchesPublishedPullAuthor, normalReviewPublicationMatches };
