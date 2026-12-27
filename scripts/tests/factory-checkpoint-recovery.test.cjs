const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const q = require("../factory/qualification-exercise.cjs");
const budget = require("../factory/resource-policy.cjs");
const held = require("./helpers/qualification-hold.cjs");
const nextHead = "b".repeat(40);
const previous = "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5";

test("the settled #418 attempt stays charged to the original cap", () => {
  const before = held();
  c.validateLifecycle(before);
  assert.equal(c.hash(before), "63864238124b22ecfad337f09a68be8057fa56b98f26a11ad27d2f6ce302a4c3");
  assert.equal(budget.availableClaudeUsage(before.runnerBudget, "code"), 1178220);
  assert.equal(q.canClaim(before), false);
  const updated = q.requeue(before, nextHead);
  assert.ok(updated);
  c.validateLifecycle(updated);
  assert.deepEqual(updated, { ...before, head: nextHead, status: "queued", reason: null });
  assert.equal(q.canClaim(updated), true);
  assert.equal(q.requeue(updated, nextHead), null);
  const grantId = "pickup:" + "4".repeat(64);
  const next = budget.reserveStage({
    lifecycle: updated, phase: "code", grantId,
    identity: { ...before.runnerBudget.grants[previous].identity,
      head: nextHead, workflowSha: nextHead, requestKey: grantId },
  });
  assert.equal(next.grant.claudeUsageMicroUsd, 1178220);
  assert.equal(budget.availableClaudeUsage(next.lifecycle.runnerBudget, "review"), 300000);
  assert.deepEqual(next.lifecycle.runnerBudget.grants[previous], before.runnerBudget.grants[previous]);
  assert.equal(q.canClaim(next.lifecycle), false);
  assert.equal(q.canClaim(next.lifecycle, grantId), true);
  assert.equal(q.canClaim(next.lifecycle, previous), false);
  next.lifecycle.runnerBudget.grants[grantId].status = "settled";
  assert.equal(q.canClaim(next.lifecycle), false);
});

test("no rebase from a modified hold, spent receipt or previous head", () => {
  assert.equal(q.requeue(held(), held().head), null);
  assert.equal(q.requeue(held(), "truncated"), null);
  for (const change of [
    l => { l.issue = 373; }, l => { l.reason = null; }, l => { l.consumed.runnerMs--; },
    l => { delete l.runnerBudget.grants[previous]; },
    l => { l.runnerBudget.grants[previous].status = "unsent"; },
    l => { l.runnerBudget.grants[previous].terminalDigest = "0".repeat(64); },
    l => { l.runnerBudget.claudeUsageCapMicroUsd++; },
    l => { l.runnerBudget.grants[previous].tokenEvents = {}; },
  ]) {
    const edited = held();
    change(edited);
    assert.equal(q.requeue(edited, nextHead), null);
  }
});

const recovery = require("../factory/qualification-recovery.cjs");
const evidence = require("../factory/qualification-evidence.cjs");
const owner = require("../factory/owner-pr-evidence.cjs");
const ix = require("../factory/native-ci-index.cjs");

function replay() {
  const { snapshot, receipt } = held.metadata();
  const ticket = held();
  const store = {
    read: async () => snapshot,
    now: () => Date.parse("2026-12-26T17:00:00Z"),
    load: async id => { assert.equal(id, ticket.id); return { lifecycle: ticket }; },
    readJson: async (path, ref, digest) => {
      assert.equal(path, "mutations/" + c.hash(receipt.mutationId) + ".json");
      assert.equal(ref, snapshot.ref);
      assert.equal(digest, c.hash(receipt));
      return receipt;
    },
  };
  return { snapshot, receipt, store, ticket };
}

