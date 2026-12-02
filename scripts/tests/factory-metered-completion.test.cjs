const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const e = require("../factory/lifecycle-engine.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY } = require("../factory/policy.cjs");

const sha = "a".repeat(40);
const receiver = ".github/workflows/factory-metered-completion.yml";
const identity = {
  head: sha,
  workflowSha: sha,
  workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
  requestKey: "worker-1",
};
const completionKey = "completion:" + c.hash(identity.requestKey);
const unit = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false });
const now = Date.parse("2026-12-01T10:00:00Z");

async function setup(totalRunnerMs = 900000) {
  const profile = {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs,
    reviewReserveMs: 61000,
    evidenceDigest: c.hash("fixture"),
    jobs: {
      code: [unit("stage")],
      ci: [unit("verify")],
      review: [unit("review")],
      merge: [unit("merge")],
      completion: [{ key: "complete", timeoutMinutes: 2, cleanupMs: 300999, recordsTokens: false }],
    },
  };
  const s = await f.setup({
    now: () => now,
    selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }),
  });
  const ticket = r.initializeRunnerBudget(f.lifecycle(), profile);
  await f.admit(s.store, ticket);
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: ticket.id, mutationId: "resume-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const claim = async ({ installed = true } = {}) => {
    const snapshot = await s.store.read();
    const tag = `refs/tags/factory-stage-${sha}`;
    const authority = {
      workflowId: "41",
      actorId: "601",
      repositoryId: "501",
      rulesetId: "77",
      workflowBlob: "b".repeat(40),
      policyId: ticket.policyId,
    };
    const api = {
      async request(method, path) {
        assert.equal(method, "GET");
        if (path === `${ROOT}/actions/workflows/41`)
          return { id: 41, path: receiver, state: "active" };
        if (path === `${ROOT}/contents/${receiver}?ref=${sha}`)
          return { type: "file", path: receiver, sha: authority.workflowBlob };
        if (path === `${ROOT}/git/ref/tags/factory-stage-${sha}`)
          return { ref: tag, object: { type: "commit", sha } };
        if (path === `${ROOT}/rulesets/77`)
          return {
            id: 77,
            source: REPOSITORY,
            source_type: "Repository",
            target: "tag",
            enforcement: "active",
            bypass_actors: [],
            conditions: { ref_name: { include: [tag], exclude: [] } },
            rules: [{ type: "update" }, { type: "deletion" }],
          };
        throw Error(`Unexpected fixture request ${path}`);
      },
    };
    return e.claimStage({
      store: s.store,
      api,
      ...(installed ? { completionAuthorityFor: () => authority } : {}),
      expectedRef: snapshot.ref,
      now,
      grantId: identity.requestKey,
      identity,
      env: {
        FACTORY_METERED_COMPLETION: "reserved",
        FACTORY_METERED_COMPLETION_ACTOR_ID: authority.actorId,
      },
      selection: e.selectNextStage({
        state: snapshot.state,
        queue: [ticket],
        now: new Date(now).toISOString(),
      }),
    });
  };
  return { ...s, ticket, claim };
}

test("claim atomically funds the exact receiver from the original lifecycle", async () => {
  const s = await setup();
  const got = await s.claim();
  assert.equal(got.ok, true, got.reason);
  const { state } = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.deepEqual(state.meteredCompletion, {
    lifecycleId: s.ticket.id,
    stageGrantId: identity.requestKey,
    grantId: completionKey,
    dispatch: null,
  });
  assert.equal(lifecycle.reserved.runnerMs, 61000 + 420999);
  assert.equal(lifecycle.reviewReserve.runnerMs, 61000);
  assert.deepEqual(lifecycle.runnerBudget.grants[completionKey].identity, {
    ...identity,
    workflowPath: receiver,
    requestKey: completionKey,
  });
  assert.deepEqual(lifecycle.approved, s.ticket.approved);
});

test("missing receiver authority holds before either the stage or receiver is reserved", async () => {
  const s = await setup();
  const ref = (await s.store.read()).ref;
  assert.equal((await s.claim({ installed: false })).reason, "HOLD_COMPLETION_WORKFLOW_AUTHORITY");
  assert.equal((await s.store.read()).ref, ref);
});

test("insufficient paired time holds before either work can reserve or start", async () => {
  const s = await setup(500000);
  const ref = (await s.store.read()).ref;
  assert.equal((await s.claim()).reason, "RUN_RESOURCES_EXHAUSTED");
  const snapshot = await s.store.read();
  assert.equal(snapshot.ref, ref);
  assert.equal(snapshot.state.stageIntent ?? null, null);
  assert.equal(snapshot.state.meteredCompletion, undefined);
});

test("ordinary lifecycle mutation cannot reserve a standalone completion grant", async () => {
  const s = await setup();
  await assert.rejects(
    s.store.mutateLifecycle(
      { expectedRef: (await s.store.read()).ref, id: s.ticket.id, mutationId: "unpaired-receiver" },
      ({ lifecycle }) => ({
        lifecycle: r.reserveStage({
          lifecycle,
          phase: "completion",
          grantId: completionKey,
          identity: { ...identity, workflowPath: receiver, requestKey: completionKey },
        }).lifecycle,
      })
    ),
    { code: "HOLD_COMPLETION_RESERVATION" }
  );
});

