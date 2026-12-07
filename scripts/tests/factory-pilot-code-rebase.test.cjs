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
    provider,
    snapshot,
    archived,
    input: { api, store, issue: issue.number },
  };
}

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
