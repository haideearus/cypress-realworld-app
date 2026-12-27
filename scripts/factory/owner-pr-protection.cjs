const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { positive } = require("./native-ci-index.cjs");
const { claimAndApproveWaitingJob, owner } = require("./protected-job-claim.cjs");
const { specs, readOwnerPR, readOwnerJob } = require("./owner-pr-evidence.cjs");
const { claimPath, checkOwnerMode, readOwnerPlan } = require("./owner-pr-maintenance.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const {
  readBootstrapPR,
  readBootstrapJob,
  bootstrapChecksCurrent,
  validBootstrapTarget,
  bootstrapKeyFor,
} = require("./owner-pr-bootstrap-evidence.cjs");

const hold = () => ({ ok: false, reason: "HOLD_OWNER_PR_EVIDENCE" });
const same = (left, right) => c.json(left) === c.json(right);

function identityFor(plan, kind, job) {
  return {
    role: kind,
    head: plan.target.head,
    base: plan.target.base,
    merge: plan.target.merge,
    planDigest: c.hash(plan),
    runId: job.runId,
    runAttempt: 1,
    checkSuiteId: job.checkSuiteId,
    runnerMs: specs[kind].runnerMs,
    environment: specs[kind].environment,
  };
}

function matchingJob(plan, kind, job) {
  const expected = plan.jobs[kind];
  return (
    job &&
    job.runId === expected.runId &&
    job.jobId === expected.jobId &&
    job.checkSuiteId === expected.checkSuiteId &&
    job.head === expected.head &&
    job.action === expected.action
  );
}

async function matchesOwnerClaim(store, snapshot, plan, kind, job) {
  if (!matchingJob(plan, kind, job)) return false;
  try {
    const path = claimPath(job.runId);
    const [receipt, delivery] = await Promise.all([
      store.readJson(path, snapshot.ref),
      store.readJson(path.replace(/\.json$/, "-delivery.json"), snapshot.ref),
    ]);
    return (
      c.stringMatch(/^[a-f0-9-]{36}$/, receipt?.claimId) &&
      c.stringMatch(/^[a-f0-9-]{36}$/, delivery?.sendId) &&
      same(delivery, {
        version: 1,
        claimDigest: c.hash(receipt),
        status: "sending",
        sendId: delivery.sendId,
      }) &&
      positive(receipt.deploymentId) &&
      positive(receipt.deploymentStatusId) &&
      same(receipt, {
        version: 1,
        claimId: receipt.claimId,
        ...identityFor(plan, kind, job),
        jobId: job.jobId,
        deploymentId: receipt.deploymentId,
        deploymentStatusId: receipt.deploymentStatusId,
        authorizationSource: "github-rest",
      })
    );
  } catch (error) {
    if (error?.status === 404) return false;
    throw error;
  }
}

async function currentOwnerPR(api, plan, bootstrap = false, store, snapshot, hostedCheck) {
  const { pull, reviewId, reviewSource } = plan.target;
  const target = bootstrap
    ? await readBootstrapPR(api, reviewId, reviewSource, bootstrapKeyFor(plan.target), pull, { store, snapshot, hostedCheck })
    : await readOwnerPR(api, pull, reviewId, { store, snapshot });
  return same(plan.target, target);
}

async function ownerCIPassed(api, store, snapshot, plan, readJob = readOwnerJob) {
  const job = await readJob(api, plan.target, "verify", plan.jobs.verify.runId, "completed");
  return (
    job?.conclusion === "success" &&
    job.runnerMs <= specs.verify.runnerMs &&
    (await matchesOwnerClaim(store, snapshot, plan, "verify", job))
  );
}

function planOpen(snapshot, plan, now) {
  return !snapshot.legacy && snapshot.state.stopped === false && Date.parse(plan.expiresAt) > now;
}

