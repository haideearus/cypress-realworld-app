const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { load } = require("js-yaml");

const readWorkflow = (name) =>
  load(readFileSync(resolve(__dirname, "../../.github/workflows", name), "utf8"));
const stages = readWorkflow("factory-lifecycle-stage.yml");
const settlement = readWorkflow("factory-metered-completion.yml");
const jobs = { ...stages.jobs, ...settlement.jobs };

test("each V3 job always requires its own quota environment before runner allocation", () => {
  for (const role of ["stage", "observe", "complete"]) {
    const job = jobs[role];
    assert.deepEqual(job.environment, {
      name: "factory-ticket-trial-" + role,
      deployment: true,
    });
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.equal(job["timeout-minutes"], 2);
    for (const expression of [
      "github.repository_id == '1453935262'",
      "github.event.repository.private == false",
      "github.run_attempt == 1",
      "github.ref == format('refs/tags/factory-stage-{0}', inputs.controller_sha)",
      "github.workflow_sha == inputs.controller_sha",
      "vars.FACTORY_LIFECYCLE_MODE == 'runner-time'",
    ])
      assert.ok(job.if.includes(expression), role + " requires " + expression);
  }
  assert.equal(jobs.observe.needs, "stage");
  assert.match(jobs.observe.if, /needs\.stage\.result == 'success'/);
});

test("an active trial isolates the model review steps while keeping their ordinary path", () => {
  for (const role of ["stage", "observe"])
    for (const expression of [
      "vars.FACTORY_OBSERVATION_TRIAL_POLICY == '' ||",
      "github.actor_id == '356310548'",
      "github.actor == 'haideearus-software-factory[bot]'",
      "github.actor == github.triggering_actor",
    ])
      assert.ok(jobs[role].if.includes(expression), role + " requires " + expression);

  const { stage, observe } = jobs;
  const find = (job, id) => job.steps.find((step) => step.id === id);
  const admission = find(stage, "review_admission");
  const setup = stage.steps.find((step) => step.run?.includes("scanner-install.cjs"));
  const model = find(stage, "review");
  const reviewWitness = find(observe, "review_witness");
  for (const step of [admission, setup, model, reviewWitness])
    assert.match(step.if, /vars\.FACTORY_OBSERVATION_TRIAL_POLICY == ''/);

  assert.match(setup.if, /steps\.review_admission\.outputs\.reviewAdmitted == 'true'/);
  assert.match(model.if, /steps\.review_admission\.outputs\.reviewAdmitted == 'true'/);
  assert.equal(model.env.CLAUDE_CODE_OAUTH_TOKEN, "${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}");
  assert.match(reviewWitness.if, /needs\.stage\.outputs\.review_admitted == 'true'/);
  assert.equal(find(stage, "triage").run, "node scripts/factory/stage-child.cjs stage");
  assert.equal(find(observe, "triage_witness").run, "node scripts/factory/stage-child.cjs observe");
});

test("completion can still settle the exact reserved run after the trial setting is cleared", () => {
  const { complete } = jobs;
  assert.doesNotMatch(complete.if, /FACTORY_OBSERVATION_TRIAL_POLICY|FACTORY_(ENABLED|AUTOMATION_ENABLED)/);
  assert.match(complete.if, /vars\.FACTORY_METERED_COMPLETION == 'reserved'/);
  assert.match(complete.if, /github\.actor_id == vars\.FACTORY_METERED_COMPLETION_ACTOR_ID/);
  assert.match(complete.if, /github\.actor == github\.triggering_actor/);
  const runner = complete.steps.find((step) => step.run);
  assert.equal(runner.run, "node scripts/factory/metered-completion-cli.cjs");
  assert.doesNotMatch(
    JSON.stringify(complete),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|DATABASE_URL|DEPLOY_HOOK|actions\/upload-artifact/
  );
});