async function dispatched(totalRunnerMs) {
  const s = await setup(totalRunnerMs);
  const claimed = await s.claim();
  assert.equal(claimed.ok, true, claimed.reason);
  const worker = {
    workflowId: "31",
    repositoryId: "501",
    actorId: "601",
    workflowBlob: sha,
    nonce: c.hash("worker dispatch"),
    requestedAt: new Date(now).toISOString(),
  };
  await s.store.mutateLifecycle(
    { expectedRef: claimed.ref, id: s.ticket.id, mutationId: "arm-worker" },
    ({ lifecycle, state }) => ({
      lifecycle,
      stageIntent: { ...state.stageIntent, dispatch: worker },
    })
  );
  const work = { ...identity, runId: "310", runAttempt: 1 };
  const bound = await e.bindStage({
    store: s.store,
    grantId: identity.requestKey,
    run: work,
    dispatch: worker,
  });
  assert.equal(bound.ok, true, bound.reason);
  const authority = {
    ...worker,
    workflowId: "41",
    rulesetId: "77",
    workflowBlob: "b".repeat(40),
    policyId: s.ticket.policyId,
  };
  delete authority.nonce;
  delete authority.requestedAt;
  const tag = `factory-stage-${sha}`;
  const repo = { id: 501, full_name: REPOSITORY, private: false };
  const view = { posts: 0, receiverComplete: false, receiverConclusion: "success", duration: 3000 };
  const time = (ms) => new Date(now + ms).toISOString();
  const rawRun = () => ({
    id: view.receiverId,
    run_attempt: 1,
    workflow_id: 41,
    path: receiver,
    status: view.receiverComplete ? "completed" : "in_progress",
    head_branch: tag,
    head_sha: sha,
    event: "workflow_dispatch",
    repository: repo,
    head_repository: repo,
    actor: { id: view.badActor ? 602 : 601 },
    triggering_actor: { id: 601 },
    display_title: `Factory completion ${view.inputs.nonce}`,
    created_at: time(0),
  });
  const effects = require("../factory/metered-completion.cjs");
  const api = {
    async request(method, path, body, options) {
      if (method === "POST") {
        assert.equal(path, `${ROOT}/actions/workflows/41/dispatches`);
        assert.equal(options?.retryQuota, false);
        const current = await s.store.read();
        assert.equal(current.state.meteredCompletion.dispatch.nonce, body.inputs.nonce);
        view.posts++;
        view.inputs = body.inputs;
        view.receiverId = 410 + view.posts;
        if (view.lostResponse) throw Error("Synthetic lost response");
        return { workflow_run_id: view.receiverId };
      }
      assert.equal(method, "GET");
      if (path === `${ROOT}/actions/workflows/41`)
        return { id: 41, path: receiver, state: "active" };
      if (path === `${ROOT}/contents/${receiver}?ref=${sha}`)
        return { type: "file", path: receiver, sha: authority.workflowBlob };
      if (path === `${ROOT}/git/ref/tags/${tag}`)
        return { ref: `refs/tags/${tag}`, object: { type: "commit", sha } };
      if (path === `${ROOT}/rulesets/77`)
        return {
          id: 77,
          source: REPOSITORY,
          source_type: "Repository",
          target: "tag",
          enforcement: "active",
          bypass_actors: [],
          conditions: { ref_name: { include: [`refs/tags/${tag}`], exclude: [] } },
          rules: [{ type: "update" }, { type: "deletion" }],
        };
      if (path.startsWith(`${ROOT}/actions/workflows/41/runs?`))
        return { total_count: 1, workflow_runs: [rawRun()] };
      if (path === `${ROOT}/actions/runs/${view.receiverId}/attempts/1`) return rawRun();
      if (path === `${ROOT}/actions/runs/${view.receiverId}/attempts/1/jobs?per_page=100`)
        return {
          total_count: 1,
          jobs: [
            {
              id: 421,
              run_id: view.receiverId,
              run_attempt: 1,
              head_sha: sha,
              name: "complete",
              status: "completed",
              conclusion: view.receiverConclusion,
              started_at: time(2000),
              completed_at: time(2000 + view.duration),
            },
          ],
        };
      throw Error(`Unexpected fixture request ${path}`);
    },
  };
  const evidence = {
    run: work,
    evidenceDigest: c.hash("stage evidence"),
    jobs: [
      {
        ...work,
        key: "stage",
        jobId: "320",
        status: "completed",
        conclusion: "failure",
        startedAt: time(0),
        completedAt: time(1000),
      },
    ],
  };
  const transport = {
    async readTerminal({ owner }) {
      assert.deepEqual(owner, bound.owner);
      return { ok: true, evidence };
    },
    async readOutcome({ owner }) {
      assert.deepEqual(owner, bound.owner);
      return {
        ok: true,
        ref: (await s.store.read()).ref,
        outcome: "failed",
        result: "failed",
        outcomeDigest: c.hash("observed failure"),
        runConclusion: "failure",
        evidence,
      };
    },
  };
  const supervise = () =>
    effects.superviseCompletion({
      api,
      store: s.store,
      transport,
      expectedActorId: authority.actorId,
      authorityFor: () => authority,
    });
  const execute = () =>
    effects.runReceiver({
      store: s.store,
      api,
      transport,
      inputs: view.inputs,
      env: {
        FACTORY_METERED_COMPLETION: "reserved",
        FACTORY_LIFECYCLE_MODE: "runner-time",
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RUN_ID: String(view.receiverId),
        GITHUB_REF: `refs/tags/${tag}`,
        GITHUB_WORKFLOW_SHA: sha,
        GITHUB_WORKFLOW_REF: `${REPOSITORY}/${receiver}@refs/tags/${tag}`,
      },
    });
  return { ...s, view, supervise, execute, api };
}

