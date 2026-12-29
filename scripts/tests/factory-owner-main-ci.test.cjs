const assert = require("node:assert/strict");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { approveOwnerMainCI, authorizeOwnerMainCI, readOwnerMainCIReceipt } = require("../factory/owner-main-ci.cjs");
const { approveOwnerProtection } = require("../factory/owner-pr-protection.cjs");
const { reserveOwnerPR, settleOwnerPR } = require("../factory/owner-pr-maintenance.cjs");
const { specs } = require("../factory/owner-pr-evidence.cjs");
const { approveWaitingProtection } = require("../factory/pr-protection-poll.cjs");
const { controlV3 } = require("../factory/stop-v3.cjs");
const { provider, controls, reviewId, reviewRunId, verifyRunId, pull } =
  require("./helpers/owner-pr-gates-fixture.cjs");
const { base, head, owner, repository, setJobStatus } =
  require("./helpers/owner-pr-evidence-fixture.cjs");

const mainHead = "f".repeat(40);
const runId = "456";
const eventTime = "2026-12-23T12:06:00.000Z";
const now = Date.parse("2026-12-23T12:05:00.000Z");
const validUntil = now + 86_400_000;
const costAuthorization = {
  costPolicyDigest: "5".repeat(64),
  costPolicyExpiresAt: new Date(validUntil).toISOString(),
};
const spec = specs.verify;

async function fixture() {
  const { f, review, files, api, store } = provider();
  store.now = () => now;
  const reservation = await reserveOwnerPR({
    api,
    store,
    pull,
    reviewId,
    verifyRunId: String(verifyRunId),
    reviewRunId: String(reviewRunId),
    checkCost: () => true,
  });
  assert.equal(reservation.reason, "OWNER_PR_RESERVED");

  for (const [kind, setup] of [["verify", f], ["review", review]]) {
    const approval = await approveOwnerProtection({
      api,
      store,
      plan: reservation.plan,
      kind,
      approveWaitingProtection,
      ordinaryCostDeadline: () => validUntil,
      async requestApproval() {},
    });
    assert.equal(approval.status, 204);
    setJobStatus(setup, "completed", "success");
    setup.job.steps = specs[kind].requiredSteps.map((name) => ({
      name, status: "completed", conclusion: "success",
    }));
  }
  assert.equal((await settleOwnerPR({ api, store, pull })).reason, "OWNER_PR_SETTLED");

  Object.assign(f.pull, { state: "closed", merged: true, merged_by: owner, merge_commit_sha: mainHead, merged_at: eventTime });
  f.reads.get("/branches/main").commit.sha = mainHead;
  f.reads.set("/git/commits/" + mainHead, {
    sha: mainHead, tree: { sha: reservation.plan.target.tree }, parents: [{ sha: base }],
  });
  f.reads.set("/contents/" + spec.workflow + "?ref=" + mainHead, {
    type: "file", path: spec.workflow, sha: reservation.plan.target.workflowBlobs.verify,
  });
  f.pages.set("/commits/" + mainHead + "/pulls?per_page=100", [{ number: pull }]);

  const run = {
    ...f.run,
    id: Number(runId),
    event: "push",
    head_branch: "main",
    head_sha: mainHead,
    display_title: "Factory CI / main",
    check_suite_id: 457,
    status: "waiting",
    conclusion: null,
    created_at: eventTime,
  };
  const job = {
    ...f.job,
    id: 501,
    run_id: Number(runId),
    head_sha: mainHead,
    runner_id: null,
    runner_name: "",
    runner_group_name: "",
    status: "waiting",
    conclusion: null,
    completed_at: null,
    steps: [],
  };
  const runPath = "/actions/runs/" + runId;
  f.reads.set(runPath, run);
  f.pages.set(runPath + "/attempts/1/jobs?per_page=100", { total_count: 1, jobs: [job] });
  const environment = f.reads.get("/environments/" + spec.environment);
  f.reads.set(runPath + "/pending_deployments", [{ environment }]);
  const deployment = {
    id: 600, sha: mainHead, environment: spec.environment, task: "deploy", creator: owner,
    performed_via_github_app: { id: 15368, slug: "github-actions", owner: { id: 9919, login: "github" } },
    created_at: eventTime, url: "https://api.github.com" + ROOT + "/deployments/600",
  };
  const jobUrl = "https://github.com/" + ROOT.slice(7) + runPath + "/job/" + job.id;
  f.pages.set("/deployments?sha=" + mainHead + "&environment=" + spec.environment + "&per_page=100", [deployment]);
  f.pages.set("/deployments/600/statuses?per_page=100", [{
    id: 601, state: "waiting", deployment_url: deployment.url, environment: spec.environment,
    creator: owner, performed_via_github_app: null, log_url: jobUrl, target_url: jobUrl,
    created_at: eventTime, updated_at: eventTime,
  }]);

  const env = {
    ...controls,
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_OWNER_MAIN_CI: "true",
    GITHUB_SHA: mainHead,
    GITHUB_WORKFLOW_SHA: mainHead,
    GITHUB_WORKFLOW_REF: repository.full_name + "/" + spec.workflow + "@refs/heads/main",
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: repository.full_name,
    GITHUB_REPOSITORY_ID: String(repository.id),
    GITHUB_REF: "refs/heads/main",
    GITHUB_REF_PROTECTED: "true",
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_EVENT_NAME: "push",
    GITHUB_JOB: "verify",
    GITHUB_ACTOR: owner.login,
    GITHUB_ACTOR_ID: String(owner.id),
    GITHUB_TRIGGERING_ACTOR: owner.login,
  };
  const event = { ref: env.GITHUB_REF, before: base, after: mainHead, forced: false, sender: owner, repository };
  const approvals = [];
  return {
    api, store, f, job, run, approvals, files, env, event,
    approve: (options = {}) => approveOwnerMainCI({
      api, store, head: mainHead, runId,
      authorizeCost: () => costAuthorization,
      async prepareApproval() {},
      async requestApproval(endpoint, body) {
        assert.equal(endpoint, ROOT + runPath + "/deployment_protection_rule");
        assert.deepEqual(body, { environment_name: spec.environment, state: "approved" });
        approvals.push(endpoint);
      },
      ...options,
    }),
    gate: (options = {}) => authorizeOwnerMainCI({ api, store, env, event, ...options }),
  };
}

