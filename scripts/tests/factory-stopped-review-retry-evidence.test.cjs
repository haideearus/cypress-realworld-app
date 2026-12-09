const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const resource = require("../factory/resource-policy.cjs");
const { ROOT } = require("../factory/github.cjs");
const ci = require("../factory/native-ci-index.cjs");
const { receiverIdentity } = require("../factory/metered-completion-contract.cjs");
const { STAGE_WORKFLOW, runTitle, stageTag } = require("../factory/stage-dispatch-contract.cjs");
const { createStageTransport } = require("../factory/stage-transport.cjs");
const { lifecycle: ticket, setup } = require("./helpers/lifecycle-fixture.cjs");
const {
  readHeldReviewRetryEvidence,
  heldReviewRetryEvidence,
  readStoppedReviewRetryEvidence,
  stoppedReviewRetryEvidence,
} = require("../factory/stopped-review-retry-evidence.cjs");

const base = "b".repeat(40);
const head = "c".repeat(40);
const runId = "72";
const pull = 34;
const reviewId = "pickup:" + c.hash("original review");
const previousHead = "1".repeat(40);
const previousBase = "2".repeat(40);
const path = "src/components/UserListSearchForm.tsx";
const oldBlob = "8".repeat(40);
const newBlob = "9".repeat(40);
const patch = "@@ -1 +1 @@\n-old\n+new";
const patchDigest = c.hash([{ path, status: "modified", oldBlob, newBlob, patch }]);
const start = "2026-12-04T00:40:00Z";
const end = "2026-12-04T00:42:57Z";
const reviewTools = "Install protected review tools without model credentials";
const reviewModel = "Independently review the exact ordinary PR";
const codeModel = "Produce the ordinary repair from the admitted base";
const codeTools = "Install protected coding tools without model credentials";
const skipped = [reviewTools, reviewModel, codeTools, codeModel].map((name, index) => ({
  name,
  number: index + 5,
  status: "completed",
  conclusion: "skipped",
}));

function reserveBoundStage(lifecycle, phase, grantId, head, platformRun) {
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: base, head, requestKey: grantId };
  const reserved = resource.reserveStage({ lifecycle, phase, grantId, identity });
  assert.equal(reserved.decision.ok, true, reserved.decision.reason);
  const run = { ...identity, runId: platformRun, runAttempt: 1 };
  return { run, lifecycle: resource.bindRunnerGrant(reserved.lifecycle, grantId, run) };
}

