const { appendFileSync, readFileSync } = require("node:fs");
const c = require("./lifecycle-contract.cjs");
const { GitHub, ROOT } = require("./github.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { CI_WORKFLOW, COMBINED_CI_WORKFLOW_BLOB, CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB,
  CI_CLEANUP_MS, numericId, positive, PICKUP_CI_WORKFLOW_BLOB, SUCCESSOR_CI_WORKFLOW_BLOB,
  TRIAGE_RECOVERY_CI_WORKFLOW_BLOB, DURABLE_APPROVAL_CI_WORKFLOW_BLOB,
  DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB, BUDGET_RELEASE_CI_WORKFLOW_BLOB } = require("./native-ci-index.cjs");
const { RECOVERY_WORKFLOW_BLOB, PREVIOUS_RECOVERY_WORKFLOW_BLOB,
  DURABLE_RECOVERY_WORKFLOW_BLOB, PICKUP_RECOVERY_WORKFLOW_BLOB, SUCCESSOR_RECOVERY_WORKFLOW_BLOB,
  TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB, DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB,
  BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB } = require("./initial-review-check.cjs");

const BASE = "098d90f93a3d4accde8230f0b507fa162a94177b";
const BRANCH = "codex/factory-main-verify-recovery";
const FOLLOW_UP_BASE = "19f0762226b6f3b465433b5912f9209441b1001c";
const FOLLOW_UP_BRANCH = "codex/factory-cancelled-job-accounting";
const DURABLE_BASE = "1a9ad1000953702554603f88e988a7bea0689934";
const DURABLE_BRANCH = "codex/factory-durable-main-retry";
const PICKUP_BASE = "bdd7c09ff3bda8a58f58d56c1cecd97218555fee";
const PICKUP_BRANCH = "codex/factory-pickup-selector";
const SUCCESSOR_BASE = "6f3717add166a7ffad5335a2c0fd6d2b3e7e0dfd";
const SUCCESSOR_BRANCH = "codex/factory-unarmed-triage";
const TRIAGE_RECOVERY_BASE = "89ec8f58145f301054a05d050dbe39ed3ac83b6e";
const TRIAGE_RECOVERY_BRANCH = "codex/factory-triage-recovery";
const DURABLE_APPROVAL_BASE = "cad9a78e4a2f8fd3c47f6b073f7acd8759696f96";
const DURABLE_APPROVAL_BRANCH = "codex/factory-durable-approval";
const BUDGET_RELEASE_BASE = "31456111e31030e7d982c8e8da6fbe9656aa16f5";
const BUDGET_RELEASE_BRANCH = "codex/factory-claude-run-budget";
const DURABLE_APPROVAL_FAILED_PLAN_DIGEST = "f00c1eec3d454f1e016c1506afa58ba840cbda4488a2f59b9d602907960c8b9e";
const DURABLE_APPROVAL_RETRY_MAIN_MINUTES = 45;
const frozenClaim = {
  ref: "a5f577854ff7d5f6b27c6f20e7e8106aaa2bfbfd",
  lifecycleId: "lc-7c26c53c5da3b847c05c6116bef6e347853570385f3fb6f0aa53a680b7b1a1e9",
  digest: "56f637030febe8d4eb064ce7554d5248b225bbcfa74ec32ebe116221aa944076",
  mutationDigest: "0ca75d66c30885fcfead445509d79d53287d7f7e77201178af5a0773977e4cad",
  stageGrantId: "pickup:05974464254c8a32cbef31c4512247ebbce21673e329b00b645cb6fb4bb09d89",
  companionGrantId: "completion:0e93c1f929ca4ce554fb5f756f7fe2fc938d54b72215c90956fcdb860d39747e",
};
const frozenTriageFailure = Object.freeze({
  ref: "f64dbc1169e936256f451fa3f83c0da8b887f172",
  lifecycleId: frozenClaim.lifecycleId,
  digest: "d0b294c8b04b99cf9005d9eb33441b5dbc130e87c7ca8000c9ed4fdfe78670c1",
  ownerDigest: "4ed57534da1b686cbdf7d43d73cda9e6fe70155d484bd294bed132fbf1fca075",
  runId: "48599616214",
  stageGrantId: "pickup:c4056c9c7407b87e20ae13df3f999e72ec3b0a044a96991e22bdd7fde02487e1",
  settledCompanionGrantId: "completion:8898e75e9ad354f2463074d3030a6c70bb4ce2946deec9bbd8163de40de31c26",
  companionGrantId: "completion:c3744ed3a95d9e8b28dad1caa48aa497bdd6f55ca2a7e8e07d73ca2becfd8f64",
  stageTimingDigest: "669aa7622c991e20df02943061c270fcad2168a30b469827a44cb5adae87524a",
  completionSettlementDigest: "e5101cc1478910eb53ccbfe9967542b2b27294f244b0229c2306360e3ec15472",
  completionRetryDigest: "9fe67d551a6c5e66391b07a6abb15746124c48e0fc772ce59d188a321d3ef229",
});
const frozenCompletedTriage = Object.freeze({
  ref: "8c029871d5ad076c3109ef5073960f0e408324f1",
  lifecycleId: frozenClaim.lifecycleId,
  digest: "68f1e63f18fce1f3c7b1e149b5bc143a6d4061d76a37ab02dcda14837314ff4e",
  releaseId: "stage-release:4a281a6773df5a9f7f13d4859137d8616d2893c25a73844d8465fcfee2da7f3c",
  releaseDigest: "7f5af38dcf256acdd19bf008ae38de3e759791939aec8a97bd68ab8b32e670d8",
  transferId: "failed-triage-recovery:7e5a5dbbf793d6c890e2002e70a999da84f4d468086e88a9a641f50b31a6bf18",
  transferDigest: "499314febf0dfe1639900280a38f2316c88d7ed825d71e15072d16d30c9cc182",
});
const OWNER_ID = 101267861;
const REPO_ID = 1453935262;
const CODEX_REVIEW_APP_ID = 6022589;
const CODEX_EVIDENCE_CHECK = "Factory bootstrap independent review";
const FIRST_CI_WORKFLOW_BLOB = "ec8bd4044e49c0dd21da55560babafcffc7cfcf1";
const PREVIOUS_COMBINED_CI_WORKFLOW_BLOB = "18d4e600db1b071e13c3e0326aa4c822e4976602";
const RETRY_VERIFY_MINUTES = 44;
const FOLLOW_UP_VERIFY_MINUTES = 30;
const roles = Object.freeze({
  verify: { workflow: CI_WORKFLOW, workflowId: 414781558, job: "verify", key: "verify",
    environment: "factory-pr-quota-ci-verify", timeoutMinutes: 57 },
  review: { workflow: ".github/workflows/factory-review-status.yml", workflowId: 417149120,
    job: "Factory review gate", key: "gate", environment: "factory-pr-quota-review-status", timeoutMinutes: 5 },
});
const required = {
  verify: [
    "Verify the live ledger before running candidate code", "Require current runner-time admission",
    "Smoke-test actual discovery image and browser login without AI", "API and browser regression tests without cloud recording",
  ],
  review: ["Verify the exact recovery PR's native CI and independent review"],
};
const runnerMs = role => role.timeoutMinutes * 60_000 + CI_CLEANUP_MS;
const CAP_MS = Object.values(roles).reduce((sum, role) => sum + runnerMs(role), 0);
const RETRY_CAP_MS = runnerMs({ timeoutMinutes: RETRY_VERIFY_MINUTES }) + runnerMs(roles.review);
const FOLLOW_UP_CAP_MS = runnerMs({ timeoutMinutes: FOLLOW_UP_VERIFY_MINUTES }) + runnerMs(roles.review);
const PICKUP_TOTAL_CAP_MS = FOLLOW_UP_CAP_MS + runnerMs(roles.verify);
const reservationPath = "first-main-qualification/" + BASE + ".json";
const failedPath = "first-main-qualification/failed-" + BASE + ".json";
const retryPath = "first-main-qualification/retry-" + BASE + ".json";
const followUpPath = "first-main-qualification/" + FOLLOW_UP_BASE + ".json";
const durablePath = "first-main-qualification/" + DURABLE_BASE + ".json";
const pickupPath = "first-main-qualification/" + PICKUP_BASE + ".json";
const pickupFailedPath = "first-main-qualification/failed-" + PICKUP_BASE + ".json";
const pickupRetryPath = "first-main-qualification/retry-" + PICKUP_BASE + ".json";
const successorPath = "first-main-qualification/" + SUCCESSOR_BASE + ".json";
const triageRecoveryPath = "first-main-qualification/" + TRIAGE_RECOVERY_BASE + ".json";
const durableApprovalPath = "first-main-qualification/" + DURABLE_APPROVAL_BASE + ".json";
const durableApprovalFailedPath = "first-main-qualification/failed-" + DURABLE_APPROVAL_BASE + ".json";
const durableApprovalRetryPath = "first-main-qualification/retry-" + DURABLE_APPROVAL_BASE + ".json";
const budgetReleasePath = "first-main-qualification/" + BUDGET_RELEASE_BASE + ".json";
const budgetReleaseFailedPath = "first-main-qualification/failed-" + BUDGET_RELEASE_BASE + ".json";
const qualificationTerminalPath = base => "first-main-qualification/terminal-" + base + ".json";
const claimPath = (role, id) => "first-main-qualification/" + role + "-" + id + ".json";
const planRole = (plan, kind) => kind === "verify" && [2, 3, 4, 5, 6, 7, 8, 9, 10, 11].includes(plan.version) ?
  { ...roles.verify, timeoutMinutes: plan.version === 2 ? RETRY_VERIFY_MINUTES : FOLLOW_UP_VERIFY_MINUTES } : roles[kind];
