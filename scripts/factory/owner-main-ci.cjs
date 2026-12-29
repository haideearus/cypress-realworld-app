const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { CI_WORKFLOW, numericId, positive } = require("./native-ci-index.cjs");
const { specs, readBootstrapJob, bootstrapKeyFor } = require("./owner-pr-evidence.cjs");
const {
  checkOwnerMode, optional, validPlan, readAccount, historyPath, readTerminalJobs,
} = require("./owner-pr-maintenance.cjs");
const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
const { claimAndApproveWaitingJob, owner } = require("./protected-job-claim.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");

const spec = specs.verify;
const role = "verify";
const same = (left, right) => c.json(left) === c.json(right);
const sha = (value) => c.stringMatch(c.SHA, value);
const claimPath = (head) => "owner-main-ci/" + head + ".json";
const deliveryPath = (head) => claimPath(head).replace(/\.json$/, "-delivery.json");
const hold = () => ({ status: 503, code: "HOLD_OWNER_MAIN_CI" });
const publicRepo = (repo) =>
  repo?.id === 1453935262 && repo.full_name === REPOSITORY && repo.private === false;

function paused(snapshot, env) {
  return !snapshot.legacy &&
    snapshot.state.version === 3 &&
    snapshot.state.stopped === false &&
    Object.keys(snapshot.state.activeTickets).length === 0 &&
    !snapshot.state.stageIntent &&
    !snapshot.state.meteredCompletion &&
    env.FACTORY_LIFECYCLE_MODE === "runner-time" &&
    env.FACTORY_ENABLED === "true" &&
    env.FACTORY_AUTOMATION_ENABLED === "false" &&
    env.FACTORY_AUTOMERGE_ENABLED === "false" &&
    env.FACTORY_DISCOVERY_ENABLED === "false" &&
    env.FACTORY_EVENT_PICKUP_ENABLED === "false" &&
    ["", "false"].includes(env.FACTORY_ORDINARY_PICKUP_ENABLED) &&
    env.FACTORY_DEPLOYMENT_HOLD === "true";
}

async function settledPull(store, snapshot, pull) {
  const key = bootstrapKeyFor({ pull: pull.number, head: pull.head?.sha, branch: pull.head?.ref, base: pull.base?.sha });
  if (key) return { ...await readBootstrap(store, snapshot, key), readJob: readBootstrapJob };
  const { receipt } = await readAccount(store, snapshot, pull.number);
  if (!receipt) return {};
  const plan = await store.readJson(historyPath(receipt), snapshot.ref, receipt.planDigest);
  return validPlan(plan) ? { plan, receipt } : {};
}

async function readLandedOwnerPR(api, store, snapshot, head) {
  const get = (path) => api.request("GET", ROOT + path);
  const [main, commit, links, workflow] = await Promise.all([
    get("/branches/main"),
    get("/git/commits/" + head),
    api.readPage(ROOT + "/commits/" + head + "/pulls?per_page=100"),
    get("/contents/" + CI_WORKFLOW + "?ref=" + head),
  ]);
  if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== head ||
      commit?.sha !== head || !sha(commit.tree?.sha) || commit.parents?.length !== 1 ||
      links?.link !== null || !Array.isArray(links.value) || links.value.length !== 1 ||
      !positive(links.value[0]?.number)) return null;

  const pull = await get("/pulls/" + links.value[0].number);
  if (pull?.number !== links.value[0].number || pull.state !== "closed" || pull.merged !== true ||
      pull.draft !== false || pull.merge_commit_sha !== head || !owner(pull.user) ||
      !owner(pull.merged_by) || pull.base?.ref !== "main" || !publicRepo(pull.base.repo) ||
      !publicRepo(pull.head?.repo)) return null;

  const { plan, receipt, readJob } = await settledPull(store, snapshot, pull);
  const target = plan?.target;
  if (!target || !receipt || receipt.overrun || receipt.planDigest !== c.hash(plan) ||
      target.pull !== pull.number || target.branch !== pull.head.ref || target.head !== pull.head.sha ||
      target.base !== pull.base.sha || target.base !== commit.parents[0]?.sha ||
      target.tree !== commit.tree.sha || [target.head, target.merge].includes(head) ||
      workflow?.type !== "file" || workflow.path !== CI_WORKFLOW ||
      workflow.sha !== target.workflowBlobs.verify ||
      !(Date.parse(pull.merged_at) >= Date.parse(plan.issuedAt)) ||
      !(Date.parse(pull.merged_at) < Date.parse(plan.expiresAt)) ||
      receipt.checks?.verify?.conclusion !== "success" ||
      receipt.checks?.review?.conclusion !== "success") return null;
  const checks = await readTerminalJobs(api, store, snapshot, plan, undefined, readJob);
  if (!same(checks, receipt.checks)) return null;

  return {
    pull: pull.number,
    head,
    base: target.base,
    tree: target.tree,
    workflowBlob: workflow.sha,
    planDigest: receipt.planDigest,
    policyReceiptDigest: c.hash(receipt),
    mergedAt: pull.merged_at,
  };
}

