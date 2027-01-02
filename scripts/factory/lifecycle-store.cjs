const { GitHub, ROOT, writeGitFiles } = require("./github.cjs");
const legacy = require("./policy.cjs");
const c = require("./lifecycle-contract.cjs");
const pickupClaims = new WeakMap();

function waitingForProvider(lifecycle, wait, state) {
  const { resetAt, scope } = wait;
  // An existing unknown pause covers this scope. An owner's later clearance
  // also supersedes an older observation delivered late.
  const clearedAt = Date.parse(state.providerClearances?.[scope]?.observedAt);
  if (
    resetAt === null &&
    (state.providerBlocks?.[scope]?.resetAt === null || clearedAt >= Date.parse(wait.observedAt))
  )
    return { ...lifecycle, status: "queued", reason: null, nextEligibleAt: null };
  return {
    ...lifecycle,
    status: "waiting-provider",
    reason: resetAt ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN",
    nextEligibleAt: resetAt,
    providerWait: wait,
  };
}

const codeWithheldReason = (reason) => require("./stage-ticket-code.cjs").isCodePublicationHold(reason);

function ordinaryCodeWithoutPublication(state, lifecycle, grantId) {
  return (
    lifecycle.phase === "code" &&
    require("./stage-ticket-code.cjs").ordinaryWorker(lifecycle) &&
    !Object.values(state.nativeCI || {}).some(
      (route) => route.lifecycleId === lifecycle.id && route.publication?.grantId === grantId
    )
  );
}

