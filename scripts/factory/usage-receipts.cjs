const c = require("./lifecycle-contract.cjs");
const TOKEN_KEYS = c.KEYS.filter((k) => k !== "runnerMs");
const MESSAGE_FIELDS = {
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  cacheReadTokens: "cache_read_input_tokens",
  cacheWriteTokens: "cache_creation_input_tokens",
};
const MODEL_FIELDS = {
  inputTokens: "inputTokens",
  outputTokens: "outputTokens",
  cacheReadTokens: "cacheReadInputTokens",
  cacheWriteTokens: "cacheCreationInputTokens",
};
function identity(value) {
  if (
    !c.exact(value, ["workflowPath", "workflowSha", "runId", "runAttempt", "jobId", "head"]) ||
    !/^\.github\/workflows\/[a-z0-9-]+\.yml$/.test(value.workflowPath) ||
    !c.stringMatch(c.SHA, value.workflowSha) ||
    !c.stringMatch(c.SHA, value.head) ||
    ![value.runId, value.jobId].every((v) => typeof v === "string" && /^[1-9]\d*$/.test(v)) ||
    !Number.isSafeInteger(value.runAttempt) ||
    value.runAttempt < 1
  )
    c.fail("Invalid usage identity");
  return value;
}
function smallString(value) {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\0\r\n]/.test(value)
  );
}
function partial(value, fields) {
  if (!c.record(value)) return {};
  const out = {};
  for (const [key, source] of Object.entries(fields))
    if (Object.hasOwn(value, source)) {
      if (!Number.isSafeInteger(value[source]) || value[source] < 0)
        c.fail("Invalid usage resource");
      out[key] = value[source];
    }
  return out;
}
function modelTotals(state, model) {
  const out = {},
    baseline = state.snapshots.get(model) || {},
    messages = [...state.messages.values()].filter((m) => m.model === model);
  for (const key of TOKEN_KEYS) {
    const known = messages.filter((m) => Object.hasOwn(m.values, key));
    if (Object.hasOwn(baseline, key) || known.length) {
      const value =
        (baseline[key] ?? 0) +
        known.reduce((n, m) => n + m.values[key] - (m.covered?.[key] ?? 0), 0);
      if (!Number.isSafeInteger(value) || value < 0) c.fail("Invalid aggregate usage resource");
      out[key] = value;
    }
  }
  return out;
}
function totals(state) {
  const models = new Set([
      ...state.snapshots.keys(),
      ...[...state.messages.values()].map((m) => m.model),
    ]),
    out = {};
  for (const model of models)
    for (const [key, value] of Object.entries(modelTotals(state, model))) {
      out[key] = (out[key] ?? 0) + value;
      if (!Number.isSafeInteger(out[key])) c.fail("Invalid aggregate usage resource");
    }
  return out;
}
function normalizeUsage({ event, scope, seen }) {
  if (
    !(seen instanceof Map) ||
    !c.record(scope) ||
    !c.stringMatch(c.ID, scope.lifecycleId) ||
    !c.stringMatch(c.MUTATION, scope.id) ||
    !smallString(scope.sessionId) ||
    !c.stringMatch(c.DIGEST, scope.usageEpoch) ||
    !["complete", "unknown"].includes(scope.helperCoverage)
  )
    c.fail("Invalid usage scope");
  identity(scope.identity);
  if (event?.type === "conversation_reset" || event?.subtype === "conversation_reset")
    c.fail("Usage conversation reset requires reconciliation");
  if (!c.record(event) || !smallString(event.uuid) || event.session_id !== scope.sessionId)
    c.fail("Usage event scope mismatch");
  const fingerprint = c.hash({
      lifecycleId: scope.lifecycleId,
      grantId: scope.id,
      identity: scope.identity,
      sessionId: scope.sessionId,
      usageEpoch: scope.usageEpoch,
      helperCoverage: scope.helperCoverage,
    }),
    key = `${scope.lifecycleId}:${scope.id}`;
  const prior = seen.get(key);
  if (prior && prior.fingerprint !== fingerprint)
    c.fail("Usage scope cannot change or reset within a grant");
  const state = prior
    ? structuredClone(prior)
    : {
        fingerprint,
        events: new Map(),
        messages: new Map(),
        snapshots: new Map(),
        emitted: {},
        reportedComplete: false,
      };
  const sourceDigest = c.hash(event),
    eventId = c.hash({ fingerprint, uuid: event.uuid });
  const base = {
    eventId,
    lifecycleId: scope.lifecycleId,
    grantId: scope.id,
    identity: structuredClone(scope.identity),
    sessionId: c.hash(scope.sessionId),
    model: "all",
    sourceDigest,
  };
  if (state.events.has(event.uuid)) {
    if (state.events.get(event.uuid) !== sourceDigest) c.fail("Usage event identity conflict");
    return {
      ...base,
      delta: {},
      duplicate: true,
      reportedComplete: state.reportedComplete,
      complete: state.reportedComplete && scope.helperCoverage === "complete",
      kind:
        event.type === "result"
          ? "final"
          : event.type === "interrupted"
            ? "interrupted"
            : "snapshot",
    };
  }
  state.reportedComplete = false;
  if (event.type === "assistant") {
    const message = event.message;
    if (
      !c.record(message) ||
      !smallString(message.id) ||
      typeof message.model !== "string" ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(message.model)
    )
      c.fail("Invalid usage message identity");
    const values = partial(message.usage, MESSAGE_FIELDS),
      old = state.messages.get(message.id);
    if (old && old.model !== message.model) c.fail("Usage message model identity conflict");
    const next = { ...(old?.values || {}) };
    for (const [k, v] of Object.entries(values)) next[k] = Math.max(next[k] ?? 0, v);
    state.messages.set(message.id, {
      model: message.model,
      values: next,
      covered: old?.covered || {},
    });
  } else if (event.type === "result") {
    const zeroed = event.subtype === "error_during_execution";
    const entries = c.record(event.modelUsage) ? Object.entries(event.modelUsage) : [];
    let complete = entries.length > 0 && !zeroed;
    if (!zeroed)
      for (const [model, value] of entries) {
        if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(model)) c.fail("Invalid usage model identity");
        const next = partial(value, MODEL_FIELDS),
          old = state.snapshots.get(model) || {},
          observed = modelTotals(state, model);
        if (TOKEN_KEYS.some((k) => Object.hasOwn(next, k) && next[k] < (observed[k] ?? 0)))
          c.fail("Cumulative usage is smaller than observed usage; reset requires reconciliation");
        complete &&= TOKEN_KEYS.every((k) => Object.hasOwn(next, k));
        state.snapshots.set(model, { ...old, ...next });
        for (const message of state.messages.values())
          if (message.model === model) {
            message.covered ??= {};
            for (const key of Object.keys(next))
              if (Object.hasOwn(message.values, key)) message.covered[key] = message.values[key];
          }
      }
    const reported = new Set(entries.map(([model]) => model));
    const known = new Set([
      ...state.snapshots.keys(),
      ...[...state.messages.values()].map((m) => m.model),
    ]);
    state.reportedComplete = complete && [...known].every((model) => reported.has(model));
  }
  const current = totals(state),
    delta = {};
  for (const [key, value] of Object.entries(current)) {
    const difference = value - (state.emitted[key] ?? 0);
    if (difference < 0) c.fail("Usage cannot decrease");
    delta[key] = difference;
  }
  state.emitted = current;
  state.events.set(event.uuid, sourceDigest);
  seen.set(key, state);
  return {
    ...base,
    kind:
      event.type === "result" ? "final" : event.type === "interrupted" ? "interrupted" : "snapshot",
    delta,
    duplicate: false,
    reportedComplete: state.reportedComplete,
    complete: state.reportedComplete && scope.helperCoverage === "complete",
  };
}
module.exports = { normalizeUsage, identity, TOKEN_KEYS };
