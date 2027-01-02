// Owner-operated maintenance. This module cannot reserve a worker or approve a check.
const c = require("./lifecycle-contract.cjs");
const ci = require("./native-ci-index.cjs");
const resource = require("./resource-policy.cjs");
const initial = require("./initial-review-check.cjs");
const held = require("./stopped-review-retry-evidence.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { admittedTicket, isFactoryPullForIssue } = require("./factory-pr-identity.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { pendingSquashes } = require("./stop-v3.cjs");
const { waitingInitialEvidence } = require("./initial-review-protection.cjs");
const { normalReviewRoute } = require("./normal-review-context.cjs");
const { ROOT } = require("./github.cjs");
const proofs = new WeakMap();
const hold = () => ({ ok: false, reason: "HOLD_VERDICT_RETRY" });
const fields = ["issue", "pullRequest", "head", "base", "releaseRef", "reviewRunId", "ciRunId", "gateRunId"];

function validRequest(request) {
  return c.exact(request, fields) &&
    [request.issue, request.pullRequest].every(ci.positive) &&
    [request.head, request.base, request.releaseRef].every(value => c.stringMatch(c.SHA, value)) &&
    request.head !== request.base &&
    [request.reviewRunId, request.ciRunId, request.gateRunId].every(ci.numericId);
}

function sameHeadRoute(state, lifecycle) {
  const route = normalReviewRoute(state, lifecycle);
  if (!route || route.reviewRetry) return null;
  // normalReviewRoute verifies the pinned repair plan, original publication,
  // criteria and correction receipt. A matching workflow pair alone is insufficient.
  if (route.correction) {
    return route.target.workflowBlob === ci.CORRECTION_CI_BLOB &&
      route.initialReview?.workflowBlob === initial.CORRECTION_REVIEW_BLOB &&
      route.target.pullRequest === route.attempts[1]?.pullRequest ? route : null;
  }
  return route.target.workflowBlob === ci.PUBLICATION_CI_WORKFLOW_BLOB &&
    route.initialReview?.workflowBlob === initial.PUBLICATION_REVIEW_WORKFLOW_BLOB ? route : null;
}

async function observe(store, request) {
  const { api } = store;
  if (!owner(await api.authenticatedUser())) return null;
  const snapshot = await store.read();
  const { state } = snapshot;
  const { issue, pullRequest, head, base, releaseRef, reviewRunId, ciRunId, gateRunId } = request;
  if (snapshot.legacy || !state.stopped || state.stageIntent || state.meteredCompletion ||
      Object.keys(state.activeTickets).length || pendingSquashes(state)) return null;
  const lifecycleId = state.sources["issue:" + issue];
  const result = await held.readHeldReviewRetryEvidence({
    store, api, lifecycleId, releaseRef, requireVerdictFailure: true,
  });
  const evidence = result.ok && held.heldReviewRetryEvidence(result.proof, store);
  if (!evidence || evidence.ref !== snapshot.ref || evidence.head !== head ||
      evidence.base !== base || evidence.pullRequest !== pullRequest ||
      evidence.run.runId !== reviewRunId || !c.stringMatch(c.DIGEST, evidence.failureUsageDigest))
    return null;

  const { lifecycle } = await store.load(lifecycleId, snapshot);
  const route = sameHeadRoute(state, lifecycle);
  const grants = lifecycle.runnerBudget.grants;
  const metered = evidence.observerReceipts
    ? route?.correction && require("./correction-observer-charge.cjs").withCharge(lifecycle, evidence)
    : lifecycle;
  if (!metered) return null;
  const remaining = resource.availableClaudeUsage(metered.runnerBudget, "review");
  if (!admittedTicket(lifecycle, state) || lifecycle.issue !== issue ||
      resource.selectProfile("ticket").digest !== lifecycle.policyId ||
      !route || !c.exact(route.attempts, ["1"]) || route.attempts[1].runId !== ciRunId ||
      Object.values(grants).filter(g => g.phase === "review").length !== 1 ||
      !Number.isSafeInteger(remaining) || remaining < 1 ||
      resource.available(lifecycle, "review") <
        resource.stageRunnerMs(lifecycle, "review") + resource.stageRunnerMs(lifecycle, "completion"))
    return null;

  const key = ci.routeKey(route.target);
  const gateId = initial.grantIdFor(key);
  const gate = grants[gateId];
  if (route.initialReview.grantId !== gateId || gate?.phase !== "review-check" ||
      gate.status !== "reserved" || gate.run !== null ||
      c.json(gate.identity) !== c.json(initial.identityFor(route.target, key)) ||
      Object.entries(grants).some(([id, grant]) => id !== gateId && grant.status !== "settled"))
    return null;

  const read = suffix => api.request("GET", ROOT + suffix);
  const [checked, waiting, review, pr, main, ticket] = await Promise.all([
    require("./ci-admission.cjs").readLatestSettledCI({
      api, store, snapshot, route, key, lifecycle, requireSuccess: true,
    }),
    waitingInitialEvidence(api, route, key, gateRunId),
    read("/actions/runs/" + reviewRunId),
    read("/pulls/" + pullRequest),
    read("/branches/main"),
    read("/issues/" + issue),
  ]);
  if (!checked.ok || checked.run.runId !== ciRunId || checked.run.runAttempt !== 1 ||
      checked.run.head !== head || !c.stringMatch(c.DIGEST, checked.terminalDigest) ||
      waiting?.pullRequest !== pullRequest ||
      review?.id !== Number(reviewRunId) || review.run_attempt !== 1 ||
      review.head_sha !== base || review.status !== "completed" || review.conclusion !== "failure" ||
      main?.name !== "main" || main.protected !== true || main.commit?.sha !== base ||
      pr?.number !== pullRequest || pr.merged !== false || pr.draft !== false || pr.state !== "open" ||
      pr.head?.sha !== head || pr.head.ref !== route.target.headBranch ||
      pr.base?.ref !== "main" || pr.base.sha !== base ||
      !publicRepository(pr.head.repo, route.target.repositoryId) ||
      !publicRepository(pr.base.repo, route.target.repositoryId) ||
      !isFactoryPullForIssue(pr, lifecycle.issue) ||
      !owner(ticket?.user) ||
      !(await require("./feature-origin.cjs").acceptedTicketIssue({
        api, store, lifecycle, issue: ticket, readyOwner: true,
      })) ||
      (await store.read()).ref !== snapshot.ref)
    return null;
  return { ...evidence, ciRunId, gateRunId, waiting, remaining, ciDigest: checked.terminalDigest };
}

async function inspectVerdictRetry(store, input) {
  try {
    const request = structuredClone(input);
    if (!validRequest(request)) return hold();
    const evidence = await observe(store, request);
    if (!evidence) return hold();
    const confirmation = c.hash(evidence);
    const proof = Object.freeze({});
    proofs.set(proof, { store, request, evidence, confirmation });
    return { ok: true, proof, confirmation, remaining: evidence.remaining, ref: evidence.ref };
  } catch {
    return hold();
  }
}

function verifiedVerdictRetry(store, proof, confirmation) {
  const entry = proofs.get(proof);
  if (!entry || entry.store !== store || entry.confirmation !== confirmation) return null;
  return {
    evidence: structuredClone(entry.evidence),
    async checkRetrySource() {
      const current = await observe(store, entry.request);
      if (!current || c.hash(current) !== confirmation)
        c.fail("Verdict retry evidence changed", "HOLD_VERDICT_RETRY");
    },
  };
}

function command(args, env) {
  const [ticket, pull, head, base, releaseRef, reviewRunId, ciRunId, gateRunId, flag, digest] = args;
  const request = { issue: Number(ticket), pullRequest: Number(pull), head, base, releaseRef,
    reviewRunId, ciRunId, gateRunId };
  if (env.GITHUB_ACTIONS || env.GITHUB_RUN_ID || env.CI ||
      ![ticket, pull].every(ci.numericId) || !validRequest(request) ||
      (args.length !== 8 && !(args.length === 10 && flag === "--execute" && c.stringMatch(c.DIGEST, digest))))
    throw Error("Invalid local verdict retry request");
  return { request, confirmation: digest };
}

async function main() {
  const { request, confirmation } = command(process.argv.slice(2), process.env);
  const { GitHub, localGitHubToken, authenticatedUser } = require("./github.cjs");
  const token = localGitHubToken();
  const client = new GitHub({ token, retryReads: true });
  const writeEnabled = Boolean(confirmation);
  const api = require("./pr-protection-host.cjs").ledgerApi(client, writeEnabled);
  api.authenticatedUser = () => authenticatedUser(token);
  api.readJobLog = id => client.readJobLog(id);
  const { LifecycleStore } = require("./lifecycle-store.cjs");
  const store = new LifecycleStore(api, { writeEnabled });
  const inspection = await inspectVerdictRetry(store, request);
  if (!inspection.ok) throw Error("Evidence unavailable");
  if (!writeEnabled)
    return { preview: true, request, ref: inspection.ref, confirmation: inspection.confirmation,
      remaining: inspection.remaining };
  const saved = await store.queueVerdictRetry(inspection.proof, confirmation);
  if (!saved.ok) throw Error("Not queued");
  return { preview: false, queued: true, request, mutationId: saved.mutationId, ref: saved.ref };
}

if (require.main === module)
  main().then(result => console.log(JSON.stringify(result, null, 2))).catch(() => {
    console.error("Verdict retry held. Check the stopped ledger, original review, usage, current PR and CI.");
    process.exitCode = 1;
  });

module.exports = { sameHeadRoute, inspectVerdictRetry, verifiedVerdictRetry, command };
