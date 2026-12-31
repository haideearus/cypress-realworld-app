const { randomUUID } = require("node:crypto");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { readQueuedCompletion } = require("./trial-protection.cjs");
const { quotaRuleMatches } = require("./protected-job-claim.cjs");
const { isProviderTimestamp, matchedDeployment, readDeploymentJob } = require("./pr-protection-poll.cjs");

const WAIT_MS = 30 * 60 * 1000;
// A local recovery threshold, independent of any provider scheduling guarantee.
const RUNNER_WAIT_MS = 90 * 60 * 1000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const held = () => ({ ok: false, reason: "HOLD_STALLED_COMPLETION_RECOVERY" });
const cancellations = new WeakMap();
const old = (value, now, delay = WAIT_MS) => isProviderTimestamp(value) && Date.parse(value) <= now - delay;
const empty = value => Array.isArray(value) && value.length === 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const same = (left, right) => c.json(left) === c.json(right);

async function absent(store, path, ref) {
  try {
    await store.readJson(path, ref);
    return false;
  } catch (error) {
    if (error?.status !== 404) throw error;
    return true;
  }
}

// An approval is positive evidence only if the quota app approved this exact
// environment AND both immutable records agree with the provider's original
// wait. A "sending" marker on its own cannot establish delivery.
function exactApproval(approvals, spec) {
  if (!Array.isArray(approvals) || approvals.length !== 1) return false;
  const item = approvals[0], user = item?.user, environments = item?.environments;
  return item?.state === "approved" && user?.type === "Bot" &&
    user.login === "haide-factory-quota[bot]" && user.id === 363868726 &&
    Array.isArray(environments) && environments.length === 1 &&
    environments[0]?.id === spec.id && environments[0].name === spec.environment;
}

async function verifiedDelivery(store, ref, bound, row) {
  const { claimPath, identity, job } = bound;
  const deliveryPath = claimPath.replace(/\.json$/, "-delivery.json");
  const [approval, delivery] = await Promise.all([
    store.readJson(claimPath, ref), store.readJson(deliveryPath, ref),
  ]);
  if (!c.stringMatch(UUID, approval?.claimId) || !c.stringMatch(UUID, delivery?.sendId) ||
      !same(approval, {
        version: 1, claimId: approval.claimId, ...identity, jobId: job.id,
        deploymentId: row.deployment.id, deploymentStatusId: row.history[1].id,
        authorizationSource: "github-rest",
      })) return null;
  const claimDigest = c.hash(c.json(approval));
  if (!same(delivery, { version: 1, claimDigest, status: "sending", sendId: delivery.sendId }))
    return null;
  return { claimDigest, deliveryDigest: c.hash(c.json(delivery)) };
}

