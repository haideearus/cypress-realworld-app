const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fixture, base, head, merge } = require("./helpers/owner-pr-evidence-fixture.cjs");

const bootstrapBase = "74439e05f533eca711f5188feeabd7ebc403bda8";
const bootstrapBranch = "codex/v3-regular-runtime-qualification";
const workflowPaths = {
  verify: ".github/workflows/factory-ci.yml",
  review: ".github/workflows/factory-review-status.yml",
};

function bootstrapFixture() {
  const { bootstrapWorkflowBlobs, specs } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  f.pull.base.sha = bootstrapBase;
  f.pull.head.ref = bootstrapBranch;
  f.reads.get("/branches/main").commit.sha = bootstrapBase;
  f.reads.get(`/git/commits/${merge}`).parents[0].sha = bootstrapBase;
  f.compare.merge_base_commit.sha = bootstrapBase;
  f.reads.set(`/compare/${bootstrapBase}...${head}`, f.compare);
  f.reads.set(`/contents/scripts/factory?ref=${bootstrapBase}`, []);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    f.reads.set(`/contents/${path}?ref=${bootstrapBase}`, {
      type: "file",
      path,
      sha: specs[kind].workflowBlob,
    });
    for (const ref of [head, merge]) {
      f.reads.set(`/contents/${path}?ref=${ref}`, {
        type: "file",
        path,
        sha: bootstrapWorkflowBlobs[kind],
      });
    }
  }
  const addWorkflow = (kind) => {
    const file = {
      filename: workflowPaths[kind],
      status: "modified",
      sha: bootstrapWorkflowBlobs[kind],
    };
    f.pages.get("/pulls/403/files?per_page=100").push(file);
    f.compare.files.push({ ...file });
    f.directory.tree.push({ path: file.filename, mode: "100644", type: "blob", sha: file.sha });
    f.pull.changed_files++;
  };
  addWorkflow("verify");
  addWorkflow("review");
  return f;
}

test("bootstrap independently verifies the exact pull, base, merge tree, candidate workflow bytes and approval", async () => {
  const {
    readBootstrapPR,
    validBootstrapTarget,
  } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  const f = bootstrapFixture();
  const target = await readBootstrapPR(f.api, 502);
  assert.equal(validBootstrapTarget(target), true);
  assert.deepEqual(
    [target.pull, target.base, target.head, target.merge, target.tree],
    [403, bootstrapBase, head, merge, f.target.tree]
  );
  assert.equal(await readOwnerPR(f.api, 403, 502), null);
  f.currentReview.state = "DISMISSED";
  assert.equal(await readBootstrapPR(f.api, 502), null);
});

test("the bootstrap cannot move to another branch or base or authorize changed verifier workflow bytes", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  for (const mutate of [
    (f) => {
      f.pull.head.ref = "codex/other";
    },
    (f) => {
      f.pull.base.sha = f.reads.get("/branches/main").commit.sha = base;
    },
    (f) => {
      f.reads.get(`/contents/${workflowPaths.review}?ref=${merge}`).sha = "f".repeat(40);
    },
    (f) => {
      f.file.filename =
        f.compare.files[0].filename =
        f.directory.tree[0].path =
          "scripts/other.cjs";
    },
  ]) {
    const f = bootstrapFixture();
    mutate(f);
    assert.equal(await readBootstrapPR(f.api, 502), null);
  }
});
