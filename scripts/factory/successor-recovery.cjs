const c = require("./lifecycle-contract.cjs");
const { withdrawUnsentGrant } = require("./resource-policy.cjs");
const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
const { receiverIdentity, hasBounds } = require("./metered-completion-contract.cjs");
const { ROOT } = require("./github.cjs");
const { numericId } = require("./native-ci-index.cjs");

const disposition = "WORKFLOW_REVISION_CHANGED";
const recoveryNamespace = "successor-recovery:";
const successorRecoveryId = (id, recovery) => recoveryNamespace + c.hash([id, recovery]);

function validRecovery(target) {
  return c.exact(target, ["priorHead", "head", "claimRef", "claimDigest", "previousSelectorDigest", "pull", "mainRun", "mainReceiptDigest"]) &&
    [target.priorHead, target.head, target.claimRef].every(value => c.stringMatch(c.SHA, value)) &&
    [target.claimDigest, target.previousSelectorDigest, target.mainReceiptDigest].every(value => c.stringMatch(c.DIGEST, value)) &&
    target.priorHead !== target.head && Number.isSafeInteger(target.pull) && target.pull > 0 && numericId(target.mainRun);
}

function transferUnarmedPair({ snapshot, lifecycle, plan }) {
  const { state } = snapshot;
  const { stageIntent: intent, meteredCompletion: entry } = state;
  const target = plan?.recovery;
  if (!target || snapshot.legacy || state.stopped !== false ||
      !c.stringMatch(c.SHA, target.head) || target.head === target.priorHead ||
      lifecycle.kind !== "ticket" || lifecycle.issue !== plan.successor || lifecycle.head !== target.priorHead ||
      lifecycle.sourceKey !== "issue:" + lifecycle.issue || lifecycle.criteriaHash !== plan.successorCriteriaHash ||
      state.sources[lifecycle.sourceKey] !== lifecycle.id || state.lifecycleIndex[lifecycle.id]?.digest !== c.hash(lifecycle) ||
      state.lifecycleIndex[lifecycle.id]?.digest !== target.claimDigest ||
      lifecycle.phase !== "triage" || lifecycle.status !== "queued" || !hasBounds(lifecycle) ||
      Object.keys(state.activeTickets).length || intent?.lifecycleId !== lifecycle.id || intent.phase !== "triage" ||
      Object.hasOwn(intent, "dispatch") || entry?.lifecycleId !== lifecycle.id || entry.stageGrantId !== intent.grantId ||
      entry.dispatch !== null || Object.hasOwn(entry, "attempt")) return null;

  const { grants, profile } = lifecycle.runnerBudget;
  const stage = grants[intent.grantId];
  const companion = grants[entry.grantId];
  if (Object.keys(grants).length !== 2 || stage?.phase !== "triage" || companion?.phase !== "completion" ||
      stage.status !== "reserved" || companion.status !== "reserved" || stage.run !== null || companion.run !== null ||
      stage.identity.workflowPath !== STAGE_WORKFLOW || stage.identity.requestKey !== intent.grantId ||
      stage.identity.workflowSha !== target.priorHead || stage.identity.head !== target.priorHead ||
      c.json(companion.identity) !== c.json(receiverIdentity(stage.identity)) || entry.grantId !== companion.identity.requestKey ||
      !profile.jobs.triage?.length || profile.jobs.triage.some(job => job.recordsTokens !== false) ||
      lifecycle.consumed.runnerMs !== 0 || lifecycle.reserved.runnerMs !== stage.runnerMs + companion.runnerMs) return null;

  const retiredStage = withdrawUnsentGrant(lifecycle, intent.grantId, disposition);
  const retiredPair = withdrawUnsentGrant(retiredStage, entry.grantId, disposition);
  return c.validateLifecycle({ ...retiredPair, head: target.head });
}

function recoveryHistory({ plan, state, lifecycle }) {
  const target = plan.recovery;
  if (!target || lifecycle?.head !== target.head) return null;
  const receipt = state.mutations?.[successorRecoveryId(lifecycle.id, target)];
  if (receipt?.lifecycleId !== lifecycle.id || receipt.operation !== "update" ||
      !c.stringMatch(c.DIGEST, receipt.digest)) return null;
  const grants = lifecycle.runnerBudget?.grants ?? {};
  const retired = Object.entries(grants).filter(([, grant]) => grant.status === "unsent" &&
    grant.unsentReason === disposition && grant.run === null && grant.identity.head === target.priorHead &&
    grant.identity.workflowSha === target.priorHead);
  const stage = retired.find(([, grant]) => grant.phase === "triage");
  if (retired.length !== 2 || !stage || stage[1].identity.workflowPath !== STAGE_WORKFLOW) return null;
  const identity = receiverIdentity(stage[1].identity);
  const completion = grants[identity.requestKey];
  return retired.some(([id]) => id === identity.requestKey) && completion?.phase === "completion" &&
    c.json(completion.identity) === c.json(identity) ? [stage[0], identity.requestKey] : null;
}

async function recoveryRelease({ plan, api, store, snapshot, oldHead, historical = false }) {
  const target = plan.recovery;
  const { SUCCESSOR_BASE, frozenClaim } = require("./recovery-pr-qualification.cjs");
  if (!validRecovery(target) || target.priorHead !== oldHead || oldHead !== SUCCESSOR_BASE ||
      target.claimRef !== frozenClaim.ref || target.claimDigest !== frozenClaim.digest) return false;
  const { readPickupMaintenanceMain } = require("./recovery-pr-qualification-main.cjs");
  const receipt = await readPickupMaintenanceMain({ store, snapshot, head: target.head, base: SUCCESSOR_BASE, historical,
    receiptDigest: target.mainReceiptDigest, get: path => api.request("GET", ROOT + path) });
  return receipt?.head === target.head && receipt.pull === target.pull && receipt.runId === target.mainRun;
}

module.exports = { recoveryNamespace, successorRecoveryId, validRecovery, transferUnarmedPair, recoveryHistory, recoveryRelease };
