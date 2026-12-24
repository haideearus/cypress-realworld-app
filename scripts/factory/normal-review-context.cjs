const { execFileSync } = require("node:child_process");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { validPath } = require("./artifacts.cjs");
const ci = require("./native-ci-index.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { matchesPublishedPullAuthor, normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");

const hold = () => ({ ok: false, reason: "HOLD_NORMAL_REVIEW_EVIDENCE" });
const isNormalReview = (lifecycle) =>
  lifecycle?.phase === "review" &&
  lifecycle.kind === "ticket" &&
  !lifecycle.dependencyOrigin &&
  ci.positive(lifecycle.issue) &&
  lifecycle.sourceKey === "issue:" + lifecycle.issue;

function normalReviewRoute(state, lifecycle) {
  if (!isNormalReview(lifecycle)) return null;
  const key = ci.routeKey({
    event: "pull_request",
    head: lifecycle.head,
    headBranch: `agent/factory-${lifecycle.issue}`,
  });
  const route = state.nativeCI?.[key];
  return normalReviewPublicationMatches(lifecycle, route, state) ? route : null;
}

function settledNormalReviewCI(state, lifecycle, result) {
  const route = normalReviewRoute(state, lifecycle);
  const attempt = route?.attempts[result.ciRunAttempt];
  if (attempt?.runId !== result.ciRunId || attempt?.pullRequest !== result.pullRequest) return false;
  const grantId = ci.runnerGrantId(ci.routeKey(route.target), result.ciRunAttempt);
  const grant = lifecycle.runnerBudget?.grants[grantId];
  return grant?.phase === "ci" && grant.status === "settled" &&
    grant.run?.runId === result.ciRunId && grant.run.runAttempt === result.ciRunAttempt &&
    grant.terminalDigest === result.ciTerminalDigest;
}

async function normalReviewEvidence({ api, store, lifecycle, env }) {
  if (!isNormalReview(lifecycle)) return hold();
  try {
    const snapshot = await store.read();
    if (
      snapshot.legacy ||
      snapshot.state.stopped ||
      snapshot.state.lifecycleIndex[lifecycle.id]?.digest !== c.hash(lifecycle)
    )
      return hold();
    const branch = "agent/factory-" + lifecycle.issue;
    const route = normalReviewRoute(snapshot.state, lifecycle);
    const pullRequest = route?.attempts[1]?.pullRequest;
    if (
      !normalReviewPublicationMatches(lifecycle, route, snapshot.state) ||
      !ci.positive(pullRequest) ||
      (route.publicationPull !== undefined && route.publicationPull !== pullRequest)
    )
      return hold();
    const { repositoryId } = route.target;
    const currentSource = async () => {
      const [pr, main, issue] = await Promise.all([
        api.request("GET", ROOT + "/pulls/" + pullRequest),
        api.request("GET", ROOT + "/branches/main"),
        api.request("GET", ROOT + "/issues/" + lifecycle.issue),
      ]);
      const base = pr?.base?.sha;
      if (
        pr?.number !== pullRequest ||
        pr.state !== "open" ||
        pr.draft !== false ||
        !matchesPublishedPullAuthor(pr, route, lifecycle, snapshot.state) ||
        !publicRepository(pr.head?.repo, repositoryId) ||
        !publicRepository(pr.base?.repo, repositoryId) ||
        pr.head?.ref !== branch ||
        pr.head.sha !== lifecycle.head ||
        pr.base?.ref !== "main" ||
        !c.stringMatch(c.SHA, base) ||
        main?.name !== "main" ||
        main.protected !== true ||
        main.commit?.sha !== base ||
        issue?.number !== lifecycle.issue ||
        issue.state !== "open" ||
        (env && env.GITHUB_WORKFLOW_SHA !== base) ||
        !(await require("./feature-origin.cjs").acceptedTicketIssue({
          api,
          store,
          lifecycle,
          issue,
        }))
      )
        return null;
      return { base, authorId: pr.user.id };
    };
    const source = await currentSource();
    if (!source) return hold();
    const sourceStillCurrent = async () => c.json(await currentSource()) === c.json(source);
    const { currentPullCI, currentReviewCICheck } = require("./ci-admission.cjs");
    const evidence = await currentPullCI({
      store,
      api,
      lifecycleId: lifecycle.id,
      head: lifecycle.head,
      branch,
      pullRequest,
    });
    if (
      !evidence.ok ||
      !ci.numericId(evidence.runId) ||
      !ci.positive(evidence.runAttempt) ||
      !c.stringMatch(c.DIGEST, evidence.terminalDigest) ||
      !(await sourceStillCurrent()) ||
      (await store.read()).ref !== snapshot.ref
    )
      return hold();
    const beforeRef = currentReviewCICheck(evidence, store, snapshot, lifecycle.id);
    if (!beforeRef) return hold();
    await beforeRef();
    if (!(await sourceStillCurrent()) || (await store.read()).ref !== snapshot.ref)
      return hold();
    const { runId, runAttempt, terminalDigest } = evidence;
    return { ok: true, base: source.base, pullRequest, runId, runAttempt, terminalDigest };
  } catch {
    return hold();
  }
}

async function prepareNormalReviewInput({ api, lifecycle, env, ci: decision }) {
  const { base } = decision;
  const { head } = lifecycle;
  if (typeof env.GITHUB_WORKSPACE !== "string" || !env.GITHUB_WORKSPACE)
    throw Error("Review checkout is unavailable");
  const git = (...args) =>
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: env.GITHUB_WORKSPACE,
      encoding: "utf8",
      maxBuffer: 2000,
    });
  if (git("rev-parse", "HEAD").trim() !== base)
    throw Error("Review checkout is not on protected main");
  git("diff", "--quiet", "--no-ext-diff", "--no-textconv", "HEAD", "--");
  const diff = await api.request("GET", ROOT + "/compare/" + base + "..." + head);
  const issue = await api.request("GET", ROOT + "/issues/" + lifecycle.issue);
  if (
    issue?.number !== lifecycle.issue ||
    typeof issue.title !== "string" ||
    (issue.body !== null && typeof issue.body !== "string") ||
    require("./controller.cjs").criteriaHash(issue) !== lifecycle.criteriaHash
  )
    throw Error("Review acceptance criteria changed");
  if (
    diff?.behind_by !== 0 ||
    diff.merge_base_commit?.sha !== base ||
    !Array.isArray(diff.files) ||
    diff.files.length < 1 ||
    diff.files.length > 50 ||
    new Set(diff.files.map((file) => file?.filename)).size !== diff.files.length
  )
    throw Error("Complete bounded review diff is unavailable");
  const files = diff.files.map(({ filename, previous_filename, patch, additions, deletions }) => {
    if (
      !validPath(filename) ||
      (previous_filename !== undefined && !validPath(previous_filename)) ||
      typeof patch !== "string" ||
      !patch.startsWith("@@ ") ||
      patch.split("\n").filter((line) => line.startsWith("+")).length !== additions ||
      patch.split("\n").filter((line) => line.startsWith("-")).length !== deletions
    )
      throw Error("Review diff exceeds the product scope or is incomplete");
    return {
      path: filename,
      ...(previous_filename ? { previousPath: previous_filename } : {}),
      patch,
    };
  });
  return { title: issue.title, criteria: issue.body, files };
}

module.exports = {
  isNormalReview,
  normalReviewEvidence,
  normalReviewPublicationMatches,
  normalReviewRoute,
  settledNormalReviewCI,
  prepareNormalReviewInput,
};
