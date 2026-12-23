const { setTimeout: delay } = require("node:timers/promises");
const { ROOT } = require("./github.cjs");
const { routeKey, positive, numericId, runnerGrantId } = require("./native-ci-index.cjs");
const { trialCandidates, trialRoles } = require("./trial-protection.cjs");
const { readOwnerPlan } = require("./owner-pr-maintenance.cjs");

const workflows = new Map([
  [
    414781558,
    {
      path: ".github/workflows/factory-ci.yml",
      roles: ["ci-admission", "ci-app", "ci-discovery", "ci-verify"],
    },
  ],
  [417149120, { path: ".github/workflows/factory-review-status.yml", roles: ["review-status"] }],
]);
const statuses = ["waiting", "in_progress", "pending", "queued", "requested"];
const result = (status, code, decisions) => ({ status, code, decisions });
const failed = (decisions) => result(503, "HOLD_PROTECTION_SCAN_EVIDENCE", decisions);

async function findCandidates(api, routes, signal) {
  const found = new Map();
  let incomplete = false;
  for (const status of statuses) {
    const covered = new Set();
    let advertised = 0;
    try {
      for (let pageNumber = 1; ; pageNumber++) {
        signal?.throwIfAborted();
        const { value, link } = await api.readPage(
          `${ROOT}/actions/runs?event=pull_request&status=${status}&per_page=100&page=${pageNumber}`
        );
        if (
          !Number.isSafeInteger(value?.total_count) ||
          value.total_count < 0 ||
          !Array.isArray(value.workflow_runs) ||
          value.workflow_runs.length > 100
        )
          throw Error("Invalid workflow run page");
        advertised = Math.max(advertised, value.total_count);
        for (const run of value.workflow_runs) {
          if (positive(run?.id)) covered.add(run.id);
          const workflow = workflows.get(run?.workflow_id);
          if (
            !workflow ||
            run.path !== workflow.path ||
            run.event !== "pull_request" ||
            run.run_attempt !== 1 ||
            !positive(run.id) ||
            !statuses.includes(run.status) ||
            run.conclusion !== null ||
            typeof run.head_sha !== "string" ||
            typeof run.head_branch !== "string"
          )
            continue;
          const key = routeKey({
            event: run.event,
            head: run.head_sha,
            headBranch: run.head_branch,
          });
          if (Object.hasOwn(routes, key)) found.set(String(run.id), workflow.roles);
        }
        if (!/;\s*rel="next"/.test(link ?? "")) break;
        // These filtered GitHub endpoints expose at most 1,000 results per query.
        // Never use an arbitrary continuation URL as an operator credential destination.
        if (pageNumber >= 10 || value.workflow_runs.length === 0) throw Error("Invalid pagination");
      }
    } catch {
      signal?.throwIfAborted();
      incomplete = true;
    }
    if (covered.size < advertised) incomplete = true;
  }
  return { found, incomplete };
}

// Listings only suggest candidates. Each decision rebinds the provider run,
// waiting job, deployment, actual reservation and current stop state independently.
async function scanOnce({ store, api, decide, signal, lifecycleIds, trialLifecycleIds = lifecycleIds }) {
  const decisions = [];
  try {
    signal?.throwIfAborted();
    const snapshot = await store.read();
    if (snapshot.legacy) return result(503, "HOLD_LEGACY_LEDGER", decisions);
    if (snapshot.state.stopped) return result(503, "FACTORY_STOPPED", decisions);
    const trials = await trialCandidates(store, snapshot, trialLifecycleIds);
    const owner = lifecycleIds ? null : await readOwnerPlan(store, snapshot);
    const routes = Object.fromEntries(Object.entries(snapshot.state.nativeCI ?? {}).filter(([, route]) =>
      !lifecycleIds || lifecycleIds.has(route.lifecycleId)));
    const hasRoutes = Object.keys(routes).length > 0;
    if (!hasRoutes && trials.length === 0 && !owner) return result(200, "NO_PR_ROUTES", decisions);
    const mode = await api.request("GET", ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE");
    if (mode?.name !== "FACTORY_LIFECYCLE_MODE" || mode.value !== "runner-time")
      return result(503, "HOLD_RUNNER_TIME_MODE", decisions);
    const discovery = hasRoutes
      ? await findCandidates(api, routes, signal)
      : { found: [], incomplete: false };
    for (const [key, route] of Object.entries(routes)) {
      const current =
        route.target.event === "push" && route.target.headBranch === "main" && route.attempts?.[1];
      if (!numericId(current?.runId)) continue;
      const { lifecycle } = await store.load(route.lifecycleId, snapshot);
      const grant = lifecycle.runnerBudget?.grants?.[runnerGrantId(key, 1)];
      if (
        grant?.status === "reserved" &&
        grant.run?.runId === current.runId &&
        grant.run.runAttempt === 1
      )
        discovery.found.set(current.runId, workflows.get(414781558).roles);
    }
    let incomplete = discovery.incomplete;
    const candidates = new Map([...trials.map(({ runId, roles }) => [runId, roles]), ...discovery.found]);
    if (owner) {
      candidates.set(owner.jobs.verify.runId, ["ci-verify"]);
      candidates.set(owner.jobs.review.runId, ["review-status"]);
    }
    for (const [runId, roles] of candidates) {
      signal?.throwIfAborted();
      let pending;
      try {
        pending = await api.request("GET", `${ROOT}/actions/runs/${runId}/pending_deployments`);
        if (!Array.isArray(pending)) throw Error("Invalid pending deployment list");
      } catch {
        signal?.throwIfAborted();
        incomplete = true;
        continue;
      }
      const names = new Set(pending.map((entry) => entry?.environment?.name));
      for (const role of roles) {
        if (!names.has(trialRoles[role]?.environment ?? "factory-pr-quota-" + role)) continue;
        signal?.throwIfAborted();
        try {
          const { status, code } = await decide({ runId, role, signal });
          decisions.push({ runId, role, status, code });
        } catch {
          signal?.throwIfAborted();
          incomplete = true;
          decisions.push({ runId, role, status: 503, code: "HOLD_PROTECTION_DECISION" });
        }
      }
    }
    return incomplete
      ? result(503, "SCAN_PARTIAL", decisions)
      : result(200, "SCAN_COMPLETE", decisions);
  } catch {
    signal?.throwIfAborted();
    return failed(decisions);
  }
}

const sleepUntilNextScan = (ms, signal) => delay(ms, undefined, { signal });
async function watchProtection({
  store,
  api,
  decide,
  signal,
  intervalMs = 60000,
  onScan = () => {},
  sleep = sleepUntilNextScan,
}) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0 || intervalMs > 2147483647)
    throw Error("Invalid scan delay");
  while (!signal?.aborted) {
    try {
      const scan = await scanOnce({ store, api, decide, signal });
      await onScan(scan);
      if (!signal?.aborted) await sleep(intervalMs, signal);
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}

module.exports = { scanOnce, watchProtection };
