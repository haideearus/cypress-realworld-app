const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const yaml = require("js-yaml");

const repository = "haideearus/cypress-realworld-app";
const repositoryId = 1453935262;
const owner = { id: 101267861, login: "haideearus" };
const registryRecoveryBase = "a4c372cf66571f16a788936c47702df185ddf026";
const merge = "e".repeat(40);
const github = {
  repository,
  repository_id: String(repositoryId),
  event_name: "pull_request",
  ref: "refs/pull/403/merge",
  head_ref: "codex/v3-regular-runtime-qualification",
  base_ref: "main",
  actor: owner.login,
  actor_id: String(owner.id),
  triggering_actor: owner.login,
  run_attempt: 1,
  sha: merge,
  workflow_sha: merge,
  event: {
    repository: { private: false },
    sender: owner,
    pull_request: {
      number: 403,
      user: owner,
      base: { sha: "74439e05f533eca711f5188feeabd7ebc403bda8", repo: { id: repositoryId } },
      head: { repo: { id: repositoryId } },
    },
  },
};
const vars = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};
const boot = "FACTORY_OWNER_PR_BOOTSTRAP";

function workflow(name) {
  return yaml.load(
    readFileSync(path.resolve(__dirname, `../../.github/workflows/${name}.yml`), "utf8")
  );
}

