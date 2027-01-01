const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { SHA, stringMatch } = require("./lifecycle-contract.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { ledgerApi, ordinaryCostAuthorization } = require("./pr-protection-host.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { createQuotaApprovalGitHub } = require("./offrunner-github.cjs");
const {
  BOOTSTRAP_PULL, TRIAL_BOOTSTRAP_KEY, REGISTRY_BOOTSTRAP_KEY,
  QUALIFICATION_LANE, EXERCISE_PERMIT_LANE, REGULAR_ROLES_LANE,
  RECOVERY_SETUP_LANE, RECOVERY_PERMIT_LANE, DURABLE_SETUP_LANE, DURABLE_PERMIT_LANE,
  PUBLICATION_SETUP_LANE, LIVE_BASE_LANE, ORDER_LANE, PUBLICATION_PERMIT_LANE,
  VERDICT_LANE, VERDICT_PERMIT_LANE,
  RENEW_LANE, RENEW_PERMIT_LANE, RENEW_ROLES_LANE,
  CLOSURE_LANE, COMPLETION_LANE,
  CORRECTION_LANE, CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE,
  RECEIPT_LANE, RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE,
  BOUNDS_LANE, BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE,
  WEEKLY_LANE, WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE,
  MEASUREMENT_LANE, TERMINAL_LANE, TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE,
  PAGINATION_LANE, PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE,
  CONTINUOUS_LANE, BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE,
  REWORK_RETRY_LANE, REWORK_PERMIT_LANE,
  CHECKPOINT_LANE,
  HANDOFF_LANE,
  PILOT_RENEWAL_LANE,
  REGISTRY_RECOVERY_BOOTSTRAP_KEY, REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY, REGISTRY_RETRY_BOOTSTRAP_KEY, specs,
} = require("./owner-pr-evidence.cjs");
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

const trialOperations = Object.freeze({
  "reserve-trial-app": "reserve-app",
  "inspect-trial": "inspect",
  "approve-trial": "approve",
  "settle-trial": "settle",
  "check-merge-trial": "check-merge",
});

const registryOperations = Object.freeze(Object.fromEntries([
  ["registry", REGISTRY_BOOTSTRAP_KEY],
  ["registry-recovery", REGISTRY_RECOVERY_BOOTSTRAP_KEY],
  ["registry-requalification", REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY],
  ["qualification", QUALIFICATION_LANE],
  ["exercise-permit", EXERCISE_PERMIT_LANE],
  ["recover", RECOVERY_SETUP_LANE],
  ["recover-permit", RECOVERY_PERMIT_LANE],
  ["durable", DURABLE_SETUP_LANE],
  ["durable-permit", DURABLE_PERMIT_LANE],
  ["publication", PUBLICATION_SETUP_LANE],
  ["live-base", LIVE_BASE_LANE],
  ["ticket-order", ORDER_LANE],
  ["closure", CLOSURE_LANE],
  ["completion", COMPLETION_LANE],
  ["ordinary-recovery", CORRECTION_LANE],
  ["ordinary-recovery-permit", CORRECTION_PERMIT_LANE],
  ["ordinary-recovery-install", CORRECTION_ROLES_LANE],
  ["receipt-setup", RECEIPT_LANE],
  ["receipt-permit", RECEIPT_PERMIT_LANE],
  ["receipt-install", RECEIPT_ROLES_LANE],
  ["bounds-setup", BOUNDS_LANE],
  ["bounds-permit", BOUNDS_PERMIT_LANE],
  ["bounds-install", BOUNDS_ROLES_LANE],
  ["weekly-setup", WEEKLY_LANE],
  ["weekly-permit", WEEKLY_PERMIT_LANE],
  ["weekly-install", WEEKLY_ROLES_LANE],
  ["terminal-setup", TERMINAL_LANE],
  ["terminal-measurement", MEASUREMENT_LANE],
  ["terminal-permit", TERMINAL_PERMIT_LANE],
  ["terminal-install", TERMINAL_ROLES_LANE],
  ["pagination-setup", PAGINATION_LANE],
  ["pagination-permit", PAGINATION_PERMIT_LANE],
  ["pagination-install", PAGINATION_ROLES_LANE],
  ["continuous-setup", CONTINUOUS_LANE],
  ["balance-permit", BALANCE_PERMIT_LANE],
  ["continuous-install", CONTINUOUS_ROLES_LANE],
  ["regular-setup", RENEW_LANE],
  ["label-permit", RENEW_PERMIT_LANE],
  ["regular-install", RENEW_ROLES_LANE],
  ["rework-retry", REWORK_RETRY_LANE],
  ["rework-measurement", REWORK_PERMIT_LANE],
  ["verdict", VERDICT_LANE],
  ["verdict-measurement", VERDICT_PERMIT_LANE],
  ["publication-permit", PUBLICATION_PERMIT_LANE],
  ["regular", REGULAR_ROLES_LANE],
  ["checkpoint", CHECKPOINT_LANE],
  ["handoff", HANDOFF_LANE],
  ["pilot-renewal", PILOT_RENEWAL_LANE],
  ["registry-retry", REGISTRY_RETRY_BOOTSTRAP_KEY],
].flatMap(([lane, key]) => [
  [`reserve-${lane}-app`, { key, operation: "reserve-app" }],
  ...["inspect", "approve", "settle", "check-merge"].map(operation => [`${operation}-${lane}`, { key, operation }]),
])));

function retryCostAuthorization(proof, env, now, issue = 373) {
  const cost = ordinaryCostAuthorization(env, now);
  const { exactPilot, pilotCostDigest } = require("./pilot-runtime-scope.cjs");
  const exercise = require("./qualification-exercise.cjs").forIssue(issue);
  if (!cost || proof?.scope?.issue !== issue || (![373, 433].includes(issue) && !exercise.selected(proof.scope)) ||
      !exactPilot(proof, issue === 433 ? "review" : "code", { ...proof.scope, now }) ||
      pilotCostDigest(proof) !== cost.costPolicyDigest ||
      proof.scope.expiresAt !== cost.costPolicyExpiresAt) return null;
  if (proof.scope.renewal &&
      proof.scope.renewal.verifiedAt !== JSON.parse(env.FACTORY_ZERO_COST_POLICY).verifiedAt) return null;
  return cost;
}

async function main(args, env = process.env) {
  const [command, ...input] = args;
  const trial = Object.hasOwn(trialOperations, command);
  const registry = Object.hasOwn(registryOperations, command) ? registryOperations[command] : null;
  const key = trial ? TRIAL_BOOTSTRAP_KEY : registry?.key ?? "initial";
  const operation = trial ? trialOperations[command] : registry?.operation ?? command;
  let pull = BOOTSTRAP_PULL;
  if (operation === "reserve-app" && (trial || registry)) {
    const number = input.shift();
    if (!numericId(number) || Number(number) <= BOOTSTRAP_PULL) return hold("INPUT");
    pull = Number(number);
  }
  const [first, second, verifyRunId, reviewRunId] = input;
  const kindValid = Object.hasOwn(specs, first);
  if (operation === "gate")
    return kindValid && input.length === 1 ? runGate(first, env) : hold("INPUT");
  const approval = ["inspect", "approve"].includes(operation) && kindValid && input.length === 2;
  const reserve =
    ["reserve", "reserve-app"].includes(operation) &&
    input.length === 4 &&
    [second, verifyRunId, reviewRunId].every(numericId) &&
    verifyRunId !== reviewRunId;
  const settle = operation === "settle" && input.length === 0;
  const checkMerge = operation === "check-merge" && input.length === 1;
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
    const plan = await readBootstrapPlan(store, await store.read(), key);
    if (plan && !checkoutMatches(plan.target.head)) return hold("REVIEWED_CHECKOUT");
    return settleBootstrap({ api, store, key });
  }
  if (checkMerge) {
    const result = await checkBootstrapMergeReady({ api, store, key });
    return result.ok && result.head !== expectedHead ? hold("REVIEWED_CHECKOUT") : result;
  }
  const otherLaneCost = (now) => [REGISTRY_RETRY_BOOTSTRAP_KEY, EXERCISE_PERMIT_LANE, RECOVERY_PERMIT_LANE, DURABLE_PERMIT_LANE, PUBLICATION_PERMIT_LANE, VERDICT_PERMIT_LANE, REWORK_PERMIT_LANE, RENEW_PERMIT_LANE, BALANCE_PERMIT_LANE, PAGINATION_PERMIT_LANE, TERMINAL_PERMIT_LANE, WEEKLY_PERMIT_LANE, BOUNDS_PERMIT_LANE, RECEIPT_PERMIT_LANE].includes(key)
    ? retryCostAuthorization(require("./runtime-capabilities.json").records.at(-1)?.proof, env, now,
        key === RECEIPT_PERMIT_LANE ? 503 : [WEEKLY_PERMIT_LANE, BOUNDS_PERMIT_LANE].includes(key) ? 483 : key === TERMINAL_PERMIT_LANE ? 464 : [BALANCE_PERMIT_LANE, PAGINATION_PERMIT_LANE].includes(key) ? 457 : key === RENEW_PERMIT_LANE ? 443 : key === REGISTRY_RETRY_BOOTSTRAP_KEY ? 373 : [VERDICT_PERMIT_LANE, REWORK_PERMIT_LANE].includes(key) ? 433 : require("./qualification-exercise.cjs").issue)
    : ordinaryCostAuthorization(env, now);
  const authorizeCost = (now) => {
    if (key !== CORRECTION_PERMIT_LANE) return otherLaneCost(now);
    const records = require("./runtime-capabilities.json").records;
    const q = require("./qualification-exercise.cjs").receiverFrom(records);
    return q && records.length === 31 ? retryCostAuthorization(records[30].proof, env, now, q.issue) : null;
  };
  const costDeadline = (now) => {
    const cost = authorizeCost(now);
    return cost ? Date.parse(cost.costPolicyExpiresAt) : null;
  };
  if (reserve)
    return reserveBootstrap({
      api,
      store,
      expectedHead,
      key,
      pull,
      reviewId: Number(second),
      reviewSource: operation === "reserve-app" ? "codex-check" : "github-review",
      verifyRunId,
      reviewRunId,
      ...(registry ? {
        authorizeRegistryCost: (current) => checkoutMatches(expectedHead) && authorizeCost(current),
      } : {
        checkCost: (current) => checkoutMatches(expectedHead) && costDeadline(current) !== null,
      }),
    });

  const kind = first;
  const plan = await readBootstrapPlan(store, await store.read(), key);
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

module.exports = { main, retryCostAuthorization };
