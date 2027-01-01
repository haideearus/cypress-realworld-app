const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { routeKey, numericId, positive, CI_CLEANUP_MS } = require("./native-ci-index.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const { reserveStage, bindRunnerGrant } = require("./resource-policy.cjs");
const { PICKUP_WINDOW_MS, pickupWindowStart } = require("./wake-contract.cjs");
const { matchesPublishedPullAuthor } = require("./factory-pr-identity.cjs");

const workflow = ".github/workflows/factory-review-status.yml";
const jobName = "Factory review gate";
const gateStep = "Verify exact-head review with current trusted main";
const hold = () => ({ ok: false, reason: "HOLD_NATIVE_REVIEW_REFRESH" });
const read = (api, path) => api.request("GET", ROOT + path);
const same = (left, right) => c.json(left) === c.json(right);
const reservationProofs = new WeakMap();
const settlementProofs = new WeakMap();

function readProof(proofs, proof, store) {
  const entry = proofs.get(proof);
  return entry?.store === store ? entry : null;
}

function matchesPull(pr, scope) {
  return (
    pr?.number === scope.pullRequest &&
    pr.head?.sha === scope.head &&
    pr.head.ref === scope.branch &&
    pr.base?.ref === "main" &&
    pr.base.sha === scope.base &&
    publicRepository(pr.head.repo, scope.repositoryId) &&
    publicRepository(pr.base.repo, scope.repositoryId)
  );
}

function matchesAssociation(pr, scope) {
  return (
    pr?.number === scope.pullRequest &&
    pr.url === `https://api.github.com${ROOT}/pulls/${scope.pullRequest}` &&
    pr.head?.sha === scope.head &&
    pr.head.ref === scope.branch &&
    pr.base?.ref === "main" &&
    pr.base.sha === scope.base &&
    [pr.head.repo, pr.base.repo].every(
      (repo) =>
        repo?.id === Number(scope.repositoryId) && repo.url === `https://api.github.com${ROOT}`
    )
  );
}

function associated(row, scope, kind, mergedProof) {
  if (row.pull_requests?.length === 1) return matchesAssociation(row.pull_requests[0], scope);
  return Boolean(mergedProof && matchesAssociation(
    require("./qualification-evidence.cjs").mergedAssociation(row, mergedProof, kind), scope
  ));
}

function matchesRun(run, scope, { runId, runAttempt, workflowId, checkSuiteId }, mergedProof) {
  return (
    run?.id === Number(runId) &&
    run.run_attempt === runAttempt &&
    run.workflow_id === Number(workflowId) &&
    run.check_suite_id === Number(checkSuiteId) &&
    run.path === workflow &&
    run.event === "pull_request" &&
    run.head_sha === scope.head &&
    run.head_branch === scope.branch &&
    run.actor?.id === Number(scope.publisherId) &&
    run.triggering_actor?.id === Number(scope.publisherId) &&
    publicRepository(run.repository, scope.repositoryId) &&
    publicRepository(run.head_repository, scope.repositoryId) &&
    associated(run, scope, "gate", mergedProof)
  );
}

function reviewTerminalEvidence(run, roster, allowSkipped = false) {
  if (
    !Array.isArray(roster?.jobs) ||
    roster.jobs.length !== 1 ||
    roster.jobs[0]?.name !== jobName ||
    (!allowSkipped && roster.jobs[0]?.conclusion === "skipped")
  )
    return null;
  const jobs = readAttemptJobs({
    roster: { ...roster, jobs: [{ ...roster.jobs[0], name: "gate" }] },
    run,
    keys: new Set(["gate"]),
  });
  return jobs ? { run, jobs, evidenceDigest: c.hash({ run, jobs }) } : null;
}

// A protected job can retain status "waiting" after the cancellation.
// Only reconcile the pinned, unallocated gates. Never normalize a success
// or treat the stale job field alone as evidence that the runner stopped.
async function cancelledGateReceipt(api, scope, identity, roster) {
  const { runId, runAttempt, checkSuiteId } = identity;
  const job = roster?.jobs?.[0];
  const plan = require("./ordinary-recovery-cases.cjs").lookup(Number(scope.branch?.split("agent/factory-")[1]));
  if (!plan || plan.before === plan.after || scope.pullRequest !== plan.pr || scope.head !== plan.head ||
      scope.base !== plan.base || scope.branch !== "agent/factory-" + plan.issue ||
      plan.gate !== runId || runAttempt !== 1 || !numericId(checkSuiteId) ||
      roster?.total_count !== 1 || roster.jobs?.length !== 1 ||
      job?.id !== Number(plan.gateJob) || job.name !== jobName || job.run_id !== Number(runId) ||
      job.run_attempt !== 1 || job.head_sha !== plan.head || job.conclusion !== "cancelled" ||
      !["waiting", "completed"].includes(job.status) || !Number.isFinite(Date.parse(job.completed_at)) ||
      ![null, 0].includes(job.runner_id) || ![null, ""].includes(job.runner_name) ||
      ![null, 0].includes(job.runner_group_id) || ![null, ""].includes(job.runner_group_name) ||
      job.steps?.length !== 0 || job.check_run_url !== "https://api.github.com" + ROOT + "/check-runs/" + plan.gateJob)
    return null;
  const [check, run] = await Promise.all([
    read(api, "/check-runs/" + plan.gateJob),
    read(api, "/actions/runs/" + runId),
  ]);
  if (!matchesRun(run, scope, identity) || run.status !== "completed" || run.conclusion !== "cancelled" ||
      check?.id !== job.id || check.name !== jobName || check.head_sha !== plan.head ||
      check.app?.id !== 15368 || check.check_suite?.id !== Number(checkSuiteId) ||
      !["waiting", "completed"].includes(check.status) || check.conclusion !== "cancelled" ||
      check.completed_at !== job.completed_at || !associated(check, scope, "check") ||
      check.details_url !== `https://github.com/${REPOSITORY}/actions/runs/${runId}/job/${job.id}`) return null;
  return { roster: { ...roster, jobs: [{ ...job, status: "completed" }] }, check: { ...check, status: "completed" } };
}

async function reviewJob(api, scope, identity, outcome, { requireDenial = false, allowSkipped = false, mergedProof } = {}) {
  const { runId, runAttempt } = identity;
  const raw = await read(api, `/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`);
  const cancelled = outcome === "cancelled" && raw?.jobs?.[0]?.status === "waiting"
    ? await cancelledGateReceipt(api, scope, identity, raw) : null;
  const roster = cancelled?.roster ?? raw;
  const run = {
    workflowPath: workflow,
    workflowSha: scope.base,
    head: scope.head,
    requestKey: identity.requestKey ?? "native-review-check",
    runId,
    runAttempt,
  };
  const evidence = reviewTerminalEvidence(run, roster, allowSkipped);
  if (!evidence) return null;
  const jobOutcome = evidence.jobs[0].conclusion;
  // The workflow itself can succeed even when its only job was skipped.
  if (jobOutcome !== outcome &&
      !(allowSkipped && jobOutcome === "skipped" && ["success", "failure", "cancelled"].includes(outcome))) return null;
  const [job] = roster.jobs;
  const verify = job.steps?.filter((step) => step.name === gateStep);
  if (requireDenial && !(verify?.length === 1 && verify[0].conclusion === "failure")) return null;
  if (jobOutcome === "success" && !(verify?.length === 1 && verify[0].conclusion === "success"))
    return null;
  const prefix = "https://api.github.com" + ROOT + "/check-runs/";
  const checkId = job.check_run_url?.startsWith(prefix)
    ? job.check_run_url.slice(prefix.length)
    : null;
  if (!numericId(checkId)) return null;
  const check = cancelled?.check ?? await read(api, "/check-runs/" + checkId);
  if (
    check?.id !== Number(checkId) ||
    check.app?.id !== 15368 ||
    check.name !== jobName ||
    check.check_suite?.id !== Number(identity.checkSuiteId) ||
    check.head_sha !== scope.head ||
    check.status !== "completed" ||
    check.conclusion !== jobOutcome ||
    check.details_url !== `https://github.com/${REPOSITORY}/actions/runs/${runId}/job/${job.id}` ||
    !associated(check, scope, "check", mergedProof)
  )
    return null;
  return { jobId: String(job.id), checkId, evidence };
}

async function gateBlob(api, ref) {
  const file = await read(api, `/contents/${workflow}?ref=${ref}`);
  return file?.type === "file" && file.path === workflow && c.stringMatch(c.SHA, file.sha)
    ? file.sha
    : null;
}

async function failedAlias(api, scope, position, check) {
  const runId = gateRunId(check, scope.head);
  if (
    !runId ||
    runId === position.runId ||
    check.conclusion !== "failure" ||
    !positive(check.check_suite?.id) ||
    check.pull_requests?.length !== 1 ||
    !matchesAssociation(check.pull_requests[0], scope)
  )
    return false;
  const run = await read(api, `/actions/runs/${runId}/attempts/1`);
  const eventTitle = `Factory review PR #${scope.pullRequest} ${scope.head} `;
  return (
    positive(run?.actor?.id) &&
    matchesRun(
      run,
      { ...scope, publisherId: String(run.actor.id) },
      {
        runId,
        runAttempt: 1,
        workflowId: position.workflowId,
        checkSuiteId: String(check.check_suite.id),
      }
    ) &&
    run.status === "completed" &&
    run.conclusion === "failure" &&
    ["labeled", "reopened", "ready_for_review"].some(
      (event) => run.display_title === eventTitle + event
    )
  );
}

async function readPriorReviewCheck({ api, scope, runId, fundedInitialRun = false }) {
  if (!numericId(runId)) return null;
  try {
    const [defined, latest, baseBlob, headBlob] = await Promise.all([
      read(api, "/actions/workflows/factory-review-status.yml"),
      read(api, `/actions/runs/${runId}`),
      gateBlob(api, scope.base),
      gateBlob(api, scope.head),
    ]);
    if (
      !positive(defined?.id) ||
      defined.path !== workflow ||
      defined.state !== "active" ||
      baseBlob !== scope.workflowBlob ||
      headBlob !== scope.workflowBlob ||
      !positive(latest?.check_suite_id) ||
      !positive(latest.run_attempt) ||
      latest.run_attempt >= 51
    )
      return null;
    const position = {
      runId,
      runAttempt: latest.run_attempt,
      workflowId: String(defined.id),
      checkSuiteId: String(latest.check_suite_id),
    };
    const exact = await read(api, `/actions/runs/${runId}/attempts/${position.runAttempt}`);
    if (
      ![latest, exact].every(
        (run) =>
          matchesRun(run, scope, position) &&
          run.status === "completed" &&
          ["failure", "success"].includes(run.conclusion) &&
          run.conclusion === latest.conclusion
      )
    )
      return null;
    const job = await reviewJob(
      api,
      scope,
      position,
      latest.conclusion,
      { requireDenial: latest.conclusion === "failure" }
    );
    if (!job) return null;
    const newest = await latestGate(api, scope.head);
    if (
      newest?.id !== Number(job.checkId) &&
      !(fundedInitialRun && (await failedAlias(api, scope, position, newest)))
    )
      return null;
    return { ...position, runAttempt: position.runAttempt + 1, jobId: job.jobId };
  } catch {
    return null;
  }
}

function reserveCheck(lifecycle, scope, prior) {
  const bounds = lifecycle.runnerBudget?.profile.jobs["review-check"];
  if (
    lifecycle.kind !== "ticket" ||
    lifecycle.dependencyOrigin ||
    lifecycle.observationTrial ||
    lifecycle.head !== scope.head ||
    lifecycle.phase !== "merge" ||
    lifecycle.status !== "queued" ||
    bounds?.length !== 1 ||
    bounds[0].key !== "gate" ||
    bounds[0].recordsTokens !== false ||
    bounds[0].timeoutMinutes !== 5 ||
    bounds[0].cleanupMs < CI_CLEANUP_MS ||
    Object.values(lifecycle.runnerBudget.grants).some(
      (grant) => grant.phase === "review-check" && grant.status === "reserved"
    )
  )
    return { decision: hold(), lifecycle };
  const grantId = "native-review-check:" + c.hash({ scope, prior });
  const identity = {
    workflowPath: workflow,
    workflowSha: scope.base,
    head: scope.head,
    requestKey: grantId,
  };
  const result = reserveStage({ lifecycle, phase: "review-check", grantId, identity });
  if (!result.decision.ok) return result;
  const run = { ...identity, runId: prior.runId, runAttempt: prior.runAttempt };
  return { ...result, run };
}

async function readContext({ api, store, number }) {
  if (!positive(number)) return null;
  const [snapshot, pr, main] = await Promise.all([
    store.read(),
    read(api, `/pulls/${number}`),
    read(api, "/branches/main"),
  ]);
  const branch = pr?.head?.ref;
  const head = pr?.head?.sha;
  const base = pr?.base?.sha;
  if (
    snapshot.legacy ||
    snapshot.state.stopped ||
    pr?.state !== "open" ||
    pr.draft !== false ||
    !c.stringMatch(c.SHA, base) ||
    !c.stringMatch(c.SHA, head) ||
    main?.name !== "main" ||
    main.protected !== true ||
    main.commit?.sha !== base
  )
    return null;
  const route =
    snapshot.state.nativeCI?.[routeKey({ event: "pull_request", head, headBranch: branch })];
  const scope = {
    pullRequest: number,
    head,
    base,
    branch,
    repositoryId: route?.target.repositoryId,
    publisherId: route?.target.actorId,
    workflowBlob: await gateBlob(api, base),
  };
  if (
    route?.attempts[1]?.pullRequest !== number ||
    !numericId(scope.publisherId) ||
    !matchesPull(pr, scope) ||
    !scope.workflowBlob
  )
    return null;
  const { lifecycle } = await store.load(route.lifecycleId, snapshot);
  if (
    !matchesPublishedPullAuthor(pr, route, lifecycle, snapshot.state) ||
    branch !== `agent/factory-${lifecycle.issue}` ||
    lifecycle.head !== head ||
    !c.stringMatch(c.MUTATION, lifecycle.normalReviewGrantId)
  )
    return null;
  scope.reviewGrantId = lifecycle.normalReviewGrantId;
  return { snapshot, lifecycle, scope, fundedRunId: fundedInitialRunId(route, lifecycle) };
}

function fundedInitialRunId(route, lifecycle) {
  const grant = lifecycle.runnerBudget?.grants?.[route.initialReview?.grantId];
  return grant?.phase === "review-check" &&
    grant.status === "settled" &&
    grant.run?.runAttempt === 1
    ? grant.run.runId
    : null;
}

async function readReservation(store, snapshot, lifecycle, grantId) {
  const pointer = snapshot.state.mutations[grantId];
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (
    pointer?.lifecycleId !== lifecycle.id ||
    pointer.operation !== "update" ||
    pointer.path !== `mutations/${c.hash(grantId)}.json` ||
    !c.stringMatch(c.DIGEST, pointer.digest) ||
    grant?.phase !== "review-check" ||
    !grant.run
  )
    return null;
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  const recorded = receipt?.reviewCheckReservation;
  if (
    receipt?.mutationId !== grantId ||
    receipt.operation !== "update" ||
    !c.exact(recorded, ["scope", "prior"]) ||
    grantId !== "native-review-check:" + c.hash(recorded) ||
    receipt.lifecycle?.id !== lifecycle.id ||
    receipt.lifecycle.runnerBudget?.grants?.[grantId]?.run !== null ||
    !same(receipt.lifecycle.runnerBudget?.grants?.[grantId]?.identity, grant.identity) ||
    grant.run.runId !== recorded.prior?.runId ||
    grant.run.runAttempt !== recorded.prior?.runAttempt
  )
    return null;
  return { grant, ...recorded };
}

function createReviewCheckRefresh({
  verifyReview = require("./normal-review-gate.cjs").verifyNormalPRReview,
  checkCost = require("./cost-guard.cjs").assertZeroCostConfig,
} = {}) {
  async function request({ api, store, number, runId, env, services }) {
    try {
      const current = async () => {
        checkCost({ env, services, requiresModel: false, now: store.now() });
        if (env?.CLAUDE_CODE_OAUTH_TOKEN) return null;
        const found = await readContext({ api, store, number });
        if (
          !found ||
          require("./initial-review-check.cjs").protectedWorkflow(found.scope.workflowBlob) ||
          Object.keys(found.snapshot.state.activeTickets).length ||
          found.snapshot.state.stageIntent
        )
          return null;
        const { base, head } = found.scope;
        const decision = await verifyReview({ api, store, context: { number, base, head } });
        if (!decision.ok || (await store.read()).ref !== found.snapshot.ref) return null;
        const prior = await readPriorReviewCheck({
          api,
          scope: found.scope,
          runId,
          fundedInitialRun: found.fundedRunId === runId,
        });
        return prior ? { ...found, prior } : null;
      };
      const found = await current();
      if (!found) return hold();
      const result = reserveCheck(found.lifecycle, found.scope, found.prior);
      if (!result.decision.ok) return result.decision;
      const grantId = result.run.requestKey;
      const unchanged = async (ref) => {
        const latest = await current();
        return (
          latest?.snapshot.ref === ref &&
          latest.lifecycle.id === found.lifecycle.id &&
          same(latest.scope, found.scope) &&
          same(latest.prior, found.prior)
        );
      };
      const proof = Object.freeze({});
      const reservation = {
        store,
        expectedRef: found.snapshot.ref,
        grantId,
        lifecycle: result.lifecycle,
        reservation: { scope: found.scope, prior: found.prior },
        async check() {
          if (!(await unchanged(found.snapshot.ref)))
            c.fail("Review refresh evidence changed", "HOLD_NATIVE_REVIEW_REFRESH");
        },
      };
      reservationProofs.set(proof, reservation);
      const saved = await store.persistReviewCheckReservation(proof);
      if (!saved.ok) return saved;
      const pending = {
        grantId,
        lifecycleId: found.lifecycle.id,
        runId,
        runAttempt: found.prior.runAttempt,
      };
      if (!(await unchanged(saved.ref))) return { ...hold(), ...pending };
      const bindProof = Object.freeze({});
      reservationProofs.set(bindProof, {
        ...reservation,
        expectedRef: saved.ref,
        lifecycle: bindRunnerGrant(result.lifecycle, grantId, result.run),
        async check() {
          if (!(await unchanged(saved.ref)))
            c.fail("Review refresh evidence changed", "HOLD_NATIVE_REVIEW_REFRESH");
        },
      });
      const bound = await store.bindReviewCheckReservation(bindProof);
      if (!bound.ok || !(await unchanged(bound.ref)) || (await store.read()).ref !== bound.ref)
        return { ...hold(), ...pending };
      // GitHub has no expected-attempt CAS or delivery key for this POST.
      // Keep the reservation if acknowledgment or dispatch is uncertain.
      try {
        await api.request(
          "POST",
          ROOT + `/actions/jobs/${found.prior.jobId}/rerun`,
          {
            enable_debug_logging: false,
          },
          { retryQuota: false }
        );
      } catch {
        return { ok: false, reason: "REVIEW_REFRESH_DELIVERY_UNCERTAIN", ...pending };
      }
      return { ok: true, reason: "REVIEW_REFRESH_REQUESTED", ...pending };
    } catch (error) {
      return error?.code === "REF_CONFLICT" ? { ok: false, reason: "HOLD_STAGE_CHANGED" } : hold();
    }
  }

  async function authorize({ api, store, number, head, base, env }) {
    const runId = env.GITHUB_RUN_ID;
    const runAttempt = Number(env.GITHUB_RUN_ATTEMPT);
    if (
      !numericId(runId) ||
      !numericId(env.GITHUB_RUN_ATTEMPT) ||
      runAttempt < 2 ||
      runAttempt > 51 ||
      env.GITHUB_EVENT_NAME !== "pull_request" ||
      env.GITHUB_JOB !== "gate" ||
      env.GITHUB_REPOSITORY !== REPOSITORY ||
      !c.stringMatch(c.SHA, env.GITHUB_WORKFLOW_SHA)
    )
      return hold();
    try {
      const found = await readContext({ api, store, number });
      if (
        !found ||
          require("./initial-review-check.cjs").protectedWorkflow(found.scope.workflowBlob) ||
        found.scope.base !== base ||
        found.scope.head !== head
      )
        return hold();
      const { lifecycle, scope, snapshot } = found;
      const matching = Object.entries(lifecycle.runnerBudget?.grants ?? {}).filter(
        ([, grant]) =>
          grant.phase === "review-check" &&
          grant.run?.runId === runId &&
          grant.run.runAttempt === runAttempt
      );
      if (matching.length !== 1 || matching[0][1].status !== "reserved") return hold();
      const receipt = await readReservation(store, snapshot, lifecycle, matching[0][0]);
      if (!receipt || !same(receipt.scope, scope)) return hold();
      const [run, currentBlob] = await Promise.all([
        read(api, `/actions/runs/${runId}/attempts/${runAttempt}`),
        gateBlob(api, env.GITHUB_WORKFLOW_SHA),
      ]);
      if (
        !matchesRun(run, scope, receipt.prior) ||
        run.status !== "in_progress" ||
        currentBlob !== scope.workflowBlob ||
        (await store.read()).ref !== snapshot.ref
      )
        return hold();
      return { ok: true };
    } catch {
      return hold();
    }
  }

  async function settle({ api, store, lifecycleId, grantId }) {
    if (!c.stringMatch(c.ID, lifecycleId) || !c.stringMatch(c.MUTATION, grantId)) return hold();
    try {
      const snapshot = await store.read();
      if (snapshot.legacy) return hold();
      const { lifecycle } = await store.load(lifecycleId, snapshot);
      const receipt = await readReservation(store, snapshot, lifecycle, grantId);
      if (!receipt) return hold();
      const { scope, prior, grant } = receipt;
      const { runId, runAttempt } = prior;
      const run = await read(api, `/actions/runs/${runId}/attempts/${runAttempt}`);
      if (!matchesRun(run, scope, prior) || run.status !== "completed") return hold();
      const job = await reviewJob(api, scope, { ...prior, requestKey: grantId }, run.conclusion);
      if (!job || !same(job.evidence.run, grant.run)) return hold();
      const proof = Object.freeze({});
      settlementProofs.set(proof, {
        store,
        expectedRef: snapshot.ref,
        lifecycleId,
        grantId,
        evidence: job.evidence,
      });
      return await store.settleMeteredReviewCheck(proof);
    } catch (error) {
      return error?.code === "REF_CONFLICT" ? { ok: false, reason: "HOLD_STAGE_CHANGED" } : hold();
    }
  }
  return { request, authorize, settle };
}

async function latestGate(api, head) {
  const checks = await read(
    api,
    `/commits/${head}/check-runs?check_name=${encodeURIComponent(jobName)}&filter=latest&per_page=100`
  );
  if (
    !Array.isArray(checks?.check_runs) ||
    checks.total_count !== checks.check_runs.length ||
    !checks.check_runs.length ||
    checks.total_count > 100 ||
    checks.check_runs.some((check) => !positive(check?.id))
  )
    return null;
  return checks.check_runs.reduce((best, check) => (check.id > best.id ? check : best));
}

function gateRunId(latest, head) {
  if (
    latest?.app?.id !== 15368 ||
    latest.name !== jobName ||
    latest.head_sha !== head ||
    latest.status !== "completed" ||
    !["success", "failure"].includes(latest.conclusion)
  )
    return null;
  const prefix = `https://github.com/${REPOSITORY}/actions/runs/`;
  if (typeof latest.details_url !== "string" || !latest.details_url.startsWith(prefix)) return null;
  const [runId, segment, jobId, trailing] = latest.details_url.slice(prefix.length).split("/");
  return numericId(runId) && segment === "job" && numericId(jobId) && trailing === undefined
    ? runId
    : null;
}

async function latestNegativeGate(api, head, { checkId, jobId, runId, checkSuiteId, outcome }) {
  const latest = await latestGate(api, head);
  return ["failure", "cancelled", "timed_out"].includes(outcome) &&
    latest?.id === Number(checkId) && latest.app?.id === 15368 &&
    latest.name === jobName && latest.head_sha === head &&
    latest.status === "completed" && latest.conclusion === outcome &&
    latest.check_suite?.id === Number(checkSuiteId) &&
    latest.details_url === `https://github.com/${REPOSITORY}/actions/runs/${runId}/job/${jobId}`;
}

function exactLatestSuccess(latest, head, { checkId, jobId, runId, checkSuiteId }) {
  return (
    latest?.id === Number(checkId) &&
    latest.conclusion === "success" &&
    gateRunId(latest, head) === runId &&
    latest.check_suite?.id === Number(checkSuiteId) &&
    latest.details_url === `https://github.com/${REPOSITORY}/actions/runs/${runId}/job/${jobId}`
  );
}

async function superviseReviewCheck({
  store,
  api,
  readApi = api,
  env,
  services,
  allowRequests,
  lifecycleIds,
  driver = createReviewCheckRefresh(),
}) {
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold();
    const routes = Object.entries(snapshot.state.nativeCI ?? {}).filter(([, route]) =>
      !lifecycleIds || lifecycleIds.has(route.lifecycleId));
    const initial = require("./initial-review-check.cjs");
    const initialOutstanding = routes.filter(
      ([, route]) =>
        route.initialReview &&
        !snapshot.state.mutations["settle:" + c.hash(route.initialReview.grantId)]
    );
    const outstandingGrants = new Set(
      initialOutstanding.map(([, route]) => route.initialReview.grantId)
    );
    let pendingInitial;
    if (initialOutstanding.length) {
      const window = Math.floor(pickupWindowStart(store.now()) / PICKUP_WINDOW_MS);
      const [key, route] = initialOutstanding[window % initialOutstanding.length];
      const { lifecycle } = await store.load(route.lifecycleId, snapshot);
      const result = await initial.settle({ api: readApi, store, snapshot, key, route, lifecycle });
      if (result.ok || result.reason !== "HOLD_NATIVE_INITIAL_REVIEW") return result;
      pendingInitial = result;
    }
    const visited = new Set();
    let pendingCandidate;
    for (const [, route] of routes) {
      if (route.target?.event !== "pull_request" || visited.has(route.lifecycleId)) continue;
      const { lifecycle } = await store.load(route.lifecycleId, snapshot);
      if (
        lifecycle.head !== route.target.head ||
        lifecycle.dependencyOrigin ||
        lifecycle.observationTrial ||
        !lifecycle.runnerBudget?.profile.jobs["review-check"]
      )
        continue;
      visited.add(route.lifecycleId);
      const outstanding = Object.entries(lifecycle.runnerBudget.grants).find(
        ([id, grant]) =>
          grant.phase === "review-check" &&
          grant.status === "reserved" &&
          !outstandingGrants.has(id)
      );
      if (outstanding)
        return await driver.settle({
          api: readApi,
          store,
          lifecycleId: lifecycle.id,
          grantId: outstanding[0],
        });
      const number = route.attempts?.[1]?.pullRequest;
      if (
        allowRequests &&
        !snapshot.state.stopped &&
        !snapshot.state.stageIntent &&
        !snapshot.state.meteredCompletion &&
        !Object.keys(snapshot.state.activeTickets).length &&
        lifecycle.phase === "merge" &&
        lifecycle.status === "queued" &&
        !Object.keys(lifecycle.runnerBudget.grants).some((id) => outstandingGrants.has(id)) &&
        !initial.protectedWorkflow(route.initialReview?.workflowBlob) &&
        positive(number) &&
        !pendingCandidate
      ) {
        if (await meteredGatePassed({ store, api: readApi, lifecycle })) continue;
        const runId = route.initialReview
          ? fundedInitialRunId(route, lifecycle)
          : gateRunId(await latestGate(readApi, lifecycle.head), lifecycle.head);
        if (runId) pendingCandidate = { number, runId };
      }
    }
    if (!pendingCandidate)
      return pendingInitial ?? { ok: false, reason: "NO_METERED_REVIEW_REFRESH" };
    return await driver.request({ api, store, env, services, ...pendingCandidate });
  } catch {
    return hold();
  }
}

