const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const { substantive } = require("./review-quality.cjs");
const {
  BUDGET_RELEASE_CI_WORKFLOW_BLOB,
  OWNER_PR_BOOTSTRAP_CI_WORKFLOW_BLOB,
  MANUAL_TRIAL_CI_WORKFLOW_BLOB,
  REGISTRY_RECOVERY_CI_WORKFLOW_BLOB,
  REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
  HANDOFF_CI_WORKFLOW_BLOB,
  QUALIFICATION_CI_WORKFLOW_BLOB,
  RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB, DURABLE_CI_WORKFLOW_BLOB,
  PREVIOUS_PUBLICATION_CI_WORKFLOW_BLOB, LIVE_BASE_CI_WORKFLOW_BLOB, PUBLICATION_CI_WORKFLOW_BLOB,
  VERDICT_CI_WORKFLOW_BLOB,
  REWORK_CI_WORKFLOW_BLOB, RENEW_CI_WORKFLOW_BLOB, HANDOFF_CI_455_BLOB, PAGINATION_CI_BLOB, TERMINAL_CI_BLOB, MEASURED_CI_BLOB, WEEKLY_CI_BLOB, BOUNDS_CI_BLOB, CLOSURE_CI_BLOB, RECEIPT_CI_BLOB,
  CORRECTION_CI_BLOB,
  CHECKPOINT_CI_WORKFLOW_BLOB,
  PILOT_RENEWAL_CI_WORKFLOW_BLOB,
  CI_WORKFLOW,
  numericId,
  positive,
} = require("./native-ci-index.cjs");
const {
  BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB,
  OWNER_PR_BOOTSTRAP_REVIEW_WORKFLOW_BLOB,
  MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
  REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB,
  REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB,
  HANDOFF_REVIEW_WORKFLOW_BLOB,
  QUALIFICATION_REVIEW_WORKFLOW_BLOB,
  RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB, DURABLE_REVIEW_WORKFLOW_BLOB,
  PREVIOUS_PUBLICATION_REVIEW_WORKFLOW_BLOB, LIVE_BASE_REVIEW_WORKFLOW_BLOB, PUBLICATION_REVIEW_WORKFLOW_BLOB,
  VERDICT_REVIEW_WORKFLOW_BLOB,
  REWORK_REVIEW_WORKFLOW_BLOB, RENEW_REVIEW_WORKFLOW_BLOB, HANDOFF_REVIEW_455_BLOB, PAGINATION_REVIEW_BLOB, TERMINAL_REVIEW_BLOB, MEASURED_REVIEW_BLOB, WEEKLY_REVIEW_BLOB, BOUNDS_REVIEW_BLOB, CLOSURE_REVIEW_BLOB, RECEIPT_REVIEW_BLOB,
  CORRECTION_REVIEW_BLOB,
  CHECKPOINT_REVIEW_WORKFLOW_BLOB,
  PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB,
} = require("./initial-review-check.cjs");
const { measureTerminalJob } = require("./resource-policy.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");

const REPOSITORY_ID = 1453935262;
const OWNER_ID = 101267861;
const GITHUB_ACTIONS_APP_ID = 15368;
const specs = Object.freeze({
  verify: Object.freeze({
    workflow: CI_WORKFLOW,
    workflowId: 414781558,
    workflowBlob: BUDGET_RELEASE_CI_WORKFLOW_BLOB,
    job: "verify",
    name: "verify",
    key: "verify",
    environment: "factory-pr-quota-ci-verify",
    id: 29289083488,
    environmentId: 29289083488,
    ruleId: 74884439,
    runnerMs: 3_720_999,
    requiredSteps: Object.freeze([
      "Verify the live ledger before running candidate code",
      "Require current runner-time admission",
      "Smoke-test actual discovery image and browser login without AI",
      "API and browser regression tests without cloud recording",
    ]),
  }),
  review: Object.freeze({
    workflow: ".github/workflows/factory-review-status.yml",
    workflowId: 417149120,
    workflowBlob: BUDGET_RELEASE_REVIEW_WORKFLOW_BLOB,
    job: "Factory review gate",
    name: "Factory review gate",
    key: "gate",
    environment: "factory-pr-quota-review-status",
    id: 29289116929,
    environmentId: 29289116929,
    ruleId: 74884479,
    runnerMs: 600_999,
    requiredSteps: Object.freeze(["Verify exact-head review with current trusted main"]),
  }),
});

const workflowBlobs = Object.freeze({
  verify: specs.verify.workflowBlob,
  review: specs.review.workflowBlob,
});
const bootstrapWorkflowBlobs = Object.freeze({
  verify: OWNER_PR_BOOTSTRAP_CI_WORKFLOW_BLOB,
  review: OWNER_PR_BOOTSTRAP_REVIEW_WORKFLOW_BLOB,
});
const manualTrialWorkflowBlobs = Object.freeze({
  verify: MANUAL_TRIAL_CI_WORKFLOW_BLOB,
  review: MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB,
});
const registryRecoveryWorkflowBlobs = Object.freeze({
  verify: REGISTRY_RECOVERY_CI_WORKFLOW_BLOB,
  review: REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB,
});
const pilotRenewalWorkflowBlobs = Object.freeze({
  verify: PILOT_RENEWAL_CI_WORKFLOW_BLOB,
  review: PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB,
});
const qualificationWorkflowBlobs = Object.freeze({
  verify: QUALIFICATION_CI_WORKFLOW_BLOB,
  review: QUALIFICATION_REVIEW_WORKFLOW_BLOB,
});
const LIVE_BASE_LANE = "live-base-417";
const LIVE_BASE_START = "822f68210f3e99df5395f8f4886d4ae1f9698ab6";
const LIVE_BASE_BRANCH = "codex/v3-417-live-base";
const originalPublicationWorkflowBlobs = Object.freeze({
  verify: PREVIOUS_PUBLICATION_CI_WORKFLOW_BLOB,
  review: PREVIOUS_PUBLICATION_REVIEW_WORKFLOW_BLOB,
});
const ORDER_LANE = "ticket-order-417";
const VERDICT_LANE = "verdict-upgrade-436";
const VERDICT_PERMIT_LANE = "verdict-measurement-436";
const verdictWorkflowBlobs = Object.freeze({
  verify: VERDICT_CI_WORKFLOW_BLOB, review: VERDICT_REVIEW_WORKFLOW_BLOB,
});
const RENEW_BASE = "2b584bfcd784b0fd0a7fb865f57bca9cda57adc9";
const RENEW_LANE = "regular-setup-442";
const RENEW_PERMIT_LANE = "label-permit-442";
const RENEW_ROLES_LANE = "regular-install-442";
const renewalWorkflowBlobs = Object.freeze({
  verify: RENEW_CI_WORKFLOW_BLOB, review: RENEW_REVIEW_WORKFLOW_BLOB,
});
const CONTINUOUS_BASE = "7e671cd403d6561b32b310fe530fbfbc4feba350";
// The first CI job captured pickup before it was paused. Its record is read-only.
const CONTINUOUS_ARCHIVE = "continuous-setup-455";
const CONTINUOUS_FAILED_HEAD = "a879f541778939d8899536e6e6be0c0dad64e02f";
const CONTINUOUS_LANE = "continuous-setup-retry-455";
const BALANCE_PERMIT_LANE = "balance-permit-455";
const CONTINUOUS_ROLES_LANE = "continuous-install-455";
const continuousWorkflowBlobs = Object.freeze({
  verify: HANDOFF_CI_455_BLOB, review: HANDOFF_REVIEW_455_BLOB,
});
const PAGINATION_BASE = "78ae1082eeb2d01abb3a6928b9ccc485c33f48f9";
const PAGINATION_LANE = "pagination-setup-459";
const PAGINATION_PERMIT_LANE = "pagination-permit-459";
const PAGINATION_ROLES_LANE = "pagination-install-459";
const paginationWorkflowBlobs = Object.freeze({
  verify: PAGINATION_CI_BLOB, review: PAGINATION_REVIEW_BLOB,
});
// The release reader lands before the unchanged, separately reviewed #494 patch.
const CLOSURE_BASE = "e43247d4eafe0296f6ce8b8eb69387d0272cbeef";
const CLOSURE_LANE = "closure-502";
const COMPLETION_LANE = "completion-492";
const closurePaths = new Map(Object.entries({
  ".github/workflows/factory-ci.yml": "modified",
  ".github/workflows/factory-render-receipt.yml": "added",
  ".github/workflows/factory-review-status.yml": "modified",
  ".github/workflows/factory-ticket-closure.yml": "modified",
  "docs/factory/VERIFIED-RELEASES.md": "added",
  "scripts/factory/factory-pr-identity.cjs": "modified",
  "scripts/factory/initial-review-check.cjs": "modified",
  "scripts/factory/monitor-recovery.cjs": "modified",
  "scripts/factory/native-ci-index.cjs": "modified",
  "scripts/factory/ordinary-admission.cjs": "modified",
  "scripts/factory/owner-pr-bootstrap-cli.cjs": "modified",
  "scripts/factory/owner-pr-bootstrap-state.cjs": "modified",
  "scripts/factory/owner-pr-evidence.cjs": "modified",
  "scripts/factory/qualification-evidence.cjs": "modified",
  "scripts/factory/released-application.cjs": "added",
  "scripts/factory/render-receipt.cjs": "added",
  "scripts/factory/ticket-closure.cjs": "modified",
  "scripts/tests/factory-gate-status.test.cjs": "modified",
  "scripts/tests/factory-native-ci-gate.test.cjs": "modified",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs": "modified",
  "scripts/tests/factory-release-closure.test.cjs": "added",
  "scripts/tests/factory-ticket-closure.test.cjs": "modified",
}));
const completionPatch = new Map(Object.entries({
  "docs/factory/CONTINUOUS-PICKUP.md": "modified 3ef99617849ab982d357a66ef1ccedd6b65d2390",
  "scripts/factory/hosted-reserved-supervision.cjs": "modified 36beeefbdcf25ec4dc7c522a9e70d961d8e43449",
  "scripts/factory/hosted-supervision-github.cjs": "modified c244b01d41765656b7252659a7daa02199b1f014",
  "scripts/factory/initial-review-protection.cjs": "modified 1222ce79bc88b68c04234cc9dd33d83466fdfd16",
  "scripts/factory/metered-completion.cjs": "modified 8257029d3c5b0f30658e93609439a13f83f21258",
  "scripts/factory/pr-protection-host.cjs": "modified 2a8b8a704366272852bfb48014cca618cd773cc1",
  "scripts/factory/pr-protection-poll.cjs": "modified 06738fe79f01cebe30c184771b2a77c9afccd3dc",
  "scripts/factory/protected-job-claim.cjs": "modified 5b68a7d3731d13178ae3374588c1fde97efc05cd",
  "scripts/factory/stalled-completion.cjs": "added 90cc2be9909f86b9c9b55337d37fa493776a640f",
  "scripts/factory/trial-protection.cjs": "modified 6808dae6299b20a0a5800313b11729b4a97f0e41",
  "scripts/tests/factory-hosted-supervision-github.test.cjs": "modified 05ea300f2b51b85a37c357f9aa220496c0174b74",
  "scripts/tests/factory-native-ci-effects.test.cjs": "modified adedb2bc892e7bc5f2845a9e83fb45e6e6ce9c93",
  "scripts/tests/factory-trial-protection.test.cjs": "modified fe32026f650c51a994a1803b1bf6f616094fd015",
}));

async function releaseBase({ store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:503"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:503")]) return false;
    const ix = require("./native-ci-index.cjs");
    const route = ix.routeKey({ event: "push", head: CLOSURE_BASE, headBranch: "main" });
    const [ticket, release, held] = await Promise.all([
      store.load(state.sources["issue:497"], snapshot),
      store.load(state.sources["release:" + CLOSURE_BASE], snapshot),
      store.load(state.sources["issue:500"], snapshot),
    ]);
    const first = release.lifecycle.runnerBudget.grants[ix.runnerGrantId(route, 1)];
    return c.hash(state.nativeMerges[499]) === "fcc50a9e43624a31bc2d4d9d4982ea619aca14d3d3b42e23feddb975f798bc5a" &&
      c.hash(state.nativeCI[route]) === "b4bf7a5418b2d0fe64fb4105d1757d7c80f8fff5e97dfbb9d434e6a174dc44ce" &&
      c.hash(ticket.lifecycle) === "d0d4cba025892311fbf2dd23f7132145fba93ebd254704f845274b20dae5342d" &&
      c.hash(held.lifecycle) === "7cbb376fa77c0c75e178cdbdcc0140797221459494f49eec00b1e65421f05c07" &&
      c.hash(release.lifecycle) === "bfb84a2c8336212d1cdbc7b61f91fc7bc4cec20dd48d10c2f16fe5e80d8be318" &&
      first.status === "settled" && c.hash(first) === "8e090235a12ac149f8ca666ffc5b84e1269a5b727c5a27fbc8e343796d1be75b" &&
      (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

// A different parent, modified blob or absent pair of hosted checks cannot
// consume the one reservation for this branch.
async function landedClosure(api, subject, { store, snapshot }) {
  try {
    const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs")
      .readBootstrap(store, snapshot, CLOSURE_LANE);
    const commit = await get(api, "/git/commits/" + subject.base);
    if (!plan?.target || !receipt || receipt.overrun !== false || plan.target.pull !== 504 ||
        plan.target.branch !== "codex/502-close-verified-repairs" || plan.target.base !== CLOSURE_BASE ||
        receipt.planDigest !== c.hash(plan) || receipt.checks?.verify?.conclusion !== "success" ||
        receipt.checks?.review?.conclusion !== "success" || commit.sha !== subject.base ||
        commit.tree?.sha !== plan.target.tree || commit.parents?.length !== 1 ||
        commit.parents[0].sha !== CLOSURE_BASE) return false;
    const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(api, subject.base);
    if (!tested?.ok) return false;
    const main = await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api, store, snapshot, head: subject.base, runId: String(tested.ciRunId),
    });
    return main?.pull === 504 && main.planDigest === receipt.planDigest &&
      main.head === subject.base && await releaseBase({ store, snapshot });
  } catch {
    return false;
  }
}
const closureWorkflowBlobs = Object.freeze({ verify: CLOSURE_CI_BLOB, review: CLOSURE_REVIEW_BLOB });