test("owner main CI admits only the protected squash and first attempt against the settled PR", async t => {
  const f = await fixture();
  assert.equal((await f.approve({ inspectOnly: true })).status, 200);
  assert.equal(f.approvals.length, 0);
  assert.equal((await f.gate()).ok, undefined);
  assert.equal((await f.approve()).status, 204);
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 1);
  assert.ok(f.files.has("owner-main-ci/" + mainHead + "-delivery.json"));

  Object.assign(f.run, { status: "in_progress" });
  Object.assign(f.job, { status: "in_progress", runner_id: 97, runner_group_name: "GitHub Actions" });
  const result = await f.gate();
  assert.deepEqual(result, { ok: true, reason: "OWNER_MAIN_CI_VERIFIED", runId, attempt: 1 });
  const evidence = require("../factory/qualification-evidence.cjs");
  const { gateOutputs } = require("../factory/owner-main-ci-cli.cjs");
  const saved = evidence.terminal;
  t.after(() => { evidence.terminal = saved; });
  const workflowBlob = f.f.reads.get("/contents/" + spec.workflow + "?ref=" + mainHead).sha;
  evidence.terminal = { ...saved, setupMeasurement: { base, pull, workflowBlob } };
  assert.equal(gateOutputs(await f.gate()), "allowed=true\nrun_id=" + runId + "\nattempt=1\nsdk_base=" + base + "\n");
  assert.equal(gateOutputs(await f.gate({ event: { ...f.event, before: head } })), "");
  evidence.terminal = saved;
  assert.equal((await f.gate({ env: { ...f.env, FACTORY_AUTOMATION_ENABLED: "true" } })).status, 503);
  assert.equal((await f.gate({ env: { ...f.env, GITHUB_RUN_ATTEMPT: "2" } })).status, 503);
  assert.equal((await f.gate({ event: { ...f.event, forced: true } })).status, 503);
  assert.equal((await f.gate({ event: { ...f.event, before: head } })).status, 503);
  f.files.delete("owner-main-ci/" + mainHead + "-delivery.json");
  assert.equal((await f.gate()).status, 503);
});