const branchFor = base => ({ [BASE]: BRANCH, [FOLLOW_UP_BASE]: FOLLOW_UP_BRANCH, [DURABLE_BASE]: DURABLE_BRANCH,
  [PICKUP_BASE]: PICKUP_BRANCH, [SUCCESSOR_BASE]: SUCCESSOR_BRANCH, [TRIAGE_RECOVERY_BASE]: TRIAGE_RECOVERY_BRANCH,
  [DURABLE_APPROVAL_BASE]: DURABLE_APPROVAL_BRANCH, [BUDGET_RELEASE_BASE]: BUDGET_RELEASE_BRANCH })[base];
const settings = {
  FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "false",
  FACTORY_AUTOMATION_ENABLED: "false", FACTORY_AUTOMERGE_ENABLED: "false", FACTORY_DEPLOYMENT_HOLD: "true",
};
const sha = value => c.stringMatch(c.SHA, value);
const digest = value => c.stringMatch(c.DIGEST, value);
const owner = actor => actor?.id === OWNER_ID && actor.login === OWNER && actor.type === "User";
const publicRepo = repo => repo?.id === REPO_ID && repo.full_name === REPOSITORY && repo.private === false;
const hold = reason => ({ ok: false, reason });
const standardRunner = job => positive(job.runner_id) && job.runner_group_id === 0 &&
  job.runner_group_name === "GitHub Actions";

