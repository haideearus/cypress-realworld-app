const { test } = require("node:test");
const assert = require("node:assert/strict");
const profiles = require("../factory/qualification-exercise.cjs");
const e = require("../factory/qualification-evidence.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const owner = require("../factory/owner-pr-evidence.cjs");
const ix = require("../factory/native-ci-index.cjs");
const pilot = require("../factory/pilot-runtime-scope.cjs");
const a = require("../factory/runtime-authority.cjs");
const controls = {
  FACTORY_ORDINARY_PILOT_ISSUE: "457", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "true", FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_MAX_CONCURRENT_TICKETS: "1",
  FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
};
const now = Date.parse("2026-12-29T07:00:00Z");
const base = "a".repeat(40);
function measurement() {
  const receipt = {
    head: base, base: "7e671cd403d6561b32b310fe530fbfbc4feba350", qualification: true, pull: 456, runAttempt: 1,
    environmentId: owner.specs.verify.id, protectionRuleId: owner.specs.verify.ruleId,
    runId: "100024", jobId: 30001, terminalDigest: c.hash("ci"), workflowBlob: ix.HANDOFF_CI_455_BLOB,
    completedAt: "2026-12-29T06:35:00Z", costPolicyDigest: c.hash("first-cost"),
    costPolicyExpiresAt: "2026-12-29T08:00:00.000Z", planDigest: c.hash("plan"),
  };
  return {
    receipt, now, report: {
      source: { commit: base, controllerDigest: a.controllerVersion(), sdkLockDigest: a.sdkLockDigest() },
      run: { id: receipt.runId, attempt: 1 }, sdk: { normalCloseMs: 21, abortProcessExitMs: 23 }, modelCalls: 0,
    },
    cost: { costPolicyDigest: c.hash("new-cost"), costPolicyExpiresAt: "2026-12-29T10:40:00.000Z" },
    verifiedAt: "2026-12-29T06:40:00.000Z",
  };
}

const digest = "9207e18a258034bbe706fa8f41cc7c0ed0c21617eb72692fa9ea4c2a133ab68e";
const id = "lc-" + c.hash("issue:457");

test("only #457 can submit the fresh regression and resume in the protected window", () => {
  const q = profiles.forEnv(controls);
  assert.equal(q.issue, 457);
  assert.equal(q.label, false);
  assert.equal(q.exactFunds, true);
  assert.equal(q.singleCheckpoint, true);
  assert.equal(profiles.renewal.label, true);
  assert.equal(profiles.renewal.exactFunds, false);
  assert.equal(profiles.singleCheckpoint, false);
  assert.equal(q.criteriaHash, digest);
  assert.equal(q.lifecycleId, id);
  assert.equal(profiles.forIssue(457), q);
  assert.equal(profiles.forId(id), q);
  assert.equal(profiles.reservedIssue(457), true);
  assert.equal(profiles.reservedId(id), true);
  assert.equal(profiles.reservedIssue(458), false);
  assert.equal(profiles.forIssue(443), profiles.renewal);
  assert.equal(profiles.forIssue(418), profiles);
  assert.equal(q.controls(controls), true);
  for (const [k, value] of Object.entries(controls)) {
    assert.equal(q.controls({ ...controls, [k]: value === "false" ? "true" : "false" }), false, k);
  }
  assert.equal(q.mergeMode({ ...controls, FACTORY_AUTOMERGE_ENABLED: "true" }), true);
  assert.equal(q.codingLimit, 1200000);
  assert.equal(q.firstAllocation({ exercise: q.exercise }), 900000);
  assert.equal(q.testFile, "src/utils/__tests__/exactBalance.test.ts");
  assert.equal(q.sourceFile, "src/utils/transactionUtils.ts");
  const initial = q.role(false, q.codingLimit);
  assert.deepEqual(initial, { tools: [], testSubmission: true, editablePaths: [q.testFile] });
  const roles = require("../factory/role-policy.cjs");
  roles.validateToolPolicy("code", initial);
  assert.throws(() => roles.validateToolPolicy("review", initial));
  assert.throws(() => roles.validateToolPolicy("code", { ...initial, editablePaths: [q.sourceFile] }));
  assert.deepEqual(q.role(true, q.codingLimit).editablePaths, [q.sourceFile, ".factory-output/evidence.md"]);
  const prompt = q.openingPrompt("/tmp/test", q.codingLimit);
  for (const part of ["submit_regression", "hasSufficientFunds", "2500", "2499", "2501"])
    assert.ok(prompt.includes(part), part);
  assert.equal(q.validTest([{ path: profiles.renewal.testFile, content: "x", mode: "100644" }]), false);
});

test("the measured permit binds both roles to the one real issue and setup PR", () => {
  const q = profiles.forIssue(457);
  const input = measurement();
  const record = e.balance.permitRecord(input);
  const { proof } = record;
  assert.equal(record.digest, c.hash(proof));
  assert.equal(proof.version, 3);
  assert.equal(proof.scope.exercise, "balance-checkpoint");
  assert.equal(q.selected(proof.scope), true);
  assert.equal(profiles.renewal.selected(proof.scope), false);
  assert.equal(e.permitRecord(input), null);
  assert.equal(e.renewal.permitRecord(input), null);
  for (const role of ["code", "review"]) {
    const ticket = { issue: 457, criteriaHash: digest, policyId: profiles.policyId, now };
    assert.equal(pilot.exactPilot(proof, role, ticket), true);
    for (const change of [{ issue: 443 }, { issue: 451 }, { issue: 458 },
      { now: Date.parse(proof.scope.expiresAt) }, { criteriaHash: c.hash("changed") }, { policyId: c.hash("p") }])
      assert.equal(pilot.exactPilot(proof, role, { ...ticket, ...change }), false);
    const wrong = structuredClone(proof);
    wrong.hostedEvidence.workflowBlob = ix.RENEW_CI_WORKFLOW_BLOB;
    assert.equal(pilot.exactPilot(wrong, role, ticket), false);
  }
  for (const edit of [
    x => x.receipt.base = owner.RENEW_BASE, x => x.receipt.runAttempt++,
    x => x.receipt.workflowBlob = ix.RENEW_CI_WORKFLOW_BLOB, x => x.report.modelCalls++,
    x => x.report.source.controllerDigest = c.hash("old"), x => x.report.source.sdkLockDigest = c.hash("old"),
    x => x.recovery = true, x => x.receipt.pull = 455, x => x.receipt.pull = 457,
  ]) {
    const changed = structuredClone(input);
    edit(changed);
    assert.equal(e.balance.permitRecord(changed), null);
  }
});

test("the bootstrap recognizes one protected successor and two scoped registry updates", () => {
  const base = "7e671cd403d6561b32b310fe530fbfbc4feba350";
  const target = { base, head: "c".repeat(40), pull: 456, branch: "codex/455-verify-run-deployments" };
  assert.equal(owner.bootstrapKeyFor(target), "continuous-setup-retry-455");
  for (const change of [{ pull: 455 }, { pull: 457 }, { branch: "other" }, { base: owner.RENEW_BASE }])
    assert.equal(owner.bootstrapKeyFor({ ...target, ...change }), null);
  for (const [branch, key, floor] of [
    ["codex/455-bind-balance-exercise", "balance-permit-455", 457],
    ["codex/455-install-regular-evidence", "continuous-install-455", 458],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...target, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...target, branch, pull: floor + 1 }), key);
    assert.equal(owner.policyBoundBootstrapKey(key), true);
  }
});

