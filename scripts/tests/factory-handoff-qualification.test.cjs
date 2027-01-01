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
const base = "3f912500a776b49cd771f10b17111f958c96a357";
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

test("the calendar checkpoint has its own identity and cannot spend any earlier allowance", () => {
  const q = profiles.forEnv({ ...controls, FACTORY_ORDINARY_PILOT_ISSUE: "464" });
  assert.equal(q, profiles.calendar);
  assert.equal(q.issue, 464);
  assert.equal(q.testFile, "src/utils/__tests__/transactionCalendarYear.test.ts");
  assert.equal(profiles.forId("lc-" + c.hash("issue:464")), q);
  assert.equal(profiles.forIssue(464), q);
  assert.equal(q.criteriaHash, "60594fb8f400e940a352c3767b4583c2e4f474734687ce33ee301c846cda7c5e");
  assert.equal(q.singleCheckpoint, true);
  assert.equal(q.codingLimit, 1200000);
  assert.equal(q.firstAllocation({exercise:q.exercise}), 900000);
  assert.equal(q.controls(controls), false);
  assert.equal(q.selected({ ...q, exercise: profiles.balance.exercise }), false);
  assert.equal(q.validTest([{ path: profiles.balance.testFile, content: "x", mode: "100644" }]), false);
  const roles = require("../factory/role-policy.cjs");
  roles.validateToolPolicy("code", q.role(false, q.codingLimit));
  assert.throws(() => roles.validateToolPolicy("review", q.role(false, q.codingLimit)));
  for (const name of ["submit_regression", "2026-12-29", "2023-12-31", "2024-02-29"])
    assert.ok(q.openingPrompt("/tmp/test", q.codingLimit).includes(name));
});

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

test("the recovered setup accepts only the new protected base and its two registry branches", () => {
  const subject = { branch: "codex/459-synchronize-feed-pagination", base: "78ae1082eeb2d01abb3a6928b9ccc485c33f48f9",
    pull: 460, head: "c".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(subject), "pagination-setup-459");
  assert.ok(owner.policyBoundBootstrapKey(owner.bootstrapKeyFor(subject)));
  for (const change of [{ base }, { pull: 459 }, { pull: 461 }, { branch: "other" }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...change }), null);
  for (const [branch, key, floor] of [
    ["codex/459-bind-balance-measurement", "pagination-permit-459", 460],
    ["codex/459-install-verified-roles", "pagination-install-459", 461],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor + 1 }), key);
    assert.equal(owner.policyBoundBootstrapKey(key), true);
  }
});

test("the failed push cannot authorize a worker and a new measurement cannot use the old workflow", () => {
  const original = measurement();
  const current = measurement();
  current.report.source.commit = "d".repeat(40);
  Object.assign(current.receipt, { head: current.report.source.commit, base: owner.PAGINATION_BASE,
    pull: 460, workflowBlob: ix.PAGINATION_CI_BLOB });
  assert.equal(e.pagination.permitRecord(original), null);
  assert.equal(e.balance.permitRecord(current), null);
  const proof = e.pagination.permitRecord(current).proof;
  assert.equal(proof.scope.issue, 457);
  assert.equal(proof.scope.criteriaHash, digest);
  for (const role of ["code", "review"]) {
    const ticket = { issue: 457, criteriaHash: digest, policyId: profiles.policyId, now };
    assert.equal(pilot.exactPilot(proof, role, ticket), true);
    for (const changed of [{ checkout: base }, { workflowBlob: ix.HANDOFF_CI_455_BLOB }])
      assert.equal(pilot.exactPilot({ ...proof, hostedEvidence: { ...proof.hostedEvidence, ...changed } }, role, ticket), false);
  }
  for (const change of [{ base: owner.CONTINUOUS_BASE }, { qualification: false }, { pull: 461 },
    { pull: 458, runId: "52448660691" }, { runAttempt: 2 }, { workflowBlob: ix.HANDOFF_CI_455_BLOB }])
    assert.equal(e.pagination.permitRecord({ ...current, receipt: { ...current.receipt, ...change } }), null);
});

