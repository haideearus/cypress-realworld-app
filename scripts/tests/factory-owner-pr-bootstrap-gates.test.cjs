const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const { hash } = require("../factory/lifecycle-contract.cjs");
const { BUDGET_RELEASE_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
const { BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
const {
  specs,
  bootstrapWorkflowBlobs,
  BOOTSTRAP_BASE,
  BOOTSTRAP_BRANCH,
} = require("../factory/owner-pr-evidence.cjs");
const {
  reserveBootstrap,
  settleBootstrap,
  checkBootstrapMergeReady,
} = require("../factory/owner-pr-bootstrap-state.cjs");
const {
  approveOwnerProtection,
  authorizeBootstrapJob,
} = require("../factory/owner-pr-protection.cjs");
const { approveWaitingProtection } = require("../factory/pr-protection-poll.cjs");
const {
  fixture,
  setJobStatus,
  head,
  merge,
  owner,
  repository,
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

const reviewAction = "ready_for_review";
const gateSettings = {
  ...controls,
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_OWNER_PR_BOOTSTRAP: "true",
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: repository.full_name,
  GITHUB_REPOSITORY_ID: String(repository.id),
  GITHUB_EVENT_NAME: "pull_request",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REF: "refs/pull/403/merge",
  GITHUB_BASE_REF: "main",
  GITHUB_HEAD_REF: BOOTSTRAP_BRANCH,
  GITHUB_ACTOR: owner.login,
  GITHUB_ACTOR_ID: String(owner.id),
  GITHUB_TRIGGERING_ACTOR: owner.login,
  GITHUB_SHA: merge,
  GITHUB_WORKFLOW_SHA: merge,
};

function prepareBootstrapProvider() {
  const f = fixture();
  f.pull.base.sha = BOOTSTRAP_BASE;
  f.pull.head.ref = BOOTSTRAP_BRANCH;
  f.run.head_branch = f.latest.head_branch = BOOTSTRAP_BRANCH;
  f.reads.get("/branches/main").commit.sha = BOOTSTRAP_BASE;
  f.reads.get(`/git/commits/${merge}`).parents[0].sha = BOOTSTRAP_BASE;
  f.compare.merge_base_commit.sha = BOOTSTRAP_BASE;
  f.reads.set(`/compare/${BOOTSTRAP_BASE}...${head}`, f.compare);
  for (const [kind, baseBlob] of [
    ["verify", BUDGET_RELEASE_CI_WORKFLOW_BLOB],
    ["review", BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB],
  ]) {
    const path = specs[kind].workflow;
    const sha = bootstrapWorkflowBlobs[kind];
    f.reads.set(`/contents/${path}?ref=${BOOTSTRAP_BASE}`, { type: "file", path, sha: baseBlob });
    for (const ref of [head, merge]) {
      f.reads.set(`/contents/${path}?ref=${ref}`, { type: "file", path, sha });
    }
    const file = { filename: path, status: "modified", sha };
    f.pages.get(`/pulls/${pull}/files?per_page=100`).push(file);
    f.compare.files.push({ ...file });
    f.directory.tree.push({ path, mode: "100644", type: "blob", sha });
    f.pull.changed_files++;
  }
  return provider(f, reviewAction);
}

async function exerciseBootstrap(reviewSource) {
  const { f, review, files, api, store } = prepareBootstrapProvider();
  const appCheckId = 149852247809;
  const appCheckName = "Factory bootstrap independent review";
  const appCheckPath = `/check-runs/${appCheckId}`;
  const appCheckList = `/commits/${head}/check-runs?check_name=${encodeURIComponent(appCheckName)}&app_id=6022589&filter=all&per_page=100`;
  const appCheck = {
    id: appCheckId,
    url: `https://api.github.com${ROOT}${appCheckPath}`,
    app: { id: 6022589, slug: "haide-factory-bootstrap-review" },
    name: appCheckName,
    head_sha: head,
    external_id: `factory-recovery:${hash({ pull, base: BOOTSTRAP_BASE, head, tree: f.target.tree })}`,
    check_suite: { id: 131777308313 },
    completed_at: "2026-01-01T10:00:00Z",
    status: "completed",
    conclusion: "success",
  };
  const evidenceId = reviewSource === "codex-check" ? appCheckId : reviewId;
  function setApproved(approved) {
    if (reviewSource === "github-review") {
      f.currentReview.state = approved ? "APPROVED" : "DISMISSED";
    } else {
      const current = { ...appCheck, conclusion: approved ? "success" : "failure" };
      f.reads.set(appCheckPath, current);
      f.pages.set(appCheckList, { total_count: 1, check_runs: [structuredClone(current)] });
    }
  }
  setApproved(true);
  const checkPath = (kind, sha = head) =>
    `/commits/${sha}/check-runs?check_name=${encodeURIComponent(specs[kind].job)}&filter=latest&per_page=100`;
  for (const [kind, { run, job }] of Object.entries({ verify: f, review })) {
    f.pages.set(checkPath(kind, merge), { total_count: 0, check_runs: [] });
    f.pages.set(checkPath(kind), {
      total_count: 1,
      check_runs: [
        {
          id: job.id,
          name: specs[kind].job,
          head_sha: head,
          check_suite: { id: run.check_suite_id },
          app: { id: 15368 },
          get status() {
            return job.status;
          },
          get conclusion() {
            return job.conclusion;
          },
          details_url: `https://github.com/${repository.full_name}/actions/runs/${run.id}/job/${job.id}`,
        },
      ],
    });
  }
  const latestReview = f.pages.get(checkPath("review"));
  const supersedeReview = () => {
    latestReview.check_runs.push({
      ...latestReview.check_runs[0],
      id: 990,
      status: "waiting",
      conclusion: null,
    });
    latestReview.total_count++;
  };
  const runnerStore = new LifecycleStore(api);
  const reserve = (expectedHead) =>
    reserveBootstrap({
      api,
      store,
      expectedHead,
      reviewId: evidenceId,
      reviewSource,
      verifyRunId: String(verifyRunId),
      reviewRunId: String(reviewRunId),
      checkCost: () => true,
    });
  const event = {
    number: pull,
    action: "synchronize",
    repository,
    sender: owner,
    pull_request: { ...structuredClone(f.pull), draft: true },
  };
  const gate = (kind, changes = {}, payload = event) =>
    authorizeBootstrapJob({
      api,
      store: runnerStore,
      kind,
      env: {
        ...gateSettings,
        GITHUB_JOB: specs[kind].key,
        GITHUB_RUN_ID: String(kind === "verify" ? verifyRunId : reviewRunId),
        ...changes,
      },
      event: payload,
    });
  assert.equal((await reserve("b".repeat(39) + "a")).ok, false);
  supersedeReview();
  assert.equal((await reserve(head)).ok, false);
  latestReview.check_runs.pop();
  latestReview.total_count--;
  assert.equal(files.size, 1);
  assert.equal((await gate("verify")).ok, false);
  const reserved = await reserve(head);
  assert.equal(reserved.reason, "OWNER_PR_BOOTSTRAP_RESERVED");
  assert.equal(reserved.plan.target.reviewSource ?? "github-review", reviewSource);
  assert.equal((await reserve(head)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");

  const callbacks = [];
  function approve(kind) {
    const job = reserved.plan.jobs[kind];
    return approveOwnerProtection({
      api,
      store,
      kind,
      plan: reserved.plan,
      bootstrap: true,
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
  assert.equal((await gate("verify")).ok, false);
  assert.equal(files.has("owner-pr/claim-123.json"), false);
  setJobStatus(f, "waiting", null, false);
  assert.equal((await approve("review")).status, 503);
  setApproved(false);
  assert.equal((await approve("verify")).status, 503);
  assert.deepEqual(callbacks, []);
  setApproved(true);
  assert.equal((await approve("verify")).status, 204);
  setJobStatus(f, "in_progress");
  assert.deepEqual(await gate("verify"), {
    ok: true,
    reason: "OWNER_PR_BOOTSTRAP_VERIFIED",
    runId: String(verifyRunId),
    attempt: 1,
  });
  for (const changes of [
    { GITHUB_JOB: "gate" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_RUN_ID: String(reviewRunId) },
    { GITHUB_SHA: head, GITHUB_WORKFLOW_SHA: head },
    { FACTORY_EVENT_PICKUP_ENABLED: "true" },
  ]) {
    assert.equal((await gate("verify", changes)).ok, false, JSON.stringify(changes));
  }
  async function setStopped(stopped) {
    const snapshot = await store.read();
    snapshot.state.stopped = stopped;
    await store.save(
      snapshot.state,
      { "state.json": JSON.stringify(snapshot.state) },
      snapshot.ref
    );
  }
  await setStopped(true);
  assert.equal((await gate("verify")).ok, false);
  await setStopped(false);
  const deliveryPath = `owner-pr/claim-${verifyRunId}-delivery.json`;
  const delivery = files.get(deliveryPath);
  files.set(deliveryPath, JSON.stringify({ ...JSON.parse(delivery), status: "pending" }));
  assert.equal((await gate("verify")).ok, false);
  files.set(deliveryPath, delivery);

  setJobStatus(f, "completed", "success");
  f.job.steps = verifySteps.map((name) => ({ name, status: "completed", conclusion: "success" }));
  assert.equal((await approve("review")).status, 204);
  setJobStatus(review, "in_progress");
  assert.equal((await gate("review")).ok, false);
  const reviewEvent = { ...event, action: reviewAction };
  assert.equal((await gate("review", {}, reviewEvent)).ok, true);
  setApproved(false);
  assert.equal((await gate("review", {}, reviewEvent)).ok, false);
  setApproved(true);
  assert.deepEqual(callbacks, ["verify", "review"]);
  setJobStatus(review, "completed", "success");
  review.job.steps = [
    {
      name: "Verify the owner PR bootstrap CI and independent review",
      status: "completed",
      conclusion: "success",
    },
  ];
  assert.equal((await settleBootstrap({ api, store })).reason, "OWNER_PR_BOOTSTRAP_SETTLED");
  assert.equal(
    (await checkBootstrapMergeReady({ api, store })).reason,
    "OWNER_PR_BOOTSTRAP_MERGE_READY"
  );
  setApproved(false);
  assert.equal(
    (await checkBootstrapMergeReady({ api, store })).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_REVIEW"
  );
  setApproved(true);
  supersedeReview();
  assert.equal(
    (await checkBootstrapMergeReady({ api, store })).reason,
    "HOLD_OWNER_PR_BOOTSTRAP_CURRENT_CHECKS"
  );
  assert.equal((await reserve(head)).reason, "HOLD_OWNER_PR_BOOTSTRAP_USED");
}

test("bootstrap reserves only the nominated head, claims each quota job and proves verify before review", () =>
  exerciseBootstrap("github-review"));

test("App-reviewed bootstrap rechecks the App verdict before quota approval, at the gate and before merging", () =>
  exerciseBootstrap("codex-check"));
