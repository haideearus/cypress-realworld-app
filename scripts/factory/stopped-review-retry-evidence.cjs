const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const resource = require("./resource-policy.cjs");
const { positive } = require("./native-ci-index.cjs");
const { normalReviewRoute } = require("./normal-review-context.cjs");
const { companionId, receiverIdentity } = require("./metered-completion-contract.cjs");
const { createStageTransport, stoppedStageEvidence } = require("./stage-transport.cjs");
const { matchesStageRun } = require("./stage-dispatch-contract.cjs");
const { isHeldReview } = require("./stopped-review-retry.cjs");

const proofs = new WeakMap();
const heldProofs = new WeakMap();
const hold = () => ({ ok: false, reason: "HOLD_STOPPED_REVIEW_RETRY_EVIDENCE" });
const same = (left, right) => c.json(left) === c.json(right);
const noWorker = (state) =>
  !state.stageIntent && !state.meteredCompletion && Object.keys(state.activeTickets).length === 0;
const ordinaryReview = (lifecycle) =>
  lifecycle?.kind === "ticket" &&
  lifecycle.legacy === null &&
  lifecycle.phase === "review" &&
  positive(lifecycle.issue) &&
  lifecycle.sourceKey === "issue:" + lifecycle.issue &&
  !lifecycle.featureOrigin &&
  !lifecycle.functionalOrigin &&
  !lifecycle.observationOrigin &&
  !lifecycle.observationTrial &&
  !lifecycle.dependencyOrigin;

const protectedSteps = [
  "Install protected review tools without model credentials",
  "Independently review the exact ordinary PR",
  "Install protected coding tools without model credentials",
  "Produce the ordinary repair from the admitted base",
];

function providerSteps(job, stage, attempt, runnerId, conclusions, jobConclusion = "failure") {
  if (
    String(job?.id) !== stage.jobId ||
    !positive(job.id) ||
    job.name !== "stage" ||
    String(job.run_id) !== attempt.runId ||
    !positive(job.run_id) ||
    job.run_attempt !== attempt.runAttempt ||
    job.head_sha !== attempt.workflowSha ||
    job.runner_id !== runnerId ||
    job.status !== "completed" ||
    job.conclusion !== jobConclusion ||
    job.started_at !== stage.startedAt ||
    job.completed_at !== stage.completedAt ||
    !Array.isArray(job.steps) ||
    job.steps.some((step) => !positive(step?.number)) ||
    new Set(job.steps.map(({ number }) => number)).size !== job.steps.length
  )
    return null;
  const steps = [];
  for (const [index, name] of protectedSteps.entries()) {
    const matches = job.steps.filter((step) => step.name === name);
    const [step] = matches;
    if (matches.length !== 1 || step.status !== "completed" || step.conclusion !== conclusions[index])
      return null;
    steps.push({ name, number: step.number, status: step.status, conclusion: step.conclusion });
  }
  return steps;
}