async function fixture({ heldFailure = false, expiredObserver = false } = {}) {
  const expiry = Date.parse("2026-12-04T01:00:00Z");
  let now = expiry + 1;
  const s = await setup(expiredObserver ? { now: () => now } : {});
  const profile = resource.selectProfile("ticket").profile;
  const codeId = "code-previous";
  const initial = resource.initializeRunnerBudget({ ...ticket("issue:361"), head: base }, profile);
  const coded = reserveBoundStage(initial, "code", codeId, base, "71");
  const code = resource.settleGrant({
    lifecycle: coded.lifecycle,
    grantId: codeId,
    terminalEvidence: {
      run: coded.run,
      evidenceDigest: c.hash("previous native code jobs"),
      jobs: ["stage", "observe"].map((key, index) => ({
        ...coded.run,
        key,
        jobId: String(61 + index),
        status: "completed",
        conclusion: "success",
        startedAt: start,
        completedAt: end,
      })),
    },
  });
  assert.equal(code.settled, true);
  const reviewed = reserveBoundStage(
    { ...code.lifecycle, head, phase: "review" },
    "review",
    reviewId,
    head,
    runId
  );
  const companion = receiverIdentity(reviewed.lifecycle.runnerBudget.grants[reviewId].identity);
  const receiver = resource.reserveStage({
    lifecycle: reviewed.lifecycle,
    phase: "completion",
    grantId: companion.requestKey,
    identity: companion,
  });
  assert.equal(receiver.decision.ok, true, receiver.decision.reason);
  const prior = c.validateLifecycle({ ...receiver.lifecycle, status: "running" });
  const worker = require("../factory/stage-worker-authority.json").records.find(
    (row) => row.phase === "review" && row.policyId === prior.policyId
  ).worker;
  const dispatch = {
    actorId: worker.actorId,
    repositoryId: worker.repositoryId,
    workflowId: worker.workflowId,
    workflowBlob: worker.workflowBlob,
    nonce: c.hash("original protected dispatch"),
    requestedAt: "2026-12-04T00:39:59.000Z",
  };
  const owner = { lifecycleId: prior.id, grantId: reviewId, runId, runAttempt: 1, dispatch };
  const target = {
    event: "pull_request",
    head,
    headBranch: "agent/factory-361",
    pullRequest: null,
    repositoryId: worker.repositoryId,
    actorId: worker.actorId,
    workflowSha: base,
    workflowBlob: ci.CI_WORKFLOW_BLOB,
  };
  const route = {
    lifecycleId: prior.id,
    target,
    publication: { grantId: codeId, base },
    attempts: {
      1: {
        runId: "73",
        workflowId: "414781558",
        triggeringActorId: worker.actorId,
        pullRequest: pull,
      },
    },
  };
  const nativeCI = { [ci.routeKey(target)]: route };
  if (heldFailure) {
    const previous = structuredClone(route);
    previous.target.head = previousHead;
    previous.target.workflowSha = previousBase;
    const priorKey = ci.routeKey(previous.target);
    nativeCI[priorKey] = previous;
    target.pullRequest = pull;
    target.actorId = "101267861";
    route.attempts[1] = { ...route.attempts[1], runId: "74", triggeringActorId: target.actorId };
    const initial = require("../factory/initial-review-check.cjs");
    route.initialReview = { grantId: initial.grantIdFor(ci.routeKey(target)), workflowBlob: initial.WORKFLOW_BLOB };
    route.reviewRetry = { priorKey, grantId: "previous-review", patchDigest };
  }
  const repo = {
    id: Number(worker.repositoryId),
    full_name: "haideearus/cypress-realworld-app",
    private: false,
  };
  const event = {
    id: Number(runId),
    run_attempt: 1,
    workflow_id: Number(worker.workflowId),
    path: STAGE_WORKFLOW,
    event: "workflow_dispatch",
    head_branch: stageTag(base),
    head_sha: base,
    display_title: runTitle(dispatch.nonce),
    created_at: start,
    status: "completed",
    conclusion: "failure",
    repository: repo,
    head_repository: repo,
    actor: { id: Number(worker.actorId) },
    triggering_actor: { id: Number(worker.actorId) },
  };
  const stage = {
    id: 811,
    name: "stage",
    run_id: Number(runId),
    run_attempt: 1,
    head_sha: base,
    runner_id: 50,
    status: "completed",
    conclusion: "failure",
    started_at: start,
    completed_at: end,
  };
  const observer = {
    id: 812,
    name: "observe",
    run_id: Number(runId),
    run_attempt: 1,
    head_sha: base,
    runner_id: null,
    status: "completed",
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    steps: [],
  };
  const values = {
    event,
    jobs: [stage, observer],
    stageDetails: { ...stage, steps: structuredClone(skipped) },
  };
  if (heldFailure) {
    values.stageDetails.steps[0].conclusion = "success";
    values.stageDetails.steps[1].conclusion = "failure";
  }
  const observeEnvironment = "factory-ticket-trial-observe";
  const observeEnvId = 29313897916;
  const observerClaim = { version: 1, claimId: "12345678-1234-4234-8234-123456789012",
    lifecycleId: prior.id, policyId: prior.policyId, grantId: reviewId, runId, runAttempt: 1, phase: "review",
    workflowId: worker.workflowId, workflowBlob: worker.workflowBlob, repositoryId: worker.repositoryId,
    actorId: worker.actorId, providerEvidenceRunId: require("../factory/trial-provider-witness.json").evidenceRunId,
    head: base, environment: observeEnvironment, environmentId: observeEnvId,
    runnerMs: 780999, approvalDeadlineMs: expiry, ordinary: true, jobId: observer.id, deploymentId: 81,
    deploymentStatusId: 82, authorizationSource: "github-rest" };
  const actor = { id: Number(worker.actorId), login: "haideearus-software-factory[bot]", type: "Bot" };
  const deployment = { id: 81, environment: observeEnvironment, sha: base, creator: actor, production_environment: false,
    url: "https://api.github.com" + ROOT + "/deployments/81" };
  const deploymentStatus = { id: 82, environment: observeEnvironment, state: "waiting", creator: actor,
    deployment_url: deployment.url, log_url: "https://github.com/" + repo.full_name + "/actions/runs/" + runId + "/job/" + observer.id };
  if (expiredObserver) {
    Object.assign(event, { status: "waiting", conclusion: null, actor, triggering_actor: actor });
    Object.assign(stage, { conclusion: "success" });
    Object.assign(observer, { status: "waiting", conclusion: null, started_at: end,
      runner_name: null, runner_group_id: null, runner_group_name: null, labels: ["ubuntu-latest"] });
    values.stageDetails = { ...stage, steps: skipped.map(step => ({ ...step,
      conclusion: [reviewTools, reviewModel].includes(step.name) ? "success" : "skipped" })) };
    values.approvals = [{ state: "approved", user: { id: 363868726, login: "haide-factory-quota[bot]", type: "Bot" },
      environments: [{ id: 29313881120, name: "factory-ticket-trial-stage" }] }];
  }
  const get = async (method, url) => {
    assert.equal(method, "GET");
    const path = url.slice(ROOT.length);
    if (path === "/actions/runs/" + runId + "/attempts/1") return values.event;
    if (expiredObserver && path === "/actions/runs/" + runId) return values.latestAttempt ?? values.event;
    if (path === "/actions/runs/" + runId + "/attempts/1/jobs?per_page=100")
      return { total_count: 2, jobs: values.jobs };
    if (expiredObserver && path === "/actions/runs/" + runId + "/approvals?per_page=100") return values.approvals;
    if (expiredObserver && path === "/actions/runs/" + runId + "/pending_deployments")
      return [{ environment: { id: observeEnvId, name: observeEnvironment } }];
    if (expiredObserver && path === "/deployments/81") return deployment;
    if (expiredObserver && path === "/deployments/81/statuses?per_page=100") return [deploymentStatus];
    if (expiredObserver && path === "/deployments/81/statuses/82") return deploymentStatus;
    if (path === "/actions/jobs/" + stage.id) return values.stageDetails;
    if (path.startsWith("/compare/") && heldFailure) {
      const [base, head] = path.slice("/compare/".length).split("...");
      return { status: "ahead", behind_by: 0, base_commit: { sha: base }, merge_base_commit: { sha: values.wrongAncestor || base },
        ahead_by: 1, total_commits: 1, commits: [{ sha: head }] };
    }
    if (path === "/contents/" + STAGE_WORKFLOW + "?ref=" + base)
      return {
        type: "file",
        path: STAGE_WORKFLOW,
        sha: values.workflowBlob || worker.workflowBlob,
      };
    if (path.startsWith("/git/commits/")) {
      const sha = path.split("/").pop();
      const commit = s.api.objects.get(sha);
      return { sha, parents: (values.parents || commit.parents).map((sha) => ({ sha })) };
    }
    assert.fail("Unexpected evidence GET " + path);
  };
  const api = {
    request: get,
    readPage: async (url) => ({ value: await get("GET", url), link: null }),
  };
  const before = await s.store.read();
  const lifecyclePath = "lifecycles/" + prior.id + ".json";
  const priorContent = c.json(prior);
  const stoppedRef = await s.store.save(
    {
      ...before.state,
      stopped: !heldFailure,
      sources: { [prior.sourceKey]: prior.id },
      lifecycleIndex: { [prior.id]: { path: lifecyclePath, digest: c.hash(priorContent) } },
      activeTickets: { [prior.id]: owner },
      nativeCI,
      meteredCompletion: {
        lifecycleId: prior.id,
        stageGrantId: reviewId,
        grantId: companion.requestKey,
        dispatch: null,
      },
    },
    { [lifecyclePath]: priorContent, ...(expiredObserver ? {
      ["trial-job-protection/" + c.hash([prior.id, reviewId, "trial-observe"]) + ".json"]: c.json(observerClaim),
    } : {}) },
    before.ref
  );
  const observerTransport = createStageTransport();
  if (expiredObserver) return { store: s.store, api, values, prior, owner, companion,
    setTime: (value) => { now = value; }, expiry, observer, event };
  if (heldFailure) {
    const completion = await observerTransport.readOutcome({ store: s.store, api, owner });
    assert.equal(completion.ok, true, completion.reason);
    const released = await s.store.settleNormalReview(completion.normalReviewProof);
    assert.equal(released.ok, true, released.reason);
    const snapshot = await s.store.read();
    const { meteredCompletion, ...state } = snapshot.state;
    const stopped = await s.store.save({ ...state, stopped: true }, {}, snapshot.ref);
    return { input: { store: s.store, api, lifecycleId: prior.id, releaseRef: released.ref },
      values, prior, accounted: released.lifecycle, store: s.store, stopped };
  }
  const observed = await observerTransport.readStoppedStage({
    store: s.store,
    api,
    runId,
    workflowSha: base,
    repositoryId: worker.repositoryId,
  });
  assert.equal(observed.ok, true, observed.reason);
  const account = await s.store.recordStoppedStage(observed.proof);
  assert.equal(account.ok, true, account.reason);
  const input = { store: s.store, api, lifecycleId: prior.id, stoppedRef, settledRef: account.ref };
  return { input, values, prior, accounted: account.lifecycle, store: s.store };
}