// Reproduce the actual first reservation without a token, a network call or a mutable registry.
const previousHead = "a879f541778939d8899536e6e6be0c0dad64e02f";
const previousPlan = {
  version: 1, issuedAt: "2026-12-29T02:55:49.989Z", expiresAt: "2026-12-29T06:04:27.103Z",
  target: {
    head: previousHead, branch: "codex/455-verify-run-deployments", pull: 456,
    base: "7e671cd403d6561b32b310fe530fbfbc4feba350", merge: "4b77f1bf44ce9396e35440584bda9413d47c56ed",
    tree: "f75565a608ad1de943a0b9ad8ba9ee4923576c53", reviewId: 162209789584, reviewerId: 6022589,
    reviewSource: "codex-check", reviewDigest: "68bce1491757d2d1e8865ed84a6645c2cba83007a8a11942d1325d776ade0fb7",
    workflowBlobs: { review: "9c395d88196d9985c170e46ac6bbdbb60882ad14", verify: "87c6430fb989d672c96a5e65c2de507f23d9b1b6" },
  },
  jobs: {
    verify: { kind: "verify", head: previousHead, status: "waiting", conclusion: null,
      runId: "52436138720", jobId: 162207586497, checkSuiteId: 141794261962 },
    review: { kind: "review", head: previousHead, status: "waiting", conclusion: null,
      runId: "52436821679", jobId: 162209866974, checkSuiteId: 141796140902, action: "ready_for_review" },
  },
};
const previousReceipt = {
  version: 1, actualRunnerMs: 72999, overrun: false, planDigest: c.hash(previousPlan),
  checks: {
    verify: { ...previousPlan.jobs.verify, status: "completed", conclusion: "failure", runnerMs: 72999 },
    review: { ...previousPlan.jobs.review, status: "completed", conclusion: "cancelled", runnerMs: 0 },
  },
};

