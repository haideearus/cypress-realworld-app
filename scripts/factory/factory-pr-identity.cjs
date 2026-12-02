const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
const { OWNER_ID } = require("./wake-contract.cjs");
const { CI_WORKFLOW_BLOB, numericId, positive } = require("./native-ci-index.cjs");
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

function normalReviewPublicationMatches(lifecycle, route) {
  const publication = route?.publication;
  const code = lifecycle.runnerBudget?.grants?.[publication?.grantId];
  return (
    route?.lifecycleId === lifecycle.id &&
    route.target?.workflowBlob === CI_WORKFLOW_BLOB &&
    Boolean(
      publication &&
        code?.phase === "code" &&
        code.status === "settled" &&
        code.identity?.head === publication.base
    )
  );
}

function matchesPublishedPullAuthor(pr, route, lifecycle) {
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
    normalReviewPublicationMatches(lifecycle, route)
  );
}

module.exports = { isFactoryPullForIssue, matchesPublishedPullAuthor, normalReviewPublicationMatches };
