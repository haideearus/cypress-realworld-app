const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ordinaryScope } = require("../factory/ordinary-admission.cjs");
const { readHandoff, successorSelection } = require("../factory/ordinary-handoff.cjs");

const now = Date.parse("2026-12-07T16:00:00.000Z");
const before = "a".repeat(64), after = "b".repeat(64);
const prior = { grantIds: ["pickup:" + "1".repeat(64)], grantsDigest: "2".repeat(64), runnerMs: 1706991, capMs: 19700979 };
const plan = { version: 1, predecessor: 372, successor: 373, predecessorCriteriaHash: before,
  successorCriteriaHash: after, prior, expiresAt: "2026-12-07T17:00:00.000Z" };
const env = { FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify(plan), FACTORY_ORDINARY_PICKUP_ENABLED: "false" };

test("the staged successor keeps #372 as the ordinary scope through product first-main", () => {
  assert.deepEqual(readHandoff(env), plan);
  assert.equal(ordinaryScope(env), 372);
  assert.equal(ordinaryScope({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: "372" }), 372);
  assert.equal(ordinaryScope({ ...env, FACTORY_ORDINARY_PICKUP_ENABLED: "true" }), null);
  const duplicate = env.FACTORY_ORDINARY_PILOT_ISSUE.replace('"successor":373', '"successor":999,"successor":373');
  assert.equal(ordinaryScope({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: duplicate }), null);
  assert.equal(ordinaryScope({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify({ ...plan, successor: 372 }) }), null);
});

test("only the unspent successor triage fits an acknowledged staged handoff", () => {
  const grant = { phase: "triage", status: "reserved", runnerMs: 10 };
  const id = "lc-" + "0".repeat(64), key = "pickup:" + "3".repeat(64);
  const lifecycle = { id, kind: "ticket", issue: 373, sourceKey: "issue:373", criteriaHash: after, phase: "triage",
    status: "running", runnerBudget: { grants: { [key]: grant } } };
  const state = { stopped: false, activeTickets: { [id]: { lifecycleId: id, grantId: key } }, sources: { "issue:373": id } };
  assert.equal(successorSelection({ plan, state, lifecycle, now }), true);
  assert.equal(successorSelection({ plan, state: { ...state, stopped: true }, lifecycle, now }), false);
  assert.equal(successorSelection({ plan, state: { ...state, activeTickets: { ...state.activeTickets, foreign: {} } }, lifecycle, now }), false);
  assert.equal(successorSelection({ plan, state, lifecycle: { ...lifecycle, phase: "code" }, now }), false);
  assert.equal(successorSelection({ plan, state, lifecycle: { ...lifecycle, criteriaHash: before }, now }), false);
  assert.equal(successorSelection({ plan, state, lifecycle, now: Date.parse(plan.expiresAt) }), false);
  assert.equal(successorSelection({ plan, state, lifecycle: { ...lifecycle, runnerBudget: { grants: {
    [key]: { ...grant, status: "overrun" } } } }, now }), false);
});