function frozenTriageFailureCurrent(state) {
  const frozen = frozenTriageFailure;
  const { lifecycleId, stageGrantId, companionGrantId, settledCompanionGrantId } = frozen;
  const owner = state.activeTickets?.[lifecycleId];
  const index = state.lifecycleIndex?.[lifecycleId];
  if (state.version !== 3 || state.stopped !== false || state.stageIntent !== null ||
      state.sources?.["issue:373"] !== lifecycleId || index?.path !== "lifecycles/" + lifecycleId + ".json" ||
      index.digest !== frozen.digest || Object.keys(state.activeTickets).length !== 1 ||
      owner?.runId !== frozen.runId || c.hash(owner) !== frozen.ownerDigest ||
      c.json(state.meteredCompletion) !== c.json({
        lifecycleId, stageGrantId, grantId: companionGrantId, dispatch: null, attempt: 2,
      })) return false;
  return [
    ["stage-timing:" + c.hash(stageGrantId), frozen.stageTimingDigest],
    ["completion-settle:" + c.hash(settledCompanionGrantId), frozen.completionSettlementDigest],
    ["completion-retry:" + c.hash(settledCompanionGrantId), frozen.completionRetryDigest],
  ].every(([key, digest]) => immutableUpdatePointer(state, lifecycleId, key, digest));
}

function immutableUpdatePointer(state, lifecycleId, key, digest) {
  const pointer = state.mutations?.[key];
  return pointer?.digest === digest && pointer.lifecycleId === lifecycleId &&
    pointer.operation === "update" && pointer.path === "mutations/" + c.hash(key) + ".json";
}

function completedTriageCurrent(state) {
  const { lifecycleId, digest, releaseId, releaseDigest, transferId, transferDigest } = frozenCompletedTriage;
  const index = state.lifecycleIndex?.[lifecycleId];
  return state.version === 3 && state.stopped === false && state.stageIntent === null &&
    !Object.hasOwn(state, "meteredCompletion") && state.sources?.["issue:373"] === lifecycleId &&
    index?.digest === digest && index.path === "lifecycles/" + lifecycleId + ".json" &&
    immutableUpdatePointer(state, lifecycleId, releaseId, releaseDigest) &&
    immutableUpdatePointer(state, lifecycleId, transferId, transferDigest);
}

function qualificationQuiescent(snapshot, base) {
  const { state } = snapshot;
  if (snapshot.legacy) return false;
  if (base === TRIAGE_RECOVERY_BASE) return frozenTriageFailureCurrent(state);
  if (Object.keys(state.activeTickets).length) return false;
  if (base === DURABLE_APPROVAL_BASE) return completedTriageCurrent(state);
  if (base !== SUCCESSOR_BASE) return state.stopped === true && !state.stageIntent && !state.meteredCompletion;
  const { lifecycleId, digest, mutationDigest, stageGrantId, companionGrantId } = frozenClaim;
  const claim = state.mutations?.["stage-claim:" + c.hash(stageGrantId)];
  return state.stopped === false && state.sources?.["issue:373"] === lifecycleId && state.lifecycleIndex?.[lifecycleId]?.digest === digest &&
    claim?.digest === mutationDigest && claim.lifecycleId === lifecycleId && claim.operation === "update" &&
    c.json(state.stageIntent) === c.json({ lifecycleId, phase: "triage", grantId: stageGrantId }) &&
    c.json(state.meteredCompletion) === c.json({ lifecycleId, stageGrantId, grantId: companionGrantId, dispatch: null }) &&
    !state.mutations["stage-dispatch:" + c.hash(stageGrantId)];
}

function matchesPull(pull, expected) {
  const base = expected.base ?? BASE;
  return pull?.number === expected.pull && pull.state === "open" && pull.draft === false && owner(pull.user) &&
    pull.head?.ref === branchFor(base) && pull.head.sha === expected.head && publicRepo(pull.head.repo) &&
    pull.base?.ref === "main" && pull.base.sha === base && publicRepo(pull.base.repo);
}

function matchesRun(run, id, expected, role, complete = false) {
  const status = complete === "waiting" ? run?.status === "waiting" && run.conclusion === null :
    complete ? run?.status === "completed" && run.conclusion === (complete === true ? "success" : complete) :
      run?.status === "in_progress" && run.conclusion === null;
  const pull = run?.pull_requests?.[0];
  const base = expected.base ?? BASE;
  const branch = branchFor(base);
  return run?.id === Number(id) && run.run_attempt === 1 && run.workflow_id === role.workflowId &&
    [role.workflow, role.workflow + "@refs/pull/" + expected.pull + "/merge",
      role.workflow + "@refs/heads/" + branch].includes(run.path) &&
    run.event === "pull_request" && run.head_branch === branch && run.head_sha === expected.head &&
    owner(run.actor) && owner(run.triggering_actor) && publicRepo(run.repository) && publicRepo(run.head_repository) &&
    Array.isArray(run.pull_requests) && run.pull_requests.length === 1 &&
    pull?.number === expected.pull && pull.head?.sha === expected.head &&
    pull.head.ref === branch && pull.head.repo?.id === REPO_ID && pull.base?.sha === base &&
    pull.base.ref === "main" && pull.base.repo?.id === REPO_ID &&
    status;
}

