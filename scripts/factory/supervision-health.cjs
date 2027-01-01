const c = require("./lifecycle-contract.cjs");
const { PICKUP_WINDOW_MS, pickupWindowStart } = require("./wake-contract.cjs");
const recentWindows = 3;
const sources = ["schedule", "timer", "completion"];
const goodWindow = (n) => Number.isSafeInteger(n) && n >= 0 && pickupWindowStart(n) === n;
const timestamp = (t) =>
  typeof t === "string" && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;
const validId = (s) =>
  typeof s === "string" && /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));
const validReason = (s) => c.stringMatch(/^[A-Z][A-Z0-9_]{0,119}$/, s);

function queueView(state) {
  return c.hash({
    stopped: state.stopped,
    activeTickets: state.activeTickets,
    stageIntent: state.stageIntent ?? null,
    lifecycleIndex: state.lifecycleIndex,
    providerBlocks: state.providerBlocks ?? {},
  });
}

function validClaim(claim) {
  return (
    c.exact(claim, ["source", "runId", "workflowSha", "queueDigest"]) &&
    sources.includes(claim.source) &&
    validId(claim.runId) &&
    c.stringMatch(c.SHA, claim.workflowSha) &&
    c.stringMatch(c.DIGEST, claim.queueDigest)
  );
}

function validObservation(receipt) {
  const decision = receipt?.decision;
  return (
    sources.includes(receipt?.source) &&
    validId(receipt.runId) &&
    goodWindow(receipt.window) &&
    timestamp(receipt.observedAt) &&
    Date.parse(receipt.observedAt) >= receipt.window &&
    c.exact(decision, ["kind", "reason", "lifecycleId"]) &&
    ["selected", "idle", "held"].includes(decision.kind) &&
    validReason(decision.reason) &&
    (decision.kind === "selected"
      ? c.stringMatch(c.ID, decision.lifecycleId)
      : decision.lifecycleId === null)
  );
}

function recordSelection({ source, runId, window, observedAt, result }) {
  const selected = result?.ok === true && c.stringMatch(c.ID, result.owner?.lifecycleId);
  // A protected branch update or cancellation request is useful work, even
  // though the pickup does not dispatch another AI stage or take its grant.
  const recovering = result?.ok === true && result.dispatched === false && !result.owner &&
    c.stringMatch(c.ID, result.recoveryId) &&
    ["ORDINARY_CORRECTION_PUBLISHED", "ORDINARY_GATE_RETIREMENT_REQUESTED"].includes(result.reason);
  const reason = selected
    ? "STAGE_SELECTED"
    : validReason(result?.reason)
      ? result.reason
      : "HOLD_QUEUE_EVIDENCE";
  const receipt = {
    source,
    runId,
    window,
    observedAt,
    decision: {
      kind: selected || recovering ? "selected" : reason === "NO_ELIGIBLE_STAGE" ? "idle" : "held",
      reason,
      lifecycleId: selected ? result.owner.lifecycleId : recovering ? result.recoveryId : null,
    },
  };
  if (!validObservation(receipt)) c.fail("Invalid pickup observation");
  return receipt;
}

function validateSupervision(state) {
  if (
    !c.exact(state, ["startedWindow", "windows"]) ||
    !goodWindow(state.startedWindow) ||
    !c.record(state.windows)
  )
    c.fail("Invalid pickup supervision state");
  const rows = Object.entries(state.windows);
  if (!rows.length || rows.length > recentWindows)
    c.fail("Invalid pickup supervision window count");
  const latest = Math.max(...rows.map(([key]) => Number(key)));
  for (const [key, row] of rows) {
    const window = Number(key);
    if (
      !goodWindow(window) ||
      String(window) !== key ||
      window < state.startedWindow ||
      window < latest - PICKUP_WINDOW_MS * (recentWindows - 1) ||
      !c.exact(row, ["claim", "last"]) ||
      (!row.claim && !row.last) ||
      (row.claim !== null && !validClaim(row.claim)) ||
      (row.last !== null &&
        (!c.exact(row.last, [
          "source",
          "runId",
          "window",
          "observedAt",
          "decision",
          "queueDigest",
        ]) ||
          row.last.window !== window ||
          !validObservation(row.last) ||
          !c.stringMatch(c.DIGEST, row.last.queueDigest)))
    )
      c.fail("Invalid pickup supervision window");
  }
}

function supervisionHealth({ receipts, startedWindow, now, cadenceMs = PICKUP_WINDOW_MS }) {
  if (
    !goodWindow(startedWindow) ||
    !Number.isFinite(now) ||
    cadenceMs !== PICKUP_WINDOW_MS ||
    !Array.isArray(receipts) ||
    receipts.some((receipt) => !validObservation(receipt))
  )
    return { status: "unknown", missingWindows: [], lastDecision: null };
  const latestClosed = pickupWindowStart(now) - cadenceMs;
  const completed = receipts
    .filter((receipt) => receipt.window >= startedWindow && Date.parse(receipt.observedAt) <= now)
    .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));
  const lastDecision = completed[0]?.decision ?? null;
  if (latestClosed < startedWindow) return { status: "unknown", missingWindows: [], lastDecision };

  const missingWindows = [];
  for (let i = 0; i < 2; ++i) {
    const previous = latestClosed - i * cadenceMs;
    if (previous < startedWindow || completed.some((receipt) => receipt.window === previous)) break;
    missingWindows.unshift(previous);
  }
  return {
    status:
      missingWindows.length === 2 ? "degraded" : missingWindows.length ? "delayed" : "healthy",
    missingWindows,
    lastDecision,
  };
}

module.exports = {
  queueView,
  recentWindows,
  validateSupervision,
  recordSelection,
  supervisionHealth,
};