test("dispatch ambiguity is recovered once and exact terminal receiver time settles on the ticket", async () => {
  const s = await dispatched();
  s.view.lostResponse = true;
  assert.equal((await s.supervise()).ok, false);
  assert.equal(s.view.posts, 1);
  assert.equal((await s.supervise()).ok, true);
  assert.equal(s.view.posts, 1);
  s.view.badActor = true;
  assert.equal((await s.execute()).ok, false);
  s.view.badActor = false;
  const released = await s.execute();
  assert.equal(released.ok, true, released.reason);
  assert.equal(Object.keys((await s.store.read()).state.activeTickets).length, 0);
  assert.equal((await s.supervise()).reason, "HOLD_COMPLETION_RUNNING");
  s.view.receiverComplete = true;
  assert.equal((await s.supervise()).ok, true);
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.consumed.runnerMs, 4000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal((await s.store.read()).state.meteredCompletion, undefined);
});

test("a failed receiver is charged before retry and cannot borrow beyond the original quota", async () => {
  for (const [total, reason] of [
    [900000, undefined],
    [590000, "RUN_RESOURCES_EXHAUSTED"],
  ]) {
    const s = await dispatched(total);
    assert.equal((await s.supervise()).ok, true);
    s.view.receiverComplete = true;
    s.view.receiverConclusion = "failure";
    s.view.duration = 80000;
    assert.equal((await s.supervise()).reason, "HOLD_COMPLETION_STAGE_UNSETTLED");
    assert.equal((await s.supervise()).reason, reason);
    const { lifecycle } = await s.store.load(s.ticket.id);
    assert.equal(lifecycle.consumed.runnerMs, 80000);
    assert.equal(lifecycle.approved.runnerMs, total);
    assert.equal(lifecycle.runnerBudget.grants[completionKey].status, "settled");
    assert.equal(s.view.posts, 1);
    assert.equal((await s.store.read()).state.meteredCompletion.attempt, reason ? undefined : 2);
  }
});

test("the sender releases an armed marker after a transient read failure before POST", async () => {
  const s = await dispatched();
  const update = s.store.updateMeteredCompletion.bind(s.store);
  const load = s.store.load.bind(s.store);
  let breakRead = false;
  let updates = 0;
  s.store.updateMeteredCompletion = async (proof) => {
    const result = await update(proof);
    if (++updates === 1) breakRead = true;
    return result;
  };
  s.store.load = async (...args) => {
    if (breakRead) {
      breakRead = false;
      throw Error("Synthetic transient read after durable arm");
    }
    return load(...args);
  };
  assert.equal((await s.supervise()).ok, false);
  assert.equal(s.view.posts, 0);
  assert.equal((await s.store.read()).state.meteredCompletion.dispatch, null);
  assert.equal((await s.supervise()).ok, true);
  assert.equal(s.view.posts, 1);
});

test("an initial ledger read failure holds without depending on another invocation's marker", async () => {
  const { superviseCompletion } = require("../factory/metered-completion.cjs");
  const store = {
    async read() {
      throw Error("Synthetic unavailable ledger");
    },
  };
  assert.deepEqual(await superviseCompletion({ store }), {
    ok: false,
    reason: "HOLD_COMPLETION_EVIDENCE",
  });
});

test("stopping an undispatched worker releases both paired reservations without any run", async () => {
  const s = await setup();
  const claimed = await s.claim();
  const stopped = await s.store.mutateLifecycle(
    { expectedRef: claimed.ref, id: s.ticket.id, mutationId: "durable-stop" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  const result = await s.store.withdrawUnsentStage({
    expectedRef: stopped.ref,
    id: s.ticket.id,
    grantId: identity.requestKey,
    reason: "OWNER_STOP",
  });
  assert.equal(result.lifecycle.reserved.runnerMs, 0);
  assert.equal(result.lifecycle.runnerBudget.grants[completionKey].status, "unsent");
  assert.equal((await s.store.read()).state.meteredCompletion, undefined);
});
