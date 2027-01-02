const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { encodeNormalReviewUsage, readNormalReviewUsage } = require("../factory/normal-review-evidence.cjs");

const reason = "HOLD_NORMAL_REVIEW_VERDICT";
const head = "a".repeat(40);
const run = { workflowPath: ".github/workflows/factory-lifecycle-stage.yml", workflowSha: "b".repeat(40),
  head, runId: "50", runAttempt: 1, requestKey: "review-grant" };
const lifecycle = { id: "lc-" + "c".repeat(64), head, kind: "ticket", phase: "review" };
const grant = { phase: "review", run };
const worker = { outcomeJob: "observe", jobs: [{ key: "stage", recordsTokens: true }, { key: "observe", recordsTokens: false }] };
const start = "2026-12-04T10:45:10Z";
const end = "2026-12-04T10:46:45Z";
const timestamp = "2026-12-04T10:46:45.320000000Z ";
const envelope = (line) => timestamp + line;

function fixture() {
  const stage = { ...run, key: "stage", jobId: "60", status: "completed", conclusion: "failure", startedAt: start, completedAt: end };
  const observer = { ...run, key: "observe", jobId: "61", status: "completed", conclusion: "skipped", startedAt: null, completedAt: null };
  return { lifecycle, grant, worker, evidence: { run, jobs: [stage, observer], evidenceDigest: c.hash("terminal") } };
}

function receipt(i, kind = "snapshot") {
  const { requestKey, ...identity } = run;
  const final = kind === "final";
  const values = final ? { inputTokens: 25, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 } : { inputTokens: 30 };
  return { lifecycleId: lifecycle.id, grantId: requestKey, identity: { ...identity, jobId: "60" },
    kind, eventId: c.hash(`event ${i}`), sourceDigest: c.hash(`source ${i}`), sessionId: c.hash("session"),
    policyDigest: c.hash("policy"), observedAt: `2026-12-04T10:46:4${i}.000Z`, values, delta: values,
    accounting: "delta", model: "all", duplicate: false, reportedComplete: final, complete: false };
}

function observerInput() {
  const identity = { version: 1, lifecycleId: lifecycle.id, grantId: run.requestKey, head,
    base: run.workflowSha, pullRequest: 479, criteriaHash: c.hash("criteria"), ciRunId: "70",
    ciRunAttempt: 1, ciTerminalDigest: c.hash("ci"), runId: run.runId, runAttempt: 1, jobId: "60" };
  const packet = { ...identity, review: { head, verdict: "pass", findings: [],
    summary: "The component renders a single link for the selected recipient and preserves keyboard navigation." },
    receipts: [{ ...receipt(1, "final"), estimatedUsageMicroUsd: 101576 }] };
  const line = p => envelope("  FACTORY_PRIOR_NORMAL_REVIEW: " + JSON.stringify(p));
  const rows = [envelope("##[group]Run node scripts/factory/stage-child.cjs observe-normal-review"),
    envelope("env:"), line(packet), envelope("##[endgroup]"),
    envelope("HOLD_STAGE_JOB_PROVENANCE"), envelope("##[error]Process completed with exit code 1.")];
  const input = {
    identity, run, start: Date.parse(start), end: Date.parse(end), policyDigest: c.hash("policy"),
    observerStart: Date.parse(end), observerEnd: Date.parse(end) + 999, packetDigest: c.hash(packet),
  };
  return { rows, input, packet, line };
}

function heldCharge() {
  const resource = require("../factory/resource-policy.cjs");
  const fixtures = require("./helpers/lifecycle-fixture.cjs");
  const original = resource.initializeRunnerBudget(fixtures.lifecycle("issue:476"),
    resource.selectProfile("ticket").profile);
  const { runId, runAttempt, ...identity } = run;
  const grantId = identity.requestKey;
  const reserved = resource.reserveStage({ lifecycle: original, phase: "review", grantId, identity });
  const attempt = { ...identity, runAttempt, runId: "53256976316" };
  const root = { ...reserved.lifecycle, normalReviewGrantId: grantId, phase: "review" };
  const bound = resource.bindRunnerGrant(root, grantId, attempt);
  const jobs = [
    { ...attempt, key: "stage", jobId: "164927014698", status: "completed", conclusion: "success",
      startedAt: start, completedAt: end },
    { ...attempt, key: "observe", jobId: "164930510311", status: "completed", conclusion: "failure",
      startedAt: end, completedAt: "2026-12-04T10:46:50Z" },
  ];
  const settled = resource.settleGrant({ lifecycle: bound, grantId, terminalEvidence: {
    run: attempt, jobs, evidenceDigest: c.hash("terminal with failed observer"),
  } });
  assert.equal(settled.settled, true);
  const last = observerInput().packet.receipts[0];
  last.lifecycleId = original.id;
  last.identity.runId = attempt.runId;
  last.identity.jobId = jobs[0].jobId;
  return { root: settled.lifecycle, proof: { grantId, pullRequest: 479,
    observerReceipts: [last], failureUsageDigest: c.hash([last]) } };
}