test("the settled release is mandatory and an incompatible, busy or repeated rebasing attempt holds", async () => {
  const original = replay();
  assert.deepEqual(await recovery.readHold(original.store, original.snapshot), original.ticket);
  for (const change of [
    x => x.snapshot.state.activeTickets.busy = {},
    x => x.snapshot.state.stopped = true, x => x.snapshot.state.meteredCompletion = {},
    x => x.snapshot.state.stageIntent = {}, x => x.snapshot.state.mutations[q.rebaseId] = {},
    x => x.snapshot.state.nativeCI = { old: { lifecycleId: q.lifecycleId } },
    x => x.snapshot.state.nativeMerges = { old: { ticketId: q.lifecycleId } },
    x => delete x.snapshot.state.mutations[x.receipt.mutationId],
    x => x.ticket.runnerBudget.grants[previous].actualRunnerMs++,
  ]) {
    const current = replay();
    change(current);
    assert.equal(await recovery.readHold(current.store, current.snapshot), null, String(change));
  }
  assert.equal(recovery.consume({}, original.store), null);
});

test("reconstruct the exact rebase in the final proof and reject an unrelated permit", async () => {
  const { store, snapshot, ticket } = replay();
  const lifecycle = q.requeue(ticket, nextHead);
  const permit = { digest: c.hash("recovery") };
  const intentDigest = c.hash({ mutation: q.rebaseId, held: q.heldDigest, head: nextHead, permit: permit.digest,
    release: snapshot.state.mutations["stage-release:" + c.hash(previous)].digest });
  const input = { store, snapshot, head: nextHead, permit, queued: { lifecycle, intentDigest } };
  assert.equal(await recovery.validResumption(input), true);
  assert.equal(await recovery.validResumption({ ...input, permit: { digest: q.previousPermit } }), false);
  lifecycle.runnerBudget.grants[previous].runnerMs--;
  assert.equal(await recovery.validResumption(input), false);
});

test("the protected setup and permit use distinct reserved records and only the pinned base", () => {
  const target = { base: q.priorHead, pull: 421, branch: owner.RECOVERY_SETUP_BRANCH };
  assert.equal(owner.bootstrapKeyFor(target), owner.RECOVERY_SETUP_LANE);
  assert.equal(owner.bootstrapKeyFor({ ...target, base: nextHead }), null);
  assert.equal(owner.bootstrapKeyFor({ ...target, pull: 420 }), null);
  const permit = { branch: owner.RECOVERY_PERMIT_BRANCH, base: nextHead, pull: 422 };
  assert.equal(owner.bootstrapKeyFor(permit), owner.RECOVERY_PERMIT_LANE);
  assert.equal(owner.bootstrapKeyFor({ ...permit, pull: 421 }), null);
  assert.notEqual(owner.RECOVERY_PERMIT_LANE, owner.EXERCISE_PERMIT_LANE);
  assert.equal(owner.policyBoundBootstrapKey(owner.RECOVERY_SETUP_LANE), true);
  assert.equal(owner.policyBoundBootstrapKey(owner.RECOVERY_PERMIT_LANE), true);
});

