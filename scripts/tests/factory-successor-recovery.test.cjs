const assert = require("node:assert/strict");
const { test } = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const { receiverIdentity } = require("../factory/metered-completion-contract.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");

const oldHead = "a".repeat(40);
const head = "b".repeat(40);
const issue = 373;

function fixture() {
  const { profile } = r.selectProfile("ticket");
  const root = r.initializeRunnerBudget({ ...f.lifecycle("issue:" + issue), head: oldHead, phase: "triage" }, profile);
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: oldHead, head: oldHead, requestKey: "first-triage" };
  const receiver = receiverIdentity(identity);
  const triage = r.reserveStage({ lifecycle: root, phase: "triage", grantId: identity.requestKey, identity });
  const pair = r.reserveStage({ lifecycle: triage.lifecycle, phase: "completion", grantId: receiver.requestKey, identity: receiver });
  assert.equal(pair.decision.ok, true);
  const lifecycle = pair.lifecycle;
  const intent = { lifecycleId: lifecycle.id, phase: "triage", grantId: identity.requestKey };
  const entry = { lifecycleId: lifecycle.id, stageGrantId: intent.grantId, grantId: receiver.requestKey, dispatch: null };
  const state = { stopped: false, stageIntent: intent, meteredCompletion: entry, activeTickets: {},
    sources: { [lifecycle.sourceKey]: lifecycle.id }, lifecycleIndex: { [lifecycle.id]: { digest: c.hash(lifecycle) } } };
  const plan = { successor: issue, successorCriteriaHash: root.criteriaHash, recovery: {
    priorHead: oldHead, head, claimRef: "c".repeat(40), claimDigest: c.hash(lifecycle),
  } };
  return { root, lifecycle, intent, entry, state, plan, snapshot: { legacy: false, state } };
}

test("the exact idle pair can be retired and carried to the new head without a fresh ticket allowance", () => {
  const { transferUnarmedPair } = require("../factory/successor-recovery.cjs");
  const { root, lifecycle, intent, entry, snapshot, plan } = fixture();
  const moved = transferUnarmedPair({ snapshot, lifecycle, plan });
  assert.equal(moved.head, head);
  assert.equal(moved.id, root.id);
  assert.equal(moved.policyId, root.policyId);
  assert.deepEqual(moved.approved, root.approved);
  assert.deepEqual(moved.reserved, root.reserved);
  assert.deepEqual(moved.consumed, root.consumed);
  assert.deepEqual(moved.reviewReserve, root.reviewReserve);
  for (const id of [intent.grantId, entry.grantId]) {
    assert.deepEqual(moved.runnerBudget.grants[id], { ...lifecycle.runnerBudget.grants[id],
      status: "unsent", unsentReason: "WORKFLOW_REVISION_CHANGED" });
  }
  assert.equal(transferUnarmedPair({ snapshot, lifecycle: moved, plan }), null);
});

test("recovery refuses an armed, occupied, incomplete, stopped, or changed reservation", () => {
  const { transferUnarmedPair } = require("../factory/successor-recovery.cjs");
  const { lifecycle, intent, entry, state, plan } = fixture();
  for (const change of [
    { stopped: true },
    { stageIntent: { ...intent, dispatch: { nonce: "possibly-sent" } } },
    { meteredCompletion: { ...entry, dispatch: { nonce: "possibly-sent" } } },
    { meteredCompletion: null },
    { activeTickets: { other: {} } },
    { lifecycleIndex: { [lifecycle.id]: { digest: c.hash("different-pair") } } },
  ]) assert.equal(transferUnarmedPair({ snapshot: { state: { ...state, ...change } }, lifecycle, plan }), null);
  assert.equal(transferUnarmedPair({ snapshot: { state }, lifecycle,
    plan: { ...plan, successorCriteriaHash: c.hash("new criteria") } }), null);
});

