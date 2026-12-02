const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { roles } = require("./native-ci-protection.cjs");
const { approveWaitingNativeCI } = require("./ci-admission.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { createQuotaApprovalGitHub } = require("./offrunner-github.cjs");
const { approveTrialJob, trialRoles } = require("./trial-protection.cjs");

const hold = (code) => ({ status: 503, code });
const supported = (role) =>
  Object.hasOwn(roles, role) || Object.hasOwn(trialRoles, role) || role === "review-status";

// The operator identity can read provider evidence and CAS the factory/state ref.
// The separate App signs the decision. Neither client is exposed to PR code.
function ledgerApi(client, writeEnabled) {
  const gitObjects = ["/git/blobs", "/git/trees", "/git/commits"].map((suffix) => ROOT + suffix);
  return {
    readPage: (path) => client.readPage(path),
    request(method, path, body) {
      if (method === "GET" && body === undefined) return client.request(method, path);
      if (
        writeEnabled &&
        ((method === "POST" && gitObjects.includes(path)) ||
          (method === "PATCH" &&
            path === ROOT + "/git/refs/heads/factory/state" &&
            body?.force === false &&
            /^[a-f0-9]{40}$/.test(body.sha) &&
            Object.keys(body).length === 2))
      )
        return client.request(method, path, body);
      throw Error("Outside operator ledger authority");
    },
  };
}

async function decideProtection({
  store,
  api,
  runId,
  role,
  mode = "inspect",
  openApproval,
  signal,
}) {
  if (!numericId(runId) || !supported(role) || !["inspect", "approve"].includes(mode))
    return hold("HOLD_PROTECTION_INPUT");
  signal?.throwIfAborted();
  const snapshot = await store.read();
  if (snapshot.legacy) return { ...hold("HOLD_LEGACY_LEDGER"), ledgerRef: snapshot.ref };
  if (snapshot.state.stopped) return { ...hold("FACTORY_STOPPED"), ledgerRef: snapshot.ref };
  const inspectOnly = mode === "inspect";
  const decide =
    role === "review-status"
      ? require("./initial-review-check.cjs").approveWaitingInitialReview
      : Object.hasOwn(trialRoles, role)
        ? approveTrialJob
        : approveWaitingNativeCI;
  let sendApproval;
  return decide({
    api,
    store,
    runId,
    role,
    signal,
    inspectOnly,
    approveWaitingProtection(args) {
      return approveWaitingProtection({
        ...args,
        inspectOnly,
        async claim(proof) {
          if (inspectOnly || !(await args.claimAvailable(proof))) return false;
          // Verify usable installation credentials before consuming the one-shot claim.
          sendApproval = await openApproval();
          if (typeof sendApproval !== "function") return false;
          return args.claim(proof);
        },
      });
    },
    requestApproval(endpoint, body) {
      if (inspectOnly || !sendApproval) throw Error("App decision unavailable");
      return sendApproval(endpoint, body);
    },
  });
}

async function main(argv, env = process.env) {
  const [mode, target, role] = argv;
  const scanning = ["scan-once", "watch"].includes(target) && argv.length === 2;
  const oneRole = numericId(target) && supported(role) && argv.length === 3;
  if (
    env.GITHUB_ACTIONS === "true" ||
    (!scanning && !oneRole) ||
    !["approve", "inspect"].includes(mode)
  )
    throw Error("Invalid operator invocation");
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const signal = target === "watch" ? lifetime.signal : AbortSignal.timeout(120000);
  const transport = (url, options) =>
    fetch(url, {
      ...options,
      signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
    });
  const operator = new GitHub({ token: localGitHubToken(env), fetch: transport });
  const api = ledgerApi(operator, mode === "approve");
  const store = new LifecycleStore(api, { writeEnabled: mode === "approve" });
  const decide = ({ runId, role, signal }) =>
    decideProtection({
      store,
      api,
      mode,
      runId,
      role,
      signal,
      async openApproval() {
        const environment =
          role === "review-status"
            ? "factory-pr-quota-review-status"
            : (trialRoles[role] ?? roles[role]).environment;
        const approval = await createQuotaApprovalGitHub({
          keyFile: env.FACTORY_QUOTA_APP_KEY_FILE,
          signal,
        });
        return (endpoint, body) => {
          if (
            endpoint !== ROOT + "/actions/runs/" + runId + "/deployment_protection_rule" ||
            body?.environment_name !== environment ||
            body.state !== "approved" ||
            Object.keys(body).length !== 2
          )
            throw Error("Unbound quota App decision");
          return approval.request("POST", endpoint, body);
        };
      },
    });
  const report = (result) => console.log(JSON.stringify({ mode, ...result }));
  if (target === "watch") {
    const { watchProtection } = require("./pr-protection-scan.cjs");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      await watchProtection({ store, api, decide, signal, onScan: report });
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return 0;
  }
  const decision = scanning
    ? await require("./pr-protection-scan.cjs").scanOnce({ store, api, decide, signal })
    : { runId: target, role, ...(await decide({ runId: target, role, signal })) };
  report(decision);
  return decision.status >= 400 ? 2 : 0;
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error("HOLD_OPERATOR_EVIDENCE");
      process.exitCode = 2;
    }
  );
module.exports = { decideProtection, ledgerApi };
