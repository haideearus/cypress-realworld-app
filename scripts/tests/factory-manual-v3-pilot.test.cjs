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

async function renewalFixture(t) {
  const f = fixture();
  const { snapshot, lifecycle, api, store } = f;
  const { specs, PILOT_RENEWAL_BASE } = require("../factory/owner-pr-evidence.cjs");
  const { PILOT_RENEWAL_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { qualificationReport, ownerMainWorkflowRef } = require("../factory/v3-runtime-qualification-report.cjs");
  const { cost } = require("./helpers/runtime-fixture.cjs");
  const { services } = cost();
  const runId = "51700000100";
  const issueScope = require("../factory/runtime-capabilities.json").records.find(r => r.proof.scope?.issue === 373).proof.scope;
  const selected = require("../factory/resource-policy.cjs").selectProfile("ticket");
  lifecycle.runnerBudget.profile = selected.profile;
  lifecycle.approved.runnerMs = selected.profile.totalRunnerMs;
  lifecycle.policyId = selected.digest;
  lifecycle.criteriaHash = issueScope.criteriaHash;
  const controller = require("../factory/controller.cjs");
  t.mock.method(controller, "criteriaHash", ticket => ticket.title === "Keep both dismissals" ? issueScope.criteriaHash : "a".repeat(64));
  let time = store.now();
  const date = delta => new Date(time + delta).toISOString();
  store.now = () => time;
  snapshot.state.version = 3;
  const request = api.request.bind(api);
  api.request = async (method, path) => path === ROOT + "/actions/cache/usage" ?
    { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 } : request(method, path);
  const receipt = {
    qualification: true, head, pull: 411, base: PILOT_RENEWAL_BASE, runId, runAttempt: 1,
    jobId: 159777712200, environmentId: specs.verify.id, protectionRuleId: specs.verify.ruleId,
    completedAt: date(-100000), workflowBlob: PILOT_RENEWAL_CI_WORKFLOW_BLOB,
    terminalDigest: "e".repeat(64), costPolicyDigest: "9".repeat(64), costPolicyExpiresAt: date(-1000),
  };
  const report = qualificationReport({
    commit: head, runId, runAttempt: "1", controllerDigest: authority.controllerVersion(),
    sdkLockDigest: authority.sdkLockDigest(), sourceWorkflowRef: ownerMainWorkflowRef,
    sdk: { state: "measured", sdkSha256: "a".repeat(64), binarySha256: "b".repeat(64),
      initializedMs: 99, normalCloseMs: 18, abortProcessExitMs: 22,
      normalExit: { code: 0, signal: null }, abortExit: { code: 0, signal: null }, configRemoved: true },
  });
  const result = { ...f, receipt, report, runId, services, reads: 0, writes: 0, clean: true };
  api.readManualPilotJobLog = async id => {
    assert.equal(id, receipt.jobId);
    result.reads++;
    return date(-100000) + " " + JSON.stringify(report) + "\n";
  };
  t.mock.method(feature, "verifyWeeklyTestedMain", async () => ({ ok: true, ciRunId: runId }));
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt",
    async args => args.head === head && args.runId === runId ? receipt : null);
  const files = new Map();
  // The hosted ledger reader can read commit history, but has no private job log.
  store.api = {
    readPage: path => api.readPage(path),
    pages: path => api.pages(path),
  };
  const revisions = result.revisions = [];
  api.pages = async path => {
    assert.equal(path, ROOT + "/commits?sha=" + snapshot.ref + "&path=manual-pilot/373/" + head);
    return revisions.map(({ sha }) => ({ sha }));
  };
  // GitHub records exactly one commit creating the protected observation.
  api.readPage = async path => {
    assert.ok(path.startsWith(ROOT + "/commits?sha=" + snapshot.ref + "&path="));
    assert.ok(path.endsWith("observation.json&per_page=2"));
    const present = [...files.keys()].some(path => path.endsWith("observation.json"));
    const commits = result.anchorChanges ?? (present ? 1 : 0);
    return { link: null, value: Array.from({ length: commits }, () => ({ sha: revisions.at(-1)?.sha ?? "7".repeat(40) })) };
  };
  store.readJson = async (path, ref, digest) => {
    if (path.endsWith("/current.json") && ref !== snapshot.ref)
      return JSON.parse(revisions.find(v => v.sha === ref).pointer);
    assert.equal(ref, snapshot.ref);
    if (!files.has(path)) throw Object.assign(Error("absent"), { status: 404 });
    const data = files.get(path);
    if (digest && c.hash(data) !== digest) throw Error("changed");
    return JSON.parse(data);
  };
  store.save = async (state, records, parent, options) => {
    assert.equal(parent, snapshot.ref);
    assert.deepEqual(state, snapshot.state);
    if (result.race) await result.race();
    await options.beforeRef();
    for (const [path, content] of Object.entries(records)) {
      assert.ok(path.startsWith("manual-pilot/373/" + head + "/"));
      assert.ok(!files.has(path) || path.endsWith("/current.json"));
      assert.doesNotMatch(content, /credentialFingerprint|controls|CLAUDE_CODE_OAUTH_TOKEN|FACTORY_ZERO_COST_POLICY/);
      files.set(path, content);
    }
    snapshot.ref = c.hash([...files]).slice(0, 40);
    revisions.unshift({ sha: snapshot.ref, pointer: files.get("manual-pilot/373/" + head + "/current.json") });
    result.writes++;
    return snapshot.ref;
  };
  const env = {};
  result.rotate = (elapsed = 0, validFor = 86400000) => {
    time += elapsed;
    services.verifiedAt = date(-500);
    services.validUntil = date(validFor);
    env.FACTORY_ZERO_COST_POLICY = JSON.stringify(services);
  };
  result.rotate();
  const renewal = require("../factory/manual-pilot-renewal.cjs");
  const costNow = () => require("../factory/pr-protection-host.cjs").ordinaryCostAuthorization(env, time);
  return Object.assign(result, {
    env, files, costNow,
    advance(ms) { time += ms; },
    run: (write = false, overrides = {}) => renewal.renewManualPilot({
      api, store, head, runId, env, write, checkoutMatches: sha => result.clean && sha === head, ...overrides,
    }),
    read: (overrides = {}) => renewal.readManualAuthorization({
      store, snapshot, lifecycle, head, now: time, cost: costNow(), operatorApi: api, ...overrides,
    }),
  });
}

