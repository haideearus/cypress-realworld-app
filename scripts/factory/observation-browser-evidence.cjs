const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { CHARTER, functionalSource } = require("./functional-stage.cjs");
const { isObservationAssertion } = require("./functional-discovery-contract.cjs");
const { readFunctionalResult } = require("./functional-finding.cjs");

function validBrowserVerification(proof, scope) {
  return (
    isObservationAssertion(
      "observation-" + scope?.routeKey,
      scope?.category + "-" + scope?.routeKey
    ) &&
    c.exact(proof, ["release", "lifecycleId", "resultDigest"]) &&
    c.stringMatch(c.SHA, proof.release) &&
    c.stringMatch(c.ID, proof.lifecycleId) &&
    c.stringMatch(c.DIGEST, proof.resultDigest)
  );
}

async function workerStartedAfter(store, result, firstSeen) {
  const roster = await store.api.request(
    "GET",
    ROOT + "/actions/runs/" + result.runId + "/attempts/" + result.runAttempt + "/jobs?per_page=100"
  );
  if (roster?.total_count !== 2 || !Array.isArray(roster.jobs) || roster.jobs.length !== 2)
    return false;
  const matches = (job, name, id) =>
    job.name === name &&
    job.id === Number(id) &&
    job.run_id === Number(result.runId) &&
    job.run_attempt === result.runAttempt &&
    job.head_sha === result.head &&
    job.status === "completed" &&
    job.conclusion === "success";
  const stage = roster.jobs.find((job) => matches(job, "stage", result.jobId));
  const observer = roster.jobs.find((job) => matches(job, "observe", result.observerJobId));
  const start = Date.parse(stage?.started_at);
  const end = Date.parse(stage?.completed_at);
  const observed = Date.parse(observer?.started_at);
  const completed = Date.parse(observer?.completed_at);
  return (
    firstSeen <= start &&
    start <= end &&
    end <= observed &&
    observed <= completed &&
    completed <= store.now()
  );
}

async function readBrowserVerification(store, scope, release, snapshot) {
  const check = "observation-" + scope?.routeKey;
  const assertion = scope?.category + "-" + scope?.routeKey;
  if (
    !isObservationAssertion(check, assertion) ||
    !c.stringMatch(c.SHA, release) ||
    !c.isCanonicalDate(scope.firstObservedAt)
  )
    return null;
  const view = snapshot ?? (await store.read());
  if (view.legacy) return null;
  const prefix = "discover:" + release + ":" + CHARTER + ":";
  const source = Object.keys(view.state.sources)
    .filter((key) => key.startsWith(prefix))
    .sort()
    .at(-1);
  if (!source) return null;
  // Use only the newest protected run. A newer healthy, unfinished or inconclusive
  // discovery supersedes an earlier failure on the same release.
  const slot = source.slice(prefix.length);
  const started = Date.parse(slot.slice(0, 13) + ":" + slot.slice(13, 15) + ":00.000Z");
  if (functionalSource(release, started)?.sourceKey !== source || started > store.now())
    return null;
  const id = view.state.sources[source];
  if (id !== "lc-" + c.hash(source) || !view.state.lifecycleIndex?.[id]) return null;
  const result = await readFunctionalResult(store, id, view);
  if (
    result?.head !== release ||
    result.verdict.status !== "confirmed_failure" ||
    ![result.verdict, ...(result.verdict.observationAssertions ?? [])].some(
      (pair) => pair.check === check && pair.assertion === assertion
    )
  )
    return null;
  // A queued discovery may actually start hours after the cadence boundary.
  // Use its exact settled worker when the original observation falls between them.
  const firstSeen = Date.parse(scope.firstObservedAt);
  if (started < firstSeen && !(await workerStartedAfter(store, result, firstSeen))) return null;
  return { release, lifecycleId: id, resultDigest: c.hash(result) };
}

module.exports = { validBrowserVerification, readBrowserVerification };
