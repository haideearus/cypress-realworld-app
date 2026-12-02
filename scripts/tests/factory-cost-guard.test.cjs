const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const guardPath = path.resolve("scripts/factory/cost-guard.cjs");
let guard;
try {
  guard = require(guardPath);
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND" || !error.message.includes(guardPath)) throw error;
}
const clone = (v) => structuredClone(v);
const now = Date.parse("2026-11-29T12:00:00.000Z");
const runtime = "anthropics/claude-code-action@4fa93a88de49bbef68b10eb15aabedf28ca0e1ed";
const executionDigest = "821f0b981bfd2bca916ff5c4f49ee6c8b7d4a1fef017309263072f16fae81ce6";
const env = {
  GITHUB_REPOSITORY: "haideearus/cypress-realworld-app",
  FACTORY_REPOSITORY_PRIVATE: "false",
  FACTORY_RUNNER_CLASS: "github-standard-public",
  FACTORY_CLAUDE_RUNTIME: runtime,
  CLAUDE_CODE_OAUTH_TOKEN: "fixture-only-not-a-real-token",
};
function services() {
  const base = { status: "verified", evidenceDigest: "a".repeat(64) };
  return {
    version: 1,
    additionalSpendUsd: 0,
    verifiedAt: "2026-11-29T11:00:00.000Z",
    validUntil: "2026-11-29T13:00:00.000Z",
    executionPolicyDigest: executionDigest,
    controls: {
      claude: {
        ...base,
        route: "subscription-oauth",
        extraUsage: false,
        usageCredits: false,
        creditPurchases: false,
        credentialFingerprint: createHash("sha256")
          .update(env.CLAUDE_CODE_OAUTH_TOKEN)
          .digest("hex"),
        autoReload: false,
      },
      github: { ...base, runner: "github-standard-public", paidUsageBlocked: true },
      render: {
        ...base,
        plan: "free",
        paidUsageBlocked: true,
        paidPreviews: false,
        paidAutoDeploy: false,
      },
      neon: { ...base, plan: "free", paidUsageBlocked: true },
      cloudflare: { status: "not-used" },
    },
  };
}
function check(options = {}) {
  assert.ok(guard, "missing zero-additional-cost guard");
  return guard.assertZeroCostConfig({
    env: clone(env),
    services: services(),
    requiresModel: true,
    now,
    ...options,
  });
}

test("oauth_only_is_allowed with complete private evidence and no additional spend", () => {
  const result = check();
  assert.equal(result.verified, true);
  assert.match(result.policyDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(result).sort(), ["policyDigest", "verified"]);
});

test("every_forbidden_provider_variable_fails without disclosing its value", () => {
  for (const name of [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
    "ANTHROPIC_PROFILE",
    "ANTHROPIC_API_KEY_HELPER",
    "CLAUDE_CODE_API_KEY_HELPER",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "ANTHROPIC_FEDERATION_RULE_ID",
    "ANTHROPIC_FEDERATION_TOKEN_FILE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_UNKNOWN_PROVIDER",
  ]) {
    assert.throws(
      () => check({ env: { ...env, [name]: "private-fixture-value" } }),
      (error) => {
        assert.match(error.message, /PAID_PATH_FORBIDDEN/);
        assert.equal(error.message.includes("private-fixture-value"), false);
        return true;
      },
      name
    );
  }
  assert.throws(
    () => check({ env: { ...env, ANTHROPIC_API_KEY: "false" } }),
    /PAID_PATH_FORBIDDEN/
  );
});

test("credits_or_paid_runner_fails even with otherwise verified service evidence", () => {
  for (const [service, key, value] of [
    ["claude", "extraUsage", true],
    ["claude", "autoReload", true],
    ["github", "runner", "larger-paid"],
    ["github", "paidUsageBlocked", false],
    ["render", "plan", "paid"],
    ["render", "paidPreviews", true],
    ["render", "paidAutoDeploy", true],
    ["neon", "plan", "paid"],
  ]) {
    const policy = services();
    policy.controls[service][key] = value;
    assert.throws(() => check({ services: policy }), /PAID_PATH_FORBIDDEN/, service + key);
  }
  const policy = services();
  policy.additionalSpendUsd = 1;
  assert.throws(() => check({ services: policy }), /PAID_PATH_FORBIDDEN/);
  assert.throws(
    () => check({ env: { ...env, FACTORY_RUNNER_CLASS: "larger-paid" } }),
    /PAID_PATH_FORBIDDEN/
  );
});

