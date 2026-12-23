const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { hash } = require("../factory/lifecycle-contract.cjs");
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

const appId = 6022589;
const checkId = 149852247809;
const checkName = "Factory bootstrap independent review";
const checkPath = `/check-runs/${checkId}`;
const checksPath = `/commits/${head}/check-runs?check_name=${encodeURIComponent(checkName)}&app_id=${appId}&filter=all&per_page=100`;

function appFixture() {
  const f = bootstrapFixture();
  const check = {
    id: checkId,
    url: `https://api.github.com${ROOT}${checkPath}`,
    app: { id: appId, slug: "haide-factory-bootstrap-review" },
    name: checkName,
    head_sha: head,
    external_id: `factory-recovery:${hash({ pull: 403, base: bootstrapBase, head, tree: f.target.tree })}`,
    check_suite: { id: 131777308313 },
    completed_at: "2026-01-01T10:00:00Z",
    status: "completed",
    conclusion: "success",
  };
  const list = { total_count: 1, check_runs: [structuredClone(check)] };
  f.reads.set(checkPath, check);
  f.pages.set(checksPath, list);
  return { ...f, check, list, syncCheck: () => (list.check_runs[0] = structuredClone(check)) };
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

test("the bootstrap accepts the current trusted app attestation for the exact review subject", async () => {
  const {
    readBootstrapPR,
    validBootstrapTarget,
  } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const { validOwnerTarget } = require("../factory/owner-pr-evidence.cjs");
  const f = appFixture();
  const target = await readBootstrapPR(f.api, checkId, "codex-check");
  assert.equal(validBootstrapTarget(target), true);
  assert.equal(validOwnerTarget(target), false);
  assert.equal(target.reviewSource, "codex-check");
  assert.equal(target.reviewId, checkId);
  assert.equal(target.reviewerId, appId);
  assert.match(target.reviewDigest, /^[a-f0-9]{64}$/);
  assert.equal(validBootstrapTarget({ ...target, reviewerId: 15368 }), false);
  assert.equal(await readBootstrapPR(f.api, 502, "unknown"), null);
});

test("app attestations must come from the right app on the exact subject with a current successful verdict", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  for (const change of [
    { app: { id: 15368, slug: "haide-factory-bootstrap-review" } },
    { app: { id: appId, slug: "github-actions" } },
    { name: "Factory review gate" },
    { head_sha: merge },
    {
      external_id: `factory-recovery:${hash({ pull: 400, base: bootstrapBase, head, tree: "d".repeat(40) })}`,
    },
    { url: `https://api.github.com/repos/example/elsewhere${checkPath}` },
    { status: "in_progress" },
    { conclusion: "neutral" },
    { completed_at: "9999-01-01T10:00:00Z" },
  ]) {
    const f = appFixture();
    Object.assign(f.check, change);
    f.syncCheck();
    assert.equal(
      await readBootstrapPR(f.api, checkId, "codex-check"),
      null,
      JSON.stringify(change)
    );
  }
});

test("app attestations fail closed if the provider view is incomplete, superseded or changes during qualification", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const partial = appFixture();
  partial.links.set(checksPath, "<https://api.github.com/page=2>; rel=next");
  assert.equal(await readBootstrapPR(partial.api, checkId, "codex-check"), null);

  const superseded = appFixture();
  superseded.list.check_runs.push({ ...superseded.check, id: checkId + 1, conclusion: "failure" });
  superseded.list.total_count++;
  assert.equal(await readBootstrapPR(superseded.api, checkId, "codex-check"), null);

  const edited = appFixture();
  const fetch = edited.api.request;
  let exactReads = 0;
  edited.api.request = (...args) => {
    if (args[1] === ROOT + checkPath && ++exactReads === 2) {
      edited.check.completed_at = "2026-01-01T10:00:01Z";
      edited.syncCheck();
    }
    return fetch(...args);
  };
  assert.equal(await readBootstrapPR(edited.api, checkId, "codex-check"), null);
  assert.equal(exactReads, 2);
});
