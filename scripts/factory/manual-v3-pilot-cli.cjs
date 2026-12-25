const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");
const { GitHub, localGitHubToken } = require("./github.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { ledgerApi } = require("./pr-protection-host.cjs");
const { SHA, stringMatch } = require("./lifecycle-contract.cjs");
const { MANUAL_PILOT_ISSUE, prepareManualPilotRebase } = require("./manual-v3-pilot.cjs");

const hold = (reason) => ({ ok: false, reason });
const root = resolve(__dirname, "../..");

function checkoutMatches(head) {
  const git = (...args) => execFileSync("git", args, {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
  }).trim();
  return git("rev-parse", "HEAD") === head &&
    git("--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all") === "";
}

async function main(args, env = process.env) {
  const [operation, head, runId] = args;
  const proofOnly = operation === "proof" && args.length === 3;
  const renewal = ["inspect-renewal", "renew"].includes(operation) && args.length === 3;
  if ((!renewal && !proofOnly && (args.length !== 2 || !["inspect", "rebase"].includes(operation))) || !stringMatch(SHA, head))
    return hold("HOLD_MANUAL_PILOT_INPUT");
  if (env.GITHUB_ACTIONS === "true" || !checkoutMatches(head)) return hold("HOLD_MANUAL_PILOT_CHECKOUT");
  const operator = new GitHub({ token: localGitHubToken(env) });
  if (!owner(await operator.authenticatedUser())) return hold("HOLD_MANUAL_PILOT_OPERATOR");
  const writable = operation === "rebase" || operation === "renew";
  const api = ledgerApi(operator, writable);
  const store = new LifecycleStore(api, { writeEnabled: writable });
  if (renewal)
    return require("./manual-pilot-renewal.cjs").renewManualPilot({
      api, store, head, runId, env, write: writable, checkoutMatches,
    });
  if (proofOnly)
    return require("./manual-v3-pilot-proof.cjs").prepareManualPilotProof({ api: operator, store, head, runId, env });
  const prepared = await prepareManualPilotRebase({ api, store, head, env });
  if (!prepared.ok) return prepared;
  if (!writable)
    return { ok: true, reason: "MANUAL_PILOT_REBASE_READY", issue: MANUAL_PILOT_ISSUE, head, ciRunId: prepared.ciRunId };
  if (!checkoutMatches(head)) return hold("HOLD_MANUAL_PILOT_CHECKOUT");
  const result = await store.recordManualPilotRebase(prepared.proof);
  return result.ok ? { ...result, reason: "MANUAL_PILOT_REBASED", issue: MANUAL_PILOT_ISSUE, head } : result;
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (result) => {
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 2;
    },
    () => {
      console.log(JSON.stringify(hold("HOLD_MANUAL_V3_PILOT")));
      process.exitCode = 2;
    }
  );

module.exports = { main };
