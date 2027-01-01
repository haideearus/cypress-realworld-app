const c = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const index = require("./native-ci-index.cjs");
const { ROOT } = require("./github.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { gateBlob, matchesRun, reviewJob } = require("./review-check-refresh.cjs");
const { matchesPublishedPullAuthor } = require("./factory-pr-identity.cjs");

const WORKFLOW = ".github/workflows/factory-review-status.yml";
const WORKFLOW_BLOB = "cf263abffc203782477c34ff8447dfcb36c7b7b9";
const PREVIOUS_RECOVERY_WORKFLOW_BLOB = "69591b23884d11cd5d5f60ddd613cf7a61a24084";
const RECOVERY_WORKFLOW_BLOB = "5eac69ef4c1ed594ff1eb61a520f4468e767a393";
const DURABLE_RECOVERY_WORKFLOW_BLOB = "ede8faa90b6afa2c8879a19ded30086e9ca2000b";
const PICKUP_RECOVERY_WORKFLOW_BLOB = "3f987ab884fd99a665738e5da8885401af658d04";
const SUCCESSOR_RECOVERY_WORKFLOW_BLOB = "0d088b69e9726bd9320772d7b70d5a07c491a1d5";
const TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB = "407ca057d12b3f0e13fe5b95ccb4ca1cf6ae9881";
const DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB = "a018d6c97f22649c6f09c50c9cf99746f5d49db9";
const BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB = "838b76c5b0ec3016ddda2ed8df888a45f1d257dd";
const OWNER_PR_BOOTSTRAP_REVIEW_WORKFLOW_BLOB = "c746c539a948cd50457b3b1beb0f3a6eaa0a4364";
const MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB = "8771b9fb7a197eb9d8edc6b773760075f7fd062b";
const REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB = "5966fe96def6483f723115d4ca9a77aeb09cdf4f";
const REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB = "a03e3795ef9ce80959c3720fe4c6d34c779e9a90";
const PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB = "3a579dd796caa1e9e1aa6f30c0634002eea84ef6";
const HANDOFF_REVIEW_WORKFLOW_BLOB = "86fb5053b4e3ca7f8016d2ed04fe69249ca3d23e";
const PREVIOUS_PUBLICATION_REVIEW_WORKFLOW_BLOB = "43cefc1c16d21bd62a9daae9ff4bf55dd4c40908";
const LIVE_BASE_REVIEW_WORKFLOW_BLOB = "9a0bb8311229f95d1bc8a20106b5a15dc5da9f8c";
const PUBLICATION_REVIEW_WORKFLOW_BLOB = "28634af48d68c5882d62fe70bb789696417dbe63";
const VERDICT_REVIEW_WORKFLOW_BLOB = "efcd95e7177e54631581b1d1eec7b28f72705c1d";
const RECEIPT_REVIEW_BLOB = "23dc816c76b96c9503b8cf9e08cbff2f46bcd807";
const CORRECTION_REVIEW_BLOB = "5176025306fccb15f77ec600500daefd1d003794";
const CLOSURE_REVIEW_BLOB = "69e146e37ac5db6dfa963e1cd959d97b49aabc91";
const BOUNDS_REVIEW_BLOB = "ccfaf4b4b55559e11bbccde7b548f59c3b4b41ea";
const WEEKLY_REVIEW_BLOB = "5d940665293000988aaffdf882329c04f3ed01c9";
const MEASURED_REVIEW_BLOB = "f061e3b0672fafdee259a85197b6e6baa0d3c26f";
const TERMINAL_REVIEW_BLOB = "c7f1f14a3de9816da6825d52f90a9316ebb3d42f";
const PAGINATION_REVIEW_BLOB = "4ed8019080792c9f18fec471d923e7f8088edef0";
const HANDOFF_REVIEW_455_BLOB = "9c395d88196d9985c170e46ac6bbdbb60882ad14";
const RENEW_REVIEW_WORKFLOW_BLOB = "fa08da0e213ffae429373d7619a6772365412b8a";
const REWORK_REVIEW_WORKFLOW_BLOB = "be5f3c766c18bbaca0e1a397898e5849947daded";
const DURABLE_REVIEW_WORKFLOW_BLOB = "b24c3ba8862803056aa98c19aa9f347d7c56a599";
const RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB = "7fca1f7aa4d41fdafc56930bc42e18591f386abe";
const QUALIFICATION_REVIEW_WORKFLOW_BLOB = "29f1a01c9d6ab4490122dd94498b5529dcc07c51";
const CHECKPOINT_REVIEW_WORKFLOW_BLOB = "d862f6177accb95c6d597deda7cc3f86d5376b9a";
const isManualTrialReview = (blob) =>
  blob === MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB || blob === REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB ||
  blob === REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB || blob === PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB ||
  blob === HANDOFF_REVIEW_WORKFLOW_BLOB || blob === CHECKPOINT_REVIEW_WORKFLOW_BLOB;
const protectedWorkflow = (blob) => isManualTrialReview(blob) || [PREVIOUS_PUBLICATION_REVIEW_WORKFLOW_BLOB, LIVE_BASE_REVIEW_WORKFLOW_BLOB,
  PAGINATION_REVIEW_BLOB,
  TERMINAL_REVIEW_BLOB,
  MEASURED_REVIEW_BLOB,
  WEEKLY_REVIEW_BLOB,
  RECEIPT_REVIEW_BLOB,
  CORRECTION_REVIEW_BLOB,
  CLOSURE_REVIEW_BLOB,
  BOUNDS_REVIEW_BLOB,
  HANDOFF_REVIEW_455_BLOB,
  RENEW_REVIEW_WORKFLOW_BLOB, REWORK_REVIEW_WORKFLOW_BLOB, VERDICT_REVIEW_WORKFLOW_BLOB, PUBLICATION_REVIEW_WORKFLOW_BLOB, DURABLE_REVIEW_WORKFLOW_BLOB, RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB,
  QUALIFICATION_REVIEW_WORKFLOW_BLOB, WORKFLOW_BLOB, PREVIOUS_RECOVERY_WORKFLOW_BLOB,
  RECOVERY_WORKFLOW_BLOB, DURABLE_RECOVERY_WORKFLOW_BLOB, PICKUP_RECOVERY_WORKFLOW_BLOB,
  SUCCESSOR_RECOVERY_WORKFLOW_BLOB, TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB, DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB,
  BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB, OWNER_PR_BOOTSTRAP_REVIEW_WORKFLOW_BLOB].includes(blob);
const PRE_PROTECTION_BLOB = "a24aaad3fea812d97b86d50c81604513e7d9f7e0";
const proofs = new WeakMap();
const hold = () => ({ ok: false, reason: "HOLD_NATIVE_INITIAL_REVIEW" });
const read = (api, path) => api.request("GET", ROOT + path);
const same = (left, right) => c.json(left) === c.json(right);
const grantIdFor = (key) => "native-review-initial:" + key;
const claimPathFor = (grantId) => `initial-review-protection/${c.hash(grantId)}.json`;
const identityFor = (target, key) => ({
  workflowPath: WORKFLOW,
  workflowSha: target.workflowSha,
  head: target.head,
  requestKey: grantIdFor(key),
});

function hasJobBounds(lifecycle) {
  const jobs = lifecycle.runnerBudget?.profile.jobs["review-check"];
  return (
    jobs?.length === 1 &&
    jobs[0].key === "gate" &&
    jobs[0].timeoutMinutes === 5 &&
    jobs[0].cleanupMs >= index.CI_CLEANUP_MS &&
    !jobs[0].recordsTokens
  );
}

async function reserve({ api, lifecycle, target, key }) {
  if (!hasJobBounds(lifecycle)) return { decision: hold() };
  const [baseBlob, headBlob] = await Promise.all([gateBlob(api, target.workflowSha), gateBlob(api, target.head)]);
  if (!protectedWorkflow(baseBlob) || headBlob !== baseBlob) return { decision: hold() };
  const grantId = grantIdFor(key);
  const reserved = resource.reserveStage({
    lifecycle,
    phase: "review-check",
    grantId,
    identity: identityFor(target, key),
  });
  return { ...reserved, initialReview: { grantId, workflowBlob: baseBlob } };
}

function matchingPull(route, number) {
  return (
    index.positive(number) &&
    [route.target.pullRequest, route.publicationPull, route.attempts[1]?.pullRequest].every(
      (known) => known == null || known === number
    )
  );
}

async function exactInitialRun(api, route, key, mergedProof) {
  const associatedNumber = run => (mergedProof && run?.pull_requests?.length === 0)
    ? require("./qualification-evidence.cjs").mergedAssociation(run, mergedProof, "gate")?.number
    : run?.pull_requests?.[0]?.number;
  const { target, initialReview } = route;
  const [workflow, listing, baseBlob, headBlob] = await Promise.all([
    read(api, "/actions/workflows/factory-review-status.yml"),
    read(
      api,
      `/actions/workflows/factory-review-status.yml/runs?event=pull_request&head_sha=${target.head}&per_page=100`
    ),
    gateBlob(api, target.workflowSha),
    gateBlob(api, target.head),
  ]);
  if (
    !index.positive(workflow?.id) ||
    workflow.path !== WORKFLOW ||
    workflow.state !== "active" ||
    baseBlob !== initialReview.workflowBlob ||
    headBlob !== initialReview.workflowBlob ||
    !Array.isArray(listing?.workflow_runs) ||
    listing.total_count !== listing.workflow_runs.length
  )
    return null;
  const action = target.pullRequest === null ? "opened" : "synchronize";
  const displayTitle = (number) => `Factory review PR #${number} ${target.head} ${action}`;
  const candidates = listing.workflow_runs.filter(
    (run) =>
      run?.head_sha === target.head &&
      run.head_branch === target.headBranch &&
      matchingPull(route, associatedNumber(run)) &&
      run.display_title === displayTitle(associatedNumber(run)) &&
      index.positive(run.id)
  );
  if (candidates.length !== 1) return null;
  const runId = String(candidates[0].id);
  const raw = await read(api, `/actions/runs/${runId}/attempts/1`);
  const number = associatedNumber(raw);
  if (!matchingPull(route, number) || !index.positive(raw.check_suite_id)) return null;
  const scope = {
    pullRequest: number,
    head: target.head,
    base: target.workflowSha,
    branch: target.headBranch,
    repositoryId: target.repositoryId,
    publisherId: target.actorId,
  };
  const identity = {
    ...identityFor(target, key),
    runId,
    runAttempt: 1,
    workflowId: String(workflow.id),
    checkSuiteId: String(raw.check_suite_id),
  };
  return raw.display_title === displayTitle(number) && matchesRun(raw, scope, identity, mergedProof)
    ? { raw, scope, identity, action }
    : null;
}

async function authorize({ api, store, pr, base, env }) {
  try {
    if (require("./protected-job-claim.cjs").owner(pr.user)) {
      const owner = await require("./owner-pr-protection.cjs")
        .authorizeOwnerJob({ api, store, kind: "review", env, pr, base });
      if (owner) return owner;
    }
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped || env.GITHUB_RUN_ATTEMPT !== "1") return hold();
    const key = index.routeKey({
      event: "pull_request",
      head: pr.head.sha,
      headBranch: pr.head.ref,
    });
    const route = snapshot.state.nativeCI?.[key];
    if (!route?.initialReview || route.target.workflowSha !== base) return hold();
    const { lifecycle } = await store.load(route.lifecycleId, snapshot);
    const grant = lifecycle.runnerBudget?.grants[route.initialReview.grantId];
    if (
      lifecycle.head !== pr.head.sha ||
      grant?.status !== "reserved" ||
      grant.run !== null ||
      !same(grant.identity, identityFor(route.target, key)) ||
      pr.state !== "open" ||
      pr.draft !== false ||
      pr.base?.ref !== "main" ||
      pr.base?.sha !== base ||
      pr.head?.ref !== route.target.headBranch ||
      !matchesPublishedPullAuthor(pr, route, lifecycle, snapshot.state) ||
      !publicRepository(pr.base?.repo, route.target.repositoryId) ||
      !publicRepository(pr.head?.repo, route.target.repositoryId) ||
      !c.stringMatch(c.SHA, env.GITHUB_WORKFLOW_SHA) ||
      (await gateBlob(api, env.GITHUB_WORKFLOW_SHA)) !== route.initialReview.workflowBlob
    )
      return hold();
    const exact = await exactInitialRun(api, route, key);
    const main = await read(api, "/branches/main");
    return exact?.identity.runId === env.GITHUB_RUN_ID &&
      exact.scope.pullRequest === pr.number &&
      exact.action === env.FACTORY_PR_ACTION &&
      exact.raw.status === "in_progress" &&
      main?.name === "main" &&
      main.protected === true &&
      main.commit?.sha === base &&
      (await store.read()).ref === snapshot.ref
      ? { ok: true }
      : hold();
  } catch {
    return hold();
  }
}