test("unknown_service_control_holds and never becomes zero or an implicit approval", () => {
  for (const key of ["claude", "github", "render", "neon"]) {
    const policy = services();
    policy.controls[key].status = "unknown";
    assert.throws(() => check({ services: policy }), /HOLD_COST_CONFIGURATION/, key);
    delete policy.controls[key];
    assert.throws(() => check({ services: policy }), /HOLD_COST_CONFIGURATION/, key);
  }
  assert.throws(() => check({ services: undefined }), /HOLD_COST_CONFIGURATION/);
  const policy = services();
  policy.controls.cloudflare = { status: "verified", plan: "paid" };
  assert.throws(() => check({ services: policy }), /PAID_PATH_FORBIDDEN/);
});

test("missing or stale proof and execution drift hold before any provider can start", () => {
  for (const patch of [
    { verifiedAt: "2026-11-30T00:00:00.000Z" },
    { validUntil: "2026-11-29T12:00:00.000Z" },
    { executionPolicyDigest: "b".repeat(64) },
    { verifiedAt: "not-a-date" },
    { validUntil: undefined },
  ])
    assert.throws(
      () => check({ services: { ...services(), ...patch } }),
      /HOLD_COST_CONFIGURATION/
    );
  const policy = services();
  delete policy.controls.neon.evidenceDigest;
  assert.throws(() => check({ services: policy }), /HOLD_COST_CONFIGURATION/);
  assert.throws(
    () => check({ env: { ...env, GITHUB_REPOSITORY: "someone/else" } }),
    /HOLD_COST_CONFIGURATION/
  );
  assert.throws(
    () => check({ env: { ...env, FACTORY_REPOSITORY_PRIVATE: "true" } }),
    /PAID_PATH_FORBIDDEN/
  );
  assert.throws(
    () => check({ env: { ...env, FACTORY_CLAUDE_RUNTIME: "unapproved" } }),
    /HOLD_COST_CONFIGURATION/
  );
  assert.throws(
    () => check({ env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: "" } }),
    /subscription token/i
  );
});

test("positive_estimated_cost_is_not_actual_bill and cannot authorize metered spending", () => {
  const policy = services();
  policy.estimatedApiEquivalentUsd = 0.3255242;
  assert.equal(check({ services: policy }).verified, true);
  policy.additionalSpendUsd = 0.01;
  assert.throws(() => check({ services: policy }), /PAID_PATH_FORBIDDEN/);
});

test("credential-free preflight does not require moving OAuth outside its existing model step", () => {
  const candidate = { ...env };
  delete candidate.CLAUDE_CODE_OAUTH_TOKEN;
  assert.equal(check({ env: candidate, requiresModel: false }).verified, true);
  const policy = services();
  policy.controls.claude.extraUsage = true;
  assert.throws(
    () => check({ env: candidate, services: policy, requiresModel: false }),
    /PAID_PATH_FORBIDDEN/
  );
});

test("policy digest is stable across receipt object order and changes when evidence changes", () => {
  const original = services();
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  assert.equal(
    check({ services: original }).policyDigest,
    check({ services: reordered }).policyDigest
  );
  const changed = services();
  changed.controls.neon.evidenceDigest = "b".repeat(64);
  assert.notEqual(
    check({ services: original }).policyDigest,
    check({ services: changed }).policyDigest
  );
});

test("CLI rejects missing private evidence without running the next model stage or leaking content", () => {
  assert.ok(guard, "missing zero-additional-cost guard");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-cost-test-"));
  try {
    const output = path.join(dir, "output");
    const child = spawnSync(process.execPath, [guardPath], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...env,
        FACTORY_ZERO_COST_POLICY: "malformed-private-fixture",
        GITHUB_OUTPUT: output,
      },
    });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /HOLD_COST_CONFIGURATION/);
    assert.equal((child.stdout + child.stderr).includes("malformed-private-fixture"), false);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("prepared model args cannot switch model or hide an unapproved endpoint after preflight", () => {
  assert.ok(guard, "missing zero-additional-cost guard");
  assert.equal(
    guard.assertModelArgs("--model claude-sonnet-5 --max-turns 200 --restricted"),
    undefined
  );
  for (const args of [
    "--model unapproved-model",
    "--model claude-sonnet-5 --model other",
    "--max-turns 200",
    "--model claude-sonnet-5 --base-url https://example.invalid",
  ]) {
    assert.throws(() => guard.assertModelArgs(args), /PAID_PATH_FORBIDDEN|HOLD_COST_CONFIGURATION/);
  }
});

test("valid policy passes the real process environment boundary without revealing the private receipt", () => {
  const policy = services();
  const current = Date.now();
  policy.verifiedAt = new Date(current - 60000).toISOString();
  policy.validUntil = new Date(current + 60000).toISOString();
  const child = spawnSync(process.execPath, [guardPath], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ...env,
      FACTORY_ZERO_COST_POLICY: JSON.stringify(policy),
      FACTORY_COST_CHECK_ARGS: "true",
      FACTORY_MODEL_ARGS: "--model claude-sonnet-5 --max-turns 200 --restricted",
    },
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout).verified, true);
  assert.equal(child.stdout.includes(policy.controls.neon.evidenceDigest), false);
  assert.equal(child.stdout.includes("fixture-only-not-a-real-token"), false);
});

