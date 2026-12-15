const assert = require("node:assert/strict");
const { test } = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const qualification = require("../factory/recovery-pr-qualification.cjs");
const main = require("../factory/recovery-pr-qualification-main.cjs");
const { triageRecoveryState, durableApprovalState, failedDurableApprovalPlan } = require("./helpers/frozen-triage-recovery-fixture.cjs");
const { PICKUP_RECOVERY_WORKFLOW_BLOB, SUCCESSOR_RECOVERY_WORKFLOW_BLOB, TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB,
  DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB, BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
const { CI_WORKFLOW, PICKUP_CI_WORKFLOW_BLOB, SUCCESSOR_CI_WORKFLOW_BLOB, TRIAGE_RECOVERY_CI_WORKFLOW_BLOB,
  DURABLE_APPROVAL_CI_WORKFLOW_BLOB, DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB,
  BUDGET_RELEASE_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");

function fixture({ failedMs = 0, prUsageMs = 200_000, successor = false, triageRecovery = false,
  durableApproval = false, budgetRelease = false } = {}) {
  const { FOLLOW_UP_CAP_MS, PICKUP_TOTAL_CAP_MS, qualificationTerminalPath } = qualification;
  const approvalRetry = durableApproval && failedMs > 0;
  const base = budgetRelease ? qualification.BUDGET_RELEASE_BASE : durableApproval ? qualification.DURABLE_APPROVAL_BASE :
    triageRecovery ? qualification.TRIAGE_RECOVERY_BASE :
    successor ? qualification.SUCCESSOR_BASE : qualification.PICKUP_BASE;
  const branch = budgetRelease ? qualification.BUDGET_RELEASE_BRANCH : durableApproval ? qualification.DURABLE_APPROVAL_BRANCH :
    triageRecovery ? qualification.TRIAGE_RECOVERY_BRANCH :
    successor ? qualification.SUCCESSOR_BRANCH : qualification.PICKUP_BRANCH;
  const workflows = budgetRelease ? { verify: BUDGET_RELEASE_CI_WORKFLOW_BLOB, review: BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } :
    durableApproval ? { verify: approvalRetry ? DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB : DURABLE_APPROVAL_CI_WORKFLOW_BLOB,
    review: DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB } :
    triageRecovery ? { verify: TRIAGE_RECOVERY_CI_WORKFLOW_BLOB, review: TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB } :
    successor ? { verify: SUCCESSOR_CI_WORKFLOW_BLOB, review: SUCCESSOR_RECOVERY_WORKFLOW_BLOB } :
      { verify: PICKUP_CI_WORKFLOW_BLOB, review: PICKUP_RECOVERY_WORKFLOW_BLOB };
  const prPath = budgetRelease ? qualification.budgetReleasePath : durableApproval ? qualification.durableApprovalPath :
    triageRecovery ? qualification.triageRecoveryPath :
    successor ? qualification.successorPath : qualification.pickupPath;
  const { planPath, terminalPath } = main.mainPaths(base);
  const repo = { id: 1453935262, full_name: ROOT.slice(7), private: false };
  const owner = { type: "User", id: 101267861, login: "haideearus" };
  const actor = { type: "Bot", id: 356310548, login: "haideearus-software-factory[bot]" };
  const [prHead, merge, tree, head, ref] = ["1", "2", "3", "4", "5"].map(value => value.repeat(40));
  const pull = approvalRetry ? 400 : 397;
  const subject = c.hash({ pull, base, head: prHead, tree });
  const providerReview = { id: 150, app: { id: 6022589 }, head_sha: prHead, name: "Factory bootstrap independent review",
    status: "completed", conclusion: "success", external_id: "factory-recovery:" + subject,
    completed_at: "2026-12-10T08:18:00Z" };
  const review = { version: 1, outcome: "passed", pull, base, head: prHead, tree, provider: "codex-check",
    reviewId: 150, reviewerId: 6022589, reviewer: "independent-reviewer", reviewedAt: "2026-12-10T08:18:00.000Z",
    evidenceDigest: c.hash({ id: 150, app: 6022589, head: prHead, subject, name: providerReview.name,
      completedAt: providerReview.completed_at }) };
  const pr = { version: budgetRelease ? 11 : durableApproval ? 9 : triageRecovery ? 8 : successor ? 7 : 5, pull, base, head: prHead, merge, tree, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    workflows,
    runs: { verify: "201", review: "202" }, reviewDigest: c.hash(review), expiresAt: "2026-12-10T09:00:00.000Z" };
  const usage = (runId, runnerMs) => ({ runId, runAttempt: 1, jobId: Number(runId) + 10,
    checkSuiteId: Number(runId) + 20, runnerMs, evidenceDigest: "a".repeat(64) });
  const first = approvalRetry ? failedDurableApprovalPlan() : failedMs ? { ...pr, head: "7".repeat(40), merge: "8".repeat(40), tree: "9".repeat(40),
    runs: { verify: "198", review: "199" } } : pr;
  const failed = failedMs ? { version: 1, planDigest: c.hash(first), pull, head: first.head, actualRunnerMs: failedMs,
    verify: usage(first.runs.verify, failedMs), review: { runId: first.runs.review, jobId: 209, runnerMs: 0, evidenceDigest: "b".repeat(64) } } : null;
  if (failed) Object.assign(pr, { version: approvalRetry ? 10 : 6, failedDigest: c.hash(failed) });
  const prReceipt = { version: 1, planDigest: c.hash(pr), pull, head: prHead, approvedRunnerMs: FOLLOW_UP_CAP_MS,
    actualRunnerMs: prUsageMs, wholeRunnerCapMs: failed || successor || triageRecovery || durableApproval || budgetRelease ? PICKUP_TOTAL_CAP_MS : FOLLOW_UP_CAP_MS,
    wholeActualRunnerMs: prUsageMs + failedMs,
    checks: { verify: usage("201", prUsageMs - 50_000), review: usage("202", 50_000) } };
  const plan = { version: 1, head, pull, runId: "203", qualificationDigest: c.hash(pr),
    prSettlementDigest: c.hash(prReceipt), expiresAt: "2026-12-10T10:00:00.000Z" };
  const providerPull = { number: pull, state: "closed", draft: false, merged: true, merged_by: actor, user: owner,
    merged_at: "2026-12-10T08:23:00Z", merge_commit_sha: head,
    base: { ref: "main", sha: base, repo }, head: { ref: branch, sha: prHead, repo } };
  const run = { id: 203, run_attempt: 1, check_suite_id: 223, workflow_id: 414781558, event: "push",
    path: CI_WORKFLOW, head_branch: "main", head_sha: head, actor, triggering_actor: actor,
    repository: repo, head_repository: repo, status: "in_progress", conclusion: null, created_at: "2026-12-10T08:25:00Z" };
  const job = { id: 213, name: "verify", run_id: 203, run_attempt: 1, head_sha: head, runner_id: 100,
    runner_group_id: 0, runner_name: "GitHub Actions 100", runner_group_name: "GitHub Actions", labels: ["ubuntu-latest"],
    status: "in_progress", conclusion: null };
  const claim = { version: 1, claimId: "2a27ba1d-7a29-4df9-82cc-49225f7109b6", role: "main",
    planDigest: c.hash(plan), environment: qualification.roles.verify.environment,
    runnerMs: approvalRetry ? 3_000_999 : qualification.runnerMs(qualification.roles.verify), runId: "203", runAttempt: 1, checkSuiteId: 223,
    head, merge: head, jobId: 213, deploymentId: 300, deploymentStatusId: 400, authorizationSource: "github-rest" };
  const records = new Map([
    [planPath, plan], [prPath, first],
    [qualificationTerminalPath(base), prReceipt],
    ["first-main-qualification/review-" + pr.reviewDigest + ".json", review],
    [qualification.claimPath("main", "203"), claim],
  ]);
  if (failed) {
    records.set(approvalRetry ? qualification.durableApprovalFailedPath : qualification.pickupFailedPath, failed);
    records.set(approvalRetry ? qualification.durableApprovalRetryPath : qualification.pickupRetryPath, pr);
  }
  const gitMain = { name: "main", protected: true, commit: { sha: head } };
  const landed = { sha: head, tree: { sha: tree }, parents: [{ sha: base }] };
  const reads = new Map([
    ["/branches/main", gitMain], ["/pulls/" + pull, providerPull], ["/check-runs/150", providerReview],
    ["/git/commits/" + head, landed], ["/actions/runs/203", run], ["/actions/runs/203/attempts/1", run],
    ["/actions/runs/203/attempts/1/jobs?per_page=100", { total_count: 1, jobs: [job] }],
    ["/contents/" + CI_WORKFLOW + "?ref=" + head, { type: "file", path: CI_WORKFLOW, sha: workflows.verify }],
    ["/actions/runs/203/artifacts?per_page=100", { total_count: 0, artifacts: [] }],
    ["/actions/cache/usage", { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 }],
  ]);
  if (durableApproval || budgetRelease) {
    providerPull.changed_files = 2;
    reads.set("/pulls/" + pull + "/files?per_page=100", [
      { filename: budgetRelease ? "scripts/factory/ticket-usage-comment.cjs" : "scripts/factory/protected-job-claim.cjs", status: "modified" },
      { filename: budgetRelease ? "scripts/factory/resource-policy.cjs" : "scripts/factory/functional-finding.cjs", status: "modified" },
    ]);
  }
  const state = durableApproval ? durableApprovalState() :
    triageRecovery ? triageRecoveryState() : { stopped: !successor, activeTickets: {} };
  const snapshot = { legacy: false, ref, state };
  if (successor) {
    const { lifecycleId, digest, mutationDigest, stageGrantId, companionGrantId } = qualification.frozenClaim;
    Object.assign(snapshot.state, { sources: { "issue:373": lifecycleId }, lifecycleIndex: { [lifecycleId]: { digest } },
      mutations: { ["stage-claim:" + c.hash(stageGrantId)]: { lifecycleId, digest: mutationDigest, operation: "update" } },
      stageIntent: { lifecycleId, grantId: stageGrantId, phase: "triage" },
      meteredCompletion: { lifecycleId, stageGrantId, grantId: companionGrantId, dispatch: null } });
  }
  const store = { now: () => Date.parse("2026-12-10T08:30:00Z"), read: async () => snapshot,
    readJson: async (path, _ref, digest) => {
      assert.equal(_ref, snapshot.ref);
      if (!records.has(path)) throw Object.assign(new Error("Missing record"), { status: 404 });
      const record = records.get(path);
      if (digest) assert.equal(c.hash(record), digest);
      return record;
    }, save: async (state, writes, expectedRef, options) => {
      assert.equal(state, snapshot.state);
      await options?.beforeRef?.();
      assert.equal(expectedRef, snapshot.ref);
      for (const [path, content] of Object.entries(writes)) records.set(path, JSON.parse(content));
      snapshot.ref = "6".repeat(40);
      return snapshot.ref;
    } };
  const get = async path => {
    assert.ok(reads.has(path), path);
    return reads.get(path);
  };
  const api = { request: async (method, path) => {
    assert.equal(method, "GET");
    assert.ok(path.startsWith(ROOT));
    return get(path.slice(ROOT.length));
  }, readPage: async path => ({ value: await get(path.slice(ROOT.length)), link: null }) };
  const event = { before: base, after: head, ref: "refs/heads/main", forced: false, repository: repo, sender: actor };
  const env = { ...qualification.settings, GITHUB_SHA: head, GITHUB_WORKFLOW_SHA: head, GITHUB_RUN_ID: "203",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_JOB: "verify", GITHUB_REPOSITORY: repo.full_name,
    GITHUB_REPOSITORY_ID: String(repo.id), GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main",
    GITHUB_ACTOR: actor.login, GITHUB_ACTOR_ID: String(actor.id), GITHUB_TRIGGERING_ACTOR: actor.login };
  return { run, job, claim, gitMain, landed, plan, snapshot, store, api, get, records, reads, head,
    authorize: (override = {}) => main.authorizePickupMaintenanceMain({ env, event: { ...event, ...override }, api, store }),
    settle: () => main.settlePickupMaintenanceMain({ store, api, base, expectedPlanDigest: c.hash(plan) }),
    read: (receiptDigest) => main.readPickupMaintenanceMain({ store, snapshot, get, head, base, receiptDigest }),
    terminalPath,
    pass() {
      Object.assign(run, { status: "completed", conclusion: "success" });
      Object.assign(job, { status: "completed", conclusion: "success", started_at: "2026-12-10T08:25:00Z",
        completed_at: "2026-12-10T08:44:00Z", steps: [
          "Verify the live ledger before running candidate code", "Require current runner-time admission",
          "Smoke-test actual discovery image and browser login without AI", "API and browser regression tests without cloud recording",
        ].map(name => ({ name, status: "completed", conclusion: "success" })) });
    },
  };
}

test("the budget release settles an exact first-main check under the same whole maintenance allowance", async () => {
  const f = fixture({ budgetRelease: true });
  assert.equal((await f.authorize()).ok, true);
  assert.equal((await f.authorize({ before: qualification.DURABLE_APPROVAL_BASE })).ok, false);
  f.snapshot.state.stopped = false;
  assert.equal((await f.authorize()).reason, "HOLD_QUALIFICATION_STOP");
  f.snapshot.state.stopped = true;
  f.pass();
  const landed = await f.settle();
  assert.equal(landed.ok, true);
  assert.equal(landed.receipt.wholeRunnerCapMs, qualification.PICKUP_TOTAL_CAP_MS);
  assert.equal(landed.receipt.wholeActualRunnerMs, 1_340_999);
  assert.equal((await f.read(c.hash(landed.receipt))).head, f.head);
});

test("the successor release uses only the frozen pair and its own settled qualification receipt", async () => {
  const f = fixture({ successor: true });
  assert.equal((await f.authorize()).ok, true);
  assert.equal(qualification.qualificationQuiescent(f.snapshot, qualification.PICKUP_BASE), false);
  f.snapshot.state.stopped = true;
  assert.equal((await f.authorize()).reason, "HOLD_QUALIFICATION_STOP");
  f.snapshot.state.stopped = false;
  f.snapshot.state.stageIntent.dispatch = { nonce: "already-armed" };
  assert.equal((await f.authorize()).reason, "HOLD_QUALIFICATION_STOP");
  delete f.snapshot.state.stageIntent.dispatch;
  f.pass();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(f.records.has(main.pickupMainTerminalPath), false);
  assert.equal(await f.read(), null);
  assert.equal(await f.read(c.hash("wrong terminal receipt")), null);
  assert.equal((await f.read(c.hash(settled.receipt))).runId, "203");
  f.reads.get("/check-runs/150").conclusion = "failure";
  assert.equal(await f.read(c.hash(settled.receipt)), null);
});

test("the triage recovery gates keep the exact bound failure and unarmed companion", () => {
  const base = "89ec8f58145f301054a05d050dbe39ed3ac83b6e";
  const state = triageRecoveryState();
  const id = state.sources["issue:373"];
  const names = Object.keys(state.mutations);
  const view = { legacy: false, state, ref: "f64dbc1169e936256f451fa3f83c0da8b887f172" };
  assert.equal(qualification.qualificationQuiescent(view, base), true);
  assert.equal(qualification.qualificationQuiescent({ ...view, ref: "a".repeat(40) }, base), true);
  for (const drift of [
    draft => { draft.stopped = true; },
    draft => { draft.stageIntent = { lifecycleId: id }; },
    draft => { draft.activeTickets[id].runAttempt = 2; },
    draft => { draft.activeTickets[id].dispatch.nonce = "b".repeat(64); },
    draft => { draft.activeTickets.other = {}; },
    draft => { draft.lifecycleIndex[id].digest = "b".repeat(64); },
    draft => { draft.meteredCompletion.dispatch = {}; },
    draft => { draft.meteredCompletion.attempt = 3; },
    draft => { draft.mutations[names[0]].digest = "b".repeat(64); },
    draft => { delete draft.mutations[names[1]]; },
    draft => { draft.mutations[names[2]].path = "mutations/moved.json"; },
  ]) {
    const changed = structuredClone(state);
    drift(changed);
    assert.equal(qualification.qualificationQuiescent({ ...view, state: changed }, base), false);
  }
  assert.equal(qualification.qualificationQuiescent(view, qualification.SUCCESSOR_BASE), false);
});

test("the prior successor qualification remains read-only history with its exact receipt after main advances", async () => {
  const f = fixture({ successor: true });
  f.pass();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  f.gitMain.commit.sha = "a".repeat(40);
  const args = { store: f.store, snapshot: f.snapshot, get: f.get, head: f.head,
    base: qualification.SUCCESSOR_BASE, receiptDigest: c.hash(settled.receipt) };
  assert.equal(await main.readPickupMaintenanceMain(args), null);
  const historical = { ...args, historical: true };
  assert.equal((await main.readPickupMaintenanceMain(historical))?.runId, "203");
  assert.equal(await main.readPickupMaintenanceMain({ ...historical, receiptDigest: undefined }), null);
  f.gitMain.protected = false;
  assert.equal(await main.readPickupMaintenanceMain(historical), null);
});

test("the triage recovery main job requires its exact PR and settles under the original maintenance cap", async () => {
  const f = fixture({ triageRecovery: true });
  assert.deepEqual(await f.authorize(), { ok: true, runId: "203" });
  const pr = f.reads.get("/pulls/" + f.plan.pull);
  pr.head.ref = qualification.SUCCESSOR_BRANCH;
  assert.equal((await f.authorize()).ok, false);
  pr.head.ref = "codex/factory-triage-recovery";
  const before = structuredClone(f.snapshot.state);
  f.pass();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(settled.receipt.wholeRunnerCapMs, 6_422_997);
  assert.equal(settled.receipt.wholeActualRunnerMs, 1_340_999);
  assert.deepEqual(f.snapshot.state, before);
  assert.equal(f.records.has(main.mainPaths(qualification.SUCCESSOR_BASE).terminalPath), false);
  assert.equal(await f.read(), null);
  assert.equal((await f.read(c.hash(settled.receipt)))?.runId, "203");
});

test("the durable approval gate accepts only the completed scoped triage state", () => {
  const base = "cad9a78e4a2f8fd3c47f6b073f7acd8759696f96";
  const state = durableApprovalState();
  const id = state.sources["issue:373"];
  const [release, transfer] = Object.keys(state.mutations);
  const snapshot = { legacy: false, ref: "8c029871d5ad076c3109ef5073960f0e408324f1", state };
  assert.equal(qualification.qualificationQuiescent(snapshot, base), true);
  assert.equal(qualification.qualificationQuiescent({ ...snapshot, ref: "a".repeat(40) }, base), true);
  for (const drift of [
    draft => { draft.stopped = true; },
    draft => { draft.stageIntent = { lifecycleId: id }; },
    draft => { draft.activeTickets[id] = {}; },
    draft => { draft.meteredCompletion = { lifecycleId: id }; },
    draft => { draft.lifecycleIndex[id].digest = "8".repeat(64); },
    draft => { draft.mutations[release].path = "mutations/moved.json"; },
    draft => { delete draft.mutations[transfer]; },
  ]) {
    const changed = structuredClone(state);
    drift(changed);
    assert.equal(qualification.qualificationQuiescent({ ...snapshot, state: changed }, base), false);
  }
  assert.equal(qualification.qualificationQuiescent(snapshot, qualification.TRIAGE_RECOVERY_BASE), false);
});

test("the triage recovery settlement remains readable after the approved maintenance release lands", async () => {
  const f = fixture({ triageRecovery: true });
  f.pass();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  f.gitMain.commit.sha = "a".repeat(40);
  const historical = { store: f.store, snapshot: f.snapshot, get: f.get, head: f.head,
    base: qualification.TRIAGE_RECOVERY_BASE, historical: true, receiptDigest: c.hash(settled.receipt) };
  assert.equal((await main.readPickupMaintenanceMain(historical))?.runId, "203");
  assert.equal(await main.readPickupMaintenanceMain({ ...historical, receiptDigest: undefined }), null);
});

test("the durable approval main stays tied to the exact reviewed file scope and capped receipt", async () => {
  const f = fixture({ durableApproval: true });
  assert.deepEqual(await f.authorize(), { ok: true, runId: "203" });
  const pr = f.reads.get("/pulls/" + f.plan.pull);
  pr.changed_files++;
  assert.equal((await f.authorize()).ok, false);
  pr.changed_files--;
  const files = f.reads.get("/pulls/" + f.plan.pull + "/files?per_page=100");
  files[0].status = "removed";
  assert.equal((await f.authorize()).ok, false);
  files[0].status = "modified";
  f.pass();
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(settled.receipt.wholeRunnerCapMs, 6_422_997);
  assert.equal(settled.receipt.wholeActualRunnerMs, 1_340_999);
  assert.equal(await f.read(), null);
  assert.equal((await f.read(c.hash(settled.receipt)))?.runId, "203");
});

test("the durable approval retry carries failed usage into its exact first-main claim", async () => {
  const f = fixture({ durableApproval: true, failedMs: 681_999 });
  assert.deepEqual(await f.authorize(), { ok: true, runId: "203" });
  f.claim.runnerMs = 3_720_999;
  assert.equal((await f.authorize()).ok, false);
  f.claim.runnerMs = 3_000_999;
  const files = f.reads.get("/pulls/400/files?per_page=100");
  files[0].filename = "scripts/tests/factory-ticket-trial-workflow.test.cjs";
  assert.equal((await f.authorize()).ok, true);
  f.pass();
  f.job.completed_at = "2026-12-10T09:15:01Z";
  assert.equal((await f.settle()).ok, false);
  f.job.completed_at = "2026-12-10T09:15:00Z";
  const settled = await f.settle();
  assert.equal(settled.ok, true);
  assert.equal(settled.receipt.wholeRunnerCapMs, 6_422_997);
  assert.equal(settled.receipt.wholeActualRunnerMs, 3_882_998);
  assert.equal((await f.read(c.hash(settled.receipt))).runId, "203");
});

test("protected pickup release verifies the landed tree, immutable PR budget and exact main runner claim", async () => {
  const f = fixture();
  assert.deepEqual(await f.authorize(), { ok: true, runId: "203" });
  f.job.runner_group_name = "Custom";
  assert.equal((await f.authorize()).ok, false);
  f.job.runner_group_name = "GitHub Actions";
  assert.equal((await f.authorize({ forced: true })).ok, false);
  f.landed.parents[0].sha = "f".repeat(40);
  assert.equal((await f.authorize()).ok, false);
  f.landed.parents[0].sha = qualification.PICKUP_BASE;
  f.claim.runAttempt = 2;
  assert.equal((await f.authorize()).ok, false);
});

test("only settled tested main authorizes the carry-forward without changing ticket state", async () => {
  const f = fixture();
  const before = structuredClone(f.snapshot.state);
  assert.equal(await f.read(), null);
  f.pass();
  f.job.steps[3].conclusion = "skipped";
  assert.equal((await f.settle()).ok, false);
  f.job.steps[3].conclusion = "success";
  const result = await f.settle();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.receipt.runnerMs, 1_140_999);
  assert.equal(result.receipt.wholeActualRunnerMs, 1_340_999);
  assert.equal(result.receipt.wholeRunnerCapMs, 6_422_997);
  assert.deepEqual(f.snapshot.state, before);
  assert.equal((await f.settle()).replayed, true);
  f.snapshot.state.stopped = false;
  assert.equal((await f.read()).head, f.head);
  f.gitMain.commit.sha = "e".repeat(40);
  assert.equal(await f.read(), null);
});

test("the original failed verify debit follows the retry into the unchanged main allowance", async () => {
  const f = fixture({ failedMs: 650_999 });
  assert.deepEqual(await f.authorize(), { ok: true, runId: "203" });
  f.pass();
  const result = await f.settle();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.receipt.wholeActualRunnerMs, 1_991_998);
  assert.equal(result.receipt.wholeRunnerCapMs, 6_422_997);
  assert.equal((await f.read()).head, f.head);
  const over = fixture({ failedMs: 650_999, prUsageMs: 2_100_000 });
  assert.equal((await over.authorize()).ok, false, "the already-spent PR time must leave room for the full main reservation");
});

