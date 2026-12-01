const assert = require("node:assert/strict");
const test = require("node:test");
const { verifyReceipt } = require("../factory/controller-canary-receipt.cjs");

const repository = { id: 501, full_name: "haideearus/cypress-realworld-app", private: false };
const actor = { id: 101267861, login: "haideearus", type: "User" };
const head = "a".repeat(40);
const path = ".github/workflows/factory-controller-canary.yml";

function fixture() {
  const run = {
    id: 14,
    workflow_id: 23,
    path,
    event: "workflow_dispatch",
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    head_branch: "main",
    head_sha: head,
    repository,
    head_repository: repository,
    actor: { ...actor },
    triggering_actor: { ...actor },
  };
  const workflow = { id: 23, path };
  const event = structuredClone({ action: "completed", repository, workflow, workflow_run: run });
  const intervals = [
    ["Canary gate and isolated controller fixtures", "success", 1, 0, 7],
    ["Canary admitted work", "success", 2, 8, 11],
    ["Canary unreserved work", "skipped", null, 8, 8],
    ["Canary stopped work", "skipped", null, 8, 8],
  ];
  const roster = {
    total_count: 4,
    jobs: intervals.map(([name, conclusion, runner, start, end], index) => ({
      id: index + 10,
      name,
      run_id: 14,
      run_attempt: 1,
      head_sha: head,
      status: "completed",
      conclusion,
      runner_id: runner,
      runner_name: runner ? "GitHub Actions 1" : "",
      steps: runner ? [{ name: "Fixture" }] : [],
      started_at: new Date(start * 1000).toISOString(),
      completed_at: new Date(end * 1000).toISOString(),
    })),
  };
  const actions = `/repos/${repository.full_name}/actions`;
  const attempt = `${actions}/runs/14/attempts/1`;
  const paths = [`${actions}/workflows/factory-controller-canary.yml`, attempt, `${attempt}/jobs?per_page=100`];
  const responses = new Map(paths.map((request, i) => [request, [workflow, run, roster][i]]));
  const reads = [];
  const verify = () => verifyReceipt({
    event,
    repositoryId: String(repository.id),
    head,
    async get(request) {
      reads.push(request);
      assert.ok(responses.has(request));
      return responses.get(request);
    },
  });
  return { event, run, workflow, roster, paths, reads, verify };
}

test("verifies only the exact attempt and reports observed runner intervals", async () => {
  const f = fixture();
  assert.deepEqual(await f.verify(), { runId: 14, gateMs: 7000, admittedMs: 3000 });
  assert.deepEqual(f.reads, f.paths);
});

test("rejects a wrong actor, fork, head or rerun before making a GitHub read", async (t) => {
  const changes = {
    actor: { id: 602, login: "another-user" },
    head_repository: { ...repository, id: 502 },
    head_sha: "b".repeat(40),
    run_attempt: 2,
  };
  for (const [field, value] of Object.entries(changes)) {
    await t.test(field, async () => {
      const f = fixture();
      f.event.workflow_run[field] = value;
      await assert.rejects(f.verify());
      assert.deepEqual(f.reads, []);
    });
  }
});

test("the live workflow and attempt must identify the same completed run", async () => {
  const wrongWorkflow = fixture();
  wrongWorkflow.workflow.id++;
  await assert.rejects(wrongWorkflow.verify());
  const wrongAttempt = fixture();
  wrongAttempt.run.run_attempt++;
  await assert.rejects(wrongAttempt.verify());
});

test("the webhook workflow and numeric owner must match the pinned public identity", async (t) => {
  for (const [label, change] of Object.entries({
    wrongWorkflowId: ({ event }) => event.workflow.id++,
    wrongWorkflowPath: ({ event }) => { event.workflow.path = ".github/workflows/other.yml"; },
    missingWorkflow: ({ event }) => { delete event.workflow; },
    sameLoginDifferentOwner: ({ event, run }) => {
      for (const value of [event.workflow_run, run]) {
        value.actor.id = 601;
        value.triggering_actor.id = 601;
      }
    },
  })) {
    await t.test(label, async () => {
      const f = fixture();
      change(f);
      await assert.rejects(f.verify());
      assert.deepEqual(f.reads, []);
    });
  }
});

test("rejects incomplete, repeated, already allocated or out-of-order jobs", async (t) => {
  const corruptions = {
    incomplete: (jobs) => jobs.pop(),
    duplicate: (jobs) => { jobs[2].id = jobs[3].id; },
    allocated: (jobs) => { jobs[2].runner_id = 17; },
    allocatedName: (jobs) => { jobs[2].runner_name = "GitHub Actions 1"; },
    missingRunnerId: (jobs) => { delete jobs[2].runner_id; },
    missingRunnerName: (jobs) => { delete jobs[3].runner_name; },
    startedStep: (jobs) => { jobs[3].steps = [{ name: "Fixture" }]; },
    wrongRun: (jobs) => { jobs[1].run_id++; },
    tooEarly: (jobs) => { jobs[1].started_at = jobs[0].started_at; },
    missingTiming: (jobs) => { delete jobs[1].completed_at; },
  };
  for (const [label, change] of Object.entries(corruptions)) {
    await t.test(label, async () => {
      const f = fixture();
      change(f.roster.jobs);
      await assert.rejects(f.verify());
    });
  }
});