test("only the exact committed transfer permits reusing a queued successor", () => {
  const { transferUnarmedPair, successorRecoveryId, recoveryHistory } = require("../factory/successor-recovery.cjs");
  const { lifecycle, intent, entry, state, snapshot, plan } = fixture();
  const moved = transferUnarmedPair({ snapshot, lifecycle, plan });
  const mutation = successorRecoveryId(moved.id, plan.recovery);
  const history = { ...state, stageIntent: null, meteredCompletion: null, mutations: {} };
  assert.equal(recoveryHistory({ plan, state: history, lifecycle: moved }), null);
  history.mutations[mutation] = { lifecycleId: moved.id, operation: "update", digest: c.hash("persisted transfer receipt") };
  assert.deepEqual(new Set(recoveryHistory({ plan, state: history, lifecycle: moved })), new Set([intent.grantId, entry.grantId]));
  history.mutations[mutation].lifecycleId = "other";
  assert.equal(recoveryHistory({ plan, state: history, lifecycle: moved }), null);
});

test("failed successor triage retains settled time and withdraws only an unused accounting retry", () => {
  const { transferFailedTriage, matchesFailedTriage } = require("../factory/failed-triage-recovery.cjs");
  const { lifecycle: initial, intent, entry, state, plan } = fixture();
  const at = Date.parse("2026-12-10T17:07:25Z");
  function bindAndSettle(lifecycle, id, runId, key, ms) {
    const { identity } = lifecycle.runnerBudget.grants[id];
    const run = { ...identity, runId, runAttempt: 1 };
    const bound = r.bindRunnerGrant(lifecycle, id, run);
    const jobs = [{ ...run, key, jobId: runId, status: "completed", conclusion: "failure",
      startedAt: new Date(at).toISOString(), completedAt: new Date(at + ms).toISOString() }];
    if (key === "stage") jobs.push({ ...run, key: "observe", jobId: "191", status: "completed",
      conclusion: "skipped", startedAt: null, completedAt: null });
    const settlement = r.settleGrant({ lifecycle: bound, grantId: id,
      terminalEvidence: { run, jobs, evidenceDigest: c.hash(jobs) } });
    assert.ok(settlement.settled);
    return settlement.lifecycle;
  }
  const withTriage = bindAndSettle(initial, intent.grantId, "190", "stage", 18000);
  const withAccounting = bindAndSettle(withTriage, entry.grantId, "192", "complete", 22000);
  const { companionId } = require("../factory/metered-completion-contract.cjs");
  const retryId = companionId(intent.grantId, 2);
  const identity = { ...initial.runnerBudget.grants[entry.grantId].identity, requestKey: retryId };
  const reserved = r.reserveStage({ lifecycle: withAccounting, phase: "completion", grantId: retryId, identity });
  assert.ok(reserved.decision.ok);
  const lifecycle = { ...reserved.lifecycle, status: "running" };
  const owner = { lifecycleId: lifecycle.id, grantId: intent.grantId, runId: "190", runAttempt: 1 };
  const pending = { ...entry, grantId: retryId, attempt: 2 };
  const timingId = "stage-timing:" + c.hash(intent.grantId);
  const settledId = "completion-settle:" + c.hash(entry.grantId);
  const retryMutationId = "completion-retry:" + c.hash(entry.grantId);
  const mutations = Object.fromEntries([timingId, settledId, retryMutationId].map(id => [id, {
    lifecycleId: lifecycle.id, operation: "update", path: "mutations/" + c.hash(id) + ".json", digest: c.hash(id),
  }]));
  const snapshot = { legacy: false, state: { ...state, stageIntent: null,
    activeTickets: { [lifecycle.id]: owner }, meteredCompletion: pending, mutations,
    lifecycleIndex: { [lifecycle.id]: { digest: c.hash(lifecycle) } } } };
  const frozen = { lifecycleId: lifecycle.id, head: oldHead, digest: c.hash(lifecycle),
    ownerDigest: c.hash(owner), entryDigest: c.hash(pending), stageGrantId: intent.grantId,
    companionGrantId: entry.grantId, pendingGrantId: retryId,
    receipts: Object.fromEntries(Object.entries(mutations).map(([id, pointer]) => [id, pointer.digest])) };
  const scoped = { ...plan, retry: { head } };
  assert.equal(matchesFailedTriage(snapshot, frozen), true);
  const moved = transferFailedTriage({ snapshot, lifecycle, plan: scoped, frozen });
  assert.equal(moved.status, "queued");
  assert.equal(moved.head, head);
  assert.deepEqual(moved.consumed, lifecycle.consumed);
  assert.deepEqual(moved.approved, lifecycle.approved);
  assert.deepEqual(moved.reviewReserve, lifecycle.reviewReserve);
  assert.equal(moved.reserved.runnerMs, 0);
  assert.equal(moved.runnerBudget.grants[retryId].status, "unsent");
  for (const id of [intent.grantId, entry.grantId])
    assert.deepEqual(moved.runnerBudget.grants[id], lifecycle.runnerBudget.grants[id]);
  for (const replacement of [{ stopped: true }, { meteredCompletion: { ...pending, dispatch: {} } },
    { activeTickets: { ...snapshot.state.activeTickets, another: owner } }, { mutations: {} }]) {
    const changed = { ...snapshot, state: { ...snapshot.state, ...replacement } };
    assert.equal(transferFailedTriage({ snapshot: changed, lifecycle, plan: scoped, frozen }), null);
  }
});