async function readStoppedReviewRetryEvidence({ store, api, lifecycleId, stoppedRef, settledRef }) {
  if (
    !c.stringMatch(c.ID, lifecycleId) ||
    !c.stringMatch(c.SHA, stoppedRef) ||
    !c.stringMatch(c.SHA, settledRef) ||
    stoppedRef === settledRef
  )
    return hold();
  try {
    const current = await store.read();
    if (
      current.legacy ||
      current.ref !== settledRef ||
      !current.state.stopped ||
      !noWorker(current.state)
    )
      return hold();
    const [parent, commit, { lifecycle }] = await Promise.all([
      store.readJson("state.json", stoppedRef),
      api.request("GET", ROOT + "/git/commits/" + settledRef),
      store.load(lifecycleId, current),
    ]);
    if (
      commit?.sha !== settledRef ||
      !same(
        commit.parents?.map(({ sha }) => sha),
        [stoppedRef]
      ) ||
      !ordinaryReview(lifecycle) ||
      lifecycle.status !== "held-evidence" ||
      lifecycle.reason !== "OWNER_STOP" ||
      lifecycle.nextEligibleAt !== null
    )
      return hold();
    const history = { ref: stoppedRef, state: c.validateLedgerV3(parent), legacy: false };
    const { state } = history;
    const { lifecycle: prior } = await store.load(lifecycleId, history);
    const owner = state.activeTickets[lifecycleId];
    const grantId = lifecycle.normalReviewGrantId;
    const original = prior.runnerBudget?.grants?.[grantId];
    const companion = state.meteredCompletion;
    const paired = prior.runnerBudget?.grants?.[companion?.grantId];
    const route = normalReviewRoute(state, prior);
    const pullRequest = route?.attempts?.[1]?.pullRequest;
    if (
      !state.stopped ||
      Object.keys(state.activeTickets).length !== 1 ||
      state.stageIntent ||
      !ordinaryReview(prior) ||
      prior.status !== "running" ||
      prior.normalReviewGrantId !== grantId ||
      owner?.lifecycleId !== lifecycleId ||
      owner.grantId !== grantId ||
      owner.runAttempt !== 1 ||
      original?.phase !== "review" ||
      original.status !== "reserved" ||
      original.run?.runId !== owner.runId ||
      original.run.runAttempt !== 1 ||
      companion?.lifecycleId !== lifecycleId ||
      companion.stageGrantId !== grantId ||
      companion.grantId !== companionId(grantId) ||
      companion.dispatch !== null ||
      paired?.phase !== "completion" ||
      paired.status !== "reserved" ||
      paired.run !== null ||
      !same(paired.identity, receiverIdentity(original.identity)) ||
      !positive(pullRequest) ||
      route.target.workflowSha !== original.run.workflowSha ||
      route.target.repositoryId !== owner.dispatch?.repositoryId
    )
      return hold();

    const mutationId = "stage-stop:" + c.hash([lifecycleId, grantId]);
    const marker = current.state.mutations[mutationId];
    if (
      state.mutations[mutationId] ||
      marker?.lifecycleId !== lifecycleId ||
      marker.operation !== "update" ||
      marker.path !== `mutations/${c.hash(mutationId)}.json` ||
      !c.stringMatch(c.DIGEST, marker.digest)
    )
      return hold();
    const receipt = await store.readJson(marker.path, settledRef, marker.digest);
    const expectedState = {
      ...state,
      activeTickets: {},
      mutations: { ...state.mutations, [mutationId]: marker },
      lifecycleIndex: {
        ...state.lifecycleIndex,
        [lifecycleId]: current.state.lifecycleIndex[lifecycleId],
      },
    };
    delete expectedState.meteredCompletion;
    if (!same(expectedState, current.state)) return hold();

    const historicalStore = {
      read: async () => history,
      load: (id) => store.load(id, history),
    };
    const provider = {
      async request(method, path) {
        if (method !== "GET") throw Error("Stopped retry permits only provider reads");
        if (path === ROOT + "/actions/runs/" + owner.runId + "/attempts/1/jobs?per_page=100") {
          const page = await api.readPage(path);
          if (page.link !== null) throw Error("Incomplete terminal jobs");
          return page.value;
        }
        return api.request(method, path);
      },
    };
    const terminal = await createStageTransport().readStoppedStage({
      store: historicalStore,
      api: provider,
      runId: owner.runId,
      workflowSha: original.run.workflowSha,
      repositoryId: owner.dispatch.repositoryId,
    });
    const observed = terminal.ok ? stoppedStageEvidence(terminal.proof, historicalStore) : null;
    const stage = observed?.evidence.jobs.find(({ key }) => key === "stage");
    const observer = observed?.evidence.jobs.find(({ key }) => key === "observe");
    if (
      !observed ||
      observed.expectedRef !== stoppedRef ||
      observed.phase !== "review" ||
      observed.conclusion !== "failure" ||
      observed.tokens ||
      observed.quotaResult ||
      observed.pendingQuota ||
      !same(observed.owner, owner) ||
      !positive(observed.failedReviewRunnerId) ||
      stage?.conclusion !== "failure" ||
      stage.runnerless ||
      observer?.conclusion !== "skipped"
    )
      return hold();
    const interruption = {
      reason: "OWNER_STOP",
      runId: owner.runId,
      runAttempt: 1,
      grantId,
      dispatchDigest: c.hash(owner.dispatch),
      workflowBlob: owner.dispatch.workflowBlob,
      evidenceDigest: observed.evidence.evidenceDigest,
      conclusion: "failure",
    };
    if (
      !c.exact(receipt, [
        "mutationId",
        "operation",
        "intentDigest",
        "lifecycle",
        "amendmentRequired",
        "interruption",
      ]) ||
      receipt.mutationId !== mutationId ||
      receipt.operation !== "update" ||
      receipt.amendmentRequired !== false ||
      receipt.intentDigest !== c.hash(interruption) ||
      !same(receipt.interruption, interruption) ||
      !same(receipt.lifecycle, lifecycle)
    )
      return hold();
    const replay = resource.settleGrant({
      lifecycle: prior,
      grantId,
      terminalEvidence: observed.evidence,
    });
    if (!replay.settled) return hold();
    const expected = resource.withdrawUnsentGrant(
      {
        ...replay.lifecycle,
        status: "held-evidence",
        reason: "OWNER_STOP",
        nextEligibleAt: null,
      },
      companion.grantId,
      "OWNER_STOP"
    );
    if (!same(expected, lifecycle)) return hold();

    const job = await api.request("GET", ROOT + "/actions/jobs/" + stage.jobId);
    const skipped = providerSteps(job, stage, original.run, observed.failedReviewRunnerId,
      ["skipped", "skipped", "skipped", "skipped"]);
    if (!skipped || (await store.read()).ref !== settledRef) return hold();
    const proof = Object.freeze({});
    proofs.set(proof, {
      store,
      data: {
        ref: settledRef,
        stoppedRef,
        lifecycleId,
        head: lifecycle.head,
        base: original.run.workflowSha,
        policyId: lifecycle.policyId,
        criteriaHash: lifecycle.criteriaHash,
        pullRequest,
        grantId,
        run: structuredClone(original.run),
        terminalDigest: expected.runnerBudget.grants[grantId].terminalDigest,
        receiptDigest: marker.digest,
        skippedStepsDigest: c.hash(skipped),
      },
    });
    return { ok: true, proof };
  } catch {
    return hold();
  }
}