test("a protected measurement supports repeated private renewals without a PR, a new job or a budget change", async t => {
  const f = await renewalFixture(t);
  const before = structuredClone([f.lifecycle, f.snapshot.state]);
  const preview = await f.run();
  assert.equal(preview.ok, true, preview.reason);
  assert.equal(f.writes, 0);
  assert.equal(await f.read(), null);
  assert.equal((await f.run(true)).ok, true);
  assert.equal(f.writes, 1);
  const first = await f.read();
  assert.equal(first.hostedEvidence.terminalDigest, f.receipt.terminalDigest);
  assert.equal(first.hostedEvidence.costPolicyDigest, f.receipt.costPolicyDigest);
  assert.equal(first.scope.renewal.costPolicyDigest, f.costNow().costPolicyDigest);
  assert.equal(first.scope.expiresAt, f.services.validUntil);
  assert.equal((await f.run(true)).ok, true);
  assert.equal(f.writes, 1, "same authorization must be idempotent");
  const history = [...f.files].filter(([path]) => !path.endsWith("current.json"));
  const old = f.env.FACTORY_ZERO_COST_POLICY;
  f.api.readManualPilotJobLog = async () => { throw Error("log expired"); };
  f.rotate(86500000);
  assert.equal(await f.read(), null, "wrong or expired authorization");
  assert.equal((await f.run(true)).ok, true);
  assert.equal(f.writes, 2);
  assert.deepEqual((await f.read()).hostedEvidence, first.hostedEvidence);
  assert.ok(history.length > 0);
  for (const [path, content] of history) assert.equal(f.files.get(path), content);
  f.env.FACTORY_ZERO_COST_POLICY = old;
  assert.equal((await f.run(true)).ok, false);
  assert.equal(f.writes, 2);
  assert.deepEqual([f.lifecycle, f.snapshot.state], before);
});

test("renewal refuses untrusted inputs, stale billing evidence, lost protection and a changed ledger", async t => {
  const f = await renewalFixture(t);
  const reject = async overrides => {
    assert.equal((await f.run(true, overrides)).ok, false);
    assert.equal(f.writes, 0);
  };
  await reject({ head: "8".repeat(40) });
  await reject({ runId: "123" });
  await reject({ env: { ...f.env, ANTHROPIC_API_KEY: "forbidden" } });
  await reject({ env: { ...f.env, CLAUDE_CODE_OAUTH_TOKEN: "forbidden" } });
  await reject({ env: { ...f.env, GITHUB_ACTIONS: "true" } });
  await reject({ checkoutMatches: () => false });
  for (const [object, key, bad] of [
    [f.receipt, "qualification", false], [f.receipt, "workflowBlob", "a".repeat(40)],
    [f.receipt, "runAttempt", 2], [f.receipt, "base", "8".repeat(40)], [f.receipt, "pull", 408],
    [f.report, "modelCalls", 1], [f.report.source, "controllerDigest", "b".repeat(64)],
    [f.lifecycle, "criteriaHash", "2".repeat(64)], [f.lifecycle, "policyId", "7".repeat(64)],
    [f.lifecycle.consumed, "inputTokens", 1], [f.snapshot.state, "activeTickets", { other: {} }],
    [f.snapshot.state, "stopped", true],
  ]) {
    const saved = object[key]; object[key] = bad;
    await reject();
    object[key] = saved;
  }
  f.changeConfig({ FACTORY_AUTOMATION_ENABLED: "true" }); await reject();
  f.changeConfig({ FACTORY_AUTOMATION_ENABLED: "false", FACTORY_MAX_CONCURRENT_TICKETS: "2" }); await reject();
  f.changeConfig({ FACTORY_MAX_CONCURRENT_TICKETS: "1" });
  f.rotate(0, 60000); await reject(); f.rotate();
  f.race = () => { f.clean = false; }; await reject();
  f.clean = true;
  f.race = () => { f.snapshot.ref = "f".repeat(40); }; await reject();
});

test("the separate #373 rebase consumes only a current renewal and caps future usage without refilling runner time", async t => {
  const f = await renewalFixture(t);
  const old = structuredClone(f.lifecycle);
  const prepare = env => pilot.prepareManualPilotRebase({ ...f, head, env });
  assert.equal((await prepare(f.env)).ok, false, "renewal required");
  assert.equal((await f.run(true)).ok, true);
  assert.equal((await prepare({})).ok, false, "matching private authorization required");
  const ready = await prepare(f.env);
  assert.equal(ready.ok, true, ready.reason);
  const accepted = pilot.readManualPilotRebase(ready.proof, f.store);
  assert.deepEqual(accepted.lifecycle, { ...old, head,
    runnerBudget: { ...old.runnerBudget, claudeUsageCapMicroUsd: 1500000 } });
  assert.deepEqual(f.lifecycle, old);
  const r = require("../factory/resource-policy.cjs");
  assert.equal(r.availableClaudeUsage(accepted.lifecycle.runnerBudget, "code"), 1200000);
  assert.equal(r.availableClaudeUsage(accepted.lifecycle.runnerBudget, "review"), 1500000);
  await accepted.check();
  f.rotate(60000);
  await assert.rejects(accepted.check(), { code: "HOLD_MANUAL_V3_PILOT" });
  assert.equal((await prepare(f.env)).ok, false, "no policy substitution");
  const { boundedLifecycle } = require("../factory/manual-pilot-renewal.cjs");
  const dirty = structuredClone(f.lifecycle);
  dirty.runnerBudget.grants.triage.tokenEvents = { event: {} };
  assert.equal(boundedLifecycle(dirty, head), null, "no previous model receipts");
  dirty.runnerBudget.grants.triage.tokenEvents = {};
  dirty.runnerBudget.claudeUsageCapMicroUsd = 100;
  assert.equal(boundedLifecycle(dirty, head), null, "no cap increase");
});

