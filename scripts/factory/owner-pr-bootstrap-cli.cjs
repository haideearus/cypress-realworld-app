const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { SHA, stringMatch } = require("./lifecycle-contract.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { ledgerApi, ordinaryCostDeadline } = require("./pr-protection-host.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { createQuotaApprovalGitHub } = require("./offrunner-github.cjs");
const { specs } = require("./owner-pr-evidence.cjs");
const { approveOwnerProtection, authorizeBootstrapJob } = require("./owner-pr-protection.cjs");
const {
  reserveBootstrap,
  readBootstrapPlan,
  settleBootstrap,
  checkBootstrapMergeReady,
} = require("./owner-pr-bootstrap-state.cjs");

const hold = (reason) => ({ ok: false, reason: "HOLD_OWNER_PR_BOOTSTRAP_" + reason });
const repositoryRoot = resolve(__dirname, "../..");

function checkoutMatches(expectedHead) {
  try {
    const git = (...args) =>
      execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
        cwd: repositoryRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10000,
      }).trim();
    return (
      git("rev-parse", "HEAD") === expectedHead &&
      git("--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all") === ""
    );
  } catch {
    return false;
  }
}

async function runGate(kind, env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    !env.GITHUB_TOKEN ||
    !env.GITHUB_EVENT_PATH ||
    (kind === "verify" && !env.GITHUB_OUTPUT)
  )
    return hold("WORKFLOW_CONTEXT");
  const api = new GitHub({ token: env.GITHUB_TOKEN });
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const result = await authorizeBootstrapJob({
    api,
    store: new LifecycleStore(api),
    kind,
    env,
    event,
  });
  if (result.ok && kind === "verify") {
    appendFileSync(env.GITHUB_OUTPUT, `allowed=true\nrun_id=${result.runId}\nattempt=1\n`);
  }
  return result;
}

async function main(args, env = process.env) {
  const [operation, first, second, verifyRunId, reviewRunId] = args;
  const kindValid = Object.hasOwn(specs, first);
  if (operation === "gate")
    return kindValid && args.length === 2 ? runGate(first, env) : hold("INPUT");
  const approval = ["inspect", "approve"].includes(operation) && kindValid && args.length === 3;
  const reserve =
    ["reserve", "reserve-app"].includes(operation) &&
    args.length === 5 &&
    [second, verifyRunId, reviewRunId].every(numericId) &&
    verifyRunId !== reviewRunId;
  const settle = operation === "settle" && args.length === 1;
  const checkMerge = operation === "check-merge" && args.length === 2;
  const expectedHead = approval ? second : first;
  if (
    !(reserve || approval || settle || checkMerge) ||
    (!settle && !stringMatch(SHA, expectedHead))
  )
    return hold("INPUT");
  if (env.GITHUB_ACTIONS === "true") return hold("OPERATOR_HOST");
  if (!settle && !checkoutMatches(expectedHead)) return hold("REVIEWED_CHECKOUT");

  const signal = AbortSignal.timeout(120000);
  const operator = new GitHub({
    token: localGitHubToken(env),
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
      }),
  });
  if (!owner(await operator.authenticatedUser())) return hold("OPERATOR");
  const writeEnabled = reserve || settle || operation === "approve";
  const api = ledgerApi(operator, writeEnabled);
  const store = new LifecycleStore(api, { writeEnabled });
  if (settle) {
    const plan = await readBootstrapPlan(store, await store.read());
    if (plan && !checkoutMatches(plan.target.head)) return hold("REVIEWED_CHECKOUT");
    return settleBootstrap({ api, store });
  }
  if (checkMerge) {
    const result = await checkBootstrapMergeReady({ api, store });
    return result.ok && result.head !== expectedHead ? hold("REVIEWED_CHECKOUT") : result;
  }
  const costDeadline = (now) => ordinaryCostDeadline(env, now);
  if (reserve)
    return reserveBootstrap({
      api,
      store,
      expectedHead,
      reviewId: Number(second),
      reviewSource: operation === "reserve-app" ? "codex-check" : "github-review",
      verifyRunId,
      reviewRunId,
      checkCost: (current) => checkoutMatches(expectedHead) && costDeadline(current) !== null,
    });

  const kind = first;
  const plan = await readBootstrapPlan(store, await store.read());
  if (!plan || plan.target.head !== expectedHead) return hold("RESERVATION");
  const inspectOnly = operation === "inspect";
  let quotaApp;
  const decision = await approveOwnerProtection({
    bootstrap: true,
    api,
    store,
    plan,
    kind,
    signal,
    inspectOnly,
    ordinaryCostDeadline: costDeadline,
    approveWaitingProtection: (args) =>
      approveWaitingProtection({
        ...args,
        async claim(proof) {
          if (inspectOnly || !(await args.claimAvailable(proof)) || !checkoutMatches(expectedHead))
            return false;
          quotaApp = await createQuotaApprovalGitHub({
            keyFile: env.FACTORY_QUOTA_APP_KEY_FILE,
            signal,
          });
          return args.claim(proof);
        },
      }),
    requestApproval(endpoint, body) {
      const expectedPath = `${ROOT}/actions/runs/${plan.jobs[kind].runId}/deployment_protection_rule`;
      if (
        inspectOnly ||
        !quotaApp ||
        endpoint !== expectedPath ||
        !checkoutMatches(expectedHead) ||
        body?.environment_name !== specs[kind].environment ||
        body.state !== "approved" ||
        Object.keys(body).length !== 2
      )
        throw Error("Unbound bootstrap approval");
      return quotaApp.request("POST", endpoint, body);
    },
  });
  return { ok: decision.status < 400, ...decision };
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (result) => {
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 2;
    },
    () => {
      console.error("HOLD_OWNER_PR_BOOTSTRAP_OPERATOR_EVIDENCE");
      process.exitCode = 2;
    }
  );

module.exports = { main };
