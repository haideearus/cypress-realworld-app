const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { resolve, join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { load } = require("js-yaml");
const { cost } = require("./helpers/runtime-fixture.cjs");

const workflow = (name) =>
  load(readFileSync(resolve(__dirname, "../../.github/workflows", name + ".yml"), "utf8"));
const value = (name) => "$" + "{{ " + name + " }}";

test("the first protected schedule or exact timer uses the metered receiver and disables the legacy cycles", () => {
  const { jobs } = workflow("factory-automatic");
  const metered = jobs.pickup;
  assert.ok(metered, "a hosted receiver should invoke stage-pickup");
  assert.match(metered.if, /FACTORY_LIFECYCLE_MODE == 'runner-time'/);
  assert.match(metered.if, /github\.event\.repository\.private == false/);
  assert.match(metered.if, /github\.run_attempt == 1/);
  assert.match(metered.if, /github\.event_name == 'schedule'/);
  assert.match(metered.if, /inputs\.timer_tick/);
  assert.match(metered.if, /github\.actor == 'haideearus'/);
  assert.match(metered.if, /github\.actor == github\.triggering_actor/);
  assert.match(metered.if, /!inputs\.dry_run/);
  for (const input of ["ticket", "fix_pr", "wake_id"])
    assert.match(metered.if, new RegExp("inputs\\." + input + " == ''"));
  assert.match(jobs.pick.if, /FACTORY_LIFECYCLE_MODE != 'runner-time'/);
  assert.match(jobs.cycle1.if, /FACTORY_LIFECYCLE_MODE != 'runner-time'/);
  assert.match(jobs.merge.if, /FACTORY_LIFECYCLE_MODE != 'runner-time'/);
  assert.equal(metered["runs-on"], "ubuntu-latest");
  const [checkout, , guard, app, run] = metered.steps;
  assert.equal(checkout.with.ref, value("github.workflow_sha"));
  assert.equal(checkout.with["persist-credentials"], false);
  assert.match(checkout.with["sparse-checkout"], /scripts\/factory/);
  assert.equal(guard.run, "node scripts/factory/cost-guard.cjs");
  assert.equal(app.uses, "./.github/actions/factory-app-token");
  assert.equal(run.run, "node scripts/factory/stage-pickup-cli.cjs");
  assert.equal(run.env.GITHUB_TOKEN, value("github.token"));
  assert.equal(run.env.FACTORY_STAGE_PICKUP_TOKEN, value("steps.app.outputs.token"));
  assert.doesNotMatch(
    JSON.stringify(metered),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|upload-artifact|download-artifact/
  );
});

test("terminal settlement completes with its ordinary repo token before optional pickup preparation", () => {
  const { complete, continue: continuation } = workflow("factory-lifecycle-completion").jobs;
  const reconcile = complete.steps.at(-1);
  assert.equal(reconcile.run, "node scripts/factory/stage-completion-cli.cjs");
  assert.equal(reconcile.env.GITHUB_TOKEN, value("github.token"));
  assert.equal(complete.outputs.released, value("steps.terminal.outputs.released"));
  assert.equal(complete.outputs.lifecycleId, value("steps.terminal.outputs.lifecycleId"));
  assert.equal(complete.outputs.grantId, value("steps.terminal.outputs.grantId"));
  assert.equal(complete.permissions.actions, "read");
  assert.doesNotMatch(
    JSON.stringify(complete),
    /secrets\.|factory-app-token|FACTORY_STAGE_PICKUP_TOKEN/
  );
  assert.equal(continuation.needs, "complete");
  assert.match(continuation.if, /needs\.complete\.outputs\.released == 'true'/);
  assert.match(continuation.if, /github\.run_attempt == 1/);
  assert.match(continuation.if, /workflow_run\.head_repository\.full_name/);
  assert.match(continuation.if, /FACTORY_ENABLED.*true/);
  const [, , guard, app, run] = continuation.steps;
  assert.equal(guard.run, "node scripts/factory/cost-guard.cjs");
  assert.equal(app.uses, "./.github/actions/factory-app-token");
  assert.equal(run.run, "node scripts/factory/stage-pickup-cli.cjs");
  assert.equal(run.env.GITHUB_TOKEN, value("github.token"));
  assert.equal(run.env.FACTORY_STAGE_PICKUP_TOKEN, value("steps.app.outputs.token"));
  assert.equal(run.env.FACTORY_SETTLED_STAGE_GRANT_ID, value("needs.complete.outputs.grantId"));
  assert.equal(
    run.env.FACTORY_SETTLED_STAGE_LIFECYCLE_ID,
    value("needs.complete.outputs.lifecycleId")
  );
  assert.doesNotMatch(
    JSON.stringify(continuation),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|deploy.hook|upload-artifact|download-artifact/i
  );
  assert.equal(continuation.permissions.issues, "write");
  assert.equal(continuation.permissions.actions, "read");
});

test("an unsupported event or a missing zero-cost policy holds before constructing API clients", async () => {
  const { main } = require("../factory/stage-pickup-cli.cjs");
  const { env, services } = cost();
  const modelFree = { ...env };
  delete modelFree.CLAUDE_CODE_OAUTH_TOKEN;
  const sha = "b".repeat(40);
  Object.assign(modelFree, {
    GITHUB_SHA: sha,
    GITHUB_WORKFLOW_SHA: sha,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF:
      modelFree.GITHUB_REPOSITORY + "/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_EVENT_NAME: "issues",
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
  });
  const dir = mkdtempSync(join(tmpdir(), "factory-entrypoints-"));
  const file = join(dir, "event.json");
  try {
    writeFileSync(file, "{}");
    const common = { ...modelFree, GITHUB_EVENT_PATH: file };
    const dependencies = { makeApi: () => assert.fail("Untrusted entry instantiated API") };
    assert.equal((await main(common, dependencies)).reason, "HOLD_STAGE_PICKUP_PROVENANCE");
    assert.equal(
      (
        await main(
          { ...common, GITHUB_EVENT_NAME: "schedule", FACTORY_ZERO_COST_POLICY: "" },
          dependencies
        )
      ).reason,
      "HOLD_COST_CONFIGURATION"
    );
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
});

test("the terminal workflow executables reject an invalid event in fresh processes", () => {
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.GH_TOKEN;
  delete env.RENDER_DEPLOY_HOOK;
  const now = Date.now();
  services.verifiedAt = new Date(now - 60000).toISOString();
  services.validUntil = new Date(now + 60000).toISOString();
  const dir = mkdtempSync(join(tmpdir(), "factory-terminal-process-"));
  const file = join(dir, "event.json");
  const sha = "a".repeat(40);
  try {
    writeFileSync(file, "{}");
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot,
      GITHUB_EVENT_PATH: file,
      GITHUB_EVENT_NAME: "workflow_run",
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: sha,
      GITHUB_WORKFLOW_SHA: sha,
      GITHUB_WORKFLOW_REF:
        env.GITHUB_REPOSITORY +
        "/.github/workflows/factory-lifecycle-completion.yml@refs/heads/main",
      FACTORY_LIFECYCLE_MODE: "runner-time",
      FACTORY_ENABLED: "true",
      FACTORY_AUTOMATION_ENABLED: "true",
      GITHUB_TOKEN: "synthetic-workflow-token",
      FACTORY_STAGE_PICKUP_TOKEN: "synthetic-app-token",
      FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
    });
    for (const [command, reason] of [
      ["stage-completion-cli.cjs", "HOLD_STAGE_EVENT_PROVENANCE"],
      ["stage-pickup-cli.cjs", "HOLD_STAGE_RELEASE_RECEIPT"],
    ]) {
      const path = resolve(__dirname, "../factory", command);
      const child = spawnSync(process.execPath, [path], { env, encoding: "utf8", timeout: 5000 });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stderr, "");
      assert.equal(child.stdout.trim(), reason);
    }
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
});
