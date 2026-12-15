const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const yaml = require("js-yaml");
const policy = require("../factory/policy.cjs");
const dir = ".github/workflows";
const flows = () =>
  fs
    .readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((name) => ({ name, flow: yaml.load(fs.readFileSync(path.join(dir, name), "utf8")) }));

test("the V3 wake, workers and completion use the same shared cost policy selection", () => {
  const workflows = new Set([
    "factory-wake.yml",
    "factory-funded-supervision.yml",
    "factory-lifecycle-stage.yml",
    "factory-lifecycle-completion.yml",
    "factory-metered-completion.yml",
  ]);
  const selection = new Set();
  for (const { name, flow } of flows()) {
    if (!workflows.has(name)) continue;
    const steps = Object.values(flow.jobs).flatMap(job => job.steps ?? []).filter(step =>
      Object.hasOwn(step.env ?? {}, "FACTORY_ZERO_COST_POLICY"));
    assert.ok(steps.length, name);
    for (const step of steps) selection.add(step.env.FACTORY_ZERO_COST_POLICY);
    workflows.delete(name);
  }
  assert.equal(workflows.size, 0);
  assert.equal(selection.size, 1);
  const [expression] = selection;
  const compact = expression.replace(/\s+/g, " ");
  assert.match(compact, /vars\.FACTORY_SHARED_ZERO_COST_POLICY_ENABLED == 'true' && \(vars\.FACTORY_SHARED_ZERO_COST_POLICY \|\| '\{\}'\)/);
  assert.match(compact, /vars\.FACTORY_SHARED_ZERO_COST_POLICY_ENABLED == 'false'\) && \(secrets\.FACTORY_ZERO_COST_POLICY \|\| '\{\}'\)/);
});

test("existing subscription checks reject newly supported paid provider routes and false-looking API keys", () => {
  for (const [key, value] of [
    ["CLAUDE_CODE_USE_ANTHROPIC_AWS", "1"],
    ["CLAUDE_CODE_USE_UNKNOWN_PROVIDER", "true"],
    ["ANTHROPIC_API_KEY", "false"],
  ])
    assert.throws(() => policy.assertSubscriptionEnv({ [key]: value }), /PAID_PATH_FORBIDDEN/);
});

test("every actual model invocation is preceded by trusted early and final credential-free cost gates", () => {
  let invocations = 0;
  for (const { name, flow } of flows())
    for (const [jobName, job] of Object.entries(flow.jobs || {})) {
      const steps = job.steps || [];
      for (let i = 0; i < steps.length; i++) {
        const model = steps[i];
        if (!String(model.uses || "").startsWith("anthropics/claude-code-action@")) continue;
        invocations++;
        const early = steps.findIndex((s) => s.id === "cost_preflight");
        const final = steps.findIndex((s) => s.id === "cost_boundary");
        const prepare = steps.findIndex((s) => s.id === "prepare");
        assert.ok(
          early >= 0 && early < prepare,
          `${name}/${jobName}: cost admission precedes preparation`
        );
        assert.ok(final > prepare && final < i, `${name}/${jobName}: cost recheck precedes model`);
        assert.equal(job["runs-on"], "ubuntu-latest");
        assert.equal(steps[final].env.FACTORY_COST_CHECK_ARGS, "true");
        assert.equal(
          steps[final].env.FACTORY_MODEL_ARGS,
          "${{ steps.prepare.outputs.claudeArgs }}"
        );
        for (const gate of [steps[early], steps[final]]) {
          assert.match(
            gate.run,
            /^node (?:"\$RUNNER_TEMP\/factory-control\/cost-guard\.cjs"|scripts\/factory\/cost-guard\.cjs)$/
          );
          assert.equal(
            gate.env.FACTORY_ZERO_COST_POLICY,
            "${{ secrets.FACTORY_ZERO_COST_POLICY }}"
          );
          assert.equal(
            gate.env.FACTORY_REPOSITORY_PRIVATE,
            "${{ github.event.repository.private }}"
          );
          assert.equal(gate.env.FACTORY_RUNNER_CLASS, "github-standard-public");
          assert.equal(
            gate.env.FACTORY_EXTERNAL_PICKUP_ENABLED,
            "${{ vars.FACTORY_EXTERNAL_PICKUP_ENABLED }}"
          );
          assert.equal(gate.env.FACTORY_CLAUDE_RUNTIME, model.uses);
          assert.equal(JSON.stringify(gate).includes("CLAUDE_CODE_OAUTH_TOKEN"), false);
        }
        assert.equal(JSON.stringify(model).includes("FACTORY_ZERO_COST_POLICY"), false);
        assert.notEqual(model["continue-on-error"], true);
        assert.equal(JSON.stringify(job.env || {}).includes("FACTORY_ZERO_COST_POLICY"), false);
      }
    }
  assert.ok(invocations > 0, "no model invocation coverage");
});

