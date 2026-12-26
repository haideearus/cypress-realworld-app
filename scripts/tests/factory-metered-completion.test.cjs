const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const e = require("../factory/lifecycle-engine.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY } = require("../factory/policy.cjs");
const { trialRulesetId, trialRulesetRevision } = require("../factory/trial-tag-ruleset.cjs");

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
        return { total_count: 1, workflow_runs: [view.summaryOnly
          ? { id: view.receiverId, display_title: rawRun().display_title }
          : rawRun()] };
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
  const execute = (onTicketSettled) =>
    effects.runReceiver({
      store: s.store,
      api,
      transport,
      onTicketSettled,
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

test("read-after-dispatch waits for the completion title on the same first attempt", async () => {
  const s = await dispatched();
  let reads = 0;
  const request = s.api.request.bind(s.api);
  s.api.request = async (method, path, ...args) => {
    const raw = await request(method, path, ...args);
    if (method === "GET" && path === `${ROOT}/actions/runs/${s.view.receiverId}/attempts/1`) {
      if (++reads === 1) return { ...raw, display_title: "Factory completion" };
    }
    return raw;
  };
  const result = await s.supervise();
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.view.posts, 1);
  assert.equal(reads, 2);
  const marker = (await s.store.read()).state.meteredCompletion;
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.runnerBudget.grants[marker.grantId].run.runId, String(s.view.receiverId));
});

test("read-after-dispatch refuses an incomplete or unknown receiver status without binding on recovery", async () => {
  for (const [status, expectedReads] of [[null, 4], ["unrecognized", 1]]) {
    const s = await dispatched();
    let reads = 0;
    const request = s.api.request.bind(s.api);
    s.api.request = async (method, path, ...args) => {
      const row = await request(method, path, ...args);
      if (method === "GET" && path === `${ROOT}/actions/runs/${s.view.receiverId}/attempts/1`) {
        reads++;
        return { ...row, status };
      }
      return row;
    };
    assert.equal((await s.supervise()).ok, false);
    assert.equal(reads, expectedReads);
    assert.equal((await s.supervise()).ok, false);
    assert.equal(s.view.posts, 1);
    const marker = (await s.store.read()).state.meteredCompletion;
    assert.ok(marker.dispatch);
    const { lifecycle } = await s.store.load(s.ticket.id);
    assert.equal(lifecycle.runnerBudget.grants[marker.grantId].run, null);
  }
});

test("read-after-dispatch leaves gateway retries to the GitHub client", async () => {
  const s = await dispatched();
  let reads = 0;
  const request = s.api.request.bind(s.api);
  s.api.request = async (method, path, ...args) => {
    if (method === "GET" && path === `${ROOT}/actions/runs/${s.view.receiverId}/attempts/1`) {
      reads++;
      throw Object.assign(Error("gateway retries exhausted"), { status: 503 });
    }
    return request(method, path, ...args);
  };
  assert.equal((await s.supervise()).ok, false);
  assert.equal(reads, 1);
  assert.equal(s.view.posts, 1);
});

test("read-after-dispatch does not retry bad attempts, foreign titles or quota denials", async () => {
  for (const override of [
    { run_attempt: 2 },
    { display_title: "Factory completion " + "e".repeat(64) },
    { denied: true },
  ]) {
    const s = await dispatched();
    let reads = 0;
    const request = s.api.request.bind(s.api);
    s.api.request = async (method, path, ...args) => {
      const row = await request(method, path, ...args);
      if (method === "GET" && path === `${ROOT}/actions/runs/${s.view.receiverId}/attempts/1`) {
        reads++;
        if (override.denied) throw Object.assign(Error("throttled"), { status: 429 });
        return { ...row, ...override };
      }
      return row;
    };
    assert.equal((await s.supervise()).ok, false);
    assert.equal(s.view.posts, 1);
    assert.equal(reads, 1);
    const marker = (await s.store.read()).state.meteredCompletion;
    assert.ok(marker.dispatch);
    const { lifecycle } = await s.store.load(s.ticket.id);
    assert.equal(lifecycle.runnerBudget.grants[marker.grantId].run, null);
  }
});

test("dispatch ambiguity is recovered once and exact terminal receiver time settles on the ticket", async () => {
  const s = await dispatched();
  s.view.lostResponse = true;
  s.view.summaryOnly = true;
  assert.equal((await s.supervise()).ok, false);
  assert.equal(s.view.posts, 1);
  assert.equal((await s.supervise()).ok, true);
  assert.equal(s.view.posts, 1);
  const notices = [];
  const onTicketSettled = async ticket => notices.push({
    ...ticket, active: Object.keys((await s.store.read()).state.activeTickets).length,
  });
  s.view.badActor = true;
  assert.equal((await s.execute(onTicketSettled)).ok, false);
  assert.deepEqual(notices, []);
  s.view.badActor = false;
  const released = await s.execute(onTicketSettled);
  assert.equal(released.ok, true, released.reason);
  assert.deepEqual(notices, [{ id: s.ticket.id, issue: s.ticket.issue, runId: String(s.view.receiverId), active: 0 }]);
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

async function trialRecoveryFixture(t, { armed = true, stopped = false, scoped = false } = {}) {
  const { parseObservationTrialPolicy, serializeObservationTrialPolicy } =
    require("../factory/observation-trial-policy.cjs");
  const { receiverIdentity } = require("../factory/metered-completion-contract.cjs");
  const repositoryId = scoped ? "1453935262" : "501";
  const trial = parseObservationTrialPolicy(JSON.stringify({
    version: 1, repositoryId, controllerSha: sha, releaseSha: "e".repeat(40),
    startsAt: new Date(now - 60000).toISOString(),
    expiresAt: new Date(now + (scoped ? 60000 : 0)).toISOString(),
    fingerprints: ["1".repeat(64), "2".repeat(64)],
  }));
  const bounded = (key) => ({ key, timeoutMinutes: 2, cleanupMs: 300999, recordsTokens: false });
  const profile = scoped ? r.selectProfile("ticket", "observation-trial").profile : {
    version: 1, kind: "ticket", scope: "observation-trial", model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322", totalRunnerMs: 1262997, reviewReserveMs: 0,
    evidenceDigest: c.hash("fixture trial measure"),
    jobs: { triage: [bounded("stage"), bounded("observe")], completion: [bounded("complete")] },
  };
  const root = r.initializeRunnerBudget({ ...f.lifecycle(), phase: "triage" }, profile, {
    policy: serializeObservationTrialPolicy(trial),
    origin: { key: trial.fingerprints[0], id: "00000000-0000-4000-8000-000000000001", scopeDigest: c.hash("test scope") },
  });
  const stage = r.reserveStage({ lifecycle: root, phase: "triage", grantId: identity.requestKey, identity });
  assert.equal(stage.decision.ok, true);
  const pair = r.reserveStage({ lifecycle: stage.lifecycle, phase: "completion", grantId: completionKey,
    identity: receiverIdentity(identity) });
  assert.equal(pair.decision.ok, true);
  const stageRun = { ...identity, runId: "310", runAttempt: 1 };
  let lifecycle = { ...r.bindRunnerGrant(pair.lifecycle, identity.requestKey, stageRun), status: "running" };
  const actorId = "601";
  const dispatch = { workflowId: "41", workflowBlob: "b".repeat(40), repositoryId, actorId,
    nonce: c.hash("already sent exact trial completion"), requestedAt: new Date(now - 1000).toISOString() };
  const installed = { ...dispatch, policyId: lifecycle.policyId, rulesetId: scoped ? trialRulesetId : "77" };
  delete installed.nonce;
  delete installed.requestedAt;
  const registry = require("../factory/metered-completion-authority.json");
  const saved = registry.records;
  registry.records = [installed, ...saved.filter(({ policyId }) => policyId !== installed.policyId)];
  t.after(() => { registry.records = saved; });

  let clock = now;
  const { store } = await f.setup({ now: () => clock });
  const initial = await store.read();
  const owner = { lifecycleId: lifecycle.id, grantId: identity.requestKey, runId: stageRun.runId,
    runAttempt: 1, dispatch: { ...dispatch, workflowId: "31", workflowBlob: sha } };
  const stageEvidence = { run: stageRun, evidenceDigest: c.hash("exact terminal stage"),
    jobs: ["stage", "observe"].map((key, index) => ({ ...stageRun, key, jobId: String(330 + index),
      status: "completed", conclusion: "success", startedAt: new Date(now - 4000).toISOString(),
      completedAt: new Date(now - 3000).toISOString() })) };
  const records = {};
  const mutations = {};
  if (stopped) {
    const settled = r.settleGrant({ lifecycle, grantId: identity.requestKey, terminalEvidence: stageEvidence });
    assert.equal(settled.settled, true);
    lifecycle = { ...settled.lifecycle, status: "queued", reason: "OWNER_STOP" };
    const mutationId = `stage-stop:${c.hash([lifecycle.id, identity.requestKey])}`;
    const receiptPath = `mutations/${c.hash(mutationId)}.json`;
    const receipt = c.json({ mutationId, operation: "update", lifecycle });
    records[receiptPath] = receipt;
    mutations[mutationId] = { lifecycleId: lifecycle.id, path: receiptPath, operation: "update", digest: c.hash(receipt) };
  }
  const path = `lifecycles/${lifecycle.id}.json`;
  records[path] = c.json(lifecycle);
  await store.save({ ...initial.state, stopped, activeTickets: stopped ? {} : { [lifecycle.id]: owner },
    meteredCompletion: { lifecycleId: lifecycle.id, stageGrantId: identity.requestKey,
      grantId: completionKey, dispatch: armed ? dispatch : null },
    lifecycleIndex: { [lifecycle.id]: { path, digest: c.hash(records[path]) } },
    sources: { [lifecycle.sourceKey]: lifecycle.id }, mutations }, records, initial.ref);

  const repo = { id: Number(repositoryId), full_name: REPOSITORY, private: false };
  const tag = `factory-stage-${sha}`;
  const view = { posts: 0, delivered: true, duplicate: false, foreign: false, paginated: false };
  let sent;
  const receiverRun = () => ({ id: 410, run_attempt: 1, workflow_id: 41, path: receiver, status: "completed",
    head_branch: tag, head_sha: sha, event: "workflow_dispatch", repository: repo, head_repository: repo,
    actor: { id: view.foreign ? 602 : 601 }, triggering_actor: { id: 601 },
    display_title: `Factory completion ${sent ?? dispatch.nonce}`,
    created_at: sent ? new Date(clock).toISOString() : dispatch.requestedAt });
  const api = {
    async request(method, route, body) {
      if (method !== "GET") {
        view.posts++;
        if (!scoped || method !== "POST" || route !== `${ROOT}/actions/workflows/41/dispatches`)
          throw Error("No recovery provider writes");
        sent = body.inputs.nonce;
        return { workflow_run_id: 410 };
      }
      if (route === `${ROOT}/actions/workflows/41`) return { id: 41, path: receiver, state: "active" };
      if (route === `${ROOT}/contents/${receiver}?ref=${sha}`)
        return { type: "file", path: receiver, sha: dispatch.workflowBlob };
      if (route === `${ROOT}/git/ref/tags/${tag}`) return { ref: `refs/tags/${tag}`, object: { type: "commit", sha } };
      if (route === `${ROOT}/rulesets/${trialRulesetId}`) {
        const revision = structuredClone(trialRulesetRevision);
        if (view.rulesetDrift) revision.updated_at = "2026-12-02T16:01:52.847Z";
        return revision;
      }
      if (route === `${ROOT}/rulesets/77`) return { id: 77, source: REPOSITORY,
        source_type: "Repository", target: "tag", enforcement: "active", bypass_actors: [],
        conditions: { ref_name: { include: [`refs/tags/${tag}`], exclude: [] } },
        rules: [{ type: "update" }, { type: "deletion" }] };
      if (route.startsWith(`${ROOT}/actions/workflows/41/runs?`)) {
        const runs = view.delivered ? [receiverRun()] : [];
        if (view.duplicate) runs.push({ ...receiverRun(), id: 411 });
        return { total_count: runs.length, workflow_runs: runs };
      }
      if (route === `${ROOT}/actions/runs/410/attempts/1`) return receiverRun();
      if (route === `${ROOT}/actions/runs/410/attempts/1/jobs?per_page=100`) return { total_count: 1,
        jobs: [{ id: 420, run_id: 410, run_attempt: 1, head_sha: sha, name: "complete", status: "completed",
          conclusion: "success", runner_id: 511, started_at: new Date(now).toISOString(),
          completed_at: new Date(now + 1000).toISOString() }] };
      throw Error(`Unexpected recovery provider read ${route}`);
    },
    async readPage(route) { return { value: await this.request("GET", route), link: view.paginated ? "next page" : null }; },
  };
  const transport = {
    async readTerminal({ owner: actual }) {
      assert.deepEqual(actual, owner);
      return { ok: true, evidence: stageEvidence };
    },
    async readOutcome({ owner: actual }) {
      assert.deepEqual(actual, owner);
      return { ok: true, ref: (await store.read()).ref, outcome: "passed", evidence: stageEvidence,
        outcomeDigest: c.hash("observed success") };
    },
  };
  const reconcile = (overrides = {}) => require("../factory/metered-completion.cjs")
    .reconcileTrialCompletion({ store, api, trial, transport, ...overrides });
  const env = {
    GITHUB_REPOSITORY: REPOSITORY, GITHUB_WORKFLOW_SHA: sha,
    FACTORY_REPOSITORY_PRIVATE: "false", FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_RUNNER_CLASS: "github-standard-public", FACTORY_CLAUDE_RUNTIME: profile.runtime,
    FACTORY_OBSERVATION_TRIAL_POLICY: serializeObservationTrialPolicy(trial),
    FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: c.json({
      version: 1, scope: "model-free-observation-queue-trial", repository: REPOSITORY,
      repositoryId: Number(repositoryId), owner: "haideearus", ownerId: 101267861,
      verifiedAt: new Date(now - 60000).toISOString(), validUntil: new Date(now + 60000).toISOString(),
      proofDigest: c.hash("fixture cost witness"), trialPolicyDigest: trial.digest,
      resourcePolicyDigest: c.hash(profile), controls: {
        github: { actionsBudgetUsd: 0, stopUsage: true, runner: "github-standard-public" },
        render: { workspacePlan: "hobby", servicePlan: "free", paidOverages: false },
        neon: { plan: "free" },
      },
    }),
  };
  const supervise = (overrides = {}) => require("../factory/metered-completion.cjs")
    .superviseCompletion({ store, api, trial, env, transport, expectedActorId: actorId, ...overrides });
  async function receive(changes = {}) {
    const snapshot = await store.read();
    const receiverEnv = { ...env, FACTORY_METERED_COMPLETION: "reserved", GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "410", GITHUB_REF: `refs/tags/${tag}`,
      GITHUB_WORKFLOW_REF: `${REPOSITORY}/${receiver}@refs/tags/${tag}`, ...changes };
    if (receiverEnv.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT === undefined)
      delete receiverEnv.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT;
    return require("../factory/metered-completion.cjs").runReceiver({
      store, api, transport,
      env: receiverEnv,
      inputs: { controller_sha: sha, grant_id: completionKey, nonce: snapshot.state.meteredCompletion.dispatch.nonce },
      authorizeOrdinary() { view.ordinaryAuthorizations = (view.ordinaryAuthorizations ?? 0) + 1; },
    });
  }
  return { reconcile, supervise, receive, env, store, view, trial, id: lifecycle.id,
    setTime: (time) => { clock = time; } };
}

test("expiry recovery adopts an exact previously sent completion and settles only its paired budget", async (t) => {
  const s = await trialRecoveryFixture(t);
  assert.equal(s.store.now(), Date.parse(s.trial.expiresAt));
  assert.equal((await s.reconcile()).ok, true);
  assert.equal((await s.reconcile()).reason, "HOLD_COMPLETION_STAGE_UNSETTLED");
  assert.equal((await s.reconcile()).ok, true);
  assert.equal((await s.reconcile()).ok, true);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(snapshot.state.stopped, false);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.consumed.runnerMs, 3000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.reason, "OBSERVATION_TRIAL_TRIAGE_COMPLETE");
  assert.equal(s.view.posts, 0);
});

test("a terminal completion settles its exact bound usage after a tag ruleset revision change", async (t) => {
  const s = await trialRecoveryFixture(t, { scoped: true });
  assert.equal((await s.reconcile()).ok, true);
  s.view.rulesetDrift = true;
  assert.equal((await s.reconcile()).reason, "HOLD_COMPLETION_STAGE_UNSETTLED");
  assert.equal((await s.reconcile()).ok, true);
  assert.equal((await s.reconcile()).ok, true);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(lifecycle.consumed.runnerMs, 3000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(s.view.posts, 0);
});

test("a changed tag ruleset blocks a new scoped completion dispatch", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const before = await s.store.read();
  s.view.rulesetDrift = true;
  assert.equal((await s.supervise()).reason, "HOLD_COMPLETION_WORKFLOW_AUTHORITY");
  assert.equal((await s.store.read()).ref, before.ref);
  assert.equal(s.view.posts, 0);
});

test("expiry recovery never arms an unarmed live pair but can retire an exact already-stopped companion", async (t) => {
  const running = await trialRecoveryFixture(t, { armed: false });
  const before = await running.store.read();
  assert.equal((await running.reconcile()).reason, "HOLD_COMPLETION_TRIAL_UNARMED");
  assert.equal((await running.store.read()).ref, before.ref);
  assert.equal(running.view.posts, 0);

  const stopped = await trialRecoveryFixture(t, { armed: false, stopped: true });
  assert.equal((await stopped.reconcile()).ok, true);
  const snapshot = await stopped.store.read();
  const { lifecycle } = await stopped.store.load(stopped.id, snapshot);
  assert.equal(snapshot.state.stopped, true);
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.runnerBudget.grants[completionKey].status, "unsent");
  assert.equal(stopped.view.posts, 0);
});

test("missing, ambiguous and foreign callbacks keep the armed marker and cannot fund another run", async (t) => {
  const s = await trialRecoveryFixture(t);
  const before = await s.store.read();
  assert.equal((await s.reconcile({ trial: undefined })).reason, "HOLD_COMPLETION_TRIAL_SCOPE");
  for (const [field, value] of [["delivered", false], ["duplicate", true], ["foreign", true], ["paginated", true]]) {
    const prior = s.view[field];
    s.view[field] = value;
    assert.equal((await s.reconcile()).ok, false, field);
    s.view[field] = prior;
  }
  assert.equal((await s.store.read()).ref, before.ref);
  assert.equal(s.view.posts, 0);
});

test("an already-stopped trial can adopt a lost send and settle it without resuming admissions", async (t) => {
  const s = await trialRecoveryFixture(t, { stopped: true });
  assert.equal((await s.reconcile()).ok, true);
  assert.equal((await s.reconcile()).ok, true);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(snapshot.state.stopped, true);
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.consumed.runnerMs, 3000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(s.view.posts, 0);
});

test("scoped supervision will not arm a completion without the scoped cost receipt", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const before = await s.store.read();
  await s.supervise({ env: { ...s.env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: "" } });
  const after = await s.store.read();
  assert.equal(s.view.posts, 0);
  assert.equal(after.ref, before.ref);
  assert.equal(after.state.meteredCompletion.dispatch, null);
});

