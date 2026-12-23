const { GitHub } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { Controller, readJson, output } = require("./controller.cjs");
const { assertSubscriptionEnv, assertZeroCostConfig } = require("./cost-guard.cjs");
const { runReceiver } = require("./metered-completion.cjs");
const { publishTicketUsage } = require("./ticket-usage-comment.cjs");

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
  const effectAdmission = env.FACTORY_COMPLETION_OPERATION === "admit-code-publication";
  const codePublisher =
    !effectAdmission &&
    env.FACTORY_TICKET_EFFECT_TOKEN &&
    new Controller(
      new GitHub({ token: env.FACTORY_TICKET_EFFECT_TOKEN }),
      {
        enabled: env.FACTORY_ENABLED === "true",
        automatic: env.FACTORY_AUTOMATION_ENABLED === "true",
        manualPilotEnv: require("./manual-v3-pilot.cjs").manualPilotMode(env) ? env : null,
        appSlug: env.FACTORY_GITHUB_APP_SLUG,
      },
      {}
    );
  const result = await runReceiver({
    store,
    api,
    env,
    inputs,
    authorizeOrdinary,
    effectAdmission,
    codePublisher,
    async onTicketSettled(ticket) {
      const deadline = AbortSignal.timeout(4000);
      const reportApi = new GitHub({
        token: env.GITHUB_TOKEN,
        fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.any([deadline, options.signal]) }),
      });
      const saved = await publishTicketUsage({ api: reportApi, store: new LifecycleStore(reportApi), ...ticket });
      if (!saved) console.warn("Ticket usage comment could not be updated.");
    },
  });
  if (effectAdmission && result.ok) output({ codePublicationAdmitted: true }, env);
  return result;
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