test("one measurement can cover a later independent review, never a second code or review attempt", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const before = structuredClone(f.lifecycle);
  const { boundedLifecycle } = require("../factory/manual-pilot-renewal.cjs");
  const bound = boundedLifecycle(before, head);
  const path = "mutations/" + c.hash(pilot.REBASE_ID) + ".json";
  const mutation = { lifecycle: bound, mutationId: pilot.REBASE_ID, operation: "update" };
  f.files.set(path, c.json(mutation));
  f.snapshot.state.mutations[pilot.REBASE_ID] = {
    digest: c.hash(mutation), operation: "update", path, lifecycleId: bound.id,
  };
  Object.assign(f.lifecycle, structuredClone(bound));
  f.lifecycle.runnerBudget.grants.code = { phase: "code", status: "settled", claudeUsageMicroUsd: 1200000 };
  f.rotate(86500000);
  assert.equal((await f.run(true)).ok, false);
  f.lifecycle.phase = "review";
  f.lifecycle.head = "c".repeat(40);
  assert.equal((await f.run(true)).ok, false, "no verified publication");
  const { routeKey, runnerGrantId, CI_WORKFLOW, PILOT_RENEWAL_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const initial = require("../factory/initial-review-check.cjs");
  const target = {
    head: f.lifecycle.head, headBranch: "agent/factory-373", event: "pull_request",
    workflowSha: head, workflowBlob: PILOT_RENEWAL_CI_WORKFLOW_BLOB,
    actorId: String(require("../factory/discovery-contract.cjs").FACTORY_APP_ID),
  };
  const key = routeKey(target), checkId = initial.grantIdFor(key), ciId = runnerGrantId(key, 1);
  const grants = f.lifecycle.runnerBudget.grants;
  grants.code.identity = { head, workflowSha: head };
  grants[ciId] = { phase: "ci", status: "settled", terminalDigest: c.hash("ci"),
    identity: { workflowPath: CI_WORKFLOW, workflowSha: head, head: target.head, requestKey: ciId },
    run: { runAttempt: 1, runId: "557" } };
  f.snapshot.state.nativeCI[key] = {
    lifecycleId: bound.id, target, publication: { grantId: "code", base: head },
    initialReview: { grantId: checkId, workflowBlob: initial.PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB },
    attempts: { 1: { triggeringActorId: target.actorId, runId: "557", pullRequest: 415 } },
  };
  f.lifecycle.reserved.runnerMs = require("../factory/resource-policy.cjs").stageRunnerMs(f.lifecycle, "review-check");
  grants[checkId] = { phase: "review-check", identity: initial.identityFor(target, key), status: "reserved",
    run: null, runnerMs: f.lifecycle.reserved.runnerMs };
  f.lifecycle.reserved.runnerMs++;
  assert.equal((await f.run(true)).ok, false, "unrelated reservation");
  f.lifecycle.reserved.runnerMs--;
  target.workflowSha = "0".repeat(40);
  assert.equal((await f.run(true)).ok, false, "wrong publication base");
  target.workflowSha = head;
  const preserved = structuredClone(f.lifecycle);
  assert.equal((await f.run(true)).ok, true);
  assert.deepEqual(f.lifecycle, preserved);
  f.lifecycle.runnerBudget.grants.review = { phase: "review", status: "unsent" };
  assert.equal((await f.run(true)).ok, false);
});

function pendingStage(f, phase, checkpoint) {
  const meter = require("../factory/metered-completion-contract.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const r = require("../factory/resource-policy.cjs");
  const { boundedLifecycle } = require("../factory/manual-pilot-renewal.cjs");
  const { env } = require("./helpers/runtime-fixture.cjs").cost();
  Object.assign(env, config, { GITHUB_JOB: "stage" });
  const lifecycle = boundedLifecycle(f.lifecycle, head);
  const snapshot = structuredClone(f.snapshot);
  const state = snapshot.state;
  const { id } = lifecycle;
  state.mutations[pilot.REBASE_ID] = {
    lifecycleId: id, operation: "update", digest: "d".repeat(64),
    path: "mutations/" + c.hash(pilot.REBASE_ID) + ".json",
  };
  lifecycle.phase = phase;
  if (phase === "review") lifecycle.head = "c".repeat(40);
  const key = "pickup:" + "1".repeat(64);
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: head, head: lifecycle.head, requestKey: key };
  const grant = { identity, phase, status: "reserved", run: null,
    runnerMs: r.stageRunnerMs(lifecycle, phase), claudeUsageMicroUsd: r.availableClaudeUsage(lifecycle.runnerBudget, phase) };
  if (checkpoint !== "preview") {
    const companion = meter.companionId(key);
    const grants = lifecycle.runnerBudget.grants;
    grants[key] = grant;
    grants[companion] = { phase: "completion", status: "reserved", identity: meter.receiverIdentity(identity),
      runnerMs: r.stageRunnerMs(lifecycle, "completion") };
    state.meteredCompletion = { lifecycleId: id, stageGrantId: key, grantId: companion };
    if (checkpoint === "armed") state.stageIntent = { lifecycleId: id, grantId: key, phase };
    else {
      lifecycle.status = "running";
      grant.run = { ...identity, runAttempt: 1, runId: "12345" };
      state.activeTickets[id] = { lifecycleId: id, grantId: key, runId: "12345", runAttempt: 1 };
    }
  }
  return { env, services: f.services, snapshot, store: f.store, lifecycle, grant, checkpoint, state,
    jobId: phase === "code" ? "55555" : "55556",
    controllerSha: head, now: f.store.now() };
}

test("the renewable manual pilot is usable at preflight, protected approval and both model boundaries", async t => {
  const f = await renewalFixture(t);
  const { authorizedFirstPassStage, matchesRenewedLaunch } = require("../factory/pilot-stage.cjs");
  assert.equal((await f.run(true)).ok, true);
  for (const phase of ["code", "review"]) {
    for (const checkpoint of ["preview", "armed", "bound"]) {
      const input = pendingStage(f, phase, checkpoint);
      const proof = await authorizedFirstPassStage(input);
      assert.ok(proof, phase + " " + checkpoint);
      assert.equal(proof.hostedEvidence.checkout, head);
      const manualApproval = { ...input, env: config, operatorApi: f.api, jobId: undefined, services: undefined, cost: f.costNow() };
      assert.deepEqual(await authorizedFirstPassStage(manualApproval), proof);
      assert.equal(await authorizedFirstPassStage({ ...manualApproval, cost: null }), null);
      const { lifecycle, grant, env } = input;
      const request = {
        role: phase, lifecycleId: lifecycle.id, id: grant.identity.requestKey, head: lifecycle.head,
        identity: { ...grant.run, jobId: input.jobId }, claudeUsageMicroUsd: grant.claudeUsageMicroUsd,
      };
      assert.equal(matchesRenewedLaunch(proof, structuredClone(proof), request, env, input.now), checkpoint === "bound");
      const approval = await authorizedFirstPassStage(manualApproval);
      assert.equal(matchesRenewedLaunch(approval, approval, request, env, input.now), false);
      assert.equal(matchesRenewedLaunch(proof, proof, { ...request, identity: { ...request.identity, jobId: "53" } },
        env, input.now), false);
      const late = Date.parse(f.services.validUntil) - 30000;
      assert.equal(await authorizedFirstPassStage({ ...input, now: late }), null, "insufficient stage time");
      assert.equal(matchesRenewedLaunch(proof, proof, request, env, late), false);
      assert.equal(matchesRenewedLaunch(structuredClone(proof), proof, request, env, input.now), false);
      assert.equal(matchesRenewedLaunch(proof, proof, { ...request, id: "another" }, env, input.now), false);
      assert.equal(matchesRenewedLaunch(proof, proof, { ...request, claudeUsageMicroUsd: 2000000 }, env, input.now), false);
      assert.equal(await authorizedFirstPassStage({ ...input, controllerSha: "9".repeat(40) }), null);
      assert.equal(await authorizedFirstPassStage({ ...input, now: Date.parse(f.services.validUntil) }), null);
      assert.equal(await authorizedFirstPassStage({ ...input, services: { ...f.services, additionalSpendUsd: 2 } }), null);
      lifecycle.runnerBudget.grants.old = { phase, status: "settled" };
      assert.equal(await authorizedFirstPassStage(input), null);
    }
  }
});