test("expired observer releases only its original review and model-free companion", async () => {
  const { reconcileExpiredReviewObserver } = require("../factory/lifecycle-recovery.cjs");
  const { authorizeExpiredReviewCancellation } = require("../factory/expired-review-observer.cjs");
  const f = await fixture({ heldFailure: true, expiredObserver: true });
  let cancellations = 0;
  let polls = 0;
  const reconcile = () => reconcileExpiredReviewObserver({ store: f.store, api: f.api,
    async cancel(proof) {
      assert.equal(await authorizeExpiredReviewCancellation(proof, f.api), runId);
      cancellations++;
      throw new SyntaxError("empty 202");
    },
    async wait() {
      polls++;
      if (polls === 1) {
        f.values.latestAttempt = { ...f.event, status: "completed", conclusion: "cancelled" };
        return;
      }
      assert.equal(polls, 2);
      Object.assign(f.event, { status: "completed", conclusion: "cancelled" });
      Object.assign(f.observer, { status: "completed", conclusion: "cancelled", completed_at: end });
    },
  });
  f.setTime(f.expiry - 1);
  assert.equal((await reconcile()).ok, false);
  assert.equal(cancellations, 0);
  f.setTime(f.expiry + 1);
  const result = await reconcile();
  assert.equal(result.ok, true, result.reason);
  const { lifecycle: life } = await f.store.load(f.prior.id, await f.store.read());
  assert.equal(life.phase, "review");
  assert.equal(life.status, "held-evidence");
  assert.equal(life.reason, "NORMAL_REVIEW_RESULT_UNAVAILABLE");
  assert.equal(life.consumed.runnerMs - f.prior.consumed.runnerMs, 177999);
  assert.deepEqual(life.approved, f.prior.approved);
  assert.equal(life.runnerBudget.grants[reviewId].tokenCoverage, "none");
  assert.deepEqual(life.runnerBudget.grants[reviewId].terminalModelJobIds, ["811"]);
  assert.equal(life.runnerBudget.grants[f.companion.requestKey].status, "unsent");
  const released = await f.store.read();
  assert.deepEqual(released.state.activeTickets, {});
  assert.equal(released.state.meteredCompletion, undefined);
  assert.equal((await reconcile()).ok, false);
  assert.equal(cancellations, 1);
  assert.equal(polls, 2);

  await f.store.save({ ...released.state, stopped: true }, {}, released.ref);
  const accepted = await readHeldReviewRetryEvidence({ store: f.store, api: f.api, lifecycleId: life.id, releaseRef: released.ref });
  assert.equal(accepted.ok, true, accepted.reason);
});