function handoffFixture(t) {
  const c = require("../factory/lifecycle-contract.cjs");
  const ix = require("../factory/native-ci-index.cjs");
  const ci = require("../factory/ci-admission.cjs");
  const effect = require("../factory/native-ci-effects.cjs");
  const { criteriaHash } = require("../factory/controller.cjs");
  const head = "b".repeat(40), product = "c".repeat(40), base = "d".repeat(40);
  const predecessorId = "lc-" + c.hash("issue:372");
  const releaseId = "lc-" + c.hash("release:" + head);
  const priorId = prior.grantIds[0], reviewId = "pickup:" + "3".repeat(64), mergeId = "pickup:" + "4".repeat(64);
  const run = { runId: "123", runAttempt: 1, requestKey: reviewId, head: product };
  const old = { status: "settled", phase: "code", actualRunnerMs: 1706991 };
  const review = { status: "settled", phase: "review", run, terminalDigest: before, terminalModelJobIds: ["7"],
    tokenEvents: { attached: { kind: "final", complete: true, jobId: "7" } } };
  const merge = { status: "settled", phase: "merge", run: { ...run, runId: "124", requestKey: mergeId },
    identity: { head: product } };
  const companion = require("../factory/metered-completion-contract.cjs").companionId(mergeId);
  const grants = { [priorId]: old, [reviewId]: review, [mergeId]: merge,
    [companion]: { status: "settled", phase: "completion", actualRunnerMs: 12000 } };
  const ticket = { id: predecessorId, issue: 372, kind: "ticket", sourceKey: "issue:372", head: product,
    status: "awaiting-production-approval", phase: "deployment", legacy: null, criteriaHash: before,
    normalReviewGrantId: reviewId, policyId: before, consumed: { runnerMs: 2000000 }, reserved: { runnerMs: 0 },
    approved: { runnerMs: 19700979 }, runnerBudget: { grants, profile: { firstMainReserveMs: 4743996 } } };
  const item = { ticketId: predecessorId, ticketPolicyId: before, head: product, releaseSha: head,
    mergeGrantId: mergeId, resolution: null, actorId: "356310548", base, runnerMs: 4743996 };
  const key = ix.routeKey({ event: "push", head, headBranch: "main" });
  const ciGrantId = ix.runnerGrantId(key, 1);
  const ciGrant = { status: "settled", phase: "ci", run: { runId: "125", runAttempt: 1 },
    terminalDigest: "a".repeat(64) };
  const release = { id: releaseId, kind: "release", head, reserved: { runnerMs: 0 }, consumed: { runnerMs: 10000 },
    runnerBudget: { grants: { [ciGrantId]: ciGrant } } };
  const route = { lifecycleId: releaseId, target: { head, actorId: item.actorId, workflowBlob: ix.CI_WORKFLOW_BLOB },
    attempts: { 1: { runId: "125" } } };
  const state = { stopped: false, activeTickets: {}, sources: { "issue:372": predecessorId, ["release:" + head]: releaseId },
    nativeCI: { [key]: route }, nativeMerges: { 386: item },
    mutations: { ["ordinary-admit:" + c.hash("issue:372")]: { lifecycleId: predecessorId } } };
  const snapshot = { state, ref: head, legacy: false };
  const records = {};
  const archived = (id, lifecycle, rest = {}) => {
    const record = { mutationId: id, operation: "update", lifecycle: structuredClone(lifecycle), ...rest };
    const path = "mutations/" + c.hash(id) + ".json";
    state.mutations[id] = { lifecycleId: lifecycle.id, operation: "update", path, digest: c.hash(record) };
    records[path] = record;
    return record;
  };
  const reviewRecord = { version: 1, lifecycleId: predecessorId, grantId: reviewId, pullRequest: 386, head: product, base,
    criteriaHash: before, ciRunId: "122", ciRunAttempt: 1, ciTerminalDigest: before, runId: "123", runAttempt: 1,
    jobId: "7", observerJobId: "8", outcome: "passed", reviewDigest: before, resultDigest: after };
  const completion = (grantId, runId, effectDigest) => ({ outcome: "passed", runId, runAttempt: 1, grantId,
    outcomeDigest: before, effectDigest });
  const reviewed = archived("stage-release:" + c.hash(reviewId), ticket,
    { normalReview: reviewRecord, completion: completion(reviewId, "123", c.hash(reviewRecord)) });
  archived("stage-release:" + c.hash(mergeId), ticket, { completion: completion(mergeId, "124",
    c.hash({ kind: "merged", pullRequest: 386, head: product, release: head })) });
  archived("completion-settle:" + c.hash(companion), ticket);
  const settled = archived("settle-" + ciGrantId, release);
  const issue = { number: 373, state: "open", labels: [{ name: "factory-ready" }], title: "Next isolated repair",
    body: "Acceptance criteria", created_at: "2026-12-07T15:00:00Z",
    user: { login: "haideearus", id: 101267861, type: "User" } };
  const policy = { ...plan, prior: { ...prior, grantsDigest: c.hash({ [priorId]: old }) }, successorCriteriaHash: criteriaHash(issue) };
  let main = { name: "main", protected: true, commit: { sha: head } }, replay = true, liveRef = snapshot.ref, clock = now;
  const store = { now: () => clock, read: async () => ({ ...snapshot, ref: liveRef }),
    async load(id, view) {
      assert.equal(view, snapshot);
      assert.ok([predecessorId, releaseId].includes(id));
      return { lifecycle: id === predecessorId ? ticket : release };
    },
    async readJson(path, ref, digest) {
      assert.ok(Object.hasOwn(records, path));
      assert.equal(ref, snapshot.ref);
      assert.equal(digest, state.mutations[records[path].mutationId].digest);
      return records[path];
    },
  };
  const api = { async request(method, path) {
    assert.equal(method, "GET");
    if (path.endsWith("/branches/main")) return main;
    if (path.endsWith("/issues/373")) return issue;
    assert.fail("Unscoped provider request: " + path);
  } };
  const squash = t.mock.method(effect, "verifiedSquash", async ({ api: provider, pullRequest, item: mergeItem }) => {
    assert.equal(provider, api);
    assert.equal(pullRequest, 386);
    assert.equal(mergeItem, item);
    return true;
  });
  const terminal = t.mock.method(ci, "readHistoricalSettledCI", async input => {
    assert.deepEqual(input, { api, lifecycle: release, route, key, runId: "125", runAttempt: 1 });
    return { ok: replay, terminalDigest: ciGrant.terminalDigest };
  });
  return { input: { plan: policy, store, api, snapshot, head }, ticket, state, old, reviewed, settled, terminal, squash,
    incomplete: () => { replay = false; }, expire: () => { clock = Date.parse(policy.expiresAt); },
    move: () => { liveRef = base; }, changeMain: () => { main = { ...main, protected: false }; } };
}

