const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const authority = require("../factory/runtime-authority.cjs");
const { ROOT } = require("../factory/github.cjs");
const { receiverIdentity } = require("../factory/metered-completion-contract.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const { CI_WORKFLOW, CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
const { preparePilotCodeRebase, readPilotCodeRebase } = require("../factory/pilot-code-rebase.cjs");

function fixture(t) {
  const head = "a".repeat(40);
  const priorHead = "b".repeat(40);
  const ref = "c".repeat(40);
  const stageGrantId = "pickup:" + "d".repeat(64);
  const issue = {
    number: 372,
    state: "open",
    labels: [{ name: "factory-ready" }],
    title: "Keep the selected filters",
    body: "Use the existing ranges",
    created_at: "2026-12-06T16:00:00Z",
    user: { id: 101267861, login: "haideearus", type: "User" },
  };
  const permit = {
    priorHead,
    stageGrantId,
    stageRunId: "47699779059",
    stageActualMs: 602999,
    stageTerminalDigest: "e".repeat(64),
    completionRunId: "47701000666",
    completionActualMs: 25999,
    completionTerminalDigest: "f".repeat(64),
    stopReceiptDigest: "0".repeat(64),
  };
  const sourceKey = "issue:" + issue.number;
  const id = "lc-" + c.hash(sourceKey);
  const old = {
    head: priorHead,
    workflowSha: priorHead,
    workflowPath: STAGE_WORKFLOW,
    requestKey: stageGrantId,
  };
  const receive = receiverIdentity(old);
  const grant = (phase, identity, runId, actualRunnerMs, terminalDigest) => ({
    phase,
    identity,
    run: { ...identity, runId, runAttempt: 1 },
    actualRunnerMs,
    terminalDigest,
    status: "settled",
  });
  const lifecycle = {
    id,
    kind: "ticket",
    sourceKey,
    issue: issue.number,
    criteriaHash: criteriaHash(issue),
    policyId: "1".repeat(64),
    head: priorHead,
    phase: "code",
    legacy: null,
    status: "queued",
    reason: "OWNER_STOP",
    reserved: { runnerMs: 0 },
    consumed: { runnerMs: 688995 },
    runnerBudget: {
      profile: { firstMainReserveMs: 1 },
      grants: {
        [stageGrantId]: grant(
          "code",
          old,
          permit.stageRunId,
          permit.stageActualMs,
          permit.stageTerminalDigest
        ),
        [receive.requestKey]: grant(
          "completion",
          receive,
          permit.completionRunId,
          permit.completionActualMs,
          permit.completionTerminalDigest
        ),
      },
    },
  };
  const stop = "stage-stop:" + c.hash([id, stageGrantId]);
  const pointer = {
    lifecycleId: id,
    operation: "update",
    path: "mutations/" + c.hash(stop) + ".json",
    digest: permit.stopReceiptDigest,
  };
  const snapshot = {
    ref,
    legacy: false,
    state: {
      stopped: true,
      activeTickets: {},
      sources: { [sourceKey]: id },
      mutations: { [stop]: pointer, ["ordinary-admit:" + c.hash(sourceKey)]: {} },
    },
  };
  const archived = {
    mutationId: stop,
    operation: "update",
    lifecycle: structuredClone(lifecycle),
    interruption: {
      reason: "OWNER_STOP",
      grantId: stageGrantId,
      runId: permit.stageRunId,
      runAttempt: 1,
      conclusion: "failure",
    },
  };
  const repo = { full_name: "haideearus/cypress-realworld-app", id: 1453935262, private: false };
  const provider = {
    main: { name: "main", protected: true, commit: { sha: head } },
    compare: {
      status: "ahead",
      ahead_by: 2,
      behind_by: 0,
      base_commit: { sha: priorHead },
      merge_base_commit: { sha: priorHead },
    },
    run: {
      id: 1,
      run_attempt: 1,
      path: ".github/workflows/factory-ci.yml",
      head_sha: head,
      head_branch: "main",
      event: "push",
      repository: repo,
      head_repository: repo,
      status: "completed",
      conclusion: "success",
    },
    workflow: { type: "file", path: CI_WORKFLOW, sha: CI_WORKFLOW_BLOB },
    issue,
  };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      switch (path) {
        case ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + head:
          return provider.workflow;
        case ROOT + "/branches/main":
          return provider.main;
        case ROOT + "/issues/372":
          return provider.issue;
        case ROOT + "/actions/variables/FACTORY_ACTIVITY_ISSUE_NUMBER":
          return { name: "FACTORY_ACTIVITY_ISSUE_NUMBER", value: "1" };
        case ROOT + "/compare/" + priorHead + "..." + head:
          return provider.compare;
        case ROOT + "/actions/runs/1/attempts/1":
          return provider.run;
        default:
          throw Error("Unexpected route");
      }
    },
    async readPage(path) {
      const runs =
        ROOT +
        "/actions/workflows/factory-ci.yml/runs?branch=main&event=push&status=success&head_sha=" +
        head +
        "&per_page=100";
      if (path === runs)
        return { value: { total_count: 1, workflow_runs: [provider.run] }, link: null };
      assert.equal(path, ROOT + "/actions/runs/1/attempts/1/jobs?per_page=100");
      return {
        value: {
          total_count: 1,
          jobs: [{ name: "verify", head_sha: head, conclusion: "success" }],
        },
        link: null,
      };
    },
  };
  const store = {
    async read() {
      return snapshot;
    },
    async load(lifecycleId, view) {
      assert.equal(lifecycleId, id);
      assert.equal(view.ref, snapshot.ref);
      return { lifecycle };
    },
    async readJson(path, at, digest) {
      assert.equal(path, pointer.path);
      assert.equal(at, snapshot.ref);
      assert.equal(digest, pointer.digest);
      return archived;
    },
    now: () => 1,
  };
  t.mock.method(authority, "installedPilotCapability", (phase, scope) =>
    phase === "code" &&
    scope.issue === issue.number &&
    scope.policyId === lifecycle.policyId &&
    scope.criteriaHash === lifecycle.criteriaHash
      ? { scope: { codeContinuation: permit } }
      : null
  );
  return {
    api,
    store,
    head,
    issue,
    lifecycle,
    permit,
    provider,
    snapshot,
    archived,
    input: { api, store, issue: issue.number },
  };
}