async function matchesClaim({ store, snapshot, route, lifecycle, exact, job }) {
  if (route.initialReview.workflowBlob === PRE_PROTECTION_BLOB) return true;
  const { grantId } = route.initialReview;
  try {
    const receipt = await store.readJson(claimPathFor(grantId), snapshot.ref);
    return (
      receipt.version === 1 &&
      receipt.grantId === grantId &&
      receipt.lifecycleId === lifecycle.id &&
      receipt.policyId === lifecycle.policyId &&
      receipt.workflowBlob === route.initialReview.workflowBlob &&
      String(receipt.jobId) === job.jobId &&
      receipt.pull === exact.scope.pullRequest &&
      Object.entries(exact.identity).every(([field, value]) => receipt[field] === value)
    );
  } catch (error) {
    // A terminal job without a runner can finish before an allocation claim exists.
    const [terminal] = job.evidence.jobs;
    return error?.status === 404 && (terminal.runnerless === true ||
      (isManualTrialReview(route.initialReview.workflowBlob) && terminal.conclusion === "skipped"));
  }
}

// The success reader has no caller-selectable outcome. A failed gate can
// release queue priority only. Never return it as an approval to merge.
function readPassedCheck(input) {
  return readSettledCheck(input, false);
}

async function settledNegativeReview({ store, api, snapshot, lifecycle }) {
  if (lifecycle.phase !== "merge" || lifecycle.dependencyOrigin || lifecycle.observationTrial ||
      !lifecycle.runnerBudget?.profile.jobs["review-check"]) return false;
  const key = index.routeKey({
    event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + lifecycle.issue,
  });
  const route = snapshot.state.nativeCI?.[key];
  if (!route?.initialReview || route.lifecycleId !== lifecycle.id ||
      route.initialReview.grantId !== grantIdFor(key) || !index.validTarget(route.target) ||
      route.target.event !== "pull_request" || index.routeKey(route.target) !== key ||
      snapshot.state.lifecycleIndex[lifecycle.id]?.digest !== c.hash(lifecycle)) return false;
  const negative = await readSettledCheck({ store, api, snapshot, key, route, lifecycle }, true);
  return Boolean(negative &&
    await require("./review-check-refresh.cjs").latestNegativeGate(api, lifecycle.head, negative) &&
    (await store.read()).ref === snapshot.ref);
}

