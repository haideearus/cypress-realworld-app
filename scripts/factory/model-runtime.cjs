const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { performance } = require("node:perf_hooks"),
  { randomUUID } = require("node:crypto");
const c = require("./lifecycle-contract.cjs"),
  authority = require("./runtime-authority.cjs"),
  roles = require("./role-policy.cjs");
const { pilotGrantMatches } = require("./pilot-runtime-scope.cjs");
const { secretLike } = require("./artifacts.cjs"),
  { scanFiles } = require("./secret-scan.cjs"),
  { assertZeroCostConfig } = require("./cost-guard.cjs"),
  { normalizeUsage, identity } = require("./usage-receipts.cjs");
const RUNTIME = "factory-supervisor-sdk@0.3.322";
const providerWaits = new WeakMap();
const profiles = require("./qualification-exercise.cjs");
const { trackCheckpointExit, joined } = require("./sdk-checkpoint-exit.cjs");
// A receipt printed in a job log cannot grant a second launch. The exact
// stopped query and the object from the restore must both still exist here.
const interruptions = new WeakMap();
function redeemInterruption(resume, cap, grant, root, deadline, injected) {
  const exercise = profiles.forIssue(cap?.scope?.issue);
  const prior = interruptions.get(resume?.outcome);
  interruptions.delete(resume?.outcome);
  if (!prior || prior.injected !== injected || prior.deadline !== deadline ||
      prior.policy !== c.hash(cap) || !resume.outcome.continuationReady ||
      prior.grant.claudeUsageMicroUsd !== exercise.firstAllocation(cap.scope) ||
      prior.charged < 1 || prior.charged > exercise.firstAllocation(cap.scope) ||
      c.json(grant) !== c.json({
        ...prior.grant,
        toolPolicyDigest: c.hash(exercise.role(true)),
        claudeUsageMicroUsd: exercise.allowance(cap.scope) - prior.charged,
      })) return false;
  return require("./coding-progress.cjs").takeExerciseCheckout(resume.restored, prior.grant, root);
}

function readProviderWait(outcome) {
  const evidence = providerWaits.get(outcome);
  return evidence ? structuredClone(evidence) : null;
}

// Log only an applicable reset timestamp supplied by the active subscription session.
// An allowed window is evidence of a signal, never proof of rejection or permission to resume.
function applicableWindow(scope, status, observed, reset) {
  const maximum = scope === "five_hour" ? 5 * 3600000 : 7 * 86400000;
  return c.PROVIDER_SCOPES.includes(scope) && ["allowed", "allowed_warning"].includes(status) &&
    Number.isSafeInteger(observed) && Number.isSafeInteger(reset) &&
    reset % 1000 === 0 && reset > observed && reset - observed <= maximum;
}

function readIncludedWindow(event, observed) {
  const info = event.rate_limit_info;
  const reset = Number.isSafeInteger(info?.resetsAt) ? info.resetsAt * 1000 : NaN;
  if (!c.record(info) ||
      !applicableWindow(info.rateLimitType, info.status, observed, reset) ||
      !c.stringMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, event.uuid) ||
      info.limitScope !== undefined || info.errorCode !== undefined ||
      (info.overageStatus !== undefined && info.overageStatus !== "rejected") ||
      [info.overageEnabled, info.isUsingOverage, info.overageInUse].some(value =>
        value !== undefined && value !== false)) return;
  return {
    scope: info.rateLimitType,
    status: info.status,
    observedAt: new Date(observed).toISOString(),
    resetAt: new Date(reset).toISOString(),
    sessionId: c.hash(event.session_id),
    eventDigest: c.hash([event.uuid, event.session_id, info.rateLimitType, info.status, reset]),
  };
}

