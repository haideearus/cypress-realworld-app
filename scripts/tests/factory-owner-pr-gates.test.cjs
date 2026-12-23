const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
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
  setJobStatus,
  base,
  head,
  merge,
  owner,
  verifySteps,
} = require("./helpers/owner-pr-evidence-fixture.cjs");

const {
  provider,
  controls,
  reviewRunId,
  verifyRunId,
  pull,
  reviewId,
} = require("./helpers/owner-pr-gates-fixture.cjs");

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