// GitHub can leave a deployment marked waiting while the run, check and only
// job stay queued and the custom rule sees no pending deployment. An ordinary
// wait, a runner backlog, or a temporarily missing jobs page is insufficient.
async function observe(input, ref, final = false) {
  const { store, api, current, entry, signal, grant } = input;
  const { runId } = grant.run;
  const now = store.now();
  if (!current() || !old(entry.dispatch.requestedAt, now)) return null;
  signal?.throwIfAborted();
  const bound = await readQueuedCompletion({ ...input, runId });
  if (!bound?.identity || bound.snapshot.ref !== ref) return null;
  const { scope, job, spec, identity, claimPath, latest, attempt } = bound;
  const checkSuiteId = latest.check_suite_id;
  if (!positive(checkSuiteId) ||
      (attempt.check_suite_id !== undefined && attempt.check_suite_id !== checkSuiteId) ||
      ![scope.runCreatedAt, attempt.created_at, latest.updated_at, job.created_at]
        .every(value => old(value, now)) ||
      Date.parse(job.created_at) < Date.parse(scope.runCreatedAt)) return null;

  // API versions can omit some dates. New, changed or malformed evidence
  // cannot be treated as an old, idle signal.
  const times = {
    runStartedAt: latest.run_started_at, attemptStartedAt: attempt.run_started_at,
    attemptUpdatedAt: attempt.updated_at, jobUpdatedAt: job.updated_at, startedAt: job.started_at,
  };

  const read = async path => {
    signal?.throwIfAborted();
    if (!path.includes("?") && !path.endsWith("/approvals") && !path.endsWith("/pending_deployments"))
      return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete stalled job evidence");
    return page.value;
  };
  const checkPath = ROOT + "/check-runs/" + job.id;
  // The actual #481 wait had no status description. Only accept that
  // signature on the known branch policy with the quota app as the sole
  // gate. A reviewer, timer, unexplained rule or recently changed gate holds.
  let policyAt;
  const soleQuotaRule = () => quotaRuleMatches(async path => {
    const row = await read(path);
    if (path === ROOT + "/environments/" + spec.environment) {
      const rules = row?.protection_rules;
      if (!Array.isArray(rules) || rules.length !== 1 || rules[0]?.type !== "branch_policy" ||
          rules[0].id !== 74922520 || row.deployment_branch_policy?.custom_branch_policies !== true ||
          row.deployment_branch_policy?.protected_branches !== false || !old(row.updated_at, now) ||
          (policyAt !== undefined && policyAt !== row.updated_at))
        throw Error("Accounting environment changed");
      policyAt = row.updated_at;
    }
    return row;
  }, spec);
  const [check, pending, approvals, rule] = await Promise.all([
    read(checkPath),
    read(scope.runPath + "/pending_deployments"),
    read(scope.runPath + "/approvals"),
    soleQuotaRule(),
  ]);
  const url = "https://github.com" + ROOT.slice("/repos".length) + "/actions/runs/" + runId + "/job/" + job.id;
  const link = check?.deployment;
  const approved = exactApproval(approvals, spec);
  if (!rule || !policyAt || !empty(pending) || (!approved && !empty(approvals)) ||
      job.check_run_url !== "https://api.github.com" + checkPath ||
      (link?.sha !== undefined && link.sha !== identity.head) ||
      (link?.original_environment !== undefined && link.original_environment !== spec.environment) ||
      (link?.task !== undefined && link.task !== "deploy") ||
      check?.id !== job.id || check.name !== spec.job || check.head_sha !== identity.head ||
      check.status !== "queued" || check.conclusion !== null || check.completed_at !== null ||
      check.app?.id !== 15368 || check.app?.slug !== "github-actions" ||
      check.check_suite?.id !== checkSuiteId || check.details_url !== url || job.html_url !== url ||
      !positive(link?.id) || link.environment !== spec.environment) return null;
  const deployment = await read(ROOT + "/deployments/" + link.id);
  if (!matchedDeployment(deployment, identity.head, spec.environment,
      scope.creators.deployment, scope.matchesDeploymentApp) ||
      deployment.id !== link.id || deployment.url !== link.url ||
      (link.created_at !== undefined && link.created_at !== deployment.created_at) ||
      (link.updated_at !== undefined && link.updated_at !== deployment.updated_at) ||
      !old(deployment.created_at, now) || Date.parse(deployment.created_at) < Date.parse(job.created_at))
    return null;
  Object.assign(times, {
    checkStartedAt: check.started_at, checkUpdatedAt: check.updated_at,
    deploymentUpdatedAt: deployment.updated_at,
  });
  for (const [key, value] of Object.entries(times)) {
    if (value === undefined) delete times[key];
    else if (value === null && (key === "startedAt" || key.endsWith("StartedAt"))) continue;
    else if (!old(value, now)) return null;
  }
  const row = await readDeploymentJob(read, deployment, scope.creators.status);
  const states = approved ? ["queued", "waiting"] : ["waiting", "queued", "waiting"];
  if (row?.jobPath !== url || !same(row.history.map(it => it.state), states) ||
      !row.history.every(it => it.description === "" && old(it.created_at, now)) || !current()) return null;
  let delivery;
  if (approved) {
    // #491 has a different signature. GitHub stamped the original empty job
    // and check at creation. Its one later queue transition coincided with
    // the approval. Wait the full longer interval from every signal.
    const [queued, waiting] = row.history;
    if (queued.id <= waiting.id || Date.parse(queued.created_at) <= Date.parse(waiting.created_at) ||
        deployment.updated_at !== queued.created_at || latest.updated_at !== queued.created_at ||
        job.started_at !== job.created_at || check.started_at !== job.created_at ||
        job.runner_id !== 0 || job.runner_group_id !== 0 || job.runner_name !== "" || job.runner_group_name !== "" ||
        ![entry.dispatch.requestedAt, scope.runCreatedAt, attempt.created_at, job.created_at,
          deployment.created_at, latest.updated_at, policyAt, ...Object.values(times)]
          .every(value => value === null || old(value, now, RUNNER_WAIT_MS))) return null;
    delivery = await verifiedDelivery(store, ref, bound, row);
    if (!delivery) return null;
  }

  if (final) {
    // Re-read volatile signals AFTER the last deployment lookup. A run can
    // still report "queued" while a runner or review has appeared.
    const [active, first, roster, pendingNow, approvalsNow, currentCheck, controls, gate, permission] = await Promise.all([
      read(scope.runPath), read(scope.runPath + "/attempts/1"), bound.readWaitingJob(),
      read(scope.runPath + "/pending_deployments"), read(scope.runPath + "/approvals"),
      read(checkPath), bound.unchangedSwitches(), soleQuotaRule(), input.confirmAuthorization(),
    ]);
    const unchanged = (a, b) => bound.match(b) &&
      ["check_suite_id", "created_at", "updated_at", "run_started_at", "path"]
        .every(key => a[key] === b[key]);
    if (permission !== true || !controls || !gate || !same(check, currentCheck) ||
        !unchanged(latest, active) || !unchanged(attempt, first) || !roster || !same(job, roster) ||
        !empty(pendingNow) || !same(approvals, approvalsNow) || !bound.approvalWindowOpen()) return null;
  }

  return {
    claimPath: approved ? claimPath.replace(/\.json$/, "-runner-wait-cancel.json") : claimPath,
    ...(approved ? { approval: { ...delivery, providerDigest: c.hash(c.json(approvals)) } } : {}),
    identity, jobId: job.id, checkSuiteId, deploymentId: deployment.id,
    statusIds: row.history.map(it => it.id), requestedAt: entry.dispatch.requestedAt,
    runCreatedAt: scope.runCreatedAt, attemptCreatedAt: attempt.created_at, updatedAt: latest.updated_at,
    attemptCheckSuite: attempt.check_suite_id ?? null, jobCreatedAt: job.created_at,
    deploymentCreatedAt: deployment.created_at, policyAt, times,
    latestStatusAt: row.status.created_at,
  };
}