function validIncludedWindow(value, finals, start, end) {
  if (!c.exact(value, ["scope", "status", "observedAt", "resetAt", "sessionId", "eventDigest"]) ||
      !c.stringMatch(c.DIGEST, value.eventDigest) || !c.stringMatch(c.DIGEST, value.sessionId) ||
      !c.isCanonicalDate(value.observedAt) || !c.isCanonicalDate(value.resetAt)) return false;
  const observed = Date.parse(value.observedAt);
  const index = finals.findIndex(row => row?.sessionId === value.sessionId);
  return index >= 0 && finals[index].reportedComplete === true &&
    observed >= (index ? Date.parse(finals[index - 1].observedAt) : start) &&
    observed <= Math.min(end, Date.parse(finals[index].observedAt)) &&
    applicableWindow(value.scope, value.status, observed, Date.parse(value.resetAt));
}

function providerWaitOutcome({ grant, scope, source, observed, reset }) {
  const result = Object.freeze({
    status: "waiting-provider",
    reason: reset ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN",
    nextEligibleAt: reset,
    usageComplete: false,
    reservedRetained: true,
  });
  providerWaits.set(result, {
    lifecycleId: grant.lifecycleId,
    grantId: grant.id,
    head: grant.head,
    phase: grant.role,
    policyId: grant.policyId,
    criteriaHash: grant.acceptanceDigest,
    identity: structuredClone(grant.identity),
    controllerVersion: grant.controllerVersion,
    toolPolicyDigest: grant.toolPolicyDigest,
    scope,
    source,
    observedAt: new Date(observed).toISOString(),
    resetAt: reset,
  });
  return result;
}

const CAPABILITY_FIELDS = [
  "version",
  "runtime",
  "verified",
  "helperCoverage",
  "cleanupReserveMs",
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
    value.version !== 2 ||
    value.runtime !== RUNTIME ||
    value.verified !== true ||
    !["complete", "unknown"].includes(value.helperCoverage) ||
    !Number.isSafeInteger(value.cleanupReserveMs) ||
    value.cleanupReserveMs <= 0 ||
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
}
function verifyPilotLaunch(original, capability, role, grant, env, cost, now) {
  if (!pilotGrantMatches(capability, role, grant, env, cost.policyDigest, now))
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
  const { issue, criteriaHash, policyId } = capability.scope;
  const installed = authority.installedPilotCapability(role, {
    issue,
    criteriaHash,
    policyId,
    now,
  });
  if (!installed && require("./pilot-stage.cjs").matchesRenewedLaunch(original, capability, grant, env, now)) return;
  if (!installed || c.json(installed) !== c.json(capability))
    c.fail("HOLD_RUNTIME_CAPABILITY", "HOLD_RUNTIME_CAPABILITY");
}
function reservePilotLaunchWitness(env, grant, resumed) {
  try {
    const root = env.RUNNER_TEMP || "";
    if (!path.isAbsolute(root) || !fs.lstatSync(root).isDirectory()) return false;
    const { runId, runAttempt, jobId, workflowSha } = grant.identity;
    const key = c.hash([grant.lifecycleId, grant.id, runId, runAttempt, jobId, workflowSha]);
    const marker = path.join(root, "factory-first-pass-launch-" + key);
    if (resumed && !fs.lstatSync(marker).isFile()) return false;
    fs.writeFileSync(resumed ? marker + ".checkpoint" : marker, "", {
      flag: "wx",
      mode: 0o600,
    });
    return true;
  } catch (error) {
    return error?.code === "EEXIST" ? "used" : false;
  }
}
function validateGrant(value, role, toolPolicy) {
  const usageBudget = Object.hasOwn(value ?? {}, "claudeUsageMicroUsd");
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
      ...(usageBudget ? ["claudeUsageMicroUsd"] : []),
    ]) ||
    !c.stringMatch(c.MUTATION, value.id) ||
    !c.stringMatch(c.ID, value.lifecycleId) ||
    !c.stringMatch(c.SHA, value.head) ||
    !c.stringMatch(c.DIGEST, value.policyId) ||
    value.role !== role ||
    (usageBudget && (!Number.isSafeInteger(value.claudeUsageMicroUsd) ||
      value.claudeUsageMicroUsd < 1 || value.claudeUsageMicroUsd > 1500000)) ||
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
function planScopeReason(grant, week, now) {
  const { validWeek, currentPlanWeek } = require("./feature-contract.cjs");
  if (
    typeof week !== "string" ||
    !validWeek(week) ||
    grant.lifecycleId !== "lc-" + c.hash("plan:" + week)
  )
    return "HOLD_GRANT_IDENTITY";
  return currentPlanWeek("plan:" + week, now) ? null : "WEEKLY_PLAN_WINDOW_CLOSED";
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
// JSON.parse keeps the last value of duplicate keys. Count actual members,
// including escaped keys, before accepting a single bounded review object.
// The ordinary reviewer still applies the full schema and exact-head checks.
function terminalReviewObject(event) {
  const raw = event.result;
  if (event.structured_output !== undefined || typeof raw !== "string" ||
      Buffer.byteLength(raw) > 250000) return null;
  let members = 0, depth = 0, quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ":") members++;
      if ((ch === "[" || ch === "{") && ++depth > 3) return null;
      if (ch === "]" || ch === "}") depth--;
    }
  }
  try {
    const obj = JSON.parse(raw);
    if (!c.record(obj)) return null;
    const pending = [obj];
    while (pending.length) {
      const current = pending.pop();
      if (!Array.isArray(current)) members -= Object.keys(current).length;
      for (const child of Object.values(current))
        if (child !== null && typeof child === "object") pending.push(child);
    }
    return members === 0 ? obj : null;
  } catch {
    return null;
  }
}

