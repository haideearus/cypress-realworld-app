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
    item, release, route, key, ciGrantId, ciGrant, records,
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

test("handoff replacement preflight counts the original cancelled CI before sizing one new verify", async t => {
  const f = handoffFixture(t);
  const ci = require("../factory/ci-admission.cjs");
  const target = { head: f.input.head, runId: "125", verifyJobId: "800" };
  const originalChargeMs = 1_103_997;
  f.ciGrant.actualRunnerMs = originalChargeMs;
  f.ciGrant.runnerMs = f.item.runnerMs;
  f.release.consumed.runnerMs = originalChargeMs;
  f.settled.lifecycle = structuredClone(f.release);
  const c = require("../factory/lifecycle-contract.cjs");
  f.state.mutations[f.settled.mutationId].digest = c.hash(f.settled);
  let changeAfterReplay = () => {};
  const replay = t.mock.method(ci, "readCancelledFirstMainCI", async proof => {
    assert.equal(proof.verifyJobId, "800");
    assert.equal(proof.runId, "125");
    assert.equal(proof.route, f.route);
    changeAfterReplay();
    return { ok: true, terminalDigest: f.ciGrant.terminalDigest, runnerMs: originalChargeMs };
  });
  const { checkFirstMainReplacementBudget } = require("../factory/ordinary-handoff.cjs");
  const check = changes => checkFirstMainReplacementBudget({ ...f.input, target, ...changes });
  const available = await check();
  assert.equal(available.ok, true);
  assert.equal(available.originalRunnerMs, originalChargeMs);
  assert.equal(available.replacementRunnerMs, 3_720_999);
  assert.equal(available.remainingRunnerMs, 12_875_983);
  assert.equal(available.wholeTicketCapMs, prior.capMs);
  assert.equal(available.terminalDigest, f.ciGrant.terminalDigest);
  assert.equal(replay.mock.callCount(), 1);
  assert.equal((await check({ target: { ...target, runId: "126" } })).ok, false);
  f.ticket.consumed.runnerMs = 15_000_000;
  assert.equal((await check()).reason, "RUN_RESOURCES_EXHAUSTED");
  f.ticket.consumed.runnerMs = 2_000_000;
  f.release.reserved.runnerMs = 1;
  assert.equal((await check()).reason, "HOLD_FIRST_MAIN_ACCOUNTING");
  f.release.reserved.runnerMs = 0;
  changeAfterReplay = f.changeMain;
  assert.equal((await check()).ok, false);
});

test("the replacement selector binds one reviewed tree and both exact first-main identities", () => {
  const replacement = {
    originalHead: "1".repeat(40), originalRunId: "48391973618", verifyJobId: "148638589195",
    head: "2".repeat(40), tree: "3".repeat(40), pullRequest: 395,
  };
  const staged = { ...plan, version: 2, replacement };
  const read = value => readHandoff({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify(value) });
  assert.deepEqual(read(staged), staged);
  assert.equal(ordinaryScope({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify(staged) }), 372);
  assert.equal(read({ ...staged, version: 1 }), null);
  assert.equal(read({ ...staged, replacement: { ...replacement, head: replacement.originalHead } }), null);
  assert.equal(read({ ...staged, replacement: { ...replacement, tree: "main" } }), null);
  assert.equal(read({ ...staged, replacement: { ...replacement, originalRunId: "0" } }), null);
  const bridge = { ...replacement, originalHead: "098d90f93a3d4accde8230f0b507fa162a94177b",
    reviewedBase: "19f0762226b6f3b465433b5912f9209441b1001c" };
  assert.deepEqual(read({ ...staged, replacement: bridge }).replacement, bridge);
  assert.equal(read({ ...staged, replacement: { ...bridge, reviewedBase: replacement.head } }), null);
});