const paginationStep = "API and browser regression tests without cloud recording";
async function readMainJob(api, head, runId, status, paginationFailure = false) {
  const runPath = ROOT + "/actions/runs/" + runId;
  const [run, page] = await Promise.all([
    api.request("GET", runPath),
    api.readPage(runPath + "/attempts/1/jobs?per_page=100"),
  ]);
  const job = page?.value?.jobs?.[0];
  const conclusion = status === "completed" ? (paginationFailure ? "failure" : "success") : null;
  if (run?.id !== Number(runId) || run.run_attempt !== 1 || run.status !== status ||
      run.conclusion !== conclusion || run.workflow_id !== spec.workflowId || run.event !== "push" ||
      run.path !== CI_WORKFLOW || run.head_branch !== "main" || run.head_sha !== head ||
      run.display_title !== "Factory CI / main" ||
      !owner(run.actor) || !owner(run.triggering_actor) || !publicRepo(run.repository) ||
      !publicRepo(run.head_repository) || !positive(run.check_suite_id) ||
      page?.link !== null || page.value?.total_count !== 1 || page.value?.jobs?.length !== 1 ||
      !positive(job?.id) || job.run_id !== Number(runId) || job.run_attempt !== 1 ||
      job.name !== role || job.head_sha !== head || job.status !== status || job.conclusion !== conclusion ||
      !same(job.labels, ["ubuntu-latest"]) || !Array.isArray(job.steps) ||
      (status === "waiting"
        ? ![0, null].includes(job.runner_id) || ![0, null].includes(job.runner_group_id) ||
          !["", null].includes(job.runner_name) || !["", null].includes(job.runner_group_name) ||
          job.steps.length !== 0
        : !positive(job.runner_id) || job.runner_group_id !== 0 || job.runner_group_name !== "GitHub Actions"))
    return null;
  const identity = { jobId: job.id, checkSuiteId: run.check_suite_id, createdAt: run.created_at };
  if (status !== "completed") return job.completed_at == null ? identity : null;
  const runnerMs = Date.parse(job.completed_at) - Date.parse(job.started_at);
  const successful = (name) => {
    const steps = job.steps.filter((step) => step.name === name);
    return steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success";
  };
  if (!positive(runnerMs) || runnerMs > spec.runnerMs) return null;
  if (paginationFailure) {
    const failed = job.steps.filter(step => step.conclusion === "failure");
    if (job.id !== 162249064853 || failed.length !== 1 || failed[0].name !== paginationStep ||
        failed[0].status !== "completed" || job.steps.filter(step => step.name === paginationStep).length !== 1 ||
        job.steps.some(step => !["success", "failure", "skipped"].includes(step.conclusion)) ||
        !spec.requiredSteps.every(name => name === paginationStep || successful(name))) return null;
    return { ...identity, startedAt: job.started_at, completedAt: job.completed_at, runnerMs,
      qualification: false, failedStep: paginationStep };
  }
  if (!spec.requiredSteps.every(successful)) return null;
  return {
    ...identity, startedAt: job.started_at, completedAt: job.completed_at, runnerMs,
    qualification: successful("Run protected model-free SDK qualification"),
  };
}

function validCostAuthorization(cost) {
  return c.stringMatch(c.DIGEST, cost?.costPolicyDigest) && c.isCanonicalDate(cost?.costPolicyExpiresAt);
}

function mainIdentity(landed, job, runId, { costPolicyDigest, costPolicyExpiresAt }) {
  return {
    role,
    ...landed,
    runId,
    runAttempt: 1,
    checkSuiteId: job.checkSuiteId,
    runnerMs: spec.runnerMs,
    environment: spec.environment,
    costPolicyDigest,
    costPolicyExpiresAt,
    validUntil: Date.parse(costPolicyExpiresAt),
  };
}