function createRuntime({
  env = process.env,
  services,
  capability = null,
  query,
  production = false,
  codeRecovery,
  discoverySetup,
  onStructuredOutput,
  reportReviewRuntime,
  authorizeLaunch,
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
    let category = "SETUP";
    const incomplete = () => {
      // Only local constants can reach the log, never SDK errors or content.
      if (toolPolicy?.terminalReview === true && role === "review") {
        try {
          reportReviewRuntime?.("Factory review runtime category " + category);
        } catch { /* Diagnostics cannot change the disposition. */ }
      }
      return held("USAGE_INCOMPLETE");
    };
    const started = elapsedNow();
    let grant,
      toolPolicy,
      cap,
      initialCost,
      initialEnv,
      initialServices,
      firstPass,
      exerciseCode,
      submission,
      turnCharge,
      role,
      prompt,
      planWeek,
      runnerDeadlineAt,
      onReceipt,
      signal,
      mcpServers = {},
      mcpTools = [],
      root;
    try {
      ({ role, prompt, planWeek, runnerDeadlineAt, onReceipt, signal } = request);
      if (role !== "review" && request.checkpoint != null) return held("CHECKPOINT_UNTRUSTED");
      grant = structuredClone(request.grant);
      toolPolicy = structuredClone(request.toolPolicy);
      cap = structuredClone(capability);
      firstPass = cap?.version === 3;
      const exercise = profiles.forIssue(cap?.scope?.issue);
      exerciseCode = firstPass && role === "code" && exercise.selected(cap.scope);
      if (request.exerciseResume !== undefined && !exerciseCode) return held("CHECKPOINT_UNTRUSTED");
      if (toolPolicy?.testSubmission && (!exerciseCode || !exercise.submits(cap.scope.exercise) ||
          request.exerciseResume)) return held("HOLD_TOOL_POLICY");
      if (exerciseCode && (c.json(toolPolicy) !== c.json(exercise.role(Boolean(request.exerciseResume), exercise.allowance(cap.scope))) ||
          (!request.exerciseResume && grant.claudeUsageMicroUsd !== exercise.firstAllocation(cap.scope))))
        return held("HOLD_RUNTIME_CAPABILITY");
      if (firstPass && (request.checkpoint != null || codeRecovery !== undefined))
        return held("CHECKPOINT_UNTRUSTED");
      initialEnv = Object.freeze({ ...env });
      initialServices = structuredClone(services);
      if (initialEnv.FACTORY_CLAUDE_RUNTIME !== RUNTIME) return held("HOLD_RUNTIME_CAPABILITY");
      initialCost = assertZeroCostConfig({
        env: initialEnv,
        services: initialServices,
        requiresModel: true,
        now: now(),
      });
      if (!firstPass) validateCapability(cap, role);
      roles.validateToolPolicy(role, toolPolicy);
      validateGrant(grant, role, toolPolicy);
      if ((production || !query) && grant.claudeUsageMicroUsd === undefined)
        return held("HOLD_CLAUDE_RUN_BUDGET_MIGRATION");
      if (firstPass) {
        verifyPilotLaunch(capability, cap, role, grant, initialEnv, initialCost, now());
        if (typeof authorizeLaunch !== "function" || !Number.isSafeInteger(runnerDeadlineAt))
          return held("HOLD_STAGE_LAUNCH");
      }
      if (role === "plan") {
        const reason = planScopeReason(grant, planWeek, now());
        if (reason) return held(reason);
      }
      if (runnerDeadlineAt !== undefined && !Number.isSafeInteger(runnerDeadlineAt))
        return held("HOLD_GRANT_IDENTITY");
      if (cap.cleanupReserveMs >= grant.reserved.runnerMs) return held("HOLD_INFLIGHT_RESERVATION");
      // No inline boolean or injected evidence digest can unlock the real SDK.
      if (!firstPass && (production || !query) && !authority.verifyInstalledCapability(cap))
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
      tracked,
      iterator,
      configurationDirectory,
      cancelDeadline,
      budgetOutcome;
    const stop = (reason, interruptWaits = false) => {
      stopReason ??= reason;
      execution.abort();
      if (interruptWaits) watchdog.abort();
    };
    const externalStop = () => stop("STOPPED", true);
    signal?.addEventListener("abort", externalStop, { once: true });
    const outcome = (reason) => {
      const result = {
        status: ["RUN_RESOURCES_EXHAUSTED", "RUNNER_RESOURCES_EXHAUSTED", "CLAUDE_RUN_BUDGET_EXHAUSTED"].includes(reason)
          ? "held-resources" : "held-evidence",
        reason,
        usageComplete: false,
        reservedRetained: true,
      };
      if (request.confirmBudgetCleanup && (reason === "CLAUDE_RUN_BUDGET_EXHAUSTED" ||
          reason === "QUALIFICATION_TURN_LIMIT")) budgetOutcome = result;
      return result;
    };
    const workWindowMs = grant.reserved.runnerMs - cap.cleanupReserveMs;
    const timeRemaining = () =>
      Math.min(
        workWindowMs - (elapsedNow() - started),
        runnerDeadlineAt === undefined ? Infinity : runnerDeadlineAt - cap.cleanupReserveMs - now()
      );
    const checkTime = () => {
      if (timeRemaining() <= 0) stop("RUNNER_RESOURCES_EXHAUSTED", true);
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
        Math.max(1, timeRemaining())
      );
      checkTime();
      if (stopReason) return outcome(stopReason);
      const execute =
        query ||
        (await wait(import("./runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")))
          .query;
      checkTime();
      if (stopReason) return outcome(stopReason);
      if (toolPolicy.testSubmission) {
        const channel = require("./checkpoint-submission.cjs");
        submission = await wait(channel.createSubmission(grant, execution.signal));
        mcpServers = { exercise: submission.server };
        mcpTools = [channel.name];
        checkTime();
        if (stopReason) return outcome(stopReason);
      }
      if (role === "code" && codeRecovery !== undefined) {
        if (typeof codeRecovery !== "function") return held("CHECKPOINT_UNTRUSTED");
        const prepared = await wait(codeRecovery(structuredClone(grant), execution.signal));
        checkTime();
        if (stopReason) return outcome(stopReason);
        if (prepared?.ok !== true) return held("CHECKPOINT_UNTRUSTED");
      }
      if (authorizeLaunch !== undefined) {
        if (typeof authorizeLaunch !== "function") return held("HOLD_STAGE_LAUNCH");
        const permission = await wait(authorizeLaunch());
        checkTime();
        if (stopReason) return outcome(stopReason);
        if (permission?.ok !== true)
          return held(
            /^[A-Z_]{1,60}$/.test(permission?.reason) ? permission.reason : "HOLD_STAGE_LAUNCH"
          );
        if (firstPass && permission.policyDigest !== initialCost.policyDigest)
          return held("HOLD_COST_CONFIGURATION");
      }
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
      if (firstPass) {
        try {
          verifyPilotLaunch(capability, cap, role, grant, launchEnv, boundaryCost, now());
        } catch {
          return held("HOLD_RUNTIME_CAPABILITY");
        }
      } else validateCapability(cap, role);
      validateGrant(grant, role, toolPolicy);
      if (!firstPass && (production || !query) && !authority.verifyInstalledCapability(cap))
        return held("HOLD_RUNTIME_CAPABILITY");
      checkTime();
      if (stopReason) return outcome(stopReason);
      const sessionId = sessionIdFactory();
      if (
        typeof sessionId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sessionId)
      )
        return held("HOLD_RUNTIME_CAPABILITY");
      let includedWindow;
      const seen = new Map(),
        epoch = c.hash(randomUUID());
      if (role === "plan") {
        const reason = planScopeReason(grant, planWeek, now());
        if (reason) return held(reason);
      }
      checkTime();
      if (stopReason) return outcome(stopReason);
      if (firstPass) {
        if (exerciseCode && request.exerciseResume &&
            !redeemInterruption(request.exerciseResume, cap, grant, root, runnerDeadlineAt, Boolean(query)))
          return held("CHECKPOINT_UNTRUSTED");
        const witness = reservePilotLaunchWitness(launchEnv, grant, exerciseCode && Boolean(request.exerciseResume));
        if (witness !== true)
          return held(
            witness === "used"
              ? "HOLD_FIRST_PASS_LAUNCH_ALREADY_USED"
              : "HOLD_FIRST_PASS_LAUNCH_WITNESS"
          );
        checkTime();
        if (stopReason) return outcome(stopReason);
        const launchTime = now();
        if (launchTime >= Date.parse(cap.scope.expiresAt)) return held("HOLD_RUNTIME_CAPABILITY");
        if (launchTime >= Date.parse(launchServices.validUntil))
          return held("HOLD_COST_CONFIGURATION");
      }
      // Only a test-injected iterator has no underlying CLI. A real coding
      // continuation must also prove shutdown of the specific first child.
      if (!query && role === "code" && request.confirmBudgetCleanup) tracked = trackCheckpointExit(root);
      invocation = execute({
        prompt,
        checkpoint: null,
        options: {
          model: "claude-sonnet-5",
          ...((exerciseCode && !request.exerciseResume) || toolPolicy.terminalReview
            ? { maxTurns: 1 } : {}),
          ...(grant.claudeUsageMicroUsd === undefined ? {} : {
            // The SDK evaluates the threshold after receiving a response.
            maxBudgetUsd: (grant.claudeUsageMicroUsd * 9) / 10000000,
          }),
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
          ...(toolPolicy.outputSchema && !toolPolicy.terminalReview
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
            ...(role === "review" && toolPolicy.tools.length === 0 ? ["Read", "Glob", "Grep"] : []),
          ],
          permissionMode: "dontAsk",
          abortController: execution,
          ...(tracked ? { spawnClaudeCodeProcess: tracked.spawn } : {}),
          canUseTool: async (name, input) =>
            mcpTools.includes(name) ||
            (toolPolicy.tools.includes(name) &&
              (!["Edit", "Write"].includes(name) ||
                roles.editablePath(root, input?.file_path, toolPolicy)) &&
              (role !== "code" ||
                !["Read", "Glob", "Grep"].includes(name) ||
                roles.readableCodingPath(
                  root,
                  name === "Read" ? input?.file_path : (input?.path ?? ".")
                )))
              ? { behavior: "allow" }
              : { behavior: "deny", message: "Tool outside trusted role policy" },
        },
      });
      iterator = invocation[Symbol.asyncIterator]();
      for (;;) {
        checkTime();
        if (stopReason) return outcome(stopReason);
        category = "STREAM_ERROR";
        const item = await wait(iterator.next());
        checkTime();
        if (stopReason) return outcome(stopReason);
        if (item.done) {
          category = "NO_TERMINAL";
          return incomplete();
        }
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
          if (firstPass && event.error_status === 429) return held("HOLD_FIRST_PASS_PROVIDER_WAIT");
          return event.error_status === 429
            ? providerWaitOutcome({
                grant,
                scope: "unknown",
                source: "sdk-retry-429",
                observed: now(),
                reset: null,
              })
            : held("SDK_RETRY_PENDING");
        }
        if (event.type === "rate_limit_event") {
          const info = event.rate_limit_info;
          if (
            info?.overageEnabled === true ||
            info?.isUsingOverage === true ||
            info?.overageInUse === true ||
            info?.rateLimitType === "overage" ||
            info?.rateLimitType === "seven_day_overage_included" ||
            info?.errorCode === "credits_required"
          ) {
            stop("PAID_PATH_FORBIDDEN");
            return held("PAID_PATH_FORBIDDEN");
          }
          if (info?.status === "rejected") {
            if (firstPass) {
              stop("HOLD_FIRST_PASS_PROVIDER_WAIT");
              return held("HOLD_FIRST_PASS_PROVIDER_WAIT");
            }
            const observed = now();
            const scope = c.PROVIDER_SCOPES.includes(info.rateLimitType)
              ? info.rateLimitType
              : "unknown";
            const milliseconds = Number.isSafeInteger(info.resetsAt) ? info.resetsAt * 1000 : NaN;
            const resetDate = new Date(milliseconds);
            const reset =
              scope !== "unknown" &&
              Number.isSafeInteger(milliseconds) &&
              milliseconds > observed &&
              resetDate.getUTCFullYear() <= 9999
                ? resetDate.toISOString()
                : null;
            stop("PROVIDER_QUOTA_EXHAUSTED");
            return providerWaitOutcome({
              grant,
              scope,
              source: "subscription-rate-limit",
              observed,
              reset,
            });
          }
          if (role === "code" && grant.claudeUsageMicroUsd && !includedWindow)
            includedWindow = readIncludedWindow(event, now());
          continue;
        }
        if (!["assistant", "result"].includes(event.type)) continue;
        submission?.observe(event);
        category = event.type === "result" ? "FINAL_REJECTED" : "SNAPSHOT_REJECTED";
        const receipt = normalizeUsage({
          event,
          scope: { ...grant, sessionId, usageEpoch: epoch, helperCoverage: cap.helperCoverage },
          seen,
        });
        if (receipt.duplicate) continue;
        const terminal = event.type === "result",
          success = terminal && event.subtype === "success" && event.is_error === false;
        const estimatedUsageMicroUsd = typeof event.total_cost_usd === "number"
          ? Math.ceil(event.total_cost_usd * 1000000) : undefined;
        const hasEstimate = grant.claudeUsageMicroUsd !== undefined && terminal &&
          event.subtype !== "error_during_execution" && Number.isSafeInteger(estimatedUsageMicroUsd) &&
          estimatedUsageMicroUsd > 0;
        if (grant.claudeUsageMicroUsd !== undefined && terminal &&
          (event.subtype === "error_max_budget_usd" ||
            (hasEstimate && estimatedUsageMicroUsd > grant.claudeUsageMicroUsd))) {
          stop("CLAUDE_RUN_BUDGET_EXHAUSTED");
        } else if (exerciseCode && !request.exerciseResume && terminal &&
            event.subtype === profiles.interruption && typeof event.is_error === "boolean" &&
            // Some SDK builds count the blocked next turn when reporting a one-turn ceiling.
            [1, 2].includes(event.num_turns) && hasEstimate && receipt.reportedComplete &&
            request.confirmBudgetCleanup) {
          turnCharge = estimatedUsageMicroUsd;
          stop("QUALIFICATION_TURN_LIMIT");
        } else if (terminal && event.is_error) stop("MODEL_STAGE_FAILED");
        category = "RECEIPT_WRITE";
        await wait(
          onReceipt({
            ...receipt,
            values: structuredClone(receipt.delta),
            accounting: "delta",
            observedAt: new Date(now()).toISOString(),
            policyDigest: boundaryCost.policyDigest,
            ...(hasEstimate ? { estimatedUsageMicroUsd } : {}),
          })
        );
        checkTime();
        if (stopReason) {
          const stopped = outcome(stopReason);
          if (budgetOutcome === stopped && includedWindow && receipt.reportedComplete && hasEstimate)
            stopped.includedWindow = includedWindow;
          return stopped;
        }
        if (!terminal) continue;
        if (!success) return held("MODEL_STAGE_FAILED");
        if (toolPolicy.outputSchema) {
          category = "OUTPUT_CHECK";
          if (toolPolicy.terminalReview &&
              (!receipt.reportedComplete || (grant.claudeUsageMicroUsd !== undefined && !hasEstimate))) {
            category = "FINAL_INCOMPLETE";
            return incomplete();
          }
          const output = toolPolicy.terminalReview
            ? terminalReviewObject(event) : event.structured_output;
          if (
            !c.record(output) ||
            Buffer.byteLength(c.json(output)) > 250000 ||
            secretLike(c.json(output))
          )
            return held("HOLD_OUTPUT_EVIDENCE");
          const scan = await wait(
            scanOutput([
              { path: "structured-result.json", content: c.json(output) },
            ])
          );
          checkTime();
          if (stopReason) return outcome(stopReason);
          if (scan?.clean !== true) return held("HOLD_OUTPUT_EVIDENCE");
          await wait(onStructuredOutput(structuredClone(output)));
          checkTime();
          if (stopReason) return outcome(stopReason);
        }
        return {
          status: "completed",
          usageComplete: receipt.complete,
          reservedRetained: true,
          ...(includedWindow && receipt.reportedComplete && hasEstimate ? { includedWindow } : {}),
        };
      }
    } catch {
      return stopReason ? outcome(stopReason) : incomplete();
    } finally {
      cancelDeadline?.();
      signal?.removeEventListener("abort", externalStop);
      execution.abort();
      watchdog.abort();
      try {
        const closed = invocation?.close?.();
        const returning = iterator?.return?.();
        closed?.catch?.(() => {});
        returning?.catch?.(() => {});
        // Allow the SDK its graceful EOF window. This consumes existing work
        // time and cannot borrow from cleanup or extend the runner deadline.
        const ms = budgetOutcome && Math.min(7500, cap.cleanupReserveMs, timeRemaining());
        if (budgetOutcome && (query || tracked) && await joined({ closed, returning, tracked, signal, ms }) &&
            !signal?.aborted && timeRemaining() > 0) budgetOutcome.continuationReady = true;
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
        if (exerciseCode && budgetOutcome?.continuationReady && turnCharge &&
            budgetOutcome.reason === "QUALIFICATION_TURN_LIMIT") {
          submission?.seal(budgetOutcome);
          interruptions.set(budgetOutcome, { grant, policy: c.hash(cap), charged: turnCharge,
            deadline: runnerDeadlineAt, injected: Boolean(query) });
        }
      } catch {
        return held("HOLD_RUNTIME_CLEANUP");
      }
    }
  }
  return { runIncludedStage };
}
function capabilityStatus(lookup = authority.installedRoleCapability) {
  const proofs = ["code", "review"].map((role) => {
    try {
      const proof = lookup(role);
      validateCapability(proof, role);
      return proof;
    } catch {
      return null;
    }
  });
  const verified = proofs.every(Boolean);
  return {
    version: 2,
    runtime: RUNTIME,
    verified,
    reason: verified ? "READY" : "HOLD_RUNTIME_CAPABILITY",
    roles: { code: Boolean(proofs[0]), review: Boolean(proofs[1]) },
    helperCoverage:
      verified && proofs.every((proof) => proof.helperCoverage === "complete")
        ? "complete"
        : "unknown",
    enforcement: "runner-time",
    cleanupReserveMs: verified ? Math.max(...proofs.map((proof) => proof.cleanupReserveMs)) : null,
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
      `runtimeVerified=${status.verified}\nruntimeReason=${status.reason}\n`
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
  readProviderWait,
  RUNTIME,
  includedEnvironment,
  validateCapability,
  validateGrant,
  validIncludedWindow,
  capabilityStatus,
  main,
};
