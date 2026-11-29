const { createHash } = require("node:crypto");
const fs = require("node:fs");

const EXECUTION = Object.freeze({
  additionalSpendUsd: 0,
  model: "claude-sonnet-5",
  repository: "haideearus/cypress-realworld-app",
  route: "claude-subscription",
  runner: "github-standard-public",
  runtime: "anthropics/claude-code-action@4fa93a88de49bbef68b10eb15aabedf28ca0e1ed",
});
const RUNTIMES = Object.freeze([EXECUTION.runtime, "factory-supervisor-sdk@0.3.322"]);
function executionDigestFor(runtime, controllerVersion) {
  if (!RUNTIMES.includes(runtime)) hold();
  const configuration = { ...EXECUTION, runtime };
  if (runtime === "factory-supervisor-sdk@0.3.322") {
    controllerVersion ??= require("./runtime-authority.cjs").controllerVersion();
    if (typeof controllerVersion !== "string" || !/^[a-f0-9]{64}$/.test(controllerVersion)) hold();
    configuration.controllerVersion = controllerVersion;
  }
  return createHash("sha256").update(JSON.stringify(configuration)).digest("hex");
}
const EXECUTION_POLICY_DIGEST = executionDigestFor(EXECUTION.runtime);
const FORBIDDEN = Object.freeze([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_API_KEY_HELPER",
  "CLAUDE_CODE_API_KEY_HELPER",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_FEDERATION_TOKEN_FILE",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AWS_BEARER_TOKEN_BEDROCK",
]);
function refuse(code) {
  const error = new Error(
    code === "PAID_PATH_FORBIDDEN"
      ? "PAID_PATH_FORBIDDEN: Only Claude subscription authentication is permitted"
      : "HOLD_COST_CONFIGURATION: private zero-cost policy evidence is required"
  );
  error.code = code;
  throw error;
}
function hold() {
  refuse("HOLD_COST_CONFIGURATION");
}
function paid() {
  refuse("PAID_PATH_FORBIDDEN");
}
const record = (value) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  [null, Object.prototype].includes(Object.getPrototypeOf(value));
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (record(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    );
  return value;
}
function assertSubscriptionEnv(env, requireToken = false) {
  if (!env || typeof env !== "object" || Array.isArray(env) || typeof requireToken !== "boolean")
    hold();
  if (
    FORBIDDEN.some(
      (key) => env[key] !== undefined && env[key] !== null && String(env[key]).trim() !== ""
    )
  )
    paid();
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      if (
        /^(?:ANTHROPIC_(?:MODEL|DEFAULT_.*_MODEL|SMALL_FAST_MODEL)|CLAUDE_MODEL|CLAUDE_CODE_(?:MODEL|SMALL_FAST_MODEL))$/.test(
          key
        )
      )
        paid();
      if (/^OTEL_/.test(key)) paid();
      if (key === "CLAUDE_CODE_ENABLE_TELEMETRY" && !["0", "false"].includes(value)) paid();
    }
    if (/^CLAUDE_CODE_USE_/.test(key) && env[key] && !["0", "false"].includes(env[key])) paid();
  }
  if (
    requireToken &&
    (typeof env.CLAUDE_CODE_OAUTH_TOKEN !== "string" || !env.CLAUDE_CODE_OAUTH_TOKEN.trim())
  ) {
    const error = new Error("HOLD_COST_CONFIGURATION: Claude subscription token is required");
    error.code = "HOLD_COST_CONFIGURATION";
    throw error;
  }
}
function booleanControl(value, expected) {
  if (typeof value !== "boolean") hold();
  if (value !== expected) paid();
}
function freePlan(value) {
  if (typeof value !== "string" || value === "unknown") hold();
  if (value !== "free") paid();
}
function verified(control) {
  if (!record(control) || control.status !== "verified" || !digest(control.evidenceDigest)) hold();
}
function assertZeroCostConfig({ env, services, requiresModel, now = Date.now() }) {
  assertSubscriptionEnv(env, requiresModel);
  if (typeof requiresModel !== "boolean" || !Number.isFinite(now)) hold();
  if (env.GITHUB_REPOSITORY !== EXECUTION.repository) hold();
  if (env.FACTORY_REPOSITORY_PRIVATE === "true") paid();
  if (env.FACTORY_REPOSITORY_PRIVATE !== "false") hold();
  if (env.FACTORY_RUNNER_CLASS && env.FACTORY_RUNNER_CLASS !== EXECUTION.runner) paid();
  if (
    env.FACTORY_RUNNER_CLASS !== EXECUTION.runner ||
    !RUNTIMES.includes(env.FACTORY_CLAUDE_RUNTIME)
  )
    hold();
  if (!record(services) || services.version !== 1) hold();
  if (services.additionalSpendUsd !== 0) paid();
  if (services.executionPolicyDigest !== executionDigestFor(env.FACTORY_CLAUDE_RUNTIME)) hold();
  for (const key of ["verifiedAt", "validUntil"]) {
    if (
      typeof services[key] !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(services[key]) ||
      !Number.isFinite(Date.parse(services[key])) ||
      new Date(services[key]).toISOString() !== services[key]
    )
      hold();
  }
  if (
    Date.parse(services.verifiedAt) > now ||
    Date.parse(services.validUntil) <= now ||
    Date.parse(services.validUntil) <= Date.parse(services.verifiedAt)
  )
    hold();
  const controls = services.controls;
  if (
    !record(controls) ||
    Object.keys(controls).sort().join(",") !== "claude,cloudflare,github,neon,render"
  )
    hold();
  for (const name of ["claude", "github", "render", "neon"]) verified(controls[name]);
  if (controls.claude.route !== "subscription-oauth") paid();
  booleanControl(controls.claude.extraUsage, false);
  booleanControl(controls.claude.usageCredits, false);
  booleanControl(controls.claude.creditPurchases, false);
  if (!digest(controls.claude.credentialFingerprint)) hold();
  if (
    requiresModel &&
    createHash("sha256").update(env.CLAUDE_CODE_OAUTH_TOKEN).digest("hex") !==
      controls.claude.credentialFingerprint
  )
    hold();
  booleanControl(controls.claude.autoReload, false);
  if (controls.github.runner !== EXECUTION.runner) paid();
  booleanControl(controls.github.paidUsageBlocked, true);
  freePlan(controls.render.plan);
  booleanControl(controls.render.paidUsageBlocked, true);
  booleanControl(controls.render.paidPreviews, false);
  booleanControl(controls.render.paidAutoDeploy, false);
  freePlan(controls.neon.plan);
  booleanControl(controls.neon.paidUsageBlocked, true);
  const timer = controls.cloudflare;
  if (!record(timer)) hold();
  if (timer.status === "not-used") {
    if (env.FACTORY_EXTERNAL_PICKUP_ENABLED === "true") hold();
    if (Object.keys(timer).join(",") !== "status") hold();
  } else {
    if (timer.plan && timer.plan !== "free" && timer.plan !== "unknown") paid();
    verified(timer);
    freePlan(timer.plan);
    booleanControl(timer.paidUsageBlocked, true);
  }
  const { estimatedApiEquivalentUsd: _estimate, ...policy } = services;
  return {
    verified: true,
    policyDigest: createHash("sha256")
      .update(JSON.stringify(canonical(policy)))
      .digest("hex"),
  };
}
// A strict subset of the pinned action's shell-quote token semantics. Never execute
// a shell, expand variables, accept comments, or silently ignore an unknown option.
function argumentTokens(input) {
  if (typeof input !== "string" || input.length > 24000 || /[\r\n\0]/.test(input)) hold();
  const tokens = [];
  let token = "",
    quote = null,
    escape = false,
    started = false;
  for (const char of input) {
    if (quote === "'") {
      if (char === "'") quote = null;
      else token += char;
      started = true;
      continue;
    }
    if (escape) {
      if (quote === '"' && !["\\", '"', "$", "`"].includes(char)) token += "\\";
      token += char;
      escape = false;
      started = true;
      continue;
    }
    if (char === "\\") {
      escape = true;
      started = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else {
        if (char === "$" || char === "`") hold();
        token += char;
      }
      started = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(token);
        token = "";
        started = false;
      }
      continue;
    }
    if (char === "$" || char === "`" || char === "#") hold();
    token += char;
    started = true;
  }
  if (quote || escape) hold();
  if (started) tokens.push(token);
  return tokens;
}
function assertModelArgs(args) {
  const tokens = argumentTokens(args);
  const booleanFlags = new Set([
    "--restricted",
    "--safe-mode",
    "--disable-slash-commands",
    "--strict-mcp-config",
  ]);
  const valuedFlags = new Set([
    "--max-turns",
    "--setting-sources",
    "--mcp-config",
    "--permission-mode",
    "--tools",
    "--allowedTools",
    "--disallowedTools",
    "--json-schema",
  ]);
  let models = 0,
    restricted = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (
      /^--(?:base-url|api[-_]?key|auth-token|provider|profile|bare|settings|fallback[-_]?model)(?:=|$)/i.test(
        token
      )
    )
      paid();
    if (token === "--tools=") continue;
    if (token === "--model") {
      models++;
      if (tokens[++i] !== EXECUTION.model) hold();
      continue;
    }
    if (booleanFlags.has(token)) {
      if (token === "--restricted") restricted++;
      continue;
    }
    if (valuedFlags.has(token)) {
      if (++i >= tokens.length || tokens[i].startsWith("--")) hold();
      continue;
    }
    hold();
  }
  if (models !== 1 || restricted !== 1) hold();
}

