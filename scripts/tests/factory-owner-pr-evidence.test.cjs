const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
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
} = require("./helpers/owner-pr-evidence-fixture.cjs");

// This fixture covers only the temporary, precommitted #418 installation.
function activationFixture(setup = false) {
  const { ROOT } = require("../factory/github.cjs");
  const { hash } = require("../factory/lifecycle-contract.cjs");
  const e = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  const number = setup ? 430 : 431;
  const parent = setup ? e.QUALIFIED_RELEASE : base;
  const tree = setup ? f.target.tree : e.INSTALL_TREE;
  const branch = setup ? e.REGULAR_ROLES_BRANCH : e.INSTALL_BRANCH;
  const checkId = 1234567;
  const changes = {
    "scripts/factory/owner-pr-evidence.cjs": "1adedf70b86be50c140acd79120b6e762f0963c2",
    "scripts/factory/owner-pr-bootstrap-state.cjs": "766572e6641375aebf0f848c03ba327f504d79db",
    "scripts/factory/owner-pr-bootstrap-cli.cjs": "20165845cbdfbdf98635fb3e52dbc33144a4c5e4",
    "scripts/factory/qualification-evidence.cjs": "0887ac91a94a122b83b771a521fc80ec9da7991e",
    "scripts/factory/owner-pr-maintenance.cjs": "b9616c106d38b39a9d98da615be330d8042ab00a",
    "scripts/factory/owner-pr-protection.cjs": "6cee34ef7c8cea1ad7a59ae0d2f6ba66e0f8c6d2",
    "scripts/tests/factory-owner-pr-evidence.test.cjs": "b90b3a54a96774d9d6633d7477492b67cd23c988",
    "scripts/factory/runtime-capabilities.json": "f840d99d25f0790561438d8cab1bab85d32fdfdc"
  };
  if (setup) {
    delete changes["scripts/factory/runtime-capabilities.json"];
    changes["scripts/tests/factory-ordinary-handoff.test.cjs"] = "6b53991389c0a13074320cd514c3da88b0a54ba0";
    changes["docs/factory/QUALIFIED-RELEASE-418.md"] = "8493b9e6ce307127cfb7d4d02148678dcfae455b";
  }
  const files = Object.entries(changes).map(([filename, sha]) =>
    ({ filename, sha, status: filename.startsWith("docs/") ? "added" : "modified" }));
  Object.assign(f.pull, { number, changed_files: files.length });
  f.pull.base.sha = parent;
  f.pull.head.ref = branch;
  f.reads.get("/branches/main").commit.sha = parent;
  f.reads.set("/pulls/" + number, f.pull);
  f.reads.get("/git/commits/" + head).tree.sha = tree;
  f.reads.get("/git/commits/" + head).parents = [{ sha: parent }];
  f.reads.get("/git/commits/" + merge).tree.sha = tree;
  f.reads.get("/git/commits/" + merge).parents[0].sha = parent;
  f.pages.set("/pulls/" + number + "/files?per_page=100", files);
  f.compare.merge_base_commit.sha = parent;
  f.compare.files = structuredClone(files);
  f.reads.set("/compare/" + parent + "..." + head, f.compare);
  f.directory.sha = tree;
  f.directory.tree = files.map(file => ({ path: file.filename, mode: "100644", type: "blob", sha: file.sha }));
  const blobs = { verify: "76d9fcd11cdfc0ded5106532339fa2f4642e934a", review: "28634af48d68c5882d62fe70bb789696417dbe63" };
  for (const [kind, { workflow: path }] of Object.entries(e.specs)) {
    const sha = blobs[kind];
    f.directory.tree.push({ path, mode: "100644", type: "blob", sha });
    for (const ref of [parent, head, merge]) f.reads.set("/contents/" + path + "?ref=" + ref, { path, sha, type: "file" });
  }
  f.reads.set("/git/trees/" + tree + "?recursive=1", f.directory);
  const check = {
    id: checkId, url: "https://api.github.com" + ROOT + "/check-runs/" + checkId,
    app: { id: 6022589, slug: "haide-factory-bootstrap-review" },
    name: "Factory bootstrap independent review", head_sha: head, check_suite: { id: 123 },
    external_id: "factory-recovery:" + hash({ pull: number, base: parent, head, tree }),
    status: "completed", completed_at: "2026-01-01T10:00:00Z", conclusion: "success",
  };
  f.reads.set("/check-runs/" + checkId, check);
  f.pages.set("/commits/" + head + "/check-runs?check_name=" + encodeURIComponent(check.name) +
    "&app_id=6022589&filter=all&per_page=100", { total_count: 1, check_runs: [structuredClone(check)] });
  const records = {};
  const store = { readJson: async path => records[path] && JSON.parse(records[path]) };
  const ctx = { store, snapshot: { ref: base } };
  const read = () => setup
    ? e.readBootstrapPR(f.api, checkId, "codex-check", e.ROLE_SETUP_LANE, number, ctx)
    : e.readOwnerPR(f.api, number, checkId, ctx);
  return { ...f, ctx, records, files, read, check, e };
}