async function readSettledCheck({ api, store, snapshot, key, route, lifecycle, mergedProof }, negative) {
  const { grantId, workflowBlob } = route.initialReview;
  const grant = lifecycle.runnerBudget?.grants[grantId];
  if (
    !protectedWorkflow(workflowBlob) ||
    grant?.phase !== "review-check" ||
    grant.status !== "settled" ||
    grant.run?.runAttempt !== 1 ||
    !same(grant.identity, identityFor(route.target, key))
  )
    return null;
  const exact = await exactInitialRun(api, route, key, mergedProof);
  const outcome = exact?.raw.conclusion;
  if (
    exact?.identity.runId !== grant.run.runId ||
    exact.raw.status !== "completed" ||
    (negative ? !["failure", "cancelled", "timed_out"].includes(outcome) : outcome !== "success")
  )
    return null;
  const job = await reviewJob(api, exact.scope, exact.identity, outcome, { mergedProof });
  if (!job || !(await matchesClaim({ store, snapshot, route, lifecycle, exact, job }))) return null;
  const verified = resource.settleGrant({ lifecycle, grantId, terminalEvidence: job.evidence });
  const current = await read(api, `/actions/runs/${grant.run.runId}`);
  return verified.settled &&
    verified.replayed &&
    matchesRun(current, exact.scope, exact.identity, mergedProof) &&
    current.status === "completed" &&
    current.conclusion === outcome
    ? {
        ...(negative ? { outcome } : {}),
        checkId: job.checkId,
        jobId: job.jobId,
        runId: exact.identity.runId,
        checkSuiteId: exact.identity.checkSuiteId,
      }
    : null;
}