test("the replacement is reserved once under the original ticket in an atomic ledger admission", async t => {
  const c = require("../factory/lifecycle-contract.cjs");
  const ix = require("../factory/native-ci-index.cjs");
  const ci = require("../factory/ci-admission.cjs");
  const resource = require("../factory/resource-policy.cjs");
  const f = handoffFixture(t);
  const { setup } = require("./helpers/lifecycle-fixture.cjs");
  const combined = { ...resource.selectProfile("release").profile, totalRunnerMs: 3_720_999,
    jobs: { ci: [{ key: "verify", timeoutMinutes: 57, cleanupMs: ix.CI_CLEANUP_MS, recordsTokens: false }] } };
  let selected = resource.selectProfile("release");
  const local = await setup({ now: f.input.store.now, selectRunnerProfile: kind =>
    kind === "release" ? selected : resource.selectProfile(kind) });
  const snapshot = await local.store.read();
  const { store } = local;
  const replacement = { originalHead: f.input.head, originalRunId: "125", verifyJobId: "800",
    head: "bdd7c09ff3bda8a58f58d56c1cecd97218555fee", tree: "9".repeat(40), pullRequest: 395 };
  const staged = { ...f.input.plan, version: 2, replacement };
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
  const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
  const values = {
    FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify(staged), FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved", FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
    FACTORY_METERED_COMPLETION: "reserved", FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true",
  };
  const run = { id: 700, run_attempt: 1, check_suite_id: 725, workflow_id: 414781558, event: "push",
    path: ix.CI_WORKFLOW, head_branch: "main", head_sha: replacement.head, actor: bot, triggering_actor: bot,
    repository: repo, head_repository: repo, pull_requests: [], conclusion: null, status: "waiting" };
  const job = { id: 701, name: "verify", run_id: 700, run_attempt: 1, head_sha: replacement.head,
    status: "waiting", conclusion: null, completed_at: null, runner_id: null, runner_group_id: null,
    runner_name: null, runner_group_name: null, steps: [], labels: ["ubuntu-latest"] };
  const envName = "factory-pr-quota-ci-verify";
  let ancestryValid = true;
  let commit = { sha: replacement.head, tree: { sha: replacement.tree }, parents: [{ sha: replacement.originalHead }] };
  let newMain;
  let archived;
  let historicalRef;
  const api = { async request(method, path) {
    assert.equal(method, "GET");
    if (path.includes("/actions/variables/")) {
      const name = path.split("/").at(-1);
      return { name, value: values[name] };
    }
    if (path.endsWith("/branches/main")) return { name: "main", protected: true, commit: newMain ?? commit };
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: commit.sha } };
    if (path.endsWith("/actions/workflows/factory-ci.yml"))
      return { id: 414781558, path: ix.CI_WORKFLOW, state: "active" };
    if (path.endsWith("/actions/runs/700") || path.endsWith("/actions/runs/700/attempts/1"))
      return structuredClone(run);
    if (path.endsWith("/actions/runs/700/attempts/1/jobs?per_page=100"))
      return { total_count: 1, jobs: [structuredClone(job)] };
    if (path.includes("/compare/")) {
      const base = path.split("/").at(-1).split("...")[0];
      return { status: ancestryValid ? "ahead" : "diverged", base_commit: { sha: base },
        merge_base_commit: { sha: base } };
    }
    if (path.endsWith("/environments/" + envName))
      return { name: envName, id: 29289083488, can_admins_bypass: false };
    if (path.endsWith("/environments/" + envName + "/deployment_protection_rules")) return {
      total_count: 1, custom_deployment_protection_rules: [{
        id: 74884439, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" },
      }],
    };
    if (path.includes("/git/commits/")) return commit;
    if (path.endsWith("/pulls/395")) return { number: 395, state: "closed", draft: false, merged: true,
      merged_by: bot, merge_commit_sha: replacement.head,
      base: { sha: replacement.originalHead, ref: "main", repo }, head: { repo } };
    if (path.includes("/contents/")) return { type: "file", path: ix.CI_WORKFLOW, sha: ix.COMBINED_CI_WORKFLOW_BLOB };
    if (path.endsWith("/issues/373")) return f.input.api.request(method, path);
    assert.fail("Unscoped provider request: " + path);
  }, async readPage(path) { return { value: await this.request("GET", path), link: null }; } };
  f.ciGrant.actualRunnerMs = 1_103_997;
  f.ciGrant.runnerMs = f.item.runnerMs;
  f.release.consumed.runnerMs = f.ciGrant.actualRunnerMs;
  f.settled.lifecycle = structuredClone(f.release);
  f.state.mutations[f.settled.mutationId].digest = c.hash(f.settled);
  f.item.profileId = before;
  f.item.repositoryId = String(repo.id);
  Object.assign(f.route.target, { event: "push", headBranch: "main", pullRequest: null,
    repositoryId: String(repo.id), workflowSha: replacement.originalHead });
  Object.assign(f.route.attempts[1], { workflowId: "414781558", triggeringActorId: String(bot.id), pullRequest: null });
  const indexes = Object.fromEntries([f.ticket, f.release].map(row => [row.id, {
    path: "lifecycles/" + row.id + ".json", digest: c.hash(row),
  }]));
  for (const [id, pointer] of Object.entries(f.state.mutations)) {
    pointer.path ??= "mutations/" + c.hash(id) + ".json";
    pointer.digest ??= c.hash(id);
    pointer.operation ??= "admit";
  }
  const parent = await store.save({ ...snapshot.state, ...f.state, lifecycleIndex: indexes }, {}, snapshot.ref);
  const load = store.load.bind(store);
  t.mock.method(store, "load", async (id, view) => id === f.ticket.id ? { lifecycle: f.ticket }
    : id === f.release.id ? { lifecycle: f.release } : load(id, view));
  const readJson = store.readJson.bind(store);
  t.mock.method(store, "readJson", async (path, ref, digest) => {
    if (ref === "eeb5dc5cb56647b697bf7c09ee364c0b32acf06f" && archived) {
      if (path === "state.json") return archived;
      ref = historicalRef;
    }
    return Object.hasOwn(f.records, path) ? f.records[path] : readJson(path, ref, digest);
  });
  t.mock.method(ci, "readCancelledFirstMainCI", async () =>
    ({ ok: true, terminalDigest: f.ciGrant.terminalDigest, runnerMs: f.ciGrant.actualRunnerMs }));
  const { reserveFirstMainReplacement, verifyHandoff, scopedLifecycles } = require("../factory/ordinary-handoff.cjs");
  const reserve = () => reserveFirstMainReplacement({ store, api });
  assert.equal((await reserve()).reason, "HOLD_POLICY_NOT_SELECTED");
  selected = { ok: true, profile: combined, digest: c.hash(combined) };
  commit = { ...commit, tree: { sha: "4".repeat(40) } };
  assert.equal((await reserve()).reason, "HOLD_FIRST_MAIN_REPLACEMENT_TREE");
  assert.equal((await store.read()).ref, parent);
  commit = { ...commit, tree: { sha: replacement.tree } };
  const results = await Promise.all([reserve(), reserve()]);
  const written = results.find(result => result.ok);
  assert.ok(written, JSON.stringify(results));
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.equal((await reserve()).reason, "HOLD_FIRST_MAIN_REPLACEMENT_USED");
  const saved = await store.read();
  const pointer = saved.state.mutations[written.mutationId];
  const receipt = await store.readJson(pointer.path, saved.ref, pointer.digest);
  assert.equal(receipt.firstMainReplacement.ledgerParent, parent);
  assert.equal(receipt.firstMainReplacement.originalSettlementDigest, f.state.mutations[f.settled.mutationId].digest);
  assert.equal(receipt.lifecycle.reserved.runnerMs, 3_720_999);
  const route = Object.values(saved.state.nativeCI).find(row => row.replacement);
  assert.equal(route.replacement.mutationId, "first-main-replacement:" + f.ticket.id);
  assert.deepEqual(route.attempts, {});
  assert.deepEqual(saved.state.nativeMerges, f.state.nativeMerges);
  assert.ok(scopedLifecycles(saved, staged, false).has(route.lifecycleId));

  assert.equal((await ci.bindNativeCI({ store, api, runId: "700", runAttempt: 1 })).ok, true);
  const callbacks = [];
  const inspect = ({ readWaitingJob, claimAvailable, claim, verify, approve, scope, inspectOnly }) => {
    const observed = async () => {
      if (!(await readWaitingJob())) return null;
      const proof = await verify({ deployment: { id: 733, sha: replacement.head, environment: envName, creator: bot },
        statusId: 735 });
      return proof && { ...proof, authorizationSource: "github-rest", deploymentStatusId: 735 };
    };
    return (async () => {
      const proof = await observed();
      if (inspectOnly) return { status: proof && await claimAvailable(proof) ? 200 : 503 };
      if (!proof || !(await claim(proof)) || !(await observed())) return { status: 503 };
      await approve(scope.runPath + "/deployment_protection_rule", { environment_name: envName, state: "approved" });
      return { status: 204 };
    })();
  };
  const approve = (checkMainCost, inspectOnly) => ci.approveWaitingNativeCI({
    api, store, runId: "700", role: "ci-verify", approveWaitingProtection: inspect, checkMainCost, inspectOnly,
    requestApproval: async (path, body) => callbacks.push({ path, body }),
  });
  assert.equal((await approve(() => false, true)).status, 503);
  ancestryValid = false;
  assert.equal((await approve(() => true, true)).status, 503);
  ancestryValid = true;
  assert.equal((await approve(() => true, true)).status, 200);
  assert.equal((await approve(() => true, false)).status, 204);
  assert.equal(callbacks.length, 1);
  const gateApi = { ...api, request(method, path) {
    assert.ok(!path.includes("/actions/variables/"), "CI runner cannot read repository variables by API");
    return api.request(method, path);
  } };
  const gate = (replacementVariables = values) => ci.authorizeNativeCI({ store, api: gateApi, context: {
    runId: "700", runAttempt: 1, workflowSha: replacement.head, candidateSha: replacement.head, replacementVariables,
  } });
  run.status = job.status = "in_progress";
  job.runner_id = 1;
  assert.equal((await gate()).ok, true);
  const { replacement: _replacement, ...priorPlan } = staged;
  const queued = { ...values, FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify({ ...priorPlan, version: 1 }) };
  assert.equal((await gate(queued)).ok, true, "approved reservation must survive a stale queue-time selector");
  assert.equal((await gate({ ...queued, FACTORY_ORDINARY_PICKUP_ENABLED: "true" })).ok, false);
  assert.equal((await gate({ ...values, FACTORY_DEPLOYMENT_HOLD: "false" })).ok, false);
  const approvalPath = "native-ci-protection/700-ci-verify.json";
  const approvedRead = store.readJson;
  const claimRead = t.mock.method(store, "readJson", async (...args) => {
    const data = await approvedRead(...args);
    return args[0] === approvalPath ? { ...data, selectorDigest: "a".repeat(64) } : data;
  });
  assert.equal((await gate(queued)).ok, false, "the quota claim must authorize the exact durable selector");
  claimRead.mock.restore();
  assert.equal((await gate(queued)).ok, true);
  job.id++;
  assert.equal((await gate()).ok, false);
  job.id--;
  f.terminal.mock.restore();
  f.squash.mock.mockImplementation(async proof => {
    assert.ok([api, gateApi].includes(proof.api));
    assert.equal(proof.item?.releaseSha, replacement.originalHead);
    assert.equal(proof.head, replacement.originalHead);
    return true;
  });
  const handoff = async () => verifyHandoff({ plan: staged, store, api, snapshot: await store.read(), head: replacement.head });
  assert.equal(await handoff(), null);
  run.status = job.status = "completed";
  run.conclusion = job.conclusion = "failure";
  job.started_at = "2026-12-07T16:00:00.000Z";
  job.completed_at = "2026-12-07T16:00:30.000Z";
  job.steps = [
    { number: 5, name: "Verify the live ledger before running candidate code", status: "completed", conclusion: "failure" },
    { number: 6, name: "Require current runner-time admission", status: "completed", conclusion: "skipped" },
    { number: 7, name: "Run actions/checkout@test", status: "completed", conclusion: "skipped" },
    { number: 32, name: "API and browser regression tests without cloud recording", status: "completed", conclusion: "skipped" },
  ];
  assert.equal((await ci.readFailedMainAdmissionJob({ api, runId: "700", head: replacement.head, jobId: job.id })).ok, true);
  job.steps[2].conclusion = "success";
  assert.equal((await ci.readFailedMainAdmissionJob({ api, runId: "700", head: replacement.head, jobId: job.id })).ok, false);
  run.conclusion = job.conclusion = "success";
  job.started_at = "2026-12-07T16:00:00.000Z";
  job.completed_at = "2026-12-07T16:05:00.000Z";
  job.steps = [
    "Verify the live ledger before running candidate code", "Require current runner-time admission",
    "Smoke-test actual discovery image and browser login without AI", "API and browser regression tests without cloud recording",
  ].map(name => ({ name, status: "completed", conclusion: "success" }));
  assert.equal((await ci.settleNativeCI({ api, store, runId: "700", runAttempt: 1 })).ok, true);
  const next = await handoff();
  assert.equal(next?.issue.number, 373);
  assert.equal(next?.mainRun, "700");
  const workerHandoff = async (overrides = {}) => verifyHandoff({ plan: staged, store, api: gateApi,
    snapshot: await store.read(), head: replacement.head, pickupVariables: { ...values, ...overrides } });
  assert.equal((await workerHandoff())?.issue.number, 373, "the funded runner does not have Variables REST read access");
  assert.equal(await workerHandoff({ FACTORY_DEPLOYMENT_HOLD: "false" }), null);
  assert.equal(await workerHandoff({ FACTORY_ORDINARY_PILOT_ISSUE: "372" }), null);

  const verified = await store.read();
  archived = structuredClone(verified.state);
  historicalRef = verified.ref;
  newMain = { sha: "6".repeat(40) };
  const continuation = async () => verifyHandoff({ plan: staged, store, api: gateApi,
    snapshot: await store.read(), head: newMain.sha, pickupVariables: values });
  const qualification = require("../factory/recovery-pr-qualification-main.cjs");
  let mainPassed = true;
  t.mock.method(qualification, "readPickupMaintenanceMain", async ({ head }) =>
    mainPassed && head === newMain.sha ? { head, pull: 397, runId: "711", runnerMs: 915_999 } : null);
  const continued = await continuation();
  assert.equal(continued?.issue.number, 373, "settled maintenance main can carry forward the old receipt");
  assert.equal(continued.mainRun, "700", "the original passing ticket CI remains the handoff receipt");
  assert.equal((await store.read()).ref, verified.ref, "the carry-forward never writes or debits a ledger entry");
  mainPassed = false;
  assert.equal(await continuation(), null);
  mainPassed = true;
  const outcome = archived.mutations["settle-" + ix.runnerGrantId(ix.routeKey(route.target), 1)];
  const originalDigest = outcome.digest;
  outcome.digest = "2".repeat(64);
  assert.equal(await continuation(), null);
  outcome.digest = originalDigest;
  newMain = null;

  job.steps[2].conclusion = "skipped";
  assert.equal(await handoff(), null);
  const settledState = (await store.read()).state;
  const prior = structuredClone(settledState.nativeCI);
  const priorKey = ix.routeKey(route.target);
  prior[priorKey].target.workflowBlob = ix.CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB;
  const retryHead = "7".repeat(40);
  const retryId = "lc-" + c.hash("release:" + retryHead);
  const retryTarget = { ...route.target, head: retryHead, workflowSha: retryHead };
  const retryKey = ix.routeKey(retryTarget);
  const retry = { lifecycleId: retryId, target: retryTarget, attempts: {}, replacement: {
    originalKey: route.replacement.originalKey, previousKey: priorKey, mutationId: "first-main-retry:" + f.ticket.id,
  } };
  const lifecycles = { ...settledState.lifecycleIndex, [retryId]: {} };
  assert.doesNotThrow(() => ix.validateIndex({ ...prior, [retryKey]: retry }, lifecycles));
  retry.replacement.previousKey = retry.replacement.originalKey;
  assert.throws(() => ix.validateIndex({ ...prior, [retryKey]: retry }, lifecycles), /Invalid native CI route/);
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
  const replacementApproval = { issue: 372, requireDeploymentHold: true, requireStaged: true,
    verifyPrimary: async staged => staged.predecessor === 372 };
  assert.equal(await offRunnerCISettingsMatch(read, replacementApproval), true);
  variables.FACTORY_ORDINARY_PILOT_ISSUE = "372";
  assert.equal(await offRunnerCISettingsMatch(read, replacementApproval), false);
  assert.equal(await offRunnerCISettingsMatch(read, { issue: 372, requireDeploymentHold: true }), true);
});