function heldFixture(t) {
  const x = fixture(t);
  const { lifecycle, permit, snapshot } = x;
  const priorId = "pickup:" + "1".repeat(64);
  const priorIdentity = { workflowPath: STAGE_WORKFLOW, workflowSha: "2".repeat(40),
    head: "2".repeat(40), requestKey: priorId };
  const priorCompanion = receiverIdentity(priorIdentity);
  const grants = lifecycle.runnerBudget.grants;
  const stage = grants[permit.stageGrantId];
  const companion = receiverIdentity(stage.identity);
  permit.stageRunId = "47800690449";
  permit.stageActualMs = 603999;
  stage.run.runId = permit.stageRunId;
  stage.actualRunnerMs = permit.stageActualMs;
  permit.completionRunId = "47802863930";
  permit.completionActualMs = 23999;
  grants[companion.requestKey].run.runId = permit.completionRunId;
  grants[companion.requestKey].actualRunnerMs = permit.completionActualMs;
  grants[priorId] = { phase: "code", identity: priorIdentity,
    run: { ...priorIdentity, runId: "47699779050", runAttempt: 1 }, status: "settled",
    actualRunnerMs: 602999, terminalDigest: "3".repeat(64), tokenEvents: { verified: { count: 6 } } };
  grants[priorCompanion.requestKey] = { phase: "completion", identity: priorCompanion,
    run: { ...priorCompanion, runId: "47701000660", runAttempt: 1 }, status: "settled",
    actualRunnerMs: 25999, terminalDigest: "4".repeat(64), tokenEvents: {} };
  const triageId = "pickup:" + "a".repeat(64);
  const triage = { ...priorIdentity, requestKey: triageId };
  grants[triageId] = { phase: "triage", identity: triage,
    run: { ...triage, runId: "47695000000", runAttempt: 1 }, status: "settled",
    actualRunnerMs: 59997, terminalDigest: "a".repeat(64), tokenEvents: {} };
  lifecycle.status = "held-evidence";
  lifecycle.reason = "HOLD_ORDINARY_CODE_OUTCOME";
  lifecycle.consumed.runnerMs = 1316993;
  lifecycle.approved = { runnerMs: 19700979 };
  lifecycle.nextEligibleAt = null;
  delete permit.stopReceiptDigest;
  Object.assign(permit, {
    kind: "held-outcome",
    historyDigest: c.hash(grants),
    consumedRunnerMs: lifecycle.consumed.runnerMs,
    stageReleaseDigest: "5".repeat(64),
    completionSettleDigest: "6".repeat(64),
  });
  const releaseId = "stage-release:" + c.hash(permit.stageGrantId);
  const settleId = "completion-settle:" + c.hash(companion.requestKey);
  const released = structuredClone(lifecycle);
  released.consumed.runnerMs -= permit.completionActualMs;
  released.runnerBudget.grants[companion.requestKey].status = "reserved";
  const receipts = {
    [releaseId]: { mutationId: releaseId, operation: "update", lifecycle: released,
      completion: { outcome: "failed", grantId: permit.stageGrantId, runId: permit.stageRunId, runAttempt: 1,
        outcomeDigest: "7".repeat(64), effectDigest: c.hash({ kind: "no-publication", head: lifecycle.head }) } },
    [settleId]: { mutationId: settleId, operation: "update", lifecycle: structuredClone(lifecycle),
      intentDigest: "8".repeat(64) },
  };
  for (const [id, digest] of [[releaseId, permit.stageReleaseDigest], [settleId, permit.completionSettleDigest]]) {
    snapshot.state.mutations[id] = { lifecycleId: lifecycle.id, operation: "update",
      path: "mutations/" + c.hash(id) + ".json", digest };
  }
  x.store.readJson = async (path, at, digest) => {
    assert.equal(at, snapshot.ref);
    const key = Object.keys(receipts).find(id => snapshot.state.mutations[id]?.path === path);
    assert.ok(key);
    assert.equal(snapshot.state.mutations[key].digest, digest);
    return receipts[key];
  };
  return { ...x, releaseId, settleId, receipts };
}

