const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { CI_WORKFLOW, numericId, positive } = require("./native-ci-index.cjs");
const { factoryBot, factoryDeploymentScope } = require("./main-ci-protection.cjs");
const { claimAndApproveWaitingJob, owner } = require("./protected-job-claim.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { PICKUP_BASE, PICKUP_BRANCH, SUCCESSOR_BASE, SUCCESSOR_BRANCH, TRIAGE_RECOVERY_BASE, TRIAGE_RECOVERY_BRANCH,
  DURABLE_APPROVAL_BASE, DURABLE_APPROVAL_BRANCH, durableApprovalScope, qualificationQuiescent, pickupFailedPath,
  durableApprovalFailedPath, DURABLE_APPROVAL_RETRY_MAIN_MINUTES,
  qualificationTerminalPath, FOLLOW_UP_CAP_MS, PICKUP_TOTAL_CAP_MS, claimPath,
  loadQualification, roles, planRole, runnerMs, settings, independentReviewMatches, optionalRecord, standardRunner,
  BUDGET_RELEASE_BASE, BUDGET_RELEASE_BRANCH } =
  require("./recovery-pr-qualification.cjs");

const mainPaths = base => ({ planPath: "first-main-qualification/pickup-main-" + base + ".json",
  terminalPath: "first-main-qualification/terminal-pickup-main-" + base + ".json" });
const { planPath: pickupMainPath, terminalPath: pickupMainTerminalPath } = mainPaths(PICKUP_BASE);
const mainQualifications = {
  [PICKUP_BASE]: { branch: PICKUP_BRANCH, versions: [5, 6] },
  [SUCCESSOR_BASE]: { branch: SUCCESSOR_BRANCH, versions: [7] },
  [TRIAGE_RECOVERY_BASE]: { branch: TRIAGE_RECOVERY_BRANCH, versions: [8] },
  [DURABLE_APPROVAL_BASE]: { branch: DURABLE_APPROVAL_BRANCH, versions: [9, 10] },
  [BUDGET_RELEASE_BASE]: { branch: BUDGET_RELEASE_BRANCH, versions: [11] },
};
const spec = { ...roles.verify, id: 29289083488, ruleId: 74884439 };
const mainCapFor = pr => runnerMs(pr.version === 10 ? { timeoutMinutes: DURABLE_APPROVAL_RETRY_MAIN_MINUTES } : spec);
const wholeRunnerCapMs = PICKUP_TOTAL_CAP_MS;
const requiredSteps = [
  "Verify the live ledger before running candidate code", "Require current runner-time admission",
  "Smoke-test actual discovery image and browser login without AI", "API and browser regression tests without cloud recording",
];
const hold = reason => ({ ok: false, reason });
const same = (left, right) => c.json(left) === c.json(right);
const sha = value => c.stringMatch(c.SHA, value);
const digest = value => c.stringMatch(c.DIGEST, value);
const publicRepo = repo => repo?.id === 1453935262 && repo.full_name === ROOT.slice(7) && repo.private === false;

function validPickupMain(plan, now = -Infinity, base = PICKUP_BASE) {
  return c.exact(plan, ["version", "head", "pull", "runId", "qualificationDigest", "prSettlementDigest", "expiresAt"]) &&
    plan.version === 1 && sha(plan.head) && plan.head !== base && positive(plan.pull) && numericId(plan.runId) &&
    digest(plan.qualificationDigest) && digest(plan.prSettlementDigest) && c.isCanonicalDate(plan.expiresAt) &&
    Date.parse(plan.expiresAt) > now;
}

function boundedPRUsage(pr, receipt, priorRunnerMs, mainCapMs) {
  return c.exact(receipt, ["version", "planDigest", "pull", "head", "approvedRunnerMs", "actualRunnerMs", "checks",
    "wholeRunnerCapMs", "wholeActualRunnerMs"]) && receipt.version === 1 && receipt.planDigest === c.hash(pr) &&
    receipt.pull === pr.pull && receipt.head === pr.head && receipt.approvedRunnerMs === FOLLOW_UP_CAP_MS &&
    receipt.wholeRunnerCapMs === ([6, 7, 8, 9, 10, 11].includes(pr.version) ? wholeRunnerCapMs : FOLLOW_UP_CAP_MS) &&
    receipt.wholeActualRunnerMs === receipt.actualRunnerMs + priorRunnerMs &&
    receipt.wholeActualRunnerMs + mainCapMs <= wholeRunnerCapMs &&
    c.exact(receipt.checks, ["verify", "review"]) && Object.entries(receipt.checks).every(([kind, check]) =>
      c.exact(check, ["runId", "runAttempt", "checkSuiteId", "jobId", "runnerMs", "evidenceDigest"]) &&
      check.runId === pr.runs[kind] && check.runAttempt === 1 && positive(check.checkSuiteId) && positive(check.jobId) &&
      positive(check.runnerMs) && check.runnerMs <= runnerMs(planRole(pr, kind)) && digest(check.evidenceDigest)) &&
    receipt.actualRunnerMs === receipt.checks.verify.runnerMs + receipt.checks.review.runnerMs;
}

