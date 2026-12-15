const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const f = require("./helpers/runtime-fixture.cjs");
const { createRuntime } = require("../factory/model-runtime.cjs");
function fixture(options = {}) {
  const cost = f.cost();
  let calls = 0,
    request;
  const query =
    options.query ||
    async function* () {
      yield f.result(3);
    };
  const runtime = createRuntime({
    ...cost,
    capability: f.capability(),
    elapsedNow: () => 0,
    sessionIdFactory: () => f.sessionId || "private-session-id",
    scanOutput: async () => ({ clean: true }),
    now: () => Date.parse("2026-11-29T18:00:00.000Z"),
    ...options,
    query: (r) => {
      calls++;
      request = r;
      return query(r);
    },
  });
  return {
    ...cost,
    calls: () => calls,
    request: () => request,
    run: (args) => {
      const role = args?.role || "code",
        toolPolicy =
          args?.toolPolicy ||
          require("../factory/worker.cjs").runtimeRoleFor({ phase: "code", head: f.identity.head })
            .toolPolicy;
      return runtime.runIncludedStage({
        grant: f.grant(role, toolPolicy),
        role,
        prompt: "Synthetic local fixture only",
        toolPolicy,
        checkpoint: null,
        onReceipt: async () => {},
        ...args,
      });
    },
  };
}
const sid = () => f.sessionId || "private-session-id";
const outputPolicy = () => ({
  tools: ["Read", "Glob", "Grep", "Edit", "Write"],
  editablePaths: ["src/**"],
  outputSchema: { type: "object" },
});
test("review: effective SDK rules never auto-approve unscoped edits", async () => {
  const role = require("../factory/worker.cjs").runtimeRoleFor({
    phase: "code",
    head: f.identity.head,
    drill: true,
  });
  const s = fixture();
  await s.run(role);
  assert.equal(s.request().options.allowedTools.includes("Edit"), false);
  assert.equal(s.request().options.allowedTools.includes("Write"), false);
  const drill = require("../factory/drill-contract.cjs").DRILL_PATH;
  assert.ok(s.request().options.allowedTools.includes(`Edit(/${drill})`));
});
test("review: planner and discovery cannot escalate into file tools", async () => {
  for (const role of ["plan", "discover"]) {
    const s = fixture();
    const result = await s.run({
      role,
      toolPolicy: { tools: ["Read"] },
      grant: f.grant(role, { tools: ["Read"] }),
    });
    assert.equal(s.calls(), 0);
    assert.match(result.reason, /HOLD/);
  }
});
test("review: restore cannot rotate the credential after financial validation", async () => {
  const cost = f.cost();
  const s = fixture({
    ...cost,
    codeRecovery: async () => {
      cost.env.CLAUDE_CODE_OAUTH_TOKEN = "rotated synthetic token";
      return { ok: true };
    },
  });
  const result = await s.run();
  assert.equal(s.calls(), 0);
  assert.equal(result.reason, "HOLD_COST_CONFIGURATION");
});
test("review: cost evidence expiry is rechecked after asynchronous preparation", async () => {
  let time = Date.parse("2026-11-29T18:00:00.000Z");
  const s = fixture({
    now: () => time,
    codeRecovery: async () => {
      time = Date.parse("2026-11-30T01:00:00.000Z");
      return { ok: true };
    },
  });
  const result = await s.run();
  assert.equal(s.calls(), 0);
  assert.equal(result.reason, "HOLD_COST_CONFIGURATION");
});
test("review: financial execution digest binds a controller version, not only SDK label", () => {
  const { executionDigestFor } = require("../factory/cost-guard.cjs");
  assert.notEqual(
    executionDigestFor(f.runtime, "a".repeat(64)),
    executionDigestFor(f.runtime, "b".repeat(64))
  );
});
test("review: inline capability assertions cannot authorize the real-provider entry", async () => {
  const s = fixture({ production: true });
  const toolPolicy = f.toolPolicy("code");
  const grant = { ...f.grant("code", toolPolicy), claudeUsageMicroUsd: 300000 };
  const result = await s.run({ grant, toolPolicy });
  assert.equal(s.calls(), 0);
  assert.equal(result.reason, "HOLD_RUNTIME_CAPABILITY");
});
test("review: capability authority has no installed live certificate", () => {
  const authority = require("../factory/runtime-authority.cjs");
  assert.equal(authority.verifyInstalledCapability(f.capability()), false);
  assert.match(authority.controllerVersion(), /^[a-f0-9]{64}$/);
});
test("review: new work after a cumulative snapshot is added to its baseline", () => {
  const normalize = require("../factory/usage-receipts.cjs").normalizeUsage,
    seen = new Map(),
    scope = f.scope();
  let total = 0;
  for (const event of [f.assistant("before", 2), f.result(5), f.assistant("after", 2)])
    total += normalize({ event, scope, seen }).delta.inputTokens || 0;
  assert.equal(total, 7);
});
test("review: contradictory cumulative final and conversation reset are held", () => {
  const normalize = require("../factory/usage-receipts.cjs").normalizeUsage,
    seen = new Map(),
    scope = f.scope();
  normalize({ event: f.assistant("known", 10), scope, seen });
  assert.throws(() => normalize({ event: f.result(2), scope, seen }), /cumulative|usage|reset/i);
  assert.throws(
    () =>
      normalize({
        event: {
          type: "conversation_reset",
          uuid: "reset",
          session_id: sid(),
          new_conversation_id: "new",
        },
        scope,
        seen: new Map(),
      }),
    /reset/i
  );
});
test("review: consumed token observations do not spend runner headroom", async () => {
  let next = 0,
    request,
    abortedAtReceipt = false;
  const s = fixture({
    query: (r) => {
      request = r;
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          next++;
          return next === 1
            ? { value: f.assistant("full", 10), done: false }
            : next === 2
              ? { value: f.result(10), done: false }
              : { done: true };
        },
        close() {},
      };
    },
  });
  const policy = require("../factory/worker.cjs").runtimeRoleFor({
      phase: "code",
      head: f.identity.head,
    }).toolPolicy,
    grant = f.grant("code", policy);
  grant.reserved.inputTokens = 10;
  const result = await s.run({
    grant,
    toolPolicy: policy,
    onReceipt: async () => {
      abortedAtReceipt = request.options.abortController.signal.aborted;
      await Promise.resolve();
    },
  });
  assert.equal(next, 2);
  assert.equal(abortedAtReceipt, false);
  assert.equal(result.status, "completed");
});
test("review: a silent stream is stopped by the runner allocation deadline", async () => {
  let deadline,
    closed = 0;
  const s = fixture({
    deadlineTimer: (callback) => {
      deadline = callback;
      return () => {};
    },
    elapsedNow: () => 0,
    query: () => ({
      [Symbol.asyncIterator]() {
        return this;
      },
      next() {
        queueMicrotask(() => deadline?.());
        return new Promise(() => {});
      },
      close() {
        closed++;
      },
    }),
  });
  const value = await Promise.race([
    s.run(),
    new Promise((resolve) => setTimeout(() => resolve({ status: "not-stopped" }), 200)),
  ]);
  assert.equal(value.status, "held-resources");
  assert.equal(value.reservedRetained, true);
  assert.equal(closed, 1);
});
test("review: cancellation during final receipt prevents output and completion", async () => {
  const controller = new AbortController();
  let published = 0;
  const s = fixture({
    onStructuredOutput: async () => {
      published++;
    },
    query: async function* () {
      yield f.result(3, { structured_output: { ok: true } });
    },
  });
  const result = await s.run({
    toolPolicy: outputPolicy(),
    signal: controller.signal,
    onReceipt: async () => controller.abort(),
  });
  assert.equal(published, 0);
  assert.notEqual(result.status, "completed");
});
test("review: a valid result survives missing token data, while a failed result cannot publish", async () => {
  for (const [extra, expectedPublish] of [
    [{ is_error: true, subtype: "error_max_turns" }, 0],
    [{ modelUsage: undefined }, 1],
  ]) {
    let published = 0;
    const s = fixture({
      capability: f.capability({ helperCoverage: "unknown" }),
      onStructuredOutput: async () => {
        published++;
      },
      query: async function* () {
        yield f.result(3, { ...extra, structured_output: { ok: true } });
      },
    });
    const result = await s.run({ toolPolicy: outputPolicy() });
    assert.equal(published, expectedPublish);
    assert.equal(result.status === "completed", Boolean(expectedPublish));
    assert.equal(result.usageComplete, false);
  }
});
test("review: cancellation during scanning cannot publish a result", async () => {
  const controller = new AbortController();
  let published = 0;
  const s = fixture({
    onStructuredOutput: async () => {
      published++;
    },
    scanOutput: async () => {
      controller.abort();
      return { clean: true };
    },
    query: async function* () {
      yield f.result(3, { structured_output: { ok: true } });
    },
  });
  const result = await s.run({ toolPolicy: outputPolicy(), signal: controller.signal });
  assert.equal(published, 0);
  assert.notEqual(result.status, "completed");
});
test("review: quota scope and pending native retries never guess included capacity", async () => {
  for (const info of [
    { session_id: "foreign-session", rateLimitType: "seven_day" },
    { session_id: sid(), rateLimitType: "overage" },
  ]) {
    const s = fixture({
      query: async function* () {
        yield f.assistant("start", 1);
        yield {
          type: "rate_limit_event",
          uuid: "foreign-quota",
          session_id: info.session_id,
          rate_limit_info: {
            status: "rejected",
            rateLimitType: info.rateLimitType,
            resetsAt: 1796068800,
          },
        };
      },
    });
    const result = await s.run();
    assert.equal(result.nextEligibleAt ?? null, null);
  }
  for (const event of [
    {
      type: "system",
      subtype: "api_retry",
      attempt: 1,
      max_retries: 3,
      error_status: 429,
      retry_delay_ms: 1000,
    },
    { type: "conversation_reset", new_conversation_id: "another" },
  ]) {
    let advanced = false;
    const s = fixture({
      query: async function* () {
        yield { ...event, uuid: "control-event", session_id: sid() };
        advanced = true;
        yield f.result(3);
      },
    });
    const result = await s.run();
    assert.equal(advanced, false);
    assert.notEqual(result.status, "completed");
    assert.equal(result.reservedRetained, true);
  }
});
function checkpointFixture(t, policy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-runtime-review-"));
  t.after(() => {
    const resolved = path.resolve(dir);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const toolPolicy =
    policy ||
    require("../factory/worker.cjs").runtimeRoleFor({ phase: "code", head: f.identity.head })
      .toolPolicy;
  const store = require("../factory/checkpoint.cjs").createCheckpointStore({
    directory: dir,
    scan: async () => ({ clean: true }),
    toolPolicy,
  });
  const input = {
    grant: f.grant("code", toolPolicy),
    base: f.identity.head,
    head: "b".repeat(40),
    patch: [{ path: "src/review-fixture.ts", mode: "100644", content: "export const n=1;" }],
    testEvidence: [],
    results: { status: "incomplete" },
  };
  return { dir, store, input, toolPolicy };
}
test("review: checkpoint reference binds controller, stage, acceptance and tool policy", async (t) => {
  const { store, input } = checkpointFixture(t);
  const ref = await store.saveCheckpoint(input);
  for (const field of ["controllerVersion", "acceptanceDigest", "toolPolicyDigest"])
    assert.match(ref[field], /^[a-f0-9]{64}$/);
  assert.equal(ref.stage, "code");
});
test("review: checkpoint files obey originating role scope and exact schemas", async (t) => {
  const role = require("../factory/worker.cjs").runtimeRoleFor({
    phase: "code",
    head: f.identity.head,
    drill: true,
  });
  const { store, input } = checkpointFixture(t, role.toolPolicy);
  const results = await Promise.allSettled([
    store.saveCheckpoint({
      ...input,
      patch: [{ path: "README.md", mode: "100644", content: "unrelated" }],
    }),
    store.saveCheckpoint({
      ...input,
      patch: [
        {
          path: require("../factory/drill-contract.cjs").DRILL_PATH,
          mode: "100644",
          content: "test",
          extraPrompt: "undeclared private data",
        },
      ],
    }),
  ]);
  assert.equal(
    results.every((r) => r.status === "rejected"),
    true
  );
});
test("review: checkpoint save and restore share the serialized byte ceiling", async (t) => {
  const { store, input } = checkpointFixture(t);
  const patch = [1, 2, 3].map((n) => ({
    path: `src/escaped-${n}.ts`,
    mode: "100644",
    content: '"'.repeat(166666),
  }));
  await assert.rejects(store.saveCheckpoint({ ...input, patch }), /size|byte|large/i);
});
test("review: broker verifies the exact setup bytes passed by its supervisor", (t) => {
  const { spawnSync } = require("node:child_process"),
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-broker-review-"));
  t.after(() => {
    assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = path.join(__dirname, "../factory"),
    broker = path.join(root, "discovery-broker.cjs");
  const names = [
    "discovery-broker.cjs",
    "discovery-browser.cjs",
    "discovery-sandbox.cjs",
    "discovery-oracles.cjs",
    "discovery-contract.cjs",
    "discovery-evidence.cjs",
    "discovery-functional.cjs",
    "artifacts.cjs",
    "policy.cjs",
  ];
  const setup = {
    source: path.join(dir, "source"),
    output: path.join(dir, "out"),
    manifest: {},
    identity: { head: f.identity.head, grantId: "grant-1" },
    charter: "functional-feed",
    helperHashes: Object.fromEntries(
      names.map((name) => [name, f.hash(fs.readFileSync(path.join(root, name), "utf8"))])
    ),
  };
  fs.mkdirSync(setup.source);
  fs.mkdirSync(setup.output);
  fs.writeFileSync(path.join(dir, "setup.json"), JSON.stringify(setup));
  const result = spawnSync(
    process.execPath,
    [broker, dir, f.hash(fs.readFileSync(broker, "utf8")), f.hash("wrong setup bytes")],
    {
      input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n",
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    }
  );
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.includes("serverInfo"), false);
});
test("review: prepared helper hashes cover broker transitive dependencies", () => {
  const hashes = require("../factory/discovery-worker.cjs").runtimeHelperHashes();
  assert.ok(Object.hasOwn(hashes, "review-quality.cjs"));
  assert.ok(Object.hasOwn(hashes, "active-tickets.cjs"));
});