// One measured upgrade over the protected accounting repair. The two
// following pull requests each append exactly one authenticated record.
const RECEIPT_BASE = "f0004e027f981656fad768b9cbf362c38db4e58c";
const RECEIPT_PULL = 501;
const RECEIPT_BRANCH = "codex/383-keep-complete-usage";
const RECEIPT_PERMIT_BRANCH = "codex/383-bind-name-measurement";
const RECEIPT_LANE = "receipt-setup-383";
const RECEIPT_PERMIT_LANE = "receipt-permit-383";
const RECEIPT_ROLES_LANE = "receipt-install-383";
const receiptPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/VERIFIED-RELEASES.md",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/role-policy.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
]);
async function testedCompletion(api, subject, { store, snapshot }) {
  try {
    if (subject.base !== RECEIPT_BASE || subject.pull !== RECEIPT_PULL) return false;
    const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs")
      .readBootstrap(store, snapshot, COMPLETION_LANE);
    const commit = await get(api, "/git/commits/" + subject.base);
    if (!plan?.target || !receipt || receipt.overrun !== false || plan.target.pull !== 494 ||
        plan.target.branch !== "codex/492-recover-stalled-completion" ||
        plan.target.base !== "0ef7b8486fbe7ba3cd0f21a45d163df7b5cdda76" ||
        receipt.planDigest !== c.hash(plan) || receipt.checks?.verify?.conclusion !== "success" ||
        receipt.checks?.review?.conclusion !== "success" || commit.sha !== subject.base ||
        commit.tree?.sha !== plan.target.tree || commit.parents?.length !== 1 ||
        commit.parents[0].sha !== plan.target.base) return false;
    const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(api, subject.base);
    if (!tested?.ok) return false;
    const main = await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api, store, snapshot, head: subject.base, runId: String(tested.ciRunId),
    });
    return main?.pull === 494 && main.planDigest === receipt.planDigest &&
      main.head === subject.base && await releaseBase({ store, snapshot });
  } catch {
    return false;
  }
}
const receiptWorkflowBlobs = Object.freeze({ verify: RECEIPT_CI_BLOB, review: RECEIPT_REVIEW_BLOB });

// Keep the maintenance PR separate from the six bot publications. Its
// protected jobs are pinned to the checked installation and these files.
const CORRECTION_LANE = "ordinary-recovery-510";
const CORRECTION_BASE = "270f3d5bb5c973543fb80d30e2014ab14f6feb62";
const CORRECTION_PULL = 511;
const CORRECTION_BRANCH = "codex/510-recover-ordinary-ci-review";
const CORRECTION_PERMIT_BRANCH = "codex/510-bind-receiver-measurement";
const CORRECTION_PERMIT_LANE = "ordinary-recovery-permit-510";
const CORRECTION_ROLES_LANE = "ordinary-recovery-install-510";
const correctionWorkflowBlobs = Object.freeze({ verify: CORRECTION_CI_BLOB, review: CORRECTION_REVIEW_BLOB });
const correctionPaths = new Map([
  [".github/workflows/factory-ci.yml", "modified"],
  [".github/workflows/factory-review-status.yml", "modified"],
  ["docs/factory/ORDINARY-RECOVERY.md", "added"],
  ["scripts/factory/ci-admission.cjs", "modified"],
  ["scripts/factory/factory-pr-identity.cjs", "modified"],
  ["scripts/factory/hosted-reserved-supervision.cjs", "modified"],
  ["scripts/factory/initial-review-check.cjs", "modified"],
  ["scripts/factory/lifecycle-store.cjs", "modified"],
  ["scripts/factory/native-ci-index.cjs", "modified"],
  ["scripts/factory/native-ci-protection.cjs", "modified"],
  ["scripts/factory/ordinary-admission.cjs", "modified"],
  ["scripts/factory/ordinary-recovery-cases.cjs", "added"],
  ["scripts/factory/ordinary-recovery-evidence.cjs", "added"],
  ["scripts/factory/ordinary-recovery.cjs", "added"],
  ["scripts/factory/owner-pr-bootstrap-cli.cjs", "modified"],
  ["scripts/factory/owner-pr-bootstrap-state.cjs", "modified"],
  ["scripts/factory/owner-pr-evidence.cjs", "modified"],
  ["scripts/factory/pilot-runtime-scope.cjs", "modified"],
  ["scripts/factory/qualification-evidence.cjs", "modified"],
  ["scripts/factory/qualification-exercise.cjs", "modified"],
  ["scripts/factory/review-check-refresh.cjs", "modified"],
  ["scripts/factory/role-policy.cjs", "modified"],
  ["scripts/factory/stage-pickup.cjs", "modified"],
  ["scripts/factory/stage-ticket-code.cjs", "modified"],
  ["scripts/factory/supervision-health.cjs", "modified"],
  ["scripts/tests/factory-gate-status.test.cjs", "modified"],
  ["scripts/tests/factory-handoff-qualification.test.cjs", "modified"],
  ["scripts/tests/factory-native-ci-gate.test.cjs", "modified"],
  ["scripts/tests/factory-ordinary-recovery.test.cjs", "added"],
  ["scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs", "modified"],
  ["scripts/tests/factory-qualification-evidence.test.cjs", "modified"],
]);

async function testedInstallation(api, subject, { store, snapshot }) {
  try {
    const { state } = snapshot;
    if (subject.base !== CORRECTION_BASE || subject.pull !== CORRECTION_PULL ||
        snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length) return false;
    const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs")
      .readBootstrap(store, snapshot, RECEIPT_ROLES_LANE);
    if (!plan?.target || !receipt || receipt.overrun !== false || plan.target.pull !== 509 ||
        plan.target.branch !== "codex/383-install-qualified-roles" ||
        plan.target.base !== "cc05bf4f550928e37e0a4449a1977d98f394399b" ||
        receipt.planDigest !== c.hash(plan) || receipt.checks?.verify?.conclusion !== "success" ||
        receipt.checks?.review?.conclusion !== "success") return false;
    const commit = await get(api, "/git/commits/" + subject.base);
    if (commit.sha !== subject.base || commit.tree?.sha !== plan.target.tree ||
        commit.parents?.length !== 1 || commit.parents[0].sha !== plan.target.base) return false;
    const tested = await require("./feature-run.cjs").verifyWeeklyTestedMain(api, subject.base);
    if (!tested?.ok) return false;
    const main = await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api, store, snapshot, head: subject.base, runId: String(tested.ciRunId),
    });
    return main?.pull === 509 && main.planDigest === receipt.planDigest &&
      main.head === subject.base && (await store.read()).ref === snapshot.ref;
  } catch {
    return false;
  }
}

// A failed caller contract needs fresh hosted proof before a correction.
// Do not modify the failed attempt or consume the earlier installation lane.
const BOUNDS_BASE = require("./bounds-recovery.cjs").base;
const BOUNDS_PULL = 488;
const BOUNDS_BRANCH = "codex/487-recover-test-contract";
const BOUNDS_PERMIT_BRANCH = "codex/487-bind-recovery-measurement";
const BOUNDS_LANE = "bounds-setup-487";
const BOUNDS_PERMIT_LANE = "bounds-permit-487";
const BOUNDS_ROLES_LANE = "bounds-install-487";
const boundsWorkflowBlobs = Object.freeze({ verify: BOUNDS_CI_BLOB, review: BOUNDS_REVIEW_BLOB });
const boundsPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "scripts/factory/bounds-checkpoint.cjs",
  "scripts/factory/bounds-recovery.cjs",
  "scripts/factory/checkpoint-submission.cjs",
  "scripts/factory/coding-progress.cjs",
  "scripts/factory/controller.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pilot-stage.cjs",
  "scripts/factory/publication-recovery.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/qualification-recovery.cjs",
  "scripts/tests/factory-bounds-correction.test.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-runtime-first-pass-stage.test.cjs",
]);
const newBoundsPaths = new Set([
  "scripts/factory/bounds-checkpoint.cjs",
  "scripts/factory/bounds-recovery.cjs",
  "scripts/tests/factory-bounds-correction.test.cjs",
]);
// Start the new measurement only from the verified landing of #480.
// The two subsequent registry branches may append one independently checked record each.
const WEEKLY_BASE = "b398c4b41a70b4f986a9a7877c4f701b3abf4f90";
const WEEKLY_PULL = 484;
const WEEKLY_BRANCH = "codex/482-sustain-weekly-pickup";
const WEEKLY_PERMIT_BRANCH = "codex/482-bind-pickup-measurement";
const WEEKLY_LANE = "weekly-setup-482";
const WEEKLY_PERMIT_LANE = "weekly-permit-482";
const WEEKLY_ROLES_LANE = "weekly-install-482";
const weeklyWorkflowBlobs = Object.freeze({ verify: WEEKLY_CI_BLOB, review: WEEKLY_REVIEW_BLOB });
const weeklyPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "docs/factory/supervision-calibration.json",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/resource-profiles.json",
  "scripts/factory/role-policy.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/supervision-authority.json",
  "scripts/factory/supervision-funding.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-hosted-reserved-supervision.test.cjs",
  "scripts/tests/factory-native-ci-effects.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-supervision-funding.test.cjs",
]);

const TERMINAL_BASE = "21b5aa7df5eb9a646411cb0198b87d29044e30d4";
const TERMINAL_LANE = "terminal-setup-463";
const TERMINAL_PERMIT_LANE = "terminal-permit-463";
const TERMINAL_ROLES_LANE = "terminal-install-463";
const terminalWorkflowBlobs = Object.freeze({
  verify: TERMINAL_CI_BLOB, review: TERMINAL_REVIEW_BLOB,
});
const MEASUREMENT_BASE = "6991b41cc41c4cf34d541d861d5672a47f416e41";
const MEASUREMENT_LANE = "terminal-measurement-463";
const MEASUREMENT_PULL = 466;
const MEASUREMENT_BRANCH = "codex/463-measure-verified-review";
const measuredWorkflowBlobs = Object.freeze({ verify: MEASURED_CI_BLOB, review: MEASURED_REVIEW_BLOB });
const measurementPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-main-ci.cjs",
  "scripts/factory/owner-main-ci-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-main-ci.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
]);
const terminalPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/role-policy.cjs",
  "scripts/factory/stage-dependency-review.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-normal-review-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
]);
const paginationPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "cypress/global.d.ts",
  "cypress/support/commands.ts",
  "cypress/tests/ui/transaction-feed-command.spec.ts",
  "cypress/tests/ui/transaction-feeds.spec.ts",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-main-ci.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-main-ci.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
]);
const continuousPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/CONTINUOUS-PICKUP.md",
  "scripts/factory/checkpoint-submission.cjs",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-engine.cjs",
  "scripts/factory/lifecycle-recovery.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/normal-review-gate.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/owner-pr-maintenance.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pr-protection-poll.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/role-policy.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-handoff-qualification.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-native-ci-priority.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-resource-policy.test.cjs",
  "scripts/tests/factory-trial-protection.test.cjs",
  "scripts/tests/factory-v3-normal-review-gate.test.cjs",
]);
const renewalPaths = new Set([
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-runtime-first-pass-stage.test.cjs",
  "scripts/tests/factory-stage-pickup.test.cjs",
  "scripts/tests/helpers/label-exercise.cjs",
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/V3-QUALIFICATION.md",
  "scripts/factory/checkpoint-submission.cjs",
  "scripts/factory/coding-progress.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-engine.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/ordinary-admission.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pilot-stage.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/role-policy.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-regular-qualification.test.cjs",
]);
const REWORK_LANE = "published-rework-439";
const REWORK_RETRY_LANE = "published-rework-retry-439";
const REWORK_PERMIT_LANE = "rework-measurement-439";
const reworkWorkflowBlobs = Object.freeze({
  verify: REWORK_CI_WORKFLOW_BLOB, review: REWORK_REVIEW_WORKFLOW_BLOB,
});
const reworkPaths = new Set([
  "scripts/factory/owner-main-ci.cjs",
  "scripts/factory/owner-pr-protection.cjs",
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/native-ci-protection.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/published-rework.cjs",
  "scripts/factory/stopped-review-retry-source.cjs",
  "scripts/factory/stopped-review-retry.cjs",
  "scripts/factory/verdict-upgrade.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-published-rework.test.cjs",
]);
const verdictPaths = new Set([
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/factory/qualification-evidence.cjs",
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/artifacts.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/hosted-supervision-github.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/initial-review-protection.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/native-ci-protection.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/review-check-refresh.cjs",
  "scripts/factory/stage-completion.cjs",
  "scripts/factory/stage-dependency-review.cjs",
  "scripts/factory/stop-v3.cjs",
  "scripts/factory/stopped-review-retry-evidence.cjs",
  "scripts/factory/stopped-review-retry-source.cjs",
  "scripts/factory/stopped-review-retry.cjs",
  "scripts/factory/verdict-retry.cjs",
  "scripts/factory/verdict-upgrade.cjs",
  "scripts/tests/factory-hosted-supervision-github.test.cjs",
  "scripts/tests/factory-normal-review-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-stopped-review-retry-evidence.test.cjs",
  "scripts/tests/factory-stopped-review-retry-source.test.cjs",
  "scripts/tests/factory-verdict-upgrade.test.cjs",
]);
const ORDER_START = "2c8ceebf864025c3b499c19006d3b91483a49f0b";
const ORDER_BRANCH = "codex/v3-417-ticket-order";
const liveBaseWorkflowBlobs = Object.freeze({
  verify: LIVE_BASE_CI_WORKFLOW_BLOB,
  review: LIVE_BASE_REVIEW_WORKFLOW_BLOB,
});
const publicationWorkflowBlobs = Object.freeze({
  verify: PUBLICATION_CI_WORKFLOW_BLOB,
  review: PUBLICATION_REVIEW_WORKFLOW_BLOB,
});
// The first #426 reservation remains visible for accounting but can never be funded again.
const PUBLICATION_ARCHIVE = "publication-recovery-417";
const PUBLICATION_FAILED_HEAD = "ae619153d7b2597931df014f4b6bc60c97ab70ae";
const PUBLICATION_SETUP_LANE = "publication-recheck-417";
const PUBLICATION_TEST_CONFIG = "711aa1963e62e1af5f8546f0682596607284f5f4";
const PUBLICATION_PERMIT_LANE = "publication-permit-418";
const PUBLICATION_SETUP_BRANCH = "codex/v3-417-publication-recovery";
const PUBLICATION_PERMIT_BRANCH = "codex/v3-418-publication-permit";
const PUBLICATION_SETUP_BASE = "7eeaf60bea3c70fddeb3d514a66d071f825a24df";
const durableWorkflowBlobs = Object.freeze({
  verify: DURABLE_CI_WORKFLOW_BLOB,
  review: DURABLE_REVIEW_WORKFLOW_BLOB,
});
const DURABLE_SETUP_LANE = "durable-checkpoint-417";
const DURABLE_PERMIT_LANE = "durable-permit-418";
const DURABLE_SETUP_BRANCH = "codex/v3-417-durable-checkpoint";
const DURABLE_PERMIT_BRANCH = "codex/v3-418-durable-permit";
const DURABLE_SETUP_BASE = "b7109d44e4369f7ea7b036af89667c714fcba428";
const recoveryWorkflowBlobs = Object.freeze({
  verify: RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB,
  review: RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB,
});
const RECOVERY_SETUP_LANE = "checkpoint-recovery-417";
const RECOVERY_PERMIT_LANE = "recovery-permit-418";
const RECOVERY_SETUP_BRANCH = "codex/v3-417-checkpoint-recovery";
const RECOVERY_PERMIT_BRANCH = "codex/v3-418-recovery-permit";
const RECOVERY_SETUP_BASE = "a460dbf29ca56b45b6a8225b161781431041a36d";
const QUALIFICATION_LANE = "qualification-417";
const QUALIFICATION_BRANCH = "codex/v3-417-funded-qualification";
const EXERCISE_PERMIT_LANE = "exercise-permit-418";
const EXERCISE_PERMIT_BRANCH = "codex/v3-418-qualification-permit";
const REGULAR_ROLES_LANE = "regular-roles-417";
const REGULAR_ROLES_BRANCH = "codex/v3-417-regular-roles";
const QUALIFICATION_BASE = "4fa4f99badfbbe4a9d7af4d8cfb406167043a1a5";
const registryExercise = (key) =>
  [EXERCISE_PERMIT_LANE, RECOVERY_PERMIT_LANE, DURABLE_PERMIT_LANE, PUBLICATION_PERMIT_LANE, REGULAR_ROLES_LANE].includes(key);
