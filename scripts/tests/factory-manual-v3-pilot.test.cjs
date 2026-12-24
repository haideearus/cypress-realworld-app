const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const pilot = require("../factory/manual-v3-pilot.cjs");
const feature = require("../factory/feature-run.cjs");
const authority = require("../factory/runtime-authority.cjs");
const { ledgerApi } = require("../factory/pr-protection-host.cjs");

const head = "b".repeat(40);
const prior = "cad9a78e4a2f8fd3c47f6b073f7acd8759696f96";
const config = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_ORDINARY_PILOT_ISSUE: "373",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
  FACTORY_MAX_CONCURRENT_TICKETS: "1",
};

function fixture() {
  const ticket = {
    number: 373,
    title: "Keep both dismissals",
    body: "Preserve two notification dismissals while a save is pending.",
    state: "open",
    created_at: "2026-12-01T10:00:00Z",
    labels: [{ name: "factory-ready" }],
    user: { login: "haideearus", id: 101267861, type: "User" },
  };
  const id = "lc-" + c.hash("issue:373");
  const lifecycle = {
    id, kind: "ticket", issue: 373, sourceKey: "issue:373", phase: "code",
    status: "queued", reason: null, nextEligibleAt: null, head: prior,
    criteriaHash: criteriaHash(ticket), policyId: "7".repeat(64),
    approved: { ...c.zero(), runnerMs: 2000000 },
    reserved: c.zero(), consumed: { ...c.zero(), runnerMs: 103995 },
    runnerBudget: {
      profile: { firstMainReserveMs: 1000 },
      grants: { triage: { phase: "triage", status: "settled", actualRunnerMs: 103995 } },
    },
  };
  const snapshot = {
    ref: "a".repeat(40),
    state: {
      activeTickets: {}, nativeCI: {}, nativeMerges: {}, stopped: false, stageIntent: null,
      meteredCompletion: null, sources: { "issue:373": id },
      mutations: { ["ordinary-admit:" + c.hash("issue:373")]: {} },
    },
  };
  let liveConfig = { ...config };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      const suffix = path.slice(ROOT.length);
      if (suffix === "/branches/main") return { name: "main", protected: true, commit: { sha: head } };
      if (suffix === "/branches/main/protection/required_status_checks") return {
        strict: true, checks: [{ context: "verify", app_id: 15368 }, { context: "Factory review gate", app_id: 15368 }],
      };
      if (suffix === "/issues/373") return ticket;
      if (suffix === "/compare/" + prior + "..." + head) return {
        status: "ahead", behind_by: 0, base_commit: { sha: prior }, merge_base_commit: { sha: prior },
      };
      const name = suffix.split("/").at(-1);
      if (name === "FACTORY_ACTIVITY_ISSUE_NUMBER") return { name, value: "84" };
      if (Object.hasOwn(liveConfig, name)) return { name, value: liveConfig[name] };
      throw Object.assign(new Error("Missing optional scope"), { status: 404 });
    },
  };
  const store = {
    now: () => 1800000000000,
    read: async () => snapshot,
    load: async (target) => {
      assert.equal(target, lifecycle.id);
      return { lifecycle };
    },
  };
  return { api, store, lifecycle, snapshot, changeConfig(next) { liveConfig = { ...liveConfig, ...next }; } };
}

test("manual pilot requires the exact issue pin and paused switches", () => {
  assert.equal(pilot.manualPilotMode(config), true);
  for (const [name, value] of Object.entries(config)) {
    assert.equal(pilot.manualPilotMode({ ...config, [name]: value + "x" }), false, name);
  }
  assert.equal(pilot.manualPilotMode({ ...config, FACTORY_OBSERVATION_TRIAL_POLICY: "{}" }), false);
  assert.equal(pilot.manualPilotMode({ ...config, FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION: "{}" }), false);
});