test("successor admission replays the original debit, independent review, slot release and stock main CI receipt", async t => {
  const f = handoffFixture(t);
  const { verifyHandoff } = require("../factory/ordinary-handoff.cjs");
  const evidence = await verifyHandoff(f.input);
  assert.equal(evidence?.issue.number, 373);
  assert.equal(evidence?.mainRun, "125");
  assert.equal(f.squash.mock.callCount(), 1);
  assert.equal(f.terminal.mock.callCount(), 1);
  f.incomplete();
  assert.equal(await verifyHandoff(f.input), null);
});

test("incomplete product protection, moved ledger, Stop, held predecessor and old debit drift block admission", async t => {
  const cases = [
    f => { f.state.stopped = true; },
    f => { f.state.activeTickets.previous = {}; },
    f => { f.state.meteredCompletion = { lifecycleId: "old" }; },
    f => { f.ticket.status = "held-evidence"; },
    f => { f.old.actualRunnerMs--; },
    f => { f.ticket.approved.runnerMs++; },
    f => { delete f.state.sources["issue:372"]; },
    f => { f.reviewed.normalReview.outcome = "failed"; },
    f => { delete f.state.mutations[f.settled.mutationId]; },
    f => { f.expire(); },
    f => { f.move(); },
    f => { f.changeMain(); },
  ];
  for (const [i, vary] of cases.entries())
    await t.test("drift " + i, async scenario => {
      const fixture = handoffFixture(scenario);
      vary(fixture);
      assert.equal(await require("../factory/ordinary-handoff.cjs").verifyHandoff(fixture.input), null);
    });
});

