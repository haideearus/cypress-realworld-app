const { LifecycleStore } = require("./lifecycle-store.cjs");
const { assertSubscriptionEnv, assertZeroCostConfig } = require("./cost-guard.cjs");
const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { runSponsorTick } = require("./supervision-funding.cjs");
const { OWNER, OWNER_ID, pickupWindowStart } = require("./wake-contract.cjs");
const { readObservationTrialPolicy } = require("./observation-trial-policy.cjs");

const hold = (reason) => ({ ok: false, reason });
const makeAppClient = (options) => require("./offrunner-github.cjs").createOffRunnerGitHub(options);
const variablePaths = new Set([
  `${ROOT}/actions/variables/FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID`,
  `${ROOT}/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY`,
]);

function makeLocalOwnerClient({ env, signal }) {
  return new GitHub({
    token: localGitHubToken(env),
    fetch: (url, options) => fetch(url, {
      ...options,
      signal: signal && options.signal ? AbortSignal.any([signal, options.signal]) : (signal ?? options.signal),
    }),
  });
}

function createOwnerConfigApi({ env = process.env, signal, makeOwnerClient = makeLocalOwnerClient } = {}) {
  let verified;
  async function verifiedClient(path) {
    if (!variablePaths.has(path)) throw Error("Outside supervisor configuration read scope");
    signal?.throwIfAborted();
    verified ??= (async () => {
      const client = await makeOwnerClient({ env, signal });
      const user = await client.authenticatedUser();
      if (user?.id !== OWNER_ID || user.login !== OWNER || user.type !== "User")
        throw Error("Supervisor configuration requires the repository owner");
      return client;
    })();
    const client = await verified;
    signal?.throwIfAborted();
    return client;
  }

  // This credential is only for the two repository variables the App cannot read.
  return Object.freeze({
    async request(method, path, body) {
      if (method !== "GET" || body !== undefined) throw Error("Supervisor configuration is read-only");
      return (await verifiedClient(path)).request("GET", path);
    },
    async readPage(path) {
      return (await verifiedClient(path)).readPage(path);
    },
  });
}

async function main(
  env = process.env,
  {
    now = Date.now,
    makeApi = makeAppClient,
    makeConfigApi = createOwnerConfigApi,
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
    const trial = readObservationTrialPolicy(env);
    if (trial === null || (!trial && env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT))
      return hold("HOLD_COST_CONFIGURATION");
    if (trial) {
      // The request validates the scoped receipt against the verified protected
      // head. Reading terminal grants stays available after the trial expires.
      assertSubscriptionEnv(env, false);
    } else {
      const policy = env.FACTORY_ZERO_COST_POLICY;
      if (typeof policy === "string" && policy.length <= 24000) services = JSON.parse(policy);
      assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
    }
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
    const configApi = makeConfigApi({ env, signal });
    return await runSponsorTick({ store, api, configApi, env, services, tick, controller, signal });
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

module.exports = { main, createOwnerConfigApi };
