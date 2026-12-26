const test = require("node:test"),
  assert = require("node:assert/strict");
const f = require("./helpers/runtime-fixture.cjs");

test("the runtime status reports qualified ticket roles and rejects stale or partial evidence", () => {
  const { capabilityStatus } = require("../factory/model-runtime.cjs");
  assert.equal(capabilityStatus(() => null).verified, false);

  const qualified = f.capability({ roles: ["code", "review"] });
  assert.deepEqual(capabilityStatus(() => qualified), {
    version: 2,
    runtime: qualified.runtime,
    verified: true,
    reason: "READY",
    roles: { code: true, review: true },
    helperCoverage: qualified.helperCoverage,
    enforcement: "runner-time",
    cleanupReserveMs: qualified.cleanupReserveMs,
    modelCalls: 0,
  });

  const codeOnly = f.capability({ roles: ["code"] });
  assert.deepEqual(capabilityStatus(() => codeOnly).roles, { code: true, review: false });
  assert.equal(capabilityStatus(() => codeOnly).reason, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(capabilityStatus(() => ({ ...qualified, controllerVersion: "0".repeat(64) })).verified, false);
  assert.equal(capabilityStatus(() => ({ ...qualified, resetSignalVerified: false })).verified, false);
});

function setup(options = {}) {
  let calls = 0,
    last;
  const receipts = [];
  const query =
    options.query ||
    async function* (request) {
      calls++;
      last = request;
      yield f.assistant("m1", 3);
      yield f.result(3);
    };
  const runtime = require("../factory/model-runtime.cjs").createRuntime({
    ...f.cost(),
    capability: f.capability(),
    sessionIdFactory: () => f.sessionId,
    elapsedNow: () => 0,
    onStructuredOutput: async () => {},
    query,
    scanOutput: async () => ({ clean: true }),
    now: () => Date.parse("2026-11-29T18:00:00.000Z"),
    ...options,
  });
  return {
    runtime,
    receipts,
    calls: () => calls,
    last: () => last,
    run: (args = {}) => {
      const role = args.role || "code",
        policy = args.toolPolicy || f.toolPolicy(role);
      return runtime.runIncludedStage({
        grant: f.grant(role, policy),
        role,
        prompt: "Repair the synthetic fixture",
        checkpoint: null,
        onReceipt: async (receipt) => receipts.push(receipt),
        ...args,
        toolPolicy: policy,
      });
    },
  };
}
test("the Claude SDK gets only this job's reserved allowance minus response headroom", async () => {
  let invocation;
  const s = setup({
    async *query(request) {
      invocation = request;
      yield f.assistant("m1", 3);
      yield f.result(3, { total_cost_usd: 0.21 });
    },
  });
  const result = await s.run({ grant: { ...f.grant("code", f.toolPolicy("code")), claudeUsageMicroUsd: 500000 } });
  assert.equal(result.status, "completed");
  assert.equal(invocation.options.maxBudgetUsd, 0.45);
  assert.equal(s.receipts.at(-1).estimatedUsageMicroUsd, 210000);
});

test("a Claude budget stop retains the terminal usage estimate", async () => {
  const s = setup({
    async *query() {
      yield f.assistant("m1", 3);
      yield { ...f.result(3), subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.51 };
    },
  });
  const result = await s.run({ grant: { ...f.grant("code", f.toolPolicy("code")), claudeUsageMicroUsd: 500000 } });
  assert.equal(result.reason, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(s.receipts.at(-1).estimatedUsageMicroUsd, 510000);
});

test("a known Claude overrun stops even when the SDK token result is partial", async () => {
  const s = setup({
    async *query() {
      yield f.assistant("m1", 3);
      yield f.result(3, { modelUsage: {}, total_cost_usd: 0.51 });
    },
  });
  const result = await s.run({ grant: { ...f.grant("code", f.toolPolicy("code")), claudeUsageMicroUsd: 500000 } });
  assert.equal(result.reason, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(s.receipts.at(-1).reportedComplete, false);
  assert.equal(s.receipts.at(-1).estimatedUsageMicroUsd, 510000);
});

test("production holds old grants before any model call when the run has no Claude allowance", async () => {
  const s = setup({ production: true });
  assert.equal((await s.run()).reason, "HOLD_CLAUDE_RUN_BUDGET_MIGRATION");
  assert.equal(s.calls(), 0);
});

test("paid paths, missing capability or malformed grant hold before provider construction", async () => {
  for (const options of [
    { capability: f.capability({ verified: false }) },
    { capability: f.capability({ cleanupReserveMs: null }) },
    { ...f.cost(), env: { ...f.cost().env, ANTHROPIC_API_KEY: "fixture-only-forbidden" } },
  ]) {
    const s = setup(options);
    const result = await s.run();
    assert.equal(s.calls(), 0);
    assert.match(result.reason, /HOLD|PAID/);
    assert.equal(result.reservedRetained, true);
  }
  const s = setup();
  const result = await s.run({ grant: { ...f.grant(), reserved: {} } });
  assert.equal(s.calls(), 0);
  assert.equal(result.reservedRetained, true);
});
test("actual credential is checked before launch and only included authentication reaches the child", async () => {
  const s = setup();
  const result = await s.run();
  assert.equal(result.status, "completed");
  assert.equal(result.usageComplete, true);
  const options = s.last().options;
  assert.equal(options.env.GH_TOKEN, undefined);
  assert.equal(options.env.RENDER_DEPLOY_HOOK, undefined);
  assert.equal(options.env.CLAUDE_CODE_OAUTH_TOKEN, f.cost().env.CLAUDE_CODE_OAUTH_TOKEN);
  assert.equal(options.maxBudgetUsd, undefined);
  assert.equal(options.resume, undefined);
  const rotated = setup({
    ...f.cost(),
    env: { ...f.cost().env, CLAUDE_CODE_OAUTH_TOKEN: "different-fixture" },
  });
  assert.match((await rotated.run()).reason, /HOLD_COST/);
  assert.equal(rotated.calls(), 0);
  assert.equal(
    s.receipts.some((x) => JSON.stringify(x).includes("private model text")),
    false
  );
});
test("review_never_receives_coder_session or checkpoint", async () => {
  let restored = 0;
  const s = setup({
    codeRecovery: async () => {
      restored++;
    },
  });
  await s.run({
    role: "review",
    grant: f.grant("review", { tools: ["Read", "Glob", "Grep"] }),
    checkpoint: { sessionId: "coder-private", digest: f.hash("coder checkpoint") },
    toolPolicy: { tools: ["Read", "Glob", "Grep"] },
  });
  assert.equal(restored, 0);
  assert.equal(s.last().checkpoint, null);
  assert.equal(s.last().options.resume, undefined);
  assert.equal(s.last().options.forkSession, undefined);
});
test("an included subscription window is observed without creating a wait, a retry, or usage", async () => {
  const grant = { ...f.grant(), claudeUsageMicroUsd: 900000 };
  const resetsAt = Date.parse("2026-11-29T19:00:00Z") / 1000;
  const sdkWindow = {
    type: "rate_limit_event",
    uuid: "99111111-1111-4111-8111-111111111111",
    session_id: f.sessionId,
    rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", resetsAt,
      overageEnabled: false, isUsingOverage: false, utilization: 0.8, private: "private account details" },
  };
  const s = setup({
    async *query() {
      yield sdkWindow;
      yield sdkWindow;
      yield f.result(3, { total_cost_usd: 0.12 });
    },
  });
  const result = await s.run({ grant });
  assert.equal(result.status, "completed");
  assert.equal(s.receipts.length, 1);
  assert.equal(require("../factory/model-runtime.cjs").readProviderWait(result), null);
  const c = require("../factory/lifecycle-contract.cjs");
  const window = result.includedWindow;
  assert.equal(window.sessionId, s.receipts[0].sessionId);
  assert.equal(window.scope, "five_hour");
  assert.equal(window.status, "allowed_warning");
  assert.equal(window.resetAt, "2026-11-29T19:00:00.000Z");
  assert.equal(window.observedAt, "2026-11-29T18:00:00.000Z");
  assert.match(window.eventDigest, c.DIGEST);
  assert.doesNotMatch(JSON.stringify(window), /private|utilization|99111111/);
  assert.equal(result.nextEligibleAt, undefined);
});

test("inapplicable windows, invalid times and paid buckets never become included reset evidence", async () => {
  const grant = { ...f.grant(), claudeUsageMicroUsd: 900000 };
  const resetsAt = Date.parse("2026-11-29T19:00:00Z") / 1000;
  const s = setup({
    async *query() {
      for (const other of [
        { rateLimitType: "unknown" }, { rateLimitType: "seven_day_opus" },
        { resetsAt: 0 }, { resetsAt: resetsAt - 3600 }, { resetsAt: resetsAt * 1000 },
        { resetsAt: "future" }, { status: "unknown" }, { limitScope: "group_pool" },
        { overageStatus: "allowed" }, { errorCode: "unexpected" },
      ]) {
        yield { type: "rate_limit_event", session_id: f.sessionId,
          uuid: "99111111-1111-4111-8111-111111111111",
          rate_limit_info: { status: "allowed", resetsAt, rateLimitType: "five_hour", ...other } };
      }
      yield f.result(3, { total_cost_usd: 0.12 });
    },
  });
  const reported = await s.run({ grant });
  assert.equal(reported.status, "completed");
  assert.equal(reported.includedWindow, undefined);
});

test("provider rejection retains reservation and uses only an actual trusted reset timestamp", async () => {
  for (const resetsAt of [undefined, 1796068800]) {
    const s = setup({
      query: async function* () {
        yield {
          type: "rate_limit_event",
          uuid: "quota",
          session_id: f.sessionId,
          rate_limit_info: {
            status: "rejected",
            rateLimitType: "seven_day",
            ...(resetsAt === undefined ? {} : { resetsAt }),
          },
        };
      },
    });
    const result = await s.run();
    assert.equal(result.status, "waiting-provider");
    assert.equal(result.reservedRetained, true);
    assert.equal(
      result.nextEligibleAt,
      resetsAt === undefined ? null : new Date(resetsAt * 1000).toISOString()
    );
  }
});
test("rate wait safely handles unsupported buckets, malformed dates and paid capacity signals", async () => {
  for (const [info, expected] of [
    [{ rateLimitType: "seven_day_opus", resetsAt: 1796068800 }, "QUOTA_RESET_UNKNOWN"],
    [{ rateLimitType: "seven_day", resetsAt: 8640000000000 }, "QUOTA_RESET_UNKNOWN"],
    [{ rateLimitType: "seven_day_overage_included" }, "PAID_PATH_FORBIDDEN"],
    [{ rateLimitType: "seven_day", errorCode: "credits_required" }, "PAID_PATH_FORBIDDEN"],
  ]) {
    const s = setup({
      query: async function* () {
        yield {
          type: "rate_limit_event",
          uuid: "quota",
          session_id: f.sessionId,
          rate_limit_info: { status: "rejected", ...info },
        };
      },
    });
    const result = await s.run();
    assert.equal(result.reason, expected);
    assert.equal(result.nextEligibleAt ?? null, null);
    const evidence = require("../factory/model-runtime.cjs").readProviderWait(result);
    assert.equal(Boolean(evidence), expected === "QUOTA_RESET_UNKNOWN");
    if (evidence) assert.equal(evidence.resetAt, null);
  }
});

test("interruption_retains_unknown_usage and never buys fallback or retries internally", async () => {
  let calls = 0;
  const s = setup({
    query: async function* () {
      calls++;
      yield f.assistant("m1", 2);
      throw Error("private failure text");
    },
  });
  const result = await s.run();
  assert.equal(result.usageComplete, false);
  assert.equal(result.reservedRetained, true);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(result).includes("private failure text"), false);
  const controller = new AbortController();
  controller.abort();
  const cancelled = setup();
  assert.equal((await cancelled.run({ signal: controller.signal })).reservedRetained, true);
  assert.equal(cancelled.calls(), 0);
});

test("trusted tools lock pins official SDK integrity and zero-capability execution remains held", async () => {
  const path = require("node:path"),
    fs = require("node:fs");
  const root = path.join(__dirname, "../factory/runtime-tools");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  assert.equal(pkg.dependencies["@anthropic-ai/claude-agent-sdk"], "0.3.322");
  assert.equal(
    lock.packages["node_modules/@anthropic-ai/claude-agent-sdk"].integrity,
    "sha512-r88ij7R3SPV2j3BtFuavgrbWZNE8SVVS42AOQ1KxlS+QnSwNNnUhmVXV3Es2dniZySBYX8ENebL43ffhiB0azw=="
  );
  const s = setup({ capability: f.capability({ cleanupReserveMs: 0 }) });
  assert.match((await s.run()).reason, /HOLD/);
  assert.equal(s.calls(), 0);
});
test("model uses a fresh private configuration directory and duplicate receipts are emitted once", async () => {
  const s = setup({
    query: async function* (request) {
      assert.match(request.options.env.CLAUDE_CONFIG_DIR, /factory-model-config-/);
      assert.notEqual(request.options.env.HOME, process.env.USERPROFILE);
      yield f.assistant("m1", 3);
      yield f.result(3);
      yield f.result(3);
    },
  });
  const result = await s.run();
  assert.equal(result.status, "completed");
  assert.equal(s.receipts.length, 2);
});

test("zero measured cleanup reserve is missing capability, never permission to start", async () => {
  const s = setup({ capability: f.capability({ cleanupReserveMs: 0 }) });
  assert.match((await s.run()).reason, /HOLD/);
  assert.equal(s.calls(), 0);
});
test("duplicate final events cannot publish conflicting delta receipts under the same event ID", async () => {
  const s = setup({
    query: async function* () {
      yield f.assistant("m1", 3);
      yield f.result(3);
      yield f.result(3);
    },
  });
  await s.run();
  assert.equal(s.receipts.length, 2);
});

test("complete token receipt does not release unmeasured runner allocation", async () => {
  const s = setup();
  const result = await s.run();
  assert.equal(result.usageComplete, true);
  assert.equal(result.reservedRetained, true);
});
test("stop arriving during checkpoint restore prevents launch", async () => {
  const controller = new AbortController();
  const s = setup({
    codeRecovery: async () => {
      controller.abort();
      return { ok: true };
    },
  });
  const result = await s.run({ signal: controller.signal });
  assert.equal(s.calls(), 0);
  assert.equal(result.reason, "STOPPED");
});

test("role builders preserve read-only planning/review and drill-specific edit scope", () => {
  const worker = require("../factory/worker.cjs"),
    planner = require("../factory/feature-planner.cjs"),
    discovery = require("../factory/discovery-worker.cjs");
  const code = worker.runtimeRoleFor({ phase: "code", head: f.identity.head, drill: true });
  assert.deepEqual(code.toolPolicy.tools, ["Read", "Glob", "Grep", "Edit", "Write"]);
  assert.equal(code.toolPolicy.editablePaths.length, 2);
  assert.match(code.prompt, /No commands executed/);
  const review = worker.runtimeRoleFor({ phase: "review", head: f.identity.head });
  assert.deepEqual(review.toolPolicy.tools, ["Read", "Glob", "Grep"]);
  assert.ok(review.toolPolicy.outputSchema);
  const plan = planner.runtimeRoleFor({
    product: { paths: [], excerpts: [] },
    issues: [],
    previous: [],
    week: "2026-11-30",
  });
  assert.deepEqual(plan.toolPolicy.tools, []);
  assert.ok(plan.toolPolicy.outputSchema);
  const sweep = discovery.runtimeRoleFor(
    { head: f.identity.head, grantId: "grant-1" },
    "functional-feed"
  );
  assert.deepEqual(sweep.toolPolicy.tools, []);
  assert.equal(sweep.toolPolicy.discoveryMcp, true);
});
test("write permissions stay within the trusted role's paths and structured results use a private handler", async () => {
  const path = require("node:path");
  let handled = 0;
  const policy = {
    tools: ["Read", "Glob", "Grep", "Edit", "Write"],
    editablePaths: ["src/fixture.ts"],
    outputSchema: {
      type: "object",
      properties: { verdict: { const: "pass" } },
      required: ["verdict"],
    },
  };
  const s = setup({
    onStructuredOutput: async (value) => {
      handled++;
      assert.deepEqual(value, { verdict: "pass" });
    },
    query: async function* (request) {
      assert.equal(
        (await request.options.canUseTool("Write", { file_path: path.resolve("src/fixture.ts") }))
          .behavior,
        "allow"
      );
      for (const target of [
        path.resolve(".github/workflows/ci.yml"),
        path.resolve("AGENTS.md"),
        path.resolve("../outside.ts"),
      ])
        assert.equal(
          (await request.options.canUseTool("Write", { file_path: target })).behavior,
          "deny"
        );
      assert.equal(request.options.outputFormat.type, "json_schema");
      yield f.result(3, { structured_output: { verdict: "pass" } });
    },
  });
  const result = await s.run({ toolPolicy: policy });
  assert.equal(result.status, "completed");
  assert.equal(handled, 1);
  assert.equal(result.structuredOutput, undefined);
});
test("unsupported discovery setup holds before starting any broker or provider", async () => {
  const s = setup();
  const result = await s.run({
    role: "discover",
    grant: f.grant("discover"),
    toolPolicy: { tools: [], discoveryMcp: true },
  });
  assert.equal(s.calls(), 0);
  assert.match(result.reason, /HOLD/);
});

test("pinned discovery broker is bound to this grant with no arbitrary command or inherited credential", async (t) => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "factory-discovery-runtime-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const helperNames = [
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
    identity: { head: f.identity.head, grantId: "grant-1" },
    runId: "100",
    runAttempt: 1,
    charter: "functional-feed",
    manifest: {},
    sourceHash: f.hash("{}"),
    helperHashes: require("../factory/runtime-authority.cjs").sourceManifest(),
  };
  const text = JSON.stringify(setup);
  fs.writeFileSync(path.join(root, "setup.json"), text);
  const s = setupRuntime({
    discoverySetup: { root, digest: f.hash(text) },
    query: async function* (request) {
      const broker = request.options.mcpServers.discovery;
      assert.equal(broker.command, process.execPath);
      assert.match(broker.args[0], /discovery-broker\.cjs$/);
      assert.equal(broker.args[1], root);
      assert.deepEqual(broker.env, {});
      assert.equal(request.options.tools.length, 0);
      assert.equal(
        (await request.options.canUseTool("mcp__discovery__run_batch", {})).behavior,
        "allow"
      );
      assert.equal((await request.options.canUseTool("mcp__evil__run", {})).behavior, "deny");
      yield f.result(3);
    },
  });
  const result = await s.run({
    grant: f.grant("discover"),
    role: "discover",
    toolPolicy: { tools: [], discoveryMcp: true },
  });
  assert.equal(result.status, "completed");
  const wrong = setupRuntime({ discoverySetup: { root, digest: f.hash("tampered") } });
  assert.match(
    (
      await wrong.run({
        grant: f.grant("discover"),
        role: "discover",
        toolPolicy: { tools: [], discoveryMcp: true },
      })
    ).reason,
    /HOLD/
  );
  assert.equal(wrong.calls(), 0);
});
function setupRuntime(options) {
  return setup(options);
}