function validPlan(plan, now = -Infinity) {
  const retry = plan?.version === 2;
  const followUp = plan?.version === 3;
  const durable = plan?.version === 4;
  const pickupRetry = plan?.version === 6;
  const pickup = plan?.version === 5 || pickupRetry;
  const durableApprovalRetry = plan?.version === 10;
  const durableApproval = plan?.version === 9 || durableApprovalRetry;
  const triageRecovery = plan?.version === 8;
  const successor = plan?.version === 7;
  const budgetRelease = plan?.version === 11;
  const hasFailed = retry || pickupRetry || durableApprovalRetry;
  return c.exact(plan, ["version", "pull", "base", "head", "merge", "tree", "workflows", "runs",
    "approvedRunnerMs", "reviewDigest", "expiresAt", ...(hasFailed ? ["failedDigest"] : [])]) &&
    (hasFailed ? digest(plan.failedDigest) : plan.version === 1 || followUp || durable || pickup || successor || triageRecovery || durableApproval || budgetRelease) && positive(plan.pull) &&
    (!durableApprovalRetry || plan.pull === 400) &&
    plan.base === (budgetRelease ? BUDGET_RELEASE_BASE : durableApproval ? DURABLE_APPROVAL_BASE : triageRecovery ? TRIAGE_RECOVERY_BASE : successor ? SUCCESSOR_BASE : pickup ? PICKUP_BASE : durable ? DURABLE_BASE : followUp ? FOLLOW_UP_BASE : BASE) &&
    sha(plan.head) && sha(plan.merge) && sha(plan.tree) && plan.head !== plan.merge &&
    c.exact(plan.workflows, ["verify", "review"]) &&
    plan.workflows.verify === (budgetRelease ? BUDGET_RELEASE_CI_WORKFLOW_BLOB : durableApprovalRetry ? DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB : durableApproval ? DURABLE_APPROVAL_CI_WORKFLOW_BLOB : triageRecovery ? TRIAGE_RECOVERY_CI_WORKFLOW_BLOB : successor ? SUCCESSOR_CI_WORKFLOW_BLOB : pickup ? PICKUP_CI_WORKFLOW_BLOB : durable ? COMBINED_CI_WORKFLOW_BLOB : followUp ? CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB :
      retry ? PREVIOUS_COMBINED_CI_WORKFLOW_BLOB : FIRST_CI_WORKFLOW_BLOB) &&
    plan.workflows.review === (budgetRelease ? BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB : durableApproval ? DURABLE_APPROVAL_REVIEW_WORKFLOW_BLOB : triageRecovery ? TRIAGE_RECOVERY_REVIEW_WORKFLOW_BLOB : successor ? SUCCESSOR_RECOVERY_WORKFLOW_BLOB : pickup ? PICKUP_RECOVERY_WORKFLOW_BLOB : durable ? DURABLE_RECOVERY_WORKFLOW_BLOB :
      followUp ? RECOVERY_WORKFLOW_BLOB : PREVIOUS_RECOVERY_WORKFLOW_BLOB) &&
    c.exact(plan.runs, ["verify", "review"]) && Object.values(plan.runs).every(numericId) &&
    plan.runs.verify !== plan.runs.review &&
    plan.approvedRunnerMs === (followUp || durable || pickup || successor || triageRecovery || durableApproval || budgetRelease ? FOLLOW_UP_CAP_MS : retry ? RETRY_CAP_MS : CAP_MS) && digest(plan.reviewDigest) &&
    c.isCanonicalDate(plan.expiresAt) && Date.parse(plan.expiresAt) > now;
}

function validRetry(plan, first, failed, now) {
  return validPlan(plan, now) && plan.version === 2 && validPlan(first) && first.version === 1 &&
    failed?.version === 1 && failed.planDigest === c.hash(first) && failed.pull === first.pull && failed.head === first.head &&
    positive(failed.actualRunnerMs) && failed.actualRunnerMs === failed.verify?.runnerMs &&
    failed.verify.runId === first.runs.verify && failed.review?.runnerMs === 0 && failed.review.runId === first.runs.review &&
    digest(failed.verify.evidenceDigest) && digest(failed.review.evidenceDigest) &&
    c.hash(failed) === plan.failedDigest && failed.actualRunnerMs + plan.approvedRunnerMs <= first.approvedRunnerMs &&
    plan.pull === first.pull && plan.head !== first.head && plan.merge !== first.merge && plan.tree !== first.tree &&
    Object.values(plan.runs).every(id => !Object.values(first.runs).includes(id));
}

function boundedNewHead(plan, first, failed, extraReserveMs) {
  return c.exact(failed, ["version", "planDigest", "pull", "head", "actualRunnerMs", "verify", "review"]) &&
    failed.version === 1 && failed.planDigest === c.hash(first) && failed.pull === first.pull && failed.head === first.head &&
    c.exact(failed.verify, ["runId", "runAttempt", "checkSuiteId", "jobId", "runnerMs", "evidenceDigest"]) &&
    c.exact(failed.review, ["runId", "jobId", "runnerMs", "evidenceDigest"]) &&
    positive(failed.actualRunnerMs) && failed.actualRunnerMs === failed.verify.runnerMs &&
    failed.actualRunnerMs <= runnerMs(planRole(first, "verify")) &&
    failed.verify.runId === first.runs.verify && failed.verify.runAttempt === 1 && positive(failed.verify.checkSuiteId) &&
    failed.review.runnerMs === 0 && failed.review.runId === first.runs.review &&
    [failed.verify.jobId, failed.review.jobId].every(positive) && failed.verify.jobId !== failed.review.jobId &&
    digest(failed.verify.evidenceDigest) && digest(failed.review.evidenceDigest) && c.hash(failed) === plan.failedDigest &&
    failed.actualRunnerMs + plan.approvedRunnerMs + extraReserveMs <= PICKUP_TOTAL_CAP_MS &&
    plan.pull === first.pull && plan.head !== first.head && plan.merge !== first.merge && plan.tree !== first.tree &&
    Object.values(plan.runs).every(id => !Object.values(first.runs).includes(id));
}