test("rebinding checks the protected exact head and changes only the head of the original lifecycle", async (t) => {
  const { api, store, lifecycle, changeConfig } = fixture();
  const runId = 51442356450;
  let ciConclusion = "failure";
  api.pages = async (path, key) => {
    if (key === "workflow_runs") {
      assert.equal(
        path,
        `${ROOT}/actions/workflows/factory-ci.yml/runs?branch=main&event=push&status=success&head_sha=${head}&per_page=100`
      );
      return [{
        id: runId,
        run_attempt: 1,
        head_sha: head,
        head_branch: "main",
        event: "push",
        path: ".github/workflows/factory-ci.yml",
        status: "completed",
        conclusion: "success",
        repository: { full_name: ROOT.slice(7) },
      }];
    }
    assert.equal(key, "jobs");
    assert.equal(path, `${ROOT}/actions/runs/${runId}/attempts/1/jobs?per_page=100`);
    return [{ name: "verify", head_sha: head, conclusion: ciConclusion }];
  };
  t.mock.method(authority, "installedPilotCapability", (_role, scope) => ({ scope }));
  const prepare = () => pilot.prepareManualPilotRebase({ api: ledgerApi(api, false), store, head });
  assert.equal((await prepare()).reason, "CURRENT_MAIN_CI_REQUIRED");
  ciConclusion = "success";
  const result = await prepare();
  assert.equal(result.ok, true);
  assert.equal(result.ciRunId, String(runId));
  const verified = pilot.readManualPilotRebase(result.proof, store);
  assert.deepEqual(verified.lifecycle, { ...lifecycle, head });
  assert.equal(pilot.readManualPilotRebase(result.proof, { ...store }), null);
  await verified.check();
  changeConfig({ FACTORY_ORDINARY_PILOT_ISSUE: "374" });
  await assert.rejects(verified.check(), { code: "HOLD_MANUAL_V3_PILOT" });
});

test("a missing exact main check, missing scope proof, or a previous code grant holds the pilot", async (t) => {
  const { api, store, lifecycle } = fixture();
  const tested = t.mock.method(feature, "verifyWeeklyTestedMain",
    async () => ({ ok: false, reason: "CURRENT_MAIN_CI_REQUIRED" }));
  const run = () => pilot.prepareManualPilotRebase({ api, store, head });
  assert.equal((await run()).reason, "CURRENT_MAIN_CI_REQUIRED");
  tested.mock.mockImplementation(async () => ({ ok: true, ciRunId: "51442356450" }));
  t.mock.method(authority, "installedPilotCapability", () => null);
  assert.equal((await run()).reason, "HOLD_RUNTIME_CAPABILITY");
  lifecycle.runnerBudget.grants.prior = { phase: "code", status: "settled" };
  assert.equal(pilot.manualPilotPhaseAvailable(lifecycle, "code"), false);
  assert.equal((await run()).reason, "HOLD_MANUAL_V3_PILOT");
});

test("the rebase receipt binds only #373 and survives a reviewed candidate head change", () => {
  const { lifecycle, snapshot } = fixture();
  snapshot.state.mutations[pilot.REBASE_ID] = {
    lifecycleId: lifecycle.id, operation: "update",
    path: "mutations/" + c.hash(pilot.REBASE_ID) + ".json", digest: "5".repeat(64),
  };
  assert.equal(pilot.manualPilotRebased(snapshot.state, { ...lifecycle, head, phase: "review" }), true);
  assert.equal(pilot.manualPilotRebased(snapshot.state, { ...lifecycle, issue: 374 }), false);
  assert.equal(pilot.manualPilotPhaseAvailable(lifecycle, "merge"), false);
});