function preparation(t, submission = false, formatted = false) {
  const prior = require("./helpers/qualification-publication.cjs");
  const x = formatted ? prior() : submission ? retried() : replay();
  const remote = prior.failedChecks(nextHead);
  const config = {
    FACTORY_ORDINARY_PILOT_ISSUE: "418", FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true",
    FACTORY_AUTOMERGE_ENABLED: "false", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_ACTIVITY_ISSUE_NUMBER: "84",
  };
  const expected = {
    number: 418, ...require("./helpers/qualification-exercise.cjs"),
    state: "open", created_at: "2026-12-26T14:00:00Z", author_association: "OWNER", labels: [{ name: "factory-ready" }],
    user: { id: 101267861, login: "haideearus", type: "User" },
  };
  const branch = { name: "main", protected: true, commit: { sha: nextHead } };
  const checks = { strict: true, checks: ["verify", "Factory review gate"].map(context => ({ context, app_id: 15368 })) };
  const current = {
    scope: { issue: q.issue, criteriaHash: q.criteriaHash, policyId: q.policyId, exercise: formatted ? q.formatted : submission ? q.submission : q.recovery,
      expiresAt: formatted ? "2026-12-27T01:30:00.000Z" : submission ? "2026-12-26T20:00:00.000Z" : "2026-12-26T19:00:00.000Z" },
  };
  const api = { request: async (method, path) => {
    assert.equal(method, "GET");
    if (formatted && remote.get(path)) return remote.get(path);
    if (path.endsWith("/branches/main")) return branch;
    if (path.endsWith("/required_status_checks")) return checks;
    if (path.endsWith("/issues/418")) return expected;
    const name = path.split("/").at(-1);
    if (Object.hasOwn(config, name)) return { name, value: config[name] };
    throw Object.assign(Error("absent"), { status: 404 });
  } };
  x.store.api = api;
  const setup = { target: { branch: formatted ? owner.PUBLICATION_PERMIT_BRANCH : submission ? owner.DURABLE_PERMIT_BRANCH : owner.RECOVERY_PERMIT_BRANCH,
    base: "d".repeat(40), pull: formatted ? 427 : submission ? 424 : 422 },
    receipt: { planDigest: c.hash("setup") } };
  const ci = { head: nextHead, base: setup.target.base, pull: setup.target.pull, planDigest: setup.receipt.planDigest,
    workflowBlob: formatted ? ix.PUBLICATION_CI_WORKFLOW_BLOB : submission ? ix.DURABLE_CI_WORKFLOW_BLOB : ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB,
    terminalDigest: c.hash("terminal") };
  t.mock.method(evidence, "setupFor", async (_store, _s, key) => key ===
    (formatted ? owner.PUBLICATION_PERMIT_LANE : submission ? owner.DURABLE_PERMIT_LANE : owner.RECOVERY_PERMIT_LANE) ? setup : null);
  t.mock.method(evidence, "permitLanded", async (_api, target, head, permit) =>
    target === setup.target && head === nextHead && permit.digest === c.hash(current));
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain",
    async (_api, sha) => ({ ok: sha === nextHead, ciRunId: "80000" }));
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt", async () => ci);
  t.mock.method(require("../factory/pr-protection-host.cjs"), "ordinaryCostAuthorization", () => ({}));
  t.mock.method(q, "permitAt", () => current);
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedPilotCapability", () => current);
  return { ...x, api, config, branch, expected, checks, current, ci, remote,
    prepare: () => recovery.prepareRecovery({ api, store: x.store, head: nextHead, env: {} }) };
}

test("the rebase is single-use, store-bound and must recheck the owner, checks and controller at commit", async t => {
  const x = preparation(t);
  const proof = (await x.prepare()).proof;
  assert.ok(proof);
  assert.equal(recovery.consume(proof, {}), null);
  const data = recovery.consume(proof, x.store);
  assert.ok(data);
  assert.equal(recovery.consume(proof, x.store), null);
  assert.deepEqual(data.lifecycle.runnerBudget, x.ticket.runnerBudget);
  await data.check();
  x.branch.commit.sha = "a".repeat(40);
  await assert.rejects(() => data.check(), /evidence changed/);
});

test("recovery holds on a changed issue, unverified main, broadened authority or expired permit", async t => {
  for (const change of [
    x => x.expected.body += "changed", x => x.expected.labels = [], x => x.expected.state = "closed",
    x => x.checks.strict = false, x => x.checks.checks[0].app_id++,
    x => x.ci.planDigest = c.hash("other"), x => x.ci.workflowBlob = ix.QUALIFICATION_CI_WORKFLOW_BLOB,
    x => x.config.FACTORY_AUTOMATION_ENABLED = "true", x => x.config.FACTORY_DEPLOYMENT_HOLD = "false",
    x => x.config.FACTORY_DISCOVERY_ENABLED = "true", x => x.config.FACTORY_MAX_CONCURRENT_TICKETS = "2",
    x => x.current.scope.exercise = q.exercise,
    x => x.current.scope.expiresAt = "2026-12-26T16:30:00.000Z",
  ]) {
    const x = preparation(t);
    const grant = await x.prepare();
    assert.ok(grant.ok, grant.reason);
    const data = recovery.consume(grant.proof, x.store);
    change(x);
    assert.equal((await x.prepare()).ok, false, String(change));
    await assert.rejects(() => data.check(), /evidence changed/);
    t.mock.restoreAll();
  }
});