function watchdogFixture(t) {
  const x = heldFixture(t);
  const { lifecycle, permit, receipts, releaseId, settleId } = x;
  const { progressFingerprint } = require("../factory/lifecycle-recovery.cjs");
  const stage = lifecycle.runnerBudget.grants[permit.stageGrantId];
  const companion = receiverIdentity(stage.identity);
  const workflowBlob = "a".repeat(40);
  permit.kind = "watchdog-timeout";
  permit.timeoutOutcomeDigest = receipts[releaseId].completion.outcomeDigest;
  permit.seedDigest = "25fa00df23b47519b4b64cf9e614fea635d8498315f2e766c2eefccced4db85c";
  const errorCode = "CODE_RUNNER_TIMEOUT";
  lifecycle.status = "queued";
  lifecycle.reason = "STAGE_RETRY_SCHEDULED";
  lifecycle.nextEligibleAt = "2026-12-07T19:31:03.129Z";
  lifecycle.stageFailure = {
    grantId: permit.stageGrantId, errorCode, evidenceDigest: permit.timeoutOutcomeDigest, workflowBlob,
    fingerprint: progressFingerprint({ phase: "code", head: lifecycle.head, criteria: lifecycle.criteriaHash,
      evidence: permit.timeoutOutcomeDigest, errorCode, workflowBlob }),
    deterministicFingerprint: null, delayTier: 0,
  };
  stage.terminalModelJobIds = ["123"];
  stage.tokenCoverage = "incomplete";
  stage.tokenEvents = { [c.hash("authenticated watchdog event")]: {
    digest: c.hash("receipt"), jobId: "123", sessionId: c.hash("sdk session"),
    kind: "snapshot", complete: false, values: { inputTokens: 12 },
  } };
  const receiver = lifecycle.runnerBudget.grants[companion.requestKey];
  receiver.runnerMs = 420999;
  permit.historyDigest = c.hash(lifecycle.runnerBudget.grants);
  const release = receipts[releaseId];
  release.lifecycle = structuredClone(lifecycle);
  release.lifecycle.consumed.runnerMs -= permit.completionActualMs;
  release.lifecycle.reserved.runnerMs = receiver.runnerMs;
  release.lifecycle.runnerBudget.grants[companion.requestKey] = {
    ...receiver, status: "reserved", actualRunnerMs: null, terminalDigest: null,
    tokenCoverage: null, terminalModelJobIds: null, tokenEvents: {},
  };
  release.intentDigest = c.hash({ mutationId: releaseId,
    outcomeDigest: release.completion.outcomeDigest, effectDigest: release.completion.effectDigest });
  receipts[settleId].lifecycle = structuredClone(lifecycle);
  return x;
}

test("an authenticated queued watchdog rebase preserves its wait, partial usage and one-use grant", async t => {
  const x = watchdogFixture(t);
  const result = await preparePilotCodeRebase(x.input);
  assert.equal(result.ok, true, result.reason);
  const proof = readPilotCodeRebase(result.proof, x.store);
  assert.deepEqual(proof.lifecycle, { ...x.lifecycle, head: x.head, reason: "PILOT_CODE_CONTINUATION" });
  await proof.check();
  x.snapshot.state.mutations[proof.mutationId] = { lifecycleId: x.lifecycle.id, operation: "update",
    path: "mutations/" + c.hash(proof.mutationId) + ".json", digest: "9".repeat(64) };
  assert.equal((await preparePilotCodeRebase(x.input)).ok, false);
  const { heldCodePickupGrant } = require("../factory/pilot-stage.cjs");
  const due = Date.parse(x.lifecycle.nextEligibleAt);
  assert.equal(heldCodePickupGrant(x.snapshot.state, proof.lifecycle, x.head, due - 1), null);
  const next = heldCodePickupGrant(x.snapshot.state, proof.lifecycle, x.head, due);
  assert.match(next, /^pickup:[a-f0-9]{64}$/);
  proof.lifecycle.runnerBudget.grants[next] = { status: "settled", phase: "code" };
  assert.equal(heldCodePickupGrant(x.snapshot.state, proof.lifecycle, x.head, due), null);
});