test("the debit extends the failed grant exactly once and keeps caps, runner use and terminal proof", () => {
  const { withCharge } = require("../factory/correction-observer-charge.cjs");
  const { availableClaudeUsage } = require("../factory/resource-policy.cjs");
  const { root, proof } = heldCharge();
  const from = root.runnerBudget;
  const prior = structuredClone(root);
  assert.equal(availableClaudeUsage(from, "review"), 0);
  const next = withCharge(root, proof);
  assert.deepEqual(root, prior);
  assert.deepEqual(next.approved, root.approved);
  assert.equal(next.consumed.runnerMs, root.consumed.runnerMs);
  assert.equal(next.runnerBudget.claudeUsageCapMicroUsd, from.claudeUsageCapMicroUsd);
  assert.equal(availableClaudeUsage(next.runnerBudget, "review"), 1500000 - 101576);
  const { tokenCoverage, tokenEvents, ...grant } = next.runnerBudget.grants[proof.grantId];
  assert.equal(Object.keys(tokenEvents).length, 1);
  assert.equal(tokenCoverage, "incomplete");
  assert.deepEqual({ ...grant, tokenCoverage: "none", tokenEvents: {} }, from.grants[proof.grantId]);
  assert.equal(withCharge(next, proof), null);
});

test("no extra review for a different route, partial report, changed proof or spent allowance", () => {
  const { withCharge } = require("../factory/correction-observer-charge.cjs");
  const { root, proof } = heldCharge();
  assert.equal(withCharge(root, { ...proof, pullRequest: 480 }), null);
  assert.equal(withCharge(root, { ...proof, grantId: "other" }), null);
  assert.equal(withCharge(root, { ...proof, failureUsageDigest: c.hash("other") }), null);
  assert.equal(withCharge({ ...root, issue: 475 }, proof), null);
  const [last] = proof.observerReceipts;
  for (const events of [[], [{ ...last, reportedComplete: false }],
    [{ ...last, estimatedUsageMicroUsd: 1500000 }]]) {
    assert.equal(withCharge(root, { ...proof, observerReceipts: events, failureUsageDigest: c.hash(events) }), null);
  }
});

test("a failed observer can recover only exact prior usage, never an approval or review text", () => {
  const { readCharge } = require("../factory/correction-observer-charge.cjs");
  const { rows, input, packet } = observerInput();
  const charge = readCharge({ ...input, log: rows.join("\n") });
  assert.deepEqual(charge, packet.receipts);
  assert.equal(Object.hasOwn(charge, "outcome"), false);
  assert.equal(Object.hasOwn(charge, "review"), false);
});

test("reject ambiguous, changed or unauthenticated observer logs and wrong review identity", () => {
  const { readCharge } = require("../factory/correction-observer-charge.cjs");
  for (const change of [
    ({ rows }) => { rows.push(...rows); },
    ({ rows }) => { rows[0] = envelope("##[group]Run other"); },
    ({ rows }) => { rows[3] = envelope("missing end"); },
    ({ rows }) => { rows[4] = envelope("HOLD_NORMAL_REVIEW_RESULT"); },
    ({ rows }) => { rows[2] += " "; },
    ({ input }) => { input.packetDigest = c.hash("unreviewed packet"); },
    ({ input }) => { input.identity.head = run.workflowSha; },
    ({ input }) => { input.identity.ciRunId = "71"; },
    ({ input }) => { input.identity.grantId = "other"; },
    ({ input }) => { input.observerStart += 1000; },
    ({ input }) => { input.policyDigest = c.hash("changed policy"); },
    ({ input }) => { input.start = Date.parse(end); },
  ]) {
    const f = observerInput();
    change(f);
    assert.equal(readCharge({ ...f.input, log: f.rows.join("\n") }), null);
  }
  for (const change of [
    p => { p.review.verdict = "changes_requested"; },
    p => { p.review.findings = [{ severity: "important", message: "There is a problem with the selected recipient." }]; },
    p => { p.receipts[0].identity.jobId = "19"; },
    p => { p.receipts[0].reportedComplete = false; },
    p => { p.receipts.push(p.receipts[0]); },
    p => { p.receipts = []; },
    p => { p.other = 1; },
  ]) {
    const { rows, input, packet, line } = observerInput();
    change(packet);
    rows[2] = line(packet);
    assert.equal(readCharge({ ...input, packetDigest: c.hash(packet), log: rows.join("\n") }), null);
  }
});