function matchesMainClaim({ claim, delivery, landed, job, runId }) {
  return validCostAuthorization(claim) && c.stringMatch(/^[a-f0-9-]{36}$/, claim.claimId) &&
    positive(claim.deploymentId) && positive(claim.deploymentStatusId) &&
    same(claim, {
      version: 1, claimId: claim.claimId,
      ...mainIdentity(landed, job, runId, claim), jobId: job.jobId,
      deploymentId: claim.deploymentId, deploymentStatusId: claim.deploymentStatusId,
      authorizationSource: "github-rest",
    }) && c.stringMatch(/^[a-f0-9-]{36}$/, delivery?.sendId) &&
    same(delivery, { version: 1, claimDigest: c.hash(claim), status: "sending", sendId: delivery.sendId });
}

// Failure evidence can admit a repair of this single base, never a successful receipt.
async function verifiedPaginationFailure({ api, store, snapshot, head, runId }) {
  if (head !== "78ae1082eeb2d01abb3a6928b9ccc485c33f48f9" || runId !== "52448660691") return false;
  const failed = await readBoundMainResult({ api, store, snapshot, head, runId }, true);
  return failed?.pull === 458 && failed.tree === "106b0c7164ffa398753f0f423040ff6256d17174" &&
    failed.base === "3f912500a776b49cd771f10b17111f958c96a357" && failed.jobId === 162249064853 &&
    failed.failedStep === paginationStep && failed.qualification === false &&
    failed.policyReceiptDigest === "08d0d49c946ed2ec741105cda09b823d806ad535e236cb68cff5d1d9767e15bc" &&
    failed.terminalDigest === "b04d295fe14401ac59023f25c45be1a8278883c73ffc7c8837c92a4cd4437086";
}

async function readOwnerMainCIReceipt(input) {
  return readBoundMainResult(input, false);
}

async function readBoundMainResult({ api, store, snapshot, head, runId }, paginationFailure) {
  if (!sha(head) || !numericId(runId) || snapshot.legacy) return null;
  const [landed, job, claim, delivery, approvals] = await Promise.all([
    readLandedOwnerPR(api, store, snapshot, head),
    readMainJob(api, head, runId, "completed", paginationFailure),
    optional(() => store.readJson(claimPath(head), snapshot.ref)),
    optional(() => store.readJson(deliveryPath(head), snapshot.ref)),
    api.request("GET", ROOT + "/actions/runs/" + runId + "/approvals"),
  ]);
  const approval = approvals?.[0];
  if (!landed || !job || !matchesMainClaim({ claim, delivery, landed, job, runId }) ||
      !(Date.parse(job.startedAt) >= Date.parse(landed.mergedAt)) ||
      !(Date.parse(job.completedAt) <= Math.min(claim.validUntil, store.now())) ||
      !Array.isArray(approvals) || approvals.length !== 1 || approval?.state !== "approved" ||
      approval.user?.id !== 363868726 || approval.user.login !== "haide-factory-quota[bot]" ||
      approval.environments?.length !== 1 || approval.environments[0].id !== spec.id ||
      approval.environments[0].name !== spec.environment || (await store.read()).ref !== snapshot.ref) return null;
  return {
    ...landed, ...job, runId, runAttempt: 1, environmentId: spec.id, protectionRuleId: spec.ruleId,
    costPolicyDigest: claim.costPolicyDigest, costPolicyExpiresAt: claim.costPolicyExpiresAt,
    terminalDigest: c.hash({ landed, job, claim, delivery, approval }),
  };
}