test("quota credential failure leaves the waiting owner main CI approval retryable", async () => {
  const f = await fixture();
  let canOpenApproval = false;
  let prepared = false;
  const approve = (options = {}) => f.approve({
    async prepareApproval() {
      if (!canOpenApproval) throw Error("Quota credentials unavailable");
      prepared = true;
    },
    async requestApproval(endpoint) {
      if (!prepared) throw Error("Quota credentials unavailable");
      f.approvals.push(endpoint);
    },
    ...options,
  });

  assert.equal((await approve({ inspectOnly: true })).status, 200);
  assert.equal((await approve()).status, 503);
  assert.equal(f.files.has("owner-main-ci/" + mainHead + ".json"), false);
  assert.equal(f.files.has("owner-main-ci/" + mainHead + "-delivery.json"), false);
  assert.deepEqual(f.approvals, []);

  canOpenApproval = true;
  assert.equal((await approve()).status, 204);
  assert.equal((await approve()).status, 503);
  assert.deepEqual(f.approvals, [ROOT + "/actions/runs/" + runId + "/deployment_protection_rule"]);
});

test("a failed final provider read leaves the same protected attempt retryable", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const save = f.store.save.bind(f.store);
  const request = f.api.request.bind(f.api);
  let finalRead = false;
  let failed = false;
  f.store.save = (state, updates, ref, options) => {
    if (JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending") finalRead = true;
    return save(state, updates, ref, options);
  };
  f.api.request = (method, endpoint) => {
    if (!failed && finalRead && endpoint === ROOT + "/actions/runs/" + runId) {
      failed = true;
      throw Error("Temporary provider read failure");
    }
    return request(method, endpoint);
  };

  assert.equal((await f.approve()).status, 503);
  assert.equal(failed, true);
  assert.equal(f.approvals.length, 0);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal((await f.approve({ inspectOnly: true })).status, 200);
  assert.equal((await f.approve()).status, 204);
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 1);
});

test("failed local preflight is retryable but an unacknowledged callback cannot be repeated", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const save = f.store.save.bind(f.store);
  let changeCheckoutOnCommit = true;
  let checkoutCurrent = true;
  f.store.save = async (state, updates, ref, options) => {
    const saved = await save(state, updates, ref, options);
    if (changeCheckoutOnCommit && JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending")
      checkoutCurrent = false;
    return saved;
  };
  const approve = () => f.approve({
    checkApprovalSend() {
      if (!checkoutCurrent) throw Error("Operator checkout changed");
    },
    async requestApproval(endpoint) {
      f.approvals.push(endpoint);
      throw Error("Callback acknowledgment unavailable");
    },
  });

  assert.equal((await approve()).status, 503);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal(f.approvals.length, 0);

  changeCheckoutOnCommit = false;
  checkoutCurrent = true;
  assert.equal((await approve()).status, 503);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "sending");
  assert.equal((await approve()).status, 503);
  assert.deepEqual(f.approvals, [ROOT + "/actions/runs/" + runId + "/deployment_protection_rule"]);
});

test("owner main CI rechecks branch protection after committing the delivery", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const protection = f.f.reads.get("/branches/main/protection/required_status_checks");
  const save = f.store.save.bind(f.store);
  let changeProtectionOnCommit = true;
  f.store.save = async (state, updates, ref, options) => {
    const saved = await save(state, updates, ref, options);
    if (changeProtectionOnCommit && JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending")
      protection.strict = false;
    return saved;
  };

  assert.equal((await f.approve()).status, 503);
  assert.equal(protection.strict, false);
  assert.equal(f.approvals.length, 0);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");

  changeProtectionOnCommit = false;
  protection.strict = true;
  assert.equal((await f.approve()).status, 204);
  assert.equal(f.approvals.length, 1);
});

test("owner main CI rejects checkout drift during the ledger read after provider proof", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const rulesPath = `${ROOT}/environments/${spec.environment}/deployment_protection_rules`;
  const read = f.store.read.bind(f.store);
  const request = f.api.request.bind(f.api);
  let finalProtectionRead = false;
  let checkoutCurrent = true;
  f.api.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (path === rulesPath && JSON.parse(f.files.get(deliveryPath) ?? "null")?.status === "sending")
      finalProtectionRead = true;
    return result;
  };
  f.store.read = async () => {
    const snapshot = await read();
    if (finalProtectionRead) checkoutCurrent = false;
    return snapshot;
  };

  const result = await f.approve({
    checkApprovalSend() {
      if (!checkoutCurrent) throw Error("Operator checkout changed");
    },
  });
  assert.equal(finalProtectionRead, true);
  assert.equal(result.status, 503);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal(f.approvals.length, 0);
});