function stoppedReviewRetryEvidence(proof, store) {
  const entry = proofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}

async function readHeldReviewRetryEvidence({ store, api, lifecycleId, releaseRef, requireVerdictFailure = false }) {
  if (!c.stringMatch(c.ID, lifecycleId) || !c.stringMatch(c.SHA, releaseRef)) return hold();
  try {
    const current = await store.read();
    if (current.legacy || !current.state.stopped || !noWorker(current.state) || current.ref === releaseRef) return hold();
    const path = `/compare/${releaseRef}...${current.ref}`;
    const read = (suffix) => api.request("GET", ROOT + suffix);
    const [{ value: ancestry, link }, commit, releasedState, { lifecycle }] = await Promise.all([
      api.readPage(ROOT + path), read(`/git/commits/${releaseRef}`), store.readJson("state.json", releaseRef),
      store.load(lifecycleId, current),
    ]);
    const [parent] = commit?.parents ?? [];
    if (
      link !== null || ancestry?.status !== "ahead" || ancestry.behind_by !== 0 ||
      ancestry.base_commit?.sha !== releaseRef || ancestry.merge_base_commit?.sha !== releaseRef ||
      !positive(ancestry.ahead_by) || ancestry.ahead_by !== ancestry.total_commits ||
      ancestry.commits?.length !== ancestry.total_commits || ancestry.commits.at(-1)?.sha !== current.ref ||
      commit?.sha !== releaseRef || commit.parents.length !== 1 || !c.stringMatch(c.SHA, parent?.sha) ||
      !ordinaryReview(lifecycle) || !isHeldReview(lifecycle) || lifecycle.nextEligibleAt !== null
    ) return hold();
    const released = { ref: releaseRef, state: c.validateLedgerV3(releasedState), legacy: false };
    const before = { ref: parent.sha, state: c.validateLedgerV3(await store.readJson("state.json", parent.sha)), legacy: false };
    const grantId = lifecycle.normalReviewGrantId;
    const owner = before.state.activeTickets[lifecycleId];
    const { lifecycle: prior } = await store.load(lifecycleId, before);
    const original = prior.runnerBudget?.grants?.[grantId];
    const accounted = lifecycle.runnerBudget?.grants?.[grantId];
    const route = normalReviewRoute(before.state, prior);
    const base = original?.run?.workflowSha;
    const pullRequest = route?.attempts?.[1]?.pullRequest;
    const mutationId = "stage-release:" + c.hash(grantId);
    const marker = released.state.mutations[mutationId];
    if (
      !ordinaryReview(prior) || prior.status !== "running" || before.state.stopped || released.state.stopped ||
      Object.keys(before.state.activeTickets).length !== 1 || released.state.activeTickets[lifecycleId] ||
      prior.normalReviewGrantId !== grantId || prior.head !== lifecycle.head || prior.policyId !== lifecycle.policyId ||
      prior.criteriaHash !== lifecycle.criteriaHash || owner?.grantId !== grantId || owner.runAttempt !== 1 ||
      original?.phase !== "review" || original.status !== "reserved" || original.run?.runId !== owner.runId ||
      accounted?.phase !== "review" || accounted.status !== "settled" || !same(original.run, accounted.run) ||
      route?.target.workflowSha !== base || !positive(pullRequest) ||
      !same(route, normalReviewRoute(current.state, lifecycle)) || before.state.mutations[mutationId] ||
      marker?.lifecycleId !== lifecycleId || marker.operation !== "update" ||
      marker.path !== `mutations/${c.hash(mutationId)}.json` || !c.stringMatch(c.DIGEST, marker.digest) ||
      !same(current.state.mutations[mutationId], marker)
    ) return hold();

    const provider = { async request(method, url) {
      if (method !== "GET") throw Error("Held review retry permits only provider reads");
      if (url === ROOT + `/actions/runs/${owner.runId}/attempts/1/jobs?per_page=100`) {
        const page = await api.readPage(url);
        if (page.link !== null) throw Error("Incomplete held review job roster");
        return page.value;
      }
      return api.request(method, url);
    } };
    const historicalStore = { read: async () => before, load: (id) => store.load(id, before),
      readJson: (...args) => store.readJson(...args), now: () => store.now() };
    const [receipt, releasedTicket, terminal, attempt, definition, roster] = await Promise.all([
      store.readJson(marker.path, releaseRef, marker.digest), store.load(lifecycleId, released),
      createStageTransport().readTerminal({ store: historicalStore, api: provider, owner }),
      read(`/actions/runs/${owner.runId}/attempts/1`),
      read(`/contents/${original.run.workflowPath}?ref=${base}`),
      provider.request("GET", ROOT + `/actions/runs/${owner.runId}/attempts/1/jobs?per_page=100`),
    ]);
    const timing = terminal.evidence;
    const stage = timing?.jobs.find(({ key }) => key === "stage");
    const observer = timing?.jobs.find(({ key }) => key === "observe");
    const hosted = roster?.jobs?.find(({ name }) => name === "stage");
    const expired = receipt.expiredReviewObserver;
    const companion = receipt.lifecycle.runnerBudget.grants[expired?.companionGrantId];
    const expiredObserver = expired && expired.observerJobId === observer?.jobId &&
      companion?.phase === "completion" && companion.status === "unsent" && companion.run === null &&
      same(expired, await require("./expired-review-observer.cjs").readExpiredReviewObserver({
        store: historicalStore, api, snapshot: before, owner,
      }));
    const modelFailed = !expired && attempt.conclusion === "failure" &&
      stage?.conclusion === "failure" && observer?.conclusion === "skipped";
    const observerFailed = requireVerdictFailure === true && !expired &&
      attempt.conclusion === "failure" && stage?.conclusion === "success" &&
      observer?.conclusion === "failure" && !observer.runnerless && route.correction && !route.reviewRetry &&
      accounted.tokenCoverage === "none" && Object.keys(accounted.tokenEvents).length === 0;
    if (
      !terminal.ok || !matchesStageRun(attempt, original.run, owner.dispatch, { terminal: true }) ||
      (!expiredObserver && !modelFailed && !observerFailed) || definition?.path !== original.run.workflowPath ||
      definition.type !== "file" || definition.sha !== owner.dispatch.workflowBlob ||
      stage?.runnerless ||
      !positive(hosted?.runner_id) || !same(accounted.terminalModelJobIds, [stage.jobId]) ||
      !same(receipt.lifecycle, releasedTicket.lifecycle) || !isHeldReview(receipt.lifecycle) ||
      !same(receipt.lifecycle.runnerBudget.grants[grantId], accounted) ||
      !same(lifecycle.approved, receipt.lifecycle.approved) || lifecycle.consumed.runnerMs < receipt.lifecycle.consumed.runnerMs
    ) return hold();
    const measured = resource.settleGrant({ lifecycle, grantId, terminalEvidence: timing });
    const effect = c.hash({ reason: receipt.lifecycle.reason, evidenceDigest: timing.evidenceDigest });
    if (
      !measured.settled || !measured.replayed || receipt.normalReview || receipt.mutationId !== mutationId ||
      receipt.operation !== "update" || receipt.intentDigest !== c.hash({ mutationId, effectDigest: effect }) ||
      !same(receipt.completion, { outcome: "failed", outcomeDigest: effect, effectDigest: effect,
        grantId, runId: owner.runId, runAttempt: 1 })
    ) return hold();

    const rawStage = await read(`/actions/jobs/${stage.jobId}`);
    const producerResult = expiredObserver || observerFailed ? "success" : "failure";
    const steps = providerSteps(rawStage, stage, original.run, hosted.runner_id,
      ["success", producerResult, "skipped", "skipped"], producerResult);
    if (!steps || (await store.read()).ref !== current.ref) return hold();
    // A rebase and an unchanged-head retry have different prerequisites. For
    // the latter, reconstruct the entire settled grant from the original job.
    let failureUsageDigest, observerReceipts;
    if (observerFailed) {
      // Reconstruct exactly what was charged before consulting the observer.
      // Never credit a failed observer with a completed independent review.
      const settlement = resource.settleGrant({ lifecycle: prior, grantId, terminalEvidence: timing });
      if (!settlement.settled || settlement.replayed ||
          !same(settlement.lifecycle.runnerBudget.grants[grantId], accounted)) return hold();
      observerReceipts = await require("./correction-observer-charge.cjs").observerDebit({
        store, api, before, prior, original, owner, route, stage, observer, rawStage, roster,
      });
      if (!observerReceipts || (await store.read()).ref !== current.ref) return hold();
      failureUsageDigest = c.hash(observerReceipts);
    } else if (requireVerdictFailure) {
      if (!modelFailed || route.reviewRetry || !resource.hasReportedModelUsage(accounted))
        return hold();
      const worker = require("./stage-transport.cjs").installedWorker({
        lifecycle: prior, grant: original, dispatch: owner.dispatch,
      });
      const usage = require("./normal-review-evidence.cjs").readNormalReviewUsage({
        log: await api.readJobLog(stage.jobId), lifecycle: prior, grant: original, evidence: timing, worker,
      });
      if (usage?.reason !== "HOLD_NORMAL_REVIEW_VERDICT") return hold();
      const settlement = resource.settleGrant({ lifecycle: prior, grantId, terminalEvidence: timing });
      if (!settlement.settled || settlement.replayed) return hold();
      const rebuilt = resource.recordTokenReceipts({
        lifecycle: settlement.lifecycle, grantId, receipts: usage.receipts,
      });
      if (!same(rebuilt.runnerBudget.grants[grantId], accounted)) return hold();
      failureUsageDigest = c.hash(usage);
    }
    const priorRoute = route.reviewRetry ? before.state.nativeCI[route.reviewRetry.priorKey] : null;
    const continuation = priorRoute && {
      previousHead: priorRoute.target.head, patchDigest: route.reviewRetry.patchDigest,
    };
    const proof = Object.freeze({});
    heldProofs.set(proof, { store, data: {
      ref: current.ref, releaseRef, lifecycleId, head: lifecycle.head, base, policyId: lifecycle.policyId,
      criteriaHash: lifecycle.criteriaHash, pullRequest, grantId, run: structuredClone(original.run),
      terminalDigest: accounted.terminalDigest, receiptDigest: marker.digest, failedStepsDigest: c.hash(steps),
      ...(failureUsageDigest ? { failureUsageDigest } : {}),
      ...(observerReceipts ? { observerReceipts } : {}),
      ...(continuation ? { continuation } : {}),
    } });
    return { ok: true, proof };
  } catch {
    return hold();
  }
}

function heldReviewRetryEvidence(proof, store) {
  const entry = heldProofs.get(proof);
  return entry?.store === store ? structuredClone(entry.data) : null;
}

module.exports = {
  readStoppedReviewRetryEvidence,
  stoppedReviewRetryEvidence,
  readHeldReviewRetryEvidence,
  heldReviewRetryEvidence,
};
