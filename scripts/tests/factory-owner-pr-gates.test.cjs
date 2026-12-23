const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { emptyV3, hash } = require("../factory/lifecycle-contract.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const { main: ownerCLI } = require("../factory/owner-pr-cli.cjs");
const { main: ciCLI } = require("../factory/ci-admission-cli.cjs");
const { authorize } = require("../factory/initial-review-check.cjs");
const { verifyNormalPRReview } = require("../factory/normal-review-gate.cjs");
const { specs } = require("../factory/owner-pr-evidence.cjs");
const {
  reserveOwnerPR,
  settleOwnerPR,
  checkOwnerMergeReady,
} = require("../factory/owner-pr-maintenance.cjs");
const { approveOwnerProtection } = require("../factory/owner-pr-protection.cjs");
const { approveWaitingProtection } = require("../factory/pr-protection-poll.cjs");
const {
  fixture,
  setJobStatus,
  base,
  head,
  merge,
  owner,
  verifySteps,
} = require("./helpers/owner-pr-evidence-fixture.cjs");

const controls = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};
const reviewRunId = 124;
const verifyRunId = 123;
const pull = 403;
const reviewId = 502;
const eventTime = "2026-01-01T10:00:00Z";
const settings = {
  GITHUB_REPOSITORY: ROOT.slice(7),
  GITHUB_ACTOR: owner.login,
  GITHUB_EVENT_NAME: "pull_request",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SHA: merge,
  GITHUB_WORKFLOW_SHA: merge,
  FACTORY_PR_ACTION: "opened",
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  ...controls,
};

function provider() {
  const f = fixture();
  for (const [name, value] of Object.entries(controls))
    f.reads.set("/actions/variables/" + name, { name, value });
  f.reads.set("/branches/main/protection/required_status_checks", {
    strict: true,
    checks: [
      { context: "verify", app_id: 15368 },
      { context: "Factory review gate", app_id: 15368 },
    ],
  });
  f.reads.set("/actions/cache/usage", {
    full_name: ROOT.slice(7),
    active_caches_count: 0,
    active_caches_size_in_bytes: 0,
  });
  const review = {
    run: {
      ...f.run,
      id: reviewRunId,
      workflow_id: specs.review.workflowId,
      path: specs.review.workflow,
      check_suite_id: 457,
      display_title: `Factory review PR #${pull} ${head} opened`,
    },
    job: { ...f.job, id: 988, name: specs.review.job, run_id: reviewRunId },
  };
  review.latest = { ...review.run };
  f.reads.set(`/actions/runs/${reviewRunId}/attempts/1`, review.run);
  f.reads.set(`/actions/runs/${reviewRunId}`, review.latest);
  f.pages.set(`/actions/runs/${reviewRunId}/attempts/1/jobs?per_page=100`, {
    total_count: 1,
    jobs: [review.job],
  });

  for (const [kind, { run, job }] of Object.entries({ verify: f, review })) {
    const spec = specs[kind];
    const environment = {
      id: spec.id,
      name: spec.environment,
      can_admins_bypass: false,
      url: "https://api.github.com" + ROOT + "/environments/" + spec.environment,
    };
    const deployment = {
      id: job.id + 100,
      sha: head,
      environment: spec.environment,
      task: "deploy",
      creator: owner,
      performed_via_github_app: {
        id: 15368,
        slug: "github-actions",
        owner: { id: 9919, login: "github" },
      },
      created_at: eventTime,
      url: `https://api.github.com${ROOT}/deployments/${job.id + 100}`,
    };
    const jobUrl = `https://github.com/${ROOT.slice(7)}/actions/runs/${run.id}/job/${job.id}`;
    f.reads.set(`/actions/runs/${run.id}/pending_deployments`, [{ environment }]);
    f.reads.set(`/environments/${spec.environment}`, environment);
    f.reads.set(`/environments/${spec.environment}/deployment_protection_rules`, {
      total_count: 1,
      custom_deployment_protection_rules: [
        { id: spec.ruleId, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } },
      ],
    });
    f.pages.set(`/deployments?sha=${head}&environment=${spec.environment}&per_page=100`, [
      deployment,
    ]);
    f.pages.set(`/deployments?sha=${merge}&environment=${spec.environment}&per_page=100`, []);
    f.pages.set(`/deployments/${deployment.id}/statuses?per_page=100`, [
      {
        id: job.id + 200,
        state: "waiting",
        deployment_url: deployment.url,
        environment: spec.environment,
        creator: owner,
        performed_via_github_app: null,
        log_url: jobUrl,
        target_url: jobUrl,
        created_at: eventTime,
        updated_at: eventTime,
      },
    ]);
  }

  const state = { ...emptyV3(), stopped: false };
  const files = new Map([["state.json", JSON.stringify(state)]]);
  let refNumber = 1;
  const ref = () => String(refNumber).padStart(40, "0");
  const notFound = () => Object.assign(Error("Missing fixture evidence"), { status: 404 });
  const store = {
    now: Date.now,
    async read() {
      return { state, ref: ref(), legacy: false };
    },
    async readJson(file, expected, digest) {
      assert.equal(expected, ref());
      const content = files.get(file);
      if (content === undefined) throw notFound();
      if (digest) assert.equal(hash(content), digest);
      return JSON.parse(content);
    },
    async save(unchanged, updates, expected, { beforeRef } = {}) {
      assert.equal(unchanged, state);
      assert.equal(expected, ref());
      await beforeRef?.();
      for (const [file, content] of Object.entries(updates)) files.set(file, content);
      refNumber++;
      return ref();
    },
  };
  const api = {
    readPage: f.api.readPage,
    async request(method, endpoint) {
      assert.equal(method, "GET");
      if (endpoint === ROOT + "/git/ref/heads/factory/state") return { object: { sha: ref() } };
      const location = endpoint.slice(ROOT.length);
      const ledgerFile = /^\/contents\/(.+)\?ref=([0-9]{40})$/.exec(location);
      if (ledgerFile) {
        assert.equal(ledgerFile[2], ref());
        const content = files.get(ledgerFile[1]);
        if (content === undefined) throw notFound();
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(content).toString("base64"),
        };
      }
      if (!f.reads.has(location)) throw notFound();
      return f.api.request(method, endpoint);
    },
  };
  return { f, review, files, api, store };
}