async function approveOwnerMainCI({
  api, store, head, runId, authorizeCost, prepareApproval, checkApprovalSend = () => {},
  approvalRecoveryStore, requestApproval, signal, inspectOnly,
}) {
  if (!sha(head) || !numericId(runId)) return hold();
  const cost = authorizeCost(store.now());
  if (!validCostAuthorization(cost)) return hold();
  const validUntil = Date.parse(cost.costPolicyExpiresAt);
  const enoughTime = () => {
    const now = store.now();
    return now + spec.runnerMs < validUntil && same(authorizeCost(now), cost);
  };
  const read = async (path) => {
    signal?.throwIfAborted();
    if (!path.includes("per_page=")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete owner main CI evidence");
    return page.value;
  };
  async function observeBound() {
    signal?.throwIfAborted();
    const snapshot = await store.read();
    if (!enoughTime() || !(await checkOwnerMode(api, snapshot))) return null;
    const [landed, job] = await Promise.all([
      readLandedOwnerPR(api, store, snapshot, head),
      readMainJob(api, head, runId, "waiting"),
    ]);
    if (!landed || !job || !(Date.parse(job.createdAt) >= Date.parse(landed.mergedAt)) ||
        (await store.read()).ref !== snapshot.ref || !enoughTime()) return null;
    return { snapshot, identity: mainIdentity(landed, job, runId, cost), jobId: job.jobId };
  }
  try {
    const first = await observeBound();
    if (!first) return hold();
    const runPath = ROOT + "/actions/runs/" + runId;
    return await claimAndApproveWaitingJob({
      scope: {
        runId: Number(runId), runPath, runHead: head, isPr: false,
        environments: { [spec.environment]: spec.id }, roles: { [role]: spec },
      },
      role, spec,
      identity: first.identity,
      runPath,
      claimPath: claimPath(head),
      observeBound,
      store,
      read,
      signal,
      readWaitingJob: () => readMainJob(api, head, runId, "waiting"),
      approveWaitingProtection: (args) => approveWaitingProtection({
        ...args,
        async claim(proof) {
          if (inspectOnly || !(await args.claimAvailable(proof))) return false;
          await prepareApproval();
          return args.claim(proof);
        },
      }),
      requestApproval,
      inspectOnly,
      durableSend: true,
      approvalWindowOpen: enoughTime,
      checkApprovalSend,
      approvalRecoveryStore,
    });
  } catch (error) {
    signal?.throwIfAborted();
    return hold();
  }
}

// The gate has already re-read the merged PR, protected checks, runner claim
// and workflow blob. Get the parent required by the permit from that same
// profile so a new setup cannot silently miss a second SHA list in YAML.
function mainMeasurement(landed) {
  const profiles = require("./qualification-evidence.cjs");
  const subject = { base: landed?.base, pull: landed?.pull, workflowBlob: landed?.workflowBlob };
  if (!sha(subject.base) || !positive(subject.pull) || !sha(subject.workflowBlob)) return {};
  return Object.values(profiles).some(profile => profile?.setupMeasurement &&
    same(profile.setupMeasurement, subject)) ? { measurementBase: subject.base } : {};
}

async function authorizeOwnerMainCI({ api, store, env, event }) {
  const head = env.GITHUB_SHA;
  const runId = env.GITHUB_RUN_ID;
  if (!sha(head) || !numericId(runId) || env.GITHUB_ACTIONS !== "true" ||
      env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_REPOSITORY_ID !== "1453935262" ||
      env.GITHUB_JOB !== role || env.GITHUB_RUN_ATTEMPT !== "1" ||
      env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_REF_PROTECTED !== "true" || env.GITHUB_WORKFLOW_SHA !== head ||
      env.GITHUB_WORKFLOW_REF !== REPOSITORY + "/" + CI_WORKFLOW + "@refs/heads/main" ||
      env.GITHUB_ACTOR !== OWNER || env.GITHUB_ACTOR_ID !== "101267861" ||
      env.GITHUB_TRIGGERING_ACTOR !== OWNER || env.FACTORY_OWNER_MAIN_CI !== "true" ||
      event?.ref !== env.GITHUB_REF || event.after !== head || event.forced !== false ||
      !owner(event.sender) || !publicRepo(event.repository)) return hold();

  try {
    const snapshot = await store.read();
    if (!paused(snapshot, env)) return hold();
    const [landed, job, claim, delivery] = await Promise.all([
      readLandedOwnerPR(api, store, snapshot, head),
      readMainJob(api, head, runId, "in_progress"),
      optional(() => store.readJson(claimPath(head), snapshot.ref)),
      optional(() => store.readJson(deliveryPath(head), snapshot.ref)),
    ]);
    if (!landed || !job || landed.base !== event.before ||
        !matchesMainClaim({ claim, delivery, landed, job, runId }) ||
        (await store.read()).ref !== snapshot.ref || !(store.now() < claim.validUntil)) return hold();
    return { ok: true, reason: "OWNER_MAIN_CI_VERIFIED", runId, attempt: 1, ...mainMeasurement(landed) };
  } catch {
    return hold();
  }
}

module.exports = { mainMeasurement, approveOwnerMainCI, authorizeOwnerMainCI, readLandedOwnerPR, readOwnerMainCIReceipt, verifiedPaginationFailure };