test("expired observer recovery never retires an approved or allocated observer", async () => {
  const { reconcileExpiredReviewObserver } = require("../factory/lifecycle-recovery.cjs");
  const f = await fixture({ heldFailure: true, expiredObserver: true });
  f.values.approvals.push({ state: "approved", user: { id: 363868726 },
    environments: [{ id: 29313897916, name: "factory-ticket-trial-observe" }] });
  let cancellations = 0;
  const cancel = () => { cancellations++; };
  const input = { store: f.store, api: f.api, cancel };
  assert.equal((await reconcileExpiredReviewObserver(input)).ok, false);
  f.values.approvals.pop();
  f.observer.runner_id = 78;
  assert.equal((await reconcileExpiredReviewObserver(input)).ok, false);
  f.observer.runner_id = null;
  f.values.latestAttempt = { ...f.event, run_attempt: 2 };
  assert.equal((await reconcileExpiredReviewObserver(input)).ok, false);
  assert.equal(cancellations, 0);
});

test("proves a held review that executed the model without converting missing usage into zero", async () => {
  const f = await fixture({ heldFailure: true });
  const result = await readHeldReviewRetryEvidence(f.input);
  assert.equal(result.ok, true, result.reason);
  const review = heldReviewRetryEvidence(result.proof, f.store);
  assert.equal(review.ref, f.stopped);
  assert.equal(review.grantId, reviewId);
  assert.equal(review.releaseRef, f.input.releaseRef);
  assert.deepEqual(review.continuation, { previousHead, patchDigest });
  assert.equal(heldReviewRetryEvidence(result.proof, {}), null);
  assert.equal((await f.store.queueStoppedReviewRetry(result.proof)).ok, false);
  assert.equal((await f.store.queueHeldReviewRetry(result.proof)).ok, false);
  await assert.rejects(() => f.store.mutateLifecycle({ expectedRef: f.stopped, id: f.prior.id, mutationId: "unverified-requeue" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, status: "queued", reason: null } })), /protected retry evidence/);
  const grant = f.accounted.runnerBudget.grants[reviewId];
  assert.equal(grant.tokenCoverage, "none");
  assert.deepEqual(grant.terminalModelJobIds, ["811"]);
  assert.ok(grant.actualRunnerMs > 0);
});