async function settlementEvidence({ api, store, snapshot, key, route, lifecycle }) {
  const grant = lifecycle.runnerBudget?.grants[route.initialReview.grantId];
  if (grant?.status !== "reserved" || grant.run !== null) return null;
  const exact = await exactInitialRun(api, route, key);
  if (exact?.raw.status !== "completed") return null;
  const job = await reviewJob(api, exact.scope, exact.identity, exact.raw.conclusion,
    { allowSkipped: isManualTrialReview(route.initialReview.workflowBlob) });
  return job && await matchesClaim({ store, snapshot, route, lifecycle, exact, job }) ? job.evidence : null;
}

// Preflight can decline an ambiguous receipt without dispatching a worker.
// Only settle can mint the opaque proof, after repeating the full read.
async function canSettle(input) {
  return Boolean(await settlementEvidence(input));
}

async function settle(input) {
  try {
    const { store, snapshot, key, route, lifecycle, authorize } = input;
    const evidence = await settlementEvidence(input);
    if (!evidence) return hold();
    const proof = Object.freeze({});
    proofs.set(proof, {
      store,
      expectedRef: snapshot.ref,
      lifecycleId: lifecycle.id,
      key,
      grantId: route.initialReview.grantId,
      evidence,
      authorizeWrite: authorize,
    });
    return await store.settleInitialReviewCheck(proof);
  } catch {
    return hold();
  }
}

