const assert = require("node:assert/strict");
const { test } = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { COMBINED_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
const { RECOVERY_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
const { BASE, BRANCH, roles, CAP_MS, reservationPath, claimPath, authorizeRecoveryQualification, settings } =
  require("../factory/recovery-pr-qualification.cjs");

function fixture() {
  const repo = { id: 1453935262, full_name: ROOT.slice(7), private: false };
  const owner = { type: "User", id: 101267861, login: "haideearus" };
  const [head, merge, tree] = ["1", "2", "3"].map(char => char.repeat(40));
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
    workflows: { verify: COMBINED_CI_WORKFLOW_BLOB, review: RECOVERY_WORKFLOW_BLOB },
    runs: { verify: "211", review: "212" },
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

test("the quota App backend reserves once and approves the native review only after verified CI", async () => {
  const f = fixture();
  const { reserveQualification, approveQualification, settleQualification } =
    require("../factory/recovery-pr-qualification-host.cjs");
  f.rows.clear();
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
  const checkCost = () => true;
  const reserve = () => reserveQualification({
    store: f.store, api: f.api, plan: f.plan, review: f.independentReview, checkCost,
  });
  assert.equal((await reserve()).runnerMs, 4_321_998);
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
  f.verify.job.runner_id = 100;
  f.passVerify();
  assert.equal((await approve("review")).status, 204);
  assert.equal(sent.length, 2);
  assert.equal(f.rows.get(claimPath("review", "212")).runnerMs, 600_999);
  const settle = () => settleQualification({ store: f.store, api: f.api, expectedPlanDigest: c.hash(f.plan) });
  assert.equal((await settle()).reason, "HOLD_QUALIFICATION_TERMINAL");
  Object.assign(f.review.run, { status: "completed", conclusion: "success" });
  Object.assign(f.review.job, {
    runner_id: 101, status: "completed", conclusion: "success", started_at: "2026-12-10T08:17:00.000Z",
    completed_at: "2026-12-10T08:17:10.000Z", steps: [{
      name: "Verify the exact recovery PR's native CI and independent review", status: "completed", conclusion: "success",
    }],
  });
  const settled = await settle();
  assert.equal(settled.receipt.actualRunnerMs, 910_999);
  assert.equal((await settle()).replayed, true);
});