test("the scoped proof requires the genuine protected main job, App approval and model-free report", async (t) => {
  const { api, store, lifecycle } = fixture();
  const { qualificationReport } = require("../runtime-qualification/report.cjs");
  const { selectProfile } = require("../factory/resource-policy.cjs");
  const { specs } = require("../factory/owner-pr-evidence.cjs");
  const { cost } = require("./helpers/runtime-fixture.cjs");
  const runId = "51442356450";
  const spec = specs.verify;
  const jobId = 158962714028;
  const clock = store.now();
  lifecycle.policyId = selectProfile("ticket").digest;
  t.mock.method(feature, "verifyWeeklyTestedMain", async () => ({ ok: true, ciRunId: runId }));
  const { services } = cost();
  services.verifiedAt = new Date(clock - 120000).toISOString();
  services.validUntil = new Date(clock + 86400000).toISOString();
  const { assertZeroCostConfig } = require("../factory/cost-guard.cjs");
  const { policyDigest } = assertZeroCostConfig({
    env: { GITHUB_REPOSITORY: ROOT.slice(7), FACTORY_REPOSITORY_PRIVATE: "false",
      FACTORY_RUNNER_CLASS: "github-standard-public", FACTORY_CLAUDE_RUNTIME: "factory-supervisor-sdk@0.3.322" },
    services, requiresModel: false, now: clock,
  });
  const report = qualificationReport({
    commit: head, runId, runAttempt: "1",
    controllerDigest: authority.controllerVersion(), sdkLockDigest: authority.sdkLockDigest(),
    sourceWorkflowRef: "haideearus/cypress-realworld-app/.github/workflows/factory-ci.yml@refs/heads/main",
    sdk: { state: "measured", sdkSha256: "a".repeat(64), binarySha256: "b".repeat(64),
      initializedMs: 99, normalCloseMs: 18, abortProcessExitMs: 22,
      normalExit: { code: 0, signal: null }, abortExit: { code: 0, signal: null }, configRemoved: true },
  });
  let protectedReceipt = {
    qualification: true, head, runId, jobId, environmentId: spec.id, protectionRuleId: spec.ruleId,
    completedAt: new Date(clock - 10000).toISOString(), workflowBlob: "d".repeat(40),
    terminalDigest: "e".repeat(64),
    costPolicyDigest: policyDigest, costPolicyExpiresAt: services.validUntil,
  };
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt",
    async () => protectedReceipt);
  const { prepareManualPilotProof } = require("../factory/manual-v3-pilot-proof.cjs");
  api.token = "fixture-only";
  api.fetch = async () => new Response(new Date(clock).toISOString() + " " + JSON.stringify(report) + "\n");
  const compile = () => prepareManualPilotProof({ api, store, head, runId,
    env: { FACTORY_ZERO_COST_POLICY: JSON.stringify(services) } });
  const result = await compile();
  assert.equal(result.ok, true);
  assert.equal(result.record.proof.scope.issue, 373);
  assert.equal(result.record.proof.version, 3);
  assert.equal(result.record.proof.hostedEvidence.runId, runId);
  protectedReceipt.costPolicyDigest = "9".repeat(64);
  assert.equal((await compile()).reason, "HOLD_MANUAL_PILOT_PROOF");
  protectedReceipt.costPolicyDigest = policyDigest;
  protectedReceipt.costPolicyExpiresAt = new Date(clock + 90000000).toISOString();
  assert.equal((await compile()).reason, "HOLD_MANUAL_PILOT_PROOF");
  // A new authorization can outlast the protected observation, never rewrite it.
  const { REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const priorExpiresAt = new Date(clock - 5000).toISOString();
  Object.assign(protectedReceipt, {
    pull: 410, base: "c1710e2e01196c15cbda475ecf43a2ea4c10848b",
    workflowBlob: REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
    costPolicyDigest: "9".repeat(64), costPolicyExpiresAt: priorExpiresAt,
  });
  assert.equal((await compile()).ok, false, "pre-observation authorization");
  services.verifiedAt = new Date(clock - 1000).toISOString();
  const renewed = await compile();
  assert.equal(renewed.ok, true);
  const { proof } = renewed.record;
  assert.equal(proof.hostedEvidence.costPolicyDigest, protectedReceipt.costPolicyDigest);
  assert.equal(proof.scope.renewal.priorExpiresAt, priorExpiresAt);
  assert.equal(proof.scope.renewal.verifiedAt, services.verifiedAt);
  assert.equal(proof.scope.expiresAt, services.validUntil);
  const { exactPilot, pilotCostDigest } = require("../factory/pilot-runtime-scope.cjs");
  assert.notEqual(pilotCostDigest(proof), protectedReceipt.costPolicyDigest);
  const { retryCostAuthorization } = require("../factory/owner-pr-bootstrap-cli.cjs");
  const current = () => retryCostAuthorization(proof, {
    FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
  }, clock);
  assert.deepEqual(current(), {
    costPolicyDigest: pilotCostDigest(proof), costPolicyExpiresAt: services.validUntil,
  });
  const verifiedAt = proof.scope.renewal.verifiedAt;
  proof.scope.renewal.verifiedAt = new Date(clock - 2000).toISOString();
  assert.equal(current(), null, "proof cannot move the private verification time");
  proof.scope.renewal.verifiedAt = verifiedAt;
  services.additionalSpendUsd = 1;
  assert.equal(current(), null, "paid route");
  assert.equal((await compile()).ok, false);
  services.additionalSpendUsd = 0;
  const { pilotGrantMatches } = require("../factory/pilot-runtime-scope.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const ref = "refs/tags/factory-stage-" + head;
  for (const role of ["code", "review"]) {
    const grant = {
      acceptanceDigest: lifecycle.criteriaHash, policyId: lifecycle.policyId, lifecycleId: lifecycle.id,
      head, role, identity: { runId: "123", runAttempt: 1, workflowSha: head, workflowPath: STAGE_WORKFLOW },
    };
    const env = {
      ...config, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_JOB: "stage",
      GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "123", GITHUB_ACTOR_ID: "356310548",
      GITHUB_WORKFLOW_SHA: head, GITHUB_REF: ref,
      GITHUB_WORKFLOW_REF: ROOT.slice(7) + "/" + STAGE_WORKFLOW + "@" + ref,
    };
    assert.equal(pilotGrantMatches(proof, role, grant, env, pilotCostDigest(proof), clock), true);
    assert.equal(pilotGrantMatches(proof, role, grant, env, protectedReceipt.costPolicyDigest, clock), false);
    assert.equal(pilotGrantMatches(proof, role, grant, env, pilotCostDigest(proof),
      Date.parse(proof.scope.expiresAt)), false);
  }
  assert.equal(exactPilot(proof, "review", { ...proof.scope, now: clock }), true);
  for (const [object, field, changed] of [
    [proof.scope, "issue", 374],
    [proof.scope.renewal, "verifiedAt", new Date(clock + 1).toISOString()],
    [proof.scope.renewal, "costPolicyDigest", protectedReceipt.costPolicyDigest],
    [proof.scope.renewal, "priorExpiresAt", proof.scope.expiresAt],
    [proof.scope.renewal, "priorExpiresAt", new Date(clock - 15000).toISOString()],
    [proof.hostedEvidence, "workflowBlob", "a".repeat(40)],
  ]) {
    const original = object[field];
    object[field] = changed;
    assert.equal(exactPilot(proof, "review", { ...proof.scope, now: clock }), false, field);
    object[field] = original;
  }
  for (const [field, changed] of [["base", "a".repeat(40)], ["pull", 409], ["workflowBlob", "d".repeat(40)]]) {
    const original = protectedReceipt[field];
    protectedReceipt[field] = changed;
    assert.equal((await compile()).ok, false, field);
    protectedReceipt[field] = original;
  }
  services.validUntil = new Date(clock + spec.runnerMs + specs.review.runnerMs).toISOString();
  assert.equal((await compile()).reason, "HOLD_MANUAL_PILOT_COST_WINDOW");
  services.validUntil = new Date(clock - 1).toISOString();
  assert.equal((await compile()).ok, false, "expired current policy");
  services.validUntil = new Date(clock + 86400000).toISOString();
  protectedReceipt = null;
  assert.equal((await compile()).reason, "HOLD_MANUAL_PILOT_PROOF");
});

test("the protected single-job CI settles measured time under #373's original four-job allowance", () => {
  const resource = require("../factory/resource-policy.cjs");
  const { CI_WORKFLOW, CI_WORKFLOW_BLOB, MANUAL_TRIAL_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { hasCIJobBounds } = require("../factory/ci-admission.cjs");
  const { lifecycle: ticket } = require("./helpers/lifecycle-fixture.cjs");
  const profile = resource.selectProfile("ticket").profile;
  const grantId = "ci-373-original";
  const identity = { workflowPath: CI_WORKFLOW, workflowSha: "a".repeat(40), head, requestKey: grantId };
  const run = { ...identity, runId: "51442356450", runAttempt: 1 };
  const reserve = (issue) => {
    const root = resource.initializeRunnerBudget({ ...ticket("issue:" + issue), phase: "ci", head }, profile);
    const reserved = resource.reserveStage({ lifecycle: root, phase: "ci", grantId, identity });
    assert.equal(reserved.decision.ok, true);
    return resource.bindRunnerGrant(reserved.lifecycle, grantId, run);
  };
  const before = reserve(373);
  const evidence = {
    run, ciWorkflowBlob: MANUAL_TRIAL_CI_WORKFLOW_BLOB, evidenceDigest: "e".repeat(64),
    jobs: [{ ...run, key: "verify", jobId: "158962714028", status: "completed", conclusion: "success",
      startedAt: "2026-12-24T00:01:00Z", completedAt: "2026-12-24T00:01:37Z" }],
  };
  assert.equal(hasCIJobBounds(before, MANUAL_TRIAL_CI_WORKFLOW_BLOB), true);
  const result = resource.settleGrant({ lifecycle: before, grantId, terminalEvidence: evidence });
  assert.equal(result.settled, true);
  assert.equal(result.lifecycle.consumed.runnerMs, 37999);
  assert.deepEqual(result.lifecycle.approved, before.approved);
  assert.deepEqual(result.lifecycle.runnerBudget.profile, before.runnerBudget.profile);
  assert.equal(result.lifecycle.runnerBudget.grants[grantId].runnerMs, before.runnerBudget.grants[grantId].runnerMs);
  assert.equal(resource.settleGrant({ lifecycle: result.lifecycle, grantId, terminalEvidence: evidence }).replayed, true);
  assert.equal(resource.settleGrant({ lifecycle: reserve(374), grantId, terminalEvidence: evidence }).settled, false);
  assert.equal(resource.settleGrant({ lifecycle: before, grantId,
    terminalEvidence: { ...evidence, ciWorkflowBlob: CI_WORKFLOW_BLOB } }).settled, false);
  const overrun = { ...evidence, jobs: [{ ...evidence.jobs[0], completedAt: "2026-12-24T01:12:00Z" }] };
  assert.equal(resource.settleGrant({ lifecycle: before, grantId, terminalEvidence: overrun }).reason, "HOLD_RUNNER_OVERRUN");
});
