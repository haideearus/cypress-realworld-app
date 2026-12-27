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