test("held-review authorization rejects skipped inference, a different runner, and unrelated ledger history", async () => {
  for (const mutate of [
    (f) => { f.values.stageDetails.steps[1].conclusion = "skipped"; },
    (f) => { f.values.stageDetails.runner_id++; },
    (f) => { f.values.wrongAncestor = "d".repeat(40); },
  ]) {
    const f = await fixture({ heldFailure: true });
    mutate(f);
    assert.equal((await readHeldReviewRetryEvidence(f.input)).ok, false);
  }
});

test("authenticates the exact settled stop and positive proof that the model never launched", async () => {
  const f = await fixture();
  const result = await readStoppedReviewRetryEvidence(f.input);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(Object.keys(result.proof), []);
  const proof = stoppedReviewRetryEvidence(result.proof, f.store);
  const grant = f.accounted.runnerBudget.grants[reviewId];
  assert.deepEqual(
    { ...proof, receiptDigest: undefined, skippedStepsDigest: undefined },
    {
      ref: f.input.settledRef,
      stoppedRef: f.input.stoppedRef,
      lifecycleId: f.prior.id,
      head,
      base,
      policyId: f.prior.policyId,
      criteriaHash: f.prior.criteriaHash,
      pullRequest: pull,
      grantId: reviewId,
      run: grant.run,
      terminalDigest: grant.terminalDigest,
      receiptDigest: undefined,
      skippedStepsDigest: undefined,
    }
  );
  assert.match(proof.receiptDigest, c.DIGEST);
  assert.match(proof.skippedStepsDigest, c.DIGEST);
  assert.equal(stoppedReviewRetryEvidence(result.proof, {}), null);
  assert.equal(stoppedReviewRetryEvidence({}, f.store), null);
  proof.run.head = base;
  assert.equal(stoppedReviewRetryEvidence(result.proof, f.store).run.head, head);
  assert.equal((await f.store.read()).ref, f.input.settledRef);
  assert.equal(grant.tokenCoverage, "none");
});

test("absence of reported tokens cannot excuse missing, ambiguous or executed protected steps", async () => {
  for (const change of [
    ({ stageDetails }) => {
      stageDetails.steps = [];
    },
    ({ stageDetails }) => {
      stageDetails.steps[1].conclusion = "failure";
    },
    ({ stageDetails }) => {
      stageDetails.steps[3].conclusion = "success";
    },
    ({ stageDetails }) => {
      stageDetails.steps[1].status = "in_progress";
    },
    ({ stageDetails }) => {
      stageDetails.steps.push({ ...stageDetails.steps[0], number: 20 });
    },
    ({ stageDetails }) => {
      stageDetails.runner_id++;
    },
    ({ stageDetails }) => {
      stageDetails.completed_at = start;
    },
  ]) {
    const f = await fixture();
    change(f.values);
    assert.equal((await readStoppedReviewRetryEvidence(f.input)).ok, false);
  }
});

