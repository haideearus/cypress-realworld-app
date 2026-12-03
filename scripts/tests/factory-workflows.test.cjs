const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");
const root = path.resolve(__dirname, "../..");
function load(name) {
  return yaml.load(fs.readFileSync(path.join(root, ".github/workflows", name), "utf8"));
}
test("every factory ledger user preserves waiting work and keeps the active writer running", () => {
  let ledgerUsers = 0;
  const directory = path.join(root, ".github/workflows");
  for (const name of fs.readdirSync(directory).filter((file) => /\.ya?ml$/.test(file))) {
    const flow = load(name);
    const entries = [["workflow", flow], ...Object.entries(flow.jobs || {})];
    for (const [scope, job] of entries) {
      if (job.concurrency?.group !== "factory-ledger") continue;
      ledgerUsers++;
      assert.equal(
        job.concurrency.queue,
        "max",
        `${name}: ${scope} must preserve pending ledger jobs`
      );
      assert.equal(
        job.concurrency["cancel-in-progress"],
        false,
        `${name}: ${scope} must preserve the active ledger writer`
      );
    }
  }
  assert.ok(ledgerUsers > 0, "Expected workflows using the shared ledger");
});

test("entry point admits only explicit manual operations and uses standard runners", () => {
  const flow = load("factory-agents.yml");
  assert.deepEqual(Object.keys(flow.on), ["workflow_dispatch"]);
  assert.deepEqual(flow.on.workflow_dispatch.inputs.operation.options, [
    "initialize",
    "run",
    "recover",
    "review",
    "cancel",
  ]);
  assert.equal(flow.permissions.contents, "read");
  assert.ok(flow.jobs.admit.if.includes("inputs.operation == 'recover'"));
  assert.equal(flow.jobs.admit.steps.at(-1).with.operation, "admit");
  for (const job of Object.values(flow.jobs))
    if (job["runs-on"]) assert.equal(job["runs-on"], "ubuntu-latest");
});

