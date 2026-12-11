const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { BOT, READY, weeklyMainMatches } = require("./feature-contract.cjs");
const { CHECKS, validAssertion, functionalChecks } = require("./functional-discovery-contract.cjs");
const { CHARTER, isFunctionalLifecycle } = require("./functional-stage.cjs");
const { fixedVerdict } = require("./stage-functional-browser.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { MetadataStore } = require("./metadata-store.cjs");

const hold = (reason) => ({ ok: false, reason });
const same = (a, b) => c.json(a) === c.json(b);
const keyFor = (check, assertion) => c.hash([CHARTER, check, assertion]);
const issueId = (number) => Number.isSafeInteger(number) && number > 0;
const admissionId = (origin) => "functional-repair-admit:" + origin.key;
const marked = (issue) => /<!--\s*factory-functional:/i.test(issue?.body || "");

function validateRegistry(state) {
  if (!c.exact(state, ["version", "records"]) || state.version !== 1 || !c.record(state.records))
    throw Error("Invalid functional finding registry");
  const issues = new Set();
  for (const [key, row] of Object.entries(state.records)) {
    if (
      !c.exact(row, [
        "lifecycleId",
        "resultDigest",
        "head",
        "runId",
        "check",
        "assertion",
        "phase",
        "issue",
        "requestedAt",
      ]) ||
      !c.stringMatch(c.ID, row.lifecycleId) ||
      !c.stringMatch(c.DIGEST, row.resultDigest) ||
      !c.stringMatch(c.SHA, row.head) ||
      !numericId(row.runId) ||
      !c.isCanonicalDate(row.requestedAt) ||
      !functionalChecks(false).includes(row.check) ||
      !validAssertion(row.check, row.assertion) ||
      key !== keyFor(row.check, row.assertion) ||
      !["intent", "created", "ready"].includes(row.phase) ||
      (row.phase === "intent" ? row.issue !== null : !issueId(row.issue) || issues.has(row.issue))
    )
      throw Error("Invalid functional finding scope");
    if (row.issue !== null) issues.add(row.issue);
  }
  return state;
}
const registryFor = (api) =>
  new MetadataStore(
    api,
    "functional-findings",
    () => ({ version: 1, records: {} }),
    validateRegistry
  );

async function readFunctionalResult(store, id, snapshot) {
  const view = snapshot ?? (await store.read());
  if (view.legacy || !view.state.lifecycleIndex[id]) return null;
  const { lifecycle } = await store.load(id, view);
  if (
    !isFunctionalLifecycle(lifecycle) ||
    require("./functional-stage.cjs").qualificationLifecycle(lifecycle) ||
    lifecycle.status !== "completed" ||
    !["FUNCTIONAL_FAILURE_CONFIRMED", "FUNCTIONAL_HEALTHY"].includes(lifecycle.reason)
  )
    return null;
  const valid = [];
  for (const [grantId, grant] of Object.entries(lifecycle.runnerBudget.grants)) {
    if (
      grant.phase !== "discover" ||
      grant.status !== "settled" ||
      !grant.run ||
      grant.tokenCoverage !== "not-applicable"
    )
      continue;
    const mutationId = "stage-release:" + c.hash(grantId);
    const pointer = view.state.mutations[mutationId];
    if (pointer?.lifecycleId !== id || pointer.operation !== "update") continue;
    const stored = await store.readJson(pointer.path, view.ref, pointer.digest);
    const archived = stored?.lifecycle;
    const result = stored?.functionalResult;
    const verdict = fixedVerdict(result?.verdict);
    if (
      stored?.mutationId !== mutationId ||
      stored.operation !== "update" ||
      stored.functionalIncomplete ||
      archived?.id !== id ||
      archived.status !== "completed" ||
      archived.reason !== lifecycle.reason ||
      archived.criteriaHash !== lifecycle.criteriaHash ||
      archived.runnerBudget?.grants[grantId]?.terminalDigest !== grant.terminalDigest ||
      !c.exact(result, [
        "version",
        "lifecycleId",
        "grantId",
        "head",
        "runId",
        "runAttempt",
        "jobId",
        "observerJobId",
        "verdict",
      ]) ||
      result.version !== 1 ||
      result.lifecycleId !== id ||
      result.grantId !== grantId ||
      result.head !== lifecycle.head ||
      result.head !== grant.run.head ||
      result.runId !== grant.run.runId ||
      result.runAttempt !== grant.run.runAttempt ||
      !numericId(result.jobId) ||
      !numericId(result.observerJobId) ||
      result.jobId === result.observerJobId ||
      !verdict ||
      verdict.status !==
        (lifecycle.reason === "FUNCTIONAL_HEALTHY" ? "healthy" : "confirmed_failure") ||
      !validCompletion(stored.completion, { ...grant.run, grantId }) ||
      stored.completion.outcome !== "passed" ||
      stored.completion.effectDigest !== c.hash(result)
    )
      continue;
    valid.push(result);
  }
  return valid.length === 1 ? valid[0] : null;
}

function findingFor(result) {
  if (result?.verdict.status !== "confirmed_failure") return null;
  const { check, assertion } = result.verdict;
  if (require("./functional-discovery-contract.cjs").isObservationAssertion(check, assertion))
    return null;
  return {
    key: keyFor(check, assertion),
    row: {
      lifecycleId: result.lifecycleId,
      resultDigest: c.hash(result),
      head: result.head,
      runId: result.runId,
      check,
      assertion,
    },
  };
}

async function currentFinding(store, head, select = () => true, view) {
  const snapshot = view ?? (await store.read());
  if (snapshot.legacy) return null;
  const prefix = "discover:" + head + ":" + CHARTER + ":";
  const sources = Object.keys(snapshot.state.sources)
    .filter((key) => key.startsWith(prefix))
    .sort()
    .reverse();
  const passed = new Set();
  for (const source of sources) {
    const result = await readFunctionalResult(store, snapshot.state.sources[source], snapshot);
    if (!result) continue;
    if (result.verdict.status === "healthy") return null;
    for (const check of result.verdict.passedChecks) passed.add(check);
    const finding = findingFor(result);
    if (finding && !passed.has(finding.row.check) && select(finding.key)) return finding;
  }
  return null;
}

function issueFields(key, row) {
  return {
    title: "Functional discovery: " + CHECKS[row.check] + " failed",
    body: [
      "## Confirmed functional regression",
      "",
      "The same approved assertion failed twice against the disposable app.",
      "",
      "Check ID: " + row.check,
      "Failed assertion: " + row.assertion,
      "Tested main: " + row.head,
      "Evidence: https://github.com/" + REPOSITORY + "/actions/runs/" + row.runId,
      "",
      "## Acceptance criteria",
      "",
      "- Reproduce the named check with disposable synthetic data on tested main.",
      "- Fix the application cause and preserve failing-before and passing-after evidence.",
      "- Retain independent review, CI and named production approval.",
      "",
      "<!-- factory-functional:" + key + " -->",
    ].join("\n"),
  };
}
function matchesIssue(issue, key, row, ready) {
  const fields = issueFields(key, row);
  return (
    issueId(issue?.number) &&
    !issue.pull_request &&
    issue.state === "open" &&
    Object.entries(BOT).every(([name, value]) => issue.user?.[name] === value) &&
    (row.issue === null || issue.number === row.issue) &&
    Date.parse(issue.created_at) >= Math.floor(Date.parse(row.requestedAt) / 1000) * 1000 &&
    issue.title === fields.title &&
    issue.body === fields.body &&
    Array.isArray(issue.labels) &&
    (ready === undefined || issue.labels.some((label) => label?.name === READY) === ready)
  );
}
function readyCandidate(issue, activityIssue) {
  return (
    issue?.number !== activityIssue &&
    marked(issue) &&
    Object.entries(BOT).every(([name, value]) => issue?.user?.[name] === value) &&
    require("./automation.cjs").queueIssue(issue)
  );
}
async function exactRow(store, key, row) {
  const found = findingFor(await readFunctionalResult(store, row.lifecycleId));
  if (!found || found.key !== key) return false;
  const { phase, issue, requestedAt, ...identity } = row;
  return same(identity, found.row);
}
async function readFunctionalOrigin({ store, api, issue }) {
  if (!readyCandidate(issue)) return null;
  const key = /<!-- factory-functional:([a-f0-9]{64}) -->$/.exec(issue.body)?.[1];
  if (!key) return null;
  const { state } = await registryFor(api).read({ allowMissing: true });
  const row = state.records[key];
  if (
    row?.phase !== "ready" ||
    !matchesIssue(issue, key, row, true) ||
    !(await exactRow(store, key, row))
  )
    return null;
  return { key, lifecycleId: row.lifecycleId, resultDigest: row.resultDigest };
}

async function issueMatchesAfterLostReply(api, key, row) {
  const found = [];
  const seen = new Set();
  const earliest = Math.floor(Date.parse(row.requestedAt) / 1000) * 1000;
  let previous = Infinity;
  for (let page = 1; page <= 5; page++) {
    const rows = await api.request(
      "GET",
      ROOT + "/issues?state=all&sort=created&direction=desc&per_page=100&page=" + page
    );
    if (
      !Array.isArray(rows) ||
      rows.length > 100 ||
      rows.some((issue) => !issueId(issue?.number) || seen.has(issue.number))
    )
      throw Error("Finding issue lookup is ambiguous");
    for (const issue of rows) {
      const created = Date.parse(issue.created_at);
      if (seen.has(issue.number) || !Number.isFinite(created) || created > previous)
        throw Error("Finding issue lookup is ambiguous");
      previous = created;
      seen.add(issue.number);
      if (created >= earliest && matchesIssue(issue, key, row)) found.push(issue);
    }
    const complete = rows.length < 100 || previous < earliest;
    if (complete && found.length === 1) return found[0];
    if (complete || found.length > 1) break;
  }
  throw Error("Finding create remains uncertain");
}

async function publishFunctionalFinding({ store, api, env, services, proof }) {
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  if (!source || source.workflowSha !== env.GITHUB_WORKFLOW_SHA)
    return hold("HOLD_FUNCTIONAL_SOURCE");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  const registry = registryFor(api);
  const writable = async () => {
    if (
      env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
      env.FACTORY_ENABLED !== "true" ||
      env.FACTORY_AUTOMATION_ENABLED !== "true" ||
      env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true" ||
      pickupWindowStart(store.now()) !== source.window
    )
      c.fail("Functional publication context changed", "HOLD_FUNCTIONAL_SOURCE");
    assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
    if (await productionIncident(api))
      c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
    if ((await weeklyMainMatches(api, source.workflowSha)) !== true)
      c.fail("Functional publication requires protected current main", "HOLD_FUNCTIONAL_SOURCE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
    return snapshot;
  };
  try {
    let candidate = await currentFinding(store, source.workflowSha);
    if (!candidate) return hold("NO_FUNCTIONAL_PUBLICATION");
    const { state } = await registry.read({ allowMissing: true });
    if (state.records[candidate.key]?.phase === "ready")
      candidate = await currentFinding(
        store,
        source.workflowSha,
        (key) => state.records[key]?.phase !== "ready"
      );
    if (!candidate) return hold("NO_FUNCTIONAL_PUBLICATION");
    const { key } = candidate;
    const beforeWrite = async () => {
      const snapshot = await writable();
      if (!(await currentFinding(store, source.workflowSha, (value) => value === key, snapshot)))
        c.fail("Functional evidence no longer current", "HOLD_FUNCTIONAL_SOURCE");
      const latest = await writable();
      if (latest.ref !== snapshot.ref)
        c.fail("Functional evidence changed before publication", "HOLD_FUNCTIONAL_SOURCE");
      return latest.ref;
    };
    const requireLedgerRef = async (ref) => {
      const latest = await store.read();
      if (latest.legacy || latest.state.stopped) c.fail("Factory stopped", "FACTORY_STOPPED");
      if (latest.ref !== ref || pickupWindowStart(store.now()) !== source.window)
        c.fail("Functional evidence changed before publication", "HOLD_FUNCTIONAL_SOURCE");
      assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
    };
    const mut = (fn) => registry.update(fn, { allowMissing: true, beforeRef: beforeWrite });
    await beforeWrite();
    const claim = await mut((state) => {
      if (state.records[key])
        return { state, unchanged: true, row: state.records[key], claimed: false };
      const row = {
        ...candidate.row,
        phase: "intent",
        issue: null,
        requestedAt: new Date(store.now()).toISOString(),
      };
      state.records[key] = row;
      return { state, row, claimed: true };
    });
    let { row } = claim;
    if (!(await exactRow(store, key, row))) return hold("HOLD_FUNCTIONAL_RESULT");
    if (row.phase === "ready") return { ok: true, reason: "FUNCTIONAL_READY", issue: row.issue };
    const readIssue = (number) => api.request("GET", ROOT + "/issues/" + number);
    const replace = (expected, next) =>
      registry.update(
        (state) => {
          if (same(state.records[key], next)) return { state, unchanged: true };
          if (!same(state.records[key], expected))
            throw Error("Functional publication scope changed");
          state.records[key] = next;
          return { state };
        },
        {
          beforeRef: async () => {
            const ref = await beforeWrite();
            if (next.phase === "ready") {
              if (!matchesIssue(await readIssue(next.issue), key, next, true))
                c.fail(
                  "Functional issue changed before the ready receipt",
                  "HOLD_FUNCTIONAL_PUBLICATION"
                );
              await requireLedgerRef(ref);
            }
          },
        }
      );

    if (row.phase === "intent") {
      let issue;
      if (claim.claimed) {
        try {
          await beforeWrite();
        } catch (error) {
          // This owner alone knows the create request did not start.
          await registry.update((state) => {
            if (!same(state.records[key], row)) return { state, unchanged: true };
            delete state.records[key];
            return { state };
          });
          throw error;
        }
        issue = await api.request("POST", ROOT + "/issues", issueFields(key, row));
      } else issue = await issueMatchesAfterLostReply(api, key, row);
      if (!matchesIssue(issue, key, row)) throw Error("Unexpected functional issue response");
      const created = { ...row, phase: "created", issue: issue.number };
      await replace(row, created);
      row = created;
    }
    await beforeWrite();
    const path = ROOT + "/issues/" + row.issue;
    let issue = await readIssue(row.issue);
    if (!matchesIssue(issue, key, row)) throw Error("Functional repair criteria changed");
    if (!matchesIssue(issue, key, row, true)) {
      const ref = await beforeWrite();
      issue = await readIssue(row.issue);
      if (!matchesIssue(issue, key, row)) throw Error("Functional repair criteria changed");
      await requireLedgerRef(ref);
      if (!matchesIssue(issue, key, row, true))
        await api.request("POST", path + "/labels", { labels: [READY] });
      issue = await readIssue(row.issue);
      if (!matchesIssue(issue, key, row, true)) throw Error("Functional ready label unconfirmed");
    }
    await replace(row, { ...row, phase: "ready" });
    return { ok: true, reason: "FUNCTIONAL_READY", issue: row.issue };
  } catch (error) {
    return hold(
      [
        "HOLD_FUNCTIONAL_SOURCE",
        "HOLD_FUNCTIONAL_RESULT",
        "FACTORY_STOPPED",
        "PAID_PATH_FORBIDDEN",
        "HOLD_COST_CONFIGURATION",
        "PRODUCTION_INCIDENT_ACTIVE",
      ].includes(error?.code)
        ? error.code
        : "HOLD_FUNCTIONAL_PUBLICATION"
    );
  }
}

module.exports = {
  marked,
  readFunctionalResult,
  readyCandidate,
  readFunctionalOrigin,
  currentFinding,
  publishFunctionalFinding,
  admissionId,
};