test("both required workflows select only the named paused bootstrap scopes", () => {
  for (const name of ["factory-ci", "factory-review-status"]) {
    const expression = workflow(name).env[boot].replace(/^\$\{\{\s*|\s*\}\}$/g, "");
    const admits = (context = github, variables = vars) =>
      Boolean(
        vm.runInNewContext(expression, {
          github: context, vars: variables, toJSON: JSON.stringify,
          format: (pattern, value) => pattern.replace("{0}", value),
        })
      );
    assert.equal(admits(), true);
    for (const [branch, floor, base] of [
      ["codex/v3-417-funded-qualification", 418, "4fa4f99badfbbe4a9d7af4d8cfb406167043a1a5"],
      ["codex/v3-418-qualification-permit", 419, "b".repeat(40)],
      ["codex/v3-417-checkpoint-recovery", 420, "a460dbf29ca56b45b6a8225b161781431041a36d"],
      ["codex/v3-418-recovery-permit", 421, "b".repeat(40)],
      ["codex/v3-417-durable-checkpoint", 422, "b7109d44e4369f7ea7b036af89667c714fcba428"],
      ["codex/v3-418-durable-permit", 423, "b".repeat(40)],
      ["codex/v3-417-publication-recovery", 425, "7eeaf60bea3c70fddeb3d514a66d071f825a24df"],
      ["codex/v3-417-live-base", 426, "822f68210f3e99df5395f8f4886d4ae1f9698ab6"],
      ["codex/v3-417-ticket-order", 427, "2c8ceebf864025c3b499c19006d3b91483a49f0b"],
      ["codex/436-held-verdict-retry", 436, "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e"],
      ["codex/436-review-measurement", 437, "a".repeat(40)],
      ["codex/439-published-rework", 439, "2b06ad9e82a0186565d3e9e94155e01328191f3f"],
      ["codex/439-review-measurement", 440, "a".repeat(40)],
      ["codex/442-restore-regular-pickup", 443, "2b584bfcd784b0fd0a7fb865f57bca9cda57adc9"],
      ["codex/442-bind-label-exercise", 444, "b".repeat(40)],
      ["codex/442-install-regular-evidence", 445, "b".repeat(40)],
      ["codex/502-close-verified-repairs", 503, "e43247d4eafe0296f6ce8b8eb69387d0272cbeef"],
      ["codex/492-recover-stalled-completion", 493, "c".repeat(40)],
      ["codex/510-recover-ordinary-ci-review", 510, "270f3d5bb5c973543fb80d30e2014ab14f6feb62"],
      ["codex/510-bind-receiver-measurement", 512, "c".repeat(40)],
      ["codex/510-install-recovery-roles", 513, "c".repeat(40)],
      ["codex/383-keep-complete-usage", 500, "f0004e027f981656fad768b9cbf362c38db4e58c"],
      ["codex/383-bind-name-measurement", 504, "c".repeat(40)],
      ["codex/383-install-qualified-roles", 505, "c".repeat(40)],
      ["codex/487-recover-test-contract", 487, "03d66b56d722dec811b4ed17826cce44e8e36486"],
      ["codex/487-bind-recovery-measurement", 488, "c".repeat(40)],
      ["codex/487-install-recovered-roles", 489, "d".repeat(40)],
      ["codex/482-sustain-weekly-pickup", 483, "b398c4b41a70b4f986a9a7877c4f701b3abf4f90"],
      ["codex/482-bind-pickup-measurement", 484, "c".repeat(40)],
      ["codex/482-install-pickup-roles", 485, "d".repeat(40)],
      ["codex/463-terminal-review", 464, "21b5aa7df5eb9a646411cb0198b87d29044e30d4"],
      ["codex/463-measure-verified-review", 465, "6991b41cc41c4cf34d541d861d5672a47f416e41"],
      ["codex/463-bind-calendar-measurement", 466, "a".repeat(40)],
      ["codex/463-install-verified-roles", 467, "a".repeat(40)],
      ["codex/459-synchronize-feed-pagination", 459, "78ae1082eeb2d01abb3a6928b9ccc485c33f48f9"],
      ["codex/459-bind-balance-measurement", 460, "a".repeat(40)],
      ["codex/459-install-verified-roles", 461, "a".repeat(40)],
      ["codex/455-verify-run-deployments", 455, "7e671cd403d6561b32b310fe530fbfbc4feba350"],
      ["codex/455-bind-balance-exercise", 457, "b".repeat(40)],
      ["codex/455-install-regular-evidence", 458, "b".repeat(40)],
      ["codex/v3-418-publication-permit", 428, "b".repeat(40)],
      ["codex/v3-417-regular-roles", 420, "b".repeat(40)],
    ]) {
      const probe = structuredClone(github);
      probe.ref = "refs/pull/" + (floor + 1) + "/merge";
      probe.head_ref = branch;
      probe.event.pull_request.number = floor + 1;
      probe.event.pull_request.base.sha = base;
      assert.equal(admits(probe), true, branch);
      if (floor === 436 || floor === 439 || floor === 455 || floor === 459 || floor === 464 || floor === 465 || floor === 483 || floor === 487 || floor === 503 || floor === 500 || floor === 510) {
        const other = structuredClone(probe);
        other.ref = "refs/pull/" + (floor + 2) + "/merge";
        other.event.pull_request.number = floor + 2;
        assert.equal(admits(other), false);
        probe.event.pull_request.base.sha = "b".repeat(40);
        assert.equal(admits(probe), false);
        probe.event.pull_request.base.sha = base;
      }
      assert.equal(admits({ ...probe, ref: "refs/pull/" + floor + "/merge" }), false);
      assert.equal(admits({ ...probe, run_attempt: 2 }), false);
      assert.equal(admits({ ...probe, actor: "other" }), false);
      for (const disabled of ["AUTOMATION", "AUTOMERGE", "DISCOVERY", "EVENT_PICKUP", "ORDINARY_PICKUP"])
        assert.equal(admits(probe, { ...vars, ["FACTORY_" + disabled + "_ENABLED"]: "true" }), false);
      if (floor === 418 || floor === 422 || branch === "codex/v3-417-checkpoint-recovery") {
        probe.event.pull_request.base.sha = "a".repeat(40);
        assert.equal(admits(probe), false);
      }
      probe.ref = "refs/pull/" + floor + "/merge";
      probe.event.pull_request.number = floor;
      assert.equal(admits(probe), false);
    }
    const checkpoint = structuredClone(github);
    checkpoint.ref = "refs/pull/416/merge";
    checkpoint.head_ref = "codex/v3-339-capped-checkpoint-recovery";
    checkpoint.event.pull_request.number = 416;
    checkpoint.event.pull_request.base.sha = "731e679d82712374b9bb9a22f13f9eca073681ce";
    assert.equal(admits(checkpoint), true, name);
    assert.equal(admits({ ...checkpoint, ref: "refs/pull/415/merge" }), false);
    assert.equal(admits({ ...checkpoint, run_attempt: 2 }), false);
    assert.equal(admits({ ...checkpoint, actor: "other" }), false);
    for (const disabled of ["AUTOMATION", "AUTOMERGE", "EVENT_PICKUP", "ORDINARY_PICKUP", "DISCOVERY"])
      assert.equal(admits(checkpoint, { ...vars, ["FACTORY_" + disabled + "_ENABLED"]: "true" }), false);
    checkpoint.event.pull_request.base.sha = "0".repeat(40);
    assert.equal(admits(checkpoint), false);
    const handoff = structuredClone(github);
    handoff.ref = "refs/pull/415/merge";
    handoff.head_ref = "codex/v3-342-consistent-handoffs";
    handoff.event.pull_request.number = 415;
    handoff.event.pull_request.base.sha = "5a3babd90bf82323a4e35178f631838762829d68";
    assert.equal(admits(handoff), true, name);
    assert.equal(admits({ ...handoff, ref: "refs/pull/414/merge" }), false);
    assert.equal(admits({ ...handoff, run_attempt: 2 }), false);
    assert.equal(admits({ ...handoff, actor: "other" }), false);
    for (const disabled of ["AUTOMATION", "AUTOMERGE", "EVENT_PICKUP", "ORDINARY_PICKUP", "DISCOVERY"])
      assert.equal(admits(handoff, { ...vars, ["FACTORY_" + disabled + "_ENABLED"]: "true" }), false);
    handoff.event.pull_request.base.sha = "0".repeat(40);
    assert.equal(admits(handoff), false);
    const setup = structuredClone(github);
    setup.ref = "refs/pull/411/merge";
    setup.head_ref = "codex/v3-pilot-renewal";
    setup.event.pull_request.number = 411;
    setup.event.pull_request.base.sha = "54a079eb7be5326ee87337727a147629d70ee0d2";
    assert.equal(admits(setup), true, name);
    assert.equal(admits({ ...setup, ref: "refs/pull/412/merge" }), false);
    assert.equal(admits({ ...setup, run_attempt: 2 }), false);
    assert.equal(admits({ ...setup, actor: "other" }), false);
    for (const disabled of ["AUTOMATION", "AUTOMERGE", "EVENT_PICKUP", "ORDINARY_PICKUP", "DISCOVERY"])
      assert.equal(admits(setup, { ...vars, ["FACTORY_" + disabled + "_ENABLED"]: "true" }), false);
    setup.event.pull_request.base.sha = "7".repeat(40);
    assert.equal(admits(setup), false);
    const trial = structuredClone(github);
    trial.ref = "refs/pull/404/merge";
    trial.head_ref = "codex/v3-373-manual-trial";
    trial.event.pull_request.number = 404;
    trial.event.pull_request.base.sha = "980c1148e43011f3a0890380db36f658e3374add";
    assert.equal(admits(trial), true);
    assert.equal(admits({ ...trial, ref: "refs/pull/405/merge" }), false);
    assert.equal(admits({ ...trial, actor: "elsewhere" }), false);
    assert.equal(admits(trial, { ...vars, FACTORY_AUTOMATION_ENABLED: "true" }), false);
    trial.event.pull_request.base.sha = "7".repeat(40);
    assert.equal(admits(trial), false);
    trial.head_ref = "codex/v3-373-runtime-proof";
    assert.equal(admits(trial), true);
    assert.equal(admits({ ...trial, ref: "refs/pull/405/merge" }), false);
    assert.equal(admits({ ...trial, run_attempt: 2 }), false);
    const recovery = structuredClone(trial);
    recovery.ref = "refs/pull/409/merge";
    recovery.head_ref = "codex/v3-408-registry-recovery";
    recovery.event.pull_request.number = 409;
    recovery.event.pull_request.base.sha = registryRecoveryBase;
    assert.equal(admits(recovery), true);
    assert.equal(admits({ ...recovery, run_attempt: 2 }), false);
    assert.equal(admits({ ...recovery, ref: "refs/pull/408/merge" }), false);
    assert.equal(admits(recovery, { ...vars, FACTORY_ORDINARY_PICKUP_ENABLED: "true" }), false);
    recovery.event.pull_request.base.sha = trial.event.pull_request.base.sha;
    assert.equal(admits(recovery), false);
    recovery.event.pull_request.base.sha = registryRecoveryBase;
    recovery.event.pull_request.number = 408;
    recovery.ref = "refs/pull/408/merge";
    assert.equal(admits(recovery), false);
    const renewal = structuredClone(recovery);
    renewal.ref = "refs/pull/410/merge";
    renewal.head_ref = "codex/v3-408-protected-requalification";
    renewal.event.pull_request.number = 410;
    renewal.event.pull_request.base.sha = "c1710e2e01196c15cbda475ecf43a2ea4c10848b";
    assert.equal(admits(renewal), true);
    assert.equal(admits({ ...renewal, run_attempt: 2 }), false);
    assert.equal(admits({ ...renewal, ref: "refs/pull/409/merge" }), false);
    assert.equal(admits(renewal, { ...vars, FACTORY_ORDINARY_PICKUP_ENABLED: "true" }), false);
    renewal.event.pull_request.base.sha = registryRecoveryBase;
    assert.equal(admits(renewal), false);
    renewal.event.pull_request.base.sha = "c1710e2e01196c15cbda475ecf43a2ea4c10848b";
    renewal.event.pull_request.number = 409;
    renewal.ref = "refs/pull/409/merge";
    assert.equal(admits(renewal), false);
    for (const changed of [
      { event_name: "push" },
      { run_attempt: 2 },
      { triggering_actor: "other" },
      { actor_id: "1" },
      { actor: "other" },
      { head_ref: "codex/alternate" },
      { base_ref: "staging" },
      { ref: "refs/pull/404/merge" },
      { workflow_sha: "f".repeat(40) },
      { repository_id: "1" },
      { event: { ...github.event, repository: { private: true } } },
      { event: { ...github.event, sender: { id: 1 } } },
      ...[
        { number: 404 },
        { user: { id: 1 } },
        { base: { sha: "7".repeat(40), repo: { id: repositoryId } } },
        { head: { repo: { id: 1 } } },
      ].map((change) => ({
        event: { ...github.event, pull_request: { ...github.event.pull_request, ...change } },
      })),
    ])
      assert.equal(admits({ ...github, ...changed }), false, `${name}: ${JSON.stringify(changed)}`);
    for (const [name, value] of Object.entries(vars)) {
      const wrong = value === "false" ? "true" : "false";
      assert.equal(admits(github, { ...vars, [name]: wrong }), false, name);
    }
  }
});