test("watchdog continuation rejects wrong timeout, missing receipts, uncleared slots and stale sources", async t => {
  const cases = {
    "wrong queued reason": x => { x.lifecycle.reason = "OWNER_STOP"; },
    "different failure code": x => { x.lifecycle.stageFailure.errorCode = "CHECK_FAILED"; },
    "different archived evidence": x => { x.receipts[x.releaseId].completion.outcomeDigest = "9".repeat(64); },
    "different archived failure": x => { x.receipts[x.releaseId].lifecycle.stageFailure.grantId = "other"; },
    "unbound seed": x => { delete x.permit.seedDigest; },
    "missing release": x => { delete x.snapshot.state.mutations[x.releaseId]; },
    "missing companion settlement": x => { delete x.snapshot.state.mutations[x.settleId]; },
    "unreleased companion": x => { x.snapshot.state.meteredCompletion = { grantId: "still-reserved" }; },
    "changed token journal": x => { x.lifecycle.runnerBudget.grants[x.permit.stageGrantId].tokenEvents = {}; },
    "changed consumed time": x => { x.lifecycle.consumed.runnerMs++; },
    "not stopped": x => { x.snapshot.state.stopped = false; },
    "stale issue": x => { x.provider.issue = { ...x.issue, body: "Changed criteria" }; },
    "stale main": x => { x.provider.main.commit.sha = "2".repeat(40); },
  };
  for (const [label, change] of Object.entries(cases)) await t.test(label, async sub => {
    const x = watchdogFixture(sub);
    change(x);
    assert.deepEqual(await preparePilotCodeRebase(x.input), { ok: false, reason: "HOLD_PILOT_CODE_REBASE" });
  });
});

test("the stock stopped ledger CAS keeps the watchdog's settled debits and partial token journal", async t => {
  const { setup } = require("./helpers/lifecycle-fixture.cjs");
  const resource = require("../factory/resource-policy.cjs");
  const x = watchdogFixture(t);
  const { lifecycle: before, permit, receipts, releaseId, settleId } = x;
  const { store } = await setup({ now: () => Date.parse("2026-12-07T20:00:00.000Z") });
  const snapshot = await store.read();
  const profile = resource.selectProfile("ticket").profile;
  const companion = receiverIdentity(before.runnerBudget.grants[permit.stageGrantId].identity);
  const restored = row => {
    row.policyId = c.hash(profile);
    row.runnerBudget.profile = profile;
    row.approved = { ...c.zero(), runnerMs: profile.totalRunnerMs };
    row.reviewReserve = { ...c.zero(), runnerMs: profile.reviewReserveMs };
    row.reserved = { ...c.zero(), runnerMs: row.reserved.runnerMs };
    row.consumed = { ...c.zero(), runnerMs: row.consumed.runnerMs, inputTokens: 12 };
    row.amendments = [];
    for (const [id, grant] of Object.entries(row.runnerBudget.grants)) {
      grant.runnerMs = resource.stageRunnerMs(row, grant.phase);
      grant.drawnReviewMs = 0;
      if (id === permit.stageGrantId || grant.status === "reserved") continue;
      grant.terminalModelJobIds = grant.phase === "code" ? ["122"] : [];
      grant.tokenCoverage = grant.phase === "code" ? "none" : "not-applicable";
      grant.tokenEvents = {};
    }
    c.validateLifecycle(row);
  };
  restored(before);
  restored(receipts[releaseId].lifecycle);
  receipts[settleId].lifecycle = structuredClone(before);
  assert.equal(receipts[releaseId].lifecycle.runnerBudget.grants[companion.requestKey].status, "reserved");
  permit.historyDigest = c.hash(before.runnerBudget.grants);

  const path = "lifecycles/" + before.id + ".json";
  const admission = "ordinary-admit:" + c.hash(before.sourceKey);
  const files = { [path]: c.json(before) };
  const pointers = {};
  for (const [id, row] of Object.entries({ ...receipts,
    [admission]: { mutationId: admission, operation: "admit", lifecycle: before },
  })) {
    const receiptPath = "mutations/" + c.hash(id) + ".json";
    files[receiptPath] = c.json(row);
    pointers[id] = { lifecycleId: before.id, operation: row.operation, path: receiptPath, digest: c.hash(files[receiptPath]) };
  }
  permit.stageReleaseDigest = pointers[releaseId].digest;
  permit.completionSettleDigest = pointers[settleId].digest;
  const originalRef = await store.save({ ...snapshot.state, lifecycleIndex: {
    ...snapshot.state.lifecycleIndex, [before.id]: { path, digest: c.hash(files[path]) },
  }, sources: { ...snapshot.state.sources, [before.sourceKey]: before.id },
  mutations: { ...snapshot.state.mutations, ...pointers } }, files, snapshot.ref);

  const proof = await preparePilotCodeRebase({ ...x.input, store });
  assert.equal(proof.ok, true, proof.reason);
  assert.equal(proof.recordedAt, originalRef);
  const landed = await store.recordPilotCodeRebase(proof.proof);
  assert.equal(landed.ok, true, landed.reason);
  const after = await store.load(before.id);
  assert.equal(after.ref, landed.ref);
  assert.deepEqual(after.lifecycle, { ...before, head: x.head, reason: "PILOT_CODE_CONTINUATION" });
  assert.equal(after.lifecycle.approved.runnerMs, 19700979);
  const current = await store.read();
  assert.equal(current.state.stopped, true);
  assert.deepEqual(current.state.activeTickets, {});
  await assert.rejects(store.recordPilotCodeRebase(proof.proof), { code: "REF_CONFLICT" });
  assert.equal((await preparePilotCodeRebase({ ...x.input, store })).ok, false);

  const { firstPassStage, heldCodePickupGrant } = require("../factory/pilot-stage.cjs");
  const active = { ...current.state, stopped: false };
  const due = Date.parse(after.lifecycle.nextEligibleAt);
  const grantId = heldCodePickupGrant(active, after.lifecycle, x.head, due);
  assert.match(grantId, /^pickup:[a-f0-9]{64}$/);
  const identity = { workflowPath: STAGE_WORKFLOW, head: x.head, workflowSha: x.head, requestKey: grantId };
  const reserved = resource.reserveStage({ lifecycle: after.lifecycle, phase: "code", grantId, identity });
  assert.equal(reserved.decision.ok, true);
  const stage = { checkpoint: "preview", state: active, lifecycle: after.lifecycle, grant: reserved.grant,
    env: { FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true",
      FACTORY_ORDINARY_PICKUP_ENABLED: "false", FACTORY_ORDINARY_PILOT_ISSUE: "372" }, controllerSha: x.head };
  assert.equal(firstPassStage({ ...stage, now: due - 1 }), null);
  assert.equal(firstPassStage({ ...stage, now: due })?.scope.codeContinuation.seedDigest, permit.seedDigest);
});

