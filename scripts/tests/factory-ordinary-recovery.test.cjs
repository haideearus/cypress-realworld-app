const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const c = require("../factory/lifecycle-contract.cjs");
const ci = require("../factory/native-ci-index.cjs");

const incidents = [
  [451, 453, "40358cdd1f152c943e3d3667b9a47ffb9f9860f0", "52359906628", "52359906948"],
  [452, 454, "2df2b3870f47de0ba92e3275065996b55330012d", "52400668048", "52400668094"],
  [470, 472, "2467a8b5b165447035c0efbb5efc8f4c8075fa9e", "52585773606", "52585773428"],
  [473, 477, "c74bfe2e980f172e5bbbb83d5bae873cc4a785cf", "52620848777", "52620848800"],
  [476, 479, "d27a468e7db7e308cae8ac8ff528accd4a31a7f3", "52636830530", "52636830326"],
  [493, 498, "273bc1e86f996270dcfccddfb6848c47f7fe5c3c", "52877397745", "52877397706"],
];

test("the six published heads have exactly one pinned repair each, with no mutable target paths", () => {
  const cases = require("../factory/ordinary-recovery-cases.cjs");
  assert.equal(cases.lookup(510), undefined);
  for (const [issue, pr, head, verify, gate] of incidents) {
    const plan = cases.lookup(issue);
    assert.ok(Object.isFrozen(plan));
    assert.deepEqual([plan.pr, plan.head, plan.verify, plan.gate], [pr, head, verify, gate]);
    assert.match(plan.file, /^src\/(components|machines)\/\w+\.tsx?$/);
    assert.match(plan.test, /^src\/(components\/)?__tests__\/\w+\.test\.tsx?$/);
    assert.equal(plan.after === plan.before, issue === 451 || issue === 452);
    assert.throws(() => cases.repairTest(plan, "arbitrary replacement"));
    assert.throws(() => cases.repairTest({ ...plan }, ""));
  }
});