module.exports = {
  exactInitialRun,
  WORKFLOW,
  WORKFLOW_BLOB,
  RECOVERY_WORKFLOW_BLOB,
  DURABLE_RECOVERY_WORKFLOW_BLOB,
  PICKUP_RECOVERY_WORKFLOW_BLOB,
  SUCCESSOR_RECOVERY_WORKFLOW_BLOB,
  TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB,
  DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB,
  BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB,
  OWNER_PR_BOOTSTRAP_REVIEW_WORKFLOW_BLOB,
  MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
  REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB,
  REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB,
  PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB,
  HANDOFF_REVIEW_WORKFLOW_BLOB,
  QUALIFICATION_REVIEW_WORKFLOW_BLOB,
  RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB,
  PREVIOUS_PUBLICATION_REVIEW_WORKFLOW_BLOB, LIVE_BASE_REVIEW_WORKFLOW_BLOB, PUBLICATION_REVIEW_WORKFLOW_BLOB,
  VERDICT_REVIEW_WORKFLOW_BLOB,
  PAGINATION_REVIEW_BLOB,
  TERMINAL_REVIEW_BLOB,
  MEASURED_REVIEW_BLOB,
  WEEKLY_REVIEW_BLOB,
  RECEIPT_REVIEW_BLOB,
  CORRECTION_REVIEW_BLOB,
  CLOSURE_REVIEW_BLOB,
  BOUNDS_REVIEW_BLOB,
  HANDOFF_REVIEW_455_BLOB,
  RENEW_REVIEW_WORKFLOW_BLOB,
  REWORK_REVIEW_WORKFLOW_BLOB,
  DURABLE_REVIEW_WORKFLOW_BLOB,
  CHECKPOINT_REVIEW_WORKFLOW_BLOB,
  isManualTrialReview,
  PREVIOUS_RECOVERY_WORKFLOW_BLOB,
  protectedWorkflow,
  grantIdFor,
  claimPathFor,
  identityFor,
  hasJobBounds,
  reserve,
  authorize,
  readPassedCheck,
  settledNegativeReview,
  approveWaitingInitialReview(input) {
    return require("./initial-review-protection.cjs").protect(input, exactInitialRun);
  },
  settle,
  canSettle,
  readSettlementProof: (proof, store) => {
    const accepted = proofs.get(proof);
    return accepted?.store === store ? accepted : null;
  },
};
