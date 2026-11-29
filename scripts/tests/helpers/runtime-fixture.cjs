const { createHash } = require("node:crypto");
const { hash, resources, lifecycle } = require("./lifecycle-fixture.cjs");
const runtime = "factory-supervisor-sdk@0.3.322";
const identity = {
  workflowPath: ".github/workflows/factory-model.yml",
  workflowSha: "b".repeat(40),
  runId: "100",
  runAttempt: 1,
  jobId: "200",
  head: "a".repeat(40),
};
const sessionId = "11111111-1111-4111-8111-111111111111";
function toolPolicy(role = "code") {
  if (["code", "review"].includes(role))
    return require("../../factory/worker.cjs").runtimeRoleFor({ phase: role, head: identity.head })
      .toolPolicy;
  if (role === "discover") return { tools: [], discoveryMcp: true };
  return require("../../factory/feature-planner.cjs").runtimeRoleFor({
    product: { paths: [], excerpts: [] },
    issues: [],
    previous: [],
    week: "2026-11-30",
  }).toolPolicy;
}
function grant(role = "code", policy = toolPolicy(role)) {
  const authority = require("../../factory/runtime-authority.cjs"),
    c = require("../../factory/lifecycle-contract.cjs");
  return {
    id: "grant-1",
    lifecycleId: lifecycle().id,
    role,
    head: identity.head,
    policyId: hash("selected fixture"),
    reserved: resources(1000),
    identity: { ...identity },
    controllerVersion: authority.controllerVersion(),
    acceptanceDigest: hash("immutable accepted criteria"),
    toolPolicyDigest: c.hash(policy),
  };
}
function scope(overrides = {}) {
  return {
    ...grant(),
    sessionId,
    usageEpoch: hash("fresh session"),
    helperCoverage: "complete",
    ...overrides,
  };
}
const usage = (n) => ({
  input_tokens: n,
  output_tokens: n,
  cache_read_input_tokens: n,
  cache_creation_input_tokens: n,
});
const modelUsage = (n) => ({
  inputTokens: n,
  outputTokens: n,
  cacheReadInputTokens: n,
  cacheCreationInputTokens: n,
});
function assistant(id, n, model = "claude-sonnet-5", uuid = "event-" + id + "-" + n) {
  return {
    type: "assistant",
    uuid,
    session_id: sessionId,
    message: {
      id,
      model,
      usage: usage(n),
      content: [{ type: "text", text: "private model text must not enter a receipt" }],
    },
  };
}
function result(n, extra = {}) {
  return {
    type: "result",
    subtype: "success",
    uuid: "final-" + n,
    session_id: sessionId,
    is_error: false,
    modelUsage: { "claude-sonnet-5": modelUsage(n) },
    usage: usage(n),
    total_cost_usd: 4.2,
    ...extra,
  };
}
function cost() {
  const { executionDigestFor } = require("../../factory/cost-guard.cjs");
  const evidenceDigest = hash("private fixture evidence"),
    oauth = "fixture-only-oauth-not-a-real-token";
  const verified = { status: "verified", evidenceDigest };
  return {
    env: {
      GITHUB_REPOSITORY: "haideearus/cypress-realworld-app",
      FACTORY_REPOSITORY_PRIVATE: "false",
      FACTORY_RUNNER_CLASS: "github-standard-public",
      FACTORY_CLAUDE_RUNTIME: runtime,
      CLAUDE_CODE_OAUTH_TOKEN: oauth,
      GH_TOKEN: "must-not-reach-model",
      RENDER_DEPLOY_HOOK: "must-not-reach-model",
    },
    services: {
      version: 1,
      additionalSpendUsd: 0,
      verifiedAt: "2026-11-29T00:00:00.000Z",
      validUntil: "2026-11-30T00:00:00.000Z",
      executionPolicyDigest: executionDigestFor(runtime),
      controls: {
        claude: {
          ...verified,
          route: "subscription-oauth",
          extraUsage: false,
          usageCredits: false,
          creditPurchases: false,
          credentialFingerprint: createHash("sha256").update(oauth).digest("hex"),
          autoReload: false,
        },
        github: { ...verified, runner: "github-standard-public", paidUsageBlocked: true },
        render: {
          ...verified,
          plan: "free",
          paidUsageBlocked: true,
          paidPreviews: false,
          paidAutoDeploy: false,
        },
        neon: { ...verified, plan: "free", paidUsageBlocked: true },
        cloudflare: { status: "not-used" },
      },
    },
  };
}
function capability(overrides = {}) {
  const authority = require("../../factory/runtime-authority.cjs");
  return {
    version: 1,
    runtime,
    verified: true,
    helperCoverage: "complete",
    maxInflight: resources(10),
    interruptionVerified: true,
    checkpointVerified: true,
    resetSignalVerified: true,
    evidenceDigest: hash("synthetic capability proof, not live evidence"),
    controllerVersion: authority.controllerVersion(),
    sdkLockDigest: authority.sdkLockDigest(),
    roles: ["code", "review", "plan", "discover"],
    ...overrides,
  };
}
module.exports = {
  hash,
  resources,
  runtime,
  identity,
  grant,
  scope,
  usage,
  modelUsage,
  assistant,
  result,
  cost,
  capability,
  sessionId,
  toolPolicy,
};