// Only trusted controllers may instantiate with writes enabled. No workflow uses
// this new store until compatible readers, accounting and cutover gates exist.
class LifecycleStore {
  constructor(api, { writeEnabled = false, selectRunnerProfile, now = Date.now } = {}) {
    if (typeof writeEnabled !== "boolean" || typeof now !== "function")
      c.fail("Invalid lifecycle write configuration");
    Object.assign(this, { api, writeEnabled, selectRunnerProfile, now });
  }
  assertWritable() {
    if (!this.writeEnabled) c.fail("LIFECYCLE_WRITES_DISABLED", "LIFECYCLE_WRITES_DISABLED");
  }
  async readJson(path, ref, digest) {
    if (
      !c.stringMatch(c.SHA, ref || "") ||
      !/^[a-zA-Z0-9/_-]+\.json$/.test(path) ||
      path.includes("..")
    )
      c.fail("Invalid state reference");
    const file = await this.api.request("GET", `${ROOT}/contents/${path}?ref=${ref}`);
    if (
      file.type !== "file" ||
      file.encoding !== "base64" ||
      typeof file.content !== "string" ||
      file.content.length > 1500000
    )
      c.fail("Invalid state file");
    const content = Buffer.from(file.content, "base64").toString("utf8");
    if (Buffer.byteLength(content) > 1000000 || (digest && c.hash(content) !== digest))
      c.fail("Referenced payload digest mismatch");
    try {
      return JSON.parse(content);
    } catch {
      c.fail("Invalid state JSON");
    }
  }
  async read() {
    const ref = (await this.api.request("GET", `${ROOT}/git/ref/heads/factory/state`)).object?.sha;
    if (!c.stringMatch(c.SHA, ref || "")) c.fail("Invalid ledger reference");
    const state = await this.readJson("state.json", ref);
    if ([1, 2].includes(state?.version))
      return { state: legacy.validateState(state), ref, legacy: true };
    return { state: c.validateLedgerV3(state), ref, legacy: false };
  }
  async beginPickupWindow(proof) {
    this.assertWritable();
    const { readPickupSource } = require("./stage-pickup.cjs");
    const { PICKUP_WINDOW_MS, pickupWindowStart } = require("./wake-contract.cjs");
    const { queueView, recentWindows } = require("./supervision-health.cjs");
    const observed = readPickupSource(proof, this);
    const hold = (reason) => ({ ok: false, reason });
    if (!observed) return hold("HOLD_STAGE_PICKUP_PROVENANCE");

    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await this.read();
      if (snapshot.legacy) return hold("HOLD_STAGE_MODE");
      const { window, source, runId, workflowSha } = observed;
      const identity = { source, runId, workflowSha };
      if (pickupWindowStart(this.now()) !== window) return hold("HOLD_SUPERVISION_WINDOW");
      const state = structuredClone(snapshot.state);
      const supervision = (state.supervision ??= { startedWindow: window, windows: {} });
      const key = String(window);
      const row = supervision.windows[key] ?? { claim: null, last: null };
      if (row.claim) return hold("SUPERVISION_IN_PROGRESS");
      const queueDigest = queueView(state);
      if (
        row.last &&
        (identity.source !== "completion" ||
          row.last.runId === identity.runId ||
          row.last.queueDigest === queueDigest)
      )
        return hold("SUPERVISION_DUPLICATE");
      if (identity.source === "completion") {
        // Distinct completion wakes in the same window can follow a real
        // queue change. A previously consumed run may never acquire it twice.
        try {
          await this.readJson("supervision/" + identity.runId + ".json", snapshot.ref);
          return hold("SUPERVISION_DUPLICATE");
        } catch (error) {
          if (error?.status !== 404) throw error;
        }
      }
      const claim = { ...identity, queueDigest };
      const oldest = window - (recentWindows - 1) * PICKUP_WINDOW_MS;
      for (const previous of Object.keys(supervision.windows))
        if (Number(previous) < oldest) delete supervision.windows[previous];
      supervision.windows[key] = { ...row, claim };
      if (pickupWindowStart(this.now()) !== window) return hold("HOLD_SUPERVISION_WINDOW");
      try {
        await this.save(state, {}, snapshot.ref);
        const lease = Object.freeze({});
        pickupClaims.set(lease, { store: this, window, claim });
        return { ok: true, lease };
      } catch (error) {
        if (![409, 422].includes(error?.status)) throw error;
      }
    }
    return hold("HOLD_SUPERVISION_LEDGER_CHANGED");
  }
  async finishPickupWindow(lease, result, { recheck = false } = {}) {
    this.assertWritable();
    const owned = pickupClaims.get(lease);
    const hold = (reason) => ({ ok: false, reason });
    if (owned?.store !== this) return hold("HOLD_SUPERVISION_RECEIPT");
    const { window, claim } = owned;
    const { recordSelection, queueView } = require("./supervision-health.cjs");
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await this.read();
      const state = structuredClone(snapshot.state);
      const row = state.supervision?.windows[String(window)];
      if (!row || c.json(row.claim) !== c.json(claim)) return hold("HOLD_SUPERVISION_RECEIPT");
      if (
        recheck &&
        ["WORKER_BUSY", "NO_ELIGIBLE_STAGE", "WEEKLY_PRIORITY_CHANGED"].includes(result?.reason) &&
        !Object.keys(state.activeTickets).length
      ) {
        const view = queueView(state);
        if (view !== claim.queueDigest) {
          owned.checkedView = view;
          return hold("SUPERVISION_QUEUE_CHANGED");
        }
      }
      const receipt = {
        ...recordSelection({
          ...claim,
          window,
          observedAt: new Date(this.now()).toISOString(),
          result,
        }),
        queueDigest: owned.checkedView ?? claim.queueDigest,
      };
      row.claim = null;
      row.last = receipt;
      try {
        await this.save(
          state,
          { ["supervision/" + claim.runId + ".json"]: c.json(receipt) },
          snapshot.ref
        );
        pickupClaims.delete(lease);
        return { ok: true, receipt };
      } catch (error) {
        if (![409, 422].includes(error?.status)) throw error;
      }
    }
    return hold("HOLD_SUPERVISION_LEDGER_CHANGED");
  }
  async readSupervisionHealth() {
    const { state } = await this.read();
    const { supervisionHealth } = require("./supervision-health.cjs");
    return supervisionHealth({
      now: this.now(),
      startedWindow: state.supervision?.startedWindow,
      receipts: Object.values(state.supervision?.windows ?? {}).flatMap(({ last }) =>
        last ? [last] : []
      ),
    });
  }
  async load(id, snapshot) {
    if (!c.stringMatch(c.ID, id || "")) c.fail("Invalid lifecycle id");
    const current = snapshot || (await this.read());
    if (current.legacy) c.fail("Lifecycle schema migration is required");
    const pointer = current.state.lifecycleIndex[id];
    if (!pointer) c.fail("Unknown lifecycle root");
    const lifecycle = c.validateLifecycle(
      await this.readJson(pointer.path, current.ref, pointer.digest)
    );
    if (lifecycle.id !== id || current.state.sources[lifecycle.sourceKey] !== id)
      c.fail("Lifecycle root identity mismatch");
    return { ref: current.ref, lifecycle };
  }
  #checkWeeklyWindow(lifecycle) {
    if (!require("./feature-contract.cjs").currentPlanWeek(lifecycle.sourceKey, this.now()))
      c.fail("Weekly planner window closed", "WEEKLY_PLAN_WINDOW_CLOSED");
  }
  async save(state, records, parent, { beforeRef, authorizeWrite } = {}) {
    this.assertWritable();
    c.validateLedgerV3(state);
    if (!c.stringMatch(c.SHA, parent || "")) c.fail("Expected state reference is required");
    const files = { ...records, "state.json": c.json(state) };
    // Recovery can span several slow Git reads and writes. Fence both
    // detached objects and the authoritative ref, after any async checks.
    const api = authorizeWrite ? {
      request: (method, path, body) => {
        if (method === "GET") return this.api.request(method, path, body);
        authorizeWrite();
        return this.api.request(method, path, body, { retryQuota: false });
      },
    } : this.api;
    const next = await writeGitFiles(api, {
      parent,
      files,
      message: "Record atomic factory lifecycle state",
    });
    if (beforeRef) await beforeRef();
    const saved = await api.request("PATCH", `${ROOT}/git/refs/heads/factory/state`, {
      sha: next,
      force: false,
    });
    if (saved.object?.sha !== next) c.fail("Lifecycle state write was not acknowledged");
    return next;
  }
  async replay(snapshot, id, mutationId, operation, intentDigest) {
    const pointer = snapshot.state.mutations[mutationId];
    if (!pointer) return null;
    if (pointer.lifecycleId !== id || pointer.operation !== operation)
      c.fail("Mutation identity conflict");
    const receipt = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
    if (
      receipt.mutationId !== mutationId ||
      receipt.lifecycle?.id !== id ||
      receipt.operation !== operation ||
      receipt.intentDigest !== intentDigest
    )
      c.fail("Mutation receipt identity mismatch");
    c.validateLifecycle(receipt.lifecycle);
    return {
      ref: snapshot.ref,
      lifecycle: receipt.lifecycle,
      replayed: true,
      amendmentRequired: receipt.amendmentRequired,
      ...(receipt.providerResume ? { providerResume: receipt.providerResume } : {}),
    };
  }
  checkRef(snapshot, expectedRef) {
    if (!c.stringMatch(c.SHA, expectedRef || "") || expectedRef !== snapshot.ref)
      c.fail("REF_CONFLICT: reload and re-evaluate the stage", "REF_CONFLICT");
  }
  async #persist(snapshot, lifecycle, mutationId, operation, extras = {}) {
    const state = structuredClone(snapshot.state),
      files = {};
    c.validateLifecycle(lifecycle);
    const path = `lifecycles/${lifecycle.id}.json`,
      content = c.json(lifecycle);
    files[path] = content;
    state.lifecycleIndex[lifecycle.id] = { path, digest: c.hash(content) };
    if (extras.sourceKey) state.sources[extras.sourceKey] = lifecycle.id;
    if (extras.dependencyFixKey) state.sources[extras.dependencyFixKey] = lifecycle.id;
    if (extras.stopped !== undefined) state.stopped = extras.stopped;
    if (extras.meteredCompletion === null) delete state.meteredCompletion;
    else if (extras.meteredCompletion !== undefined)
      state.meteredCompletion = structuredClone(extras.meteredCompletion);
    if (extras.nativeCI !== undefined) {
      const ci = require("./native-ci-index.cjs");
      ci.validateIndex(extras.nativeCI, state.lifecycleIndex);
      ci.assertIndexUpdate(state.nativeCI || {}, extras.nativeCI, lifecycle, {
        priorOwner: snapshot.state.activeTickets[lifecycle.id],
        previousHead: extras.previousLifecycle?.head,
        reviewRetry: extras.reviewRetry,
        correction: extras.ordinaryCorrection,
        firstMainReplacement: extras.firstMainReplacementMarker,
      });
      if (state.stopped && !extras.checkRetrySource)
        c.fail("Stopped ledger cannot reserve or bind native CI");
      state.nativeCI = structuredClone(extras.nativeCI);
    }
    if (extras.nativeMerges !== undefined) {
      const ci = require("./native-ci-index.cjs");
      if (
        state.stopped &&
        Object.entries(extras.nativeMerges).some(
          ([key, item]) =>
            c.json(item) !== c.json(state.nativeMerges?.[key]) && item.resolution === null
        )
      )
        c.fail("Stopped ledger cannot reserve main CI");
      ci.assertMergeUpdate(
        state.nativeMerges || {},
        extras.nativeMerges,
        lifecycle,
        snapshot.state.activeTickets[lifecycle.id]
      );
      state.nativeMerges = structuredClone(extras.nativeMerges);
      ci.validateMergeIndex(state);
    }
    if (extras.activeTickets !== undefined) {
      for (const [previousId, owner] of Object.entries(state.activeTickets)) {
        const nextOwner = extras.activeTickets[previousId];
        if (previousId !== lifecycle.id && c.json(nextOwner) !== c.json(owner))
          c.fail("Cannot release or replace another lifecycle worker slot");
        if (nextOwner !== undefined && c.json(nextOwner) !== c.json(owner))
          c.fail("Worker owner must release before changing run, attempt or grant");
      }
      state.activeTickets = structuredClone(extras.activeTickets);
    }
    if (extras.stageIntent !== undefined) {
      const prior = snapshot.state.stageIntent ?? null;
      const next = extras.stageIntent;
      const intent = next ?? prior;
      const grant = lifecycle.runnerBudget?.grants[intent?.grantId];
      const owner = state.activeTickets[lifecycle.id];
      const providerPause = next && c.providerPauseReason(state, next.phase, this.now(), lifecycle);
      if (providerPause && !extras.manualDeferral) c.fail("Subscription is waiting for capacity", providerPause);
      if (extras.manualDeferral) {
        // Only parkManualDispatch supplies this proof. No public mutation
        // can remove a dispatch marker or alter the grants it protects.
        if (state.stopped || !prior?.dispatch || prior.lifecycleId !== lifecycle.id ||
            c.json({ ...next, dispatch: prior.dispatch }) !== c.json(prior) || next.dispatch !== undefined ||
            grant?.status !== "reserved" || grant.run !== null || Object.keys(state.activeTickets).length)
          c.fail("Invalid manual deferral");
      } else if (extras.unsent) {
        if (
          next !== null ||
          prior?.lifecycleId !== lifecycle.id ||
          Object.hasOwn(prior, "dispatch") !== Boolean(extras.unsentDispatch) ||
          grant?.status !== "unsent" ||
          grant.run !== null ||
          grant.phase !== prior.phase ||
          Object.keys(state.activeTickets).length
        )
          c.fail("Invalid unsent stage transition");
      } else if (extras.interruption) {
        if (
          next !== null ||
          !state.stopped ||
          prior?.lifecycleId !== lifecycle.id ||
          !prior.dispatch
        )
          c.fail("Invalid stopped stage claim settlement");
      } else if (
        state.stopped ||
        intent?.lifecycleId !== lifecycle.id ||
        !grant ||
        grant.phase !== intent.phase ||
        grant.status !== "reserved" ||
        (next !== null
          ? lifecycle.status !== "queued" ||
            grant.run !== null ||
            (prior === null
              ? next.dispatch !== undefined
              : prior.dispatch !== undefined ||
                next.dispatch === undefined ||
                c.json({ ...next, dispatch: undefined }) !==
                  c.json({ ...prior, dispatch: undefined }))
          : !grant.run ||
            owner?.grantId !== intent.grantId ||
            owner.runId !== grant.run.runId ||
            owner.runAttempt !== grant.run.runAttempt ||
            c.json(owner.dispatch) !== c.json(intent.dispatch))
      )
        c.fail("Invalid dispatch claim transition");
      state.stageIntent = structuredClone(next);
    }
    if (state.stageIntent?.lifecycleId === lifecycle.id) {
      const { grantId, phase } = state.stageIntent;
      const grant = lifecycle.runnerBudget?.grants[grantId];
      if (
        lifecycle.status !== "queued" ||
        lifecycle.phase !== phase ||
        grant?.status !== "reserved" ||
        grant.run !== null ||
        grant.identity.head !== lifecycle.head
      )
        c.fail("Pending dispatch must retain its exact stage and head");
    }
    // Replace an armed intent only with the same proven terminal run, keeping the lane held.
    const stoppedOverrunBinding = extras.stoppedOverrunBinding === true;
    if (stoppedOverrunBinding) {
      const intent = snapshot.state.stageIntent;
      const owner = state.activeTickets[lifecycle.id];
      const grant = lifecycle.runnerBudget?.grants[intent?.grantId];
      const interruption = extras.interruption;
      if (
        !snapshot.state.stopped ||
        !state.stopped ||
        state.stageIntent !== null ||
        Object.keys(snapshot.state.activeTickets).length ||
        Object.keys(state.activeTickets).length !== 1 ||
        extras.meteredCompletion !== undefined ||
        intent?.lifecycleId !== lifecycle.id ||
        !intent.dispatch ||
        intent.phase !== "code" ||
        !ordinaryCodeWithoutPublication(snapshot.state, lifecycle, intent.grantId) ||
        owner?.lifecycleId !== lifecycle.id ||
        owner.grantId !== intent.grantId ||
        c.json(owner.dispatch) !== c.json(intent.dispatch) ||
        grant?.phase !== intent.phase ||
        grant.status !== "overrun" ||
        grant.identity.head !== lifecycle.head ||
        grant.run?.runId !== owner.runId ||
        grant.run.runAttempt !== owner.runAttempt ||
        grant.run.head !== lifecycle.head ||
        interruption?.reason !== "OWNER_STOP" ||
        interruption.grantId !== owner.grantId ||
        interruption.runId !== owner.runId ||
        interruption.runAttempt !== owner.runAttempt ||
        interruption.dispatchDigest !== c.hash(intent.dispatch) ||
        mutationId !== "stage-code-overrun:" + c.hash(intent.grantId)
      )
        c.fail("Invalid stopped coding overrun binding");
    }
    if (
      state.stopped &&
      !stoppedOverrunBinding &&
      Object.entries(state.activeTickets).some(
        ([id, owner]) => c.json(owner) !== c.json(snapshot.state.activeTickets[id])
      )
    )
      c.fail("Stopped ledger cannot acquire worker slot");
    const dispatchOwner = snapshot.state.activeTickets[lifecycle.id];
    if (
      dispatchOwner?.dispatch &&
      !Object.hasOwn(state.activeTickets, lifecycle.id) &&
      extras.completion === undefined &&
      extras.interruption === undefined
    )
      c.fail("Dispatched worker requires its protected completion receipt");
    if (extras.completion !== undefined) {
      const owner = dispatchOwner;
      if (
        !owner?.dispatch ||
        extras.activeTickets === undefined ||
        Object.hasOwn(state.activeTickets, lifecycle.id) ||
        lifecycle.runnerBudget?.grants[owner.grantId]?.status !== "settled" ||
        !require("./stage-outcome-evidence.cjs").validCompletion(extras.completion, owner)
      )
        c.fail("Invalid protected stage completion receipt");
    }
    if (extras.completion?.disposition !== undefined || extras.effectRecovery !== undefined) {
      const proof = require("./stage-completion.cjs").readRecoveredEffect(
        extras.effectRecovery,
        this
      );
      const previous = extras.previousLifecycle;
      const grant = previous?.runnerBudget?.grants[dispatchOwner?.grantId];
      const publication = extras.completion?.disposition === "publication-recovered";
      const invalid = publication
        ? "Invalid protected publication recovery evidence"
        : "Invalid protected squash recovery evidence";
      if (
        !proof ||
        !dispatchOwner?.dispatch ||
        snapshot.state.stopped ||
        state.stopped ||
        extras.nativeCI !== undefined ||
        extras.nativeMerges !== undefined ||
        extras.providerOutcome !== undefined ||
        extras.checkpointProof !== undefined ||
        extras.completion?.disposition !== proof.disposition ||
        extras.completion.pullRequest !== proof.pullRequest ||
        extras.completion.effectDigest !== proof.effectDigest ||
        extras.completion.outcomeDigest !== proof.outcomeDigest ||
        mutationId !== "stage-release:" + c.hash(dispatchOwner.grantId) ||
        proof.stateRef !== snapshot.ref ||
        proof.lifecycleId !== lifecycle.id ||
        proof.grantId !== dispatchOwner.grantId ||
        proof.head !== lifecycle.head ||
        previous?.phase !== (publication ? "code" : "merge") ||
        previous.status !== "running" ||
        grant?.status !== "settled" ||
        c.json(lifecycle) !==
          c.json({
            ...previous,
            phase: publication ? "ci" : "deployment",
            status: "waiting-ci",
            reason: publication ? null : "CURRENT_MAIN_CI_REQUIRED",
            nextEligibleAt: null,
          })
      )
        c.fail(invalid);

      if (publication) {
        const route = snapshot.state.nativeCI?.[proof.routeKey];
        if (
          route?.lifecycleId !== lifecycle.id ||
          route.target.head !== previous.head ||
          c.json(route.publication) !==
            c.json({ grantId: proof.grantId, base: grant.identity.head })
        )
          c.fail(invalid);
        state.nativeCI[proof.routeKey] = { ...route, publicationPull: proof.pullRequest };
      } else {
        const merge = snapshot.state.nativeMerges?.[proof.pullRequest];
        if (
          proof.disposition !== "merge-recovered" ||
          proof.releaseSha !== extras.completion.releaseSha ||
          merge?.ticketId !== lifecycle.id ||
          merge.head !== lifecycle.head ||
          merge.mergeGrantId !== proof.grantId ||
          merge.releaseSha !== proof.releaseSha ||
          merge.resolution !== null ||
          !snapshot.state.sources["release:" + proof.releaseSha]
        )
          c.fail(invalid);
      }
    }
    const receipt = {
      mutationId,
      operation,
      intentDigest: extras.intentDigest,
      lifecycle,
      amendmentRequired: extras.amendmentRequired || false,
      // Retain only the dispatch correlation fields needed to re-read the
      // protected observer jobs after the one-ticket exercise has settled.
      ...(extras.stageIntent?.dispatch && ["code", "review"].includes(extras.stageIntent.phase) &&
          require("./qualification-exercise.cjs").reservedId(lifecycle.id) &&
          mutationId === "stage-dispatch:" + c.hash(extras.stageIntent.grantId)
        ? { exerciseDispatch: extras.stageIntent.dispatch } : {}),
      ...(extras.manualDeferral ? { manualDeferral: extras.manualDeferral } : {}),
      ...(extras.completion ? { completion: extras.completion } : {}),
      ...(extras.interruption ? { interruption: extras.interruption } : {}),
      ...(extras.providerResume ? { providerResume: extras.providerResume } : {}),
      ...(extras.nativeAdmission ? { nativeAdmission: extras.nativeAdmission } : {}),
      ...(extras.firstMainReplacement ? { firstMainReplacement: extras.firstMainReplacement } : {}),
      ...(extras.completionArmWitness ? { completionArmWitness: extras.completionArmWitness } : {}),
      ...(extras.functionalResult ? { functionalResult: extras.functionalResult } : {}),
      ...(extras.dependencyReview ? { dependencyReview: extras.dependencyReview } : {}),
      ...(extras.normalReview ? { normalReview: extras.normalReview } : {}),
      ...(extras.expiredReviewObserver ? { expiredReviewObserver: extras.expiredReviewObserver } : {}),
      ...(extras.reviewCheckReservation
        ? { reviewCheckReservation: extras.reviewCheckReservation }
        : {}),
      ...(extras.functionalIncomplete ? { functionalIncomplete: extras.functionalIncomplete } : {}),
      ...(extras.weeklyPlan ? { weeklyPlan: extras.weeklyPlan } : {}),
      ...(extras.weeklyDiscard ? { weeklyDiscard: extras.weeklyDiscard } : {}),
      ...(extras.weeklyAnchor ? { weeklyAnchor: extras.weeklyAnchor } : {}),
    };
    const mutationPath = `mutations/${c.hash(mutationId)}.json`,
      mutationContent = c.json(receipt);
    files[mutationPath] = mutationContent;
    state.mutations[mutationId] = {
      lifecycleId: lifecycle.id,
      path: mutationPath,
      digest: c.hash(mutationContent),
      operation,
    };
    if (extras.dependencyReview?.recoverable && extras.dependencyReview.quota) {
      state.dependencyQuotaReceipts = {
        ...(state.dependencyQuotaReceipts || {}),
        [lifecycle.id]: lifecycle.pendingDependencyReview,
      };
    }
    if (extras.clearDependencyQuota && state.dependencyQuotaReceipts?.[lifecycle.id]) {
      delete state.dependencyQuotaReceipts[lifecycle.id];
      if (!Object.keys(state.dependencyQuotaReceipts).length) delete state.dependencyQuotaReceipts;
    }
    if (extras.providerWait) {
      const { scope, resetAt } = lifecycle.providerWait;
      const blocks = state.providerBlocks || {};
      const previous = blocks[scope];
      if (
        !previous ||
        (previous.resetAt !== null &&
          (resetAt === null || Date.parse(resetAt) > Date.parse(previous.resetAt)))
      ) {
        state.providerBlocks = {
          ...blocks,
          [scope]: { lifecycleId: lifecycle.id, mutationId, resetAt },
        };
      }
    }
    if (extras.providerResume) {
      const { scope, observedAt } = extras.providerResume;
      delete state.providerBlocks[scope];
      const last = state.providerClearances?.[scope];
      if (!last || Date.parse(observedAt) > Date.parse(last.observedAt))
        state.providerClearances = {
          ...(state.providerClearances || {}),
          [scope]: { mutationId, observedAt },
        };
    }
    c.validateLedgerV3(state);
    // Cross-file ownership is checked at the exact parent snapshot, before CAS.
    for (const id of Object.keys(state.activeTickets)) {
      const owned = id === lifecycle.id ? lifecycle : (await this.load(id, snapshot)).lifecycle;
      if (owned.status !== "running") c.fail("Worker slot must own a running lifecycle");
    }
    if (lifecycle.status === "running" && !Object.hasOwn(state.activeTickets, lifecycle.id))
      c.fail("Running lifecycle needs one worker slot");
    const weeklyClaim =
      lifecycle.kind === "plan" &&
      extras.stageIntent?.lifecycleId === lifecycle.id &&
      !snapshot.state.stageIntent;
    try {
      return {
        ref: await this.save(state, files, snapshot.ref, {
          authorizeWrite: extras.authorizeWrite,
          beforeRef:
            extras.checkOrdinaryAdmission ??
            extras.checkStagedPickup ??
            extras.checkFirstMainReplacement ??
            extras.checkWeeklyPlan ??
            extras.checkFeatureAdmission ??
            extras.checkFunctionalAdmission ??
            extras.checkFunctionalRepair ??
            extras.checkObservationRepair ??
            extras.checkObservationCIRerun ??
            extras.checkDependencyAdmission ??
            extras.checkDependencyReview ??
            extras.checkNormalReviewCI ??
            extras.checkNormalReview ??
            extras.checkOrdinaryCorrection ??
            extras.checkRetrySource ??
            extras.checkPilotCodeRebase ??
            extras.checkSuccessorRecovery ??
            extras.checkReviewCheckReservation ??
            extras.checkCompletionArm ??
            extras.checkFeatureDispatch ??
            (extras.weeklyPickup
              ? async () => {
                  const { weeklyMainMatches } = require("./feature-contract.cjs");
                  if ((await weeklyMainMatches(extras.weeklyPickup.api, lifecycle.head)) !== true)
                    c.fail("Weekly planner source head changed", "HOLD_WEEKLY_PLAN_HEAD");
                  this.#checkWeeklyWindow(lifecycle);
                }
              : weeklyClaim
                ? () => this.#checkWeeklyWindow(lifecycle)
                : undefined),
        }),
        lifecycle,
        amendmentRequired: receipt.amendmentRequired,
        replayed: false,
      };
    } catch (error) {
      if ([409, 422].includes(error.status)) {
        await this.read();
        c.fail("REF_CONFLICT: reload and re-evaluate the stage", "REF_CONFLICT");
      }
      throw error;
    }
  }
  async admitDependencyCI({ expectedRef, ...input }) {
    this.assertWritable();
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return { ok: false, reason: "FACTORY_STOPPED" };
    this.checkRef(snapshot, expectedRef);
    if (
      snapshot.state.stageIntent ||
      Object.keys(snapshot.state.activeTickets).length ||
      Object.values(snapshot.state.nativeMerges || {}).some(
        ({ releaseSha, resolution }) => releaseSha === null && resolution === null
      )
    )
      return { ok: false, reason: "WORKER_BUSY" };
    const dependency = require("./dependency-stage.cjs");
    const proof = await dependency.prepareDependencyCI({ ...input, store: this }, snapshot);
    if (!proof.ok) return proof;
    const ci = require("./native-ci-index.cjs");
    if (!require("./ci-admission.cjs").hasCIJobBounds(proof.lifecycle))
      return { ok: false, reason: "HOLD_CI_JOB_BOUNDS" };
    const target = dependency.targetFor(proof.lifecycle);
    const key = ci.routeKey(target);
    if (snapshot.state.nativeCI?.[key]) return { ok: false, reason: "HOLD_CI_ROUTE_CONFLICT" };
    const grantId = ci.runnerGrantId(key, 1);
    const { lifecycle, decision } = require("./resource-policy.cjs").reserveStage({
      lifecycle: proof.lifecycle,
      phase: "ci",
      grantId,
      identity: {
        workflowPath: ci.CI_WORKFLOW,
        workflowSha: target.workflowSha,
        head: target.head,
        requestKey: grantId,
      },
    });
    if (!decision.ok) return decision;
    lifecycle.status = "waiting-ci";
    const saved = await this.#persist(
      snapshot,
      lifecycle,
      "dependency-admit:" + c.hash(lifecycle.sourceKey),
      "admit",
      {
        sourceKey: lifecycle.sourceKey,
        dependencyFixKey: proof.alias,
        intentDigest: c.hash(target),
        nativeCI: {
          ...snapshot.state.nativeCI,
          [key]: { lifecycleId: lifecycle.id, target, attempts: {} },
        },
        checkDependencyAdmission: proof.beforeRef,
      }
    );
    return {
      ok: true,
      reason: "DEPENDENCY_CI_RESERVED",
      lifecycleId: lifecycle.id,
      ref: saved.ref,
    };
  }
  async reserveFirstMainReplacement(proof) {
    this.assertWritable();
    const accepted = require("./ordinary-handoff.cjs").readFirstMainReplacementReservation(proof, this);
    if (!accepted) return { ok: false, reason: "HOLD_FIRST_MAIN_REPLACEMENT_SCOPE" };
    const { snapshot, lifecycle, key, target, mutationId, receipt, beforeRef } = accepted;
    this.checkRef(await this.read(), snapshot.ref);
    if (snapshot.state.stopped || snapshot.state.sources[lifecycle.sourceKey] ||
        snapshot.state.nativeCI?.[key] || snapshot.state.mutations[mutationId])
      return { ok: false, reason: "HOLD_FIRST_MAIN_REPLACEMENT_USED" };
    const marker = { originalKey: receipt.originalKey, mutationId,
      ...(receipt.previousCI ? { previousKey: receipt.previousCI.key } : {}) };
    const saved = await this.#persist(snapshot, lifecycle, mutationId, "admit", {
      sourceKey: lifecycle.sourceKey,
      intentDigest: c.hash({ mutationId, profileId: receipt.profileId, planDigest: receipt.planDigest }),
      firstMainReplacement: receipt,
      firstMainReplacementMarker: marker,
      checkFirstMainReplacement: beforeRef,
      nativeCI: { ...snapshot.state.nativeCI,
        [key]: { lifecycleId: lifecycle.id, target, attempts: {}, replacement: marker } },
    });
    return { ok: true, mutationId, lifecycleId: lifecycle.id, ref: saved.ref };
  }

  async admit({
    expectedRef,
    mutationId,
    lifecycle,
    relatedRoots = [],
    weeklyPickup,
    featurePickup,
    functionalPickup,
    functionalRepair,
    observationRepair,
    ordinaryPickup,
  }) {
    if (Object.hasOwn(lifecycle ?? {}, "codeCheckpoint")) c.fail("Cannot admit a code checkpoint");
    if (Object.hasOwn(lifecycle ?? {}, "stageFailure")) c.fail("Cannot admit a stage failure");
    this.assertWritable();
    c.validateLifecycle(lifecycle);
    if (lifecycle.dependencyOrigin)
      c.fail("Dependency admission requires protected pickup evidence", "HOLD_DEPENDENCY_SOURCE");
    if (
      !c.stringMatch(c.MUTATION, mutationId || "") ||
      !Array.isArray(relatedRoots) ||
      relatedRoots.some((id) => !c.stringMatch(c.ID, id))
    )
      c.fail("Invalid admission identity");
    const snapshot = await this.read();
    if (snapshot.legacy) c.fail("Lifecycle schema migration is required");
    const existingId = snapshot.state.sources[lifecycle.sourceKey];
    let checkOrdinaryAdmission;
    if (ordinaryPickup !== undefined || mutationId.startsWith("ordinary-admit:")) {
      if (
        relatedRoots.length ||
        [
          weeklyPickup,
          featurePickup,
          functionalPickup,
          functionalRepair,
          observationRepair,
          lifecycle.featureOrigin,
          lifecycle.functionalOrigin,
          lifecycle.observationOrigin,
          lifecycle.observationTrial,
        ].some((value) => value !== undefined)
      )
        c.fail("Mixed ordinary admission scope", "HOLD_ORDINARY_ADMISSION");
      checkOrdinaryAdmission = require("./ordinary-admission.cjs").admissionCheck({
        store: this,
        snapshot,
        ordinaryPickup,
        lifecycle,
        mutationId,
      });
      await checkOrdinaryAdmission();
    }
    if (weeklyPickup !== undefined) {
      if (!c.exact(weeklyPickup, ["proof", "api"]) || !weeklyPickup.api)
        c.fail("Weekly admission requires protected pickup evidence");
      const source = require("./stage-pickup.cjs").readPickupSource(
        weeklyPickup.proof,
        this,
        weeklyPickup.api
      );
      if (
        !source ||
        source.workflowSha !== lifecycle.head ||
        lifecycle.sourceKey !== "plan:" + source.week ||
        lifecycle.kind !== "plan" ||
        lifecycle.phase !== "plan" ||
        lifecycle.status !== "queued" ||
        !lifecycle.runnerBudget ||
        relatedRoots.length
      )
        c.fail("Weekly admission requires protected pickup evidence");
      if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      this.#checkWeeklyWindow(lifecycle);
      if (existingId) c.fail("Weekly root already exists", "REF_CONFLICT");
    }
    let checkFeatureAdmission;
    if (
      lifecycle.featureOrigin ||
      featurePickup !== undefined ||
      mutationId.startsWith("feature-admit:")
    ) {
      const { acceptedTicketIssue, weeklyAdmissionId } = require("./feature-origin.cjs");
      const valid =
        c.exact(featurePickup, ["proof", "api"]) && featurePickup.api && lifecycle.featureOrigin;
      const source =
        valid &&
        require("./stage-pickup.cjs").readPickupSource(
          featurePickup.proof,
          this,
          featurePickup.api
        );
      if (
        !source ||
        source.workflowSha !== lifecycle.head ||
        mutationId !== weeklyAdmissionId(lifecycle.featureOrigin) ||
        lifecycle.phase !== "triage" ||
        lifecycle.status !== "queued" ||
        !lifecycle.runnerBudget.profile.jobs.triage ||
        relatedRoots.length ||
        weeklyPickup !== undefined
      )
        c.fail("Feature admission requires protected pickup evidence", "HOLD_FEATURE_ADMISSION");
      if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      if (existingId || snapshot.state.mutations[mutationId])
        c.fail("Weekly feature scope already admitted", "HOLD_FEATURE_SCOPE_EXISTS");
      const { api } = featurePickup;
      checkFeatureAdmission = async () => {
        if (
          (await require("./feature-contract.cjs").weeklyMainMatches(api, lifecycle.head)) !== true
        )
          c.fail("Feature admission main changed", "HOLD_WEEKLY_PLAN_HEAD");
        if (await require("./feature-priority.cjs").productionIncident(api))
          c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
        const issue = await api.request("GET", ROOT + "/issues/" + lifecycle.issue);
        if (
          !(await acceptedTicketIssue({ api, store: this, lifecycle, issue })) ||
          (await require("./controller.cjs").drillIssueReason(api, issue)) ||
          require("./wake-contract.cjs").pickupWindowStart(this.now()) !== source.window
        )
          c.fail("Weekly feature issue or pickup window changed", "HOLD_FEATURE_ADMISSION");
      };
      await checkFeatureAdmission();
    }
    let checkFunctionalAdmission;
    if (
      ["functional-browser", "functional-browser-qualification"].includes(lifecycle.sourceKey.split(":")[2]) ||
      functionalPickup !== undefined ||
      mutationId.startsWith("functional-admit:")
    ) {
      const valid =
        c.exact(functionalPickup, ["proof", "api", "env", "services"]) && functionalPickup.api;
      const source =
        valid &&
        require("./stage-pickup.cjs").readPickupSource(
          functionalPickup.proof,
          this,
          functionalPickup.api
        );
      const f = require("./functional-stage.cjs");
      if (
        !source ||
        !f.isFunctionalLifecycle(lifecycle) ||
        source.workflowSha !== lifecycle.head ||
        mutationId !== "functional-admit:" + c.hash(lifecycle.sourceKey) ||
        lifecycle.status !== "queued" ||
        relatedRoots.length ||
        weeklyPickup !== undefined ||
        featurePickup !== undefined
      )
        c.fail("Fixed browser admission requires exact pickup proof", "HOLD_FUNCTIONAL_SOURCE");
      if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      if (snapshot.state.stageIntent || Object.keys(snapshot.state.activeTickets).length)
        c.fail("Factory worker busy", "WORKER_BUSY");
      if (existingId) c.fail("Functional discovery scope exists", "REF_CONFLICT");
      const { api, env, services } = functionalPickup;
      checkFunctionalAdmission = async () => {
        if (
          env?.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
          env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
          env.FACTORY_ENABLED !== "true" ||
          env.FACTORY_AUTOMATION_ENABLED !== "true" ||
          env.GITHUB_WORKFLOW_SHA !== source.workflowSha
        )
          c.fail("Functional discovery is disabled", "HOLD_STAGE_MODE");
        if (env.CLAUDE_CODE_OAUTH_TOKEN)
          c.fail("Model credential on a fixed browser action", "PAID_PATH_FORBIDDEN");
        await f.checkFunctionalSource({ store: this, api, source, lifecycle });
        require("./cost-guard.cjs").assertZeroCostConfig({
          env,
          services,
          requiresModel: false,
          now: this.now(),
        });
      };
      await checkFunctionalAdmission();
    }
    let checkFunctionalRepair;
    if (
      lifecycle.functionalOrigin ||
      functionalRepair !== undefined ||
      mutationId.startsWith("functional-repair-admit:")
    ) {
      const valid =
        c.exact(functionalRepair, ["proof", "api", "env", "services"]) &&
        functionalRepair.api &&
        lifecycle.functionalOrigin;
      const source =
        valid &&
        require("./stage-pickup.cjs").readPickupSource(
          functionalRepair.proof,
          this,
          functionalRepair.api
        );
      const finding = require("./functional-finding.cjs");
      if (
        !source ||
        source.workflowSha !== lifecycle.head ||
        lifecycle.phase !== "triage" ||
        lifecycle.status !== "queued" ||
        !lifecycle.runnerBudget.profile.jobs.triage ||
        mutationId !== finding.admissionId(lifecycle.functionalOrigin) ||
        relatedRoots.length ||
        weeklyPickup !== undefined ||
        featurePickup !== undefined ||
        functionalPickup !== undefined
      )
        c.fail("Functional repair requires exact pickup evidence", "HOLD_FUNCTIONAL_SOURCE");
      if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      if (existingId || snapshot.state.mutations[mutationId])
        c.fail("Functional finding already admitted", "REF_CONFLICT");
      const { api, env, services } = functionalRepair;
      checkFunctionalRepair = async () => {
        if (
          env?.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
          env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
          env.FACTORY_ENABLED !== "true" ||
          env.FACTORY_AUTOMATION_ENABLED !== "true" ||
          env.GITHUB_WORKFLOW_SHA !== source.workflowSha
        )
          c.fail("Functional repairs are disabled", "HOLD_STAGE_MODE");
        const { acceptedTicketIssue } = require("./feature-origin.cjs");
        const { criteriaHash, drillIssueReason } = require("./controller.cjs");
        const path = ROOT + "/issues/" + lifecycle.issue;
        const activityIssue = Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER);
        const issue = await api.request("GET", path);
        if (
          !(await acceptedTicketIssue({ api, store: this, lifecycle, issue, activityIssue })) ||
          (await drillIssueReason(api, issue)) ||
          !(await finding.currentFinding(
            this,
            source.workflowSha,
            (key) => key === lifecycle.functionalOrigin.key
          )) ||
          (await require("./feature-contract.cjs").weeklyMainMatches(api, lifecycle.head)) !== true
        )
          c.fail("Functional repair evidence changed", "HOLD_FUNCTIONAL_SOURCE");
        if (await require("./feature-priority.cjs").productionIncident(api))
          c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
        const current = await api.request("GET", path);
        if (
          !finding.readyCandidate(current, activityIssue) ||
          current.number !== lifecycle.issue ||
          criteriaHash(current) !== lifecycle.criteriaHash ||
          require("./wake-contract.cjs").pickupWindowStart(this.now()) !== source.window
        )
          c.fail("Functional repair criteria changed", "HOLD_FUNCTIONAL_SOURCE");
        require("./cost-guard.cjs").assertZeroCostConfig({
          env,
          services,
          requiresModel: false,
          now: this.now(),
        });
      };
      await checkFunctionalRepair();
    }
    let checkObservationRepair;
    if (
      lifecycle.observationOrigin ||
      observationRepair !== undefined ||
      mutationId.startsWith("observation-repair-admit:")
    ) {
      const repair = require("./observation-repair.cjs");
      const source =
        c.exact(observationRepair, ["proof", "api", "env", "services", "fetch"]) &&
        require("./stage-pickup.cjs").readPickupSource(
          observationRepair.proof,
          this,
          observationRepair.api,
          lifecycle
        );
      if (
        !source ||
        source.workflowSha !== lifecycle.head ||
        lifecycle.phase !== "triage" ||
        lifecycle.status !== "queued" ||
        !lifecycle.runnerBudget?.profile.jobs.triage ||
        !lifecycle.observationOrigin ||
        mutationId !== repair.admissionId(lifecycle.observationOrigin) ||
        relatedRoots.length ||
        [weeklyPickup, featurePickup, functionalPickup, functionalRepair].some(
          (value) => value !== undefined
        )
      )
        c.fail("Observation repair requires exact pickup evidence", "HOLD_OBSERVATION_REPAIR");
      if (snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      if (existingId || snapshot.state.mutations[mutationId])
        c.fail("Observation repair was already admitted", "REF_CONFLICT");
      const { api, env, services, fetch } = observationRepair;
      checkObservationRepair = async () => {
        if (
          (source.source === "issues" && env.FACTORY_EVENT_PICKUP_ENABLED !== "true") ||
          env.GITHUB_WORKFLOW_SHA !== source.workflowSha ||
          env.FACTORY_ENABLED !== "true" ||
          env.FACTORY_AUTOMATION_ENABLED !== "true" ||
          require("./wake-contract.cjs").pickupWindowStart(this.now()) !== source.window
        )
          c.fail("Observation repair pickup changed", "HOLD_OBSERVATION_REPAIR");
        if (await require("./feature-priority.cjs").productionIncident(api))
          c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
        if (
          !(await repair.verifySource({
            api,
            lifecycle,
            env,
            services,
            fetch,
            now: () => this.now(),
          }))
        )
          c.fail("Observation repair receipt changed", "HOLD_OBSERVATION_REPAIR");
      };
      await checkObservationRepair();
    }
    const ids = [...new Set([...(existingId ? [existingId] : []), ...relatedRoots])];
    const roots = await Promise.all(
      ids.map(async (id) => (await this.load(id, snapshot)).lifecycle)
    );
    if (roots.some((root) => root.dependencyOrigin))
      c.fail("Dependency aliases require verified continuation", "HOLD_DEPENDENCY_SOURCE");
    if (roots.some((root) => root.observationOrigin))
      c.fail(
        "Observation repairs require their exact issue and fingerprint",
        "HOLD_OBSERVATION_REPAIR"
      );
    const resolved = c.resolveRoot({
      sourceKey: existingId ? roots[0].sourceKey : lifecycle.sourceKey,
      criteriaHash: lifecycle.criteriaHash,
      relatedRoots: roots,
    });
    const intentDigest = c.hash({ lifecycle, relatedRoots: [...relatedRoots].sort() });
    const replay = await this.replay(snapshot, resolved.id, mutationId, "admit", intentDigest);
    if (replay) return replay;
    this.checkRef(snapshot, expectedRef);
    let accepted = roots[0] || lifecycle;
    if (!roots.length && accepted.runnerBudget) {
      const { selectProfile, OBSERVATION_TRIAL_SCOPE } = require("./resource-policy.cjs");
      const lookup = this.selectRunnerProfile || selectProfile;
      const scope = accepted.observationTrial ? OBSERVATION_TRIAL_SCOPE : undefined;
      const profile = lookup(accepted.kind, scope);
      if (
        profile?.ok !== true ||
        profile.digest !== accepted.policyId ||
        accepted.runnerBudget.profile.scope !== scope
      )
        c.fail("Runner profile is not installed", "HOLD_POLICY_NOT_SELECTED");
      if (
        Object.keys(accepted.runnerBudget.grants).length ||
        c.KEYS.some((k) => accepted.consumed[k] || accepted.reserved[k])
      )
        c.fail("A new runner lifecycle cannot admit existing grants");
    }
    if (resolved.amendmentRequired) {
      accepted = structuredClone(accepted);
      accepted.amendments.push({ criteriaHash: lifecycle.criteriaHash, mutationId });
    }
    return this.#persist(snapshot, accepted, mutationId, "admit", {
      sourceKey: lifecycle.sourceKey,
      intentDigest,
      amendmentRequired: resolved.amendmentRequired,
      weeklyPickup,
      checkOrdinaryAdmission,
      checkFeatureAdmission,
      checkFunctionalAdmission,
      checkFunctionalRepair,
      checkObservationRepair,
    });
  }
  async resumeProviderWait({ execute = false, scope, waitId } = {}) {
    const hold = (reason) => ({ ok: false, preview: !execute, reason });
    if (
      typeof execute !== "boolean" ||
      (execute
        ? !c.validProviderScope(scope) || !c.validProviderWaitId(waitId)
        : scope !== undefined || waitId !== undefined)
    )
      return hold("HOLD_PROVIDER_RESUME_INPUT");
    if (execute) this.assertWritable();
    if (!(this.api instanceof GitHub)) return hold("HOLD_PROVIDER_RESUME_AUTHORITY");

    const token = this.api.token;
    const transport = this.api.fetch;
    let user, repository;
    try {
      user = await this.api.authenticatedUser();
      if (
        user?.login !== legacy.OWNER ||
        user.type !== "User" ||
        !Number.isSafeInteger(user.id) ||
        user.id < 1
      )
        return hold("HOLD_PROVIDER_RESUME_AUTHORITY");
      repository = await this.api.request("GET", ROOT);
      if (
        repository?.full_name !== legacy.REPOSITORY ||
        repository.private !== false ||
        !Number.isSafeInteger(repository.id) ||
        repository.id < 1 ||
        repository.owner?.login !== user.login ||
        repository.owner.id !== user.id ||
        repository.owner.type !== "User" ||
        token !== this.api.token ||
        transport !== this.api.fetch
      )
        return hold("HOLD_PROVIDER_RESUME_AUTHORITY");
    } catch {
      return hold("HOLD_PROVIDER_RESUME_AUTHORITY");
    }

    const snapshot = await this.read();
    if (snapshot.legacy) return hold("HOLD_PROVIDER_LEDGER");
    if (!execute)
      return {
        ok: true,
        preview: true,
        stopped: snapshot.state.stopped,
        ...(snapshot.state.dependencyQuotaReceipts
          ? {
              pendingDependencyReceipts: Object.entries(snapshot.state.dependencyQuotaReceipts).map(
                ([lifecycleId, grantId]) => ({ lifecycleId, grantId })
              ),
            }
          : {}),
        waits: Object.entries(snapshot.state.providerBlocks || {}).map(([name, block]) => ({
          scope: name,
          waitId: block.mutationId,
          lifecycleId: block.lifecycleId,
          resetAt: block.resetAt,
        })),
      };
    if (snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const approval = {
      source: "owner-confirmation",
      actor: user.login,
      actorId: user.id,
      repositoryId: repository.id,
      waitId,
      scope,
    };
    const mutationId = "stage-provider-resume:" + c.hash({ scope, waitId });
    const intentDigest = c.hash(approval);
    const previous = snapshot.state.mutations[mutationId];
    if (previous) {
      const saved = await this.replay(
        snapshot,
        previous.lifecycleId,
        mutationId,
        "update",
        intentDigest
      );
      const { observedAt, ...recordedApproval } = saved.providerResume || {};
      const time = Date.parse(observedAt);
      if (
        c.json(recordedApproval) !== c.json(approval) ||
        !Number.isFinite(time) ||
        new Date(time).toISOString() !== observedAt
      )
        return hold("HOLD_PROVIDER_WAIT_EVIDENCE");
      return {
        ok: true,
        preview: false,
        replayed: true,
        receipt: mutationId,
        lifecycleId: saved.lifecycle.id,
        status: saved.lifecycle.status,
      };
    }

    const block = snapshot.state.providerBlocks?.[scope];
    if (!block || block.mutationId !== waitId) return hold("HOLD_PROVIDER_WAIT_CHANGED");
    if (block.resetAt !== null) return hold("HOLD_PROVIDER_RESET_KNOWN");
    const { lifecycle } = await this.load(block.lifecycleId, snapshot);
    const wait = lifecycle.providerWait;
    const pointer = snapshot.state.mutations[waitId];
    const release = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
    const grant = lifecycle.runnerBudget?.grants[wait?.grantId];
    const archived = release.dependencyReview;
    const stoppedAttempt =
      waitId === "stage-stop:" + c.hash([lifecycle.id, wait?.grantId]) &&
      release.interruption?.reason === "OWNER_STOP" &&
      release.interruption.grantId === wait?.grantId &&
      release.interruption.runId === grant?.run?.runId &&
      release.interruption.runAttempt === grant?.run?.runAttempt &&
      release.interruption.tokenEvidenceDigest === wait?.evidenceDigest;
    const stoppedNormalWait =
      stoppedAttempt &&
      release.interruption.conclusion === "success" &&
      lifecycle.normalReviewGrantId === wait?.grantId &&
      require("./normal-review-context.cjs").isNormalReview(lifecycle);
    const stoppedCodeWait =
      stoppedAttempt &&
      release.interruption.conclusion === "success" &&
      grant?.phase === "code" &&
      ordinaryCodeWithoutPublication(snapshot.state, lifecycle, wait?.grantId);
    const dependencyWait =
      lifecycle.dependencyOrigin &&
      (waitId === "dependency-review-receipt:" + c.hash(wait?.grantId) || stoppedAttempt) &&
      archived?.outcome === "failed" &&
      archived.grantId === wait?.grantId &&
      archived.runId === grant?.run?.runId &&
      archived.runAttempt === grant?.run?.runAttempt &&
      archived.resultDigest === wait?.evidenceDigest &&
      c.json(archived.providerWait) === c.json({
        scope: wait?.scope,
        source: wait?.source,
        observedAt: wait?.observedAt,
        resetAt: wait?.resetAt,
      });
    const sameAttempt =
      waitId === "stage-release:" + c.hash(wait?.grantId)
        ? release.completion?.outcome === "failed" &&
          require("./stage-outcome-evidence.cjs").validCompletion(release.completion, {
            grantId: wait?.grantId,
            runId: grant?.run?.runId,
            runAttempt: grant?.run?.runAttempt,
          })
        : stoppedNormalWait || stoppedCodeWait || dependencyWait;
    if (
      lifecycle.status !== "waiting-provider" ||
      lifecycle.reason !== "QUOTA_RESET_UNKNOWN" ||
      !wait ||
      wait.scope !== scope ||
      wait.resetAt !== null ||
      !grant?.run ||
      !sameAttempt ||
      release.mutationId !== waitId ||
      release.operation !== "update" ||
      release.lifecycle?.id !== lifecycle.id ||
      ["kind", "phase", "head", "policyId", "criteriaHash"].some(
        (key) => release.lifecycle[key] !== lifecycle[key]
      ) ||
      c.json(release.lifecycle.providerWait) !== c.json(wait)
    )
      return hold("HOLD_PROVIDER_WAIT_EVIDENCE");

    const observed = this.now();
    if (!Number.isFinite(observed) || observed < Date.parse(wait.observedAt))
      return hold("HOLD_PROVIDER_WAIT_EVIDENCE");
    if (token !== this.api.token || transport !== this.api.fetch)
      return hold("HOLD_PROVIDER_RESUME_AUTHORITY");
    const next = { ...lifecycle, status: "queued", reason: null, nextEligibleAt: null };
    delete next.providerWait;
    try {
      const saved = await this.#persist(snapshot, next, mutationId, "update", {
        intentDigest,
        providerResume: { ...approval, observedAt: new Date(observed).toISOString() },
      });
      return {
        ok: true,
        preview: false,
        replayed: false,
        receipt: mutationId,
        lifecycleId: saved.lifecycle.id,
        status: saved.lifecycle.status,
      };
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_PROVIDER_WAIT_CHANGED");
      throw error;
    }
  }

  async recordStoppedStage(proof) {
    this.assertWritable();
    const observed = require("./stage-transport.cjs").stoppedStageEvidence(proof, this);
    if (!observed) c.fail("Unverified stopped stage evidence");
    const {
      expectedRef, owner, phase, evidence, conclusion, tokens, quotaResult, pendingQuota,
      failedReviewRunnerId, normalQuota, codeQuota, codeTimeout, codeWithheld, codeUnobservedFailure,
    } = observed;
    const { lifecycleId: id, grantId, runId, runAttempt, dispatch } = owner;
    const snapshot = await this.read();
    if (snapshot.legacy || !snapshot.state.stopped)
      return { ok: false, reason: "HOLD_STAGE_STOP_REQUIRED" };
    const mutationId = "stage-stop:" + c.hash([id, grantId]);
    const quotaArchive = pendingQuota
      ? {
          ...pendingQuota,
          owner,
          evidenceDigest: evidence.evidenceDigest,
          reason: "DEPENDENCY_REVIEW_RECEIPT_PENDING",
        }
      : undefined;
    const interruption = {
      reason: "OWNER_STOP",
      runId,
      runAttempt,
      grantId,
      dispatchDigest: c.hash(dispatch),
      workflowBlob: dispatch.workflowBlob,
      evidenceDigest: evidence.evidenceDigest,
      conclusion,
      ...(tokens ? { tokenEvidenceDigest: tokens.resultDigest } : {}),
      ...(quotaArchive ? { dependencyQuotaDigest: c.hash(quotaArchive) } : {}),
    };
    const intentDigest = c.hash(interruption);
    const replay = await this.replay(snapshot, id, mutationId, "update", intentDigest);
    if (replay) return { ok: true, ...replay };
    this.checkRef(snapshot, expectedRef);

    const pending = snapshot.state.stageIntent;
    const bound = snapshot.state.activeTickets[id];
    const exact = bound
      ? c.json(bound) === c.json(owner)
      : pending?.lifecycleId === id &&
        pending.grantId === grantId &&
        pending.phase === phase &&
        c.json(pending.dispatch) === c.json(dispatch);
    if (!exact) return { ok: false, reason: "HOLD_STAGE_OWNER" };
    const { lifecycle } = await this.load(id, snapshot);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    const reviewContext = require("./normal-review-context.cjs");
    const normalReview =
      bound &&
      phase === "review" &&
      lifecycle.legacy === null &&
      !lifecycle.observationTrial &&
      lifecycle.normalReviewGrantId === grantId &&
      reviewContext.isNormalReview(lifecycle);
    const stoppedNormalQuota =
      normalReview &&
      normalQuota &&
      conclusion === "success" &&
      normalQuota.base === grant?.run?.workflowSha &&
      reviewContext.settledNormalReviewCI(snapshot.state, lifecycle, normalQuota);
    // A failed review can consume runner time without producing a review receipt.
    const stoppedNormalFailure =
      normalReview &&
      conclusion === "failure" &&
      !tokens &&
      Number.isSafeInteger(failedReviewRunnerId) &&
      failedReviewRunnerId > 0 &&
      evidence.jobs.some(
        ({ key, conclusion, runnerless }) => key === "stage" && conclusion === "failure" && !runnerless
      ) &&
      evidence.jobs.some(({ key, conclusion }) => key === "observe" && conclusion === "skipped") &&
      reviewContext.normalReviewRoute(snapshot.state, lifecycle);
    const stoppedNormalReview = stoppedNormalQuota || stoppedNormalFailure;
    const unpublishingCode = ordinaryCodeWithoutPublication(snapshot.state, lifecycle, grantId);
    const stoppedCodeQuota =
      bound && codeQuota && conclusion === "success" && unpublishingCode;
    // A stopped code worker has no publication authority until an observer
    // succeeds. An unsuccessful observer can establish timing, but no usage or wait.
    const stoppedCodeInterruption =
      unpublishingCode &&
      ((["cancelled", "failure", "timed_out"].includes(conclusion) &&
        evidence.jobs.some(({ key, conclusion }) =>
          key === "observe" && ["cancelled", "failure", "skipped", "timed_out"].includes(conclusion))) ||
        (conclusion === "skipped" && evidence.jobs.every(({ conclusion }) => conclusion === "skipped")));
    const stoppedCodeTimeout =
      bound && codeTimeout?.runnerTimeout === true && conclusion === "success" && unpublishingCode;
    const stoppedCodeWithheld =
      bound && codeWithheldReason(codeWithheld?.publicationHold) && conclusion === "success" && unpublishingCode;
    const stoppedCodeUnobservedFailure = stoppedCodeInterruption && codeUnobservedFailure === true;
    const stoppedCode = stoppedCodeQuota || stoppedCodeInterruption || stoppedCodeTimeout || stoppedCodeWithheld;
    if (
      lifecycle.phase !== phase ||
      (phase !== "triage" &&
        !(phase === "plan" && lifecycle.kind === "plan") &&
        !require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle) &&
        !require("./dependency-stage.cjs").isDependencyReview(lifecycle) &&
        !stoppedNormalReview &&
        !stoppedCode) ||
      grant?.phase !== phase ||
      grant.identity.head !== lifecycle.head ||
      (bound ? lifecycle.status !== "running" : lifecycle.status !== "queued" || grant.run !== null)
    )
      return { ok: false, reason: "HOLD_STAGE_RECOVERY_POLICY" };
    const resource = require("./resource-policy.cjs");
    const observedLifecycle = bound
      ? lifecycle
      : resource.bindRunnerGrant(lifecycle, grantId, evidence.run);
    const settled = resource.settleGrant({
      lifecycle: observedLifecycle,
      grantId,
      terminalEvidence: evidence,
    });
    if (stoppedCode && settled.reason === "HOLD_RUNNER_OVERRUN")
      return this.#recordOrdinaryCodeOverrun(
        snapshot,
        lifecycle,
        settled.lifecycle,
        grantId,
        codeQuota ?? codeTimeout ?? codeWithheld,
        bound ? undefined : { owner, interruption }
      );
    if (!settled.settled) return { ok: false, reason: settled.reason || "HOLD_STAGE_TERMINAL" };

    const stoppedCodeResult = stoppedCodeTimeout ? codeTimeout : stoppedCodeWithheld ? codeWithheld : null;
    if (stoppedCodeResult && !settled.lifecycle.runnerBudget.grants[grantId].terminalModelJobIds.includes(stoppedCodeResult.jobId))
      return { ok: false, reason: "HOLD_ORDINARY_CODE_RESULT" };
    let metered = settled.lifecycle;
    let withheldUsageUnreconciled = false;
    if (tokens) {
      try {
        metered = resource.recordTokenReceipts({ lifecycle: metered, grantId, receipts: tokens.receipts });
      } catch (error) {
        if (!stoppedNormalQuota && !stoppedCodeQuota && !stoppedCodeTimeout && !stoppedCodeWithheld) throw error;
        withheldUsageUnreconciled = stoppedCodeWithheld;
      }
    }
    if (stoppedCodeWithheld && !resource.hasReportedModelUsage(metered.runnerBudget.grants[grantId]))
      withheldUsageUnreconciled = true;
    const next = {
      ...metered,
      status: stoppedNormalReview || stoppedCodeTimeout || stoppedCodeWithheld || stoppedCodeUnobservedFailure
        ? "held-evidence" : "queued",
      reason: "OWNER_STOP",
      nextEligibleAt: null,
    };
    if (stoppedCode) delete next.codeCheckpoint;
    const companion =
      stoppedNormalReview || stoppedCode ? snapshot.state.meteredCompletion : undefined;
    const pairedGrant = companion && lifecycle.runnerBudget.grants[companion.grantId];
    const completionContract = companion && require("./metered-completion-contract.cjs");
    const unusedCompanion =
      companion?.lifecycleId === id &&
      companion.stageGrantId === grantId &&
      companion.grantId === completionContract.companionId(grantId) &&
      companion.dispatch === null &&
      pairedGrant?.phase === "completion" &&
      pairedGrant.status === "reserved" &&
      pairedGrant.run === null &&
      c.json(pairedGrant.identity) === c.json(completionContract.receiverIdentity(grant.identity));
    let completed = unusedCompanion
      ? resource.withdrawUnsentGrant(next, companion.grantId, "OWNER_STOP")
      : next;
    let dependencyReview = quotaArchive;
    if (quotaArchive) {
      completed = {
        ...next,
        status: "held-evidence",
        reason: quotaArchive.reason,
        pendingDependencyReview: grantId,
      };
    }
    if (quotaResult) {
      const { receipts, ...summary } = quotaResult;
      const wait = quotaResult.providerWait;
      if (
        !Number.isFinite(this.now()) ||
        Date.parse(wait.observedAt) > this.now() ||
        !settled.lifecycle.runnerBudget.grants[grantId].terminalModelJobIds.includes(
          quotaResult.jobId
        ) ||
        !require("./dependency-stage.cjs").dependencyReviewCIBinding(snapshot, lifecycle, {
          runId: quotaResult.ciRunId,
          runAttempt: quotaResult.ciRunAttempt,
        })
      )
        return { ok: false, reason: "HOLD_PROVIDER_WAIT_EVIDENCE" };
      completed = waitingForProvider(
        next,
        {
          ...wait,
          grantId,
          evidenceDigest: tokens.resultDigest,
        },
        snapshot.state
      );
      dependencyReview = {
        ...summary,
        resultDigest: tokens.resultDigest,
        reason: completed.reason,
      };
    }
    const verifiedQuota = stoppedNormalQuota ? normalQuota : stoppedCodeQuota ? codeQuota : undefined;
    if (verifiedQuota) {
      const observedAt = this.now();
      const wait = verifiedQuota.providerWait;
      if (
        !Number.isFinite(observedAt) ||
        Date.parse(wait.observedAt) > observedAt ||
        !settled.lifecycle.runnerBudget.grants[grantId].terminalModelJobIds.includes(verifiedQuota.jobId)
      )
        return { ok: false, reason: "HOLD_PROVIDER_WAIT_EVIDENCE" };
      completed = waitingForProvider(completed, {
        ...wait, grantId, evidenceDigest: tokens.resultDigest,
      }, snapshot.state);
    }
    const saved = await this.#persist(snapshot, completed, mutationId, "update", {
      ...(bound ? { activeTickets: {} } : { stageIntent: null }),
      ...(unusedCompanion ? { meteredCompletion: null } : {}),
      interruption,
      intentDigest,
      dependencyReview,
      providerWait: completed.status === "waiting-provider",
    });
    return { ok: true, ...saved, ...(withheldUsageUnreconciled ? { reason: "HOLD_ORDINARY_CODE_USAGE" } : {}) };
  }
  // An absent HTTP response is never proof of non-delivery. Only the sender
  // still before its first POST can return this exact pilot pair to pending.
  async parkManualDispatch({ expectedRef, unsentDispatch }) {
    this.assertWritable();
    const proof = require("./stage-transport.cjs").readUnsentWeeklyDispatch(unsentDispatch, this);
    if (!proof || !["SOURCE_EVIDENCE_CHANGED", "SOURCE_EVIDENCE_UNAVAILABLE"].includes(proof.reason))
      c.fail("Missing manual deferral evidence");
    const snapshot = await this.read();
    this.checkRef(snapshot, expectedRef);
    const { state } = snapshot;
    const { dispatch, ...pending } = proof.intent;
    const { lifecycleId: id, grantId } = pending;
    if (!dispatch || state.stopped || Object.keys(state.activeTickets).length ||
        !require("./stage-dispatch-contract.cjs").matchesPendingStage(snapshot, proof.intent, proof.lifecycleDigest))
      c.fail("Manual dispatch changed");
    const { lifecycle } = await this.load(id, snapshot);
    const slot = require("./manual-pilot-renewal.cjs").manualDispatchSlot(state, grantId);
    const marker = state.mutations[slot.dispatch];
    if (!require("./manual-v3-pilot.cjs").manualPilotRebased(state, lifecycle) ||
        !["code", "review"].includes(lifecycle.phase) || marker?.lifecycleId !== id ||
        marker.operation !== "update" || state.meteredCompletion?.stageGrantId !== grantId ||
        state.meteredCompletion.dispatch !== null || state.meteredCompletion.lifecycleId !== id)
      c.fail("Missing manual dispatch receipt");
    const manualDeferral = { grantId, reason: proof.reason, dispatchDigest: c.hash(dispatch), receipt: marker.digest };
    return this.#persist(snapshot, lifecycle, slot.park, "update", {
      stageIntent: pending, manualDeferral, intentDigest: c.hash(manualDeferral),
    });
  }

  async withdrawUnsentStage({ expectedRef, id, grantId, reason, unsentDispatch }) {
    this.assertWritable();
    const resource = require("./resource-policy.cjs");
    const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
    if (
      !c.stringMatch(c.ID, id) ||
      !c.stringMatch(c.MUTATION, grantId) ||
      !resource.validUnsentReason(reason)
    )
      c.fail("Invalid unsent stage identity");
    const snapshot = await this.read();
    if (snapshot.legacy) c.fail("Lifecycle schema migration is required");
    const proof =
      unsentDispatch === undefined
        ? null
        : require("./stage-transport.cjs").readUnsentWeeklyDispatch(unsentDispatch, this);
    if (
      unsentDispatch !== undefined &&
      (!proof ||
        proof.reason !== reason ||
        proof.intent.lifecycleId !== id ||
        proof.intent.grantId !== grantId)
    )
      c.fail("Unsent stage evidence changed");
    const mutationId = "stage-unsent:" + c.hash([id, grantId]);
    const intentDigest = c.hash({
      id,
      grantId,
      reason,
      ...(proof ? { nonce: proof.intent.dispatch.nonce } : {}),
    });
    const replay = await this.replay(snapshot, id, mutationId, "update", intentDigest);
    if (replay) {
      if (replay.lifecycle.runnerBudget?.grants[grantId]?.status !== "unsent")
        c.fail("Unsent disposition receipt mismatch");
      return replay;
    }
    this.checkRef(snapshot, expectedRef);
    const { stageIntent } = snapshot.state;
    if (
      !stageIntent ||
      stageIntent.lifecycleId !== id ||
      stageIntent.grantId !== grantId ||
      (proof
        ? !require("./stage-dispatch-contract.cjs").matchesPendingStage(
            snapshot,
            proof.intent,
            proof.lifecycleDigest
          )
        : Object.hasOwn(stageIntent, "dispatch")) ||
      Object.keys(snapshot.state.activeTickets).length ||
      snapshot.state.stopped !== (reason === "OWNER_STOP")
    )
      c.fail("Unsent stage evidence changed");
    const { lifecycle } = await this.load(id, snapshot);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      lifecycle.status !== "queued" ||
      lifecycle.phase !== stageIntent.phase ||
      grant?.phase !== stageIntent.phase ||
      grant.identity.workflowPath !== STAGE_WORKFLOW ||
      grant.identity.head !== lifecycle.head ||
      (reason === "WEEKLY_PLAN_DEFERRED" && lifecycle.kind !== "plan") ||
      (reason === "WEEKLY_FEATURE_DEFERRED" && !lifecycle.featureOrigin) ||
      (proof &&
        lifecycle.kind !== "plan" &&
        !lifecycle.featureOrigin &&
        !lifecycle.functionalOrigin &&
        !lifecycle.observationOrigin &&
        snapshot.state.meteredCompletion?.stageGrantId !== grantId &&
        !(lifecycle.dependencyOrigin && lifecycle.phase === "review") &&
        !require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle))
    )
      c.fail("Unsent stage does not match its reservation");
    let next = resource.withdrawUnsentGrant(lifecycle, grantId, reason);
    const companion = snapshot.state.meteredCompletion;
    const paired = companion?.lifecycleId === id && companion.stageGrantId === grantId;
    if (paired) {
      if (companion.dispatch) c.fail("Unsent worker must not have a completion dispatch");
      next = resource.withdrawUnsentGrant(next, companion.grantId, reason);
    }
    if (next.codeCheckpoint?.continuation === grantId) next.codeCheckpoint.continuation = null;
    return this.#persist(snapshot, next, mutationId, "update", {
      stageIntent: null,
      unsent: true,
      unsentDispatch: Boolean(proof),
      intentDigest,
      ...(paired ? { meteredCompletion: null } : {}),
    });
  }

  async recoverUnarmedSuccessor({ expectedRef, plan, api, current }) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_SUCCESSOR_RECOVERY" };
    const { validRecovery, successorRecoveryId, transferUnarmedPair } = require("./successor-recovery.cjs");
    const target = plan?.recovery;
    if (!validRecovery(target) || typeof current !== "function" || !(await current())) return hold;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold;
    this.checkRef(snapshot, expectedRef);
    const id = snapshot.state.sources["issue:" + plan.successor];
    if (!id || !require("./ordinary-admission.cjs").isAdmitted(snapshot, plan.successor)) return hold;
    const { lifecycle } = await this.load(id, snapshot);
    const next = transferUnarmedPair({ snapshot, lifecycle, plan });
    if (!next) return hold;
    const mutationId = successorRecoveryId(id, target);
    if (snapshot.state.mutations[mutationId] || snapshot.state.mutations["stage-dispatch:" + c.hash(snapshot.state.stageIntent.grantId)])
      return hold;
    const archive = await this.readJson("state.json", target.claimRef);
    const claimId = "stage-claim:" + c.hash(snapshot.state.stageIntent.grantId);
    const claim = archive?.mutations?.[claimId];
    if (archive?.version !== 3 || archive.repository !== snapshot.state.repository || archive.stopped !== false ||
        archive.lifecycleIndex?.[id]?.digest !== target.claimDigest ||
        claim?.lifecycleId !== id || claim.operation !== "update" || c.json(claim) !== c.json(snapshot.state.mutations[claimId]) ||
        c.json(archive.stageIntent) !== c.json(snapshot.state.stageIntent) ||
        c.json(archive.meteredCompletion) !== c.json(snapshot.state.meteredCompletion)) return hold;

    const check = async () => {
      const { verifyHandoff } = require("./ordinary-handoff.cjs");
      return await current() && Boolean(await verifyHandoff({ plan, store: this, api, snapshot, head: target.head })) &&
        await current();
    };
    if (!(await check())) return hold;
    const saved = await this.#persist(snapshot, next, mutationId, "update", {
      stageIntent: null,
      meteredCompletion: null,
      unsent: true,
      intentDigest: c.hash({ id, target }),
      checkSuccessorRecovery: async () => {
        if (!(await check())) c.fail("Successor recovery evidence changed", hold.reason);
      },
    });
    return { ok: true, ref: saved.ref };
  }

  async recoverFailedTriage({ expectedRef, plan, api, current }) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_FAILED_TRIAGE_RECOVERY" };
    const { frozen, retryMutationId, validTriageRetry, matchesFailedTriage, transferFailedTriage } =
      require("./failed-triage-recovery.cjs");
    if (!validTriageRetry(plan?.retry) || typeof current !== "function" || !(await current())) return hold;
    const snapshot = await this.read();
    this.checkRef(snapshot, expectedRef);
    if (!matchesFailedTriage(snapshot) || !require("./ordinary-admission.cjs").isAdmitted(snapshot, 373)) return hold;
    const id = frozen.lifecycleId;
    const owner = snapshot.state.activeTickets[id];
    const { lifecycle } = await this.load(id, snapshot);
    const next = transferFailedTriage({ snapshot, lifecycle, plan });
    const mutationId = retryMutationId(id, plan.retry);
    if (!next || snapshot.state.mutations[mutationId]) return hold;
    const archive = await this.readJson("state.json", frozen.ref);
    if (archive?.version !== 3 || archive.repository !== snapshot.state.repository ||
        !matchesFailedTriage({ state: archive })) return hold;

    const transport = require("./stage-transport.cjs").createStageTransport();
    const terminal = await transport.readOutcome({ store: this, api, owner });
    const evidenceDigest = terminal.evidence?.evidenceDigest;
    if (!terminal.ok || terminal.outcome !== "failed" || !c.stringMatch(c.DIGEST, evidenceDigest) ||
        terminal.failure?.errorCode !== "INFRASTRUCTURE_UNAVAILABLE" ||
        terminal.failure.evidenceDigest !== evidenceDigest ||
        terminal.outcomeDigest !== c.hash({ phase: "triage", failure: evidenceDigest }) ||
        !require("./resource-policy.cjs").settleGrant({ lifecycle, grantId: frozen.stageGrantId,
          terminalEvidence: terminal.evidence }).replayed) return hold;

    const check = async () => {
      const { verifyHandoff } = require("./ordinary-handoff.cjs");
      return await current() && Boolean(await verifyHandoff({ plan, store: this, api, snapshot, head: plan.retry.head })) &&
        await current();
    };
    if (!(await check())) return hold;
    const saved = await this.#persist(snapshot, next, mutationId, "update", {
      activeTickets: {},
      meteredCompletion: null,
      completion: {
        outcome: "failed",
        runId: owner.runId,
        runAttempt: owner.runAttempt,
        grantId: owner.grantId,
        outcomeDigest: terminal.outcomeDigest,
        effectDigest: c.hash({ kind: "read-only", phase: "triage", head: lifecycle.head }),
        failure: terminal.failure,
      },
      intentDigest: c.hash({ archive: frozen.ref, id, retry: plan.retry }),
      checkSuccessorRecovery: async () => {
        if (!(await check())) c.fail("Failed triage recovery evidence changed", hold.reason);
      },
    });
    return { ok: true, ref: saved.ref };
  }

  async updateMeteredCompletion(proof) {
    this.assertWritable();
    const snapshot = await this.read();
    const command = require("./metered-completion.cjs").readTransition(proof, this, snapshot);
    const hold = (reason) => ({ ok: false, reason });
    if (snapshot.legacy || !command) return hold("HOLD_COMPLETION_CHANGED");
    const { action, entry, mark, run, terminalEvidence, checkArmCommit, completionArmWitness } = command;
    const { lifecycle } = await this.load(entry.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants?.[entry.grantId];
    const journalClosed = action === "retry" || action === "close";
    if (
      grant?.phase !== "completion" ||
      (journalClosed ? !["settled", "overrun"].includes(grant.status) : grant.status !== "reserved")
    )
      return hold("HOLD_COMPLETION_RESERVATION");
    const resource = require("./resource-policy.cjs");
    const owner = snapshot.state.activeTickets[entry.lifecycleId];
    let next = lifecycle;
    let updated = entry;
    let reason;
    if (action === "arm") {
      if (
        entry.dispatch !== null ||
        grant.run ||
        snapshot.state.stopped ||
        owner?.grantId !== entry.stageGrantId ||
        !require("./stage-dispatch-contract.cjs").validDispatch(mark)
      )
        return hold("HOLD_COMPLETION_STAGE_OWNER");
      updated = { ...entry, dispatch: mark };
    } else if (action === "disarm") {
      if (!entry.dispatch || grant.run || c.json(entry.dispatch) !== c.json(mark))
        return hold("HOLD_COMPLETION_CHANGED");
      updated = { ...entry, dispatch: null };
      reason = "HOLD_COMPLETION_STAGE_OWNER";
    } else if (action === "bind") {
      if (!entry.dispatch || grant.run || run?.runAttempt !== 1)
        return hold("HOLD_COMPLETION_CHANGED");
      next = resource.bindRunnerGrant(lifecycle, entry.grantId, run);
    } else if (action === "settle") {
      if (!entry.dispatch || !grant.run) return hold("HOLD_COMPLETION_CHANGED");
      const observed = resource.settleGrant({
        lifecycle,
        grantId: entry.grantId,
        terminalEvidence,
      });
      if (observed.lifecycle === lifecycle)
        return hold(observed.reason || "HOLD_COMPLETION_RECEIPT");
      next = observed.lifecycle;
      reason = observed.reason;
      if (!owner) updated = null;
      else reason ??= "HOLD_COMPLETION_STAGE_UNSETTLED";
    } else if (action === "retry") {
      if (
        lifecycle.observationTrial ||
        snapshot.state.stopped ||
        grant.status !== "settled" ||
        owner?.grantId !== entry.stageGrantId ||
        !grant.run
      )
        return hold("HOLD_COMPLETION_CHANGED");
      const { companionId } = require("./metered-completion-contract.cjs");
      const attempt = (entry.attempt ?? 1) + 1;
      if (!Number.isSafeInteger(attempt)) return hold("HOLD_COMPLETION_CHANGED");
      const grantId = companionId(entry.stageGrantId, attempt);
      const claimed = resource.reserveStage({
        lifecycle,
        phase: "completion",
        grantId,
        identity: {
          ...grant.identity,
          head: lifecycle.head,
          requestKey: grantId,
        },
      });
      if (!claimed.decision.ok) return claimed.decision;
      next = claimed.lifecycle;
      updated = { ...entry, grantId, dispatch: null, attempt };
    } else if (action === "unused" || action === "close") {
      const stoppedId = `stage-stop:${c.hash([entry.lifecycleId, entry.stageGrantId])}`;
      const releasedId = `stage-release:${c.hash(entry.stageGrantId)}`;
      const stopped =
        snapshot.state.stopped &&
        snapshot.state.mutations[stoppedId]?.lifecycleId === entry.lifecycleId;
      if (
        owner ||
        (action === "unused"
          ? !stopped || entry.dispatch || grant.run
          : !stopped && snapshot.state.mutations[releasedId]?.lifecycleId !== entry.lifecycleId)
      )
        return hold("HOLD_COMPLETION_STAGE_OWNER");
      if (action === "unused")
        next = resource.withdrawUnsentGrant(lifecycle, entry.grantId, "OWNER_STOP");
      updated = null;
    } else return hold("HOLD_COMPLETION_CHANGED");

    const mutationId = `completion-${action}:${c.hash(mark ? [entry.grantId, mark.nonce] : entry.grantId)}`;
    const result = await this.#persist(snapshot, next, mutationId, "update", {
      intentDigest: c.hash({ action, entry }),
      meteredCompletion: updated,
      ...(action === "arm" && checkArmCommit ? { checkCompletionArm: checkArmCommit } : {}),
      ...(action === "arm" && completionArmWitness ? { completionArmWitness } : {}),
    });
    return { ok: !reason, ref: result.ref, ...(reason ? { reason } : {}) };
  }
  #applyProviderWait(snapshot, lifecycle, mutationId, change) {
    const observed = require("./model-runtime.cjs").readProviderWait(change.providerOutcome);
    const owner = snapshot.state.activeTickets[lifecycle.id];
    const grant = lifecycle.runnerBudget?.grants[owner?.grantId];
    if (
      !observed ||
      !["code", "review"].includes(observed.phase) ||
      snapshot.state.stopped ||
      !owner?.dispatch ||
      mutationId !== "stage-release:" + c.hash(owner.grantId) ||
      change.completion?.outcome !== "failed" ||
      !require("./stage-outcome-evidence.cjs").validCompletion(change.completion, owner) ||
      lifecycle.status !== "held-evidence" ||
      lifecycle.reason !== "STAGE_FAILED" ||
      observed.lifecycleId !== lifecycle.id ||
      observed.grantId !== owner.grantId ||
      observed.phase !== lifecycle.phase ||
      observed.head !== lifecycle.head ||
      observed.criteriaHash !== lifecycle.criteriaHash ||
      observed.policyId !== lifecycle.policyId ||
      !Number.isFinite(this.now()) ||
      Date.parse(observed.observedAt) > this.now() ||
      grant?.status !== "settled" ||
      grant.phase !== lifecycle.phase ||
      !grant.run ||
      !["workflowPath", "workflowSha", "head", "runId", "runAttempt"].every(
        (key) => grant.run[key] === observed.identity[key]
      ) ||
      !grant.terminalModelJobIds.includes(observed.identity.jobId)
    )
      c.fail("Unverified subscription wait or terminal attempt", "HOLD_PROVIDER_WAIT_EVIDENCE");

    const { grantId, scope, source, observedAt, resetAt } = observed;
    const next = { ...lifecycle };
    delete next.codeCheckpoint;
    const saved =
      change.checkpointProof &&
      require("./checkpoint.cjs").readSavedCheckpoint(change.checkpointProof);
    const ref = saved?.ref;
    if (
      observed.phase === "code" &&
      ref &&
      ref.grantId === grantId &&
      ref.lifecycleId === lifecycle.id &&
      ref.base === observed.head &&
      ref.head === observed.head &&
      ref.acceptanceDigest === observed.criteriaHash &&
      ref.toolPolicyDigest === observed.toolPolicyDigest &&
      ref.controllerVersion === observed.controllerVersion &&
      saved.policyId === observed.policyId &&
      require("./checkpoint.cjs").withinAllocation(saved, grant) &&
      c.json(saved.identity) === c.json(observed.identity)
    )
      next.codeCheckpoint = { ref, continuation: null };
    return waitingForProvider(
      next,
      {
        grantId,
        scope,
        source,
        observedAt,
        resetAt,
        evidenceDigest: c.hash(observed),
      },
      snapshot.state
    );
  }
  #applyStageFailure(snapshot, lifecycle, mutationId, change) {
    const proof = require("./stage-completion.cjs").readStageFailure(change.failureProof, this);
    const owner = snapshot.state.activeTickets[lifecycle.id];
    const grant = lifecycle.runnerBudget?.grants[owner?.grantId];
    if (
      !proof ||
      !owner?.dispatch ||
      snapshot.state.stopped ||
      !c.exact(change, ["lifecycle", "activeTickets", "completion", "failureProof"]) ||
      proof.stateRef !== snapshot.ref ||
      proof.lifecycleId !== lifecycle.id ||
      proof.grantId !== owner.grantId ||
      mutationId !== "stage-release:" + c.hash(owner.grantId) ||
      !require("./stage-outcome-evidence.cjs").validCompletion(change.completion, owner) ||
      change.completion.outcome !== "failed" ||
      change.completion.disposition !== undefined ||
      c.json(change.completion.failure) !== c.json(proof.failure) ||
      change.completion.effectDigest !== proof.effectDigest ||
      change.completion.outcomeDigest !== proof.outcomeDigest ||
      lifecycle.status !== "held-evidence" ||
      lifecycle.reason !== "STAGE_FAILED" ||
      grant?.status !== "settled" ||
      grant.phase !== lifecycle.phase ||
      grant.identity.head !== lifecycle.head ||
      !Number.isFinite(this.now())
    )
      c.fail("Stage retry requires protected failure evidence");

    return require("./lifecycle-recovery.cjs").planRecovery({
      lifecycle,
      grantId: owner.grantId,
      failure: proof.failure,
      workflowBlob: owner.dispatch.workflowBlob,
      sourceCurrent: proof.sourceCurrent,
      now: this.now(),
    });
  }
  async queueStoppedReviewRetry(proof, targetSource) {
    const evidence = require("./stopped-review-retry-evidence.cjs").stoppedReviewRetryEvidence(proof, this);
    return this.#queueReviewRetry(evidence, targetSource, false);
  }
  async queueHeldReviewRetry(proof, targetSource) {
    const evidence = require("./stopped-review-retry-evidence.cjs").heldReviewRetryEvidence(proof, this);
    return this.#queueReviewRetry(evidence, targetSource, true);
  }
  async queueVerdictRetry(proof, confirmation) {
    const retry = require("./verdict-retry.cjs").verifiedVerdictRetry(this, proof, confirmation);
    if (!retry) return { ok: false, reason: "HOLD_VERDICT_RETRY" };
    return this.#queueReviewRetry(retry.evidence, undefined, true, retry.checkRetrySource);
  }
  async queuePublishedRework(targetSource, confirmation) {
    this.assertWritable();
    const hold = () => ({ ok: false, reason: "HOLD_PUBLISHED_REWORK" });
    if (!c.exact(targetSource, ["newBase", "newHead"]) || !c.stringMatch(c.SHA, targetSource.newBase) ||
        !c.stringMatch(c.SHA, targetSource.newHead) || confirmation !==
          "rework:433:435:" + targetSource.newBase + ":" + targetSource.newHead) return hold();
    // Do not accept a caller-supplied receipt. Authenticate the settled
    // negative verdict under the stop and fence the exact read generation.
    const target = Object.freeze({ ...targetSource });
    const plan = require("./published-rework.cjs");
    const evidence = await plan.readRework(this, await this.read());
    if (!evidence) return hold();
    return this.#queueReviewRetry(evidence, target, false, undefined, true);
  }
  async #queueReviewRetry(evidence, targetSource, heldResult, checkRetrySource, rework = false) {
    this.assertWritable();
    const hold = () => ({ ok: false, reason: "HOLD_STOPPED_REVIEW_RETRY" });
    if (!evidence || (heldResult && targetSource === undefined && !checkRetrySource) || (targetSource !== undefined &&
      (!c.exact(targetSource, ["newBase", "newHead"]) ||
        !c.stringMatch(c.SHA, targetSource.newBase) || !c.stringMatch(c.SHA, targetSource.newHead) ||
        targetSource.newBase === evidence.base || targetSource.newHead === evidence.head)
    )) return hold();
    const retry = require("./stopped-review-retry.cjs");
    const snapshot = await this.read();
    const { state } = snapshot;
    if (snapshot.legacy || !state.stopped || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length) return hold();

    const { lifecycle } = await this.load(evidence.lifecycleId, snapshot);
    const newBase = targetSource?.newBase ?? evidence.base;
    const newHead = targetSource?.newHead ?? evidence.head;
    const mutationId = (rework ? retry.reworkMutationId : heldResult ? retry.heldRetryMutationId : retry.retryMutationId)(
      { ...lifecycle, head: newHead }, newBase, evidence.grantId
    );
    const intentDigest = c.hash(targetSource ? { evidence, targetSource } : evidence);
    const replay = await this.replay(snapshot, lifecycle.id, mutationId, "update", intentDigest);
    if (replay) return { ok: true, mutationId, ...replay };
    const grant = lifecycle.runnerBudget?.grants?.[evidence.grantId];
    const plan = rework ? require("./published-rework.cjs") : null;
    const route = rework ? state.nativeCI[plan.priorKey] :
      require("./normal-review-context.cjs").normalReviewRoute(state, lifecycle);
    if (
      snapshot.ref !== evidence.ref ||
      !(rework ? c.hash(lifecycle) === plan.ticketDigest && evidence.publicationKey === plan.priorKey :
        heldResult ? retry.isHeldReview(lifecycle) : retry.isStoppedReview(lifecycle)) ||
      lifecycle.head !== evidence.head ||
      lifecycle.criteriaHash !== evidence.criteriaHash ||
      lifecycle.policyId !== evidence.policyId ||
      lifecycle.normalReviewGrantId !== evidence.grantId ||
      grant?.status !== "settled" ||
      grant.terminalDigest !== evidence.terminalDigest ||
      c.json(grant.run) !== c.json(evidence.run) ||
      route?.target.workflowSha !== evidence.base ||
      route.attempts[1]?.pullRequest !== evidence.pullRequest
    ) return hold();
    if (evidence.observerReceipts &&
        (!heldResult || !checkRetrySource || rework || targetSource !== undefined || !route.correction))
      return hold();
    if (!targetSource) {
      const metered = evidence.observerReceipts
        ? require("./correction-observer-charge.cjs").withCharge(lifecycle, evidence) : lifecycle;
      if (!metered) return hold();
      const next = { ...metered, status: "queued", reason: retry.queuedReason };
      const saved = await this.#persist(snapshot, next, mutationId, "update", { intentDigest, checkRetrySource });
      return { ok: true, mutationId, ...saved };
    }

    const ci = require("./native-ci-index.cjs");
    const nativeCI = require("./ci-admission.cjs");
    const sources = require("./stopped-review-retry-source.cjs");
    const source = () => rework
      ? sources.readPublishedReworkSource({ api: this.api, newBase, newHead })
      : sources.readStoppedReviewRetrySource({
      api: this.api, issue: lifecycle.issue, pullRequest: evidence.pullRequest,
      oldBase: evidence.base, oldHead: evidence.head, newBase, newHead,
      ...(heldResult && evidence.continuation ? { previousContinuation: evidence.continuation } : {}),
    });
    const checked = await source();
    if (!checked.ok || checked.source.repositoryId !== route.target.repositoryId)
      return hold();
    const resource = require("./resource-policy.cjs");
    const initialGate = require("./initial-review-check.cjs");
    const combined = ci.isQualificationCI(route.target.workflowBlob);
    const qualified = () => require("./verdict-upgrade.cjs").installedReviewRelease({
      store: this, snapshot, lifecycle, base: newBase, rework,
    });
    if (rework) {
      // Both earlier check reservations stay tied to the superseded heads.
      // Neither can be used to approve the corrected patch.
      const prior = state.nativeCI[route.reviewRetry?.priorKey];
      const gates = [route, prior].map(r => lifecycle.runnerBudget.grants[r?.initialReview?.grantId]);
      if (!combined || !plan.reviewedPublication(lifecycle, state, evidence.grantId) ||
          gates[0] === gates[1] ||
          gates.some(g => g?.phase !== "review-check" || g.status !== "reserved" || g.run !== null) ||
          Object.values(lifecycle.runnerBudget.grants).some(g => !gates.includes(g) && g.status !== "settled") ||
          !await qualified()) return hold();
    } else if (combined) {
      const remaining = resource.availableClaudeUsage(lifecycle.runnerBudget, "review");
      const originalGate = lifecycle.runnerBudget.grants[route.initialReview?.grantId];
      if (!heldResult || evidence.continuation || !c.stringMatch(c.DIGEST, evidence.failureUsageDigest) ||
          !require("./factory-pr-identity.cjs").measuredVerdictOrigin(lifecycle, route, state, evidence.grantId) ||
          originalGate?.phase !== "review-check" || originalGate.status !== "reserved" ||
          originalGate.run !== null || !Number.isSafeInteger(remaining) || remaining < 1 ||
          Object.values(lifecycle.runnerBudget.grants).some(g => g !== originalGate && g.status !== "settled") ||
          !await qualified())
        return hold();
    }
    const { OWNER_ID } = require("./wake-contract.cjs");
    const target = {
      ...route.target,
      ...(combined ? { workflowBlob: rework ? ci.REWORK_CI_WORKFLOW_BLOB : ci.VERDICT_CI_WORKFLOW_BLOB } : {}),
      head: newHead,
      pullRequest: evidence.pullRequest,
      actorId: String(OWNER_ID),
      workflowSha: newBase,
    };
    const key = ci.routeKey(target);
    if (
      state.nativeCI[key] ||
      !nativeCI.hasCIJobBounds(lifecycle, target.workflowBlob) ||
      (await nativeCI.workflowAt(this.api, newBase)) !== target.workflowBlob ||
      (await nativeCI.workflowAt(this.api, newHead)) !== target.workflowBlob
    ) return hold();
    const next = { ...lifecycle, head: newHead, phase: "ci", status: "waiting-ci", reason: null };
    const id = ci.runnerGrantId(key, 1);
    const reservedCI = resource.reserveStage({
      lifecycle: next, phase: "ci", grantId: id, identity: nativeCI.runnerIdentity(target, id),
    });
    if (!reservedCI.decision.ok) return reservedCI.decision;
    const initial = await initialGate.reserve({
      api: this.api, lifecycle: reservedCI.lifecycle, target, key,
    });
    if (!initial.decision.ok) return initial.decision;
    const expectedGate = rework ? initialGate.REWORK_REVIEW_WORKFLOW_BLOB : initialGate.VERDICT_REVIEW_WORKFLOW_BLOB;
    if (combined && (initial.initialReview.workflowBlob !== expectedGate ||
        resource.available(initial.lifecycle, "review") <
          resource.stageRunnerMs(lifecycle, "review") + resource.stageRunnerMs(lifecycle, "completion")))
      return hold();
    const reviewRetry = {
      priorKey: ci.routeKey(route.target), grantId: evidence.grantId, patchDigest: checked.source.patchDigest,
    };
    const successor = {
      lifecycleId: lifecycle.id, target, attempts: {}, publication: route.publication,
      initialReview: initial.initialReview, reviewRetry,
    };
    const thisStore = this;
    const saved = await this.#persist(snapshot, initial.lifecycle, mutationId, "update", {
      intentDigest, nativeCI: { ...state.nativeCI, [key]: successor }, reviewRetry,
      async checkRetrySource() {
        if ((combined && !await qualified()) ||
            (rework && c.json(await plan.readRework(thisStore, snapshot)) !== c.json(evidence)) ||
            c.json(await source()) !== c.json(checked))
          c.fail("Stopped review source changed", "HOLD_STOPPED_REVIEW_RETRY");
      },
    });
    return { ok: true, mutationId, ...saved };
  }
  async reserveOrdinaryCorrection(permit) {
    this.assertWritable();
    const recovery = require("./ordinary-recovery.cjs");
    const request = recovery.takeReservation(permit, this);
    const hold = { ok: false, reason: "HOLD_ORDINARY_RECOVERY" };
    if (!request) return hold;
    const { api, plan, main, head, expectedRef, lifecycleId, check, authorize, step } = request;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold;
    this.checkRef(snapshot, expectedRef);
    const { lifecycle: before } = await this.load(lifecycleId, snapshot);
    if (step) {
      const match = step === "send" ? recovery.pending(snapshot.state, before, main) :
        recovery.candidate(snapshot.state, before);
      const id = recovery.nextAttempt(snapshot.state, plan, step);
      if (match !== plan || !id) return hold;
      // Only append an operation receipt. This is not a new coding attempt,
      // check reservation or worker slot, and consumes no ticket credit.
      const saved = await this.#persist(snapshot, before, id, "update", {
        intentDigest: c.hash({ plan, step, main, expectedRef, head: before.head }),
        checkOrdinaryCorrection: check, authorizeWrite: authorize,
      });
      return { ok: true, ref: saved.ref };
    }
    const pair = await recovery.reservePair(api, snapshot.state, before, plan, main, head);
    if (!pair) return hold;
    const { record, lifecycle } = pair;
    const key = require("./native-ci-index.cjs").routeKey(record.target);
    const saved = await this.#persist(snapshot, lifecycle, recovery.mutationId(plan), "update", {
      intentDigest: c.hash(record), previousLifecycle: before, ordinaryCorrection: record.correction,
      nativeCI: { ...snapshot.state.nativeCI, [key]: record }, checkOrdinaryCorrection: check,
      authorizeWrite: authorize,
    });
    return { ok: true, ref: saved.ref };
  }
  async settleMissedNativeAdmission(receipt) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const proof = require("./ci-admission.cjs").readMissedNativeAdmission(receipt, this);
    if (!proof) return hold("HOLD_CI_ATTEMPT");
    const { stateRef, lifecycleId, key, grantId, binding, terminalEvidence, gateDigest } = proof;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    this.checkRef(snapshot, stateRef);

    const index = require("./native-ci-index.cjs");
    const resource = require("./resource-policy.cjs");
    const { run } = terminalEvidence;
    const { runId, runAttempt } = run;
    const route = snapshot.state.nativeCI?.[key];
    const { lifecycle } = await this.load(lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      route?.lifecycleId !== lifecycleId ||
      route.attempts[runAttempt] ||
      grantId !== index.runnerGrantId(key, runAttempt) ||
      binding.runId !== runId ||
      grant?.phase !== "ci" ||
      grant.status !== "reserved" ||
      grant.run !== null ||
      lifecycle.head !== route.target.head ||
      (runAttempt > 1 &&
        (route.attempts[runAttempt - 1]?.runId !== runId ||
          lifecycle.runnerBudget.grants[index.runnerGrantId(key, runAttempt - 1)]?.status !==
            "settled"))
    )
      return hold("HOLD_CI_ATTEMPT");

    const bound = resource.bindRunnerGrant(lifecycle, grantId, run);
    const settlement = resource.settleGrant({ lifecycle: bound, grantId, terminalEvidence });
    if (settlement.lifecycle === bound) return hold(settlement.reason || "HOLD_CI_SETTLEMENT");

    // The protected historical-only path never stores a runnable intermediate
    // binding. A late admission cannot produce a successful CI check.
    const nativeAdmission = {
      kind: "missed-admission",
      key,
      grantId,
      runId,
      runAttempt,
      gateDigest,
    };
    await this.#persist(snapshot, settlement.lifecycle, "late-ci:" + grantId, "update", {
      nativeCI: {
        ...snapshot.state.nativeCI,
        [key]: { ...route, attempts: { ...route.attempts, [runAttempt]: binding } },
      },
      nativeAdmission,
      previousLifecycle: lifecycle,
      intentDigest: c.hash({ nativeAdmission, evidenceDigest: terminalEvidence.evidenceDigest }),
    });
    return settlement.settled
      ? { ok: true, reason: "CI_MISSED_ADMISSION_RECORDED" }
      : hold(settlement.reason || "HOLD_CI_SETTLEMENT");
  }
  async settleDependencyReview(proof) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const accepted = require("./stage-transport.cjs").readDependencyReviewProof(proof, this);
    if (!accepted) return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
    const { api, ref, owner, result, evidence, witness, incomplete, late } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const slot = snapshot.state.activeTickets[owner.lifecycleId];
    if (snapshot.ref !== ref || (late ? slot : c.json(slot) !== c.json(owner)))
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await this.load(owner.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[owner.grantId];
    const expectedState = late
      ? lifecycle.status === "held-evidence" && lifecycle.pendingDependencyReview === owner.grantId
      : lifecycle.status === "running";
    if (
      !lifecycle.dependencyOrigin ||
      lifecycle.phase !== "review" ||
      !expectedState ||
      grant?.phase !== "review" ||
      grant.run?.runId !== owner.runId ||
      grant.run.runAttempt !== owner.runAttempt
    )
      return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
    const resource = require("./resource-policy.cjs");
    const terminal = resource.settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: evidence,
    });
    if (!terminal.settled) return hold(terminal.reason || "HOLD_STAGE_TERMINAL");
    if (late && !terminal.replayed) return hold("HOLD_STAGE_TERMINAL");
    const wait = result?.providerWait;
    if (
      wait &&
      (!witness?.dependencyQuota ||
        !Number.isFinite(this.now()) ||
        Date.parse(wait.observedAt) > this.now() ||
        !terminal.lifecycle.runnerBudget.grants[owner.grantId].terminalModelJobIds.includes(
          result.jobId
        ) ||
        !require("./dependency-stage.cjs").dependencyReviewCIBinding(snapshot, lifecycle, {
          runId: result.ciRunId,
          runAttempt: result.ciRunAttempt,
        }))
    )
      return hold("HOLD_PROVIDER_WAIT_EVIDENCE");
    const metered = result
      ? resource.recordTokenReceipts({
          lifecycle: terminal.lifecycle,
          grantId: owner.grantId,
          receipts: result.receipts,
        })
      : terminal.lifecycle;
    const mutationId =
      (late ? "dependency-review-receipt:" : "stage-release:") + c.hash(owner.grantId);
    const save = async (reason, checkDependencyReview) => {
      const { receipts, ...summary } = result ?? {};
      const dependencyReview = incomplete
        ? { ...incomplete, owner, evidenceDigest: evidence.evidenceDigest, reason }
        : { ...summary, resultDigest: c.hash(result), reason };
      const next = {
        ...metered,
        phase: reason ? "review" : "merge",
        status: reason ? "held-evidence" : "queued",
        reason,
        nextEligibleAt: null,
      };
      delete next.pendingDependencyReview;
      if (incomplete?.recoverable) next.pendingDependencyReview = owner.grantId;
      const completed = wait
        ? waitingForProvider(
            next,
            { ...wait, grantId: owner.grantId, evidenceDigest: c.hash(result) },
            snapshot.state
          )
        : next;
      const saved = await this.#persist(snapshot, completed, mutationId, "update", {
        providerWait: completed.status === "waiting-provider",
        clearDependencyQuota: late,
        intentDigest: c.hash({ id: lifecycle.id, mutationId, dependencyReview }),
        ...(!late
          ? {
              activeTickets: {},
              completion: {
                outcome: witness?.outcome ?? "failed",
                outcomeDigest: witness?.outcomeDigest ?? c.hash(incomplete),
                effectDigest: c.hash(dependencyReview),
                grantId: owner.grantId,
                runId: owner.runId,
                runAttempt: owner.runAttempt,
              },
            }
          : {}),
        dependencyReview,
        checkDependencyReview,
      });
      return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref, reason };
    };
    const stale = "HOLD_DEPENDENCY_REVIEW_EVIDENCE";
    try {
      if (incomplete)
        return await save(
          incomplete.recoverable
            ? "DEPENDENCY_REVIEW_RECEIPT_PENDING"
            : "DEPENDENCY_REVIEW_RESULT_UNAVAILABLE"
        );
      if (wait)
        return await save(wait.resetAt ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN");
      if (result.outcome === "rework") return await save("DEPENDENCY_REVIEW_CHANGES_REQUESTED");
      const current = await require("./dependency-stage.cjs").dependencyReviewEvidence({
        api,
        store: this,
        lifecycle,
      });
      // A stop or a new ledger revision must be read before any fallback write.
      if ((await this.read()).ref !== snapshot.ref) return hold("HOLD_STAGE_CHANGED");
      const check =
        current.runId === result.ciRunId &&
        current.runAttempt === result.ciRunAttempt &&
        require("./ci-admission.cjs").dependencyReviewCheck(current, this, snapshot, lifecycle.id);
      if (check) {
        try {
          return await save(null, check);
        } catch (error) {
          if (error?.code !== stale) throw error;
        }
      }
      return await save(stale);
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
      throw error;
    }
  }
  async updateSupervisionFunding(proof) {
    this.assertWritable();
    const snapshot = await this.read();
    const funding = require("./supervision-funding.cjs");
    const hold = (reason) => ({ ok: false, reason });
    const action = funding.readFundingProof(proof, this, snapshot);
    if (!action || snapshot.legacy) return hold("HOLD_SUPERVISION_FUNDING");
    const { tick, grantId, stamp, profile, run, evidence, nonce, armedAt, reason } = action;
    const { week, meterPath, windowPath } = funding.ledgerPaths(tick);
    const current = await funding.loadWindow(this, snapshot, tick);
    const total = await funding.loadMeter(this, snapshot, tick);
    let amendment;
    const meter = total ?? {
      week,
      policyId: stamp?.authority.policyId,
      approvedMs: profile?.totalRunnerMs,
      committedMs: 0,
      consumedMs: 0,
      overrun: false,
    };
    const r = require("./resource-policy.cjs");
    let lifecycle;
    let dispatchArmedAt = current?.dispatchArmedAt;
    if (action.action === "reserve") {
      if (
        current ||
        grantId !== funding.grantFor(tick) ||
        require("./wake-contract.cjs").pickupWindowStart(this.now()) !== tick
      )
        return hold("HOLD_SUPERVISION_DUPLICATE");
      if (meter.overrun) return hold("HOLD_RUNNER_OVERRUN");
      if (meter.policyId !== stamp.authority.policyId || meter.approvedMs !== profile.totalRunnerMs) {
        amendment = await funding.weeklyAmendment(this, snapshot, tick, meter, profile, stamp);
        if (!amendment) return hold("HOLD_POLICY_NOT_SELECTED");
        meter.policyId = stamp.authority.policyId;
        meter.approvedMs = profile.totalRunnerMs;
      }
      const basis = funding.initialize(week, stamp.workflowSha, profile);
      const reservationMs = r.stageRunnerMs(basis, "triage");
      if (reservationMs > meter.approvedMs - meter.committedMs - meter.consumedMs)
        return { ...hold("RUN_RESOURCES_EXHAUSTED"), allowance: funding.allowanceAt(tick, meter, reservationMs) };
      const reserved = r.reserveStage({
        lifecycle: basis,
        phase: "triage",
        grantId,
        identity: {
          workflowPath: funding.path,
          workflowSha: stamp.workflowSha,
          head: basis.head,
          requestKey: grantId,
        },
      });
      if (!reserved.decision.ok) return reserved.decision;
      lifecycle = reserved.lifecycle;
      dispatchArmedAt = null;
      meter.committedMs += reservationMs;
    } else if (!current || !total || total.policyId !== current.lifecycle.policyId) {
      return hold("HOLD_SUPERVISION_FUNDING");
    } else if (action.action === "arm") {
      if (
        current.grant.status !== "reserved" ||
        current.grant.run ||
        dispatchArmedAt !== null ||
        current.stamp.nonce !== nonce ||
        !c.isCanonicalDate(armedAt) ||
        Date.parse(armedAt) < Date.parse(current.stamp.requestedAt) ||
        require("./wake-contract.cjs").pickupWindowStart(Date.parse(armedAt)) !== tick
      )
        return hold("HOLD_SUPERVISION_FUNDING");
      lifecycle = current.lifecycle;
      dispatchArmedAt = armedAt;
    } else if (action.action === "unsent") {
      if (
        current.grant.status !== "reserved" ||
        current.grant.run ||
        dispatchArmedAt === undefined ||
        dispatchArmedAt !== armedAt ||
        current.stamp.nonce !== nonce ||
        meter.committedMs < current.grant.runnerMs
      )
        return hold("HOLD_SUPERVISION_FUNDING");
      lifecycle = r.withdrawUnsentGrant(current.lifecycle, grantId, reason);
      meter.committedMs -= current.grant.runnerMs;
    } else if (action.action === "bind") {
      const { grant } = current;
      if (
        !grant ||
        grant.status !== "reserved" ||
        grant.run ||
        dispatchArmedAt === null ||
        run?.runAttempt !== 1
      )
        return hold("HOLD_SUPERVISION_FUNDING");
      lifecycle = r.bindRunnerGrant(current.lifecycle, grantId, run);
    } else if (action.action === "settle") {
      const { grant } = current;
      if (!grant?.run) return hold("HOLD_SUPERVISION_TERMINAL");
      const settled = r.settleGrant({
        lifecycle: current.lifecycle,
        grantId,
        terminalEvidence: evidence,
      });
      if (settled.replayed) return settled.settled ? { ok: true, grantId } : hold(settled.reason);
      if (settled.lifecycle === current.lifecycle || meter.committedMs < grant.runnerMs)
        return hold("HOLD_SUPERVISION_TERMINAL");
      lifecycle = settled.lifecycle;
      const measured = lifecycle.runnerBudget.grants[grantId];
      if (measured.status === "overrun") meter.overrun = true;
      else {
        meter.committedMs -= grant.runnerMs;
        meter.consumedMs += measured.actualRunnerMs;
      }
    } else return hold("HOLD_SUPERVISION_FUNDING");
    const pending = ["bind", "arm"].includes(action.action)
      ? {}
      : await funding.changePending(this, snapshot, tick, action.action === "reserve");
    const ref = await this.save(
      snapshot.state,
      {
        ...pending,
        ...amendment,
        [meterPath]: c.json(meter),
        [windowPath]: c.json({
          grantId,
          stamp: stamp ?? current.stamp,
          lifecycle,
          ...(dispatchArmedAt !== undefined ? { dispatchArmedAt } : {}),
        }),
      },
      snapshot.ref,
      {
        beforeRef: ["reserve", "arm"].includes(action.action)
          ? () => {
              if (require("./wake-contract.cjs").pickupWindowStart(this.now()) !== tick)
                c.fail("Shared supervision window closed", "HOLD_SUPERVISION_WINDOW");
            }
          : undefined,
      }
    );
    return lifecycle.runnerBudget.grants[grantId].status === "overrun"
      ? hold("HOLD_RUNNER_OVERRUN")
      : { ok: true, ref, grantId };
  }

  async recordPilotCodeRebase(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_PILOT_CODE_REBASE" };
    const { readPilotCodeRebase, rebasedCodeLifecycle } = require("./pilot-code-rebase.cjs");
    const accepted = readPilotCodeRebase(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycle, mutationId, intentDigest, check, scoped } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || !snapshot.state.stopped) return hold;
    this.checkRef(snapshot, expectedRef);
    const { lifecycle: before } = await this.load(lifecycle.id, snapshot);
    if (Object.hasOwn(snapshot.state.mutations, mutationId) || before.head === lifecycle.head ||
      c.json(lifecycle) !== c.json(rebasedCodeLifecycle(before, lifecycle.head, scoped))) return hold;
    const saved = await this.#persist(snapshot, lifecycle, mutationId, "update", {
      intentDigest,
      checkPilotCodeRebase: check,
    });
    return { ok: true, ref: saved.ref };
  }

  async recordQualificationRecovery(proof) {
    this.assertWritable();
    const recovery = require("./qualification-recovery.cjs");
    const profiles = require("./qualification-exercise.cjs");
    const hold = { ok: false, reason: "HOLD_QUALIFICATION_RECOVERY" };
    const accepted = recovery.consume(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycle, intentDigest, check } = accepted;
    const q = accepted.correcting ? profiles.bounds : profiles;
    const snapshot = await this.read();
    this.checkRef(snapshot, expectedRef);
    const before = accepted.correcting ? await require("./bounds-recovery.cjs").readHold(this, snapshot)
      : await recovery.readHold(this, snapshot, accepted.submission, accepted.formatted);
    const expected = before && q.requeue(before, lifecycle.head);
    if (!expected || c.json(expected) !== c.json(lifecycle)) return hold;
    require("./resource-policy.cjs").assertBudgetTransition(before, expected);
    const saved = await this.#persist(snapshot, expected, accepted.mutationId, "update", {
      intentDigest, checkPilotCodeRebase: check,
    });
    return { ok: true, ref: saved.ref };
  }

  async recordManualPilotRebase(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_MANUAL_V3_PILOT" };
    const { REBASE_ID, readManualPilotRebase, rebaseAvailable } = require("./manual-v3-pilot.cjs");
    const accepted = readManualPilotRebase(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycle, intentDigest, check } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy) return hold;
    this.checkRef(snapshot, expectedRef);
    const { lifecycle: before } = await this.load(lifecycle.id, snapshot);
    const expected = accepted.renewed
      ? require("./manual-pilot-renewal.cjs").boundedLifecycle(before, lifecycle.head)
      : { ...before, head: lifecycle.head };
    if (!expected || !rebaseAvailable(snapshot, before) || before.head === lifecycle.head ||
        c.json(lifecycle) !== c.json(expected)) return hold;
    const saved = await this.#persist(snapshot, lifecycle, REBASE_ID, "update", {
      intentDigest,
      checkPilotCodeRebase: check,
    });
    return { ok: true, ref: saved.ref };
  }

  async persistReviewCheckReservation(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_NATIVE_REVIEW_REFRESH" };
    const accepted = require("./review-check-refresh.cjs").readReservationProof(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycle, grantId, reservation, check } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold;
    this.checkRef(snapshot, expectedRef);
    const { lifecycle: before } = await this.load(lifecycle.id, snapshot);
    if (Object.hasOwn(snapshot.state.mutations, grantId)) return hold;
    require("./resource-policy.cjs").assertBudgetTransition(before, lifecycle);
    const saved = await this.#persist(snapshot, lifecycle, grantId, "update", {
      intentDigest: c.hash(reservation),
      reviewCheckReservation: reservation,
      checkReviewCheckReservation: check,
    });
    return { ok: true, ref: saved.ref };
  }
  async bindReviewCheckReservation(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_NATIVE_REVIEW_REFRESH" };
    const accepted = require("./review-check-refresh.cjs").readReservationProof(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycle, grantId, reservation, check } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold;
    this.checkRef(snapshot, expectedRef);
    const pointer = snapshot.state.mutations[grantId];
    if (pointer?.lifecycleId !== lifecycle.id || pointer.operation !== "update") return hold;
    const archived = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
    const { lifecycle: before } = await this.load(lifecycle.id, snapshot);
    const grant = before.runnerBudget?.grants?.[grantId];
    if (
      grant?.phase !== "review-check" ||
      grant.run !== null ||
      grant.status !== "reserved" ||
      c.json(archived.reviewCheckReservation) !== c.json(reservation)
    )
      return hold;
    require("./resource-policy.cjs").assertBudgetTransition(before, lifecycle);
    const saved = await this.#persist(snapshot, lifecycle, "bind:" + c.hash(grantId), "update", {
      intentDigest: c.hash(reservation),
      checkReviewCheckReservation: check,
    });
    return { ok: true, ref: saved.ref };
  }
  async settleMeteredReviewCheck(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_NATIVE_REVIEW_REFRESH" };
    const accepted = require("./review-check-refresh.cjs").readSettlementProof(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycleId, grantId, evidence } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy) return hold;
    this.checkRef(snapshot, expectedRef);
    const { lifecycle } = await this.load(lifecycleId, snapshot);
    const result = require("./resource-policy.cjs").settleGrant({
      lifecycle,
      grantId,
      terminalEvidence: evidence,
    });
    if (!result.replayed && result.lifecycle !== lifecycle)
      await this.#persist(snapshot, result.lifecycle, "settle:" + c.hash(grantId), "update", {
        intentDigest: c.hash(evidence),
      });
    return result.settled
      ? { ok: true, reason: "REVIEW_REFRESH_SETTLED" }
      : { ok: false, reason: result.reason || hold.reason };
  }
  async settleInitialReviewCheck(proof) {
    this.assertWritable();
    const hold = { ok: false, reason: "HOLD_NATIVE_INITIAL_REVIEW" };
    const initial = require("./initial-review-check.cjs");
    const accepted = initial.readSettlementProof(proof, this);
    if (!accepted) return hold;
    const { expectedRef, lifecycleId, key, grantId, evidence } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy) return hold;
    this.checkRef(snapshot, expectedRef);
    const route = snapshot.state.nativeCI?.[key];
    if (route?.lifecycleId !== lifecycleId || route.initialReview?.grantId !== grantId) return hold;
    const { lifecycle } = await this.load(lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      grant?.phase !== "review-check" ||
      grant.status !== "reserved" ||
      grant.run !== null ||
      evidence.run.runAttempt !== 1 ||
      c.json(grant.identity) !== c.json(initial.identityFor(route.target, key))
    )
      return hold;
    const resource = require("./resource-policy.cjs");
    const bound = resource.bindRunnerGrant(lifecycle, grantId, evidence.run);
    const result = resource.settleGrant({ lifecycle: bound, grantId, terminalEvidence: evidence });
    if (result.lifecycle === bound) return { ok: false, reason: result.reason || hold.reason };
    await this.#persist(snapshot, result.lifecycle, "settle:" + c.hash(grantId), "update", {
      intentDigest: c.hash(evidence),
      previousLifecycle: lifecycle,
      authorizeWrite: accepted.authorizeWrite,
    });
    return result.settled
      ? { ok: true, reason: "INITIAL_REVIEW_SETTLED" }
      : { ok: false, reason: result.reason || hold.reason };
  }
  async #recordOrdinaryCodeOverrun(snapshot, before, measured, grantId, result, stoppedBinding) {
    const resource = require("./resource-policy.cjs");
    let metered = measured;
    const now = this.now();
    if (
      result &&
      Number.isFinite(now) &&
      (result.runnerTimeout === true || codeWithheldReason(result.publicationHold) ||
        Date.parse(result.providerWait?.observedAt) <= now)
    ) {
      try {
        metered = resource.recordTokenReceipts({ lifecycle: measured, grantId, receipts: result.receipts });
      } catch {
        // The measured overrun still blocks the lane if partial usage cannot be totaled.
      }
    }
    const interruption = stoppedBinding?.interruption;
    const next = stoppedBinding ? { ...metered, status: "running", reason: null } : metered;
    if (c.json(before) !== c.json(next))
      await this.#persist(snapshot, next, "stage-code-overrun:" + c.hash(grantId), "update", {
        intentDigest: c.hash({ terminal: measured.runnerBudget.grants[grantId].terminalDigest, result, interruption }),
        ...(stoppedBinding
          ? {
              stageIntent: null,
              activeTickets: { [before.id]: stoppedBinding.owner },
              interruption,
              stoppedOverrunBinding: true,
            }
          : {}),
      });
    return { ok: false, reason: "HOLD_RUNNER_OVERRUN" };
  }
  async settleOrdinaryCodeWait(proof) {
    const accepted = require("./stage-transport.cjs").readCodeProof(proof, this);
    if (!accepted?.result.providerWait) return { ok: false, reason: "HOLD_ORDINARY_CODE_RESULT" };
    return this.#settleOrdinaryCodeTerminal(accepted);
  }
  async settleOrdinaryCodeTimeout(proof) {
    const accepted = require("./stage-transport.cjs").readCodeTimeoutProof(proof, this);
    if (!accepted || (accepted.result?.runnerTimeout !== true && accepted.unobservedFailure !== true))
      return { ok: false, reason: "HOLD_ORDINARY_CODE_RESULT" };
    return this.#settleOrdinaryCodeTerminal(accepted);
  }
  async settleOrdinaryCodeWithheld(proof) {
    const accepted = require("./stage-transport.cjs").readCodeWithheldProof(proof, this);
    if (!codeWithheldReason(accepted?.result?.publicationHold))
      return { ok: false, reason: "HOLD_ORDINARY_CODE_RESULT" };
    return this.#settleOrdinaryCodeTerminal(accepted);
  }
  async #settleOrdinaryCodeTerminal({ ref, owner, result, evidence }) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (
      snapshot.ref !== ref ||
      c.json(snapshot.state.activeTickets[owner.lifecycleId]) !== c.json(owner)
    )
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await this.load(owner.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[owner.grantId];
    if (
      !ordinaryCodeWithoutPublication(snapshot.state, lifecycle, owner.grantId) ||
      lifecycle.status !== "running" ||
      grant?.phase !== "code" ||
      grant.run?.runId !== owner.runId ||
      grant.run.runAttempt !== owner.runAttempt ||
      grant.identity.head !== lifecycle.head
    )
      return hold("HOLD_ORDINARY_CODE_RESULT");
    const resource = require("./resource-policy.cjs");
    const terminal = resource.settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: evidence,
    });
    if (terminal.reason === "HOLD_RUNNER_OVERRUN")
      return this.#recordOrdinaryCodeOverrun(snapshot, lifecycle, terminal.lifecycle, owner.grantId, result);
    if (!terminal.settled) return hold(terminal.reason || "HOLD_STAGE_TERMINAL");
    const now = this.now();
    const wait = result?.providerWait;
    if (
      !Number.isFinite(now) ||
      (wait && Date.parse(wait.observedAt) > now) ||
      (result && !terminal.lifecycle.runnerBudget.grants[owner.grantId].terminalModelJobIds.includes(result.jobId))
    )
      return hold(wait ? "HOLD_PROVIDER_WAIT_EVIDENCE" : "HOLD_ORDINARY_CODE_RESULT");

    let metered = terminal.lifecycle;
    const withheld = codeWithheldReason(result?.publicationHold);
    let withheldReason = result?.publicationHold;
    if (result?.receipts.length) {
      try {
        metered = resource.recordTokenReceipts({
          lifecycle: metered,
          grantId: owner.grantId,
          receipts: result.receipts,
        });
      } catch {
        if (withheld) withheldReason = "HOLD_ORDINARY_CODE_USAGE";
        // The authenticated terminal timing still holds if usage cannot be totaled.
      }
    }
    if (withheld && !resource.hasReportedModelUsage(metered.runnerBudget.grants[owner.grantId]))
      withheldReason = "HOLD_ORDINARY_CODE_USAGE";
    const budgetStop = result?.publicationHold === "CLAUDE_RUN_BUDGET_EXHAUSTED";
    metered = { ...metered };
    delete metered.codeCheckpoint;
    const outcomeDigest = result ? c.hash(result) : evidence.evidenceDigest;
    let completed;
    if (wait) {
      completed = waitingForProvider(
        metered, { ...wait, grantId: owner.grantId, evidenceDigest: outcomeDigest }, snapshot.state
      );
    } else if (result?.runnerTimeout) {
      completed = require("./lifecycle-recovery.cjs").planRecovery({
        lifecycle: metered,
        grantId: owner.grantId,
        failure: { errorCode: "CODE_RUNNER_TIMEOUT", evidenceDigest: outcomeDigest },
        workflowBlob: owner.dispatch.workflowBlob,
        // The protected observer rechecked the source. Pickup rechecks the
        // live source and admission before any new grant may run.
        sourceCurrent: true,
        now,
      });
    } else {
      const noCodingBalance = budgetStop && resource.availableClaudeUsage(metered.runnerBudget, "code") === 0;
      let reason = "HOLD_ORDINARY_CODE_OUTCOME";
      if (budgetStop) {
        reason = noCodingBalance ? "CLAUDE_RUN_BUDGET_EXHAUSTED" : "HOLD_CODE_BUDGET_CONTINUATION";
        if (withheldReason === "HOLD_ORDINARY_CODE_USAGE") reason = withheldReason;
      }
      completed = {
        ...metered,
        status: reason === "CLAUDE_RUN_BUDGET_EXHAUSTED" ? "held-resources" : "held-evidence",
        reason,
        nextEligibleAt: null,
      };
    }
    const mutationId = "stage-release:" + c.hash(owner.grantId);
    const effectDigest = c.hash({ kind: "no-publication", head: lifecycle.head });
    try {
      const saved = await this.#persist(snapshot, completed, mutationId, "update", {
        intentDigest: c.hash({ mutationId, outcomeDigest, effectDigest }),
        activeTickets: {},
        completion: {
          outcome: "failed",
          outcomeDigest,
          effectDigest,
          grantId: owner.grantId,
          runId: owner.runId,
          runAttempt: owner.runAttempt,
        },
        providerWait: completed.status === "waiting-provider",
      });
      return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref,
        reason: withheld && !budgetStop ? withheldReason : completed.reason };
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
      throw error;
    }
  }

  async settleNormalReview(proof, { recoverExpiredObserver = false } = {}) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const accepted = require("./stage-transport.cjs").readNormalReviewProof(proof, this);
    if (!accepted) return hold("HOLD_NORMAL_REVIEW_RESULT");
    const { api, ref, owner, result, evidence, witness, failureUsage } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (
      snapshot.ref !== ref ||
      c.json(snapshot.state.activeTickets[owner.lifecycleId]) !== c.json(owner)
    )
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await this.load(owner.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[owner.grantId];
    const { isNormalReview, normalReviewEvidence } = require("./normal-review-context.cjs");
    if (
      !isNormalReview(lifecycle) ||
      lifecycle.status !== "running" ||
      lifecycle.normalReviewGrantId !== owner.grantId ||
      grant?.phase !== "review" ||
      grant.run?.runId !== owner.runId ||
      grant.run.runAttempt !== owner.runAttempt
    )
      return hold("HOLD_NORMAL_REVIEW_RESULT");
    const resource = require("./resource-policy.cjs");
    const terminal = resource.settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: evidence,
    });
    if (!terminal.settled) return hold(terminal.reason || "HOLD_STAGE_TERMINAL");
    const readExpiredObserver = () => require("./expired-review-observer.cjs").readExpiredReviewObserver({
      store: this, api, snapshot, owner,
    });
    const expiredReviewObserver = recoverExpiredObserver && !result ? await readExpiredObserver() : null;
    if (recoverExpiredObserver && expiredReviewObserver?.state !== "terminal")
      return hold("HOLD_EXPIRED_REVIEW_OBSERVER");
    const wait = result?.providerWait;
    const observed = this.now();
    const confirmedWait =
      wait &&
      Number.isFinite(observed) &&
      Date.parse(wait.observedAt) <= observed &&
      terminal.lifecycle.runnerBudget.grants[owner.grantId].terminalModelJobIds.includes(result.jobId);
    const receipts = result?.receipts ?? failureUsage?.receipts;
    let metered = terminal.lifecycle;
    if (receipts) {
      try {
        metered = resource.recordTokenReceipts({
          lifecycle: terminal.lifecycle,
          grantId: owner.grantId,
          receipts,
        });
      } catch (error) {
        if (result && !wait) throw error;
        // A failed review can release its measured runner even if usage cannot be totaled.
      }
    }
    const summary =
      result && !wait && resource.hasReportedModelUsage(metered.runnerBudget.grants[owner.grantId])
        ? require("./normal-review-evidence.cjs").normalReviewSummary(result)
        : null;
    const stale = "HOLD_NORMAL_REVIEW_EVIDENCE";
    const check = async () => {
      const current = await normalReviewEvidence({ api, store: this, lifecycle });
      if (
        !current.ok ||
        current.base !== result.base ||
        current.pullRequest !== result.pullRequest ||
        current.runId !== result.ciRunId ||
        current.runAttempt !== result.ciRunAttempt ||
        current.terminalDigest !== result.ciTerminalDigest ||
        (await this.read()).ref !== ref
      )
        c.fail("Exact PR review evidence changed before settlement", stale);
    };
    const mutationId = "stage-release:" + c.hash(owner.grantId);
    const save = async (reason, providerWait) => {
      const normalReview = reason ? null : summary;
      const outcome = normalReview?.outcome ?? "failed";
      const effectDigest = c.hash(
        normalReview ?? providerWait ?? { reason, evidenceDigest: evidence.evidenceDigest }
      );
      const released = expiredReviewObserver
        ? resource.withdrawUnsentGrant(metered, expiredReviewObserver.companionGrantId, "SOURCE_EVIDENCE_UNAVAILABLE")
        : metered;
      // Keep the new review and its usage. A correction has no authority
      // to send a second coding job on the already-published PR head.
      const rework = outcome === "rework" &&
        require("./normal-review-context.cjs").normalReviewRoute(snapshot.state, lifecycle)?.correction;
      const held = rework ? "ORDINARY_CORRECTION_REWORK_REQUIRED" : reason;
      const next = {
        ...released,
        phase: held ? "review" : outcome === "passed" ? "merge" : "code",
        status: held ? "held-evidence" : "queued",
        reason: held,
        nextEligibleAt: null,
      };
      const completed = providerWait ? waitingForProvider(next, providerWait, snapshot.state) : next;
      const saved = await this.#persist(snapshot, completed, mutationId, "update", {
        intentDigest: c.hash({ mutationId, effectDigest }),
        activeTickets: {},
        completion: {
          outcome,
          outcomeDigest: normalReview || providerWait ? witness.outcomeDigest : effectDigest,
          effectDigest,
          grantId: owner.grantId,
          runId: owner.runId,
          runAttempt: owner.runAttempt,
        },
        ...(normalReview ? { normalReview, checkNormalReview: check } : {}),
        ...(expiredReviewObserver ? {
          meteredCompletion: null, expiredReviewObserver,
          checkNormalReview: async () => {
            if (c.json(await readExpiredObserver()) !== c.json(expiredReviewObserver) || (await this.read()).ref !== ref)
              c.fail("Expired observer evidence changed", "HOLD_EXPIRED_REVIEW_OBSERVER");
          },
        } : {}),
        ...(providerWait
          ? { providerWait: completed.status === "waiting-provider", checkNormalReview: check }
          : {}),
      });
      return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref, reason: completed.reason };
    };
    try {
      if (summary || confirmedWait) {
        try {
          await check();
          if (confirmedWait)
            return await save(wait.resetAt ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN", {
              ...wait, grantId: owner.grantId, evidenceDigest: c.hash(result),
            });
          return await save(null);
        } catch (error) {
          if (error?.code !== stale) throw error;
        }
        if ((await this.read()).ref !== ref) return hold("HOLD_STAGE_CHANGED");
      }
      return await save(summary || confirmedWait ? stale : "NORMAL_REVIEW_RESULT_UNAVAILABLE");
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
      throw error;
    }
  }
  async settleFunctionalDiscovery(proof) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const accepted = require("./stage-transport.cjs").readFunctionalReceiptProof(proof, this);
    if (!accepted) return hold("HOLD_FUNCTIONAL_RESULT");
    const { owner, ref, result, evidence, witness, incomplete } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (
      snapshot.ref !== ref ||
      c.json(snapshot.state.activeTickets[owner.lifecycleId]) !== c.json(owner)
    )
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await this.load(owner.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[owner.grantId];
    if (
      !require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle) ||
      lifecycle.status !== "running" ||
      !grant?.run ||
      grant.run.runId !== owner.runId ||
      grant.run.runAttempt !== owner.runAttempt
    )
      return hold("HOLD_FUNCTIONAL_RESULT");
    const terminal = require("./resource-policy.cjs").settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: evidence,
    });
    if (!terminal.settled) return hold(terminal.reason || "HOLD_STAGE_TERMINAL");
    const status = result?.verdict.status;
    const reason =
      incomplete?.reason ??
      {
        healthy: "FUNCTIONAL_HEALTHY",
        confirmed_failure: "FUNCTIONAL_FAILURE_CONFIRMED",
        inconclusive: "FUNCTIONAL_INCONCLUSIVE",
      }[status];
    const next = {
      ...terminal.lifecycle,
      status: ["healthy", "confirmed_failure"].includes(status) ? "completed" : "held-evidence",
      reason,
      nextEligibleAt: null,
    };
    const mutationId = "stage-release:" + c.hash(owner.grantId);
    try {
      const saved = await this.#persist(snapshot, next, mutationId, "update", {
        intentDigest: c.hash({ id: lifecycle.id, mutationId }),
        activeTickets: {},
        completion: {
          outcome: witness?.outcome ?? "failed",
          outcomeDigest: witness?.outcomeDigest ?? c.hash(incomplete),
          effectDigest: c.hash(result ?? incomplete),
          grantId: owner.grantId,
          runId: owner.runId,
          runAttempt: owner.runAttempt,
        },
        ...(incomplete ? { functionalIncomplete: incomplete } : { functionalResult: result }),
      });
      return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref, reason };
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
      throw error;
    }
  }

  async settleWeeklyPlan(proof) {
    this.assertWritable();
    const accepted = require("./stage-transport.cjs").readWeeklyReceiptProof(proof, this);
    const hold = (reason) => ({ ok: false, reason });
    if (!accepted) return hold("HOLD_WEEKLY_PLAN_RESULT");
    const { api, owner, ref, result, evidence, witness, sourceCurrent } = accepted;
    const snapshot = await this.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (
      snapshot.ref !== ref ||
      c.json(snapshot.state.activeTickets[owner.lifecycleId]) !== c.json(owner)
    )
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await this.load(owner.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[owner.grantId];
    if (
      lifecycle.kind !== "plan" ||
      lifecycle.phase !== "plan" ||
      !grant?.run ||
      lifecycle.status !== "running" ||
      grant.run.runId !== owner.runId ||
      grant.run.runAttempt !== owner.runAttempt
    )
      return hold("HOLD_WEEKLY_PLAN_RESULT");

    const { weeklyMainMatches, currentPlanWeek } = require("./feature-contract.cjs");
    const passed = result.outcome === "passed";
    const windowOpen = () => currentPlanWeek(lifecycle.sourceKey, this.now());
    const discardReason = !windowOpen()
      ? "WEEKLY_PLAN_WINDOW_CLOSED"
      : sourceCurrent === false
        ? "EVIDENCE_STALE"
        : null;
    if (passed && !discardReason && sourceCurrent !== true) return hold("HOLD_WEEKLY_PLAN_HEAD");
    const verifyCurrent = async () => {
      this.#checkWeeklyWindow(lifecycle);
      const current = await weeklyMainMatches(api, lifecycle.head);
      this.#checkWeeklyWindow(lifecycle);
      if (current === false) c.fail("Protected weekly head changed", "EVIDENCE_STALE");
      if (current !== true) c.fail("Protected weekly head unavailable", "HOLD_WEEKLY_PLAN_HEAD");
    };
    const resource = require("./resource-policy.cjs");
    const terminal = resource.settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: evidence,
    });
    if (!terminal.settled) return hold(terminal.reason || "HOLD_STAGE_TERMINAL");
    const metered = resource.recordTokenReceipts({
      lifecycle: terminal.lifecycle,
      grantId: owner.grantId,
      receipts: result.receipts,
    });
    const failureState = (current) =>
      require("./weekly-plan-evidence.cjs").weeklyFailureState(
        metered,
        owner.grantId,
        result.reason,
        owner.dispatch.workflowBlob,
        current,
        this.now()
      );
    const mutationId = "stage-release:" + c.hash(owner.grantId);
    const resultDigest = c.hash(result);
    const save = async (state, { checkWeeklyPlan, discard } = {}) => {
      const { receipts, ...summary } = result;
      const recorded = discard
        ? { head: result.head, reason: discard, resultDigest }
        : { ...summary, resultDigest };
      const completion = {
        outcome: witness.outcome,
        outcomeDigest: witness.outcomeDigest,
        effectDigest: c.hash(recorded),
        grantId: owner.grantId,
        runId: owner.runId,
        runAttempt: owner.runAttempt,
      };
      const saved = await this.#persist(snapshot, state, mutationId, "update", {
        activeTickets: {},
        intentDigest: c.hash({ id: lifecycle.id, mutationId }),
        completion,
        ...(discard ? { weeklyDiscard: recorded } : { weeklyPlan: recorded }),
        checkWeeklyPlan,
      });
      return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref, reason: state.reason };
    };
    const discard = (reason) =>
      save(
        {
          ...metered,
          status: "held-evidence",
          reason,
          nextEligibleAt: null,
        },
        { discard: reason }
      );
    const staleSource = (error) =>
      ["EVIDENCE_STALE", "WEEKLY_PLAN_WINDOW_CLOSED"].includes(error?.code);
    try {
      if (passed) {
        if (discardReason) return await discard(discardReason);
        try {
          return await save(
            {
              ...metered,
              status: "completed",
              reason: result.reason,
              nextEligibleAt: null,
            },
            { checkWeeklyPlan: verifyCurrent }
          );
        } catch (error) {
          if (!staleSource(error)) throw error;
          return await discard(error.code);
        }
      }
      const failed = failureState(sourceCurrent);
      if (failed.status !== "queued") return await save(failed);
      try {
        return await save(failed, { checkWeeklyPlan: verifyCurrent });
      } catch (error) {
        if (!staleSource(error) && error?.code !== "HOLD_WEEKLY_PLAN_HEAD") throw error;
        return await save(failureState(false));
      }
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("HOLD_STAGE_CHANGED");
      if (error?.code === "HOLD_WEEKLY_PLAN_HEAD") return hold(error.code);
      throw error;
    }
  }

  async refreshWeeklySource({ expectedRef, proof, api, env, services }) {
    this.assertWritable();
    const hold = (reason) => ({ ok: false, reason });
    const source = api && require("./stage-pickup.cjs").readPickupSource(proof, this, api);
    if (!source || source.workflowSha !== env?.GITHUB_WORKFLOW_SHA)
      return hold("HOLD_STAGE_PICKUP_PROVENANCE");
    if (
      env.FACTORY_FEATURE_MODE !== "live" ||
      env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
      env.FACTORY_ENABLED !== "true" ||
      env.FACTORY_AUTOMATION_ENABLED !== "true"
    )
      return hold("HOLD_STAGE_MODE");

    const snapshot = await this.read();
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped) return hold("FACTORY_STOPPED");
    if (ref !== expectedRef) return hold("WEEKLY_PRIORITY_CHANGED");
    if (
      state.stageIntent ||
      Object.keys(state.activeTickets).length ||
      Object.values(state.nativeMerges ?? {}).some(
        (entry) => entry.resolution === null && entry.releaseSha === null
      )
    )
      return hold("WORKER_BUSY");
    const sourceKey = "plan:" + source.week;
    const id = state.sources[sourceKey];
    if (id !== "lc-" + c.hash(sourceKey)) return hold("HOLD_WEEKLY_PLAN_SCOPE");
    const { lifecycle } = await this.load(id, snapshot);
    if (
      lifecycle.kind !== "plan" ||
      lifecycle.phase !== "plan" ||
      lifecycle.head === source.workflowSha
    )
      return hold("HOLD_WEEKLY_PLAN_SCOPE");
    const { currentPlanWeek, weeklyMainMatches } = require("./feature-contract.cjs");
    if (!currentPlanWeek(sourceKey, this.now())) return hold("WEEKLY_PLAN_WINDOW_CLOSED");
    if (lifecycle.legacy?.usageComplete === false) return hold("USAGE_UNAVAILABLE");
    if (lifecycle.status === "completed") return hold("PLAN_ALREADY_COMPLETED");
    if (!lifecycle.runnerBudget) return hold("HOLD_POLICY_NOT_SELECTED");
    const stale = lifecycle.status === "held-evidence" && lifecycle.reason === "EVIDENCE_STALE";
    if (
      !stale &&
      !(
        lifecycle.status === "queued" &&
        [null, "OWNER_STOP", "STAGE_RETRY_SCHEDULED"].includes(lifecycle.reason)
      )
    )
      return hold(lifecycle.reason || "HOLD_LIFECYCLE_STATUS");

    const resource = require("./resource-policy.cjs");
    const pause = c.providerPauseReason(state, "plan", this.now());
    if (pause) return hold(pause);
    if (resource.stageRunnerMs(lifecycle, "plan") > resource.available(lifecycle, "plan"))
      return hold("RUN_RESOURCES_EXHAUSTED");

    for (const [grantId, grant] of Object.entries(lifecycle.runnerBudget.grants)) {
      if (grant.status === "unsent") continue;
      if (grant.phase !== "plan" || grant.status !== "settled")
        return hold("HOLD_WEEKLY_PLAN_RESULT");
      const completedId = "stage-release:" + c.hash(grantId);
      const stoppedId = "stage-stop:" + c.hash([id, grantId]);
      const mutationId = state.mutations[completedId] ? completedId : stoppedId;
      const pointer = state.mutations[mutationId];
      if (pointer?.lifecycleId !== id || pointer.operation !== "update")
        return hold("HOLD_WEEKLY_PLAN_RESULT");
      const receipt = await this.readJson(pointer.path, ref, pointer.digest);
      const archived = receipt.lifecycle?.runnerBudget?.grants[grantId];
      if (
        receipt.mutationId !== mutationId ||
        receipt.operation !== "update" ||
        receipt.lifecycle?.id !== id ||
        archived?.status !== "settled" ||
        archived.terminalDigest !== grant.terminalDigest ||
        c.json(archived.run) !== c.json(grant.run) ||
        !(mutationId === stoppedId
          ? receipt.interruption?.reason === "OWNER_STOP" &&
            receipt.interruption.grantId === grantId &&
            receipt.interruption.runId === grant.run?.runId &&
            receipt.interruption.runAttempt === grant.run?.runAttempt
          : require("./stage-outcome-evidence.cjs").validCompletion(receipt.completion, {
              grantId,
              runId: grant.run?.runId,
              runAttempt: grant.run?.runAttempt,
            }) &&
            (receipt.weeklyPlan?.outcome === "failed"
              ? receipt.completion.outcome === "failed" &&
                receipt.completion.effectDigest === c.hash(receipt.weeklyPlan)
              : receipt.weeklyDiscard?.reason === "EVIDENCE_STALE" &&
                receipt.completion.outcome === "passed" &&
                receipt.completion.effectDigest === c.hash(receipt.weeklyDiscard)))
      )
        return hold("HOLD_WEEKLY_PLAN_RESULT");
    }

    const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(
      api,
      source.workflowSha
    );
    if (!tested.ok) return tested;
    const check = async () => {
      this.#checkWeeklyWindow(lifecycle);
      if (await require("./feature-priority.cjs").productionIncident(api))
        c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
      if ((await weeklyMainMatches(api, source.workflowSha)) !== true)
        c.fail("Weekly planner source head changed", "HOLD_WEEKLY_PLAN_HEAD");
      this.#checkWeeklyWindow(lifecycle);
      if (require("./wake-contract.cjs").pickupWindowStart(this.now()) !== source.window)
        c.fail("Weekly pickup window changed", "HOLD_STAGE_PICKUP_PROVENANCE");
      require("./cost-guard.cjs").assertZeroCostConfig({
        env,
        services,
        requiresModel: false,
        now: this.now(),
      });
    };
    const weeklyAnchor = {
      from: lifecycle.head,
      to: source.workflowSha,
      pickupRunId: source.runId,
      ciRunId: tested.ciRunId,
    };
    const next = {
      ...lifecycle,
      head: source.workflowSha,
      ...(stale ? { status: "queued", reason: null } : {}),
    };
    try {
      await check();
      const saved = await this.#persist(
        snapshot,
        next,
        "weekly-anchor:" + c.hash([id, ref, weeklyAnchor]),
        "update",
        {
          intentDigest: c.hash(weeklyAnchor),
          weeklyAnchor,
          checkWeeklyPlan: check,
        }
      );
      return { ok: true, ref: saved.ref };
    } catch (error) {
      if (error?.code === "REF_CONFLICT") return hold("WEEKLY_PRIORITY_CHANGED");
      if (
        [
          "HOLD_WEEKLY_PLAN_HEAD",
          "WEEKLY_PLAN_WINDOW_CLOSED",
          "HOLD_STAGE_PICKUP_PROVENANCE",
          "PRODUCTION_INCIDENT_ACTIVE",
          "HOLD_COST_CONFIGURATION",
          "PAID_PATH_FORBIDDEN",
        ].includes(error?.code)
      )
        return hold(error.code);
      throw error;
    }
  }

  async readWeeklyPlan(id) {
    const hold = (reason) => ({ ok: false, reason });
    const snapshot = await this.read();
    if (snapshot.legacy || !snapshot.state.lifecycleIndex[id])
      return hold("HOLD_WEEKLY_PLAN_RESULT");
    const { lifecycle } = await this.load(id, snapshot);
    if (lifecycle.kind !== "plan" || lifecycle.status !== "completed")
      return hold("HOLD_WEEKLY_PLAN_RESULT");
    const candidates = [];
    for (const [grantId, grant] of Object.entries(lifecycle.runnerBudget?.grants ?? {})) {
      if (grant.phase !== "plan" || grant.status !== "settled") continue;
      const mutationId = "stage-release:" + c.hash(grantId);
      const pointer = snapshot.state.mutations[mutationId];
      if (pointer?.lifecycleId !== id || pointer.operation !== "update") continue;
      const recorded = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
      const plan = recorded.weeklyPlan;
      if (
        recorded.mutationId === mutationId &&
        recorded.lifecycle?.id === id &&
        recorded.lifecycle.status === "completed" &&
        plan?.outcome === "passed" &&
        plan.lifecycleId === id &&
        plan.grantId === grantId &&
        plan.head === lifecycle.head &&
        plan.week === lifecycle.sourceKey.slice(5) &&
        plan.runId === grant.run.runId &&
        plan.runAttempt === grant.run.runAttempt &&
        recorded.completion?.effectDigest === c.hash(plan) &&
        recorded.completion.outcome === "passed"
      )
        candidates.push(plan);
    }
    return candidates.length === 1
      ? { ok: true, plan: candidates[0] }
      : hold("HOLD_WEEKLY_PLAN_RESULT");
  }

  async mutateLifecycle(
    { expectedRef, id, mutationId, beforeFeatureDispatch, observationGuard, observationRerunProof, stagedPickup },
    fn
  ) {
    this.assertWritable();
    if (
      !c.stringMatch(c.ID, id || "") ||
      !c.stringMatch(c.MUTATION, mutationId || "") ||
      typeof fn !== "function"
    )
      c.fail("Invalid mutation identity");
    const reviewRetry = require("./stopped-review-retry.cjs");
    if (mutationId === require("./manual-v3-pilot.cjs").REBASE_ID)
      c.fail("Manual pilot rebase requires its protected source proof", "HOLD_MANUAL_V3_PILOT");
    if (mutationId.startsWith(require("./pilot-runtime-scope.cjs").codeRebaseNamespace))
      c.fail("Pilot code rebase requires its protected source proof", "HOLD_PILOT_CODE_REBASE");
    if (mutationId.startsWith(require("./failed-triage-recovery.cjs").retryNamespace))
      c.fail("Failed triage recovery requires protected source proof", "HOLD_FAILED_TRIAGE_RECOVERY");
    if (mutationId.startsWith(reviewRetry.namespace) || mutationId.startsWith(reviewRetry.heldNamespace) ||
        mutationId.startsWith(reviewRetry.reworkNamespace) ||
        mutationId.startsWith("stage-unsent:") ||
        mutationId.startsWith(require("./successor-recovery.cjs").recoveryNamespace))
      c.fail("Stopped review requires protected retry evidence", "HOLD_STOPPED_REVIEW_RETRY");
    const snapshot = await this.read();
    if (snapshot.legacy) c.fail("Lifecycle schema migration is required");
    const intentDigest = c.hash({ id, mutationId });
    const replay = await this.replay(snapshot, id, mutationId, "update", intentDigest);
    if (replay) return replay;
    this.checkRef(snapshot, expectedRef);
    const before = (await this.load(id, snapshot)).lifecycle;
    const change = await fn({
      state: structuredClone(snapshot.state),
      lifecycle: structuredClone(before),
    });
    if (
      !c.record(change) ||
      !c.record(change.lifecycle) ||
      Object.keys(change).some(
        (k) =>
          ![
            "lifecycle",
            "activeTickets",
            "stopped",
            "nativeCI",
            "nativeMerges",
            "stageIntent",
            "completion",
            "providerOutcome",
            "checkpointProof",
            "effectRecovery",
            "recoveredMergeApproval",
            "dependencyReviewProof",
            "normalReviewCIProof",
            "failureProof",
          ].includes(k)
      )
    )
      c.fail("Invalid lifecycle mutation result");
    const after = c.validateLifecycle(change.lifecycle);
    const { heldCodeOutcome, heldCodeQueuedReason } = require("./pilot-runtime-scope.cjs");
    const ordinaryCode = before.phase === "code" && require("./stage-ticket-code.cjs").ordinaryWorker(before);
    const scopedCode = before.reason === heldCodeQueuedReason;
    if (
      (after.reason === heldCodeQueuedReason && !scopedCode) ||
      (ordinaryCode && (
        (before.status === "queued" && before.reason === "OWNER_STOP" && before.head !== after.head) ||
        (before.status === "held-evidence" && before.reason === heldCodeOutcome &&
          ["phase", "head", "status", "reason", "nextEligibleAt"].some(key => before[key] !== after[key]))
      ))
    ) c.fail("Pilot code rebase requires its protected source proof", "HOLD_PILOT_CODE_REBASE");
    if (scopedCode) {
      const owner = snapshot.state.activeTickets[id];
      const pending = snapshot.state.stageIntent;
      const terminalRelease = before.phase === "code" && before.status === "running" &&
        after.status !== "running" && after.reason !== heldCodeQueuedReason && owner?.dispatch &&
        mutationId === "stage-release:" + c.hash(owner.grantId) && c.exact(change.activeTickets, []) &&
        after.runnerBudget?.grants[owner.grantId]?.status === "settled" &&
        require("./stage-outcome-evidence.cjs").validCompletion(change.completion, owner);
      if (!terminalRelease) {
        const binding = before.status === "queued" && after.status === "running" &&
          pending?.lifecycleId === id && pending.phase === "code" && change.stageIntent === null &&
          change.activeTickets?.[id]?.grantId === pending.grantId;
        // The native CI index independently checks this new publication against the settled code and CI grants.
        const publication = before.status === "running" && before.head !== after.head && owner &&
          Object.entries(change.nativeCI ?? {}).some(([key, route]) =>
            !snapshot.state.nativeCI?.[key] && route.lifecycleId === id &&
            route.target?.head === after.head && route.publication?.grantId === owner.grantId);
        if (["phase", "reason", "nextEligibleAt"].some(key => before[key] !== after[key]) ||
          (before.status !== after.status && !binding) || (before.head !== after.head && !publication))
          c.fail("Pilot code continuation cannot change outside its protected transition", "HOLD_PILOT_CODE_REBASE");
      }
    }
    if (
      ordinaryCode && before.status === "queued" && before.reason === heldCodeQueuedReason &&
      change.stageIntent?.lifecycleId === id && !snapshot.state.stageIntent &&
      change.stageIntent.grantId !== require("./pilot-stage.cjs").heldCodePickupGrant(
        snapshot.state, before, after.runnerBudget?.grants[change.stageIntent.grantId]?.identity.workflowSha, this.now()
      )
    ) c.fail("Pilot code continuation requires its reserved identity", "HOLD_PILOT_CODE_REBASE");
    const retryReady = reviewRetry.nativeCIReady(snapshot.state, before);
    if (
      ((reviewRetry.isStoppedReview(before) || reviewRetry.isHeldReview(before)) &&
        ["phase", "head", "status", "reason", "nextEligibleAt"].some((key) => before[key] !== after[key])) ||
      (after.reason === reviewRetry.queuedReason && before.reason !== reviewRetry.queuedReason &&
        (!retryReady || !c.exact(change, ["lifecycle", "normalReviewCIProof"])))
    ) c.fail("Stopped review requires protected retry evidence", "HOLD_STOPPED_REVIEW_RETRY");
    if (
      before.reason === reviewRetry.queuedReason &&
      before.status === "queued" &&
      change.stageIntent?.lifecycleId === id &&
      !snapshot.state.stageIntent &&
      change.stageIntent.grantId !== reviewRetry.retryPickupGrant(
        snapshot.state, before, after.runnerBudget?.grants[change.stageIntent.grantId]?.identity.workflowSha
      )
    ) c.fail("Stopped review requires its reserved retry identity", "HOLD_STOPPED_REVIEW_RETRY");
    if (
      before.kind === "supervision" &&
      !["runnerBudget", "approved", "consumed", "reserved", "reviewReserve"].every(
        (field) => c.json(before[field]) === c.json(after[field])
      )
    )
      c.fail("Shared supervision requires protected runner evidence", "HOLD_SUPERVISION_FUNDING");
    const initialPublications = Object.entries(change.nativeCI ?? {}).filter(
      ([key, route]) =>
        !Object.hasOwn(snapshot.state.nativeCI ?? {}, key) &&
        route?.lifecycleId === id &&
        route.publication
    );
    const initialReviewGrants = new Set(
      initialPublications.flatMap(([, route]) =>
        route.initialReview ? [route.initialReview.grantId] : []
      )
    );
    const meteredCompletion = require("./metered-completion-contract.cjs").verifyPairedClaim(
      snapshot,
      before,
      after,
      change.stageIntent
    );
    if (before.kind === "plan" && before.head !== after.head)
      c.fail("Weekly planner head requires protected pickup evidence", "HOLD_WEEKLY_PLAN_HEAD");
    const pending = snapshot.state.stageIntent;
    const advancingDependency =
      before.dependencyOrigin && before.phase === "ci" && after.phase !== "ci";
    const reviewIntent = change.stageIntent;
    const reservingDependency =
      before.dependencyOrigin &&
      before.phase === "review" &&
      reviewIntent?.lifecycleId === id &&
      (!pending || (!pending.dispatch && reviewIntent.dispatch));
    if (before.dependencyOrigin && before.phase === "review") {
      if (after.phase !== "review" || change.completion !== undefined)
        c.fail("Dependency review requires its protected result", "HOLD_DEPENDENCY_REVIEW_RESULT");
      const added = Object.entries(after.runnerBudget?.grants ?? {}).filter(
        ([key, grant]) => grant.phase === "review" && !before.runnerBudget.grants[key]
      );
      if (
        added.length &&
        (!reservingDependency ||
          pending ||
          added.length !== 1 ||
          added[0][0] !== reviewIntent.grantId)
      )
        c.fail(
          "Dependency review grant requires a protected claim",
          "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
        );
    }
    let checkDependencyReview;
    if (
      advancingDependency ||
      reservingDependency ||
      Object.hasOwn(change, "dependencyReviewProof")
    ) {
      checkDependencyReview = require("./ci-admission.cjs").dependencyReviewCheck(
        change.dependencyReviewProof,
        this,
        snapshot,
        id
      );
      const expected = {
        ...before,
        phase: "review",
        status: "queued",
        reason: null,
        nextEligibleAt: null,
      };
      const valid = advancingDependency
        ? before.status === "waiting-ci" &&
          c.json(after) === c.json(expected) &&
          c.exact(change, ["lifecycle", "dependencyReviewProof"])
        : reservingDependency &&
          reviewIntent.phase === "review" &&
          after.runnerBudget?.grants[reviewIntent.grantId]?.identity.workflowSha ===
            before.dependencyOrigin.base &&
          c.exact(change, ["lifecycle", "stageIntent", "dependencyReviewProof"]);
      if (!valid || !checkDependencyReview)
        c.fail(
          "Dependency review requires exact native CI evidence",
          "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
        );
    }
    let checkNormalReviewCI;
    if (
      (before.kind === "ticket" &&
        before.runnerBudget &&
        !before.dependencyOrigin &&
        ["ci", "merge"].includes(before.phase) &&
        after.phase === "review") ||
      Object.hasOwn(change, "normalReviewCIProof")
    ) {
      checkNormalReviewCI = require("./ci-admission.cjs").currentReviewCICheck(
        change.normalReviewCIProof,
        this,
        snapshot,
        id
      );
      const expected = {
        ...before,
        phase: "review",
        status: "queued",
        reason: retryReady ? reviewRetry.queuedReason : null,
        nextEligibleAt: null,
      };
      let eligible = before.phase === "ci" && before.status === "waiting-ci";
      if (
        checkNormalReviewCI &&
        !before.dependencyOrigin &&
        before.phase === "merge" &&
        before.status === "queued" &&
        before.normalReviewGrantId &&
        !snapshot.state.activeTickets[id] &&
        snapshot.state.stageIntent?.lifecycleId !== id
      ) {
        const key = "stage-release:" + c.hash(before.normalReviewGrantId);
        const pointer = snapshot.state.mutations[key];
        if (pointer?.lifecycleId === id && pointer.operation === "update") {
          const record = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
          const review = record.normalReview;
          const proof = change.normalReviewCIProof;
          eligible =
            record.mutationId === key &&
            review?.outcome === "passed" &&
            review.grantId === before.normalReviewGrantId &&
            review.head === before.head &&
            review.criteriaHash === before.criteriaHash &&
            review.ciRunId === proof.runId &&
            review.ciRunAttempt < proof.runAttempt &&
            review.ciTerminalDigest !== proof.terminalDigest &&
            record.completion?.effectDigest === c.hash(review);
        }
      }
      if (
        before.dependencyOrigin ||
        snapshot.state.stopped ||
        !eligible ||
        !checkNormalReviewCI ||
        !c.exact(change, ["lifecycle", "normalReviewCIProof"]) ||
        c.json(after) !== c.json(expected)
      )
        c.fail("Normal review requires exact native CI evidence", "HOLD_CI_EVIDENCE_CHANGED");
    }
    const arming =
      pending?.lifecycleId === id &&
      !pending.dispatch &&
      change.stageIntent?.dispatch &&
      change.stageIntent.lifecycleId === id &&
      change.stageIntent.grantId === pending.grantId;
    const reservingObservation =
      before.observationOrigin &&
      !pending &&
      change.stageIntent?.lifecycleId === id &&
      !change.stageIntent.dispatch;
    const observationTransition = before.observationOrigin && (arming || reservingObservation);
    const checkObservationRepair = observationTransition
      ? require("./observation-repair.cjs").checkPickupGuard(observationGuard, this, before)
      : null;
    if (observationTransition ? !checkObservationRepair : observationGuard !== undefined)
      c.fail("Observation repair requires protected pickup proof", "HOLD_OBSERVATION_REPAIR");
    let checkObservationCIRerun;
    if (before.observationOrigin) {
      if (
        Object.entries(after.runnerBudget?.grants ?? {}).some(
          ([key, grant]) =>
            c.json(grant.tokenEvents) !== c.json(before.runnerBudget.grants[key]?.tokenEvents ?? {})
        )
      )
        c.fail(
          "Observation token accounting requires a protected receipt",
          "HOLD_OBSERVATION_REPAIR"
        );
      const added = Object.keys(after.runnerBudget?.grants ?? {}).filter(
        (key) =>
          !Object.hasOwn(before.runnerBudget.grants, key) && key !== meteredCompletion?.grantId
      );
      const index = require("./native-ci-index.cjs");
      const initialCI = new Set(initialPublications.map(([key]) => index.runnerGrantId(key, 1)));
      const [key] = added;
      if (
        observationRerunProof &&
        added.length === 1 &&
        !change.nativeCI &&
        !change.stageIntent &&
        after.runnerBudget.grants[key]?.phase === "ci"
      )
        checkObservationCIRerun = require("./ci-admission.cjs").observationRerunCheck(
          observationRerunProof,
          this,
          snapshot,
          id,
          key,
          after.runnerBudget.grants[key]
        );
      if (
        added.some(
          (grantId) =>
            !(initialCI.has(grantId) && after.runnerBudget.grants[grantId].phase === "ci") &&
            !(
              initialReviewGrants.has(grantId) &&
              after.runnerBudget.grants[grantId].phase === "review-check"
            )
        ) &&
        !checkObservationCIRerun &&
        (!reservingObservation || added.length !== 1 || key !== change.stageIntent.grantId)
      )
        c.fail(
          "Observation worker time requires an exact protected reservation",
          "HOLD_OBSERVATION_REPAIR"
        );
    }
    if (observationRerunProof !== undefined && !checkObservationCIRerun)
      c.fail("Observation CI rerun requires protected evidence", "HOLD_OBSERVATION_REPAIR");
    let checkStagedPickup;
    const functional = require("./functional-stage.cjs");
    const qualifying = functional.qualificationLifecycle(before);
    const manual = require("./manual-v3-pilot.cjs");
    const manualStage = change.stageIntent && !pending && manual.manualPilotRebased(snapshot.state, before);
    const exercise = require("./qualification-exercise.cjs").forId(before.id);
    const exerciseStage = change.stageIntent && !pending && before.id === exercise.lifecycleId;
    if (stagedPickup !== undefined || (qualifying && change.stageIntent && !pending) || manualStage || exerciseStage) {
      const { stagedPickupCurrent, readPickupSource } = require("./stage-pickup.cjs");
      const { proof, api, env, services } = stagedPickup ?? {};
      const scope = readPickupSource(proof, this, api);
      const matchesScope = exerciseStage
        ? scope?.exercise && scope.funded && exercise.claimInMode(env, before)
        : qualifying
        ? scope?.qualification?.sourceKey === before.sourceKey
        : manualStage
          ? scope?.manualPilot && manual.manualPilotPhaseAvailable(before, change.stageIntent.phase)
          : scope?.staged && scope.ordinaryScope === before.issue && (!scope.handoff || before.phase === "triage");
      if (!matchesScope || !change.stageIntent || pending || change.stageIntent.lifecycleId !== id)
        c.fail("Stage requires the exact funded pickup scope", "HOLD_SCOPE_WITNESS");
      checkStagedPickup = async () => {
        if (!(await stagedPickupCurrent({ proof, store: this, api, env, snapshot })))
          c.fail("Funded pickup scope changed before the reservation", "HOLD_SCOPE_WITNESS");
        if ((manualStage || exerciseStage) && this.now() >= require("./manual-pilot-renewal.cjs").manualStartDeadline(
          before, services?.validUntil
        )) c.fail("Insufficient time before the pilot policy expires", "HOLD_SUPERVISION_WINDOW");
        if (qualifying && !functional.qualificationRunway(
          functional.readQualification(env), before.runnerBudget.profile, this.now(), Date.parse(services?.validUntil)
        )) c.fail("Insufficient time before the qualification expires", "HOLD_SUPERVISION_WINDOW");
      };
      await checkStagedPickup();
    }
    const armingFeature = arming && (before.featureOrigin || before.functionalOrigin);
    if (
      armingFeature
        ? typeof beforeFeatureDispatch !== "function"
        : beforeFeatureDispatch !== undefined
    )
      c.fail("Feature dispatch requires current origin", "HOLD_FEATURE_ADMISSION");
    if (
      c.json(before.codeCheckpoint) !== c.json(after.codeCheckpoint) ||
      (Object.hasOwn(change, "checkpointProof") && !Object.hasOwn(change, "providerOutcome"))
    )
      c.fail("Code checkpoint requires exact provider recovery evidence");
    const waitingForMainCI =
      before.phase === "deployment" &&
      before.status === "waiting-ci" &&
      before.reason === "CURRENT_MAIN_CI_REQUIRED";
    const changedMainCIWait =
      waitingForMainCI &&
      ["phase", "status", "reason", "head", "nextEligibleAt"].some(
        (key) => before[key] !== after[key]
      );
    if (changedMainCIWait || Object.hasOwn(change, "recoveredMergeApproval")) {
      const approval = require("./ci-admission.cjs").readRecoveredMergeApproval(
        change.recoveredMergeApproval,
        this
      );
      const merge = snapshot.state.nativeMerges?.[approval?.pullRequest];
      if (
        !waitingForMainCI ||
        snapshot.state.stopped ||
        !approval ||
        !c.exact(change, ["lifecycle", "recoveredMergeApproval"]) ||
        approval.stateRef !== snapshot.ref ||
        approval.mutationId !== mutationId ||
        approval.lifecycleId !== id ||
        merge?.ticketId !== id ||
        merge.mergeGrantId !== approval.mergeGrantId ||
        merge.releaseSha !== approval.releaseSha ||
        c.json(after) !==
          c.json({ ...before, status: "awaiting-production-approval", reason: null })
      )
        c.fail("Recovered merge requires current native main CI", "CURRENT_MAIN_CI_REQUIRED");
    }
    if (c.json(before.stageFailure) !== c.json(after.stageFailure))
      c.fail("Stage failure history requires protected completion");
    const delayed = before.status === "queued" && before.reason === "STAGE_RETRY_SCHEDULED";
    const parked = before.status === "held-evidence" && before.reason === "NO_PROGRESS";
    if (delayed || parked) {
      const pending = snapshot.state.stageIntent;
      const binding =
        delayed &&
        after.status === "running" &&
        change.stageIntent === null &&
        pending?.lifecycleId === id &&
        change.activeTickets?.[id]?.grantId === pending.grantId;
      if (
        ["phase", "head", "reason", "nextEligibleAt"].some((key) => before[key] !== after[key]) ||
        (before.status !== after.status && !binding)
      )
        c.fail("Retry eligibility requires fresh protected evidence");
    } else if (
      before.reason !== after.reason &&
      ["STAGE_RETRY_SCHEDULED", "NO_PROGRESS"].includes(after.reason)
    ) {
      c.fail("Retry eligibility requires protected completion");
    }
    if (
      before.kind === "plan" &&
      change.stageIntent?.lifecycleId === id &&
      !snapshot.state.stageIntent
    ) {
      this.#checkWeeklyWindow(before);
      const grant = after.runnerBudget?.grants[change.stageIntent.grantId];
      if (grant?.identity.workflowSha !== before.head)
        c.fail("Weekly planner source head changed", "HOLD_WEEKLY_PLAN_HEAD");
      if (grant.identity.workflowPath !== require("./stage-dispatch-contract.cjs").STAGE_WORKFLOW)
        c.fail(
          "Weekly planner requires the protected stage workflow",
          "HOLD_STAGE_WORKFLOW_PROVENANCE"
        );
    }
    if (
      Object.hasOwn(change, "stageIntent") &&
      (change.stageIntent ?? snapshot.state.stageIntent)?.lifecycleId === id &&
      before.status === "queued" &&
      before.nextEligibleAt !== null &&
      !(Date.parse(before.nextEligibleAt) <= this.now())
    )
      c.fail("Scheduled stage is not due", "HOLD_STAGE_NOT_DUE");

    const waitChanged = c.json(before.providerWait) !== c.json(after.providerWait);
    if (
      (after.status === "waiting-provider" && before.status !== "waiting-provider") ||
      (waitChanged && Object.hasOwn(after, "providerWait"))
    )
      c.fail("Provider wait requires trusted runner evidence", "HOLD_PROVIDER_WAIT");
    if (before.status === "waiting-provider" && (after.status !== before.status || waitChanged)) {
      const claim = change.stageIntent;
      const grant = after.runnerBudget?.grants[claim?.grantId];
      if (
        !c.providerResetDue(before, this.now()) ||
        after.status !== "queued" ||
        after.phase !== before.phase ||
        after.head !== before.head ||
        after.nextEligibleAt !== null ||
        after.reason !== null ||
        claim?.lifecycleId !== before.id ||
        claim.phase !== before.phase ||
        !grant ||
        Object.hasOwn(before.runnerBudget.grants, claim.grantId)
      )
        c.fail("Provider reset has not authorized this stage reservation", "HOLD_PROVIDER_WAIT");
    }
    if (
      Object.entries(after.runnerBudget?.grants ?? {}).some(
        ([key, grant]) =>
          grant.phase === "review-check" &&
          c.json(grant) !== c.json(before.runnerBudget?.grants?.[key]) &&
          !(initialReviewGrants.has(key) && !Object.hasOwn(before.runnerBudget?.grants ?? {}, key))
      )
    )
      c.fail(
        "Native review refresh accounting requires a protected receipt",
        "HOLD_NATIVE_REVIEW_REFRESH"
      );
    if (before.runnerBudget || after.runnerBudget)
      require("./resource-policy.cjs").assertBudgetTransition(before, after);
    for (const key of [
      "id",
      "kind",
      "sourceKey",
      "issue",
      "criteriaHash",
      "policyId",
      "approved",
      "legacy",
      "featureOrigin",
      "functionalOrigin",
      "observationOrigin",
      "observationTrial",
      "dependencyOrigin",
    ])
      if (c.json(before[key]) !== c.json(after[key]))
        c.fail("Lifecycle identity and policy are immutable");
    if (before.dependencyOrigin) {
      if (before.pendingDependencyReview !== after.pendingDependencyReview)
        c.fail("Pending review requires protected completion", "HOLD_DEPENDENCY_REVIEW_RESULT");
      if (after.head !== before.head)
        c.fail("Dependency proposal revision requires verified continuation");
      for (const [key, grant] of Object.entries(after.runnerBudget?.grants ?? {})) {
        const prior = before.runnerBudget?.grants[key];
        if (
          grant.phase === "review" &&
          c.json(grant.tokenEvents) !== c.json(prior?.tokenEvents ?? {})
        )
          c.fail(
            "Dependency review tokens require protected observation",
            "HOLD_DEPENDENCY_REVIEW_RESULT"
          );
      }
    }
    if (
      before.legacy?.usageComplete === false &&
      c.KEYS.some((k) => after.reserved[k] < before.reserved[k])
    )
      c.fail("Unknown legacy allocation requires evidence-bearing reconciliation");
    if (c.KEYS.some((k) => after.consumed[k] < before.consumed[k]))
      c.fail("Consumed resources cannot decrease");
    if (c.json(after.amendments) !== c.json(before.amendments))
      c.fail("Criteria amendment requires admission receipt");
    const providerWait = Object.hasOwn(change, "providerOutcome");
    const failure =
      change.completion?.failure !== undefined || Object.hasOwn(change, "failureProof");
    const next = failure
      ? this.#applyStageFailure(snapshot, after, mutationId, change)
      : providerWait
        ? this.#applyProviderWait(snapshot, after, mutationId, change)
        : after;
    if (!providerWait && next.codeCheckpoint) {
      if (next.phase !== before.phase || next.head !== before.head || change.completion) {
        delete next.codeCheckpoint;
      } else if (change.stageIntent && !snapshot.state.stageIntent) {
        const { grantId } = change.stageIntent;
        if (
          next.codeCheckpoint.continuation !== null ||
          Object.hasOwn(before.runnerBudget.grants, grantId)
        )
          c.fail("Code checkpoint continuation requires a new stage grant");
        next.codeCheckpoint.continuation = grantId;
      }
    }
    return this.#persist(snapshot, next, mutationId, "update", {
      ...change,
      intentDigest,
      providerWait: next.status === "waiting-provider" && providerWait,
      previousLifecycle: before,
      checkFeatureDispatch: beforeFeatureDispatch,
      checkStagedPickup,
      checkObservationRepair,
      checkObservationCIRerun,
      checkDependencyReview,
      checkNormalReviewCI,
      meteredCompletion,
    });
  }
}
module.exports = { LifecycleStore };