test("removing the trial policy cannot move its unarmed completion to ordinary dispatch", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const before = await s.store.read();
  await s.supervise({ trial: undefined, env: { ...s.env, FACTORY_OBSERVATION_TRIAL_POLICY: "",
    FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: "" } });
  assert.equal(s.view.posts, 0);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("expiry while writing completion arm objects leaves the durable ref unchanged", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const before = await s.store.read();
  const save = s.store.save.bind(s.store);
  s.store.save = async (state, records, parent, options) => {
    if (state.meteredCompletion.dispatch) s.setTime(Date.parse(s.trial.expiresAt));
    return save(state, records, parent, options);
  };
  await s.supervise();
  assert.equal(s.store.now(), Date.parse(s.trial.expiresAt));
  assert.equal(s.view.posts, 0);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("expiry in the final completion ledger read withdraws the known unsent arm", async (t) => {
  for (const [label, offset] of [["trial window", 60000], ["earlier cost receipt", 100]]) {
    await t.test(label, async (t) => {
      const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
      const deadline = now + offset;
      const receipt = JSON.parse(s.env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT);
      const env = { ...s.env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT:
        JSON.stringify({ ...receipt, validUntil: new Date(deadline).toISOString() }) };
      const load = s.store.load.bind(s.store);
      s.store.load = async (id, snapshot) => {
        const result = await load(id, snapshot);
        if (snapshot.state.meteredCompletion.dispatch) s.setTime(deadline);
        return result;
      };
      await s.supervise({ env });
      assert.equal(s.store.now(), deadline);
      assert.equal(s.view.posts, 0);
      assert.equal((await s.store.read()).state.meteredCompletion.dispatch, null);
    });
  }
});

test("stop during the last completion load keeps an already armed companion from dispatching", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const load = s.store.load.bind(s.store);
  s.store.load = async (id, snapshot) => {
    const result = await load(id, snapshot);
    if (snapshot.state.meteredCompletion.dispatch && !snapshot.state.stopped)
      await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
    return result;
  };
  await s.supervise();
  assert.equal(s.view.posts, 0);
  const after = await s.store.read();
  assert.equal(after.state.stopped, true);
  assert.equal(after.state.meteredCompletion.dispatch, null);
});

test("a valid scoped receipt funds the original paired completion before expiry", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  const receipt = JSON.parse(s.env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT);
  const deadline = new Date(now + 100).toISOString();
  assert.equal((await s.supervise({ env: { ...s.env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT:
    JSON.stringify({ ...receipt, validUntil: deadline }) } })).ok, true);
  assert.equal(s.view.posts, 1);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.runnerBudget.grants[completionKey].run.runId, "410");
  const arm = await require("../factory/metered-completion.cjs").readTrialCompletionArm({
    store: s.store, snapshot, lifecycle, entry: snapshot.state.meteredCompletion,
  });
  assert.equal(arm.deadlineAt, deadline);
});

test("the scoped receiver requires original arm evidence before touching its ledger", async (t) => {
  const s = await trialRecoveryFixture(t, { scoped: true });
  const before = await s.store.read();
  assert.equal((await s.receive()).ok, false);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("a receiver can settle after expiry only with the receipt used by its exact arm", async (t) => {
  const s = await trialRecoveryFixture(t, { armed: false, scoped: true });
  assert.equal((await s.supervise()).ok, true);
  s.setTime(Date.parse(s.trial.expiresAt));
  const before = await s.store.read();
  const original = JSON.parse(s.env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT);
  const different = JSON.stringify({ ...original, proofDigest: c.hash("different witness") });
  for (const raw of [undefined, "", different]) {
    assert.equal((await s.receive({ FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: raw })).ok, false);
    assert.equal((await s.store.read()).ref, before.ref);
  }
  const result = await s.receive({ FACTORY_OBSERVATION_TRIAL_POLICY: "" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.view.ordinaryAuthorizations ?? 0, 0);
  assert.equal(s.view.posts, 1);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});
