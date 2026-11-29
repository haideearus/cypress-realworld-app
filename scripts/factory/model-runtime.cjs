const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { secretLike } = require("./artifacts.cjs");
const { scanFiles } = require("./secret-scan.cjs");
const { randomUUID } = require("node:crypto");
const c = require("./lifecycle-contract.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { normalizeUsage, identity } = require("./usage-receipts.cjs");
const RUNTIME = "factory-supervisor-sdk@0.3.322";
const TOOLS = new Set(["Read", "Glob", "Grep", "Edit", "Write"]);
function validateCapability(capability) {
  if (
    !c.exact(capability, [
      "version",
      "runtime",
      "verified",
      "helperCoverage",
      "maxInflight",
      "interruptionVerified",
      "checkpointVerified",
      "resetSignalVerified",
      "evidenceDigest",
    ]) ||
    capability.version !== 1 ||
    capability.runtime !== RUNTIME ||
    capability.verified !== true ||
    capability.helperCoverage !== "complete" ||
    ["interruptionVerified", "checkpointVerified", "resetSignalVerified"].some(
      (k) => capability[k] !== true
    ) ||
    !c.stringMatch(c.DIGEST, capability.evidenceDigest)
  )
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
  c.validateResources(capability.maxInflight);
  if (["inputTokens", "outputTokens", "runnerMs"].some((k) => capability.maxInflight[k] === 0))
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
}
function validateGrant(grant, role) {
  if (
    !c.exact(grant, ["id", "lifecycleId", "role", "head", "policyId", "reserved", "identity"]) ||
    !c.stringMatch(c.MUTATION, grant.id) ||
    !c.stringMatch(c.ID, grant.lifecycleId) ||
    !c.stringMatch(c.SHA, grant.head) ||
    !c.stringMatch(c.DIGEST, grant.policyId) ||
    grant.role !== role ||
    !["code", "review", "plan", "discover"].includes(role)
  )
    c.fail("HOLD_GRANT_IDENTITY", "HOLD_GRANT_IDENTITY");
  c.validateResources(grant.reserved);
  identity(grant.identity);
  if (grant.head !== grant.identity.head) c.fail("HOLD_GRANT_IDENTITY", "HOLD_GRANT_IDENTITY");
}
function includedEnvironment(env, configurationDirectory) {
  const child = {};
  for (const key of [
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "CLAUDE_CODE_OAUTH_TOKEN",
  ])
    if (typeof env[key] === "string") child[key] = env[key];
  return {
    ...child,
    HOME: configurationDirectory,
    USERPROFILE: configurationDirectory,
    CLAUDE_CONFIG_DIR: path.join(configurationDirectory, ".claude"),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
  };
}
const BROKER_HELPERS = Object.freeze([
  "discovery-broker.cjs",
  "discovery-browser.cjs",
  "discovery-sandbox.cjs",
  "discovery-oracles.cjs",
  "discovery-contract.cjs",
  "discovery-evidence.cjs",
  "discovery-functional.cjs",
  "artifacts.cjs",
  "policy.cjs",
]);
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
    dc = require("./discovery-contract.cjs");
  if (
    !c.exact(prepared.identity, ["head", "grantId"]) ||
    prepared.identity.head !== grant.head ||
    prepared.identity.grantId !== grant.id ||
    prepared.runId !== grant.identity.runId ||
    prepared.runAttempt !== grant.identity.runAttempt ||
    !dc.FUNCTIONAL_CHARTERS.includes(prepared.charter) ||
    !c.record(prepared.manifest) ||
    dc.digest(prepared.manifest) !== prepared.sourceHash ||
    !c.exact(prepared.helperHashes, BROKER_HELPERS)
  )
    c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  for (const name of BROKER_HELPERS)
    if (c.hash(fs.readFileSync(path.join(__dirname, name), "utf8")) !== prepared.helperHashes[name])
      c.fail("HOLD_DISCOVERY_BROKER", "HOLD_DISCOVERY_BROKER");
  return {
    discovery: {
      type: "stdio",
      command: process.execPath,
      args: [
        path.join(__dirname, "discovery-broker.cjs"),
        proof.root,
        prepared.helperHashes["discovery-broker.cjs"],
      ],
      env: {},
    },
  };
}
function editablePath(root, target, patterns) {
  if (typeof target !== "string" || !target || /^[~$]/.test(target) || /[\0\r\n]/.test(target))
    return false;
  const resolved = path.resolve(root, target),
    relative = path.relative(root, resolved);
  if (
    !relative ||
    relative.startsWith(".." + path.sep) ||
    relative === ".." ||
    path.isAbsolute(relative)
  )
    return false;
  const canonical = relative.split(path.sep).join("/");
  if (
    !patterns.some((pattern) =>
      pattern.endsWith("/**") ? canonical.startsWith(pattern.slice(0, -2)) : canonical === pattern
    )
  )
    return false;
  for (let cursor = resolved; cursor !== root; cursor = path.dirname(cursor)) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) return false;
  }
  return true;
}
function createRuntime({
  env = process.env,
  services,
  capability = null,
  query,
  restoreCheckpoint,
  discoverySetup,
  onStructuredOutput,
  scanOutput = scanFiles,
  now = Date.now,
} = {}) {
  async function runIncludedStage({
    grant,
    role,
    prompt,
    toolPolicy,
    checkpoint = null,
    onReceipt,
    signal,
  }) {
    const held = (reason) => ({
      status: "held-evidence",
      reason,
      usageComplete: false,
      reservedRetained: true,
    });
    let cost,
      mcpServers = {},
      mcpTools = [],
      root;
    try {
      if (env.FACTORY_CLAUDE_RUNTIME !== RUNTIME) return held("HOLD_RUNTIME_CAPABILITY");
      cost = assertZeroCostConfig({ env, services, requiresModel: true, now: now() });
      validateCapability(capability);
      validateGrant(grant, role);
      if (c.KEYS.some((k) => capability.maxInflight[k] > grant.reserved[k]))
        return held("HOLD_INFLIGHT_RESERVATION");
      if (
        typeof prompt !== "string" ||
        !prompt.trim() ||
        Buffer.byteLength(prompt) > 200000 ||
        typeof onReceipt !== "function" ||
        !c.record(toolPolicy) ||
        Object.keys(toolPolicy).some(
          (k) => !["tools", "editablePaths", "outputSchema", "discoveryMcp"].includes(k)
        ) ||
        !Array.isArray(toolPolicy.tools) ||
        new Set(toolPolicy.tools).size !== toolPolicy.tools.length ||
        toolPolicy.tools.some((t) => !TOOLS.has(t)) ||
        (role !== "code" && toolPolicy.tools.some((t) => ["Edit", "Write"].includes(t)))
      )
        return held("HOLD_TOOL_POLICY");
      if (
        toolPolicy.editablePaths !== undefined &&
        (!Array.isArray(toolPolicy.editablePaths) ||
          toolPolicy.editablePaths.some(
            (p) =>
              typeof p !== "string" ||
              !/^[a-zA-Z0-9_./*-]{1,240}$/.test(p) ||
              p.startsWith("/") ||
              p.split("/").some((part) => part === "..")
          ))
      )
        return held("HOLD_TOOL_POLICY");
      if (
        toolPolicy.outputSchema !== undefined &&
        (!c.record(toolPolicy.outputSchema) ||
          typeof onStructuredOutput !== "function" ||
          Buffer.byteLength(c.json(toolPolicy.outputSchema)) > 24000)
      )
        return held("HOLD_OUTPUT_HANDLER");
      if (toolPolicy.discoveryMcp !== undefined) {
        if (toolPolicy.discoveryMcp !== true || role !== "discover" || toolPolicy.tools.length)
          return held("HOLD_TOOL_POLICY");
        mcpServers = brokerConfiguration(discoverySetup, grant);
        mcpTools = require("./discovery-broker.cjs")
          .tools()
          .map((tool) => "mcp__discovery__" + tool.name);
      }
      root = path.resolve(env.GITHUB_WORKSPACE || process.cwd());
    } catch (error) {
      return held(
        [
          "PAID_PATH_FORBIDDEN",
          "HOLD_COST_CONFIGURATION",
          "HOLD_RUNTIME_CAPABILITY",
          "HOLD_GRANT_IDENTITY",
          "HOLD_DISCOVERY_BROKER",
        ].includes(error.code)
          ? error.code
          : "HOLD_RUNTIME_CAPABILITY"
      );
    }
    if (signal?.aborted) return held("STOPPED");
    if (role === "review") checkpoint = null;
    if (checkpoint !== null) {
      if (role !== "code" || typeof restoreCheckpoint !== "function")
        return held("CHECKPOINT_UNTRUSTED");
      const restored = await restoreCheckpoint(checkpoint, grant);
      if (restored?.ok !== true) return held("CHECKPOINT_UNTRUSTED");
    }
    // Real SDK import is lazy and cannot occur until all private financial and
    // runtime capability gates pass. No general Messages client or provider fallback.
    const controller = new AbortController(),
      abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const seen = new Map(),
      totals = {},
      epoch = randomUUID();
    let sessionId = null,
      complete = false,
      invocation,
      configurationDirectory;
    try {
      if (signal?.aborted) controller.abort();
      if (controller.signal.aborted) return held("STOPPED");
      const execute =
        query ||
        (await import("./runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")).query;
      if (controller.signal.aborted) return held("STOPPED");
      configurationDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "factory-model-config-"));
      fs.mkdirSync(path.join(configurationDirectory, ".claude"), { mode: 0o700 });
      invocation = execute({
        prompt,
        checkpoint: null,
        options: {
          model: "claude-sonnet-5",
          env: includedEnvironment(env, configurationDirectory),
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
          allowedTools: [...toolPolicy.tools, ...mcpTools],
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
          abortController: controller,
          canUseTool: async (name, input) =>
            mcpTools.includes(name) ||
            (TOOLS.has(name) &&
              toolPolicy.tools.includes(name) &&
              (!["Edit", "Write"].includes(name) ||
                editablePath(root, input?.file_path, toolPolicy.editablePaths || [])))
              ? { behavior: "allow" }
              : { behavior: "deny", message: "Tool outside trusted role policy" },
        },
      });
      for await (const event of invocation) {
        if (controller.signal.aborted) return held("STOPPED");
        if (event.type === "rate_limit_event") {
          const info = event.rate_limit_info;
          if (
            info?.overageEnabled === true ||
            info?.isUsingOverage === true ||
            info?.overageInUse === true
          ) {
            controller.abort();
            return held("PAID_PATH_FORBIDDEN");
          }
          if (info?.status === "rejected") {
            controller.abort();
            const reset =
              Number.isSafeInteger(info.resetsAt) &&
              info.resetsAt > 0 &&
              info.resetsAt * 1000 > now()
                ? new Date(info.resetsAt * 1000).toISOString()
                : null;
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
        sessionId ??= event.session_id;
        const receipt = normalizeUsage({
          event,
          scope: {
            ...grant,
            sessionId,
            usageEpoch: c.hash(epoch),
            helperCoverage: capability.helperCoverage,
          },
          seen,
        });
        if (receipt.duplicate) continue;
        for (const [key, value] of Object.entries(receipt.delta))
          totals[key] = (totals[key] || 0) + value;
        await onReceipt({
          ...receipt,
          values: structuredClone(receipt.delta),
          accounting: "delta",
          observedAt: new Date(now()).toISOString(),
          policyDigest: cost.policyDigest,
        });
        complete = receipt.complete;
        if (Object.entries(totals).some(([key, value]) => value > grant.reserved[key])) {
          controller.abort();
          return {
            status: "held-resources",
            reason: "RUN_RESOURCES_EXHAUSTED",
            usageComplete: false,
            reservedRetained: true,
          };
        }
        if (event.type === "result" && toolPolicy.outputSchema) {
          if (
            !c.record(event.structured_output) ||
            Buffer.byteLength(c.json(event.structured_output)) > 250000 ||
            secretLike(c.json(event.structured_output))
          )
            return held("HOLD_OUTPUT_EVIDENCE");
          if (
            (
              await scanOutput([
                { path: "structured-result.json", content: c.json(event.structured_output) },
              ])
            )?.clean !== true
          )
            return held("HOLD_OUTPUT_EVIDENCE");
          await onStructuredOutput(structuredClone(event.structured_output));
        }
        if (event.type === "result" && event.is_error)
          return { ...held("MODEL_STAGE_FAILED"), usageComplete: complete, reservedRetained: true };
      }
      return complete
        ? { status: "completed", usageComplete: true, reservedRetained: true }
        : { ...held("USAGE_INCOMPLETE") };
    } catch {
      controller.abort();
      return held("USAGE_INCOMPLETE");
    } finally {
      signal?.removeEventListener("abort", abort);
      controller.abort();
      try {
        invocation?.close?.();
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
  // This is a source readiness declaration, never a capacity or model probe.
  // No live receipt establishing helper coverage and an in-flight bound exists.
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
