const test = require("node:test");
const assert = require("node:assert/strict");
const { PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");

const cadence = PICKUP_WINDOW_MS;
const first = Date.parse("2026-11-29T08:03:00Z");
const window = (elapsed) => first + elapsed * cadence;

function receipt(elapsed, kind = "idle") {
  const observedAt = new Date(window(elapsed) + 1000).toISOString();
  return {
    source: "schedule",
    runId: String(100 + elapsed),
    window: window(elapsed),
    observedAt,
    decision: {
      kind,
      reason: kind === "held" ? "WORKER_BUSY" : "NO_ELIGIBLE_STAGE",
      lifecycleId: null,
    },
  };
}

test("two closed expected windows without completed selections are degraded", () => {
  const { supervisionHealth } = require("../factory/supervision-health.cjs");
  const readings = { startedWindow: first, receipts: [receipt(0)], cadenceMs: cadence };
  const warmup = supervisionHealth({ ...readings, now: window(1) + 500 });
  assert.equal(warmup.status, "healthy");
  const delayed = supervisionHealth({ ...readings, now: window(2) + 500 });
  assert.equal(delayed.status, "delayed");
  assert.deepEqual(delayed.missingWindows, [window(1)]);
  const degraded = supervisionHealth({ ...readings, now: window(3) + 500 });
  assert.equal(degraded.status, "degraded");
  assert.deepEqual(degraded.missingWindows, [window(1), window(2)]);
  const recovered = supervisionHealth({
    ...readings,
    receipts: [receipt(0), receipt(2, "held")],
    now: window(3) + 500,
  });
  assert.equal(recovered.status, "healthy");
  assert.equal(recovered.lastDecision.reason, "WORKER_BUSY");
});

test("unknown enablement and in-progress checks cannot establish supervision health", () => {
  const { supervisionHealth } = require("../factory/supervision-health.cjs");
  assert.equal(
    supervisionHealth({ receipts: [], now: window(0), cadenceMs: cadence }).status,
    "unknown"
  );
  assert.equal(
    supervisionHealth({
      receipts: [],
      startedWindow: first,
      now: window(0) + 500,
      cadenceMs: cadence,
    }).status,
    "unknown"
  );
  assert.equal(
    supervisionHealth({
      receipts: [],
      startedWindow: first,
      now: window(2) + 500,
      cadenceMs: cadence,
    }).status,
    "degraded"
  );
});
