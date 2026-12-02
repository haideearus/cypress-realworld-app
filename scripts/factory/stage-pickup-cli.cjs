const { GitHub } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { readJson, output } = require("./controller.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { fail } = require("./lifecycle-contract.cjs");

const hold = (reason) => ({ ok: false, reason });
const makeGitHub = (token) => new GitHub({ token, retryReads: true });
const makeLifecycleStore = (api) => new LifecycleStore(api, { writeEnabled: true });

function pickupEnabled(env) {
  return (
    env.FACTORY_LIFECYCLE_MODE === "runner-time" &&
    env.FACTORY_ENABLED === "true" &&
    env.FACTORY_AUTOMATION_ENABLED === "true"
  );
}

function pickupToken(env) {
  const token = env.FACTORY_STAGE_PICKUP_TOKEN;
  return typeof token === "string" && /^[!-~]{1,8192}$/.test(token) && token !== env.GITHUB_TOKEN
    ? token
    : null;
}

function readPickupServices(env, now) {
  if (env.CLAUDE_CODE_OAUTH_TOKEN)
    fail("The controller does not receive model credentials", "PAID_PATH_FORBIDDEN");
  const raw = env.FACTORY_ZERO_COST_POLICY;
  let services;
  try {
    if (typeof raw === "string" && raw.length <= 24000) services = JSON.parse(raw);
  } catch {
    // The guard below reports the same fixed hold for absent or invalid policy.
  }
  assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
  return services;
}

function report(result, env) {
  output({ dispatched: result.ok && Boolean(result.owner), reason: result.reason }, env);
  if (!result.ok) console.log(result.reason);
  return result;
}

async function main(
  env = process.env,
  {
    makeApi = makeGitHub,
    makeStore = makeLifecycleStore,
    now = Date.now,
    transport,
    observationFetch,
  } = {}
) {
  const { pickupStage, pickupContext, pickupAfterRelease } = require("./stage-pickup.cjs");
  const completion = env.GITHUB_EVENT_NAME === "workflow_run";
  const trigger = completion
    ? "workflow_run"
    : env.GITHUB_EVENT_NAME === "workflow_dispatch"
      ? pickupContext(env, "funded")
        ? "funded"
        : "timer"
      : env.GITHUB_EVENT_NAME === "issues"
        ? "issues"
        : "schedule";
  const canSettle =
    env.FACTORY_LIFECYCLE_MODE === "runner-time" &&
    env.FACTORY_METERED_COMPLETION === "reserved" &&
    ["schedule", "timer", "funded"].includes(trigger);
  if (!pickupEnabled(env) && !canSettle) return report(hold("HOLD_STAGE_MODE"), env);
  if (!pickupContext(env, trigger)) return report(hold("HOLD_STAGE_PICKUP_PROVENANCE"), env);
  if (
    trigger === "issues" &&
    (env.FACTORY_EVENT_PICKUP_ENABLED !== "true" ||
      env.FACTORY_OBSERVATION_INTAKE_ENABLED !== "true")
  )
    return report(hold("HOLD_STAGE_MODE"), env);
  let services;
  try {
    services = readPickupServices(env, now);
  } catch (error) {
    return report(
      hold(error?.code === "PAID_PATH_FORBIDDEN" ? error.code : "HOLD_COST_CONFIGURATION"),
      env
    );
  }
  const token = pickupToken(env);
  if (!token || !env.GITHUB_TOKEN) return report(hold("HOLD_STAGE_PICKUP_AUTHORITY"), env);
  let event;
  try {
    event = readJson(env.GITHUB_EVENT_PATH, 2000000);
  } catch {
    return report(hold("HOLD_STAGE_EVENT_UNAVAILABLE"), env);
  }
  const publicationApi = makeApi(env.GITHUB_TOKEN);
  const store = makeStore(publicationApi);
  const input = {
    env,
    store,
    api: makeApi(token),
    publicationApi,
    inputs: event?.inputs,
    services,
    now,
    transport,
    observationFetch,
    event,
  };
  const result = completion
    ? await pickupAfterRelease({
        ...input,
        settled: {
          lifecycleId: env.FACTORY_SETTLED_STAGE_LIFECYCLE_ID,
          grantId: env.FACTORY_SETTLED_STAGE_GRANT_ID,
        },
      })
    : await pickupStage(input);
  return report(result, env);
}

if (require.main === module)
  main().catch(() => {
    console.error("Protected scheduled pickup held");
    process.exitCode = 1;
  });

module.exports = { main };
