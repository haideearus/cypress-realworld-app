const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { Readable } = require("node:stream");
const test = require("node:test");
const ts = require("typescript");
const { pickupWindowStart, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");

const clockModule = {};
const sourceFile = require.resolve("../../backend/factory-supervision-route.ts");
const { outputText } = ts.transpileModule(readFileSync(sourceFile, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
new Function("require", "exports", outputText)(require, clockModule);
const { createClockHandler } = clockModule;

const tick = pickupWindowStart(Date.parse("2026-12-09T15:15:00Z"));
const window = { start: pickupWindowStart, size: PICKUP_WINDOW_MS };
const path = "/clock";

function fixture(t, source, authenticatedTick = tick) {
  let now = tick + 120_000;
  const starts = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    starts.push(ms);
    return new AbortController().signal;
  });
  let calls = 0;
  const receive = Object.assign(
    async () => {
      calls++;
      return { status: 200, code: "IDLE" };
    },
    {
      authenticate: () => ({
        status: 202,
        code: "CLOCK_ACCEPTED",
        ...(source === "Neon"
          ? { tick: authenticatedTick }
          : { wake: { tick: authenticatedTick } }),
      }),
    }
  );
  const handler = createClockHandler(path, source, 100, receive, () => true, window);
  const invoke = async () => {
    const req = Object.assign(Readable.from([Buffer.from("{}")]), {
      method: "POST",
      originalUrl: path,
      headers: {},
      get: () => "application/json",
    });
    const res = {
      status(value) {
        this.statusCode = value;
        return this;
      },
      set() {
        return this;
      },
      json(value) {
        this.body = value;
      },
    };
    await handler(req, res);
    return res;
  };
  return {
    invoke,
    starts,
    calls: () => calls,
    at: (value) => {
      now = value;
    },
  };
}

for (const source of ["Neon", "GitHub"]) {
  test(`${source} gives a valid wake the remainder of the signed window`, async (t) => {
    const f = fixture(t, source);
    const response = await f.invoke();
    assert.equal(response.statusCode, 202);
    assert.equal(f.calls(), 0);
    f.at(tick + 190_000);
    await new Promise(setImmediate);
    assert.equal(f.calls(), 1);
    assert.deepEqual(f.starts, [410_000]);
  });
}

test("the clock cannot start background work across a funding window boundary", async (t) => {
  const f = fixture(t, "Neon");
  assert.equal((await f.invoke()).statusCode, 202);
  f.at(tick + PICKUP_WINDOW_MS);
  await new Promise(setImmediate);
  assert.equal(f.calls(), 0);
  assert.deepEqual(f.starts, []);
});

test("the clock refuses an out-of-window authenticated tick", async (t) => {
  const f = fixture(t, "GitHub", tick - PICKUP_WINDOW_MS);
  assert.equal((await f.invoke()).statusCode, 409);
  await new Promise(setImmediate);
  assert.equal(f.calls(), 0);
});
