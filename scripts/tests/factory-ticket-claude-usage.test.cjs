const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { readTicketUsage, ticketUsage } = require("../factory/ticket-claude-usage.cjs");

const rootId = "lc-" + "a".repeat(64);
const grants = {
  coding: { phase: "code", status: "settled", tokenCoverage: "incomplete", terminalModelJobIds: ["11"],
    run: { runId: "101", runAttempt: 1 } },
  reviewing: { phase: "review", status: "settled", tokenCoverage: "reported", terminalModelJobIds: ["12"],
    run: { runId: "102", runAttempt: 1 } },
  triage: { phase: "triage", status: "settled", tokenCoverage: "not-applicable", terminalModelJobIds: [] },
};
const lifecycle = {
  id: rootId, kind: "ticket", issue: 373, phase: "merge",
  consumed: { inputTokens: 7, outputTokens: 11, cacheReadTokens: 19, cacheWriteTokens: 3, runnerMs: 145 },
  runnerBudget: { grants },
};
const snapshot = (minute, percent, resetHour = "02") => ({
  at: `2026-12-14T00:${minute}:00.000Z`, percent, resetsAt: `2026-12-14T${resetHour}:00:00.000Z`,
});
const first = { lifecycleId: rootId, grantId: "coding", runId: "101", runAttempt: 1, jobId: "11",
  fiveHour: { before: snapshot("02", 12), after: snapshot("06", 14) } };
const second = { lifecycleId: rootId, grantId: "reviewing", runId: "102", runAttempt: 1, jobId: "12",
  fiveHour: { before: snapshot("12", 14), after: snapshot("17", 15) } };

test("shows recorded categories and incomplete usage without treating tokens as a plan percentage", () => {
  const report = ticketUsage(lifecycle);
  assert.deepEqual(report.tokens, { inputTokens: 7, outputTokens: 11, cacheReadTokens: 19, cacheWriteTokens: 3 });
  assert.equal(report.totalRecordedTokens, 40);
  assert.equal(report.tokenCoverage, "partial");
  assert.equal(report.proAllowance.fiveHourPercentagePoints, null);
});

test("adds automatically captured in-window deltas from every exact model job", () => {
  const report = ticketUsage(lifecycle, [second, first]);
  assert.deepEqual(report.proAllowance, { fiveHourPercentagePoints: 3, weeklyPercentagePoints: null });
});

test("missing, duplicate, overlapping, regressing, stale-attempt and cross-reset samples are unavailable", () => {
  for (const observations of [[first], [first, second, first], [first, { ...second, runAttempt: 2 }],
    [first, { ...second, fiveHour: { before: snapshot("04", 14), after: snapshot("15", 15) } }],
    [first, { ...second, fiveHour: { before: snapshot("12", 13), after: snapshot("15", 15) } }],
    [first, { ...second, fiveHour: { before: snapshot("12", 14), after: snapshot("17", 15, "03") } }],
  ]) assert.equal(ticketUsage(lifecycle, observations).proAllowance.fiveHourPercentagePoints, null);
});

test("distinguishes a ticket that has not run Claude from a legacy ticket with unknown coverage", () => {
  const untouched = { ...lifecycle, consumed: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    runnerBudget: { grants: { triage: grants.triage } } };
  assert.equal(ticketUsage(untouched).tokenCoverage, "no-model-jobs");
  assert.equal(ticketUsage({ ...untouched, runnerBudget: undefined }).tokenCoverage, "unavailable");
});

function sdkReading(at, fiveHour, weekly, overrides = {}) {
  const { resetsAt } = snapshot(at, fiveHour);
  return {
    at: snapshot(at, fiveHour).at,
    message: {
      type: "assistant", message: { content: [{ type: "text", text: "PRIVATE text that must not be used" }] },
      usage_report: { rate_limits: {
        limits: [
          { kind: "session", group: "session", percent: fiveHour, resets_at: resetsAt, ...overrides },
          { kind: "weekly_all", group: "weekly", percent: weekly, resets_at: "2026-12-19T13:00:00.000Z" },
          { kind: "weekly_scoped", group: "weekly", percent: 99, resets_at: "2026-12-19T13:00:00.000Z" },
        ],
      } },
    },
  };
}

test("the private report accepts paired official SDK usage messages bound to each exact job", () => {
  const input = [
    { ...first, fiveHour: undefined, sdkUsage: { before: sdkReading("02", 12, 41), after: sdkReading("06", 14, 42) } },
    { ...second, fiveHour: undefined, sdkUsage: { before: sdkReading("12", 14, 42), after: sdkReading("17", 15, 44) } },
  ];
  const result = ticketUsage(lifecycle, input);
  assert.deepEqual(result.proAllowance, { fiveHourPercentagePoints: 3, weeklyPercentagePoints: 3 });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test("missing or scoped official meter rows cannot substitute for an account meter", () => {
  const input = [
    { ...first, sdkUsage: { before: sdkReading("02", 12, 41, { scope: { model: { display_name: "Sonnet" } } }),
      after: sdkReading("06", 14, 42) } },
    { ...second, sdkUsage: { before: sdkReading("12", 14, 42), after: sdkReading("17", 15, 44) } },
  ];
  assert.deepEqual(ticketUsage(lifecycle, input).proAllowance,
    { fiveHourPercentagePoints: null, weeklyPercentagePoints: 3 });
  input[0].sdkUsage.before.message.usage_report.rate_limits = null;
  assert.deepEqual(ticketUsage(lifecycle, input).proAllowance,
    { fiveHourPercentagePoints: null, weeklyPercentagePoints: null });
});

test("a terminal runner overrun reports its recorded token coverage", () => {
  const usage = ticketUsage({ ...lifecycle, runnerBudget: { grants: { ...grants,
    coding: { ...grants.coding, status: "overrun" } } } });
  assert.equal(usage.tokenCoverage, "partial");
});

test("invalid private input never appears in CLI errors", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "factory-usage-fixture-"));
  const file = join(directory, "private.json");
  t.after(() => { unlinkSync(file); rmdirSync(directory); });
  writeFileSync(file, '"PRIVATE fixture"invalid');
  const child = spawnSync(process.execPath, [require.resolve("../factory/ticket-claude-usage.cjs"), "373"],
    { env: { ...process.env, FACTORY_PRIVATE_CLAUDE_OBSERVATIONS: file }, encoding: "utf8" });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Unable to read valid private Claude observations/);
  assert.doesNotMatch(child.stderr, /PRIVATE|private\.json/);
});

test("the all-ticket report reads only issue lifecycles from one immutable snapshot", async () => {
  const state = { state: { sources: { "issue:373": rootId, "issue:2": "earlier", "release:abc": "release" } } };
  const loaded = [];
  const store = {
    read: async () => state,
    async load(id, current) {
      assert.equal(current, state);
      loaded.push(id);
      return { lifecycle: id === rootId ? lifecycle : { ...lifecycle, id, issue: 2 } };
    },
  };
  const reports = await readTicketUsage(store, null);
  assert.deepEqual(loaded, ["earlier", rootId]);
  assert.deepEqual(reports.map(report => report.issue), [2, 373]);
});