test("holds on wrong history, changed worker bytes, changed job roster or incomplete pagination", async () => {
  for (const change of [
    (f) => {
      f.values.parents = ["d".repeat(40)];
    },
    (f) => {
      f.values.parents = [f.input.stoppedRef, "d".repeat(40)];
    },
    (f) => {
      f.values.workflowBlob = "a".repeat(40);
    },
    (f) => {
      f.values.event.run_attempt = 2;
    },
    (f) => {
      f.values.jobs[1].status = "in_progress";
    },
    (f) => {
      const page = f.input.api.readPage;
      f.input.api.readPage = async (url) => ({ ...(await page(url)), link: '<other>; rel="next"' });
    },
  ]) {
    const f = await fixture();
    change(f);
    assert.equal((await readStoppedReviewRetryEvidence(f.input)).ok, false);
  }
});

test("cannot reuse a proof whose final ledger read differs from its settled ref", async () => {
  const f = await fixture();
  const snapshot = await f.store.read();
  let reads = 0;
  f.store.read = async () => (++reads === 1 ? snapshot : { ...snapshot, ref: "d".repeat(40) });
  assert.equal((await readStoppedReviewRetryEvidence(f.input)).ok, false);
  assert.equal(reads, 2);
});

test("authentic stopped settlement queues precisely one retry authorization while Stop stays active", async () => {
  const f = await fixture();
  const result = await readStoppedReviewRetryEvidence(f.input);
  assert.equal(result.ok, true, result.reason);
  const proof = result.proof;
  assert.equal((await f.store.queueStoppedReviewRetry({})).ok, false);
  assert.equal((await f.store.read()).ref, f.input.settledRef);
  const pinned = await f.store.queueStoppedReviewRetry(proof);
  assert.equal(pinned.ok, true, pinned.reason);
  const snapshot = await f.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.stageIntent ?? null, null);
  const { lifecycle } = await f.store.load(f.prior.id, snapshot);
  assert.deepEqual(lifecycle, { ...f.accounted, status: "queued", reason: "STOPPED_REVIEW_RETRY" });
  const pointer = snapshot.state.mutations[pinned.mutationId];
  const receipt = await f.store.readJson(pointer.path, snapshot.ref, pointer.digest);
  assert.equal(receipt.intentDigest, c.hash(stoppedReviewRetryEvidence(proof, f.store)));
  assert.equal(
    require("../factory/stopped-review-retry.cjs").retryPickupGrant(
      snapshot.state,
      lifecycle,
      base
    ),
    "pickup:" + c.hash([pinned.mutationId, pointer.digest])
  );
  assert.equal((await f.store.queueStoppedReviewRetry(proof)).replayed, true);
  assert.equal((await f.store.read()).ref, snapshot.ref);
});