function validPickupRetry(plan, first, failed, now) {
  return validPlan(plan, now) && plan.version === 6 && validPlan(first) && first.version === 5 &&
    boundedNewHead(plan, first, failed, 0);
}

function validDurableApprovalRetry(plan, first, failed, now) {
  return validPlan(plan, now) && plan.version === 10 && validPlan(first) && first.version === 9 &&
    c.hash(first) === DURABLE_APPROVAL_FAILED_PLAN_DIGEST &&
    boundedNewHead(plan, first, failed, runnerMs({ timeoutMinutes: DURABLE_APPROVAL_RETRY_MAIN_MINUTES }));
}

async function optionalRecord(store, path, ref) {
  try { return await store.readJson(path, ref); }
  catch (error) { if (error?.status !== 404) throw error; }
  return null;
}

async function followUpFunds(store, ref) {
  const prior = await store.readJson(qualificationTerminalPath(BASE), ref,
    "7d37955f4789409891ec9db51c37cd953a1aea3be42fd4886ce562c567e59cee");
  return prior.pull === 394 && prior.wholeRunnerCapMs === CAP_MS && positive(prior.wholeActualRunnerMs) &&
    prior.wholeActualRunnerMs + FOLLOW_UP_CAP_MS <= CAP_MS;
}

async function durableQualificationAllowed(store, ref) {
  const prior = await store.readJson(qualificationTerminalPath(FOLLOW_UP_BASE), ref,
    "34f137ada76804a623f3d212fdbaefb3582556a9609fed3ebe7fab4202731d4f");
  return prior.pull === 395 && prior.wholeRunnerCapMs === CAP_MS && positive(prior.wholeActualRunnerMs) &&
    prior.wholeActualRunnerMs <= CAP_MS;
}

async function loadQualification(store, ref, now, { base, planDigest } = {}) {
  if (base === DURABLE_APPROVAL_BASE || (base === undefined && planDigest)) {
    const first = await optionalRecord(store, durableApprovalPath, ref);
    const retry = first && await optionalRecord(store, durableApprovalRetryPath, ref);
    const selected = row => row && (planDigest === undefined || planDigest === c.hash(row));
    if (base === DURABLE_APPROVAL_BASE || (first && selected(first)) || (retry && selected(retry))) {
      const failed = first && await optionalRecord(store, durableApprovalFailedPath, ref);
      if (failed) return validDurableApprovalRetry(retry, first, failed, now) && selected(retry) ? retry : null;
      return validPlan(first, now) && first.version === 9 && !retry && selected(first) ? first : null;
    }
  }
  for (const [qualifiedBase, path, version] of [
    [BUDGET_RELEASE_BASE, budgetReleasePath, 11],
    [TRIAGE_RECOVERY_BASE, triageRecoveryPath, 8],
    [SUCCESSOR_BASE, successorPath, 7],
  ]) {
    if (base !== qualifiedBase && (base !== undefined || !planDigest)) continue;
    const plan = await optionalRecord(store, path, ref);
    if (base === qualifiedBase || (plan && planDigest === c.hash(plan))) {
      if (version === 11 && await optionalRecord(store, budgetReleaseFailedPath, ref)) return null;
      return validPlan(plan, now) && plan.version === version &&
        (planDigest === undefined || planDigest === c.hash(plan)) ? plan : null;
    }
  }
  const pickup = await optionalRecord(store, pickupPath, ref);
  const pickupRetry = pickup && await optionalRecord(store, pickupRetryPath, ref);
  if (base === PICKUP_BASE || (pickup && planDigest === c.hash(pickup)) || (pickupRetry && planDigest === c.hash(pickupRetry))) {
    const failed = await optionalRecord(store, pickupFailedPath, ref);
    if (!failed) return validPlan(pickup, now) && pickup.version === 5 && !pickupRetry &&
      (planDigest === undefined || planDigest === c.hash(pickup)) ? pickup : null;
    return validPickupRetry(pickupRetry, pickup, failed, now) &&
      (planDigest === undefined || planDigest === c.hash(pickupRetry)) ? pickupRetry : null;
  }
  const durable = await optionalRecord(store, durablePath, ref);
  if (base === DURABLE_BASE || (durable && planDigest === c.hash(durable))) {
    return validPlan(durable, now) && durable.version === 4 && await durableQualificationAllowed(store, ref) ? durable : null;
  }
  const followUp = await optionalRecord(store, followUpPath, ref);
  if (base === FOLLOW_UP_BASE || (followUp && planDigest === c.hash(followUp))) {
    return validPlan(followUp, now) && followUp.version === 3 && await followUpFunds(store, ref) ? followUp : null;
  }
  const first = await store.readJson(reservationPath, ref);
  const failed = await optionalRecord(store, failedPath, ref);
  if (!failed) return validPlan(first, now) && first.version === 1 ? first : null;
  const retry = await optionalRecord(store, retryPath, ref);
  return validRetry(retry, first, failed, now) ? retry : null;
}