const checkpointWorkflowBlobs = Object.freeze({
  verify: CHECKPOINT_CI_WORKFLOW_BLOB,
  review: CHECKPOINT_REVIEW_WORKFLOW_BLOB,
});
const CHECKPOINT_LANE = "capped-checkpoints-339";
const CHECKPOINT_BASE = "731e679d82712374b9bb9a22f13f9eca073681ce";
const CHECKPOINT_BRANCH = "codex/v3-339-capped-checkpoint-recovery";
const handoffWorkflowBlobs = Object.freeze({
  verify: HANDOFF_CI_WORKFLOW_BLOB,
  review: HANDOFF_REVIEW_WORKFLOW_BLOB,
});
const HANDOFF_LANE = "consistent-handoffs-342";
const HANDOFF_BASE = "5a3babd90bf82323a4e35178f631838762829d68";
const HANDOFF_BRANCH = "codex/v3-342-consistent-handoffs";
const PILOT_RENEWAL_LANE = "pilot-renewal-373";
const PILOT_RENEWAL_BASE = "54a079eb7be5326ee87337727a147629d70ee0d2";
const PILOT_RENEWAL_BRANCH = "codex/v3-pilot-renewal";
const registryRequalificationWorkflowBlobs = Object.freeze({
  verify: REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
  review: REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB,
});
const BOOTSTRAP_PULL = 403;
const BOOTSTRAP_BASE = "74439e05f533eca711f5188feeabd7ebc403bda8";
const BOOTSTRAP_BRANCH = "codex/v3-regular-runtime-qualification";
const TRIAL_BOOTSTRAP_KEY = "manual-trial-373";
const TRIAL_BOOTSTRAP_BASE = "980c1148e43011f3a0890380db36f658e3374add";
const TRIAL_BOOTSTRAP_BRANCH = "codex/v3-373-manual-trial";
const REGISTRY_BOOTSTRAP_KEY = "runtime-proof-373";
const REGISTRY_BOOTSTRAP_BRANCH = "codex/v3-373-runtime-proof";
const REGISTRY_RECOVERY_BOOTSTRAP_KEY = "registry-recovery-408";
const REGISTRY_RETRY_BOOTSTRAP_KEY = "runtime-proof-373-retry-408";
const REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY = "registry-requalification-408";
const REGISTRY_REQUALIFICATION_BASE = "c1710e2e01196c15cbda475ecf43a2ea4c10848b";
const REGISTRY_REQUALIFICATION_BRANCH = "codex/v3-408-protected-requalification";
const recoveryReceiptDigest = "f4c7d4b934d81580014ffc03eb370fa2f66d5eb6b4c3090a119237dd3bd1e8b5";
const REGISTRY_RECOVERY_BRANCH = "codex/v3-408-registry-recovery";
const failedRegistry = Object.freeze({
  pull: 408,
  base: "a4c372cf66571f16a788936c47702df185ddf026",
  head: "36c52c1a2bfb7aa1eba6256cfd6a062bb7a43f5e",
  receiptDigest: "fda8b927ed0a0c8378678bdc58e834a2c45a1af502e27032aaed9e3155f54e90",
});
const registryCandidateKey = (key) => key === REGISTRY_BOOTSTRAP_KEY || key === REGISTRY_RETRY_BOOTSTRAP_KEY;
const policyBoundBootstrapKey = (key) => registryCandidateKey(key) ||
  key === REGISTRY_RECOVERY_BOOTSTRAP_KEY || key === REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY ||
  key === PILOT_RENEWAL_LANE || key === HANDOFF_LANE || key === CHECKPOINT_LANE ||
  key === QUALIFICATION_LANE || key === RECOVERY_SETUP_LANE || key === DURABLE_SETUP_LANE ||
  key === PUBLICATION_ARCHIVE || key === PUBLICATION_SETUP_LANE || key === LIVE_BASE_LANE ||
  key === ORDER_LANE || key === VERDICT_LANE || key === VERDICT_PERMIT_LANE ||
  key === CLOSURE_LANE || key === COMPLETION_LANE ||
  key === CORRECTION_LANE || key === CORRECTION_PERMIT_LANE || key === CORRECTION_ROLES_LANE ||
  key === RECEIPT_LANE || key === RECEIPT_PERMIT_LANE || key === RECEIPT_ROLES_LANE ||
  key === BOUNDS_LANE || key === BOUNDS_PERMIT_LANE || key === BOUNDS_ROLES_LANE ||
  key === WEEKLY_LANE || key === WEEKLY_PERMIT_LANE || key === WEEKLY_ROLES_LANE ||
  key === MEASUREMENT_LANE || key === TERMINAL_LANE || key === TERMINAL_PERMIT_LANE || key === TERMINAL_ROLES_LANE ||
  key === PAGINATION_LANE || key === PAGINATION_PERMIT_LANE || key === PAGINATION_ROLES_LANE ||
  key === CONTINUOUS_ARCHIVE || key === CONTINUOUS_LANE || key === BALANCE_PERMIT_LANE || key === CONTINUOUS_ROLES_LANE ||
  key === RENEW_LANE || key === RENEW_PERMIT_LANE || key === RENEW_ROLES_LANE ||
  key === REWORK_LANE || key === REWORK_RETRY_LANE || key === REWORK_PERMIT_LANE || registryExercise(key);
const pinnedBootstrapWorkflows = {
  [QUALIFICATION_LANE]: qualificationWorkflowBlobs,
  [EXERCISE_PERMIT_LANE]: qualificationWorkflowBlobs,
  [RECOVERY_SETUP_LANE]: recoveryWorkflowBlobs,
  [RECOVERY_PERMIT_LANE]: recoveryWorkflowBlobs,
  [DURABLE_SETUP_LANE]: durableWorkflowBlobs,
  [DURABLE_PERMIT_LANE]: durableWorkflowBlobs,
  [PUBLICATION_ARCHIVE]: originalPublicationWorkflowBlobs,
  [PUBLICATION_SETUP_LANE]: originalPublicationWorkflowBlobs,
  [LIVE_BASE_LANE]: liveBaseWorkflowBlobs,
  [ORDER_LANE]: publicationWorkflowBlobs,
  [VERDICT_LANE]: verdictWorkflowBlobs,
  [VERDICT_PERMIT_LANE]: verdictWorkflowBlobs,
  [CLOSURE_LANE]: closureWorkflowBlobs,
  [COMPLETION_LANE]: closureWorkflowBlobs,
  [CORRECTION_LANE]: correctionWorkflowBlobs,
  [CORRECTION_PERMIT_LANE]: correctionWorkflowBlobs,
  [CORRECTION_ROLES_LANE]: correctionWorkflowBlobs,
  [RECEIPT_LANE]: receiptWorkflowBlobs,
  [RECEIPT_PERMIT_LANE]: receiptWorkflowBlobs,
  [RECEIPT_ROLES_LANE]: receiptWorkflowBlobs,
  [BOUNDS_LANE]: boundsWorkflowBlobs,
  [BOUNDS_PERMIT_LANE]: boundsWorkflowBlobs,
  [BOUNDS_ROLES_LANE]: boundsWorkflowBlobs,
  [WEEKLY_LANE]: weeklyWorkflowBlobs,
  [WEEKLY_PERMIT_LANE]: weeklyWorkflowBlobs,
  [WEEKLY_ROLES_LANE]: weeklyWorkflowBlobs,
  [TERMINAL_LANE]: terminalWorkflowBlobs,
  [MEASUREMENT_LANE]: measuredWorkflowBlobs,
  [TERMINAL_PERMIT_LANE]: measuredWorkflowBlobs,
  [TERMINAL_ROLES_LANE]: measuredWorkflowBlobs,
  [PAGINATION_LANE]: paginationWorkflowBlobs,
  [PAGINATION_PERMIT_LANE]: paginationWorkflowBlobs,
  [PAGINATION_ROLES_LANE]: paginationWorkflowBlobs,
  [CONTINUOUS_ARCHIVE]: continuousWorkflowBlobs,
  [CONTINUOUS_LANE]: continuousWorkflowBlobs,
  [BALANCE_PERMIT_LANE]: continuousWorkflowBlobs,
  [CONTINUOUS_ROLES_LANE]: continuousWorkflowBlobs,
  [RENEW_LANE]: renewalWorkflowBlobs,
  [RENEW_PERMIT_LANE]: renewalWorkflowBlobs,
  [RENEW_ROLES_LANE]: renewalWorkflowBlobs,
  [REWORK_LANE]: reworkWorkflowBlobs,
  [REWORK_RETRY_LANE]: reworkWorkflowBlobs,
  [REWORK_PERMIT_LANE]: reworkWorkflowBlobs,
  [PUBLICATION_PERMIT_LANE]: publicationWorkflowBlobs,
  [REGULAR_ROLES_LANE]: publicationWorkflowBlobs,
  [CHECKPOINT_LANE]: checkpointWorkflowBlobs,
  [HANDOFF_LANE]: handoffWorkflowBlobs,
  [PILOT_RENEWAL_LANE]: pilotRenewalWorkflowBlobs,
  initial: bootstrapWorkflowBlobs,
  [REGISTRY_BOOTSTRAP_KEY]: manualTrialWorkflowBlobs,
  [REGISTRY_RECOVERY_BOOTSTRAP_KEY]: registryRecoveryWorkflowBlobs,
  [REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY]: registryRequalificationWorkflowBlobs,
};
function pinnedPair(key, base) {
  if (key !== REGISTRY_RETRY_BOOTSTRAP_KEY) return pinnedBootstrapWorkflows[key];
  // The original #409 squash and its protected successor share one retry, never two.
  return base === REGISTRY_REQUALIFICATION_BASE
    ? registryRecoveryWorkflowBlobs : registryRequalificationWorkflowBlobs;
}
const registryPath = "scripts/factory/runtime-capabilities.json";
const BOOTSTRAP_REVIEW_APP_ID = 6022589;
const BOOTSTRAP_REVIEW_APP_SLUG = "haide-factory-bootstrap-review";
const BOOTSTRAP_REVIEW_CHECK = "Factory bootstrap independent review";
const bootstrapScope = (target) =>
  target?.pull === BOOTSTRAP_PULL &&
  target.base === BOOTSTRAP_BASE &&
  target.branch === BOOTSTRAP_BRANCH;
const trialBootstrapScope = (target) =>
  positive(target?.pull) && target.pull > BOOTSTRAP_PULL &&
  target.base === TRIAL_BOOTSTRAP_BASE && target.branch === TRIAL_BOOTSTRAP_BRANCH;
