const { GitHub, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { ledgerApi, ordinaryCostDeadline } = require("./pr-protection-host.cjs");
const { owner } = require("./protected-job-claim.cjs");

async function main(args, env = process.env) {
  const [operation, pullId, reviewId, verifyRunId, reviewRunId] = args;
  const reserve =
    operation === "reserve" &&
    args.length === 5 &&
    [reviewId, verifyRunId, reviewRunId].every(numericId) &&
    verifyRunId !== reviewRunId;
  const settle = operation === "settle" && args.length === 2;
  const checkMerge = operation === "check-merge" && args.length === 2;
  if ((!reserve && !settle && !checkMerge) || !numericId(pullId))
    return {
      ok: false,
      reason: "HOLD_OWNER_PR_INPUT",
      usage: [
        "node scripts/factory/owner-pr-cli.cjs reserve PR REVIEW_ID VERIFY_RUN_ID REVIEW_RUN_ID",
        "node scripts/factory/owner-pr-cli.cjs settle PR",
        "node scripts/factory/owner-pr-cli.cjs check-merge PR",
      ],
    };
  if (env.GITHUB_ACTIONS === "true") return { ok: false, reason: "HOLD_OWNER_PR_HOST" };

  const signal = AbortSignal.timeout(120000);
  const operator = new GitHub({
    token: localGitHubToken(env),
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
      }),
  });
  if (!owner(await operator.authenticatedUser()))
    return { ok: false, reason: "HOLD_OWNER_PR_OPERATOR" };

  const api = ledgerApi(operator, !checkMerge);
  const store = new LifecycleStore(api, { writeEnabled: !checkMerge });
  const pull = Number(pullId);
  const {
    reserveOwnerPR,
    settleOwnerPR,
    checkOwnerMergeReady,
  } = require("./owner-pr-maintenance.cjs");
  if (checkMerge) return checkOwnerMergeReady({ api, store, pull });
  if (settle) return settleOwnerPR({ api, store, pull });
  return reserveOwnerPR({
    api,
    store,
    pull,
    reviewId: Number(reviewId),
    verifyRunId,
    reviewRunId,
    checkCost: (current) => ordinaryCostDeadline(env, current) !== null,
  });
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (result) => {
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 2;
    },
    () => {
      console.error("HOLD_OWNER_PR_OPERATOR_EVIDENCE");
      process.exitCode = 2;
    }
  );

module.exports = { main };