async function landedQualification({ store, snapshot, get, plan, base, historical = false }) {
  const [pr, receipt, branch, pull, commit, file] = await Promise.all([
    loadQualification(store, snapshot.ref, -Infinity, { base, planDigest: plan.qualificationDigest }),
    store.readJson(qualificationTerminalPath(base), snapshot.ref, plan.prSettlementDigest),
    get("/branches/main"), get("/pulls/" + plan.pull), get("/git/commits/" + plan.head),
    get("/contents/" + CI_WORKFLOW + "?ref=" + plan.head),
  ]);
  const { branch: branchName, versions } = mainQualifications[base];
  if (!pr || !versions.includes(pr.version) || pr.pull !== plan.pull ||
      [pr.head, pr.merge].includes(plan.head) || Object.values(pr.runs).includes(plan.runId) ||
      branch?.name !== "main" || branch.protected !== true || (!historical && branch.commit?.sha !== plan.head) ||
      pull?.number !== plan.pull || pull.state !== "closed" || pull.merged !== true || pull.draft !== false ||
      pull.merge_commit_sha !== plan.head || !owner(pull.user) || !factoryBot(pull.merged_by) ||
      pull.head?.sha !== pr.head || pull.head.ref !== branchName || !publicRepo(pull.head.repo) ||
      pull.base?.sha !== base || pull.base.ref !== "main" || !publicRepo(pull.base.repo) ||
      !Number.isFinite(Date.parse(pull.merged_at)) || Date.parse(pull.merged_at) >= Date.parse(pr.expiresAt) ||
      commit?.sha !== plan.head || commit.tree?.sha !== pr.tree ||
      commit.parents?.length !== 1 || commit.parents[0]?.sha !== base ||
      file?.type !== "file" || file.path !== CI_WORKFLOW || file.sha !== pr.workflows.verify ||
      !(await durableApprovalScope(get, pr, pull)))
    return null;
  const failurePath = pr.version === 10 ? durableApprovalFailedPath : pr.version === 6 ? pickupFailedPath : null;
  const failure = failurePath ? await store.readJson(failurePath, snapshot.ref, pr.failedDigest) : null;
  const mainCapMs = mainCapFor(pr);
  if ((failure && [failure.verify.runId, failure.review.runId].includes(plan.runId)) ||
      !boundedPRUsage(pr, receipt, failure?.actualRunnerMs ?? 0, mainCapMs)) return null;
  const review = await store.readJson("first-main-qualification/review-" + pr.reviewDigest + ".json", snapshot.ref, pr.reviewDigest);
  if (!await independentReviewMatches(get, review, pr, Date.parse(pull.merged_at))) return null;
  return { receipt, mergedAt: pull.merged_at, mainCapMs };
}

async function readMainJob(get, plan, status, mergedAt) {
  const path = "/actions/runs/" + plan.runId;
  const [latest, run, roster] = await Promise.all([get(path), get(path + "/attempts/1"),
    get(path + "/attempts/1/jobs?per_page=100")]);
  const success = status === "completed" ? "success" : null;
  const matches = data => data?.id === Number(plan.runId) && data.run_attempt === 1 && positive(data.check_suite_id) &&
    data.workflow_id === spec.workflowId && data.event === "push" && data.path === CI_WORKFLOW &&
    data.head_branch === "main" && data.head_sha === plan.head && factoryBot(data.actor) && factoryBot(data.triggering_actor) &&
    publicRepo(data.repository) && publicRepo(data.head_repository) && data.status === status && data.conclusion === success &&
    Date.parse(data.created_at) >= Date.parse(mergedAt) && Date.parse(data.created_at) < Date.parse(plan.expiresAt);
  const [job] = roster?.jobs ?? [];
  if (!matches(latest) || !matches(run) || latest.check_suite_id !== run.check_suite_id ||
      roster?.total_count !== 1 || roster.jobs?.length !== 1 || !positive(job?.id) || job.name !== spec.job ||
      job.run_id !== Number(plan.runId) || job.run_attempt !== 1 || job.head_sha !== plan.head ||
      !same(job.labels, ["ubuntu-latest"]) || job.status !== status || job.conclusion !== success)
    return null;
  const runner = status === "waiting" ? [0, null].includes(job.runner_id) && [0, null].includes(job.runner_group_id) &&
    ["", null].includes(job.runner_name) && ["", null].includes(job.runner_group_name) &&
    Array.isArray(job.steps) && job.steps.length === 0 : standardRunner(job);
  return runner ? { run, job } : null;
}

