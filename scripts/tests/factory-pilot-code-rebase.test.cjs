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
