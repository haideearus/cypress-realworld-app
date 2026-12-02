const { GitHub } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { readJson } = require("./controller.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { runReceiver } = require("./metered-completion.cjs");

async function main(env = process.env) {
  if (
    !env.GITHUB_TOKEN ||
    env.CLAUDE_CODE_OAUTH_TOKEN ||
    typeof env.FACTORY_ZERO_COST_POLICY !== "string" ||
    env.FACTORY_ZERO_COST_POLICY.length > 24000
  )
    throw Error("Missing protected completion configuration");
  const services = JSON.parse(env.FACTORY_ZERO_COST_POLICY);
  assertZeroCostConfig({ env, services, requiresModel: false });
  const { inputs } = readJson(env.GITHUB_EVENT_PATH, 2000000);
  const api = new GitHub({ token: env.GITHUB_TOKEN, retryReads: true });
  const store = new LifecycleStore(api, { writeEnabled: true });
  return runReceiver({ store, api, env, inputs });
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