test("held code rebases with two terminal predecessors and the exact companion settlement", async (t) => {
  const x = heldFixture(t);
  const result = await preparePilotCodeRebase(x.input);
  assert.equal(result.ok, true);
  const proof = readPilotCodeRebase(result.proof, x.store);
  assert.deepEqual(proof.lifecycle, { ...x.lifecycle, head: x.head, status: "queued",
    reason: "PILOT_CODE_CONTINUATION" });
  await proof.check();
  const { heldCodePickupGrant, matchesCodeContinuation } = require("../factory/pilot-stage.cjs");
  assert.equal(typeof heldCodePickupGrant, "function");
  x.snapshot.state.mutations[proof.mutationId] = { lifecycleId: x.lifecycle.id, operation: "update",
    path: "mutations/" + c.hash(proof.mutationId) + ".json", digest: "9".repeat(64) };
  const next = heldCodePickupGrant(x.snapshot.state, proof.lifecycle, x.head, x.store.now());
  assert.match(next, /^pickup:[a-f0-9]{64}$/);
  assert.equal(heldCodePickupGrant(x.snapshot.state, proof.lifecycle, x.head, x.store.now()), next);
  assert.equal(matchesCodeContinuation({ state: x.snapshot.state, lifecycle: proof.lifecycle,
    permit: x.permit, successorId: next }), true);
  assert.equal(heldCodePickupGrant(x.snapshot.state, { ...proof.lifecycle, head: x.lifecycle.head },
    x.lifecycle.head, x.store.now()), null);
});

test("held continuation rejects altered grants, missing settlement, forged publication state, and an older predecessor", async (t) => {
  for (const change of [
    x => { x.lifecycle.consumed.runnerMs -= 1; },
    x => { x.receipts[x.releaseId].completion.effectDigest = "0".repeat(64); },
    x => { delete x.snapshot.state.mutations[x.settleId]; },
    x => { x.snapshot.state.nativeCI = { candidate: { lifecycleId: x.lifecycle.id, publication: {} } }; },
    x => { x.receipts[x.settleId].lifecycle.runnerBudget.grants = {}; },
  ]) await t.test("invalid held predicate", async (sub) => {
    const x = heldFixture(sub);
    change(x);
    assert.deepEqual(await preparePilotCodeRebase(x.input), { ok: false, reason: "HOLD_PILOT_CODE_REBASE" });
  });
});