test("test edits wait for React updates, preserve the assertions and fail closed on drift", () => {
  const { edits } = require("../factory/ordinary-recovery-cases.cjs");
  const input = [
    'import { render, screen } from "@testing-library/react";',
    "    friendsTab.click();", "    mineTab.click();",
    '    history.push("/contacts");', '    history.push("/personal");',
    "    history.goBack();", "    history.goBack();",
    "    history.goForward();", "    history.goForward();",
    '    expect(screen.getByRole("tab")).toHaveAttribute("aria-selected", "true");',
  ].join("\n");
  const result = edits(493, input);
  assert.equal(result.match(/fireEvent.click\(/g).length, 2);
  assert.equal(result.match(/act\(\(\) => history\./g).length, 6);
  assert.equal(result.split("\n").at(-1), input.split("\n").at(-1));
  assert.throws(() => edits(493, input + "\n    history.goBack();"));
  assert.throws(() => edits(493, result));
  assert.throws(() => edits(510, input));
});

const { lookup } = require("../factory/ordinary-recovery-cases.cjs");
const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const base = "a".repeat(40);
const next = "b".repeat(40);
function originalPR(p) {
  return { number: p.pr, state: "open", draft: false, user: bot, changed_files: 2,
    base: { ref: "main", sha: base, repo }, head: { ref: "agent/factory-" + p.issue, sha: p.head, repo } };
}
function failure(p, gate) {
  const wait = gate && p.before !== p.after;
  const passed = !gate && p.before === p.after;
  const step = gate ? "Verify exact-head review with current trusted main" :
    p.issue === 473 ? "Run yarn types && yarn lint && yarn test:unit:ci" :
    "Smoke-test actual discovery image and browser login without AI";
  const run = { id: Number(gate ? p.gate : p.verify), run_attempt: 1, head_sha: p.head,
    head_branch: "agent/factory-" + p.issue, event: "pull_request", actor: bot, triggering_actor: bot,
    repository: repo, head_repository: repo, path: gate ? ".github/workflows/factory-review-status.yml" : ci.CI_WORKFLOW,
    status: wait ? "waiting" : "completed", conclusion: wait ? null : passed ? "success" : "failure" };
  const job = { id: Number(gate ? p.gateJob : p.verifyJob), name: gate ? "Factory review gate" : "verify",
    run_id: run.id, run_attempt: 1, head_sha: run.head_sha, status: run.status, conclusion: run.conclusion,
    runner_id: wait ? null : 1, runner_name: null, runner_group_id: null, runner_group_name: null,
    steps: wait ? [] : [{ name: step, conclusion: run.conclusion }] };
  return { run, roster: { total_count: 1, jobs: [job] } };
}

test("only the original CI step or denied gate qualifies, never an outage, rerun or substitute actor", () => {
  const { classify } = require("../factory/ordinary-recovery-evidence.cjs");
  for (const [issue] of incidents) {
    const p = lookup(issue);
    const assess = (v, g) => classify(p, v, g);
    const v = failure(p, false), g = failure(p, true);
    assert.equal(assess(v, g), issue < 470 ? "gate" : "retire");
    for (const change of [
      (a) => { a.run.run_attempt++; }, (a) => { a.run.id++; },
      (a) => { a.run.head_sha = next; }, (a) => { a.run.triggering_actor = { ...bot, id: 2 }; },
      (a) => { a.run.head_repository = { ...repo, id: 2 }; }, (a) => { a.roster.total_count++; },
      (a) => { a.roster.jobs[0].id++; }, (a) => { a.roster.jobs[0].run_attempt++; },
      (a) => { a.roster.jobs[0].run_id++; }, (a) => { a.roster.jobs[0].head_sha = next; },
    ]) {
      for (const which of [0, 1]) {
        const pair = structuredClone([v, g]);
        change(pair[which]);
        assert.equal(assess(...pair), null);
      }
    }
    const denied = structuredClone([v, g]);
    denied[issue < 470 ? 1 : 0].roster.jobs[0].steps[0].name = "Download package";
    assert.equal(assess(...denied), null);
    if (issue >= 470) {
      const job = g.roster.jobs[0];
      job.runner_id = 7;
      assert.equal(assess(v, g), null);
      job.runner_id = null;
      job.runner_name = "allocated";
      assert.equal(assess(v, g), null);
      job.runner_name = null;
      job.status = g.run.status = "completed";
      job.conclusion = g.run.conclusion = "cancelled";
      assert.equal(assess(v, g), "retired");
      job.runner_id = 0;
      assert.equal(assess(v, g), "retired");
      job.steps = [{ name: "Run", conclusion: "cancelled" }];
      assert.equal(assess(v, g), null);
    }
  }
});

test("recovery will never retarget an owner, fork, stale source or different PR", () => {
  const { samePull } = require("../factory/ordinary-recovery-evidence.cjs");
  const p = lookup(470);
  assert.ok(samePull(originalPR(p), p, base));
  for (const change of [
    pr => { pr.head.sha = next; }, pr => { pr.head.ref = "main"; },
    pr => { pr.head.repo = { ...repo, id: 7 }; }, pr => { pr.base.ref = "other"; },
    pr => { pr.number++; }, pr => { pr.user = { ...bot, type: "User" }; },
    pr => { pr.user = { ...bot, login: "another[bot]" }; }, pr => { pr.draft = true; },
    pr => { pr.state = "closed"; }, pr => { pr.changed_files++; }, pr => { pr.base.sha = next; },
  ]) {
    const pr = originalPR(p); change(pr);
    assert.equal(samePull(pr, p, base), false);
  }
});

const resources = require("../factory/resource-policy.cjs");
const gate = require("../factory/initial-review-check.cjs");
const { initialLifecycle } = require("../factory/ordinary-admission.cjs");
const { normalReviewPublicationMatches } = require("../factory/factory-pr-identity.cjs");

function fixture(number = 470, { retired = true, usage = 500000 } = {}) {
  const plan = lookup(number);
  const denied = number === 451;
  const code = number === 473
    ? "pickup:0d2147a811edc8d4914db97bd2756bd48dc1703318b64b229c6bac2a9157a948"
    : denied
    ? "pickup:f31e93ccc2c3ae283277fe543ddd65b9f11b7b0baf40a579ac183858906b03e7"
    : "pickup:10cbfc17bc050d245f9403c14151bfd024915c7f4c51128d40c604bf6d87ee93";
  let ticket = initialLifecycle(number, plan.criteriaHash, plan.base, resources.selectProfile("ticket").profile);
  const target = { actorId: String(bot.id), event: "pull_request", head: plan.head,
    headBranch: "agent/factory-" + number, pullRequest: null, repositoryId: String(repo.id),
    workflowBlob: denied ? "e272aec9fdb8b3f1f99e1bcbeb831e615be805ef" : "7b699b924b3d1ae2c126f176d9763cd41fb54954",
    workflowSha: plan.base };
  const key = ci.routeKey(target);
  const route = { lifecycleId: ticket.id, target, publication: { base: plan.base, grantId: code },
    initialReview: { grantId: gate.grantIdFor(key), workflowBlob: denied ?
      "fa08da0e213ffae429373d7619a6772365412b8a" : "f061e3b0672fafdee259a85197b6e6baa0d3c26f" },
    attempts: { 1: { pullRequest: plan.pr, runId: plan.verify, triggeringActorId: String(bot.id), workflowId: "414781558" } } };
  assert.equal(c.hash(route), plan.routeHash);
  function stage(phase, grantId, runId, workflowPath, price) {
    const identity = { head: ticket.head, workflowSha: plan.base, workflowPath, requestKey: grantId };
    const result = resources.reserveStage({ lifecycle: ticket, phase, grantId, identity });
    assert.ok(result.decision.ok, result.decision.reason);
    ticket = result.lifecycle;
    if (!runId) return;
    const grant = ticket.runnerBudget.grants[grantId];
    Object.assign(grant, { status: "settled", run: { ...identity, runAttempt: 1, runId },
      terminalDigest: c.hash(runId), actualRunnerMs: 1000, tokenCoverage: price ? "reported" : "not-applicable",
      terminalModelJobIds: price ? [runId] : [] });
    ticket.consumed.runnerMs += grant.actualRunnerMs;
    ticket.reserved.runnerMs -= grant.runnerMs;
    if (phase === "review") ticket.reviewReserve.runnerMs += grant.drawnReviewMs - grant.actualRunnerMs;
    if (price) {
      const values = { inputTokens: 50, outputTokens: 16, cacheReadTokens: 0, cacheWriteTokens: 0 };
      for (const [k,v] of Object.entries(values)) ticket.consumed[k] += v;
      grant.tokenEvents[c.hash(phase)] = { digest: c.hash("charge"), sessionId: c.hash(phase), kind: "final",
        complete: true, jobId: runId, values, estimatedUsageMicroUsd: price };
    }
  }
  stage("code", code, "71", ".github/workflows/factory-stage.yml", usage);
  ticket.head = plan.head;
  stage("ci", ci.runnerGrantId(key, 1), plan.verify, ci.CI_WORKFLOW);
  stage("review-check", route.initialReview.grantId, retired ? plan.gate : null, gate.WORKFLOW);
  if (denied) stage("review", "pickup:old-review", "86", ".github/workflows/factory-stage.yml", 200000);
  ticket.phase = denied ? "merge" : "ci";
  ticket.status = denied ? "queued" : "waiting-ci";
  c.validateLifecycle(ticket);
  const state = { version: 3, activeTickets: {}, stopped: false, nativeCI: { [key]: route },
    lifecycleIndex: { [ticket.id]: { digest: c.hash(ticket) } }, sources: { [ticket.sourceKey]: ticket.id },
    mutations: { ["ordinary-admit:" + c.hash(ticket.sourceKey)]: { lifecycleId: ticket.id } } };
  assert.ok(normalReviewPublicationMatches(ticket, route, state));
  return { plan, ticket, route, key, state };
}

test("#477 keeps its corrected CI and review gate eligible only with the original correction receipt", async () => {
  const recovery = require("../factory/ordinary-recovery.cjs");
  const { sameHeadRoute } = require("../factory/verdict-retry.cjs");
  const { ticket, state, plan, key } = fixture(473);
  const workflow = { request: async (_, path) => path.includes("factory-ci.yml")
    ? { path: ci.CI_WORKFLOW, type: "file", sha: ci.CORRECTION_CI_BLOB }
    : { path: gate.WORKFLOW, type: "file", sha: gate.CORRECTION_REVIEW_BLOB } };
  const { lifecycle, record } = await recovery.reservePair(workflow, state, ticket, plan, base, next);
  const corrected = ci.routeKey(record.target);
  record.attempts[1] = { runId: "53236822313", workflowId: "414781558",
    triggeringActorId: String(bot.id), pullRequest: plan.pr };
  state.nativeCI[corrected] = record;
  state.stopped = true;
  const receipt = recovery.mutationId(plan);
  state.mutations[receipt] = { lifecycleId: lifecycle.id, operation: "update" };
  const held = { ...lifecycle, phase: "review", status: "held-evidence",
    reason: "NORMAL_REVIEW_RESULT_UNAVAILABLE" };
  assert.ok(normalReviewPublicationMatches(held, record, state));
  assert.equal(sameHeadRoute(state, held), record);
  for (const change of [
    (s, r) => { delete r.correction; },
    (s, r) => { r.correction.issue = 470; },
    (s, r) => { r.correction.planDigest = c.hash("other"); },
    (s, r) => { r.target.workflowBlob = ci.PUBLICATION_CI_WORKFLOW_BLOB; },
    (s, r) => { r.initialReview.workflowBlob = gate.PUBLICATION_REVIEW_WORKFLOW_BLOB; },
    (s, r) => { r.reviewRetry = { priorKey: key }; },
    (s, r) => { r.target.pullRequest++; },
    (s, r) => { r.attempts[1].pullRequest++; },
    s => { delete s.nativeCI[key]; },
    s => { delete s.mutations[receipt]; },
    s => { s.nativeCI[key].attempts[1].runId = "111"; },
  ]) {
    const altered = structuredClone(state);
    change(altered, altered.nativeCI[corrected]);
    assert.equal(sameHeadRoute(altered, held), null);
  }
  assert.equal(sameHeadRoute(state, { ...held, head: plan.head }), null);
  assert.equal(sameHeadRoute(state, { ...held, criteriaHash: c.hash("changed") }), null);
});

test("a successor reserves CI and its gate once on the same ledger, never a new model budget", async () => {
  for (const number of [451, 470]) {
    const { ticket, plan, route, key, state } = fixture(number);
    const original = structuredClone(ticket);
    const recovery = require("../factory/ordinary-recovery.cjs");
    assert.equal(recovery.candidate(state, ticket), plan);
    const workflow = { request: async (_, path) => path.includes("factory-ci.yml")
      ? { path: ci.CI_WORKFLOW, type: "file", sha: ci.CORRECTION_CI_BLOB }
      : { path: gate.WORKFLOW, type: "file", sha: gate.CORRECTION_REVIEW_BLOB } };
    const successor = await recovery.reservePair(workflow, state, ticket, plan, base, next);
    const { lifecycle, record } = successor;
    assert.deepEqual(ticket, original);
    assert.deepEqual(lifecycle.consumed, original.consumed);
    assert.equal(lifecycle.id, original.id);
    assert.equal(lifecycle.status, "waiting-ci");
    assert.equal(lifecycle.head, next);
    assert.deepEqual(record.attempts, {});
    assert.equal(record.correction.priorKey, key);
    assert.equal(record.target.pullRequest, plan.pr);
    const grants = lifecycle.runnerBudget.grants;
    for (const [id, grant] of Object.entries(original.runnerBudget.grants)) assert.deepEqual(grants[id], grant);
    assert.deepEqual(Object.keys(grants).filter(id => !original.runnerBudget.grants[id])
      .map(id => grants[id].phase).sort(), ["ci", "review-check"]);
    assert.equal(resources.availableClaudeUsage(lifecycle.runnerBudget, "review"),
      resources.availableClaudeUsage(original.runnerBudget, "review"));
    assert.deepEqual(record.publication, route.publication);
    const index = { ...state.nativeCI, [ci.routeKey(record.target)]: record };
    ci.validateIndex(index, state.lifecycleIndex);
    const permit = { previousHead: plan.head, correction: record.correction };
    ci.assertIndexUpdate(state.nativeCI, index, lifecycle, permit);
    assert.throws(() => ci.assertIndexUpdate(state.nativeCI, index, lifecycle, {}));
    assert.equal(normalReviewPublicationMatches(lifecycle, record, state), false);
    state.nativeCI = index;
    state.mutations[recovery.mutationId(plan)] = { lifecycleId: ticket.id, operation: "update" };
    assert.ok(normalReviewPublicationMatches(lifecycle, record, state));
    assert.equal(recovery.candidate(state, ticket), null);
    assert.equal(recovery.candidate(state, lifecycle), null);
    assert.equal(await recovery.reservePair(workflow, state, ticket, plan, base, next), null);
    const forged = structuredClone(index);
    forged[ci.routeKey(record.target)].target.pullRequest++;
    assert.throws(() => ci.validateIndex(forged, state.lifecycleIndex));
    assert.equal(normalReviewPublicationMatches(lifecycle, forged[ci.routeKey(record.target)], state), false);
  }
});

test("no work is taken under stop, another claim, changed evidence or spent Claude allowance", () => {
  const { candidate } = require("../factory/ordinary-recovery.cjs");
  const { ticket, state, key } = fixture();
  for (const change of [
    s => { s.stopped = true; }, s => { s.stageIntent = {}; }, s => { s.meteredCompletion = {}; },
    s => { s.activeTickets.other = {}; }, s => { s.nativeCI[key].attempts[1].runId = "73"; },
    s => { s.nativeCI[key].target.actorId = "73"; }, s => { s.nativeCI[key].attempts[2] = s.nativeCI[key].attempts[1]; },
    s => { s.sources = {}; }, s => { s.mutations = {}; },
    (_, t) => { t.head = next; }, (_, t) => { t.criteriaHash = c.hash("changed"); },
    (_, t) => { t.phase = "code"; }, (_, t) => { t.issue = 9999; },
  ]) {
    const clone = structuredClone({ ticket, state });
    change(clone.state, clone.ticket);
    assert.equal(candidate(clone.state, clone.ticket), null);
  }
  const spent = fixture(470, { usage: ticket.runnerBudget.claudeUsageCapMicroUsd });
  assert.equal(candidate(spent.state, spent.ticket), null);
});

const { ROOT } = require("../factory/github.cjs");
function gitHost(plan) {
  const branch = "/git/refs/heads/agent/factory-" + plan.issue;
  const tree = "c".repeat(40), commitTree = "d".repeat(40);
  const old = [{ path: "unrelated", sha: "f".repeat(40), mode: "100644", type: "blob" },
    { path: plan.file, mode: "100644", sha: plan.original, type: "blob" }];
  const modified = [{ path: plan.file, type: "blob", mode: "100644", sha: plan.blob },
    { path: plan.test, type: "blob", mode: "100644", sha: plan.after }];
  const files = [{ filename: plan.file, status: "modified", sha: plan.blob },
    { filename: plan.test, status: "added", sha: plan.before }];
  const main = { name: "main", protected: true, commit: { sha: base } };
  const host = { head: plan.head, pr: originalPR(plan), base, old, main, files, writes: [],
    changed: [old[0], ...modified], parents: [{ sha: base }, { sha: plan.head }] };
  host.request = async (method, url, body) => {
    assert.ok(url.startsWith(ROOT + "/"));
    const path = url.slice(ROOT.length);
    if (method === "GET") {
      if (path === "/branches/main") return host.main;
      if (path === "/pulls/" + plan.pr) return host.pr;
      if (path === "/pulls/" + plan.pr + "/files?per_page=3") return host.files;
      if (path === branch.replace("/refs/", "/ref/")) return { ref: "refs/heads/agent/factory-" + plan.issue,
        object: { sha: host.head, type: "commit" } };
      if (path === "/git/commits/" + base) return { sha: base, tree: { sha: tree } };
      if (path === "/git/commits/" + next) return { sha: next, tree: { sha: commitTree }, parents: host.parents };
      if (path === "/git/trees/" + tree + "?recursive=1")
        return { sha: tree, truncated: Boolean(host.truncated), tree: host.old };
      if (path === "/git/trees/" + commitTree + "?recursive=1")
        return { sha: commitTree, truncated: false, tree: host.changed };
    }
    host.writes.push({ method, path, body });
    if (method === "POST" && path === "/git/trees") {
      assert.deepEqual(body, { base_tree: tree, tree: modified });
      return { sha: commitTree };
    }
    if (method === "POST" && path === "/git/commits") {
      assert.equal(body.tree, commitTree);
      assert.deepEqual(body.parents, [base, plan.head]);
      return { sha: next };
    }
    if (method === "PATCH" && path === branch) {
      assert.deepEqual(body, { sha: next, force: false });
      host.head = next;
      if (host.lost) throw Error("lost acknowledgement");
      return { object: { sha: next } };
    }
    throw Error(method + " " + path);
  };
  return host;
}

test("prepare a two-parent, two-file correction on tested main without updating a branch", async () => {
  const { samePull, source, prepare, provenHead } = require("../factory/ordinary-recovery-evidence.cjs");
  const p = lookup(451), api = gitHost(p);
  // GitHub can still report the PR's original base SHA after main advances.
  api.pr.base.sha = p.base;
  assert.ok(samePull(api.pr, p, base));
  const origin = await source(api, p, base);
  assert.ok(origin);
  assert.equal(await prepare(api, p, base, origin), next);
  assert.deepEqual(api.writes.map(w => w.path), ["/git/trees", "/git/commits"]);
  assert.ok(await provenHead(api, p, base, next, origin));
  api.changed.push({ path: "other", type: "blob", sha: p.blob, mode: "100644" });
  assert.equal(await provenHead(api, p, base, next, origin), false);
  api.changed.pop();
  api.parents.reverse();
  assert.equal(await provenHead(api, p, base, next, origin), false);
});

test("incomplete or changed files, a moved ref or a touched source prevent publication", async () => {
  const { source } = require("../factory/ordinary-recovery-evidence.cjs");
  const p = lookup(470);
  for (const change of [
    api => { api.head = next; }, api => { api.main.commit.sha = next; },
    api => { api.main.protected = false; }, api => { api.files[0].sha = next; },
    api => { api.files[1].filename = "../escape"; }, api => { api.files.push(api.files[0]); },
    api => { api.old[1].sha = next; }, api => { api.old[1].mode = "120000"; },
    api => { api.old.push({ ...api.old[1], path: p.test }); }, api => { api.truncated = true; },
  ]) {
    const api = gitHost(p);
    change(api);
    assert.equal(await source(api, p, base), null);
    assert.deepEqual(api.writes, []);
  }
});

const recovery = require("../factory/ordinary-recovery.cjs");
const ordinary = require("../factory/ordinary-admission.cjs");
const activeEnv = {
  FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true", FACTORY_ORDINARY_PICKUP_ENABLED: "true",
  FACTORY_MAX_CONCURRENT_TICKETS: "1", FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_SUPERVISION_MODE: "reserved",
  FACTORY_NATIVE_CI_SETTLEMENT: "supervised", FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_METERED_COMPLETION: "reserved", GITHUB_WORKFLOW_SHA: base,
};
const signup = {
  number: 470, user: { id: 101267861, login: "haideearus", type: "User" },
  state: "open", labels: [{ name: "factory-ready" }], created_at: "2026-12-27T00:00:00Z",
  title: "Reject whitespace-only names and usernames at sign-up",
  body: "## Reproduction\n\nIn a disposable sign-up form, supply valid synthetic values and replace the first name, last name or username with four spaces. Each of those three cases dispatched SIGNUP. A truly empty first name was rejected, and a valid first name containing an internal space still worked. I reproduced this twice on the real SignUpForm with a mock auth actor, including on 7e671cd4.\n\n## Acceptance\n\n- In src/components/SignUpForm.tsx, treat an all-whitespace first name, last name or username as missing. Show that field's existing required message and do not send SIGNUP.\n- Keep valid internal spaces and punctuation. A valid submission should dispatch exactly once with the entered values. Leave password handling unchanged.\n- Add a focused Vitest regression in src/components/__tests__/SignUpForm.test.tsx for those three invalid cases and a valid control. Use synthetic data, MemoryRouter and a mocked auth actor. Do not send network requests.\n- Limit changes to these two files. No changes to the backend or stored accounts.\n\nReconfirmed in a disposable checkout of `79b84564`. Three invalid cases failed and the two controls passed.",
};

function attachGateRun(run, plan) {
  const remote = { id: repo.id, url: "https://api.github.com" + ROOT };
  const branch = "agent/factory-" + plan.issue;
  const association = { number: plan.pr, url: remote.url + "/pulls/" + plan.pr,
    base: { ref: "main", sha: plan.base, repo: remote }, head: { ref: branch, sha: plan.head, repo: remote } };
  Object.assign(run, { pull_requests: [association], check_suite_id: 109, workflow_id: 108,
    display_title: "Factory review PR #" + plan.pr + " " + plan.head + " opened" });
  return association;
}

function queueFixture(t) {
  t.mock.method(require("../factory/monitor-state.cjs").MonitorStore.prototype, "read",
    async () => ({ state: { incidents: {} } }));
  const { ticket, state, plan, key } = fixture(470, { retired: false });
  const api = gitHost(plan);
  const view = { ref: "d".repeat(40), state };
  const tickets = { [ticket.id]: ticket };
  const store = { read: async () => view, load: async id => ({ lifecycle: tickets[id] }) };
  const rows = [structuredClone(signup)];
  const initial = failure(plan, true);
  attachGateRun(initial.run, plan);
  const reader = { request: async (method, url) => {
    if (url === ROOT + "/actions/workflows/factory-review-status.yml")
      return { id: 108, path: gate.WORKFLOW, state: "active" };
    if (url.startsWith(ROOT + "/actions/workflows/factory-review-status.yml/runs?"))
      return { total_count: 1, workflow_runs: [initial.run] };
    if (url.startsWith(ROOT + "/contents/" + gate.WORKFLOW + "?ref="))
      return { path: gate.WORKFLOW, type: "file", sha: state.nativeCI[key].initialReview.workflowBlob };
    if (url === ROOT + "/actions/runs/" + plan.gate + "/attempts/1") return initial.run;
    if (url.startsWith(ROOT + "/issues?")) return rows;
    if (url === ROOT + "/issues/470") return rows[0];
    const match = url.match(/\/actions\/runs\/(\d+)(.*)/);
    if (match) {
      const job = match[1] === plan.gate ? initial : failure(plan, false);
      return match[2] ? job.roster : job.run;
    }
    return api.request(method, url);
  } };
  const terminal = t.mock.method(require("../factory/ci-admission.cjs"), "settledNegativePullCI", async () => true);
  const select = (changes = {}) => ordinary.ordinaryTurn({
    reader, store, view, env: { ...activeEnv, ...changes }, now: Date.now, head: base,
  });
  return { select, state, store, ticket, rows, reader, api, tickets, terminal, key, view };
}

test("ordinary selection offers failed CI before new work, but never before an active ticket", async t => {
  const q = queueFixture(t);
  const selected = await q.select();
  assert.equal(selected.recovery?.id, q.ticket.id);
  assert.deepEqual(q.api.writes, []);
  for (const changes of [
    { FACTORY_MAX_CONCURRENT_TICKETS: "2" }, { FACTORY_DEPLOYMENT_HOLD: "false" },
    { FACTORY_AUTOMATION_ENABLED: "false" }, { FACTORY_ENABLED: "false" },
    { FACTORY_ORDINARY_PILOT_ISSUE: "470" }, { FACTORY_SUPERVISION_MODE: "" },
  ]) assert.equal((await q.select(changes)).recovery, undefined);
  q.rows[0].body += "changed";
  assert.equal((await q.select()).recovery, undefined);
  q.rows[0].body = signup.body;
  q.api.head = next;
  assert.equal((await q.select()).recovery, undefined);
  q.api.head = q.ticket.head;
  const other = { ...signup, number: 620 };
  q.rows.push(other);
  const id = "lc-" + c.hash("issue:620");
  const second = { ...q.ticket, id, issue: 620, sourceKey: "issue:620", phase: "review", status: "queued" };
  q.state.sources[second.sourceKey] = id;
  q.state.lifecycleIndex[id] = { digest: c.hash(second) };
  q.state.mutations["ordinary-admit:" + c.hash(second.sourceKey)] = { lifecycleId: id };
  q.tickets[id] = second;
  const turn = await q.select();
  assert.equal(turn.current.id, id);
  assert.equal(turn.recovery, undefined);
  for (const [resetAt, reason] of [[null, "QUOTA_RESET_UNKNOWN"],
    [new Date(Date.now() + 60000).toISOString(), "PROVIDER_QUOTA_EXHAUSTED"]]) {
    q.state.providerBlocks = { active: { resetAt } };
    const paused = await q.select();
    assert.equal(paused.hold, reason);
    assert.equal(paused.recovery, undefined);
  }
  q.state.providerBlocks = { expired: { resetAt: new Date(Date.now() - 60000).toISOString() } };
  assert.equal((await q.select()).current.id, id);
  q.terminal.mock.mockImplementation(async () => false);
  assert.equal((await q.select()).hold, "WORKER_BUSY");
});

test("scheduled, unfunded, obsolete and fabricated callers cannot reserve a correction or move a ref", async t => {
  const q = queueFixture(t);
  assert.equal((await recovery.recover({
    proof: {}, store: q.store, api: q.reader, env: activeEnv, snapshot: q.view, ticket: q.ticket,
  })).ok, false);
  assert.equal(recovery.takeReservation({}, q.store), undefined);
  assert.deepEqual(q.api.writes, []);
});

// Use a real V3 store with a memory Git server. Only provider observations
// and the scheduled worker's authority are stubbed.
async function integration(t, number = 451) {
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedRoleCapability", role => ({ roles: [role] }));
  const { store } = await require("./helpers/lifecycle-fixture.cjs").setup();
  const { state, ticket, plan, key } = fixture(number, { retired: number === 451 });
  const first = await store.read();
  const path = "lifecycles/" + ticket.id + ".json";
  state.lifecycleIndex[ticket.id].path = path;
  const [id] = Object.keys(state.mutations);
  const admissionPath = "mutations/" + c.hash(id) + ".json";
  const proof = Object.freeze({});
  const pickup = require("../factory/stage-pickup.cjs");
  const source = { funded: true, repositoryId: String(repo.id), ordinaryScope: "all", workflowSha: base,
    window: require("../factory/wake-contract.cjs").pickupWindowStart(store.now()) };
  t.mock.method(pickup, "readPickupSource", arg => arg === proof && source);
  t.mock.method(pickup, "assertPickupCost", () => {});
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain", async () => ({ ok: true }));
  t.mock.method(require("../factory/feature-priority.cjs"), "productionIncident", async () => false);
  t.mock.method(require("../factory/monitor-state.cjs").MonitorStore.prototype, "read",
    async () => ({ state: { incidents: {} } }));
  t.mock.method(require("../factory/ci-admission.cjs"), "settledNegativePullCI", async () => number === 470);
  const host = gitHost(plan);
  host.issue = number === 470 ? structuredClone(signup) : { ...signup, number,
    title: "Keep the recipient search on the current page when pressing Enter",
    body: "## Problem\n\nThe New Transaction recipient search already filters as you type. Submitting the search form still allows the browser's default navigation. This can reload the page and lose the in-progress search.\n\nOn 7e671cd4, two isolated runs of the real UserListSearchForm left a cancelable submit event unhandled for three cases, an empty query, a name and a synthetic email. Typing, clearing and refocusing all passed. This differs from the earlier focus problem.\n\n## Acceptance\n\n- In the recipient picker, pressing Enter in the search box must stay on the current page, preserve the current query and focus, and avoid sending a second search. This applies to empty and nonempty input.\n- Typing and clearing must still call userListSearch once per change with the original query. Preserve the existing selector and visual layout.\n- Add a small Vitest component regression that renders the real field and verifies cancellation of form submission, retention of the value and no duplicate callback. Use synthetic data with no network. Limit changes to src/components/UserListSearchForm.tsx and its component test.",
  };
  host.verify = failure(plan, false);
  host.gate = failure(plan, true);
  const association = attachGateRun(host.gate.run, plan);
  const remote = association.base.repo;
  Object.assign(host.gate.roster.jobs[0], { check_run_url: remote.url + "/check-runs/" + plan.gateJob });
  host.check = { id: Number(plan.gateJob), app: { id: 15368 }, name: "Factory review gate",
    check_suite: { id: 109 }, head_sha: plan.head, status: "completed",
    conclusion: number === 451 ? "failure" : "cancelled",
    details_url: "https://github.com/" + repo.full_name + "/actions/runs/" + plan.gate + "/job/" + plan.gateJob,
    pull_requests: [association] };
  const api = { request: async (method, url, body) => {
    const path = url.slice(ROOT.length);
    if (method === "GET") {
      if (path.startsWith("/issues?")) return [host.issue];
      if (path === "/issues/" + number) return host.issue;
      if (path === "/commits/" + plan.head + "/check-runs?check_name=Factory%20review%20gate&filter=latest&per_page=100")
        return { total_count: 1, check_runs: [host.latest ?? host.check] };
      if (path === "/check-runs/" + plan.gateJob) return host.check;
      if (path === "/actions/workflows/factory-review-status.yml")
        return { id: 108, path: gate.WORKFLOW, state: "active" };
      if (path === "/actions/workflows/factory-review-status.yml/runs?event=pull_request&head_sha=" + plan.head + "&per_page=100")
        return { total_count: 1, workflow_runs: [host.gate.run] };
      if (path === "/actions/runs/" + plan.gate + "/attempts/1") return host.gate.run;
      if ([plan.head, plan.base].some(ref => path === "/contents/" + gate.WORKFLOW + "?ref=" + ref))
        return { path: gate.WORKFLOW, type: "file", sha: state.nativeCI[key].initialReview.workflowBlob };
      if (path.startsWith("/contents/" + ci.CI_WORKFLOW + "?"))
        return { path: ci.CI_WORKFLOW, type: "file", sha: ci.CORRECTION_CI_BLOB };
      if (path.startsWith("/contents/" + gate.WORKFLOW + "?"))
        return { path: gate.WORKFLOW, type: "file", sha: gate.CORRECTION_REVIEW_BLOB };
      const run = path.match(/^\/actions\/runs\/(\d+)(.*)/);
      if (run) {
        const observed = run[1] === plan.gate ? host.gate : host.verify;
        return run[2] ? observed.roster : observed.run;
      }
    }
    if (method === "POST" && path === "/actions/runs/" + plan.gate + "/cancel") {
      host.writes.push({ method, path });
      return {};
    }
    if (method === "PATCH") {
      const current = await store.read();
      const saved = (await store.load(ticket.id, current)).lifecycle;
      assert.equal(saved.head, next);
      assert.equal(recovery.pending(current.state, saved, base), plan);
      host.sends = (host.sends ?? 0) + 1;
      if (host.beforeSend) throw Error("not sent");
    }
    const response = await host.request(method, url, body);
    if (method === "POST" && path === "/git/commits") host.onCommit?.();
    return response;
  } };
  const files = {};
  if (number === 451) {
    // Exercise the real settled denial, including its original claim and the latest check.
    Object.assign(host.gate.roster.jobs[0], {
      started_at: "2026-12-29T18:27:43Z", completed_at: "2026-12-29T18:27:44Z",
    });
    const route = state.nativeCI[key];
    const { grantId, workflowBlob } = route.initialReview;
    const exact = await gate.exactInitialRun(api, route, key);
    const job = await require("../factory/review-check-refresh.cjs").reviewJob(
      api, exact.scope, exact.identity, "failure"
    );
    ticket.runnerBudget.grants[grantId].terminalDigest =
      c.hash({ evidenceDigest: job.evidence.evidenceDigest, jobs: job.evidence.jobs });
    state.lifecycleIndex[ticket.id].digest = c.hash(ticket);
    files[gate.claimPathFor(grantId)] = c.json({ version: 1, grantId, lifecycleId: ticket.id,
      policyId: ticket.policyId, workflowBlob, jobId: job.jobId, pull: plan.pr, ...exact.identity });
  }
  const record = c.json({ mutationId: id, operation: "admit", lifecycle: ticket });
  Object.assign(state.mutations[id], { path: admissionPath, digest: c.hash(record), operation: "admit" });
  await store.save({ ...first.state, ...state }, { ...files, [path]: c.json(ticket), [admissionPath]: record }, first.ref);
  const snapshot = await store.read();
  const turn = async (worker = store) => ordinary.ordinaryTurn({
    reader: api, store: worker, view: await worker.read(), env: activeEnv, now: worker.now, head: base,
  });
  const invoke = async (worker = store) => {
    const view = await worker.read();
    const live = (await worker.load(ticket.id, view)).lifecycle;
    return recovery.recover({ proof, store: worker, api, env: activeEnv, snapshot: view, ticket: live });
  };
  return { invoke, turn, store, snapshot, source, ticket, key, host, plan, api };
}

async function onlyAttempt(store, before, plan, step) {
  const after = await store.read();
  const id = recovery.nextAttempt(before.state, plan, step);
  const marker = after.state.mutations[id];
  const lifecycleId = before.state.sources["issue:" + plan.issue];
  const { lifecycle } = await store.load(lifecycleId, before);
  assert.notEqual(after.ref, before.ref);
  assert.equal(marker.lifecycleId, lifecycleId);
  assert.equal(marker.operation, "update");
  assert.deepEqual(after.state, {
    ...before.state, mutations: { ...before.state.mutations, [id]: marker },
  });
  const receipt = await store.readJson(marker.path, after.ref, marker.digest);
  assert.deepEqual(receipt, {
    mutationId: id, operation: "update", lifecycle, amendmentRequired: false,
    intentDigest: c.hash({ plan, step, main: base, expectedRef: before.ref, head: lifecycle.head }),
  });
  return after;
}

test("a lost pre-send response resumes the saved commit with the same two grants", async t => {
  const { invoke, store, host, plan, key, ticket, snapshot } = await integration(t);
  host.beforeSend = true;
  assert.equal((await invoke()).ok, false);
  const pending = await store.read();
  assert.notEqual(pending.ref, snapshot.ref);
  assert.deepEqual(pending.state.nativeCI[key], snapshot.state.nativeCI[key]);
  assert.equal(Object.keys(pending.state.nativeCI).length, 2);
  assert.equal((await store.load(ticket.id, pending)).lifecycle.head, next);
  host.beforeSend = false;
  assert.equal((await invoke()).ok, true);
  assert.equal(host.head, next);
  await onlyAttempt(store, pending, plan, "send");
  assert.equal((await invoke()).ok, false);
  assert.deepEqual(host.writes.map(w => w.method), ["POST", "POST", "PATCH"]);
  assert.equal(host.writes[2].path, "/git/refs/heads/agent/factory-" + plan.issue);
  assert.deepEqual(pending.state.activeTickets, {});
});

test("a delivered update with a lost ACK never pushes or pays twice", async t => {
  const { invoke, turn, store, host } = await integration(t);
  host.lost = true;
  await invoke();
  assert.equal(host.head, next);
  const committed = await store.read();
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, committed.ref);
  assert.equal(host.writes.filter(w => w.method === "PATCH").length, 1);
});

test("a stale worker cannot move the PR or mutate accounting", async t => {
  const { invoke, source, store, snapshot, host } = await integration(t);
  source.window -= 600000;
  assert.equal((await invoke()).ok, false);
  source.window += 600000;
  host.issue.labels = [];
  assert.equal((await invoke()).ok, false);
  host.issue.labels = signup.labels;
  host.gate.run.run_attempt++;
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, snapshot.ref);
  assert.deepEqual(host.writes, []);
  assert.equal((await store.reserveOrdinaryCorrection({})).ok, false);
});

