const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { claimAndApproveWaitingJob } = require("./protected-job-claim.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { BASE, roles, settings, runnerMs, reservationPath, claimPath,
  validPlan, reviewMatches, independentReviewMatches, sourceMatches, matchesRun, validateClaim,
  failedPath, retryPath, planRole, validRetry, optionalRecord, loadQualification,
  FOLLOW_UP_BASE, followUpPath, followUpFunds, qualificationTerminalPath,
  DURABLE_BASE, durablePath, durableQualificationAllowed, PICKUP_BASE, pickupPath, pickupFailedPath, pickupRetryPath,
  PICKUP_TOTAL_CAP_MS, validPickupRetry, SUCCESSOR_BASE, successorPath, TRIAGE_RECOVERY_BASE,
  triageRecoveryPath, DURABLE_APPROVAL_BASE, DURABLE_APPROVAL_FAILED_PLAN_DIGEST, durableApprovalPath,
  durableApprovalFailedPath, durableApprovalRetryPath, validDurableApprovalRetry, qualificationQuiescent,
  BUDGET_RELEASE_BASE, budgetReleasePath, budgetReleaseFailedPath } =
  require("./recovery-pr-qualification.cjs");

const specs = {
  verify: { ...roles.verify, id: 29289083488, ruleId: 74884439 },
  review: { ...roles.review, id: 29289116929, ruleId: 74884479 },
};
const hold = reason => ({ ok: false, reason });
const missing = error => error?.status === 404;
const stopped = snapshot => !snapshot.legacy && snapshot.state.stopped &&
  !Object.keys(snapshot.state.activeTickets).length && !snapshot.state.stageIntent && !snapshot.state.meteredCompletion;
const needed = [["Factory review gate", 15368], ["verify", 15368]];
const terminalPath = qualificationTerminalPath(BASE);

function provider(api, signal) {
  return async endpoint => {
    signal?.throwIfAborted();
    if (!endpoint.includes("per_page=")) return api.request("GET", endpoint);
    const page = await api.readPage(endpoint);
    if (page?.link !== null) throw Error("Incomplete qualification evidence");
    return page.value;
  };
}

async function waiting({ get, plan, kind }) {
  const spec = specs[kind];
  const id = plan.runs[kind];
  const path = "/actions/runs/" + id;
  const [run, attempt, roster] = await Promise.all([
    get(path), get(path + "/attempts/1"), get(path + "/attempts/1/jobs?per_page=100"),
  ]);
  const job = roster?.jobs?.[0];
  return matchesRun(run, id, plan, spec, "waiting") && matchesRun(attempt, id, plan, spec, "waiting") &&
    Number.isSafeInteger(run.check_suite_id) && run.check_suite_id > 0 && attempt.check_suite_id === run.check_suite_id &&
    roster?.total_count === 1 && roster.jobs?.length === 1 && Number.isSafeInteger(job?.id) && job.id > 0 &&
    job.name === spec.job && job.status === "waiting" && job.conclusion === null &&
    job.run_id === Number(id) && job.run_attempt === 1 && job.head_sha === plan.head &&
    [0, null].includes(job.runner_id) && [0, null].includes(job.runner_group_id) &&
    ["", null].includes(job.runner_name) && ["", null].includes(job.runner_group_name) &&
    Array.isArray(job.steps) && job.steps.length === 0 && c.json(job.labels) === c.json(["ubuntu-latest"])
    ? { jobId: job.id, checkSuiteId: run.check_suite_id } : null;
}

async function controls({ get, snapshot, plan, checkCost, now }) {
  if (!qualificationQuiescent(snapshot, plan.base) || !validPlan(plan, now()) || await checkCost() !== true) return false;
  const [protection, usage, settingsMatch, source] = await Promise.all([
    get("/branches/main/protection/required_status_checks"), get("/actions/cache/usage"),
    Promise.all(Object.entries(settings).map(async ([name, value]) => {
      const current = await get("/actions/variables/" + name);
      return current?.name === name && current.value === value;
    })),
    sourceMatches(get, plan),
  ]);
  return source && settingsMatch.every(Boolean) && protection?.strict === true &&
    c.json(protection.checks?.map(({ context, app_id }) => [context, app_id]).sort()) === c.json(needed) &&
    usage?.full_name === ROOT.slice(7) && usage.active_caches_count === 0 && usage.active_caches_size_in_bytes === 0 &&
    await checkCost() === true;
}