function bootstrapKeyFor(target) {
  if (bootstrapScope(target)) return "initial";
  if (trialBootstrapScope(target)) return TRIAL_BOOTSTRAP_KEY;
  if (!positive(target?.pull) || target.pull <= BOOTSTRAP_PULL || !sha(target.base)) return null;
  if (target.branch === "codex/502-close-verified-repairs")
    return target.pull === 504 && target.base === CLOSURE_BASE && sha(target.head) ? CLOSURE_LANE : null;
  if (target.branch === "codex/492-recover-stalled-completion")
    return target.pull === 494 && target.base !== CLOSURE_BASE && sha(target.head) ? COMPLETION_LANE : null;
  if (target.branch === CORRECTION_BRANCH)
    return target.pull === CORRECTION_PULL && target.base === CORRECTION_BASE && sha(target.head) ? CORRECTION_LANE : null;
  if (target.branch === CORRECTION_PERMIT_BRANCH)
    return target.pull > 512 && sha(target.head) ? CORRECTION_PERMIT_LANE : null;
  if (target.branch === "codex/510-install-recovery-roles")
    return target.pull > 513 && sha(target.head) ? CORRECTION_ROLES_LANE : null;
  if (target.branch === RECEIPT_BRANCH)
    return target.pull === RECEIPT_PULL && target.base === RECEIPT_BASE && sha(target.head) ? RECEIPT_LANE : null;
  if (target.branch === RECEIPT_PERMIT_BRANCH)
    return target.pull > 504 && sha(target.head) ? RECEIPT_PERMIT_LANE : null;
  if (target.branch === "codex/383-install-qualified-roles")
    return target.pull > 505 && sha(target.head) ? RECEIPT_ROLES_LANE : null;
  if (target.branch === BOUNDS_BRANCH)
    return target.pull === BOUNDS_PULL && target.base === BOUNDS_BASE && sha(target.head) ? BOUNDS_LANE : null;
  if (target.branch === BOUNDS_PERMIT_BRANCH)
    return target.pull > BOUNDS_PULL && sha(target.head) ? BOUNDS_PERMIT_LANE : null;
  if (target.branch === "codex/487-install-recovered-roles")
    return target.pull > BOUNDS_PULL + 1 && sha(target.head) ? BOUNDS_ROLES_LANE : null;
  if (target.branch === WEEKLY_BRANCH)
    return target.pull === WEEKLY_PULL && target.base === WEEKLY_BASE && sha(target.head) ? WEEKLY_LANE : null;
  if (target.branch === WEEKLY_PERMIT_BRANCH)
    return target.pull > WEEKLY_PULL && sha(target.head) ? WEEKLY_PERMIT_LANE : null;
  if (target.branch === "codex/482-install-pickup-roles")
    return target.pull > WEEKLY_PULL + 1 && sha(target.head) ? WEEKLY_ROLES_LANE : null;
  if (target.branch === MEASUREMENT_BRANCH)
    return target.pull === MEASUREMENT_PULL && target.base === MEASUREMENT_BASE && sha(target.head) ? MEASUREMENT_LANE : null;
  if (target.branch === "codex/463-terminal-review")
    return target.pull === 465 && target.base === TERMINAL_BASE && sha(target.head) ? TERMINAL_LANE : null;
  if (target.branch === "codex/463-bind-calendar-measurement")
    return target.pull > MEASUREMENT_PULL ? TERMINAL_PERMIT_LANE : null;
  if (target.branch === "codex/463-install-verified-roles")
    return target.pull > MEASUREMENT_PULL + 1 ? TERMINAL_ROLES_LANE : null;
  if (target.branch === "codex/459-synchronize-feed-pagination")
    return target.pull === 460 && target.base === PAGINATION_BASE && sha(target.head) ? PAGINATION_LANE : null;
  if (target.branch === "codex/459-bind-balance-measurement")
    return target.pull > 460 ? PAGINATION_PERMIT_LANE : null;
  if (target.branch === "codex/459-install-verified-roles")
    return target.pull > 461 ? PAGINATION_ROLES_LANE : null;
  if (target.branch === "codex/455-verify-run-deployments") {
    if (target.pull !== 456 || target.base !== CONTINUOUS_BASE || !sha(target.head)) return null;
    return target.head === CONTINUOUS_FAILED_HEAD ? CONTINUOUS_ARCHIVE : CONTINUOUS_LANE;
  }
  if (target.branch === "codex/455-bind-balance-exercise")
    return target.pull > 457 ? BALANCE_PERMIT_LANE : null;
  if (target.branch === "codex/455-install-regular-evidence")
    return target.pull > 458 ? CONTINUOUS_ROLES_LANE : null;
  if (target.branch === "codex/442-restore-regular-pickup")
    return target.pull > 443 && target.base === RENEW_BASE ? RENEW_LANE : null;
  if (target.branch === "codex/442-bind-label-exercise")
    return target.pull > 444 ? RENEW_PERMIT_LANE : null;
  if (target.branch === "codex/442-install-regular-evidence")
    return target.pull > 445 ? RENEW_ROLES_LANE : null;
  if (target.branch === "codex/439-published-rework") {
    if (target.pull !== 440 || target.base !== "2b06ad9e82a0186565d3e9e94155e01328191f3f" || !sha(target.head))
      return null;
    return target.head === "4868dc2b68cc3f0cbb2855949d0a225431ce9f9e" ? REWORK_LANE : REWORK_RETRY_LANE;
  }
  if (target.branch === "codex/439-review-measurement")
    return target.pull > 440 ? REWORK_PERMIT_LANE : null;
  if (target.branch === "codex/436-held-verdict-retry")
    return target.pull === 437 && target.base === "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e" ? VERDICT_LANE : null;
  if (target.branch === "codex/436-review-measurement")
    return target.pull > 437 ? VERDICT_PERMIT_LANE : null;
  if (target.branch === PUBLICATION_SETUP_BRANCH) {
    if (target.pull !== 426 || target.base !== PUBLICATION_SETUP_BASE) return null;
    return target.head === PUBLICATION_FAILED_HEAD ? PUBLICATION_ARCHIVE : PUBLICATION_SETUP_LANE;
  }
  if (target.branch === LIVE_BASE_BRANCH)
    return target.pull > 426 && target.base === LIVE_BASE_START ? LIVE_BASE_LANE : null;
  if (target.branch === ORDER_BRANCH)
    return target.pull > 427 && target.base === ORDER_START ? ORDER_LANE : null;
  if (target.branch === PUBLICATION_PERMIT_BRANCH)
    return target.pull > 428 ? PUBLICATION_PERMIT_LANE : null;
  if (target.branch === DURABLE_SETUP_BRANCH)
    return target.pull > 422 && target.base === DURABLE_SETUP_BASE ? DURABLE_SETUP_LANE : null;
  if (target.branch === DURABLE_PERMIT_BRANCH) return target.pull > 423 ? DURABLE_PERMIT_LANE : null;
  if (target.branch === RECOVERY_SETUP_BRANCH)
    return target.pull > 420 && target.base === RECOVERY_SETUP_BASE ? RECOVERY_SETUP_LANE : null;
  if (target.branch === RECOVERY_PERMIT_BRANCH) return target.pull > 421 ? RECOVERY_PERMIT_LANE : null;
  if (target.branch === QUALIFICATION_BRANCH)
    return target.pull > 418 && target.base === QUALIFICATION_BASE ? QUALIFICATION_LANE : null;
  // GitHub assigns the squash SHA. The receipt for the exact preceding
  // protected main is mandatory in readPR before any grant is reserved.
  if (target.branch === EXERCISE_PERMIT_BRANCH) return target.pull > 419 ? EXERCISE_PERMIT_LANE : null;
  if (target.branch === REGULAR_ROLES_BRANCH) return target.pull > 420 ? REGULAR_ROLES_LANE : null;
  if (target.branch === CHECKPOINT_BRANCH)
    return target.pull > 415 && target.base === CHECKPOINT_BASE ? CHECKPOINT_LANE : null;
  if (target.branch === HANDOFF_BRANCH)
    return target.pull > 414 && target.base === HANDOFF_BASE ? HANDOFF_LANE : null;
  if (target.branch === PILOT_RENEWAL_BRANCH)
    return target.pull > 410 && target.base === PILOT_RENEWAL_BASE ? PILOT_RENEWAL_LANE : null;
  if (target.branch === REGISTRY_REQUALIFICATION_BRANCH)
    return target.pull > 409 && target.base === REGISTRY_REQUALIFICATION_BASE
      ? REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY : null;
  if (target.branch === REGISTRY_RECOVERY_BRANCH)
    return target.pull > failedRegistry.pull && target.base === failedRegistry.base ? REGISTRY_RECOVERY_BOOTSTRAP_KEY : null;
  if (target.branch !== REGISTRY_BOOTSTRAP_BRANCH) return null;
  // Keep the failed attempt at its existing address. Only #408 can use the successor slot.
  return target.pull === failedRegistry.pull && target.base !== failedRegistry.base
    ? REGISTRY_RETRY_BOOTSTRAP_KEY : REGISTRY_BOOTSTRAP_KEY;
}
const qualificationPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/V3-QUALIFICATION.md",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/coding-progress.cjs",
  "scripts/factory/controller.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-engine.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/main-ci-protection.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/native-ci-protection.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/owner-pr-protection.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pilot-stage.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/qualification-exercise.cjs",
  "scripts/factory/resource-policy.cjs",
  "scripts/factory/review-check-refresh.cjs",
  "scripts/factory/stage-completion.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/stage-ticket-merge.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-manual-v3-pilot.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-qualified-ticket-ci.test.cjs",
  "scripts/tests/factory-runtime-first-pass-stage.test.cjs",
  "scripts/tests/factory-stage-pickup.test.cjs",
  "scripts/tests/helpers/qualification-exercise.cjs",
]);
const recoveryPaths = new Set([
  ...qualificationPaths,
  "scripts/factory/sdk-checkpoint-exit.cjs",
  "scripts/factory/qualification-recovery.cjs",
  "scripts/tests/factory-checkpoint-exit.test.cjs",
  "scripts/tests/factory-checkpoint-recovery.test.cjs",
  "scripts/tests/helpers/qualification-hold.cjs",
]);
const durablePaths = new Set([
  ...recoveryPaths,
  "scripts/factory/discovery-worker.cjs",
  "scripts/factory/discovery/Dockerfile",
  "scripts/factory/discovery/browser-packages.cjs",
  "scripts/factory/discovery/browser-packages.lock.json",
  "scripts/tests/factory-discovery-worker.test.cjs",
  "scripts/factory/stop.cjs",
  "scripts/tests/factory-stop-v3.test.cjs",
  "scripts/factory/checkpoint-submission.cjs",
  "scripts/factory/metered-completion-contract.cjs",
  "scripts/factory/role-policy.cjs",
  "scripts/tests/factory-trial-protection.test.cjs",
  "scripts/tests/helpers/qualification-retry.cjs",
]);
const publicationPaths = new Set([
  ...durablePaths,
  "scripts/runtime-qualification/hosted.sh",
  "scripts/factory/publication-format.cjs",
  "scripts/factory/publication-recovery.cjs",
  "scripts/factory/runtime-tools/package.json",
  "scripts/factory/runtime-tools/package-lock.json",
  "scripts/tests/factory-publication-format.test.cjs",
  "scripts/tests/factory-publication-recovery.test.cjs",
  "scripts/tests/helpers/qualification-publication.cjs",
]);
const liveBasePaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/V3-QUALIFICATION.md",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/publication-recovery.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-publication-recovery.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/helpers/qualification-publication.cjs",
]);
const orderPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/GITHUB-RENDER-SCHEDULER.md",
  "docs/factory/V3-QUALIFICATION.md",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/hosted-reserved-supervision.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/ordinary-admission.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/publication-recovery.cjs",
  "scripts/factory/qualification-evidence.cjs",
  "scripts/factory/review-check-refresh.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/tests/factory-ci-admission.test.cjs",
  "scripts/tests/factory-native-ci-effects.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-publication-recovery.test.cjs",
  "scripts/tests/factory-qualification-evidence.test.cjs",
  "scripts/tests/factory-stage-pickup.test.cjs",
  "scripts/tests/helpers/qualification-publication.cjs"
]);
const checkpointPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "docs/factory/RUNTIME-METERING.md",
  "scripts/factory/checkpoint.cjs",
  "scripts/factory/coding-progress.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/stage-checkpoint.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/tests/factory-checkpoint.test.cjs",
  "scripts/tests/factory-code-timeout-receipt.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-model-runtime.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-stage-transport.test.cjs",
]);
const handoffPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/metered-completion.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/read-after-write.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-metered-completion.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-stage-transport.test.cjs",
]);
const pilotRenewalPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/manual-pilot-renewal.cjs",
  "scripts/factory/manual-v3-pilot-cli.cjs",
  "scripts/factory/manual-v3-pilot-proof.cjs",
  "scripts/factory/manual-v3-pilot.cjs",
  "scripts/factory/model-runtime.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/owner-pr-maintenance.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pilot-stage.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/stage-dependency-review.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-manual-v3-pilot.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
]);
const bootstrapPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  ".github/workflows/factory-v3-runtime-qualification.yml",
  "docs/factory/OPERATIONS.md",
  "docs/factory/RUNTIME-METERING.md",
  "scripts/factory/ci-admission-cli.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/normal-review-gate.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-evidence.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-cli.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/owner-pr-maintenance.cjs",
  "scripts/factory/owner-pr-protection.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/pr-protection-scan.cjs",
  "scripts/runtime-qualification/hosted.sh",
  "scripts/runtime-qualification/report.cjs",
  "scripts/runtime-qualification/sdk-child.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-gates.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-state.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-owner-pr-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-gates.test.cjs",
  "scripts/tests/factory-owner-pr-maintenance.test.cjs",
  "scripts/tests/factory-owner-pr-protection.test.cjs",
  "scripts/tests/factory-pr-protection-scan.test.cjs",
  "scripts/tests/factory-runtime-qualification-report.test.cjs",
  "scripts/tests/factory-runtime-qualification-workflow.test.cjs",
  "scripts/tests/helpers/owner-pr-evidence-fixture.cjs",
  "scripts/tests/helpers/owner-pr-gates-fixture.cjs",
]);
const trialBootstrapPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-funded-supervision.yml",
  ".github/workflows/factory-lifecycle-stage.yml",
  ".github/workflows/factory-metered-completion.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/ci-job-log.cjs",
  "scripts/factory/controller.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/hosted-supervision-github.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/lifecycle-engine.cjs",
  "scripts/factory/lifecycle-store.cjs",
  "scripts/factory/main-ci-protection.cjs",
  "scripts/factory/manual-v3-pilot-cli.cjs",
  "scripts/factory/manual-v3-pilot-proof.cjs",
  "scripts/factory/manual-v3-pilot.cjs",
  "scripts/factory/metered-completion-authority.json",
  "scripts/factory/metered-completion-cli.cjs",
  "scripts/factory/metered-completion.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/native-ci-protection.cjs",
  "scripts/factory/normal-review-context.cjs",
  "scripts/factory/normal-review-gate.cjs",
  "scripts/factory/ordinary-handoff.cjs",
  "scripts/factory/owner-main-ci-cli.cjs",
  "scripts/factory/owner-main-ci.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-evidence.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/owner-pr-maintenance.cjs",
  "scripts/factory/owner-pr-protection.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/factory/pilot-stage.cjs",
  "scripts/factory/pr-protection-host.cjs",
  "scripts/factory/protected-job-claim.cjs",
  "scripts/factory/resource-policy.cjs",
  "scripts/factory/review-check-refresh.cjs",
  "scripts/factory/stage-dependency-review.cjs",
  "scripts/factory/stage-pickup.cjs",
  "scripts/factory/stage-ticket-code.cjs",
  "scripts/factory/stage-transport.cjs",
  "scripts/factory/stage-worker-authority.json",
  "scripts/factory/supervision-authority.json",
  "scripts/factory/supervision-funding.cjs",
  "scripts/factory/supervision-sponsor-cli.cjs",
  "scripts/factory/trial-protection.cjs",
  "scripts/factory/v3-runtime-qualification-report.cjs",
  "scripts/runtime-qualification/report.cjs",
  "scripts/runtime-qualification/sdk-child.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-manual-v3-pilot.test.cjs",
  "scripts/tests/factory-native-ci-effects.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-native-ci-protection.test.cjs",
  "scripts/tests/factory-owner-main-ci.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-state.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/factory-owner-pr-maintenance.test.cjs",
  "scripts/tests/factory-runtime-first-pass-stage.test.cjs",
  "scripts/tests/factory-supervision-funding.test.cjs",
]);
const registryRecoveryPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/ci-admission.cjs",
  "scripts/factory/controller.cjs",
  "scripts/factory/factory-pr-identity.cjs",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/native-ci-protection.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/resource-policy.cjs",
  "scripts/factory/supervision-funding.cjs",
  "scripts/tests/factory-discovery-action.test.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-native-ci-protection.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-state.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
  "scripts/tests/fixtures/claude-code-action/.gitattributes",
  "scripts/tests/fixtures/claude-code-action/LICENSE",
  "scripts/tests/fixtures/claude-code-action/parse-sdk-options.ts.txt",
]);
const registryRequalificationPaths = new Set([
  ".github/workflows/factory-ci.yml",
  ".github/workflows/factory-review-status.yml",
  "docs/factory/OPERATIONS.md",
  "scripts/factory/initial-review-check.cjs",
  "scripts/factory/manual-v3-pilot-proof.cjs",
  "scripts/factory/native-ci-index.cjs",
  "scripts/factory/owner-pr-bootstrap-cli.cjs",
  "scripts/factory/owner-pr-bootstrap-state.cjs",
  "scripts/factory/owner-pr-evidence.cjs",
  "scripts/factory/pilot-runtime-scope.cjs",
  "scripts/tests/factory-gate-status.test.cjs",
  "scripts/tests/factory-manual-v3-pilot.test.cjs",
  "scripts/tests/factory-native-ci-gate.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-evidence.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-state.test.cjs",
  "scripts/tests/factory-owner-pr-bootstrap-workflows.test.cjs",
]);
const ownerLaneFiles = [
  "ci-admission-cli.cjs",
  "initial-review-check.cjs",
  "normal-review-gate.cjs",
  "owner-pr-protection.cjs",
  "owner-pr-maintenance.cjs",
  "owner-pr-evidence.cjs",
];
const activitySources = new Set([
  "scripts/factory/activity-contract.cjs",
  "scripts/factory/activity.cjs",
  "scripts/factory/activity-observer.cjs",
  "scripts/factory/activity-store.cjs",
]);
const appFile =
  /^(?:src|backend|cypress\/tests)\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(?:[cm]?js|jsx|tsx?|css|scss|json|md|html|svg)$/u;
