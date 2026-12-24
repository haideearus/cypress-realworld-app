const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { controllerVersion, sdkLockDigest } = require("../factory/runtime-authority.cjs");
const { workflowRef, ownerMainWorkflowRef, qualificationReport } = require("../factory/v3-runtime-qualification-report.cjs");

function main([measurement], env) {
  const qualificationDispatch =
    env.GITHUB_WORKFLOW_REF === workflowRef && env.GITHUB_EVENT_NAME === "workflow_dispatch";
  const protectedOwnerMain =
    env.GITHUB_WORKFLOW_REF === ownerMainWorkflowRef && env.GITHUB_EVENT_NAME === "push" &&
    env.GITHUB_REF === "refs/heads/main" && env.GITHUB_REF_PROTECTED === "true" &&
    env.GITHUB_REPOSITORY_ID === "1453935262" && env.GITHUB_ACTOR_ID === "101267861" &&
    env.GITHUB_ACTOR === "haideearus" && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR &&
    env.GITHUB_JOB === "verify";
  if (
    !measurement ||
    !(qualificationDispatch || protectedOwnerMain) ||
    env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    env.GITHUB_SHA !== env.GITHUB_WORKFLOW_SHA ||
    env.GITHUB_SHA !== execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() ||
    !fs.lstatSync(measurement).isFile() ||
    fs.statSync(measurement).size > 4096
  )
    throw Error("QUALIFICATION_SOURCE_UNVERIFIED");
  const report = qualificationReport({
    commit: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    sourceWorkflowRef: env.GITHUB_WORKFLOW_REF,
    controllerDigest: controllerVersion(),
    sdkLockDigest: sdkLockDigest(),
    sdk: JSON.parse(fs.readFileSync(measurement, "utf8")),
  });
  console.log(JSON.stringify(report));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2), process.env);
  } catch {
    console.error("Runtime qualification observation could not be verified.");
    process.exitCode = 1;
  }
}

module.exports = { qualificationReport };
