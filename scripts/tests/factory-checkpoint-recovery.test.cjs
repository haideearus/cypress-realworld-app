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

function preparation(t) {
  const x = replay();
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
    scope: { issue: q.issue, criteriaHash: q.criteriaHash, policyId: q.policyId, exercise: q.recovery,
      expiresAt: "2026-12-26T19:00:00.000Z" },
  };
  const api = { request: async (method, path) => {
    assert.equal(method, "GET");
    if (path.endsWith("/branches/main")) return branch;
    if (path.endsWith("/required_status_checks")) return checks;
    if (path.endsWith("/issues/418")) return expected;
    const name = path.split("/").at(-1);
    if (Object.hasOwn(config, name)) return { name, value: config[name] };
    throw Object.assign(Error("absent"), { status: 404 });
  } };
  x.store.api = api;
  const setup = { target: { branch: owner.RECOVERY_PERMIT_BRANCH, base: "d".repeat(40), pull: 422 },
    receipt: { planDigest: c.hash("setup") } };
  const ci = { head: nextHead, base: setup.target.base, pull: setup.target.pull, planDigest: setup.receipt.planDigest,
    workflowBlob: ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB, terminalDigest: c.hash("terminal") };
  t.mock.method(evidence, "setupFor", async (_store, _s, key) => key === owner.RECOVERY_PERMIT_LANE ? setup : null);
  t.mock.method(evidence, "permitLanded", async (_api, target, head, permit) =>
    target === setup.target && head === nextHead && permit.digest === c.hash(current));
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain",
    async (_api, sha) => ({ ok: sha === nextHead, ciRunId: "80000" }));
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt", async () => ci);
  t.mock.method(require("../factory/pr-protection-host.cjs"), "ordinaryCostAuthorization", () => ({}));
  t.mock.method(q, "permitAt", () => current);
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedPilotCapability", () => current);
  return { ...x, api, config, branch, expected, checks, current, ci,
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

async function recoveredStore(t) {
  const x = preparation(t);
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
  state.mutations[admission].digest = c.hash(admit);
  await store.save(state, {
    [path]: c.json(x.ticket), [state.mutations[admission].path]: c.json(admit),
    [state.mutations[x.receipt.mutationId].path]: c.json(x.receipt),
  }, ref);
  const request = store.api.request.bind(store.api);
  store.api.request = (method, url, ...options) =>
    method === "GET" && /\/(branches|actions\/variables|issues)\//.test(url)
      ? x.api.request(method, url) : request(method, url, ...options);
  const prepare = () => recovery.prepareRecovery({ api: store.api, store, head: nextHead, env: {} });
  return { ...x, store, prepare };
}

test("the ledger commits exactly one guarded update and the original usage stays addressable", async t => {
  const x = await recoveredStore(t);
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
  const queued = await evidence.mutation(x.store, after, q.rebaseId);
  assert.ok(await recovery.validResumption({ store: x.store, snapshot: after,
    head: nextHead, permit: { digest: c.hash(x.current) }, queued }));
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
