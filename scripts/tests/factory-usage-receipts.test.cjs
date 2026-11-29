const test = require("node:test"),
  assert = require("node:assert/strict");
const f = require("./helpers/runtime-fixture.cjs");
const normalize = (args) => require("../factory/usage-receipts.cjs").normalizeUsage(args);
function add(a, b) {
  for (const [key, value] of Object.entries(b)) a[key] = (a[key] || 0) + value;
  return a;
}
test("cumulative_and_duplicate_events_settle_once across message parts and final snapshots", () => {
  const seen = new Map(),
    scope = f.scope(),
    total = {};
  for (const event of [
    f.assistant("m1", 2),
    f.assistant("m1", 2, "claude-sonnet-5", "other-part"),
    f.assistant("m2", 3),
    f.result(5),
    f.result(5),
  ])
    add(total, normalize({ event, scope, seen }).delta);
  assert.deepEqual(total, {
    inputTokens: 5,
    outputTokens: 5,
    cacheReadTokens: 5,
    cacheWriteTokens: 5,
  });
  assert.equal(normalize({ event: f.result(5), scope, seen }).complete, true);
});
test("cache_and_auxiliary_usage_are_included without adding cache TTL splits or thinking twice", () => {
  const event = f.result(5, {
    modelUsage: {
      "claude-sonnet-5": {
        ...f.modelUsage(5),
        thinkingTokens: 2,
        cacheCreationEphemeral5mInputTokens: 3,
        cacheCreationEphemeral1hInputTokens: 2,
      },
      "claude-haiku-4-5": f.modelUsage(2),
    },
  });
  const receipt = normalize({ event, scope: f.scope(), seen: new Map() });
  assert.deepEqual(receipt.delta, {
    inputTokens: 7,
    outputTokens: 7,
    cacheReadTokens: 7,
    cacheWriteTokens: 7,
  });
  assert.equal(receipt.complete, true);
  assert.equal(receipt.lifecycleId, f.grant().lifecycleId);
  assert.equal(receipt.grantId, f.grant().id);
  assert.equal(JSON.stringify(receipt).includes("private-session-id"), false);
  assert.equal(JSON.stringify(receipt).includes("private model text"), false);
});
test("per-model totals retain previous auxiliary usage as main-loop steps continue", () => {
  const seen = new Map(),
    scope = f.scope(),
    total = {};
  for (const event of [
    f.result(5, {
      modelUsage: { "claude-sonnet-5": f.modelUsage(5), "claude-haiku-4-5": f.modelUsage(2) },
    }),
    f.assistant("m1", 8),
    f.result(8, {
      uuid: "new-final",
      modelUsage: { "claude-sonnet-5": f.modelUsage(8), "claude-haiku-4-5": f.modelUsage(2) },
    }),
  ])
    add(total, normalize({ event, scope, seen }).delta);
  assert.equal(total.inputTokens, 10);
});
test("interruption_retains_unknown_usage and missing or excluded helpers never become complete", () => {
  for (const event of [
    f.result(0, { subtype: "error_during_execution", is_error: true }),
    f.result(5, { modelUsage: undefined }),
    f.result(5, { modelUsage: { "claude-sonnet-5": { inputTokens: 5 } } }),
  ])
    assert.equal(normalize({ event, scope: f.scope(), seen: new Map() }).complete, false);
  assert.equal(
    normalize({
      event: f.result(5),
      scope: f.scope({ helperCoverage: "unknown" }),
      seen: new Map(),
    }).complete,
    false
  );
  const interrupted = normalize({
    event: { type: "interrupted", uuid: "stop", session_id: "private-session-id" },
    scope: f.scope(),
    seen: new Map(),
  });
  assert.equal(interrupted.complete, false);
  assert.deepEqual(interrupted.delta, {});
});
test("wrong scope, changed event identity, unsafe values and silent cumulative reset are refused", () => {
  const scope = f.scope(),
    seen = new Map();
  normalize({ event: f.result(5), scope, seen });
  assert.throws(
    () => normalize({ event: f.result(3, { uuid: "decreased" }), scope, seen }),
    /reset|decrease/
  );
  assert.throws(
    () => normalize({ event: f.result(6, { uuid: "final-5" }), scope, seen }),
    /identity|conflict/
  );
  assert.throws(
    () => normalize({ event: f.result(5, { session_id: "another-session" }), scope, seen }),
    /scope/
  );
  assert.throws(
    () =>
      normalize({
        event: f.result(1, { modelUsage: { "claude-sonnet-5": f.modelUsage(-1) } }),
        scope,
        seen: new Map(),
      }),
    /usage|resource/
  );
});

test("a cumulative final missing a previously observed model cannot certify whole-query completeness", () => {
  const seen = new Map(),
    scope = f.scope();
  normalize({ event: f.assistant("helper", 2, "claude-haiku-4-5"), scope, seen });
  const result = normalize({ event: f.result(5), scope, seen });
  assert.equal(result.complete, false);
});
