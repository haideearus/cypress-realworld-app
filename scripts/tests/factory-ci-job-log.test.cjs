const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ROOT } = require("../factory/github.cjs");
const { readCIJobLog } = require("../factory/ci-job-log.cjs");

const ID = 141355539463;
const LOG = "2026-11-29T13:10:51.430Z CI sample\n";
const STORAGE = "https://productionresults.blob.core.windows.net/jobs/log.txt?signature=fixture";

function fixture(responses) {
  const calls = [];
  const api = {
    token: "local-fixture-token",
    async fetch(url, options) {
      calls.push({ url: String(url), options });
      assert.ok(responses.length, "unexpected network call");
      const value = responses.shift();
      return typeof value === "function" ? value(options) : value;
    },
  };
  return { api, calls };
}

test("reads the exact repository job log as bounded UTF-8 from the API", async () => {
  const { api, calls } = fixture([new Response(LOG)]);
  assert.equal(await readCIJobLog(api, ID), LOG);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.github.com${ROOT}/actions/jobs/${ID}/logs`);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[0].options.headers.Authorization, "Bearer local-fixture-token");
  assert.ok(calls[0].options.signal instanceof AbortSignal);
});

test("follows a single GitHub storage redirect without forwarding API credentials", async () => {
  for (const location of [
    STORAGE,
    "https://results-receiver.actions.githubusercontent.com/jobs/log.txt?signature=fixture",
  ]) {
    const { api, calls } = fixture([
      new Response(null, { status: 302, headers: { location } }),
      new Response(LOG, { headers: { "content-type": "application/octet-stream" } }),
    ]);
    assert.equal(await readCIJobLog(api, ID), LOG);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, location);
    assert.deepEqual(calls[1].options.headers, {});
    assert.equal(calls[1].options.redirect, "manual");
    assert.equal(calls[1].options.signal, calls[0].options.signal);
  }
});

test("rejects invalid job ids, unsafe redirect targets, and redirect chains", async () => {
  for (const id of [-1, 0, "1/../../other", Number.MAX_SAFE_INTEGER + 1, 1.5]) {
    const { api, calls } = fixture([]);
    await assert.rejects(readCIJobLog(api, id), /job id/i);
    assert.equal(calls.length, 0);
  }
  for (const location of [
    "http://productionresults.blob.core.windows.net/a",
    "https://productionresults.blob.core.windows.net.example.net/a",
    "https://productionresults.blob.core.windows.net:8080/a",
    "https://user:fixture@productionresults.blob.core.windows.net/a",
    "https://api.github.com/other",
    "https://actions.githubusercontent.com/a",
    "/jobs/log.txt",
  ]) {
    const { api, calls } = fixture([new Response(null, { status: 302, headers: { location } })]);
    await assert.rejects(readCIJobLog(api, ID), /redirect/i);
    assert.equal(calls.length, 1);
  }
  const redirect = () => new Response(null, { status: 302, headers: { location: STORAGE } });
  const { api, calls } = fixture([redirect(), redirect()]);
  await assert.rejects(readCIJobLog(api, ID), /response|redirect/i);
  assert.equal(calls.length, 2);
});

test("rejects missing, expired, empty, partial, and mismatched log responses", async () => {
  for (const [response, expected] of [
    [new Response("fixture-sensitive-response", { status: 404 }), /response/i],
    [new Response("expired", { status: 403 }), /response/i],
    [new Response(null, { status: 200 }), /body/i],
    [new Response("", { status: 200 }), /size|empty/i],
    [new Response(LOG, { status: 206 }), /response/i],
    [new Response(LOG, { headers: { "content-length": "999" } }), /size|length/i],
    [new Response(LOG, { headers: { "content-type": "text/html" } }), /text/i],
    [new Response(Uint8Array.of(0xc3, 0x28)), /UTF-8/i],
  ]) {
    const { api } = fixture([response]);
    await assert.rejects(readCIJobLog(api, ID), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /fixture-sensitive-response|signature=/);
      return true;
    });
  }
});

test("bounds streamed bytes with a missing or misleading size header and cancels excess data", async () => {
  for (const headers of [{}, { "content-length": "3" }]) {
    let canceled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(256 * 1024));
        controller.enqueue(Uint8Array.of(1));
      },
      cancel() {
        canceled = true;
      },
    });
    const { api } = fixture([new Response(body, { headers })]);
    await assert.rejects(readCIJobLog(api, ID), /size|limit|length/i);
    assert.equal(canceled, true);
  }
});

test("one deadline bounds both an unresponsive transport and a stalled log body", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const never = () => new Promise(() => {});
  const unreachable = fixture([never]);
  const fetchTimeout = assert.rejects(readCIJobLog(unreachable.api, ID), /timed out/i);
  t.mock.timers.tick(15_001);
  await fetchTimeout;
  assert.equal(unreachable.calls[0].options.signal.aborted, true);

  let canceled = false;
  const stalled = new ReadableStream({
    cancel: () => {
      canceled = true;
    },
  });
  const log = fixture([
    new Response(null, { status: 302, headers: { location: STORAGE } }),
    new Response(stalled),
  ]);
  const streamTimeout = assert.rejects(readCIJobLog(log.api, ID), /timed out/i);
  await new Promise(setImmediate);
  t.mock.timers.tick(15_001);
  await streamTimeout;
  assert.equal(canceled, true);
  assert.equal(log.calls[1].options.signal.aborted, true);
});
