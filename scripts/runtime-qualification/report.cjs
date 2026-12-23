const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { controllerVersion, sdkLockDigest } = require("../factory/runtime-authority.cjs");
const { exact, hash, stringMatch } = require("../factory/lifecycle-contract.cjs");
const { observedStop } = require("./sdk-child.cjs");

const workflowRef =
  "haideearus/cypress-realworld-app/.github/workflows/factory-v3-runtime-qualification.yml@refs/heads/main";
const hashShape = /^[a-f0-9]{64}$/;
const measuredMs = (value) => Number.isSafeInteger(value) && value > 0 && value <= 60_000;

function qualificationReport({ commit, runId, runAttempt, controllerDigest, sdkLockDigest, sdk }) {
  if (
    !stringMatch(/^[a-f0-9]{40}$/, commit) ||
    !stringMatch(/^[1-9][0-9]{0,19}$/, runId) ||
    runAttempt !== "1" ||
    ![controllerDigest, sdkLockDigest].every((value) => stringMatch(hashShape, value))
  )
    throw Error("QUALIFICATION_SOURCE_UNVERIFIED");
  if (
    !exact(sdk, [
      "state",
      "sdkSha256",
      "binarySha256",
      "initializedMs",
      "normalCloseMs",
      "abortProcessExitMs",
      "normalExit",
      "abortExit",
      "configRemoved",
    ]) ||
    sdk.state !== "measured" ||
    sdk.configRemoved !== true ||
    !observedStop(sdk.normalExit) ||
    !observedStop(sdk.abortExit) ||
    ![sdk.sdkSha256, sdk.binarySha256].every((value) => stringMatch(hashShape, value)) ||
    ![sdk.initializedMs, sdk.normalCloseMs, sdk.abortProcessExitMs].every(measuredMs)
  )
    throw Error("QUALIFICATION_SDK_MEASUREMENTS_UNVERIFIED");

  const report = {
    version: 1,
    kind: "model-free-runtime-observation",
    qualification: "HOLD_RUNTIME_CAPABILITY",
    modelCalls: 0,
    source: { commit, controllerDigest, sdkLockDigest },
    run: { id: runId, attempt: 1, workflowRef },
    sdk,
    missingLiveEvidence: [
      "included-code",
      "independent-review",
      "interruption-within-reservation",
      "checkpoint-recovery",
      "provider-reset-signal",
    ],
  };
  return { ...report, evidenceDigest: hash(report) };
}

function main([measurement], env) {
  if (
    !measurement ||
    env.GITHUB_WORKFLOW_REF !== workflowRef ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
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
