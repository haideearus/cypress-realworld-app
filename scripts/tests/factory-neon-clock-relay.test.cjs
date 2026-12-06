const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { test } = require("node:test");

const entry = import("../../ops/neon-clock/relay.mjs");
const triggerId = "trigger-12345678-9abc-4def-8abc-123456789abc";
const secret = "f1".repeat(32);
const invocationId = "example-NeonInvocation_1";
const scheduled = "2026-12-06T09:05:00Z";
const now = Date.parse("2026-12-06T09:07:00.000Z");
const renderUrl = "https://haide-software-factory.onrender.com/_factory/supervision/neon-clock";

function occurrence(overrides = {}) {
  return {
    version: 1,
    invocation_id: invocationId,
    trigger: { type: "schedule", id: triggerId, name: "Factory wake" },
    data: { scheduled_at: scheduled },
    previous_attempts: [],
    previous_attempts_omitted: 0,
    ...overrides,
  };
}

function request(body = occurrence(), { method = "POST", path = "/schedule", headers = {} } = {}) {
  return new Request("https://neon-relay.example.test" + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-neon-trigger-invocation-id": invocationId,
      ...headers,
    },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

async function fixture(options = {}) {
  const { createNeonClockRelay } = await entry;
  const calls = [];
  const telemetry = [];
  const service = createNeonClockRelay({
    env: { FACTORY_NEON_TRIGGER_ID: triggerId, FACTORY_HOSTED_NEON_CLOCK_SECRET: secret },
    now: () => now,
    report: (code) => telemetry.push(code),
    fetch: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ code: "CLOCK_QUEUED" }, { status: 202 });
    },
    ...options,
  });
  return { receive: service.fetch, calls, telemetry };
}

async function check(response, status, code) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { code });
}

test("forwards exactly one canonical signed POST for an authentic trigger", async () => {
  const { receive, calls, telemetry } = await fixture();
  await check(await receive(request()), 200, "RELAY_DELIVERED");
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, renderUrl);
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  const bytes = JSON.stringify({
    version: 1,
    scheduledAt: "2026-12-06T09:05:00.000Z",
    invocationId,
  });
  assert.equal(init.body, bytes);
  assert.deepEqual(init.headers, {
    "content-type": "application/json",
    "x-factory-neon-signature":
      "sha256=" + createHmac("sha256", secret).update(bytes).digest("hex"),
  });
  assert.deepEqual(telemetry, ["RELAY_DELIVERED"]);
});

test("requires an exact path, provider invocation and allowlisted scheduler id", async () => {
  const { receive, calls } = await fixture();
  const cases = [
    [request(occurrence(), { method: "GET" }), 404, "NOT_FOUND"],
    [request(occurrence(), { path: "/schedule?" }), 404, "NOT_FOUND"],
    [request(occurrence(), { path: "/schedule?other=1" }), 404, "NOT_FOUND"],
    [
      request(occurrence(), { headers: { "content-type": "text/plain" } }),
      415,
      "INVALID_MEDIA_TYPE",
    ],
    [
      request(occurrence(), { headers: { "x-neon-trigger-invocation-id": "" } }),
      403,
      "UNTRUSTED_TRIGGER",
    ],
    [request(occurrence({ invocation_id: invocationId + "x" })), 403, "UNTRUSTED_TRIGGER"],
    [
      request(occurrence({ trigger: { id: triggerId + "0", type: "schedule" } })),
      403,
      "UNTRUSTED_TRIGGER",
    ],
    [
      request(occurrence({ trigger: { id: triggerId, type: "storage_object_created" } })),
      403,
      "UNTRUSTED_TRIGGER",
    ],
    [request(occurrence({ version: 2 })), 403, "UNTRUSTED_TRIGGER"],
    [request(occurrence({ previous_attempts: undefined })), 400, "INVALID_TRIGGER"],
    [request(occurrence({ previous_attempts_omitted: -1 })), 400, "INVALID_TRIGGER"],
    [request("{"), 400, "INVALID_TRIGGER"],
    [request(" ".repeat(65_536)), 400, "INVALID_TRIGGER"],
  ];
  for (const [incoming, status, code] of cases) await check(await receive(incoming), status, code);
  assert.deepEqual(calls, []);
});

