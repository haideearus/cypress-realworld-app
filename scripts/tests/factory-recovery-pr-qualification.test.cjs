const assert = require("node:assert/strict");
const { test } = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { PREVIOUS_RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
const { BASE, BRANCH, roles, CAP_MS, FIRST_CI_WORKFLOW_BLOB, PREVIOUS_COMBINED_CI_WORKFLOW_BLOB,
  reservationPath, claimPath, authorizeRecoveryQualification, settings } =
  require("../factory/recovery-pr-qualification.cjs");

function fixture(changedHead = false) {
  const repo = { id: 1453935262, full_name: ROOT.slice(7), private: false };
  const owner = { type: "User", id: 101267861, login: "haideearus" };
  const [head, merge, tree] = (changedHead ? ["4", "5", "6"] : ["1", "2", "3"]).map(char => char.repeat(40));
  const pull = { number: 395, state: "open", draft: false, user: owner, merge_commit_sha: merge,
    head: { ref: BRANCH, repo, sha: head }, base: { ref: "main", sha: BASE, repo } };
  const providerReview = { id: 850, state: "APPROVED", commit_id: head,
    user: { id: 37, login: "independent-reviewer", type: "User" }, author_association: "COLLABORATOR",
    submitted_at: "2026-12-10T08:25:00Z" };
  const review = { version: 1, outcome: "passed", pull: pull.number, base: BASE, head, tree,
    provider: "github-review", reviewId: providerReview.id, reviewerId: providerReview.user.id, reviewer: providerReview.user.login,
    reviewedAt: "2026-12-10T08:25:00.000Z", evidenceDigest: c.hash({
      id: providerReview.id, state: providerReview.state, commit: head, reviewerId: providerReview.user.id,
      reviewer: providerReview.user.login, association: providerReview.author_association, submittedAt: providerReview.submitted_at,
    }) };
  const plan = { version: 1, pull: pull.number, base: BASE, head, merge, tree,
    workflows: { verify: changedHead ? PREVIOUS_COMBINED_CI_WORKFLOW_BLOB : FIRST_CI_WORKFLOW_BLOB, review: PREVIOUS_RECOVERY_WORKFLOW_BLOB },
    runs: changedHead ? { verify: "213", review: "214" } : { verify: "211", review: "212" },
    approvedRunnerMs: CAP_MS, reviewDigest: c.hash(review), expiresAt: "2026-12-10T09:00:00.000Z" };
  const snapshot = { legacy: false, ref: "6".repeat(40), state: { stopped: true, activeTickets: {} } };
  const event = { number: pull.number, action: "opened", repository: repo, sender: owner, pull_request: pull };
  const env = {
    FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "false",
    FACTORY_AUTOMATION_ENABLED: "false", FACTORY_AUTOMERGE_ENABLED: "false", FACTORY_DEPLOYMENT_HOLD: "true",
    GITHUB_SHA: merge, GITHUB_WORKFLOW_SHA: merge, GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REPOSITORY: repo.full_name, GITHUB_REPOSITORY_ID: String(repo.id),
    GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/395/merge", GITHUB_HEAD_REF: BRANCH,
    GITHUB_BASE_REF: "main", GITHUB_ACTOR: owner.login, GITHUB_ACTOR_ID: String(owner.id),
    GITHUB_TRIGGERING_ACTOR: owner.login,
  };
  const reads = new Map([
    ["/branches/main", { name: "main", protected: true, commit: { sha: BASE } }],
    ["/pulls/395", pull],
    ["/pulls/395/reviews/850", providerReview],
    ["/git/commits/" + merge, { sha: merge, tree: { sha: tree }, parents: [{ sha: BASE }, { sha: head }] }],
    ["/git/commits/" + head, { sha: head, tree: { sha: tree } }],
  ]);
  const result = {};
  const rows = new Map([[reservationPath, plan], ["first-main-qualification/review-" + plan.reviewDigest + ".json", review]]);
  for (const [kind, role] of Object.entries(roles)) {
    const id = plan.runs[kind];
    const run = { id: Number(id), run_attempt: 1, workflow_id: role.workflowId, check_suite_id: Number(id) + 600,
      path: role.workflow, event: "pull_request", head_branch: BRANCH, head_sha: head,
      actor: owner, triggering_actor: owner, repository: repo, head_repository: repo, pull_requests: [pull],
      status: "in_progress", conclusion: null };
    const job = { id: Number(id) + 500, name: role.job, run_id: Number(id), run_attempt: 1, head_sha: head,
      runner_id: 100, labels: ["ubuntu-latest"], status: "in_progress", conclusion: null };
    const claim = { version: 1, role: kind, planDigest: c.hash(plan), environment: role.environment,
      runnerMs: role.timeoutMinutes * 60_000 + 300999, runId: id, runAttempt: 1, checkSuiteId: run.check_suite_id,
      jobId: job.id, deploymentId: 300, deploymentStatusId: 400, authorizationSource: "github-rest" };
    reads.set("/actions/runs/" + id, run);
    reads.set("/actions/runs/" + id + "/attempts/1", run);
    reads.set("/actions/runs/" + id + "/attempts/1/jobs?per_page=100", { total_count: 1, jobs: [job] });
    reads.set("/actions/runs/" + id + "/artifacts?per_page=100", { total_count: 0, artifacts: [] });
    reads.set("/contents/" + role.workflow + "?ref=" + merge,
      { type: "file", path: role.workflow, sha: plan.workflows[kind] });
    rows.set(claimPath(kind, id), claim);
    result[kind] = { run, job, claim };
  }
  const api = { async request(method, path) {
    assert.equal(method, "GET");
    assert.ok(reads.has(path.slice(ROOT.length)), path);
    return reads.get(path.slice(ROOT.length));
  }, async readPage(path) { return { value: await this.request("GET", path), link: null }; } };
  let finalRef = snapshot.ref;
  const now = () => Date.parse("2026-12-10T08:30:00Z");
  let saved = 0;
  const store = { now, read: async () => ({ ...snapshot, ref: finalRef }), async readJson(path, _ref, digest) {
    const row = rows.get(path);
    if (!row) throw Object.assign(new Error("Missing record"), { status: 404 });
    if (digest) assert.equal(c.hash(row), digest);
    return row;
  }, async save(_state, records, parent, options = {}) {
    await options.beforeRef?.();
    assert.equal(parent, finalRef);
    for (const [file, content] of Object.entries(records)) rows.set(file, JSON.parse(content));
    finalRef = (++saved).toString(16).padStart(40, "0");
    return finalRef;
  } };
  return {
    ...result, plan, snapshot, independentReview: review, providerReview, rows, reads, store, api, owner,
    run: (kind, changes = {}) => authorizeRecoveryQualification({
      kind, api, store, event, now: () => Date.parse("2026-12-10T08:30:00Z"),
      env: { ...env, GITHUB_JOB: roles[kind].key, GITHUB_RUN_ID: plan.runs[kind], ...changes },
    }),
    passVerify() {
      Object.assign(result.verify.run, { status: "completed", conclusion: "success" });
      Object.assign(result.verify.job, {
        status: "completed", conclusion: "success", started_at: "2026-12-10T08:00:00Z",
        completed_at: "2026-12-10T08:15:00Z", steps: [
          "Verify the live ledger before running candidate code", "Require current runner-time admission",
          "Smoke-test actual discovery image and browser login without AI", "API and browser regression tests without cloud recording",
        ].map(name => ({ name, status: "completed", conclusion: "success" })),
      });
    },
    moveLedger: () => { finalRef = "a".repeat(40); },
  };
}

test("the budget release uses only its pinned CI and review workflows and boots from a stopped, quiet ledger", async () => {
  const { BUDGET_RELEASE_BASE, BUDGET_RELEASE_BRANCH, FOLLOW_UP_CAP_MS, budgetReleasePath,
    loadQualification, validPlan, qualificationQuiescent, durableApprovalScope } =
    require("../factory/recovery-pr-qualification.cjs");
  const { BUDGET_RELEASE_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const f = fixture();
  const plan = { ...f.plan, version: 11, base: BUDGET_RELEASE_BASE,
    approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows: { verify: BUDGET_RELEASE_CI_WORKFLOW_BLOB, review: BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } };
  assert.equal(BUDGET_RELEASE_BRANCH, "codex/factory-claude-run-budget");
  assert.equal(validPlan(plan, f.store.now()), true);
  assert.equal(validPlan({ ...plan, version: 10 }, f.store.now()), false);
  assert.equal(validPlan({ ...plan, workflows: f.plan.workflows }, f.store.now()), false);
  assert.equal(qualificationQuiescent(f.snapshot, BUDGET_RELEASE_BASE), true);
  assert.equal(qualificationQuiescent({ ...f.snapshot, state: { ...f.snapshot.state, stopped: false } }, BUDGET_RELEASE_BASE), false);
  assert.equal(qualificationQuiescent({ ...f.snapshot, state: { ...f.snapshot.state, meteredCompletion: {} } }, BUDGET_RELEASE_BASE), false);
  f.rows.set(budgetReleasePath, plan);
  assert.equal(await loadQualification(f.store, f.snapshot.ref, f.store.now(), { planDigest: c.hash(plan) }), plan);
  const pull = { changed_files: 1 };
  assert.equal(await durableApprovalScope(async () => [
    { filename: "scripts/factory/ticket-usage-comment.cjs", status: "added" },
  ], plan, pull), true);
  assert.equal(await durableApprovalScope(async () => [
    { filename: "src/App.tsx", status: "modified" },
  ], plan, pull), false);
});

test("the durable approval gets one same-PR retry under the original whole cap", () => {
  const { validDurableApprovalRetry, FOLLOW_UP_CAP_MS, PICKUP_TOTAL_CAP_MS, runnerMs,
    DURABLE_APPROVAL_RETRY_MAIN_MINUTES, DURABLE_APPROVAL_FAILED_PLAN_DIGEST } =
    require("../factory/recovery-pr-qualification.cjs");
  const { DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const first = require("./helpers/frozen-triage-recovery-fixture.cjs").failedDurableApprovalPlan();
  assert.equal(c.hash(first), DURABLE_APPROVAL_FAILED_PLAN_DIGEST);
  const failed = { version: 1, planDigest: c.hash(first), pull: first.pull, head: first.head, actualRunnerMs: 681999,
    verify: { runId: first.runs.verify, runAttempt: 1, checkSuiteId: 300, jobId: 149516996977, runnerMs: 681999,
      evidenceDigest: "a".repeat(64) },
    review: { runId: first.runs.review, jobId: 149516999735, runnerMs: 0, evidenceDigest: "b".repeat(64) } };
  const retry = { ...fixture(true).plan, version: 10, pull: first.pull, base: first.base, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows: { ...first.workflows, verify: DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB }, failedDigest: c.hash(failed) };
  const max = retry.approvedRunnerMs + runnerMs({ timeoutMinutes: DURABLE_APPROVAL_RETRY_MAIN_MINUTES });
  assert.equal(PICKUP_TOTAL_CAP_MS - failed.actualRunnerMs - max, 38_001);
  assert.equal(validDurableApprovalRetry(retry, first, failed), true);
  assert.equal(validDurableApprovalRetry({ ...retry, pull: 401 }, first, failed), false);
  assert.equal(validDurableApprovalRetry({ ...retry, head: first.head }, first, failed), false);
  assert.equal(validDurableApprovalRetry({ ...retry, runs: first.runs }, first, failed), false);
  assert.equal(validDurableApprovalRetry({ ...retry, workflows: first.workflows }, first, failed), false);
  const reviewed = { ...failed, review: { ...failed.review, runnerMs: 1 } };
  assert.equal(validDurableApprovalRetry({ ...retry, failedDigest: c.hash(reviewed) }, first, reviewed), false);
});

test("the pinned maintenance verify uses one claimed runner within the maintenance action quota", async () => {
  const f = fixture();
  assert.equal(CAP_MS, 4_321_998);
  assert.deepEqual(await f.run("verify"), { ok: true, runId: "211" });
  assert.equal((await f.run("verify", { GITHUB_RUN_ATTEMPT: "2" })).reason, "HOLD_QUALIFICATION_CONTEXT");
  assert.equal((await f.run("verify", { FACTORY_DEPLOYMENT_HOLD: "false" })).ok, false);
  f.verify.job.id++;
  assert.equal((await f.run("verify")).reason, "HOLD_QUALIFICATION_EVIDENCE");
  f.verify.job.id--;
  f.snapshot.state.stopped = false;
  assert.equal((await f.run("verify")).reason, "HOLD_QUALIFICATION_STOP");
});

test("failed verify remains chargeable after expiry and only a runnerless cancelled review permits a retry", async () => {
  const f = fixture();
  const { settleFailedQualification } = require("../factory/recovery-pr-qualification-host.cjs");
  const { failedPath, FIRST_CI_WORKFLOW_BLOB } = require("../factory/recovery-pr-qualification.cjs");
  f.plan.workflows.verify = FIRST_CI_WORKFLOW_BLOB;
  f.reads.get("/contents/" + roles.verify.workflow + "?ref=" + f.plan.merge).sha = FIRST_CI_WORKFLOW_BLOB;
  f.plan.expiresAt = "2026-12-10T08:29:00.000Z";
  f.verify.claim.planDigest = c.hash(f.plan);
  f.passVerify();
  f.verify.run.conclusion = f.verify.job.conclusion = "failure";
  f.verify.job.completed_at = "2026-12-10T08:12:10Z";
  Object.assign(f.review.run, { status: "completed", conclusion: "cancelled" });
  Object.assign(f.review.job, { status: "completed", conclusion: "cancelled", runner_id: 0,
    runner_group_id: 0, runner_name: "", runner_group_name: "", steps: [] });
  f.reads.set("/actions/cache/usage", { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 });
  const settle = () => settleFailedQualification({ store: f.store, api: f.api, expectedPlanDigest: c.hash(f.plan) });
  assert.equal((await settle()).ok, false, "a review claim could have allocated a runner");
  f.rows.delete(claimPath("review", "212"));
  f.review.job.runner_id = 101;
  assert.equal((await settle()).ok, false);
  f.review.job.runner_id = 0;
  const result = await settle();
  assert.equal(result.receipt.actualRunnerMs, 730_999);
  assert.equal(result.receipt.review.runnerMs, 0);
  assert.deepEqual(f.rows.get(failedPath), result.receipt);
  assert.equal((await settle()).replayed, true);
});

test("one retry stays inside the first reservation and requires a distinct exact head and run IDs", async () => {
  const original = fixture();
  const retry = fixture(true);
  const { validRetry, RETRY_CAP_MS, FIRST_CI_WORKFLOW_BLOB } = require("../factory/recovery-pr-qualification.cjs");
  original.plan.workflows.verify = FIRST_CI_WORKFLOW_BLOB;
  const failed = { version: 1, planDigest: c.hash(original.plan), pull: original.plan.pull, head: original.plan.head,
    actualRunnerMs: 730_999, verify: { runId: "211", runnerMs: 730_999, evidenceDigest: "a".repeat(64) },
    review: { runId: "212", runnerMs: 0, evidenceDigest: "b".repeat(64) } };
  Object.assign(retry.plan, { version: 2, approvedRunnerMs: RETRY_CAP_MS, failedDigest: c.hash(failed) });
  const valid = () => validRetry(retry.plan, original.plan, failed, retry.store.now());
  assert.equal(RETRY_CAP_MS, 3_541_998);
  assert.equal(valid(), true);
  retry.plan.runs.verify = original.plan.runs.verify;
  assert.equal(valid(), false);
  retry.plan.runs.verify = "213";
  retry.plan.head = original.plan.head;
  assert.equal(valid(), false);
  retry.plan.head = "4".repeat(40);
  failed.actualRunnerMs = CAP_MS - RETRY_CAP_MS + 1;
  failed.verify.runnerMs = failed.actualRunnerMs;
  retry.plan.failedDigest = c.hash(failed);
  assert.equal(valid(), false);
});

test("the accounting follow-up spends only the leftover maintenance allowance", async () => {
  const { FOLLOW_UP_BASE, FOLLOW_UP_CAP_MS, followUpFunds, validPlan, planRole, runnerMs } =
    require("../factory/recovery-pr-qualification.cjs");
  const { CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const f = fixture(true);
  const plan = { ...f.plan, version: 3, base: FOLLOW_UP_BASE, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows: { verify: CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB, review: RECOVERY_WORKFLOW_BLOB } };
  assert.equal(validPlan(plan, f.store.now()), true);
  assert.equal(runnerMs(planRole(plan, "verify")), 2_100_999);
  assert.equal(FOLLOW_UP_CAP_MS, 2_701_998);
  const prior = { pull: 394, wholeRunnerCapMs: 4_321_998, wholeActualRunnerMs: 1_552_997 };
  const store = { readJson: async (path, ref, digest) => {
    assert.equal(path, "first-main-qualification/terminal-" + BASE + ".json");
    assert.equal(ref, f.snapshot.ref);
    assert.match(digest, /^[a-f0-9]{64}$/);
    return prior;
  } };
  assert.equal(await followUpFunds(store, f.snapshot.ref), true);
  prior.wholeActualRunnerMs += 67_004;
  assert.equal(await followUpFunds(store, f.snapshot.ref), false);
});

test("the durable-selector maintenance action is limited to one reviewed base and a measured quota", () => {
  const { DURABLE_BASE, FOLLOW_UP_CAP_MS, validPlan, planRole, runnerMs } = require("../factory/recovery-pr-qualification.cjs");
  const { COMBINED_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { DURABLE_RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const f = fixture(true);
  const plan = { ...f.plan, version: 4, base: DURABLE_BASE, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows: { verify: COMBINED_CI_WORKFLOW_BLOB, review: DURABLE_RECOVERY_WORKFLOW_BLOB } };
  assert.equal(validPlan(plan, f.store.now()), true);
  assert.equal(runnerMs(planRole(plan, "verify")) + runnerMs(planRole(plan, "review")), FOLLOW_UP_CAP_MS);
  assert.equal(validPlan({ ...plan, base: BASE }, f.store.now()), false);
  assert.equal(validPlan({ ...plan, approvedRunnerMs: FOLLOW_UP_CAP_MS + 1 }, f.store.now()), false);
});

test("the pickup maintenance PR uses its own exact base and caps verify separately from the protected push", () => {
  const { PICKUP_BASE, FOLLOW_UP_CAP_MS, validPlan, planRole, runnerMs } = require("../factory/recovery-pr-qualification.cjs");
  const { PICKUP_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { PICKUP_RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const f = fixture(true);
  const plan = { ...f.plan, version: 5, base: PICKUP_BASE, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows: { verify: PICKUP_CI_WORKFLOW_BLOB, review: PICKUP_RECOVERY_WORKFLOW_BLOB } };
  assert.equal(PICKUP_BASE, "bdd7c09ff3bda8a58f58d56c1cecd97218555fee");
  assert.equal(validPlan(plan, f.store.now()), true);
  assert.equal(runnerMs(planRole(plan, "verify")) + runnerMs(planRole(plan, "review")), FOLLOW_UP_CAP_MS);
  assert.equal(validPlan({ ...plan, base: BASE }, f.store.now()), false);
  assert.equal(validPlan({ ...plan, approvedRunnerMs: FOLLOW_UP_CAP_MS + 1 }, f.store.now()), false);
});

test("the pickup retry needs a measured failed first head and distinct runs on the same PR", () => {
  const { PICKUP_BASE, FOLLOW_UP_CAP_MS, validPickupRetry } = require("../factory/recovery-pr-qualification.cjs");
  const { PICKUP_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { PICKUP_RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const first = fixture();
  const next = fixture(true);
  const workflows = { verify: PICKUP_CI_WORKFLOW_BLOB, review: PICKUP_RECOVERY_WORKFLOW_BLOB };
  const plan = { ...first.plan, version: 5, base: PICKUP_BASE, approvedRunnerMs: FOLLOW_UP_CAP_MS, workflows };
  const failed = { version: 1, planDigest: c.hash(plan), pull: plan.pull, head: plan.head, actualRunnerMs: 650999,
    verify: { runId: "211", runAttempt: 1, checkSuiteId: 300, jobId: 400, runnerMs: 650999, evidenceDigest: "a".repeat(64) },
    review: { runId: "212", jobId: 401, runnerMs: 0, evidenceDigest: "b".repeat(64) } };
  const retry = { ...next.plan, version: 6, base: plan.base, approvedRunnerMs: FOLLOW_UP_CAP_MS, workflows,
    failedDigest: c.hash(failed) };
  assert.equal(validPickupRetry(retry, plan, failed, next.store.now()), true);
  assert.equal(validPickupRetry({ ...retry, pull: retry.pull + 1 }, plan, failed, next.store.now()), false);
  assert.equal(validPickupRetry({ ...retry, runs: { ...retry.runs, verify: "211" } }, plan, failed, next.store.now()), false);
  failed.review.runnerMs = 1;
  assert.equal(validPickupRetry({ ...retry, failedDigest: c.hash(failed) }, plan, failed, next.store.now()), false);
});

test("the required review succeeds only with exact independent evidence and real prior verify success", async () => {
  const f = fixture();
  assert.equal((await f.run("review")).reason, "HOLD_QUALIFICATION_VERIFY");
  f.passVerify();
  assert.deepEqual(await f.run("review"), { ok: true, runId: "212" });
  f.verify.job.steps[2].conclusion = "skipped";
  assert.equal((await f.run("review")).reason, "HOLD_QUALIFICATION_VERIFY");
  f.verify.job.steps[2].conclusion = "success";
  f.verify.job.completed_at = "2026-12-10T09:15:00Z";
  assert.equal((await f.run("review")).reason, "HOLD_QUALIFICATION_VERIFY");
  f.passVerify();
  f.providerReview.state = "DISMISSED";
  assert.equal((await f.run("review")).reason, "HOLD_QUALIFICATION_EVIDENCE");
  f.providerReview.state = "APPROVED";
  f.independentReview.head = "f".repeat(40);
  assert.equal((await f.run("review")).reason, "HOLD_QUALIFICATION_EVIDENCE");
});

test("the approved Codex review App can attest the exact tree without becoming a required check source", async () => {
  const f = fixture();
  const checkedAt = "2026-12-10T08:25:00Z";
  const { pull, base, head, tree } = f.plan;
  const subject = c.hash({ pull, base, head, tree });
  const evidence = { id: 865, head_sha: head, name: "Factory bootstrap independent review",
    status: "completed", conclusion: "success", external_id: "factory-recovery:" + subject,
    completed_at: checkedAt, app: { id: 6022589 } };
  const review = { ...f.independentReview, provider: "codex-check", reviewId: evidence.id,
    reviewerId: evidence.app.id, reviewer: "Codex independent review",
    evidenceDigest: c.hash({ id: evidence.id, app: evidence.app.id, head, subject,
      name: evidence.name, completedAt: checkedAt }) };
  f.reads.set("/check-runs/865", evidence);
  f.plan.reviewDigest = c.hash(review);
  f.rows.set("first-main-qualification/review-" + f.plan.reviewDigest + ".json", review);
  f.verify.claim.planDigest = c.hash(f.plan);
  assert.equal((await f.run("verify")).ok, true);
  evidence.app.id = 99;
  assert.equal((await f.run("verify")).reason, "HOLD_QUALIFICATION_EVIDENCE");
});

for (const [version, failVerify] of [[1], [2], [8], [9], [11], [11, true]])
  test(`the quota App records protected CI (version ${version}${failVerify ? ", failed verify" : ""})`, async () => {
  const retry = version === 2;
  const durableApproval = version === 9;
  const budgetRelease = version === 11;
  const triageRecovery = version >= 8;
  const f = fixture(retry);
  const { failedPath, retryPath, RETRY_CAP_MS } = require("../factory/recovery-pr-qualification.cjs");
  const { reserveQualification, approveQualification, settleQualification } =
    require("../factory/recovery-pr-qualification-host.cjs");
  f.rows.clear();
  let first, failed;
  if (retry) {
    first = fixture().plan;
    failed = { version: 1, planDigest: c.hash(first), pull: first.pull, head: first.head, actualRunnerMs: 730_999,
      verify: { runId: "211", runnerMs: 730_999, evidenceDigest: "a".repeat(64) },
      review: { runId: "212", runnerMs: 0, evidenceDigest: "b".repeat(64) } };
    f.rows.set(reservationPath, first);
    Object.assign(f.plan, { version: 2, failedDigest: c.hash(failed), approvedRunnerMs: RETRY_CAP_MS });
  }
  for (const [name, value] of Object.entries(settings)) f.reads.set("/actions/variables/" + name, { name, value });
  f.reads.set("/branches/main/protection/required_status_checks", { strict: true, checks: [
    { context: "verify", app_id: 15368 }, { context: "Factory review gate", app_id: 15368 },
  ] });
  f.reads.set("/actions/cache/usage", { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 });
  for (const [kind, role] of Object.entries(roles)) {
    f[kind].run.status = "waiting";
    Object.assign(f[kind].job, { status: "waiting", runner_id: null, runner_group_id: null,
      runner_name: null, runner_group_name: null, steps: [] });
    const [id, ruleId] = kind === "verify" ? [29289083488, 74884439] : [29289116929, 74884479];
    f.reads.set("/environments/" + role.environment, { id, name: role.environment, can_admins_bypass: false });
    f.reads.set("/environments/" + role.environment + "/deployment_protection_rules", {
      total_count: 1, custom_deployment_protection_rules: [{
        id: ruleId, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" },
      }],
    });
  }
  if (triageRecovery) {
    const { TRIAGE_RECOVERY_BASE, TRIAGE_RECOVERY_BRANCH, DURABLE_APPROVAL_BASE, DURABLE_APPROVAL_BRANCH,
      BUDGET_RELEASE_BASE, BUDGET_RELEASE_BRANCH,
      FOLLOW_UP_CAP_MS } = require("../factory/recovery-pr-qualification.cjs");
    const { TRIAGE_RECOVERY_CI_WORKFLOW_BLOB, DURABLE_APPROVAL_CI_WORKFLOW_BLOB, BUDGET_RELEASE_CI_WORKFLOW_BLOB } =
      require("../factory/native-ci-index.cjs");
    const { TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB, DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB, BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } =
      require("../factory/initial-review-check.cjs");
    const { triageRecoveryState, durableApprovalState } = require("./helpers/frozen-triage-recovery-fixture.cjs");
    const releaseBase = budgetRelease ? BUDGET_RELEASE_BASE : durableApproval ? DURABLE_APPROVAL_BASE : TRIAGE_RECOVERY_BASE;
    const branch = budgetRelease ? BUDGET_RELEASE_BRANCH : durableApproval ? DURABLE_APPROVAL_BRANCH : TRIAGE_RECOVERY_BRANCH;
    const workflows = budgetRelease
      ? { verify: BUDGET_RELEASE_CI_WORKFLOW_BLOB, review: BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } : durableApproval
      ? { verify: DURABLE_APPROVAL_CI_WORKFLOW_BLOB, review: DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB }
      : { verify: TRIAGE_RECOVERY_CI_WORKFLOW_BLOB, review: TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB };
    if (!budgetRelease) f.snapshot.state = durableApproval ? durableApprovalState() : triageRecoveryState();
    const pull = f.reads.get("/pulls/395");
    pull.head.ref = branch;
    pull.base.sha = releaseBase;
    f.reads.get("/branches/main").commit.sha = releaseBase;
    f.reads.get("/git/commits/" + f.plan.merge).parents[0].sha = releaseBase;
    Object.assign(f.plan, { version, base: releaseBase, approvedRunnerMs: FOLLOW_UP_CAP_MS, workflows });
    if (durableApproval || budgetRelease) {
      const fileNames = budgetRelease ? ["scripts/factory/ticket-usage-comment.cjs", "scripts/factory/resource-policy.cjs"] :
        ["scripts/factory/protected-job-claim.cjs", "scripts/factory/functional-finding.cjs"];
      pull.changed_files = fileNames.length;
      f.reads.set("/pulls/395/files?per_page=100", fileNames.map(filename => ({ filename, status: "modified" })));
    }
    for (const [kind, role] of Object.entries(roles)) {
      f[kind].run.head_branch = branch;
      f.reads.get("/contents/" + role.workflow + "?ref=" + f.plan.merge).sha = f.plan.workflows[kind];
    }
    const subject = c.hash({ pull: f.plan.pull, base: f.plan.base, head: f.plan.head, tree: f.plan.tree });
    const check = { id: 850, app: { id: 6022589 }, head_sha: f.plan.head, name: "Factory bootstrap independent review",
      status: "completed", conclusion: "success", external_id: "factory-recovery:" + subject, completed_at: "2026-12-10T08:25:00Z" };
    f.reads.set("/check-runs/850", check);
    Object.assign(f.independentReview, { base: releaseBase, provider: "codex-check", reviewerId: check.app.id,
      evidenceDigest: c.hash({ id: check.id, app: check.app.id, head: check.head_sha, subject, name: check.name,
        completedAt: check.completed_at }) });
    f.plan.reviewDigest = c.hash(f.independentReview);
  }
  const checkCost = () => true;
  const reserve = () => reserveQualification({
    store: f.store, api: f.api, plan: f.plan, review: f.independentReview, checkCost,
  });
  if (retry) {
    assert.equal((await reserve()).ok, false);
    f.rows.set(failedPath, failed);
  }
  if (triageRecovery) {
    const enabled = f.reads.get("/actions/variables/FACTORY_ENABLED");
    enabled.value = "true";
    assert.equal((await reserve()).ok, false);
    enabled.value = "false";
    f.reads.get("/check-runs/850").conclusion = "failure";
    assert.equal((await reserve()).ok, false);
    f.reads.get("/check-runs/850").conclusion = "success";
  }
  if (durableApproval || budgetRelease) {
    const files = f.reads.get("/pulls/395/files?per_page=100");
    const original = files[0].filename;
    files[0].filename = "src/App.tsx";
    assert.equal((await reserve()).ok, false);
    files[0].filename = original;
    files[0].previous_filename = "src/App.tsx";
    assert.equal((await reserve()).ok, false);
    delete files[0].previous_filename;
  }
  assert.equal((await reserve()).runnerMs, triageRecovery ? 2_701_998 : retry ? 3_541_998 : 4_321_998);
  if (retry) assert.deepEqual(f.rows.get(retryPath), f.plan);
  assert.equal((await reserve()).ok, false);
  const sent = [];
  const poll = async ({ scope, role, verify, claim, approve, readWaitingJob }) => {
    const observed = async () => {
      assert.equal((await readWaitingJob()).jobId, f[role].job.id);
      const proof = await verify({ deployment: { id: 300, sha: f.plan.merge, creator: f.owner,
        environment: roles[role].environment }, statusId: 400 });
      return proof && { ...proof, authorizationSource: "github-rest", deploymentStatusId: 400 };
    };
    const first = await observed();
    if (!first || !await claim(first)) return { status: 503 };
    assert.deepEqual(await observed(), first);
    await approve(scope.runPath + "/deployment_protection_rule", {
      environment_name: roles[role].environment, state: "approved",
    });
    return { status: 204 };
  };
  const approve = kind => approveQualification({
    store: f.store, api: f.api, kind, expectedPlanDigest: c.hash(f.plan), checkCost, poll,
    requestApproval: async (path, body) => sent.push({ path, body }),
  });
  assert.equal((await approve("review")).status, 503);
  assert.equal((await approve("verify")).status, 204);
  assert.equal((await approve("verify")).status, 503);
  assert.equal(sent.length, 1);
  assert.equal(f.rows.get(claimPath("verify", f.plan.runs.verify)).runnerMs,
    triageRecovery ? 2_100_999 : retry ? 2_940_999 : 3_720_999);
  f.verify.run.status = "in_progress";
  f.verify.job.status = "in_progress";
  f.verify.job.runner_id = 100;
  if (triageRecovery) Object.assign(f.verify.job, { runner_group_id: 0, runner_group_name: "GitHub Actions" });
  assert.deepEqual(await f.run("verify", triageRecovery ? { GITHUB_HEAD_REF: f.verify.run.head_branch } : {}),
    { ok: true, runId: f.plan.runs.verify });
  f.passVerify();
  if (failVerify) {
    const { settleFailedQualification } = require("../factory/recovery-pr-qualification-host.cjs");
    const { budgetReleaseFailedPath, loadQualification } = require("../factory/recovery-pr-qualification.cjs");
    f.verify.run.conclusion = f.verify.job.conclusion = "failure";
    assert.equal((await approve("review")).status, 503);
    Object.assign(f.review.run, { status: "completed", conclusion: "cancelled" });
    Object.assign(f.review.job, { status: "completed", conclusion: "cancelled" });
    const planDigest = c.hash(f.plan);
    const settle = () => settleFailedQualification({ store: f.store, api: f.api, expectedPlanDigest: planDigest });
    const failed = await settle();
    assert.equal(failed.receipt.actualRunnerMs, 900_999);
    assert.equal(failed.receipt.review.runnerMs, 0);
    assert.deepEqual(f.rows.get(budgetReleaseFailedPath), failed.receipt);
    assert.equal((await settle()).replayed, true);
    assert.equal(await loadQualification(f.store, (await f.store.read()).ref, f.store.now(), { planDigest }), null);
    assert.equal((await reserve()).ok, false);
    return;
  }
  assert.equal((await approve("review")).status, 204);
  assert.equal(sent.length, 2);
  assert.equal(f.rows.get(claimPath("review", f.plan.runs.review)).runnerMs, 600_999);
  const settle = () => settleQualification({ store: f.store, api: f.api, expectedPlanDigest: c.hash(f.plan) });
  assert.equal((await settle()).reason, "HOLD_QUALIFICATION_TERMINAL");
  Object.assign(f.review.run, { status: "completed", conclusion: "success" });
  Object.assign(f.review.job, {
    runner_id: 101, status: "completed", conclusion: "success", started_at: "2026-12-10T08:17:00.000Z",
    completed_at: "2026-12-10T08:17:10.000Z", steps: [{
      name: "Verify the exact recovery PR's native CI and independent review", status: "completed", conclusion: "success",
    }],
  });
  if (triageRecovery) Object.assign(f.review.job, { runner_group_id: 0, runner_group_name: "GitHub Actions" });
  const settled = await settle();
  assert.equal(settled.receipt.actualRunnerMs, 910_999);
  if (triageRecovery) {
    const { qualificationTerminalPath } = require("../factory/recovery-pr-qualification.cjs");
    const saved = f.rows.get(qualificationTerminalPath(f.plan.base));
    assert.deepEqual(settled.receipt, saved);
    assert.equal(saved.wholeRunnerCapMs, 6_422_997);
    assert.equal(saved.wholeActualRunnerMs, 910_999);
  }
  if (retry) {
    assert.equal(settled.receipt.wholeActualRunnerMs, 1_641_998);
    assert.equal(settled.receipt.wholeRunnerCapMs, 4_321_998);
  }
  assert.equal((await settle()).replayed, true);
});
