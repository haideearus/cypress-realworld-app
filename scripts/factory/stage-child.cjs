const { setTimeout: delay } = require("node:timers/promises");
const { drillIssueReason, readJson, output } = require("./controller.cjs");
const { acceptedTicketIssue } = require("./feature-origin.cjs");
const { GitHub, ROOT } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { boundStageFingerprint } = require("./stage-dispatch-contract.cjs");
const { assertObservationStageCost } = require("./observation-trial-cost.cjs");
const {
  parseObservationTrialPolicy,
  observationTrialWindowOpen,
} = require("./observation-trial-policy.cjs");
const {
  runDependencyReviewStage,
  runDependencyReviewAdmission,
} = require("./stage-dependency-review.cjs");

const hold = (reason) => ({ ok: false, reason });
const knownOutcome = (value) => ["passed", "failed"].includes(value);

async function runTriage({
  store,
  api,
  inputs,
  env,
  services,
  mode,
  transport = createStageTransport(),
  sleep = delay,
  now = Date.now,
  observationFetch,
}) {
  if (!["stage", "observe"].includes(mode) || env?.GITHUB_JOB !== mode)
    return hold("HOLD_STAGE_JOB_PROVENANCE");
  const observe = mode === "observe";
  const prior = env.FACTORY_PRIOR_TRIAGE_OUTCOME;
  if (observe && !knownOutcome(prior)) return hold("HOLD_TRIAGE_OBSERVATION");

  const authorize = () =>
    transport.authorize({ store, api, inputs, env, services, observationFetch, waitForTriageRun: true });
  const checkedAt = now();
  let permission = await authorize();
  // The dispatched run can start while the controller is binding the returned run ID.
  // Only the exact armed request waits, within the reserved job timeout.
  for (
    let tries = 0;
    !observe && tries < 4 && permission.reason === "HOLD_STAGE_BIND_PENDING";
    tries++
  ) {
    await sleep(2000);
    permission = await authorize();
  }
  if (permission.reason === "HOLD_TRIAGE_RUN_METADATA_PENDING") {
    // The native job timer also covers setup and recording the outcome.
    const deadline = checkedAt + Math.floor(permission.jobTimeoutMs / 2);
    while (permission.reason === "HOLD_TRIAGE_RUN_METADATA_PENDING" && now() < deadline) {
      await sleep(Math.min(5000, deadline - now()));
      if (now() >= deadline) break;
      permission = await authorize();
      if (permission.ok && now() >= deadline) return hold("HOLD_TRIAGE_RUN_METADATA_PENDING");
    }
  }
  if (!permission.ok) return permission;
  if (permission.phase !== "triage") return hold("HOLD_STAGE_PHASE_UNAVAILABLE");

  const currentOwner = (snapshot) =>
    boundStageFingerprint(snapshot, permission.lifecycleId) === permission.ownership;
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (!currentOwner(snapshot)) return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await store.load(permission.lifecycleId, snapshot);
    if (lifecycle.kind !== "ticket" || lifecycle.sourceKey !== "issue:" + lifecycle.issue)
      return hold("HOLD_TRIAGE_SOURCE_AUTHORITY");
    let issue;
    try {
      issue = await api.request("GET", ROOT + "/issues/" + lifecycle.issue);
    } catch (error) {
      if (error?.status !== 404 && error?.status !== 410) throw error;
    }
    const match =
      issue?.number === lifecycle.issue &&
      (await acceptedTicketIssue({
        api,
        store,
        lifecycle,
        issue,
        readyOwner: true,
        activityIssue: Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER),
      })) &&
      !(await drillIssueReason(api, issue));

    if (
      lifecycle.observationTrial &&
      !(await require("./observation-repair.cjs").verifyCurrentTrialRelease(
        lifecycle,
        observationFetch
      ))
    )
      return hold("HOLD_OBSERVATION_TRIAL");
    const fresh = await store.read();
    if (fresh.legacy || fresh.state.stopped) return hold("FACTORY_STOPPED");
    if (!currentOwner(fresh)) return hold("HOLD_STAGE_CHANGED");
    if (
      lifecycle.observationTrial &&
      !observationTrialWindowOpen(
        parseObservationTrialPolicy(lifecycle.observationTrial),
        store.now()
      )
    )
      return hold("HOLD_OBSERVATION_TRIAL");
    if (lifecycle.observationTrial && Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT"))
      assertObservationStageCost({ env, services, lifecycle, now: store.now() });
    return { ok: true, outcome: match && (!observe || prior === "passed") ? "passed" : "failed" };
  } catch (error) {
    if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
      return hold(error.code);
    return hold("HOLD_TRIAGE_EVIDENCE_UNAVAILABLE");
  }
}

