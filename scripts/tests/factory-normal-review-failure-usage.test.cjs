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
