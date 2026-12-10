const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { claimAndApproveWaitingJob } = require("./protected-job-claim.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { BASE, roles, settings, runnerMs, reservationPath, claimPath,
  validPlan, reviewMatches, independentReviewMatches, sourceMatches, matchesRun, validateClaim } =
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
const terminalPath = "first-main-qualification/terminal-" + BASE + ".json";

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
  if (!stopped(snapshot) || !validPlan(plan, now()) || await checkCost() !== true) return false;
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
    const before = await store.read();
    const available = async snapshot => {
      try {
        await store.readJson(reservationPath, snapshot.ref);
        return false;
      } catch (error) {
        if (!missing(error)) throw error;
      }
      const [protectedScope, ci, reviewJob, independent] = await Promise.all([
        controls({ get, snapshot, plan, checkCost, now }),
        waiting({ get, plan, kind: "verify" }), waiting({ get, plan, kind: "review" }),
        independentReviewMatches(get, review, plan, now()),
      ]);
      return protectedScope && ci && reviewJob && independent;
    };
    if (!await available(before)) return hold("HOLD_QUALIFICATION_RESERVATION");
    const ref = await store.save(before.state, {
      [reservationPath]: c.json(plan),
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
  const spec = Object.hasOwn(specs, kind) && specs[kind];
  if (!spec || !c.stringMatch(c.DIGEST, expectedPlanDigest))
    return { status: 503, code: "HOLD_QUALIFICATION_CONTEXT" };
  const read = provider(api, signal);
  const get = path => read(ROOT + path);
  async function observeBound() {
    const snapshot = await store.read();
    const plan = await store.readJson(reservationPath, snapshot.ref, expectedPlanDigest);
    if (!await controls({ get, snapshot, plan, checkCost, now: store.now })) return null;
    const review = await store.readJson("first-main-qualification/review-" + plan.reviewDigest + ".json",
      snapshot.ref, plan.reviewDigest);
    if (!await independentReviewMatches(get, review, plan, store.now()) ||
        (kind === "review" && !await validateClaim({ store, snapshot, get, plan, kind: "verify", complete: true })))
      return null;
    const observed = await waiting({ get, plan, kind });
    if (!observed || (await store.read()).ref !== snapshot.ref) return null;
    return { snapshot, jobId: observed.jobId,
      identity: { role: kind, head: plan.head, merge: plan.merge, planDigest: expectedPlanDigest,
        runId: plan.runs[kind], runAttempt: 1, checkSuiteId: observed.checkSuiteId,
        runnerMs: runnerMs(spec), environment: spec.environment },
    };
  }
  try {
    const first = await observeBound();
    if (!first) return { status: 503, code: "HOLD_QUALIFICATION_EVIDENCE" };
    const { identity } = first;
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
    if (!stopped(snapshot)) return hold("HOLD_QUALIFICATION_STOP");
    try {
      const previous = await store.readJson(terminalPath, snapshot.ref);
      return previous.planDigest === expectedPlanDigest ? { ok: true, replayed: true, receipt: previous } :
        hold("HOLD_QUALIFICATION_RESERVATION");
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const plan = await store.readJson(reservationPath, snapshot.ref, expectedPlanDigest);
    if (!validPlan(plan, store.now()) || !await sourceMatches(get, plan)) return hold("HOLD_QUALIFICATION_EVIDENCE");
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
    const ref = await store.save(snapshot.state, { [terminalPath]: c.json(receipt) }, snapshot.ref, {
      async beforeRef() {
        const fresh = await store.read();
        if (fresh.ref !== snapshot.ref || !stopped(fresh) || !await sourceMatches(get, plan) ||
            c.json(await readUsage()) !== c.json([verify, review]) || (await store.read()).ref !== fresh.ref)
          c.fail("Recovery PR terminal evidence changed");
      },
    });
    return { ok: true, ref, receipt };
  } catch {
    return hold("HOLD_QUALIFICATION_EVIDENCE");
  }
}

module.exports = { reserveQualification, approveQualification, settleQualification };