async function main(mode, env = process.env) {
  let event, services;
  try {
    event = readJson(env.GITHUB_EVENT_PATH, 2000000);
    if (
      Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT") &&
      env.FACTORY_OBSERVATION_TRIAL_POLICY
    ) {
      if (!["stage", "observe"].includes(mode)) throw Error("Invalid trial job");
    } else {
      const policy = env.FACTORY_ZERO_COST_POLICY;
      if (typeof policy !== "string" || policy.length > 24000) throw Error("Missing policy");
      services = JSON.parse(policy);
    }
  } catch {
    return hold("HOLD_STAGE_INPUT_UNAVAILABLE");
  }
  const api = new GitHub({ token: env.GITHUB_TOKEN });
  const args = {
    store: new LifecycleStore(api),
    api,
    inputs: event?.inputs,
    env,
    services,
    mode,
  };
  if (mode === "dependency-review-evidence") {
    const result = await runDependencyReviewAdmission(args);
    if (result.ok) output({ dependencyReviewEvidence: JSON.stringify(result.receipt) }, env);
    return result;
  }
  if (["normal-review-evidence", "normal-review", "observe-normal-review"].includes(mode)) {
    const result = await runDependencyReviewStage({
      ...args,
      prior: env.FACTORY_PRIOR_NORMAL_REVIEW,
    });
    if (result.ok) {
      if (mode === "normal-review-evidence") output({ reviewAdmitted: true }, env);
      if (mode === "normal-review") output({ reviewPacket: JSON.stringify(result.packet) }, env);
      if (mode === "observe-normal-review") {
        output({ outcome: result.receipt.outcome }, env);
        console.log(
          require("./normal-review-evidence.cjs").marker + JSON.stringify(result.receipt)
        );
      }
    }
    return result;
  }
  if (["code-evidence", "code", "observe-code"].includes(mode)) {
    const { runTicketCode, encodeCodeReceipt } = require("./stage-ticket-code.cjs");
    const result = await runTicketCode({ ...args, prior: env.FACTORY_PRIOR_ORDINARY_CODE });
    if (result.ok) {
      if (mode === "code-evidence") output({ codeAdmitted: true }, env);
      if (mode === "code") output({ codePacket: JSON.stringify(result.packet) }, env);
      if (mode === "observe-code") {
        console.log(encodeCodeReceipt(result.receipt));
        output({ outcome: "passed" }, env);
      }
    }
    return result;
  }
  if (["merge-evidence", "merge", "observe-merge"].includes(mode)) {
    const { runMergeStage } = require("./stage-ticket-merge.cjs");
    let writer;
    if (mode === "merge" && env.FACTORY_TICKET_EFFECT_TOKEN) {
      const effectApi = new GitHub({ token: env.FACTORY_TICKET_EFFECT_TOKEN });
      writer = { api: effectApi, store: new LifecycleStore(effectApi, { writeEnabled: true }) };
    }
    const result = await runMergeStage({ ...args, writer });
    if (result.ok && mode === "merge-evidence") output({ mergeAdmitted: true }, env);
    if (result.ok && mode === "observe-merge") output({ outcome: result.outcome }, env);
    return result;
  }
  if (["dependency-review", "observe-dependency-review"].includes(mode)) {
    const result = await runDependencyReviewStage({
      ...args,
      prior: env.FACTORY_PRIOR_DEPENDENCY_REVIEW,
    });
    if (result.ok) {
      if (mode === "dependency-review") {
        output({ dependencyReviewPacket: JSON.stringify(result.packet) }, env);
      } else {
        output(
          {
            outcome: result.receipt.outcome,
            dependencyQuota: Boolean(result.receipt.providerWait),
          },
          env
        );
        console.log(
          require("./dependency-review-evidence.cjs").marker + JSON.stringify(result.receipt)
        );
      }
    }
    return result;
  }
  if (["plan", "observe-plan"].includes(mode)) {
    const { runPlanStage, planStageOutputs } = require("./stage-planner.cjs");
    const result = await runPlanStage({ ...args, prior: env.FACTORY_PRIOR_PLAN_RESULT });
    if (result.ok) {
      const values = planStageOutputs(result);
      output(values, env);
      if (mode === "observe-plan")
        console.log(
          require("./weekly-plan-evidence.cjs").weeklyPlanMarker(JSON.parse(values.verifiedPlan))
        );
    }
    return result;
  }
  if (["discover-evidence", "discover", "observe-discover"].includes(mode)) {
    const { runFunctionalStage, marker } = require("./stage-functional-browser.cjs");
    const result = await runFunctionalStage({
      ...args,
      prior: env.FACTORY_PRIOR_FUNCTIONAL_RESULT,
    });
    if (result.ok) {
      if (mode === "discover-evidence") {
        output({ functionalAdmitted: true }, env);
      } else if (mode === "observe-discover") {
        output({ outcome: result.outcome }, env);
        console.log(marker + JSON.stringify(result.packet));
      } else {
        output({ functionalPacket: JSON.stringify(result.packet) }, env);
      }
    }
    return result;
  }
  const result = await runTriage(args);
  if (result.ok) output({ outcome: result.outcome }, env);
  return result;
}

if (require.main === module) {
  const mode = process.argv[2];
  main(mode)
    .then((result) => {
      if (!result.ok) {
        console.error(result.reason);
        process.exitCode = 1;
      }
    })
    .catch(() => {
      const planMode = ["plan", "observe-plan"].includes(mode);
      const discovery = ["discover-evidence", "discover", "observe-discover"].includes(mode);
      const dependency = [
        "dependency-review",
        "dependency-review-evidence",
        "observe-dependency-review",
      ].includes(mode);
      console.error(
        ["normal-review-evidence", "normal-review", "observe-normal-review"].includes(mode)
          ? "HOLD_NORMAL_REVIEW_EVIDENCE"
          : dependency
            ? "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
            : discovery
              ? "HOLD_FUNCTIONAL_EVIDENCE"
              : planMode
                ? "HOLD_WEEKLY_PLAN_EVIDENCE"
                : "HOLD_TRIAGE_EVIDENCE_UNAVAILABLE"
      );
      process.exitCode = 1;
    });
}
module.exports = { runTriage, runDependencyReviewAdmission, runDependencyReviewStage };