test("CI failure only cancels its own obsolete unstarted gate, then waits for settlement", async t => {
  const { invoke, store, snapshot, host, plan } = await integration(t, 470);
  host.gate.roster.jobs[0].runner_id = 123;
  assert.equal((await invoke()).ok, false);
  assert.deepEqual(host.writes, []);
  host.gate.roster.jobs[0].runner_id = null;
  assert.equal((await invoke()).reason, "ORDINARY_GATE_RETIREMENT_REQUESTED");
  assert.deepEqual(host.writes, [{ method: "POST", path: "/actions/runs/" + plan.gate + "/cancel" }]);
  const cancelled = await onlyAttempt(store, snapshot, plan, "cancel");
  host.gate.run.status = host.gate.roster.jobs[0].status = "completed";
  host.gate.run.conclusion = host.gate.roster.jobs[0].conclusion = "cancelled";
  const settle = t.mock.method(gate, "settle", async () => ({ ok: false }));
  assert.equal((await invoke()).ok, false);
  assert.equal(settle.mock.calls.length, 1);
  assert.equal((await store.read()).ref, cancelled.ref);
  assert.equal(host.writes.length, 1);
});

test("maintenance applies only to its own branch, pull and tested main, under the cost policy", () => {
  const owner = require("../factory/owner-pr-evidence.cjs");
  const input = {
    branch: "codex/510-recover-ordinary-ci-review", pull: 511,
    base: "270f3d5bb5c973543fb80d30e2014ab14f6feb62", head: "7".repeat(40),
  };
  const key = owner.bootstrapKeyFor(input);
  assert.equal(key, "ordinary-recovery-510");
  assert.ok(owner.policyBoundBootstrapKey(key));
  const { mainMeasurement } = require("../factory/owner-main-ci.cjs");
  const setup = { base: input.base, pull: input.pull, workflowBlob: ci.CORRECTION_CI_BLOB };
  assert.deepEqual(mainMeasurement(setup), { measurementBase: input.base });
  for (const change of [{ pull: 512 }, { base: "e".repeat(40) }, { workflowBlob: ci.RECEIPT_CI_BLOB }])
    assert.deepEqual(mainMeasurement({ ...setup, ...change }), {});
  for (const change of [{ branch: input.branch + "-copy" }, { pull: 512 },
    { base: "e".repeat(40) }, { head: "" }])
    assert.equal(owner.bootstrapKeyFor({ ...input, ...change }), null);
});