async function meteredGatePassed({ store, api, lifecycle }) {
  try {
    const snapshot = await store.read();
    if (
      snapshot.legacy ||
      snapshot.state.stopped ||
      snapshot.state.lifecycleIndex[lifecycle.id]?.digest !== c.hash(lifecycle)
    )
      return false;
    const key = routeKey({
      event: "pull_request",
      head: lifecycle.head,
      headBranch: `agent/factory-${lifecycle.issue}`,
    });
    const route = snapshot.state.nativeCI?.[key];
    const number = route?.attempts?.[1]?.pullRequest;
    const current = await readContext({ api, store, number });
    if (!current || current.snapshot.ref !== snapshot.ref || current.lifecycle.id !== lifecycle.id)
      return false;
    const initial = require("./initial-review-check.cjs");
    if (initial.protectedWorkflow(current.scope.workflowBlob)) {
      if (route.initialReview?.workflowBlob !== current.scope.workflowBlob) return false;
      const check = await initial.readPassedCheck({
        api,
        store,
        snapshot,
        key,
        route,
        lifecycle,
      });
      return Boolean(
        check &&
          exactLatestSuccess(await latestGate(api, lifecycle.head), lifecycle.head, check) &&
          (await store.read()).ref === snapshot.ref
      );
    }
    for (const [id, grant] of Object.entries(lifecycle.runnerBudget.grants)) {
      if (grant.phase !== "review-check" || grant.status !== "settled") continue;
      const expected = await readReservation(store, snapshot, lifecycle, id);
      if (!expected || !same(expected.scope, current.scope)) continue;
      const raw = await read(api, `/actions/runs/${expected.prior.runId}`);
      if (
        !matchesRun(raw, current.scope, expected.prior) ||
        raw.status !== "completed" ||
        raw.conclusion !== "success"
      )
        continue;
      const job = await reviewJob(
        api,
        current.scope,
        { ...expected.prior, requestKey: id },
        "success"
      );
      if (!job) continue;
      const verified = require("./resource-policy.cjs").settleGrant({
        lifecycle,
        grantId: id,
        terminalEvidence: job.evidence,
      });
      if (
        verified.settled &&
        verified.replayed &&
        exactLatestSuccess(await latestGate(api, lifecycle.head), lifecycle.head, {
          ...expected.prior,
          checkId: job.checkId,
          jobId: job.jobId,
        }) &&
        (await store.read()).ref === snapshot.ref
      )
        return true;
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = {
  superviseReviewCheck,
  meteredGatePassed,
  latestNegativeGate,
  gateBlob,
  matchesRun,
  reviewJob,
  cancelledGateReceipt,
  readPriorReviewCheck,
  reserveCheck,
  reviewTerminalEvidence,
  createReviewCheckRefresh,
  readReservationProof: (proof, store) => readProof(reservationProofs, proof, store),
  readSettlementProof: (proof, store) => readProof(settlementProofs, proof, store),
};