async function reserveQualification({ store, api, plan, review, checkCost, signal }) {
  const read = provider(api, signal);
  const get = path => read(ROOT + path);
  try {
    const now = store.now;
    if (!validPlan(plan, now()) || !reviewMatches(review, plan, now()) || c.hash(review) !== plan.reviewDigest)
      return hold("HOLD_QUALIFICATION_REVIEW");
    const path = plan.version === 11 ? budgetReleasePath :
      plan.version === 10 ? durableApprovalRetryPath : plan.version === 9 ? durableApprovalPath : plan.version === 8 ? triageRecoveryPath :
      plan.version === 7 ? successorPath :
      plan.version === 6 ? pickupRetryPath : plan.version === 5 ? pickupPath :
      plan.version === 4 ? durablePath : plan.version === 3 ? followUpPath :
      plan.version === 2 ? retryPath : reservationPath;
    const before = await store.read();
    const available = async snapshot => {
      if (await optionalRecord(store, path, snapshot.ref)) return false;
      if (plan.version === 11 && (await optionalRecord(store, budgetReleaseFailedPath, snapshot.ref) ||
          await optionalRecord(store, qualificationTerminalPath(BUDGET_RELEASE_BASE), snapshot.ref))) return false;
      let failedQualification;
      if (plan.version === 6 || plan.version === 10) {
        const approvalRetry = plan.version === 10;
        const base = approvalRetry ? DURABLE_APPROVAL_BASE : PICKUP_BASE;
        const [first, failed] = await Promise.all([
          store.readJson(approvalRetry ? durableApprovalPath : pickupPath, snapshot.ref),
          store.readJson(approvalRetry ? durableApprovalFailedPath : pickupFailedPath, snapshot.ref, plan.failedDigest),
        ]);
        const valid = approvalRetry ? validDurableApprovalRetry : validPickupRetry;
        if (!valid(plan, first, failed, now()) ||
            await optionalRecord(store, qualificationTerminalPath(base), snapshot.ref)) return false;
        failedQualification = failed;
      }
      if (plan.version === 4 && !await durableQualificationAllowed(store, snapshot.ref)) return false;
      if (plan.version === 3 && !await followUpFunds(store, snapshot.ref)) return false;
      if (plan.version === 2) {
        const [first, failed] = await Promise.all([
          store.readJson(reservationPath, snapshot.ref), store.readJson(failedPath, snapshot.ref, plan.failedDigest),
        ]);
        if (!validRetry(plan, first, failed, now()) || await optionalRecord(store, terminalPath, snapshot.ref)) return false;
      }
      const [protectedScope, ci, reviewJob, independent] = await Promise.all([
        controls({ get, snapshot, plan, checkCost, now }),
        waiting({ get, plan, kind: "verify" }), waiting({ get, plan, kind: "review" }),
        independentReviewMatches(get, review, plan, now()),
      ]);
      return protectedScope && ci && reviewJob && independent &&
        (!failedQualification || new Set([ci.jobId, reviewJob.jobId, failedQualification.verify.jobId,
          failedQualification.review.jobId]).size === 4);
    };
    if (!await available(before)) return hold("HOLD_QUALIFICATION_RESERVATION");
    const ref = await store.save(before.state, {
      [path]: c.json(plan),
      ["first-main-qualification/review-" + plan.reviewDigest + ".json"]: c.json(review),
    }, before.ref, { async beforeRef() {
      const fresh = await store.read();
      if (fresh.ref !== before.ref || !await available(fresh) || (await store.read()).ref !== fresh.ref)
        c.fail("Recovery PR reservation prerequisites changed");
    } });
    return { ok: true, ref, runnerMs: plan.approvedRunnerMs };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

async function approveQualification({
  store, api, kind, expectedPlanDigest, checkCost, requestApproval, signal, inspectOnly = false,
  poll = approveWaitingProtection,
}) {
  if (!Object.hasOwn(specs, kind) || !c.stringMatch(c.DIGEST, expectedPlanDigest))
    return { status: 503, code: "HOLD_QUALIFICATION_CONTEXT" };
  const read = provider(api, signal);
  const get = path => read(ROOT + path);
  async function observeBound() {
    const snapshot = await store.read();
    const plan = await loadQualification(store, snapshot.ref, store.now(), { planDigest: expectedPlanDigest });
    if (!plan || c.hash(plan) !== expectedPlanDigest || !await controls({ get, snapshot, plan, checkCost, now: store.now })) return null;
    const spec = { ...specs[kind], ...planRole(plan, kind) };
    const review = await store.readJson("first-main-qualification/review-" + plan.reviewDigest + ".json",
      snapshot.ref, plan.reviewDigest);
    if (!await independentReviewMatches(get, review, plan, store.now()) ||
        (kind === "review" && !await validateClaim({ store, snapshot, get, plan, kind: "verify", complete: true })))
      return null;
    const observed = await waiting({ get, plan, kind });
    if (!observed || (await store.read()).ref !== snapshot.ref) return null;
    return { snapshot, spec, jobId: observed.jobId,
      identity: { role: kind, head: plan.head, merge: plan.merge, planDigest: expectedPlanDigest,
        runId: plan.runs[kind], runAttempt: 1, checkSuiteId: observed.checkSuiteId,
        runnerMs: runnerMs(spec), environment: spec.environment },
    };
  }
  try {
    const first = await observeBound();
    if (!first) return { status: 503, code: "HOLD_QUALIFICATION_EVIDENCE" };
    const { identity, spec } = first;
    const runPath = ROOT + "/actions/runs/" + identity.runId;
    return await claimAndApproveWaitingJob({
      store, observeBound, role: kind, spec, identity, runPath, claimPath: claimPath(kind, identity.runId),
      approveWaitingProtection: poll, requestApproval, read, signal, inspectOnly,
      scope: { runId: Number(identity.runId), runPath, runHead: identity.head, refSha: identity.merge, isPr: true,
        environments: { [spec.environment]: spec.id }, roles: { [kind]: { ...spec, runnerMs: identity.runnerMs } } },
      async readWaitingJob() {
        const latest = await observeBound();
        return c.json(latest?.identity) === c.json(identity) ? { jobId: latest.jobId } : null;
      },
    });
  } catch {
    return { status: 503, code: "HOLD_QUALIFICATION_EVIDENCE" };
  }
}

async function settleQualification({ store, api, expectedPlanDigest, signal }) {
  if (!c.stringMatch(c.DIGEST, expectedPlanDigest)) return hold("HOLD_QUALIFICATION_CONTEXT");
  const get = path => provider(api, signal)(ROOT + path);
  try {
    const snapshot = await store.read();
    const [pickup, pickupRetry, durable, followUp, successor, triageRecovery, durableApproval, durableApprovalRetry, budgetRelease] = await Promise.all([
      optionalRecord(store, pickupPath, snapshot.ref), optionalRecord(store, pickupRetryPath, snapshot.ref),
      optionalRecord(store, durablePath, snapshot.ref),
      optionalRecord(store, followUpPath, snapshot.ref),
      optionalRecord(store, successorPath, snapshot.ref), optionalRecord(store, triageRecoveryPath, snapshot.ref),
      optionalRecord(store, durableApprovalPath, snapshot.ref), optionalRecord(store, durableApprovalRetryPath, snapshot.ref),
      optionalRecord(store, budgetReleasePath, snapshot.ref),
    ]);
    const recoveryBase = budgetRelease && c.hash(budgetRelease) === expectedPlanDigest ? BUDGET_RELEASE_BASE :
      [durableApproval, durableApprovalRetry].some(row => row && c.hash(row) === expectedPlanDigest) ? DURABLE_APPROVAL_BASE :
      triageRecovery && c.hash(triageRecovery) === expectedPlanDigest ? TRIAGE_RECOVERY_BASE :
      successor && c.hash(successor) === expectedPlanDigest ? SUCCESSOR_BASE : null;
    if (!qualificationQuiescent(snapshot, recoveryBase ?? BASE)) return hold("HOLD_QUALIFICATION_STOP");
    const destination = recoveryBase ? qualificationTerminalPath(recoveryBase) :
      [pickup, pickupRetry].some(row => row && c.hash(row) === expectedPlanDigest) ? qualificationTerminalPath(PICKUP_BASE) :
      durable && c.hash(durable) === expectedPlanDigest ? qualificationTerminalPath(DURABLE_BASE) :
      followUp && c.hash(followUp) === expectedPlanDigest ? qualificationTerminalPath(FOLLOW_UP_BASE) : terminalPath;
    try {
      const previous = await store.readJson(destination, snapshot.ref);
      return previous.planDigest === expectedPlanDigest ? { ok: true, replayed: true, receipt: previous } :
        hold("HOLD_QUALIFICATION_RESERVATION");
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const plan = await loadQualification(store, snapshot.ref, store.now(), { planDigest: expectedPlanDigest });
    if (!plan || c.hash(plan) !== expectedPlanDigest || !await sourceMatches(get, plan)) return hold("HOLD_QUALIFICATION_EVIDENCE");
    const readUsage = async () => {
      const [verify, review, verifyStorage, reviewStorage, caches] = await Promise.all([
        ...Object.keys(roles).map(kind => validateClaim({ store, snapshot, get, plan, kind, complete: true, includeUsage: true })),
        get("/actions/runs/" + plan.runs.verify + "/artifacts?per_page=100"),
        get("/actions/runs/" + plan.runs.review + "/artifacts?per_page=100"),
        get("/actions/cache/usage"),
      ]);
      return verifyStorage?.total_count === 0 && verifyStorage.artifacts?.length === 0 &&
        reviewStorage?.total_count === 0 && reviewStorage.artifacts?.length === 0 &&
        caches?.full_name === ROOT.slice(7) && caches.active_caches_count === 0 &&
        caches.active_caches_size_in_bytes === 0 ? [verify, review] : [];
    };
    const [verify, review] = await readUsage();
    if (!verify || !review) return hold("HOLD_QUALIFICATION_TERMINAL");
    const receipt = {
      version: 1, planDigest: expectedPlanDigest, pull: plan.pull, head: plan.head,
      approvedRunnerMs: plan.approvedRunnerMs, actualRunnerMs: verify.runnerMs + review.runnerMs,
      checks: { verify, review },
    };
    if (plan.version === 2) {
      const failed = await store.readJson(failedPath, snapshot.ref, plan.failedDigest);
      const first = await store.readJson(reservationPath, snapshot.ref, failed.planDigest);
      receipt.wholeRunnerCapMs = first.approvedRunnerMs;
      receipt.wholeActualRunnerMs = failed.actualRunnerMs + receipt.actualRunnerMs;
    }
    if (plan.version === 3) {
      const prior = await store.readJson(terminalPath, snapshot.ref);
      receipt.wholeRunnerCapMs = prior.wholeRunnerCapMs;
      receipt.wholeActualRunnerMs = prior.wholeActualRunnerMs + receipt.actualRunnerMs;
    }
    if ([4, 5, 7, 8, 9, 11].includes(plan.version)) {
      receipt.wholeRunnerCapMs = [7, 8, 9, 11].includes(plan.version) ? PICKUP_TOTAL_CAP_MS : plan.approvedRunnerMs;
      receipt.wholeActualRunnerMs = receipt.actualRunnerMs;
    }
    if (plan.version === 6 || plan.version === 10) {
      const failed = await store.readJson(plan.version === 10 ? durableApprovalFailedPath : pickupFailedPath,
        snapshot.ref, plan.failedDigest);
      receipt.wholeRunnerCapMs = PICKUP_TOTAL_CAP_MS;
      receipt.wholeActualRunnerMs = failed.actualRunnerMs + receipt.actualRunnerMs;
    }
    const ref = await store.save(snapshot.state, { [destination]: c.json(receipt) }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (fresh.ref !== snapshot.ref || !qualificationQuiescent(fresh, plan.base) || !await sourceMatches(get, plan) ||
            c.json(await readUsage()) !== c.json([verify, review]) || (await store.read()).ref !== fresh.ref)
          c.fail("Recovery PR terminal evidence changed");
      },
    });
    return { ok: true, ref, receipt };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

async function settleFailedQualification({ store, api, expectedPlanDigest, signal, inspectOnly = false }) {
  if (!c.stringMatch(c.DIGEST, expectedPlanDigest)) return hold("HOLD_QUALIFICATION_CONTEXT");
  const get = path => provider(api, signal)(ROOT + path);
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_QUALIFICATION_CONTEXT");
    const pickup = await optionalRecord(store, pickupPath, snapshot.ref);
    const pickupFailure = Boolean(pickup && c.hash(pickup) === expectedPlanDigest);
    const approvalFailure = expectedPlanDigest === DURABLE_APPROVAL_FAILED_PLAN_DIGEST;
    const budget = await optionalRecord(store, budgetReleasePath, snapshot.ref);
    const budgetFailure = Boolean(budget && c.hash(budget) === expectedPlanDigest);
    const failureQuiescent = view => budgetFailure ? qualificationQuiescent(view, BUDGET_RELEASE_BASE) :
      approvalFailure ? qualificationQuiescent(view, DURABLE_APPROVAL_BASE) :
      !pickupFailure || stopped(view);
    const plan = budgetFailure ? budget : approvalFailure ? await store.readJson(durableApprovalPath, snapshot.ref, expectedPlanDigest) :
      pickupFailure ? pickup : await store.readJson(reservationPath, snapshot.ref, expectedPlanDigest);
    if (!validPlan(plan) || plan.version !== (budgetFailure ? 11 : approvalFailure ? 9 : pickupFailure ? 5 : 1) || !failureQuiescent(snapshot))
      return hold("HOLD_QUALIFICATION_CONTEXT");
    const failurePath = budgetFailure ? budgetReleaseFailedPath :
      approvalFailure ? durableApprovalFailedPath : pickupFailure ? pickupFailedPath : failedPath;
    const successPath = budgetFailure ? qualificationTerminalPath(BUDGET_RELEASE_BASE) :
      approvalFailure ? qualificationTerminalPath(DURABLE_APPROVAL_BASE) :
      pickupFailure ? qualificationTerminalPath(PICKUP_BASE) : terminalPath;
    const prior = await optionalRecord(store, failurePath, snapshot.ref);
    if (prior) return prior.planDigest === expectedPlanDigest ? { ok: true, replayed: true, receipt: prior } :
      hold("HOLD_QUALIFICATION_RESERVATION");
    if (await optionalRecord(store, successPath, snapshot.ref) || !await sourceMatches(get, plan))
      return hold("HOLD_QUALIFICATION_EVIDENCE");

    async function readFailure() {
      const id = plan.runs.review;
      const path = "/actions/runs/" + id;
      const [verify, reviewClaim, run, attempt, roster, verifyStorage, reviewStorage, caches] = await Promise.all([
        validateClaim({ store, snapshot, get, plan, kind: "verify", complete: "failure", includeUsage: true }),
        optionalRecord(store, claimPath("review", id), snapshot.ref),
        get(path), get(path + "/attempts/1"), get(path + "/attempts/1/jobs?per_page=100"),
        get("/actions/runs/" + plan.runs.verify + "/artifacts?per_page=100"),
        get(path + "/artifacts?per_page=100"), get("/actions/cache/usage"),
      ]);
      const job = roster?.jobs?.[0];
      if (!verify || reviewClaim || !matchesRun(run, id, plan, roles.review, "cancelled") ||
          !matchesRun(attempt, id, plan, roles.review, "cancelled") ||
          !Number.isSafeInteger(run.check_suite_id) || run.check_suite_id < 1 || attempt.check_suite_id !== run.check_suite_id ||
          roster?.total_count !== 1 || roster.jobs?.length !== 1 || !Number.isSafeInteger(job?.id) || job.id < 1 ||
          job.name !== roles.review.job || job.status !== "completed" || job.conclusion !== "cancelled" ||
          job.run_id !== Number(id) || job.run_attempt !== 1 || job.head_sha !== plan.head ||
          ![0, null].includes(job.runner_id) || ![0, null].includes(job.runner_group_id) ||
          ![null, ""].includes(job.runner_name) || ![null, ""].includes(job.runner_group_name) ||
          !Array.isArray(job.steps) || job.steps.length !== 0 ||
          [verifyStorage, reviewStorage].some(storage => storage?.total_count !== 0 || storage.artifacts?.length !== 0) ||
          caches?.full_name !== ROOT.slice(7) || caches.active_caches_count !== 0 || caches.active_caches_size_in_bytes !== 0)
        return null;
      return { version: 1, planDigest: expectedPlanDigest, pull: plan.pull, head: plan.head,
        actualRunnerMs: verify.runnerMs, verify, review: { runId: id, jobId: job.id, runnerMs: 0,
          evidenceDigest: c.hash({ run, attempt, job }) } };
    }

    const receipt = await readFailure();
    if (!receipt || (await store.read()).ref !== snapshot.ref) return hold("HOLD_QUALIFICATION_TERMINAL");
    if (inspectOnly) return { ok: true, receipt, ref: snapshot.ref };
    const ref = await store.save(snapshot.state, { [failurePath]: c.json(receipt) }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (fresh.ref !== snapshot.ref || !failureQuiescent(fresh) || !await sourceMatches(get, plan) ||
            c.json(await readFailure()) !== c.json(receipt) || (await store.read()).ref !== fresh.ref)
          c.fail("Failed recovery PR evidence changed");
      },
    });
    return { ok: true, ref, receipt };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

module.exports = { reserveQualification, approveQualification, settleQualification, settleFailedQualification };