async function recoverStalledCompletion(input) {
  const { store, snapshot, grant, entry, signal, cancel, current, api } = input;
  try {
    if (!current() || !numericId(grant?.run?.runId) || entry?.attempt !== undefined ||
        !old(entry?.dispatch?.requestedAt, store.now()) || typeof cancel !== "function") return null;
    const evidence = await observe(input, snapshot.ref);
    if (!evidence) return null;
    if (typeof input.confirmAuthorization !== "function") return held();
    // Without an approval, its slot is the exclusive cancellation slot. After
    // verified approval, use a separate slot and preserve the original pair.
    const { claimPath } = evidence;
    const delivery = claimPath.replace(/\.json$/, "-delivery.json");
    if (!(await absent(store, claimPath, snapshot.ref)) ||
        !(await absent(store, delivery, snapshot.ref))) return held();
    const record = c.json({
      version: 1, kind: "cancel-stalled-completion", cancellationId: randomUUID(),
      observedAt: new Date(store.now()).toISOString(), parent: snapshot.ref, evidence,
    });
    const ref = await store.save(snapshot.state, { [claimPath]: record }, snapshot.ref, {
      async beforeRef() {
        signal?.throwIfAborted();
        if (!same(evidence, await observe(input, snapshot.ref)) ||
            (await input.confirmAuthorization()) !== true ||
            (await store.read()).ref !== snapshot.ref || !current())
          throw Error("Stalled completion changed");
      },
    });
    const proof = Object.freeze({ runId: grant.run.runId });
    cancellations.set(proof, { input, evidence, ref, digest: c.hash(record) });
    try {
      await cancel(proof);
    } finally {
      cancellations.delete(proof);
    }
    return { ok: false, reason: "STALLED_COMPLETION_CANCEL_REQUESTED" };
  } catch {
    // Even an ambiguous POST leaves the durable claim. Never send it twice.
    return held();
  }
}

async function authorizeStalledCancellation(proof, reader) {
  const saved = cancellations.get(proof);
  cancellations.delete(proof);
  if (!saved || saved.input.api !== reader) return null;
  const { input, evidence, ref, digest } = saved;
  const { store, signal, current } = input;
  await store.readJson(evidence.claimPath, ref, digest);
  if (!same(evidence, await observe(input, ref, true))) return null;
  // Only read the ledger after the final provider lookup. A stop or a new
  // reservation always invalidates this exact claim.
  const latest = await store.read();
  signal?.throwIfAborted();
  return latest.ref === ref && !latest.state.stopped && current() &&
    store.now() < evidence.identity.approvalDeadlineMs ? proof.runId : null;
}

module.exports = { recoverStalledCompletion, authorizeStalledCancellation };
