const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const cp = require("node:child_process");
const { trackCheckpointExit, joined } = require("../factory/sdk-checkpoint-exit.cjs");

function fixture(t) {
  const child = new EventEmitter();
  const controller = new AbortController();
  const request = {
    command: path.resolve(__dirname,
      "../factory/runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude"),
    args: ["--safe-mode"], cwd: __dirname, env: { EXAMPLE: "test" }, signal: controller.signal,
  };
  const tracked = trackCheckpointExit(__dirname);
  t.mock.method(cp, "spawn", (command, args, options) => {
    assert.equal(command, request.command);
    assert.deepEqual(args, request.args);
    assert.deepEqual(options, {
      cwd: __dirname, env: request.env, signal: request.signal, windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"], shell: false,
    });
    return child;
  });
  const done = () => joined({
    closed: undefined, returning: Promise.resolve({ done: true }), tracked,
    ms: 250, signal: controller.signal,
  });
  return { tracked, controller, child, request, done };
}

test("a completed iterator alone cannot authorize recovery while the SDK child still runs", async t => {
  const { tracked, child, request, done } = fixture(t);
  assert.equal(tracked.spawn(request), child);
  const pending = done();
  const waiting = Symbol();
  child.emit("exit", 1, null);
  assert.equal(await Promise.race([pending, new Promise(r => setImmediate(r, waiting))]), waiting);
  child.emit("close", 1, null);
  assert.equal(await pending, true);
  assert.throws(() => tracked.spawn(request));
  assert.equal(cp.spawn.mock.callCount(), 1);
});

for (const reason of ["timeout", "stop", "spawn error", "killed", "unknown code", "missing spawn"]) {
  test("no second SDK process on " + reason, async t => {
    const { tracked, child, controller, request, done } = fixture(t);
    if (reason !== "missing spawn") tracked.spawn(request);
    const pending = done();
    if (reason === "stop") controller.abort();
    if (reason === "spawn error") child.emit("error", Error("failed"));
    if (reason !== "timeout") child.emit("close", reason === "unknown code" ? 27 : 0,
      reason === "killed" ? "SIGTERM" : null);
    assert.equal(await pending, false);
  });
}

test("the observer only accepts the reviewed SDK executable and the exact coding directory", t => {
  const { request } = fixture(t);
  for (const change of [{ command: "claude" }, { command: request.command + ".old" },
      { cwd: __dirname + "/tmp" }, { signal: undefined }]) {
    const tracked = trackCheckpointExit(__dirname);
    assert.throws(() => tracked.spawn({ ...request, ...change }));
  }
  assert.equal(cp.spawn.mock.callCount(), 0);
});

test("exit cannot mask a failed iterator close, missing return, or abort", async () => {
  const closed = Promise.resolve();
  const tracked = { confirmed: () => true };
  for (const returning of [undefined, Promise.resolve({ done: false }), Promise.reject(Error("broken"))]) {
    assert.equal(await joined({ closed, returning, tracked, ms: 100 }), false);
  }
  assert.equal(await joined({ closed, returning: Promise.resolve({ done: true }), tracked,
    ms: 100, signal: AbortSignal.abort() }), false);
});