test("a confirmed runnerless cancellation is charged once before the same PR resumes", async t => {
  const { invoke, store, snapshot, host, plan, ticket, key } = await integration(t, 470);
  assert.equal((await invoke()).reason, "ORDINARY_GATE_RETIREMENT_REQUESTED");
  const cancelled = await onlyAttempt(store, snapshot, plan, "cancel");
  Object.assign(host.gate.run, { status: "completed", conclusion: "cancelled" });
  Object.assign(host.gate.roster.jobs[0], { status: "completed", conclusion: "cancelled", runner_id: 0,
    started_at: "2026-12-29T18:27:43Z", completed_at: "2027-01-01T04:20:00Z" });
  const evidence = require("../factory/ordinary-recovery-evidence.cjs");
  const prep = t.mock.method(evidence, "prepare", async () => next);
  host.check.app.id = 1;
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, cancelled.ref);
  assert.equal(prep.mock.calls.length, 0);
  host.check.app.id = 15368;
  assert.equal((await invoke()).reason, "ORDINARY_CORRECTION_PUBLISHED");
  const after = await store.read();
  const saved = (await store.load(ticket.id, after)).lifecycle;
  assert.equal(saved.head, next);
  assert.deepEqual(saved.consumed, ticket.consumed);
  const old = saved.runnerBudget.grants[snapshot.state.nativeCI[key].initialReview.grantId];
  assert.equal(old.status, "settled");
  assert.equal(old.actualRunnerMs, 0);
  assert.equal(old.run.runId, plan.gate);
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, after.ref);
  assert.equal(prep.mock.calls.length, 1);
  assert.deepEqual(host.writes.map(w => w.method), ["POST", "PATCH"]);
});

