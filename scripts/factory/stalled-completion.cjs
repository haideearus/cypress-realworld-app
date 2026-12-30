const { randomUUID } = require("node:crypto");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { readQueuedCompletion } = require("./trial-protection.cjs");
const { quotaRuleMatches } = require("./protected-job-claim.cjs");
const { isProviderTimestamp, matchedDeployment, readDeploymentJob } = require("./pr-protection-poll.cjs");

const WAIT_MS = 30 * 60 * 1000;
const held = () => ({ ok: false, reason: "HOLD_STALLED_COMPLETION_RECOVERY" });
const cancellations = new WeakMap();
const old = (value, now) => isProviderTimestamp(value) && Date.parse(value) <= now - WAIT_MS;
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

// GitHub can leave a deployment marked waiting while the run, check and only
// job stay queued and the custom rule sees no pending deployment. An ordinary
// wait, a runner backlog, or a temporarily missing jobs page is insufficient.
async function observe(input, ref) {
  const { store, api, current, entry, signal, grant } = input;
  const { runId } = grant.run;
  const now = store.now();
  if (!current() || !old(entry.dispatch.requestedAt, now)) return null;
  signal?.throwIfAborted();
  const bound = await readQueuedCompletion({ ...input, runId });
  if (!bound?.identity || bound.snapshot.ref !== ref) return null;
  const { scope, job, spec, identity, claimPath, checkSuiteId } = bound;
  if (!positive(checkSuiteId) ||
      ![scope.runCreatedAt, bound.attemptCreatedAt, bound.updatedAt, job.created_at]
        .every(value => old(value, now)) ||
      Date.parse(job.created_at) < Date.parse(scope.runCreatedAt) ||
      (job.started_at !== null && !old(job.started_at, now))) return null;

  const read = async path => {
    signal?.throwIfAborted();
    if (!path.includes("?")) return api.request("GET", path);
    const page = await api.readPage(path);
    if (page.link !== null) throw Error("Incomplete stalled job evidence");
    return page.value;
  };
  const [check, pending, approvals, rule] = await Promise.all([
    read(ROOT + "/check-runs/" + job.id),
    read(scope.runPath + "/pending_deployments"),
    read(scope.runPath + "/approvals"),
    quotaRuleMatches(read, spec),
  ]);
  const url = "https://github.com" + ROOT.slice("/repos".length) + "/actions/runs/" + runId + "/job/" + job.id;
  const link = check?.deployment;
  if (!rule || !empty(pending) || !empty(approvals) ||
      check?.id !== job.id || check.name !== spec.job || check.head_sha !== identity.head ||
      check.status !== "queued" || check.conclusion !== null || check.completed_at !== null ||
      check.app?.id !== 15368 || check.app?.slug !== "github-actions" ||
      check.check_suite?.id !== checkSuiteId || check.details_url !== url || job.html_url !== url ||
      !positive(link?.id) || link.environment !== spec.environment) return null;
  const deployment = await read(ROOT + "/deployments/" + link.id);
  if (!matchedDeployment(deployment, identity.head, spec.environment,
      scope.creators.deployment, scope.matchesDeploymentApp) ||
      deployment.id !== link.id || deployment.url !== link.url ||
      !old(deployment.created_at, now) || Date.parse(deployment.created_at) < Date.parse(job.created_at))
    return null;
  const row = await readDeploymentJob(read, deployment, scope.creators.status);
  if (row?.jobPath !== url || !same(row.history.map(it => it.state), ["waiting", "queued", "waiting"]) ||
      !row.history.every(it => old(it.created_at, now)) || !current()) return null;

  return {
    claimPath, identity, jobId: job.id, checkSuiteId, deploymentId: deployment.id,
    statusIds: row.history.map(it => it.id), requestedAt: entry.dispatch.requestedAt,
    runCreatedAt: scope.runCreatedAt, attemptCreatedAt: bound.attemptCreatedAt, updatedAt: bound.updatedAt,
    jobCreatedAt: job.created_at, startedAt: job.started_at, deploymentCreatedAt: deployment.created_at,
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
    // The approval and cancellation use the SAME exclusive claim slot. Neither
    // can overwrite the other, even if a second observer races the final read.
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
  if (!same(evidence, await observe(input, ref))) return null;
  const latest = await store.read();
  if (latest.ref !== ref || latest.state.stopped || !current()) return null;
  // Cancellation is addressed to a run ID, never a historical attempt.
  const raw = await reader.request("GET", ROOT + "/actions/runs/" + proof.runId);
  signal?.throwIfAborted();
  return current() && raw?.id === Number(proof.runId) && raw.run_attempt === 1 &&
    raw.status === "queued" && raw.conclusion === null && raw.updated_at === evidence.updatedAt &&
    raw.check_suite_id === evidence.checkSuiteId && raw.head_sha === evidence.identity.head
    ? proof.runId : null;
}

module.exports = { recoverStalledCompletion, authorizeStalledCancellation };