test("concurrent recovery wakes write one atomic retirement and preserve the original allowance", async t => {
  const { root, lifecycle, intent, entry, plan } = fixture();
  const { store } = await f.setup({ selectRunnerProfile: () => ({ ok: true, digest: root.policyId }) });
  await f.admit(store, root);
  const admitted = await store.read();
  const state = structuredClone(admitted.state);
  state.stopped = false;
  const admission = "ordinary-admit:" + c.hash(root.sourceKey);
  const pointer = state.mutations["admit-10"];
  const receipt = c.json({ ...(await store.readJson(pointer.path, admitted.ref, pointer.digest)), mutationId: admission });
  const path = "mutations/" + c.hash(admission) + ".json";
  state.mutations[admission] = { ...pointer, path, digest: c.hash(receipt) };
  const active = await store.save(state, { [path]: receipt }, admitted.ref);
  const claimed = await store.mutateLifecycle({ expectedRef: active, id: root.id, mutationId: "stage-claim:" + c.hash(intent.grantId) },
    () => ({ lifecycle, stageIntent: intent }));
  const old = await store.read();
  assert.deepEqual(old.state.meteredCompletion, entry);
  const updated = { ...plan, recovery: { ...plan.recovery, claimRef: claimed.ref,
    previousSelectorDigest: c.hash("original approved selector"), pull: 398, mainRun: "453",
    mainReceiptDigest: c.hash("settled release") } };
  const { successorRecoveryId } = require("../factory/successor-recovery.cjs");
  const mutationId = successorRecoveryId(root.id, updated.recovery);
  await assert.rejects(() => store.mutateLifecycle({ expectedRef: old.ref, id: root.id, mutationId },
    () => ({ lifecycle })), /protected retry evidence/);
  const evidence = t.mock.method(require("../factory/ordinary-handoff.cjs"), "verifyHandoff", async args => {
    assert.equal(args.snapshot.ref, old.ref);
    assert.equal(args.head, head);
    return { issue: { number: issue } };
  });
  const run = () => store.recoverUnarmedSuccessor({ expectedRef: old.ref, plan: updated, api: {}, current: async () => true });
  const settled = await Promise.allSettled([run(), run()]);
  assert.equal(settled.filter(result => result.value?.ok).length, 1);
  assert.ok(evidence.mock.callCount() >= 2);
  const latest = await store.read();
  const { lifecycle: moved } = await store.load(root.id, latest);
  assert.equal(moved.head, head);
  assert.equal(latest.state.stageIntent, null);
  assert.equal(latest.state.meteredCompletion, undefined);
  assert.equal(latest.state.mutations[mutationId].lifecycleId, root.id);
  assert.deepEqual(moved.approved, root.approved);
  assert.deepEqual(moved.consumed, root.consumed);
  assert.deepEqual(Object.keys(moved.runnerBudget.grants).sort(), Object.keys(lifecycle.runnerBudget.grants).sort());
});