test("the terminal review setup accepts only the new protected base and its two registry branches", () => {
  const subject = { branch: "codex/463-terminal-review", base: "21b5aa7df5eb9a646411cb0198b87d29044e30d4",
    pull: 465, head: "c".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(subject), "terminal-setup-463");
  assert.ok(owner.policyBoundBootstrapKey(owner.bootstrapKeyFor(subject)));
  for (const change of [{ base }, { pull: 463 }, { pull: 466 }, { branch: "other" }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...change }), null);
  for (const [branch, key, floor] of [
    ["codex/463-bind-calendar-measurement", "terminal-permit-463", 466],
    ["codex/463-install-verified-roles", "terminal-install-463", 467],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor + 1 }), key);
    assert.equal(owner.policyBoundBootstrapKey(key), true);
  }
});

test("the missing measurement recovery keeps the old setup and requires the exact new subject", () => {
  const subject = { branch: "codex/463-measure-verified-review", base: "6991b41cc41c4cf34d541d861d5672a47f416e41", pull: 466, head: "c".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(subject), "terminal-measurement-463");
  assert.ok(owner.policyBoundBootstrapKey(owner.bootstrapKeyFor(subject)));
  for (const change of [{ base }, { pull: 465 }, { pull: 467 }, { branch: "other" }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...change }), null);
});

test("the new review permit cannot come from the old exercise, base or measurement", () => {
  const original = measurement();
  const current = measurement();
  current.report.source.commit = "d".repeat(40);
  Object.assign(current.receipt, { head: current.report.source.commit, base: owner.MEASUREMENT_BASE,
    pull: 466, workflowBlob: ix.MEASURED_CI_BLOB });
  assert.equal(e.terminal.permitRecord(original), null);
  assert.equal(e.pagination.permitRecord(current), null);
  const proof = e.terminal.permitRecord(current).proof;
  assert.equal(proof.scope.issue, 464);
  assert.equal(proof.scope.criteriaHash, profiles.calendar.criteriaHash);
  for (const role of ["code", "review"]) {
    const ticket = { issue: 464, criteriaHash: profiles.calendar.criteriaHash, policyId: profiles.policyId, now };
    assert.equal(pilot.exactPilot(proof, role, ticket), true);
    for (const changed of [{ checkout: base }, { workflowBlob: ix.PAGINATION_CI_BLOB }])
      assert.equal(pilot.exactPilot({ ...proof, hostedEvidence: { ...proof.hostedEvidence, ...changed } }, role, ticket), false);
  }
  for (const change of [{ base: owner.CONTINUOUS_BASE }, { qualification: false }, { pull: 465 },
    { pull: 465, base: owner.TERMINAL_BASE, workflowBlob: ix.TERMINAL_CI_BLOB },
    { workflowBlob: ix.TERMINAL_CI_BLOB }, { pull: 467 },
    { pull: 458, runId: "52448660691" }, { runAttempt: 2 }, { workflowBlob: ix.PAGINATION_CI_BLOB }])
    assert.equal(e.terminal.permitRecord({ ...current, receipt: { ...current.receipt, ...change } }), null);
});

test("weekly setup needs the exact settled base, exact new pull and an unused isolated regression", () => {
  const subject = { branch: "codex/482-sustain-weekly-pickup", base: "b398c4b41a70b4f986a9a7877c4f701b3abf4f90", pull: 484, head: "b".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(subject), "weekly-setup-482");
  for (const patch of [{ pull: 483 }, { pull: 485 }, { base }, { branch: "other" }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...patch }), null);
  for (const [branch, key, floor] of [
    ["codex/482-bind-pickup-measurement", "weekly-permit-482", 484],
    ["codex/482-install-pickup-roles", "weekly-install-482", 485],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor + 1 }), key);
  }
  const q = profiles.forEnv({ ...controls, FACTORY_ORDINARY_PILOT_ISSUE: "483" });
  assert.equal(q.issue, 483);
  assert.equal(profiles.forId(q.lifecycleId), q);
  assert.equal(profiles.forIssue(483), q);
  assert.ok(profiles.reservedIssue(483));
  assert.equal(q.sourceFile, "backend/database.ts");
  assert.equal(q.exercise, "amount-bounds-checkpoint");
  assert.equal(q.criteriaHash, "f62e24480c7576729ebee2712d7f58d7a6c024687a3ccf21087e4d460b599e7e");
  assert.equal(q.selected({ ...q, exercise: profiles.calendar.exercise }), false);
  assert.equal(q.validTest([{ path: profiles.calendar.testFile, mode: "100644", content: "other" }]), false);
  assert.equal(e.weekly.permitRecord(measurement()), null);
});

