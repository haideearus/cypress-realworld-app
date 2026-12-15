const assert = require("node:assert/strict");
const { test } = require("node:test");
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
test("shows recorded categories and incomplete usage with partial coverage", () => {
  const report = ticketUsage(lifecycle);
  assert.deepEqual(report.tokens, { inputTokens: 7, outputTokens: 11, cacheReadTokens: 19, cacheWriteTokens: 3 });
  assert.equal(report.totalRecordedTokens, 40);
  assert.equal(report.tokenCoverage, "partial");
});

test("distinguishes a ticket that has not run Claude from a legacy ticket with unknown coverage", () => {
  const untouched = { ...lifecycle, consumed: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    runnerBudget: { grants: { triage: grants.triage } } };
  assert.equal(ticketUsage(untouched).tokenCoverage, "no-model-jobs");
  assert.equal(ticketUsage({ ...untouched, runnerBudget: undefined }).tokenCoverage, "unavailable");
});

test("a terminal runner overrun reports its recorded token coverage", () => {
  const usage = ticketUsage({ ...lifecycle, runnerBudget: { grants: { ...grants,
    coding: { ...grants.coding, status: "overrun" } } } });
  assert.equal(usage.tokenCoverage, "partial");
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