test("corrupt, missing or competing records and changed protected evidence cannot be renewed", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const original = f.receipt.terminalDigest;
  f.receipt.terminalDigest = "0".repeat(64);
  assert.equal((await f.run(true)).ok, false);
  f.receipt.terminalDigest = original;
  const [key, file] = [...f.files].find(([name]) => name.endsWith("/current.json"));
  f.files.set(key, c.json({ ...JSON.parse(file), force: true }));
  assert.equal(await f.read(), null);
  assert.equal((await f.run(true)).ok, false);
  f.files.set(key, file);
  const record = [...f.files.keys()].find(name => name.includes("/history/"));
  f.files.set(record, "{}");
  assert.equal(await f.read(), null);
  assert.equal((await f.run(true)).ok, false);
  f.files.delete(record);
  assert.equal((await f.run(true)).ok, false);
  assert.equal(f.writes, 1);
});

test("only the original bound renewal reaches a fake transport, with a second cost check at launch", async t => {
  const f = await renewalFixture(t);
  const helpers = require("./helpers/runtime-fixture.cjs");
  const runtime = require("../factory/model-runtime.cjs");
  const regularBefore = runtime.capabilityStatus();
  const { authorizedFirstPassStage } = require("../factory/pilot-stage.cjs");
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-manual-authorization-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  assert.equal((await f.run(true)).ok, true);
  for (const role of ["code", "review"]) {
    const input = pendingStage(f, role, "bound");
    const { env, grant, lifecycle } = input;
    const run = grant.run;
    const ref = "refs/tags/factory-stage-" + head;
    Object.assign(env, {
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_JOB: "stage", GITHUB_RUN_ID: run.runId,
      GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR_ID: "356310548", GITHUB_WORKFLOW_SHA: head,
      GITHUB_REF: ref, GITHUB_WORKFLOW_REF: ROOT.slice(7) + "/" + run.workflowPath + "@" + ref,
      RUNNER_TEMP: temp,
    });
    const capability = await authorizedFirstPassStage(input);
    assert.ok(capability);
    const toolPolicy = helpers.toolPolicy(role);
    const request = {
      role, prompt: "synthetic renewable authorization", toolPolicy, onReceipt() {},
      runnerDeadlineAt: f.store.now() + 500000,
      grant: {
        ...helpers.grant(role, toolPolicy), id: run.requestKey, lifecycleId: lifecycle.id,
        head: run.head, policyId: lifecycle.policyId, acceptanceDigest: lifecycle.criteriaHash,
        reserved: { ...c.zero(), runnerMs: 500000 }, claudeUsageMicroUsd: grant.claudeUsageMicroUsd,
        identity: { workflowPath: run.workflowPath, workflowSha: head, head: run.head,
          runId: run.runId, runAttempt: 1, jobId: role === "code" ? "55555" : "55556" },
      },
    };
    let called = 0;
    const invoke = (proof, authorizeLaunch) => runtime.createRuntime({
      now: f.store.now, elapsedNow: () => 0, sessionIdFactory: () => helpers.sessionId,
      env, services: f.services, capability: proof, authorizeLaunch,
      onStructuredOutput: async () => {}, scanOutput: async () => ({ clean: true }),
      query: async function* () {
        called++;
        yield helpers.result(3, { total_cost_usd: 0.21, structured_output: { verdict: "approve" } });
      },
    }).runIncludedStage(request);
    const approve = async () => ({ ok: true, policyDigest: f.costNow().costPolicyDigest });
    assert.equal((await invoke(structuredClone(capability), approve)).reason, "HOLD_RUNTIME_CAPABILITY");
    assert.equal((await invoke(capability, async () => ({ ok: true, policyDigest: "0".repeat(64) }))).reason,
      "HOLD_COST_CONFIGURATION");
    assert.equal(called, 0);
    const ran = await invoke(capability, approve);
    assert.equal(ran.status, "completed", ran.reason);
    request.grant.identity.jobId = "55557";
    assert.equal((await invoke(capability, approve)).reason, "HOLD_RUNTIME_CAPABILITY");
    assert.equal(called, 1);
    assert.equal(runtime.capabilityStatus(() => capability).verified, false);
  }
  assert.deepEqual(runtime.capabilityStatus(), regularBefore);
});

test("ledger writes cannot replace the original observation or detach the current policy from its predecessor", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const original = f.receipt.jobId;
  f.receipt.jobId++;
  assert.equal(await f.read(), null, "changed protected owner job");
  f.receipt.jobId = original;
  f.anchorChanges = 2;
  assert.equal(await f.read(), null, "rewritten observation");
  assert.equal((await f.run(true)).ok, false);
  f.anchorChanges = undefined;
  f.rotate(86500000);
  assert.equal((await f.run(true)).ok, true);
  const ptr = [...f.files.keys()].find(path => path.endsWith("/current.json"));
  const value = f.files.get(ptr);
  f.files.delete(ptr);
  assert.equal((await f.run(true)).ok, false, "lost current pointer");
  f.files.set(ptr, value);
  const key = JSON.parse(value).digest;
  const dir = ptr.replace("current.json", "history/");
  const path = dir + key + ".json", record = f.files.get(path);
  const originalEntry = JSON.parse(record);
  const preceding = dir + originalEntry.previous + ".json";
  const old = f.files.get(preceding);
  f.files.delete(preceding);
  assert.equal(await f.read(), null);
  assert.equal((await f.run(true)).ok, false);
  f.files.set(preceding, old);
  assert.ok(await f.read());
  for (const change of [
    entry => { entry.proof.hostedEvidence.jobId = "999"; },
    entry => { entry.proof.hostedEvidence.terminalDigest = "0".repeat(64); },
    entry => {
      entry.report.sdk.binarySha256 = "d".repeat(64);
      const { evidenceDigest, ...fields } = entry.report;
      entry.report.evidenceDigest = c.hash(fields);
    },
    entry => { entry.previous = null; },
  ]) {
    const entry = JSON.parse(record);
    change(entry);
    const digest = c.hash(entry);
    f.files.set(dir + digest + ".json", c.json(entry));
    f.files.set(ptr, c.json({ ...JSON.parse(value), digest }));
    assert.equal(await f.read(), null);
    assert.equal((await f.run(true)).ok, false);
  }
  assert.equal(f.writes, 2);
});