test("only one waiting main job can spend the separate pickup release reservation", async () => {
  const f = fixture();
  const { store, api, plan } = f;
  const claimPath = qualification.claimPath("main", plan.runId);
  f.records.delete(main.pickupMainPath);
  f.records.delete(claimPath);
  Object.assign(f.run, { status: "waiting" });
  Object.assign(f.job, { status: "waiting", runner_id: null, runner_group_id: null, runner_name: null,
    runner_group_name: null, steps: [] });
  const environment = qualification.roles.verify.environment;
  f.reads.set("/branches/main/protection/required_status_checks", { strict: true,
    checks: [{ context: "verify", app_id: 15368 }, { context: "Factory review gate", app_id: 15368 }] });
  f.reads.set("/environments/" + environment, { name: environment, id: 29289083488, can_admins_bypass: false });
  f.reads.set("/environments/" + environment + "/deployment_protection_rules", {
    total_count: 1, custom_deployment_protection_rules: [{ id: 74884439, enabled: true,
      app: { id: 6021221, slug: "haide-factory-quota" } }],
  });
  for (const [name, value] of Object.entries(qualification.settings))
    f.reads.set("/actions/variables/" + name, { name, value });
  let costClear = false;
  const checkCost = () => costClear;
  const reserve = () => main.reservePickupMaintenanceMain({ store, api, plan, checkCost });
  assert.equal((await reserve()).ok, false);
  costClear = { verified: false };
  assert.equal((await reserve()).ok, false);
  costClear = true;
  assert.equal((await reserve()).runnerMs, 3_720_999);
  assert.equal((await reserve()).ok, false);
  let approvals = 0;
  const approve = () => main.approvePickupMaintenanceMain({ store, api, expectedPlanDigest: c.hash(plan), checkCost,
    requestApproval: async (path, body) => {
      assert.equal(path, ROOT + "/actions/runs/203/deployment_protection_rule");
      assert.deepEqual(body, { environment_name: environment, state: "approved" });
      approvals++;
    },
    async poll({ readWaitingJob, claimAvailable, claim, verify, approve, scope, role }) {
      assert.equal(role, "main");
      assert.equal(scope.isPr, false);
      const observed = async () => verify({ statusId: 400,
        deployment: { id: 300, sha: f.head, environment, creator: f.run.actor } });
      assert.equal((await readWaitingJob()).jobId, 213);
      const proof = { ...await observed(), authorizationSource: "github-rest", deploymentStatusId: 400 };
      if (!await claimAvailable(proof) || !await claim(proof)) return { status: 503 };
      assert.ok(await observed());
      await approve(scope.runPath + "/deployment_protection_rule", { environment_name: environment, state: "approved" });
      return { status: 204 };
    },
  });
  assert.equal((await approve()).status, 204);
  assert.equal(f.records.get(claimPath).jobId, f.job.id);
  assert.equal((await approve()).status, 503);
  assert.equal(approvals, 1);
});
