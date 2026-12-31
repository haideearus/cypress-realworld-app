// This workflow can witness an owner's Render deployment, never start one.
// The separate closure job will recheck the approval, CI, ledger and live app.
const { GitHub } = require("./github.cjs");
const { contextFromEnv } = require("./deploy.cjs");
const { waitForRelease } = require("./deploy-render.cjs");
const { verifyRenderApproval } = require("./monitor-recovery.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
const { REPOSITORY, OWNER, SHA, assertSubscriptionEnv } = require("./policy.cjs");
const workflow = REPOSITORY + "/.github/workflows/factory-render-receipt.yml@refs/heads/main";
const id = value => /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));

async function confirm({ api, context, release, ciRunId, test = verifyWeeklyTestedMain, live = waitForRelease }) {
  if (context.repository !== REPOSITORY || context.ref !== "refs/heads/main" ||
      context.workflowRef !== workflow || context.eventName !== "workflow_dispatch" ||
      context.actor !== OWNER || context.triggeringActor !== OWNER || context.runAttempt !== "1" ||
      !id(context.runId) || !id(ciRunId) || !SHA.test(release || "") ||
      context.sha !== release || context.workflowSha !== release)
    throw Error("Manual Render confirmation requires the exact owner release");
  await verifyRenderApproval(api, { id: Number(context.runId) });
  const result = await test(api, release);
  if (!result?.ok || String(result.ciRunId) !== ciRunId)
    throw Error("The release does not match the passing main CI");
  const seen = await live({ sha: release, timeoutMs: 120000, intervalMs: 8000, requestTimeoutMs: 8000 });
  if (seen?.release !== release || !seen.health || !seen.ready || !seen.frontend)
    throw Error("Release is not live");
  return { release, ciRunId };
}

async function main(env) {
  assertSubscriptionEnv(env);
  const result = await confirm({
    api: new GitHub({ token: env.GITHUB_TOKEN, retryReads: true }),
    context: contextFromEnv(env), release: env.RELEASE, ciRunId: env.CI_RUN_ID,
  });
  console.log("Verified manually approved live release", result.release, "with CI", result.ciRunId);
}
if (require.main === module)
  main(process.env).catch(() => {
    console.error("Could not verify the manual approval, release CI and live Render commit.");
    process.exitCode = 1;
  });
module.exports = { confirm };