test("owner CLI preflight rejects a missing live cost policy without any writes", async (t) => {
  const { api, files } = provider();
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(options.method, "GET");
    if (url.pathname === "/user") return Response.json(owner);
    try {
      return Response.json(await api.request(options.method, url.pathname + url.search));
    } catch (error) {
      if (error.status !== 404) throw error;
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
  });
  assert.equal(
    (await ownerCLI(["reserve", "403", "502", "123", "124"], { GH_TOKEN: "fixture" })).reason,
    "HOLD_OWNER_PR_COST"
  );
  assert.ok(fetch.mock.calls.length > 1);
  assert.equal(files.size, 1);
});

test("owner CI and review gates require a live approval, an App claim and the exact native jobs in order", async (t) => {
  const { f, review, files, api, store } = provider();
  const reserve = await reserveOwnerPR({
    api,
    store,
    pull,
    reviewId,
    verifyRunId: String(verifyRunId),
    reviewRunId: String(reviewRunId),
    checkCost: () => true,
  });
  assert.equal(reserve.reason, "OWNER_PR_RESERVED");
  const outputDir = mkdtempSync(path.join(tmpdir(), "factory-owner-ci-"));
  const outputPath = path.join(outputDir, "output");
  t.after(() => {
    rmSync(outputPath, { force: true });
    rmdirSync(outputDir);
  });
  const ci = () =>
    ciCLI(
      "gate",
      { ...settings, GITHUB_RUN_ID: String(verifyRunId), GITHUB_OUTPUT: outputPath },
      { api }
    );
  const runnerStore = new LifecycleStore(api);
  const reviewGate = () =>
    authorize({
      api,
      store: runnerStore,
      pr: f.pull,
      base,
      env: { ...settings, GITHUB_RUN_ID: String(reviewRunId) },
    });
  const verifyReview = () =>
    verifyNormalPRReview({ api, store: runnerStore, context: { number: pull, head, base } });
  const callbacks = [];
  function approve(kind) {
    const job = reserve.plan.jobs[kind];
    return approveOwnerProtection({
      api,
      store,
      plan: reserve.plan,
      kind,
      approveWaitingProtection,
      ordinaryCostDeadline: (now) => now + 86_400_000,
      async requestApproval(endpoint, body) {
        assert.equal(endpoint, `${ROOT}/actions/runs/${job.runId}/deployment_protection_rule`);
        assert.deepEqual(body, { environment_name: specs[kind].environment, state: "approved" });
        assert.equal(
          JSON.parse(files.get(`owner-pr/claim-${job.runId}-delivery.json`)).status,
          "sending"
        );
        callbacks.push(kind);
      },
    });
  }

  setJobStatus(f, "in_progress");
  await assert.rejects(ci(), /HOLD_OWNER_PR_EVIDENCE/);
  assert.equal(files.has("owner-pr/claim-123.json"), false);
  setJobStatus(f, "waiting", null, false);
  assert.equal((await approve("review")).status, 503);
  f.currentReview.state = "DISMISSED";
  assert.equal((await approve("verify")).status, 503);
  assert.deepEqual(callbacks, []);
  f.currentReview.state = "APPROVED";
  assert.equal((await approve("verify")).status, 204);
  setJobStatus(f, "in_progress");
  f.job.id++;
  await assert.rejects(ci(), /HOLD_OWNER_PR_EVIDENCE/);
  f.job.id--;
  await ci();
  assert.match(readFileSync(outputPath, "utf8"), /allowed=true\nrun_id=123\nattempt=1\n/);
  assert.equal((await reviewGate()).ok, false);
  assert.equal((await verifyReview()).ok, false);

  setJobStatus(f, "completed", "success");
  f.job.steps = verifySteps.map((name) => ({ name, status: "completed", conclusion: "success" }));
  setJobStatus(review, "in_progress");
  assert.equal((await reviewGate()).ok, false);
  setJobStatus(review, "waiting", null, false);
  assert.equal((await approve("review")).status, 204);
  setJobStatus(review, "in_progress");
  assert.equal((await reviewGate()).ok, true);
  assert.equal((await verifyReview()).ok, true);
  f.currentReview.state = "DISMISSED";
  assert.equal((await reviewGate()).ok, false);
  assert.equal((await verifyReview()).ok, false);
  f.currentReview.state = "APPROVED";
  assert.deepEqual(callbacks, ["verify", "review"]);
  setJobStatus(review, "completed", "success");
  review.job.steps = specs.review.requiredSteps.map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));
  assert.equal((await settleOwnerPR({ api, store, pull })).reason, "OWNER_PR_SETTLED");
  const settledRef = (await store.read()).ref;
  assert.equal((await checkOwnerMergeReady({ api, store, pull })).reason, "OWNER_PR_MERGE_READY");
  f.currentReview.state = "DISMISSED";
  assert.equal(
    (await checkOwnerMergeReady({ api, store, pull })).reason,
    "HOLD_OWNER_PR_CURRENT_REVIEW"
  );
  assert.equal((await store.read()).ref, settledRef);
});
