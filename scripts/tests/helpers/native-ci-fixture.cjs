const { CI_TIMEOUTS } = require("../../factory/native-ci-index.cjs");

function deniedNativeJobs({ runId, runAttempt, head }) {
  return Object.keys(CI_TIMEOUTS).map((name, index) => {
    const ran = name === "admission" || name === "verify";
    return {
      id: 200 + index + 4 * (runAttempt - 1),
      name,
      run_id: runId,
      run_attempt: runAttempt,
      head_sha: head,
      status: "completed",
      conclusion: ran ? "failure" : "skipped",
      runner_id: ran ? 44 + index : null,
      started_at: name === "admission" ? "2026-11-29T21:00:00.000Z" : "2026-11-29T21:00:45.000Z",
      completed_at:
        ran && name === "verify" ? "2026-11-29T21:00:48.000Z" : "2026-11-29T21:00:45.000Z",
      steps:
        name === "admission"
          ? [
              {
                name: "Verify the live ledger before scheduling the heavy jobs",
                number: 4,
                status: "completed",
                conclusion: "failure",
                started_at: "2026-11-29T21:00:01.000Z",
                completed_at: "2026-11-29T21:00:45.000Z",
              },
            ]
          : [],
    };
  });
}
module.exports = { deniedNativeJobs };