test("the first saved measurement must match the provider even if the whole first row is rewritten", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const base = "manual-pilot/373/" + head + "/";
  const original = JSON.parse(f.files.get(base + "observation.json"));
  const path = key => base + "history/" + key + ".json";
  const first = f.files.get(path(original.first));
  f.files.delete(path(original.first));
  for (const change of [
    entry => { entry.proof.hostedEvidence.jobId = "999"; },
    entry => { entry.proof.hostedEvidence.terminalDigest = "0".repeat(64); },
    entry => { entry.proof.scope.renewal.priorExpiresAt = new Date(Date.parse(original.originalExpiry) - 1000).toISOString(); },
  ]) {
    const entry = JSON.parse(first);
    change(entry);
    const digest = c.hash(entry);
    f.files.set(path(digest), c.json(entry));
    f.files.set(base + "current.json", c.json({ version: 1, digest }));
    f.files.set(base + "observation.json", c.json({ ...original, first: digest,
      hosted: entry.proof.hostedEvidence, originalExpiry: entry.proof.scope.renewal.priorExpiresAt }));
    // Even the first recorded pointer agrees with the replaced file.
    f.revisions[0].pointer = f.files.get(base + "current.json");
    assert.equal(await f.read(), null);
    assert.equal((await f.run(true)).ok, false);
    f.files.delete(path(digest));
  }
  assert.equal(f.writes, 1);
});

test("three overlapping policies cannot obscure a missing first receipt or resurrect a superseded pointer", async t => {
  const f = await renewalFixture(t);
  const base = "manual-pilot/373/" + head + "/";
  const pointer = base + "current.json";
  assert.equal((await f.run(true)).ok, true);
  const first = base + "history/" + JSON.parse(f.files.get(pointer)).digest + ".json";
  const saved = f.files.get(first);
  f.rotate(60000);
  assert.equal((await f.run(true)).ok, true);
  const priorPointer = f.files.get(pointer), priorPolicy = f.env.FACTORY_ZERO_COST_POLICY;
  f.rotate(60000);
  assert.equal((await f.run(true)).ok, true);
  assert.ok(await f.read());
  f.files.delete(first);
  assert.equal(await f.read(), null, "the oldest history row must still exist");
  assert.equal((await f.run(true)).ok, false);
  f.files.set(first, saved);
  assert.ok(await f.read());
  const current = f.files.get(pointer);
  f.revisions[1].pointer = current;
  assert.equal(await f.read(), null, "competing history");
  f.revisions[1].pointer = priorPointer;
  assert.ok(await f.read());
  f.files.set(pointer, priorPointer);
  f.env.FACTORY_ZERO_COST_POLICY = priorPolicy;
  assert.equal(await f.read(), null, "still valid but superseded");
  assert.equal((await f.run(true)).ok, false);
  assert.equal(f.writes, 3);
});

test("hosted pickup and workers reject a superseded policy even while both policies are valid", async t => {
  const f = await renewalFixture(t);
  const { authorizedFirstPassStage } = require("../factory/pilot-stage.cjs");
  assert.equal((await f.run(true)).ok, true);
  const path = "manual-pilot/373/" + head + "/current.json";
  const oldPointer = f.files.get(path), oldPolicy = structuredClone(f.services);
  f.rotate(60000);
  assert.equal((await f.run(true)).ok, true);
  const current = f.files.get(path), registrationReads = f.reads;
  for (const phase of ["code", "review"]) {
    for (const checkpoint of ["preview", "armed", "bound"]) {
      const input = pendingStage(f, phase, checkpoint);
      assert.ok(await authorizedFirstPassStage(input));
      f.files.set(path, oldPointer);
      assert.equal(Boolean(await authorizedFirstPassStage({ ...input, services: oldPolicy })), false,
        phase + " " + checkpoint + " must reject a superseded ledger pointer");
      f.files.set(path, current);
    }
  }
  assert.equal(f.reads, registrationReads, "hosted reads do not need private job logs");
});

test("a hosted preflight without complete ledger history cannot reserve the pilot", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const input = pendingStage(f, "code", "preview");
  const { authorizedFirstPassStage } = require("../factory/pilot-stage.cjs");
  assert.ok(await authorizedFirstPassStage(input));
  f.store.api.pages = async () => { throw Error("history unavailable"); };
  assert.equal(Boolean(await authorizedFirstPassStage(input)), false);
  delete f.store.api;
  assert.equal(Boolean(await authorizedFirstPassStage(input)), false);
});