test("five serial cycles execute only the preceding cycle's reserved retry", () => {
  const flow = load("factory-agents.yml");
  assert.deepEqual(
    Object.keys(flow.jobs).filter((name) => /^cycle\d+$/.test(name)),
    ["cycle1", "cycle2", "cycle3", "cycle4", "cycle5"]
  );
  for (let number = 2; number <= 5; number++) {
    const name = `cycle${number}`;
    const previous = `cycle${number - 1}`;
    const job = flow.jobs[name];
    assert.equal(job.needs, previous);
    assert.equal(
      job.if,
      "${{ needs." + previous + ".outputs.retry == 'true' && vars.FACTORY_ENABLED == 'true' }}"
    );
    assert.equal(job.uses, "./.github/workflows/factory-cycle.yml");
    assert.equal(job.with.slot, name);
    for (const field of ["ticket", "grantId", "head"])
      assert.equal(job.with[field], "${{ needs." + previous + ".outputs." + field + " }}");
    assert.deepEqual(job.permissions, flow.jobs.cycle1.permissions);
    assert.deepEqual(job.secrets, flow.jobs.cycle1.secrets);
  }
});
test("model job token cannot publish and only the model step receives a subscription credential", () => {
  const flow = load("factory-model.yml");
  const job = flow.jobs.agent;
  assert.deepEqual(job.permissions, {
    actions: "read",
    contents: "read",
    issues: "read",
    "pull-requests": "read",
  });
  const steps = job.steps;
  const modelIndex = steps.findIndex((s) =>
    String(s.uses || "").startsWith("anthropics/claude-code-action@")
  );
  assert.ok(modelIndex > 0);
  assert.ok(steps.slice(0, modelIndex).some((s) => s.id === "prepare"));
  assert.equal(
    steps[modelIndex].with.claude_code_oauth_token,
    "${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}"
  );
  for (const step of steps) {
    assert.equal(step.with?.anthropic_api_key, undefined);
    assert.equal(step.env?.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    if (step !== steps[modelIndex])
      assert.ok(!JSON.stringify(step).includes("secrets.CLAUDE_CODE_OAUTH_TOKEN"));
  }
  assert.equal(typeof job["timeout-minutes"], "string");
  assert.ok(job.if.includes("FACTORY_ENABLED"));
});
test("review is a separate readonly-role job and publisher never executes model artifacts", () => {
  const flow = load("factory-cycle.yml");
  assert.equal(flow.jobs.coding.with.phase, "code");
  assert.equal(flow.jobs.review.with.phase, "review");
  assert.equal(flow.jobs.coding.permissions.contents, "read");
  assert.equal(flow.jobs.review.permissions.contents, "read");
  assert.equal(flow.jobs.publish.permissions.contents, "write");
  assert.equal(flow.jobs.publish.permissions["pull-requests"], "write");
  const publishing = flow.jobs.publish.steps
    .filter((s) => s.run)
    .map((s) => s.run)
    .join("\n");
  assert.equal(
    publishing,
    "",
    "publication only invokes the trusted controller action, never artifact scripts"
  );
  assert.ok(flow.jobs.review.needs.includes("reserve_review"));
});
test("cycle review can follow intentionally skipped coding when its reservation succeeds", () => {
  const { review } = load("factory-cycle.yml").jobs;
  assert.equal(
    review.if,
    "${{ !cancelled() && needs.reserve_review.result == 'success' && needs.reserve_review.outputs.ready == 'true' }}"
  );
});
test("third-party actions are immutable and model workflows contain no paid or production secrets", () => {
  for (const name of [
    "factory-agents.yml",
    "factory-cycle.yml",
    "factory-model.yml",
    "factory-review-gate.yml",
    "factory-pr-review.yml",
    "factory-review-status.yml",
  ]) {
    const flow = load(name);
    for (const [jobName, job] of Object.entries(flow.jobs))
      for (const step of job.steps || []) {
        if (step.uses && !step.uses.startsWith("./")) assert.match(step.uses, /@[a-f0-9]{40}$/);
        for (const secret of JSON.stringify(step).matchAll(/secrets\.([A-Z_]+)/g)) {
          if (
            name === "factory-cycle.yml" &&
            jobName === "publish" &&
            step.uses === "./.github/actions/factory-app-token"
          )
            assert.equal(secret[1], "FACTORY_GITHUB_APP_PRIVATE_KEY");
          else if (["cost_preflight", "cost_boundary"].includes(step.id)) {
            assert.equal(secret[1], "FACTORY_ZERO_COST_POLICY");
            assert.equal(step.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
          } else if (
            step.uses === "./.github/actions/factory-control" &&
            step.with?.operation === "validate_zero_cost"
          ) {
            assert.equal(secret[1], "FACTORY_ZERO_COST_POLICY");
            assert.equal(JSON.stringify(step).includes("CLAUDE_CODE_OAUTH_TOKEN"), false);
          } else assert.equal(secret[1], "CLAUDE_CODE_OAUTH_TOKEN");
        }
      }
  }
});
test("owner PR review is explicitly dispatched and reuses the restricted readonly review role", () => {
  const entry = load("factory-agents.yml");
  assert.ok(entry.jobs.admit_pr.if.includes("inputs.operation == 'review'"));
  assert.ok(entry.jobs.review_existing.if.includes("FACTORY_ENABLED"));
  const flow = load("factory-pr-review.yml");
  assert.deepEqual(Object.keys(flow.on), ["workflow_call"]);
  assert.equal(flow.jobs.review.with.phase, "review");
  assert.equal(flow.jobs.review.permissions.contents, "read");
  assert.ok(flow.jobs.review.if.includes("needs.ci.outputs.passed == 'true'"));
  assert.equal(flow.jobs.publish, undefined);
  assert.equal(flow.jobs.assess.steps.at(-1).with.operation, "assess_pr");
});
test("CI dispatch correlation is exposed without holding the cancellation queue while polling", () => {
  const ci = load("factory-ci.yml");
  assert.equal(ci.on.workflow_dispatch.inputs.factory_request_id.type, "string");
  assert.ok(ci["run-name"].includes("inputs.factory_request_id"));
  for (const name of ["factory-cycle.yml", "factory-pr-review.yml"]) {
    const job = load(name).jobs.ci;
    assert.equal(job.permissions.contents, "write");
    assert.equal(job.permissions.actions, "write");
    assert.equal(job.concurrency, undefined);
  }
});
test("required CI waits for both isolated test jobs and fails closed", () => {
  const { jobs } = load("factory-ci.yml");
  assert.deepEqual(jobs.verify.needs, ["admission", "app", "discovery_image"]);
  assert.equal(jobs.app.needs, "admission");
  assert.equal(jobs.discovery_image.needs, "admission");
  assert.equal(jobs.verify.if, "${{ always() }}");
  assert.deepEqual(jobs.verify.permissions, {});
  assert.equal(jobs.verify["continue-on-error"], undefined);
  assert.equal(jobs.verify.steps.length, 1);
  const [gate] = jobs.verify.steps;
  assert.equal(gate.if, undefined);
  assert.equal(gate["continue-on-error"], undefined);
  assert.equal(gate.env.APP_RESULT, "${{ needs.app.result }}");
  assert.equal(gate.env.DISCOVERY_IMAGE_RESULT, "${{ needs.discovery_image.result }}");
  assert.equal(gate.env.ADMISSION_ATTEMPT, "${{ needs.admission.outputs.attempt }}");
  assert.match(
    gate.run,
    /\[\[ "\$APP_RESULT" == success && "\$DISCOVERY_IMAGE_RESULT" == success \]\]/
  );
  assert.match(gate.run, /"\$ADMISSION_ATTEMPT" == "\$GITHUB_RUN_ATTEMPT"/);
  assert.match(gate.run, /"\$APP_ATTEMPT" == "\$GITHUB_RUN_ATTEMPT"/);
  assert.match(gate.run, /"\$IMAGE_ATTEMPT" == "\$GITHUB_RUN_ATTEMPT"/);

  const smoke = jobs.discovery_image.steps;
  const scanner = smoke.findIndex(
    (step) => step.run === "node scripts/factory/secret-scan.cjs source"
  );
  const test = smoke.findIndex((step) => step.env?.FACTORY_DISCOVERY_IMAGE_TEST === "true");
  assert.ok(scanner >= 0 && scanner < test, "scan source before building and running the image");
  assert.equal(smoke[test].run, "node --test scripts/tests/factory-discovery-image.test.cjs");
  assert.equal(smoke[test]["continue-on-error"], undefined);
  assert.equal(
    smoke.find((step) => step.uses?.startsWith("actions/checkout@")).with["persist-credentials"],
    false
  );
});
test("native CI selects a protected environment before every runner, including admission", () => {
  const { runInNewContext } = require("node:vm");
  const workflow = load("factory-ci.yml");
  const branch = "factory-calibration/p12-queue-disabled-20261202";
  const parent = "fcca996cafa06f5bc2876f348b7742877c98eb26";
  const repo = "1453935262";
  const publicRepo = { id: Number(repo), private: false };
  const pr = {
    repository_id: repo,
    event_name: "pull_request",
    head_ref: branch,
    ref: "refs/pull/345/merge",
    event: { repository: publicRepo, pull_request: { head: { repo: publicRepo } } },
    run_attempt: 1,
  };
  const main = {
    repository_id: repo,
    event_name: "push",
    ref: "refs/heads/main",
    actor: "haideearus",
    actor_id: "101267861",
    triggering_actor: "haideearus",
    sha: "4".repeat(40),
    event: {
      repository: publicRepo, before: parent, after: "4".repeat(40),
      forced: false, head_commit: { message: "release" },
    },
    run_attempt: 1,
  };
  const values = [
    [pr, "pr"],
    [{ ...pr, run_attempt: 2 }, "pr"],
    [{ ...pr, head_ref: "unrelated" }, null],
    [{ ...pr, event: { pull_request: { head: { repo: { id: 8 } } } } }, null],
    [{ ...pr, repository_id: "8" }, null],
    [{ ...pr, event_name: "workflow_dispatch", ref: "refs/heads/" + branch }, "pr"],
    [{ ...pr, event_name: "workflow_dispatch", ref: "refs/heads/main" }, null],
    [main, "main"],
    [{ ...main, run_attempt: 2 }, "main"],
    [{ ...main, event: { ...main.event, before: "8".repeat(40) } }, null],
    [
      {
        ...main,
        event: { ...main.event, before: "8".repeat(40), head_commit: { message: "[factory-bootstrap-ci]" } },
      },
      "main",
    ],
    [{ ...main, ref: "refs/heads/unrelated" }, null],
  ];
  const role = {
    admission: "admission",
    app: "app",
    discovery_image: "discovery",
    verify: "verify",
  };
  const evaluate = (input, github, mode) => {
    assert.match(input, /^\$\{\{[\s\S]+\}\}$/);
    return runInNewContext(input.slice(3, -2), {
      github,
      vars: { FACTORY_LIFECYCLE_MODE: mode },
      startsWith: (text, prefix) => String(text ?? "").toLowerCase().startsWith(prefix.toLowerCase()),
      toJSON: (value) => JSON.stringify(value ?? null),
      format: (pattern, value) => pattern.replace("{0}", String(value)),
      contains: (text, marker) =>
        String(text ?? "")
          .toLowerCase()
          .includes(marker.toLowerCase()),
    });
  };
  const ticket = {
    ...pr,
    head_ref: "agent/factory-333",
    base_ref: "main",
    ref: "refs/pull/336/merge",
    event: {
      repository: publicRepo,
      pull_request: { number: 336, head: { repo: publicRepo }, base: { repo: publicRepo } },
    },
  };
  const denied = "factory-pr-quota-rerun-denied";
  const withPr = (changes) => ({
    ...ticket, event: { ...ticket.event, pull_request: { ...ticket.event.pull_request, ...changes } },
  });
  const normalRoutes = [
    ["runner-time", ticket, true],
    ["runner-time", { ...ticket, head_ref: "owner/topic" }, true],
    ["runner-time", { ...ticket, head_ref: branch }, true],
    ["runner-time", { ...ticket, run_attempt: 2 }, false],
    ["runner-time", { ...ticket, repository_id: "8" }, false],
    ["runner-time", { ...ticket, ref: "refs/pull/335/merge" }, false],
    ["runner-time", { ...ticket, base_ref: "release" }, false],
    ["runner-time", withPr({ head: { repo: { id: 8 } } }), false],
    ["runner-time", withPr({ base: { repo: { id: 8 } } }), false],
    ["runner-time", { ...ticket, event: { ...ticket.event, repository: { private: true } } }, false],
    ["runner-time", { ...ticket, event: { ...ticket.event, repository: {} } }, false],
    ["runner-time", { ...ticket, event_name: "workflow_dispatch", ref: "refs/heads/" + branch }, false],
    ["runner-time", main, false],
    ["runner-time", { ...main, event: { ...main.event, before: "a".repeat(40), head_commit: { message: "[factory-bootstrap-ci]" } } }, false],
    ["unknown-mode", ticket, false],
    ["unknown-mode", main, false],
    ["legacy", ticket, false],
    ["", ticket, false],
    ["legacy", { ...ticket, event_name: "workflow_dispatch", ref: "refs/heads/agent/factory-333" }, false],
  ];
  assert.deepEqual(Object.keys(workflow.jobs), Object.keys(role));
  for (const [key, job] of Object.entries(workflow.jobs)) {
    assert.equal(job["runs-on"], "ubuntu-latest");
    for (const [mode, github, allowed] of normalRoutes) {
      const expected = allowed ? `factory-pr-quota-ci-${role[key]}` : denied;
      assert.equal(evaluate(job.environment?.name, github, mode), expected, `${key} ${mode} ${github.ref}`);
      assert.equal(evaluate(job.environment?.deployment, github, mode), true);
    }
    assert.equal(job.environment?.deployment, workflow.env?.FACTORY_PROTECTED_CI);
    for (const [github, scope] of values) {
      const expected = !scope
        ? "factory-bootstrap-ci-off"
        : github.run_attempt === 1
          ? `factory-bootstrap-${scope}-${role[key]}`
          : "factory-bootstrap-ci-rerun-denied";
      for (const mode of ["", "legacy"]) {
        assert.equal(evaluate(job.environment?.name, github, mode), expected);
        assert.equal(evaluate(job.environment?.deployment, github, mode), Boolean(scope));
      }
    }
  }
  const upload = workflow.jobs.app.steps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@")
  );
  assert.match(upload.if, /env\.FACTORY_PROTECTED_CI != 'true'/);
  for (const key of ["app", "discovery_image"]) {
    const marker = workflow.jobs[key].steps.find((step) => step.id === "complete");
    assert.match(marker.if, /env\.FACTORY_PROTECTED_CI == 'true'/);
  }
  assert.equal(workflow.jobs.verify.if, "${{ always() }}");
  assert.match(workflow.jobs.verify.steps[0].run, /"\$GITHUB_RUN_ATTEMPT" == 1/);
});
test("gate runs from trusted default-branch source without a model credential or PR checkout", () => {
  const flow = load("factory-review-gate.yml");
  assert.ok(flow.on.pull_request_target);
  assert.equal(flow.jobs.gate.permissions.checks, "write");
  assert.equal(flow.jobs.gate.permissions.contents, "read");
  for (const step of flow.jobs.gate.steps) {
    assert.ok(!JSON.stringify(step).includes("secrets."));
    if (step.uses?.startsWith("actions/checkout@"))
      assert.equal(step.with.ref, "${{ github.workflow_sha }}");
  }
});
test("runner-time mode skips only the optional legacy review evidence job", () => {
  const legacy = load("factory-review-gate.yml");
  assert.equal(legacy.name, "Factory independent review gate");
  assert.deepEqual(Object.keys(legacy.on), ["pull_request_target", "workflow_dispatch"]);
  assert.equal(legacy.jobs.gate.if, "${{ vars.FACTORY_LIFECYCLE_MODE != 'runner-time' }}");
  const required = load("factory-review-status.yml").jobs.gate;
  assert.equal(required.name, "Factory review gate");
  assert.equal(required.if, undefined);
});
test("composite controller gets repository configuration through its declared input", () => {
  const file = fs.readFileSync(
    path.join(root, ".github/actions/factory-control/action.yml"),
    "utf8"
  );
  const action = yaml.load(file);
  assert.doesNotMatch(
    file,
    /\$\{\{[^}]*\bvars\b/,
    "GitHub's composite action manifest does not expose the workflow vars context"
  );
  assert.equal(action.inputs.variables_json.required, true);
  const command = action.runs.steps.find((step) => step.id === "run");
  assert.equal(command.env.FACTORY_VARIABLES, "${{ inputs.variables_json }}");
  for (const name of [
    "factory-agents.yml",
    "factory-cycle.yml",
    "factory-pr-review.yml",
    "factory-review-gate.yml",
  ]) {
    for (const job of Object.values(load(name).jobs)) {
      for (const step of job.steps || []) {
        if (step.uses === "./.github/actions/factory-control") {
          assert.equal(
            step.with.variables_json,
            "${{ toJSON(vars) }}",
            `${name} must pass workflow-scoped variables`
          );
        }
      }
    }
  }
});
test("required CI actually executes the composite action with disabled synthetic configuration", () => {
  const flow = load("factory-ci.yml");
  const smoke = flow.jobs.app.steps.find(
    (step) => step.uses === "./.github/actions/factory-control"
  );
  assert.ok(smoke, "local YAML assertions alone did not catch the runner manifest error");
  assert.equal(smoke.with.operation, "validate");
  const config = require("../factory/policy.cjs").readConfig(JSON.parse(smoke.with.variables_json));
  assert.equal(config.enabled, false);
  assert.equal(flow.permissions.contents, "read");
  assert.ok(!JSON.stringify(smoke).includes("secrets."));
});
test("failed model sessions retain only a separate sanitized diagnostic without changing failure or permissions", () => {
  const job = load("factory-model.yml").jobs.agent;
  const model = job.steps.find((step) => step.id === "model");
  const diagnostic = job.steps.find((step) => step.id === "diagnostics");
  assert.ok(diagnostic, "model failures currently discard permission-denial details");
  assert.equal(diagnostic.if, "${{ failure() && steps.model.outcome == 'failure' }}");
  assert.equal(diagnostic["continue-on-error"], true);
  assert.equal(diagnostic.run, 'node "$RUNNER_TEMP/factory-control/diagnostics.cjs"');
  assert.ok(!JSON.stringify(diagnostic).includes("secrets."));
  assert.notEqual(model["continue-on-error"], true);
  assert.equal(model.with.show_full_output, "false");
  const upload = job.steps.find(
    (step) => step.with?.name === "diagnostic-${{ inputs.phase }}-${{ inputs.grantId }}"
  );
  assert.ok(upload);
  assert.equal(
    upload.if,
    "${{ failure() && steps.model.outcome == 'failure' && steps.diagnostics.outcome == 'success' && steps.diagnostics_scan.outcome == 'success' }}"
  );
  assert.equal(upload.with.path, "${{ runner.temp }}/factory-permission-denials.json");
  assert.equal(upload.with["retention-days"], 7);
  assert.equal(upload["continue-on-error"], true);
});

test("secret scanning gates source, model context and every uploaded model bundle", () => {
  const ci = load("factory-ci.yml").jobs.app.steps;
  const source = ci.findIndex((step) => step.run === "node scripts/factory/secret-scan.cjs source");
  assert.ok(
    source >= 0 && source < ci.findIndex((step) => step.run === "yarn install --frozen-lockfile")
  );
  assert.equal(
    ci.find((step) => step.env?.FACTORY_SECRET_SCAN_INTEGRATION).env
      .FACTORY_SECRET_SCAN_INTEGRATION,
    "true"
  );
  const steps = load("factory-model.yml").jobs.agent.steps;
  const model = steps.findIndex((step) => step.id === "model");
  for (const suffix of ["source", 'file "$GITHUB_WORKSPACE/.factory-input/context.json"'])
    assert.ok(
      steps
        .slice(0, model)
        .some(
          (step) => step.run === `node "$RUNNER_TEMP/factory-control/secret-scan.cjs" ${suffix}`
        )
    );
  const upload = steps.findIndex(
    (step) => step.with?.name === "${{ inputs.phase }}-${{ inputs.grantId }}"
  );
  assert.equal(
    steps[upload - 1].run,
    'node "$RUNNER_TEMP/factory-control/secret-scan.cjs" file "$RUNNER_TEMP/factory-artifact/bundle.json"'
  );
  assert.equal(steps[upload - 1].if, "${{ inputs.slot != 'dependency_compat' }}");
  const collect = steps.findIndex((step) => step.env?.FACTORY_OPERATION === "collect");
  assert.ok(collect >= 0 && collect < upload);
  assert.notEqual(steps[collect]["continue-on-error"], true);
  assert.match(
    fs.readFileSync(path.join(__dirname, "../factory/worker.cjs"), "utf8"),
    /if \(compatibility\) await scanCompatibilityBundle\(bundle\)/
  );
  assert.notEqual(steps[upload - 1]["continue-on-error"], true);
  assert.ok(
    steps
      .find((step) => step.with?.name?.startsWith("diagnostic-"))
      .if.includes("steps.diagnostics_scan.outcome == 'success'")
  );
});

test("dependency review downloads prepared facts and scans the audit upload before the model", () => {
  const job = load("factory-model.yml").jobs.agent;
  const steps = job.steps;
  const trusted = steps.findIndex(
    (s) => s.uses?.startsWith("actions/checkout@") && s.with?.ref === "${{ github.workflow_sha }}"
  );
  assert.ok(!steps.some((s) => s["working-directory"] === "scripts/factory/dependency-tools"));
  const download = steps.findIndex((s) => s.with?.name?.startsWith("dependency-evidence-"));
  const preserve = steps.findIndex((s) => s.run?.includes("cpSync('scripts/factory'"));
  const candidate = steps.findIndex(
    (s) => s.uses?.startsWith("actions/checkout@") && s.with?.ref === "${{ inputs.head }}"
  );
  const prepare = steps.findIndex((s) => s.id === "prepare");
  const contextScan = steps.findIndex(
    (s) =>
      s.run ===
      'node "$RUNNER_TEMP/factory-control/secret-scan.cjs" file "$GITHUB_WORKSPACE/.factory-input/context.json"'
  );
  const factsScan = steps.findIndex(
    (s) =>
      s.run ===
      'node "$RUNNER_TEMP/factory-control/secret-scan.cjs" file "$GITHUB_WORKSPACE/.factory-input/dependency-facts.json"'
  );
  const upload = steps.findIndex((s) => s.with?.name === "dependency-facts-${{ inputs.grantId }}");
  const model = steps.findIndex((s) => s.id === "model");
  const order = [
    trusted,
    preserve,
    candidate,
    download,
    prepare,
    contextScan,
    factsScan,
    upload,
    model,
  ];
  assert.ok(
    order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])),
    "evidence download and scanned audit upload must precede model access"
  );
  const dependencyOnly = "${{ inputs.phase == 'review' && inputs.slot == 'dependency' }}";
  for (const position of [download, factsScan, upload]) {
    assert.equal(steps[position].if, dependencyOnly);
    assert.notEqual(steps[position]["continue-on-error"], true);
    assert.doesNotMatch(JSON.stringify(steps[position]), /secrets\.|GH_TOKEN|github\.token/);
  }
  assert.equal(steps[download].with.path, "${{ runner.temp }}/dependency-evidence");
  assert.equal(
    steps[upload].uses,
    "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02"
  );
  assert.equal(
    steps[upload].with.path,
    "${{ github.workspace }}/.factory-input/dependency-facts.json"
  );
  // upload-artifact excludes dot-directory contents by default, even this exact file.
  assert.equal(steps[upload].with["include-hidden-files"], true);
  assert.equal(steps[upload].with["if-no-files-found"], "error");
  assert.equal(steps[upload].with["retention-days"], 7);
});