test("holds entirely when the exact credential or trigger setting is unavailable", async () => {
  for (const env of [
    { FACTORY_HOSTED_NEON_CLOCK_SECRET: secret },
    { FACTORY_NEON_TRIGGER_ID: triggerId, FACTORY_HOSTED_NEON_CLOCK_SECRET: secret.toUpperCase() },
  ]) {
    const { receive, calls } = await fixture({ env });
    await check(await receive(request()), 503, "HOLD_RELAY_CONFIGURATION");
    assert.deepEqual(calls, []);
  }
});

test("accepts only the original current UTC schedule slot and never reassigns a delayed trigger", async () => {
  const { receive, calls } = await fixture();
  for (const stamp of [
    "2026-12-06T08:55:00Z",
    "2026-12-06T09:15:00Z",
    "2026-12-06T09:03:00Z",
    "2026-12-06T09:06:00Z",
    "2026-12-06T09:05:01Z",
    "2026-12-06T09:05:00.001Z",
    "2026-12-06T09:05:00+00:00",
    "2026-11-31T09:05:00Z",
  ]) {
    const reply = await receive(request(occurrence({ data: { scheduled_at: stamp } })));
    assert.ok([400, 409].includes(reply.status), stamp);
  }
  const future = await fixture({ now: () => Date.parse("2026-12-06T09:04:59.999Z") });
  await check(await future.receive(request()), 409, "STALE_RELAY_TICK");
  assert.deepEqual(future.calls, []);
  assert.deepEqual(calls, []);
  await check(
    await receive(request(occurrence({ data: { scheduled_at: "2026-12-06T09:05:00.000Z" } }))),
    200,
    "RELAY_DELIVERED"
  );
});

test("acknowledges Neon retries without a write, and coalesces duplicate local ingress", async () => {
  const { receive, calls } = await fixture();
  for (const retry of [
    { previous_attempts: [{ status: "failed" }] },
    { previous_attempts_omitted: 1 },
  ])
    await check(await receive(request(occurrence(retry))), 200, "RELAY_RETRY_IGNORED");
  assert.deepEqual(calls, []);
  const completed = await Promise.all([receive(request()), receive(request()), receive(request())]);
  const codes = await Promise.all(completed.map((response) => response.json()));
  assert.deepEqual(codes.map(({ code }) => code).sort(), [
    "RELAY_ALREADY_ATTEMPTED",
    "RELAY_ALREADY_ATTEMPTED",
    "RELAY_DELIVERED",
  ]);
  assert.equal(calls.length, 1);
});

test("records generic unconfirmed outcome without retry or leaking provider response or error", async () => {
  for (const outcome of [
    () => new Response(secret, { status: 500 }),
    () => new Response("Cold start page", { status: 200 }),
    () => {
      throw Error(secret);
    },
  ]) {
    let attempts = 0;
    const { receive, telemetry } = await fixture({
      fetch: async () => {
        attempts++;
        return outcome();
      },
    });
    await check(await receive(request()), 200, "RENDER_WAKE_UNCONFIRMED");
    await check(await receive(request()), 200, "RELAY_ALREADY_ATTEMPTED");
    assert.equal(attempts, 1);
    assert.deepEqual(telemetry, ["RENDER_WAKE_UNCONFIRMED"]);
  }
});

test("earlier window end limits the outbound timer and later windows still work", async () => {
  let time = Date.parse("2026-12-06T09:12:59.980Z");
  let seen = 0;
  let aborted;
  const { receive } = await fixture({
    now: () => time,
    async fetch(url, { signal }) {
      seen++;
      if (seen === 1) {
        await new Promise((resolve) => setTimeout(resolve, 75));
        aborted = signal.aborted;
        throw signal.reason;
      }
      assert.equal(signal.aborted, false);
      return new Response(null, { status: 202 });
    },
  });
  await check(await receive(request()), 200, "RENDER_WAKE_UNCONFIRMED");
  assert.equal(aborted, true);
  time = Date.parse("2026-12-06T09:15:00.000Z");
  await check(
    await receive(request(occurrence({ data: { scheduled_at: "2026-12-06T09:15:00Z" } }))),
    200,
    "RELAY_DELIVERED"
  );
  assert.equal(seen, 2);
});