test("hosted triage and settlement are eligible while code and review still require their own qualification", t => {
  const { eligiblePhase, scopedLifecycles } = require("../factory/hosted-reserved-supervision.cjs");
  // The host reads regular roles from the JSON module and checks proof bytes on
  // disk. Model an empty registry in both views, independent of the live release.
  const fs = require("node:fs");
  const file = require.resolve("../factory/runtime-capabilities.json");
  const registry = require(file);
  const original = registry.records;
  const read = fs.readFileSync;
  t.after(() => { registry.records = original; });
  registry.records = [];
  t.mock.method(fs, "readFileSync", (path, ...args) =>
    path === file ? JSON.stringify(registry) : read(path, ...args)
  );
  const lifecycle = { issue: 373, criteriaHash: after, policyId: before };
  assert.equal(eligiblePhase(lifecycle, "triage", now), true);
  for (const phase of ["code", "review"]) assert.equal(eligiblePhase(lifecycle, phase, now), false);
  const { controllerVersion, sdkLockDigest } = require("../factory/runtime-authority.cjs");
  const { hash } = require("../factory/lifecycle-contract.cjs");
  const { heldCodeQueuedReason } = require("../factory/pilot-runtime-scope.cjs");
  const identity = { version: 2, verified: true, controllerVersion: controllerVersion(), sdkLockDigest: sdkLockDigest() };
  for (const roles of [["code"], ["review"], ["code", "review"]]) {
    const proof = { ...identity, roles };
    registry.records = [{ digest: hash(proof), proof }];
    for (const phase of ["code", "review"]) {
      assert.equal(eligiblePhase(lifecycle, phase, now), roles.includes(phase));
      assert.equal(eligiblePhase({ ...lifecycle, reason: heldCodeQueuedReason }, phase, now), false);
    }
    registry.records[0].digest = "0".repeat(64);
    for (const phase of roles) assert.equal(eligiblePhase(lifecycle, phase, now), false);
  }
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
  const { triageRunway, handoffTriageRunway } = require("../factory/ordinary-handoff.cjs");
  const { profile } = require("../factory/resource-policy.cjs").selectProfile("ticket");
  const expiry = Date.parse(plan.expiresAt);
  const lifecycle = { runnerBudget: { profile } };
  assert.equal(triageRunway(profile, expiry - 2402997, expiry), true);
  assert.equal(triageRunway(profile, expiry - 2402996, expiry), false);
  assert.equal(triageRunway(profile, expiry, expiry), false);
  assert.equal(handoffTriageRunway(plan, lifecycle, expiry - 2402997, expiry + 1), true);
  assert.equal(handoffTriageRunway(plan, lifecycle, expiry - 2402997, expiry - 1), false);
  assert.equal(handoffTriageRunway(plan, lifecycle, expiry - 2402996, expiry + 1), false);
});