test("the stale #456 pair is immutable and only its exact failed settlement permits a replacement", async () => {
  const b = require("../factory/owner-pr-bootstrap-state.cjs");
  const original = owner.bootstrapKeyFor(previousPlan.target);
  assert.equal(original, "continuous-setup-455");
  assert.notEqual(original, owner.CONTINUOUS_LANE);
  assert.equal(owner.validBootstrapTarget(previousPlan.target), true);
  const rejected = await b.reserveBootstrap({
    key: original, store: {}, pull: 456, expectedHead: previousHead, reviewSource: "codex-check",
    reviewId: previousPlan.target.reviewId, now: Date.now, authorizeRegistryCost: () => null,
    verifyRunId: previousPlan.jobs.verify.runId, reviewRunId: previousPlan.jobs.review.runId,
  });
  assert.equal(rejected.reason, "HOLD_OWNER_PR_BOOTSTRAP_INPUT");
  assert.equal(c.hash(previousPlan), "77850d395b0711736b7a808b0da9d49a4d3207f26a41736f2372f8511c59dcca");
  assert.equal(c.hash(previousReceipt), "a27393fbe9daeeaeab17bea1be9e2853f830837c118effccfbaac9c6b1fa9afb");
  const snapshot = { ref: "d".repeat(40) };
  const make = (plan, receipt) => ({ async readJson(path, ref) {
    assert.equal(ref, snapshot.ref);
    if (path === "owner-pr-bootstrap/continuous-setup-455/reservation.json") return plan;
    if (path === "owner-pr-bootstrap/continuous-setup-455/settled.json") return receipt;
    throw Object.assign(Error("absent"), { status: 404 });
  } });
  const store = make(previousPlan, previousReceipt);
  assert.equal(await b.readBootstrapPlan(store, snapshot, original), null);
  assert.deepEqual(await b.readBootstrap(store, snapshot, owner.CONTINUOUS_LANE), {});
  assert.equal(await b.settledFirstHandoff(store, snapshot), true);
  for (const edit of [
    x => { delete x.receipt; },
    x => { x.receipt.checks.verify.conclusion = "success"; },
    x => { x.receipt.actualRunnerMs++; x.receipt.checks.verify.runnerMs++; },
    x => { x.receipt.checks.review.conclusion = "failure"; },
    x => { x.plan.target.reviewId++; x.receipt.planDigest = c.hash(x.plan); },
  ]) {
    const row = structuredClone({ plan: previousPlan, receipt: previousReceipt });
    edit(row);
    assert.equal(await b.settledFirstHandoff(make(row.plan, row.receipt), snapshot), false);
  }
  assert.equal(await b.settledFirstHandoff(make(undefined, undefined), snapshot), false);
});

test("reject either job queued before pickup paused, even if the settings are now correct", async () => {
  const { checkOwnerMode } = require("../factory/owner-pr-maintenance.cjs");
  const { ROOT } = require("../factory/github.cjs");
  const snapshot = { state: { version: 3, stopped: false, activeTickets: {} } };
  const queue = { head: "e".repeat(40), verifyRunId: "52436138720", reviewRunId: "52436821679" };
  const early = "2026-12-29T02:50:05Z", paused = "2026-12-29T02:55:00Z", fresh = "2026-12-29T02:55:16Z";
  const switches = { ...controls, FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_AUTOMATION_ENABLED: "false" };
  const check = (v, r, change = {}) => checkOwnerMode({ async request(method, uri) {
    assert.equal(method, "GET");
    const id = uri.split("/").pop();
    if (uri.includes("/actions/runs/"))
      return { id: Number(id), head_sha: queue.head, run_attempt: 1, event: "pull_request",
        created_at: id === queue.verifyRunId ? v : r };
    if (uri.includes("/actions/variables/"))
      return { name: id, value: switches[id], updated_at: paused, ...change[id] };
    if (uri.endsWith("/required_status_checks"))
      return { strict: true, checks: ["verify", "Factory review gate"].map(context => ({ context, app_id: 15368 })) };
    if (uri.endsWith("/actions/cache/usage"))
      return { full_name: ROOT.slice(7), active_caches_count: 0, active_caches_size_in_bytes: 0 };
    assert.fail(uri);
  } }, snapshot, queue);
  assert.equal(await check(fresh, fresh), true);
  for (const date of [early, paused, undefined, "invalid"]) {
    assert.equal(await check(date, fresh), false);
    assert.equal(await check(fresh, date), false);
  }
  assert.equal(await check(fresh, fresh, { FACTORY_AUTOMERGE_ENABLED: { updated_at: fresh } }), false);
  assert.equal(await check(fresh, fresh, { FACTORY_ORDINARY_PICKUP_ENABLED: { updated_at: undefined } }), false);
  assert.equal(await check(fresh, fresh, { FACTORY_AUTOMATION_ENABLED: { value: "true" } }), false);
});
