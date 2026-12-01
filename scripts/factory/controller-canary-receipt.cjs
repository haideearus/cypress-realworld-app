const assert = require("node:assert/strict");
const { appendFileSync, readFileSync } = require("node:fs");

const REPOSITORY = "haideearus/cypress-realworld-app";
const OWNER = "haideearus";
const OWNER_ID = 101267861;
const WORKFLOW_FILE = ".github/workflows/factory-controller-canary.yml";
const GATE = "Canary gate and isolated controller fixtures";
const ADMITTED = "Canary admitted work";
const SKIPPED = ["Canary unreserved work", "Canary stopped work"];

function verifiedRun(run, repositoryId, head) {
  assert.ok(Number.isSafeInteger(run?.id) && run.id > 0);
  assert.ok(Number.isSafeInteger(run.workflow_id) && run.workflow_id > 0);
  assert.equal(run.path, WORKFLOW_FILE);
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.run_attempt, 1);
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  assert.equal(run.head_branch, "main");
  assert.equal(run.head_sha, head);
  for (const repository of [run.repository, run.head_repository]) {
    assert.equal(repository?.full_name, REPOSITORY);
    assert.equal(String(repository.id), repositoryId);
    assert.equal(repository.private, false);
  }
  assert.equal(run.actor?.login, OWNER);
  assert.equal(run.triggering_actor?.login, OWNER);
  assert.equal(run.actor.id, OWNER_ID);
  assert.equal(run.triggering_actor.id, OWNER_ID);
  assert.equal(run.actor.type, "User");
  assert.equal(run.triggering_actor.type, "User");
}

function runnerInterval(job) {
  assert.ok(Number.isSafeInteger(job.runner_id) && job.runner_id > 0);
  assert.ok(Array.isArray(job.steps) && job.steps.length > 0);
  const start = Date.parse(job.started_at);
  const end = Date.parse(job.completed_at);
  assert.ok(Number.isFinite(start) && Number.isFinite(end) && end >= start);
  return { start, end, ms: end - start };
}

async function verifyReceipt({ event, repositoryId, head, get }) {
  assert.ok(/^[1-9][0-9]*$/.test(repositoryId));
  assert.ok(/^[a-f0-9]{40}$/.test(head));
  assert.equal(event.action, "completed");
  assert.equal(event.repository?.full_name, REPOSITORY);
  assert.equal(String(event.repository.id), repositoryId);
  assert.equal(event.repository.private, false);
  const candidate = event.workflow_run;
  verifiedRun(candidate, repositoryId, head);
  assert.equal(event.workflow?.id, candidate.workflow_id);
  assert.equal(event.workflow?.path, WORKFLOW_FILE);

  const root = `/repos/${REPOSITORY}/actions`;
  const attempt = `${root}/runs/${candidate.id}/attempts/1`;
  const [workflow, run, roster] = await Promise.all([
    get(`${root}/workflows/factory-controller-canary.yml`),
    get(attempt),
    get(`${attempt}/jobs?per_page=100`),
  ]);
  assert.equal(workflow.path, WORKFLOW_FILE);
  assert.equal(workflow.id, candidate.workflow_id);
  verifiedRun(run, repositoryId, head);
  assert.equal(run.id, candidate.id);
  assert.equal(run.workflow_id, candidate.workflow_id);
  assert.equal(run.actor.id, candidate.actor.id);
  assert.equal(roster.total_count, 4);
  assert.ok(Array.isArray(roster.jobs));
  assert.equal(roster.jobs.length, 4);
  assert.equal(new Set(roster.jobs.map((job) => job.id)).size, 4);
  for (const job of roster.jobs) {
    assert.ok(Number.isSafeInteger(job.id) && job.id > 0);
    assert.equal(job.run_id, run.id);
    // Older GitHub job payloads omit this field. The request names the exact attempt.
    assert.equal(job.run_attempt ?? 1, 1);
    assert.equal(job.head_sha, head);
    assert.equal(job.status, "completed");
  }

  const jobs = new Map(roster.jobs.map((job) => [job.name, job]));
  const gate = jobs.get(GATE);
  const admitted = jobs.get(ADMITTED);
  assert.equal(gate?.conclusion, "success");
  assert.equal(admitted?.conclusion, "success");
  for (const name of SKIPPED) {
    const job = jobs.get(name);
    assert.equal(job?.conclusion, "skipped");
    assert.ok(job.runner_id === null || job.runner_id === 0);
    assert.ok(job.runner_name === null || job.runner_name === "");
    assert.ok(Array.isArray(job.steps) && job.steps.length === 0);
  }

  const gateTime = runnerInterval(gate);
  const admittedTime = runnerInterval(admitted);
  assert.ok(admittedTime.start >= gateTime.end);
  return { runId: run.id, gateMs: gateTime.ms, admittedMs: admittedTime.ms };
}

async function main(env) {
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY);
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.GITHUB_REF_PROTECTED, "true");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_run");
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1");
  assert.equal(env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.ok(env.GITHUB_TOKEN);
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const get = async (path) => {
    const response = await fetch(`https://api.github.com${path}`, {
      redirect: "error",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    return response.json();
  };
  const { runId, gateMs, admittedMs } = await verifyReceipt({
    event,
    repositoryId: env.GITHUB_REPOSITORY_ID,
    head: env.GITHUB_WORKFLOW_SHA,
    get,
  });
  appendFileSync(
    env.GITHUB_STEP_SUMMARY,
    `Verified manual run ${runId}, attempt 1. GitHub reported ${gateMs} ms for the gate and ` +
      `${admittedMs} ms for the admitted job. The unreserved and stopped jobs had no runner.\n`,
    "utf8"
  );
}

if (require.main === module) {
  main(process.env).catch(() => {
    console.error("The exact GitHub canary run or terminal job roster could not be verified.");
    process.exitCode = 1;
  });
}

module.exports = { verifyReceipt };
