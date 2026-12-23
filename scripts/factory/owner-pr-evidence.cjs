const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const { substantive } = require("./review-quality.cjs");
const {
  BUDGET_RELEASE_CI_WORKFLOW_BLOB,
  CI_WORKFLOW,
  numericId,
  positive,
} = require("./native-ci-index.cjs");
const { BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } = require("./initial-review-check.cjs");
const { measureTerminalJob } = require("./resource-policy.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");

const REPOSITORY_ID = 1453935262;
const OWNER_ID = 101267861;
const GITHUB_ACTIONS_APP_ID = 15368;
const specs = Object.freeze({
  verify: Object.freeze({
    workflow: CI_WORKFLOW,
    workflowId: 414781558,
    workflowBlob: BUDGET_RELEASE_CI_WORKFLOW_BLOB,
    job: "verify",
    name: "verify",
    key: "verify",
    environment: "factory-pr-quota-ci-verify",
    id: 29289083488,
    environmentId: 29289083488,
    ruleId: 74884439,
    runnerMs: 3_720_999,
    requiredSteps: Object.freeze([
      "Verify the live ledger before running candidate code",
      "Require current runner-time admission",
      "Smoke-test actual discovery image and browser login without AI",
      "API and browser regression tests without cloud recording",
    ]),
  }),
  review: Object.freeze({
    workflow: ".github/workflows/factory-review-status.yml",
    workflowId: 417149120,
    workflowBlob: BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB,
    job: "Factory review gate",
    name: "Factory review gate",
    key: "gate",
    environment: "factory-pr-quota-review-status",
    id: 29289116929,
    environmentId: 29289116929,
    ruleId: 74884479,
    runnerMs: 600_999,
    requiredSteps: Object.freeze(["Verify exact-head review with current trusted main"]),
  }),
});

const workflowBlobs = Object.freeze({
  verify: specs.verify.workflowBlob,
  review: specs.review.workflowBlob,
});
const ownerLaneFiles = [
  "ci-admission-cli.cjs",
  "initial-review-check.cjs",
  "normal-review-gate.cjs",
  "owner-pr-protection.cjs",
  "owner-pr-maintenance.cjs",
  "owner-pr-evidence.cjs",
];
const activitySources = new Set([
  "scripts/factory/activity-contract.cjs",
  "scripts/factory/activity.cjs",
  "scripts/factory/activity-observer.cjs",
  "scripts/factory/activity-store.cjs",
]);
const appFile =
  /^(?:src|backend|cypress\/tests)\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:[cm]?js|jsx|tsx?|css|scss|json|md|html|svg)$/u;
const protectedAppPath = /(?:credential|deploy|github|protection|runner|secret|workflow)/i;
const permittedStates = ["waiting", "in_progress", "completed"];
const terminalConclusions = ["success", "failure", "cancelled", "timed_out"];
const runnerlessConclusions = ["failure", "cancelled"];
const reviewActions = ["opened", "synchronize", "reopened", "ready_for_review", "labeled"];
const sha = (value) => c.stringMatch(c.SHA, value);
const same = (left, right) => c.json(left) === c.json(right);
const isOwner = (user) => user?.id === OWNER_ID && user.login === OWNER && user.type === "User";
const isRepository = (repo) =>
  repo?.id === REPOSITORY_ID && repo.full_name === REPOSITORY && repo.private === false;
const validBranch = (branch) =>
  typeof branch === "string" &&
  /^(?:codex|owner)\/[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,193}$/.test(branch) &&
  branch
    .split("/")
    .every((part) => part.length > 0 && !part.endsWith(".") && !part.endsWith(".lock")) &&
  !branch.includes("..");
const get = (api, path) => api.request("GET", ROOT + path);

async function completePage(api, path) {
  const page = await api.readPage(ROOT + path);
  return page?.link === null ? page.value : null;
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    return NaN;
  const parsed = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + ".000Z" : value;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical ? parsed : NaN;
}

