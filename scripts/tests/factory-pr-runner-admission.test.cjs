const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { load } = require("js-yaml");

const scope = {
  "factory-ci": { app: "ci-app", discovery_image: "ci-discovery", verify: "ci-verify" },
  "factory-review-status": { gate: "review-status" },
  "factory-review-gate": { gate: "review-target" },
  "factory-activity": { observe: "ci-activity" },
  "factory-wake": { wake: "ci-wake" },
};
const firstAttempt = "github.run_attempt == 1";
const firstSourceAttempt =
  "(github.event_name != 'workflow_run' || github.event.workflow_run.run_attempt == 1)";
const environmentName = (role) => `'factory-pr-quota-${role}'`;
const denied = environmentName("rerun-denied");
const expression = (body) => "${{ " + body + " }}";
const normalize = (value) => value.replace(/\s+/g, " ").trim();
const workflow = (name) =>
  load(readFileSync(resolve(__dirname, "../../.github/workflows/" + name + ".yml"), "utf8"));

function assertEnvironment(environment, role, attempts, context) {
  assert.ok(environment, `${context} is missing the runner protection environment`);
  assert.deepEqual(Object.keys(environment), ["name"], `${context} must create a deployment`);
  assert.equal(
    normalize(environment.name),
    expression(`${attempts} && ${environmentName(role)} || ${denied}`)
  );
}

test("native CI and both review paths require a real environment for every trigger", () => {
  for (const file of ["factory-ci", "factory-review-status", "factory-review-gate"]) {
    const jobs = workflow(file).jobs;
    for (const [key, role] of Object.entries(scope[file])) {
      assertEnvironment(jobs[key].environment, role, firstAttempt, `${file}/${key}`);
    }
  }
});

test("activity and wake require a real environment and fail closed on upstream reruns", () => {
  for (const file of ["factory-activity", "factory-wake"]) {
    const source = workflow(file);
    assert.ok(source.on.workflow_run.workflows.includes("Factory CI"));
    assert.ok(source.on.workflow_run.types.includes("completed"));
    assert.ok(source.on.issues);
    assert.ok(source.on.workflow_dispatch);
    const [[key, role]] = Object.entries(scope[file]);
    assertEnvironment(
      source.jobs[key].environment,
      role,
      `${firstAttempt} && ${firstSourceAttempt}`,
      `${file}/${key}`
    );
  }
  assert.ok(workflow("factory-wake").on.schedule);
});

test("admission scope retains the required names and existing job deadlines", () => {
  const ci = workflow("factory-ci");
  assert.deepEqual(ci.on.pull_request.branches, ["main"]);
  assert.deepEqual(ci.on.push.branches, ["main"]);
  assert.ok(ci.on.workflow_dispatch);
  assert.equal(ci.jobs.verify.name, undefined);
  assert.equal(ci.jobs.verify.if, expression("always()"));
  const review = workflow("factory-review-status");
  assert.equal(review.jobs.gate.name, "Factory review gate");
  assert.deepEqual(review.on.pull_request.types, [
    "opened", "synchronize", "reopened", "ready_for_review", "labeled",
  ]);
  const legacy = workflow("factory-review-gate");
  assert.deepEqual(legacy.on.pull_request_target.types, [
    "opened", "synchronize", "reopened", "ready_for_review",
  ]);
  assert.ok(legacy.on.workflow_dispatch);
  for (const [file, deadlines] of Object.entries({
    "factory-ci": { app: 30, discovery_image: 25, verify: 2 },
    "factory-review-status": { gate: 5 },
    "factory-review-gate": { gate: 5 },
    "factory-activity": { observe: 10 },
    "factory-wake": { wake: 5 },
  })) {
    const jobs = workflow(file).jobs;
    assert.deepEqual(Object.keys(jobs), Object.keys(deadlines));
    for (const [key, timeout] of Object.entries(deadlines)) {
      assert.equal(jobs[key]["timeout-minutes"], timeout);
      assert.equal(jobs[key]["runs-on"], "ubuntu-latest");
    }
  }
});