async function reserveSuccessor(heldFailure) {
  const f = await fixture({ heldFailure });
  const readEvidence = heldFailure ? readHeldReviewRetryEvidence : readStoppedReviewRetryEvidence;
  const reserve = heldFailure ? f.store.queueHeldReviewRetry.bind(f.store) : f.store.queueStoppedReviewRetry.bind(f.store);
  const authorized = await readEvidence(f.input);
  assert.equal(authorized.ok, true, authorized.reason);
  const newBase = "d".repeat(40);
  const newHead = "e".repeat(40);
  const treeBase = "a".repeat(40);
  const treeHead = "f".repeat(40);
  const parentMap = new Map([
    [base, []],
    [head, heldFailure ? [previousHead, base] : [base]],
    [newBase, [base]],
    [newHead, [head, newBase]],
  ]);
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
  const ciReady = require("../factory/initial-review-check.cjs");
  const metadata = f.store.api;
  f.store.api = {
    request(method, url, body) {
      if (method !== "GET") return metadata.request(method, url, body);
      if (url === ROOT + "/branches/main")
        return { name: "main", protected: true, commit: { sha: newBase } };
      if (url === ROOT + "/pulls/" + pull)
        return {
          number: pull,
          state: "open",
          draft: false,
          user: { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" },
          head: { ref: "agent/factory-361", sha: head, repo },
          base: { ref: "main", sha: newBase, repo },
        };
      if (url.startsWith(ROOT + "/git/commits/")) {
        const sha = url.slice(-40);
        if (parentMap.has(sha))
          return {
            sha,
            tree: { sha: [base, newBase].includes(sha) ? treeBase : treeHead },
            parents: parentMap.get(sha).map((sha) => ({ sha })),
          };
      }
      if (url.startsWith(ROOT + "/git/trees/") && url.endsWith("?recursive=1")) {
        const sha = url.split("/").at(-1).split("?")[0];
        return {
          sha,
          truncated: false,
          tree: [{ path, mode: "100644", type: "blob", sha: sha === treeBase ? oldBlob : newBlob }],
        };
      }
      for (const [file, blob] of [
        [ci.CI_WORKFLOW, ci.CI_WORKFLOW_BLOB],
        [ciReady.WORKFLOW, ciReady.WORKFLOW_BLOB],
      ]) {
        if (
          url === ROOT + "/contents/" + file + "?ref=" + newBase ||
          url === ROOT + "/contents/" + file + "?ref=" + newHead
        )
          return { type: "file", path: file, sha: blob };
      }
      return metadata.request(method, url, body);
    },
    readPage(url) {
      const current = url.endsWith(newBase + "..." + newHead + "?per_page=100");
      const compared = current ? newBase : base;
      const commits = current ? [head, newHead] : [head];
      assert.ok(url.startsWith(ROOT + "/compare/"));
      return {
        link: null,
        value: {
          status: "ahead",
          behind_by: 0,
          ahead_by: commits.length,
          total_commits: commits.length,
          base_commit: { sha: compared },
          merge_base_commit: { sha: compared },
          commits: commits.map((sha) => ({ sha })),
          files: [
            {
              filename: path,
              sha: newBlob,
              status: "modified",
              changes: 2,
              additions: 1,
              deletions: 1,
              patch,
            },
          ],
        },
      };
    },
  };
  const result = await reserve(authorized.proof, { newBase, newHead });
  assert.equal(result.ok, true, result.reason);
  assert.ok(result.mutationId.startsWith(heldFailure ? "held-review-retry:" : "review-retry:"));
  const snapshot = await f.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  const { lifecycle } = await f.store.load(f.prior.id, snapshot);
  assert.equal(lifecycle.head, newHead);
  assert.equal(lifecycle.phase, "ci");
  assert.equal(lifecycle.status, "waiting-ci");
  assert.deepEqual(lifecycle.approved, f.accounted.approved);
  assert.deepEqual(lifecycle.consumed, f.accounted.consumed);
  for (const [id, grant] of Object.entries(f.accounted.runnerBudget.grants))
    assert.deepEqual(lifecycle.runnerBudget.grants[id], grant);
  const routes = Object.values(snapshot.state.nativeCI);
  assert.equal(routes.length, heldFailure ? 3 : 2);
  const original = routes.find(({ target }) => target.head === head);
  const successor = routes.find(({ target }) => target.head === newHead);
  assert.deepEqual(successor.publication, original.publication);
  assert.deepEqual(successor.attempts, {});
  assert.equal(successor.target.actorId, "101267861");
  assert.equal(lifecycle.runnerBudget.grants[successor.initialReview.grantId].status, "reserved");
  assert.equal(
    lifecycle.runnerBudget.grants[ci.runnerGrantId(ci.routeKey(successor.target), 1)].status,
    "reserved"
  );
  assert.equal(
    (await reserve(authorized.proof, { newBase, newHead })).replayed,
    true
  );
  if (heldFailure) {
    const competingHead = "3".repeat(40);
    parentMap.set(competingHead, [head, newBase]);
    assert.equal((await reserve(authorized.proof, { newBase, newHead: competingHead })).ok, false);
    assert.equal((await f.store.read()).ref, snapshot.ref);
  }
  const retry = require("../factory/stopped-review-retry.cjs");
  assert.equal(retry.nativeCIReady(snapshot.state, lifecycle), true);
  const noReceipt = structuredClone(snapshot.state);
  delete noReceipt.mutations[result.mutationId];
  assert.equal(retry.nativeCIReady(noReceipt, lifecycle), false);
  const resumed = await f.store.mutateLifecycle(
    {
      id: lifecycle.id,
      expectedRef: snapshot.ref,
      mutationId: "test-scoped-resume",
    },
    () => ({ lifecycle, stopped: false })
  );
  await assert.rejects(
    () =>
      f.store.mutateLifecycle(
        {
          id: lifecycle.id,
          expectedRef: resumed.ref,
          mutationId: "test-unverified-ci",
        },
        () => ({
          lifecycle: {
            ...lifecycle,
            status: "queued",
            phase: "review",
            reason: retry.queuedReason,
          },
          normalReviewCIProof: {},
        })
      ),
    /exact native CI evidence/
  );
}

test("prepares the same bot PR on a new protected base and reserves both GitHub jobs under Stop", () => reserveSuccessor(false));

test("a held executed review reserves the byte-identical next continuation and preserves every prior debit", () => reserveSuccessor(true));
