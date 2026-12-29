const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { routeKey, numericId, positive } = require("./native-ci-index.cjs");
const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");
const { hasReportedModelUsage } = require("./resource-policy.cjs");
const { admittedTicket, isFactoryPullForIssue, matchesPublishedPullAuthor, normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");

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

// A scheduler reservation commits four funding files on the same ref as
// the review ledger. A ref race must discard all reads. Only replay from a
// single, signed accounting change with an identical validated state.
async function fundingOnly(api, before, after) {
  if (
    before.ref === after.ref || !c.stringMatch(c.SHA, after.ref) ||
    after.legacy || after.state.stopped || c.json(before.state) !== c.json(after.state)
  ) return false;
  const change = await api.request("GET", `${ROOT}/commits/${after.ref}`);
  const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
  if (
    change?.sha !== after.ref || change.parents?.length !== 1 ||
    change.parents[0].sha !== before.ref || change.author?.type !== "Bot" ||
    change.author.id !== FACTORY_APP_ID || change.author.login !== FACTORY_APP ||
    change.commit?.verification?.verified !== true ||
    change.commit.verification.reason !== "valid" ||
    !Array.isArray(change.files) || change.files.length !== 4 ||
    change.files.some(f => f.previous_filename !== undefined ||
      !["added", "modified"].includes(f.status))
  ) return false;
  const stamp = change.files.find(f => f.status === "added" &&
    /^supervision-funding\/\d{4}-\d{2}-\d{2}\/\d{13}\.json$/.test(f.filename));
  if (!stamp) return false;
  const day = stamp.filename.split("/")[1];
  const required = new Set([stamp.filename, "supervision-funding/pending-weeks.json",
    "supervision-funding/" + day + "/meter.json", "supervision-funding/" + day + "/pending.json"]);
  return change.files.every(f => required.delete(f.filename));
}

async function verifyNormalPRReview(input) {
  return verifyOnce(input);
}

async function verifyOnce({
  api,
  store,
  context,
  acceptedIssue = require("./feature-origin.cjs").acceptedTicketIssue,
  readCI = require("./ci-admission.cjs").currentPullCI,
  currentCICheck = require("./ci-admission.cjs").currentReviewCICheck,
}, replay = null) {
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
    if (replay && (snapshot.ref !== replay.ref || !isFactoryPullForIssue(pr, replay.issue)))
      return hold();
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
      route?.attempts?.[1]?.pullRequest !== number ||
      (route.publicationPull !== undefined && route.publicationPull !== number) ||
      !matchesPull(pr, context, route.target, branch)
    )
      return hold();

    const { lifecycle } = await store.load(route.lifecycleId, snapshot);
    const grants = lifecycle.runnerBudget?.grants;
    const grantId = lifecycle.normalReviewGrantId;
    const grant = grants?.[grantId];
    if (
      !matchesPublishedPullAuthor(pr, route, lifecycle, snapshot.state) ||
      lifecycle.kind !== "ticket" ||
      lifecycle.legacy !== null ||
      lifecycle.dependencyOrigin ||
      !positive(lifecycle.issue) ||
      lifecycle.sourceKey !== `issue:${lifecycle.issue}` ||
      branch !== `agent/factory-${lifecycle.issue}` ||
      lifecycle.head !== head ||
      lifecycle.phase !== "merge" ||
      !["queued", "running"].includes(lifecycle.status) ||
      !normalReviewPublicationMatches(lifecycle, route, snapshot.state) ||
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
    const retryFundingRace = async (after) => {
      if (replay || !admittedTicket(lifecycle, snapshot.state) ||
          !isFactoryPullForIssue(pr, lifecycle.issue)) return hold();
      const current = after ?? await store.read();
      if (!await fundingOnly(api, snapshot, current)) return hold();
      return verifyOnce({ api, store, context, acceptedIssue, readCI, currentCICheck },
        { ref: current.ref, issue: lifecycle.issue });
    };
    const ci = await readCI({
      store,
      api,
      lifecycleId: lifecycle.id,
      head,
      branch,
      pullRequest: number,
    });
    const recheckCI = currentCICheck(ci, store, snapshot, lifecycle.id);
    if (ci.reason === "HOLD_CI_LEDGER_CHANGED" || (ci.ok && !recheckCI))
      return await retryFundingRace();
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
    let changed;
    const scopeCurrent = async () => {
      const [main, latestPR, currentIssue] = await Promise.all([
        api.request("GET", `${ROOT}/branches/main`),
        readPull(),
        issueIsCurrent(),
      ]);
      const fresh = await store.read();
      const current =
        main?.name === "main" &&
        main.protected === true &&
        main.commit?.sha === base &&
        currentIssue &&
        matchesPull(latestPR, context, route.target, branch) &&
        latestPR.user?.id === pr.user?.id &&
        matchesPublishedPullAuthor(latestPR, route, lifecycle, fresh.state) &&
        !fresh.legacy &&
        !fresh.state.stopped;
      if (current && fresh.ref !== snapshot.ref) changed = fresh;
      return current && fresh.ref === snapshot.ref;
    };
    if (!(await scopeCurrent())) return changed ? await retryFundingRace(changed) : hold();
    await recheckCI();
    if (!(await scopeCurrent())) return changed ? await retryFundingRace(changed) : hold();
    return { ok: true, reason: "Exact current v3 independent review verified" };
  } catch {
    return hold();
  }
}

module.exports = { verifyNormalPRReview, validReviewReceipt };