test("bootstrap keeps both quota environments and real verification, with a read-only exact-merge checkout", () => {
  const { verify } = workflow("factory-ci").jobs;
  const { gate } = workflow("factory-review-status").jobs;
  assert.equal(verify.if, undefined);
  assert.equal(gate.if, undefined);
  assert.equal(gate.name, "Factory review gate");
  assert.match(verify.environment.name, /factory-pr-quota-ci-verify/);
  assert.match(gate.environment.name, /factory-pr-quota-review-status/);
  for (const job of [verify, gate]) {
    assert.ok(Object.values(job.permissions).every((access) => access === "read"));
    assert.doesNotMatch(JSON.stringify(job), /secrets\s*[.\[]|CLAUDE_CODE_OAUTH_TOKEN/);
  }
  const ciCheckout = verify.steps.find(
    (step) => step.name === "Check out the trusted admission source"
  );
  const ciGate = verify.steps.find((step) => step.id === "gate");
  const ciRequired = verify.steps.find(
    (step) => step.name === "Require current runner-time admission"
  );
  assert.match(ciCheckout.with.ref, new RegExp(`env\\.${boot} == 'true'.*github\\.sha`));
  assert.equal(ciCheckout.with["persist-credentials"], false);
  assert.match(ciGate.run, /owner-pr-bootstrap-cli\.cjs gate verify/);
  assert.match(ciRequired.run, /ADMISSION_ALLOWED.*true/);
  assert.ok(verify.steps.indexOf(ciGate) < verify.steps.indexOf(ciRequired));
  assert.ok(
    verify.steps.some(
      (step) => step.name === "API and browser regression tests without cloud recording"
    )
  );

  const reviewCheckout = gate.steps.find(
    (step) => step.name === "Check out the admitted owner PR bootstrap verifier"
  );
  const reviewGate = gate.steps.find(
    (step) => step.run === "node scripts/factory/owner-pr-bootstrap-cli.cjs gate review"
  );
  assert.equal(reviewCheckout.if, `\${{ env.${boot} == 'true' }}`);
  assert.equal(reviewCheckout.with.ref, "${{ github.sha }}");
  assert.equal(reviewCheckout.with["persist-credentials"], false);
  assert.equal(reviewGate.if, reviewCheckout.if);
  assert.ok(gate.steps.indexOf(reviewCheckout) < gate.steps.indexOf(reviewGate));
  assert.match(
    gate.steps.find((step) => step.id === "verify").if,
    new RegExp(`env\\.${boot} != 'true'`)
  );
});

test("the approved setup must actually run the SDK measurement required by its permit", () => {
  const { mainMeasurement } = require("../factory/owner-main-ci.cjs");
  const { gateOutputs } = require("../factory/owner-main-ci-cli.cjs");
  const staged = require("../factory/qualification-evidence.cjs");
  const { steps } = workflow("factory-ci").jobs.verify;
  const step = steps.find(({ name }) => name === "Run protected model-free SDK qualification");
  const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  const before = "6991b41cc41c4cf34d541d861d5672a47f416e41";
  const landed = { base: before, pull: 466, workflowBlob: require("../factory/native-ci-index.cjs").MEASURED_CI_BLOB };
  const admission = { ok: true, reason: "OWNER_MAIN_CI_VERIFIED", runId: "17", attempt: 1 };
  const runs = (result, parent = before, mode = "true", run = "17") => {
    const outputs = Object.fromEntries(gateOutputs(result).trim().split("\n").filter(Boolean).map(s => s.split("=")));
    return !!vm.runInNewContext(expression, {
      github: { event: { before: parent }, run_id: run },
      steps: { gate: { outputs } }, env: { FACTORY_OWNER_MAIN_CI: mode },
    });
  };
  // Replay the missing-measurement condition from #465. A generic approval alone is insufficient.
  assert.equal(runs(admission), false);
  const passed = { ...admission, ...mainMeasurement(landed) };
  assert.equal(runs(passed), true);
  assert.equal(runs(passed, "a".repeat(40)), false);
  assert.equal(runs(passed, before, "false"), false);
  assert.equal(runs(passed, before, "true", "18"), false);
  for (const patch of [{ ok: false }, { attempt: 2 }, { reason: "HOLD" }, { measurementBase: "bad\nallowed=true" }])
    assert.equal(runs({ ...passed, ...patch }), false);
  for (const patch of [{ pull: 465 }, { pull: 467 }, { base: "a".repeat(40) }, { workflowBlob: "b".repeat(40) }])
    assert.equal(runs({ ...admission, ...mainMeasurement({ ...landed, ...patch }) }), false);
  for (const entry of Object.values(staged)) {
    if (!entry?.setupMeasurement) continue;
    const expected = entry.setupMeasurement;
    assert.equal(runs({ ...admission, ...mainMeasurement(expected) }, expected.base), true, expected.base);
  }
  assert.deepEqual(staged.terminal.setupMeasurement, landed);
  const weekly = { base: "b398c4b41a70b4f986a9a7877c4f701b3abf4f90", pull: 484,
    workflowBlob: require("../factory/native-ci-index.cjs").WEEKLY_CI_BLOB };
  assert.deepEqual(staged.weekly.setupMeasurement, weekly);
  const correction = { base: "03d66b56d722dec811b4ed17826cce44e8e36486", pull: 488,
    workflowBlob: require("../factory/native-ci-index.cjs").BOUNDS_CI_BLOB };
  assert.deepEqual(staged.corrective.setupMeasurement, correction);
  const measure = require("../factory/owner-main-ci.cjs").mainMeasurement;
  assert.deepEqual(measure(weekly), { measurementBase: weekly.base });
  assert.deepEqual(measure(correction), { measurementBase: correction.base });
  for (const patch of [{ base: weekly.base }, { pull: 484 }, { workflowBlob: weekly.workflowBlob }])
    assert.deepEqual(measure({ ...correction, ...patch }), {});
  for (const patch of [{ pull: 485 }, { base: before }, { workflowBlob: landed.workflowBlob }])
    assert.deepEqual(measure({ ...weekly, ...patch }), {});
  const seal = steps.find(s => s.name === "Require the admitted SDK measurement before application tests");
  assert.equal(step.id, "sdk_measurement");
  assert.ok(steps.indexOf(seal) === steps.indexOf(step) + 1);
  assert.equal(seal.env.MEASUREMENT_RESULT, "${{ steps.sdk_measurement.outcome }}");
  assert.equal(seal.env.REQUESTED_PARENT, "${{ steps.gate.outputs.sdk_base }}");
  assert.equal(seal.env.PUSH_PARENT, "${{ github.event.before }}");
  assert.ok(seal.if.includes("always()") && seal.if.includes("steps.gate.outputs.sdk_base != ''"));
  assert.equal(seal.run.trim(), '[[ "$REQUESTED_PARENT" == "$PUSH_PARENT" && "$MEASUREMENT_RESULT" == success ]]');
});

test("owner-main SDK qualification remains confined to admitted setup and recovery parents", () => {
  const { steps } = workflow("factory-ci").jobs.verify;
  const step = steps.find(({ name }) => name === "Run protected model-free SDK qualification");
  const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  const qualifies = (before, allowed = "true", mode = "true", runId = "17", attempt = "1") =>
    vm.runInNewContext(expression, {
      github: { event: { before }, run_id: "17" },
      steps: { gate: { outputs: { allowed, run_id: runId, attempt } } },
      env: { FACTORY_OWNER_MAIN_CI: mode },
    });
  assert.equal(qualifies("980c1148e43011f3a0890380db36f658e3374add"), true);
  assert.equal(qualifies(registryRecoveryBase), true);
  const requalificationBase = "c1710e2e01196c15cbda475ecf43a2ea4c10848b";
  const checkpointBase = "731e679d82712374b9bb9a22f13f9eca073681ce";
  const qualificationBase = "4fa4f99badfbbe4a9d7af4d8cfb406167043a1a5";
  const renewedRoleBase = "2b584bfcd784b0fd0a7fb865f57bca9cda57adc9";
  const paginationSetupBase = "78ae1082eeb2d01abb3a6928b9ccc485c33f48f9";
  assert.equal(qualifies(paginationSetupBase), true);
  assert.equal(qualifies(paginationSetupBase, "false"), false);
  assert.equal(qualifies(paginationSetupBase, "true", "false"), false);
  assert.equal(qualifies(paginationSetupBase, "true", "true", "18"), false);
  assert.equal(qualifies(paginationSetupBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(paginationSetupBase.slice(0, -1) + "0"), false);
  const continuousSetupBase = "7e671cd403d6561b32b310fe530fbfbc4feba350";
  assert.equal(qualifies(continuousSetupBase), true);
  assert.equal(qualifies(continuousSetupBase, "false"), false);
  assert.equal(qualifies(continuousSetupBase, "true", "false"), false);
  assert.equal(qualifies(continuousSetupBase, "true", "true", "18"), false);
  assert.equal(qualifies(continuousSetupBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(continuousSetupBase.slice(0, -1) + "f"), false);
  assert.equal(qualifies(renewedRoleBase), true);
  assert.equal(qualifies(renewedRoleBase, "false"), false);
  assert.equal(qualifies(renewedRoleBase, "true", "false"), false);
  assert.equal(qualifies(renewedRoleBase, "true", "true", "18"), false);
  assert.equal(qualifies(renewedRoleBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(renewedRoleBase.slice(0, -1) + "0"), false);
  assert.equal(qualifies(qualificationBase), true);
  assert.equal(qualifies(qualificationBase, "false"), false);
  assert.equal(qualifies(qualificationBase, "true", "false"), false);
  assert.equal(qualifies(qualificationBase, "true", "true", "18"), false);
  assert.equal(qualifies(qualificationBase, "true", "true", "17", "2"), false);
  const durableBase = "b7109d44e4369f7ea7b036af89667c714fcba428";
  const publicationBase = "7eeaf60bea3c70fddeb3d514a66d071f825a24df";
  const liveBase = "822f68210f3e99df5395f8f4886d4ae1f9698ab6";
  assert.equal(qualifies(liveBase), true);
  assert.equal(qualifies(liveBase, "false"), false);
  assert.equal(qualifies(liveBase, "true", "false"), false);
  assert.equal(qualifies(liveBase, "true", "true", "18"), false);
  assert.equal(qualifies(liveBase, "true", "true", "17", "2"), false);
  const orderBase = "2c8ceebf864025c3b499c19006d3b91483a49f0b";
  assert.equal(qualifies(orderBase), true);
  assert.equal(qualifies(orderBase, "false"), false);
  assert.equal(qualifies(orderBase, "true", "false"), false);
  assert.equal(qualifies(orderBase, "true", "true", "18"), false);
  assert.equal(qualifies(orderBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(publicationBase), true);
  assert.equal(qualifies(publicationBase, "false"), false);
  assert.equal(qualifies(publicationBase, "true", "false"), false);
  assert.equal(qualifies(publicationBase, "true", "true", "18"), false);
  assert.equal(qualifies(publicationBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(durableBase), true);
  assert.equal(qualifies(durableBase, "false"), false);
  assert.equal(qualifies(durableBase, "true", "false"), false);
  assert.equal(qualifies(durableBase, "true", "true", "18"), false);
  assert.equal(qualifies(durableBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(checkpointBase), true);
  assert.equal(qualifies(checkpointBase, "false"), false);
  assert.equal(qualifies(checkpointBase, "true", "false"), false);
  assert.equal(qualifies(checkpointBase, "true", "true", "18"), false);
  assert.equal(qualifies(checkpointBase, "true", "true", "17", "2"), false);
  const handoffBase = "5a3babd90bf82323a4e35178f631838762829d68";
  assert.equal(qualifies(handoffBase), true);
  assert.equal(qualifies(handoffBase, "false"), false);
  assert.equal(qualifies(handoffBase, "true", "true", "17", "2"), false);
  const renewalBase = "54a079eb7be5326ee87337727a147629d70ee0d2";
  assert.equal(qualifies(renewalBase), true);
  assert.equal(qualifies(renewalBase, "false"), false);
  assert.equal(qualifies(renewalBase, "true", "false"), false);
  assert.equal(qualifies(renewalBase, "true", "true", "18"), false);
  assert.equal(qualifies(renewalBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies(requalificationBase), true);
  assert.equal(qualifies(requalificationBase, "false"), false);
  assert.equal(qualifies(requalificationBase, "true", "false"), false);
  assert.equal(qualifies(requalificationBase, "true", "true", "18"), false);
  assert.equal(qualifies(requalificationBase, "true", "true", "17", "2"), false);
  assert.equal(qualifies("8".repeat(40)), false);
  assert.equal(qualifies(registryRecoveryBase, "false"), false);
  assert.equal(qualifies(registryRecoveryBase, "true", "false"), false);
  assert.equal(qualifies(registryRecoveryBase, "true", "true", "18"), false);
  assert.equal(qualifies(registryRecoveryBase, "true", "true", "17", "2"), false);
});