test("a funded run without this controller's regular roles cannot amend a PR or cancel a waiting gate", async t => {
  const { invoke, store, snapshot, host } = await integration(t, 470);
  const roles = require("../factory/runtime-authority.cjs").installedRoleCapability;
  for (const absent of ["code", "review"]) {
    roles.mock.mockImplementation(role => role === absent ? null : { roles: [role] });
    assert.equal((await invoke()).ok, false);
    assert.deepEqual(host.writes, []);
    assert.equal((await store.read()).ref, snapshot.ref);
  }
});

async function correctedReview(t) {
  const { invoke, store, ticket, plan, host, api, turn } = await integration(t);
  assert.equal((await invoke()).ok, true);
  const view = await store.read();
  const saved = (await store.load(ticket.id, view)).lifecycle;
  const previous = ticket.normalReviewGrantId;
  const route = Object.values(view.state.nativeCI).find(row => row.correction);
  const key = ci.routeKey(route.target), grantId = ci.runnerGrantId(key, 1);
  const run = { ...saved.runnerBudget.grants[grantId].identity, runAttempt: 1, runId: "8930" };
  const bound = resources.bindRunnerGrant(saved, grantId, run);
  route.attempts[1] = { runId: run.runId, workflowId: "414781558", triggeringActorId: String(bot.id),
    pullRequest: plan.pr };
  ci.validateIndex(view.state.nativeCI, view.state.lifecycleIndex);
  const settled = resources.settleGrant({ lifecycle: bound, grantId, terminalEvidence: {
    run, evidenceDigest: c.hash(run), ciWorkflowBlob: ci.CORRECTION_CI_BLOB,
    jobs: [{ ...run, key: "verify", jobId: "9010", status: "completed", conclusion: "success",
      startedAt: "2027-01-01T04:30:00Z", completedAt: "2027-01-01T04:35:00Z" }],
  } });
  assert.equal(settled.settled, true);
  const queued = { ...settled.lifecycle, phase: "review", status: "queued" };
  const review = require("../factory/normal-review-context.cjs");
  const fresh = { pullRequest: plan.pr, ciRunAttempt: 1, ciRunId: run.runId,
    ciTerminalDigest: queued.runnerBudget.grants[grantId].terminalDigest };
  const id = "pickup:independent-review-successor";
  const nextReview = resources.reserveStage({ lifecycle: queued, grantId: id, phase: "review",
    identity: { workflowPath: ".github/workflows/factory-stage.yml", workflowSha: base, head: next, requestKey: id } });
  assert.equal(nextReview.decision.ok, true);
  return { store, ticket, plan, host, api, turn, view, fresh, queued, nextReview, review, id, previous };
}

test("old CI and a previously passed model review cannot approve a corrected commit", async t => {
  const { ticket, plan, host, view, fresh, queued, nextReview, review, id, previous } = await correctedReview(t);
  assert.ok(review.settledNormalReviewCI(view.state, queued, fresh));
  for (const change of [{ ciRunId: plan.verify }, { ciRunAttempt: 2 }, { pullRequest: plan.pr + 1 },
    { ciTerminalDigest: c.hash("other") }])
    assert.equal(review.settledNormalReviewCI(view.state, queued, { ...fresh, ...change }), false);
  host.pr.head.sha = next;
  const stale = await require("../factory/normal-review-gate.cjs").verifyNormalPRReview({
    context: { number: plan.pr, head: next, base }, api: host,
    store: { read: async () => view, load: async () => ({ lifecycle: { ...queued, phase: "merge" } }) },
  });
  assert.equal(stale.ok, false);
  const remaining = resources.availableClaudeUsage(ticket.runnerBudget, "review");
  assert.equal(nextReview.lifecycle.normalReviewGrantId, id);
  assert.equal(nextReview.grant.claudeUsageMicroUsd, remaining);
  assert.deepEqual(nextReview.lifecycle.runnerBudget.grants[previous], ticket.runnerBudget.grants[previous]);
  assert.equal(resources.availableClaudeUsage(nextReview.lifecycle.runnerBudget, "review"), 0);
  resources.assertBudgetTransition(queued, nextReview.lifecycle);
});

