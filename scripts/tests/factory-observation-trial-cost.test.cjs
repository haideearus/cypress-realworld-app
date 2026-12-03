const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { parseObservationTrialPolicy, serializeObservationTrialPolicy } = require("../factory/observation-trial-policy.cjs");
const { selectProfile } = require("../factory/resource-policy.cjs");
const { assertZeroCostConfig } = require("../factory/cost-guard.cjs");
const { assertObservationTrialCost, assertObservationStageCost } = require("../factory/observation-trial-cost.cjs");
const { assertPickupCost } = require("../factory/stage-pickup.cjs");

const now = Date.parse("2026-12-03T11:00:00.000Z");
const controllerSha = "a".repeat(40);
const repository = "haideearus/cypress-realworld-app";
const raw = JSON.stringify({ version: 1, repositoryId: "1453935262", controllerSha,
  releaseSha: "b".repeat(40), fingerprints: ["c".repeat(64), "d".repeat(64)],
  startsAt: "2026-12-03T10:50:00.000Z", expiresAt: "2026-12-03T11:20:00.000Z" });
const policy = parseObservationTrialPolicy(raw);
const profile = selectProfile("ticket", "observation-trial");
const env = { GITHUB_REPOSITORY: repository, GITHUB_WORKFLOW_SHA: controllerSha,
  FACTORY_REPOSITORY_PRIVATE: "false", FACTORY_RUNNER_CLASS: "github-standard-public",
  FACTORY_CLAUDE_RUNTIME: "factory-supervisor-sdk@0.3.322", FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_OBSERVATION_TRIAL_POLICY: raw };

function receipt() {
  return { version: 1, scope: "model-free-observation-queue-trial", repository, repositoryId: 1453935262,
    owner: "haideearus", ownerId: 101267861, verifiedAt: "2026-12-03T10:55:00.000Z",
    validUntil: "2026-12-03T11:15:00.000Z", proofDigest: c.hash("fixture owner’s private billing confirmation"),
    trialPolicyDigest: policy.digest, resourcePolicyDigest: profile.digest,
    controls: { github: { actionsBudgetUsd: 0, stopUsage: true, runner: "github-standard-public" },
      render: { workspacePlan: "hobby", servicePlan: "free", paidOverages: false }, neon: { plan: "free" } } };
}

test("the distinct model-free receipt verifies the exact trial and cannot authorize the normal runtime guard", () => {
  const costReceipt = receipt();
  assert.deepEqual(assertObservationTrialCost({ env, controllerSha, receipt: costReceipt, now }), {
    verified: true, policyDigest: c.hash(costReceipt), trialPolicyDigest: policy.digest,
    resourcePolicyDigest: profile.digest, capRunnerMs: 1262997,
  });
  assert.throws(() => assertZeroCostConfig({ env, services: costReceipt, requiresModel: false, now }),
    { code: "PAID_PATH_FORBIDDEN" });
});

test("unscoped, private, stale, paid, or externally sponsored execution stays held", () => {
  for (const [changes, code] of [
    [{ FACTORY_OBSERVATION_TRIAL_POLICY: "" }, "HOLD_COST_CONFIGURATION"],
    [{ FACTORY_OBSERVATION_TRIAL_POLICY: raw.replace("c".repeat(64), "f".repeat(64)) }, "HOLD_COST_CONFIGURATION"],
    [{ GITHUB_WORKFLOW_SHA: "e".repeat(40) }, "HOLD_COST_CONFIGURATION"],
    [{ FACTORY_LIFECYCLE_MODE: "legacy" }, "HOLD_COST_CONFIGURATION"],
    [{ FACTORY_EXTERNAL_PICKUP_ENABLED: "true" }, "HOLD_COST_CONFIGURATION"],
    [{ FACTORY_REPOSITORY_PRIVATE: "true" }, "HOLD_COST_CONFIGURATION"],
    [{ FACTORY_RUNNER_CLASS: "self-hosted" }, "HOLD_COST_CONFIGURATION"],
    [{ CLAUDE_CODE_OAUTH_TOKEN: "fixture-only" }, "PAID_PATH_FORBIDDEN"],
    [{ ANTHROPIC_API_KEY: "fixture-only" }, "PAID_PATH_FORBIDDEN"],
  ]) {
    assert.throws(() => assertObservationTrialCost({ env: { ...env, ...changes }, controllerSha, receipt: receipt(), now }),
      { code });
  }
  for (const mutate of [
    (r) => { r.scope = "stopped-v1-v3-migration"; },
    (r) => { r.ownerId = 1; },
    (r) => { r.validUntil = "2026-12-03T11:00:00.000Z"; },
    (r) => { r.resourcePolicyDigest = "e".repeat(64); },
    (r) => { r.controls.github.stopUsage = false; },
    (r) => { r.controls.render.paidOverages = true; },
    (r) => { r.controls.neon.metered = false; },
  ]) {
    const invalid = receipt();
    mutate(invalid);
    assert.throws(() => assertObservationTrialCost({ env, controllerSha, receipt: invalid, now }),
      { code: "HOLD_COST_CONFIGURATION" });
  }
  assert.throws(() => assertObservationTrialCost({ env, controllerSha, receipt: receipt(),
    now: Date.parse("2026-12-03T11:20:00.000Z") }), { code: "HOLD_COST_CONFIGURATION" });
});

test("the scoped receipt pays only for the exact observation triage lifecycle", () => {
  const lifecycle = {
    kind: "ticket", phase: "triage", head: controllerSha,
    observationTrial: serializeObservationTrialPolicy(policy),
    observationOrigin: { key: policy.fingerprints[0] },
    runnerBudget: { profile: profile.profile },
  };
  const input = { env: { ...env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: JSON.stringify(receipt()) },
    lifecycle, now };
  assert.equal(assertObservationStageCost(input).capRunnerMs, 1262997);
  for (const change of [
    { observationTrial: undefined }, { kind: "plan" }, { phase: "code" }, { head: "e".repeat(40) },
    { observationOrigin: { key: "e".repeat(64) } },
    { runnerBudget: { profile: { ...profile.profile, totalRunnerMs: 1263000 } } },
  ]) {
    assert.throws(() => assertObservationStageCost({ ...input, lifecycle: { ...lifecycle, ...change } }),
      { code: "HOLD_COST_CONFIGURATION" });
  }
  for (const rawReceipt of ["{", ""]) {
    assert.throws(() => assertObservationStageCost({ ...input,
      env: { ...input.env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: rawReceipt } }),
    { code: "HOLD_COST_CONFIGURATION" });
  }
});

test("the scoped receipt can pass the funded controller preflight only on its exact workflow", () => {
  const funded = { ...env, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_SHA: controllerSha,
    GITHUB_REF: "refs/heads/main", GITHUB_RUN_ATTEMPT: "1", FACTORY_SUPERVISION_MODE: "reserved",
    GITHUB_WORKFLOW_REF: repository + "/.github/workflows/factory-funded-supervision.yml@refs/heads/main",
    FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: JSON.stringify(receipt()) };
  assert.equal(assertPickupCost({ env: funded, now }).verified, true);
  for (const change of [
    { GITHUB_REF: "refs/heads/another" }, { FACTORY_SUPERVISION_MODE: "off" },
    { GITHUB_WORKFLOW_REF: repository + "/.github/workflows/factory-automatic.yml@refs/heads/main" },
    { FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: "" },
  ]) {
    assert.throws(() => assertPickupCost({ env: { ...funded, ...change }, now }),
      (error) => ["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error.code));
  }
});
