const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { performance } = require("node:perf_hooks"),
  { randomUUID } = require("node:crypto");
const c = require("./lifecycle-contract.cjs"),
  authority = require("./runtime-authority.cjs"),
  roles = require("./role-policy.cjs");
const { secretLike } = require("./artifacts.cjs"),
  { scanFiles } = require("./secret-scan.cjs"),
  { assertZeroCostConfig } = require("./cost-guard.cjs"),
  { normalizeUsage, identity, TOKEN_KEYS } = require("./usage-receipts.cjs");
const RUNTIME = "factory-supervisor-sdk@0.3.322";
const CAPABILITY_FIELDS = [
  "version",
  "runtime",
  "verified",
  "helperCoverage",
  "maxInflight",
  "interruptionVerified",
  "checkpointVerified",
  "resetSignalVerified",
  "evidenceDigest",
  "controllerVersion",
  "sdkLockDigest",
  "roles",
];
function validateCapability(value, role) {
  if (
    !c.exact(value, CAPABILITY_FIELDS) ||
    value.version !== 1 ||
    value.runtime !== RUNTIME ||
    value.verified !== true ||
    value.helperCoverage !== "complete" ||
    ["interruptionVerified", "checkpointVerified", "resetSignalVerified"].some(
      (k) => value[k] !== true
    ) ||
    !c.stringMatch(c.DIGEST, value.evidenceDigest) ||
    value.controllerVersion !== authority.controllerVersion() ||
    value.sdkLockDigest !== authority.sdkLockDigest() ||
    !Array.isArray(value.roles) ||
    new Set(value.roles).size !== value.roles.length ||
    value.roles.some((r) => !["code", "review", "plan", "discover"].includes(r)) ||
    (role && !value.roles.includes(role))
  )
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
  c.validateResources(value.maxInflight);
  if (["inputTokens", "outputTokens", "runnerMs"].some((k) => value.maxInflight[k] === 0))
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
}
function validateGrant(value, role, toolPolicy) {
  if (
    !c.exact(value, [
      "id",
      "lifecycleId",
      "role",
      "head",
      "policyId",
      "reserved",
      "identity",
      "controllerVersion",
      "acceptanceDigest",
      "toolPolicyDigest",
    ]) ||
    !c.stringMatch(c.MUTATION, value.id) ||
    !c.stringMatch(c.ID, value.lifecycleId) ||
    !c.stringMatch(c.SHA, value.head) ||
    !c.stringMatch(c.DIGEST, value.policyId) ||
    value.role !== role ||
    !["code", "review", "plan", "discover"].includes(role) ||
    value.controllerVersion !== authority.controllerVersion() ||
    !c.stringMatch(c.DIGEST, value.acceptanceDigest) ||
    value.toolPolicyDigest !== c.hash(toolPolicy)
  )
    c.fail("HOLD_GRANT_IDENTITY", "HOLD_GRANT_IDENTITY");
  c.validateResources(value.reserved);
  identity(value.identity);
  if (value.head !== value.identity.head) c.fail("HOLD_GRANT_IDENTITY", "HOLD_GRANT_IDENTITY");
}
function includedEnvironment(env, directory) {
  const child = {};
  for (const key of [
    "PATH",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "CLAUDE_CODE_OAUTH_TOKEN",
  ])
    if (typeof env[key] === "string") child[key] = env[key];
  return Object.freeze({
    ...child,
    HOME: directory,
    USERPROFILE: directory,
    CLAUDE_CONFIG_DIR: path.join(directory, ".claude"),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
  });
}
function brokerConfiguration(proof, grant) {
  if (
    !c.exact(proof, ["root", "digest"]) ||
    typeof proof.root !== "string" ||
    !path.isAbsolute(proof.root) ||
    !c.stringMatch(c.DIGEST, proof.digest)
  )
    c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  const dir = fs.lstatSync(proof.root),
    file = path.join(proof.root, "setup.json"),
    stat = fs.lstatSync(file);
  if (
    !dir.isDirectory() ||
    dir.isSymbolicLink() ||
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size > 200000
  )
    c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  const text = fs.readFileSync(file, "utf8");
  if (c.hash(text) !== proof.digest) c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  const prepared = JSON.parse(text),
    dc = require("./discovery-contract.cjs"),
    helpers = authority.sourceManifest();
  if (
    !c.exact(prepared.identity, ["head", "grantId"]) ||
    prepared.identity.head !== grant.head ||
    prepared.identity.grantId !== grant.id ||
    prepared.runId !== grant.identity.runId ||
    prepared.runAttempt !== grant.identity.runAttempt ||
    !dc.FUNCTIONAL_CHARTERS.includes(prepared.charter) ||
    !c.record(prepared.manifest) ||
    dc.digest(prepared.manifest) !== prepared.sourceHash ||
    c.json(prepared.helperHashes) !== c.json(helpers)
  )
    c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  return {
    discovery: {
      type: "stdio",
      command: process.execPath,
      args: [
        path.join(__dirname, "discovery-broker.cjs"),
        proof.root,
        helpers["discovery-broker.cjs"],
        proof.digest,
      ],
      env: {},
    },
  };
}
function createRuntime({
  env = process.env,
  services,
  capability = null,
  query,
  production = false,
  restoreCheckpoint,
  discoverySetup,
  onStructuredOutput,
  scanOutput = scanFiles,
  now = Date.now,
  sessionIdFactory = randomUUID,
  elapsedNow = () => performance.now(),
  deadlineTimer = (callback, ms) => {
    const timer = setTimeout(callback, Math.min(ms, 2147483647));
    return () => clearTimeout(timer);
  },
} = {}) {
  async function runIncludedStage(request) {
    const held = (reason) => ({
      status: "held-evidence",
      reason,
      usageComplete: false,
      reservedRetained: true,
    });
    const started = elapsedNow();
    let grant,
      toolPolicy,
      cap,
      initialCost,
      initialEnv,
      initialServices,
      role,
      prompt,
      onReceipt,
      signal,
      checkpoint,
      mcpServers = {},
      mcpTools = [],
      root;
    try {
      ({ role, prompt, onReceipt, signal } = request);
      checkpoint = request.checkpoint ?? null;
      grant = structuredClone(request.grant);
      toolPolicy = structuredClone(request.toolPolicy);
      cap = structuredClone(capability);
      initialEnv = Object.freeze({ ...env });
      initialServices = structuredClone(services);
      if (initialEnv.FACTORY_CLAUDE_RUNTIME !== RUNTIME) return held("HOLD_RUNTIME_CAPABILITY");
      initialCost = assertZeroCostConfig({
        env: initialEnv,
        services: initialServices,
        requiresModel: true,
        now: now(),
      });
      validateCapability(cap, role);
      roles.validateToolPolicy(role, toolPolicy);
      validateGrant(grant, role, toolPolicy);
      if (c.KEYS.some((k) => cap.maxInflight[k] > grant.reserved[k]))
        return held("HOLD_INFLIGHT_RESERVATION");
      // No inline boolean or injected evidence digest can unlock the real SDK.
      // The shipped installed registry is empty; actual strict capability remains unproven.
      if ((production || !query) && !authority.verifyInstalledCapability(cap))
        return held("HOLD_RUNTIME_CAPABILITY");
      if (
        typeof prompt !== "string" ||
        !prompt.trim() ||
        Buffer.byteLength(prompt) > 200000 ||
        typeof onReceipt !== "function"
      )
        return held("HOLD_TOOL_POLICY");
      if (toolPolicy.outputSchema && typeof onStructuredOutput !== "function")
        return held("HOLD_OUTPUT_HANDLER");
      if (role === "discover") {
        mcpServers = brokerConfiguration(discoverySetup, grant);
        mcpTools = require("./discovery-broker.cjs")
          .tools()
          .map((t) => "mcp__discovery__" + t.name);
      }
      root = path.resolve(initialEnv.GITHUB_WORKSPACE || process.cwd());
    } catch (error) {
      return held(
        [
          "PAID_PATH_FORBIDDEN",
          "HOLD_COST_CONFIGURATION",
          "HOLD_RUNTIME_CAPABILITY",
          "HOLD_GRANT_IDENTITY",
          "HOLD_DISCOVERY_BROKER",
          "HOLD_TOOL_POLICY",
        ].includes(error.code)
          ? error.code
          : "HOLD_RUNTIME_CAPABILITY"
      );
    }
    if (signal?.aborted) return held("STOPPED");
    const execution = new AbortController(),
      watchdog = new AbortController();
    let stopReason = null,
      invocation,
      iterator,
      configurationDirectory,
      cancelDeadline;
    const stop = (reason, interruptWaits = false) => {
      stopReason ??= reason;
      execution.abort();
      if (interruptWaits) watchdog.abort();
    };
    const externalStop = () => stop("STOPPED", true);
    signal?.addEventListener("abort", externalStop, { once: true });
    const outcome = (reason) => ({
      status: ["RUN_RESOURCES_EXHAUSTED", "RUNNER_RESOURCES_EXHAUSTED"].includes(reason)
        ? "held-resources"
        : "held-evidence",
      reason,
      usageComplete: false,
      reservedRetained: true,
    });
    const checkTime = () => {
      if (elapsedNow() - started >= grant.reserved.runnerMs)
        stop("RUNNER_RESOURCES_EXHAUSTED", true);
      if (signal?.aborted) externalStop();
    };
    function wait(promise) {
      const pending = Promise.resolve(promise);
      if (watchdog.signal.aborted) {
        pending.catch(() => {});
        return Promise.reject(Error("Stage interrupted"));
      }
      return new Promise((resolve, reject) => {
        const abort = () => {
          cleanup();
          reject(Error("Stage interrupted"));
        };
        const cleanup = () => watchdog.signal.removeEventListener("abort", abort);
        watchdog.signal.addEventListener("abort", abort, { once: true });
        pending.then(
          (value) => {
            cleanup();
            resolve(value);
          },
          (error) => {
            cleanup();
            reject(error);
          }
        );
      });
    }
    try {
      checkTime();
      if (stopReason) return outcome(stopReason);
      cancelDeadline = deadlineTimer(
        () => stop("RUNNER_RESOURCES_EXHAUSTED", true),
        Math.max(1, grant.reserved.runnerMs - (elapsedNow() - started))
      );
      if (role === "review") checkpoint = null;
      if (checkpoint !== null) {
        if (role !== "code" || typeof restoreCheckpoint !== "function")
          return held("CHECKPOINT_UNTRUSTED");
        let restored;
        try {
          restored = await wait(restoreCheckpoint(checkpoint, structuredClone(grant)));
        } catch {
          if (stopReason) return outcome(stopReason);
          return held("CHECKPOINT_UNTRUSTED");
        }
        if (restored?.ok !== true) return held("CHECKPOINT_UNTRUSTED");
      }
      checkTime();
      if (stopReason) return outcome(stopReason);
      const execute =
        query ||
        (await wait(import("./runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")))
          .query;
      checkTime();
      if (stopReason) return outcome(stopReason);
      configurationDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "factory-model-config-"));
      fs.mkdirSync(path.join(configurationDirectory, ".claude"), { mode: 0o700 });
      // Snapshot and validate the exact credential/config actually handed to the child,
      // after every async preparation/import. No further await precedes construction.
      const launchEnv = Object.freeze({ ...env }),
        launchServices = structuredClone(services);
      let boundaryCost;
      try {
        boundaryCost = assertZeroCostConfig({
          env: launchEnv,
          services: launchServices,
          requiresModel: true,
          now: now(),
        });
      } catch (error) {
        return held(error.code || "HOLD_COST_CONFIGURATION");
      }
      if (
        launchEnv.CLAUDE_CODE_OAUTH_TOKEN !== initialEnv.CLAUDE_CODE_OAUTH_TOKEN ||
        boundaryCost.policyDigest !== initialCost.policyDigest
      )
        return held("HOLD_COST_CONFIGURATION");
      validateCapability(cap, role);
      validateGrant(grant, role, toolPolicy);
      if ((production || !query) && !authority.verifyInstalledCapability(cap))
        return held("HOLD_RUNTIME_CAPABILITY");
      checkTime();
      if (stopReason) return outcome(stopReason);
      const sessionId = sessionIdFactory();
      if (
        typeof sessionId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sessionId)
      )
        return held("HOLD_RUNTIME_CAPABILITY");
      const seen = new Map(),
        totals = {},
        epoch = c.hash(randomUUID());
      invocation = execute({
        prompt,
        checkpoint: null,
        options: {
          model: "claude-sonnet-5",
          sessionId,
          env: includedEnvironment(launchEnv, configurationDirectory),
          persistSession: false,
          settingSources: [],
          settings: { disableAllHooks: true, enableAllProjectMcpServers: false },
          extraArgs: {
            restricted: null,
            ...(role === "discover" ? {} : { "safe-mode": null }),
            "disable-slash-commands": null,
            "strict-mcp-config": null,
          },
          mcpServers,
          cwd: root,
          ...(toolPolicy.outputSchema
            ? {
                outputFormat: {
                  type: "json_schema",
                  schema: structuredClone(toolPolicy.outputSchema),
                },
              }
            : {}),
          tools: [...toolPolicy.tools],
          allowedTools: [...roles.allowedRules(toolPolicy), ...mcpTools],
          disallowedTools: [
            "Bash",
            "PowerShell",
            "Agent",
            "Task",
            "WebFetch",
            "WebSearch",
            "NotebookEdit",
          ],
          permissionMode: "dontAsk",
          abortController: execution,
          canUseTool: async (name, input) =>
            mcpTools.includes(name) ||
            (toolPolicy.tools.includes(name) &&
              (!["Edit", "Write"].includes(name) ||
                roles.editablePath(root, input?.file_path, toolPolicy)))
              ? { behavior: "allow" }
              : { behavior: "deny", message: "Tool outside trusted role policy" },
        },
      });
      iterator = invocation[Symbol.asyncIterator]();
      for (;;) {
        checkTime();
        if (stopReason) return outcome(stopReason);
        const item = await wait(iterator.next());
        checkTime();
        if (stopReason) return outcome(stopReason);
        if (item.done) return held("USAGE_INCOMPLETE");
        const event = item.value;
        if (event?.type === "conversation_reset" || event?.subtype === "conversation_reset") {
          stop("USAGE_SCOPE_RESET");
          return held("USAGE_SCOPE_RESET");
        }
        if (event?.session_id !== sessionId) {
          stop("HOLD_USAGE_SCOPE");
          return held("HOLD_USAGE_SCOPE");
        }
        if (event.type === "system" && event.subtype === "api_retry") {
          stop(event.error_status === 429 ? "QUOTA_RESET_UNKNOWN" : "SDK_RETRY_PENDING");
          return event.error_status === 429
            ? {
                status: "waiting-provider",
                reason: "QUOTA_RESET_UNKNOWN",
                nextEligibleAt: null,
                usageComplete: false,
                reservedRetained: true,
              }
            : held("SDK_RETRY_PENDING");
        }
        if (event.type === "rate_limit_event") {
          const info = event.rate_limit_info;
          if (
            info?.overageEnabled === true ||
            info?.isUsingOverage === true ||
            info?.overageInUse === true ||
            info?.rateLimitType === "overage"
          ) {
            stop("PAID_PATH_FORBIDDEN");
            return held("PAID_PATH_FORBIDDEN");
          }
          if (info?.status === "rejected") {
            const applicable = ["five_hour", "seven_day", "seven_day_sonnet"].includes(
                info.rateLimitType
              ),
              milliseconds = Number.isSafeInteger(info.resetsAt) ? info.resetsAt * 1000 : NaN;
            const reset =
              applicable &&
              Number.isSafeInteger(milliseconds) &&
              milliseconds > now() &&
              milliseconds <= 8640000000000000
                ? new Date(milliseconds).toISOString()
                : null;
            stop("PROVIDER_QUOTA_EXHAUSTED");
            return {
              status: "waiting-provider",
              reason: reset ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN",
              nextEligibleAt: reset,
              usageComplete: false,
              reservedRetained: true,
            };
          }
          continue;
        }
        if (!["assistant", "result"].includes(event.type)) continue;
        const receipt = normalizeUsage({
          event,
          scope: { ...grant, sessionId, usageEpoch: epoch, helperCoverage: cap.helperCoverage },
          seen,
        });
        if (receipt.duplicate) continue;
        for (const [key, value] of Object.entries(receipt.delta))
          totals[key] = (totals[key] ?? 0) + value;
        const terminal = event.type === "result",
          success =
            terminal && event.subtype === "success" && event.is_error === false && receipt.complete;
        const overrun = Object.entries(totals).some(([key, value]) => value > grant.reserved[key]);
        const remainingBound =
          TOKEN_KEYS.some(
            (key) => grant.reserved[key] - (totals[key] ?? 0) < cap.maxInflight[key]
          ) || grant.reserved.runnerMs - (elapsedNow() - started) < cap.maxInflight.runnerMs;
        if (overrun || (!terminal && remainingBound)) stop("RUN_RESOURCES_EXHAUSTED");
        if (terminal && event.is_error) stop("MODEL_STAGE_FAILED");
        // Stop the SDK before an async persistence callback can permit more work.
        // Persist known usage even when no more provider work is eligible.
        await wait(
          onReceipt({
            ...receipt,
            values: structuredClone(receipt.delta),
            accounting: "delta",
            observedAt: new Date(now()).toISOString(),
            policyDigest: boundaryCost.policyDigest,
          })
        );
        checkTime();
        if (stopReason) return outcome(stopReason);
        if (!terminal) continue;
        if (!success) return held("USAGE_INCOMPLETE");
        if (toolPolicy.outputSchema) {
          if (
            !c.record(event.structured_output) ||
            Buffer.byteLength(c.json(event.structured_output)) > 250000 ||
            secretLike(c.json(event.structured_output))
          )
            return held("HOLD_OUTPUT_EVIDENCE");
          const scan = await wait(
            scanOutput([
              { path: "structured-result.json", content: c.json(event.structured_output) },
            ])
          );
          checkTime();
          if (stopReason) return outcome(stopReason);
          if (scan?.clean !== true) return held("HOLD_OUTPUT_EVIDENCE");
          await wait(onStructuredOutput(structuredClone(event.structured_output)));
          checkTime();
          if (stopReason) return outcome(stopReason);
        }
        return { status: "completed", usageComplete: true, reservedRetained: true };
      }
    } catch {
      return stopReason ? outcome(stopReason) : held("USAGE_INCOMPLETE");
    } finally {
      cancelDeadline?.();
      signal?.removeEventListener("abort", externalStop);
      execution.abort();
      watchdog.abort();
      try {
        invocation?.close?.();
        const returning = iterator?.return?.();
        returning?.catch?.(() => {});
        if (configurationDirectory) {
          const target = path.resolve(configurationDirectory),
            temporaryRoot = path.resolve(os.tmpdir()) + path.sep;
          if (
            !target.startsWith(temporaryRoot) ||
            !path.basename(target).startsWith("factory-model-config-")
          )
            c.fail("Unsafe runtime cleanup target");
          fs.rmSync(target, { recursive: true, force: true });
        }
      } catch {
        return held("HOLD_RUNTIME_CLEANUP");
      }
    }
  }
  return { runIncludedStage };
}
function capabilityStatus() {
  return {
    version: 1,
    runtime: RUNTIME,
    verified: false,
    reason: "HOLD_RUNTIME_CAPABILITY",
    helperCoverage: "unknown",
    maxInflight: null,
    modelCalls: 0,
  };
}
async function runIncludedStage(request, dependencies = {}) {
  return createRuntime(dependencies).runIncludedStage(request);
}
function main(env = process.env, args = process.argv.slice(2)) {
  if (args.length !== 1 || args[0] !== "capability")
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
  const status = capabilityStatus();
  if (env.GITHUB_OUTPUT)
    fs.appendFileSync(
      env.GITHUB_OUTPUT,
      "runtimeVerified=false\nruntimeReason=HOLD_RUNTIME_CAPABILITY\n"
    );
  console.log(JSON.stringify(status));
  return status;
}
if (require.main === module) {
  try {
    main();
  } catch {
    console.error("HOLD_RUNTIME_CAPABILITY");
    process.exitCode = 1;
  }
}
module.exports = {
  createRuntime,
  runIncludedStage,
  RUNTIME,
  includedEnvironment,
  validateCapability,
  capabilityStatus,
  main,
};
