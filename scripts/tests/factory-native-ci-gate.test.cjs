const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { CI_WORKFLOW_BLOB, CI_CLEANUP_MS, CI_TIMEOUTS } = require("../factory/native-ci-index.cjs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const r = require("../factory/resource-policy.cjs");
const fixtures = require("./helpers/lifecycle-fixture.cjs");

const head = "a".repeat(40);
const workflowSha = "b".repeat(40);
const observedWorkflow = "c".repeat(40);
const blob = CI_WORKFLOW_BLOB;
const workflowPath = ".github/workflows/factory-ci.yml";
const repo = { id: 100, full_name: "haideearus/cypress-realworld-app" };
const target = {
  event: "pull_request",
  head,
  headBranch: "agent/ticket",
  pullRequest: 18,
  repositoryId: "100",
  actorId: "900",
  workflowSha,
  workflowBlob: blob,
};
const pr = {
  number: 18,
  state: "open",
  head: { sha: head, ref: target.headBranch, repo },
  base: { ref: "main", repo },
};
const run = {
  id: 123,
  run_attempt: 1,
  status: "in_progress",
  event: target.event,
  head_sha: head,
  head_branch: target.headBranch,
  workflow_id: 42,
  path: workflowPath,
  repository: repo,
  head_repository: repo,
  actor: { id: 900 },
  triggering_actor: { id: 900 },
  pull_requests: [pr],
};
const asPath = (attempt) => ROOT + "/actions/runs/123/attempts/" + attempt;
const context = { runId: "123", runAttempt: 1, workflowSha: observedWorkflow };
const budget = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 12000000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("fixture"),
};
const current = () => require("../factory/ci-admission.cjs");

async function setup({ jobTimeout = 30, ciCleanup = CI_CLEANUP_MS } = {}) {
  const job = (key, timeoutMinutes = 1) => ({
    key,
    timeoutMinutes,
    cleanupMs: Object.hasOwn(CI_TIMEOUTS, key) ? ciCleanup : 1000,
    recordsTokens: false,
  });
  const profile = {
    ...budget,
    jobs: {
      ci: [
        job("admission", 2),
        job("app", jobTimeout),
        job("discovery_image", 25),
        job("verify", 2),
      ],
      code: [job("code")],
      review: [job("review")],
      merge: [job("merge")],
    },
  };
  const s = await fixtures.setup({
    selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }),
  });
  const first = r.initializeRunnerBudget(fixtures.lifecycle("issue:10"), profile);
  const other = r.initializeRunnerBudget(fixtures.lifecycle("issue:11"), profile);
  await fixtures.admit(s.store, first);
  await fixtures.admit(s.store, other, "admit-11");
  const stopped = await s.store.read();
  await s.store.mutateLifecycle(
    { expectedRef: stopped.ref, id: first.id, mutationId: "owner-resume" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const data = { request: run, currentPR: pr, workflowBlob: blob };
  const api = {
    async request(method, endpoint) {
      assert.equal(method, "GET");
      if (endpoint === asPath(data.request.run_attempt)) return structuredClone(data.request);
      if (endpoint === asPath(data.request.run_attempt) + "/jobs?per_page=100")
        return structuredClone({ jobs: data.jobs || [], total_count: data.jobs?.length || 0 });
      if (endpoint === ROOT + "/pulls/18") return structuredClone(data.currentPR);
      if (endpoint === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: 42, path: workflowPath, state: "active" };
      if (endpoint === ROOT + "/git/ref/heads/main") return { object: { sha: workflowSha } };
      if (endpoint === ROOT + "/contents/" + workflowPath + "?ref=" + observedWorkflow)
        return { type: "file", path: workflowPath, sha: data.workflowBlob };
      if (endpoint === ROOT + "/contents/" + workflowPath + "?ref=" + workflowSha)
        return { type: "file", path: workflowPath, sha: blob };
      throw Error("Unexpected API path: " + endpoint);
    },
  };
  return {
    ...s,
    first,
    other,
    data,
    reserve: (root = first, expected = target) =>
      current().reserveExpectedCI({
        store: s.store,
        api,
        lifecycleId: root.id,
        target: expected,
      }),
    bind: (overrides = {}) =>
      current().bindNativeCI({ store: s.store, api, runId: "123", runAttempt: 1, ...overrides }),
    authorize: (overrides = {}) =>
      current().authorizeNativeCI({ store: s.store, api, context: { ...context, ...overrides } }),
    observe: () => s.store.load(first.id),
    settle: (runAttempt = 1) =>
      current().settleNativeCI({ store: s.store, api, runId: "123", runAttempt }),
  };
}

test("gate holds without a run grant and admits only its fresh, bound exact attempt", async () => {
  const s = await setup();
  assert.equal((await s.authorize()).ok, false);
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.authorize()).ok, false);
  assert.equal((await s.bind()).ok, true);
  assert.equal((await s.authorize()).ok, true);
  assert.equal((await s.authorize()).attempt, "1");
  assert.equal((await s.reserve()).reason, "HOLD_CI_ATTEMPT");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  s.data.workflowBlob = "e".repeat(40);
  assert.equal((await s.authorize()).ok, false);
  s.data.workflowBlob = blob;
  s.data.currentPR = { ...pr, head: { ...pr.head, sha: "f".repeat(40) } };
  assert.equal((await s.authorize()).ok, false);
});