test("the stock store protects the explicit held-code transition and carries the complete 1316993ms debit", async (t) => {
  const x = heldFixture(t);
  const resource = require("../factory/resource-policy.cjs");
  const { setup } = require("./helpers/lifecycle-fixture.cjs");
  const { store } = await setup({ now: x.store.now });
  const original = (await store.read()).state;
  const { lifecycle: before, snapshot, permit } = x;
  const profile = resource.selectProfile("ticket").profile;
  before.policyId = c.hash(profile);
  before.runnerBudget.profile = profile;
  before.approved = { ...c.zero(), runnerMs: profile.totalRunnerMs };
  before.reviewReserve = { ...c.zero(), runnerMs: profile.reviewReserveMs };
  before.reserved = c.zero();
  before.consumed = { ...c.zero(), runnerMs: 1316993 };
  before.amendments = [];
  for (const grant of Object.values(before.runnerBudget.grants)) Object.assign(grant, {
    runnerMs: resource.stageRunnerMs(before, grant.phase), drawnReviewMs: 0,
    terminalModelJobIds: grant.phase === "code" ? ["123"] : [],
    tokenEvents: {}, tokenCoverage: grant.phase === "code" ? "none" : "not-applicable",
  });
  permit.historyDigest = c.hash(before.runnerBudget.grants);
  for (const row of Object.values(x.receipts)) row.lifecycle = structuredClone(before);
  const id = before.id;
  const admission = "ordinary-admit:" + c.hash(before.sourceKey);
  Object.assign(snapshot.state, {
    version: 3, repository: original.repository, migration: original.migration,
    lifecycleIndex: { [id]: { path: "lifecycles/" + id + ".json", digest: c.hash(c.json(before)) } },
  });
  snapshot.state.mutations[admission] = { lifecycleId: id, operation: "admit",
    path: "mutations/" + c.hash(admission) + ".json", digest: "9".repeat(64) };
  t.mock.method(store, "read", x.store.read);
  t.mock.method(store, "load", x.store.load);
  t.mock.method(store, "readJson", x.store.readJson);
  let saved;
  t.mock.method(store, "save", async (state, files, parent, { beforeRef }) => {
    assert.equal(parent, snapshot.ref);
    await beforeRef();
    saved = { state, files };
    return "8".repeat(40);
  });
  await assert.rejects(store.mutateLifecycle({ expectedRef: snapshot.ref, id, mutationId: "unproven-queue" },
    () => ({ lifecycle: { ...before, status: "queued", reason: null } })), { code: "HOLD_PILOT_CODE_REBASE" });
  const approved = await preparePilotCodeRebase({ ...x.input, store });
  assert.equal(approved.ok, true);
  assert.deepEqual(await store.recordPilotCodeRebase(approved.proof), { ok: true, ref: "8".repeat(40) });
  assert.deepEqual(JSON.parse(saved.files["lifecycles/" + id + ".json"]),
    { ...before, head: x.head, status: "queued", reason: "PILOT_CODE_CONTINUATION" });
  assert.equal(saved.state.stopped, true);
  assert.deepEqual(saved.state.activeTickets, {});
  const running = Object.assign(before, { head: x.head, status: "running", reason: "PILOT_CODE_CONTINUATION" });
  snapshot.state.stopped = false;
  snapshot.state.activeTickets[id] = { lifecycleId: id };
  await assert.rejects(store.mutateLifecycle({ expectedRef: snapshot.ref, id, mutationId: "clear-live-code-marker" },
    () => ({ lifecycle: { ...running, reason: null } })), { code: "HOLD_PILOT_CODE_REBASE" });
});

test("prepared rebase leaves the ledger idle and changes only the head under current proof", async (t) => {
  const x = fixture(t);
  const result = await preparePilotCodeRebase(x.input);
  assert.equal(result.ok, true);
  const proof = readPilotCodeRebase(result.proof, x.store);
  assert.equal(proof.expectedRef, x.snapshot.ref);
  assert.deepEqual(proof.lifecycle, { ...x.lifecycle, head: x.head });
  assert.equal(readPilotCodeRebase(result.proof, {}), null);
  await proof.check();
  x.provider.main.commit.sha = "2".repeat(40);
  await assert.rejects(proof.check(), { code: "HOLD_PILOT_CODE_REBASE" });
});