function modify(line, change) {
  const start = line.indexOf("{");
  const packet = JSON.parse(line.slice(start));
  change(packet);
  return line.slice(0, start) + JSON.stringify(packet);
}

test("an authenticated failed review preserves partial and terminal usage without a review outcome", () => {
  for (const receipts of [[receipt(1)], [receipt(1), receipt(2, "final")]]) {
    const line = encodeNormalReviewUsage({ reason, receipts });
    assert.deepEqual(readNormalReviewUsage({ ...fixture(), log: envelope(line) }), { reason, receipts });
  }
});

test("failed review usage cannot impersonate a verdict or cross the protected run, job, session and time boundaries", () => {
  const line = encodeNormalReviewUsage({ reason, receipts: [receipt(1), receipt(2, "final")] });
  const invalid = [
    (p) => { p.reason = "arbitrary text"; },
    (p) => { p.version = 2; },
    (p) => { p.verdict = "pass"; },
    (p) => { p.receipts[0].identity.jobId = "61"; },
    (p) => { p.receipts[0].identity.workflowSha = "f".repeat(40); },
    (p) => { p.receipts[0].grantId = "foreign-grant"; },
    (p) => { p.receipts[0].lifecycleId = "lc-" + "f".repeat(64); },
    (p) => { p.receipts[0].sessionId = c.hash("other session"); },
    (p) => { p.receipts[0].policyDigest = c.hash("other policy"); },
    (p) => { p.receipts[0].observedAt = "2026-12-04T10:45:09.999Z"; },
    (p) => { p.receipts[0].observedAt = "2026-12-04T10:46:44.999Z"; },
    (p) => { p.receipts[1].eventId = p.receipts[0].eventId; },
    (p) => { p.receipts[1].values.inputTokens++; },
    (p) => { p.receipts.reverse(); },
  ];
  for (const change of invalid) {
    assert.equal(readNormalReviewUsage({ ...fixture(), log: envelope(modify(line, change)) }), null);
  }
  assert.equal(readNormalReviewUsage({ ...fixture(), log: line }), null);
  assert.equal(readNormalReviewUsage({ ...fixture(), log: envelope(line) + "\n" + line }), null);
  assert.equal(readNormalReviewUsage({ ...fixture(), log: envelope(line.replace('{"version":1', '{"version":2,"version":1')) }), null);
  assert.equal(readNormalReviewUsage({ ...fixture(), log: "2026-12-04T10:46:40.500Z " + line }), null);
});

test("failed usage rejects a skipped or runnerless model, a successful observer, and oversized/unsafe packets", () => {
  const line = encodeNormalReviewUsage({ reason, receipts: [receipt(1)] });
  for (const change of [
    (f) => { f.evidence.jobs[0].conclusion = "skipped"; },
    (f) => { f.evidence.jobs[0].runnerless = true; },
    (f) => { f.evidence.jobs[0].runId = "55"; },
    (f) => { f.evidence.jobs[1].conclusion = "success"; },
  ]) {
    const input = fixture(); change(input);
    assert.equal(readNormalReviewUsage({ ...input, log: envelope(line) }), null);
  }
  assert.throws(() => encodeNormalReviewUsage({ reason, receipts: [] }), /Invalid normal review usage/);
  assert.throws(() => encodeNormalReviewUsage({ reason, receipts: [{ ...receipt(1), verdict: "pass" }] }), /Invalid normal review usage/);
  assert.equal(readNormalReviewUsage({ ...fixture(), log: envelope(line) + " ".repeat(262145) }), null);
});
