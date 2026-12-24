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

function trialFixture() {
  const f = appFixture();
  const { TRIAL_BOOTSTRAP_BASE: base, TRIAL_BOOTSTRAP_BRANCH: branch, bootstrapWorkflowBlobs } =
    require("../factory/owner-pr-evidence.cjs");
  const pull = 404;
  Object.assign(f.pull, { number: pull });
  f.pull.base.sha = base;
  f.pull.head.ref = branch;
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/" + pull, f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  const files = f.pages.get("/pulls/403/files?per_page=100");
  f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path =
    "docs/factory/OPERATIONS.md";
  f.pages.set("/pulls/" + pull + "/files?per_page=100", files);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    f.reads.set("/contents/" + path + "?ref=" + base, { type: "file", path, sha: bootstrapWorkflowBlobs[kind] });
    const newBlob = (kind === "verify" ? "a" : "b").repeat(40);
    for (const ref of [head, merge]) f.reads.get("/contents/" + path + "?ref=" + ref).sha = newBlob;
    files.find(file => file.filename === path).sha = newBlob;
    f.compare.files.find(file => file.filename === path).sha = newBlob;
    f.directory.tree.find(file => file.path === path).sha = newBlob;
  }
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();
  return f;
}

test("the trial bootstrap binds its approved tree and workflow blobs to the separate scope", async () => {
  const { readBootstrapPR, validBootstrapTarget, TRIAL_BOOTSTRAP_KEY } =
    require("../factory/owner-pr-bootstrap-evidence.cjs");
  const f = trialFixture();
  const target = await readBootstrapPR(f.api, checkId, "codex-check", TRIAL_BOOTSTRAP_KEY, 404);
  assert.equal(validBootstrapTarget(target), true);
  assert.equal(target.pull, 404);
  assert.equal(target.workflowBlobs.verify, "a".repeat(40));
  assert.equal(await readBootstrapPR(f.api, checkId, "github-review", TRIAL_BOOTSTRAP_KEY, 404), null);
  f.reads.get("/contents/" + workflowPaths.verify + "?ref=" + head).sha = "f".repeat(40);
  f.reads.get("/contents/" + workflowPaths.verify + "?ref=" + merge).sha = "f".repeat(40);
  assert.equal(await readBootstrapPR(f.api, checkId, "codex-check", TRIAL_BOOTSTRAP_KEY, 404), null);
});