test("enabling the external timer without verified free timer evidence holds instead of reusing not-used proof", () => {
  assert.throws(
    () => check({ env: { ...env, FACTORY_EXTERNAL_PICKUP_ENABLED: "true" } }),
    /HOLD_COST_CONFIGURATION/
  );
  const policy = services();
  policy.controls.cloudflare = {
    status: "verified",
    plan: "free",
    paidUsageBlocked: true,
    evidenceDigest: "c".repeat(64),
  };
  assert.equal(
    check({ env: { ...env, FACTORY_EXTERNAL_PICKUP_ENABLED: "true" }, services: policy }).verified,
    true
  );
});

test("paid credit use and purchases need explicit disabled proof, including missing and unknown states", () => {
  for (const name of ["usageCredits", "creditPurchases"]) {
    for (const value of [undefined, null, "unknown", true]) {
      const policy = services();
      policy.controls.claude[name] = value;
      assert.throws(
        () => check({ services: policy }),
        value === true ? /PAID_PATH_FORBIDDEN/ : /HOLD_COST_CONFIGURATION/
      );
    }
  }
});

test("model overrides and unverified telemetry cannot change the effective included execution", () => {
  for (const [name, value] of [
    ["ANTHROPIC_MODEL", "unapproved"],
    ["ANTHROPIC_DEFAULT_SONNET_MODEL", "unapproved"],
    ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "unapproved"],
    ["CLAUDE_MODEL", "unapproved"],
    ["CLAUDE_CODE_ENABLE_TELEMETRY", "1"],
    ["OTEL_EXPORTER_OTLP_ENDPOINT", "https://example.invalid"],
    ["OTEL_LOGS_EXPORTER", "otlp"],
  ])
    assert.throws(
      () => check({ env: { ...env, [name]: value } }),
      /PAID_PATH_FORBIDDEN|HOLD_COST_CONFIGURATION/,
      name
    );
});

test("the actual builders remain admissible but quoted, equals, fallback and unrestricted drift is rejected", () => {
  const { buildArgs } = require("../factory/worker.cjs");
  const { argsFor } = require("../factory/discovery-worker.cjs");
  const { modelArgs } = require("../factory/feature-planner.cjs");
  for (const args of [
    buildArgs({ turns: 20 }, "code"),
    buildArgs({ turns: 20 }, "review"),
    buildArgs({ turns: 20 }, "code", true),
    argsFor({ turns: 20 }, "/tmp/discovery/mcp.json"),
    modelArgs({ turns: 20 }),
  ])
    assert.doesNotThrow(() => guard.assertModelArgs(args));
  for (const args of [
    '--restricted --model claude-sonnet-5 "--model" "unapproved"',
    "--restricted --model claude-sonnet-5 --model=unapproved",
    '--restricted --model claude-sonnet-5 "--model=unapproved"',
    "--restricted --model claude-sonnet-5 --fallback-model unapproved",
    '--restricted --model claude-sonnet-5 "--provider=other"',
    "--restricted=false --model claude-sonnet-5",
    "--model claude-sonnet-5",
    '--restricted --model claude-sonnet-5 --settings "{}"',
  ])
    assert.throws(
      () => guard.assertModelArgs(args),
      /PAID_PATH_FORBIDDEN|HOLD_COST_CONFIGURATION/,
      args
    );
});

test("rotating OAuth cannot reuse another credential's private account evidence", () => {
  assert.throws(
    () => check({ env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: "a-different-fixture-token" } }),
    /HOLD_COST_CONFIGURATION/
  );
  const policy = services();
  delete policy.controls.claude.credentialFingerprint;
  assert.throws(() => check({ services: policy }), /HOLD_COST_CONFIGURATION/);
});

test("the existing action boundary remains held when it cannot bind its model-only OAuth credential", () => {
  const policy = services();
  const current = Date.now();
  policy.verifiedAt = new Date(current - 60000).toISOString();
  policy.validUntil = new Date(current + 3600000).toISOString();
  const candidate = { ...env };
  delete candidate.CLAUDE_CODE_OAUTH_TOKEN;
  const child = spawnSync(process.execPath, [guardPath], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ...candidate,
      FACTORY_ZERO_COST_POLICY: JSON.stringify(policy),
      FACTORY_COST_CHECK_ARGS: "true",
      FACTORY_MODEL_ARGS: "--restricted --model claude-sonnet-5",
    },
  });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /HOLD_COST_CONFIGURATION/);
});