function validOwnerTarget(target) {
  return (
    c.exact(target, [
      "pull",
      "branch",
      "base",
      "head",
      "merge",
      "tree",
      "reviewId",
      "reviewerId",
      "reviewDigest",
      "workflowBlobs",
    ]) &&
    positive(target.pull) &&
    validBranch(target.branch) &&
    [target.base, target.head, target.merge, target.tree].every(sha) &&
    new Set([target.base, target.head, target.merge]).size === 3 &&
    positive(target.reviewId) &&
    positive(target.reviewerId) &&
    target.reviewerId !== OWNER_ID &&
    c.stringMatch(c.DIGEST, target.reviewDigest) &&
    same(target.workflowBlobs, workflowBlobs)
  );
}

function pullSubject(pull, main, number) {
  const base = pull?.base?.sha;
  const head = pull?.head?.sha;
  const merge = pull?.merge_commit_sha;
  const branch = pull?.head?.ref;
  if (
    pull?.number !== number ||
    pull.state !== "open" ||
    pull.draft !== false ||
    !isOwner(pull.user) ||
    !isRepository(pull.base?.repo) ||
    !isRepository(pull.head?.repo) ||
    pull.base.ref !== "main" ||
    !validBranch(branch) ||
    main?.name !== "main" ||
    main.protected !== true ||
    main.commit?.sha !== base ||
    ![base, head, merge].every(sha) ||
    new Set([base, head, merge]).size !== 3 ||
    !positive(pull.changed_files) ||
    pull.changed_files >= 100
  )
    return null;
  return { pull: number, branch, base, head, merge, files: pull.changed_files };
}

function permittedFile(file) {
  const path = file?.filename;
  if (
    typeof path !== "string" ||
    !sha(file.sha) ||
    Object.hasOwn(file, "previous_filename") ||
    !["added", "modified"].includes(file.status)
  )
    return false;
  if (appFile.test(path)) return !protectedAppPath.test(path);
  if (/^docs\/factory\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/u.test(path)) return true;
  if (/^scripts\/tests\/factory-[a-z0-9][a-z0-9-]*\.test\.cjs$/u.test(path)) return true;
  return file.status === "modified" && activitySources.has(path);
}