for (const outcome of ["rework", "passed"]) {
  test("a fresh " + outcome + " review keeps the receipt and never queues a second coding session", async t => {
    const { ticket, api, turn, store, view, nextReview, fresh } = await correctedReview(t);
    const grantId = nextReview.lifecycle.normalReviewGrantId;
    const run = { ...nextReview.grant.identity, runId: "8110", runAttempt: 1 };
    const dispatch = { workflowId: "8120", actorId: String(bot.id), repositoryId: String(repo.id),
      workflowBlob: "e".repeat(40), nonce: c.hash("original protected dispatch"),
      requestedAt: "2027-01-01T04:35:59.000Z" };
    const owner = { lifecycleId: ticket.id, grantId, runId: run.runId, runAttempt: 1, dispatch };
    const running = resources.bindRunnerGrant({ ...nextReview.lifecycle, status: "running" }, grantId, run);
    const index = view.state.lifecycleIndex[ticket.id];
    index.digest = c.hash(running);
    view.state.activeTickets[ticket.id] = owner;
    const ref = await store.save(view.state, { [index.path]: c.json(running) }, view.ref);
    const { requestKey, ...identity } = run;
    const usage = { inputTokens: 25, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const receipt = {
      lifecycleId: ticket.id, grantId, identity: { ...identity, jobId: "811" },
      kind: "final", eventId: c.hash("event"), sourceDigest: c.hash("source"), sessionId: c.hash("session"),
      policyDigest: c.hash("policy"), observedAt: "2027-01-01T04:36:03.000Z", values: usage, delta: usage,
      accounting: "delta", model: "all", duplicate: false, reportedComplete: true, complete: false,
      estimatedUsageMicroUsd: 200000,
    };
    const result = { ...fresh, outcome, base, receipts: [receipt] };
    const evidence = { run, evidenceDigest: c.hash(run), jobs: ["stage", "observe"].map((key, i) => ({
      ...run, key, jobId: String(811 + i), status: "completed", conclusion: "success",
      startedAt: "2027-01-01T04:36:00Z", completedAt: "2027-01-01T04:36:30Z",
    })) };
    t.mock.method(require("../factory/stage-transport.cjs"), "readNormalReviewProof", () => ({
      api, ref, owner, result, evidence, witness: { outcomeDigest: c.hash(result) },
    }));
    t.mock.method(require("../factory/normal-review-context.cjs"), "normalReviewEvidence", async () => ({
      ok: true, base, pullRequest: fresh.pullRequest, runId: fresh.ciRunId, runAttempt: 1,
      terminalDigest: fresh.ciTerminalDigest,
    }));
    const settled = await store.settleNormalReview({});
    assert.equal(settled.ok, true, settled.reason);
    const after = await store.read();
    const marker = after.state.mutations["stage-release:" + c.hash(grantId)];
    const saved = await store.readJson(marker.path, after.ref, marker.digest);
    assert.deepEqual(after.state.activeTickets, {});
    assert.equal(saved.normalReview.outcome, outcome);
    assert.deepEqual(saved.lifecycle, settled.lifecycle);
    assert.equal(saved.lifecycle.consumed.inputTokens, ticket.consumed.inputTokens + 25);
    assert.equal(resources.hasReportedModelUsage(saved.lifecycle.runnerBudget.grants[grantId]), true);
    assert.equal(requestKey, grantId);
    if (outcome === "passed") {
      assert.equal(saved.lifecycle.status, "queued");
      assert.equal(saved.lifecycle.phase, "merge");
    } else {
      assert.equal(saved.lifecycle.status, "held-evidence");
      assert.equal(saved.lifecycle.reason, "ORDINARY_CORRECTION_REWORK_REQUIRED");
      const selection = await turn();
      assert.equal(selection.current, null);
      assert.equal(selection.recovery, undefined);
      assert.equal(await require("../factory/hosted-reserved-supervision.cjs").eligibleOrdinary({
        reader: api, store, view: after, env: activeEnv, now: store.now, head: base,
        signal: new AbortController().signal,
      }), false);
    }
  });
}

test("the supervisor records a completed recovery action without claiming a model dispatch", async t => {
  const { recordSelection } = require("../factory/supervision-health.cjs");
  const { pickupWindowStart } = require("../factory/wake-contract.cjs");
  const sample = (result, ticket) => {
    const input = { source: "timer", runId: "402", window: pickupWindowStart(Date.now()),
      observedAt: new Date().toISOString(), result };
    assert.deepEqual(recordSelection(input).decision,
      { kind: "selected", lifecycleId: ticket.id, reason: result.reason });
    for (const change of [{ ok: false }, { dispatched: true }, { recoveryId: "not-an-id" },
      { reason: "HOLD_ORDINARY_RECOVERY" }]) {
      const row = recordSelection({ ...input, result: { ...result, ...change } });
      assert.equal(row.decision.lifecycleId, null);
      assert.equal(row.decision.kind, "held");
    }
  };
  for (const issue of [470, 451]) {
    const run = await integration(t, issue);
    const result = await run.invoke();
    assert.equal(result.dispatched, false);
    assert.equal(result.owner, undefined);
    sample(result, run.ticket);
    t.mock.restoreAll();
  }
});

test("an interrupted correction cannot publish after the original run has been retried", async t => {
  const { invoke, store, host, plan } = await integration(t);
  host.beforeSend = true;
  assert.equal((await invoke()).ok, false);
  const pending = await store.read();
  assert.equal(Object.keys(pending.state.nativeCI).length, 2);
  host.beforeSend = false;
  host.gate.run.run_attempt++;
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, pending.ref);
  assert.equal(host.head, plan.head);
  assert.equal(host.writes.some(w => w.method === "PATCH"), false);
});

test("cancelled gates still marked waiting need the exact native cancellation receipt", async t => {
  const { invoke, host, store, snapshot, ticket, key } = await integration(t, 470);
  const end = "2027-01-01T04:20:00Z";
  const evidence = require("../factory/ordinary-recovery-evidence.cjs");
  const prep = t.mock.method(evidence, "prepare", async () => next);
  Object.assign(host.gate.run, { status: "completed", conclusion: "cancelled" });
  Object.assign(host.gate.roster.jobs[0], { status: "waiting", conclusion: "cancelled", runner_id: 0,
    started_at: "2026-12-29T18:27:43Z", completed_at: end });
  Object.assign(host.check, { status: "waiting", completed_at: end });
  const clean = structuredClone(host.check);
  for (const change of [{ id: 1 }, { completed_at: "2027-01-01T04:19:00Z" }, { app: { id: 7 } },
    { check_suite: { id: 22 } }, { status: "in_progress" }, { head_sha: next },
    { conclusion: "success" }, { pull_requests: [] }, { details_url: "" }]) {
    host.check = { ...clean, ...change };
    assert.equal((await invoke()).ok, false);
    assert.equal((await store.read()).ref, snapshot.ref);
  }
  assert.equal(prep.mock.calls.length, 0);
  host.check = clean;
  assert.equal((await invoke()).reason, "ORDINARY_CORRECTION_PUBLISHED");
  const view = await store.read();
  const after = (await store.load(ticket.id, view)).lifecycle;
  const old = after.runnerBudget.grants[snapshot.state.nativeCI[key].initialReview.grantId];
  assert.equal(old.status, "settled");
  assert.equal(old.actualRunnerMs, 0);
  assert.deepEqual(host.writes.map(w => w.method), ["PATCH"]);
});

test("an unbound correction is in the first CI scan even behind 73 historical routes", async t => {
  const { invoke, store, plan } = await integration(t);
  assert.equal((await invoke()).ok, true);
  const { state } = await store.read();
  const [key, record] = Object.entries(state.nativeCI).find(([, v]) => v.correction);
  const history = Array.from({ length: 73 }, (_, i) => ["historical-" + i, { attempts: {}, lifecycleId: "old-" + i }]);
  const { nativeCIBatch } = require("../factory/ci-admission.cjs");
  const routes = [...history, [key, record]];
  const first = nativeCIBatch(routes, state, 0);
  assert.equal(first[0][0], key);
  assert.equal(first.length, 6);
  assert.equal(new Set(first.map(([k]) => k)).size, first.length);
  for (const change of [{ stopped: true }, { mutations: {} }, {
    mutations: { [recovery.mutationId(plan)]: { operation: "update", lifecycleId: "other" } },
  }]) assert.deepEqual(nativeCIBatch(routes, { ...state, ...change }, 0), history.slice(0, 6));
});

function supersede(host) {
  const prior = host.check;
  host.latest = {
    ...prior, id: prior.id + 9, check_suite: { id: 110 },
    status: "waiting", conclusion: null, completed_at: null,
    details_url: "https://github.com/" + repo.full_name + "/actions/runs/60000000000/job/" + (prior.id + 9),
  };
}

test("a new gate during commit preparation prevents saving the replacement pair", async t => {
  const { host, plan, snapshot, store, turn, invoke } = await integration(t);
  assert.equal((await turn()).recovery.issue, plan.issue);
  host.onCommit = () => supersede(host);
  const result = await invoke();
  assert.ok(host.latest);
  assert.equal(result.reason, "HOLD_ORDINARY_RECOVERY");
  await onlyAttempt(store, snapshot, plan, "prepare");
  assert.equal(host.head, plan.head);
  assert.deepEqual(host.writes.map(w => w.method), ["POST", "POST"]);
});