test("durable conflicts, dispatch and stopped ledger cannot grant permission", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.reserve(s.other)).ok, false);
  s.data.request = { ...run, event: "workflow_dispatch" };
  assert.equal((await s.bind()).ok, false);
  s.data.request = run;
  const both = await Promise.all([s.bind(), s.bind()]);
  assert.ok(both.some((result) => result.ok));
  assert.equal((await s.authorize()).ok, true);
  const active = await s.observe();
  assert.equal(Object.keys(active.lifecycle.runnerBudget.grants).length, 1);
  await s.store.mutateLifecycle(
    { expectedRef: active.ref, id: s.first.id, mutationId: "owner-stop" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  assert.equal((await s.authorize()).ok, false);
});

test("an undersized CI runner bound cannot be reserved", async () => {
  const s = await setup({ jobTimeout: 29 });
  assert.equal((await s.reserve()).ok, false);
  assert.equal((await s.observe()).lifecycle.reserved.runnerMs, 0);
  const cleanup = await setup({ ciCleanup: 1000 });
  assert.equal((await cleanup.reserve()).reason, "HOLD_CI_JOB_BOUNDS");
});

test("the actual workflow puts both heavy jobs and the required success behind an exact attempt", () => {
  const file = readFileSync(path.join(__dirname, "../../.github/workflows/factory-ci.yml"), "utf8");
  const bytes = Buffer.from(file.replace(/\r\n/g, "\n"));
  const gitBlob = createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
  assert.equal(gitBlob, CI_WORKFLOW_BLOB);
  const jobs = file.split(/\r?\n(?=  [a-z_]+:)/);
  for (const [name, timeout] of Object.entries(CI_TIMEOUTS)) {
    const job = jobs.find((block) => block.startsWith("  " + name + ":"));
    assert.match(job, new RegExp("timeout-minutes: " + timeout + "\\b"));
    assert.match(job, /runs-on: ubuntu-latest/);
    assert.doesNotMatch(job, /continue-on-error:/);
  }
  assert.match(file, /upload-artifact[^\n]*\n\s*if: [^\n]*FACTORY_LIFECYCLE_MODE/);
  for (const name of ["app", "discovery_image"]) {
    const job = jobs.find((block) => block.startsWith("  " + name + ":"));
    assert.match(job, /needs:\s+admission/);
    assert.match(
      job,
      /needs\.admission\.outputs\.attempt == format\('\{0\}', github\.run_attempt\)/
    );
    assert.match(job, /needs\.admission\.outputs\.allowed == 'true'/);
  }
  const gate = jobs.find((block) => block.startsWith("  admission:"));
  assert.match(gate, /permissions:[\s\S]*actions: read/);
  assert.match(gate, /repository\.default_branch/);
  assert.doesNotMatch(gate, /(?:pull_request\.head|head_sha|secrets\.)/);
  const verify = jobs.find((block) => block.startsWith("  verify:"));
  assert.match(verify, /needs: \[admission, app, discovery_image\]/);
  assert.match(verify, /needs\.app\.outputs\.completed_attempt/);
  assert.match(verify, /needs\.discovery_image\.outputs\.completed_attempt/);
  assert.match(verify, /needs\.admission\.outputs\.attempt/);
  assert.match(
    verify,
    /\[\[ "\$APP_RESULT" == success && "\$DISCOVERY_IMAGE_RESULT" == success \]\]/
  );
});

test("partial rerun holds and a full rerun receives a fresh grant against the same balance", async () => {
  const s = await setup();
  assert.equal((await s.reserve()).ok, true);
  assert.equal((await s.bind()).ok, true);
  s.data.request = { ...run, status: "completed" };
  s.data.jobs = ["admission", "app", "discovery_image", "verify"].map((name, i) => ({
    id: 200 + i,
    name,
    run_id: 123,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion: "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:02.000Z",
  }));
  assert.equal((await s.settle()).ok, true);
  assert.equal((await s.settle()).ok, true);
  s.data.request = { ...run, run_attempt: 2 };
  s.data.jobs = [{ ...s.data.jobs[1], run_attempt: 2, status: "in_progress" }];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_REQUIRES_FULL_RERUN");
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, false);
  s.data.jobs = [{ ...s.data.jobs[0], name: "admission" }];
  assert.equal((await s.bind({ runAttempt: 2 })).reason, "HOLD_CI_RESERVING");
  assert.equal((await s.bind({ runAttempt: 2 })).ok, true);
  assert.equal((await s.authorize({ runAttempt: 2 })).ok, true);
  const balance = (await s.observe()).lifecycle;
  assert.equal(balance.consumed.runnerMs, 8000);
  assert.equal(Object.keys(balance.runnerBudget.grants).length, 2);
});
