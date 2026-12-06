const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const test = require("node:test");
const {
  createHostedClockRunner,
  createNeonClockReceiver,
} = require("../factory/hosted-neon-clock.cjs");

const secret = "1".repeat(64);
const scheduledAt = "2026-12-06T16:05:00.000Z";
const tick = Date.parse("2026-12-06T16:03:00.000Z");
const now = () => Date.parse("2026-12-06T16:06:00.000Z");
const signal = new AbortController().signal;

function signed(overrides = {}, key = secret) {
  const rawBody = Buffer.from(
    JSON.stringify({ version: 1, scheduledAt, invocationId: "invocation-test", ...overrides })
  );
  const signature = createHmac("sha256", key).update(rawBody).digest("hex");
  return {
    headers: {
      "content-type": "application/json",
      "x-factory-neon-signature": "sha256=" + signature,
    },
    rawBody,
    signal,
  };
}

test("a valid Neon wake uses its original canonical quota window", async () => {
  const calls = [];
  const receiver = createNeonClockReceiver({
    secret,
    now,
    runTick: async (input) => {
      calls.push(input);
      return { code: "HOLD_SUPERVISION_MODE" };
    },
  });
  const event = signed();
  assert.equal(receiver.authenticate(event).status, 202);
  assert.deepEqual(calls, []);
  assert.deepEqual(await receiver(event), { status: 503, code: "HOLD_SUPERVISION_MODE" });
  assert.deepEqual(calls, [{ tick, signal }]);
});

test("forged, malformed, future and expired Neon wakes never reach supervision", async () => {
  const receiver = createNeonClockReceiver({
    secret,
    now,
    runTick: () => assert.fail("unauthenticated wake"),
  });
  const forged = signed({}, "2".repeat(64));
  const tooBig = { ...signed(), rawBody: Buffer.alloc(1025) };
  assert.equal((await receiver(forged)).status, 403);
  assert.equal((await receiver(tooBig)).status, 413);
  for (const invalid of [
    { version: 2 },
    { extra: true },
    { invocationId: "invalid!" },
    { scheduledAt: "2026-12-06T16:06:00.000Z" },
    { scheduledAt: "2026-12-06T16:05:00.001Z" },
  ]) {
    assert.equal((await receiver(signed(invalid))).status, 400);
  }
  for (const scheduledAt of ["2026-12-06T15:55:00.000Z", "2026-12-06T16:15:00.000Z"]) {
    assert.equal((await receiver(signed({ scheduledAt }))).status, 409);
  }
  assert.throws(() => createNeonClockReceiver({ secret: "weak", now, runTick: () => {} }));
});

test("GitHub and Neon share one decision for a canonical window in either order", async () => {
  for (const neonFirst of [true, false]) {
    const calls = [];
    const runTick = createHostedClockRunner(async (input) => {
      calls.push(input);
      return { code: "IDLE" };
    }, now);
    const receiver = createNeonClockReceiver({ secret, now, runTick });
    assert.equal(receiver.authenticate(signed({}, "2".repeat(64))).status, 403);
    const github = () => runTick({ tick, signal });
    const neon = () => receiver(signed());
    const results = await Promise.all(neonFirst ? [neon(), github()] : [github(), neon()]);
    assert.deepEqual(
      results.map((result) => result.code),
      ["IDLE", "DUPLICATE_TICK"]
    );
    assert.equal((await neon()).code, "DUPLICATE_TICK");
    assert.deepEqual(calls, [{ tick, signal }]);
  }
});

test("a stale or aborted source cannot claim the next available window", async () => {
  let nowMs = now();
  let calls = 0;
  const coordinator = createHostedClockRunner(
    async () => {
      calls++;
      return { code: "IDLE" };
    },
    () => nowMs
  );
  const abort = AbortSignal.abort();
  assert.equal((await coordinator({ tick, signal: abort })).code, "HOLD_SUPERVISION_WINDOW");
  assert.equal((await coordinator({ tick, signal })).code, "IDLE");
  nowMs += 600_000;
  assert.equal((await coordinator({ tick, signal })).code, "HOLD_SUPERVISION_WINDOW");
  assert.equal((await coordinator({ tick: tick + 600_000, signal })).code, "IDLE");
  assert.equal(calls, 2);
});

test("an ambiguous supervisor attempt consumes the shared window even when it throws", async () => {
  let calls = 0;
  const runTick = createHostedClockRunner(async () => {
    calls++;
    throw Error("lost supervisor response");
  }, now);
  const receiver = createNeonClockReceiver({ secret, now, runTick });
  await assert.rejects(runTick({ tick, signal }), /lost supervisor response/);
  assert.equal((await receiver(signed())).code, "DUPLICATE_TICK");
  assert.equal(calls, 1);
});

test("the Neon relay's exact signed bytes reach the Render receiver with one log receipt", async () => {
  const { createNeonClockRelay } = await import("../../ops/neon-clock/relay.mjs");
  const id = "trigger-12345678-9abc-4def-8abc-123456789abc";
  const invocationId = "same-invocation-across-logs";
  const receipt = `${invocationId} ${scheduledAt}`;
  const calls = [];
  const receiver = createNeonClockReceiver({
    secret,
    now,
    runTick: async (input) => {
      calls.push(input);
      return { code: "HOLD_SUPERVISION_MODE" };
    },
  });
  const relay = createNeonClockRelay({
    env: { FACTORY_NEON_TRIGGER_ID: id, FACTORY_HOSTED_NEON_CLOCK_SECRET: secret },
    now,
    report: (code, value) => assert.deepEqual([code, value], ["RELAY_DELIVERED", receipt]),
    fetch: async (_url, init) => {
      const input = { headers: init.headers, rawBody: Buffer.from(init.body), signal };
      assert.deepEqual(receiver.authenticate(input), {
        status: 202,
        code: "CLOCK_ACCEPTED",
        tick,
        receipt,
      });
      assert.equal((await receiver(input)).code, "HOLD_SUPERVISION_MODE");
      return Response.json({ code: "CLOCK_QUEUED" }, { status: 202 });
    },
  });
  const result = await relay.fetch(
    new Request("https://neon-relay.example.test/schedule", {
      method: "POST",
      headers: { "content-type": "application/json", "x-neon-trigger-invocation-id": invocationId },
      body: JSON.stringify({
        version: 1,
        invocation_id: invocationId,
        trigger: { id, type: "schedule" },
        data: { scheduled_at: scheduledAt },
        previous_attempts: [],
        previous_attempts_omitted: 0,
      }),
    })
  );
  assert.deepEqual(await result.json(), { code: "RELAY_DELIVERED" });
  assert.deepEqual(calls, [{ tick, signal }]);
});
