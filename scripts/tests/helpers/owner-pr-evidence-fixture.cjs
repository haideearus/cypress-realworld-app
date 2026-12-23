const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("../../factory/github.cjs");

const base = "a".repeat(40);
const head = "b".repeat(40);
const merge = "c".repeat(40);
const tree = "d".repeat(40);
const branch = "codex/factory-maintenance";
const workflowBlobs = {
  verify: "991e965720c7d2e887a8b31f6174260afd5f5ccf",
  review: "838b76c5b0ec3016ddda2ed8df888a45f1d257dd",
};
const owner = { id: 101267861, login: "haideearus", type: "User" };
const reviewer = { id: 17, login: "trusted-reviewer", type: "User" };
const repository = {
  id: 1453935262,
  full_name: "haideearus/cypress-realworld-app",
  private: false,
};
const workflow = ".github/workflows/factory-ci.yml";
const reviewWorkflow = ".github/workflows/factory-review-status.yml";
const verifySteps = [
  "Verify the live ledger before running candidate code",
  "Require current runner-time admission",
  "Smoke-test actual discovery image and browser login without AI",
  "API and browser regression tests without cloud recording",
];
const protectedFiles = [
  "ci-admission-cli.cjs",
  "initial-review-check.cjs",
  "normal-review-gate.cjs",
  "owner-pr-protection.cjs",
  "owner-pr-maintenance.cjs",
  "owner-pr-evidence.cjs",
].map((name) => {
  const file = Buffer.from(
    readFileSync(join(__dirname, "../../factory", name), "utf8").replace(/\r\n/g, "\n")
  );
  const blob = Buffer.concat([Buffer.from(`blob ${file.length}\0`), file]);
  return {
    name,
    path: `scripts/factory/${name}`,
    type: "file",
    sha: createHash("sha1").update(blob).digest("hex"),
  };
});

function fixture() {
  const pull = {
    number: 403,
    state: "open",
    draft: false,
    user: { ...owner },
    changed_files: 1,
    merge_commit_sha: merge,
    base: { ref: "main", sha: base, repo: { ...repository } },
    head: { ref: branch, sha: head, repo: { ...repository } },
  };
  const file = {
    filename: "docs/factory/RUNTIME-METERING.md",
    status: "modified",
    sha: "e".repeat(40),
  };
  const review = {
    id: 502,
    state: "APPROVED",
    user: { ...reviewer },
    author_association: "COLLABORATOR",
    commit_id: head,
    submitted_at: "2026-01-01T10:00:00Z",
    body: "I checked the isolated startup probe and confirmed the candidate cannot send a model request.",
  };
  const run = {
    id: 123,
    run_attempt: 1,
    check_suite_id: 456,
    workflow_id: 414781558,
    event: "pull_request",
    path: workflow,
    display_title: "Factory CI / 403",
    head_branch: branch,
    head_sha: head,
    actor: { ...owner },
    triggering_actor: { ...owner },
    repository: { ...repository },
    head_repository: { ...repository },
    pull_requests: [pull],
    status: "waiting",
    conclusion: null,
  };
  const job = {
    id: 987,
    name: "verify",
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    labels: ["ubuntu-latest"],
    runner_id: null,
    runner_group_id: 0,
    runner_name: "",
    runner_group_name: "",
    steps: [],
    status: "waiting",
    conclusion: null,
    started_at: null,
    completed_at: null,
  };
  const latest = { ...run };
  const roster = { total_count: 1, jobs: [job] };
  const compare = { status: "ahead", merge_base_commit: { sha: base }, files: [{ ...file }] };
  const directory = {
    sha: tree,
    truncated: false,
    tree: [{ path: file.filename, mode: "100644", type: "blob", sha: file.sha }],
  };
  const currentReview = { ...review };
  const permission = { permission: "write", user: { ...reviewer } };
  const pages = new Map([
    ["/pulls/403/files?per_page=100", [file]],
    ["/pulls/403/reviews?per_page=100", [review]],
    [`/actions/runs/123/attempts/1/jobs?per_page=100`, roster],
  ]);
  const reads = new Map([
    ["/pulls/403", pull],
    ["/branches/main", { name: "main", protected: true, commit: { sha: base } }],
    [`/contents/scripts/factory?ref=${base}`, structuredClone(protectedFiles)],
    ["/git/commits/" + head, { sha: head, tree: { sha: tree } }],
    [
      "/git/commits/" + merge,
      { sha: merge, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] },
    ],
    [`/compare/${base}...${head}`, compare],
    [`/git/trees/${tree}?recursive=1`, directory],
    ["/pulls/403/reviews/502", currentReview],
    ["/collaborators/trusted-reviewer/permission", permission],
    ["/actions/runs/123", latest],
    ["/actions/runs/123/attempts/1", run],
  ]);
  for (const [path, sha] of [
    [workflow, workflowBlobs.verify],
    [reviewWorkflow, workflowBlobs.review],
  ]) {
    for (const ref of [base, head, merge])
      reads.set(`/contents/${path}?ref=${ref}`, { type: "file", path, sha });
  }
  const links = new Map();
  return {
    api: {
      async request(method, path) {
        assert.equal(method, "GET");
        assert.ok(reads.has(path.slice(ROOT.length)), path);
        return structuredClone(reads.get(path.slice(ROOT.length)));
      },
      async readPage(path) {
        const key = path.slice(ROOT.length);
        assert.ok(pages.has(key), path);
        return { value: structuredClone(pages.get(key)), link: links.get(key) ?? null };
      },
    },
    reads,
    pages,
    links,
    pull,
    file,
    compare,
    directory,
    permission,
    review,
    currentReview,
    run,
    latest,
    job,
    roster,
    target: {
      pull: 403,
      branch,
      base,
      head,
      merge,
      tree,
      reviewId: 502,
      reviewerId: 17,
      workflowBlobs,
    },
  };
}

function setJobStatus(f, status, conclusion = null, allocated = true) {
  for (const record of [f.run, f.latest, f.job]) Object.assign(record, { status, conclusion });
  Object.assign(f.job, {
    runner_id: allocated ? 97 : null,
    runner_group_name: allocated ? "GitHub Actions" : "",
    runner_name: allocated ? "GitHub Actions 1" : "",
    started_at: allocated ? "2026-01-01T10:00:00Z" : null,
    completed_at: allocated && status === "completed" ? "2026-01-01T10:01:00Z" : null,
  });
}

module.exports = {
  fixture,
  setJobStatus,
  base,
  head,
  merge,
  reviewWorkflow,
  owner,
  reviewer,
  repository,
  verifySteps,
};