function claimIdentity(plan, run, mainCapMs) {
  return { role: "main", head: plan.head, merge: plan.head, planDigest: c.hash(plan), runId: plan.runId, runAttempt: 1,
    checkSuiteId: run.check_suite_id, runnerMs: mainCapMs, environment: spec.environment };
}

async function readMainClaim({ store, snapshot, get, plan, landing, status }) {
  const [row, claim] = await Promise.all([
    readMainJob(get, plan, status, landing.mergedAt), store.readJson(claimPath("main", plan.runId), snapshot.ref),
  ]);
  if (!row) return null;
  const { run, job } = row;
  const { mainCapMs } = landing;
  const identity = claimIdentity(plan, run, mainCapMs);
  if (!c.exact(claim, ["version", "claimId", "jobId", "deploymentId", "deploymentStatusId", "authorizationSource",
    ...Object.keys(identity)]) || claim.version !== 1 || !c.stringMatch(/^[a-f0-9-]{36}$/, claim.claimId) ||
      claim.jobId !== job.id || !positive(claim.deploymentId) || !positive(claim.deploymentStatusId) ||
      claim.authorizationSource !== "github-rest" || !Object.entries(identity).every(([key, value]) => claim[key] === value))
    return null;
  if (status !== "completed") return { claim };
  const elapsed = Date.parse(job.completed_at) - Date.parse(job.started_at);
  const precision = job.started_at?.length === 20 || job.completed_at?.length === 20 ? 999 : 0;
  if (!(Date.parse(job.started_at) >= Date.parse(landing.mergedAt) && Date.parse(job.started_at) < Date.parse(plan.expiresAt)) ||
      !Number.isSafeInteger(elapsed) || elapsed < 0 || !positive(elapsed + precision) || elapsed + precision > mainCapMs ||
      !Array.isArray(job.steps) || !requiredSteps.every(name => {
        const steps = job.steps.filter(step => step?.name === name);
        return steps.length === 1 && steps[0].status === "completed" && steps[0].conclusion === "success";
      })) return null;
  return { jobId: job.id, checkSuiteId: run.check_suite_id, runnerMs: elapsed + precision,
    evidenceDigest: c.hash({ claim, run, job }) };
}

