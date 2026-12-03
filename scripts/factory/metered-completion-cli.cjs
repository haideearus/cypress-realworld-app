const { GitHub } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { readJson } = require("./controller.cjs");
const { assertSubscriptionEnv, assertZeroCostConfig } = require("./cost-guard.cjs");
const { runReceiver } = require("./metered-completion.cjs");

async function main(env = process.env) {
  if (!env.GITHUB_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN)
    throw Error("Missing protected completion configuration");
  assertSubscriptionEnv(env, false);
  const authorizeOrdinary = () => {
    const raw = env.FACTORY_ZERO_COST_POLICY;
    if (typeof raw !== "string" || raw.length > 24000)
      throw Error("Missing protected completion configuration");
    assertZeroCostConfig({ env, services: JSON.parse(raw), requiresModel: false });
  };
  const scoped = env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT;
  if (typeof scoped !== "string" || !scoped || scoped.length > 4096) authorizeOrdinary();
  const { inputs } = readJson(env.GITHUB_EVENT_PATH, 2000000);
  const api = new GitHub({ token: env.GITHUB_TOKEN, retryReads: true });
  const store = new LifecycleStore(api, { writeEnabled: true });
  return runReceiver({ store, api, env, inputs, authorizeOrdinary });
}

if (require.main === module)
  main()
    .then((result) => {
      if (!result.ok) {
        console.error(result.reason);
        process.exitCode = 1;
      }
    })
    .catch(() => {
      console.error("Protected metered completion held");
      process.exitCode = 1;
    });