function reviewMatches(review, plan, now) {
  return c.exact(review, ["version", "outcome", "pull", "base", "head", "tree", "provider", "reviewId", "reviewerId",
    "reviewer", "reviewedAt", "evidenceDigest"]) &&
    review.version === 1 && review.outcome === "passed" && review.pull === plan.pull &&
    review.base === plan.base && review.head === plan.head && review.tree === plan.tree &&
    positive(review.reviewId) && positive(review.reviewerId) && review.reviewerId !== OWNER_ID &&
    (review.provider === "codex-check" || (![5, 6, 7, 8, 9, 11].includes(plan.version) && review.provider === "github-review")) &&
    typeof review.reviewer === "string" && review.reviewer.trim() === review.reviewer &&
    review.reviewer.length > 0 && review.reviewer.length <= 160 && review.reviewer !== OWNER &&
    c.isCanonicalDate(review.reviewedAt) && Date.parse(review.reviewedAt) <= now &&
    Date.parse(review.reviewedAt) < Date.parse(plan.expiresAt) &&
    digest(review.evidenceDigest);
}

async function independentReviewMatches(get, review, plan, now) {
  if (!reviewMatches(review, plan, now)) return false;
  if (review.provider === "codex-check") {
    const raw = await get("/check-runs/" + review.reviewId);
    const subject = c.hash({ pull: plan.pull, base: plan.base, head: plan.head, tree: plan.tree });
    if (review.reviewerId !== CODEX_REVIEW_APP_ID || raw?.app?.id !== CODEX_REVIEW_APP_ID ||
        raw.id !== review.reviewId || raw.head_sha !== plan.head || raw.name !== CODEX_EVIDENCE_CHECK ||
        raw.status !== "completed" || raw.conclusion !== "success" ||
        raw.external_id !== "factory-recovery:" + subject || Date.parse(raw.completed_at) !== Date.parse(review.reviewedAt))
      return false;
    return review.evidenceDigest === c.hash({
      id: raw.id, app: raw.app.id, head: raw.head_sha, subject, name: raw.name, completedAt: raw.completed_at,
    });
  }
  const raw = await get("/pulls/" + plan.pull + "/reviews/" + review.reviewId);
  if (raw?.id !== review.reviewId || raw.state !== "APPROVED" || raw.commit_id !== plan.head ||
      raw.user?.id !== review.reviewerId || raw.user.login !== review.reviewer || raw.user.type !== "User" ||
      !["OWNER", "MEMBER", "COLLABORATOR"].includes(raw.author_association) ||
      !Number.isFinite(Date.parse(raw.submitted_at)) || Date.parse(raw.submitted_at) !== Date.parse(review.reviewedAt))
    return false;
  return review.evidenceDigest === c.hash({
    id: raw.id, state: raw.state, commit: raw.commit_id, reviewerId: raw.user.id,
    reviewer: raw.user.login, association: raw.author_association, submittedAt: raw.submitted_at,
  });
}

const durableApprovalFiles = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  ".github/workflows/factory-functional-discovery.yml",
  ".github/workflows/factory-funded-supervision.yml",
  ".github/workflows/factory-lifecycle-stage.yml",
  "docs/factory/FUNCTIONAL-DISCOVERY.md",
  "docs/factory/evidence/functional-qualification.json",
  "scripts/factory/functional-finding.cjs",
  "scripts/factory/functional-stage.cjs",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/hosted-supervision-github.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-engine.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/metered-completion-authority.json",
  "scripts/factory/metered-completion.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/ordinary-handoff.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/pr-protection-poll.cjs",
  "scripts/factory/protected-job-claim.cjs",
  "scripts/factory/recovery-pr-qualification-host.cjs",
  "scripts/factory/recovery-pr-qualification-main.cjs",
  "scripts/factory/recovery-pr-qualification.cjs",
  "scripts/factory/resource-policy.cjs",
  "scripts/factory/resource-profiles.json",
  "scripts/factory/stage-child.cjs",
  "scripts/factory/stage-functional-browser.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/factory/stage-worker-authority.json",
  "scripts/factory/supervision-authority.json",
  "scripts/factory/trial-protection.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-lane-parity.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-recovery-pr-qualification-main.test.cjs",
  "scripts/tests/factory-recovery-pr-qualification.test.cjs",
  "scripts/tests/factory-trial-protection.test.cjs",
  "scripts/tests/helpers/frozen-triage-recovery-fixture.cjs",
]);

const durableApprovalRetryFiles = new Set([
  ...durableApprovalFiles,
  "scripts/tests/factory-first-main-bootstrap-listeners.test.cjs",
  "scripts/tests/factory-ticket-trial-workflow.test.cjs",
]);

const budgetReleaseFiles = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-funded-supervision.yml",
  ".github/workflows/factory-lifecycle-completion.yml",
  ".github/workflows/factory-lifecycle-stage.yml",
  ".github/workflows/factory-metered-completion.yml",
  ".github/workflows/factory-review-status.yml",
  ".github/workflows/factory-wake.yml",
  "backend/factory-supervision-route.ts",
  "docs/factory/GITHUB-RENDER-SCHEDULER.md",
  "docs/factory/RESOURCE-POLICY.md",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/hosted-supervision-github.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/metered-completion-authority.json",
  "scripts/factory/metered-completion-cli.cjs",
  "scripts/factory/metered-completion.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/recovery-pr-qualification-host.cjs",
  "scripts/factory/recovery-pr-qualification-main.cjs",
  "scripts/factory/recovery-pr-qualification.cjs",
  "scripts/factory/resource-policy.cjs",
  "scripts/factory/stage-dependency-review.cjs",
  "scripts/factory/stage-planner.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/stage-worker-authority.json",
  "scripts/factory/supervision-authority.json",
  "scripts/factory/ticket-claude-usage.cjs",
  "scripts/factory/ticket-usage-comment.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/factory/weekly-plan-evidence.cjs",
  "scripts/factory/worker.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-cost-workflows.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-hosted-reserved-supervision.test.cjs",
  "scripts/tests/factory-hosted-supervision-github.test.cjs",
  "scripts/tests/factory-lane-parity.test.cjs",
  "scripts/tests/factory-metered-completion.test.cjs",
  "scripts/tests/factory-model-runtime.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-recovery-pr-qualification-main.test.cjs",
  "scripts/tests/factory-recovery-pr-qualification.test.cjs",
  "scripts/tests/factory-resource-policy.test.cjs",
  "scripts/tests/factory-ticket-claude-usage.test.cjs",
  "scripts/tests/factory-ticket-usage-comment.test.cjs",
  "scripts/tests/factory-trial-protection.test.cjs",
]);

