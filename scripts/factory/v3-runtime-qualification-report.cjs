const { exact, hash, stringMatch } = require("./lifecycle-contract.cjs");

function observedStop(exit) {
  return (
    exit &&
    Object.keys(exit).length === 2 &&
    ((exit.code === 0 && exit.signal === null) ||
      (exit.code === null && ["SIGTERM", "SIGKILL"].includes(exit.signal)))
  );
}

const workflowRef =
  "haideearus/cypress-realworld-app/.github/workflows/factory-v3-runtime-qualification.yml@refs/heads/main";
const ownerMainWorkflowRef =
  "haideearus/cypress-realworld-app/.github/workflows/factory-ci.yml@refs/heads/main";
const hashShape = /^[a-f0-9]{64}$/;
const measuredMs = (value) => Number.isSafeInteger(value) && value > 0 && value <= 60_000;

function qualificationReport({
  commit, runId, runAttempt, controllerDigest, sdkLockDigest, sdk, sourceWorkflowRef = workflowRef,
}) {
  if (
    !stringMatch(/^[a-f0-9]{40}$/, commit) ||
    !stringMatch(/^[1-9][0-9]{0,19}$/, runId) ||
    runAttempt !== "1" ||
    ![workflowRef, ownerMainWorkflowRef].includes(sourceWorkflowRef) ||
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
    run: { id: runId, attempt: 1, workflowRef: sourceWorkflowRef },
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

module.exports = { workflowRef, ownerMainWorkflowRef, observedStop, qualificationReport };
