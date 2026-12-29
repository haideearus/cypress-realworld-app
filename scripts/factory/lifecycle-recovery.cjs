const { setTimeout: delay } = require("node:timers/promises");
const c = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
const hold = (reason) => ({ ok: false, reason });
const ERROR_CODES = ["CHECK_FAILED", "INFRASTRUCTURE_UNAVAILABLE"];
// Delays use the existing ten-minute supervision cadence. The maximum
// delay is a scheduling bound; both runner and model balances limit retries.
const RETRY_WINDOWS = [1, 2, 4];

function validStageFailure(failure, { codeRunnerTimeout = false } = {}) {
  return (
    c.exact(failure, ["errorCode", "evidenceDigest"]) &&
    (ERROR_CODES.includes(failure.errorCode) ||
      (codeRunnerTimeout && failure.errorCode === "CODE_RUNNER_TIMEOUT")) &&
    c.stringMatch(c.DIGEST, failure.evidenceDigest)
  );
}

function progressFingerprint({ phase, head, criteria, evidence, errorCode, workflowBlob }) {
  return c.hash({ phase, head, criteria, evidence, errorCode, workflowBlob });
}

function validateStageFailure(history, lifecycle) {
  const grant = lifecycle.runnerBudget?.grants[history?.grantId];
  if (
    !c.exact(history, [
      "grantId",
      "errorCode",
      "evidenceDigest",
      "workflowBlob",
      "fingerprint",
      "deterministicFingerprint",
      "delayTier",
    ]) ||
    !validStageFailure(
      { errorCode: history.errorCode, evidenceDigest: history.evidenceDigest },
      { codeRunnerTimeout: grant?.phase === "code" }
    ) ||
    !c.stringMatch(c.SHA, history.workflowBlob) ||
    grant?.status !== "settled" ||
    !grant.run ||
    !Number.isInteger(history.delayTier) ||
    !Object.hasOwn(RETRY_WINDOWS, history.delayTier) ||
    (history.deterministicFingerprint !== null &&
      !c.stringMatch(c.DIGEST, history.deterministicFingerprint)) ||
    history.fingerprint !==
      progressFingerprint({
        phase: grant.phase,
        head: grant.identity.head,
        criteria: lifecycle.criteriaHash,
        evidence: history.evidenceDigest,
        errorCode: history.errorCode,
        workflowBlob: history.workflowBlob,
      }) ||
    (history.errorCode === "CHECK_FAILED" &&
      history.deterministicFingerprint !== history.fingerprint)
  )
    c.fail("Invalid stage failure history");
}

function planRecovery({ lifecycle, grantId, failure, workflowBlob, sourceCurrent, now }) {
  const { phase, head, criteriaHash } = lifecycle;
  const fingerprint = progressFingerprint({
    phase,
    head,
    criteria: criteriaHash,
    evidence: failure.evidenceDigest,
    errorCode: failure.errorCode,
    workflowBlob,
  });
  const previous = lifecycle.stageFailure;
  const prior = lifecycle.runnerBudget.grants[previous?.grantId];
  const sameScope =
    prior?.phase === phase &&
    prior.identity.head === head &&
    previous.workflowBlob === workflowBlob;
  const last = sameScope ? previous.deterministicFingerprint : null;
  const deterministic = failure.errorCode === "CHECK_FAILED";
  const delayTier =
    sameScope && previous.fingerprint === fingerprint
      ? Math.min(previous.delayTier + 1, RETRY_WINDOWS.length - 1)
      : 0;
  const next = {
    ...lifecycle,
    stageFailure: {
      grantId,
      ...failure,
      workflowBlob,
      fingerprint,
      delayTier,
      deterministicFingerprint: deterministic ? fingerprint : last,
    },
    nextEligibleAt: null,
  };
  if (!sourceCurrent) return { ...next, status: "held-evidence", reason: "EVIDENCE_STALE" };
  if (deterministic && last === fingerprint)
    return { ...next, status: "held-evidence", reason: "NO_PROGRESS" };
  if (resource.stageRunnerMs(lifecycle, phase) > resource.available(lifecycle, phase))
    return { ...next, status: "held-resources", reason: "RUN_RESOURCES_EXHAUSTED" };
  if (resource.availableClaudeUsage(lifecycle.runnerBudget, phase) === 0)
    return { ...next, status: "held-resources", reason: "CLAUDE_RUN_BUDGET_EXHAUSTED" };
  const jitter =
    Number.parseInt(c.hash([lifecycle.id, grantId]).slice(0, 8), 16) % (PICKUP_WINDOW_MS / 10);
  const due = new Date(now + PICKUP_WINDOW_MS * RETRY_WINDOWS[delayTier] + jitter);
  if (
    lifecycle.kind === "plan" &&
    !require("./feature-contract.cjs").currentPlanWeek(lifecycle.sourceKey, due.getTime())
  )
    return { ...next, status: "held-evidence", reason: "WEEKLY_PLAN_WINDOW_CLOSED" };
  return {
    ...next,
    status: "queued",
    reason: "STAGE_RETRY_SCHEDULED",
    nextEligibleAt: due.toISOString(),
  };
}