const protectedAppPath = /(?:credential|deploy|github|protection|runner|secret|workflow)/i;
const permittedStates = ["waiting", "in_progress", "completed"];
const terminalConclusions = ["success", "failure", "cancelled", "timed_out"];
const runnerlessConclusions = ["failure", "cancelled"];
const reviewActions = ["opened", "synchronize", "reopened", "ready_for_review", "labeled"];
const sha = (value) => c.stringMatch(c.SHA, value);
const same = (left, right) => c.json(left) === c.json(right);
const validWorkflowBlobs = (blobs) =>
  c.exact(blobs, ["verify", "review"]) && Object.values(blobs).every(sha);
const knownWorkflows = (blobs) =>
  validWorkflowBlobs(blobs) &&
  [workflowBlobs, bootstrapWorkflowBlobs, manualTrialWorkflowBlobs, registryRecoveryWorkflowBlobs,
    registryRequalificationWorkflowBlobs, pilotRenewalWorkflowBlobs, handoffWorkflowBlobs, checkpointWorkflowBlobs,
    qualificationWorkflowBlobs, recoveryWorkflowBlobs, durableWorkflowBlobs, originalPublicationWorkflowBlobs,
    liveBaseWorkflowBlobs, publicationWorkflowBlobs, verdictWorkflowBlobs, reworkWorkflowBlobs, renewalWorkflowBlobs, continuousWorkflowBlobs, paginationWorkflowBlobs, terminalWorkflowBlobs, measuredWorkflowBlobs, weeklyWorkflowBlobs, boundsWorkflowBlobs, closureWorkflowBlobs, receiptWorkflowBlobs, correctionWorkflowBlobs]
    .some(expected => same(blobs, expected));
const isOwner = (user) => user?.id === OWNER_ID && user.login === OWNER && user.type === "User";
const isRepository = (repo) =>
  repo?.id === REPOSITORY_ID && repo.full_name === REPOSITORY && repo.private === false;
const validBranch = (branch) =>
  typeof branch === "string" &&
  /^(?:codex|owner)\/[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,193}$/.test(branch) &&
  branch
    .split("/")
    .every((part) => part.length > 0 && !part.endsWith(".") && !part.endsWith(".lock")) &&
  !branch.includes("..");
const get = (api, path) => api.request("GET", ROOT + path);

async function completePage(api, path) {
  const page = await api.readPage(ROOT + path);
  return page?.link === null ? page.value : null;
}

function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    return NaN;
  const parsed = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + ".000Z" : value;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical ? parsed : NaN;
}

function validReviewTarget(target, appReview, workflows = knownWorkflows) {
  return (
    c.exact(target, [
      "pull",
      "branch",
      "base",
      "head",
      "merge",
      "tree",
      "reviewId",
      "reviewerId",
      "reviewDigest",
      "workflowBlobs",
      ...(appReview ? ["reviewSource"] : []),
    ]) &&
    positive(target.pull) &&
    validBranch(target.branch) &&
    [target.base, target.head, target.merge, target.tree].every(sha) &&
    new Set([target.base, target.head, target.merge]).size === 3 &&
    positive(target.reviewId) &&
    positive(target.reviewerId) &&
    target.reviewerId !== OWNER_ID &&
    (!appReview ||
      (target.reviewSource === "codex-check" && target.reviewerId === BOOTSTRAP_REVIEW_APP_ID)) &&
    c.stringMatch(c.DIGEST, target.reviewDigest) &&
    workflows(target.workflowBlobs)
  );
}

const validOwnerTarget = (target) => validReviewTarget(target, false);

function pullSubject(pull, main, number) {
  const base = pull?.base?.sha;
  const head = pull?.head?.sha;
  const merge = pull?.merge_commit_sha;
  const branch = pull?.head?.ref;
  if (
    pull?.number !== number ||
    pull.state !== "open" ||
    pull.draft !== false ||
    !isOwner(pull.user) ||
    !isRepository(pull.base?.repo) ||
    !isRepository(pull.head?.repo) ||
    pull.base.ref !== "main" ||
    !validBranch(branch) ||
    main?.name !== "main" ||
    main.protected !== true ||
    main.commit?.sha !== base ||
    ![base, head, merge].every(sha) ||
    new Set([base, head, merge]).size !== 3 ||
    !positive(pull.changed_files) ||
    pull.changed_files >= 100
  )
    return null;
  return { pull: number, branch, base, head, merge, files: pull.changed_files };
}

function permittedFile(file, bootstrapKey) {
  const path = file?.filename;
  if (
    typeof path !== "string" ||
    !sha(file.sha) ||
    Object.hasOwn(file, "previous_filename") ||
    !["added", "modified"].includes(file.status)
  )
    return false;
  if (bootstrapKey === ORDER_LANE) return file.status === "modified" && orderPaths.has(path);
  if (bootstrapKey === CLOSURE_LANE) return closurePaths.get(path) === file.status;
  if (bootstrapKey === COMPLETION_LANE) return completionPatch.get(path) === file.status + " " + file.sha;
  if (bootstrapKey === CORRECTION_LANE) return correctionPaths.get(path) === file.status;
  if ([CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === RECEIPT_LANE) return receiptPaths.has(path) && file.status === "modified";
  if ([RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === BOUNDS_LANE)
    return boundsPaths.has(path) && file.status === (newBoundsPaths.has(path) ? "added" : "modified");
  if ([BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === WEEKLY_LANE)
    return weeklyPaths.has(path) && file.status === (path === "docs/factory/supervision-calibration.json" ? "added" : "modified");
  if ([WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === MEASUREMENT_LANE) return measurementPaths.has(path) && file.status === "modified";
  if (bootstrapKey === TERMINAL_LANE) return terminalPaths.has(path) && file.status === "modified";
  if ([TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === PAGINATION_LANE)
    return paginationPaths.has(path) && file.status === (path === "cypress/tests/ui/transaction-feed-command.spec.ts" ? "added" : "modified");
  if ([PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === CONTINUOUS_LANE) return continuousPaths.has(path);
  if ([BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === RENEW_LANE) return renewalPaths.has(path);
  if ([RENEW_PERMIT_LANE, RENEW_ROLES_LANE].includes(bootstrapKey))
    return path === registryPath && file.status === "modified";
  if (bootstrapKey === REWORK_RETRY_LANE) return reworkPaths.has(path);
  if (bootstrapKey === REWORK_PERMIT_LANE) return path === registryPath && file.status === "modified";
  if (bootstrapKey === VERDICT_LANE) return verdictPaths.has(path);
  if (bootstrapKey === VERDICT_PERMIT_LANE) return path === registryPath && file.status === "modified";
  if (bootstrapKey === LIVE_BASE_LANE) return file.status === "modified" && liveBasePaths.has(path);
  if (bootstrapKey === PUBLICATION_SETUP_LANE && path === "vite.config.ts")
    return file.status === "modified" && file.sha === PUBLICATION_TEST_CONFIG;
  if (bootstrapKey === PUBLICATION_SETUP_LANE) return publicationPaths.has(path);
  if (bootstrapKey === DURABLE_SETUP_LANE) return durablePaths.has(path);
  if (bootstrapKey === RECOVERY_SETUP_LANE) return recoveryPaths.has(path);
  if (bootstrapKey === QUALIFICATION_LANE) return qualificationPaths.has(path);
  if (registryExercise(bootstrapKey)) return path === registryPath && file.status === "modified";
  if (bootstrapKey === CHECKPOINT_LANE) return checkpointPaths.has(path);
  if (bootstrapKey === HANDOFF_LANE) return handoffPaths.has(path);
  if (bootstrapKey === PILOT_RENEWAL_LANE) return pilotRenewalPaths.has(path);
  if (bootstrapKey === "initial") return bootstrapPaths.has(path);
  if (bootstrapKey === TRIAL_BOOTSTRAP_KEY) return trialBootstrapPaths.has(path);
  if (bootstrapKey === REGISTRY_RECOVERY_BOOTSTRAP_KEY) return registryRecoveryPaths.has(path);
  if (bootstrapKey === REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY) return registryRequalificationPaths.has(path);
  if (registryCandidateKey(bootstrapKey)) return path === registryPath && file.status === "modified";
  if (appFile.test(path)) return !protectedAppPath.test(path);
  if (/^docs\/factory\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/u.test(path)) return true;
  if (/^scripts\/tests\/factory-[a-z0-9][a-z0-9-]*\.test\.cjs$/u.test(path)) return true;
  return file.status === "modified" && activitySources.has(path);
}

let ownerLaneBlobs;
function installedOwnerLane(entries) {
  if (!Array.isArray(entries)) return false;
  ownerLaneBlobs ??= new Map(
    ownerLaneFiles.map((name) => {
      const bytes = Buffer.from(readFileSync(join(__dirname, name), "utf8").replace(/\r\n/g, "\n"));
      const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
      return [`scripts/factory/${name}`, sha];
    })
  );
  const paths = new Map(entries.map((entry) => [entry?.path, entry]));
  return (
    paths.size === entries.length &&
    [...ownerLaneBlobs].every(([path, sha]) => {
      const entry = paths.get(path);
      return entry?.type === "file" && entry.sha === sha;
    })
  );
}

function diffMatches(files, comparison, directory, subject, tree, bootstrapKey) {
  const allowed = (file) => permittedFile(file, bootstrapKey);
  if (
    !Array.isArray(files) ||
    files.length !== subject.files ||
    new Set(files.map((file) => file?.filename)).size !== files.length ||
    !files.every(allowed) ||
    comparison?.status !== "ahead" ||
    comparison.merge_base_commit?.sha !== subject.base ||
    !Array.isArray(comparison.files) ||
    comparison.files.length !== files.length ||
    !comparison.files.every(allowed) ||
    directory?.sha !== tree ||
    directory.truncated !== false ||
    !Array.isArray(directory.tree)
  )
    return false;
  const entries = new Map(directory.tree.map((entry) => [entry?.path, entry]));
  const compared = new Map(comparison.files.map((file) => [file.filename, file]));
  return (
    entries.size === directory.tree.length &&
    compared.size === files.length &&
    files.every((file) => {
      const entry = entries.get(file.filename);
      const diff = compared.get(file.filename);
      return (
        entry?.type === "blob" &&
        entry.mode === "100644" &&
        entry.sha === file.sha &&
        diff?.status === file.status &&
        diff.sha === file.sha
      );
    })
  );
}

function reviewPayload(row) {
  return {
    id: row?.id,
    commit: row?.commit_id,
    state: row?.state,
    user: row?.user?.id,
    login: row?.user?.login,
    association: row?.author_association,
    submittedAt: row?.submitted_at,
    body: row?.body,
  };
}

async function reviewedSubject(api, subject, tree, reviewId) {
  const path = `/pulls/${subject.pull}/reviews`;
  const [review, reviews] = await Promise.all([
    get(api, `${path}/${reviewId}`),
    completePage(api, `${path}?per_page=100`),
  ]);
  const reviewer = review?.user;
  const reviewedAt = timestamp(review?.submitted_at);
  if (
    review?.id !== reviewId ||
    review.state !== "APPROVED" ||
    review.commit_id !== subject.head ||
    !positive(reviewer?.id) ||
    reviewer.id === OWNER_ID ||
    reviewer.type !== "User" ||
    typeof reviewer.login !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(reviewer.login) ||
    !["MEMBER", "COLLABORATOR"].includes(review.author_association) ||
    !Number.isFinite(reviewedAt) ||
    reviewedAt > Date.now() ||
    typeof review.body !== "string" ||
    review.body.length > 16_384 ||
    !substantive(review.body, "summary") ||
    !Array.isArray(reviews)
  )
    return null;
  const selected = reviews.filter((row) => row?.id === reviewId);
  if (selected.length !== 1 || !same(reviewPayload(review), reviewPayload(selected[0])))
    return null;
  const overridden = reviews.some((row) => {
    if (row?.user?.id !== reviewer.id || row.id === reviewId || row.state === "PENDING")
      return false;
    const otherTime = timestamp(row.submitted_at);
    return (
      !positive(row.id) ||
      !Number.isFinite(otherTime) ||
      otherTime > reviewedAt ||
      (otherTime === reviewedAt && row.id > reviewId)
    );
  });
  if (overridden) return null;
  const access = await get(api, `/collaborators/${reviewer.login}/permission`);
  if (
    !["write", "admin"].includes(access?.permission) ||
    access.user?.id !== reviewer.id ||
    access.user.login !== reviewer.login ||
    access.user.type !== "User"
  )
    return null;
  return {
    reviewerId: reviewer.id,
    reviewDigest: c.hash({ subject, tree, review: reviewPayload(review) }),
  };
}

function bootstrapReviewPayload(check) {
  return {
    id: check?.id,
    url: check?.url,
    app: check?.app?.id,
    slug: check?.app?.slug,
    name: check?.name,
    head: check?.head_sha,
    subject: check?.external_id,
    checkSuite: check?.check_suite?.id,
    completedAt: check?.completed_at,
    status: check?.status,
    conclusion: check?.conclusion,
  };
}

async function reviewedByBootstrapApp(api, subject, tree, reviewId) {
  const { pull, base, head } = subject;
  const externalId = `factory-recovery:${c.hash({ pull, base, head, tree })}`;
  const path = `/check-runs/${reviewId}`;
  const [check, listing] = await Promise.all([
    get(api, path),
    completePage(
      api,
      `/commits/${head}/check-runs?check_name=${encodeURIComponent(BOOTSTRAP_REVIEW_CHECK)}&app_id=${BOOTSTRAP_REVIEW_APP_ID}&filter=all&per_page=100`
    ),
  ]);
  const matchesIssuer = (row) =>
    row?.name === BOOTSTRAP_REVIEW_CHECK &&
    row.head_sha === head &&
    row.app?.id === BOOTSTRAP_REVIEW_APP_ID &&
    row.app?.slug === BOOTSTRAP_REVIEW_APP_SLUG;
  const completed = timestamp(check?.completed_at);
  if (
    check?.id !== reviewId ||
    check.url !== `https://api.github.com${ROOT}${path}` ||
    !matchesIssuer(check) ||
    check.external_id !== externalId ||
    !positive(check.check_suite?.id) ||
    check.status !== "completed" ||
    check.conclusion !== "success" ||
    !Number.isFinite(completed) ||
    completed > Date.now() ||
    !Array.isArray(listing?.check_runs) ||
    listing.check_runs.length === 0 ||
    listing.check_runs.length > 100 ||
    listing.total_count !== listing.check_runs.length ||
    new Set(listing.check_runs.map((row) => row?.id)).size !== listing.total_count ||
    !listing.check_runs.every((row) => matchesIssuer(row) && positive(row.id) && row.id <= reviewId)
  )
    return null;
  const review = bootstrapReviewPayload(check);
  const current = listing.check_runs.find((row) => row.id === reviewId);
  if (!current || !same(bootstrapReviewPayload(current), review)) return null;
  return {
    reviewSource: "codex-check",
    reviewerId: BOOTSTRAP_REVIEW_APP_ID,
    reviewDigest: c.hash({ subject, tree, review }),
  };
}

// A supervised setup is separate from unattended ticket evidence. Preserve
// the settled ticket, merge and landing receipts. Reject any earlier use of
// the proposed exercise, even if its label has since been removed.
async function settledWeeklyBase({ store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:483"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:483")]) return false;
    const ix = require("./native-ci-index.cjs");
    const route = ix.routeKey({ event: "push", head: WEEKLY_BASE, headBranch: "main" });
    const [ticket, release] = await Promise.all([
      store.load(state.sources["issue:478"], snapshot),
      store.load(state.sources["release:" + WEEKLY_BASE], snapshot),
    ]);
    const first = release.lifecycle.runnerBudget.grants[ix.runnerGrantId(route, 1)];
    return c.hash(state.nativeMerges[480]) === "4b26a43d964b5a8e0ee7e9936fa38d95acfe7ffba429dbc9bc11c3f392af2aab" &&
      c.hash(state.nativeCI[route]) === "fc37589254bd0c8922cf8df8f2a8f54bf21374cf99fb4f92c7ff3101d6b43875" &&
      c.hash(ticket.lifecycle) === "571847ff42c689f2fe5485b320a89d36e7ca460b598d2e9bec3a0500028f5dad" &&
      ticket.lifecycle.status === "awaiting-production-approval" && first.status === "settled" &&
      c.hash(first) === "48fb2fa320bd2aae0c3f6fa4ca23ed0e6e911975304f16fc5728a74fcc235ef6" &&
      (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

// Bind the setup to the already protected, settled release. A PR merge
// alone is insufficient. Neither the old budgets nor the selectors are reset.
async function settledReworkRelease({ store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:443"]) return false;
    const ix = require("./native-ci-index.cjs");
    const route = ix.routeKey({ event: "push", head: RENEW_BASE, headBranch: "main" });
    const [measurement, ticket, release] = await Promise.all([
      require("./qualification-evidence.cjs").setupFor(store, snapshot, REWORK_PERMIT_LANE),
      store.load(state.sources["issue:433"], snapshot),
      store.load(state.sources["release:" + RENEW_BASE], snapshot),
    ]);
    const first = release.lifecycle.runnerBudget.grants[ix.runnerGrantId(route, 1)];
    return measurement?.target.pull === 441 &&
      c.hash(measurement.receipt) === "ccae72e35a5bf456f066ad13a043cfcf383fdb21a1a38ea0259fa71b00b012a6" &&
      c.hash(state.nativeMerges[435]) === "b5b24b12d5c3407dfa1c0245ebb412afe25b78cc6b021d8125e4ccd232cc7eeb" &&
      c.hash(state.nativeCI[route]) === "9adb8f08cbc678e4fa37854bbd457c1f446f3d8958198dcaf661d3fcd64743a1" &&
      c.hash(ticket.lifecycle) === "5ce47de160ad8268b87e2556fd71478d0a92faae4534f407d460cc497874b962" &&
      ticket.lifecycle.status === "awaiting-production-approval" && first.status === "settled" &&
      c.hash(first) === "ace727e05bb63f31faa6282e31dd1ba67575a91230a2cea5192fe6efeaa64aae" && (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

// The setup must start on the exact protected installation. Never replay a
// historical role or issue against the proposed controller.
// Keep the last deployment, failed reviewer and spent allowance immutable.
// A later exercise needs a different issue with no receipt or admission.
async function settledTerminalBase(api, { store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:464"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:464")]) return false;
    const [setup, release, original] = await Promise.all([
      require("./qualification-evidence.cjs").setupFor(store, snapshot, PAGINATION_PERMIT_LANE),
      require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
        api, store, snapshot, head: TERMINAL_BASE, runId: "52464138628",
      }),
      store.load(state.sources["issue:457"], snapshot),
    ]);
    return setup?.target.pull === 461 &&
      c.hash(setup.receipt) === "11570911b7b13f45a8ad1bca83a4fed9688beb108269731b5962f737b27aaf8a" &&
      release?.terminalDigest === "7002114aafbecd1ddf0421ab79c4f6b625702e58e21feeeb3f3ea58fc1a8ec7c" &&
      release.head === TERMINAL_BASE && release.planDigest === setup.receipt.planDigest &&
      c.hash(original.lifecycle) === "0d85e9049205e1d2afba278f395ab4fc4ce11edd0eea36254d118b8171e058ce" &&
      (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

// #465 passed app CI, but its SDK step was skipped. Verify that exact landing
// as history only. It cannot supply any capability or be retried in place.
async function settledMeasurementBase(api, { store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:464"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:464")]) return false;
    const [setup, release, original] = await Promise.all([
      require("./qualification-evidence.cjs").setupFor(store, snapshot, TERMINAL_LANE),
      require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
        api, store, snapshot, head: MEASUREMENT_BASE, runId: "52482805690",
      }),
      store.load(state.sources["issue:457"], snapshot),
    ]);
    return setup?.target.pull === 465 &&
      c.hash(setup.receipt) === "8ffb29fa44ddd0925ddc2ea45833103d11c43a1bdbf18e016f586232f5d8bf39" &&
      release?.terminalDigest === "347f99eab331e9bb9b23bba1c08f76350ecca51a3a3378db64accda9fddb1631" &&
      release.qualification === false && release.workflowBlob === TERMINAL_CI_BLOB &&
      release.head === MEASUREMENT_BASE && release.planDigest === setup.receipt.planDigest &&
      c.hash(original.lifecycle) === "0d85e9049205e1d2afba278f395ab4fc4ce11edd0eea36254d118b8171e058ce" &&
      (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

async function settledPaginationBase(api, { store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:457"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:457")]) return false;
    return await require("./owner-main-ci.cjs").verifiedPaginationFailure({
      api, store, snapshot, head: PAGINATION_BASE, runId: "52448660691",
    }) && (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

async function settledContinuousBase(api, { store, snapshot }) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || state.sources["issue:457"] ||
        state.mutations["ordinary-admit:" + c.hash("issue:457")]) return false;
    const [firstSettled, setup, release, original] = await Promise.all([
      require("./owner-pr-bootstrap-state.cjs").settledFirstHandoff(store, snapshot),
      require("./qualification-evidence.cjs").setupFor(store, snapshot, RENEW_ROLES_LANE),
      require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
        api, store, snapshot, head: CONTINUOUS_BASE, runId: "52271761812",
      }),
      store.load(state.sources["issue:443"], snapshot),
    ]);
    return firstSettled && setup?.target.pull === 447 &&
      c.hash(setup.receipt) === "00fca81cccec920940205a9d0daacb461d80bb32ddabd84d16e4e891c69a83eb" &&
      release?.terminalDigest === "b7327c392b103228242a102b036477df7a4da4aeda53323f3c12c7d39287c213" &&
      release.head === CONTINUOUS_BASE && release.planDigest === setup.receipt.planDigest &&
      c.hash(state.nativeMerges[446]) === "885c767b9e57951959c7b52d06e0caf71a7f2405aaba82ca584c43bd143e0c7f" &&
      c.hash(original.lifecycle) === "88ab460945cef497665dd21178d9930546981822a172d7f92abb2174d20a79ef" &&
      (await store.read()).ref === ref;
  } catch {
    return false;
  }
}

async function settledOrder(context) {
  if (!(await settledLiveBase(context))) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, LIVE_BASE_LANE);
  return plan?.target.pull === 427 && plan.target.head === "23f56037a12ae05103db54eeac8a7a165f02d889" &&
    receipt?.overrun === false && c.hash(receipt) === "cd7ed3c3a948dcf1291d154ffd349d434d1fb2549e4c538c37d19389667b4e1f";
}