async function approveOwnerProtection({
  api,
  store,
  plan,
  kind,
  signal,
  inspectOnly,
  ordinaryCostDeadline,
  approveWaitingProtection,
  requestApproval,
  bootstrap = false,
}) {
  const spec = specs[kind];
  if (bootstrap && !validBootstrapTarget(plan.target))
    return { status: 503, code: "HOLD_OWNER_PR_BOOTSTRAP_SCOPE" };
  const readPlan = bootstrap
    ? (authority, view) =>
        require("./owner-pr-bootstrap-state.cjs").readBootstrapPlan(
          authority, view, bootstrapKeyFor(plan.target))
    : readOwnerPlan;
  const readJob = bootstrap ? readBootstrapJob : readOwnerJob;
  const runId = plan.jobs[kind].runId;
  const runPath = `${ROOT}/actions/runs/${runId}`;
  const read = async (path) => {
    signal?.throwIfAborted();
    if (!path.includes("per_page=")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete owner PR protection evidence");
    return page.value;
  };
  const enoughTime = () => {
    const now = store.now();
    const costDeadline = ordinaryCostDeadline(now);
    return (
      Number.isFinite(costDeadline) &&
      now + spec.runnerMs < Math.min(costDeadline, Date.parse(plan.expiresAt))
    );
  };
  async function observeBound() {
    signal?.throwIfAborted();
    const snapshot = await store.read();
    if (
      !planOpen(snapshot, plan, store.now()) ||
      !enoughTime() ||
      !same(plan, await readPlan(store, snapshot))
    )
      return null;
    const [mode, current, job, ciPassed, currentChecks] = await Promise.all([
      checkOwnerMode(api, snapshot),
      currentOwnerPR(api, plan, bootstrap, store, snapshot),
      readJob(api, plan.target, kind, runId, "waiting"),
      kind !== "review" || ownerCIPassed(api, store, snapshot, plan, readJob),
      !bootstrap || bootstrapChecksCurrent(api, plan, kind),
    ]);
    if (
      !mode ||
      !current ||
      !ciPassed ||
      !currentChecks ||
      !matchingJob(plan, kind, job) ||
      (await store.read()).ref !== snapshot.ref ||
      !enoughTime()
    )
      return null;
    return { snapshot, identity: identityFor(plan, kind, job), jobId: job.jobId };
  }
  try {
    const first = await observeBound();
    if (!first) return { status: 503, code: "HOLD_OWNER_PR_EVIDENCE" };
    const { identity } = first;
    return await claimAndApproveWaitingJob({
      store,
      role: kind,
      spec,
      identity,
      runPath,
      claimPath: claimPath(runId),
      read,
      signal,
      observeBound,
      inspectOnly,
      approveWaitingProtection,
      requestApproval,
      durableSend: true,
      approvalWindowOpen: enoughTime,
      scope: {
        runId: Number(runId),
        runPath,
        runHead: identity.head,
        refSha: identity.merge,
        isPr: true,
        environments: { [spec.environment]: spec.id },
        roles: { [kind]: spec },
      },
      async readWaitingJob() {
        const job = await readJob(api, plan.target, kind, runId, "waiting");
        return matchingJob(plan, kind, job) ? { jobId: job.jobId } : null;
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    return { status: 503, code: "HOLD_OWNER_PR_PROTECTION" };
  }
}

async function authorizeOwnerJob({ api, store, kind, env, pr, base }) {
  try {
    const snapshot = await store.read();
    const plan = await readOwnerPlan(store, snapshot);
    if (!plan || plan.jobs[kind].runId !== env.GITHUB_RUN_ID) return null;
    if (
      !planOpen(snapshot, plan, store.now()) ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      env.GITHUB_EVENT_NAME !== "pull_request" ||
      env.GITHUB_SHA !== plan.target.merge ||
      env.GITHUB_WORKFLOW_SHA !== plan.target.merge ||
      (kind === "review" && (pr.number !== plan.target.pull || base !== plan.target.base)) ||
      (kind === "verify" &&
        (env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
          env.FACTORY_AUTOMATION_ENABLED !== "false" ||
          env.FACTORY_AUTOMERGE_ENABLED !== "false" ||
          !["", "false"].includes(env.FACTORY_ORDINARY_PICKUP_ENABLED) ||
          env.FACTORY_DEPLOYMENT_HOLD !== "true"))
    )
      return hold();
    const [job, current] = await Promise.all([
      readOwnerJob(api, plan.target, kind, env.GITHUB_RUN_ID, "in_progress"),
      currentOwnerPR(api, plan, false, store, snapshot),
    ]);
    return current &&
      (kind === "verify" || job?.action === env.FACTORY_PR_ACTION) &&
      (await matchesOwnerClaim(store, snapshot, plan, kind, job)) &&
      planOpen(snapshot, plan, store.now()) &&
      (await store.read()).ref === snapshot.ref
      ? { ok: true, runId: env.GITHUB_RUN_ID, attempt: 1 }
      : hold();
  } catch {
    return hold();
  }
}

async function verifyOwnerReview({ api, store, snapshot, context }) {
  const plan = await readOwnerPlan(store, snapshot);
  if (!plan || plan.target.pull !== context.number) return null;
  if (
    plan.target.head !== context.head ||
    plan.target.base !== context.base ||
    !planOpen(snapshot, plan, store.now())
  )
    return hold();
  const [ciPassed, current] = await Promise.all([
    ownerCIPassed(api, store, snapshot, plan),
    currentOwnerPR(api, plan, false, store, snapshot),
  ]);
  return ciPassed &&
    current &&
    planOpen(snapshot, plan, store.now()) &&
    (await store.read()).ref === snapshot.ref
    ? { ok: true, reason: "Owner PR independent review and native CI verified for this head" }
    : hold();
}

const bootstrapHold = () => ({ ok: false, reason: "HOLD_OWNER_PR_BOOTSTRAP_EVIDENCE" });
const bootstrapRepo = (repo) =>
  repo?.id === 1453935262 && repo.full_name === REPOSITORY && repo.private === false;

async function authorizeBootstrapJob({ api, store, kind, env, event }) {
  const spec = Object.hasOwn(specs, kind) && specs[kind];
  const request = event?.pull_request;
  const key = bootstrapKeyFor({ pull: request?.number, base: request?.base?.sha, branch: request?.head?.ref });
  if (
    !spec || !key ||
    env.GITHUB_JOB !== spec.key ||
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REPOSITORY !== REPOSITORY ||
    env.GITHUB_REPOSITORY_ID !== "1453935262" ||
    env.GITHUB_EVENT_NAME !== "pull_request" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.GITHUB_REF !== "refs/pull/" + request.number + "/merge" ||
    env.GITHUB_BASE_REF !== "main" ||
    env.GITHUB_HEAD_REF !== request.head.ref ||
    env.GITHUB_ACTOR !== OWNER ||
    env.GITHUB_ACTOR_ID !== "101267861" ||
    env.GITHUB_TRIGGERING_ACTOR !== OWNER ||
    env.FACTORY_OWNER_PR_BOOTSTRAP !== "true" ||
    env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
    env.FACTORY_ENABLED !== "true" ||
    env.FACTORY_AUTOMATION_ENABLED !== "false" ||
    env.FACTORY_AUTOMERGE_ENABLED !== "false" ||
    env.FACTORY_DISCOVERY_ENABLED !== "false" ||
    env.FACTORY_EVENT_PICKUP_ENABLED !== "false" ||
    env.FACTORY_DEPLOYMENT_HOLD !== "true" ||
    !["", "false"].includes(env.FACTORY_ORDINARY_PICKUP_ENABLED) ||
    !c.stringMatch(c.SHA, env.GITHUB_SHA) ||
    env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA ||
    event?.number !== request.number ||
    !owner(event.sender) ||
    !bootstrapRepo(event.repository) ||
    !bootstrapRepo(request.base?.repo) ||
    !bootstrapRepo(request.head?.repo) ||
    request.base.ref !== "main"
  )
    return bootstrapHold();
  try {
    const snapshot = await store.read();
    const plan = await require("./owner-pr-bootstrap-state.cjs").readBootstrapPlan(store, snapshot, key);
    if (
      !plan || plan.target.pull !== request.number ||
      !planOpen(snapshot, plan, store.now()) ||
      plan.target.head !== request.head.sha ||
      plan.target.merge !== env.GITHUB_SHA ||
      plan.jobs[kind].runId !== env.GITHUB_RUN_ID
    )
      return bootstrapHold();
    const [job, current, ciPassed] = await Promise.all([
      readBootstrapJob(api, plan.target, kind, env.GITHUB_RUN_ID, "in_progress"),
      currentOwnerPR(api, plan, true, store, snapshot, kind),
      kind === "verify" || ownerCIPassed(api, store, snapshot, plan, readBootstrapJob),
    ]);
    return current &&
      ciPassed &&
      (kind === "verify" || job?.action === event.action) &&
      (await matchesOwnerClaim(store, snapshot, plan, kind, job)) &&
      planOpen(snapshot, plan, store.now()) &&
      (await store.read()).ref === snapshot.ref
      ? { ok: true, reason: "OWNER_PR_BOOTSTRAP_VERIFIED", runId: env.GITHUB_RUN_ID, attempt: 1 }
      : bootstrapHold();
  } catch {
    return bootstrapHold();
  }
}

module.exports = {
  approveOwnerProtection,
  authorizeOwnerJob,
  authorizeBootstrapJob,
  matchesOwnerClaim,
  verifyOwnerReview,
};