async function durableApprovalScope(get, plan, pull) {
  if (![9, 10, 11].includes(plan.version)) return true;
  const allowed = plan.version === 11 ? budgetReleaseFiles :
    plan.version === 10 ? durableApprovalRetryFiles : durableApprovalFiles;
  const count = pull?.changed_files;
  if (!positive(count) || count > allowed.size) return false;
  const files = await get("/pulls/" + plan.pull + "/files?per_page=100");
  return Array.isArray(files) && files.length === count &&
    files.every(file => allowed.has(file?.filename) &&
      !Object.hasOwn(file, "previous_filename") && ["added", "modified"].includes(file.status)) &&
    new Set(files.map(file => file.filename)).size === count;
}

async function sourceMatches(get, plan) {
  const [main, pull, merge, head, verifyBlob, reviewBlob] = await Promise.all([
    get("/branches/main"), get("/pulls/" + plan.pull), get("/git/commits/" + plan.merge),
    get("/git/commits/" + plan.head), get("/contents/" + roles.verify.workflow + "?ref=" + plan.merge),
    get("/contents/" + roles.review.workflow + "?ref=" + plan.merge),
  ]);
  return main?.name === "main" && main.protected === true && main.commit?.sha === plan.base &&
    matchesPull(pull, plan) && pull.merge_commit_sha === plan.merge &&
    merge?.sha === plan.merge && merge.tree?.sha === plan.tree &&
    merge.parents?.length === 2 && merge.parents[0]?.sha === plan.base && merge.parents[1]?.sha === plan.head &&
    head?.sha === plan.head && head.tree?.sha === plan.tree &&
    verifyBlob?.type === "file" && verifyBlob.path === roles.verify.workflow && verifyBlob.sha === plan.workflows.verify &&
    reviewBlob?.type === "file" && reviewBlob.path === roles.review.workflow && reviewBlob.sha === plan.workflows.review &&
    await durableApprovalScope(get, plan, pull);
}

async function validateClaim({ store, snapshot, get, plan, kind, complete = false, includeUsage = false }) {
  const role = planRole(plan, kind);
  const id = plan.runs[kind];
  const [claim, run, roster] = await Promise.all([
    store.readJson(claimPath(kind, id), snapshot.ref),
    get("/actions/runs/" + id + "/attempts/1"),
    get("/actions/runs/" + id + "/attempts/1/jobs?per_page=100"),
  ]);
  const job = roster?.jobs?.[0];
  if (claim?.version !== 1 || claim.role !== kind || claim.planDigest !== c.hash(plan) ||
      claim.environment !== role.environment || claim.runnerMs !== runnerMs(role) ||
      claim.runId !== id || claim.runAttempt !== 1 || !positive(claim.checkSuiteId) ||
      claim.checkSuiteId !== run?.check_suite_id ||
      !positive(claim.jobId) || !positive(claim.deploymentId) || !positive(claim.deploymentStatusId) ||
      claim.authorizationSource !== "github-rest" || !matchesRun(run, id, plan, role, complete) ||
      roster?.total_count !== 1 || roster.jobs?.length !== 1 || job?.id !== claim.jobId || job.name !== role.job ||
      job.run_id !== Number(id) || job.run_attempt !== 1 || job.head_sha !== plan.head ||
      !positive(job.runner_id) || job.labels?.length !== 1 || job.labels[0] !== "ubuntu-latest" ||
      ([5, 6, 7, 8, 9, 11].includes(plan.version) && !standardRunner(job))) return false;
  if (!complete) return job.status === "in_progress" && job.conclusion === null;
  const latest = await get("/actions/runs/" + id);
  if (!matchesRun(latest, id, plan, role, complete) || latest.check_suite_id !== run.check_suite_id) return false;
  const elapsed = Date.parse(job.completed_at) - Date.parse(job.started_at);
  const precision = job.started_at?.length === 20 || job.completed_at?.length === 20 ? 999 : 0;
  const passed = job.status === "completed" && job.conclusion === (complete === true ? "success" : complete) &&
    Number.isSafeInteger(elapsed) && elapsed >= 0 && elapsed + precision <= runnerMs(role) &&
    Array.isArray(job.steps) && (complete === "failure" || required[kind].every(name => {
      const steps = job.steps.filter(step => step?.name === name);
      return steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success";
    }));
  return passed && (includeUsage ? {
    runId: id, runAttempt: 1, checkSuiteId: run.check_suite_id, jobId: job.id,
    runnerMs: elapsed + precision, evidenceDigest: c.hash({ claim, run, job }),
  } : true);
}

