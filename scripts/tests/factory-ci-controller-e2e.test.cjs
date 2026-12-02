const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { main } = require("../factory/ci-admission-cli.cjs");
const { reserveExpectedCI } = require("../factory/ci-admission.cjs");
const { ROOT } = require("../factory/github.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const {
  CI_CLEANUP_MS,
  CI_TIMEOUTS,
  CI_WORKFLOW,
  CI_WORKFLOW_BLOB,
  routeKey,
} = require("../factory/native-ci-index.cjs");
const { OWNER, REPOSITORY } = require("../factory/policy.cjs");
const { initializeRunnerBudget } = require("../factory/resource-policy.cjs");
const fixtures = require("./helpers/lifecycle-fixture.cjs");

const runId = 46311481345;
const repo = { id: 100, full_name: REPOSITORY };
const head = "a".repeat(40);
const workflowSha = "b".repeat(40);
const mergeRefSha = "c".repeat(40);
const target = {
  event: "pull_request",
  head,
  headBranch: "agent/ticket",
  pullRequest: 18,
  repositoryId: "100",
  actorId: "900",
  workflowSha,
  workflowBlob: CI_WORKFLOW_BLOB,
};
const pr = {
  number: target.pullRequest,
  state: "open",
  head: { sha: head, ref: target.headBranch, repo },
  base: { ref: "main", repo },
};
const nativeRun = {
  id: runId,
  run_attempt: 1,
  status: "requested",
  event: target.event,
  head_sha: head,
  head_branch: target.headBranch,
  workflow_id: 42,
  path: CI_WORKFLOW,
  repository: repo,
  head_repository: repo,
  actor: { id: Number(target.actorId) },
  triggering_actor: { id: Number(target.actorId) },
  pull_requests: [pr],
};
const attemptPath = ROOT + "/actions/runs/" + runId + "/attempts/1";
const job = (key, timeoutMinutes = 1, cleanupMs = 1000) => ({
  key,
  timeoutMinutes,
  cleanupMs,
  recordsTokens: false,
});
const profile = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 12000000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("CI controller test profile"),
  jobs: {
    ci: Object.entries(CI_TIMEOUTS).map(([key, minutes]) => job(key, minutes, CI_CLEANUP_MS)),
    code: [job("code")],
    review: [job("review")],
    merge: [job("merge")],
  },
};

function terminalJob(name, id, start, end, conclusion = "success") {
  return {
    id,
    name,
    run_id: runId,
    run_attempt: 1,
    head_sha: head,
    status: "completed",
    conclusion,
    started_at: new Date(Date.UTC(2026, 10, 30, 14, 0, start)).toISOString(),
    completed_at: new Date(Date.UTC(2026, 10, 30, 14, 0, end)).toISOString(),
    runner_id: conclusion === "skipped" ? null : 101,
    steps: conclusion === "skipped" ? [] : [{ name: "sample" }],
  };
}

