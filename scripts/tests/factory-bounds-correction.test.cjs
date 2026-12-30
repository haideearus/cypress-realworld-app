const { test } = require("node:test");
const assert = require("node:assert/strict");
const profiles = require("../factory/qualification-exercise.cjs");
const q = profiles.bounds;
const c = require("../factory/lifecycle-contract.cjs");
const ix = require("../factory/native-ci-index.cjs");
const owner = require("../factory/owner-pr-evidence.cjs");
const original = 1200000;
const remaining = 935104;
const rows = [
  [0, 500, [0, 499, 500]],
  [500, 500, [500]],
  [500, 1500, [500, 501, 1500]],
  [1500, 500, [500, 501, 1500]],
  ["0", "500", [0, 499, 500]],
  ["500", "1500", [500, 501, 1500]],
  [null, 500, [0, 499, 500, 501, 1500, 1501]],
  [0, null, [0, 499, 500, 501, 1500, 1501]],
  [null, null, [0, 499, 500, 501, 1500, 1501]],
];

test("#487 pins the signature before the interrupted first turn", () => {
  const opening = q.openingPrompt("fixture", remaining);
  assert.match(opening, /transactionsWithinAmountRange\(amountMin, amountMax, transactions\)/);
  assert.match(opening, /JSON/);
  assert.match(opening, /numeric string/i);
  assert.equal(q.firstAllocation({ exercise: q.correction }), 701328);
  assert.equal(q.allowance({ exercise: q.correction }), original - 264896);
  assert.equal(q.firstAllocation({ exercise: q.exercise }), 900000);
  assert.deepEqual(q.role(false, remaining), { tools: [], testSubmission: true, editablePaths: [q.testFile] });
  assert.equal(q.role(true).editablePaths.includes(q.testFile), false);
  assert.equal(q.validAllowance(remaining + 1), false);
  assert.equal(profiles.calendar.validAllowance(remaining), false);
  assert.equal(q.validAllowance(original), true);
  assert.equal(q.validAllowance(remaining), true);
});

test("#487 will not freeze the old list-first test or partial and forged answers", () => {
  const adapter = require("../factory/bounds-checkpoint.cjs");
  const source = adapter.compileCases(JSON.stringify(rows));
  assert.equal(adapter.compileCases(JSON.stringify([...rows].reverse())), source);
  assert.match(source, /transactionsWithinAmountRange\(min, max, transactions\)/);
  for (const invalid of ["transactionsWithinAmountRange(transactions, 0, 500)", "null", "{}",
    JSON.stringify(rows).replace("null", "1e9999"), JSON.stringify(rows).replace("null", "-1e9999"),
    JSON.stringify([...rows, rows[1]]), JSON.stringify(rows.slice(1)),
    JSON.stringify([rows[1], ...rows.slice(1)]), JSON.stringify([[0, 500, [0, 499]], ...rows.slice(1)]),
    JSON.stringify([[0, 500, [0, 499, 500], "side effect"], ...rows.slice(1)]),
    JSON.stringify([["0", 500, [0, 499, 500]], ...rows.slice(1)]),
    JSON.stringify([[0, 500, ["injected()"]], ...rows.slice(1)])]) {
    assert.equal(adapter.compileCases(invalid), null);
  }
  const test = { path: q.testFile, mode: "100644", content: source };
  const make = row => {
    const files = [row, { path: q.sourceFile, mode: "100644", content: "updated" }];
    return q.verifyExercise({ bundle: { files }, progress: {},
      exercise: { interruption: q.interruption, filesDigest: c.hash(files), testDigest: c.hash([row]) } },
      { lifecycleId: q.lifecycleId, criteriaHash: q.criteriaHash }, remaining);
  };
  assert.equal(make(test), true);
  assert.equal(make({ ...test, content: source.replace("min, max, transactions", "transactions, min, max") }), false);
  assert.equal(make({ ...test, content: source + "void 0;\n" }), false);
});

test("#487 admission is tied to the one failed publication and one immutable setup", () => {
  const head = "b".repeat(40);
  const target = { base: "03d66b56d722dec811b4ed17826cce44e8e36486", branch: "codex/487-recover-test-contract", pull: 488, head };
  assert.equal(owner.bootstrapKeyFor(target), "bounds-setup-487");
  for (const patch of [{ base: head }, { pull: 487 }, { pull: 489 }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...target, ...patch }), null);
  const { corrective } = require("../factory/qualification-evidence.cjs");
  assert.deepEqual(corrective.setupMeasurement, { base: target.base, pull: 488, workflowBlob: ix.BOUNDS_CI_BLOB });
  assert.ok(ix.BOUNDS_CI_BLOB && ix.BOUNDS_CI_BLOB !== ix.WEEKLY_CI_BLOB);
  assert.equal(q.failedPull, 486);
  assert.equal(q.failedHead, "24e460d3f3b97b28cc034c9ea3bac99468172e07");
  assert.equal(q.requeue({ runnerBudget: { grants: {} } }, head), null);
  assert.equal(q.publicationRecovery({}, {}), false);
  assert.equal(profiles.failedPull, 425);
});
