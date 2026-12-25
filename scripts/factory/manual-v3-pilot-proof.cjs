const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { specs, REGISTRY_REQUALIFICATION_BASE } = require("./owner-pr-evidence.cjs");
const { REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB } = require("./native-ci-index.cjs");
const { readCIJobLog } = require("./ci-job-log.cjs");
const { selectProfile } = require("./resource-policy.cjs");
const { controllerVersion, sdkLockDigest } = require("./runtime-authority.cjs");
const { exactPilot, kind, runtime } = require("./pilot-runtime-scope.cjs");
const { MANUAL_PILOT_ISSUE, rebaseAvailable } = require("./manual-v3-pilot.cjs");
const { ownerIssue } = require("./ordinary-admission.cjs");
const { criteriaHash } = require("./controller.cjs");
const { ownerMainWorkflowRef, qualificationReport } = require("./v3-runtime-qualification-report.cjs");

const hold = () => ({ ok: false, reason: "HOLD_MANUAL_PILOT_PROOF" });

function readReport(log) {
  const marker = '{"version":1,"kind":"model-free-runtime-observation"';
  const rows = log.split(/\r?\n/).flatMap((line) => {
    const index = line.indexOf(marker);
    return index === -1 ? [] : [line.slice(index)];
  });
  return rows.length === 1 && rows[0].length <= 4096 ? JSON.parse(rows[0]) : null;
}

function verifyManualPilotReport(log, source) {
  const report = readReport(log);
  if (!report || c.json(report) !== c.json(qualificationReport({
    ...source, runAttempt: "1", sourceWorkflowRef: ownerMainWorkflowRef, sdk: report.sdk,
  }))) return null;
  return report;
}

function readManualPilotJobLog(api, jobId) {
  return typeof api.readManualPilotJobLog === "function"
    ? api.readManualPilotJobLog(jobId)
    : readCIJobLog(api, jobId, 2 * 1024 * 1024);
}

function manualPilotCleanupReserve(policyId) {
  const selected = selectProfile("ticket");
  if (!selected.ok || selected.digest !== policyId) return null;
  const { code, review } = selected.profile.jobs;
  const cleanupReserveMs = Math.min(code?.[0]?.cleanupMs, review?.[0]?.cleanupMs);
  return Number.isSafeInteger(cleanupReserveMs) && cleanupReserveMs > 0 ? cleanupReserveMs : null;
}

function manualHostedEvidence(receipt, report) {
  const { runId, head } = receipt, spec = specs.verify;
  return {
    repositoryId: "1453935262", workflowId: String(spec.workflowId), runId, jobId: String(receipt.jobId),
    environmentId: String(receipt.environmentId), protectionRuleId: String(receipt.protectionRuleId), runAttempt: 1,
    checkout: head, workflowBlob: receipt.workflowBlob, observedAt: new Date(receipt.completedAt).toISOString(),
    terminalDigest: receipt.terminalDigest,
    costPolicyDigest: receipt.costPolicyDigest,
    normalCloseMs: report.sdk.normalCloseMs, abortProcessExitMs: report.sdk.abortProcessExitMs,
  };
}

function buildManualPilotRecord({ receipt, report, lifecycle, cost, verifiedAt, now }) {
  const { controllerDigest: controller, sdkLockDigest: lock } = report.source;
  const renewed = cost.costPolicyDigest !== receipt.costPolicyDigest;
  const cleanupReserveMs = manualPilotCleanupReserve(lifecycle.policyId);
  if (!cleanupReserveMs || (!renewed && receipt.costPolicyExpiresAt !== cost.costPolicyExpiresAt)) return hold();
  const scope = {
    issue: MANUAL_PILOT_ISSUE, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId,
    expiresAt: cost.costPolicyExpiresAt,
    ...(renewed ? { renewal: {
      priorExpiresAt: receipt.costPolicyExpiresAt,
      costPolicyDigest: cost.costPolicyDigest,
      verifiedAt,
    } } : {}),
  };
  const proof = {
    version: 3, kind, runtime, verified: true, helperCoverage: "unknown", cleanupReserveMs,
    controllerVersion: controller, sdkLockDigest: lock, roles: ["code", "review"], scope,
    hostedEvidence: manualHostedEvidence(receipt, report),
  };
  if (!exactPilot(proof, "code", { ...scope, now })) return hold();
  return { ok: true, reason: "MANUAL_PILOT_PROOF_READY", record: { digest: c.hash(proof), proof } };
}

async function prepareManualPilotProof({ api, store, head, runId, env }) {
  try {
    if (!c.stringMatch(c.SHA, head) || !/^[1-9]\d*$/.test(runId) ||
        !Number.isSafeInteger(Number(runId))) return hold();
    const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(env, store.now());
    if (!cost) return hold();
    const snapshot = await store.read();
    const id = snapshot.state.sources?.["issue:" + MANUAL_PILOT_ISSUE];
    if (snapshot.legacy || !id) return hold();
    const { lifecycle } = await store.load(id, snapshot);
    if (!rebaseAvailable(snapshot, lifecycle)) return hold();
    const get = (path) => api.request("GET", ROOT + path);
    const { readOwnerMainCIReceipt } = require("./owner-main-ci.cjs");
    const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
    const [tested, receipt, ticket, activity, unusedTimer] =
      await Promise.all([
        verifyWeeklyTestedMain(api, head),
        readOwnerMainCIReceipt({ api, store, snapshot, head, runId }),
        get("/issues/" + MANUAL_PILOT_ISSUE),
        get("/actions/variables/FACTORY_ACTIVITY_ISSUE_NUMBER"),
        get("/actions/variables/FACTORY_EXTERNAL_PICKUP_ENABLED").catch((error) => {
          if (error?.status === 404) return null;
          throw error;
        }),
      ]);
    if (!tested.ok || String(tested.ciRunId) !== runId || !receipt?.qualification ||
        receipt.head !== head || receipt.runId !== runId ||
        !ownerIssue(ticket, Number(activity?.value)) || criteriaHash(ticket) !== lifecycle.criteriaHash ||
        (unusedTimer && unusedTimer.value !== "false")) return hold();
    const requalified = receipt.workflowBlob === REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB;
    if (requalified && (receipt.base !== REGISTRY_REQUALIFICATION_BASE ||
        !Number.isSafeInteger(receipt.pull) || receipt.pull <= 409)) return hold();
    const renewed = cost.costPolicyDigest !== receipt.costPolicyDigest;
    if (renewed ? !requalified : cost.costPolicyExpiresAt !== receipt.costPolicyExpiresAt) return hold();
    const controller = controllerVersion(), lock = sdkLockDigest();
    const report = verifyManualPilotReport(await readManualPilotJobLog(api, receipt.jobId), {
      commit: head, runId, controllerDigest: controller, sdkLockDigest: lock,
    });
    if (!report) return hold();
    if ((await store.read()).ref !== snapshot.ref) return hold();
    const now = store.now();
    if (now + specs.verify.runnerMs + specs.review.runnerMs >= Date.parse(cost.costPolicyExpiresAt))
      return { ok: false, reason: "HOLD_MANUAL_PILOT_COST_WINDOW" };
    return buildManualPilotRecord({ receipt, report, lifecycle, cost, now,
      verifiedAt: JSON.parse(env.FACTORY_ZERO_COST_POLICY).verifiedAt });
  } catch {
    return hold();
  }
}

module.exports = { manualHostedEvidence, buildManualPilotRecord, prepareManualPilotProof, verifyManualPilotReport, readManualPilotJobLog, manualPilotCleanupReserve };