test("the real bound scoped-code owner cannot hop phases, drop the marker, or change its active source", async () => {
  const { setup, lifecycle } = require("./helpers/lifecycle-fixture.cjs");
  const r = require("../factory/resource-policy.cjs");
  const { store } = await setup();
  const snapshot = await store.read();
  const queued = r.initializeRunnerBudget(lifecycle("issue:372"), r.selectProfile("ticket").profile);
  const grantId = "pickup:" + "1".repeat(64);
  const identity = { workflowPath: STAGE_WORKFLOW, head: queued.head, workflowSha: queued.head, requestKey: grantId };
  const reserved = r.reserveStage({ lifecycle: queued, phase: "code", grantId, identity });
  assert.equal(reserved.decision.ok, true);
  const bound = r.bindRunnerGrant(reserved.lifecycle, grantId, { ...identity, runId: "47800690449", runAttempt: 1 });
  const running = { ...bound, status: "running", reason: "PILOT_CODE_CONTINUATION" };
  const { id } = running;
  const owner = { lifecycleId: id, grantId, runId: "47800690449", runAttempt: 1,
    dispatch: { workflowId: "50", workflowBlob: "c".repeat(40), repositoryId: "1453935262",
      actorId: "356310548", nonce: "d".repeat(64), requestedAt: "2026-12-07T10:00:00.000Z" } };
  const path = "lifecycles/" + id + ".json";
  const file = c.json(running);
  const ref = await store.save({ ...snapshot.state, stopped: false, activeTickets: { [id]: owner },
    sources: { ...snapshot.state.sources, [running.sourceKey]: id },
    lifecycleIndex: { ...snapshot.state.lifecycleIndex, [id]: { path, digest: c.hash(file) } },
  }, { [path]: file }, snapshot.ref);
  const mutate = (name, change) => store.mutateLifecycle({ expectedRef: ref, id, mutationId: name },
    ({ lifecycle: row }) => ({ lifecycle: { ...row, ...change } }));
  for (const [name, change] of [
    ["phase-hop", { phase: "review" }],
    ["active-rehead", { head: "b".repeat(40) }],
    ["active-requeue", { status: "queued" }],
    ["active-delay", { nextEligibleAt: "2026-12-07T11:00:00.000Z" }],
    ["active-marker-remove", { reason: null }],
  ]) await assert.rejects(mutate(name, change), { code: "HOLD_PILOT_CODE_REBASE" });
  assert.equal((await store.read()).ref, ref);
  assert.deepEqual((await store.load(id)).lifecycle, running);

  const run = running.runnerBudget.grants[grantId].run;
  const terminalEvidence = {
    run, evidenceDigest: c.hash("terminal scoped code fixture"),
    jobs: running.runnerBudget.profile.jobs.code.map(({ key }, i) => ({
      ...run, key, jobId: String(71 + i), status: "completed", conclusion: "success",
      startedAt: "2026-12-07T10:01:00.000Z", completedAt: "2026-12-07T10:01:01.000Z",
    })),
  };
  const settled = r.settleGrant({ lifecycle: running, grantId, terminalEvidence });
  assert.equal(settled.settled, true);
  await store.mutateLifecycle({ expectedRef: ref, id, mutationId: "scoped-terminal-timing" },
    () => ({ lifecycle: settled.lifecycle }));
  const { WORKFLOW: reviewWorkflow, WORKFLOW_BLOB: reviewBlob } = require("../factory/initial-review-check.cjs");
  const nativeHead = "b".repeat(40);
  const api = { async request(method, path) {
    assert.equal(method, "GET");
    if (path === ROOT + "/git/ref/heads/main") return { object: { sha: running.head } };
    if (path === ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + running.head)
      return { type: "file", path: CI_WORKFLOW, sha: CI_WORKFLOW_BLOB };
    if ([running.head, nativeHead].some(head => path === ROOT + "/contents/" + reviewWorkflow + "?ref=" + head))
      return { type: "file", path: reviewWorkflow, sha: reviewBlob };
    throw Error("Unexpected publication provider read " + path);
  } };
  const native = await require("../factory/ci-admission.cjs").reserveExpectedCI({
    api, store, lifecycleId: id, expectedHead: running.head, owner,
    target: { event: "pull_request", head: nativeHead, headBranch: "agent/factory-372",
      pullRequest: null, repositoryId: owner.dispatch.repositoryId, actorId: owner.dispatch.actorId,
      workflowSha: running.head, workflowBlob: CI_WORKFLOW_BLOB },
  });
  assert.equal(native.ok, true, native.reason);
  const published = await store.load(id);
  assert.equal(published.lifecycle.head, nativeHead);
  assert.equal(published.lifecycle.reason, "PILOT_CODE_CONTINUATION");
  const finished = await require("../factory/lifecycle-engine.cjs").releaseSlot({
    store, owner, terminalEvidence, expectedRef: published.ref, effectsReconciled: true, outcome: "passed",
    completion: { grantId, runId: run.runId, runAttempt: 1, outcome: "passed",
      outcomeDigest: c.hash("scoped fixture outcome"), effectDigest: c.hash("scoped fixture effect") },
  });
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "ci");
  assert.deepEqual((await store.read()).state.activeTickets, {});
  await assert.rejects(store.mutateLifecycle({ expectedRef: finished.ref, id, mutationId: "mint-in-ci" },
    ({ lifecycle: row }) => ({ lifecycle: { ...row, reason: "PILOT_CODE_CONTINUATION" } })),
  { code: "HOLD_PILOT_CODE_REBASE" });
});

