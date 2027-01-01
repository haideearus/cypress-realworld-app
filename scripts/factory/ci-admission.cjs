const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const resource = require("./resource-policy.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const index = require("./native-ci-index.cjs");
const { readAfterWrite } = require("./read-after-write.cjs");

const WORKFLOW = index.CI_WORKFLOW;
const idPattern = /^[1-9]\d*$/;
const hold = (reason) => ({ ok: false, reason });
const recoveredMergeApprovals = new WeakMap();
const reviewCIEvidence = new WeakMap();
const missedNativeAdmissions = new WeakMap();
const observationReruns = new WeakMap();
const GATE_STEP = "Verify the live ledger before scheduling the heavy jobs";

function readMissedNativeAdmission(proof, store) {
  const verified = missedNativeAdmissions.get(proof);
  return verified && verified.store === store ? structuredClone(verified.data) : null;
}

function readRecoveredMergeApproval(proof, store) {
  const verified = recoveredMergeApprovals.get(proof);
  return verified && verified.store === store ? structuredClone(verified.data) : null;
}

function currentReviewCICheck(proof, store, snapshot, lifecycleId) {
  const match = reviewCIEvidence.get(proof);
  return match?.store === store && match.ref === snapshot.ref && match.lifecycleId === lifecycleId
    ? match.beforeRef
    : null;
}

function observationRerunCheck(proof, store, snapshot, id, key, grant) {
  const match = observationReruns.get(proof);
  return match?.store === store &&
    match.ref === snapshot.ref &&
    match.id === id &&
    match.key === key &&
    match.grantDigest === c.hash(grant)
    ? match.beforeRef
    : null;
}

function matchesId(value, expected) {
  return Number.isSafeInteger(value) && value > 0 && String(value) === expected;
}

function sameRepository(raw, id) {
  return (
    matchesId(raw?.id, id) &&
    typeof raw?.full_name === "string" &&
    raw.full_name.toLowerCase() === REPOSITORY.toLowerCase()
  );
}

function approvedProvenance(provenance, run) {
  return (
    c.exact(provenance, [
      "workflowId",
      "workflowSha",
      "runPath",
      "repositoryId",
      "actorId",
      "triggeringActorId",
      "event",
      "pullRequest",
    ]) &&
    run.workflowPath === WORKFLOW &&
    provenance.workflowSha === run.workflowSha &&
    (provenance.runPath === WORKFLOW ||
      (typeof provenance.runPath === "string" &&
        provenance.runPath.startsWith(WORKFLOW + "@") &&
        !/[\s\\]/.test(provenance.runPath))) &&
    ["workflowId", "repositoryId", "actorId", "triggeringActorId"].every((key) =>
      c.stringMatch(idPattern, provenance[key])
    ) &&
    (provenance.event === "pull_request"
      ? Number.isSafeInteger(provenance.pullRequest) && provenance.pullRequest > 0
      : provenance.event === "push" && provenance.pullRequest === null)
  );
}

function matchesNativeRun(raw, run, proof, statuses = ["completed"], mergedProof) {
  if (
    !matchesId(raw?.id, run.runId) ||
    raw.run_attempt !== run.runAttempt ||
    !matchesId(raw.workflow_id, proof.workflowId) ||
    raw.path !== proof.runPath ||
    raw.event !== proof.event ||
    raw.head_sha !== run.head ||
    !sameRepository(raw.repository, proof.repositoryId) ||
    !sameRepository(raw.head_repository, proof.repositoryId) ||
    !matchesId(raw.actor?.id, proof.actorId) ||
    !matchesId(raw.triggering_actor?.id, proof.triggeringActorId) ||
    !statuses.includes(raw.status) ||
    !Array.isArray(raw.pull_requests)
  )
    return false;
  if (proof.event === "push") return raw.head_branch === "main" && raw.pull_requests.length === 0;
  if (mergedProof && raw.pull_requests.length === 0)
    return require("./qualification-evidence.cjs").mergedAssociation(raw, mergedProof, "ci")?.number === proof.pullRequest;
  // GitHub can return the current PR head in this association on a historical attempt.
  // The attempt and job head_sha fields carry the pinned execution identity.
  const pr = raw.pull_requests[0];
  return (
    raw.pull_requests.length === 1 &&
    pr?.number === proof.pullRequest &&
    matchesId(pr.head?.repo?.id, proof.repositoryId) &&
    pr.base?.ref === "main" &&
    matchesId(pr.base?.repo?.id, proof.repositoryId)
  );
}

async function reconcileCancelledVerify({ api, actual, roster, run, proof, verifyJobId }) {
  const verify = roster?.jobs?.find(job => String(job.id) === verifyJobId);
  if (verify?.status !== "waiting" || verify.name !== "verify" || verify.conclusion !== "cancelled" ||
      ![null, 0].includes(verify.runner_id) || verify.steps?.length !== 0 ||
      !Number.isFinite(Date.parse(verify.completed_at)) || !index.positive(actual.check_suite_id)) return roster;
  const [check, latest] = await Promise.all([
    api.request("GET", ROOT + "/check-runs/" + verifyJobId),
    api.request("GET", ROOT + "/actions/runs/" + run.runId),
  ]);
  if (!matchesNativeRun(latest, run, proof) || latest.conclusion !== "cancelled" ||
      latest.check_suite_id !== actual.check_suite_id ||
      String(check.id) !== verifyJobId || check.app?.id !== 15368 || check.name !== "verify" ||
      check.head_sha !== run.head || check.check_suite?.id !== actual.check_suite_id ||
      !["completed", "waiting"].includes(check.status) || check.conclusion !== "cancelled" ||
      check.completed_at !== verify.completed_at) return roster;

  // The run and the exact check both confirm cancellation. The job state can
  // still describe the protection wait it was in before cancellation.
  return { ...roster, jobs: roster.jobs.map(job => job === verify ? { ...job, status: "completed" } : job) };
}

// Only the protected binder may supply provenance, including workflowSha. The REST
// run payload does not attest that SHA. This reader can settle an existing grant.
async function readTerminalCI({
  api, lifecycle, grantId, provenance, requireSuccess = false, workflowBlob, verifyJobId,
  cancelledVerifyJobId, mergedProof,
}) {
  c.validateLifecycle(lifecycle);
  const budget = lifecycle.runnerBudget;
  const grant = budget && Object.hasOwn(budget.grants, grantId) ? budget.grants[grantId] : null;
  if (grant?.phase !== "ci" || !grant.run || !approvedProvenance(provenance, grant.run))
    return hold("HOLD_CI_PROVENANCE");
  const run = structuredClone(grant.run);
  const proof = structuredClone(provenance);
  if (cancelledVerifyJobId !== undefined &&
      (!index.numericId(cancelledVerifyJobId) || proof.event !== "push" || run.runAttempt !== 1 ||
        lifecycle.kind !== "release" || run.workflowSha !== run.head || !hasCIJobBounds(lifecycle)))
    return hold("HOLD_FIRST_MAIN_CANCELLATION");
  const scopedCI = index.projectedCI(workflowBlob);
  const bounds = scopedCI ? resource.combinedCIBounds(lifecycle, workflowBlob) : budget.profile.jobs.ci;
  if (!bounds || (scopedCI && (proof.event !== (lifecycle.kind === "release" ? "push" : "pull_request") ||
      run.runAttempt !== 1)))
    return hold("HOLD_CI_JOB_BOUNDS");
  const keys = new Set(bounds.map(({ key }) => key));
  const path = ROOT + "/actions/runs/" + run.runId + "/attempts/" + run.runAttempt;
  let roster;
  try {
    const actual = await api.request("GET", path);
    if (
      !matchesNativeRun(actual, run, proof, ["completed"], mergedProof) ||
      (requireSuccess && actual.conclusion !== "success") ||
      (cancelledVerifyJobId !== undefined && actual.conclusion !== "cancelled")
    )
      return hold("HOLD_CI_PROVENANCE");
    try {
      roster = await api.request("GET", path + "/jobs?per_page=100");
    } catch (error) {
      if (![502, 503, 504].includes(error?.status) || typeof api.readPage !== "function")
        throw error;
      const all = await api.readPage(
        ROOT + "/actions/runs/" + run.runId + "/jobs?filter=all&per_page=100"
      );
      if (all?.link !== null) return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
      // The exact-attempt roster validator below must accept the whole page.
      roster = all.value;
    }
    if (cancelledVerifyJobId !== undefined) {
      roster = await reconcileCancelledVerify({ api, actual, roster, run, proof, verifyJobId: cancelledVerifyJobId });
    }
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
  const jobs = readAttemptJobs({ roster, run, keys });
  if (!jobs) return hold("HOLD_CI_JOB_ROSTER");
  if (cancelledVerifyJobId !== undefined &&
      (jobs.length !== 4 || jobs.some(job => job.key === "verify"
        ? job.jobId !== cancelledVerifyJobId || job.conclusion !== "cancelled" || !job.runnerless
        : job.conclusion !== "success" ||
          !index.positive(roster.jobs.find(raw => String(raw.id) === job.jobId)?.runner_id)))) {
    return hold("HOLD_FIRST_MAIN_CANCELLATION");
  }
  if (requireSuccess && index.isCombinedCI(workflowBlob)) {
    const [verify] = roster.jobs;
    const required = [
      "Verify the live ledger before running candidate code",
      "Require current runner-time admission",
      "Smoke-test actual discovery image and browser login without AI",
      "API and browser regression tests without cloud recording",
    ];
    if (!hasCIJobBounds(lifecycle, workflowBlob) ||
        !index.positive(verifyJobId) || verify?.id !== verifyJobId ||
        !index.positive(verify?.runner_id) || verify.conclusion !== "success" ||
        !Array.isArray(verify.steps) || required.some(name => {
          const matches = verify.steps.filter(step => step?.name === name);
          return matches.length !== 1 || matches[0].status !== "completed" ||
            matches[0].conclusion !== "success";
        })) return hold("HOLD_CI_EVIDENCE");
  }
  return {
    ok: true,
    evidence: { run, jobs, evidenceDigest: c.hash({ run, proof, jobs, ...(scopedCI ? { workflowBlob } : {}) }),
      ...(scopedCI ? { ciWorkflowBlob: workflowBlob } : {}) },
  };
}

const read = (api, suffix) => api.request("GET", ROOT + suffix);
const isPending = ["requested", "queued", "pending", "waiting", "in_progress"];
const launchStates = new Set(["queued", "running", "waiting-ci"]);
const runnerIdentity = (target, grantId) => ({
  workflowPath: WORKFLOW,
  workflowSha: target.workflowSha,
  head: target.head,
  requestKey: grantId,
});

async function workflowAt(api, ref) {
  const file = await read(api, "/contents/" + WORKFLOW + "?ref=" + ref);
  return file?.type === "file" && file.path === WORKFLOW && c.stringMatch(c.SHA, file.sha)
    ? file.sha
    : null;
}

async function deniedAdmission({ api, run, proof, raw }) {
  if (raw.conclusion !== "failure" || !matchesNativeRun(raw, run, proof)) return null;
  const roster = await read(
    api,
    "/actions/runs/" + run.runId + "/attempts/" + run.runAttempt + "/jobs?per_page=100"
  );
  const jobs = readAttemptJobs({ roster, run, keys: new Set(Object.keys(index.CI_TIMEOUTS)) });
  if (!jobs) return null;
  const gate = jobs.find((job) => job.key === "admission");
  const rawGate = roster.jobs.find((job) => job.name === "admission");
  const verify = jobs.find((job) => job.key === "verify");
  const rawVerify = roster.jobs.find((job) => job.name === "verify");
  const steps =
    Array.isArray(rawGate.steps) && rawGate.steps.filter((step) => step?.name === GATE_STEP);
  const step = steps && steps[0];
  if (
    gate.conclusion !== "failure" ||
    !index.positive(rawGate.runner_id) ||
    steps?.length !== 1 ||
    !index.positive(step.number) ||
    rawGate.steps.filter((row) => row?.number === step.number).length !== 1 ||
    step.status !== "completed" ||
    step.conclusion !== "failure" ||
    !(
      Date.parse(gate.startedAt) <= Date.parse(step.started_at) &&
      Date.parse(step.started_at) <= Date.parse(step.completed_at) &&
      Date.parse(step.completed_at) <= Date.parse(gate.completedAt)
    ) ||
    jobs.some(
      ({ key, conclusion }) => ["app", "discovery_image"].includes(key) && conclusion !== "skipped"
    ) ||
    !["failure", "skipped"].includes(verify.conclusion) ||
    (verify.conclusion === "failure" &&
      (!index.positive(rawVerify.runner_id) ||
        !(Date.parse(gate.completedAt) <= Date.parse(verify.startedAt))))
  )
    return null;
  return {
    terminalEvidence: { run, jobs, evidenceDigest: c.hash({ run, proof, jobs }) },
    gateDigest: c.hash({
      jobId: gate.jobId,
      step: step.number,
      startedAt: step.started_at,
      completedAt: step.completed_at,
    }),
  };
}

function hasCIJobBounds(root, workflowBlob = index.CI_WORKFLOW_BLOB) {
  if (index.projectedCI(workflowBlob))
    return Boolean(resource.combinedCIBounds(root, workflowBlob));
  const timeouts = index.ciTimeouts(workflowBlob);
  if (!timeouts) return false;
  const jobs = root.runnerBudget?.profile.jobs.ci;
  return (
    jobs?.length === Object.keys(timeouts).length &&
    jobs.every(
      ({ key, timeoutMinutes, cleanupMs, recordsTokens }) =>
        Object.hasOwn(timeouts, key) &&
        (index.isCombinedCI(workflowBlob)
          ? timeoutMinutes === timeouts[key] && cleanupMs === index.CI_CLEANUP_MS
          : timeoutMinutes >= timeouts[key] && cleanupMs >= index.CI_CLEANUP_MS) &&
        !recordsTokens
    )
  );
}

async function reserveExpectedCI({
  store,
  api,
  lifecycleId,
  target,
  expectedHead,
  owner,
  mergeClaim,
}) {
  if (!index.validTarget(target) || !index.ciTimeouts(target.workflowBlob))
    return hold("HOLD_CI_PROVENANCE");
  const publishing = expectedHead !== undefined;
  if (
    publishing &&
    (target.event !== "pull_request" ||
      !c.stringMatch(c.SHA, expectedHead) ||
      expectedHead === target.head)
  )
    return hold("HOLD_CI_PROVENANCE");
  const key = index.routeKey(target);
  const grantId = index.runnerGrantId(key, 1);
  try {
    const main = await read(api, "/git/ref/heads/main");
    if (
      main?.object?.sha !== target.workflowSha ||
      (await workflowAt(api, target.workflowSha)) !== target.workflowBlob
    )
      return hold("HOLD_CI_PROVENANCE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    if (
      mergeClaim !== undefined &&
      (target.event !== "push" ||
        !index.numericId(mergeClaim.number) ||
        !c.record(mergeClaim.item) ||
        mergeClaim.item.releaseSha !== null ||
        c.json(snapshot.state.nativeMerges?.[mergeClaim.number]) !== c.json(mergeClaim.item))
    )
      return hold("HOLD_CI_MERGE_PENDING");
    if (mergeClaim?.item.mergeGrantId) {
      // The originating merge can settle independently while the release route
      // is being prepared. Check its current grant on this mutation's CAS ref.
      const { lifecycle: ticket } = await store.load(mergeClaim.item.ticketId, snapshot);
      if (!index.protectedMergeOrigin(ticket, mergeClaim.item)) return hold("HOLD_CI_MERGE_OWNER");
    }
    const existing = snapshot.state.nativeCI?.[key];
    if (
      existing &&
      (existing.lifecycleId !== lifecycleId || c.json(existing.target) !== c.json(target))
    )
      return hold("HOLD_CI_ROUTE_CONFLICT");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    if (lifecycle.dependencyOrigin) return hold("HOLD_CI_PROVENANCE");
    if (
      Object.values(lifecycle.runnerBudget?.grants || {}).some(({ status }) => status === "overrun")
    )
      return hold("HOLD_RUNNER_OVERRUN");
    if (!hasCIJobBounds(lifecycle, target.workflowBlob)) return hold("HOLD_CI_JOB_BOUNDS");
    if (
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== (publishing ? expectedHead : target.head) ||
      (target.event === "push"
        ? lifecycle.sourceKey !== "release:" + target.head
        : lifecycle.kind !== "ticket")
    )
      return hold("HOLD_CI_PROVENANCE");
    const code = publishing && lifecycle.runnerBudget?.grants[owner?.grantId];
    if (
      publishing &&
      (existing ||
        lifecycle.status !== "running" ||
        lifecycle.phase !== "code" ||
        !owner ||
        c.json(snapshot.state.activeTickets[lifecycleId]) !== c.json(owner) ||
        code?.phase !== "code" ||
        code.status !== "settled" ||
        code.identity.head !== expectedHead ||
        code.run?.runId !== owner.runId ||
        code.run.runAttempt !== owner.runAttempt ||
        target.headBranch !== "agent/factory-" + lifecycle.issue)
    )
      return hold("HOLD_CI_PUBLICATION");
    if (existing) {
      const prior = lifecycle.runnerBudget.grants[grantId];
      const fresh = await store.read();
      return prior?.status === "reserved" &&
        prior.run === null &&
        !existing.attempts[1] &&
        c.json(prior.identity) === c.json(runnerIdentity(target, grantId)) &&
        !fresh.legacy &&
        fresh.ref === snapshot.ref &&
        !fresh.state.stopped
        ? { ok: true, grantId }
        : hold("HOLD_CI_ATTEMPT");
    }
    const ciReservation = resource.reserveStage({
      lifecycle: publishing ? { ...lifecycle, head: target.head } : lifecycle,
      phase: "ci",
      grantId,
      identity: runnerIdentity(target, grantId),
    });
    if (!ciReservation.decision.ok) return ciReservation.decision;
    const reserved = publishing
      ? await require("./initial-review-check.cjs").reserve({
          api,
          lifecycle: ciReservation.lifecycle,
          target,
          key,
        })
      : ciReservation;
    if (!reserved.decision.ok) return reserved.decision;
    if (index.isQualificationCI(target.workflowBlob)) {
      if (target.event === "push") {
        if (!mergeClaim?.item?.mergeGrantId) return hold("HOLD_CI_MERGE_OWNER");
      } else if (!publishing || !require("./factory-pr-identity.cjs").normalReviewPublicationMatches(
        reserved.lifecycle, { lifecycleId, target, publication: { grantId: owner.grantId, base: expectedHead },
          initialReview: reserved.initialReview }, snapshot.state
      )) return hold("HOLD_CI_PUBLICATION");
    }
    const mutation = await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycleId, mutationId: "reserve-" + grantId },
      ({ state }) => ({
        lifecycle: reserved.lifecycle,
        nativeCI: {
          ...state.nativeCI,
          [key]: {
            lifecycleId,
            target,
            attempts: {},
            ...(publishing ? { publication: { grantId: owner.grantId, base: expectedHead } } : {}),
            ...(reserved.initialReview ? { initialReview: reserved.initialReview } : {}),
          },
        },
        ...(mergeClaim
          ? {
              nativeMerges: {
                ...state.nativeMerges,
                [mergeClaim.number]: { ...mergeClaim.item, releaseSha: target.head },
              },
            }
          : {}),
      })
    );
    // Reread only the pre-write reference. A stop, a conflicting writer, or
    // a replay must never grant permission to publish the candidate.
    const fresh = publishing && !mutation.replayed && mutation.ref !== snapshot.ref
      ? await readAfterWrite(
          () => store.read(),
          (view) => !view.legacy && !view.state.stopped && view.ref === snapshot.ref
        )
      : await store.read();
    return !fresh.legacy &&
      !fresh.state.stopped &&
      fresh.state.nativeCI?.[key]?.lifecycleId === lifecycleId &&
      (!publishing || (!mutation.replayed && fresh.ref === mutation.ref))
      ? { ok: true, grantId }
      : hold("HOLD_CI_LEDGER");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

function nativeInputs(runId, runAttempt) {
  return index.numericId(runId) && index.positive(runAttempt) && runAttempt <= 51;
}
async function exactAttempt(api, runId, runAttempt) {
  return read(api, "/actions/runs/" + runId + "/attempts/" + runAttempt);
}
function runBinding(raw) {
  return {
    runId: String(raw.id),
    workflowId: String(raw.workflow_id),
    triggeringActorId: String(raw.triggering_actor?.id),
    pullRequest: raw.event === "push" ? null : raw.pull_requests?.[0]?.number,
  };
}
function terminalProvenance(target, binding, runPath) {
  return {
    workflowId: binding.workflowId,
    workflowSha: target.workflowSha,
    runPath,
    repositoryId: target.repositoryId,
    actorId: target.actorId,
    triggeringActorId: binding.triggeringActorId,
    event: target.event,
    pullRequest: binding.pullRequest,
  };
}
// This only releases queue priority after a terminal non-success. It cannot
// settle a grant, advance a lifecycle or authorize a review or a merge.
async function settledNegativePullCI(api, view, lifecycle) {
  const branch = "agent/factory-" + lifecycle.issue;
  const key = index.routeKey({ event: "pull_request", head: lifecycle.head, headBranch: branch });
  const route = view.state.nativeCI?.[key];
  if (route?.lifecycleId !== lifecycle.id || !index.validTarget(route.target) ||
      route.target.event !== "pull_request" || index.routeKey(route.target) !== key ||
      lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci") return false;
  const attempt = Math.max(0, ...Object.keys(route.attempts).map(Number));
  if (!index.positive(attempt)) return false;
  const grants = lifecycle.runnerBudget?.grants;
  const binding = route.attempts[attempt];
  const id = index.runnerGrantId(key, attempt), grant = grants?.[id];
  if (!binding || grant?.phase !== "ci" || grant.status !== "settled" ||
      !c.stringMatch(c.DIGEST, grant.terminalDigest) || grants[index.runnerGrantId(key, attempt + 1)] ||
      grant.run?.requestKey !== id || grant.run.runId !== binding.runId || !index.numericId(binding.runId) ||
      grant.run.runAttempt !== attempt || grant.run.head !== lifecycle.head) return false;
  const run = await read(api, "/actions/runs/" + binding.runId);
  const proof = terminalProvenance(route.target, binding, run?.path);
  return run?.head_branch === branch && approvedProvenance(proof, grant.run) &&
    matchesNativeRun(run, grant.run, proof) && ["failure", "cancelled", "timed_out"].includes(run.conclusion);
}

async function matchesCurrentSource(api, target, pullRequest, lifecycle) {
  if (target.event === "push")
    return (await read(api, "/git/ref/heads/main"))?.object?.sha === target.head;
  if (
    !index.positive(pullRequest) ||
    (target.pullRequest !== null && target.pullRequest !== pullRequest)
  )
    return false;
  const pr = await read(api, "/pulls/" + pullRequest);
  return (
    pr?.number === pullRequest &&
    pr.state === "open" &&
    pr.head?.sha === target.head &&
    pr.head.ref === target.headBranch &&
    pr.base?.ref === "main" &&
    sameRepository(pr.head.repo, target.repositoryId) &&
    sameRepository(pr.base.repo, target.repositoryId) &&
    (!lifecycle?.dependencyOrigin ||
      (await require("./dependency-stage.cjs").matchesCurrentProposal(api, lifecycle)))
  );
}

function matchesNotification(raw, notification) {
  return (
    raw?.repository?.private === false &&
    raw.repository.id === notification.repositoryId &&
    raw.head_repository?.private === false &&
    raw.workflow_id === notification.workflowId &&
    raw.event === notification.event &&
    raw.head_sha === notification.head &&
    raw.head_branch === notification.branch &&
    raw.actor?.id === notification.actorId &&
    raw.triggering_actor?.id === notification.triggeringActorId
  );
}

async function currentRequest({
  store,
  api,
  runId,
  runAttempt,
  statuses,
  allowStopped = false,
  notification,
  raw: observed,
}) {
  const raw = observed === undefined ? await exactAttempt(api, runId, runAttempt) : observed;
  if (!["push", "pull_request"].includes(raw?.event) || !statuses.includes(raw.status)) return null;
  if (notification && !matchesNotification(raw, notification)) return null;
  const key = index.routeKey({ event: raw.event, head: raw.head_sha, headBranch: raw.head_branch });
  const snapshot = await store.read();
  if (snapshot.legacy || (snapshot.state.stopped && !allowStopped)) return null;
  const route = snapshot.state.nativeCI?.[key];
  if (!route) return null;
  const { target } = route;
  if (!allowStopped &&
    (!index.ciTimeouts(target.workflowBlob) ||
      (index.isCombinedCI(target.workflowBlob) && runAttempt !== 1))) return null;
  const binding = runBinding(raw);
  if (
    !index.numericId(binding.triggeringActorId) ||
    (route.publicationPull !== undefined && binding.pullRequest !== route.publicationPull)
  )
    return null;
  const active = await read(api, "/actions/workflows/factory-ci.yml");
  if (
    !matchesId(active?.id, binding.workflowId) ||
    active.path !== WORKFLOW ||
    (!allowStopped && active.state !== "active")
  )
    return null;
  const grantId = index.runnerGrantId(key, runAttempt);
  const identity = runnerIdentity(target, grantId);
  const boundRun = { ...identity, runId, runAttempt };
  const proof = terminalProvenance(target, binding, raw.path);
  if (!approvedProvenance(proof, boundRun) || !matchesNativeRun(raw, boundRun, proof, statuses))
    return null;
  // For the initial attempt only the publisherâ€™s actual actor may trigger it.
  // Full reruns may be initiated by the publishing actor or this repo's owner.
  if (
    binding.triggeringActorId !== target.actorId &&
    (runAttempt === 1 || raw.triggering_actor?.login !== "haideearus")
  )
    return null;
  const { lifecycle } = await store.load(route.lifecycleId, snapshot);
  return { snapshot, route, key, binding, proof, lifecycle, grantId, identity, boundRun, raw };
}

async function pendingRerunGate(api, runId, runAttempt, head) {
  const roster = await read(
    api,
    "/actions/runs/" + runId + "/attempts/" + runAttempt + "/jobs?per_page=100"
  );
  return roster?.jobs?.some(
    (job) =>
      job.name === "admission" &&
      job.run_attempt === runAttempt &&
      matchesId(job.run_id, runId) &&
      job.head_sha === head &&
      isPending.includes(job.status)
  );
}

async function recoverFirstMainCI({ store, api, runId }) {
  const raw = await exactAttempt(api, runId, 2);
  if (
    raw?.event !== "push" ||
    raw.head_branch !== "main" ||
    raw.path !== WORKFLOW ||
    !isPending.includes(raw.status) ||
    !matchesId(raw.id, runId) ||
    raw.run_attempt !== 2 ||
    !c.stringMatch(c.SHA, raw.head_sha) ||
    !index.positive(raw.actor?.id) ||
    !sameRepository(raw.repository, String(raw.repository?.id)) ||
    !sameRepository(raw.head_repository, String(raw.repository?.id)) ||
    raw.repository.private !== false ||
    raw.head_repository.private !== false ||
    (raw.triggering_actor?.id !== raw.actor.id && raw.triggering_actor?.login !== "haideearus")
  )
    return null;
  const snapshot = await store.read();
  const key = index.routeKey({ event: "push", headBranch: "main", head: raw.head_sha });
  if (snapshot.legacy || snapshot.state.stopped || snapshot.state.nativeCI?.[key]) return null;
  if (!(await pendingRerunGate(api, runId, 2, raw.head_sha)))
    return hold("HOLD_CI_REQUIRES_FULL_RERUN");
  const prior = await exactAttempt(api, runId, 1);
  if (
    prior?.head_sha !== raw.head_sha ||
    prior.actor?.id !== raw.actor.id ||
    prior.repository?.id !== raw.repository.id
  )
    return null;
  const settled = await settleNativeCI({ store, api, runId, runAttempt: 1 });
  return settled.ok ? hold("HOLD_CI_LEDGER_CHANGED") : settled;
}

async function materializeSignedSquash({ store, api, runId, raw, notification }) {
  if (
    !raw ||
    !matchesNotification(raw, notification) ||
    notification.event !== "push" ||
    notification.branch !== "main" ||
    !c.stringMatch(c.SHA, notification.head) ||
    notification.actorId !== notification.triggeringActorId
  )
    return null;
  const target = {
    event: "push",
    head: notification.head,
    headBranch: "main",
    workflowSha: notification.head,
    repositoryId: String(notification.repositoryId),
    actorId: String(notification.actorId),
  };
  const key = index.routeKey(target);
  const binding = runBinding(raw);
  const run = { ...runnerIdentity(target, index.runnerGrantId(key, 1)), runId, runAttempt: 1 };
  const proof = terminalProvenance(target, binding, WORKFLOW);
  if (!approvedProvenance(proof, run) || !matchesNativeRun(raw, run, proof, isPending)) return null;

  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return null;
  if (snapshot.state.nativeCI?.[key]) return { ok: true };
  const claims = Object.entries(snapshot.state.nativeMerges ?? {}).filter(
    ([, item]) =>
      item.releaseSha === null &&
      item.resolution === null &&
      item.actorId === target.actorId &&
      item.repositoryId === target.repositoryId &&
      c.stringMatch(c.MUTATION, item.mergeGrantId)
  );
  if (claims.length !== 1) return null;
  const [number, item] = claims[0];
  const { lifecycle: ticket } = await store.load(item.ticketId, snapshot);
  if (!index.protectedMergeOrigin(ticket, item)) return null;
  const workflow = await read(api, "/actions/workflows/factory-ci.yml");
  if (
    !matchesId(workflow?.id, binding.workflowId) ||
    workflow.path !== WORKFLOW ||
    workflow.state !== "active"
  )
    return null;
  return require("./native-ci-effects.cjs").materializeSquashCI({
    store,
    api,
    head: target.head,
    actorId: target.actorId,
    expectedMerge: {
      pullRequest: Number(number),
      ticketId: item.ticketId,
      mergeGrantId: item.mergeGrantId,
    },
  });
}

async function bindNativeCI({ store, api, runId, runAttempt, notification, waitingOnly = false }) {
  if (!nativeInputs(runId, runAttempt)) return hold("HOLD_CI_PROVENANCE");
  try {
    const statuses = waitingOnly ? ["waiting"] : isPending;
    const request = {
      store,
      api,
      runId,
      runAttempt,
      statuses,
      notification,
    };
    const signedMain = Boolean(notification?.event === "push" && runAttempt === 1);
    const raw = signedMain ? await exactAttempt(api, runId, runAttempt) : undefined;
    let found = await currentRequest({ ...request, raw });
    if (!found && signedMain) {
      const setup = await materializeSignedSquash({ store, api, runId, raw, notification });
      if (setup?.ok) found = await currentRequest(request);
      else if (setup?.reason === "HOLD_CI_LEDGER_CHANGED") return setup;
    }
    if (!found && notification) return hold("HOLD_CI_RESERVATION");
    if (!found && runAttempt === 1) {
      const raw = await exactAttempt(api, runId, runAttempt);
      if (
        raw?.event === "push" &&
        raw.head_branch === "main" &&
        raw.path === WORKFLOW &&
        matchesId(raw.id, runId) &&
        raw.run_attempt === runAttempt &&
        statuses.includes(raw.status) &&
        (!waitingOnly || raw.conclusion === null) &&
        sameRepository(raw.repository, String(raw.repository?.id)) &&
        sameRepository(raw.head_repository, String(raw.repository?.id)) &&
        raw.actor?.id === raw.triggering_actor?.id
      ) {
        const setup = await require("./native-ci-effects.cjs").materializeSquashCI({
          store,
          api,
          head: raw.head_sha,
          actorId: String(raw.actor?.id),
        });
        if (setup.ok) found = await currentRequest(request);
        else if (setup.reason === "HOLD_CI_LEDGER_CHANGED") return setup;
      }
    }
    if (!found && runAttempt === 2) {
      const recovered = await recoverFirstMainCI({ store, api, runId });
      if (recovered) return recovered;
    }
    if (!found || (waitingOnly && found.raw.conclusion !== null)) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, key, binding, lifecycle, grantId, identity, boundRun } = found;
    if (notification && lifecycle.runnerBudget?.grants?.[grantId]?.status !== "reserved")
      return hold("HOLD_CI_RESERVATION");
    if (
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== route.target.head ||
      !hasCIJobBounds(lifecycle, route.target.workflowBlob) ||
      !(await matchesCurrentSource(api, route.target, binding.pullRequest, lifecycle))
    )
      return hold("HOLD_CI_PROVENANCE");
    if (route.attempts[runAttempt]) {
      const existingGrant = lifecycle.runnerBudget.grants[grantId];
      return c.json(route.attempts[runAttempt]) === c.json(binding) &&
        existingGrant?.status === "reserved"
        ? { ok: true }
        : hold("HOLD_CI_ATTEMPT");
    }
    if (
      Object.entries(snapshot.state.nativeCI).some(
        ([other, record]) => other !== key && record.attempts[1]?.runId === runId
      )
    )
      return hold("HOLD_CI_ROUTE_CONFLICT");
    let reserved = lifecycle;
    if (runAttempt > 1) {
      const previous = route.attempts[runAttempt - 1];
      const priorGrant = lifecycle.runnerBudget.grants[index.runnerGrantId(key, runAttempt - 1)];
      if (
        !["reserved", "settled"].includes(priorGrant?.status) ||
        (previous && previous.runId !== runId) ||
        (!previous && (priorGrant.status !== "reserved" || priorGrant.run !== null)) ||
        (route.attempts[1] && route.attempts[1].runId !== runId)
      )
        return hold("HOLD_CI_PREVIOUS_ATTEMPT");
      if (!(await pendingRerunGate(api, runId, runAttempt, route.target.head)))
        return hold("HOLD_CI_REQUIRES_FULL_RERUN");
      if (priorGrant.status === "reserved") {
        if (notification) return hold("HOLD_CI_PREVIOUS_ATTEMPT");
        // A full rerun can arrive before the previous completion notification.
        // Recover only the exact previous attempt and reread the route on retry.
        const settled = await settleNativeCI({ store, api, runId, runAttempt: runAttempt - 1 });
        return settled.ok ? hold("HOLD_CI_LEDGER_CHANGED") : settled;
      }
      if (!lifecycle.runnerBudget.grants[grantId]) {
        const next = resource.reserveStage({ lifecycle, phase: "ci", grantId, identity });
        if (!next.decision.ok) return next.decision;
        reserved = next.lifecycle;
      }
    }
    const bound = resource.bindRunnerGrant(reserved, grantId, boundRun);
    const nextRoute = { ...route, attempts: { ...route.attempts, [runAttempt]: binding } };

    // The journal requires a persist-before-bind transition for every runner grant.
    if (runAttempt > 1 && !lifecycle.runnerBudget.grants[grantId]) {
      let observationRerunProof;
      if (lifecycle.observationOrigin) {
        observationRerunProof = Object.freeze({});
        observationReruns.set(observationRerunProof, {
          store,
          ref: snapshot.ref,
          id: lifecycle.id,
          key: grantId,
          grantDigest: c.hash(reserved.runnerBudget.grants[grantId]),
          async beforeRef() {
            const latest = await currentRequest({
              store,
              api,
              runId,
              runAttempt,
              statuses: isPending,
            });
            if (
              latest?.snapshot.ref !== snapshot.ref ||
              latest?.grantId !== grantId ||
              c.json(latest.binding) !== c.json(binding) ||
              !(await pendingRerunGate(api, runId, runAttempt, route.target.head)) ||
              !(await matchesCurrentSource(api, route.target, binding.pullRequest, lifecycle))
            )
              c.fail("Observation CI rerun evidence changed", "HOLD_CI_PROVENANCE");
          },
        });
      }
      await store.mutateLifecycle(
        {
          expectedRef: snapshot.ref,
          id: lifecycle.id,
          mutationId: "reserve-" + grantId,
          ...(observationRerunProof ? { observationRerunProof } : {}),
        },
        () => ({ lifecycle: reserved })
      );
      return hold("HOLD_CI_RESERVING");
    }
    await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "bind-" + grantId },
      ({ state }) => ({ lifecycle: bound, nativeCI: { ...state.nativeCI, [key]: nextRoute } })
    );
    const fresh = await store.read();
    const persisted = fresh.state.nativeCI?.[key]?.attempts[runAttempt];
    return !fresh.legacy && !fresh.state.stopped && c.json(persisted) === c.json(binding)
      ? { ok: true }
      : hold("HOLD_CI_ATTEMPT");
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

function bindReservedNativeCI(input) {
  if (!input.notification) return hold("HOLD_CI_PROVENANCE");
  return bindNativeCI(input);
}

function approveWaitingNativeCI(input) {
  return require("./native-ci-protection.cjs").approveNativeCI({
    ...input,
    async readBound({ store, api, runId }) {
      const found = await currentRequest({ store, api, runId, runAttempt: 1, statuses: isPending });
      if (!found) return null;
      const { route, binding, lifecycle, grantId, boundRun, raw } = found;
      const grant = lifecycle.runnerBudget?.grants[grantId];
      if (
        raw.conclusion !== null ||
        lifecycle.legacy !== null ||
        !launchStates.has(lifecycle.status) ||
        lifecycle.head !== route.target.head ||
        grant?.phase !== "ci" ||
        grant.status !== "reserved" ||
        c.json(grant.run) !== c.json(boundRun) ||
        c.json(route.attempts[1]) !== c.json(binding) ||
        Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun") ||
        !hasCIJobBounds(lifecycle, route.target.workflowBlob) ||
        !(await matchesCurrentSource(api, route.target, binding.pullRequest, lifecycle))
      ) return null;
      return found;
    },
  });
}

async function readCombinedClaim({ store, snapshot, route, lifecycle, grantId, binding }) {
  if (!store || !snapshot) return null;
  const { target } = route;
  const claimPath = "native-ci-protection/" + binding.runId + "-ci-verify.json";
  let claim;
  try {
    claim = await store.readJson(claimPath, snapshot.ref);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
  const grant = lifecycle.runnerBudget.grants[grantId];
  const { environment, id: environmentId } = require("./native-ci-protection.cjs").roles["ci-verify"];
  if (claim?.version !== 1 || claim.authorizationSource !== "github-rest" ||
      claim.environment !== environment || claim.environmentId !== environmentId || claim.phase !== "ci" ||
      claim.repositoryId !== Number(target.repositoryId) || claim.actorId !== Number(target.actorId) ||
      claim.lifecycleId !== lifecycle.id || claim.policyId !== lifecycle.policyId ||
      claim.grantId !== grantId || claim.runnerMs !== grant.runnerMs ||
      claim.runId !== binding.runId || claim.runAttempt !== 1 ||
      claim.workflowId !== Number(binding.workflowId) || claim.workflowBlob !== target.workflowBlob ||
      claim.head !== target.head || ![claim.jobId, claim.deploymentId, claim.deploymentStatusId].every(index.positive))
    return null;
  return claim;
}

async function combinedClaimMatches({ store, api, found, candidateSha, replacementVariables }) {
  if (!c.stringMatch(c.SHA, candidateSha)) return false;
  const { snapshot, route, lifecycle, grantId, binding, raw } = found;
  const { target } = route;
  const claim = await readCombinedClaim({ store, snapshot, route, lifecycle, grantId, binding });
  if (!claim) return false;

  const [main, candidateBlob, roster] = await Promise.all([
    read(api, "/branches/main"),
    workflowAt(api, candidateSha),
    read(api, "/actions/runs/" + binding.runId + "/attempts/1/jobs?per_page=100"),
  ]);
  const job = roster?.jobs?.[0];
  if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== target.workflowSha ||
      candidateBlob !== target.workflowBlob || roster?.total_count !== 1 || roster.jobs?.length !== 1 ||
      job?.id !== claim.jobId || job.name !== "verify" || job.status !== "in_progress" ||
      job.run_id !== Number(binding.runId) || job.run_attempt !== 1 || job.head_sha !== target.head ||
      !index.positive(job.runner_id)) return false;
  if (target.event === "push") {
    if (route.replacement) {
      if (!replacementVariables) return false;
      const approval = await require("./ordinary-handoff.cjs").verifyReplacementReservation({
        api, store, snapshot, route, lifecycle, variables: replacementVariables,
      });
      return candidateSha === target.head && Boolean(approval) && claim.checkSuiteId === raw.check_suite_id &&
        claim.selectorDigest === (approval.receipt.approvedSelector === undefined ? undefined : approval.receipt.planDigest) &&
        claim.replacementMutationId === route.replacement.mutationId &&
        claim.ticketId === approval.receipt.ticketId && claim.base === approval.receipt.replacement.originalHead &&
        claim.pull === approval.receipt.replacement.pullRequest;
    }
    const merge = snapshot.state.nativeMerges?.[claim.pull];
    return candidateSha === target.head && claim.checkSuiteId === raw.check_suite_id &&
      merge?.releaseSha === target.head && merge.base === claim.base &&
      merge.ticketId === claim.ticketId && merge.mergeGrantId === claim.mergeGrantId;
  }

  const pr = await read(api, "/pulls/" + binding.pullRequest);
  return claim.base === target.workflowSha && claim.merge === candidateSha && claim.pull === binding.pullRequest &&
    pr?.number === binding.pullRequest && pr.state === "open" && pr.draft === false &&
    pr.head?.sha === target.head && pr.head.ref === target.headBranch &&
    pr.base?.ref === "main" && pr.base.sha === target.workflowSha &&
    sameRepository(pr.head.repo, target.repositoryId) && sameRepository(pr.base.repo, target.repositoryId) &&
    pr.merge_commit_sha === candidateSha && (await workflowAt(api, target.head)) === target.workflowBlob;
}

async function authorizeNativeCI({ store, api, context }) {
  const { runId, runAttempt, workflowSha, candidateSha, replacementVariables } = context;
  if (!nativeInputs(runId, runAttempt) || !c.stringMatch(c.SHA, workflowSha))
    return hold("HOLD_CI_PROVENANCE");
  try {
    const found = await currentRequest({
      store,
      api,
      runId,
      runAttempt,
      statuses: ["in_progress"],
    });
    if (!found) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, binding, lifecycle, grantId, boundRun } = found;
    const grant = lifecycle.runnerBudget?.grants[grantId];
    if (
      c.json(route.attempts[runAttempt]) !== c.json(binding) ||
      grant?.status !== "reserved" ||
      c.json(grant.run) !== c.json(boundRun) ||
      !launchStates.has(lifecycle.status) ||
      lifecycle.head !== route.target.head ||
      Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun") ||
      !hasCIJobBounds(lifecycle, route.target.workflowBlob) ||
      (await workflowAt(api, workflowSha)) !== route.target.workflowBlob ||
      !(await matchesCurrentSource(api, route.target, binding.pullRequest, lifecycle)) ||
      (index.isCombinedCI(route.target.workflowBlob) &&
        !(await combinedClaimMatches({ store, api, found, candidateSha, replacementVariables })))
    )
      return hold("HOLD_CI_AUTHORIZATION");
    const fresh = await store.read();
    return !fresh.legacy && fresh.ref === snapshot.ref && !fresh.state.stopped
      ? { ok: true, attempt: String(runAttempt), runId }
      : hold("HOLD_CI_LEDGER_CHANGED");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function recoverMissedAdmission({ store, api, found }) {
  const { snapshot, route, key, binding, proof, lifecycle, grantId, boundRun, raw } = found;
  const pending = lifecycle.runnerBudget?.grants[grantId];
  const previous =
    lifecycle.runnerBudget?.grants[index.runnerGrantId(key, boundRun.runAttempt - 1)];
  if (
    snapshot.state.stopped ||
    route.target.workflowBlob !== index.CI_WORKFLOW_BLOB ||
    raw.repository?.private !== false ||
    raw.head_repository?.private !== false ||
    !launchStates.has(lifecycle.status) ||
    lifecycle.head !== route.target.head ||
    !hasCIJobBounds(lifecycle) ||
    pending?.status !== "reserved" ||
    pending.run !== null ||
    (boundRun.runAttempt > 1 &&
      (route.attempts[boundRun.runAttempt - 1]?.runId !== boundRun.runId ||
        previous?.status !== "settled"))
  )
    return hold("HOLD_CI_ATTEMPT");

  const denied = await deniedAdmission({ api, run: boundRun, proof, raw });
  if (!denied) return hold("HOLD_CI_ATTEMPT");
  if (
    (await workflowAt(api, route.target.workflowSha)) !== index.CI_WORKFLOW_BLOB ||
    (route.target.head !== route.target.workflowSha &&
      (await workflowAt(api, route.target.head)) !== index.CI_WORKFLOW_BLOB) ||
    !(await matchesCurrentSource(api, route.target, binding.pullRequest))
  )
    return hold("HOLD_CI_PROVENANCE");

  const receipt = Object.freeze({});
  missedNativeAdmissions.set(receipt, {
    store,
    data: {
      stateRef: snapshot.ref,
      lifecycleId: lifecycle.id,
      key,
      grantId,
      binding,
      ...denied,
    },
  });
  return store.settleMissedNativeAdmission(receipt);
}

async function recoverMissedReleaseRoute({ store, api, runId, runAttempt }) {
  if (runAttempt !== 1) return null;
  const raw = await exactAttempt(api, runId, runAttempt);
  if (
    raw?.event !== "push" ||
    raw.path !== WORKFLOW ||
    !c.stringMatch(c.SHA, raw.head_sha) ||
    !index.numericId(String(raw.repository?.id)) ||
    raw.repository.private !== false ||
    raw.head_repository?.private !== false ||
    !index.numericId(String(raw.actor?.id)) ||
    raw.triggering_actor?.id !== raw.actor.id
  )
    return null;
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return null;
  const key = index.routeKey({ event: "push", head: raw.head_sha, headBranch: "main" });
  if (snapshot.state.nativeCI?.[key]) return null;
  const claims = Object.entries(snapshot.state.nativeMerges || {}).filter(
    ([, item]) =>
      item.releaseSha === null &&
      item.resolution === null &&
      item.repositoryId === String(raw.repository.id) &&
      item.actorId === String(raw.actor.id)
  );
  if (claims.length !== 1) return null;
  const [number, claim] = claims[0];
  const binding = runBinding(raw);
  const active = await read(api, "/actions/workflows/factory-ci.yml");
  if (!matchesId(active?.id, binding.workflowId) || active.path !== WORKFLOW) return null;
  const target = {
    workflowSha: raw.head_sha,
    head: raw.head_sha,
    repositoryId: claim.repositoryId,
    actorId: claim.actorId,
    event: "push",
  };
  const run = {
    ...runnerIdentity(target, index.runnerGrantId(key, runAttempt)),
    runId,
    runAttempt,
  };
  const proof = terminalProvenance(target, binding, raw.path);
  if (!approvedProvenance(proof, run) || !(await deniedAdmission({ api, run, proof, raw })))
    return null;
  return require("./native-ci-effects.cjs").materializeSquashCI({
    store,
    api,
    head: raw.head_sha,
    actorId: claim.actorId,
    expectedMerge: {
      pullRequest: Number(number),
      ticketId: claim.ticketId,
      mergeGrantId: claim.mergeGrantId,
    },
  });
}

async function settleNativeCIOnce({ store, api, runId, runAttempt, cancelledVerifyJobId }) {
  if (!nativeInputs(runId, runAttempt)) return hold("HOLD_CI_PROVENANCE");
  try {
    const readCompleted = () =>
      currentRequest({
        store,
        api,
        runId,
        runAttempt,
        statuses: ["completed"],
        allowStopped: true,
      });
    let found = await readCompleted();
    if (!found) {
      const recorded = await recoverMissedReleaseRoute({ store, api, runId, runAttempt });
      if (recorded?.reason === "HOLD_CI_LEDGER_CHANGED") return recorded;
      if (recorded?.ok) found = await readCompleted();
    }
    if (!found) return hold("HOLD_CI_RESERVATION");
    const { snapshot, route, binding, lifecycle, proof, grantId } = found;
    if (!route.attempts[runAttempt]) return await recoverMissedAdmission({ store, api, found });
    if (c.json(route.attempts[runAttempt]) !== c.json(binding)) return hold("HOLD_CI_ATTEMPT");
    const scopedCI = index.projectedCI(route.target.workflowBlob);
    if (index.isQualificationCI(route.target.workflowBlob)) {
      if (route.target.event === "pull_request") {
        if (!require("./factory-pr-identity.cjs").normalReviewPublicationMatches(lifecycle, route, snapshot.state))
          return hold("HOLD_CI_PUBLICATION");
      } else {
        const matches = Object.values(snapshot.state.nativeMerges ?? {}).filter(row => row.releaseSha === lifecycle.head);
        if (matches.length !== 1 || !matches[0].mergeGrantId ||
            matches[0].profileId !== lifecycle.policyId ||
            matches[0].runnerMs !== lifecycle.runnerBudget?.grants?.[grantId]?.runnerMs)
          return hold("HOLD_CI_MERGE_OWNER");
        const { lifecycle: origin } = await store.load(matches[0].ticketId, snapshot);
        if (!index.protectedFirstMainReserve(origin, matches[0]) || !index.protectedMergeOrigin(origin, matches[0]) ||
            !require("./factory-pr-identity.cjs").admittedTicket(origin, snapshot.state))
          return hold("HOLD_CI_MERGE_OWNER");
      }
    }
    if (index.isManualTrialCI(route.target.workflowBlob) &&
        !require("./manual-v3-pilot.cjs").manualPilotRebased(snapshot.state, lifecycle))
      return hold("HOLD_MANUAL_V3_PILOT");
    const requireSuccess = scopedCI && found.raw.conclusion === "success";
    const claim = requireSuccess && await readCombinedClaim({ store, snapshot, route, lifecycle, grantId, binding });
    if (requireSuccess && !claim) return hold("HOLD_CI_EVIDENCE");
    const readResult = await readTerminalCI({
      api, lifecycle, grantId, provenance: proof, cancelledVerifyJobId, requireSuccess,
      ...(scopedCI ? { workflowBlob: route.target.workflowBlob, verifyJobId: claim?.jobId } : {}),
    });
    if (!readResult.ok) return readResult;
    const result = resource.settleGrant({
      lifecycle,
      grantId,
      terminalEvidence: readResult.evidence,
    });
    if (!result.replayed && result.lifecycle !== lifecycle) {
      await store.mutateLifecycle(
        { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "settle-" + grantId },
        () => ({ lifecycle: result.lifecycle })
      );
    }
    if (!result.settled) return hold(result.reason || "HOLD_CI_SETTLEMENT");
    if (route.target.event === "push")
      await advanceRecoveredMergeCI({ store, api, head: route.target.head });
    else if (lifecycle.phase === "ci" || (runAttempt > 1 && lifecycle.phase === "merge")) {
      const review = await advanceWaitingPullCI({ store, api, lifecycleId: lifecycle.id });
      return {
        ok: true,
        reviewQueued: review.ok,
        ...(review.reason ? { reviewReason: review.reason } : {}),
      };
    }
    return { ok: true };
  } catch (error) {
    if (error?.code === "REF_CONFLICT") return hold("HOLD_CI_LEDGER_CHANGED");
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function settleNativeCI(input) {
  const first = await settleNativeCIOnce(input);
  return first.reason === "HOLD_CI_LEDGER_CHANGED" ? settleNativeCIOnce(input) : first;
}

async function findReservedNativeRun(api, target) {
  const query = new URLSearchParams({
    event: target.event,
    head_sha: target.head,
    per_page: "100",
  });
  const found = await read(api, "/actions/workflows/factory-ci.yml/runs?" + query);
  if (
    !Array.isArray(found?.workflow_runs) ||
    found.total_count !== found.workflow_runs.length ||
    found.total_count > 100
  )
    return null;
  const matches = found.workflow_runs.filter(
    (run) =>
      nativeInputs(String(run?.id), run?.run_attempt) &&
      run.path === WORKFLOW &&
      run.event === target.event &&
      run.head_sha === target.head &&
      run.head_branch === target.headBranch &&
      sameRepository(run.repository, target.repositoryId) &&
      sameRepository(run.head_repository, target.repositoryId) &&
      run.repository.private === false &&
      run.head_repository.private === false &&
      matchesId(run.actor?.id, target.actorId) &&
      (target.pullRequest === null || run.pull_requests?.[0]?.number === target.pullRequest)
  );
  return matches.length === 1 ? String(matches[0].id) : null;
}

async function settleReservedAttempt({ store, api, runId, runAttempt, bindWaiting = false }) {
  if (!runId) return hold("HOLD_NATIVE_CI_DISCOVERY");
  const raw = await exactAttempt(api, runId, runAttempt);
  if (
    bindWaiting === true &&
    runAttempt === 1 &&
    raw?.run_attempt === 1 &&
    matchesId(raw.id, runId) &&
    raw.status === "waiting" &&
    raw.conclusion === null
  ) {
    // The provider listing only nominates an attempt. The protected binder rechecks
    // its source, existing reservation and current Stop before writing the ledger.
    const result = await bindNativeCI({ store, api, runId, runAttempt, waitingOnly: true });
    return result.ok ? { ...result, bound: true } : result;
  }
  if (raw?.status !== "completed") return hold("HOLD_NATIVE_CI_RUNNING");
  // The attempt lookup only nominates work. Settlement independently validates
  // the attempt, protected workflow, ledger ownership and complete job roster.
  return settleNativeCI({ store, api, runId, runAttempt });
}

async function settleIndexedRoute({ store, api, snapshot, key, route, bindWaiting }) {
  const { lifecycle } = await store.load(route.lifecycleId, snapshot);
  const grants = lifecycle.runnerBudget?.grants;
  const latest = Math.max(0, ...Object.keys(route.attempts).map(Number));
  const status = latest && grants?.[index.runnerGrantId(key, latest)]?.status;
  if (status === "reserved")
    return settleReservedAttempt({
      store,
      api,
      runId: route.attempts[latest].runId,
      runAttempt: latest,
    });
  if (snapshot.state.stopped) return null;
  const nextGrant = grants?.[index.runnerGrantId(key, latest + 1)];
  if (nextGrant?.status === "reserved") {
    const runId = route.attempts[latest]?.runId ?? (await findReservedNativeRun(api, route.target));
    return settleReservedAttempt({
      store,
      api,
      runId,
      runAttempt: latest + 1,
      bindWaiting: bindWaiting === true && latest === 0 && nextGrant.run === null,
    });
  }
  if (status !== "settled") return null;
  const pullWaiting = lifecycle.phase === "ci" && lifecycle.status === "waiting-ci";
  const pullReviewRefresh =
    latest > 1 &&
    lifecycle.phase === "merge" &&
    lifecycle.status === "queued" &&
    Boolean(lifecycle.normalReviewGrantId);
  if (route.target.event === "pull_request" && (pullWaiting || pullReviewRefresh)) {
    const result = await advanceWaitingPullCI({ store, api, lifecycleId: lifecycle.id });
    return { ...result, handoff: true };
  }
  if (
    route.target.event === "push" &&
    Object.values(snapshot.state.nativeMerges || {}).some(
      ({ releaseSha, mergeGrantId }) => releaseSha === route.target.head && mergeGrantId
    )
  ) {
    const result = await advanceRecoveredMergeCI({ store, api, head: route.target.head });
    return result.reason === "CURRENT_MAIN_CI_REQUIRED" ? null : { ...result, handoff: true };
  }
  return null;
}

async function settleUnrecordedSquash({ store, api, number, claim, bindWaiting }) {
  const pull = await read(api, "/pulls/" + number);
  const head = pull?.merge_commit_sha;
  if (
    pull?.merged !== true ||
    !matchesId(pull.merged_by?.id, claim.actorId) ||
    !c.stringMatch(c.SHA, head)
  )
    return null;
  const runId = await findReservedNativeRun(api, {
    event: "push",
    head,
    headBranch: "main",
    pullRequest: null,
    repositoryId: claim.repositoryId,
    actorId: claim.actorId,
  });
  return settleReservedAttempt({ store, api, runId, runAttempt: 1, bindWaiting });
}

// A reservation can wait behind hours of settled history. Nominate one outstanding
// route first, within the same six routes. Mutation keys only guide scan order.
// The lifecycle, run, stop and approval checks in settleIndexedRoute still decide.
function nativeCIBatch(routes, state, window) {
  const size = 6;
  const pending = state.stopped || routes.length <= size ? [] : routes.filter(([key, route]) => {
    const last = Math.max(0, ...Object.keys(route.attempts).map(Number));
    const marked = (action, attempt) =>
      state.mutations?.[action + "-" + index.runnerGrantId(key, attempt)]?.lifecycleId === route.lifecycleId;
    // The correction reserves both required jobs with a single mutation on
    // the original route. Give it the same turn as a normal CI reservation.
    if (last === 0 && route.correction && !marked("settle", 1)) {
      const marker = state.mutations?.["ordinary-correction:" + route.correction.priorKey];
      if (marker?.operation === "update" && marker.lifecycleId === route.lifecycleId &&
          index.routeKey(route.target) === key &&
          require("./ordinary-recovery.cjs").validCorrection(state.nativeCI, route)) return true;
    }
    return (last > 0 && !marked("settle", last)) ||
      (marked("reserve", last + 1) && !marked("settle", last + 1));
  });
  if (!pending.length) {
    const offset = (window % Math.max(1, Math.ceil(routes.length / size))) * size;
    return routes.slice(offset, offset + size);
  }
  const first = pending[window % pending.length];
  // Rotate across the complete, scoped index so even a missing or stale marker
  // cannot exclude a route. Never scan the priority route twice.
  const width = size - 1;
  const offset = (window % Math.ceil(routes.length / width)) * width;
  return [first, ...routes.slice(offset, offset + width).filter(row => row !== first)];
}

async function reconcileNativeCI({ store, api, bindWaiting = false, lifecycleIds }) {
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("NO_SUPERVISED_NATIVE_CI");
    const routes = Object.entries(snapshot.state.nativeCI || {})
      .filter(([, route]) => !lifecycleIds || lifecycleIds.has(route.lifecycleId))
      .sort(([a], [b]) => a.localeCompare(b));
    const { pickupWindowStart, PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
    const window = Math.floor(pickupWindowStart(store.now()) / PICKUP_WINDOW_MS);
    const batch = nativeCIBatch(routes, snapshot.state, window);
    const deadline = performance.now() + 25000;
    let settled = 0;
    let advanced = 0;
    let bound = 0;
    let reason;
    const record = (result) => {
      if (result?.ok && result.handoff) advanced += 1;
      else if (result?.ok && result.bound) bound += 1;
      else if (result?.ok) settled += 1;
      else if (result?.reason) reason = result.reason;
    };
    const settle = async (operation) =>
      record(await operation.catch(() => hold("HOLD_CI_EVIDENCE_UNAVAILABLE")));
    if (!snapshot.state.stopped) {
      const merges = Object.entries(snapshot.state.nativeMerges || {}).filter(
        ([, claim]) => claim.releaseSha === null && claim.resolution === null &&
          (!lifecycleIds || lifecycleIds.has(claim.ticketId))
      );
      if (merges.length === 1) {
        const [number, claim] = merges[0];
        await settle(settleUnrecordedSquash({ store, api, number, claim, bindWaiting }));
      }
    }
    for (const [key, route] of batch) {
      if (performance.now() >= deadline) break;
      await settle(settleIndexedRoute({ store, api, snapshot, key, route, bindWaiting }));
    }
    if (settled || advanced || bound)
      return {
        ok: true,
        settled,
        ...(advanced ? { advanced } : {}),
        ...(bound ? { bound } : {}),
        ...(reason ? { holdReason: reason } : {}),
      };
    return hold(reason || "NO_SUPERVISED_NATIVE_CI");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function advanceWaitingPullCIOnce({ store, api, lifecycleId }) {
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const waiting = lifecycle.phase === "ci" && lifecycle.status === "waiting-ci";
    const refresh =
      !lifecycle.dependencyOrigin &&
      lifecycle.phase === "merge" &&
      lifecycle.status === "queued" &&
      Boolean(lifecycle.normalReviewGrantId);
    if (lifecycle.kind !== "ticket" || (!waiting && !refresh)) return hold("HOLD_STAGE_CHANGED");
    const branch = lifecycle.dependencyOrigin
      ? require("./dependency-stage.cjs").targetFor(lifecycle).headBranch
      : `agent/factory-${lifecycle.issue}`;
    const key = index.routeKey({ event: "pull_request", head: lifecycle.head, headBranch: branch });
    const route = snapshot.state.nativeCI?.[key];
    const pullRequest = route?.attempts[1]?.pullRequest;
    if (
      route?.lifecycleId !== lifecycleId ||
      !index.positive(pullRequest) ||
      (lifecycle.dependencyOrigin && lifecycle.dependencyOrigin.pullRequest !== pullRequest)
    )
      return hold("HOLD_CI_RESERVATION");
    return await require("./lifecycle-engine.cjs").advanceNativeCI({
      store,
      lifecycleId,
      pullRequest,
      controller: {
        ciLifecycle: () =>
          currentPullCI({ store, api, lifecycleId, head: lifecycle.head, branch, pullRequest }),
      },
    });
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function advanceWaitingPullCI(input) {
  const first = await advanceWaitingPullCIOnce(input);
  return ["HOLD_STAGE_CHANGED", "HOLD_CI_LEDGER_CHANGED"].includes(first.reason)
    ? advanceWaitingPullCIOnce(input)
    : first;
}

async function checkRecoveredMergeCI({ store, api, head }) {
  const reason = "CURRENT_MAIN_CI_REQUIRED";
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
  const found = Object.entries(snapshot.state.nativeMerges || {}).find(
    ([, value]) => value.releaseSha === head && value.mergeGrantId
  );
  if (!found) return hold(reason);
  const [number, merge] = found;
  const { lifecycle: ticket } = await store.load(merge.ticketId, snapshot);
  const code = ticket.runnerBudget?.grants[merge.mergeGrantId];
  if (
    ticket.phase !== "deployment" ||
    ticket.status !== "waiting-ci" ||
    ticket.reason !== reason ||
    ticket.head !== merge.head ||
    code?.status !== "settled" ||
    code.phase !== "merge" ||
    !code.run
  )
    return hold(reason);

  const mutationId = "stage-release:" + c.hash(merge.mergeGrantId);
  const pointer = snapshot.state.mutations[mutationId];
  if (pointer?.lifecycleId !== ticket.id || pointer.operation !== "update") return hold(reason);
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  if (
    receipt.mutationId !== mutationId ||
    receipt.operation !== "update" ||
    receipt.lifecycle?.id !== ticket.id ||
    receipt.lifecycle.criteriaHash !== ticket.criteriaHash ||
    receipt.completion?.disposition !== "merge-recovered" ||
    receipt.completion.releaseSha !== head ||
    receipt.completion.pullRequest !== Number(number) ||
    !require("./stage-outcome-evidence.cjs").validCompletion(receipt.completion, {
      grantId: merge.mergeGrantId,
      runId: code.run.runId,
      runAttempt: code.run.runAttempt,
    })
  )
    return hold(reason);

  const key = index.routeKey({ event: "push", head, headBranch: "main" });
  const route = snapshot.state.nativeCI?.[key];
  if (
    !route ||
    route.lifecycleId !== snapshot.state.sources["release:" + head] ||
    route.target.workflowSha !== head ||
    !index.ticketCI(route.target.workflowBlob) ||
    (await workflowAt(api, head)) !== route.target.workflowBlob
  )
    return hold(reason);
  const { lifecycle } = await store.load(route.lifecycleId, snapshot);
  const checked = await readLatestSettledCI({ api, lifecycle, route, key, store, snapshot, requireSuccess: true });
  if (!checked.ok) return hold(reason);

  const issue = await read(api, "/issues/" + ticket.issue);
  if (
    !(await require("./feature-origin.cjs").acceptedTicketIssue({
      api,
      store,
      lifecycle: ticket,
      issue,
    })) ||
    !(await matchesCurrentSource(api, route.target, null))
  )
    return hold(reason);
  const latest = await read(api, "/actions/runs/" + checked.run.runId);
  if (
    latest?.conclusion !== "success" ||
    !matchesNativeRun(latest, checked.run, checked.provenance)
  )
    return hold(reason);
  const approval = Object.freeze({});
  const mutation =
    "stage-merge-ci:" +
    c.hash([head, checked.run.runId, checked.run.runAttempt, checked.terminalDigest]);
  recoveredMergeApprovals.set(approval, {
    store,
    data: {
      stateRef: snapshot.ref,
      lifecycleId: ticket.id,
      pullRequest: Number(number),
      mergeGrantId: merge.mergeGrantId,
      releaseSha: head,
      mutationId: mutation,
    },
  });
  const saved = await store.mutateLifecycle(
    { expectedRef: snapshot.ref, id: ticket.id, mutationId: mutation },
    () => ({
      lifecycle: { ...ticket, status: "awaiting-production-approval", reason: null },
      recoveredMergeApproval: approval,
    })
  );
  return { ok: true, lifecycle: saved.lifecycle, ref: saved.ref };
}

async function advanceRecoveredMergeCI(input) {
  if (!c.stringMatch(c.SHA, input.head)) return hold("HOLD_CI_PROVENANCE");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await checkRecoveredMergeCI(input);
    } catch (error) {
      if (error?.code !== "REF_CONFLICT") return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
    }
  }
  return hold("HOLD_CI_LEDGER_CHANGED");
}

async function readLatestSettledCI({ api, lifecycle, route, key, store, snapshot, requireSuccess }) {
  const first = route.attempts[1];
  if (!first) return hold("HOLD_CI_RESERVATION");
  const raw = await read(api, "/actions/runs/" + first.runId);
  return readSettledCIRun({ api, lifecycle, route, key, store, snapshot, raw, requireSuccess });
}

async function readHistoricalSettledCI({ api, lifecycle, route, key, store, snapshot, runId, runAttempt, mergedProof }) {
  const raw = await read(api, "/actions/runs/" + runId + "/attempts/" + runAttempt);
  if (!matchesId(raw?.id, runId) || raw.run_attempt !== runAttempt) return hold("HOLD_CI_ATTEMPT");
  if (mergedProof) {
    const current = await read(api, "/actions/runs/" + runId);
    if (!matchesId(current?.id, runId) || current.run_attempt !== 1 || current.check_suite_id !== raw.check_suite_id ||
        current.head_sha !== raw.head_sha || current.status !== "completed" || current.conclusion !== "success" ||
        !Array.isArray(current.pull_requests) || c.json(current.pull_requests) !== c.json(raw.pull_requests))
      return hold("HOLD_CI_ATTEMPT");
  }
  return readSettledCIRun({ api, lifecycle, route, key, store, snapshot, raw, requireSuccess: true, mergedProof });
}

async function readFailedMainAdmissionJob({ api, runId, head, jobId }) {
  if (!index.numericId(runId) || !index.positive(jobId) || !c.stringMatch(c.SHA, head))
    return hold("HOLD_CI_PROVENANCE");
  try {
    const root = "/actions/runs/" + runId;
    const [latest, attempt, roster] = await Promise.all([
      read(api, root), exactAttempt(api, runId, 1), read(api, root + "/attempts/1/jobs?per_page=100"),
    ]);
    const { factoryBot } = require("./main-ci-protection.cjs");
    const exactRun = run => run?.id === Number(runId) && run.run_attempt === 1 &&
      run.head_sha === head && run.head_branch === "main" && run.event === "push" && run.path === WORKFLOW &&
      run.workflow_id === 414781558 && index.positive(run.check_suite_id) &&
      run.repository?.private === false && sameRepository(run.repository, "1453935262") &&
      run.head_repository?.private === false && sameRepository(run.head_repository, "1453935262") &&
      factoryBot(run.actor) && factoryBot(run.triggering_actor) &&
      run.status === "completed" && run.conclusion === "failure";
    const [verify] = roster?.jobs ?? [];
    if (!exactRun(latest) || !exactRun(attempt) || latest.check_suite_id !== attempt.check_suite_id ||
        roster?.total_count !== 1 || roster.jobs.length !== 1 || verify.id !== jobId ||
        verify.run_id !== Number(runId) || verify.run_attempt !== 1 || verify.head_sha !== head ||
        verify.name !== "verify" || verify.status !== "completed" || verify.conclusion !== "failure" ||
        !index.positive(verify.runner_id) || c.json(verify.labels) !== c.json(["ubuntu-latest"]) ||
        !Array.isArray(verify.steps)) return hold("HOLD_CI_EVIDENCE");
    const numbered = (number) => verify.steps.filter(step => step?.number === number);
    const [gate, requireAdmission, checkout] = [5, 6, 7].map(numbered);
    if (gate.length !== 1 || gate[0].name !== "Verify the live ledger before running candidate code" ||
        gate[0].status !== "completed" || gate[0].conclusion !== "failure" || requireAdmission.length !== 1 ||
        requireAdmission[0].name !== "Require current runner-time admission" || checkout.length !== 1 ||
        !checkout[0].name.startsWith("Run actions/checkout@") ||
        [...requireAdmission, ...checkout].some(step => step.status !== "completed" || step.conclusion !== "skipped"))
      return hold("HOLD_CI_EVIDENCE");
    return { ok: true, attempt };
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function readFailedFirstMainCI({ api, store, snapshot, lifecycle, route, key, runId, jobId }) {
  const { target, attempts } = route;
  const binding = attempts[1];
  const grantId = index.runnerGrantId(key, 1);
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (!route.replacement || route.lifecycleId !== lifecycle.id || lifecycle.head !== target.head ||
      lifecycle.kind !== "release" || lifecycle.sourceKey !== "release:" + target.head ||
      key !== index.routeKey(target) || !c.exact(attempts, ["1"]) || binding.runId !== runId ||
      grant?.status !== "settled" || grant.run?.runId !== runId || grant.run.runAttempt !== 1 ||
      !hasCIJobBounds(lifecycle, target.workflowBlob)) return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  try {
    const [failed, claim, blob] = await Promise.all([
      readFailedMainAdmissionJob({ api, runId, head: target.head, jobId }),
      readCombinedClaim({ store, snapshot, route, lifecycle, grantId, binding }),
      workflowAt(api, target.head),
    ]);
    if (!failed.ok) return failed;
    if (claim?.jobId !== jobId || claim.checkSuiteId !== failed.attempt.check_suite_id ||
        claim.replacementMutationId !== route.replacement.mutationId ||
        c.json(runBinding(failed.attempt)) !== c.json(binding) || blob !== target.workflowBlob)
      return hold("HOLD_CI_PROVENANCE");
    const provenance = terminalProvenance(target, binding, failed.attempt.path);
    const terminal = await readTerminalCI({ api, lifecycle, grantId, provenance });
    if (!terminal.ok || terminal.evidence.jobs.length !== 1 || terminal.evidence.jobs[0].jobId !== String(jobId) ||
        terminal.evidence.jobs[0].conclusion !== "failure") return hold("HOLD_FIRST_MAIN_ACCOUNTING");
    const replay = resource.settleGrant({ lifecycle, grantId, terminalEvidence: terminal.evidence });
    return replay.replayed && replay.settled
      ? { ok: true, terminalDigest: grant.terminalDigest, runnerMs: grant.actualRunnerMs }
      : hold("HOLD_FIRST_MAIN_ACCOUNTING");
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

// Cancellation can prove accounting for a replacement. It cannot certify a release.
async function readCancelledFirstMainCI({ api, lifecycle, route, key, runId, verifyJobId }) {
  const { target, attempts } = route;
  const grantId = index.runnerGrantId(key, 1);
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (!index.numericId(runId) || !index.numericId(verifyJobId) ||
      !index.validTarget(target) || target.event !== "push" || target.workflowSha !== target.head ||
      target.workflowBlob !== index.CI_WORKFLOW_BLOB || key !== index.routeKey(target) ||
      route.lifecycleId !== lifecycle.id || lifecycle.head !== target.head ||
      lifecycle.kind !== "release" || lifecycle.sourceKey !== "release:" + target.head ||
      !c.exact(attempts, ["1"]) || attempts[1]?.runId !== runId ||
      grant?.status !== "settled" || grant.run?.runId !== runId || grant.run.runAttempt !== 1 ||
      !hasCIJobBounds(lifecycle, target.workflowBlob))
    return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  try {
    const raw = await exactAttempt(api, runId, 1);
    if (c.json(runBinding(raw)) !== c.json(attempts[1]) ||
        (await workflowAt(api, target.head)) !== target.workflowBlob)
      return hold("HOLD_CI_PROVENANCE");
    const provenance = terminalProvenance(target, attempts[1], raw.path);
    const terminal = await readTerminalCI({
      api, lifecycle, grantId, provenance, cancelledVerifyJobId: verifyJobId,
    });
    if (!terminal.ok) return terminal;
    const replay = resource.settleGrant({ lifecycle, grantId, terminalEvidence: terminal.evidence });
    if (!replay.replayed || !replay.settled) return hold("HOLD_FIRST_MAIN_ACCOUNTING");
    const latest = await read(api, "/actions/runs/" + runId);
    if (!matchesNativeRun(latest, grant.run, provenance) || latest.conclusion !== "cancelled")
      return hold("HOLD_FIRST_MAIN_CANCELLATION");
    return { ok: true, terminalDigest: grant.terminalDigest, runnerMs: grant.actualRunnerMs };
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

async function readSettledCIRun({ api, lifecycle, route, key, store, snapshot, raw, requireSuccess, mergedProof }) {
  if (
    !index.positive(raw?.run_attempt) ||
    raw.status !== "completed" ||
    raw.conclusion !== "success"
  )
    return hold("HOLD_CI_PENDING");

  const binding = route.attempts[raw.run_attempt];
  const observed = runBinding(raw);
  if (mergedProof && raw.pull_requests?.length === 0) {
    const pull = require("./qualification-evidence.cjs").mergedAssociation(raw, mergedProof, "ci");
    if (!pull) return hold("HOLD_CI_PROVENANCE");
    observed.pullRequest = pull.number;
  }
  const grantId = index.runnerGrantId(key, raw.run_attempt);
  const grant = lifecycle.runnerBudget?.grants[grantId];
  if (
    !binding ||
    c.json(binding) !== c.json(observed) ||
    grant?.status !== "settled" ||
    Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun")
  )
    return hold("HOLD_CI_ATTEMPT");
  const provenance = terminalProvenance(route.target, binding, raw.path);
  if (!matchesNativeRun(raw, grant.run, provenance, ["completed"], mergedProof)) return hold("HOLD_CI_PROVENANCE");
  const workflowBlob = route.target.workflowBlob;
  const combined = index.isCombinedCI(workflowBlob);
  const claim = combined &&
    await readCombinedClaim({ store, snapshot, route, lifecycle, grantId, binding });
  if (combined && !claim) return hold("HOLD_CI_EVIDENCE");
  const terminal = await readTerminalCI({
    api, lifecycle, grantId, provenance, workflowBlob, verifyJobId: claim?.jobId,
    requireSuccess: requireSuccess || combined, mergedProof,
  });
  if (!terminal.ok || terminal.evidence.jobs.some(({ conclusion }) => conclusion !== "success"))
    return hold("HOLD_CI_EVIDENCE");
  const replay = resource.settleGrant({ lifecycle, grantId, terminalEvidence: terminal.evidence });
  if (!replay.replayed || !replay.settled) return hold("HOLD_CI_LEDGER_CHANGED");
  return { ok: true, run: grant.run, provenance, terminalDigest: grant.terminalDigest };
}

async function currentPullCI({ store, api, lifecycleId, head, branch, pullRequest }) {
  if (!index.positive(pullRequest)) return hold("HOLD_CI_PROVENANCE");
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const key = index.routeKey({ event: "pull_request", head, headBranch: branch });
    const route = snapshot.state.nativeCI?.[key];
    if (
      route?.lifecycleId !== lifecycleId ||
      lifecycle.head !== head ||
      (route.publicationPull !== undefined && route.publicationPull !== pullRequest) ||
      Object.values(lifecycle.runnerBudget?.grants || {}).some(
        ({ status }) => status === "overrun"
      ) ||
      !(await matchesCurrentSource(api, route.target, pullRequest, lifecycle))
    )
      return hold("HOLD_CI_PROVENANCE");
    if (route.attempts[1]?.pullRequest !== pullRequest) return hold("HOLD_CI_RESERVATION");
    const checked = await readLatestSettledCI({ api, lifecycle, route, key, store, snapshot });
    if (!checked.ok) return checked;
    const competingIncident = () =>
      lifecycle.dependencyOrigin &&
      lifecycle.phase === "review" &&
      require("./feature-priority.cjs").productionIncident(api);
    if (!(await matchesCurrentSource(api, route.target, pullRequest, lifecycle)))
      return hold("HOLD_CI_PROVENANCE");
    if (await competingIncident()) return hold("PRODUCTION_INCIDENT_ACTIVE");
    const latestMatches = async (ci) => {
      const raw = await read(api, "/actions/runs/" + ci.run.runId);
      return raw?.conclusion === "success" && matchesNativeRun(raw, ci.run, ci.provenance);
    };
    if (!(await latestMatches(checked))) return hold("HOLD_CI_PENDING");
    const fresh = await store.read();
    if (fresh.ref !== snapshot.ref || fresh.state.stopped) return hold("HOLD_CI_LEDGER_CHANGED");
    const proof = Object.freeze({
      ok: true,
      runId: checked.run.runId,
      runAttempt: checked.run.runAttempt,
      head,
      terminalDigest: checked.terminalDigest,
    });
    reviewCIEvidence.set(proof, {
      store,
      ref: snapshot.ref,
      lifecycleId,
      async beforeRef() {
        try {
          const latest = await readLatestSettledCI({ api, lifecycle, route, key, store, snapshot });
          if (
            latest.ok &&
            latest.run.runId === checked.run.runId &&
            latest.run.runAttempt === checked.run.runAttempt &&
            latest.terminalDigest === checked.terminalDigest &&
            (await matchesCurrentSource(api, route.target, pullRequest, lifecycle)) &&
            !(await competingIncident()) &&
            (await latestMatches(latest))
          )
            return;
        } catch {
          // An unavailable authorization read cannot approve a proposal.
        }
        c.fail(
          "Native CI review evidence changed",
          lifecycle.dependencyOrigin
            ? "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
            : "HOLD_CI_EVIDENCE_CHANGED"
        );
      },
    });
    return proof;
  } catch {
    return hold("HOLD_CI_EVIDENCE_UNAVAILABLE");
  }
}

module.exports = {
  settledNegativePullCI,
  readTerminalCI,
  readHistoricalSettledCI,
  readLatestSettledCI,
  readFailedMainAdmissionJob,
  readFailedFirstMainCI,
  readCancelledFirstMainCI,
  readMissedNativeAdmission,
  reserveExpectedCI,
  bindNativeCI,
  bindReservedNativeCI,
  approveWaitingNativeCI,
  authorizeNativeCI,
  settleNativeCI,
  nativeCIBatch,
  reconcileNativeCI,
  advanceWaitingPullCI,
  advanceRecoveredMergeCI,
  readRecoveredMergeApproval,
  dependencyReviewCheck: currentReviewCICheck,
  currentReviewCICheck,
  observationRerunCheck,
  currentPullCI,
  hasCIJobBounds,
  runnerIdentity,
  workflowAt,
};