test("a failed post-commit ledger read restores the known-unsent approval", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const read = f.store.read.bind(f.store);
  const save = f.store.save.bind(f.store);
  let deliveryCommitted = false;
  let failed = false;
  f.store.save = async (state, updates, ref, options) => {
    const saved = await save(state, updates, ref, options);
    if (JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending") deliveryCommitted = true;
    return saved;
  };
  f.store.read = () => {
    if (deliveryCommitted && !failed) {
      failed = true;
      throw Error("Temporary ledger read failure");
    }
    return read();
  };

  assert.equal((await f.approve()).status, 503);
  assert.equal(failed, true);
  assert.equal(f.approvals.length, 0);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal((await f.approve()).status, 204);
  assert.equal(f.approvals.length, 1);
});

test("a Stop committed with delivery remains in force when the unsent approval is restored", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const save = f.store.save.bind(f.store);
  f.store.save = async (state, updates, ref, options) => {
    const saved = await save(state, updates, ref, options);
    if (JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending") {
      state.stopped = true;
      await save(state, {}, saved);
    }
    return saved;
  };

  assert.equal((await f.approve()).status, 503);
  assert.equal((await f.store.read()).state.stopped, true);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 0);
});

function stopController({ api, store }) {
  const read = store.read.bind(store);
  const save = store.save.bind(store);
  const controlStore = {
    async read() { return structuredClone(await read()); },
    async save(state, updates, ref) {
      const current = await read();
      if (current.ref !== ref)
        throw Object.assign(Error("Non-fast-forward ledger reference"), { method: "PATCH", status: 422 });
      const saved = await save(current.state, updates, ref);
      current.state.stopped = state.stopped;
      return saved;
    },
  };
  const control = async (resume) => controlV3({
    api, store: controlStore, snapshot: await controlStore.read(), execute: true, resume,
    clock: () => now, started: now, sleep: () => assert.fail("Unexpected delay"),
    activeWorkflows: [], stageTransport: {},
  });
  return { controlStore, control };
}

test("a Stop committed during checkout preflight holds delivery until Resume", async () => {
  const f = await fixture();
  const { control } = stopController(f);
  const claimPath = "owner-main-ci/" + mainHead + ".json";
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  let stop;
  const result = await f.approve({
    async checkApprovalSend() { stop = await control(false); },
  });

  assert.equal(stop?.stopped, true);
  assert.equal((await f.store.read()).state.stopped, true);
  assert.equal(f.approvals.length, 0);
  assert.equal(result.status, 503);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal((await f.approve()).status, 503);

  const claim = f.files.get(claimPath);
  assert.equal((await control(true)).resumed, true);
  assert.equal(f.job.status, "waiting");
  assert.equal((await f.approve({ inspectOnly: true })).runId, Number(runId));
  assert.equal((await f.approve()).status, 204);
  assert.equal(f.files.get(claimPath), claim);
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 1);
});

test("a Stop that wins the restoration write leaves the known-unsent approval retryable after Resume", async () => {
  const f = await fixture();
  const { controlStore, control } = stopController(f);
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const delivery = () => JSON.parse(f.files.get(deliveryPath) ?? "null");
  const read = f.store.read.bind(f.store);
  let failRead = true;
  f.store.read = () => {
    if (failRead && delivery()?.status === "sending") {
      failRead = false;
      throw Error("Temporary ledger read failure");
    }
    return read();
  };
  let restoreAttempts = 0;
  const approvalRecoveryStore = {
    read: controlStore.read,
    readJson: f.store.readJson.bind(f.store),
    async save(state, updates, ref) {
      if (++restoreAttempts === 1) assert.equal((await control(false)).stopped, true);
      return controlStore.save(state, updates, ref);
    },
  };

  assert.equal((await f.approve({ approvalRecoveryStore })).status, 503);
  assert.equal(restoreAttempts, 2);
  assert.equal((await read()).state.stopped, true);
  assert.equal(delivery().status, "pending");
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 0);
  assert.equal((await control(true)).resumed, true);
  assert.equal(f.job.status, "waiting");
  assert.equal((await f.approve({ inspectOnly: true })).status, 200);
  assert.equal((await f.approve()).status, 204);
  assert.equal(f.approvals.length, 1);
});

test("an unacknowledged sending write can retry once its exact record is observed", async () => {
  const f = await fixture();
  const deliveryPath = "owner-main-ci/" + mainHead + "-delivery.json";
  const save = f.store.save.bind(f.store);
  let lostAcknowledgment = false;
  f.store.save = async (state, updates, ref, options) => {
    const saved = await save(state, updates, ref, options);
    if (!lostAcknowledgment && JSON.parse(updates[deliveryPath] ?? "null")?.status === "sending") {
      lostAcknowledgment = true;
      throw Error("Ledger acknowledgment unavailable");
    }
    return saved;
  };

  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 0);
  assert.equal(JSON.parse(f.files.get(deliveryPath)).status, "pending");
  assert.equal((await f.approve()).status, 204);
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 1);
});

