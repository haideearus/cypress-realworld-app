const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { SHA, stringMatch } = require("./lifecycle-contract.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { ledgerApi, ordinaryCostAuthorization } = require("./pr-protection-host.cjs");
const { createQuotaApprovalGitHub } = require("./offrunner-github.cjs");
const { specs } = require("./owner-pr-evidence.cjs");
const { approveOwnerMainCI, authorizeOwnerMainCI } = require("./owner-main-ci.cjs");

const hold = (reason) => ({ ok: false, reason: "HOLD_OWNER_MAIN_CI_" + reason });
const repositoryRoot = resolve(__dirname, "../..");

function checkoutMatches(head) {
  try {
    const git = (...args) => execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: repositoryRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
    }).trim();
    return git("rev-parse", "HEAD") === head &&
      git("--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all") === "";
  } catch {
    return false;
  }
}

function gateOutputs(result) {
  const base = result?.measurementBase;
  if (result?.ok !== true || result.reason !== "OWNER_MAIN_CI_VERIFIED" ||
      !numericId(result.runId) || result.attempt !== 1 ||
      (base !== undefined && !stringMatch(SHA, base))) return "";
  return "allowed=true\nrun_id=" + result.runId + "\nattempt=1\n" +
    (base === undefined ? "" : "sdk_base=" + base + "\n");
}

async function main(args, env = process.env) {
  const [operation, head, runId] = args;
  if (operation === "gate") {
    if (args.length !== 1 || env.GITHUB_ACTIONS !== "true" || !env.GITHUB_TOKEN ||
        !env.GITHUB_EVENT_PATH || !env.GITHUB_OUTPUT) return hold("WORKFLOW_CONTEXT");
    const api = new GitHub({ token: env.GITHUB_TOKEN });
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const result = await authorizeOwnerMainCI({ api, store: new LifecycleStore(api), env, event });
    const outputs = gateOutputs(result);
    if (result.ok && !outputs) return hold("GATE_OUTPUTS");
    if (outputs) appendFileSync(env.GITHUB_OUTPUT, outputs);
    return result;
  }

  if (!["inspect", "approve"].includes(operation) || args.length !== 3 ||
      !stringMatch(SHA, head) || !numericId(runId)) return hold("INPUT");
  if (env.GITHUB_ACTIONS === "true" || !checkoutMatches(head)) return hold("OPERATOR_CHECKOUT");
  const signal = AbortSignal.timeout(120000);
  const token = localGitHubToken(env);
  const operator = new GitHub({
    token,
    fetch: (url, opts) => fetch(url, {
      ...opts,
      signal: opts.signal ? AbortSignal.any([signal, opts.signal]) : signal,
    }),
  });
  if (!owner(await operator.authenticatedUser())) return hold("OPERATOR");
  const inspectOnly = operation === "inspect";
  const api = ledgerApi(operator, !inspectOnly);
  const store = new LifecycleStore(api, { writeEnabled: !inspectOnly });
  // An expired operator read deadline must still allow restoring a known-unsent delivery.
  const approvalRecoveryStore = inspectOnly ? undefined : new LifecycleStore(
    ledgerApi(new GitHub({ token }), true), { writeEnabled: true });
  let quotaApp;
  const result = await approveOwnerMainCI({
    api, store, approvalRecoveryStore, head, runId, signal, inspectOnly,
    authorizeCost: (now) => ordinaryCostAuthorization(env, now),
    async prepareApproval() {
      if (inspectOnly || !checkoutMatches(head)) throw Error("Unbound owner main CI approval");
      signal.throwIfAborted();
      // The callback has its own request timeout after the ledger commit.
      quotaApp = await createQuotaApprovalGitHub({ keyFile: env.FACTORY_QUOTA_APP_KEY_FILE });
    },
    checkApprovalSend(endpoint, body) {
      if (inspectOnly || !quotaApp || !checkoutMatches(head) ||
          endpoint !== ROOT + "/actions/runs/" + runId + "/deployment_protection_rule" ||
          body?.environment_name !== specs.verify.environment || body.state !== "approved" ||
          Object.keys(body).length !== 2) throw Error("Unbound owner main CI approval");
    },
    requestApproval(endpoint, body) {
      return quotaApp.request("POST", endpoint, body);
    },
  });
  return { ok: result.status < 400, ...result };
}

if (require.main === module)
  main(process.argv.slice(2)).then((result) => {
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  }).catch(() => {
    console.error("HOLD_OWNER_MAIN_CI_EVIDENCE");
    process.exitCode = 2;
  });

module.exports = { main, gateOutputs };