function main(env = process.env) {
  let services;
  try {
    if (
      typeof env.FACTORY_ZERO_COST_POLICY !== "string" ||
      env.FACTORY_ZERO_COST_POLICY.length > 24000
    )
      hold();
    services = JSON.parse(env.FACTORY_ZERO_COST_POLICY);
  } catch {
    hold();
  }
  // A credential-free workflow preflight: the existing model step alone receives OAuth.
  const result = assertZeroCostConfig({ env, services, requiresModel: false });
  if (env.FACTORY_COST_CHECK_ARGS === "true") {
    assertModelArgs(env.FACTORY_MODEL_ARGS);
    // The old action exposes OAuth only in its later model step. It therefore
    // remains held here; P03 must verify the same actual credential before launch.
    assertZeroCostConfig({ env, services, requiresModel: true });
  }
  if (env.GITHUB_OUTPUT)
    fs.appendFileSync(env.GITHUB_OUTPUT, `policyDigest=${result.policyDigest}\n`);
  console.log(JSON.stringify(result));
  return result;
}
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(
      ["PAID_PATH_FORBIDDEN", "HOLD_COST_CONFIGURATION"].includes(error.code)
        ? error.code
        : "HOLD_COST_CONFIGURATION"
    );
    process.exitCode = 1;
  }
}
module.exports = {
  assertSubscriptionEnv,
  assertZeroCostConfig,
  assertModelArgs,
  main,
  EXECUTION_POLICY_DIGEST,
  executionDigestFor,
  RUNTIMES,
};
