const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const yaml = require("js-yaml");

const workflowFile = path.resolve(
  __dirname,
  "../../.github/workflows/factory-v3-runtime-qualification.yml"
);

function readWorkflow() {
  assert.ok(fs.existsSync(workflowFile), "the protected manual qualification workflow must exist");
  return yaml.load(fs.readFileSync(workflowFile, "utf8"));
}

test("the manual qualification runner opens only for the owner on protected main with pickup held", () => {
  const workflow = readWorkflow();
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const { qualification } = workflow.jobs;
  const condition = qualification.if.trim().replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  const sha = "1".repeat(40);
  const github = {
    repository: "haideearus/cypress-realworld-app",
    repository_id: "1453935262",
    event: { repository: { private: false }, sender: { id: 101267861 } },
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    ref_protected: true,
    sha,
    workflow_sha: sha,
    actor: "haideearus",
    actor_id: "101267861",
    triggering_actor: "haideearus",
    run_attempt: 1,
  };
  const vars = {
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "false",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
  };
  const admits = (githubChange, varsChange) =>
    vm.runInNewContext(condition, {
      github: { ...github, ...githubChange },
      vars: { ...vars, ...varsChange },
    });
  assert.equal(admits(), true);
  for (const change of [
    { event_name: "push" },
    { repository: "other/cypress-realworld-app" },
    { repository_id: "1" },
    { event: { ...github.event, repository: { private: true } } },
    { event: { ...github.event, sender: { id: 1 } } },
    { ref: "refs/heads/topic" },
    { ref_protected: false },
    { workflow_sha: "2".repeat(40) },
    { actor: "other" },
    { actor_id: "1" },
    { triggering_actor: "other" },
    { run_attempt: 2 },
  ])
    assert.equal(admits(change), false, JSON.stringify(change));
  for (const change of [
    { FACTORY_AUTOMATION_ENABLED: "true" },
    { FACTORY_AUTOMERGE_ENABLED: "true" },
    { FACTORY_ORDINARY_PICKUP_ENABLED: "true" },
    { FACTORY_DEPLOYMENT_HOLD: "false" },
  ])
    assert.equal(admits({}, change), false, JSON.stringify(change));
});

test("the hosted qualification gets only an exact read-only checkout and no secrets", () => {
  const workflow = readWorkflow();
  assert.deepEqual(workflow.permissions, {});
  const { qualification } = workflow.jobs;
  assert.deepEqual(qualification.permissions, { contents: "read" });
  assert.equal(qualification["runs-on"], "ubuntu-latest");
  const checkout = qualification.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, "${{ github.sha }}");
  assert.equal(checkout.with["persist-credentials"], false);
  const setup = qualification.steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
  assert.equal(setup.with["node-version"], "22.20.0");
  assert.doesNotMatch(JSON.stringify(workflow), /\bsecrets\s*[.\[]|github\.token/i);
});
