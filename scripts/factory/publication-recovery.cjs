// A failed, already published grant has a real PR, a closed CI allocation
// and an unused review gate. Reconcile the exact records before another
// attempt. A re-run, a replacement PR or a different actor invalidates it.
const { ROOT } = require("./github.cjs");
const { FACTORY_APP_ID } = require("./discovery-contract.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { isFactoryPullForIssue } = require("./factory-pr-identity.cjs");
const profiles = require("./qualification-exercise.cjs");
function forExercise(q) {
const correction = q === profiles.bounds;
const original = correction ? require("./bounds-recovery.cjs").base : q.thirdHead;
const c = require("./lifecycle-contract.cjs");
const branch = "agent/factory-" + q.issue;
const repository = repo => publicRepository(repo, "1453935262");
const terminal = (row, conclusion) =>
  row?.status === "completed" && row.conclusion === conclusion &&
  row.head_sha === q.failedHead && row.run_attempt === 1;
function check(run, job, id, workflow, file, jobId, name, conclusion) {
  return terminal(run, conclusion) && terminal(job, conclusion) &&
    run.id === id && run.workflow_id === workflow && run.path === ".github/workflows/" + file &&
    repository(run.repository) && repository(run.head_repository) &&
    run.actor?.id === FACTORY_APP_ID && run.triggering_actor?.id === FACTORY_APP_ID &&
    run.event === "pull_request" && run.head_branch === branch &&
    job.run_id === id && job.id === jobId && job.name === name;
}

function originalPull(pr) {
  return pr?.number === q.failedPull && pr.draft === false && pr.state === "open" &&
    pr.base?.ref === "main" && c.stringMatch(c.SHA, pr.base.sha) && pr.head?.sha === q.failedHead &&
    repository(pr.base.repo) && repository(pr.head.repo) && isFactoryPullForIssue(pr, q.issue);
}

// GitHub can retain the comparison SHA from the last push to the PR even
// after main advances. Only the live ref can authorize the tested tree.
// If the comparison is stale, authenticate the complete squash chain from
// the failed submission through #426, #427, ticket order and the one permit.
async function verifiedBase(get, recorded, base) {
  if (correction || recorded !== base) {
    const row = await get("/compare/" + original + "..." + base + "?per_page=4");
    if (row?.status !== "ahead" || row.behind_by !== 0 ||
        row.base_commit?.sha !== original || row.merge_base_commit?.sha !== original ||
        !Array.isArray(row.commits) || row.commits.length < 2 || row.commits.length > 4 ||
        row.total_commits !== row.commits.length || row.ahead_by !== row.commits.length ||
        // Correction runs on exactly two protected squash commits, the
        // measured setup and its separately verified registry append.
        (correction ? row.commits.length !== 2 :
          row.commits[0]?.sha !== "822f68210f3e99df5395f8f4886d4ae1f9698ab6" ||
          row.commits[1]?.sha !== "2c8ceebf864025c3b499c19006d3b91483a49f0b")) return false;
    const history = new Set([original]);
    let parent = original;
    for (const commit of row.commits) {
      if (!c.stringMatch(c.SHA, commit?.sha) || history.has(commit.sha) || commit.sha === q.failedHead ||
          !Array.isArray(commit.parents) || commit.parents.length !== 1 ||
          commit.parents[0]?.sha !== parent) return false;
      history.add(commit.sha);
      parent = commit.sha;
    }
    if (parent !== base || !history.has(recorded)) return false;
  }
  const main = await get("/git/ref/heads/main");
  return main?.ref === "refs/heads/main" && main.object?.type === "commit" && main.object.sha === base;
}

// Check both the numbered PR and the live ref immediately before writing.
// List responses omit "merged", so also read the full pull separately.
async function unchangedBranch(api, base) {
  const get = path => api.request("GET", ROOT + path);
  const [ref, pr, open] = await Promise.all([
    get("/git/ref/heads/" + branch), get("/pulls/" + q.failedPull),
    get("/pulls?state=open&head=" + encodeURIComponent("haideearus:" + branch) + "&base=main&per_page=2"),
  ]);
  return ref?.ref === "refs/heads/" + branch && ref.object?.sha === q.failedHead &&
    ref.object.type === "commit" && originalPull(pr) && pr.merged === false &&
    Array.isArray(open) && open.length === 1 && originalPull(open[0]) &&
    open[0].base.sha === pr.base.sha && verifiedBase(get, pr.base.sha, base);
}

async function verifyFailedPublication(api, state, base) {
  if (!q.priorPublication(state) || !c.stringMatch(c.SHA, base) ||
      [q.failedHead, q.thirdHead, q.secondHead, q.priorHead].includes(base)) return false;
  const get = path => api.request("GET", ROOT + "/actions/" + path);
  const [ciId, gateId, failedId, unusedId] = correction
    ? [52696678896, 52696678937, 163086050870, 163086049636]
    : [52020444139, 52020444179, 160843321759, 160843321936];
  const [unchanged, ci, gate, failed, cancelled] = await Promise.all([
    unchangedBranch(api, base),
    get("runs/" + ciId), get("runs/" + gateId),
    get("jobs/" + failedId), get("jobs/" + unusedId),
  ]);
  if (!unchanged || !check(ci, failed, ciId, 414781558, "factory-ci.yml", failedId,
    "verify", "failure") || !check(gate, cancelled, gateId, 417149120, "factory-review-status.yml",
    unusedId, "Factory review gate", "cancelled") || cancelled.runner_id !== 0 ||
    !Array.isArray(failed.steps) || !(failed.runner_id > 0)) return false;
  const failures = failed.steps.filter(step => step.conclusion === "failure");
  return failures.length === 1 && failures[0].name === (correction
    ? "Smoke-test actual discovery image and browser login without AI"
    : "Run yarn types && yarn lint && yarn test:unit:ci");
}

// The merge patch has a new CI route and is always rebuilt from this grant's
// authenticated main. Do not extend two-parent admission to normal tickets.
function matchesParents({ state, lifecycle, route, pr, base, parents }) {
  if (!Array.isArray(parents) || parents[0]?.sha !== base) return false;
  if (lifecycle.id !== q.lifecycleId || !Object.hasOwn(state.mutations ?? {}, q.publicationRebaseId))
    return parents.length === 1;
  return q.publicationRecovery(state, lifecycle) && parents.length === 2 &&
    parents[1]?.sha === q.failedHead && pr?.number === q.failedPull && pr.base?.sha === base &&
    isFactoryPullForIssue(pr, q.issue) && route?.target?.pullRequest === q.failedPull &&
    route.target.workflowBlob === (correction ? require("./native-ci-index.cjs").BOUNDS_CI_BLOB
      : require("./native-ci-index.cjs").PUBLICATION_CI_WORKFLOW_BLOB) &&
    require("./factory-pr-identity.cjs").normalReviewPublicationMatches(lifecycle, route, state);
}

return { verifyFailedPublication, matchesParents };
}

const legacy = forExercise(profiles);
const corrected = forExercise(profiles.bounds);
module.exports = {
  verifyFailedPublication(api, state, base, q = profiles) {
    if (q !== profiles.bounds && q !== profiles) return false;
    return (q === profiles.bounds ? corrected : legacy).verifyFailedPublication(api, state, base);
  },
  matchesParents(args) {
    return (args.lifecycle.id === profiles.bounds.lifecycleId ? corrected : legacy).matchesParents(args);
  },
};