async function recoveredStore(t, submission = false, formatted = false) {
  const x = preparation(t, submission, formatted);
  const { setup } = require("./helpers/lifecycle-fixture.cjs");
  const { store } = await setup({ now: x.store.now });
  const { state, ref } = await store.read();
  const id = q.lifecycleId;
  const path = "lifecycles/" + id + ".json";
  const admission = "ordinary-admit:" + c.hash(x.ticket.sourceKey);
  const admit = { operation: "admit", lifecycle: x.ticket, mutationId: admission };
  state.stopped = false;
  state.sources[x.ticket.sourceKey] = id;
  state.lifecycleIndex[id] = { path, digest: c.hash(x.ticket) };
  Object.assign(state.mutations, x.snapshot.state.mutations);
  if (formatted) state.nativeCI = structuredClone(x.snapshot.state.nativeCI);
  state.mutations[admission].digest = c.hash(admit);
  await store.save(state, {
    [path]: c.json(x.ticket), [state.mutations[admission].path]: c.json(admit),
    ...Object.fromEntries((x.journal ?? [x.receipt]).map(row => [state.mutations[row.mutationId].path, c.json(row)])),
  }, ref);
  const request = store.api.request.bind(store.api);
  store.api.request = (method, url, ...options) =>
    method === "GET" && (/\/(branches|actions\/variables|issues)\//.test(url) || (formatted && x.remote.get(url)))
      ? x.api.request(method, url) : request(method, url, ...options);
  const prepare = () => recovery.prepareRecovery({ api: store.api, store, head: nextHead, env: {} });
  return { ...x, store, prepare };
}

for (const attempt of [2, 3, 4])
test("single guarded update leaves all original usage addressable, attempt " + attempt, async t => {
  const formatted = attempt === 4, submission = attempt >= 3;
  const x = await recoveredStore(t, submission, formatted);
  const original = await x.store.read();
  const prepared = await x.prepare();
  assert.ok(prepared.ok, prepared.reason);
  const done = await x.store.recordQualificationRecovery(prepared.proof);
  assert.ok(done.ok, done.reason);
  assert.equal((await x.store.recordQualificationRecovery(prepared.proof)).ok, false);
  assert.equal((await x.prepare()).ok, false);
  const after = await x.store.read();
  const current = (await x.store.load(q.lifecycleId, after)).lifecycle;
  assert.deepEqual(current, q.requeue(x.ticket, nextHead));
  assert.equal(q.canClaim(current), true);
  assert.equal(q.recoveryMatches(after.state, current, x.current.scope), true);
  assert.deepEqual((await x.store.load(q.lifecycleId, original)).lifecycle, x.ticket);
  const queued = await evidence.mutation(x.store, after, formatted ? q.publicationRebaseId : submission ? q.submissionRebaseId : q.rebaseId);
  assert.ok(await recovery.validResumption({ store: x.store, snapshot: after,
    head: nextHead, permit: { proof: x.current, digest: c.hash(x.current) }, queued }));
});

test("a stop or changed control before ledger publication commits no recovery", async t => {
  const x = await recoveredStore(t);
  const original = await x.store.read();
  const prepared = await x.prepare();
  x.config.FACTORY_ENABLED = "false";
  await assert.rejects(() => x.store.recordQualificationRecovery(prepared.proof));
  assert.equal((await x.store.read()).ref, original.ref);
  assert.equal((await x.store.recordQualificationRecovery(prepared.proof)).ok, false);
});

const retried = require("./helpers/qualification-retry.cjs");
const second = "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e";

test("exact second hold retains every grant and both charges under the original ticket cap", () => {
  const { snapshot, journal, ticket } = retried();
  assert.equal(c.hash(ticket), "4e01b83bab89ea8ea1570de486e11c0947c1fd0bbe3cea1f0c82495da7c23ada");
  for (const receipt of journal)
    assert.equal(c.hash(receipt), snapshot.state.mutations[receipt.mutationId].digest);
  assert.equal(q.canClaim(ticket), false);
  assert.equal(q.debit(ticket), 43526);
  assert.equal(q.submissionAllowance, 1156474);
  const queued = q.requeue(ticket, nextHead);
  assert.deepEqual(queued, { ...ticket, head: nextHead, status: "queued", reason: null });
  assert.equal(q.canClaim(queued), true);
  assert.equal(budget.availableClaudeUsage(queued.runnerBudget, "code"), q.submissionAllowance);
  assert.equal(q.requeue(ticket, ticket.head), null);
  assert.equal(q.requeue(ticket, q.priorHead), null);
  assert.equal(q.requeue(queued, "d".repeat(40)), null);
  const scope = { exercise: q.submission, issue: q.issue, criteriaHash: q.criteriaHash, policyId: q.policyId };
  const state = snapshot.state;
  assert.equal(q.recoveryMatches(state, queued, scope), false);
  const id = q.submissionRebaseId;
  state.mutations[id] = { operation: "update", lifecycleId: q.lifecycleId,
    path: "mutations/" + c.hash(id) + ".json", digest: c.hash("new receipt") };
  assert.equal(q.recoveryMatches(state, queued, scope), true);
  assert.equal(q.recoveryMatches(state, queued, { ...scope, exercise: q.recovery }), false);
  for (const grant of [previous, second]) {
    const changed = structuredClone(queued);
    changed.runnerBudget.grants[grant].runnerMs--;
    assert.equal(q.debit(changed), null);
    assert.equal(q.canClaim(changed), false);
    delete changed.runnerBudget.grants[grant];
    assert.equal(q.recoveryMatches(state, changed, scope), false);
  }
  state.mutations[q.rebaseId].digest = c.hash("elsewhere");
  assert.equal(q.recoveryMatches(state, queued, scope), false);
});

test("submission rebase reconstructs both failed releases and the protected earlier recovery", async () => {
  const { store, snapshot, ticket, journal } = retried();
  assert.equal(await recovery.readHold(store, snapshot), null);
  assert.deepEqual(await recovery.readHold(store, snapshot, true), ticket);
  const lifecycle = q.requeue(ticket, nextHead);
  const permit = { proof: { scope: { exercise: q.submission } }, digest: c.hash("submit") };
  const intentDigest = c.hash({ mutation: q.submissionRebaseId, held: q.secondHeldDigest, head: nextHead,
    permit: permit.digest, release: c.hash(journal[2]) });
  const input = { store, snapshot, head: nextHead, permit, queued: { lifecycle, intentDigest } };
  assert.equal(await recovery.validResumption(input), true);
  assert.equal(await recovery.validResumption({ ...input, permit: { digest: permit.digest } }), false);
  for (const entry of journal) {
    const original = entry.intentDigest;
    entry.intentDigest = c.hash("wrong intent");
    assert.equal(await recovery.readHold(store, snapshot, true), null);
    assert.equal(await recovery.validResumption(input), false);
    entry.intentDigest = original;
  }
  snapshot.state.mutations[q.submissionRebaseId] = {};
  assert.equal(await recovery.readHold(store, snapshot, true), null);
});

test("the protected submission setup and permit cannot share or replace the preceding bootstrap", () => {
  const target = { base: q.secondHead, pull: 423, branch: "codex/v3-417-durable-checkpoint" };
  assert.equal(owner.bootstrapKeyFor(target), "durable-checkpoint-417");
  assert.equal(owner.bootstrapKeyFor({ ...target, base: q.priorHead }), null);
  assert.equal(owner.bootstrapKeyFor({ ...target, pull: 422 }), null);
  const permit = { branch: "codex/v3-418-durable-permit", base: nextHead, pull: 424 };
  assert.equal(owner.bootstrapKeyFor(permit), "durable-permit-418");
  assert.equal(owner.bootstrapKeyFor({ ...permit, pull: 423 }), null);
  assert.equal(owner.policyBoundBootstrapKey(owner.DURABLE_SETUP_LANE), true);
  assert.equal(owner.policyBoundBootstrapKey(owner.DURABLE_PERMIT_LANE), true);
});

test("recheck the failed publication again inside the guarded write and leave the ledger alone on drift", async t => {
  const x = await recoveredStore(t, true, true);
  const original = await x.store.read();
  const prepared = await x.prepare();
  assert.ok(prepared.ok, prepared.reason);
  x.remote.gate.run_attempt++;
  await assert.rejects(() => x.store.recordQualificationRecovery(prepared.proof));
  assert.equal((await x.store.read()).ref, original.ref);
  assert.equal((await x.prepare()).ok, false);
});
