const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const resource = require("./resource-policy.cjs");
const { positive } = require("./native-ci-index.cjs");
const { normalReviewRoute } = require("./normal-review-context.cjs");
const { companionId, receiverIdentity } = require("./metered-completion-contract.cjs");
const { createStageTransport, stoppedStageEvidence } = require("./stage-transport.cjs");

const proofs = new WeakMap();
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

function providerSkips(job, stage, attempt, runnerId) {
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
    job.conclusion !== "failure" ||
    job.started_at !== stage.startedAt ||
    job.completed_at !== stage.completedAt ||
    !Array.isArray(job.steps) ||
    job.steps.some((step) => !positive(step?.number)) ||
    new Set(job.steps.map(({ number }) => number)).size !== job.steps.length
  )
    return null;
  const steps = [];
  for (const name of protectedSteps) {
    const matches = job.steps.filter((step) => step.name === name);
    const [step] = matches;
    if (matches.length !== 1 || step.status !== "completed" || step.conclusion !== "skipped")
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
    const skipped = providerSkips(job, stage, original.run, observed.failedReviewRunnerId);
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

module.exports = { readStoppedReviewRetryEvidence, stoppedReviewRetryEvidence };