async function reconcileUnsentStage({ store, snapshot, reason, unsentDispatch }) {
  const intent = snapshot?.state?.stageIntent;
  if (snapshot?.legacy || !intent) return hold("HOLD_STAGE_INTENT");
  if (Object.hasOwn(intent, "dispatch") && !unsentDispatch)
    return hold("HOLD_STAGE_DISPATCH_UNCONFIRMED");
  try {
    const result = await store.withdrawUnsentStage({
      expectedRef: snapshot.ref,
      id: intent.lifecycleId,
      grantId: intent.grantId,
      reason,
      unsentDispatch,
    });
    return { ok: true, reason: "STAGE_UNSENT_RECONCILED", replayed: result.replayed };
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
    throw error;
  }
}

async function reconcileStoppedStage({
  store,
  api,
  runId,
  workflowSha,
  repositoryId,
  transport,
  planResult,
}) {
  // Re-read once on ledger contention. Neither attempt sends or re-runs a worker.
  for (let attempt = 0; attempt < 2; attempt++) {
    const observed = await transport.readStoppedStage({
      store,
      api,
      runId,
      workflowSha,
      repositoryId,
      planResult,
    });
    if (observed.reason === "HOLD_STAGE_CHANGED") continue;
    if (!observed.ok) return observed;
    try {
      const persisted = await store.recordStoppedStage(observed.proof);
      return persisted.ok ? { ...persisted, reason: "OWNER_STOP" } : persisted;
    } catch (error) {
      if (error?.code !== "REF_CONFLICT") return hold("HOLD_STAGE_EVIDENCE_UNAVAILABLE");
    }
  }
  return hold("HOLD_STAGE_CHANGED");
}

async function reconcileExpiredReviewObserver({ store, api, cancel, lifecycleIds, signal, wait = delay }) {
  const { readExpiredReviewObserver, observeReviewCancellation } = require("./expired-review-observer.cjs");
  try {
    const snapshot = await store.read();
    const [owner] = Object.values(snapshot.state.activeTickets ?? {});
    if (snapshot.state.stopped || !owner || (lifecycleIds && !lifecycleIds.has(owner.lifecycleId)))
      return hold("NO_EXPIRED_REVIEW_OBSERVER");
    const input = { store, api, snapshot, owner };
    const before = await readExpiredReviewObserver(input);
    if (!before) return hold("NO_EXPIRED_REVIEW_OBSERVER");
    if (before.state === "waiting") {
      if (typeof cancel !== "function" || (await store.read()).ref !== snapshot.ref)
        return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
      const deadline = signal ?? AbortSignal.timeout(PICKUP_WINDOW_MS);
      deadline.throwIfAborted();
      // GitHub acknowledges cancellation asynchronously. Even a failed
      // response read can follow a successful request.
      try {
        await cancel(before);
      } catch {
        // Continue with readback after an ambiguous acknowledgment.
      }
      while (true) {
        deadline.throwIfAborted();
        if ((await store.read()).ref !== snapshot.ref)
          return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
        const status = await observeReviewCancellation(before, api);
        if (status === null) return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
        if (status === "terminal") {
          const after = await readExpiredReviewObserver(input);
          if (after?.state === "terminal" && after.claimDigest === before.claimDigest) break;
        }
        await wait(4_000, undefined, { signal: deadline });
      }
    }
    const transport = require("./stage-transport.cjs").createStageTransport();
    const outcome = await transport.readOutcome({ store, api, owner });
    if (!outcome.ok || !outcome.normalReviewProof) return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
    return await store.settleNormalReview(outcome.normalReviewProof, { recoverExpiredObserver: true });
  } catch (error) {
    if (error?.status === 404) return hold("NO_EXPIRED_REVIEW_OBSERVER");
    return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
  }
}

module.exports = {
  validStageFailure,
  validateStageFailure,
  progressFingerprint,
  planRecovery,
  reconcileUnsentStage,
  reconcileStoppedStage,
  reconcileExpiredReviewObserver,
};
