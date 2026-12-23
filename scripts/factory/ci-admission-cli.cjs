const { readFileSync, appendFileSync } = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const { GitHub, ROOT } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { REPOSITORY, OWNER } = require("./policy.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { authorizeNativeCI, bindNativeCI, settleNativeCI } = require("./ci-admission.cjs");

async function main(
  operation,
  env = process.env,
  { api, writeStatus = (line) => process.stdout.write(line), sleep = delay } = {}
) {
  if (env.GITHUB_REPOSITORY !== REPOSITORY) throw Error("Untrusted CI repository");
  api ??= new GitHub({ token: env.GITHUB_TOKEN });
  const store = new LifecycleStore(api, { writeEnabled: operation === "controller" });
  if (operation === "gate" && ["pull_request", "push"].includes(env.GITHUB_EVENT_NAME)) {
    const writeAdmission = (decision) => appendFileSync(
      env.GITHUB_OUTPUT,
      "allowed=true\nrun_id=" + decision.runId + "\nattempt=" + decision.attempt + "\n"
    );
    if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_ACTOR === OWNER) {
      const owner = await require("./owner-pr-protection.cjs")
        .authorizeOwnerJob({ api, store, kind: "verify", env });
      if (owner) {
        if (!owner.ok) throw Error(owner.reason);
        writeAdmission(owner);
        return;
      }
    }
    const context = {
      runId: env.GITHUB_RUN_ID,
      runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
      workflowSha: env.GITHUB_WORKFLOW_SHA,
      candidateSha: env.GITHUB_SHA,
      replacementVariables: {
        FACTORY_ORDINARY_PILOT_ISSUE: env.FACTORY_ORDINARY_PILOT_ISSUE,
        FACTORY_ORDINARY_PICKUP_ENABLED: env.FACTORY_ORDINARY_PICKUP_ENABLED,
        FACTORY_DEPLOYMENT_HOLD: env.FACTORY_DEPLOYMENT_HOLD,
        FACTORY_LIFECYCLE_MODE: env.FACTORY_LIFECYCLE_MODE,
      },
    };
    const deadline = performance.now() + 45000;
    let decision;
    do {
      decision = await authorizeNativeCI({ api, store, context });
      if (decision.ok) {
        writeAdmission(decision);
        return;
      }
      if (
        !["HOLD_CI_LEDGER_CHANGED", "HOLD_CI_AUTHORIZATION", "HOLD_CI_RESERVATION"].includes(
          decision.reason
        )
      )
        break;
      await sleep(2500);
    } while (performance.now() < deadline);
    throw Error(decision.reason);
  }
  if (operation === "controller" && env.GITHUB_REF === "refs/heads/main") {
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const input = { api, store };
    let action;
    if (env.GITHUB_EVENT_NAME === "workflow_run") {
      input.runId = String(event.workflow_run?.id);
      input.runAttempt = event.workflow_run?.run_attempt;
      action = event.action;
    } else if (env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR === OWNER) {
      input.runId = event.inputs?.run_id;
      const attempt = event.inputs?.run_attempt;
      if (!numericId(input.runId) || !numericId(attempt) || Number(attempt) > 51)
        throw Error("Invalid manual CI attempt");
      input.runAttempt = Number(attempt);
      const raw = await api.request(
        "GET",
        ROOT + "/actions/runs/" + input.runId + "/attempts/" + input.runAttempt
      );
      action = raw?.status === "completed" ? "completed" : "in_progress";
    }
    if (!["requested", "in_progress", "completed"].includes(action))
      throw Error("Untrusted CI event");
    const reconcile = action === "completed" ? settleNativeCI : bindNativeCI;
    let result;
    for (let attempt = 0; attempt < 4; attempt++) {
      result = await reconcile(input);
      if (
        result.ok ||
        !["HOLD_CI_LEDGER_CHANGED", "HOLD_CI_RESERVING", "HOLD_CI_REQUIRES_FULL_RERUN"].includes(
          result.reason
        )
      )
        break;
      await sleep(2500);
    }
    writeStatus((result.reason || "CI_EVIDENCE_RECORDED") + "\n");
    return;
  }
  throw Error("Untrusted CI operation");
}

if (require.main === module)
  main(process.argv[2]).catch(() => {
    // Provider exceptions and raw workflow payloads do not belong in job logs.
    process.stderr.write("Native CI held or unavailable.\n");
    process.exitCode = 1;
  });
module.exports = { main };