async function rebasedStore(t) {
  const f = await renewalFixture(t);
  const helpers = require("./helpers/lifecycle-fixture.cjs");
  const { store } = await helpers.setup({ now: f.store.now });
  const r = require("../factory/resource-policy.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const { sourceKey, id } = f.lifecycle;
  const before = { ...helpers.lifecycle(sourceKey, f.lifecycle.criteriaHash), ...f.lifecycle };
  before.reviewReserve = { ...c.zero(), runnerMs: before.runnerBudget.profile.reviewReserveMs };
  const grants = before.runnerBudget.grants = {};
  for (let n = 0; n < 7; n++) {
    const key = "pickup:" + c.hash("original-" + n);
    const identity = { requestKey: key, workflowPath: STAGE_WORKFLOW, workflowSha: prior, head: prior };
    const phase = n % 2 ? "completion" : "triage";
    grants[key] = { phase, identity, runnerMs: r.stageRunnerMs(before, phase), drawnReviewMs: 0,
      tokenEvents: {}, ...(n < 5
        ? { status: "settled", run: { ...identity, runId: String(100 + n), runAttempt: 1 },
          terminalModelJobIds: [], tokenCoverage: "not-applicable", actualRunnerMs: 20799, terminalDigest: c.hash(key) }
        : { status: "unsent", run: null, unsentReason: "OWNER_STOP", terminalModelJobIds: null,
          tokenCoverage: null, actualRunnerMs: null, terminalDigest: null }) };
  }
  c.validateLifecycle(before);
  const { state, ref } = await store.read();
  const admission = "ordinary-admit:" + c.hash(sourceKey);
  const admitted = { lifecycle: before, operation: "admit", mutationId: admission };
  const path = "lifecycles/" + id + ".json", admissionPath = "mutations/" + c.hash(admission) + ".json";
  state.stopped = false;
  state.sources[sourceKey] = id;
  state.lifecycleIndex[id] = { path, digest: c.hash(before) };
  state.mutations[admission] = { lifecycleId: id, operation: "admit", path: admissionPath, digest: c.hash(admitted) };
  await store.save(state, { [path]: c.json(before), [admissionPath]: c.json(admitted) }, ref);
  // Query path history on the in-memory Git graph, including intervening claims.
  const history = path => {
    const query = new URL("https://example.invalid" + path).searchParams;
    const entries = [];
    const filesAt = sha => {
      const commit = store.api.objects.get(sha);
      return commit ? store.api.objects.get(commit.tree).tree.filter(file =>
        file.path.startsWith(query.get("path"))).map(file => file.sha).sort() : [];
    };
    for (let sha = query.get("sha"); sha;) {
      const parent = store.api.objects.get(sha).parents?.[0];
      if (c.json(filesAt(sha)) !== c.json(filesAt(parent))) entries.push({ sha });
      sha = parent;
    }
    return entries;
  };
  f.api.readPage = store.api.readPage = async path => ({ value: history(path), link: null });
  f.api.pages = store.api.pages = async path => history(path);
  const renewal = await f.run(true, { store });
  assert.equal(renewal.ok, true, renewal.reason);
  const original = await store.read();
  assert.deepEqual(original.state, state);
  assert.deepEqual((await store.load(id, original)).lifecycle, before);
  const prepared = await pilot.prepareManualPilotRebase({ api: f.api, store, head, env: f.env });
  assert.equal(prepared.ok, true, prepared.reason);
  assert.equal((await store.recordManualPilotRebase(prepared.proof)).ok, true);
  const after = await store.read();
  const { lifecycle } = await store.load(id, after);
  assert.deepEqual(lifecycle, { ...before, head, runnerBudget: { ...before.runnerBudget, claudeUsageCapMicroUsd: 1500000 } });
  assert.equal(Object.keys(lifecycle.runnerBudget.grants).length, 7);
  assert.equal(lifecycle.consumed.runnerMs, 103995);
  assert.deepEqual(after.state.mutations[admission], original.state.mutations[admission]);
  assert.equal(pilot.manualPilotRebased(after.state, lifecycle), true);
  return { f, store, after, lifecycle };
}

test("real store round trip preserves seven legacy entries and bounds the first code grant", async t => {
  const { store, after, lifecycle } = await rebasedStore(t);
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const r = require("../factory/resource-policy.cjs");
  const grantId = "pickup:" + c.hash("proposed code");
  const proposal = r.reserveStage({ lifecycle, phase: "code", grantId,
    identity: { workflowPath: STAGE_WORKFLOW, workflowSha: head, head, requestKey: grantId } });
  assert.equal(proposal.decision.ok, true);
  assert.equal(proposal.grant.claudeUsageMicroUsd, 1200000);
  assert.equal(r.availableClaudeUsage(proposal.lifecycle.runnerBudget, "review"), 300000);
  assert.equal((await store.read()).ref, after.ref, "a proposal must never reserve live time");
});

async function reservedPilot(t) {
  const { f, store, after, lifecycle } = await rebasedStore(t);
  const { STAGE_WORKFLOW, stageTag } = require("../factory/stage-dispatch-contract.cjs");
  const { claimStage, selectNextStage } = require("../factory/lifecycle-engine.cjs");
  const { createStageTransport } = require("../factory/stage-transport.cjs");
  const { env } = require("./helpers/runtime-fixture.cjs").cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  Object.assign(env, config, { FACTORY_METERED_COMPLETION: "reserved" });
  const pickup = require("../factory/stage-pickup.cjs");
  const source = t.mock.method(pickup, "readPickupSource", () => ({ manualPilot: true }));
  t.mock.method(pickup, "stagedPickupCurrent", async () => true);
  t.mock.method(require("../factory/metered-completion.cjs"), "preflightCompletion", async () => ({ ok: true }));
  const selection = selectNextStage({ state: after.state, queue: [lifecycle], now: new Date(store.now()).toISOString() });
  const grantId = "pickup:" + c.hash({ id: lifecycle.id, phase: "code", ref: after.ref });
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: head, head, requestKey: grantId };
  const claim = await claimStage({ store, api: f.api, selection, expectedRef: after.ref, grantId, identity,
    env, services: f.services, pickupProof: {}, now: store.now() });
  assert.equal(claim.ok, true, claim.reason);
  source.mock.restore();
  const claimed = await store.read();
  const reserved = (await store.load(lifecycle.id, claimed)).lifecycle;
  const worker = { workflowId: "51", rulesetId: "52", actorId: "53", repositoryId: "54",
    workflowBlob: "c".repeat(40), jobs: lifecycle.runnerBudget.profile.jobs.code };
  const transport = createStageTransport({ now: store.now, lookupWorker: () => worker });
  const posts = [];
  const tag = stageTag(head);
  const api = {
    async request(method, path, body) {
      const route = path.slice(ROOT.length);
      if (method === "POST" && route === "/actions/workflows/51/dispatches") {
        posts.push(body);
        throw Error("lost acknowledgement");
      }
      if (method !== "GET") throw Error("unexpected write");
      if (route === "") return { private: false, id: 54, full_name: ROOT.slice(7) };
      if (route === "/actions/workflows/51") return { id: 51, state: "active", path: STAGE_WORKFLOW };
      if (route === "/contents/" + STAGE_WORKFLOW + "?ref=" + head)
        return { path: STAGE_WORKFLOW, type: "file", sha: worker.workflowBlob };
      if (route === "/git/ref/tags/" + tag) return { ref: "refs/tags/" + tag, object: { type: "commit", sha: head } };
      if (route === "/rulesets/52") return { id: 52, source: ROOT.slice(7), target: "tag", source_type: "Repository",
        enforcement: "active", bypass_actors: [], conditions: { ref_name: { exclude: [], include: ["refs/tags/" + tag] } },
        rules: [{ type: "update" }, { type: "deletion" }] };
      if (route === "/branches/main" && (await store.read()).state.stageIntent?.dispatch) f.afterMarker?.();
      return f.api.request(method, path);
    },
  };
  const dispatch = () => transport.dispatch({ store, api, grantId, env, services: f.services, pickupProof: {} });
  const renew = () => f.run(true, { store });
  return { f, store, claimed, reserved, posts, grantId, dispatch, renew, env, api, transport };
}

