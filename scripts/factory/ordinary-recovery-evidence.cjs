const c = require("./lifecycle-contract.cjs");
const ix = require("./native-ci-index.cjs");
const initial = require("./initial-review-check.cjs");
const { isFactoryPullForIssue } = require("./factory-pr-identity.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { ROOT } = require("./github.cjs");
const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");

const ours = repo => publicRepository(repo, "1453935262");
const factory = user => user?.id === FACTORY_APP_ID && user.type === "Bot" && user.login === FACTORY_APP;

function originalPull(pr, plan, main) {
  return pr?.number === plan.pr && pr.state === "open" && typeof pr.draft === "boolean" &&
    pr.changed_files === 2 && isFactoryPullForIssue(pr, plan.issue) &&
    pr.base?.ref === "main" && (pr.base.sha === plan.base || pr.base.sha === main) && ours(pr.base.repo) &&
    pr.head.sha === plan.head && ours(pr.head.repo);
}

function samePull(pr, plan, main) {
  return originalPull(pr, plan, main) && !pr.draft;
}

function singleJob(plan, evidence, gate) {
  const { run, roster } = evidence;
  const job = roster?.jobs?.[0];
  if (run?.id !== Number(gate ? plan.gate : plan.verify) || run.run_attempt !== 1 ||
      run.head_sha !== plan.head || run.head_branch !== "agent/factory-" + plan.issue ||
      run.event !== "pull_request" || run.path !== (gate ? initial.WORKFLOW : ix.CI_WORKFLOW) ||
      !factory(run.actor) || !factory(run.triggering_actor) ||
      !ours(run.repository) || !ours(run.head_repository) ||
      roster?.total_count !== 1 || !Array.isArray(roster.jobs) || roster.jobs.length !== 1 ||
      job?.id !== Number(gate ? plan.gateJob : plan.verifyJob) ||
      job.name !== (gate ? "Factory review gate" : "verify") || job.run_id !== run.id ||
      job.run_attempt !== 1 || job.head_sha !== plan.head || job.status !== run.status ||
      job.conclusion !== run.conclusion || !Array.isArray(job.steps)) return null;
  return job;
}

// A cancelled job is never a reason to run a repair. It can only prove that
// the unused gate for a separately verified CI failure has stopped.
function classify(plan, verify, review) {
  const app = singleJob(plan, verify, false);
  const gate = singleJob(plan, review, true);
  if (!app || !gate || app.status !== "completed" || !ix.positive(app.runner_id)) return null;
  const failsAt = (job, name) => {
    const failed = job.steps.filter(step => step.conclusion === "failure");
    return job.conclusion === "failure" && failed.length === 1 && failed[0].name === name;
  };
  if (plan.before === plan.after) {
    return app.conclusion === "success" && gate.status === "completed" && ix.positive(gate.runner_id) &&
      failsAt(gate, "Verify exact-head review with current trusted main") ? "gate" : null;
  }
  if (!failsAt(app, plan.issue === 473 ? "Run yarn types && yarn lint && yarn test:unit:ci" :
        "Smoke-test actual discovery image and browser login without AI") ||
      ![null, 0].includes(gate.runner_id) || ![null, ""].includes(gate.runner_name) ||
      ![null, 0].includes(gate.runner_group_id) || ![null, ""].includes(gate.runner_group_name) ||
      gate.steps.length !== 0) return null;
  if (gate.status === "waiting" && gate.conclusion === null) return "retire";
  return gate.status === "completed" && gate.conclusion === "cancelled" ? "retired" : null;
}

const read = (api, path) => api.request("GET", ROOT + path);
async function runEvidence(api, id) {
  const [run, roster] = await Promise.all([
    read(api, "/actions/runs/" + id),
    read(api, "/actions/runs/" + id + "/attempts/1/jobs?per_page=100"),
  ]);
  return { run, roster };
}

async function evidence(api, plan) {
  const [verify, review] = await Promise.all([runEvidence(api, plan.verify), runEvidence(api, plan.gate)]);
  if (review.run?.status === "completed" && review.run.conclusion === "cancelled" &&
      review.roster?.jobs?.[0]?.status === "waiting") {
    const scope = { pullRequest: plan.pr, branch: "agent/factory-" + plan.issue, head: plan.head,
      base: plan.base, repositoryId: "1453935262", publisherId: String(FACTORY_APP_ID) };
    const identity = { runId: plan.gate, runAttempt: 1, checkSuiteId: String(review.run.check_suite_id),
      workflowId: String(review.run.workflow_id) };
    const receipt = await require("./review-check-refresh.cjs")
      .cancelledGateReceipt(api, scope, identity, review.roster);
    if (!receipt) return null;
    review.roster = receipt.roster;
  }
  const kind = classify(plan, verify, review);
  if (kind === "gate") {
    // A reopen or label event can replace the gate without changing the old
    // run or the PR head. Bind the latest check to the original failed job.
    const job = review.roster.jobs[0];
    if (!ix.positive(review.run.check_suite_id) ||
        job.check_run_url !== "https://api.github.com" + ROOT + "/check-runs/" + plan.gateJob ||
        !await require("./review-check-refresh.cjs").latestNegativeGate(api, plan.head, {
          checkId: plan.gateJob, jobId: plan.gateJob, runId: plan.gate,
          checkSuiteId: String(review.run.check_suite_id), outcome: "failure",
        })) return null;
  }
  return kind;
}

// An unused gate that is still waiting may be retired, but cannot yet
// authorize either reservation or publication of a replacement commit.
async function publicationEvidence(api, plan) {
  const required = plan.before === plan.after ? "gate" : "retired";
  return await evidence(api, plan) === required;
}

const { lookup, repairTest } = require("./ordinary-recovery-cases.cjs");
const ref = p => "refs/heads/agent/factory-" + p.issue;
const desired = p => [
  { path: p.file, type: "blob", mode: "100644", sha: p.blob },
  { path: p.test, type: "blob", mode: "100644", sha: p.after },
];

async function originalRef(api, plan) {
  try {
    return await read(api, "/git/ref/heads/agent/factory-" + plan.issue);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

async function publicationState(api, plan, main) {
  // Closing a PR can delete its ref immediately. A missing ref alone is
  // never proof that the update was withdrawn or safe to send again.
  const pull = await read(api, "/pulls/" + plan.pr);
  if (pull?.number === plan.pr && pull.state === "closed" && pull.merged === false &&
      isFactoryPullForIssue(pull, plan.issue) && pull.head.sha === plan.head && ours(pull.head.repo) &&
      pull.base?.ref === "main" && ours(pull.base.repo)) return "withdrawn";
  if (!originalPull(pull, plan, main)) return "changed";
  const [branch, head] = await Promise.all([
    read(api, "/branches/main"),
    originalRef(api, plan),
  ]);
  if (branch?.name !== "main" || branch.protected !== true || branch.commit?.sha !== main ||
      head?.ref !== ref(plan) || head.object?.type !== "commit" || head.object.sha !== plan.head)
    return "changed";
  // A draft cannot be sent. It can yield only after ruling out late delivery.
  return pull.draft ? "withdrawn" : "original";
}

async function current(api, plan, main) {
  return await publicationState(api, plan, main) === "original";
}

// Compare the whole tracked tree, including file modes, without fetching or
// executing the PR. Only the two pinned regular files may differ from main.
async function treeAt(api, sha) {
  if (!c.stringMatch(c.SHA, sha)) return null;
  const value = await read(api, "/git/trees/" + sha + "?recursive=1");
  if (value?.sha !== sha || value.truncated !== false || !Array.isArray(value.tree) ||
      value.tree.length > 20000 || new Set(value.tree.map(x => x.path)).size !== value.tree.length) return null;
  return value.tree.filter(x => x.type !== "tree").map(({ path, type, mode, sha }) => ({ path, type, mode, sha }));
}

const treeDigest = rows => c.hash([...rows].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
async function source(api, plan, main) {
  if (!plan || plan !== lookup(plan.issue) || !c.stringMatch(c.SHA, main) ||
      main === plan.base || !await current(api, plan, main)) return null;
  const [commit, files] = await Promise.all([
    read(api, "/git/commits/" + main), read(api, "/pulls/" + plan.pr + "/files?per_page=3"),
  ]);
  if (commit?.sha !== main || !Array.isArray(files) || files.length !== 2 ||
      !files.some(x => x.filename === plan.file && x.status === "modified" && x.sha === plan.blob) ||
      !files.some(x => x.filename === plan.test && x.status === "added" && x.sha === plan.before)) return null;
  const tree = commit.tree?.sha;
  const entries = await treeAt(api, tree);
  if (!entries || entries.some(row => row.path === plan.test) ||
      !entries.some(row => row.path === plan.file && row.mode === "100644" &&
        row.type === "blob" && row.sha === plan.original)) return null;
  return { tree, digest: treeDigest([...entries.filter(row => row.path !== plan.file), ...desired(plan)]) };
}

async function provenHead(api, plan, main, head, origin) {
  if (!c.stringMatch(c.SHA, head) || head === main || head === plan.head) return false;
  const commit = await read(api, "/git/commits/" + head);
  if (commit?.sha !== head || commit.parents?.length !== 2 ||
      commit.parents[0].sha !== main || commit.parents[1].sha !== plan.head) return false;
  const entries = await treeAt(api, commit.tree?.sha);
  return Boolean(entries && treeDigest(entries) === origin.digest);
}

// Creating unreachable Git objects cannot start a workflow. Only the worker
// holding the durable, exact-head CI pair can subsequently update the ref.
async function prepare(api, plan, main, origin, authorize) {
  if (plan !== lookup(plan.issue) || !origin) return null;
  const post = (path, body) => {
    authorize?.();
    return api.request("POST", ROOT + "/git/" + path, body, { retryQuota: false });
  };
  if (plan.before !== plan.after) {
    const blob = await read(api, "/git/blobs/" + plan.before);
    if (blob?.sha !== plan.before || blob.encoding !== "base64" ||
        typeof blob.content !== "string" || blob.content.length > 50000) return null;
    const updated = repairTest(plan, Buffer.from(blob.content, "base64").toString("utf8"));
    const saved = await post("blobs", { content: Buffer.from(updated).toString("base64"), encoding: "base64" });
    if (saved?.sha !== plan.after) return null;
  }
  const tree = await post("trees", { base_tree: origin.tree, tree: desired(plan) });
  if (!c.stringMatch(c.SHA, tree?.sha)) return null;
  const commit = await post("commits", {
    tree: tree.sha, parents: [main, plan.head],
    message: "Refresh original repair for #" + plan.issue + " and require fresh verification",
  });
  return await provenHead(api, plan, main, commit?.sha, origin) ? commit.sha : null;
}

module.exports = { classify, samePull, evidence, publicationEvidence, publicationState, current, source, prepare, provenHead };