async function settledLiveBase(context) {
  if (!(await settledPublication(context))) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, PUBLICATION_SETUP_LANE);
  return plan?.target.pull === 426 && plan.target.head === "efec6b99b360d43983e0415bafac28c45f5a8c5d" &&
    receipt?.overrun === false && c.hash(receipt) === "8232e33ed388db29f0d5a6c5859f887cf888b8891e419044c69751b16d34b835";
}

async function settledPublication(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const failed = await readBootstrap(context.store, context.snapshot, PUBLICATION_ARCHIVE);
  if (!failed.plan || !failed.receipt ||
      c.hash(failed.plan) !== "1c6011fcf2a21a54c56b6403c8770987ebc7a77f2f68ec8e6899714648a42284" ||
      c.hash(failed.receipt) !== "ab4f75cfdc37f0b42e281717da1a094903e034e34c51cfcf7fc6da780cb87468") return false;
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, DURABLE_PERMIT_LANE);
  return plan?.target.pull === 424 && plan.target.head === "15d8dd5428c28baed4f376f8a1705da16efc2aaf" &&
    receipt?.overrun === false && c.hash(receipt) === "1bac9e20fccae3758d1030bd7402f8230d2b71081daf8b3a2c942668c95a42a6" &&
    Boolean(await require("./qualification-recovery.cjs").readHold(context.store, context.snapshot, true, true));
}

async function settledRecovery(context) {
  if (!context?.store || !context.snapshot) return false;
  const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs")
    .readBootstrap(context.store, context.snapshot, RECOVERY_PERMIT_LANE);
  return plan?.target.pull === 422 && plan.target.head === "ce641256d2c06d1094d79f89ede460b7dd169724" &&
    receipt?.overrun === false && c.hash(receipt) === "5baaa2ad6bcfa6c60697521eaa53fe54b25e3544e0051f296cd9612734006361" &&
    Boolean(await require("./qualification-recovery.cjs").readHold(context.store, context.snapshot, true));
}

async function settledExercise(context) {
  if (!context?.store || !context.snapshot) return false;
  const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs")
    .readBootstrap(context.store, context.snapshot, EXERCISE_PERMIT_LANE);
  return plan?.target.pull === 420 && plan.target.head === "8191abce98f80d5a09ee78f1086b05ee2df54312" &&
    receipt?.overrun === false && c.hash(receipt) === "7accaccd5f13a399fdda253f548be75cd41c6c5acc480da6adc9545c37d162ab" &&
    Boolean(await require("./qualification-recovery.cjs").readHold(context.store, context.snapshot));
}

async function settledCheckpoint(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, CHECKPOINT_LANE);
  return plan?.target.pull === 416 && plan.target.base === CHECKPOINT_BASE &&
    plan.target.head === "f5460f3d43461ed2b55ab1c842c182c1ea713d63" && receipt?.overrun === false &&
    c.hash(receipt) === "90ff1b4e1fa1f4795254b45c4df707f362e6d2915c6f9b12cfe6bef37507f8a6";
}

async function settledHandoff(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, HANDOFF_LANE);
  return plan?.target.pull === 415 && plan.target.base === HANDOFF_BASE &&
    plan.target.head === "45a8a4595dce50f997d5297b76d212c451352e85" && receipt?.overrun === false &&
    c.hash(receipt) === "0c3c05f6e5240e15ae8e4e9d13fd8b72317457c71198f3e64008b987bbf7b5f9";
}

async function settledPilotRenewal(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, PILOT_RENEWAL_LANE);
  return plan?.target.pull === 413 && plan.target.base === PILOT_RENEWAL_BASE &&
    plan.target.head === "d6f2b7a90cb0be431fbf01bdc16a4ca77d5e5244" && receipt?.overrun === false &&
    c.hash(receipt) === "851c3959494ed513c3f4df75e8ff9e7f33dc8dddbe6d6e2943881ceb3a3b7d22";
}

async function settledRuntimeProof(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, REGISTRY_RETRY_BOOTSTRAP_KEY);
  return plan?.target.pull === 408 && plan.target.tree === "b8b276cd327596d3443cb70a48c969cf20b2fa03" &&
    receipt?.overrun === false && c.hash(receipt) === "10422ffb46de12d8bad971b4a1e826b9529a4fa8f585a8a12a9560bf0ffa105c";
}

async function settledRegistryFailure(context) {
  if (!context?.store || !context.snapshot) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { plan, receipt } = await readBootstrap(context.store, context.snapshot, REGISTRY_BOOTSTRAP_KEY);
  return plan?.target.pull === failedRegistry.pull && plan.target.base === failedRegistry.base &&
    plan.target.head === failedRegistry.head && receipt?.overrun === false &&
    c.hash(receipt) === failedRegistry.receiptDigest;
}

async function settledRegistryRecovery(context, requireUnused = false) {
  if (!(await settledRegistryFailure(context))) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { store, snapshot } = context;
  const { plan, receipt } = await readBootstrap(store, snapshot, REGISTRY_RECOVERY_BOOTSTRAP_KEY);
  if (plan?.target.pull !== 409 || plan.target.base !== failedRegistry.base ||
      !receipt || c.hash(receipt) !== recoveryReceiptDigest) return false;
  return !requireUnused || !(await readBootstrap(store, snapshot, REGISTRY_RETRY_BOOTSTRAP_KEY)).plan;
}