async function setup(t) {
  const { api: metadata, store } = await fixtures.setup({
    selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }),
  });
  const root = initializeRunnerBudget(fixtures.lifecycle("issue:10"), profile);
  await fixtures.admit(store, root);
  const snapshot = await store.read();
  await store.save({ ...snapshot.state, stopped: false }, {}, snapshot.ref);
  const directory = mkdtempSync(path.join(tmpdir(), "factory-native-ci-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const eventPath = path.join(directory, "event.json");
  const outputPath = path.join(directory, "output.txt");
  writeFileSync(outputPath, "");
  const env = {
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: outputPath,
    GITHUB_RUN_ID: String(runId),
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_SHA: workflowSha,
  };
  const statuses = [];
  const calls = [];
  const sample = { run: structuredClone(nativeRun), jobs: [] };
  const api = {
    async request(method, url, body) {
      calls.push({ method, url });
      if (method === "GET") {
        if (url === attemptPath) return structuredClone(sample.run);
        if (url === attemptPath + "/jobs?per_page=100")
          return { total_count: sample.jobs.length, jobs: structuredClone(sample.jobs) };
        if (url === ROOT + "/pulls/" + target.pullRequest) return structuredClone(pr);
        if (url === ROOT + "/actions/workflows/factory-ci.yml")
          return { id: 42, path: CI_WORKFLOW, state: "active" };
        if (url === ROOT + "/git/ref/heads/main") return { object: { sha: workflowSha } };
        if (
          [workflowSha, mergeRefSha].some(
            (sha) => url === ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + sha
          )
        )
          return { type: "file", path: CI_WORKFLOW, sha: CI_WORKFLOW_BLOB };
      }
      return metadata.request(method, url, body);
    },
  };
  const options = {
    api,
    writeStatus: (line) => statuses.push(line.trim()),
    sleep: async () => {
      throw new Error("Fixture stopped at gate retry");
    },
  };
  const controller = (action, overrides = {}, payload) => {
    writeFileSync(
      eventPath,
      JSON.stringify(payload ?? { action, workflow_run: { id: runId, run_attempt: 1 } })
    );
    return main("controller", { ...env, ...overrides }, options);
  };
  return {
    sample,
    calls,
    statuses,
    controller,
    reserve: () => reserveExpectedCI({ api, store, lifecycleId: root.id, target }),
    read: () => store.read(),
    load: () => store.load(root.id),
    gate: () =>
      main(
        "gate",
        {
          ...env,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_REF: "refs/pull/18/merge",
          GITHUB_WORKFLOW_SHA: mergeRefSha,
        },
        options
      ),
    gateOutput: () => readFileSync(outputPath, "utf8"),
  };
}

test("real controller binds requested/in_progress and settles completed exactly once", async (t) => {
  const s = await setup(t);
  const reserved = await s.reserve();
  assert.equal(reserved.ok, true);
  const { lifecycle: queued } = await s.load();
  assert.ok(queued.reserved.runnerMs > 0);
  assert.equal(queued.runnerBudget.grants[reserved.grantId].run, null);

  s.sample.run.status = "in_progress";
  await assert.rejects(s.gate(), /Fixture stopped at gate retry/);
  assert.equal(s.gateOutput(), "");
  s.sample.run.status = "requested";

  await s.controller("requested");
  const requested = await s.read();
  const binding = requested.state.nativeCI[routeKey(target)].attempts["1"];
  assert.equal(binding.runId, String(runId));
  assert.equal(binding.workflowId, "42");
  const { lifecycle: bound } = await s.load();
  assert.equal(bound.runnerBudget.grants[reserved.grantId].run.runAttempt, 1);
  assert.equal(bound.reserved.runnerMs, queued.reserved.runnerMs);

  s.sample.run.status = "in_progress";
  await s.controller("in_progress");
  assert.equal((await s.read()).ref, requested.ref, "replayed in-progress must not write");
  const beforeGate = s.calls.length;
  await s.gate();
  assert.deepEqual(s.gateOutput().trim().split("\n"), [
    "allowed=true",
    "run_id=" + runId,
    "attempt=1",
  ]);
  assert.ok(s.calls.slice(beforeGate).every(({ method }) => method === "GET"));

  s.sample.run.status = "completed";
  s.sample.jobs = [
    terminalJob("admission", 201, 0, 2),
    terminalJob("app", 202, 2, 12, "cancelled"),
    terminalJob("discovery_image", 203, 2, 7),
    terminalJob("verify", 204, 12, 12, "skipped"),
  ];
  await s.controller("completed");
  const { lifecycle: settled, ref } = await s.load();
  assert.equal(settled.runnerBudget.grants[reserved.grantId].status, "settled");
  assert.equal(settled.consumed.runnerMs, 17000, "count cancelled and parallel work separately");
  assert.equal(settled.reserved.runnerMs, 0);
  await s.controller("completed");
  assert.equal((await s.read()).ref, ref);
  assert.deepEqual(s.statuses, Array(4).fill("CI_EVIDENCE_RECORDED"));
});

test("controller rejects the wrong repo, a non-default branch and untrusted manual use", async (t) => {
  const s = await setup(t);
  const reserved = await s.reserve();
  assert.equal(reserved.ok, true);
  const snapshot = await s.read();
  const callCount = s.calls.length;
  await assert.rejects(
    s.controller("requested", { GITHUB_REPOSITORY: "somewhere/fork" }),
    /Untrusted CI repository/
  );
  await assert.rejects(
    s.controller("requested", { GITHUB_REF: "refs/heads/candidate" }),
    /Untrusted CI operation/
  );
  await assert.rejects(
    s.controller("requested", { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: "guest" }),
    /Untrusted CI event/
  );
  await assert.rejects(s.controller("cancelled"), /Untrusted CI event/);
  assert.equal(s.calls.length, callCount, "reject before reading or writing remote metadata");
  assert.equal((await s.read()).ref, snapshot.ref);
  assert.deepEqual(s.statuses, []);
});

test("controller holds forged workflow IDs and incomplete terminal job evidence", async (t) => {
  const s = await setup(t);
  const { ok, grantId } = await s.reserve();
  assert.equal(ok, true);
  const prepared = await s.read();
  s.sample.run.workflow_id = 43;
  await s.controller("requested");
  assert.equal(s.statuses.at(-1), "HOLD_CI_RESERVATION");
  assert.equal((await s.read()).ref, prepared.ref);

  s.sample.run.workflow_id = 42;
  await s.controller(
    null,
    { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR: OWNER },
    { inputs: { run_id: String(runId), run_attempt: "1" } }
  );
  assert.equal(s.statuses.at(-1), "CI_EVIDENCE_RECORDED");
  const { lifecycle: active, ref } = await s.load();
  s.sample.run.status = "completed";
  s.sample.jobs = [terminalJob("admission", 201, 0, 2)];
  await s.controller("completed");
  assert.equal(s.statuses.at(-1), "HOLD_CI_JOB_ROSTER");
  const { lifecycle: held, ref: heldRef } = await s.load();
  assert.equal(heldRef, ref);
  assert.equal(held.consumed.runnerMs, 0);
  assert.equal(held.reserved.runnerMs, active.reserved.runnerMs);
  assert.equal(held.runnerBudget.grants[grantId].status, "reserved");
});

test("default-branch workflow wiring invokes the controller with exact trigger phases", () => {
  const file = path.join(__dirname, "../../.github/workflows/factory-ci-admission.yml");
  const workflow = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(workflow.on.workflow_run, {
    workflows: ["Factory CI"],
    types: ["requested", "in_progress", "completed"],
  });
  const reconcile = workflow.jobs.reconcile;
  assert.match(reconcile.if, /github\.ref == 'refs\/heads\/main'/);
  assert.match(reconcile.if, /github\.event\.repository\.private == false/);
  assert.match(reconcile.if, /vars\.FACTORY_LIFECYCLE_MODE == 'runner-time'/);
  assert.equal(reconcile["runs-on"], "ubuntu-latest");
  assert.deepEqual(reconcile.permissions, {
    actions: "read",
    contents: "write",
    "pull-requests": "read",
  });
  assert.equal(reconcile.steps[0].with.ref, "$" + "{{ github.workflow_sha }}");
  assert.equal(reconcile.steps[0].with["persist-credentials"], false);
  assert.ok(
    reconcile.steps.some(
      ({ run }) => run === "node scripts/factory/ci-admission-cli.cjs controller"
    )
  );
  assert.doesNotMatch(JSON.stringify(workflow), /\b(?:secrets\.|upload-artifact|actions\/cache)\b/);
});
