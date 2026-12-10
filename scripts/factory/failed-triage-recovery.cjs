const c = require("./lifecycle-contract.cjs");
const r = require("./resource-policy.cjs");
const { ROOT } = require("./github.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { companionId } = require("./metered-completion-contract.cjs");

const retryNamespace = "failed-triage-recovery:";
const retryMutationId = (id, retry) => retryNamespace + c.hash([id, retry]);
const issue = 373;
const stageGrantId = "pickup:c4056c9c7407b87e20ae13df3f999e72ec3b0a044a96991e22bdd7fde02487e1";
const companionGrantId = companionId(stageGrantId);
const pendingGrantId = companionId(stageGrantId, 2);

// Every reusable charge and reservation is bound to the paused ledger point.
const frozen = Object.freeze({
  ref: "f64dbc1169e936256f451fa3f83c0da8b887f172",
  head: "89ec8f58145f301054a05d050dbe39ed3ac83b6e",
  lifecycleId: "lc-7c26c53c5da3b847c05c6116bef6e347853570385f3fb6f0aa53a680b7b1a1e9",
  digest: "d0b294c8b04b99cf9005d9eb33441b5dbc130e87c7ca8000c9ed4fdfe78670c1",
  ownerDigest: "4ed57534da1b686cbdf7d43d73cda9e6fe70155d484bd294bed132fbf1fca075",
  entryDigest: "40afdcd3b2e62df31378ed9fd31901965770e9e1626439d520cc584ac676b444",
  stageGrantId, companionGrantId, pendingGrantId,
  receipts: Object.freeze({
    ["stage-timing:" + c.hash(stageGrantId)]: "669aa7622c991e20df02943061c270fcad2168a30b469827a44cb5adae87524a",
    ["completion-settle:" + c.hash(companionGrantId)]: "e5101cc1478910eb53ccbfe9967542b2b27294f244b0229c2306360e3ec15472",
    ["completion-retry:" + c.hash(companionGrantId)]: "9fe67d551a6c5e66391b07a6abb15746124c48e0fc772ce59d188a321d3ef229",
  }),
});

const history = Object.freeze({
  "pickup:05974464254c8a32cbef31c4512247ebbce21673e329b00b645cb6fb4bb09d89":
    "56c208cba433b4be5aac1e16d67945a9c89c154c86e82ed5b3e73d783a614160",
  "completion:0e93c1f929ca4ce554fb5f756f7fe2fc938d54b72215c90956fcdb860d39747e":
    "b4c6d502a006e9afa25f7a4ade5f98901d7fb67699b2d0d356ed703c3c68d190",
  [stageGrantId]: "f063108336c9d3ae4210178ee22e733a8d9a56ae8caa043342f06e1cb5cfe38a",
  [companionGrantId]: "7e5ffb4f29648a3c32bf73161ea2606dc42a8a4fe21afc2eefb9f754a22542d1",
  [pendingGrantId]: "b7645a344fb82ca4a0629c3846c61b124023ceb7a5760a3135ab8908f51311fc",
});

function validTriageRetry(retry) {
  return c.exact(retry, ["head", "pull", "mainRun", "mainReceiptDigest"]) &&
    c.stringMatch(c.SHA, retry.head) && retry.head !== frozen.head &&
    Number.isSafeInteger(retry.pull) && retry.pull > 398 && numericId(retry.mainRun) &&
    c.stringMatch(c.DIGEST, retry.mainReceiptDigest);
}

function matchesFailedTriage(snapshot, expected = frozen) {
  const { state } = snapshot;
  const id = expected.lifecycleId;
  const owner = state.activeTickets[id];
  const entry = state.meteredCompletion;
  return !snapshot.legacy && state.stopped === false && !state.stageIntent &&
    state.sources["issue:" + issue] === id && state.lifecycleIndex[id]?.digest === expected.digest &&
    Object.keys(state.activeTickets).length === 1 && owner?.grantId === expected.stageGrantId &&
    c.hash(owner) === expected.ownerDigest && entry?.grantId === expected.pendingGrantId &&
    entry.dispatch === null && entry.attempt === 2 && c.hash(entry) === expected.entryDigest &&
    Object.entries(expected.receipts).every(([key, digest]) => {
      const pointer = state.mutations[key];
      return pointer?.digest === digest && pointer.lifecycleId === id && pointer.operation === "update" &&
        pointer.path === "mutations/" + c.hash(key) + ".json";
    });
}

function transferFailedTriage({ snapshot, lifecycle, plan, frozen: expected = frozen }) {
  const { stageGrantId, companionGrantId, pendingGrantId } = expected;
  const { grants, profile } = lifecycle.runnerBudget;
  const stage = grants[stageGrantId];
  const companion = grants[companionGrantId];
  const pending = grants[pendingGrantId];
  if (!matchesFailedTriage(snapshot, expected) || c.hash(lifecycle) !== expected.digest ||
      lifecycle.issue !== issue || lifecycle.criteriaHash !== plan.successorCriteriaHash ||
      lifecycle.phase !== "triage" || lifecycle.status !== "running" || lifecycle.head !== expected.head ||
      !c.stringMatch(c.SHA, plan.retry?.head) || plan.retry.head === expected.head ||
      stage?.status !== "settled" || stage.phase !== "triage" || companion?.status !== "settled" ||
      companion.phase !== "completion" || pending?.status !== "reserved" || pending.phase !== "completion" ||
      pending.run !== null || !profile.jobs.triage?.length || profile.jobs.triage.some(job => job.recordsTokens) ||
      lifecycle.reserved.runnerMs !== pending.runnerMs) return null;

  const released = r.withdrawUnsentGrant(lifecycle, pendingGrantId, "WORKFLOW_REVISION_CHANGED");
  const cost = r.stageRunnerMs(released, "triage") + r.stageRunnerMs(released, "completion");
  return r.available(released, "triage") >= cost
    ? c.validateLifecycle({ ...released, head: plan.retry.head, status: "queued", reason: null, nextEligibleAt: null })
    : null;
}

function carriedFailedTriage({ plan, state, lifecycle }) {
  if (lifecycle.id !== frozen.lifecycleId || lifecycle.head !== plan.retry.head) return null;
  const key = retryMutationId(lifecycle.id, plan.retry);
  const receipt = state.mutations[key];
  const grants = lifecycle.runnerBudget?.grants ?? {};
  return receipt?.lifecycleId === lifecycle.id && receipt.operation === "update" &&
    receipt.path === "mutations/" + c.hash(key) + ".json" && c.stringMatch(c.DIGEST, receipt.digest) &&
    Object.entries(history).every(([id, digest]) => grants[id] && c.hash(grants[id]) === digest)
    ? Object.keys(history) : null;
}

async function triageRetryRelease({ plan, api, store, snapshot }) {
  const target = plan.retry;
  if (!validTriageRetry(target) || plan.recovery.head !== frozen.head) return false;
  const { readPickupMaintenanceMain } = require("./recovery-pr-qualification-main.cjs");
  const receipt = await readPickupMaintenanceMain({ store, snapshot, head: target.head, base: frozen.head,
    receiptDigest: target.mainReceiptDigest, get: path => api.request("GET", ROOT + path) });
  return receipt?.head === target.head && receipt.pull === target.pull && receipt.runId === target.mainRun;
}

module.exports = { frozen, retryNamespace, retryMutationId, validTriageRetry, matchesFailedTriage,
  transferFailedTriage, carriedFailedTriage, triageRetryRelease };