test("the registry bootstrap accepts only one new #373 record bound to successful setup main CI", async (t) => {
  const f = trialFixture();
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const { REGISTRY_BOOTSTRAP_KEY, REGISTRY_BOOTSTRAP_BRANCH } = require("../factory/owner-pr-evidence.cjs");
  const { MANUAL_TRIAL_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const base = "7".repeat(40);
  const pull = 405;
  f.pull.number = pull;
  f.pull.base.sha = base;
  f.pull.head.ref = REGISTRY_BOOTSTRAP_BRANCH;
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/" + pull, f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    const sha = kind === "verify" ? MANUAL_TRIAL_CI_WORKFLOW_BLOB : MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB;
    for (const ref of [base, head, merge])
      f.reads.set("/contents/" + path + "?ref=" + ref, { type: "file", path, sha });
  }
  const file = { filename: "scripts/factory/runtime-capabilities.json", status: "modified", sha: "9".repeat(40) };
  f.pull.changed_files = 1;
  f.compare.files = [{ ...file }];
  f.pages.set("/pulls/" + pull + "/files?per_page=100", [file]);
  f.directory.tree = [{ path: file.filename, mode: "100644", type: "blob", sha: file.sha }];
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();

  const now = Date.parse("2026-12-24T00:00:00Z");
  const { selectProfile } = require("../factory/resource-policy.cjs");
  const profile = selectProfile("ticket");
  const lifecycle = { issue: 373, criteriaHash: "1".repeat(64), policyId: profile.digest };
  const cleanupReserveMs = Math.min(profile.profile.jobs.code[0].cleanupMs, profile.profile.jobs.review[0].cleanupMs);
  const receipt = {
    qualification: true, pull: 404, planDigest: "3".repeat(64), workflowBlob: MANUAL_TRIAL_CI_WORKFLOW_BLOB,
    runId: "123", jobId: 321, environmentId: 29289083488, protectionRuleId: 74884439, runAttempt: 1,
    terminalDigest: "4".repeat(64), completedAt: "2026-12-23T23:59:00Z",
    costPolicyDigest: "8".repeat(64), costPolicyExpiresAt: "2026-12-24T01:00:00.000Z",
  };
  t.mock.method(require("../factory/owner-pr-bootstrap-state.cjs"), "readBootstrap", async () => ({
    plan: { target: { pull: 404 } }, receipt: { planDigest: receipt.planDigest, overrun: false },
  }));
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt", async () => receipt);
  let available = true;
  t.mock.method(require("../factory/manual-v3-pilot.cjs"), "rebaseAvailable", () => available);
  const reportApi = require("../factory/manual-v3-pilot-proof.cjs");
  t.mock.method(reportApi, "readManualPilotJobLog", async (_api, id) => {
    assert.equal(id, 321);
    return "owned test report";
  });
  t.mock.method(reportApi, "verifyManualPilotReport", (log, source) => {
    assert.equal(log, "owned test report");
    assert.deepEqual(source, { commit: base, runId: "123", controllerDigest: "5".repeat(64), sdkLockDigest: "6".repeat(64) });
    return { sdk: { normalCloseMs: 12, abortProcessExitMs: 16 } };
  });
  const context = {
    snapshot: { state: { sources: { "issue:373": "ticket-373" } } },
    store: { now: () => now, load: async () => ({ lifecycle }) },
  };

  const old = [{ digest: 'unchanged', proof: {} }];
  const proof = {
    version: 3, kind: "ordinary-first-pass-pilot", runtime: "factory-supervisor-sdk@0.3.322",
    verified: true, helperCoverage: "unknown", cleanupReserveMs,
    controllerVersion: "5".repeat(64), sdkLockDigest: "6".repeat(64), roles: ["code", "review"],
    scope: { ...lifecycle, expiresAt: receipt.costPolicyExpiresAt },
    hostedEvidence: {
      repositoryId: "1453935262", workflowId: "414781558", runId: "123", jobId: "321",
      environmentId: "29289083488", protectionRuleId: "74884439", runAttempt: 1, checkout: base,
      workflowBlob: receipt.workflowBlob, observedAt: new Date(receipt.completedAt).toISOString(),
      terminalDigest: receipt.terminalDigest, costPolicyDigest: receipt.costPolicyDigest,
      normalCloseMs: 12, abortProcessExitMs: 16,
    },
  };
  function write(ref, records) {
    f.reads.set("/contents/" + file.filename + "?ref=" + ref, {
      type: "file", path: file.filename, encoding: "base64", sha: ref === base ? "6".repeat(40) : file.sha,
      content: Buffer.from(JSON.stringify({ version: 1, records })).toString("base64"),
    });
  }
  const inspect = (registryCost) => readBootstrapPR(f.api, checkId, "codex-check", REGISTRY_BOOTSTRAP_KEY, pull, {
    ...context, registryCost,
  });
  write(base, old);
  write(head, [...old, { digest: hash(proof), proof }]);
  assert.equal((await inspect()).pull, pull);
  const registryCost = {
    costPolicyDigest: receipt.costPolicyDigest, costPolicyExpiresAt: receipt.costPolicyExpiresAt,
  };
  assert.equal((await inspect(registryCost)).pull, pull);
  assert.equal(await inspect({ ...registryCost, costPolicyDigest: "9".repeat(64) }), null);
  assert.equal(await inspect({ ...registryCost, costPolicyExpiresAt: "2026-12-24T02:00:00.000Z" }), null);
  for (const [object, field, changed] of [
    [proof, "cleanupReserveMs", cleanupReserveMs + 1],
    [proof.scope, "expiresAt", "2026-12-24T02:00:00.000Z"],
    [proof.hostedEvidence, "costPolicyDigest", "9".repeat(64)],
  ]) {
    const original = object[field];
    object[field] = changed;
    write(head, [...old, { digest: hash(proof), proof }]);
    assert.equal(await inspect(), null, field);
    object[field] = original;
  }
  write(head, [...old, { digest: hash(proof), proof }]);
  delete receipt.costPolicyDigest;
  assert.equal(await inspect(), null);
  receipt.costPolicyDigest = proof.hostedEvidence.costPolicyDigest;
  available = false;
  assert.equal(await inspect(), null);
  available = true;
  proof.hostedEvidence.abortProcessExitMs = 17;
  write(head, [...old, { digest: hash(proof), proof }]);
  assert.equal(await inspect(), null);
  proof.hostedEvidence.abortProcessExitMs = 16;
  write(head, [{ digest: hash(proof), proof }]);
  assert.equal(await inspect(), null);
  write(head, [...old, { digest: hash(proof), proof }]);
  receipt.qualification = false;
  assert.equal(await inspect(), null);
  receipt.qualification = true;
  proof.hostedEvidence.terminalDigest = "0".repeat(64);
  write(head, [...old, { digest: hash(proof), proof }]);
  assert.equal(await inspect(), null);
});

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