test("a superseding gate stops a resumed send and preserves both saved grants", async t => {
  const { host, plan, store, turn, invoke } = await integration(t);
  host.beforeSend = true;
  assert.equal((await invoke()).ok, false);
  const reserved = await store.read();
  assert.equal(Object.keys(reserved.state.nativeCI).length, 2);
  host.beforeSend = false;
  assert.equal((await turn()).recovery.issue, plan.issue);
  supersede(host);
  assert.equal((await invoke()).reason, "HOLD_ORDINARY_RECOVERY");
  assert.deepEqual(await turn(), { hold: "HOLD_ORDINARY_RECOVERY" });
  assert.equal(host.head, plan.head);
  assert.equal((await store.read()).ref, reserved.ref);
  assert.deepEqual(host.writes.map(w => w.method), ["POST", "POST"]);
});

test("a rerun of either original job stops repeated offers of an interrupted correction", async t => {
  const { host, plan, store, turn, invoke } = await integration(t);
  host.beforeSend = true;
  assert.equal((await invoke()).ok, false);
  const reserved = await store.read();
  assert.equal(Object.keys(reserved.state.nativeCI).length, 2);
  host.beforeSend = false;
  assert.equal((await turn()).recovery.issue, plan.issue);
  for (const original of [host.verify, host.gate]) {
    original.run.run_attempt++;
    for (let i = 0; i < 3; i++)
      assert.deepEqual(await turn(), { hold: "HOLD_ORDINARY_RECOVERY" });
    original.run.run_attempt--;
  }
  assert.equal((await store.read()).ref, reserved.ref);
  assert.equal(host.head, plan.head);
  assert.deepEqual(host.writes.map(w => w.method), ["POST", "POST"]);
});

function nextWindow(store, source) {
  source.window += require("../factory/wake-contract.cjs").PICKUP_WINDOW_MS;
  return new store.constructor(store.api, { writeEnabled: true, now: () => source.window + 1000 });
}

for (const stage of ["cancel", "prepare", "send"]) {
  test("a persistent " + stage + " failure stops funding workers after one retry across restarts", async t => {
    const { turn, invoke, store, source, plan, ticket, host, key, snapshot } =
      await integration(t, stage === "cancel" ? 470 : 451);
    const git = require("../factory/ordinary-recovery-evidence.cjs");
    if (stage === "prepare") t.mock.method(git, "prepare", async () => null);
    if (stage === "send") host.beforeSend = true;
    const offers = [];
    let last;
    for (let i = 0; i < 8; i++) {
      const worker = nextWindow(store, source);
      const selected = await turn(worker);
      if (selected.recovery) offers.push(selected.recovery.issue);
      // A stale caller must respect the same cap even if selection was bypassed.
      await invoke(worker);
      if (i === 1) last = await worker.read();
    }
    const writes = stage === "send" ? host.sends :
      stage === "prepare" ? git.prepare.mock.calls.length : host.writes.length;
    assert.equal(writes, 2);
    assert.deepEqual(offers, [plan.issue, plan.issue]);
    const end = await store.read();
    assert.equal(end.ref, last.ref);
    assert.equal(host.head, plan.head);
    assert.deepEqual(end.state.nativeCI[key], snapshot.state.nativeCI[key]);
    assert.deepEqual(end.state.activeTickets, {});
    const saved = (await store.load(ticket.id, end)).lifecycle;
    if (stage === "send") {
      assert.equal(saved.head, next);
      assert.equal(Object.keys(end.state.nativeCI).length, 2);
      assert.deepEqual(saved.runnerBudget, (await store.load(ticket.id, last)).lifecycle.runnerBudget);
      host.head = next; // A delayed delivery must still be observed.
      assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
    } else assert.deepEqual(saved, ticket);
    if (stage === "cancel") {
      Object.assign(host.gate.run, { status: "completed", conclusion: "cancelled" });
      Object.assign(host.gate.roster.jobs[0], { status: "completed", conclusion: "cancelled", runner_id: 0,
        started_at: "2026-12-29T18:27:43Z", completed_at: "2027-01-01T04:20:00Z" });
      t.mock.method(git, "prepare", async () => next);
      const fresh = nextWindow(store, source);
      assert.equal((await turn(fresh)).recovery.issue, plan.issue);
      assert.equal((await invoke(fresh)).reason, "ORDINARY_CORRECTION_PUBLISHED");
      assert.deepEqual(host.writes.map(row => row.method), ["POST", "POST", "PATCH"]);
    }
  });
}

test("a resumed branch send expires during the ledger read after checking the failed gate", async t => {
  const { host, invoke, store, source, plan } = await integration(t);
  host.beforeSend = true;
  await invoke();
  assert.equal(host.sends, 1);
  host.beforeSend = false;
  const worker = nextWindow(store, source);
  const git = require("../factory/ordinary-recovery-evidence.cjs");
  const check = git.publicationEvidence, read = worker.read.bind(worker);
  let arm = false, expired = false;
  t.mock.method(git, "publicationEvidence", async (...args) => {
    arm = await check(...args);
    return arm;
  });
  t.mock.method(worker, "read", async () => {
    const result = await read();
    if (arm) {
      worker.now = () => source.window + 600000;
      expired = true;
    }
    return result;
  });
  assert.equal((await invoke(worker)).ok, false);
  assert.equal(expired, true);
  assert.equal(host.sends, 1);
  assert.equal(host.head, plan.head);
});

test("cancellation loses its window during the last provider check", async t => {
  const { host, invoke, store, source } = await integration(t, 470);
  const git = require("../factory/ordinary-recovery-evidence.cjs");
  const check = git.evidence;
  let reads = 0;
  t.mock.method(git, "evidence", async (...args) => {
    const res = await check(...args);
    if (++reads === 2) store.now = () => source.window + 600000;
    return res;
  });
  assert.equal((await invoke()).ok, false);
  assert.ok(reads >= 2);
  assert.deepEqual(host.writes, []);
});

test("a lost cost authorization between the tree and commit stops the next write", async t => {
  const { host, invoke, store, snapshot } = await integration(t);
  const fail = require("../factory/stage-pickup.cjs").assertPickupCost;
  fail.mock.mockImplementation(() => {
    if (host.writes.length) c.fail("expired", "HOLD_COST_CONFIGURATION");
  });
  await assert.rejects(invoke(), { code: "HOLD_COST_CONFIGURATION" });
  assert.deepEqual(host.writes.map(w => w.path), ["/git/trees"]);
  assert.deepEqual((await store.read()).state.nativeCI, snapshot.state.nativeCI);
});

for (const attempts of [1, 2]) {
  test("a stale unsent reservation yields when main advances after send " + attempts, async t => {
    const { host, api, invoke, store, ticket } = await integration(t);
    host.beforeSend = true;
    for (let i = 0; i < attempts; i++) await invoke();
    const view = await store.read();
    const moved = "6".repeat(40);
    host.main.commit.sha = host.pr.base.sha = moved;
    const read = api.request;
    t.mock.method(api, "request", async (method, url, ...args) =>
      url.startsWith(ROOT + "/issues?") ? [host.issue, { ...signup, number: 620 }] : read(method, url, ...args));
    const input = { reader: api, store, view, head: moved, env: activeEnv, now: store.now,
      signal: new AbortController().signal };
    const turn = await ordinary.ordinaryTurn(input);
    assert.equal(turn.hold, undefined);
    assert.ok(turn.yielded.has(ticket.id));
    const { eligibleOrdinary } = require("../factory/hosted-reserved-supervision.cjs");
    assert.equal(await eligibleOrdinary(input), true);
    host.head = next;
    assert.equal(await eligibleOrdinary(input), false);
    assert.equal(host.sends, attempts);
    assert.equal((await store.read()).ref, view.ref);
  });
}

for (const stage of ["failed CI", "failed gate", "unsent correction"]) {
  test("a drill label or retained receipt cannot repeatedly fund recovery after " + stage, async t => {
    const { host, api, store, turn, invoke, source, ticket } = await integration(t, stage === "failed CI" ? 470 : 451);
    const pending = stage === "unsent correction";
    if (pending) {
      host.beforeSend = true;
      await invoke();
    }
    const before = await store.read();
    const writes = structuredClone(host.writes);
    const { eligibleOrdinary } = require("../factory/hosted-reserved-supervision.cjs");
    const input = { reader: api, store, view: before, head: base, env: activeEnv, now: store.now,
      signal: new AbortController().signal };
    assert.equal(await eligibleOrdinary(input), true);
    assert.equal((await turn()).recovery.issue, ticket.issue);
    const labels = host.issue.labels;
    const incidents = {};
    require("../factory/monitor-state.cjs").MonitorStore.prototype.read.mock.mockImplementation(
      async () => ({ state: { incidents } }));
    host.issue.labels = [...labels, { name: "factory-drill" }];
    for (let i = 0; i < 3; i++) {
      if (i === 1) {
        host.issue.labels = labels;
        incidents.old = { issue: ticket.issue };
      }
      const worker = nextWindow(store, source);
      const selection = await turn(worker);
      assert.equal(selection.recovery, undefined);
      assert.equal(selection.hold, undefined);
      assert.equal(await eligibleOrdinary({ ...input, store: worker, now: worker.now }), false);
      assert.equal((await invoke(worker)).ok, false);
      assert.equal((await worker.read()).ref, before.ref);
      assert.deepEqual(host.writes, writes);
    }
    const read = api.request;
    t.mock.method(api, "request", async (method, url, ...args) =>
      url.startsWith(ROOT + "/issues?") ? [host.issue, { ...signup, number: 620 }] : read(method, url, ...args));
    assert.equal(await eligibleOrdinary(input), true);
    if (pending) {
      host.head = next;
      assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
    }
  });
}