test("display regression tool policy permits only the new single test before resuming", () => {
  const { validateToolPolicy } = require("../factory/role-policy.cjs");
  const q = profiles.forIssue(503);
  assert.equal(q.issue, 503);
  const initial = q.role(false, q.codingLimit);
  const resumed = q.role(true, q.codingLimit);
  assert.equal(validateToolPolicy("code", initial), initial);
  assert.equal(validateToolPolicy("code", resumed), resumed);
  assert.throws(() => validateToolPolicy("review", initial));
  assert.throws(() => validateToolPolicy("code", { ...initial, tools: ["Write"] }));
  for (const editablePaths of [[q.sourceFile], [q.testFile, q.sourceFile], ["src/utils/__tests__/other.test.ts"]])
    assert.throws(() => validateToolPolicy("code", { ...initial, editablePaths }), /HOLD_TOOL_POLICY/);
});

test("display names require #501 on the tested accounting release and a distinct unused admission", () => {
  const subject = { branch: "codex/383-keep-complete-usage", base: "f0004e027f981656fad768b9cbf362c38db4e58c", pull: 501, head: "a".repeat(40) };
  assert.equal(owner.bootstrapKeyFor(subject), "receipt-setup-383");
  for (const edit of [{ base: "d".repeat(40) }, { pull: 502 }, { head: "bad" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...edit }), null);
  for (const [branch, key, floor] of [
    ["codex/383-bind-name-measurement", "receipt-permit-383", 504],
    ["codex/383-install-qualified-roles", "receipt-install-383", 505],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor + 1 }), key);
  }
  const q = profiles.forEnv({ ...controls, FACTORY_ORDINARY_PILOT_ISSUE: "503" });
  assert.equal(q.issue, 503);
  assert.equal(q, profiles.display);
  assert.equal(profiles.forIssue(503), q);
  assert.equal(profiles.forId(q.lifecycleId), q);
  assert.ok(profiles.reservedIssue(503));
  assert.equal(profiles.reservedIssue(502), false);
  assert.ok(q.singleCheckpoint && q.needsMeasurement);
  assert.equal(q.criteriaHash, "ae8c72aa9d22d805613271c3890d1aadd11f3782f77e0b01a04aeea2cf000b04");
  assert.equal(q.sourceFile, "src/utils/transactionUtils.ts");
  assert.equal(q.testFile, "src/utils/__tests__/displayNameSpacing.test.ts");
  assert.equal(q.selected({ ...q, exercise: profiles.bounds.exercise }), false);
  assert.equal(q.validTest([{ path: profiles.bounds.testFile, mode: "100644", content: "x" }]), false);
  assert.equal(q.validAllowance(profiles.bounds.publicationAllowance), false);
  assert.deepEqual(q.role(false, q.codingLimit).editablePaths, [q.testFile]);
  assert.deepEqual(q.role(true, q.codingLimit).editablePaths, [q.sourceFile, ".factory-output/evidence.md"]);
  assert.match(q.openingPrompt("/", q.codingLimit), /formatFullName/);
  assert.equal(e.display.permitRecord(measurement()), null);
  assert.deepEqual(e.display.setupMeasurement, { base: subject.base, pull: 501, workflowBlob: ix.RECEIPT_CI_BLOB });
});

