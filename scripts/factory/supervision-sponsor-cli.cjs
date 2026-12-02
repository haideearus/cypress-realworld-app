const { LifecycleStore } = require("./lifecycle-store.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { runSponsorTick } = require("./supervision-funding.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const hold = (reason) => ({ ok: false, reason });
const makeAppClient = (options) => require("./offrunner-github.cjs").createOffRunnerGitHub(options);

async function main(
  env = process.env,
  {
    now = Date.now,
    makeApi = makeAppClient,
    makeStore = (api, clock) => new LifecycleStore(api, { writeEnabled: true, now: clock }),
    tick = pickupWindowStart(now()),
    controller,
    signal = AbortSignal.timeout(25000),
  } = {}
) {
  if (env.GITHUB_ACTIONS === "true") return hold("HOLD_SUPERVISION_HOST");
  if (env.FACTORY_SUPERVISION_MODE !== "reserved" || pickupWindowStart(now()) !== tick)
    return hold("HOLD_SUPERVISION_WINDOW");
  if (signal.aborted) return hold("HOLD_SUPERVISION_DEADLINE");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  let services;
  try {
    const policy = env.FACTORY_ZERO_COST_POLICY;
    if (typeof policy === "string" && policy.length <= 24000) services = JSON.parse(policy);
    assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
  } catch (error) {
    return hold(error?.code === "PAID_PATH_FORBIDDEN" ? error.code : "HOLD_COST_CONFIGURATION");
  }
  try {
    const api = await makeApi({
      appId: env.FACTORY_SUPERVISION_APP_ID,
      installationId: env.FACTORY_SUPERVISION_INSTALLATION_ID,
      keyFile: env.FACTORY_SUPERVISION_KEY_FILE,
      permissions: { actions: "write", contents: "write" },
      now,
      signal,
    });
    const store = makeStore(api, now);
    return await runSponsorTick({ store, api, env, services, tick, controller, signal });
  } catch {
    return hold(signal.aborted ? "HOLD_SUPERVISION_DEADLINE" : "HOLD_SUPERVISION_AUTHORITY");
  }
}

if (require.main === module)
  main()
    .then((result) => {
      console.log(JSON.stringify(result));
      if (!result.ok && result.reason !== "HOLD_SUPERVISION_DUPLICATE") process.exitCode = 1;
    })
    .catch(() => {
      console.error("HOLD_SUPERVISION_EVIDENCE");
      process.exitCode = 1;
    });

module.exports = { main };