async function verifyRegistryCandidate(api, subject, files, context, retry) {
  if (!context?.store || !context.snapshot || files.length !== 1) return false;
  const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
  const { readOwnerMainCIReceipt } = require("./owner-main-ci.cjs");
  const { store, snapshot } = context;
  const requalified = retry && subject.base !== REGISTRY_REQUALIFICATION_BASE;
  if (retry && (subject.head === failedRegistry.head ||
      !(await (requalified ? settledRegistryRecovery(context) : settledRegistryFailure(context))))) return false;
  const setupKey = requalified ? REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY
    : retry ? REGISTRY_RECOVERY_BOOTSTRAP_KEY : TRIAL_BOOTSTRAP_KEY;
  const setup = await readBootstrap(store, snapshot, setupKey);
  if (!setup.plan || !setup.receipt || setup.receipt.overrun ||
      (retry && (setup.receipt.checks.verify.conclusion !== "success" ||
        setup.receipt.checks.review.conclusion !== "success"))) return false;
  const readFile = async (ref) => {
    const row = await get(api, "/contents/" + registryPath + "?ref=" + ref);
    if (row?.type !== "file" || row.path !== registryPath || row.encoding !== "base64" ||
        typeof row.content !== "string" || row.content.length > 1_360_000 || !sha(row.sha))
      return null;
    const registry = JSON.parse(Buffer.from(row.content, "base64").toString("utf8"));
    return c.exact(registry, ["version", "records"]) && registry.version === 1 && Array.isArray(registry.records)
      ? { sha: row.sha, records: registry.records } : null;
  };
  const [base, candidate] = await Promise.all([
    readFile(subject.base),
    readFile(subject.head),
  ]);
  if (!base || !candidate || candidate.sha !== files[0].sha ||
      candidate.records.length !== base.records.length + 1 ||
      !same(candidate.records.slice(0, -1), base.records)) return false;
  const record = candidate.records.at(-1);
  const proof = record?.proof;
  const scope = proof?.scope;
  const id = snapshot.state.sources?.["issue:373"];
  if (!id) return false;
  const { lifecycle } = await store.load(id, snapshot);
  const { exactPilot, pilotCostDigest } = require("./pilot-runtime-scope.cjs");
  const { rebaseAvailable } = require("./manual-v3-pilot.cjs");
  const { manualPilotCleanupReserve, readManualPilotJobLog, verifyManualPilotReport } = require("./manual-v3-pilot-proof.cjs");
  if (
    !c.exact(record, ["digest", "proof"]) ||
    !exactPilot(proof, "code", { issue: 373, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId, now: store.now() }) ||
    lifecycle.issue !== 373 || !rebaseAvailable(snapshot, lifecycle) ||
    Object.hasOwn(scope, "codeContinuation") ||
    proof.cleanupReserveMs !== manualPilotCleanupReserve(lifecycle.policyId) ||
    proof.hostedEvidence.checkout !== subject.base ||
    record.digest !== c.hash(proof)
  ) return false;
  const evidence = proof.hostedEvidence;
  const receipt = await readOwnerMainCIReceipt({ api, store, snapshot, head: subject.base, runId: evidence.runId });
  const { registryCost } = context;
  const renewal = scope.renewal;
  if (
    receipt?.qualification !== true || receipt.pull !== setup.plan.target.pull ||
    receipt.planDigest !== setup.receipt.planDigest || evidence.workflowId !== String(specs.verify.workflowId) ||
    evidence.workflowBlob !== receipt.workflowBlob || evidence.jobId !== String(receipt.jobId) ||
    evidence.environmentId !== String(receipt.environmentId) || evidence.protectionRuleId !== String(receipt.protectionRuleId) ||
    evidence.runAttempt !== receipt.runAttempt || evidence.terminalDigest !== receipt.terminalDigest ||
    evidence.observedAt !== new Date(receipt.completedAt).toISOString() ||
    evidence.costPolicyDigest !== receipt.costPolicyDigest ||
    (renewal && !requalified) ||
    (renewal?.priorExpiresAt ?? scope.expiresAt) !== receipt.costPolicyExpiresAt ||
    (registryCost !== undefined && (
      registryCost?.costPolicyDigest !== pilotCostDigest(proof) ||
      registryCost?.costPolicyExpiresAt !== scope.expiresAt
    ))
  ) return false;
  if (retry && (receipt.head !== subject.base ||
      receipt.base !== (requalified ? REGISTRY_REQUALIFICATION_BASE : failedRegistry.base) ||
      receipt.workflowBlob !== pinnedPair(REGISTRY_RETRY_BOOTSTRAP_KEY, subject.base).verify)) return false;
  const report = verifyManualPilotReport(await readManualPilotJobLog(api, receipt.jobId), {
    commit: subject.base, runId: receipt.runId,
    controllerDigest: proof.controllerVersion, sdkLockDigest: proof.sdkLockDigest,
  });
  return Boolean(report) && store.now() < Date.parse(scope.expiresAt) &&
    evidence.normalCloseMs === report.sdk.normalCloseMs &&
    evidence.abortProcessExitMs === report.sdk.abortProcessExitMs;
}

async function readPR(api, number, reviewId, bootstrapKey, reviewSource = "github-review", context) {
  const appReview = Boolean(bootstrapKey) && reviewSource === "codex-check";
  if (
    !positive(number) || !positive(reviewId) ||
    (!appReview && (reviewSource !== "github-review" || (bootstrapKey && bootstrapKey !== "initial")))
  )
    return null;
  const readPull = () => Promise.all([get(api, `/pulls/${number}`), get(api, "/branches/main")]);
  const [pull, main] = await readPull();
  const subject = pullSubject(pull, main, number);
  if (!subject || bootstrapKey === CONTINUOUS_ARCHIVE || bootstrapKey === PUBLICATION_ARCHIVE || bootstrapKey === REWORK_LANE ||
      (bootstrapKey && bootstrapKeyFor(subject) !== bootstrapKey)) return null;
  const { base, head, merge, branch } = subject;
  const [headCommit, mergeCommit] = await Promise.all([
    get(api, `/git/commits/${head}`),
    get(api, `/git/commits/${merge}`),
  ]);
  const tree = headCommit?.tree?.sha;
  if (
    headCommit?.sha !== head ||
    !sha(tree) ||
    mergeCommit?.sha !== merge ||
    mergeCommit.tree?.sha !== tree ||
    !same(
      mergeCommit.parents?.map((parent) => parent?.sha),
      [base, head]
    )
  )
    return null;
  const [files, comparison, directory, review, blobs, installed] = await Promise.all([
    completePage(api, `/pulls/${number}/files?per_page=100`),
    get(api, `/compare/${base}...${head}`),
    get(api, `/git/trees/${tree}?recursive=1`),
    appReview
      ? reviewedByBootstrapApp(api, subject, tree, reviewId)
      : reviewedSubject(api, subject, tree, reviewId),
    Promise.all(
      Object.entries(specs).map(async ([kind, spec]) => {
        const observations = await Promise.all(
          [base, head, merge].map(async (ref) => {
            const blob = await get(api, `/contents/${spec.workflow}?ref=${ref}`);
            return blob?.type === "file" && blob.path === spec.workflow ? blob.sha : null;
          })
        );
        return { kind, observations };
      })
    ),
    bootstrapKey ? null : get(api, `/contents/scripts/factory?ref=${base}`),
  ]);
  const observedBlobs = Object.fromEntries(
    blobs.map(({ kind, observations }) => [kind, observations[1]])
  );
  const pinnedBlobs = bootstrapKey && pinnedPair(bootstrapKey, base);
  // The App's attestation binds the exact tree, including both candidate workflows.
  // Require the checked-out workflow bytes to agree with the blobs in that tree.
  if (
    !validWorkflowBlobs(observedBlobs) ||
    (pinnedBlobs && !same(observedBlobs, pinnedBlobs)) ||
    (!bootstrapKey && (!knownWorkflows(observedBlobs) || !installedOwnerLane(installed))) ||
    blobs.some(({ kind, observations: [baseBlob, headBlob, mergeBlob] }) => {
      const expectedBase = bootstrapKey === "initial" ? workflowBlobs[kind]
        : bootstrapKey === TRIAL_BOOTSTRAP_KEY ? bootstrapWorkflowBlobs[kind]
        : bootstrapKey === REGISTRY_RECOVERY_BOOTSTRAP_KEY ? manualTrialWorkflowBlobs[kind]
        : bootstrapKey === ORDER_LANE ? liveBaseWorkflowBlobs[kind]
        : bootstrapKey === CLOSURE_LANE ? boundsWorkflowBlobs[kind]
        : bootstrapKey === CORRECTION_LANE ? receiptWorkflowBlobs[kind]
        : bootstrapKey === RECEIPT_LANE ? closureWorkflowBlobs[kind]
        : bootstrapKey === BOUNDS_LANE ? weeklyWorkflowBlobs[kind]
        : bootstrapKey === WEEKLY_LANE ? measuredWorkflowBlobs[kind]
        : bootstrapKey === MEASUREMENT_LANE ? terminalWorkflowBlobs[kind]
        : bootstrapKey === TERMINAL_LANE ? paginationWorkflowBlobs[kind]
        : bootstrapKey === PAGINATION_LANE ? continuousWorkflowBlobs[kind]
        : bootstrapKey === CONTINUOUS_LANE ? renewalWorkflowBlobs[kind]
        : bootstrapKey === RENEW_LANE ? reworkWorkflowBlobs[kind]
        : bootstrapKey === REWORK_RETRY_LANE ? verdictWorkflowBlobs[kind]
        : bootstrapKey === VERDICT_LANE ? publicationWorkflowBlobs[kind]
        : bootstrapKey === LIVE_BASE_LANE ? originalPublicationWorkflowBlobs[kind]
        : bootstrapKey === PUBLICATION_SETUP_LANE ? durableWorkflowBlobs[kind]
        : bootstrapKey === DURABLE_SETUP_LANE ? recoveryWorkflowBlobs[kind]
        : bootstrapKey === RECOVERY_SETUP_LANE ? qualificationWorkflowBlobs[kind]
        : bootstrapKey === QUALIFICATION_LANE ? checkpointWorkflowBlobs[kind]
        : bootstrapKey === CHECKPOINT_LANE ? handoffWorkflowBlobs[kind]
        : bootstrapKey === HANDOFF_LANE ? pilotRenewalWorkflowBlobs[kind]
        : bootstrapKey === PILOT_RENEWAL_LANE ? registryRequalificationWorkflowBlobs[kind]
        : bootstrapKey === REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY ? registryRecoveryWorkflowBlobs[kind] : headBlob;
      return headBlob !== mergeBlob || baseBlob !== expectedBase ||
        ([TRIAL_BOOTSTRAP_KEY, REGISTRY_RECOVERY_BOOTSTRAP_KEY, REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY,
          PILOT_RENEWAL_LANE, HANDOFF_LANE, CHECKPOINT_LANE, QUALIFICATION_LANE,
          DURABLE_SETUP_LANE, DURABLE_PERMIT_LANE, PUBLICATION_SETUP_LANE, LIVE_BASE_LANE, ORDER_LANE, PUBLICATION_PERMIT_LANE,
          CLOSURE_LANE, COMPLETION_LANE,
          CORRECTION_LANE, CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE,
          RECEIPT_LANE, RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE,
          BOUNDS_LANE, BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE,
          WEEKLY_LANE, WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE,
          MEASUREMENT_LANE, TERMINAL_LANE, TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE,
          PAGINATION_LANE, PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE,
          CONTINUOUS_LANE, BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE,
          RENEW_LANE, RENEW_PERMIT_LANE, RENEW_ROLES_LANE,
          VERDICT_LANE, VERDICT_PERMIT_LANE, REWORK_LANE, REWORK_RETRY_LANE, REWORK_PERMIT_LANE,
          RECOVERY_SETUP_LANE, RECOVERY_PERMIT_LANE, EXERCISE_PERMIT_LANE, REGULAR_ROLES_LANE].includes(bootstrapKey) && !directory?.tree?.some(entry =>
          entry.path === specs[kind].workflow && entry.type === "blob" &&
          entry.mode === "100644" && entry.sha === headBlob));
    }) ||
    !diffMatches(files, comparison, directory, subject, tree, bootstrapKey) ||
    !review ||
    (bootstrapKey === ORDER_LANE && !(await settledOrder(context))) ||
    (bootstrapKey === CLOSURE_LANE && (files.length !== closurePaths.size || !(await releaseBase(context)))) ||
    (bootstrapKey === COMPLETION_LANE && (files.length !== completionPatch.size ||
      !(await landedClosure(api, subject, context)))) ||
    (bootstrapKey === CORRECTION_LANE && (files.length !== correctionPaths.size ||
      !(await testedInstallation(api, subject, context)))) ||
    ([CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").correction.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === CORRECTION_ROLES_LANE,
      }))) ||
    (bootstrapKey === RECEIPT_LANE && (files.length !== receiptPaths.size ||
      !(await testedCompletion(api, subject, context)))) ||
    ([RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").display.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === RECEIPT_ROLES_LANE,
      }))) ||
    (bootstrapKey === BOUNDS_LANE && (files.length !== boundsPaths.size ||
      !(await require("./bounds-recovery.cjs").readHold(context.store, context.snapshot)))) ||
    ([BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").corrective.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === BOUNDS_ROLES_LANE,
      }))) ||
    (bootstrapKey === WEEKLY_LANE && (files.length !== weeklyPaths.size || !(await settledWeeklyBase(context)))) ||
    ([WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").weekly.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === WEEKLY_ROLES_LANE,
      }))) ||
    (bootstrapKey === MEASUREMENT_LANE && (files.length !== measurementPaths.size ||
      !(await settledMeasurementBase(api, context)))) ||
    (bootstrapKey === TERMINAL_LANE && (files.length !== terminalPaths.size ||
      !(await settledTerminalBase(api, context)))) ||
    ([TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").terminal.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === TERMINAL_ROLES_LANE,
      }))) ||
    (bootstrapKey === PAGINATION_LANE && (files.length !== paginationPaths.size ||
      !(await settledPaginationBase(api, context)))) ||
    ([PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").pagination.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === PAGINATION_ROLES_LANE,
      }))) ||
    (bootstrapKey === CONTINUOUS_LANE && !(await settledContinuousBase(api, context))) ||
    ([BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").balance.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === CONTINUOUS_ROLES_LANE,
      }))) ||
    (bootstrapKey === RENEW_LANE && !(await settledReworkRelease(context))) ||
    ([RENEW_PERMIT_LANE, RENEW_ROLES_LANE].includes(bootstrapKey) &&
      !(await require("./qualification-evidence.cjs").renewal.verifyCandidate({
        api, subject, files, context, activation: bootstrapKey === RENEW_ROLES_LANE,
      }))) ||
    (bootstrapKey === REWORK_RETRY_LANE && !(await require("./published-rework.cjs").predecessor(context))) ||
    (bootstrapKey === REWORK_PERMIT_LANE &&
      !(await require("./verdict-upgrade.cjs").verifyCandidate({ api, subject, files, context, rework: true }))) ||
    (bootstrapKey === VERDICT_LANE && !(await require("./verdict-upgrade.cjs").predecessor(context))) ||
    (bootstrapKey === VERDICT_PERMIT_LANE &&
      !(await require("./verdict-upgrade.cjs").verifyCandidate({ api, subject, files, context }))) ||
    (bootstrapKey === LIVE_BASE_LANE && !(await settledLiveBase(context))) ||
    (bootstrapKey === PUBLICATION_SETUP_LANE &&
      (!files.some(file => file.filename === "vite.config.ts") || !(await settledPublication(context)))) ||
    (bootstrapKey === DURABLE_SETUP_LANE && !(await settledRecovery(context))) ||
    (bootstrapKey === RECOVERY_SETUP_LANE && !(await settledExercise(context))) ||
    (bootstrapKey === QUALIFICATION_LANE && !(await settledCheckpoint(context))) ||
    (registryExercise(bootstrapKey) && !(await require("./qualification-evidence.cjs").verifyCandidate({
      api, subject, files, context, activation: bootstrapKey === REGULAR_ROLES_LANE,
      recovery: [RECOVERY_PERMIT_LANE, DURABLE_PERMIT_LANE, PUBLICATION_PERMIT_LANE].includes(bootstrapKey),
      submission: [DURABLE_PERMIT_LANE, PUBLICATION_PERMIT_LANE].includes(bootstrapKey),
      formatted: bootstrapKey === PUBLICATION_PERMIT_LANE,
    }))) ||
    (bootstrapKey === CHECKPOINT_LANE && !(await settledHandoff(context))) ||
    (bootstrapKey === HANDOFF_LANE && !(await settledPilotRenewal(context))) ||
    (bootstrapKey === PILOT_RENEWAL_LANE && !(await settledRuntimeProof(context))) ||
    (bootstrapKey === REGISTRY_RECOVERY_BOOTSTRAP_KEY && !(await settledRegistryFailure(context))) ||
    (bootstrapKey === REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY && !(await settledRegistryRecovery(context, true))) ||
    (registryCandidateKey(bootstrapKey) && !(await verifyRegistryCandidate(api, subject, files, context,
      bootstrapKey === REGISTRY_RETRY_BOOTSTRAP_KEY)))
  )
    return null;
  const [currentPull, currentMain] = await readPull();
  if (!same(pullSubject(currentPull, currentMain, number), subject)) return null;
  if (appReview) {
    if (!same(await reviewedByBootstrapApp(api, subject, tree, reviewId), review)) return null;
  } else {
    const currentReview = await get(api, `/pulls/${number}/reviews/${reviewId}`);
    if (c.hash({ subject, tree, review: reviewPayload(currentReview) }) !== review.reviewDigest)
      return null;
  }
  return Object.freeze({
    pull: number,
    branch,
    base,
    head,
    merge,
    tree,
    reviewId,
    ...review,
    workflowBlobs: observedBlobs,
  });
}