test("the #511 setup only measures, and a future receiver exercise needs its own protected issue and permit", () => {
  const subject = { branch: owner.CORRECTION_BRANCH, pull: 511, base: owner.CORRECTION_BASE, head: "a".repeat(40) };
  for (const [branch, key, floor] of [
    ["codex/510-bind-receiver-measurement", "ordinary-recovery-permit-510", 512],
    ["codex/510-install-recovery-roles", "ordinary-recovery-install-510", 513],
  ]) {
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor }), null);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch, pull: floor + 1 }), key);
    assert.equal(owner.bootstrapKeyFor({ ...subject, branch: branch + "-copy", pull: floor + 1 }), null);
    assert.ok(owner.policyBoundBootstrapKey(key));
  }
  for (const bad of [0, 451, 470, 503, 510, 511, "512", NaN, 514.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(profiles.receiverFor(bad), null);
  const unused = profiles.receiver?.issue === 6412 ? 6413 : 6412;
  const q = profiles.receiverFor(unused);
  assert.ok(q.receiverIdentity && q.singleCheckpoint && q.needsMeasurement);
  assert.equal(q.lifecycleId, "lc-" + c.hash("issue:" + unused));
  assert.equal(q.criteriaHash, "4abd13b2c9d2cf80f0cc0a9f19f6f9a5c810ae4e4c6a5ca23523956335e2ccc4");
  assert.equal(require("../factory/controller.cjs").criteriaHash(profiles.receiverTicket), q.criteriaHash);
  assert.match(q.openingPrompt("/", q.codingLimit), /receiverIsCurrentUser/);
  assert.deepEqual(q.role(false, q.codingLimit).editablePaths, ["src/utils/__tests__/receiverIdentity.test.ts"]);
  assert.deepEqual(q.role(true, q.codingLimit).editablePaths, ["src/utils/transactionUtils.ts", ".factory-output/evidence.md"]);
  assert.equal(q.selected({ ...q, exercise: profiles.display.exercise }), false);
  assert.equal(q.selected({ ...q, issue: 503 }), false);
  assert.equal(profiles.reservedIssue(unused), false);
  assert.notEqual(profiles.forEnv({ ...controls, FACTORY_ORDINARY_PILOT_ISSUE: String(unused) }).issue, unused);
  assert.equal(e.correction.forIssue(unused).permitRecord(measurement()), null);
  assert.equal(e.correction.forIssue(511), null);
  assert.deepEqual(e.correction.setupMeasurement, { base: subject.base, pull: 511, workflowBlob: ix.CORRECTION_CI_BLOB });
});