test("rebase holds on a running ledger, source drift, incorrect ancestry, missing terminal or failed first-main", async (t) => {
  for (const [label, change] of [
    [
      "running ledger",
      (x) => {
        x.snapshot.state.stopped = false;
      },
    ],
    [
      "changed criteria",
      (x) => {
        x.issue.title += " today";
      },
    ],
    [
      "unrelated head",
      (x) => {
        x.provider.compare.merge_base_commit.sha = "2".repeat(40);
      },
    ],
    [
      "different stopped attempt",
      (x) => {
        x.archived.interruption.conclusion = "success";
      },
    ],
    [
      "first-main failed",
      (x) => {
        x.provider.run.conclusion = "failure";
      },
    ],
    [
      "wrong CI definition",
      (x) => {
        x.provider.workflow.sha = "2".repeat(40);
      },
    ],
    [
      "main rerun",
      (x) => {
        x.provider.run.run_attempt = 2;
      },
    ],
  ]) {
    await t.test(label, async (t) => {
      const x = fixture(t);
      change(x);
      assert.deepEqual(await preparePilotCodeRebase(x.input), {
        ok: false,
        reason: "HOLD_PILOT_CODE_REBASE",
      });
    });
  }
});

test("the stock store commits only the protected head change and compares the same stopped ref", async (t) => {
  const x = fixture(t);
  const resources = require("../factory/resource-policy.cjs");
  const { setup } = require("./helpers/lifecycle-fixture.cjs");
  const { store } = await setup({ now: x.store.now });
  const original = (await store.read()).state;
  const { lifecycle, snapshot } = x;
  const profile = resources.selectProfile("ticket").profile;
  lifecycle.policyId = c.hash(profile);
  lifecycle.runnerBudget.profile = profile;
  lifecycle.approved = { ...c.zero(), runnerMs: profile.totalRunnerMs };
  lifecycle.reviewReserve = { ...c.zero(), runnerMs: profile.reviewReserveMs };
  lifecycle.reserved = c.zero();
  lifecycle.consumed = { ...c.zero(), runnerMs: 628998 };
  lifecycle.nextEligibleAt = null;
  lifecycle.amendments = [];
  for (const grant of Object.values(lifecycle.runnerBudget.grants)) {
    grant.runnerMs = resources.stageRunnerMs(lifecycle, grant.phase);
    grant.drawnReviewMs = 0;
    grant.terminalModelJobIds = grant.phase === "code" ? ["123"] : [];
    grant.tokenEvents = {};
    grant.tokenCoverage = grant.phase === "code" ? "none" : "not-applicable";
  }
  x.archived.lifecycle = structuredClone(lifecycle);
  const id = lifecycle.id;
  const admission = "ordinary-admit:" + c.hash(lifecycle.sourceKey);
  Object.assign(snapshot.state, {
    version: 3,
    repository: original.repository,
    migration: original.migration,
    lifecycleIndex: {
      [id]: { path: "lifecycles/" + id + ".json", digest: c.hash(c.json(lifecycle)) },
    },
    mutations: {
      ...snapshot.state.mutations,
      [admission]: {
        lifecycleId: id,
        operation: "admit",
        path: "mutations/" + c.hash(admission) + ".json",
        digest: "9".repeat(64),
      },
    },
  });
  let saved;
  t.mock.method(store, "read", x.store.read);
  t.mock.method(store, "load", x.store.load);
  t.mock.method(store, "readJson", x.store.readJson);
  t.mock.method(store, "save", async (state, files, parent, { beforeRef }) => {
    assert.equal(parent, snapshot.ref);
    await beforeRef();
    saved = { state, files };
    return "8".repeat(40);
  });
  assert.deepEqual(await store.recordPilotCodeRebase({}), {
    ok: false,
    reason: "HOLD_PILOT_CODE_REBASE",
  });
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: snapshot.ref, id, mutationId: "unprotected-code-head" },
      ({ lifecycle: before }) => ({ lifecycle: { ...before, head: x.head } })
    ),
    { code: "HOLD_PILOT_CODE_REBASE" }
  );
  const approved = await preparePilotCodeRebase({ ...x.input, store });
  assert.equal(approved.ok, true);
  const proofView = readPilotCodeRebase(approved.proof, store);
  proofView.lifecycle.consumed.runnerMs = 0;
  assert.deepEqual(await store.recordPilotCodeRebase(approved.proof), {
    ok: true,
    ref: "8".repeat(40),
  });
  assert.deepEqual(JSON.parse(saved.files["lifecycles/" + id + ".json"]), {
    ...lifecycle,
    head: x.head,
  });
  assert.equal(saved.state.stopped, true);
  assert.deepEqual(saved.state.activeTickets, {});
  x.provider.main.commit.sha = "2".repeat(40);
  await assert.rejects(store.recordPilotCodeRebase(approved.proof), {
    code: "HOLD_PILOT_CODE_REBASE",
  });
});