let ownerLaneBlobs;
function installedOwnerLane(entries) {
  if (!Array.isArray(entries)) return false;
  ownerLaneBlobs ??= new Map(
    ownerLaneFiles.map((name) => {
      const bytes = Buffer.from(readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n"));
      const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      return [`scripts/factory/${name}`, sha];
    })
  );
  const paths = new Map(entries.map((entry) => [entry?.path, entry]));
  return (
    paths.size === entries.length &&
    [...ownerLaneBlobs].every(([path, sha]) => {
      const entry = paths.get(path);
      return entry?.type === "file" && entry.sha === sha;
    })
  );
}

function diffMatches(files, comparison, directory, subject, tree) {
  if (
    !Array.isArray(files) ||
    files.length !== subject.files ||
    new Set(files.map((file) => file?.filename)).size !== files.length ||
    !files.every(permittedFile) ||
    comparison?.status !== "ahead" ||
    comparison.merge_base_commit?.sha !== subject.base ||
    !Array.isArray(comparison.files) ||
    comparison.files.length !== files.length ||
    !comparison.files.every(permittedFile) ||
    directory?.sha !== tree ||
    directory.truncated !== false ||
    !Array.isArray(directory.tree)
  )
    return false;
  const entries = new Map(directory.tree.map((entry) => [entry?.path, entry]));
  const compared = new Map(comparison.files.map((file) => [file.filename, file]));
  return (
    entries.size === directory.tree.length &&
    compared.size === files.length &&
    files.every((file) => {
      const entry = entries.get(file.filename);
      const diff = compared.get(file.filename);
      return (
        entry?.type === "blob" &&
        entry.mode === "100644" &&
        entry.sha === file.sha &&
        diff?.status === file.status &&
        diff.sha === file.sha
      );
    })
  );
}

function reviewPayload(row) {
  return {
    id: row?.id,
    commit: row?.commit_id,
    state: row?.state,
    user: row?.user?.id,
    login: row?.user?.login,
    association: row?.author_association,
    submittedAt: row?.submitted_at,
    body: row?.body,
  };
}

async function reviewedSubject(api, subject, tree, reviewId) {
  const path = `/pulls/${subject.pull}/reviews`;
  const [review, reviews] = await Promise.all([
    get(api, `${path}/${reviewId}`),
    completePage(api, `${path}?per_page=100`),
  ]);
  const reviewer = review?.user;
  const reviewedAt = timestamp(review?.submitted_at);
  if (
    review?.id !== reviewId ||
    review.state !== "APPROVED" ||
    review.commit_id !== subject.head ||
    !positive(reviewer?.id) ||
    reviewer.id === OWNER_ID ||
    reviewer.type !== "User" ||
    typeof reviewer.login !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(reviewer.login) ||
    !["MEMBER", "COLLABORATOR"].includes(review.author_association) ||
    !Number.isFinite(reviewedAt) ||
    reviewedAt > Date.now() ||
    typeof review.body !== "string" ||
    review.body.length > 16_384 ||
    !substantive(review.body, "summary") ||
    !Array.isArray(reviews)
  )
    return null;
  const selected = reviews.filter((row) => row?.id === reviewId);
  if (selected.length !== 1 || !same(reviewPayload(review), reviewPayload(selected[0])))
    return null;
  const overridden = reviews.some((row) => {
    if (row?.user?.id !== reviewer.id || row.id === reviewId || row.state === "PENDING")
      return false;
    const otherTime = timestamp(row.submitted_at);
    return (
      !positive(row.id) ||
      !Number.isFinite(otherTime) ||
      otherTime > reviewedAt ||
      (otherTime === reviewedAt && row.id > reviewId)
    );
  });
  if (overridden) return null;
  const access = await get(api, `/collaborators/${reviewer.login}/permission`);
  if (
    !["write", "admin"].includes(access?.permission) ||
    access.user?.id !== reviewer.id ||
    access.user.login !== reviewer.login ||
    access.user.type !== "User"
  )
    return null;
  return {
    reviewerId: reviewer.id,
    reviewDigest: c.hash({ subject, tree, review: reviewPayload(review) }),
  };
}

async function readOwnerPR(api, number, reviewId) {
  if (!positive(number) || !positive(reviewId)) return null;
  const readPull = () => Promise.all([get(api, `/pulls/${number}`), get(api, "/branches/main")]);
  const [pull, main] = await readPull();
  const subject = pullSubject(pull, main, number);
  if (!subject) return null;
  const { base, head, merge, branch } = subject;
  const [headCommit, mergeCommit] = await Promise.all([
    get(api, `/git/commits/${head}`),
    get(api, `/git/commits/${merge}`),
  ]);
  const tree = headCommit?.tree?.sha;
  if (
    headCommit?.sha !== head ||
    !sha(tree) ||
    mergeCommit?.sha !== merge ||
    mergeCommit.tree?.sha !== tree ||
    !same(
      mergeCommit.parents?.map((parent) => parent?.sha),
      [base, head]
    )
  )
    return null;
  const [files, comparison, directory, review, blobs, installed] = await Promise.all([
    completePage(api, `/pulls/${number}/files?per_page=100`),
    get(api, `/compare/${base}...${head}`),
    get(api, `/git/trees/${tree}?recursive=1`),
    reviewedSubject(api, subject, tree, reviewId),
    Promise.all(
      Object.values(specs).flatMap((spec) =>
        [base, head, merge].map(async (ref) => {
          const blob = await get(api, `/contents/${spec.workflow}?ref=${ref}`);
          return (
            blob?.type === "file" && blob.path === spec.workflow && blob.sha === spec.workflowBlob
          );
        })
      )
    ),
    get(api, `/contents/scripts/factory?ref=${base}`),
  ]);
  if (
    !installedOwnerLane(installed) ||
    !blobs.every(Boolean) ||
    !diffMatches(files, comparison, directory, subject, tree) ||
    !review
  )
    return null;
  const [currentPull, currentMain] = await readPull();
  if (!same(pullSubject(currentPull, currentMain, number), subject)) return null;
  const currentReview = await get(api, `/pulls/${number}/reviews/${reviewId}`);
  if (c.hash({ subject, tree, review: reviewPayload(currentReview) }) !== review.reviewDigest)
    return null;
  return Object.freeze({
    pull: number,
    branch,
    base,
    head,
    merge,
    tree,
    reviewId,
    ...review,
    workflowBlobs,
  });
}

function validOwnerJob(job, kind, status) {
  return (
    Object.hasOwn(specs, kind) &&
    permittedStates.includes(status) &&
    c.exact(job, [
      "runId",
      "jobId",
      "checkSuiteId",
      "head",
      "kind",
      "status",
      "conclusion",
      ...(kind === "review" ? ["action"] : []),
      ...(status === "completed" ? ["runnerMs"] : []),
    ]) &&
    numericId(job.runId) &&
    positive(job.jobId) &&
    positive(job.checkSuiteId) &&
    sha(job.head) &&
    job.kind === kind &&
    (kind !== "review" || reviewActions.includes(job.action)) &&
    job.status === status &&
    (status === "completed"
      ? terminalConclusions.includes(job.conclusion) &&
        Number.isSafeInteger(job.runnerMs) &&
        job.runnerMs >= 0 &&
        (job.runnerMs > 0 || runnerlessConclusions.includes(job.conclusion))
      : job.conclusion === null)
  );
}

function matchingAssociation(associations, target, status) {
  if (!Array.isArray(associations)) return false;
  // GitHub updates the association when the PR moves and may omit it after closure.
  // The exact generated run title and immutable run/job head still identify a terminal run.
  if (status === "completed" && associations.length === 0) return true;
  const [pull] = associations;
  return (
    associations.length === 1 &&
    pull?.number === target.pull &&
    pull.head?.ref === target.branch &&
    pull.head.repo?.id === REPOSITORY_ID &&
    pull.base?.ref === "main" &&
    pull.base.repo?.id === REPOSITORY_ID &&
    (status === "completed"
      ? [pull.head.sha, pull.base.sha].every(sha)
      : pull.head.sha === target.head && pull.base.sha === target.base)
  );
}

function matchingRunIdentity(run, target, spec, id, status) {
  return (
    run?.id === id &&
    positive(run.check_suite_id) &&
    run.workflow_id === spec.workflowId &&
    [
      spec.workflow,
      `${spec.workflow}@refs/pull/${target.pull}/merge`,
      `${spec.workflow}@refs/heads/${target.branch}`,
    ].includes(run.path) &&
    run.event === "pull_request" &&
    run.head_branch === target.branch &&
    run.head_sha === target.head &&
    isOwner(run.actor) &&
    isRepository(run.repository) &&
    isRepository(run.head_repository) &&
    matchingAssociation(run.pull_requests, target, status)
  );
}

function matchingRun(run, target, spec, id, status) {
  return (
    matchingRunIdentity(run, target, spec, id, status) &&
    run.run_attempt === 1 &&
    isOwner(run.triggering_actor) &&
    run.status === status &&
    (status === "completed"
      ? terminalConclusions.includes(run.conclusion)
      : run.conclusion === null)
  );
}

function unallocated(job) {
  return (
    [0, null].includes(job.runner_id) &&
    [0, null].includes(job.runner_group_id) &&
    ["", null].includes(job.runner_name) &&
    ["", null].includes(job.runner_group_name) &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  );
}

function standardRunner(job) {
  return (
    positive(job.runner_id) &&
    job.runner_group_id === 0 &&
    job.runner_group_name === "GitHub Actions"
  );
}

async function confirmsCancelledCheck(api, job, checkSuiteId) {
  if (!unallocated(job) || !Number.isFinite(timestamp(job.completed_at))) return false;
  const check = await get(api, `/check-runs/${job.id}`);
  return (
    check?.id === job.id &&
    check.app?.id === GITHUB_ACTIONS_APP_ID &&
    check.name === job.name &&
    check.head_sha === job.head_sha &&
    check.check_suite?.id === checkSuiteId &&
    ["completed", "waiting"].includes(check.status) &&
    check.conclusion === "cancelled" &&
    check.completed_at === job.completed_at
  );
}

function jobTiming(job, spec, roster, runId, head) {
  if (job.status === "waiting") return unallocated(job) && job.completed_at == null ? {} : null;
  if (job.status === "in_progress") {
    return standardRunner(job) &&
      Array.isArray(job.steps) &&
      Number.isFinite(timestamp(job.started_at)) &&
      job.completed_at == null
      ? {}
      : null;
  }
  if (
    (!unallocated(job) && !standardRunner(job)) ||
    !Array.isArray(job.steps) ||
    (job.conclusion === "success" &&
      !spec.requiredSteps.every((name) => {
        const steps = job.steps.filter((step) => step?.name === name);
        return (
          steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success"
        );
      }))
  )
    return null;
  const parsed = readAttemptJobs({
    roster,
    run: { runId, runAttempt: 1, head },
    keys: new Set([spec.job]),
  });
  if (!parsed) return null;
  const [terminal] = parsed;
  const runnerMs = measureTerminalJob(terminal);
  return runnerMs === null ? null : { runnerMs: terminal.runnerless ? 0 : Math.max(1, runnerMs) };
}

async function readOwnerJob(api, target, kind, runId, status, { accounting = false } = {}) {
  if (
    !Object.hasOwn(specs, kind) ||
    !permittedStates.includes(status) ||
    (accounting !== false && (accounting !== true || status !== "completed")) ||
    !numericId(runId) ||
    !target ||
    !positive(target.pull) ||
    !validBranch(target.branch) ||
    ![target.base, target.head].every(sha) ||
    target.base === target.head ||
    !same(target.workflowBlobs, workflowBlobs)
  )
    return null;
  const spec = specs[kind];
  const root = `/actions/runs/${runId}`;
  const [latest, run, roster] = await Promise.all([
    get(api, root),
    get(api, `${root}/attempts/1`),
    completePage(api, `${root}/attempts/1/jobs?per_page=100`),
  ]);
  const id = Number(runId);
  const job = roster?.jobs?.[0];
  const staleCancellation =
    accounting && job?.status === "waiting" && job.conclusion === "cancelled";
  const matchingConclusion =
    job?.conclusion === run?.conclusion ||
    (accounting &&
      run?.conclusion === "failure" &&
      ["timed_out", "cancelled"].includes(job?.conclusion));
  // Only settlement reads the original attempt after a rerun. Admission and the
  // review gate still require attempt one to be the latest attempt.
  const laterAttempt = accounting && positive(latest?.run_attempt) && latest.run_attempt > 1;
  const latestMatches = laterAttempt
    ? matchingRunIdentity(latest, target, spec, id, status)
    : matchingRun(latest, target, spec, id, status) && latest.conclusion === run?.conclusion;
  if (
    !latestMatches ||
    !matchingRun(run, target, spec, id, status) ||
    latest.check_suite_id !== run.check_suite_id ||
    latest.display_title !== run.display_title ||
    (kind === "verify" && run.display_title !== `Factory CI / ${target.pull}`) ||
    roster?.total_count !== 1 ||
    !Array.isArray(roster.jobs) ||
    roster.jobs.length !== 1 ||
    !positive(job?.id) ||
    job.name !== spec.job ||
    job.run_id !== id ||
    job.run_attempt !== 1 ||
    job.head_sha !== target.head ||
    !same(job.labels, ["ubuntu-latest"]) ||
    (job.status !== status && !staleCancellation) ||
    !matchingConclusion
  )
    return null;
  let observed = job;
  if (staleCancellation) {
    if (!(await confirmsCancelledCheck(api, job, run.check_suite_id))) return null;
    observed = { ...job, status: "completed" };
  }
  const timing = jobTiming(observed, spec, { ...roster, jobs: [observed] }, runId, target.head);
  if (!timing) return null;
  const evidence = {
    runId,
    jobId: job.id,
    checkSuiteId: run.check_suite_id,
    head: target.head,
    kind,
    status,
    conclusion: job.conclusion,
    ...timing,
  };
  if (kind === "review") {
    const prefix = `Factory review PR #${target.pull} ${target.head} `;
    evidence.action = reviewActions.find((action) => run.display_title === prefix + action);
  }
  return validOwnerJob(evidence, kind, status) ? Object.freeze(evidence) : null;
}

module.exports = { specs, readOwnerPR, readOwnerJob, validOwnerTarget, validOwnerJob };