for (const [weekly, terminal, display, receiver] of [[true, false], [false, false], [false, true], [false, false, true],
  [false, false, false, true]]) test(receiver ?
  "the recovery permit binds one fresh issue on measured #511 and retains all 30 earlier records" : display ?
  "display permit preserves the 28 earlier records and excludes any other admission" : weekly ?
  "weekly permit preserves all 25 prior proofs and requires the new unused scope" : terminal ? "the calendar permit preserves all 23 old proofs and requires an unused scope" :
  "a replacement #457 permit preserves the unused record and refuses any prior admission", async t => {
  const exercise = receiver ? profiles.receiver ?? profiles.receiverFor(6412) : display ? profiles.display : weekly ? profiles.bounds : terminal ? profiles.calendar : profiles.balance;
  const proof = receiver ? e.correction.forIssue(exercise.issue) : display ? e.display : weekly ? e.weekly : terminal ? e.terminal : e.pagination;
  const pull = receiver ? 511 : display ? 501 : weekly ? 484 : terminal ? 466 : 460;
  const start = receiver ? owner.CORRECTION_BASE : display ? owner.RECEIPT_BASE : weekly ? owner.WEEKLY_BASE : terminal ? owner.MEASUREMENT_BASE : owner.PAGINATION_BASE;
  const file = "scripts/factory/runtime-capabilities.json";
  const issue = exercise.issue;
  const prior = require("../factory/runtime-capabilities.json").records.slice(0, receiver ? 30 : display ? 28 : weekly ? 25 : terminal ? 23 : 22);
  assert.equal(prior[21].digest, "dcbdf9f19ff2cf9fafc780ebeefe8f9a075b564a4389eded5fb4fded97423024");
  const measured = measurement();
  const { receipt, report, cost } = measured;
  const head = "b".repeat(40);
  const commit = "d".repeat(40);
  report.source.commit = commit;
  Object.assign(receipt, { head: commit, base: start, pull, workflowBlob: receiver ? ix.CORRECTION_CI_BLOB : display ? ix.RECEIPT_CI_BLOB : weekly ? ix.WEEKLY_CI_BLOB : terminal ? ix.MEASURED_CI_BLOB : ix.PAGINATION_CI_BLOB });
  const result = proof.permitRecord(measured);
  const candidate = [...prior, result];
  const snapshot = { ref: base, legacy: false, state: { sources: {}, mutations: {}, activeTickets: {}, stopped: false } };
  const store = { read: async () => snapshot, now: () => now };
  const branch = receiver ? owner.CORRECTION_BRANCH : display ? owner.RECEIPT_BRANCH : weekly ? "codex/482-sustain-weekly-pickup" : terminal ? "codex/463-measure-verified-review" : "codex/459-synchronize-feed-pagination";
  const setup = { plan: { target: { pull, base: start, branch } },
    receipt: { planDigest: receipt.planDigest, overrun: false,
      checks: { verify: { conclusion: "success" }, review: { conclusion: "success" } } } };
  const api = { request: async (method, path) => {
    assert.equal(method, "GET");
    if (path.endsWith("/issues/" + issue)) return { number: issue, state: "open", labels: [], user: {
      id: 101267861, login: "haideearus", type: "User" } };
    if (path.endsWith("/contents/" + exercise.sourceFile + "?ref=" + commit))
      return { type: "file", path: exercise.sourceFile, sha: receiver ? "c32f6a2ff9b2f3709e4f4bd0c385c28590500176" : display ? "644c1e94c8eef012db88b3e51d9183b448b74912" : weekly ? "8c1122537b9815b163c4dd6ecf32810978e1c2e2" : "4388118cfffc8c330f7a6b45915714fb6c979844" };
    if (!path.includes("/contents/" + file + "?ref=")) throw Error("unexpected request");
    const original = path.endsWith("?ref=" + commit);
    return { type: "file", path: file, sha: original ? commit : head, encoding: "base64",
      content: Buffer.from(JSON.stringify({version: 1, records: original ? prior : candidate})).toString("base64") };
  }};
  t.mock.method(require("../factory/controller.cjs"), "criteriaHash", () => exercise.criteriaHash);
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain",
    async (_api, sha) => ({ ok: sha === commit, ciRunId: receipt.runId }));
  t.mock.method(require("../factory/owner-pr-bootstrap-state.cjs"), "readBootstrap", async (_store, _s, key) =>
    key === (receiver ? owner.CORRECTION_LANE : display ? owner.RECEIPT_LANE : weekly ? owner.WEEKLY_LANE : terminal ? owner.MEASUREMENT_LANE : owner.PAGINATION_LANE) ? setup : {});
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt",
    async args => args.head === commit && args.runId === receipt.runId ? receipt : null);
  const hosted = require("../factory/manual-v3-pilot-proof.cjs");
  t.mock.method(hosted, "readManualPilotJobLog", async (_api, job) => job === receipt.jobId ? "probe" : "");
  t.mock.method(hosted, "verifyManualPilotReport", log => log === "probe" ? report : null);
  const verify = () => (receiver ? e.correction : proof).verifyCandidate({ api, subject: { base: commit, head, pull: receiver ? issue + 1 : pull + 1 },
    files: [{ filename: file, status: "modified", sha: head }], context: { snapshot, store, registryCost: cost },
    activation: false });
  if (receiver) {
    assert.ok(result);
    assert.equal(profiles.receiverFrom(prior), null);
    assert.equal(profiles.receiverFrom(candidate).issue, issue);
    const forged = structuredClone(candidate);
    forged.at(-1).proof.scope.criteriaHash = profiles.display.criteriaHash;
    forged.at(-1).digest = c.hash(forged.at(-1).proof);
    assert.equal(profiles.receiverFrom(forged), null);
    assert.equal(profiles.receiverFrom([...prior, prior.at(-1)]), null);
    assert.equal(result.proof.scope.issue, issue);
    assert.ok(pilot.exactPilot(result.proof, "code", { ...result.proof.scope, now }));
    assert.ok(pilot.exactPilot(result.proof, "review", { ...result.proof.scope, now }));
    assert.equal(pilot.exactPilot(result.proof, "code", { ...result.proof.scope, issue: 470, now }), false);
    assert.equal(pilot.exactPilot({ ...result.proof, hostedEvidence: { ...result.proof.hostedEvidence,
      workflowBlob: ix.RECEIPT_CI_BLOB } }, "review", { ...result.proof.scope, now }), false);
  }
  assert.equal(await verify(), true);
  for (const [object, key] of [[snapshot.state.sources, "issue:" + issue], [snapshot.state.activeTickets, "other"],
    [snapshot.state.mutations, "ordinary-admit:" + c.hash("issue:" + issue)]]) {
    object[key] = "prior";
    assert.equal(await verify(), false);
    delete object[key];
  }
  setup.plan.target.branch = "codex/455-verify-run-deployments";
  assert.equal(await verify(), false);
  setup.plan.target.branch = branch;
  const last = prior.pop();
  candidate.splice(-2, 1);
  assert.equal(await verify(), false);
  const changed = { ...last, digest: c.hash("different") };
  prior.push(changed);
  candidate.splice(-1, 0, changed);
  assert.equal(await verify(), false);
  prior[prior.length - 1] = last;
  candidate[candidate.length - 2] = last;
  assert.equal(await verify(), true);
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