async function authorizeRecoveryQualification({ kind, env, event, api, store, now = Date.now }) {
  if (!Object.hasOwn(roles, kind)) return hold("HOLD_QUALIFICATION_CONTEXT");
  const role = roles[kind];
  const { number: pull, pull_request: request } = event ?? {};
  const expected = { pull, head: request?.head?.sha, base: request?.base?.sha };
  if (!positive(pull) || !sha(expected.head) || !sha(env.GITHUB_SHA) || env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA ||
      !numericId(env.GITHUB_RUN_ID) || env.GITHUB_RUN_ATTEMPT !== "1" || env.GITHUB_JOB !== role.key ||
      env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_REPOSITORY_ID !== String(REPO_ID) ||
      env.GITHUB_EVENT_NAME !== "pull_request" || env.GITHUB_REF !== "refs/pull/" + pull + "/merge" ||
      !sha(expected.base) || !branchFor(expected.base) || env.GITHUB_HEAD_REF !== branchFor(expected.base) ||
      env.GITHUB_BASE_REF !== "main" || env.GITHUB_ACTOR !== OWNER ||
      env.GITHUB_ACTOR_ID !== String(OWNER_ID) || env.GITHUB_TRIGGERING_ACTOR !== OWNER ||
      !Object.entries(settings).every(([name, value]) => env[name] === value) ||
      !["opened", "synchronize", "ready_for_review"].includes(event?.action) ||
      !publicRepo(event.repository) || !owner(event.sender) || !matchesPull(request, expected))
    return hold("HOLD_QUALIFICATION_CONTEXT");
  try {
    const snapshot = await store.read();
    if (!qualificationQuiescent(snapshot, expected.base))
      return hold("HOLD_QUALIFICATION_STOP");
    const get = path => api.request("GET", ROOT + path);
    const plan = await loadQualification(store, snapshot.ref, now(), { base: expected.base });
    if (!plan || plan.pull !== pull || plan.head !== expected.head ||
        plan.merge !== env.GITHUB_SHA || plan.runs[kind] !== env.GITHUB_RUN_ID)
      return hold("HOLD_QUALIFICATION_RESERVATION");
    const [sourceOK, claimOK, review] = await Promise.all([
      sourceMatches(get, plan),
      validateClaim({ store, snapshot, get, plan, kind }),
      store.readJson("first-main-qualification/review-" + plan.reviewDigest + ".json", snapshot.ref, plan.reviewDigest),
    ]);
    if (!sourceOK || !claimOK || !await independentReviewMatches(get, review, plan, now()))
      return hold("HOLD_QUALIFICATION_EVIDENCE");
    if (kind === "review" && !(await validateClaim({ store, snapshot, get, plan, kind: "verify", complete: true })))
      return hold("HOLD_QUALIFICATION_VERIFY");
    if ((await store.read()).ref !== snapshot.ref || Date.parse(plan.expiresAt) <= now())
      return hold("HOLD_QUALIFICATION_CHANGED");
    return { ok: true, runId: env.GITHUB_RUN_ID };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

module.exports = {
  authorizeRecoveryQualification, BASE, BRANCH, roles, settings, CAP_MS, reservationPath, claimPath, runnerMs,
  validPlan, reviewMatches, independentReviewMatches, sourceMatches, matchesRun, validateClaim,
  FIRST_CI_WORKFLOW_BLOB, RETRY_CAP_MS, failedPath, retryPath, planRole, validRetry, optionalRecord, loadQualification,
  FOLLOW_UP_BASE, FOLLOW_UP_BRANCH, FOLLOW_UP_CAP_MS, PREVIOUS_COMBINED_CI_WORKFLOW_BLOB,
  followUpPath, followUpFunds, qualificationTerminalPath,
  DURABLE_BASE, DURABLE_BRANCH, durablePath, durableQualificationAllowed,
  PICKUP_BASE, PICKUP_BRANCH, pickupPath, pickupFailedPath, pickupRetryPath, PICKUP_TOTAL_CAP_MS, validPickupRetry, standardRunner,
  SUCCESSOR_BASE, SUCCESSOR_BRANCH, successorPath, frozenClaim, qualificationQuiescent,
  TRIAGE_RECOVERY_BASE, TRIAGE_RECOVERY_BRANCH, triageRecoveryPath, frozenTriageFailure,
  DURABLE_APPROVAL_BASE, DURABLE_APPROVAL_BRANCH, durableApprovalPath, frozenCompletedTriage, durableApprovalScope,
  DURABLE_APPROVAL_FAILED_PLAN_DIGEST, DURABLE_APPROVAL_RETRY_MAIN_MINUTES,
  durableApprovalFailedPath, durableApprovalRetryPath, validDurableApprovalRetry,
  BUDGET_RELEASE_BASE, BUDGET_RELEASE_BRANCH, budgetReleasePath, budgetReleaseFailedPath,
};

if (require.main === module) {
  (async () => {
    const env = process.env;
    const api = new GitHub({ token: env.GITHUB_TOKEN });
    const store = new LifecycleStore(api);
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const kind = process.argv[2];
    const authorize = kind === "main" ? require("./recovery-pr-qualification-main.cjs").authorizePickupMaintenanceMain :
      authorizeRecoveryQualification;
    const result = await authorize({ kind, env, event, api, store });
    if (!result.ok) throw Error(result.reason);
    appendFileSync(env.GITHUB_OUTPUT, "allowed=true\nrun_id=" + result.runId + "\nattempt=1\n");
  })().catch(() => {
    process.stderr.write("Recovery PR qualification held or unavailable.\n");
    process.exitCode = 1;
  });
}