test("dependency review needs a successfully scanned and uploaded public evidence packet", () => {
  const jobs = load("factory-dependencies.yml").jobs;
  const evidence = jobs.evidence;
  assert.deepEqual(evidence.needs, ["select", "analysis", "ci"]);
  assert.match(evidence.if, /needs.ci.outputs.passed == 'true'/);
  const financial = evidence.steps.find((step) => step.with?.operation === "validate_zero_cost");
  assert.equal(financial.with.zero_cost_policy, "${{ secrets.FACTORY_ZERO_COST_POLICY }}");
  assert.doesNotMatch(JSON.stringify(financial), /CLAUDE|ANTHROPIC|factory-ledger/);
  const nonfinancial = { ...evidence, steps: evidence.steps.filter((step) => step !== financial) };
  assert.doesNotMatch(JSON.stringify(nonfinancial), /secrets\.|CLAUDE|ANTHROPIC|factory-ledger/);
  const operation = evidence.steps.findIndex((step) => step.with?.operation === "dep_evidence");
  const scan = evidence.steps.findIndex((step) =>
    step.run?.includes('secret-scan.cjs file "$RUNNER_TEMP/factory-dependencies/evidence.json"')
  );
  assert.ok(operation >= 0 && scan > operation);
  const upload = evidence.steps[scan + 1];
  assert.match(upload.uses, /^actions\/upload-artifact@/);
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.deepEqual(jobs.reserve.needs, ["select", "analysis", "evidence"]);
  assert.match(jobs.reserve.if, /needs.evidence.outputs.ready == 'true'/);
  const reserve = jobs.reserve.steps.findIndex((step) => step.with?.operation === "dep_reserve");
  assert.equal(jobs.reserve.steps[reserve - 1].with.name, upload.with.name);
  assert.ok(jobs.finalize.needs.includes("evidence"));
});