test("private cost policy reaches every reusable-model caller through an explicit secret mapping", () => {
  for (const { name, flow } of flows()) {
    if (flow.on?.workflow_call?.secrets?.CLAUDE_CODE_OAUTH_TOKEN)
      assert.deepEqual(
        flow.on.workflow_call.secrets.FACTORY_ZERO_COST_POLICY,
        { required: false },
        name
      );
    for (const [jobName, job] of Object.entries(flow.jobs || {})) {
      if (job.uses && job.secrets?.CLAUDE_CODE_OAUTH_TOKEN)
        assert.equal(
          job.secrets.FACTORY_ZERO_COST_POLICY,
          "${{ secrets.FACTORY_ZERO_COST_POLICY }}",
          name + "/" + jobName
        );
    }
  }
});

test("a missing or paid private policy halts the final workflow command before model execution", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-cost-boundary-"));
  try {
    for (const { name, flow } of flows())
      for (const job of Object.values(flow.jobs || {})) {
        if (
          !(job.steps || []).some((s) =>
            String(s.uses || "").startsWith("anthropics/claude-code-action@")
          )
        )
          continue;
        const gate = job.steps.find((s) => s.id === "cost_boundary");
        assert.ok(gate, name + ": actual final guard step is required");
        assert.notEqual(gate["continue-on-error"], true);
        const child = spawnSync(
          process.execPath,
          [path.resolve("scripts/factory/cost-guard.cjs")],
          {
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              GITHUB_REPOSITORY: "haideearus/cypress-realworld-app",
              FACTORY_REPOSITORY_PRIVATE: "false",
              FACTORY_RUNNER_CLASS: gate.env.FACTORY_RUNNER_CLASS,
              FACTORY_CLAUDE_RUNTIME: gate.env.FACTORY_CLAUDE_RUNTIME,
              FACTORY_COST_CHECK_ARGS: gate.env.FACTORY_COST_CHECK_ARGS,
              FACTORY_MODEL_ARGS: "--model claude-sonnet-5",
              FACTORY_ZERO_COST_POLICY: "",
              GITHUB_OUTPUT: path.join(temp, "not-created"),
            },
          }
        );
        assert.notEqual(child.status, 0, name);
        assert.match(child.stderr, /HOLD_COST_CONFIGURATION/);
        assert.equal(fs.existsSync(path.join(temp, "not-created")), false);
      }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("factory-originated CI and dependency artifact work is gated before any heavy side effect", () => {
  let ciPaths = 0;
  for (const { name, flow } of flows())
    for (const [jobName, job] of Object.entries(flow.jobs || {})) {
      const steps = job.steps || [];
      const heavy = steps.findIndex(
        (step) =>
          step.uses === "./.github/actions/factory-control" &&
          ["ci", "dep_ci"].includes(step.with?.operation)
      );
      const dependencyUpload =
        name === "factory-dependencies.yml"
          ? steps.findIndex((step) =>
              String(step.uses || "").startsWith("actions/upload-artifact@")
            )
          : -1;
      if (heavy < 0 && dependencyUpload < 0) continue;
      const gate = steps.findIndex(
        (step) =>
          step.uses === "./.github/actions/factory-control" &&
          step.with?.operation === "validate_zero_cost"
      );
      assert.ok(gate >= 0, name + "/" + jobName + ": financial admission missing");
      assert.ok(heavy < 0 || gate < heavy, name + "/" + jobName + ": CI before cost admission");
      assert.ok(
        dependencyUpload < 0 || gate < dependencyUpload,
        name + "/" + jobName + ": upload before cost admission"
      );
      assert.equal(steps[gate].with.zero_cost_policy, "${{ secrets.FACTORY_ZERO_COST_POLICY }}");
      assert.equal(JSON.stringify(steps[gate]).includes("CLAUDE_CODE_OAUTH_TOKEN"), false);
      ciPaths++;
    }
  assert.ok(ciPaths > 0);
});

test("trusted metadata admission executes the cost guard instead of falling through to a controller side effect", () => {
  const action = yaml.load(
    fs.readFileSync(
      process.env.FACTORY_COST_ACTION_FIXTURE || ".github/actions/factory-control/action.yml",
      "utf8"
    )
  );
  const command = action.runs.steps.find((step) => step.id === "run").run;
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  const child = spawnSync(bash, ["-e", "-c", command], {
    encoding: "utf8",
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      FACTORY_OPERATION: "validate_zero_cost",
      FACTORY_ZERO_COST_POLICY: "private-fixture-malformed",
    },
  });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /HOLD_COST_CONFIGURATION/);
  assert.equal((child.stdout + child.stderr).includes("private-fixture-malformed"), false);
});