test("a reserved independent review renews only with its original publication, CI and exact companion", async t => {
  const f = await renewalFixture(t);
  assert.equal((await f.run(true)).ok, true);
  const r = require("../factory/resource-policy.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const meter = require("../factory/metered-completion-contract.cjs");
  const ci = require("../factory/native-ci-index.cjs");
  const initial = require("../factory/initial-review-check.cjs");
  const { sourceKey, criteriaHash: hash, id } = f.lifecycle;
  const helper = require("./helpers/lifecycle-fixture.cjs");
  const { state } = f.snapshot;
  let root = r.initializeRunnerBudget({ ...helper.lifecycle(sourceKey, hash), head }, f.lifecycle.runnerBudget.profile);
  function record(mutationId) {
    const path = "mutations/" + c.hash(mutationId) + ".json", operation = "update";
    const receipt = { operation, mutationId, lifecycle: root, intentDigest: c.hash({ id, mutationId }) };
    f.files.set(path, c.json(receipt));
    state.mutations[mutationId] = { operation, path, digest: c.hash(receipt), lifecycleId: id };
  }
  function reserve(phase, identity, runId) {
    const grantId = identity.requestKey;
    const result = r.reserveStage({ lifecycle: root, phase, grantId, identity });
    assert.ok(result.decision.ok, result.decision.reason);
    root = result.lifecycle;
    const grant = root.runnerBudget.grants[grantId];
    if (runId) {
      Object.assign(grant, { status: "settled", run: { ...identity, runAttempt: 1, runId },
        actualRunnerMs: 20000, terminalDigest: c.hash(grantId), tokenEvents: {},
        terminalModelJobIds: phase === "code" ? ["506"] : [], tokenCoverage: phase === "code" ? "none" : "not-applicable" });
      root.reserved.runnerMs -= grant.runnerMs;
      root.consumed.runnerMs += grant.actualRunnerMs;
    }
    c.validateLifecycle(root);
  }
  record(pilot.REBASE_ID);
  const codeId = "pickup:" + c.hash("original code");
  reserve("code", { workflowPath: STAGE_WORKFLOW, workflowSha: head, head, requestKey: codeId }, "505");
  const target = { head: "c".repeat(40), headBranch: "agent/factory-373", event: "pull_request",
    workflowSha: head, workflowBlob: ci.PILOT_RENEWAL_CI_WORKFLOW_BLOB,
    actorId: String(require("../factory/discovery-contract.cjs").FACTORY_APP_ID) };
  const key = ci.routeKey(target);
  root.head = target.head;
  root.phase = "review";
  reserve("ci", { workflowPath: ci.CI_WORKFLOW, workflowSha: head, head: target.head,
    requestKey: ci.runnerGrantId(key, 1) }, "557");
  reserve("review-check", initial.identityFor(target, key));
  state.nativeCI[key] = { target, lifecycleId: id, publication: { grantId: codeId, base: head },
    initialReview: { grantId: initial.grantIdFor(key), workflowBlob: initial.PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB },
    attempts: { 1: { triggeringActorId: target.actorId, runId: "557", pullRequest: 415 } } };
  const grantId = "pickup:" + c.hash("independent review");
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: head, head: target.head, requestKey: grantId };
  reserve("review", identity);
  reserve("completion", meter.receiverIdentity(identity));
  record("stage-claim:" + c.hash(grantId));
  state.stageIntent = { lifecycleId: id, grantId, phase: "review" };
  state.meteredCompletion = { lifecycleId: id, stageGrantId: grantId, grantId: meter.companionId(grantId), dispatch: null };
  state.lifecycleIndex = { [id]: { digest: c.hash(root) } };
  Object.assign(f.lifecycle, root);
  const original = structuredClone(root);
  f.rotate(86500000);
  const renewed = await f.run(true);
  assert.equal(renewed.ok, true, renewed.reason);
  assert.equal(root.runnerBudget.grants[grantId].claudeUsageMicroUsd, 300000);
  assert.deepEqual(f.lifecycle, original);
  f.rotate(60000);
  const { checkOwnerMode } = require("../factory/owner-pr-maintenance.cjs");
  assert.equal(await checkOwnerMode(f.api, f.snapshot), false, "owner PR work still requires an idle ledger");
  state.activeTickets.other = {};
  assert.equal((await f.run()).ok, false);
  delete state.activeTickets.other;
  f.changeConfig({ FACTORY_AUTOMATION_ENABLED: "true" });
  assert.equal((await f.run()).ok, false);
  f.changeConfig({ FACTORY_AUTOMATION_ENABLED: "false" });
  const get = f.api.request;
  f.api.request = async (method, path) => {
    const data = await get(method, path);
    return path.endsWith("/required_status_checks") ? { ...data, checks: data.checks.slice(1) } : data;
  };
  assert.equal((await f.run()).ok, false);
  f.api.request = get;
  const claimKey = "stage-claim:" + c.hash(grantId);
  const claim = state.mutations[claimKey];
  delete state.mutations[claimKey];
  assert.equal((await f.run()).ok, false);
  state.mutations[claimKey] = claim;
  assert.equal((await f.run()).ok, true);
  state.nativeCI[key].publication.base = prior;
  assert.equal((await f.run()).ok, false);
  state.nativeCI[key].publication.base = head;
  state.meteredCompletion.dispatch = {};
  assert.equal((await f.run()).ok, false);
  state.meteredCompletion.dispatch = null;
  record("stage-dispatch:" + c.hash(grantId));
  assert.equal((await f.run()).ok, false, "an unexplained dispatch receipt blocks renewal");
  const parkKey = "stage-unsent:park:" + c.hash(grantId) + ":0";
  record(parkKey);
  state.mutations[parkKey].lifecycleId = "lc-" + c.hash("other");
  assert.equal((await f.run()).ok, false, "a different lifecycle cannot account for this dispatch");
});

test("the safe start deadline after a claim allows one renewed dispatch of the same reserved pair", async t => {
  const { f, store, claimed, reserved, posts, grantId, dispatch, renew } = await reservedPilot(t);
  f.advance(86400000 - 3602997);
  assert.equal((await dispatch()).ok, false);
  assert.equal(posts.length, 0);
  assert.equal((await store.read()).ref, claimed.ref);
  assert.equal((await renew()).ok, false, "still too late on the original authorization");
  f.rotate(60000);
  const renewed = await renew();
  assert.equal(renewed.ok, true, renewed.reason);
  const fresh = await store.read();
  assert.deepEqual(fresh.state, claimed.state, "renewal cannot release or reallocate either grant");
  assert.deepEqual((await store.load(reserved.id, fresh)).lifecycle, reserved);
  assert.equal((await dispatch()).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].inputs.grant_id, grantId);
  f.rotate(60000);
  assert.equal((await renew()).ok, false, "an ambiguous POST cannot be renewed");
  await dispatch();
  assert.equal(posts.length, 1, "an ambiguous POST cannot be repeated");
});