test("setup requires an independent check for the protected release, a complete replay and unchanged registry", async t => {
  const ev = require("../factory/qualification-evidence.cjs");
  const proof = t.mock.method(ev, "verifyRoleSetup", async () => true);
  const f = activationFixture(true);
  assert.equal(f.e.validBootstrapTarget(await f.read()), true);
  assert.equal(proof.mock.callCount(), 1);
  proof.mock.mockImplementation(async () => false);
  assert.equal(await f.read(), null);
  proof.mock.mockImplementation(async () => true);
  for (const corrupt of [
    x => { x.files[0].filename = "scripts/factory/runtime-capabilities.json"; },
    x => { x.files.at(-2).sha = base; },
    x => { x.check.conclusion = "failure"; },
    x => { x.pull.changed_files--; },
    x => { x.reads.get("/git/commits/" + head).parents = []; },
  ]) {
    const bad = activationFixture(true);
    corrupt(bad);
    assert.equal(await bad.read(), null);
  }
  assert.equal(proof.mock.callCount(), 2);
});

test("installation records the App identity separately, binds exact tree and rejects stale or missing setup CI", async t => {
  const ev = require("../factory/qualification-evidence.cjs");
  const proof = t.mock.method(ev, "installationReceipt", async () => ({ setup: 430, runId: "123" }));
  const f = activationFixture();
  assert.equal(await f.read(), null);
  f.ctx.installReservation = {};
  const target = await f.read();
  assert.equal(f.e.validOwnerTarget(target), true);
  assert.equal(target.reviewerId, 6022589);
  const path = "owner-pr/qualified-release/431/" + head + ".json";
  const record = JSON.parse(f.ctx.installReservation[path]);
  assert.equal(record.reviewSource, "codex-check");
  assert.equal(record.tree, f.e.INSTALL_TREE);
  assert.equal(require("../factory/lifecycle-contract.cjs").hash(record), target.reviewDigest);
  f.records[path] = f.ctx.installReservation[path];
  assert.equal(await f.read(), null);
  delete f.ctx.installReservation;
  assert.deepEqual(await f.read(), target);
  f.records[path] = JSON.stringify({ ...record, reviewSource: "github-review" });
  assert.equal(await f.read(), null);
  f.records[path] = JSON.stringify(record);
  proof.mock.mockImplementation(async () => null);
  assert.equal(await f.read(), null);
});

test("no installation for a changed controller, missing file, old App check, changed merge tree or another parent", async t => {
  const ev = require("../factory/qualification-evidence.cjs");
  const proof = t.mock.method(ev, "installationReceipt", async () => ({ setup: 430 }));
  for (const corrupt of [
    f => { f.files[0].sha = f.compare.files[0].sha = f.directory.tree[0].sha = head; },
    f => { f.check.external_id = "old"; },
    f => { f.files.pop(); f.compare.files.pop(); f.pull.changed_files--; },
    f => { f.reads.get("/git/commits/" + merge).tree.sha = head; },
    f => { f.reads.get("/git/commits/" + head).parents.push({ sha: head }); },
  ]) {
    const f = activationFixture();
    f.ctx.installReservation = {};
    corrupt(f);
    assert.equal(await f.read(), null);
  }
  assert.equal(proof.mock.callCount(), 0);
});

test("binds a live independent approval and the unchanged required workflows to a protected PR", async () => {
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  const { reviewDigest, ...target } = await readOwnerPR(f.api, 403, 502);
  assert.deepEqual(target, f.target);
  assert.match(reviewDigest, /^[a-f0-9]{64}$/);
  f.review.body += " The package setup also uses the existing locked client.";
  f.currentReview.body = f.review.body;
  assert.notEqual((await readOwnerPR(f.api, 403, 502)).reviewDigest, reviewDigest);
});

test("rejects owner review, old head, dismissal, superseded review, lost permission, or shallow approval", async () => {
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  const cases = [
    (f) => {
      f.review.user = f.currentReview.user = owner;
    },
    (f) => {
      f.review.commit_id = f.currentReview.commit_id = base;
    },
    (f) => {
      f.review.state = f.currentReview.state = "DISMISSED";
    },
    (f) => {
      f.currentReview.state = "DISMISSED";
    },
    (f) => {
      f.pages
        .get("/pulls/403/reviews?per_page=100")
        .push({ ...f.review, id: 503, state: "CHANGES_REQUESTED" });
    },
    (f) => {
      f.permission.permission = "read";
    },
    (f) => {
      f.review.body = f.currentReview.body = "LGTM";
    },
    (f) => {
      f.links.set("/pulls/403/reviews?per_page=100", "next");
    },
  ];
  for (const mutate of cases) {
    const f = fixture();
    mutate(f);
    assert.equal(await readOwnerPR(f.api, 403, 502), null, mutate.toString());
  }
});