test("dependency compatibility writes the original PR only after publishing a scoped code bundle", () => {
  const jobs = load("factory-dependencies.yml").jobs;
  const {
    compatibility_plan: plan,
    compatibility_code: code,
    compatibility_publish: publish,
  } = jobs;
  assert.ok(plan.steps.some((step) => step.with?.operation === "dep_compat_plan"));
  assert.equal(code.with.slot, "dependency_compat");
  assert.equal(code.with.phase, "code");
  assert.deepEqual(code.permissions, {
    actions: "read",
    contents: "read",
    issues: "read",
    "pull-requests": "read",
  });
  assert.match(publish.if, /needs.compatibility_code.result == 'success'/);
  const scan = publish.steps.findIndex((step) => step.run?.includes("scanCompatibilityBundle"));
  const mint = publish.steps.findIndex(
    (step) => step.uses === "./.github/actions/factory-app-token"
  );
  assert.ok(scan >= 0 && scan < mint);
  assert.doesNotMatch(JSON.stringify(publish), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(jobs.analysis.if, /needs.compatibility_publish.result == 'success'/);
  assert.match(
    jobs.ci.steps.find((step) => step.with?.name?.startsWith("dependency-analysis-")).with.name,
    /needs.analysis.outputs.head/
  );
  assert.equal(jobs.review.with.head, "${{ needs.reserve.outputs.head }}");
  assert.match(jobs.premerge.if, /needs.assess.outputs.reviewed == 'true'/);
  assert.match(jobs.merge.if, /needs.premerge.result == 'success'/);
});

test("a confirmed dependency refresh reaches fresh CI and the existing review in the same run", () => {
  const jobs = load("factory-dependencies.yml").jobs;
  const refresh = jobs.compatibility_refresh;
  assert.equal(refresh.needs, "select");
  assert.match(refresh.if, /needs.select.outputs.mode == 'compatibility-refresh'/);
  assert.deepEqual(refresh.outputs, {
    ready: "${{ steps.control.outputs.ready }}",
    ticket: "${{ steps.control.outputs.ticket }}",
    head: "${{ steps.control.outputs.head }}",
  });
  assert.equal(refresh.steps.at(-1).id, "control");
  assert.equal(refresh.steps.at(-1).with.operation, "dep_compat_refresh");
  assert.doesNotMatch(JSON.stringify(refresh), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(jobs.compatibility_plan.if, /needs.select.outputs.mode == 'review'/);
  for (const job of [jobs.analysis, jobs.finalize]) {
    assert.ok(job.needs.includes("compatibility_refresh"));
    assert.match(job.if, /needs.select.outputs.mode == 'compatibility-refresh'/);
    assert.match(job.if, /needs.compatibility_refresh.result == 'success'/);
    assert.match(job.if, /needs.compatibility_refresh.outputs.ready == 'true'/);
    assert.match(
      job.if,
      /needs.compatibility_refresh.outputs.ticket == needs.select.outputs.ticket/
    );
    assert.match(job.if, /needs.compatibility_refresh.outputs.head != needs.select.outputs.head/);
  }
  assert.match(jobs.ci.if, /needs.analysis.result == 'success'/);
  assert.match(jobs.evidence.if, /needs.ci.outputs.passed == 'true'/);
  assert.equal(jobs.review.with.phase, "review");
  assert.match(jobs.premerge.if, /needs.assess.outputs.reviewed == 'true'/);
  assert.match(
    jobs.finalize.steps.at(-1).with.parameters,
    /needs.compatibility_refresh.outputs.head \|\| needs.select.outputs.head/
  );
});
