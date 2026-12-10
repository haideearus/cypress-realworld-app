const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { runInNewContext } = require("node:vm");
const { load } = require("js-yaml");

const workflowFile = path.join(__dirname, "../../.github/workflows/factory-ci.yml");
const { jobs } = load(readFileSync(workflowFile, "utf8"));
const job = jobs.verify;
const runId = "48391973618";
const bot = "haideearus-software-factory[bot]";
const head = "098d90f93a3d4accde8230f0b507fa162a94177b";
const github = {
  event_name: "push",
  repository: "haideearus/cypress-realworld-app",
  repository_id: "1453935262",
  ref: "refs/heads/main",
  run_id: runId,
  run_attempt: 1,
  actor: bot,
  actor_id: "356310548",
  triggering_actor: bot,
  sha: head,
  event: {
    repository: { private: false },
    after: head,
    forced: false,
  },
};
const evaluate = (value, event = github) =>
  runInNewContext(value.slice(3, -2), {
    github: event,
    vars: { FACTORY_LIFECYCLE_MODE: "runner-time" },
    toJSON: JSON.stringify,
    format: (template, value) => template.replace("{0}", value),
    startsWith: (text, prefix) => String(text).startsWith(prefix),
    contains: (text, marker) => String(text).includes(marker),
  });

test("native verify uses a single quota-approved runner and checks admission before candidate code", () => {
  assert.deepEqual(Object.keys(jobs), ["verify"]);
  assert.equal(job.needs, undefined);
  assert.equal(job.if, undefined);
  assert.equal(evaluate(job.environment.name), "factory-pr-quota-ci-verify");
  const steps = job.steps;
  const [trustedCheckout, , gate, admissionCheck, candidateCheckout] = steps;
  assert.match(trustedCheckout.with.ref, /default_branch/);
  assert.equal(trustedCheckout.with["persist-credentials"], false);
  assert.match(gate.run, /ci-admission-cli\.cjs gate/);
  assert.equal(gate.id, "gate");
  assert.equal(admissionCheck.name, "Require current runner-time admission");
  assert.match(admissionCheck.env.ADMISSION_RUN, /steps\.gate\.outputs\.run_id/);
  assert.match(admissionCheck.env.ADMISSION_ATTEMPT, /steps\.gate\.outputs\.attempt/);
  assert.equal(candidateCheckout.with["persist-credentials"], false);
  assert.equal(candidateCheckout.with.ref, undefined);
  for (const step of steps) assert.ok(!step["continue-on-error"]);
  for (const command of [
    "factory-discovery-image.test.cjs",
    "yarn test:production:browser",
    "yarn cypress:run",
    "yarn test:factory",
  ]) {
    const required = steps.find((step) => step.run?.includes(command));
    assert.ok(required, command);
    assert.equal(required.if, undefined, command);
  }
});

test("a rerun or untrusted main push cannot select the funded verify environment", () => {
  const denied = "factory-pr-quota-rerun-denied";
  for (const event of [
    { ...github, run_attempt: 2 },
    { ...github, actor_id: "101267861" },
    { ...github, triggering_actor: "haideearus" },
    { ...github, event: { ...github.event, forced: true } },
    { ...github, event: { ...github.event, repository: { private: true } } },
  ]) assert.equal(evaluate(job.environment.name, event), denied);
});

test("verify stops before candidate checkout if the ledger denies or fails to identify the current run", {
  skip: process.platform === "win32" && !process.env.FACTORY_TEST_BASH,
}, () => {
  const step = job.steps.find(({ name }) => name === "Require current runner-time admission");
  assert.ok(step);
  const exact = {
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_PROTECTED_CI: "true",
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    ADMISSION_ALLOWED: "true",
    ADMISSION_RUN: runId,
    ADMISSION_ATTEMPT: "1",
  };
  for (const [name, overrides, expected] of [
    ["funded first attempt", {}, 0],
    ["denial", { ADMISSION_ALLOWED: "false" }, 1],
    ["no receipt", { ADMISSION_ALLOWED: "", ADMISSION_RUN: "", ADMISSION_ATTEMPT: "" }, 1],
    ["stale run", { ADMISSION_RUN: "1" }, 1],
    ["stale attempt", { ADMISSION_ATTEMPT: "2" }, 1],
    ["rerun", { GITHUB_RUN_ATTEMPT: "2", ADMISSION_ATTEMPT: "2" }, 1],
    ["protected legacy rerun", { FACTORY_LIFECYCLE_MODE: "legacy", GITHUB_RUN_ATTEMPT: "2" }, 1],
    ["unprotected legacy run", { FACTORY_LIFECYCLE_MODE: "legacy", FACTORY_PROTECTED_CI: "false" }, 0],
    ["unknown mode", { FACTORY_LIFECYCLE_MODE: "invalid" }, 1],
  ]) {
    const result = spawnSync(process.env.FACTORY_TEST_BASH || "bash", ["-e", "-c", step.run], {
      env: { ...process.env, ...exact, ...overrides },
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, name);
  }
});