async function authorizePickupMaintenanceMain({ env, event, api, store }) {
  const base = event?.before;
  if (!sha(env.GITHUB_SHA) || env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA || env.GITHUB_REPOSITORY !== ROOT.slice(7) ||
      env.GITHUB_REPOSITORY_ID !== "1453935262" || env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_RUN_ATTEMPT !== "1" || !numericId(env.GITHUB_RUN_ID) || env.GITHUB_JOB !== spec.key ||
      env.GITHUB_ACTOR_ID !== "356310548" || env.GITHUB_ACTOR !== "haideearus-software-factory[bot]" ||
      env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_ACTOR ||
      !Object.entries(settings).every(([name, value]) => env[name] === value) ||
      !Object.hasOwn(mainQualifications, base) || event.after !== env.GITHUB_SHA || event.ref !== env.GITHUB_REF || event.forced !== false ||
      !publicRepo(event.repository) || !factoryBot(event.sender)) return hold("HOLD_QUALIFICATION_CONTEXT");
  try {
    const snapshot = await store.read();
    if (!qualificationQuiescent(snapshot, base)) return hold("HOLD_QUALIFICATION_STOP");
    const plan = await store.readJson(mainPaths(base).planPath, snapshot.ref);
    if (!validPickupMain(plan, store.now(), base) || plan.head !== env.GITHUB_SHA || plan.runId !== env.GITHUB_RUN_ID)
      return hold("HOLD_QUALIFICATION_RESERVATION");
    const get = path => api.request("GET", ROOT + path);
    const args = { store, snapshot, get, plan, base };
    const landing = await landedQualification(args);
    const proof = landing && await readMainClaim({ ...args, landing, status: "in_progress" });
    return proof && (await store.read()).ref === snapshot.ref && validPickupMain(plan, store.now(), base)
      ? { ok: true, runId: plan.runId } : hold("HOLD_QUALIFICATION_EVIDENCE");
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

function provider(api, signal) {
  return async endpoint => {
    signal?.throwIfAborted();
    if (!endpoint.includes("per_page=")) return api.request("GET", endpoint);
    const page = await api.readPage(endpoint);
    if (page?.link !== null) throw Error("Incomplete qualification evidence");
    return page.value;
  };
}

async function storageClear(get, runId) {
  const [caches, artifacts] = await Promise.all([get("/actions/cache/usage"),
    get("/actions/runs/" + runId + "/artifacts?per_page=100")]);
  return caches?.full_name === ROOT.slice(7) && caches.active_caches_count === 0 && caches.active_caches_size_in_bytes === 0 &&
    artifacts?.total_count === 0 && artifacts.artifacts?.length === 0;
}

async function observeWaiting({ store, snapshot, get, plan, checkCost, base }) {
  if (!qualificationQuiescent(snapshot, base) || !validPickupMain(plan, store.now(), base) || await checkCost() !== true) return null;
  const [protection, variables, storage, landing] = await Promise.all([
    get("/branches/main/protection/required_status_checks"),
    Promise.all(Object.entries(settings).map(async ([name, value]) => {
      const current = await get("/actions/variables/" + name);
      return current?.name === name && current.value === value;
    })),
    storageClear(get, plan.runId), landedQualification({ store, snapshot, get, plan, base }),
  ]);
  if (!landing || !storage || !variables.every(Boolean) || protection?.strict !== true ||
      !same(protection.checks?.map(({ context, app_id }) => [context, app_id]).sort(),
        [["Factory review gate", 15368], ["verify", 15368]])) return null;
  const observed = await readMainJob(get, plan, "waiting", landing.mergedAt);
  return observed && await checkCost() === true && (await store.read()).ref === snapshot.ref ?
    { ...observed, mainCapMs: landing.mainCapMs } : null;
}

async function reservePickupMaintenanceMain({ store, api, plan, checkCost, signal, base = PICKUP_BASE }) {
  if (!Object.hasOwn(mainQualifications, base)) return hold("HOLD_QUALIFICATION_CONTEXT");
  const { planPath, terminalPath } = mainPaths(base);
  const get = path => provider(api, signal)(ROOT + path);
  const available = async snapshot => !await optionalRecord(store, planPath, snapshot.ref) &&
    !await optionalRecord(store, terminalPath, snapshot.ref) &&
    await observeWaiting({ store, snapshot, get, plan, checkCost, base });
  try {
    const before = await store.read();
    const observed = await available(before);
    if (!observed) return hold("HOLD_QUALIFICATION_RESERVATION");
    const ref = await store.save(before.state, { [planPath]: c.json(plan) }, before.ref, {
      async beforeRef() {
        if (!await available(before)) c.fail("Pickup maintenance reservation prerequisites changed");
      },
    });
    return { ok: true, ref, runnerMs: observed.mainCapMs, wholeRunnerCapMs };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

async function approvePickupMaintenanceMain({ store, api, expectedPlanDigest, checkCost, requestApproval,
  signal, base = PICKUP_BASE, inspectOnly = false, poll = approveWaitingProtection }) {
  const read = provider(api, signal);
  const get = path => read(ROOT + path);
  const observeBound = async () => {
    const snapshot = await store.read();
    const plan = await store.readJson(mainPaths(base).planPath, snapshot.ref, expectedPlanDigest);
    const observed = await observeWaiting({ store, snapshot, get, plan, checkCost, base });
    return observed ? { snapshot, identity: claimIdentity(plan, observed.run, observed.mainCapMs), jobId: observed.job.id } : null;
  };
  try {
    if (!digest(expectedPlanDigest) || !Object.hasOwn(mainQualifications, base))
      return { status: 503, code: "HOLD_QUALIFICATION_CONTEXT" };
    const first = await observeBound();
    const deployment = factoryDeploymentScope();
    if (!first || !deployment) return { status: 503, code: "HOLD_QUALIFICATION_EVIDENCE" };
    const { identity } = first;
    const runPath = ROOT + "/actions/runs/" + identity.runId;
    return await claimAndApproveWaitingJob({ store, observeBound, role: "main", spec, identity, runPath,
      claimPath: claimPath("main", identity.runId), approveWaitingProtection: poll, requestApproval, read, signal, inspectOnly,
      matchesDeploymentCreator: factoryBot,
      scope: { ...deployment, runId: Number(identity.runId), runPath, runHead: identity.head, refSha: identity.head, isPr: false,
      environments: { [spec.environment]: spec.id }, roles: { main: { ...spec, runnerMs: identity.runnerMs } } },
      async readWaitingJob() {
        const latest = await observeBound();
        return same(latest?.identity, identity) ? { jobId: latest.jobId } : null;
      },
    });
  } catch {
    return { status: 503, code: "HOLD_QUALIFICATION_EVIDENCE" };
  }
}

async function terminalReceipt({ store, snapshot, get, plan, base, historical }) {
  if (!validPickupMain(plan, -Infinity, base)) return null;
  const args = { store, snapshot, get, plan, base, historical };
  const landing = await landedQualification(args);
  const usage = landing && await readMainClaim({ ...args, landing, status: "completed" });
  if (!usage) return null;
  return { version: 1, planDigest: c.hash(plan), qualificationDigest: plan.qualificationDigest,
    prSettlementDigest: plan.prSettlementDigest, head: plan.head, pull: plan.pull, runId: plan.runId, ...usage,
    wholeRunnerCapMs, wholeActualRunnerMs: landing.receipt.wholeActualRunnerMs + usage.runnerMs };
}

async function settlePickupMaintenanceMain({ store, api, expectedPlanDigest, signal, base = PICKUP_BASE }) {
  try {
    if (!digest(expectedPlanDigest) || !Object.hasOwn(mainQualifications, base)) return hold("HOLD_QUALIFICATION_CONTEXT");
    const { planPath, terminalPath } = mainPaths(base);
    const get = path => provider(api, signal)(ROOT + path);
    const snapshot = await store.read();
    if (!qualificationQuiescent(snapshot, base)) return hold("HOLD_QUALIFICATION_STOP");
    const plan = await store.readJson(planPath, snapshot.ref, expectedPlanDigest);
    const receipt = await terminalReceipt({ store, snapshot, get, plan, base });
    if (!receipt || !await storageClear(get, plan.runId)) return hold("HOLD_QUALIFICATION_TERMINAL");
    const prior = await optionalRecord(store, terminalPath, snapshot.ref);
    if (prior) return same(prior, receipt) ? { ok: true, replayed: true, receipt: prior } : hold("HOLD_QUALIFICATION_TERMINAL");
    const ref = await store.save(snapshot.state, { [terminalPath]: c.json(receipt) }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (fresh.ref !== snapshot.ref || !qualificationQuiescent(fresh, base) || !await storageClear(get, plan.runId) ||
            !same(await terminalReceipt({ store, snapshot: fresh, get, plan, base }), receipt) || (await store.read()).ref !== fresh.ref)
          c.fail("Pickup maintenance terminal evidence changed");
      },
    });
    return { ok: true, ref, receipt };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

async function readPickupMaintenanceMain({ store, snapshot, get, head, historical = false, base = PICKUP_BASE, receiptDigest }) {
  try {
    if (snapshot.legacy || !sha(head) || !Object.hasOwn(mainQualifications, base) ||
        (base !== PICKUP_BASE && !digest(receiptDigest)) || (base === DURABLE_APPROVAL_BASE && historical)) return null;
    const { planPath, terminalPath } = mainPaths(base);
    const saved = await store.readJson(terminalPath, snapshot.ref, receiptDigest);
    if (saved?.head !== head || !digest(saved.planDigest)) return null;
    const plan = await store.readJson(planPath, snapshot.ref, saved.planDigest);
    const receipt = await terminalReceipt({ store, snapshot, get, plan, base, historical });
    if (!receipt || !same(saved, receipt)) return null;
    const { pull, runId, runnerMs, evidenceDigest } = receipt;
    return { head, pull, runId, runnerMs, evidenceDigest };
  } catch {
    return null;
  }
}

module.exports = { pickupMainPath, pickupMainTerminalPath, mainPaths, authorizePickupMaintenanceMain, readPickupMaintenanceMain,
  reservePickupMaintenanceMain, approvePickupMaintenanceMain, settlePickupMaintenanceMain };