test("the model-free capability command reflects the installed ticket runtime", () => {
  const fs = require("node:fs"),
    path = require("node:path"),
    { spawnSync } = require("node:child_process");
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, "../factory/model-runtime.cjs"), "capability"],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      windowsHide: true,
    }
  );
  assert.equal(result.status, 0);
  const status = JSON.parse(result.stdout);
  assert.deepEqual(status, require("../factory/model-runtime.cjs").capabilityStatus());
  assert.equal(status.modelCalls, 0);
  for (const name of [
    "factory-model.yml",
    "factory-discovery.yml",
    "factory-features.yml",
    "factory-automatic.yml",
  ]) {
    const text = fs.readFileSync(path.join(__dirname, "../../.github/workflows", name), "utf8");
    assert.match(text, /id: runtime_capability/);
    assert.match(text, /model-runtime\.cjs["']? capability/);
  }
});
test("runtime diagnostics publish only typed stage status, never raw model or account data", () => {
  const summarize = require("../factory/diagnostics.cjs").summarizeStageOutcome;
  const value = summarize({
    status: "waiting-provider",
    reason: "QUOTA_RESET_UNKNOWN",
    usageComplete: false,
    reservedRetained: true,
    nextEligibleAt: null,
    prompt: "private prompt",
    token: "private OAuth",
    error: "private error",
    billing: { credits: 12 },
  });
  assert.deepEqual(value, {
    version: 1,
    status: "waiting-provider",
    reason: "QUOTA_RESET_UNKNOWN",
    usageComplete: false,
    reservedRetained: true,
    nextEligibleAt: null,
  });
  assert.equal(
    JSON.stringify(summarize({ status: "weird", reason: "private" })).includes("private"),
    false
  );
});