test("rejects stale base, mismatched merge tree, changed gate bytes, or unsafe diff", async () => {
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  const changes = [
    (f) => {
      f.reads.get("/branches/main").commit.sha = head;
    },
    (f) => {
      f.reads.get("/git/commits/" + merge).tree.sha = head;
    },
    (f) => {
      f.reads.get(`/contents/${reviewWorkflow}?ref=${merge}`).sha = head;
    },
    (f) => {
      f.reads.get(`/contents/scripts/factory?ref=${base}`).pop();
    },
    (f) => {
      f.reads.get(`/contents/scripts/factory?ref=${base}`)[0].sha = head;
    },
    (f) => {
      f.pull.changed_files = 2;
    },
    (f) => {
      f.file.previous_filename = "old.md";
    },
    (f) => {
      f.compare.status = "diverged";
    },
    (f) => {
      f.links.set("/pulls/403/files?per_page=100", "next");
    },
    (f) => {
      f.directory.truncated = true;
    },
    (f) => {
      f.directory.tree[0].mode = "120000";
    },
    ...[
      "package.json",
      "backend/deploy-render.ts",
      "cypress/support/commands.ts",
      "scripts/factory/deploy-render.cjs",
      "scripts/factory/pr-protection-host.cjs",
      "scripts/factory/runtime-authority.cjs",
      "scripts/factory/review-quality.cjs",
      ".github/workflows/factory-manual.yml",
    ].map((path) => (f) => {
      f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path = path;
    }),
  ];
  for (const mutate of changes) {
    const f = fixture();
    mutate(f);
    assert.equal(await readOwnerPR(f.api, 403, 502), null, mutate.toString());
  }
});

test("accepts application code, Cypress tests and the existing activity journal within scope", async () => {
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  for (const path of [
    "src/components/BankAccountForm.tsx",
    "backend/routes/payments.ts",
    "cypress/tests/ui/payments.spec.ts",
    "scripts/factory/activity-store.cjs",
  ]) {
    const f = fixture();
    f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path = path;
    assert.ok(await readOwnerPR(f.api, 403, 502), path);
  }
});

test("binds the single waiting first-attempt job and rejects mismatched GitHub run evidence", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  assert.deepEqual(await readOwnerJob(f.api, f.target, "verify", "123", "waiting"), {
    runId: "123",
    jobId: 987,
    checkSuiteId: 456,
    head,
    kind: "verify",
    status: "waiting",
    conclusion: null,
  });
  for (const mutate of [
    (x) => {
      x.latest.run_attempt = 2;
    },
    (x) => {
      x.latest.check_suite_id = 457;
    },
    (x) => {
      x.run.triggering_actor = reviewer;
    },
    (x) => {
      x.run.head_repository = { ...repository, id: 7 };
    },
    (x) => {
      x.roster.total_count = 2;
    },
    (x) => {
      x.job.runner_id = 44;
    },
    (x) => {
      x.job.steps.push({ name: "Unexpected" });
    },
  ]) {
    const invalid = fixture();
    mutate(invalid);
    assert.equal(await readOwnerJob(invalid.api, invalid.target, "verify", "123", "waiting"), null);
  }
});

test("proves a running job belongs to a standard GitHub-hosted Ubuntu runner", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "in_progress");
  assert.equal((await readOwnerJob(f.api, f.target, "verify", "123", "in_progress")).jobId, 987);
  f.job.runner_group_name = "Custom group";
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "in_progress"), null);
});

test("binds the review activity from the exact native run title", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  for (const run of [f.run, f.latest])
    Object.assign(run, {
      path: reviewWorkflow,
      workflow_id: 417149120,
      display_title: `Factory review PR #403 ${head} labeled`,
    });
  f.job.name = "Factory review gate";
  assert.equal((await readOwnerJob(f.api, f.target, "review", "123", "waiting")).action, "labeled");
  f.latest.display_title = `Factory review PR #403 ${head} reopened`;
  assert.equal(await readOwnerJob(f.api, f.target, "review", "123", "waiting"), null);
  f.run.display_title = f.latest.display_title = `Factory review PR #404 ${head} labeled`;
  assert.equal(await readOwnerJob(f.api, f.target, "review", "123", "waiting"), null);
});

test("counts the complete terminal interval and requires every successful verification step", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "success");
  f.job.steps = verifySteps.map((name) => ({ name, status: "completed", conclusion: "success" }));
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed")).runnerMs,
    60_999
  );
  f.job.steps.pop();
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
  setJobStatus(f, "completed", "failure");
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed")).runnerMs,
    60_999
  );
  f.job.completed_at = "2026-01-01T09:00:00Z";
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
});

