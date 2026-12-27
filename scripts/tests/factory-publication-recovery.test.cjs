const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("./helpers/qualification-publication.cjs");
const q = require("../factory/qualification-exercise.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const restore = require("../factory/qualification-recovery.cjs");
const policy = require("../factory/resource-policy.cjs");
const next = "c".repeat(40);
const scope = () => ({ issue: 418, criteriaHash: q.criteriaHash, policyId: q.policyId,
  exercise: "format-verified-checkpoint" });

test("the #425 record includes all eleven jobs, the failed CI and a zero-runner cancelled gate", () => {
  const { ticket, route } = fixture();
  const g = Object.values(ticket.runnerBudget.grants);
  assert.equal(c.hash(ticket), "c857bec8483e81d4f70392484ce8e24f56ed35cf131f18989e26aa42d3590e3c");
  assert.equal(c.hash(route), "c646031a77ec6c43552399af79dc3c3c6182ca1f371301899ee1e86b3e08cf06");
  assert.equal(g.length, 11);
  assert.ok(g.every(row => row.status === "settled"));
  assert.equal(g.find(row => row.run.runId === "52020444179").actualRunnerMs, 0);
  assert.equal(policy.availableClaudeUsage(ticket.runnerBudget, "review"), 1345339);
  assert.equal(policy.availableClaudeUsage(ticket.runnerBudget, "code"), 1045339);
  assert.equal(q.canClaim(ticket), false);
});

test("reopen only the original failed publication on a different main and keep the original ticket budget", async () => {
  const { ticket, snapshot, store } = fixture();
  const before = structuredClone(ticket);
  assert.ok(q.selected(scope()));
  assert.equal(q.allowance(scope()), 1045339);
  assert.equal(q.debit(ticket), 154661);
  assert.deepEqual(await restore.readHold(store, snapshot, true, true), ticket);
  assert.equal(await restore.readHold(store, snapshot, true), null);
  const reopened = q.requeue(ticket, next);
  assert.deepEqual(reopened, { ...before, head: next, phase: "code", status: "queued" });
  assert.equal(q.canClaim(reopened), true);
  assert.equal(q.canClaim(ticket), false);
  assert.equal(q.requeue(reopened, "1".repeat(40)), null);
  assert.deepEqual(ticket, before);
  assert.equal(q.role(false, 1045339).testSubmission, true);
  assert.equal(q.firstAllocation(scope()), 784005);
  for (const head of [q.priorHead, q.secondHead, "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56", "7eeaf60bea3c70fddeb3d514a66d071f825a24df"]) {
    assert.equal(q.requeue(ticket, head), null);
  }
  assert.ok(!q.recoveryMatches(snapshot.state, ticket, { ...scope(), exercise: q.submission }));
});

test("tampering with a previous charge, the failed route, a receipt or the single slot refuses recovery", async () => {
  for (const disturb of [
    ({ ticket }) => ticket.consumed.runnerMs--,
    ({ ticket }) => { delete ticket.runnerBudget.grants[q.priorGrant]; },
    ({ ticket }) => { ticket.runnerBudget.grants["pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287"].actualRunnerMs--; },
    ({ ticket }) => { ticket.issue = 373; },
    ({ snapshot }) => { snapshot.state.activeTickets.other = {}; },
    ({ snapshot }) => { snapshot.state.stageIntent = {}; },
    ({ snapshot }) => { snapshot.state.stopped = true; },
    ({ snapshot }) => { snapshot.state.mutations[q.submissionRebaseId].digest = "a".repeat(64); },
    ({ route }) => { route.attempts[1].pullRequest = 424; },
    ({ journal }) => { journal.at(-1).completion.outcome = "failed"; },
    ({ route }) => { route.initialReview.grantId = ""; },
    ({ snapshot, route }) => { snapshot.state.nativeCI.extra = structuredClone(route); },
    ({ snapshot }) => { snapshot.state.nativeMerges = { 425: { ticketId: q.lifecycleId } }; },
  ]) {
    const row = fixture();
    disturb(row);
    assert.equal(await restore.readHold(row.store, row.snapshot, true, true), null);
  }
});

test("a reviewed setup starts only on the failed permit base and only after #425", () => {
  const owner = require("../factory/owner-pr-evidence.cjs");
  const target = { base: "7eeaf60bea3c70fddeb3d514a66d071f825a24df", branch: "codex/v3-417-publication-recovery", pull: 426 };
  assert.equal(owner.bootstrapKeyFor(target), "publication-recheck-417");
  assert.equal(owner.bootstrapKeyFor({ ...target, pull: 427 }), null);
  assert.equal(owner.bootstrapKeyFor(fixture.failedSetup().plan.target), "publication-recovery-417");
  assert.equal(owner.bootstrapKeyFor({ ...target, base: next }), null);
  assert.equal(owner.bootstrapKeyFor({ ...target, pull: 425 }), null);
  const fresh = { base: "822f68210f3e99df5395f8f4886d4ae1f9698ab6", branch: "codex/v3-417-live-base", pull: 427 };
  assert.equal(owner.bootstrapKeyFor(fresh), "live-base-417");
  assert.equal(owner.bootstrapKeyFor({ ...fresh, base: q.thirdHead }), null);
  assert.equal(owner.bootstrapKeyFor({ ...fresh, pull: 426 }), null);
  const order = { base: "2c8ceebf864025c3b499c19006d3b91483a49f0b", branch: "codex/v3-417-ticket-order", pull: 428 };
  assert.equal(owner.bootstrapKeyFor(order), "ticket-order-417");
  assert.equal(owner.bootstrapKeyFor({ ...order, base: owner.LIVE_BASE_START }), null);
  assert.equal(owner.bootstrapKeyFor({ ...order, pull: 427 }), null);
  const grant = { base: next, branch: "codex/v3-418-publication-permit", pull: 429 };
  assert.equal(owner.bootstrapKeyFor({ ...grant, pull: 428 }), null);
  assert.equal(owner.bootstrapKeyFor({ ...grant, pull: 427 }), null);
  assert.equal(owner.bootstrapKeyFor(grant), "publication-permit-418");
  assert.equal(owner.bootstrapKeyFor({ ...grant, pull: 426 }), null);
  for (const key of [owner.PUBLICATION_SETUP_LANE, owner.LIVE_BASE_LANE, owner.ORDER_LANE, owner.PUBLICATION_PERMIT_LANE])
    assert.equal(owner.policyBoundBootstrapKey(key), true);
});

test("the first #426 pair remains read-only and the new pair has its own single-use reservation", async () => {
  const { readBootstrap, reserveBootstrap } = require("../factory/owner-pr-bootstrap-state.cjs");
  const { PUBLICATION_SETUP_LANE } = require("../factory/owner-pr-evidence.cjs");
  const archived = fixture.failedSetup();
  const old = "publication-recovery-417";
  const store = { readJson: async path => {
    if (path === "owner-pr-bootstrap/" + old + "/reservation.json") return archived.plan;
    if (path === "owner-pr-bootstrap/" + old + "/settled.json") return archived.receipt;
    if (path.startsWith("owner-pr-bootstrap/publication-recheck-417/")) {
      throw Object.assign(new Error("Missing file"), { status: 404 });
    }
    throw Error("Unexpected ledger lookup");
  } };
  assert.deepEqual(await readBootstrap(store, {}, old), archived);
  assert.deepEqual(await readBootstrap(store, {}, PUBLICATION_SETUP_LANE), {});
  const { target, jobs } = archived.plan;
  const options = { store, key: old, pull: target.pull, expectedHead: target.head,
    reviewSource: "codex-check", reviewId: target.reviewId, verifyRunId: jobs.verify.runId,
    reviewRunId: jobs.review.runId, authorizeRegistryCost: () => { throw Error("Must not reserve"); } };
  assert.equal((await reserveBootstrap(options)).reason, "HOLD_OWNER_PR_BOOTSTRAP_INPUT");
  archived.receipt.actualRunnerMs += 1;
  await assert.rejects(readBootstrap(store, {}, old), /Invalid owner PR bootstrap ledger record/);
});

test("recovery requires the same open pull and two settled checks for its exact head", async () => {
  const recover = require("../factory/publication-recovery.cjs");
  const check = async change => {
    const { snapshot: { state }, route } = fixture();
    const context = fixture.failedChecks(next);
    change(context, route);
    const api = { request: async (method, path) => {
      assert.equal(method, "GET");
      return context.get(path);
    } };
    return recover.verifyFailedPublication(api, state, next);
  };
  assert.equal(await check(() => {}), true);
  for (const change of [
    x => x.pr.number++, x => x.pr.merged = true, x => x.pr.draft = true,
    x => x.pr.head.repo.id++, x => x.pr.base.ref = "other", x => x.pr.base.sha = q.secondHead,
    x => x.live.object.sha = q.thirdHead, x => x.live.ref = "refs/heads/other", x => x.live.object.type = "tag",
    x => x.pr.user.id++, x => x.pr.head.sha = next, x => x.ref.object.sha = next,
    x => x.open.push(x.pr), x => x.open.length = 0,
    x => x.ci.run_attempt++, x => x.gate.status = "waiting", x => x.gate.triggering_actor.id++,
    x => x.ci.head_sha = next, x => x.ci.conclusion = "success", x => x.ci.event = "workflow_dispatch",
    x => x.cancelled.runner_id++, x => x.cancelled.run_id++, x => x.cancelled.id++,
    x => x.failed.name = "other", x => x.failed.steps[0].name = "other",
    (_x, route) => route.attempts[1].pullRequest++,
  ]) assert.equal(await check(change), false, String(change));
});

test("a stale #425 comparison is usable only on the verified line to live main", async () => {
  const recover = require("../factory/publication-recovery.cjs");
  const check = async edit => {
    const { snapshot: { state } } = fixture();
    const x = fixture.failedChecks(next);
    x.pr.base.sha = q.thirdHead;
    edit(x);
    const api = { request: async (method, path) => {
      assert.equal(method, "GET");
      return x.get(path);
    } };
    return recover.verifyFailedPublication(api, state, next);
  };
  assert.equal(await check(() => {}), true);
  assert.equal(await check(x => { x.pr.base.sha = x.comparison.commits[0].sha; }), true);
  assert.equal(await check(x => {
    x.comparison.commits.push({ sha: next, parents: [{ sha: "1".repeat(40) }] });
    x.comparison.commits[2].sha = "1".repeat(40);
    x.comparison.ahead_by = x.comparison.total_commits = 4;
  }), true);
  assert.equal(await check(x => {
    const changed = "2".repeat(40);
    x.comparison.commits[1].sha = changed;
    x.comparison.commits[2].parents[0].sha = changed;
  }), false, "replacement of the protected live-base squash");
  assert.equal(await check(x => {
    const one = "1".repeat(40), two = "2".repeat(40);
    x.comparison.commits[2].sha = one;
    x.comparison.commits.push({ sha: two, parents: [{ sha: one }] }, { sha: next, parents: [{ sha: two }] });
    x.comparison.ahead_by = x.comparison.total_commits = 5;
  }), false, "extra commits after the two approved setup changes");
  for (const edit of [
    x => x.live.object.sha = q.thirdHead, x => x.pr.base.sha = q.failedHead,
    x => x.pr.base.ref = "release", x => x.pr.head.sha = next, x => x.ref.object.sha = next,
    x => { x.open[0] = structuredClone(x.pr); x.open[0].base.sha = next; },
    x => x.comparison.status = "diverged", x => x.comparison.behind_by++,
    x => x.comparison.base_commit.sha = next, x => x.comparison.merge_base_commit.sha = next,
    x => x.comparison.total_commits++, x => x.comparison.commits.pop(),
    x => x.comparison.commits[0].parents[0].sha = q.secondHead,
    x => x.comparison.commits[1].parents.push({ sha: q.thirdHead }),
    x => x.comparison.commits[1].sha = q.thirdHead,
    x => x.comparison.commits[1].sha = "2".repeat(40),
    x => x.comparison.commits[0].sha = "2".repeat(40),
    x => x.comparison.commits = undefined,
  ]) assert.equal(await check(edit), false, String(edit));
});

const index = require("../factory/native-ci-index.cjs");
const gate = require("../factory/initial-review-check.cjs");
const { ROOT } = require("../factory/github.cjs");
const { Controller } = require("../factory/controller.cjs");
const { MonitorStore } = require("../factory/monitor-state.cjs");
const created = "4".repeat(40);
const grantId = "pickup:" + c.hash("new publication");
function session() {
  const { ticket, snapshot } = fixture();
  const state = snapshot.state;
  const path = "mutations/" + c.hash(q.publicationRebaseId) + ".json";
  state.mutations[q.publicationRebaseId] = {
    digest: c.hash("publication"), lifecycleId: ticket.id, operation: "update", path,
  };
  const identity = { head: next, requestKey: grantId, workflowSha: next,
    workflowPath: ".github/workflows/factory-lifecycle-stage.yml" };
  const planned = policy.reserveStage({ lifecycle: q.requeue(ticket, next), phase: "code", grantId, identity });
  assert.equal(planned.decision.ok, true);
  const run = { ...identity, runId: "555123", runAttempt: 1 };
  const bound = policy.bindRunnerGrant(planned.lifecycle, grantId, run);
  const evidence = { run, evidenceDigest: c.hash("observed"),
    jobs: bound.runnerBudget.profile.jobs.code.map((job, i) => ({
      ...run, key: job.key, jobId: String(1025 + i), status: "completed", conclusion: "success",
      startedAt: "2026-12-27T00:01:00Z", completedAt: "2026-12-27T00:02:12Z",
    })) };
  const settled = policy.settleGrant({ lifecycle: bound, grantId, terminalEvidence: evidence });
  assert.equal(settled.settled, true);
  const lifecycle = settled.lifecycle;
  const code = lifecycle.runnerBudget.grants[grantId];
  for (const id of ["checkpoint", "resumed"]) code.tokenEvents[c.hash(id)] = {
    kind: "final", complete: true, jobId: code.terminalModelJobIds[0], sessionId: c.hash(id), digest: c.hash(id),
    estimatedUsageMicroUsd: 20000, values: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
  code.tokenCoverage = "reported";
  lifecycle.consumed.inputTokens += 2;
  lifecycle.status = "running";
  c.validateLifecycle(lifecycle);
  const dispatch = { actorId: "356310548", repositoryId: "1453935262" };
  const owner = { dispatch, grantId, runId: run.runId, runAttempt: 1, lifecycleId: ticket.id };
  state.activeTickets[ticket.id] = owner;
  const files = [q.testFile, q.sourceFile].map(path => ({ path, mode: "100644", content: "export const test = true;\n" }));
  const bundle = { kind: "code", grantId, base: next, files, evidence: "Restored precision" };
  const result = { bundle, progress: { firstLimitMicroUsd: 784005 },
    exercise: { interruption: q.interruption, testDigest: c.hash(files.slice(0, 1)), filesDigest: c.hash(files) } };
  return { snapshot, lifecycle, owner, evidence, result };
}

function publisher(t, change = () => {}) {
  const source = session();
  const { snapshot, owner, result, evidence } = source;
  const remote = fixture.failedChecks(next);
  const state = snapshot.state;
  let current = source.lifecycle;
  const writes = [], rows = [];
  const paths = { [index.CI_WORKFLOW]: index.PUBLICATION_CI_WORKFLOW_BLOB,
    ".github/workflows/factory-review-status.yml": gate.PUBLICATION_REVIEW_WORKFLOW_BLOB };
  const api = { request: async (method, url, body) => {
    const path = url.slice(ROOT.length);
    if (method === "GET") {
      if (remote.get(path)) return remote.get(path);
      if (path === "/git/ref/heads/main") return { object: { sha: next } };
      if (path === "/git/commits/" + next) return { sha: next, tree: { sha: "1".repeat(40) } };
      if (path.startsWith("/contents/")) {
        const name = path.slice("/contents/".length).split("?")[0];
        return { type: "file", path: name, sha: paths[name] };
      }
      if (path === "/issues/418") return { ...require("./helpers/qualification-exercise.cjs"),
        number: 418, state: "open", created_at: "2026-12-26T14:00:00Z", author_association: "OWNER", labels: [{ name: "factory-ready" }],
        user: { id: 101267861, login: "haideearus", type: "User" } };
      throw Error("Unexpected read " + path);
    }
    writes.push({ method, path, body });
    if (path === "/git/commits") return { sha: created };
    return { sha: "5".repeat(40) };
  } };
  const store = {
    read: async () => ({ ...snapshot, ref: String(rows.length + 1).repeat(40) }),
    load: async () => ({ lifecycle: current }),
    mutateLifecycle: async (admission, fn) => {
      const updated = fn({ state });
      index.assertIndexUpdate(state.nativeCI, updated.nativeCI, updated.lifecycle,
        { priorOwner: owner, previousHead: current.head });
      current = updated.lifecycle;
      state.nativeCI = updated.nativeCI;
      rows.push(admission);
      change(remote, state);
      return { ref: (await store.read()).ref };
    },
  };
  t.mock.method(MonitorStore.prototype, "read", async () => ({ state: { incidents: {} } }));
  const proof = {};
  t.mock.method(require("../factory/stage-transport.cjs"), "readCodeProof",
    (value, target) => value === proof && store === target ? { owner, evidence, result } : null);
  const controller = new Controller(api, { enabled: true, automatic: true, appSlug: "haideearus-software-factory" }, {});
  const publish = (extra = {}) => controller.publishLifecycle({ ...owner.dispatch, store, codeProof: proof,
    lifecycleId: owner.lifecycleId, codeGrantId: grantId, bundle: result.bundle, ...extra });
  return { publish, state, rows, remote, writes, result, current: () => current };
}

test("republish with main as first parent and the failed head as second, reserve both checks for synchronize", async t => {
  const x = publisher(t);
  const prior = c.hash(q.priorPublication(x.state));
  const result = await x.publish();
  assert.ok(result.ok, result.reason);
  assert.equal(result.pullRequest, 425);
  assert.equal(result.head, created);
  assert.deepEqual(x.writes.map(row => row.path), ["/git/blobs", "/git/blobs", "/git/trees",
    "/git/commits", "/git/refs/heads/agent/factory-418"]);
  assert.equal(x.writes[2].body.base_tree, "1".repeat(40));
  assert.deepEqual(x.writes[2].body.tree.map(file => file.path), [q.testFile, q.sourceFile]);
  assert.deepEqual(x.writes[3].body.parents, [next, q.failedHead]);
  assert.equal(x.writes[4].method, "PATCH");
  assert.deepEqual(x.writes[4].body, { sha: created, force: false });
  assert.equal(x.rows.length, 1);
  assert.equal(c.hash(q.priorPublication(x.state)), prior);
  const routes = Object.values(x.state.nativeCI);
  assert.equal(routes.length, 2);
  const fresh = routes.find(row => row.target.head === created);
  assert.equal(fresh.target.pullRequest, 425);
  assert.equal(fresh.publication.base, next);
  assert.equal(fresh.publication.grantId, grantId);
  assert.equal(fresh.initialReview.workflowBlob, gate.PUBLICATION_REVIEW_WORKFLOW_BLOB);
  const budget = x.current().runnerBudget;
  assert.equal(budget.grants[result.grantId].status, "reserved");
  assert.equal(budget.grants[fresh.initialReview.grantId].status, "reserved");
  assert.equal(policy.availableClaudeUsage(budget, "review"), 1305339);
  assert.equal((await x.publish()).ok, false);
  assert.equal(x.writes.length, 5);
});

test("never take a caller-selected PR or publish after a changed original run", async t => {
  const x = publisher(t);
  await assert.rejects(() => x.publish({ pullRequest: 425 }), /Untrusted/);
  x.remote.ci.run_attempt++;
  assert.equal((await x.publish()).ok, false);
  assert.equal(x.writes.length, 0);
});

test("a stale #425 snapshot keeps the failed head as second parent without using the old tree", async t => {
  const x = publisher(t);
  x.remote.pr.base.sha = q.thirdHead;
  assert.equal((await x.publish()).ok, true);
  assert.deepEqual(x.writes.find(row => row.path === "/git/commits").body.parents, [next, q.failedHead]);
  assert.equal(x.writes.at(-1).body.force, false);
});

test("if main changes after reservation leave the PR branch untouched", async t => {
  const x = publisher(t, remote => { remote.live.object.sha = "2".repeat(40); });
  assert.equal((await x.publish()).ok, false);
  assert.equal(x.rows.length, 1);
  assert.equal(x.writes.filter(row => row.method === "PATCH").length, 0);
});

test("if the PR changes after reservation leave the branch untouched", async t => {
  const x = publisher(t, remote => { remote.pr.state = "closed"; });
  assert.equal((await x.publish()).ok, false);
  assert.equal(x.rows.length, 1);
  assert.equal(x.writes.filter(row => row.method === "PATCH").length, 0);
});

test("settlement authenticates both parents for #425 only, standard publication still requires exactly one", async t => {
  const x = publisher(t);
  assert.ok((await x.publish()).ok);
  const lifecycle = x.current();
  const route = Object.values(x.state.nativeCI).find(row => row.target.head === created);
  const pr = { ...x.remote.pr, head: { ...x.remote.pr.head, sha: created } };
  const raw = { state: x.state, lifecycle, route, pr, base: next, parents: [{ sha: next }, { sha: q.failedHead }] };
  const verify = require("../factory/publication-recovery.cjs").matchesParents;
  assert.equal(verify(raw), true);
  for (const change of [
    row => row.parents.reverse(), row => row.parents.pop(), row => row.parents.push({ sha: next }),
    row => row.parents[1].sha = q.thirdHead, row => row.pr.user.id++, row => row.pr.number++,
    row => row.route.publication.grantId = q.thirdGrant,
    row => row.route.target.pullRequest = null,
    row => row.lifecycle.runnerBudget.grants[q.thirdGrant].claudeUsageMicroUsd++,
    row => delete row.state.mutations[q.publicationRebaseId],
  ]) {
    const changed = structuredClone(raw);
    change(changed);
    assert.equal(verify(changed), false, String(change));
  }
  const ordinary = { ...raw, lifecycle: { id: "other" } };
  assert.equal(verify(ordinary), false);
  assert.equal(verify({ ...ordinary, parents: [{ sha: next }] }), true);
});