test("runner-time mode records tokens beyond the old vector and flags unknown helper usage", async () => {
  const s = setup({ capability: f.capability({ helperCoverage: "unknown" }) });
  const grant = f.grant();
  for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"])
    grant.reserved[field] = 0;
  const result = await s.run({ grant });
  assert.equal(s.calls(), 1);
  assert.equal(result.status, "completed");
  assert.equal(result.usageComplete, false);
  assert.equal(result.reservedRetained, true);
  assert.equal(s.receipts[0].values.inputTokens, 3);
  assert.equal(s.receipts.at(-1).reportedComplete, true);
  assert.equal(s.receipts.at(-1).complete, false);
});

test("the model watchdog leaves the reserved cleanup window before the hard stage ceiling", async () => {
  let watchdogMs;
  const s = setup({
    deadlineTimer: (callback, ms) => {
      watchdogMs = ms;
      return () => {};
    },
  });
  const result = await s.run();
  assert.equal(result.status, "completed");
  assert.equal(watchdogMs, 990);
});

test("a caller supplied checkpoint cannot bypass protected ledger recovery", async () => {
  let restores = 0;
  const s = setup({
    restoreCheckpoint: async () => {
      restores++;
      return { ok: true };
    },
  });
  const result = await s.run({ checkpoint: { digest: f.hash("caller controlled") } });
  assert.equal(result.reason, "CHECKPOINT_UNTRUSTED");
  assert.equal(restores, 0);
  assert.equal(s.calls(), 0);
});