test("settles zero only for an unallocated cancelled job with no executed steps", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "cancelled", false);
  assert.equal((await readOwnerJob(f.api, f.target, "verify", "123", "completed")).runnerMs, 0);
  f.job.steps.push({ status: "completed" });
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
});

test("does not charge scheduler time for a runnerless cancellation or protection failure", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  for (const conclusion of ["cancelled", "failure"]) {
    const f = fixture();
    setJobStatus(f, "completed", conclusion, false);
    f.job.started_at = "2026-01-01T10:00:00Z";
    f.job.completed_at = "2026-01-01T10:02:21Z";
    const result = await readOwnerJob(f.api, f.target, "verify", "123", "completed", {
      accounting: true,
    });
    assert.equal(result.runnerMs, 0, conclusion);
    f.job.completed_at = "2026-01-01T09:00:00Z";
    assert.equal(
      await readOwnerJob(f.api, f.target, "verify", "123", "completed", { accounting: true }),
      null
    );
  }
});

test("accounts for an allocated timing out and holds on an unknown terminal outcome", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "failure");
  f.job.conclusion = "timed_out";
  const accounting = { accounting: true };
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting)).runnerMs,
    60_999
  );
  f.job.conclusion = "cancelled";
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting)).runnerMs,
    60_999
  );
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
  setJobStatus(f, "completed", "unknown");
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting), null);
});

test("accounts for stale waiting status only with the exact native cancellation check", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "cancelled", false);
  Object.assign(f.job, {
    status: "waiting",
    started_at: "2026-01-01T10:00:00Z",
    completed_at: "2026-01-01T10:02:21Z",
  });
  const check = {
    id: 987,
    app: { id: 15368 },
    name: "verify",
    head_sha: head,
    check_suite: { id: 456 },
    status: "completed",
    conclusion: "cancelled",
    completed_at: f.job.completed_at,
  };
  f.reads.set("/check-runs/987", check);
  const accounting = { accounting: true };
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting)).runnerMs,
    0
  );
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
  check.app.id = 42;
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting), null);
});

test("settles exact historical runs after GitHub removes or updates the PR association", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  f.run.pull_requests = f.latest.pull_requests = [];
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "waiting"), null);
  setJobStatus(f, "completed", "success");
  f.job.steps = verifySteps.map((name) => ({ name, status: "completed", conclusion: "success" }));
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed")).runnerMs,
    60_999
  );
  f.run.pull_requests = f.latest.pull_requests = [
    {
      ...f.pull,
      head: { ...f.pull.head, sha: "1".repeat(40) },
      base: { ...f.pull.base, sha: "2".repeat(40) },
    },
  ];
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed")).runnerMs,
    60_999
  );
  f.latest.display_title = "Factory CI / 404";
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
});

test("accounts for the original terminal attempt while a later rerun is in progress", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "failure");
  Object.assign(f.latest, {
    run_attempt: 2,
    status: "in_progress",
    conclusion: null,
    triggering_actor: reviewer,
  });
  const accounting = { accounting: true };
  assert.deepEqual(await readOwnerJob(f.api, f.target, "verify", "123", "completed", accounting), {
    runId: "123",
    jobId: 987,
    checkSuiteId: 456,
    head,
    kind: "verify",
    status: "completed",
    conclusion: "failure",
    runnerMs: 60_999,
  });
  assert.equal(
    await readOwnerJob(f.api, f.target, "verify", "123", "in_progress", accounting),
    null
  );
  for (const [record, key, value] of [
    ["latest", "check_suite_id", 457],
    ["latest", "display_title", "Factory CI / 404"],
    ["latest", "actor", reviewer],
    ["run", "triggering_actor", reviewer],
    ["run", "run_attempt", 2],
    ["job", "run_attempt", 2],
  ]) {
    const invalid = fixture();
    setJobStatus(invalid, "completed", "failure");
    Object.assign(invalid.latest, { run_attempt: 2, status: "in_progress", conclusion: null });
    invalid[record][key] = value;
    assert.equal(
      await readOwnerJob(invalid.api, invalid.target, "verify", "123", "completed", accounting),
      null
    );
  }
});

test("keeps a successful original attempt out of the review gate after rerun", async () => {
  const { readOwnerJob } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  setJobStatus(f, "completed", "success");
  f.job.steps = verifySteps.map((name) => ({ name, status: "completed", conclusion: "success" }));
  f.latest.run_attempt = 2;
  assert.equal(await readOwnerJob(f.api, f.target, "verify", "123", "completed"), null);
  assert.equal(
    (await readOwnerJob(f.api, f.target, "verify", "123", "completed", { accounting: true }))
      .conclusion,
    "success"
  );
});
