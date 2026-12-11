const { setTimeout: delay } = require("node:timers/promises");
const c = require("./lifecycle-contract.cjs");
const { runMeteredPlan, runtimeRoleFor, validateOutput } = require("./feature-planner.cjs");
const { plannerEvidence, checkPlanProposals } = require("./feature-run.cjs");
const { assertTokenReceipt } = require("./resource-policy.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { installedRoleCapability, controllerVersion } = require("./runtime-authority.cjs");
const { scanFiles } = require("./secret-scan.cjs");
const { secretLike } = require("./artifacts.cjs");
const { boundStageFingerprint } = require("./stage-dispatch-contract.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { identifyStageJobs } = require("./stage-read-job.cjs");

const PACKET_BYTES = 40000;
const RECEIPT_BYTES = 20000;
const modelFailures = new Set([
  "MODEL_STAGE_FAILED",
  "PLAN_OUTPUT_INVALID",
  "USAGE_INCOMPLETE",
  "HOLD_OUTPUT_EVIDENCE",
  "RUNNER_RESOURCES_EXHAUSTED",
  "CLAUDE_RUN_BUDGET_EXHAUSTED",
  "PROVIDER_QUOTA_EXHAUSTED",
  "QUOTA_RESET_UNKNOWN",
]);
const hold = (reason) => ({ ok: false, reason });
const packetFields = [
  "version",
  "lifecycleId",
  "grantId",
  "week",
  "head",
  "runId",
  "runAttempt",
  "jobId",
  "proposals",
  "modelFailure",
  "usageComplete",
  "receipts",
];

function validatePacket(prior, identity, run, policyDigest, job) {
  if (typeof prior !== "string" || Buffer.byteLength(prior) > PACKET_BYTES || secretLike(prior))
    throw Error("Planner result missing or oversized");
  const packet = JSON.parse(prior);
  if (
    !c.exact(packet, packetFields) ||
    Object.keys(identity).some((key) => packet[key] !== identity[key]) ||
    !Array.isArray(packet.receipts) ||
    typeof packet.usageComplete !== "boolean"
  )
    throw Error("Planner result identity unavailable");
  validateOutput({ proposals: packet.proposals });
  if (
    packet.modelFailure !== null &&
    (!modelFailures.has(packet.modelFailure) || packet.proposals.length)
  )
    throw Error("Planner failure must have no publishable proposals");
  const events = new Set(),
    sessions = new Set();
  let final = false,
    last = job.modelStartedAt;
  for (const receipt of packet.receipts) {
    assertTokenReceipt(receipt, { ...identity, run, modelJobIds: [identity.jobId] });
    const observed = Date.parse(receipt.observedAt);
    if (receipt.policyDigest !== policyDigest || observed < last || observed > job.modelEndedAt)
      throw Error("Planner observation does not match its protected job");
    last = observed;
    if (final || events.has(receipt.eventId)) throw Error("Conflicting planner usage observation");
    events.add(receipt.eventId);
    sessions.add(receipt.sessionId);
    if (receipt.kind === "final") final = true;
  }
  if (sessions.size > 1 || (packet.usageComplete && packet.receipts.at(-1)?.complete !== true))
    throw Error("Conflicting planner token coverage");
  return packet;
}

async function runPlanStage({
  store,
  api,
  inputs,
  env,
  services,
  mode,
  prior,
  signal,
  now = Date.now,
  transport = createStageTransport({ now }),
  prepareEvidence = plannerEvidence,
  scan = scanFiles,
  runtimeOptions,
  sleep = delay,
}) {
  const observe = mode === "observe-plan";
  const jobKey = observe ? "observe" : "stage";
  if (
    !["plan", "observe-plan"].includes(mode) ||
    env?.GITHUB_JOB !== jobKey ||
    env.FACTORY_FEATURE_MODE !== "live"
  )
    return hold("HOLD_STAGE_JOB_PROVENANCE");
  if (observe && env.CLAUDE_CODE_OAUTH_TOKEN) return hold("HOLD_WEEKLY_PLAN_OBSERVER_CREDENTIAL");

  const authorize = () => transport.authorize({ store, api, inputs, env, services });
  const refreshed = async (original) => {
    const permission = await authorize();
    if (permission.ok && permission.ownership !== original.ownership)
      return hold("HOLD_STAGE_CHANGED");
    return permission;
  };
  try {
    let allowed = await authorize();
    for (
      let tries = 0;
      !observe && tries < 4 && allowed.reason === "HOLD_STAGE_BIND_PENDING";
      tries++
    ) {
      await sleep(2000);
      allowed = await authorize();
    }
    if (!allowed.ok) return allowed;
    if (allowed.phase !== "plan") return hold("HOLD_STAGE_PHASE_UNAVAILABLE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (boundStageFingerprint(snapshot, allowed.lifecycleId) !== allowed.ownership)
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await store.load(allowed.lifecycleId, snapshot);
    const { id: lifecycleId, sourceKey, head } = lifecycle;
    const grantId = allowed.grantId;
    const grant = lifecycle.runnerBudget.grants[grantId];
    const { run } = grant;
    const job = await identifyStageJobs(api, run, allowed, jobKey, now());
    if (!job) return hold("HOLD_STAGE_JOB_PROVENANCE");
    const { jobId } = job;
    const week = sourceKey.slice(5);
    const identity = {
      version: 1,
      lifecycleId,
      grantId,
      week,
      head,
      runId: run.runId,
      runAttempt: run.runAttempt,
      jobId,
    };

    if (observe) {
      const { policyDigest } = assertZeroCostConfig({
        env,
        services,
        requiresModel: false,
        now: now(),
      });
      let packet;
      try {
        packet = validatePacket(prior, identity, run, policyDigest, job);
      } catch {
        return hold("HOLD_WEEKLY_PLAN_RESULT");
      }
      if ((await scan([{ path: "weekly-result.json", content: c.json(packet) }]))?.clean !== true)
        return hold("HOLD_WEEKLY_PLAN_RESULT");
      const proposals = await checkPlanProposals(api, packet.proposals, head, week);
      const remaining = await refreshed(allowed);
      if (!remaining.ok) return remaining;
      const reason =
        packet.modelFailure ??
        (proposals.length
          ? "PLAN_VERIFIED"
          : packet.proposals.length
            ? "PLAN_NO_ELIGIBLE_PROPOSALS"
            : "PLAN_NO_PROPOSALS");
      return {
        ok: true,
        ...identity,
        observerJobId: job.currentJobId,
        outcome: packet.modelFailure ? "failed" : "passed",
        reason,
        proposals,
        evidenceDigest: c.hash({ packet, proposals, reason, observerJobId: job.currentJobId }),
        usageComplete: packet.usageComplete,
        receipts: packet.receipts,
      };
    }

    const { policyDigest } = assertZeroCostConfig({
      env,
      services,
      requiresModel: true,
      now: now(),
    });
    const capability = runtimeOptions?.capability ?? installedRoleCapability("plan");
    if (!capability) return hold("HOLD_RUNTIME_CAPABILITY");
    const requestEvidence = {
      ...(await prepareEvidence(api, head, week, env.GITHUB_WORKSPACE)),
      week,
    };
    const evidenceText = c.json(requestEvidence);
    if (
      Buffer.byteLength(evidenceText) > 180000 ||
      secretLike(evidenceText) ||
      (await scan([{ path: "weekly-input.json", content: evidenceText }]))?.clean !== true
    )
      return hold("HOLD_WEEKLY_PLAN_INPUT");
    const ready = await refreshed(allowed);
    if (!ready.ok) return ready;
    const runnerDeadlineAt = job.jobStartedAt + job.modelTimeoutMs - 999;
    const remainingMs = runnerDeadlineAt - now();
    if (remainingMs <= capability.cleanupReserveMs) return hold("RUNNER_RESOURCES_EXHAUSTED");
    const { workflowPath, workflowSha, runId, runAttempt } = run;
    const requestGrant = {
      id: grantId,
      lifecycleId,
      role: "plan",
      head,
      policyId: lifecycle.policyId,
      reserved: { ...c.zero(), runnerMs: remainingMs },
      identity: { workflowPath, workflowSha, runId, runAttempt, jobId, head },
      controllerVersion: controllerVersion(),
      acceptanceDigest: lifecycle.criteriaHash,
      toolPolicyDigest: c.hash(runtimeRoleFor(requestEvidence).toolPolicy),
      ...(grant.claudeUsageMicroUsd === undefined ? {} : {
        claudeUsageMicroUsd: grant.claudeUsageMicroUsd,
      }),
    };
    const receipts = [];
    let bytes = 0,
      partial = false;
    const result = await runMeteredPlan(
      {
        grant: requestGrant,
        evidence: requestEvidence,
        signal,
        runnerDeadlineAt,
        async onReceipt(receipt) {
          bytes += Buffer.byteLength(c.json(receipt));
          if (bytes > RECEIPT_BYTES) {
            partial = true;
            return;
          }
          receipts.push(receipt);
        },
      },
      { ...runtimeOptions, capability, env, services, now }
    );
    const succeeded = ["validated", "empty"].includes(result.status);
    if (
      !succeeded &&
      (!modelFailures.has(result.reason) ||
        (result.reason === "RUNNER_RESOURCES_EXHAUSTED" && !receipts.length))
    )
      return hold(result.reason || "HOLD_WEEKLY_PLAN_RESULT");
    const confirmed = await refreshed(allowed);
    if (!confirmed.ok) return confirmed;
    const packet = {
      ...identity,
      proposals: succeeded ? result.proposals : [],
      modelFailure: succeeded ? null : result.reason,
      usageComplete: !partial && receipts.at(-1)?.complete === true,
      receipts,
    };
    const encoded = JSON.stringify(packet);
    validatePacket(encoded, identity, run, policyDigest, { ...job, modelEndedAt: now() });
    return { ok: true, packet };
  } catch (error) {
    if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code))
      return hold(error.code);
    return hold("HOLD_WEEKLY_PLAN_EVIDENCE");
  }
}

function planStageOutputs(result) {
  if (!result.ok) return {};
  if (result.packet) return { plan: JSON.stringify(result.packet) };
  const { ok, outcome, reason, evidenceDigest, ...data } = result;
  return {
    outcome,
    reason,
    evidenceDigest,
    verifiedPlan: JSON.stringify({ ...data, outcome, reason, evidenceDigest }),
  };
}

module.exports = { runPlanStage, planStageOutputs };
