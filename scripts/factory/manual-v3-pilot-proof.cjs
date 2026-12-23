const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { specs } = require("./owner-pr-evidence.cjs");
const { readOwnerMainCIReceipt } = require("./owner-main-ci.cjs");
const { readCIJobLog } = require("./ci-job-log.cjs");
const { selectProfile } = require("./resource-policy.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { controllerVersion, sdkLockDigest } = require("./runtime-authority.cjs");
const { exactPilot, kind, runtime } = require("./pilot-runtime-scope.cjs");
const { MANUAL_PILOT_ISSUE, rebaseAvailable } = require("./manual-v3-pilot.cjs");
const { ownerIssue } = require("./ordinary-admission.cjs");
const { criteriaHash } = require("./controller.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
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

async function prepareManualPilotProof({ api, store, head, runId, env }) {
  try {
    if (!c.stringMatch(c.SHA, head) || !/^[1-9]\d*$/.test(runId) ||
        !Number.isSafeInteger(Number(runId)) || env.CLAUDE_CODE_OAUTH_TOKEN) return hold();
    const snapshot = await store.read();
    const id = snapshot.state.sources?.["issue:" + MANUAL_PILOT_ISSUE];
    if (snapshot.legacy || !id) return hold();
    const { lifecycle } = await store.load(id, snapshot);
    if (!rebaseAvailable(snapshot, lifecycle)) return hold();
    if (typeof env.FACTORY_ZERO_COST_POLICY !== "string" || env.FACTORY_ZERO_COST_POLICY.length > 24000)
      return hold();
    const policy = JSON.parse(env.FACTORY_ZERO_COST_POLICY);
    const get = (path) => api.request("GET", ROOT + path);
    const spec = specs.verify;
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
    const controller = controllerVersion(), lock = sdkLockDigest();
    const report = verifyManualPilotReport(await readManualPilotJobLog(api, receipt.jobId), {
      commit: head, runId, controllerDigest: controller, sdkLockDigest: lock,
    });
    if (!report) return hold();
    const currentProfile = selectProfile("ticket");
    if (!currentProfile.ok || currentProfile.digest !== lifecycle.policyId) return hold();
    const budget = currentProfile.profile.jobs;
    const cleanupReserveMs = Math.min(budget.code[0].cleanupMs, budget.review[0].cleanupMs);
    const now = store.now();
    const costs = assertZeroCostConfig({
      env: { ...env, GITHUB_REPOSITORY: ROOT.slice(7), FACTORY_REPOSITORY_PRIVATE: "false",
        FACTORY_RUNNER_CLASS: "github-standard-public", FACTORY_CLAUDE_RUNTIME: runtime },
      services: policy, requiresModel: false, now,
    });
    const scope = {
      issue: MANUAL_PILOT_ISSUE, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId,
      expiresAt: policy.validUntil,
    };
    const proof = {
      version: 3, kind, runtime, verified: true, helperCoverage: "unknown", cleanupReserveMs,
      controllerVersion: controller, sdkLockDigest: lock, roles: ["code", "review"], scope,
      hostedEvidence: {
        repositoryId: "1453935262", workflowId: String(spec.workflowId), runId, jobId: String(receipt.jobId),
        environmentId: String(receipt.environmentId), protectionRuleId: String(receipt.protectionRuleId), runAttempt: 1,
        checkout: head, workflowBlob: receipt.workflowBlob, observedAt: new Date(receipt.completedAt).toISOString(),
        terminalDigest: receipt.terminalDigest,
        costPolicyDigest: costs.policyDigest,
        normalCloseMs: report.sdk.normalCloseMs, abortProcessExitMs: report.sdk.abortProcessExitMs,
      },
    };
    if (!exactPilot(proof, "code", { ...scope, now }) || (await store.read()).ref !== snapshot.ref) return hold();
    return { ok: true, reason: "MANUAL_PILOT_PROOF_READY", record: { digest: c.hash(proof), proof } };
  } catch {
    return hold();
  }
}

module.exports = { prepareManualPilotProof, verifyManualPilotReport, readManualPilotJobLog };