test("existing #372 first-main gates still use the primary of a staged handoff", async () => {
  const { offRunnerCISettingsMatch } = require("../factory/main-ci-protection.cjs");
  const variables = { ...env, FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
    FACTORY_NATIVE_CI_SETTLEMENT: "supervised", FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true", FACTORY_DEPLOYMENT_HOLD: "true" };
  const read = async path => {
    const name = path.split("/").at(-1);
    return { name, value: variables[name] };
  };
  assert.equal(await offRunnerCISettingsMatch(read, { issue: 372, requireDeploymentHold: true,
    verifyPrimary: async staged => staged.predecessor === 372 }), true);
  assert.equal(await offRunnerCISettingsMatch(read, { issue: 372, requireDeploymentHold: true,
    verifyPrimary: async () => false }), false);
  assert.equal(await offRunnerCISettingsMatch(read, { issue: 373, requireDeploymentHold: true }), false);
  variables.FACTORY_ORDINARY_PILOT_ISSUE = "372";
  assert.equal(await offRunnerCISettingsMatch(read, { issue: 372, requireDeploymentHold: true }), true);
});

test("hosted triage and settlement are eligible while code and review still require their own qualification", () => {
  const { eligiblePhase, scopedLifecycles } = require("../factory/hosted-reserved-supervision.cjs");
  const lifecycle = { issue: 373, criteriaHash: after, policyId: before };
  assert.equal(eligiblePhase(lifecycle, "triage", now), true);
  for (const phase of ["code", "review"]) assert.equal(eligiblePhase(lifecycle, phase, now), false);
  const state = { sources: { "issue:372": "exact-primary", "issue:373": "exact-successor",
    "issue:374": "foreign", "release:product": "exact-main-ci", "release:unrelated": "foreign-main-ci" },
    nativeMerges: { first: { ticketId: "exact-primary", releaseSha: "product" }, foreign: {
      ticketId: "foreign", releaseSha: "unrelated",
    } } };
  assert.deepEqual([...scopedLifecycles({ state }, plan)], ["exact-primary", "exact-successor", "exact-main-ci"]);
});

test("the funded pickup witness refuses an unapproved selector, a copied claim, a changed ref and Stop", async t => {
  const c = require("../factory/lifecycle-contract.cjs");
  const funding = require("../factory/supervision-funding.cjs");
  const { pickupWindowStart, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
  const { readPickupWitness } = require("../factory/ordinary-handoff.cjs");
  const tick = pickupWindowStart(now);
  const head = "e".repeat(40);
  const runId = "456";
  const config = { ...env, GITHUB_WORKFLOW_SHA: head };
  const expected = { selectorDigest: c.hash(config.FACTORY_ORDINARY_PILOT_ISSUE),
    expiresAt: new Date(tick + PICKUP_WINDOW_MS).toISOString() };
  const window = { grant: { status: "reserved", run: { runId, runAttempt: 1 } },
    stamp: { workflowSha: head }, dispatchArmedAt: new Date(tick).toISOString() };
  const snapshot = { ref: head, state: { stopped: false }, legacy: false };
  const claim = { version: 1, runId: Number(runId), runAttempt: 1, tick, head,
    grantId: funding.grantFor(tick), stampDigest: c.hash({ stamp: window.stamp, dispatchArmedAt: window.dispatchArmedAt }),
    authorizationSource: "github-rest", environment: "factory-funded-supervision-pickup", stagedScope: expected };
  t.mock.method(funding, "loadWindow", async (_store, view, time) => {
    assert.equal(view, snapshot);
    assert.equal(time, tick);
    return window;
  });
  let current = now, ref = snapshot.ref, receipt = claim;
  const store = { now: () => current, read: async () => ({ ...snapshot, ref }),
    async readJson(path, pin) {
      assert.equal(path, "supervision-protection/" + tick + ".json");
      assert.equal(pin, snapshot.ref);
      return receipt;
    },
  };
  const input = { store, snapshot, env: config, plan, runId, tick };
  assert.deepEqual(await readPickupWitness(input), expected);
  const changed = { ...plan, successor: 374 };
  assert.equal(await readPickupWitness({ ...input, plan: changed,
    env: { ...config, FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify(changed) } }), null);
  receipt = { ...claim, runId: Number(runId) + 1 };
  assert.equal(await readPickupWitness(input), null);
  receipt = claim;
  ref = "f".repeat(40);
  assert.equal(await readPickupWitness(input), null);
  ref = snapshot.ref;
  snapshot.state.stopped = true;
  assert.equal(await readPickupWitness(input), null);
  snapshot.state.stopped = false;
  current = Date.parse(expected.expiresAt);
  assert.equal(await readPickupWitness(input), null);
});

test("the successor only starts with the complete configured triage and companion runway", () => {
  const { triageRunway } = require("../factory/ordinary-handoff.cjs");
  const { profile } = require("../factory/resource-policy.cjs").selectProfile("ticket");
  const expiry = Date.parse(plan.expiresAt);
  assert.equal(triageRunway(profile, expiry - 2402997, expiry), true);
  assert.equal(triageRunway(profile, expiry - 2402996, expiry), false);
  assert.equal(triageRunway(profile, expiry, expiry), false);
});
