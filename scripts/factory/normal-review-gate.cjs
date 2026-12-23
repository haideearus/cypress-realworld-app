const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { routeKey, CI_WORKFLOW_BLOB, numericId, positive } = require("./native-ci-index.cjs");
const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");
const { hasReportedModelUsage } = require("./resource-policy.cjs");
const { matchesPublishedPullAuthor, normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");

const hold = () => ({ ok: false, reason: "Exact current v3 independent review is unavailable" });
const receiptKeys = [
  "version",
  "lifecycleId",
  "grantId",
  "pullRequest",
  "head",
  "base",
  "criteriaHash",
  "ciRunId",
  "ciRunAttempt",
  "ciTerminalDigest",
  "runId",
  "runAttempt",
  "jobId",
  "observerJobId",
  "outcome",
  "reviewDigest",
  "resultDigest",
];

function matchesPull(pr, { number, head, base }, { repositoryId }, branch) {
  return (
    pr?.number === number &&
    pr.state === "open" &&
    pr.draft === false &&
    pr.head?.ref === branch &&
    pr.head.sha === head &&
    pr.base?.ref === "main" &&
    pr.base.sha === base &&
    [pr.head.repo, pr.base.repo].every(
      (repo) =>
        repo?.full_name === REPOSITORY && positive(repo.id) && String(repo.id) === repositoryId
    )
  );
}

function validReviewReceipt(receipt, mutationId, lifecycle, context, grant) {
  const { normalReview: review, completion, lifecycle: released } = receipt || {};
  const grantId = lifecycle.normalReviewGrantId;
  return (
    receipt?.mutationId === mutationId &&
    receipt.operation === "update" &&
    released?.id === lifecycle.id &&
    released.head === lifecycle.head &&
    released.criteriaHash === lifecycle.criteriaHash &&
    released.normalReviewGrantId === grantId &&
    released.runnerBudget?.grants?.[grantId]?.terminalDigest === grant.terminalDigest &&
    c.exact(review, receiptKeys) &&
    review.version === 1 &&
    review.grantId === grantId &&
    review.lifecycleId === lifecycle.id &&
    review.pullRequest === context.number &&
    review.head === context.head &&
    review.base === context.base &&
    review.criteriaHash === lifecycle.criteriaHash &&
    review.outcome === "passed" &&
    review.runId === grant.run.runId &&
    review.runAttempt === grant.run.runAttempt &&
    [review.ciRunId, review.jobId, review.observerJobId].every(numericId) &&
    positive(review.ciRunAttempt) &&
    review.jobId !== review.observerJobId &&
    c.json(grant.terminalModelJobIds) === c.json([review.jobId]) &&
    [review.reviewDigest, review.resultDigest, review.ciTerminalDigest].every((value) =>
      c.stringMatch(c.DIGEST, value)
    ) &&
    validCompletion(completion, { grantId, runId: review.runId, runAttempt: review.runAttempt }) &&
    completion.outcome === "passed" &&
    completion.effectDigest === c.hash(review)
  );
}

async function verifyNormalPRReview({
  api,
  store,
  context,
  acceptedIssue = require("./feature-origin.cjs").acceptedTicketIssue,
  readCI = require("./ci-admission.cjs").currentPullCI,
  currentCICheck = require("./ci-admission.cjs").currentReviewCICheck,
}) {
  const { number, head, base } = context;
  if (
    !positive(number) ||
    !c.stringMatch(c.SHA, head) ||
    !c.stringMatch(c.SHA, base) ||
    head === base
  )
    return hold();
  try {
    const readPull = () => api.request("GET", `${ROOT}/pulls/${number}`);
    const [pr, snapshot] = await Promise.all([readPull(), store.read()]);
    if (require("./protected-job-claim.cjs").owner(pr?.user)) {
      const decision = await require("./owner-pr-protection.cjs")
        .verifyOwnerReview({ api, store, snapshot, context });
      if (decision) return decision;
    }
    const branch = pr?.head?.ref;
    const key = routeKey({ event: "pull_request", head, headBranch: branch });
    const route = snapshot.state.nativeCI?.[key];
    if (
      snapshot.legacy ||
      snapshot.state.stopped ||
      route?.target?.workflowBlob !== CI_WORKFLOW_BLOB ||
      route.attempts?.[1]?.pullRequest !== number ||
      (route.publicationPull !== undefined && route.publicationPull !== number) ||
      !matchesPull(pr, context, route.target, branch)
    )
      return hold();

    const { lifecycle } = await store.load(route.lifecycleId, snapshot);
    const grants = lifecycle.runnerBudget?.grants;
    const grantId = lifecycle.normalReviewGrantId;
    const grant = grants?.[grantId];
    if (
      !matchesPublishedPullAuthor(pr, route, lifecycle) ||
      lifecycle.kind !== "ticket" ||
      lifecycle.legacy !== null ||
      lifecycle.dependencyOrigin ||
      !positive(lifecycle.issue) ||
      lifecycle.sourceKey !== `issue:${lifecycle.issue}` ||
      branch !== `agent/factory-${lifecycle.issue}` ||
      lifecycle.head !== head ||
      lifecycle.phase !== "merge" ||
      !["queued", "running"].includes(lifecycle.status) ||
      !normalReviewPublicationMatches(lifecycle, route) ||
      grant?.phase !== "review" ||
      grant.status !== "settled" ||
      !hasReportedModelUsage(grant) ||
      grant.run?.workflowPath !== STAGE_WORKFLOW ||
      grant.run.workflowSha !== base ||
      grant.run.head !== head ||
      grant.run.requestKey !== grantId ||
      grant.run.runAttempt !== 1 ||
      Object.values(grants).some(({ status }) => status === "overrun")
    )
      return hold();

    const mutationId = "stage-release:" + c.hash(grantId);
    const pointer = snapshot.state.mutations[mutationId];
    if (
      pointer?.lifecycleId !== lifecycle.id ||
      pointer.operation !== "update" ||
      pointer.path !== `mutations/${c.hash(mutationId)}.json` ||
      !c.stringMatch(c.DIGEST, pointer.digest)
    )
      return hold();
    const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
    if (!validReviewReceipt(receipt, mutationId, lifecycle, context, grant)) return hold();

    const issueIsCurrent = async () => {
      const issue = await api.request("GET", `${ROOT}/issues/${lifecycle.issue}`);
      return issue?.state === "open" && (await acceptedIssue({ api, store, lifecycle, issue }));
    };
    if (!(await issueIsCurrent())) return hold();
    const ci = await readCI({
      store,
      api,
      lifecycleId: lifecycle.id,
      head,
      branch,
      pullRequest: number,
    });
    const recheckCI = currentCICheck(ci, store, snapshot, lifecycle.id);
    const review = receipt.normalReview;
    if (
      !recheckCI ||
      !ci.ok ||
      ci.head !== head ||
      ci.runId !== review.ciRunId ||
      ci.runAttempt !== review.ciRunAttempt ||
      ci.terminalDigest !== review.ciTerminalDigest
    )
      return hold();
    const scopeCurrent = async () => {
      const [main, latestPR, currentIssue] = await Promise.all([
        api.request("GET", `${ROOT}/branches/main`),
        readPull(),
        issueIsCurrent(),
      ]);
      const fresh = await store.read();
      return (
        main?.name === "main" &&
        main.protected === true &&
        main.commit?.sha === base &&
        currentIssue &&
        matchesPull(latestPR, context, route.target, branch) &&
        latestPR.user?.id === pr.user?.id &&
        matchesPublishedPullAuthor(latestPR, route, lifecycle) &&
        fresh.ref === snapshot.ref &&
        !fresh.legacy &&
        !fresh.state.stopped
      );
    };
    if (!(await scopeCurrent())) return hold();
    await recheckCI();
    if (!(await scopeCurrent())) return hold();
    return { ok: true, reason: "Exact current v3 independent review verified" };
  } catch {
    return hold();
  }
}

module.exports = { verifyNormalPRReview, validReviewReceipt };