test("owner main CI holds changed main, wrong squash tree, unprotected review and expired cost", async () => {
  const f = await fixture();
  const expired = { ...costAuthorization, costPolicyExpiresAt: new Date(now).toISOString() };
  assert.equal((await f.approve({ authorizeCost: () => expired })).status, 503);
  const commit = f.f.reads.get("/git/commits/" + mainHead);
  const reviewedTree = commit.tree.sha;
  commit.tree.sha = head;
  assert.equal((await f.approve()).status, 503);
  commit.tree.sha = reviewedTree;

  const main = f.f.reads.get("/branches/main");
  main.commit.sha = head;
  assert.equal((await f.approve()).status, 503);
  main.commit.sha = mainHead;

  const protection = f.f.reads.get("/branches/main/protection/required_status_checks");
  protection.checks.pop();
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.approvals.length, 0);
});

test("the successful owner main receipt retains the exact App decision and trusted measurement step", async () => {
  const f = await fixture();
  assert.equal((await f.approve()).status, 204);
  const startedAt = "2026-12-23T12:06:01.000Z";
  const completedAt = "2026-12-23T12:08:01.000Z";
  Object.assign(f.run, { status: "completed", conclusion: "success" });
  Object.assign(f.job, {
    status: "completed", conclusion: "success", runner_id: 97, runner_group_name: "GitHub Actions",
    started_at: startedAt, completed_at: completedAt,
    steps: spec.requiredSteps.concat("Run protected model-free SDK qualification").map((name) => ({
      name, status: "completed", conclusion: "success",
    })),
  });
  f.store.now = () => Date.parse(completedAt) + 1;
  const approvals = [{
    state: "approved", user: { id: 363868726, login: "haide-factory-quota[bot]" },
    environments: [{ id: spec.id, name: spec.environment }],
  }];
  f.f.reads.set("/actions/runs/" + runId + "/approvals", approvals);
  const snapshot = await f.store.read();
  const receipt = () => readOwnerMainCIReceipt({ api: f.api, store: f.store, snapshot, head: mainHead, runId });
  const terminal = await receipt();
  assert.equal(terminal.runnerMs, 120000);
  assert.equal(terminal.qualification, true);
  const failed = () => require("../factory/owner-main-ci.cjs").verifiedPaginationFailure({
    api: f.api, store: f.store, snapshot, head: mainHead, runId,
  });
  assert.equal(await failed(), false);
  f.job.conclusion = f.run.conclusion = "failure";
  const regression = f.job.steps.find(step => step.name === "API and browser regression tests without cloud recording");
  regression.conclusion = "failure";
  assert.equal(await receipt(), null);
  assert.equal(await failed(), false);
  f.job.conclusion = f.run.conclusion = regression.conclusion = "success";
  assert.equal(terminal.jobId, f.job.id);
  assert.equal(terminal.costPolicyDigest, costAuthorization.costPolicyDigest);
  assert.equal(terminal.costPolicyExpiresAt, costAuthorization.costPolicyExpiresAt);
  assert.match(terminal.terminalDigest, /^[a-f0-9]{64}$/);
  f.job.steps.pop();
  assert.equal((await receipt()).qualification, false);
  approvals[0].user = owner;
  assert.equal(await receipt(), null);
});

test("owner main CI rejects authorization that expires during its final ledger read", async () => {
  const f = await fixture();
  assert.equal((await f.approve()).status, 204);
  Object.assign(f.run, { status: "in_progress" });
  Object.assign(f.job, { status: "in_progress", runner_id: 97, runner_group_name: "GitHub Actions" });
  let time = validUntil - 1;
  f.store.now = () => time;
  assert.equal((await f.gate()).reason, "OWNER_MAIN_CI_VERIFIED");

  const read = f.store.read.bind(f.store);
  let reads = 0;
  f.store.read = async () => {
    const snapshot = await read();
    if (++reads === 2) time = validUntil;
    return snapshot;
  };
  assert.deepEqual(await f.gate(), { status: 503, code: "HOLD_OWNER_MAIN_CI" });
  assert.equal(time, validUntil);
  assert.equal(f.approvals.length, 1);
});