test("the queue checks the exact gate association before funding cancellation", async t => {
  const { turn, invoke, host, api, store, snapshot, source, plan } = await integration(t, 470);
  const original = host.gate.run;
  const { eligibleOrdinary } = require("../factory/hosted-reserved-supervision.cjs");
  const input = { reader: api, store, view: snapshot, head: base, env: activeEnv, now: store.now,
    signal: new AbortController().signal };
  assert.equal(await eligibleOrdinary(input), true);
  for (const change of [{ pull_requests: [] }, { display_title: "wrong gate" },
    { pull_requests: [{ ...original.pull_requests[0], number: plan.pr + 1 }] }]) {
    host.gate.run = { ...original, ...change };
    const worker = nextWindow(store, source);
    assert.equal((await turn(worker)).recovery, undefined);
    assert.equal(await eligibleOrdinary(input), false);
    assert.equal((await invoke(worker)).ok, false);
    assert.equal((await worker.read()).ref, snapshot.ref);
  }
  assert.deepEqual(host.writes, []);
  host.gate.run = original;
  assert.equal(await eligibleOrdinary(input), true);
});

test("a missing PR link after reserving cancellation cannot cancel a different job", async t => {
  const { host, store, snapshot, plan, invoke } = await integration(t, 470);
  const reserve = store.reserveOrdinaryCorrection.bind(store);
  t.mock.method(store, "reserveOrdinaryCorrection", async permit => {
    const saved = await reserve(permit);
    host.gate.run.pull_requests = [];
    return saved;
  });
  assert.equal((await invoke()).ok, false);
  await onlyAttempt(store, snapshot, plan, "cancel");
  assert.deepEqual(host.writes, []);
});

test("a saved commit with inconsistent parents is never offered to a funded worker", async t => {
  const { host, store, invoke, turn } = await integration(t);
  host.beforeSend = true;
  await invoke();
  const snapshot = await store.read();
  const parents = host.parents;
  host.parents = [parents[0]];
  assert.equal((await turn()).recovery, undefined);
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, snapshot.ref);
  host.parents = parents;
  assert.equal((await turn()).recovery.issue, 451);
});

test("losing a ledger acknowledgement cannot authorize an unrecorded or duplicate send", async t => {
  const { host, store, invoke, plan, snapshot, turn } = await integration(t);
  const request = store.api.request.bind(store.api);
  let lost = 0;
  t.mock.method(store.api, "request", async (method, path, ...args) => {
    const value = await request(method, path, ...args);
    if (method === "PATCH" && path.endsWith("/git/refs/heads/factory/state") && !lost++)
      throw Error("ledger acknowledgement lost");
    return value;
  });
  assert.equal((await invoke()).ok, false);
  assert.deepEqual(host.writes, []);
  await onlyAttempt(store, snapshot, plan, "prepare");
  assert.equal((await turn()).recovery.issue, plan.issue);
  assert.equal((await invoke()).ok, true);
  assert.equal(host.sends, 1);
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
});

test("a control turned off after the last reservation check stops the ledger CAS", async t => {
  const { host, invoke, store, snapshot, plan } = await integration(t);
  const save = store.save.bind(store);
  let interrupted = false;
  t.mock.method(store, "save", (state, files, parent, options) => {
    if (!state.mutations[recovery.mutationId(plan)]) return save(state, files, parent, options);
    return save(state, files, parent, { ...options, beforeRef: async () => {
      await options.beforeRef();
      interrupted = true;
      activeEnv.FACTORY_ORDINARY_PICKUP_ENABLED = "false";
    } });
  });
  try {
    assert.equal((await invoke()).ok, false);
    assert.equal(interrupted, true);
    await onlyAttempt(store, snapshot, plan, "prepare");
    assert.equal(host.head, plan.head);
    assert.equal(host.sends, undefined);
  } finally {
    activeEnv.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
  }
});

for (const reserved of [false, true]) {
  test("a closed original PR with a deleted branch yields without losing " +
      (reserved ? "the saved pair" : "the failure evidence"), async t => {
    const { host, api, store, ticket, invoke } = await integration(t);
    if (reserved) {
      host.beforeSend = true;
      assert.equal((await invoke()).ok, false);
    }
    const before = await store.read();
    const writes = structuredClone(host.writes);
    host.pr.state = "closed";
    host.pr.merged = false;
    const read = api.request;
    let refs = 0;
    t.mock.method(api, "request", async (method, url, ...args) => {
      if (url.startsWith(ROOT + "/issues?")) return [host.issue, { ...signup, number: 620 }];
      if (url.endsWith("/git/ref/heads/agent/factory-451")) {
        refs++;
        throw Object.assign(Error("withdrawn"), { status: 404 });
      }
      return read(method, url, ...args);
    });
    const input = { reader: api, store, view: before, head: base, env: activeEnv, now: store.now,
      signal: new AbortController().signal };
    const selection = await ordinary.ordinaryTurn(input);
    assert.ok(selection.yielded.has(ticket.id));
    assert.equal(selection.recovery, undefined);
    assert.equal(await require("../factory/hosted-reserved-supervision.cjs").eligibleOrdinary(input), true);
    assert.equal((await invoke()).ok, false);
    assert.equal(refs, 0);
    assert.deepEqual(host.writes, writes);
    assert.equal((await store.read()).ref, before.ref);
  });
}

test("a draft with an interrupted send yields only with a verified original PR and branch", async t => {
  const { host, api, store, turn, invoke, source, ticket, plan } = await integration(t);
  host.beforeSend = true;
  await invoke();
  const view = await store.read();
  const read = api.request;
  let additional = false, missing = false;
  t.mock.method(api, "request", async (method, url, ...args) => {
    if (missing && url.endsWith("/git/ref/heads/agent/factory-451"))
      throw Object.assign(Error("absent"), { status: 404 });
    if (additional && url.startsWith(ROOT + "/issues?")) return [host.issue, { ...signup, number: 620 }];
    return read(method, url, ...args);
  });
  const input = { reader: api, store, view, head: base, env: activeEnv, now: store.now,
    signal: new AbortController().signal };
  const { eligibleOrdinary } = require("../factory/hosted-reserved-supervision.cjs");
  host.pr.draft = true;
  assert.equal(await eligibleOrdinary(input), false);
  additional = true;
  for (let i = 0; i < 3; i++) {
    const worker = nextWindow(store, source);
    const selection = await turn(worker);
    assert.equal(selection.hold, undefined);
    assert.ok(selection.yielded.has(ticket.id));
    assert.equal(selection.recovery, undefined);
    assert.equal(await eligibleOrdinary({ ...input, store: worker, now: worker.now }), true);
    assert.equal((await invoke(worker)).ok, false);
    assert.equal((await worker.read()).ref, view.ref);
    assert.equal(host.sends, 1);
  }
  missing = true;
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
  missing = false;
  host.head = next;
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
  host.head = plan.head;
  host.pr.head.sha = next;
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
  host.pr.head.sha = plan.head;
  host.pr.draft = false;
  assert.equal((await turn()).recovery.issue, ticket.issue);
  assert.equal((await store.read()).ref, view.ref);
});

test("an unsent reservation with superseded evidence cannot block a different eligible issue", async t => {
  const { host, api, store, turn, invoke, ticket } = await integration(t);
  host.beforeSend = true;
  await invoke();
  const saved = await store.read();
  supersede(host);
  const read = api.request;
  t.mock.method(api, "request", async (method, url, ...args) =>
    url.startsWith(ROOT + "/issues?") ? [host.issue, { ...signup, number: 620 }] : read(method, url, ...args));
  const result = await turn();
  assert.ok(result.yielded.has(ticket.id));
  assert.equal(result.recovery, undefined);
  const input = { reader: api, store, view: saved, head: base, env: activeEnv, now: store.now,
    signal: new AbortController().signal };
  assert.equal(await require("../factory/hosted-reserved-supervision.cjs").eligibleOrdinary(input), true);
  assert.equal((await store.read()).ref, saved.ref);
});

test("changed criteria yield an unsent update without authorizing edits or ignoring a late delivery", async t => {
  const { host, api, store, ticket, invoke, turn } = await integration(t);
  host.beforeSend = true;
  await invoke();
  const saved = await store.read();
  host.issue.body += " Revised acceptance criteria.";
  const read = api.request;
  t.mock.method(api, "request", async (method, url, ...args) =>
    url.startsWith(ROOT + "/issues?") ? [host.issue, { ...signup, number: 620 }] : read(method, url, ...args));
  const result = await turn();
  assert.ok(result.yielded.has(ticket.id));
  assert.equal(result.recovery, undefined);
  assert.equal((await invoke()).ok, false);
  assert.equal(host.sends, 1);
  host.head = next;
  assert.deepEqual(await turn(), { hold: "WORKER_BUSY" });
  assert.equal((await store.read()).ref, saved.ref);
});

test("a missing original branch cannot fund an update or abort selection of unrelated work", async t => {
  const { host, api, store, snapshot, turn, invoke, ticket } = await integration(t);
  const read = api.request;
  t.mock.method(api, "request", async (method, url, ...args) => {
    if (url.endsWith("/git/ref/heads/agent/factory-451")) throw Object.assign(Error("absent"), { status: 404 });
    return read(method, url, ...args);
  });
  const result = await turn();
  assert.ok(result.yielded.has(ticket.id));
  assert.equal(result.recovery, undefined);
  assert.equal((await invoke()).ok, false);
  assert.equal((await store.read()).ref, snapshot.ref);
  assert.deepEqual(host.writes, []);
});
