const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const base = {
  kind: "ticket",
  outcome: "completed",
  closed: true,
  unresolvedJobs: 0,
  tokenCoverage: "incomplete",
  grantCount: 3,
  runnerMs: 90000,
  evidenceDigest: c.hash("job evidence"),
};
const row = (n, change = {}) => ({ ...base, id: `lc-${c.hash(`issue:${n}`)}`, ...change });
const calibrate = (lifecycles, verified = true) =>
  require("../factory/resource-calibrate.cjs").calibrate({
    lifecycles,
    runtimeCapability: { verified, enforcement: "runner-time" },
    serviceAllowances: { additionalSpendUsd: 0, verified },
  });

test("whole-lifecycle calibration includes missing tokens and excludes incomplete runner timing", () => {
  const report = calibrate([
    row(1),
    row(2, { runnerMs: 120000, tokenCoverage: "reported" }),
    row(3, { outcome: "held-evidence", closed: false }),
    row(4, { unresolvedJobs: 1 }),
    row(5, { grantCount: 0, runnerMs: 0 }),
  ]);
  const ticket = report.byKind.ticket;
  assert.deepEqual(ticket.coveredRoots, [row(1).id, row(2).id].sort());
  assert.equal(ticket.observedMaxRunnerMs, 120000);
  assert.equal(ticket.tokenCoverageGaps, 1);
  assert.equal(ticket.unfinished, 1);
  assert.equal(ticket.unknownRunnerUsage, 2);
  assert.equal(report.selectedProfile, null);
});

test("replayed root cannot change a calibration sample or produce a production quota", () => {
  assert.throws(() => calibrate([row(1), row(1, { runnerMs: 1 })]), /duplicate/i);
  const report = calibrate([row(1)], false);
  assert.equal(report.reason, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(report.selectedProfile, null);
  assert.equal(calibrate([row(1, { closed: false })]).reason, "HOLD_CALIBRATION_EVIDENCE");
});