const readOwnerPR = (api, number, reviewId) => readPR(api, number, reviewId, false);
const readBootstrapPR = (api, reviewId, reviewSource, key = "initial", pull = BOOTSTRAP_PULL, context) =>
  readPR(api, pull, reviewId, key, reviewSource, context);
function validBootstrapTarget(target) {
  const key = bootstrapKeyFor(target);
  if (key === "initial")
    return validReviewTarget(target, target.reviewSource === "codex-check") &&
      same(target.workflowBlobs, bootstrapWorkflowBlobs);
  return (key === TRIAL_BOOTSTRAP_KEY || policyBoundBootstrapKey(key)) &&
    target.reviewSource === "codex-check" && validReviewTarget(target, true, validWorkflowBlobs) &&
    (key !== REGISTRY_RETRY_BOOTSTRAP_KEY || target.head !== failedRegistry.head) &&
    (!pinnedPair(key, target.base) || same(target.workflowBlobs, pinnedPair(key, target.base)));
}

function validOwnerJob(job, kind, status) {
  return (
    Object.hasOwn(specs, kind) &&
    permittedStates.includes(status) &&
    c.exact(job, [
      "runId",
      "jobId",
      "checkSuiteId",
      "head",
      "kind",
      "status",
      "conclusion",
      ...(kind === "review" ? ["action"] : []),
      ...(status === "completed" ? ["runnerMs"] : []),
    ]) &&
    numericId(job.runId) &&
    positive(job.jobId) &&
    positive(job.checkSuiteId) &&
    sha(job.head) &&
    job.kind === kind &&
    (kind !== "review" || reviewActions.includes(job.action)) &&
    job.status === status &&
    (status === "completed"
      ? terminalConclusions.includes(job.conclusion) &&
        Number.isSafeInteger(job.runnerMs) &&
        job.runnerMs >= 0 &&
        (job.runnerMs > 0 || runnerlessConclusions.includes(job.conclusion))
      : job.conclusion === null)
  );
}

function matchingAssociation(associations, target, status) {
  if (!Array.isArray(associations)) return false;
  // GitHub updates the association when the PR moves and may omit it after closure.
  // The exact generated run title and immutable run/job head still identify a terminal run.
  if (status === "completed" && associations.length === 0) return true;
  const [pull] = associations;
  return (
    associations.length === 1 &&
    pull?.number === target.pull &&
    pull.head?.ref === target.branch &&
    pull.head.repo?.id === REPOSITORY_ID &&
    pull.base?.ref === "main" &&
    pull.base.repo?.id === REPOSITORY_ID &&
    (status === "completed"
      ? [pull.head.sha, pull.base.sha].every(sha)
      : pull.head.sha === target.head && pull.base.sha === target.base)
  );
}

function matchingRunIdentity(run, target, spec, id, status) {
  return (
    run?.id === id &&
    positive(run.check_suite_id) &&
    run.workflow_id === spec.workflowId &&
    [
      spec.workflow,
      `${spec.workflow}@refs/pull/${target.pull}/merge`,
      `${spec.workflow}@refs/heads/${target.branch}`,
    ].includes(run.path) &&
    run.event === "pull_request" &&
    run.head_branch === target.branch &&
    run.head_sha === target.head &&
    isOwner(run.actor) &&
    isRepository(run.repository) &&
    isRepository(run.head_repository) &&
    matchingAssociation(run.pull_requests, target, status)
  );
}

function matchingRun(run, target, spec, id, status) {
  return (
    matchingRunIdentity(run, target, spec, id, status) &&
    run.run_attempt === 1 &&
    isOwner(run.triggering_actor) &&
    run.status === status &&
    (status === "completed"
      ? terminalConclusions.includes(run.conclusion)
      : run.conclusion === null)
  );
}

function unallocated(job) {
  return (
    [0, null].includes(job.runner_id) &&
    [0, null].includes(job.runner_group_id) &&
    ["", null].includes(job.runner_name) &&
    ["", null].includes(job.runner_group_name) &&
    Array.isArray(job.steps) &&
    job.steps.length === 0
  );
}

function standardRunner(job) {
  return (
    positive(job.runner_id) &&
    job.runner_group_id === 0 &&
    job.runner_group_name === "GitHub Actions"
  );
}

async function confirmsCancelledCheck(api, job, checkSuiteId) {
  if (!unallocated(job) || !Number.isFinite(timestamp(job.completed_at))) return false;
  const check = await get(api, `/check-runs/${job.id}`);
  return (
    check?.id === job.id &&
    check.app?.id === GITHUB_ACTIONS_APP_ID &&
    check.name === job.name &&
    check.head_sha === job.head_sha &&
    check.check_suite?.id === checkSuiteId &&
    ["completed", "waiting"].includes(check.status) &&
    check.conclusion === "cancelled" &&
    check.completed_at === job.completed_at
  );
}

function jobTiming(job, spec, roster, runId, head) {
  if (job.status === "waiting") return unallocated(job) && job.completed_at == null ? {} : null;
  if (job.status === "in_progress") {
    return standardRunner(job) &&
      Array.isArray(job.steps) &&
      Number.isFinite(timestamp(job.started_at)) &&
      job.completed_at == null
      ? {}
      : null;
  }
  if (
    (!unallocated(job) && !standardRunner(job)) ||
    !Array.isArray(job.steps) ||
    (job.conclusion === "success" &&
      !spec.requiredSteps.every((name) => {
        const steps = job.steps.filter((step) => step?.name === name);
        return (
          steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success"
        );
      }))
  )
    return null;
  const parsed = readAttemptJobs({
    roster,
    run: { runId, runAttempt: 1, head },
    keys: new Set([spec.job]),
  });
  if (!parsed) return null;
  const [terminal] = parsed;
  const runnerMs = measureTerminalJob(terminal);
  return runnerMs === null ? null : { runnerMs: terminal.runnerless ? 0 : Math.max(1, runnerMs) };
}

async function readJob(api, target, kind, runId, status, { accounting = false } = {}, bootstrap) {
  if (
    !Object.hasOwn(specs, kind) ||
    !permittedStates.includes(status) ||
    (accounting !== false && (accounting !== true || status !== "completed")) ||
    !numericId(runId) ||
    !target ||
    !positive(target.pull) ||
    !validBranch(target.branch) ||
    ![target.base, target.head].every(sha) ||
    target.base === target.head ||
    !(bootstrap ? validBootstrapTarget(target) : knownWorkflows(target.workflowBlobs))
  )
    return null;
  const spec =
    bootstrap && kind === "review"
      ? {
          ...specs.review,
          requiredSteps: ["Verify the owner PR bootstrap CI and independent review"],
        }
      : specs[kind];
  const root = `/actions/runs/${runId}`;
  const [latest, run, roster] = await Promise.all([
    get(api, root),
    get(api, `${root}/attempts/1`),
    completePage(api, `${root}/attempts/1/jobs?per_page=100`),
  ]);
  const id = Number(runId);
  const job = roster?.jobs?.[0];
  const staleCancellation =
    accounting && job?.status === "waiting" && job.conclusion === "cancelled";
  const matchingConclusion =
    job?.conclusion === run?.conclusion ||
    (accounting &&
      run?.conclusion === "failure" &&
      ["timed_out", "cancelled"].includes(job?.conclusion));
  // Only settlement reads the original attempt after a rerun. Admission and the
  // review gate still require attempt one to be the latest attempt.
  const laterAttempt = accounting && positive(latest?.run_attempt) && latest.run_attempt > 1;
  const latestMatches = laterAttempt
    ? matchingRunIdentity(latest, target, spec, id, status)
    : matchingRun(latest, target, spec, id, status) && latest.conclusion === run?.conclusion;
  if (
    !latestMatches ||
    !matchingRun(run, target, spec, id, status) ||
    latest.check_suite_id !== run.check_suite_id ||
    latest.display_title !== run.display_title ||
    (kind === "verify" && run.display_title !== `Factory CI / ${target.pull}`) ||
    roster?.total_count !== 1 ||
    !Array.isArray(roster.jobs) ||
    roster.jobs.length !== 1 ||
    !positive(job?.id) ||
    job.name !== spec.job ||
    job.run_id !== id ||
    job.run_attempt !== 1 ||
    job.head_sha !== target.head ||
    !same(job.labels, ["ubuntu-latest"]) ||
    (job.status !== status && !staleCancellation) ||
    !matchingConclusion
  )
    return null;
  let observed = job;
  if (staleCancellation) {
    if (!(await confirmsCancelledCheck(api, job, run.check_suite_id))) return null;
    observed = { ...job, status: "completed" };
  }
  const timing = jobTiming(observed, spec, { ...roster, jobs: [observed] }, runId, target.head);
  if (!timing) return null;
  const evidence = {
    runId,
    jobId: job.id,
    checkSuiteId: run.check_suite_id,
    head: target.head,
    kind,
    status,
    conclusion: job.conclusion,
    ...timing,
  };
  if (kind === "review") {
    const prefix = `Factory review PR #${target.pull} ${target.head} `;
    evidence.action = reviewActions.find((action) => run.display_title === prefix + action);
  }
  return validOwnerJob(evidence, kind, status) ? Object.freeze(evidence) : null;
}

const readOwnerJob = (api, target, kind, runId, status, options) =>
  readJob(api, target, kind, runId, status, options, false);
const readBootstrapJob = (api, target, kind, runId, status, options) =>
  readJob(api, target, kind, runId, status, options, true);

module.exports = {
  specs,
  readOwnerPR,
  readOwnerJob,
  validOwnerTarget,
  validOwnerJob,
  bootstrapWorkflowBlobs,
  readBootstrapPR,
  readBootstrapJob,
  validBootstrapTarget,
  BOOTSTRAP_PULL,
  BOOTSTRAP_BASE,
  BOOTSTRAP_BRANCH,
  TRIAL_BOOTSTRAP_KEY,
  TRIAL_BOOTSTRAP_BASE,
  TRIAL_BOOTSTRAP_BRANCH,
  REGISTRY_BOOTSTRAP_KEY,
  REGISTRY_BOOTSTRAP_BRANCH,
  REGISTRY_RECOVERY_BOOTSTRAP_KEY,
  QUALIFICATION_LANE, EXERCISE_PERMIT_LANE, REGULAR_ROLES_LANE,
  DURABLE_SETUP_LANE, DURABLE_PERMIT_LANE,
  DURABLE_SETUP_BASE, DURABLE_SETUP_BRANCH, DURABLE_PERMIT_BRANCH,
  PUBLICATION_ARCHIVE, PUBLICATION_SETUP_LANE, PUBLICATION_PERMIT_LANE,
  PUBLICATION_SETUP_BASE, PUBLICATION_SETUP_BRANCH, PUBLICATION_PERMIT_BRANCH,
  LIVE_BASE_LANE, LIVE_BASE_START, LIVE_BASE_BRANCH,
  ORDER_LANE, ORDER_START, ORDER_BRANCH,
  VERDICT_LANE, VERDICT_PERMIT_LANE,
  CLOSURE_BASE,
  CLOSURE_LANE, COMPLETION_LANE,
  CORRECTION_LANE, CORRECTION_BASE, CORRECTION_PULL, CORRECTION_BRANCH,
  CORRECTION_PERMIT_BRANCH, CORRECTION_PERMIT_LANE, CORRECTION_ROLES_LANE,
  RECEIPT_BASE, RECEIPT_PULL, RECEIPT_BRANCH, RECEIPT_PERMIT_BRANCH,
  RECEIPT_LANE, RECEIPT_PERMIT_LANE, RECEIPT_ROLES_LANE,
  BOUNDS_BASE, BOUNDS_PULL, BOUNDS_BRANCH, BOUNDS_PERMIT_BRANCH,
  BOUNDS_LANE, BOUNDS_PERMIT_LANE, BOUNDS_ROLES_LANE,
  WEEKLY_BASE, WEEKLY_PULL, WEEKLY_BRANCH, WEEKLY_PERMIT_BRANCH,
  WEEKLY_LANE, WEEKLY_PERMIT_LANE, WEEKLY_ROLES_LANE, settledWeeklyBase,
  MEASUREMENT_BASE, MEASUREMENT_PULL, MEASUREMENT_BRANCH, MEASUREMENT_LANE, settledMeasurementBase,
  TERMINAL_BASE, TERMINAL_LANE, TERMINAL_PERMIT_LANE, TERMINAL_ROLES_LANE, settledTerminalBase,
  PAGINATION_BASE, PAGINATION_LANE, PAGINATION_PERMIT_LANE, PAGINATION_ROLES_LANE,
  CONTINUOUS_BASE, CONTINUOUS_ARCHIVE, CONTINUOUS_LANE, BALANCE_PERMIT_LANE, CONTINUOUS_ROLES_LANE,
  RENEW_BASE, RENEW_LANE, RENEW_PERMIT_LANE, RENEW_ROLES_LANE,
  REWORK_LANE, REWORK_RETRY_LANE, REWORK_PERMIT_LANE,
  RECOVERY_SETUP_LANE, RECOVERY_PERMIT_LANE,
  QUALIFICATION_BASE, QUALIFICATION_BRANCH, EXERCISE_PERMIT_BRANCH, REGULAR_ROLES_BRANCH,
  RECOVERY_SETUP_BASE, RECOVERY_SETUP_BRANCH, RECOVERY_PERMIT_BRANCH,
  CHECKPOINT_LANE,
  CHECKPOINT_BASE,
  CHECKPOINT_BRANCH,
  HANDOFF_LANE,
  HANDOFF_BASE,
  HANDOFF_BRANCH,
  PILOT_RENEWAL_LANE,
  PILOT_RENEWAL_BASE,
  PILOT_RENEWAL_BRANCH,
  REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY,
  REGISTRY_REQUALIFICATION_BASE,
  REGISTRY_RETRY_BOOTSTRAP_KEY,
  policyBoundBootstrapKey,
  bootstrapKeyFor,
};
