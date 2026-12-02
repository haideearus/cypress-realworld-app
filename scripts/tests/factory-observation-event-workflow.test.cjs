const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { load } = require("js-yaml");

test("only an exact verified issue opening can start the metered observation pickup job", () => {
  const file = path.resolve(__dirname, "../../.github/workflows/factory-wake.yml");
  const { observation_intake: intake, observation_pickup: pickup } = load(
    fs.readFileSync(file, "utf8")
  ).jobs;
  assert.ok(pickup);
  assert.equal(pickup.needs, "observation_intake");
  const verified = intake.steps.find((step) => step.run?.includes("observation-intake.cjs"));
  assert.equal(intake.outputs.reason, "${{ steps." + verified.id + ".outputs.reason }}");
  assert.equal(intake.outputs.issue, "${{ steps." + verified.id + ".outputs.issue }}");
  for (const expression of [
    "github.event_name == 'issues'",
    "github.event.action == 'opened'",
    "github.ref == 'refs/heads/main'",
    "github.run_attempt == 1",
    "needs.observation_intake.outputs.reason == 'OBSERVATION_VERIFIED'",
    "needs.observation_intake.outputs.issue == format('{0}', github.event.issue.number)",
    "vars.FACTORY_EVENT_PICKUP_ENABLED == 'true'",
    "vars.FACTORY_ENABLED == 'true'",
    "vars.FACTORY_AUTOMATION_ENABLED == 'true'",
    "github.event.repository.private == false",
  ])
    assert.ok(pickup.if.includes(expression), expression);
  const [checkout, , guard, app, run] = pickup.steps;
  assert.equal(checkout.with.ref, "${{ github.workflow_sha }}");
  assert.equal(checkout.with["persist-credentials"], false);
  assert.equal(guard.run, "node scripts/factory/cost-guard.cjs");
  assert.equal(app.uses, "./.github/actions/factory-app-token");
  assert.equal(run.run, "node scripts/factory/stage-pickup-cli.cjs");
  assert.equal(run.env.FACTORY_EVENT_PICKUP_ENABLED, "${{ vars.FACTORY_EVENT_PICKUP_ENABLED }}");
  assert.equal(run.env.FACTORY_STAGE_PICKUP_TOKEN, "${{ steps.app.outputs.token }}");
  assert.equal(run.env.GITHUB_TOKEN, "${{ github.token }}");
  assert.equal(pickup.permissions.issues, "read");
  assert.equal(pickup.permissions.actions, "read");
  assert.doesNotMatch(
    JSON.stringify(pickup),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|DATABASE_URL|DEPLOY_HOOK/
  );
});