test("a lost acknowledgement for the ledger marker is recoverable before the first workflow POST", async t => {
  const { store, claimed, reserved, posts, dispatch } = await reservedPilot(t);
  const request = store.api.request.bind(store.api);
  let lost = false;
  t.mock.method(store.api, "request", async (method, path, body) => {
    const response = await request(method, path, body);
    if (!lost && method === "PATCH" && path === ROOT + "/git/refs/heads/factory/state") {
      lost = true;
      throw Error("ledger update succeeded but the response was lost");
    }
    return response;
  });
  assert.equal((await dispatch()).ok, false);
  assert.equal(lost, true);
  assert.equal(posts.length, 0);
  const parked = await store.read();
  assert.deepEqual(parked.state.stageIntent, claimed.state.stageIntent);
  assert.deepEqual((await store.load(reserved.id, parked)).lifecycle, reserved);
  await dispatch();
  assert.equal(posts.length, 1);
});

test("the pending pilot survives an incomplete issue read by the funded pickup", async t => {
  const { f, store, env, api, transport, claimed, reserved, posts, renew } = await reservedPilot(t);
  const { pickupStage } = require("../factory/stage-pickup.cjs");
  const { pickupWindowStart } = require("../factory/wake-contract.cjs");
  const path = ".github/workflows/factory-funded-supervision.yml";
  Object.assign(env, { FACTORY_SUPERVISION_MODE: "reserved", GITHUB_RUN_ID: "805", GITHUB_RUN_ATTEMPT: "1",
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_SHA: head,
    GITHUB_WORKFLOW_REF: env.GITHUB_REPOSITORY + "/" + path + "@refs/heads/main", GITHUB_WORKFLOW_SHA: head });
  const repo = { id: 54, full_name: env.GITHUB_REPOSITORY, private: false };
  const request = api.request.bind(api);
  let issueRead = false, missing;
  api.request = async (method, url, body) => {
    if (method === "GET" && url === ROOT + "/actions/runs/" + env.GITHUB_RUN_ID) return {
      id: Number(env.GITHUB_RUN_ID), event: env.GITHUB_EVENT_NAME, run_attempt: 1, status: "in_progress", path, head_branch: "main",
      head_sha: head, repository: repo, head_repository: repo, created_at: new Date(store.now()).toISOString(),
    };
    const data = await request(method, url, body);
    if (method === "GET" && url === ROOT + "/issues/373") {
      issueRead = true;
      return { ...data, ...missing };
    }
    return data;
  };
  t.mock.method(require("../factory/supervision-funding.cjs"), "createSupervisionFunding",
    () => ({ admit: async () => ({ ok: true }) }));
  t.mock.method(require("../factory/ordinary-handoff.cjs"), "readPickupScopeWitness", async () => true);
  for (missing of [
    { labels: [{ name: "factory-ready" }, {}] }, { labels: undefined }, { title: undefined },
    { user: { login: "haideearus", type: "User" } }, { created_at: undefined },
  ]) {
    issueRead = false;
    env.GITHUB_RUN_ID = String(Number(env.GITHUB_RUN_ID) + 1);
    const inputs = { timer_tick: String(pickupWindowStart(store.now())), supervision_nonce: c.hash(env.GITHUB_RUN_ID), supervision_sha: head };
    const result = await pickupStage({ store, api, env, services: f.services, now: store.now, inputs, transport });
    assert.ok(issueRead, result.reason);
    assert.equal(posts.length, 0);
    const pending = await store.read();
    assert.deepEqual(pending.state.stageIntent, claimed.state.stageIntent, Object.keys(missing)[0]);
    assert.deepEqual(pending.state.meteredCompletion, claimed.state.meteredCompletion);
    assert.deepEqual((await store.load(reserved.id, pending)).lifecycle, reserved);
    f.advance(600000);
  }
  f.rotate(86500000);
  assert.equal((await renew()).ok, true);
});

for (const kind of ["502", "timeout", "repeated timeout"]) {
  test("a transient ledger failure while parking has one retry against the same marker: " + kind, async t => {
    const { f, store, claimed, posts, dispatch } = await reservedPilot(t);
    const request = store.api.request.bind(store.api);
    let writes = 0;
    t.mock.method(store.api, "request", async (method, path, body) => {
      if (method === "PATCH" && path === ROOT + "/git/refs/heads/factory/state") {
        writes++;
        if (writes === 2 || (kind === "repeated timeout" && writes === 3))
          throw kind === "502" ? Object.assign(Error("temporary state write failure"), { status: 502 }) :
            new DOMException("timeout", "TimeoutError");
      }
      return request(method, path, body);
    });
    f.afterMarker = () => { throw Error("temporary GitHub read failure"); };
    await dispatch();
    assert.equal(posts.length, 0);
    assert.equal(writes, 3, "one marker and a single retry of the deferral");
    const current = (await store.read()).state.stageIntent;
    if (kind === "repeated timeout") {
      assert.ok(current.dispatch);
      assert.equal((await dispatch()).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
      assert.equal(posts.length, 0);
      assert.equal(writes, 3);
    } else assert.deepEqual(current, claimed.state.stageIntent);
  });
}

test("the sender can park its own pre-POST interruption without spending the code attempt", async t => {
  const { f, store, claimed, reserved, posts, dispatch, renew } = await reservedPilot(t);
  f.afterMarker = () => { throw Error("temporary GitHub read failure"); };
  assert.equal((await dispatch()).ok, false);
  assert.equal(posts.length, 0);
  const parked = await store.read();
  assert.deepEqual(parked.state.stageIntent, claimed.state.stageIntent);
  assert.deepEqual(parked.state.meteredCompletion, claimed.state.meteredCompletion);
  assert.deepEqual((await store.load(reserved.id, parked)).lifecycle, reserved);
  f.afterMarker = () => f.advance(86400000 - 3602997);
  assert.equal((await dispatch()).ok, false);
  assert.equal(posts.length, 0);
  assert.deepEqual((await store.read()).state.stageIntent, claimed.state.stageIntent);
  f.rotate(60000);
  assert.equal((await renew()).ok, true);
  delete f.afterMarker;
  await dispatch();
  assert.equal(posts.length, 1);
});
