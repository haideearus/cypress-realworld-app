const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { cost } = require("./helpers/runtime-fixture.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const { ROOT } = require("../factory/github.cjs");
const {
  OWNER,
  OWNER_ID,
  PICKUP_WINDOW_MS,
  pickupWindowStart,
} = require("../factory/wake-contract.cjs");

const now = Date.parse("2026-11-29T08:00:00.000Z");
const host = "b".repeat(40);
const job = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false });
const profile = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 700000,
  reviewReserveMs: 61000,
  evidenceDigest: c.hash("pickup fixture"),
  jobs: {
    triage: [job("stage"), job("observe")],
    code: [job("code")],
    ci: [job("ci")],
    review: [job("review")],
    merge: [job("merge")],
  },
};
const issue = (number, overrides = {}) => ({
  number,
  title: "Fix issue #" + number,
  body: "Reproduce and fix the regression.",
  state: "open",
  user: { login: "haideearus" },
  created_at: "2026-11-28T08:00:00Z",
  labels: [{ name: "factory-ready" }],
  ...overrides,
});
const root = (number, phase = "triage") =>
  r.initializeRunnerBudget(
    { ...f.lifecycle("issue:" + number, criteriaHash(issue(number))), phase },
    profile
  );

const functionalProfile = {
  ...profile,
  kind: "discovery",
  reviewReserveMs: 0,
  jobs: { discover: [job("stage"), job("observe")] },
};
const planProfile = {
  ...profile,
  kind: "plan",
  reviewReserveMs: 0,
  jobs: { plan: [job("observe"), { ...job("stage"), recordsTokens: true }] },
};
const { weekKey } = require("../factory/feature-contract.cjs");
const planId = (time) => "lc-" + c.hash("plan:" + weekKey(new Date(time)));

async function setup({ start = now, weekly = false, funded = true, functional = false } = {}) {
  const clock = { value: start };
  const fixture = await f.setup({
    selectRunnerProfile: (kind) =>
      kind === "discovery"
        ? funded
          ? { ok: true, digest: c.hash(functionalProfile), profile: functionalProfile }
          : { ok: false }
        : kind === "plan"
          ? funded
            ? { ok: true, digest: c.hash(planProfile), profile: planProfile }
            : { ok: false, reason: "HOLD_POLICY_NOT_SELECTED" }
          : { ok: true, digest: c.hash(profile) },
    now: () => clock.value,
  });
  const { store } = fixture;
  for (const lifecycle of [root(10, "code"), root(11), root(12)]) {
    await f.admit(store, lifecycle, "admit-pickup-" + lifecycle.issue);
  }
  await store.mutateLifecycle(
    { id: root(10).id, expectedRef: (await store.read()).ref, mutationId: "enable-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  Object.assign(env, {
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    GITHUB_SHA: host,
    GITHUB_WORKFLOW_SHA: host,
    GITHUB_REPOSITORY: "haideearus/cypress-realworld-app",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_WORKFLOW_REF:
      "haideearus/cypress-realworld-app/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "450",
  });
  if (weekly) env.FACTORY_FEATURE_MODE = "live";
  if (functional) env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED = "true";
  const state = {
    planWorkerReady: false,
    ciPassed: true,
    rows: [issue(12), issue(9), issue(11), issue(10)],
    posts: [],
    preflights: [],
    outcome: { ok: true },
    issueChanges: {},
    main: { protected: true, commit: { sha: host } },
    reads: 0,
  };
  const sources = {};
  const repo = { full_name: env.GITHUB_REPOSITORY, id: 300, private: false };
  function register(sourceEnv, title, created = clock.value) {
    sources[sourceEnv.GITHUB_RUN_ID] = {
      id: Number(sourceEnv.GITHUB_RUN_ID),
      run_attempt: 1,
      status: "in_progress",
      event: sourceEnv.GITHUB_EVENT_NAME,
      path: ".github/workflows/factory-automatic.yml",
      head_branch: "main",
      head_sha: sourceEnv.GITHUB_WORKFLOW_SHA,
      display_title: title,
      created_at: new Date(created).toISOString(),
      repository: repo,
      head_repository: repo,
      actor: { login: OWNER, id: OWNER_ID },
      triggering_actor: { login: OWNER, id: OWNER_ID },
    };
  }
  register(env, "Automatic factory");
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?"))
        return state.ciPassed
          ? [
              {
                id: 229,
                run_attempt: 1,
                head_sha: state.ciHead ?? env.GITHUB_WORKFLOW_SHA,
                head_branch: "main",
                event: "push",
                path: ".github/workflows/factory-ci.yml",
                status: "completed",
                conclusion: "success",
                repository: repo,
              },
            ]
          : [];
      if (path === ROOT + "/actions/runs/229/attempts/1/jobs?per_page=100")
        return [
          {
            name: "verify",
            head_sha: state.ciHead ?? env.GITHUB_WORKFLOW_SHA,
            conclusion: "success",
          },
        ];
      throw Error("Unexpected fixture CI route " + path);
    },
    async request(method, path) {
      assert.equal(method, "GET");
      state.reads++;
      const runId = path.match(/\/actions\/runs\/(\d+)$/)?.[1];
      if (runId && sources[runId]) return sources[runId];
      if (path.startsWith(ROOT + "/issues?")) return state.rows;
      if (path === ROOT + "/branches/main") return state.main;
      if (
        path === ROOT + "/git/ref/heads/factory/monitor" ||
        path === ROOT + "/git/ref/heads/factory/monitor-drill" ||
        path.startsWith(ROOT + "/contents/monitor.json?")
      )
        return fixture.api.request(method, path);
      for (const number of [10, 11, 12, 13, 14, 418, 443])
        if (path === ROOT + "/issues/" + number) {
          const change = state.issueChanges[number];
          if (change instanceof Error) throw change;
          return issue(number, change);
        }
      throw Error("Unexpected fixture route " + path);
    },
  };
  const pickup = (overrides = {}) =>
    require("../factory/stage-pickup.cjs").pickupStage({
      store,
      api,
      env,
      services,
      now: () => clock.value,
      transport: {
        async preflight({ lifecycle }) {
          state.preflights.push(lifecycle.issue);
          if (lifecycle.phase === "plan" && state.planWorkerReady) return { ok: true };
          if (lifecycle.phase === "discover" && functional) return { ok: true };
          return lifecycle.phase === "triage"
            ? state.outcome
            : {
                ok: false,
                reason: "HOLD_STAGE_WORKFLOW_AUTHORITY",
              };
        },
        async dispatch({ grantId }) {
          const pending = (await store.read()).state.stageIntent;
          assert.equal(pending.grantId, grantId);
          state.posts.push(pending);
          return { ok: true, owner: { runId: "45", lifecycleId: pending.lifecycleId } };
        },
      },
      ...overrides,
    });
  const advance = (workflowSha = env.GITHUB_WORKFLOW_SHA) => {
    clock.value += PICKUP_WINDOW_MS;
    env.GITHUB_RUN_ID = String(Number(env.GITHUB_RUN_ID) + 1);
    env.GITHUB_WORKFLOW_SHA = env.GITHUB_SHA = workflowSha;
    register(env, "Automatic factory");
  };
  const timer = ({ at = clock.value, number = "600" } = {}) => {
    const tick = pickupWindowStart(at);
    const timerEnv = {
      ...env,
      GITHUB_RUN_ID: number,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      FACTORY_EXTERNAL_PICKUP_ENABLED: "true",
      FACTORY_MAX_CONCURRENT_TICKETS: "1",
    };
    register(timerEnv, "Automatic factory / timer " + tick, at);
    return {
      env: timerEnv,
      inputs: { operation: "run", dry_run: false, timer_tick: String(tick) },
      services: {
        ...services,
        controls: {
          ...services.controls,
          cloudflare: {
            status: "verified",
            plan: "free",
            paidUsageBlocked: true,
            evidenceDigest: c.hash("local free timer evidence"),
          },
        },
      },
    };
  };
  return {
    store,
    state,
    env,
    services,
    pickup,
    advance,
    timer,
    clock,
    sources,
    api,
    metadata: fixture.api,
  };
}

async function exerciseQueue(t, number) {
  const q = require("../factory/qualification-exercise.cjs").forIssue(number);
  const funding = require("../factory/supervision-funding.cjs");
  const s = await setup();
  const ticket = issue(q.issue, { ...(q.label ? require("./helpers/label-exercise.cjs") : require("./helpers/qualification-exercise.cjs")),
    user: { login: OWNER, id: OWNER_ID, type: "User" } });
  s.state.rows = [issue(10), ticket];
  s.state.issueChanges[number] = ticket;
  s.store.selectRunnerProfile = kind => r.selectProfile(kind);
  const tick = pickupWindowStart(s.clock.value);
  const path = ".github/workflows/factory-funded-supervision.yml";
  const env = {
    FACTORY_ORDINARY_PILOT_ISSUE: String(number), FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "false", FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
  };
  Object.assign(s.env, env, {
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: s.env.GITHUB_REPOSITORY + "/" + path + "@refs/heads/main",
    FACTORY_SUPERVISION_MODE: "reserved", FACTORY_METERED_COMPLETION: "reserved",
  });
  const runId = s.env.GITHUB_RUN_ID;
  Object.assign(s.sources[runId], { event: "workflow_dispatch", path });
  const window = {
    stamp: { workflowSha: host }, dispatchArmedAt: new Date(s.clock.value).toISOString(),
    grant: { status: "reserved", run: { runId, runAttempt: 1 } },
  };
  const claim = {
    version: 1, tick, runId: Number(runId), runAttempt: 1, grantId: funding.grantFor(tick), head: host,
    stampDigest: c.hash({ stamp: window.stamp, dispatchArmedAt: window.dispatchArmedAt }),
    authorizationSource: "github-rest", environment: "factory-funded-supervision-pickup",
    stagedScope: q.pickupWitness(s.env, tick, s.clock.value),
  };
  const read = s.store.readJson.bind(s.store);
  t.mock.method(s.store, "readJson", async (file, ...args) =>
    file === "supervision-protection/" + tick + ".json" ? claim : read(file, ...args));
  t.mock.method(funding, "loadWindow", async () => window);
  t.mock.method(funding, "createSupervisionFunding", () => ({ admit: async () => ({ ok: true }) }));
  t.mock.method(require("../factory/metered-completion.cjs"), "preflightCompletion", async () => ({ ok: true }));
  if (q.label) {
    const authority = require("../factory/runtime-authority.cjs");
    t.mock.method(authority, "installedRoleCapability", () => null);
    t.mock.method(authority, "installedPilotCapability", () => ({ scope: { issue: number,
      criteriaHash: q.criteriaHash, policyId: q.policyId, exercise: q.exercise } }));
  } else t.mock.method(q, "permitAt", () => ({ scope: { issue: q.issue } }));
  const inputs = { timer_tick: String(tick), supervision_nonce: c.hash("exercise"), supervision_sha: host };
  return { s, q, claim, inputs };
}

for (const n of [418, 443]) {
test("qualification pickup admits exactly #" + n + " with a protected source and one triage reservation", async t => {
  const { s, q, inputs } = await exerciseQueue(t, n);
  const result = await s.pickup({ inputs });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(s.state.posts.map(post => post.lifecycleId), [q.lifecycleId]);
  const { lifecycle } = await s.store.load(q.lifecycleId);
  assert.equal(lifecycle.runnerBudget.claudeUsageCapMicroUsd, 1500000);
  assert.equal(Object.values(lifecycle.runnerBudget.grants).filter(g => g.phase === "triage").length, 1);
});

test("qualification pickup checks the protected selector again inside the reservation for #" + n, async t => {
  const { s, q, claim, inputs } = await exerciseQueue(t, n);
  const mutate = s.store.mutateLifecycle.bind(s.store);
  let changed = false;
  t.mock.method(s.store, "mutateLifecycle", async (input, fn) => {
    if (input.mutationId.startsWith("stage-claim:")) {
      changed = true;
      claim.stagedScope = null;
    }
    return mutate(input, fn);
  });
  const result = await s.pickup({ inputs });
  assert.equal(changed, true, JSON.stringify(result));
  assert.equal(result.ok, false);
  assert.equal(s.state.posts.length, 0);
  const { lifecycle } = await s.store.load(q.lifecycleId);
  assert.equal(lifecycle.reserved.runnerMs, 0);
});

test("qualification pickup never admits the exercise from an unrestricted ordinary queue for #" + n, async t => {
  const { s, inputs } = await exerciseQueue(t, n);
  s.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
  delete s.env.FACTORY_ORDINARY_PILOT_ISSUE;
  await s.pickup({ inputs });
  assert.equal(s.state.posts.length, 0);
  assert.equal((await s.store.read()).state.sources["issue:" + n], undefined);
});
}

test("the oldest eligible admitted issue is claimed once across simultaneous wakes", async () => {
  const s = await setup();
  const decisions = await Promise.all([s.pickup(), s.pickup()]);
  assert.equal(decisions.filter(({ ok }) => ok).length, 1);
  assert.equal(s.state.posts.length, 1);
  assert.equal(s.state.posts[0].lifecycleId, root(11).id);
  assert.ok(s.state.preflights.includes(10));
  assert.equal((await s.store.load(root(10).id)).lifecycle.reserved.runnerMs, 0);
  assert.equal((await s.store.load(root(12).id)).lifecycle.status, "queued");
});

test("unavailable worker proof and expired cost evidence leave the only slot free", async () => {
  const s = await setup();
  const before = (await s.store.read()).ref;
  s.state.outcome = { ok: false, reason: "HOLD_STAGE_WORKFLOW_PROVENANCE" };
  assert.equal((await s.pickup()).reason, "HOLD_STAGE_WORKFLOW_PROVENANCE");
  const held = await s.store.read();
  assert.notEqual(held.ref, before);
  assert.equal(Object.values(held.state.supervision.windows)[0].last.decision.kind, "held");
  assert.deepEqual(held.state.activeTickets, {});
  assert.equal(held.state.stageIntent, undefined);
  assert.equal(s.state.posts.length, 0);
  assert.equal(
    (await s.pickup({ services: { ...s.services, validUntil: new Date(now).toISOString() } }))
      .reason,
    "HOLD_COST_CONFIGURATION"
  );
  assert.equal((await s.store.read()).ref, held.ref);
});

test("edited and untrusted tickets cannot be used to dispatch", async () => {
  const s = await setup();
  s.state.rows = [
    issue(10),
    issue(11, { body: "Changed" }),
    issue(12, { user: { login: "anyone" } }),
  ];
  assert.equal((await s.pickup()).reason, "HOLD_STAGE_WORKFLOW_AUTHORITY");
  assert.equal(s.state.posts.length, 0);
  assert.equal((await s.store.read()).state.stageIntent, undefined);
});

test("disabled and synthetic pickup environment cannot touch the queue", async () => {
  const s = await setup();
  for (const [key, value] of [
    ["FACTORY_ENABLED", "false"],
    ["FACTORY_AUTOMATION_ENABLED", "false"],
    ["GITHUB_REF", "refs/heads/unreviewed"],
    ["GITHUB_EVENT_NAME", "workflow_dispatch"],
    ["GITHUB_RUN_ATTEMPT", "2"],
  ]) {
    assert.equal((await s.pickup({ env: { ...s.env, [key]: value } })).ok, false);
  }
  assert.equal(s.state.reads, 0);
  assert.equal(s.state.posts.length, 0);
});

test("a later protected pickup binds an already-dispatched run without sending it again", async () => {
  const s = await setup();
  await s.pickup();
  const snapshot = await s.store.read();
  const { stageIntent: intent } = snapshot.state;
  await s.store.mutateLifecycle(
    { expectedRef: snapshot.ref, id: intent.lifecycleId, mutationId: "arm-pickup" },
    ({ lifecycle }) => ({
      lifecycle,
      stageIntent: {
        ...intent,
        dispatch: {
          workflowId: "12",
          repositoryId: "300",
          actorId: "600",
          workflowBlob: "c".repeat(40),
          nonce: "c".repeat(64),
          requestedAt: new Date(now).toISOString(),
        },
      },
    })
  );
  const dispatch = (await s.store.read()).state.stageIntent.dispatch;
  const run = {
    run_attempt: 1, id: 45, workflow_id: 12, path: ".github/workflows/factory-lifecycle-stage.yml",
    event: "workflow_dispatch", head_branch: "factory-stage-" + host, head_sha: host,
    repository: { full_name: s.env.GITHUB_REPOSITORY, id: 300, private: false },
    head_repository: { full_name: s.env.GITHUB_REPOSITORY, id: 300, private: false },
    actor: { id: 600 }, triggering_actor: { id: 600 },
    display_title: "Factory stage " + dispatch.nonce, created_at: new Date(now).toISOString(),
    status: "waiting",
  };
  let published = false;
  let paginated = false;
  const request = s.api.request.bind(s.api);
  s.api.request = async (method, path) => {
    assert.equal(method, "GET");
    if (path === ROOT + "/actions/runs/45/attempts/1") return run;
    if (path.startsWith(ROOT + "/actions/workflows/12/runs?")) {
      const workflow_runs = published ? [{ id: 45, display_title: run.display_title }] : [];
      return { total_count: workflow_runs.length, workflow_runs };
    }
    return request(method, path);
  };
  s.api.readPage = async (path) => ({
    value: await s.api.request("GET", path),
    link: paginated ? "next page" : null,
  });
  const transport = require("../factory/stage-transport.cjs").createStageTransport();
  s.advance();
  assert.equal((await s.pickup({ transport })).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  assert.deepEqual((await s.store.read()).state.stageIntent.dispatch, dispatch);
  published = true;
  paginated = true;
  s.advance();
  assert.equal((await s.pickup({ transport })).reason, "HOLD_STAGE_INVENTORY_INCOMPLETE");
  assert.deepEqual((await s.store.read()).state.stageIntent.dispatch, dispatch);
  paginated = false;
  s.advance();
  const activeTrial = JSON.stringify({
    version: 1, repositoryId: "300", controllerSha: host, releaseSha: host,
    fingerprints: ["d".repeat(64), "e".repeat(64)],
    startsAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 4 * PICKUP_WINDOW_MS).toISOString(),
  });
  const scoped = await s.pickup({
    transport,
    env: { ...s.env, FACTORY_OBSERVATION_TRIAL_POLICY: activeTrial },
  });
  assert.equal(scoped.reason, "HOLD_OBSERVATION_TRIAL");
  assert.deepEqual((await s.store.read()).state.stageIntent.dispatch, dispatch);
  s.advance();
  const recovered = await s.pickup({ transport });
  const state = (await s.store.read()).state;
  assert.equal(recovered.ok, true, recovered.reason);
  assert.equal(recovered.dispatched, false);
  assert.equal(state.stageIntent, null);
  assert.deepEqual(Object.values(state.activeTickets).map(o => o.runId), ["45"]);
  assert.equal(s.state.posts.length, 1);
});

test("a repeated full issue page is held, including when every row is ineligible", async () => {
  const s = await setup();
  s.state.rows = Array.from({ length: 100 }, (_, i) =>
    issue(200 + i, { user: { login: "someone-else" } })
  );
  let reads = 0;
  const api = {
    async request(method, path) {
      if (!path.startsWith(ROOT + "/issues?")) return s.api.request(method, path);
      if (++reads > 2) throw Error("Pagination did not stop after the duplicate page");
      return s.state.rows;
    },
  };
  assert.equal((await s.pickup({ api })).reason, "HOLD_QUEUE_EVIDENCE");
  assert.equal(reads, 2);
  assert.equal(s.state.posts.length, 0);
});

test("an issue edited during preflight is skipped before reservation", async () => {
  const s = await setup();
  s.state.issueChanges[11] = { body: "Changed after listing" };
  assert.equal((await s.pickup()).ok, true);
  assert.equal(s.state.posts[0].lifecycleId, root(12).id);
  assert.equal((await s.store.load(root(11).id)).lifecycle.reserved.runnerMs, 0);
});

test("cost evidence expiring after preflight still leaves the slot free", async () => {
  const s = await setup();
  let tick = now;
  const before = (await s.store.read()).ref;
  const result = await s.pickup({
    now: () => tick,
    services: { ...s.services, validUntil: new Date(now + 1000).toISOString() },
    transport: {
      preflight: async () => {
        tick = now + 1000;
        return { ok: true };
      },
      dispatch: async () => assert.fail("Expired evidence must not dispatch"),
    },
  });
  assert.equal(result.reason, "HOLD_COST_CONFIGURATION");
  const held = await s.store.read();
  assert.notEqual(held.ref, before);
  assert.equal(held.state.stageIntent, undefined);
  assert.equal(
    Object.values(held.state.supervision.windows)[0].last.decision.reason,
    result.reason
  );
});

test("the durable drill receipt blocks ordinary pickup after issue markers disappear", async () => {
  const s = await setup();
  const { MonitorStore, emptyMonitorState } = require("../factory/monitor-state.cjs");
  const id = "12345678-1234-4234-8234-123456789012";
  await new MonitorStore(s.metadata, "drill").save(
    {
      ...emptyMonitorState(),
      incidents: {
        [id]: {
          id,
          issue: 11,
          at: new Date(now).toISOString(),
          day: "2026-11-29",
          phase: "open",
          recovered: true,
          criteriaHash: c.hash("old drill criteria"),
          source: { runId: "1", runAttempt: 1, workflowSha: host },
        },
      },
    },
    null
  );
  assert.equal((await s.pickup()).ok, true);
  assert.equal(s.state.posts[0].lifecycleId, root(12).id);
  assert.equal((await s.store.load(root(11).id)).lifecycle.reserved.runnerMs, 0);
});

test("only a proved protected-main advance replaces an unarmed reservation within the original quota", async () => {
  const s = await setup();
  await s.pickup();
  const { stageIntent: first } = (await s.store.read()).state;
  const nextHead = "d".repeat(40);
  s.advance(nextHead);
  assert.equal((await s.pickup()).reason, "HOLD_STAGE_WORKFLOW_PROVENANCE");
  assert.equal((await s.store.read()).state.stageIntent.grantId, first.grantId);
  s.state.main = { protected: true, commit: { sha: nextHead } };
  s.advance(nextHead);
  assert.equal((await s.pickup()).ok, true);
  const { lifecycle } = await s.store.load(first.lifecycleId);
  const { stageIntent: next } = (await s.store.read()).state;
  const retired = lifecycle.runnerBudget.grants[first.grantId];
  assert.equal(retired.status, "unsent");
  assert.equal(retired.unsentReason, "WORKFLOW_REVISION_CHANGED");
  assert.equal(retired.actualRunnerMs, null);
  assert.equal(retired.terminalDigest, null);
  assert.notEqual(next.grantId, first.grantId);
  assert.equal(next.lifecycleId, first.lifecycleId);
  assert.equal(lifecycle.runnerBudget.grants[next.grantId].identity.workflowSha, nextHead);
  assert.deepEqual(lifecycle.approved, root(11).approved);
  assert.equal(lifecycle.reserved.runnerMs, retired.runnerMs);
  assert.deepEqual(lifecycle.consumed, root(11).consumed);
});

test("the next pickup dispatches the same unarmed grant and keeps the original runner allowance", async () => {
  const s = await setup();
  const stoppedAfterClaim = {
    preflight: async ({ lifecycle }) => lifecycle.issue === 11
      ? { ok: true } : { ok: false, reason: "HOLD_STAGE_WORKFLOW_AUTHORITY" },
    dispatch: async () => ({ ok: false, reason: "HOLD_STAGE_CHANGED" }),
  };
  assert.equal((await s.pickup({ transport: stoppedAfterClaim })).reason, "HOLD_STAGE_CHANGED");
  const before = await s.store.read();
  const intent = before.state.stageIntent;
  const { lifecycle: reserved } = await s.store.load(intent.lifecycleId, before);
  assert.equal(Object.hasOwn(intent, "dispatch"), false);
  assert.equal(s.state.posts.length, 0);

  s.advance();
  assert.equal((await s.pickup()).ok, true);
  assert.deepEqual(s.state.posts, [intent]);
  const { lifecycle: resumed } = await s.store.load(intent.lifecycleId);
  assert.deepEqual(resumed.runnerBudget.grants, reserved.runnerBudget.grants);
  assert.deepEqual(resumed.approved, reserved.approved);
  assert.deepEqual(resumed.consumed, reserved.consumed);
});

test("an edited issue retires its unarmed claim and allows the next issue to start", async () => {
  const s = await setup();
  await s.pickup();
  const { stageIntent: first } = (await s.store.read()).state;
  s.state.issueChanges[11] = { state: "closed" };
  s.advance();
  assert.equal((await s.pickup()).ok, true);
  const { lifecycle } = await s.store.load(first.lifecycleId);
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "EVIDENCE_STALE");
  assert.equal(lifecycle.runnerBudget.grants[first.grantId].status, "unsent");
  assert.equal(
    lifecycle.runnerBudget.grants[first.grantId].unsentReason,
    "SOURCE_EVIDENCE_CHANGED"
  );
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(s.state.posts.at(-1).lifecycleId, root(12).id);
});

test("an unavailable issue frees the definitely unsent slot without recording a criteria change", async () => {
  const s = await setup();
  await s.pickup();
  const { stageIntent: first } = (await s.store.read()).state;
  s.state.issueChanges[11] = Object.assign(Error("Not found"), { status: 404 });
  s.advance();
  assert.equal((await s.pickup()).ok, true);
  const { lifecycle } = await s.store.load(first.lifecycleId);
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.reason, null);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(
    lifecycle.runnerBudget.grants[first.grantId].unsentReason,
    "SOURCE_EVIDENCE_UNAVAILABLE"
  );
  assert.equal(s.state.posts.at(-1).lifecycleId, root(12).id);
});

test("the native schedule and authenticated Free timer admit one queue check in a shared window", async () => {
  const s = await setup();
  const [native, external] = await Promise.all([s.pickup(), s.pickup(s.timer())]);
  assert.equal([native, external].filter((result) => result.ok).length, 1);
  assert.equal(s.state.posts.length, 1);
  const snapshot = await s.store.read();
  assert.equal(Object.keys(snapshot.state.supervision.windows).length, 1);
  const last = Object.values(snapshot.state.supervision.windows)[0].last;
  const archived = await s.store.readJson("supervision/" + last.runId + ".json", snapshot.ref);
  assert.deepEqual(archived, last);
  assert.equal(archived.decision.lifecycleId, root(11).id);
  const duplicate = await s.pickup(s.timer({ number: "601" }));
  assert.equal(duplicate.reason, "SUPERVISION_DUPLICATE");
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("a Free timer selection recovers a missed event from the original queue", async () => {
  const s = await setup();
  const selected = await s.pickup(s.timer());
  assert.equal(selected.ok, true, selected.reason);
  const snapshot = await s.store.read();
  const receipt = await s.store.readJson("supervision/600.json", snapshot.ref);
  assert.equal(receipt.source, "timer");
  assert.equal(receipt.decision.lifecycleId, root(11).id);
  assert.deepEqual((await s.store.load(root(11).id)).lifecycle.approved, root(11).approved);
});

test("stale or forged timer evidence and unverified free controls leave the ledger untouched", async () => {
  const s = await setup();
  const before = (await s.store.read()).ref;
  const stale = s.timer({ at: s.clock.value - PICKUP_WINDOW_MS });
  assert.equal((await s.pickup(stale)).reason, "HOLD_STAGE_PICKUP_PROVENANCE");
  const claimed = s.timer();
  s.sources["600"].actor.id = 1;
  assert.equal((await s.pickup(claimed)).reason, "HOLD_STAGE_PICKUP_PROVENANCE");
  const unknown = s.timer();
  assert.equal(
    (await s.pickup({ ...unknown, services: s.services })).reason,
    "HOLD_COST_CONFIGURATION"
  );
  assert.equal((await s.store.read()).ref, before);
  assert.equal(s.state.posts.length, 0);
});

test("a rejected external tick has no fallback request and native scheduling remains eligible", async () => {
  const s = await setup();
  const { dispatchPickup } = await import("../../ops/cloudflare-pickup/worker.mjs");
  const calls = [];
  await assert.rejects(
    dispatchPickup(
      pickupWindowStart(s.clock.value),
      { GITHUB_DISPATCH_TOKEN: "fixture-token" },
      async (url, options) => {
        calls.push({ url, method: options.method });
        return { status: 429 };
      }
    ),
    /GitHub rejected pickup request/
  );
  assert.deepEqual(calls, [
    {
      url: "https://api.github.com/repos/haideearus/cypress-realworld-app/actions/workflows/factory-automatic.yml/dispatches",
      method: "POST",
    },
  ]);
  assert.equal((await s.pickup()).ok, true);
  const snapshot = await s.store.read();
  assert.equal((await s.store.readJson("supervision/450.json", snapshot.ref)).source, "schedule");
});

test("two closed missed windows degrade health without erasing the initial receipt", async () => {
  const s = await setup();
  s.state.rows = [];
  const start = pickupWindowStart(s.clock.value);
  assert.equal((await s.pickup()).reason, "NO_ELIGIBLE_STAGE");
  for (let i = 0; i < 3; ++i) s.advance();
  const degraded = await s.store.readSupervisionHealth();
  assert.equal(degraded.status, "degraded");
  assert.deepEqual(degraded.missingWindows, [
    start + PICKUP_WINDOW_MS,
    start + 2 * PICKUP_WINDOW_MS,
  ]);
  assert.equal((await s.pickup()).reason, "NO_ELIGIBLE_STAGE");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.supervision.startedWindow, start);
  assert.equal(Object.hasOwn(snapshot.state.supervision.windows, String(start)), false);
  assert.equal((await s.store.readJson("supervision/450.json", snapshot.ref)).window, start);
});

test("a new admission during an idle receipt is selected by the existing claimant", async () => {
  const s = await setup();
  s.state.rows = [];
  const finish = s.store.finishPickupWindow.bind(s.store);
  let closed = false;
  s.store.finishPickupWindow = async (...args) => {
    if (!closed) {
      closed = true;
      assert.equal(args[1].reason, "NO_ELIGIBLE_STAGE");
      await f.admit(s.store, root(13), "new-admission-during-observation");
      s.state.rows = [issue(13)];
    }
    return finish(...args);
  };
  const selected = await s.pickup();
  assert.equal(selected.ok, true, selected.reason);
  assert.equal(s.state.posts.length, 1);
  const snapshot = await s.store.read();
  const receipt = await s.store.readJson("supervision/450.json", snapshot.ref);
  assert.equal(receipt.decision.kind, "selected");
  assert.equal(receipt.decision.lifecycleId, root(13).id);
});

test("an unfinished window remains missed and the next authenticated check can proceed", async () => {
  const s = await setup();
  s.state.rows = [];
  const finish = s.store.finishPickupWindow.bind(s.store);
  s.store.finishPickupWindow = async () => {
    throw Error("Local fixture lost observation write");
  };
  const result = await s.pickup();
  assert.equal(result.supervisionReason, "HOLD_SUPERVISION_RECEIPT");
  const incomplete = await s.store.read();
  const window = pickupWindowStart(s.clock.value);
  const row = incomplete.state.supervision.windows[String(window)];
  assert.equal(row.last, null);
  assert.ok(row.claim);
  assert.equal((await s.pickup(s.timer())).reason, "SUPERVISION_IN_PROGRESS");
  assert.equal((await s.store.read()).ref, incomplete.ref);
  s.advance();
  assert.deepEqual((await s.store.readSupervisionHealth()).missingWindows, [window]);
  s.store.finishPickupWindow = finish;
  assert.equal((await s.pickup()).reason, "NO_ELIGIBLE_STAGE");
});

test("authenticated native and timer pickup admit one funded weekly root and reuse it on the next wake", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  const decisions = await Promise.all([s.pickup(), s.pickup(s.timer())]);
  assert.ok(
    decisions.some((result) => result.reason === "HOLD_STAGE_WORKFLOW_AUTHORITY"),
    JSON.stringify(decisions)
  );
  const id = planId(s.clock.value);
  const snapshot = await s.store.read();
  const root = (await s.store.load(id, snapshot)).lifecycle;
  assert.equal(root.kind, "plan");
  assert.equal(root.phase, "plan");
  assert.equal(root.status, "queued");
  assert.equal(root.head, host);
  assert.equal(root.approved.runnerMs, planProfile.totalRunnerMs);
  assert.equal(root.reserved.runnerMs, 0);
  assert.equal(snapshot.state.stageIntent, undefined);
  assert.equal(
    Object.values(snapshot.state.mutations).filter((entry) => entry.lifecycleId === id).length,
    1
  );
  s.advance();
  s.state.planWorkerReady = true;
  const selected = await s.pickup();
  assert.equal(selected.ok, true, selected.reason);
  assert.equal(selected.owner.lifecycleId, id);
  const current = await s.store.read();
  const final = (await s.store.load(id, current)).lifecycle;
  assert.equal(final.approved.runnerMs, root.approved.runnerMs);
  assert.equal(final.reserved.runnerMs, 122000);
  assert.equal(s.state.posts.length, 1);
  assert.equal(
    Object.values(current.state.mutations).filter(
      (entry) => entry.lifecycleId === id && entry.operation === "admit"
    ).length,
    1
  );
});

test("weekly pickup keeps approved app work first and refuses an untested or unfunded week", async () => {
  const s = await setup({ weekly: true });
  const selected = await s.pickup();
  assert.equal(selected.owner.lifecycleId, root(11).id);
  assert.equal(
    Object.values((await s.store.read()).state.sources).includes(planId(s.clock.value)),
    false
  );

  const noCi = await setup({ weekly: true });
  noCi.state.rows = [];
  noCi.state.ciPassed = false;
  assert.equal((await noCi.pickup()).reason, "CURRENT_MAIN_CI_REQUIRED");
  assert.equal(
    Object.values((await noCi.store.read()).state.sources).includes(planId(noCi.clock.value)),
    false
  );

  const unmetered = await setup({ weekly: true, funded: false });
  unmetered.state.rows = [];
  assert.equal((await unmetered.pickup()).reason, "HOLD_POLICY_NOT_SELECTED");
  assert.equal(
    Object.values((await unmetered.store.read()).state.sources).includes(
      planId(unmetered.clock.value)
    ),
    false
  );
});

test("weekly admission crossing the ledger-write boundary cannot mint a root for either week", async () => {
  const s = await setup({ weekly: true, start: Date.parse("2026-11-29T21:59:59.500Z") });
  s.state.rows = [];
  const old = planId(s.clock.value);
  const request = s.metadata.request.bind(s.metadata);
  let changed = false;
  s.metadata.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(({ path }) => path === "lifecycles/" + old + ".json")
    ) {
      s.clock.value += 1000;
      changed = true;
    }
    return result;
  };
  const picked = await s.pickup();
  assert.equal(changed, true);
  assert.equal(picked.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  const snapshot = await s.store.read();
  assert.equal(Object.hasOwn(snapshot.state.lifecycleIndex, old), false);
  assert.equal(Object.hasOwn(snapshot.state.lifecycleIndex, planId(s.clock.value)), false);
  assert.equal(s.state.posts.length, 0);
});

test("a CI transport failure produces a held weekly observation without stranding the pickup window", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  s.api.pages = async () => {
    throw Error("Synthetic Actions read failure");
  };
  const result = await s.pickup();
  assert.equal(result.reason, "HOLD_QUEUE_EVIDENCE");
  const snapshot = await s.store.read();
  assert.equal(Object.hasOwn(snapshot.state.lifecycleIndex, planId(s.clock.value)), false);
  const receipt = await s.store.readJson("supervision/450.json", snapshot.ref);
  assert.equal(receipt.decision.reason, "HOLD_QUEUE_EVIDENCE");
});

test("a new protected main head during admission preparation leaves the week unallocated", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  const root = planId(s.clock.value);
  const request = s.metadata.request.bind(s.metadata);
  s.metadata.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(({ path }) => path === "lifecycles/" + root + ".json")
    )
      s.state.main.commit.sha = "e".repeat(40);
    return result;
  };
  assert.equal((await s.pickup()).reason, "HOLD_WEEKLY_PLAN_HEAD");
  assert.equal(Object.hasOwn((await s.store.read()).state.lifecycleIndex, root), false);
});

async function openProductionIncident(s) {
  const { MonitorStore, emptyMonitorState } = require("../factory/monitor-state.cjs");
  const id = "22345678-1234-4234-8234-123456789012";
  await new MonitorStore(s.metadata).save(
    {
      ...emptyMonitorState(),
      active: id,
      incidents: {
        [id]: {
          id,
          issue: 10,
          at: new Date(now).toISOString(),
          day: "2026-11-29",
          phase: "open",
          recovered: false,
          criteriaHash: c.hash("open incident"),
          source: { runId: "1", runAttempt: 1, workflowSha: host },
        },
      },
    },
    null
  );
}

test("an open production incident takes priority over weekly plan admission", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  await openProductionIncident(s);
  assert.equal((await s.pickup()).reason, "PRODUCTION_INCIDENT_ACTIVE");
  assert.equal(
    Object.hasOwn((await s.store.read()).state.lifecycleIndex, planId(s.clock.value)),
    false
  );
});

test("a newly admitted visible app issue wins when the weekly priority snapshot changes", async () => {
  const s = await setup({ weekly: true });
  s.state.planWorkerReady = true;
  const request = s.api.request.bind(s.api);
  let added = false;
  s.api.request = async (method, path) => {
    if (path.startsWith(ROOT + "/issues?") && !added) {
      added = true;
      await f.admit(s.store, root(13), "concurrent-app-admission");
      s.state.rows = [issue(13)];
    }
    return request(method, path);
  };
  const outcome = await s.pickup();
  assert.equal(outcome.owner?.lifecycleId, root(13).id);
  assert.equal(
    Object.hasOwn((await s.store.read()).state.lifecycleIndex, planId(s.clock.value)),
    false
  );
});

test("a Sunday wake that reaches the priority scan after rollover cannot admit Monday's plan", async () => {
  const s = await setup({ weekly: true, start: Date.parse("2026-11-29T21:59:59.500Z") });
  s.state.rows = [];
  const before = planId(s.clock.value);
  const request = s.api.request.bind(s.api);
  s.api.request = async (method, path) => {
    if (path.startsWith(ROOT + "/issues?")) s.clock.value += 1000;
    return request(method, path);
  };
  assert.equal((await s.pickup()).reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  const snapshot = await s.store.read();
  assert.equal(Object.hasOwn(snapshot.state.lifecycleIndex, before), false);
  assert.equal(Object.hasOwn(snapshot.state.lifecycleIndex, planId(s.clock.value)), false);
});

test("disabling weekly planning returns an unarmed grant and lets an admitted app issue proceed", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  s.state.planWorkerReady = true;
  const first = await s.pickup();
  assert.equal(first.ok, true, first.reason);
  const id = first.owner.lifecycleId;
  const pending = (await s.store.read()).state.stageIntent;
  // The fixture records the handoff while leaving the write-ahead intent unarmed.
  s.state.posts.length = 0;
  s.env.FACTORY_FEATURE_MODE = "off";
  s.state.rows = [issue(11)];
  s.advance();
  assert.equal((await s.pickup()).owner?.lifecycleId, root(11).id);
  const plan = (await s.store.load(id)).lifecycle;
  assert.equal(plan.runnerBudget.grants[pending.grantId].status, "unsent");
  assert.equal(plan.runnerBudget.grants[pending.grantId].unsentReason, "WEEKLY_PLAN_DEFERRED");
  assert.equal(plan.status, "queued");
  assert.equal(plan.approved.runnerMs, planProfile.totalRunnerMs);
  assert.equal(plan.reserved.runnerMs, 0);
  assert.equal(s.state.posts.length, 1);
});

test("an incident arriving just after weekly claim withdraws the unarmed grant without reporting a dispatch", async () => {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  s.state.planWorkerReady = true;
  const mutate = s.store.mutateLifecycle.bind(s.store);
  s.store.mutateLifecycle = async (options, fn) => {
    const saved = await mutate(options, fn);
    if (options.mutationId.startsWith("stage-claim:")) await openProductionIncident(s);
    return saved;
  };
  const outcome = await s.pickup();
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "STAGE_UNSENT_RECONCILED");
  assert.equal(s.state.posts.length, 0);
  const current = await s.store.read();
  assert.equal(current.state.stageIntent, null);
  const plan = (await s.store.load(planId(s.clock.value), current)).lifecycle;
  assert.equal(Object.values(plan.runnerBudget.grants)[0].unsentReason, "WEEKLY_PLAN_DEFERRED");
  assert.equal(plan.reserved.runnerMs, 0);
});

async function unstartedWeeklyRoot() {
  const s = await setup({ weekly: true });
  s.state.rows = [];
  assert.equal((await s.pickup()).reason, "HOLD_STAGE_WORKFLOW_AUTHORITY");
  const id = planId(s.clock.value);
  const load = async () => (await s.store.load(id)).lifecycle;
  const next = "e".repeat(40);
  const advanceMain = () => {
    s.state.main.commit.sha = next;
    s.advance(next);
  };
  return { s, id, load, next, advanceMain };
}

test("a changed protected main withdraws the old unsent grant and dispatches on the same weekly root", async () => {
  const { s, id, load, next, advanceMain } = await unstartedWeeklyRoot();
  const snapshot = await s.store.read();
  const prior = await load();
  const engine = require("../factory/lifecycle-engine.cjs");
  const workflowPath = require("../factory/stage-dispatch-contract.cjs").STAGE_WORKFLOW;
  const selection = engine.selectNextStage({
    state: snapshot.state,
    queue: [prior],
    now: new Date(s.clock.value).toISOString(),
  });
  assert.equal(
    (
      await engine.claimStage({
        store: s.store,
        api: s.api,
        selection,
        expectedRef: snapshot.ref,
        grantId: "old-weekly-grant",
        now: s.clock.value,
        identity: { workflowPath, workflowSha: host, head: host, requestKey: "old-weekly-grant" },
      })
    ).ok,
    true
  );

  advanceMain();
  s.state.planWorkerReady = true;
  const result = await s.pickup();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.owner.lifecycleId, id);
  const anchored = await load();
  assert.equal(anchored.head, next);
  assert.deepEqual(anchored.approved, prior.approved);
  assert.deepEqual(anchored.consumed, prior.consumed);
  assert.equal(anchored.runnerBudget.grants["old-weekly-grant"].status, "unsent");
  assert.equal(anchored.runnerBudget.grants["old-weekly-grant"].identity.head, host);
  const current = await s.store.read();
  const grant = anchored.runnerBudget.grants[current.state.stageIntent.grantId];
  assert.equal(grant.identity.head, next);
  assert.equal(s.state.posts.length, 1);
  const receipts = Object.values(current.state.mutations).filter(
    (record) => record.lifecycleId === id
  );
  assert.equal(receipts.filter((record) => record.operation === "admit").length, 1);
});

test("an existing weekly root waits for new-head CI and gives eligible app work the slot first", async () => {
  const { s, load, advanceMain } = await unstartedWeeklyRoot();
  advanceMain();
  s.state.planWorkerReady = true;
  s.state.ciHead = host;
  assert.equal((await s.pickup()).reason, "CURRENT_MAIN_CI_REQUIRED");
  assert.equal((await load()).head, host);
  s.advance();
  s.state.ciHead = undefined;
  s.state.rows = [issue(11)];
  assert.equal((await s.pickup()).owner?.lifecycleId, root(11).id);
  assert.equal((await load()).head, host);
});

test("a newer main appearing while the refresh is prepared leaves the weekly anchor unchanged", async () => {
  const { s, id, load, advanceMain } = await unstartedWeeklyRoot();
  advanceMain();
  s.state.planWorkerReady = true;
  const request = s.metadata.request.bind(s.metadata);
  let raced = false;
  s.metadata.request = async (method, path, body) => {
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(({ path }) => path === "lifecycles/" + id + ".json")
    ) {
      raced = true;
      s.state.main.commit.sha = "d".repeat(40);
    }
    return request(method, path, body);
  };
  const result = await s.pickup();
  assert.equal(raced, true);
  assert.equal(result.reason, "HOLD_WEEKLY_PLAN_HEAD");
  const lifecycle = await load();
  assert.equal(lifecycle.head, host);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(s.state.posts.length, 0);
});

test("an owner stop during weekly source refresh preserves the old anchor and frees the queue for resume", async () => {
  const { s, id, load, advanceMain } = await unstartedWeeklyRoot();
  advanceMain();
  s.state.planWorkerReady = true;
  const request = s.metadata.request.bind(s.metadata);
  let raced = false;
  s.metadata.request = async (method, path, body) => {
    if (
      !raced &&
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(({ path }) => path === "lifecycles/" + id + ".json")
    ) {
      raced = true;
      const current = await s.store.read();
      await s.store.save({ ...current.state, stopped: true }, {}, current.ref);
    }
    return request(method, path, body);
  };
  const result = await s.pickup();
  assert.equal(raced, true);
  assert.equal(result.ok, false);
  const view = await s.store.read();
  assert.equal(view.state.stopped, true);
  assert.equal(view.state.stageIntent, undefined);
  assert.deepEqual(view.state.activeTickets, {});
  assert.equal((await load()).head, host);
  assert.equal(s.state.posts.length, 0);
});

test("fixed functional discovery uses the shared slot and a single paid-path-free cadence grant during Claude quota wait", async () => {
  const s = await setup({ functional: true });
  s.state.rows = [];
  const mutationId = "stage-release:" + c.hash("old-claude-wait");
  await s.store.mutateLifecycle(
    {
      id: root(10).id,
      expectedRef: (await s.store.read()).ref,
      mutationId,
    },
    ({ lifecycle }) => ({ lifecycle })
  );
  let snapshot = await s.store.read();
  await s.store.save(
    {
      ...snapshot.state,
      providerBlocks: {
        unknown: {
          lifecycleId: root(10).id,
          mutationId,
          resetAt: null,
        },
      },
    },
    {},
    snapshot.ref
  );
  const result = await s.pickup();
  assert.equal(result.ok, true, result.reason);
  snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(result.owner.lifecycleId, snapshot);
  assert.equal(lifecycle.phase, "discover");
  assert.match(lifecycle.sourceKey, /^discover:b{40}:functional-browser:2026-11-29T0212Z$/);
  assert.equal(lifecycle.approved.runnerMs, functionalProfile.totalRunnerMs);
  assert.equal(lifecycle.reserved.runnerMs, 122000);
  assert.deepEqual(lifecycle.consumed, c.zero());
  assert.equal(s.state.posts.length, 1);
  assert.equal(Object.keys(snapshot.state.activeTickets).length, 0);
  assert.equal(Object.hasOwn(snapshot.state.providerBlocks, "unknown"), true);
  assert.equal(
    Object.values(snapshot.state.mutations).filter(
      (entry) => entry.operation === "admit" && entry.lifecycleId === lifecycle.id
    ).length,
    1
  );
});

test("functional discovery waits for exact current-main CI, a measured profile and the foreground queue", async () => {
  const s = await setup({ functional: true });
  assert.equal((await s.pickup()).owner?.lifecycleId, root(11).id);

  const noCi = await setup({ functional: true });
  noCi.state.rows = [];
  noCi.state.ciPassed = false;
  assert.equal((await noCi.pickup()).reason, "CURRENT_MAIN_CI_REQUIRED");
  assert.equal(noCi.state.posts.length, 0);
  assert.equal(
    Object.keys((await noCi.store.read()).state.sources).some((key) => key.startsWith("discover:")),
    false
  );

  const noProfile = await setup({ functional: true, funded: false });
  noProfile.state.rows = [];
  assert.equal((await noProfile.pickup()).reason, "HOLD_POLICY_NOT_SELECTED");
  assert.equal(noProfile.state.posts.length, 0);
});

const dependencyKey = "d".repeat(64);
const dependencyHead = "e".repeat(40);

async function dependencyStageFixture(options = {}) {
  const s = await setup();
  const index = require("../factory/native-ci-index.cjs");
  const alert = require("../factory/dependency-alert-repair.cjs");
  const { alertBranch } = require("../factory/dependency-contract.cjs");
  const registryRef = "f".repeat(40);
  const repo = s.sources[s.env.GITHUB_RUN_ID].repository;
  const candidate = {
    phase: "ready",
    name: "example",
    candidate: "1.1.0",
    day: "2026-11-28",
    base: host,
    head: dependencyHead,
    issue: 77,
    pr: 78,
    ...options.row,
  };
  const registry = { version: 1, cursor: 0, records: { [dependencyKey]: candidate } };
  const ciProfile = {
    ...profile,
    totalRunnerMs: 6500000,
    reviewReserveMs: 122000,
    jobs: {
      ...profile.jobs,
      review: [{ ...job("stage"), recordsTokens: true }, job("observe")],
      ci: Object.entries(index.CI_TIMEOUTS).map(([key, timeoutMinutes]) => ({
        ...job(key),
        timeoutMinutes,
        cleanupMs: index.CI_CLEANUP_MS,
      })),
    },
  };
  if (!options.unfunded)
    s.store.selectRunnerProfile = (kind) =>
      kind === "ticket"
        ? { ok: true, profile: ciProfile, digest: c.hash(ciProfile) }
        : { ok: false };
  s.state.rows = [];
  Object.assign(s.env, {
    FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED: "true",
    FACTORY_GITHUB_APP_SLUG: "fixture-publisher",
  });
  const sourceReads = [];
  const core = s.api.request;
  s.api.request = async (method, url) => {
    assert.equal(method, "GET");
    sourceReads.push(url);
    if (url === ROOT + "/git/ref/heads/factory/dependency-alerts")
      return { object: { sha: registryRef } };
    if (url === ROOT + "/contents/dependency-alerts.json?ref=" + registryRef)
      return {
        type: "file",
        encoding: "base64",
        content: Buffer.from(JSON.stringify(registry)).toString("base64"),
      };
    if (url === ROOT + "/pulls/" + candidate.pr)
      return {
        number: candidate.pr,
        state: "open",
        draft: false,
        user: { login: "fixture-publisher[bot]", type: "Bot", id: 802 },
        head: {
          ref: alertBranch(Object.keys(registry.records)[0]),
          sha: candidate.head,
          repo: { ...repo, ...options.proposalRepo },
        },
        base: { ref: "main", sha: candidate.base, repo },
        ...options.pr,
      };
    if (url === ROOT + "/issues/" + candidate.issue)
      return {
        number: candidate.issue,
        state: "open",
        user: { login: "github-actions[bot]", type: "Bot", id: 41898282 },
        title: alert.issueTitle(candidate),
        body: alert.issueBody(Object.keys(registry.records)[0], candidate),
        labels: [{ name: alert.READY_LABEL }],
        ...options.issue,
      };
    if (url === ROOT + "/compare/" + candidate.base + "..." + candidate.head)
      return {
        behind_by: 0,
        merge_base_commit: { sha: candidate.base },
        files: [{ filename: "yarn.lock", status: "modified" }],
        ...options.comparison,
      };
    if (url === ROOT + "/contents/" + index.CI_WORKFLOW + "?ref=" + host)
      return { type: "file", path: index.CI_WORKFLOW, sha: index.CI_WORKFLOW_BLOB };
    return core(method, url);
  };
  return { ...s, sourceReads, candidate, registry, ciProfile, index };
}

test("protected pickup atomically admits one dependency scope and reserves the exact native CI route", async () => {
  const s = await dependencyStageFixture();
  const outcome = await s.pickup();
  assert.equal(outcome.reason, "DEPENDENCY_CI_RESERVED");
  const sourceKey = "dependency-alert:" + dependencyKey;
  const snapshot = await s.store.read();
  const id = snapshot.state.sources[sourceKey];
  assert.ok(id);
  const { lifecycle } = await s.store.load(id, snapshot);
  assert.equal(lifecycle.sourceKey, sourceKey);
  assert.equal(lifecycle.phase, "ci");
  assert.equal(lifecycle.status, "waiting-ci");
  assert.equal(lifecycle.head, dependencyHead);
  assert.equal(lifecycle.approved.runnerMs, s.ciProfile.totalRunnerMs);
  assert.equal(lifecycle.consumed.runnerMs, 0);
  assert.equal(lifecycle.dependencyOrigin.pullRequest, 78);
  const routes = Object.values(snapshot.state.nativeCI);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].lifecycleId, id);
  assert.equal(routes[0].target.pullRequest, 78);
  const grants = Object.values(lifecycle.runnerBudget.grants);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].status, "reserved");
  assert.ok(lifecycle.reserved.runnerMs > 0);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.deepEqual(s.state.posts, []);

  s.advance();
  await s.pickup();
  const prior = await s.store.load(id);
  assert.deepEqual(prior.lifecycle.runnerBudget.grants, lifecycle.runnerBudget.grants);

  s.candidate.pr = 79;
  s.candidate.issue = 80;
  s.advance();
  const changed = await s.pickup();
  assert.equal(changed.reason, "HOLD_DEPENDENCY_PROPOSAL_CHANGED");
  const current = await s.store.read();
  assert.equal(current.state.sources[sourceKey], id);
  assert.equal(Object.values(current.state.nativeCI).length, 1);
  assert.equal(
    Object.keys(current.state.lifecycleIndex).length,
    Object.keys(snapshot.state.lifecycleIndex).length
  );
});

test("held, closed, forged and unfunded dependency proposals do not acquire a lifecycle", async (t) => {
  for (const [name, setup] of [
    ["resolved registry", { row: { phase: "resolved" } }],
    ["edited tracking issue", { issue: { body: "Changed criteria" } }],
    ["closed tracking issue", { issue: { state: "closed" } }],
    ["wrong publisher", { pr: { user: { login: "imposter[bot]", id: 802, type: "Bot" } } }],
    ["foreign diff", { comparison: { files: [{ filename: "src/App.tsx", status: "modified" }] } }],
    ["private proposal repository", { proposalRepo: { private: true } }],
    ["no installed native CI bounds", { unfunded: true }],
  ]) {
    await t.test(name, async () => {
      const s = await dependencyStageFixture(setup);
      const outcome = await s.pickup();
      assert.notEqual(outcome.reason, "DEPENDENCY_CI_RESERVED");
      const snapshot = await s.store.read();
      assert.equal(snapshot.state.sources["dependency-alert:" + dependencyKey], undefined);
      assert.deepEqual(snapshot.state.nativeCI || {}, {});
      assert.deepEqual(s.state.posts, []);
    });
  }
});

function dependencyCI(s) {
  const repo = s.sources[s.env.GITHUB_RUN_ID].repository;
  const { CI_WORKFLOW } = s.index;
  const run = {
    id: 550,
    run_attempt: 1,
    workflow_id: 84,
    event: "pull_request",
    head_sha: dependencyHead,
    head_branch: "agent/dependency-alert-" + dependencyKey,
    path: CI_WORKFLOW,
    repository: repo,
    head_repository: repo,
    actor: { id: 802, login: "fixture-publisher[bot]" },
    triggering_actor: { id: 802, login: "fixture-publisher[bot]" },
    status: "in_progress",
    pull_requests: [{ number: s.candidate.pr, head: { repo }, base: { ref: "main", repo } }],
  };
  const transport = s.api.request;
  s.api.request = async (method, path) => {
    assert.equal(method, "GET");
    if (path === ROOT + "/actions/workflows/factory-ci.yml")
      return { id: 84, path: CI_WORKFLOW, state: "active" };
    if (path === ROOT + "/actions/runs/550" || path === ROOT + "/actions/runs/550/attempts/1")
      return structuredClone(run);
    if (path === ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100") {
      const jobs = Object.keys(s.index.CI_TIMEOUTS).map((name, i) => ({
        name,
        id: 551 + i,
        run_id: 550,
        run_attempt: 1,
        head_sha: dependencyHead,
        status: "completed",
        conclusion: "success",
        started_at: "2026-11-29T08:00:05.000Z",
        completed_at: "2026-11-29T08:00:15.000Z",
      }));
      return { total_count: jobs.length, jobs };
    }
    return transport(method, path);
  };
  const ci = require("../factory/ci-admission.cjs");
  const input = { store: s.store, api: s.api, runId: "550", runAttempt: 1 };
  return { ci, input, run };
}

test("native CI rechecks the dependency issue before heavy jobs and settles exact usage even after an edit", async () => {
  const issue = {};
  const proposalRepo = {};
  const s = await dependencyStageFixture({ issue, proposalRepo });
  const admitted = await s.pickup();
  assert.equal(admitted.reason, "DEPENDENCY_CI_RESERVED");
  const id = admitted.lifecycleId;
  const { ci, input, run } = dependencyCI(s);
  const authorize = () =>
    ci.authorizeNativeCI({
      ...input,
      context: { runId: "550", runAttempt: 1, workflowSha: host },
    });
  issue.body = "Edited before binding";
  assert.equal((await ci.bindNativeCI(input)).reason, "HOLD_CI_PROVENANCE");
  delete issue.body;
  assert.equal((await ci.bindNativeCI(input)).ok, true);
  assert.equal((await authorize()).ok, true);
  proposalRepo.private = true;
  assert.equal((await authorize()).reason, "HOLD_CI_AUTHORIZATION");
  delete proposalRepo.private;
  issue.body = "Edited dependency scope";
  assert.equal((await authorize()).reason, "HOLD_CI_AUTHORIZATION");
  run.status = "completed";
  run.conclusion = "success";
  assert.equal((await ci.settleNativeCI(input)).ok, true);
  assert.equal((await ci.settleNativeCI(input)).ok, true);

  const after = (await s.store.load(id)).lifecycle;
  assert.equal(after.consumed.runnerMs, 40000);
  assert.equal(after.reserved.runnerMs, 0);
  assert.equal(after.approved.runnerMs, s.ciProfile.totalRunnerMs);
  assert.equal(after.phase, "ci");
  assert.equal(after.status, "waiting-ci");
  assert.equal(Object.values(after.runnerBudget.grants)[0].status, "settled");
  delete issue.body;
  const beforeReview = await s.store.read();
  await assert.rejects(
    () =>
      s.store.mutateLifecycle(
        {
          id,
          expectedRef: beforeReview.ref,
          mutationId: "fixture-unguarded-dependency-review",
        },
        ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "review", status: "queued" } })
      ),
    { code: "HOLD_DEPENDENCY_REVIEW_EVIDENCE" }
  );

  const request = s.metadata.request.bind(s.metadata);
  let changedDuringReviewWrite = false;
  s.metadata.request = async (method, path, body) => {
    if (
      !changedDuringReviewWrite &&
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some((entry) => entry.path === "lifecycles/" + id + ".json")
    ) {
      changedDuringReviewWrite = true;
      issue.body = "Changed while queuing review";
    }
    return request(method, path, body);
  };
  assert.equal((await ci.settleNativeCI(input)).ok, true);
  assert.equal(changedDuringReviewWrite, true);
  assert.equal((await s.store.load(id)).lifecycle.phase, "ci");
  delete issue.body;
  assert.equal((await ci.settleNativeCI(input)).ok, true);
  const advanced = (await s.store.load(id)).lifecycle;
  assert.equal(advanced.phase, "review");
  assert.equal(advanced.status, "queued");
  assert.deepEqual(advanced.runnerBudget, after.runnerBudget);
  assert.deepEqual(advanced.consumed, after.consumed);
});

test("an edited dependency issue during Git object preparation leaves no reachable CI route", async () => {
  const issue = {};
  const s = await dependencyStageFixture({ issue });
  const request = s.metadata.request.bind(s.metadata);
  let edited = false;
  s.metadata.request = async (method, path, body) => {
    if (
      !edited &&
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(
        (entry) => entry.path.startsWith("lifecycles/") && entry.path.endsWith(".json")
      )
    ) {
      edited = true;
      issue.body = "Edited at the final admission guard";
    }
    return request(method, path, body);
  };
  assert.equal((await s.pickup()).reason, "HOLD_DEPENDENCY_SOURCE");
  assert.equal(edited, true);
  const state = (await s.store.read()).state;
  assert.equal(state.sources["dependency-alert:" + dependencyKey], undefined);
  assert.deepEqual(state.nativeCI || {}, {});
});

test("an eligible owner repair takes the shared slot ahead of a new dependency proposal", async () => {
  const s = await dependencyStageFixture();
  s.state.rows = [issue(11)];
  assert.equal((await s.pickup()).owner?.lifecycleId, root(11).id);
  assert.equal(
    s.sourceReads.some((path) => path.includes("heads/factory/dependency-alerts")),
    false
  );
  assert.deepEqual((await s.store.read()).state.nativeCI || {}, {});
});

test("the final protected-main check is followed by current dependency PR and issue reads", async (t) => {
  for (const change of ["edit issue", "close proposal"]) {
    await t.test(change, async () => {
      const issue = {};
      const pr = {};
      const s = await dependencyStageFixture({ issue, pr });
      let preparing = false;
      let branches = 0;
      const write = s.metadata.request.bind(s.metadata);
      s.metadata.request = async (method, path, body) => {
        if (
          method === "POST" &&
          path === ROOT + "/git/trees" &&
          body.tree.some(
            (entry) => entry.path.startsWith("lifecycles/") && entry.path.endsWith(".json")
          )
        )
          preparing = true;
        return write(method, path, body);
      };
      const read = s.api.request.bind(s.api);
      s.api.request = async (method, path) => {
        const result = await read(method, path);
        if (preparing && path === ROOT + "/branches/main" && ++branches === 3) {
          if (change === "edit issue") issue.body = "Edited during protected main verification";
          else pr.state = "closed";
        }
        return result;
      };
      assert.equal((await s.pickup()).reason, "HOLD_DEPENDENCY_SOURCE");
      assert.ok(issue.body || pr.state);
      const state = (await s.store.read()).state;
      assert.equal(state.sources["dependency-alert:" + dependencyKey], undefined);
      assert.deepEqual(state.nativeCI || {}, {});
    });
  }
});

test("a recreated registry key with the same package and fix does not grant a second allowance", async () => {
  const s = await dependencyStageFixture();
  const first = await s.pickup();
  assert.equal(first.reason, "DEPENDENCY_CI_RESERVED");
  const duplicateKey = "a".repeat(64);
  delete s.registry.records[dependencyKey];
  s.candidate.issue = 80;
  s.candidate.pr = 81;
  s.registry.records[duplicateKey] = s.candidate;
  s.advance();
  assert.equal((await s.pickup()).reason, "HOLD_DEPENDENCY_SCOPE_EXISTS");
  const state = (await s.store.read()).state;
  assert.equal(state.sources["dependency-alert:" + duplicateKey], undefined);
  assert.equal(Object.values(state.nativeCI).length, 1);
  assert.equal(Object.values(state.nativeCI)[0].lifecycleId, first.lifecycleId);
});

test("a retained legacy scope blocks the same package and fix even after replacement by a new key", async () => {
  const s = await dependencyStageFixture();
  const old = { ...s.candidate, phase: "resolved" };
  const migrated = r.initializeRunnerBudget(f.lifecycle("issue:" + old.pr), s.ciProfile);
  await f.admit(s.store, migrated, "retained-dependency-pull");
  delete s.registry.records[dependencyKey];
  s.candidate.pr = 80;
  s.candidate.issue = 81;
  const key = "c".repeat(64);
  s.registry.records[key] = s.candidate;
  s.registry.records[dependencyKey] = old;

  assert.equal((await s.pickup()).reason, "HOLD_DEPENDENCY_LEGACY_USAGE");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.sources["issue:" + old.pr], migrated.id);
  assert.equal(snapshot.state.sources["dependency-alert:" + key], undefined);
  assert.deepEqual(snapshot.state.nativeCI || {}, {});
});

async function queuedDependencyReview() {
  const issueData = {};
  const s = await dependencyStageFixture({ issue: issueData });
  const admitted = await s.pickup();
  assert.equal(admitted.reason, "DEPENDENCY_CI_RESERVED");
  const { ci, input, run } = dependencyCI(s);
  assert.equal((await ci.bindNativeCI(input)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  assert.equal((await ci.settleNativeCI(input)).reviewQueued, true);
  s.advance();
  const id = admitted.lifecycleId;
  const adapter = {
    async preflight({ lifecycle, grant }) {
      assert.equal(lifecycle.id, id);
      assert.equal(grant.phase, "review");
      return { ok: true };
    },
    async dispatch({ grantId }) {
      const current = (await s.store.read()).state.stageIntent;
      assert.equal(current?.grantId, grantId);
      s.state.posts.push(current);
      return { ok: true, owner: { lifecycleId: id } };
    },
  };
  return { ...s, id, issueData, run, reviewPickup: () => s.pickup({ transport: adapter }) };
}

test("a dependency review is selected from its existing lifecycle after exact metered CI", async () => {
  const s = await queuedDependencyReview();
  const before = (await s.store.load(s.id)).lifecycle;
  const offered = await s.reviewPickup();
  assert.equal(offered.owner?.lifecycleId, s.id, offered.reason);
  const { lifecycle: after } = await s.store.load(s.id);
  assert.deepEqual(after.approved, before.approved);
  assert.deepEqual(after.consumed, before.consumed);
  assert.equal(after.reviewReserve.runnerMs, 0);
  assert.equal(after.reserved.runnerMs, 122000);
  assert.equal(s.state.posts.length, 1);
  assert.equal(Object.keys(after.runnerBudget.grants).length, 2);
});

test("a dependency review with a newer pending native rerun cannot claim or spend its review reserve", async () => {
  const s = await queuedDependencyReview();
  s.run.run_attempt = 2;
  s.run.status = "in_progress";
  s.run.conclusion = null;
  const result = await s.reviewPickup();
  assert.equal(result.reason, "HOLD_CI_PENDING");
  assert.equal(s.state.posts.length, 0);
  const { lifecycle } = await s.store.load(s.id);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.reviewReserve.runnerMs, 122000);
  assert.equal((await s.store.read()).state.stageIntent ?? null, null);
});

function dependencyReviewTransport(
  s,
  { invalidate, verdict = "passed", quotaMarker = false, readLog } = {}
) {
  const { STAGE_WORKFLOW, stageTag, runTitle } = require("../factory/stage-dispatch-contract.cjs");
  const { installedWorker, createStageTransport } = require("../factory/stage-transport.cjs");
  const repo = s.sources[s.env.GITHUB_RUN_ID].repository;
  const worker = {
    workflowId: "85",
    rulesetId: "86",
    actorId: "87",
    repositoryId: String(repo.id),
    workflowBlob: "c".repeat(40),
    jobs: s.ciProfile.jobs.review,
    outcomeJob: "observe",
  };
  const registry = {
    version: 1,
    records: [{ policyId: c.hash(s.ciProfile), phase: "review", worker }],
  };
  const tag = stageTag(host);
  const ref = "refs/tags/" + tag;
  const request = s.api.request;
  const workerStart = s.clock.value;
  let sent,
    terminal = false,
    observing = false,
    refReads = 0;
  s.api.request = async (method, url, body) => {
    if (method === "POST") {
      assert.equal(url, ROOT + "/actions/workflows/85/dispatches");
      sent = body.inputs;
      s.state.posts.push(sent);
      return { workflow_run_id: 552 };
    }
    assert.equal(method, "GET");
    if (url === ROOT) return structuredClone(repo);
    if (url === ROOT + "/actions/workflows/85")
      return { id: 85, path: STAGE_WORKFLOW, state: "active" };
    if (url === ROOT + "/contents/" + STAGE_WORKFLOW + "?ref=" + host)
      return { type: "file", path: STAGE_WORKFLOW, sha: worker.workflowBlob };
    if (url === ROOT + "/git/ref/tags/" + tag) {
      if (++refReads === 3 && invalidate) invalidate();
      return { ref, object: { type: "commit", sha: host } };
    }
    if (url === ROOT + "/rulesets/86")
      return {
        id: 86,
        target: "tag",
        source_type: "Repository",
        source: repo.full_name,
        enforcement: "active",
        bypass_actors: [],
        conditions: { ref_name: { exclude: [], include: [ref] } },
        rules: [{ type: "update" }, { type: "deletion" }],
      };
    if (url === ROOT + "/actions/runs/552/attempts/1")
      return {
        id: 552,
        run_attempt: 1,
        workflow_id: 85,
        path: STAGE_WORKFLOW,
        event: "workflow_dispatch",
        head_branch: tag,
        head_sha: host,
        status: terminal ? "completed" : "in_progress",
        conclusion: terminal ? "success" : null,
        repository: repo,
        head_repository: repo,
        actor: { id: 87 },
        triggering_actor: { id: 87 },
        display_title: runTitle(sent.nonce),
        created_at: new Date(s.clock.value).toISOString(),
      };
    if (url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100") {
      const row = {
        id: 554,
        name: "stage",
        run_id: 552,
        run_attempt: 1,
        head_sha: host,
        started_at: new Date(workerStart).toISOString(),
      };
      const at = (delta) => new Date(workerStart + delta).toISOString();
      if (!terminal) {
        const jobs = [{ ...row, status: "in_progress", conclusion: null, completed_at: null }];
        if (observing) {
          jobs[0] = { ...row, status: "completed", conclusion: "success", completed_at: at(2000) };
          jobs.push({
            ...row,
            id: 555,
            name: "observe",
            status: "in_progress",
            conclusion: null,
            started_at: at(3000),
            completed_at: null,
          });
        }
        return { total_count: jobs.length, jobs };
      }
      return {
        total_count: 2,
        jobs: [
          { ...row, status: "completed", conclusion: "success", completed_at: at(2000) },
          {
            ...row,
            id: 555,
            name: "observe",
            status: "completed",
            conclusion: "success",
            started_at: at(3000),
            completed_at: at(5000),
            steps: [
              {
                name: "Factory result passed",
                number: 1,
                status: "completed",
                conclusion: verdict === "passed" ? "success" : "skipped",
                started_at: at(3000),
                completed_at: at(4000),
              },
              {
                name: "Factory result rework",
                number: 2,
                status: "completed",
                conclusion: verdict === "rework" ? "success" : "skipped",
                started_at: at(3000),
                completed_at: at(4000),
              },
              {
                name: "Factory result failed",
                number: 3,
                status: "completed",
                conclusion: verdict === "failed" ? "success" : "skipped",
                started_at: at(3000),
                completed_at: at(4000),
              },
              ...(quotaMarker
                ? [
                    {
                      name: "Factory dependency quota receipt",
                      number: 4,
                      status: "completed",
                      conclusion: "success",
                      started_at: at(4000),
                      completed_at: at(4500),
                    },
                  ]
                : []),
            ],
          },
        ],
      };
    }
    return request(method, url, body);
  };
  if (readLog) {
    s.api.readJobLog = (jobId) => {
      assert.equal(jobId, "555");
      return readLog();
    };
  }
  const transport = createStageTransport({
    now: () => s.clock.value,
    lookupWorker: (args) => installedWorker(args, registry),
  });
  return {
    transport,
    pickup: () => s.pickup({ transport }),
    markTerminal() {
      terminal = true;
    },
    finish(owner) {
      terminal = true;
      return require("../factory/stage-completion.cjs").completeOwnedStage({
        store: s.store,
        api: s.api,
        owner,
        transport,
      });
    },
    observe() {
      observing = true;
      s.clock.value = workerStart + 3000;
      const child = this.child();
      return { ...child, env: { ...child.env, GITHUB_JOB: "observe" } };
    },
    child: () => ({
      store: s.store,
      api: s.api,
      inputs: sent,
      services: s.services,
      transport,
      now: () => s.clock.value,
      env: {
        ...s.env,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ID: "552",
        GITHUB_ACTOR_ID: "87",
        GITHUB_REF: ref,
        GITHUB_WORKFLOW_REF: repo.full_name + "/" + STAGE_WORKFLOW + "@" + ref,
        GITHUB_JOB: "stage",
      },
    }),
  };
}

test("a protected dependency review worker receives exact CI and job evidence without receiving Claude credentials", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const dispatched = await review.pickup();
  assert.equal(dispatched.owner?.runId, "552", dispatched.reason);
  const { runDependencyReviewAdmission } = require("../factory/stage-child.cjs");
  const admitted = await runDependencyReviewAdmission(review.child());
  assert.equal(admitted.ok, true, admitted.reason);
  assert.equal(admitted.receipt.jobId, "554");
  assert.equal(admitted.receipt.ciRunId, "550");
  assert.equal(admitted.receipt.ciRunAttempt, 1);
  assert.equal(admitted.receipt.head, dependencyHead);
  assert.equal(s.state.posts.length, 1);
  assert.equal(
    (
      await runDependencyReviewAdmission({
        ...review.child(),
        env: { ...review.child().env, CLAUDE_CODE_OAUTH_TOKEN: "fixture" },
      })
    ).reason,
    "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
  );
  s.issueData.body = "Changed after worker dispatch";
  assert.equal(
    (await runDependencyReviewAdmission(review.child())).reason,
    "HOLD_DEPENDENCY_REVIEW_EVIDENCE"
  );
});

test("a rerun arriving after arming withdraws the unsent dependency review and restores its reserve", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s, {
    invalidate() {
      s.run.run_attempt = 2;
      s.run.status = "in_progress";
      s.run.conclusion = null;
    },
  });
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.deepEqual(s.state.posts, []);
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stageIntent ?? null, null);
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.reviewReserve.runnerMs, 122000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.status, "queued");
});

test("a successful workflow marker without a receipt parks only the dependency ticket", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const started = await review.pickup();
  assert.ok(started.owner, started.reason);
  const finished = await review.finish(started.owner);
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const snapshot = await s.store.read();
  await review.finish(started.owner);
  assert.equal((await s.store.read()).ref, snapshot.ref);
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.phase, "review");
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.consumed.runnerMs, 44000);
  assert.equal(lifecycle.consumed.inputTokens, 0);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.deepEqual(snapshot.state.activeTickets, {});
});

test("incomplete dependency review runner timing retains the active slot and the reserve", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const started = await review.pickup();
  assert.ok(started.owner, started.reason);
  const request = s.api.request;
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100")
      value.jobs[0].completed_at = null;
    return value;
  };
  assert.equal((await review.finish(started.owner)).reason, "HOLD_STAGE_JOB_ROSTER");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.activeTickets[s.id].grantId, started.owner.grantId);
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.reserved.runnerMs, 122000);
  assert.equal(lifecycle.consumed.runnerMs, 40000);
});

function dependencyReviewToken(s, receipt) {
  const values = { inputTokens: 123, outputTokens: 45, cacheReadTokens: 0, cacheWriteTokens: 0 };
  return {
    eventId: c.hash("dependency-review-event"),
    lifecycleId: receipt.lifecycleId,
    grantId: receipt.grantId,
    identity: {
      workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
      workflowSha: host,
      head: receipt.head,
      runId: receipt.runId,
      runAttempt: receipt.runAttempt,
      jobId: receipt.jobId,
    },
    sessionId: c.hash("review-session"),
    model: "all",
    sourceDigest: c.hash("dependency-review-usage"),
    kind: "final",
    delta: values,
    duplicate: false,
    reportedComplete: true,
    complete: true,
    values,
    accounting: "delta",
    observedAt: new Date(s.clock.value + 1000).toISOString(),
    policyDigest: c.hash("verified cost policy"),
  };
}

async function dependencyReviewResultFixture({
  mutate = () => {},
  verdict = "passed",
  beforeLog,
} = {}) {
  const s = await queuedDependencyReview();
  let packet;
  const review = dependencyReviewTransport(s, {
    verdict,
    readLog() {
      beforeLog?.(s);
      return "Factory dependency review result " + JSON.stringify(packet);
    },
  });
  const result = await review.pickup();
  assert.ok(result.owner, result.reason);
  const { runDependencyReviewAdmission } = require("../factory/stage-child.cjs");
  const admitted = await runDependencyReviewAdmission(review.child());
  assert.equal(admitted.ok, true, admitted.reason);
  packet = {
    ...admitted.receipt,
    observerJobId: "555",
    outcome: verdict,
    reviewDigest: c.hash("validated review document"),
    receipts: [dependencyReviewToken(s, admitted.receipt)],
  };
  mutate(packet);
  return { ...s, packet, review, owner: result.owner, finish: () => review.finish(result.owner) };
}

test("a late observer receipt recovers from protected pickup without a new reviewer or charge", async () => {
  let logReady = false;
  const s = await dependencyReviewResultFixture({
    beforeLog() {
      if (!logReady) throw new Error("observer log is temporarily unavailable");
    },
  });
  const held = await s.finish();
  assert.equal(held.reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  assert.equal(held.lifecycle.consumed.inputTokens, 0);
  const parked = await s.store.read();
  assert.deepEqual(parked.state.activeTickets, {});

  s.advance();
  logReady = true;
  const recovered = await s.review.pickup();
  assert.equal(recovered.reason, "DEPENDENCY_REVIEW_RECEIPT_RECOVERED");
  const { lifecycle } = await s.store.load(s.id);
  assert.equal(lifecycle.phase, "merge");
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.consumed.runnerMs, 44000);
  assert.equal(lifecycle.consumed.inputTokens, 123);
  assert.equal(lifecycle.runnerBudget.grants[s.owner.grantId].tokenCoverage, "reported");
  assert.deepEqual(lifecycle.approved, held.lifecycle.approved);
  assert.equal(s.state.posts.length, 1);
  s.advance();
  await s.review.pickup();
  assert.deepEqual((await s.store.load(s.id)).lifecycle.consumed, lifecycle.consumed);
  assert.equal(s.state.posts.length, 1);
});

test("late review tokens settle on the old root after protected main advances without approving merge", async () => {
  let logReady = false;
  const s = await dependencyReviewResultFixture({
    beforeLog() {
      if (!logReady) throw new Error("observer log for old main is delayed");
    },
  });
  assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const newer = "d".repeat(40);
  s.state.main.commit.sha = newer;
  s.advance(newer);
  logReady = true;
  const result = await s.review.pickup();
  assert.equal(result.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  const { lifecycle } = await s.store.load(s.id);
  assert.equal(lifecycle.phase, "review");
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.pendingDependencyReview, undefined);
  assert.equal(lifecycle.consumed.runnerMs, 44000);
  assert.equal(lifecycle.consumed.inputTokens, 123);
  assert.equal(s.state.posts.length, 1);
});

test("late dependency review recovery leaves the next active ticket in place", async () => {
  let logReady = false;
  const s = await dependencyReviewResultFixture({
    beforeLog() {
      if (!logReady) throw new Error("observer log delayed");
    },
  });
  assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const { bindStage } = require("../factory/lifecycle-engine.cjs");
  s.advance();
  logReady = true;
  s.state.rows = [issue(11)];
  const queued = await s.pickup({
    transport: {
      ...s.review.transport,
      async preflight() {
        return { ok: true };
      },
      async dispatch({ grantId }) {
        const { state } = await s.store.read();
        const { lifecycle } = await s.store.load(state.stageIntent.lifecycleId);
        return bindStage({
          store: s.store,
          grantId,
          run: { ...lifecycle.runnerBudget.grants[grantId].identity, runId: "600", runAttempt: 1 },
        });
      },
    },
  });
  assert.equal(queued.owner?.lifecycleId, root(11).id, queued.reason);
  const latest = (await s.store.read()).state.activeTickets;
  const recovered = await s.review.transport.recoverDependencyReview({
    store: s.store,
    api: s.api,
    lifecycleId: s.id,
  });
  assert.equal(recovered.lifecycle?.phase, "merge", recovered.reason);
  assert.deepEqual((await s.store.read()).state.activeTickets, latest);
  assert.equal(recovered.lifecycle.consumed.inputTokens, 123);
  assert.equal(recovered.lifecycle.consumed.runnerMs, 44000);
});

test("late observer receipts cannot change terminal runner evidence", async () => {
  let logReady = false;
  const s = await dependencyReviewResultFixture({
    beforeLog() {
      if (!logReady) throw new Error("observer log delayed");
    },
  });
  assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const released = await s.store.read();
  const request = s.api.request;
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100")
      value.jobs[0].completed_at = new Date(
        Date.parse(value.jobs[0].completed_at) + 1
      ).toISOString();
    return value;
  };
  logReady = true;
  const result = await s.review.transport.recoverDependencyReview({
    store: s.store,
    api: s.api,
    lifecycleId: s.id,
  });
  assert.equal(result.reason, "HOLD_STAGE_TERMINAL");
  assert.equal((await s.store.read()).ref, released.ref);
});

test("an authenticated failed review never schedules late approval polling", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s, { verdict: "failed" });
  const started = await review.pickup();
  assert.ok(started.owner, started.reason);
  const result = await review.finish(started.owner);
  assert.equal(result.reason, "DEPENDENCY_REVIEW_RESULT_UNAVAILABLE");
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.pendingDependencyReview, undefined);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("a later authenticated failure closes receipt polling for the original attempt", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s, { verdict: "failed" });
  const started = await review.pickup();
  assert.ok(started.owner, started.reason);
  const request = s.api.request;
  let markersReady = false;
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (!markersReady && url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100")
      value.jobs[1].steps = [];
    return value;
  };
  assert.equal((await review.finish(started.owner)).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  markersReady = true;
  const result = await review.transport.recoverDependencyReview({
    store: s.store,
    api: s.api,
    lifecycleId: s.id,
  });
  assert.equal(result.reason, "DEPENDENCY_REVIEW_RESULT_UNAVAILABLE");
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.pendingDependencyReview, undefined);
  assert.equal(result.lifecycle.consumed.runnerMs, 44000);
  assert.equal(s.state.posts.length, 1);
});

test("a late receipt cannot reinterpret an earlier authenticated rework verdict", async () => {
  let logReady = false;
  const s = await dependencyReviewResultFixture({
    verdict: "rework",
    beforeLog() {
      if (!logReady) throw new Error("observer log for rework is delayed");
    },
  });
  assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const released = await s.store.read();
  const request = s.api.request;
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100") {
      const [passed, rework] = value.jobs[1].steps;
      passed.conclusion = "success";
      rework.conclusion = "skipped";
    }
    return value;
  };
  logReady = true;
  s.packet.outcome = "passed";
  const result = await s.review.transport.recoverDependencyReview({
    store: s.store,
    api: s.api,
    lifecycleId: s.id,
  });
  assert.equal(result.reason, "HOLD_DEPENDENCY_REVIEW_RESULT");
  assert.equal((await s.store.read()).ref, released.ref);
});

test("a cancelled dependency review with exact timing frees the worker without pending approval", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const started = await review.pickup();
  assert.ok(started.owner, started.reason);
  const request = s.api.request;
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (url === ROOT + "/actions/runs/552/attempts/1") value.conclusion = "cancelled";
    if (url === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100") {
      value.jobs[0].conclusion = "cancelled";
      Object.assign(value.jobs[1], {
        conclusion: "skipped",
        started_at: null,
        completed_at: null,
        runner_id: null,
        steps: [],
      });
    }
    return value;
  };
  const result = await review.finish(started.owner);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.reason, "DEPENDENCY_REVIEW_RESULT_UNAVAILABLE");
  assert.equal(result.lifecycle.consumed.runnerMs, 42000);
  assert.equal(result.lifecycle.consumed.inputTokens, 0);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("a verified dependency review settles usage and queues merge on the exact proposal once", async () => {
  const s = await dependencyReviewResultFixture();
  const finished = await s.finish();
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "merge");
  assert.equal(finished.lifecycle.status, "queued");
  assert.equal(finished.lifecycle.head, dependencyHead);
  assert.equal(finished.lifecycle.consumed.runnerMs, 44000);
  assert.equal(finished.lifecycle.consumed.inputTokens, 123);
  assert.equal(finished.lifecycle.runnerBudget.grants[s.owner.grantId].tokenCoverage, "reported");
  const released = await s.store.read();
  assert.deepEqual(released.state.activeTickets, {});
  await s.finish();
  assert.equal((await s.store.read()).ref, released.ref);
});

test("dependency review tracks partial token coverage without making tokens a quota", async () => {
  const s = await dependencyReviewResultFixture({
    mutate(packet) {
      packet.receipts[0].complete = false;
    },
  });
  const result = await s.finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "merge");
  assert.equal(result.lifecycle.consumed.inputTokens, 123);
  assert.equal(result.lifecycle.runnerBudget.grants[s.owner.grantId].tokenCoverage, "incomplete");
});

test("a verified dependency review asking for changes releases the slot without granting merge", async () => {
  const s = await dependencyReviewResultFixture({ verdict: "rework" });
  const finished = await s.finish();
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "review");
  assert.equal(finished.lifecycle.status, "held-evidence");
  assert.equal(finished.lifecycle.reason, "DEPENDENCY_REVIEW_CHANGES_REQUESTED");
  assert.equal(finished.lifecycle.consumed.inputTokens, 123);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("dependency review cannot approve from a wrong job or without a terminal observation", async () => {
  for (const mutate of [
    (packet) => (packet.observerJobId = "556"),
    (packet) => (packet.receipts = []),
    (packet) => (packet.receipts[0].identity.jobId = "555"),
  ]) {
    const s = await dependencyReviewResultFixture({ mutate });
    assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
    const snapshot = await s.store.read();
    const { lifecycle } = await s.store.load(s.id, snapshot);
    assert.equal(lifecycle.phase, "review");
    assert.equal(lifecycle.consumed.runnerMs, 44000);
    assert.equal(lifecycle.consumed.inputTokens, 0);
    assert.deepEqual(snapshot.state.activeTickets, {});
  }
});

test("generic mutation cannot impersonate the dependency review token observer", async () => {
  const s = await dependencyReviewResultFixture({
    mutate(packet) {
      packet.observerJobId = "556";
    },
  });
  assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  const snapshot = await s.store.read();
  await assert.rejects(
    s.store.mutateLifecycle(
      { id: s.id, expectedRef: snapshot.ref, mutationId: "untrusted-review-token-receipt" },
      ({ lifecycle }) => ({
        lifecycle: require("../factory/resource-policy.cjs").recordTokenReceipts({
          lifecycle,
          grantId: s.owner.grantId,
          receipts: s.packet.receipts,
        }),
      })
    ),
    { code: "HOLD_DEPENDENCY_REVIEW_RESULT" }
  );
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("settled dependency review charges real usage but cannot approve stale native CI", async () => {
  const s = await dependencyReviewResultFixture({
    beforeLog({ run }) {
      run.run_attempt = 2;
      run.status = "in_progress";
      run.conclusion = null;
    },
  });
  const finished = await s.finish();
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "review");
  assert.equal(finished.lifecycle.status, "held-evidence");
  assert.equal(finished.lifecycle.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal(finished.lifecycle.consumed.inputTokens, 123);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("dependency review rechecks the proposal at the write boundary after a valid verdict", async () => {
  const s = await dependencyReviewResultFixture();
  const save = s.store.save.bind(s.store);
  let changed = false;
  s.store.save = (state, records, parent, options) => {
    if (options?.beforeRef && !changed) {
      changed = true;
      s.issueData.body = "Changed while the review result was being committed";
    }
    return save(state, records, parent, options);
  };
  const finished = await s.finish();
  assert.equal(changed, true);
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "review");
  assert.equal(finished.lifecycle.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal(finished.lifecycle.consumed.inputTokens, 123);
});

test("dependency review detects a rerun opened during the final proposal read", async () => {
  const s = await dependencyReviewResultFixture();
  const request = s.api.request;
  const save = s.store.save.bind(s.store);
  let guarding = false;
  s.store.save = (state, records, parent, options) => {
    guarding ||= Boolean(options?.beforeRef);
    return save(state, records, parent, options);
  };
  s.api.request = async (method, url, body) => {
    const value = await request(method, url, body);
    if (guarding && url === ROOT + "/issues/" + s.candidate.issue) {
      s.run.run_attempt = 2;
      s.run.status = "in_progress";
      s.run.conclusion = null;
    }
    return value;
  };
  const finished = await s.finish();
  assert.equal(guarding, true);
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "review");
  assert.equal(finished.lifecycle.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal(finished.lifecycle.consumed.inputTokens, 123);
});

test("a failed final CI read accounts verified review usage with merge held", async () => {
  const s = await dependencyReviewResultFixture();
  const request = s.api.request;
  const save = s.store.save.bind(s.store);
  let inCheck = false;
  let failed = false;
  s.store.save = (state, records, parent, options) => {
    inCheck ||= Boolean(options?.beforeRef);
    return save(state, records, parent, options);
  };
  s.api.request = async (method, url, body) => {
    if (inCheck && !failed && url === ROOT + "/actions/runs/550") {
      failed = true;
      throw new Error("local evidence read failed");
    }
    return request(method, url, body);
  };
  const result = await s.finish();
  assert.equal(failed, true);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal(result.lifecycle.consumed.runnerMs, 44000);
  assert.equal(result.lifecycle.consumed.inputTokens, 123);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("stopped dependency review settles observed tokens and releases its slot without approving", async () => {
  const s = await dependencyReviewResultFixture();
  const before = await s.store.read();
  await s.store.mutateLifecycle(
    { id: s.id, expectedRef: before.ref, mutationId: "owner-stop-dependency-review" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  s.review.markTerminal();
  const result = await require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage({
    store: s.store,
    api: s.api,
    transport: s.review.transport,
    runId: s.owner.runId,
    workflowSha: host,
    repositoryId: s.owner.dispatch.repositoryId,
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.reason, "OWNER_STOP");
  assert.equal(result.lifecycle.consumed.runnerMs, 44000);
  assert.equal(result.lifecycle.consumed.inputTokens, 123);
  const stopped = await s.store.read();
  assert.equal(stopped.state.stopped, true);
  assert.deepEqual(stopped.state.activeTickets, {});
});

test("the dependency reviewer uses only the bounded included model and an independent credential-free observer", async () => {
  const s = await queuedDependencyReview();
  let log;
  const review = dependencyReviewTransport(s, { readLog: () => log });
  const launched = await review.pickup();
  assert.ok(launched.owner, launched.reason);
  const { runDependencyReviewStage } = require("../factory/stage-child.cjs");
  const runtime = require("./helpers/runtime-fixture.cjs");
  const child = review.child();
  const reviewResult = {
    head: dependencyHead,
    verdict: "pass",
    summary:
      "Inspected the changed yarn.lock dependency resolutions and found no regression in the package constraints or the exact verified native CI run.",
    findings: [],
  };
  let requests = 0;
  const worker = await runDependencyReviewStage({
    ...child,
    mode: "dependency-review",
    env: { ...child.env, CLAUDE_CODE_OAUTH_TOKEN: runtime.cost().env.CLAUDE_CODE_OAUTH_TOKEN },
    prepareInput: async () => ({
      files: [{ path: "yarn.lock", patch: "synthetic verified patch" }],
    }),
    scan: async () => ({ clean: true }),
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      query({ options, prompt }) {
        requests++;
        assert.deepEqual(options.tools, ["Read", "Glob", "Grep"]);
        assert.ok(prompt.includes("synthetic verified patch"));
        assert.equal(options.env.GH_TOKEN, undefined);
        assert.equal(options.env.RENDER_DEPLOY_HOOK, undefined);
        return (async function* () {
          s.clock.value += 1000;
          yield runtime.result(19, { structured_output: reviewResult });
        })();
      },
    },
  });
  assert.equal(worker.ok, true, worker.reason);
  assert.equal(requests, 1);
  const args = { ...review.observe(), mode: "observe-dependency-review" };
  const prior = JSON.stringify(worker.packet);
  assert.equal(
    (
      await runDependencyReviewStage({
        ...args,
        prior,
        env: { ...args.env, CLAUDE_CODE_OAUTH_TOKEN: "fixture" },
      })
    ).reason,
    "HOLD_DEPENDENCY_REVIEW_OBSERVER_CREDENTIAL"
  );
  const invalid = structuredClone(worker.packet);
  invalid.receipts[0].policyDigest = c.hash("different policy");
  assert.equal(
    (await runDependencyReviewStage({ ...args, prior: JSON.stringify(invalid) })).reason,
    "HOLD_DEPENDENCY_REVIEW_RESULT"
  );
  const observed = await runDependencyReviewStage({
    ...args,
    prior,
    scan: async () => ({ clean: true }),
  });
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.receipt.outcome, "passed");
  assert.equal(observed.receipt.observerJobId, "555");
  assert.ok(!JSON.stringify(observed.receipt).includes(reviewResult.summary));
  log = "Factory dependency review result " + JSON.stringify(observed.receipt);
  const finished = await review.finish(launched.owner);
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.phase, "merge");
  assert.equal(finished.lifecycle.consumed.inputTokens, 19);
});

async function dependencyReviewQuotaFixture({ known, stale = false, paid = false } = {}) {
  const s = await queuedDependencyReview();
  let log;
  const review = dependencyReviewTransport(s, {
    verdict: "failed",
    quotaMarker: true,
    readLog: () => log,
  });
  const launched = await review.pickup();
  assert.ok(launched.owner, launched.reason);
  const { runDependencyReviewStage } = require("../factory/stage-child.cjs");
  const runtime = require("./helpers/runtime-fixture.cjs");
  const child = review.child();
  const reset = s.clock.value + 2 * PICKUP_WINDOW_MS;
  const worker = await runDependencyReviewStage({
    ...child,
    mode: "dependency-review",
    env: { ...child.env, CLAUDE_CODE_OAUTH_TOKEN: runtime.cost().env.CLAUDE_CODE_OAUTH_TOKEN },
    prepareInput: async () => ({
      files: [{ path: "yarn.lock", patch: "synthetic verified patch" }],
    }),
    scan: async () => ({ clean: true }),
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      async *query() {
        s.clock.value += 1000;
        if (known) yield runtime.assistant("observed-before-stop", 23);
        if (stale) s.issueData.body = "Changed acceptance criteria during review";
        if (!known && !paid) {
          yield {
            type: "system",
            subtype: "api_retry",
            error_status: 429,
            session_id: runtime.sessionId,
          };
          return;
        }
        yield {
          type: "rate_limit_event",
          session_id: runtime.sessionId,
          rate_limit_info: {
            status: "rejected",
            rateLimitType: "seven_day",
            resetsAt: reset / 1000,
            ...(paid ? { overageEnabled: true } : {}),
          },
        };
      },
    },
  });
  return {
    ...s,
    review,
    reset,
    worker,
    owner: launched.owner,
    async observe(packet = worker.packet) {
      return runDependencyReviewStage({
        ...review.observe(),
        mode: "observe-dependency-review",
        prior: JSON.stringify(packet),
        scan: async () => ({ clean: true }),
      });
    },
    defer(receipt) {
      log = "Factory dependency review result " + JSON.stringify(receipt);
    },
    finish(receipt) {
      if (receipt) log = "Factory dependency review result " + JSON.stringify(receipt);
      return review.finish(launched.owner);
    },
  };
}

test("a verified dependency review quota wait records one shared pause and resumes the same funded ticket", async () => {
  const s = await dependencyReviewQuotaFixture({ known: true });
  assert.equal(s.worker.ok, true, s.worker.reason);
  assert.equal(s.worker.packet.providerWait.resetAt, new Date(s.reset).toISOString());
  const observed = await s.observe();
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.receipt.outcome, "failed");
  const finished = await s.finish(observed.receipt);
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.lifecycle.status, "waiting-provider");
  assert.equal(finished.lifecycle.reason, "PROVIDER_QUOTA_EXHAUSTED");
  assert.equal(finished.lifecycle.consumed.runnerMs, 44000);
  assert.equal(finished.lifecycle.consumed.inputTokens, 23);
  assert.equal(finished.lifecycle.runnerBudget.grants[s.owner.grantId].tokenCoverage, "incomplete");
  const paused = await s.store.read();
  assert.deepEqual(paused.state.activeTickets, {});
  assert.equal(paused.state.providerBlocks.seven_day.lifecycleId, s.id);
  assert.equal(
    c.providerPauseReason(paused.state, "plan", s.clock.value),
    "PROVIDER_QUOTA_EXHAUSTED"
  );
  assert.equal(c.providerPauseReason(paused.state, "triage", s.clock.value), null);
  const before = await s.finish(observed.receipt);
  assert.equal(before.ok, false);
  assert.equal((await s.store.read()).ref, paused.ref);
  s.advance();
  assert.equal((await s.reviewPickup()).ok, false);
  assert.equal(s.state.posts.length, 1);
  s.advance();
  assert.equal((await s.reviewPickup()).owner?.lifecycleId, s.id);
  const resumed = (await s.store.load(s.id)).lifecycle;
  assert.equal(resumed.providerWait, undefined);
  assert.deepEqual(resumed.approved, finished.lifecycle.approved);
  assert.deepEqual(resumed.consumed, finished.lifecycle.consumed);
});

test("a dependency review 429 with unknown reset still pauses model work after its issue changes", async () => {
  const s = await dependencyReviewQuotaFixture({ stale: true });
  assert.equal(s.worker.ok, true, s.worker.reason);
  assert.equal(s.worker.packet.providerWait.resetAt, null);
  const observed = await s.observe();
  assert.equal(observed.ok, true, observed.reason);
  const result = await s.finish(observed.receipt);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.status, "waiting-provider");
  assert.equal(result.lifecycle.reason, "QUOTA_RESET_UNKNOWN");
  assert.equal(result.lifecycle.consumed.inputTokens, 0);
  assert.equal(result.lifecycle.consumed.runnerMs, 44000);
  assert.equal((await s.store.read()).state.providerBlocks.unknown.resetAt, null);
});

test("a forged dependency review wait cannot install a pause, and paid overage produces no packet", async () => {
  const s = await dependencyReviewQuotaFixture({ known: true });
  assert.equal(s.worker.ok, true, s.worker.reason);
  const fake = structuredClone(s.worker.packet);
  fake.providerWait.observedAt = new Date(s.clock.value - 20000).toISOString();
  assert.equal((await s.observe(fake)).reason, "HOLD_DEPENDENCY_REVIEW_RESULT");
  const valid = await s.observe();
  assert.equal(valid.ok, true, valid.reason);
  valid.receipt.jobId = "556";
  const result = await s.finish(valid.receipt);
  assert.ok(result.ok, result.reason);
  assert.equal(result.lifecycle.phase, "review");
  assert.equal(result.lifecycle.consumed.inputTokens, 0);
  assert.deepEqual((await s.store.read()).state.providerBlocks ?? {}, {});
  const paid = await dependencyReviewQuotaFixture({ paid: true });
  assert.equal(paid.worker.reason, "PAID_PATH_FORBIDDEN");
  assert.equal(paid.worker.packet, undefined);
});

test("a receipt delayed past dependency review completion still installs and releases the exact unknown Claude wait", async () => {
  const s = await dependencyReviewQuotaFixture();
  assert.equal(s.worker.ok, true, s.worker.reason);
  const observed = await s.observe();
  assert.equal(observed.ok, true, observed.reason);
  const held = await s.finish();
  assert.equal(held.reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
  assert.equal(held.lifecycle.consumed.runnerMs, 44000);
  s.defer(observed.receipt);
  s.advance();
  const recovered = await s.review.pickup();
  assert.equal(recovered.reason, "QUOTA_RESET_UNKNOWN");
  const paused = await s.store.read();
  const { lifecycle: waiting } = await s.store.load(s.id, paused);
  const waitId = paused.state.providerBlocks.unknown.mutationId;
  assert.equal(waitId, "dependency-review-receipt:" + c.hash(s.owner.grantId));
  assert.equal(waiting.status, "waiting-provider");
  assert.equal(waiting.pendingDependencyReview, undefined);
  assert.deepEqual(waiting.consumed, held.lifecycle.consumed);

  const owner = { id: OWNER_ID, login: OWNER, type: "User" };
  const fetch = async (url, request) => {
    const path = new URL(url).pathname + new URL(url).search;
    if (path === "/user") return Response.json(owner);
    if (path === ROOT)
      return Response.json({ id: 300, full_name: s.env.GITHUB_REPOSITORY, private: false, owner });
    const data = await s.metadata.request(
      request.method,
      path,
      request.body && JSON.parse(request.body)
    );
    return Response.json(data);
  };
  const { main } = require("../factory/provider-resume.cjs");
  const resume = (args = []) =>
    main({ GH_TOKEN: "synthetic-owner-only" }, args, { fetch, now: () => s.clock.value });
  const preview = await resume();
  assert.deepEqual(preview.waits, [{ scope: "unknown", waitId, lifecycleId: s.id, resetAt: null }]);
  const args = ["--scope", "unknown", "--wait", waitId, "--execute"];
  const cleared = await resume(args);
  assert.equal(cleared.status, "queued", cleared.reason);
  assert.equal((await resume(args)).replayed, true);
  const after = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, after);
  assert.equal(after.state.providerBlocks.unknown, undefined);
  assert.equal(after.state.providerClearances.unknown.mutationId, cleared.receipt);
  assert.equal(lifecycle.providerWait, undefined);
  assert.equal(lifecycle.phase, "review");
  assert.deepEqual(lifecycle.consumed, waiting.consumed);
  assert.deepEqual(lifecycle.approved, waiting.approved);
  assert.equal(s.state.posts.length, 1);
});

for (const active of [true, false]) {
  test(
    "a delayed unknown wait preserves an earlier " + (active ? "indexed pause" : "owner clearance"),
    async () => {
      const s = await dependencyReviewQuotaFixture();
      assert.equal(s.worker.ok, true, s.worker.reason);
      const observed = await s.observe();
      assert.equal(observed.ok, true, observed.reason);
      assert.equal((await s.finish()).reason, "DEPENDENCY_REVIEW_RECEIPT_PENDING");
      const pending = await s.store.read();
      assert.equal(
        c.providerPauseReason(pending.state, "review", s.clock.value),
        "QUOTA_RESET_UNKNOWN"
      );
      assert.equal(c.providerPauseReason(pending.state, "triage", s.clock.value), null);
      const siblingId = root(12).id;
      const mutationId =
        (active ? "stage-release:" : "stage-provider-resume:") + c.hash("original scope evidence");
      const path = "mutations/" + c.hash(mutationId) + ".json";
      const content = c.json({ fixture: "previous independently verified scope operation" });
      const state = {
        ...pending.state,
        mutations: {
          ...pending.state.mutations,
          [mutationId]: {
            lifecycleId: siblingId,
            path,
            digest: c.hash(content),
            operation: "update",
          },
        },
        ...(active
          ? { providerBlocks: { unknown: { lifecycleId: siblingId, mutationId, resetAt: null } } }
          : {
              providerClearances: {
                unknown: { mutationId, observedAt: new Date(s.clock.value).toISOString() },
              },
            }),
      };
      await s.store.save(state, { [path]: content }, pending.ref);
      s.defer(observed.receipt);
      s.advance();
      assert.equal((await s.review.pickup()).ok, true);
      const finished = await s.store.read();
      const { lifecycle } = await s.store.load(s.id, finished);
      assert.equal(lifecycle.status, "queued");
      assert.equal(lifecycle.providerWait, undefined);
      assert.equal(lifecycle.pendingDependencyReview, undefined);
      assert.equal(finished.state.dependencyQuotaReceipts, undefined);
      assert.equal(
        finished.state.providerBlocks?.unknown?.mutationId,
        active ? mutationId : undefined
      );
      assert.equal(lifecycle.consumed.runnerMs, 44000);
      assert.equal(s.state.posts.length, 1);
    }
  );
}

test("a failed native CI rerun cannot impersonate the CI recorded for a dependency quota receipt", async () => {
  const s = await dependencyReviewQuotaFixture({ known: true });
  assert.equal(s.worker.ok, true, s.worker.reason);
  const old = structuredClone(s.run);
  const failed = { ...old, run_attempt: 2, status: "in_progress", conclusion: null };
  const request = s.api.request;
  s.api.request = async (method, path, body) => {
    if (path === ROOT + "/actions/runs/550/attempts/1") return structuredClone(old);
    if (path === ROOT + "/actions/runs/550" || path === ROOT + "/actions/runs/550/attempts/2")
      return structuredClone(failed);
    if (path === ROOT + "/actions/runs/550/attempts/2/jobs?per_page=100") {
      const earlier = await request(
        method,
        ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100",
        body
      );
      const jobs = earlier.jobs.map((job, i) => ({
        ...job,
        id: 751 + i,
        run_attempt: 2,
        conclusion: "failure",
      }));
      return failed.status === "in_progress"
        ? {
            total_count: 1,
            jobs: [{ ...jobs[0], status: "in_progress", conclusion: null, completed_at: null }],
          }
        : { total_count: jobs.length, jobs };
    }
    return request(method, path, body);
  };
  const ci = require("../factory/ci-admission.cjs");
  const input = { store: s.store, api: s.api, runId: "550", runAttempt: 2 };
  assert.equal((await ci.bindNativeCI(input)).reason, "HOLD_CI_RESERVING");
  assert.equal((await ci.bindNativeCI(input)).ok, true);
  failed.status = "completed";
  failed.conclusion = "failure";
  assert.equal((await ci.settleNativeCI(input)).ok, true);
  const forged = { ...s.worker.packet, ciRunAttempt: 2 };
  assert.equal((await s.observe(forged)).reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal((await s.observe()).ok, true);
});

for (const delayed of [false, true]) {
  test(
    "owner stop retains a verified dependency quota signal " +
      (delayed ? "while its log is delayed" : "with its receipt"),
    async () => {
      const s = await dependencyReviewQuotaFixture({ known: true });
      assert.equal(s.worker.ok, true, s.worker.reason);
      const observed = await s.observe();
      assert.equal(observed.ok, true, observed.reason);
      if (!delayed) s.defer(observed.receipt);
      const setStopped = async (stopped) => {
        const before = await s.store.read();
        await s.store.mutateLifecycle(
          {
            id: root(12).id,
            expectedRef: before.ref,
            mutationId: "owner-stop-review-quota:" + stopped,
          },
          ({ lifecycle }) => ({ lifecycle, stopped })
        );
      };
      await setStopped(true);
      s.review.markTerminal();
      const result = await require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage({
        store: s.store,
        api: s.api,
        transport: s.review.transport,
        runId: s.owner.runId,
        workflowSha: host,
        repositoryId: s.owner.dispatch.repositoryId,
      });
      assert.equal(result.ok, true, result.reason);
      assert.equal(result.reason, "OWNER_STOP");
      assert.equal(result.lifecycle.phase, "review");
      assert.equal(result.lifecycle.consumed.runnerMs, 44000);
      assert.equal(result.lifecycle.consumed.inputTokens, delayed ? 0 : 23);
      const stopped = await s.store.read();
      assert.deepEqual(stopped.state.activeTickets, {});
      assert.equal(
        c.providerPauseReason(stopped.state, "review", s.clock.value),
        delayed ? "QUOTA_RESET_UNKNOWN" : "PROVIDER_QUOTA_EXHAUSTED"
      );
      await setStopped(false);
      if (delayed) {
        s.defer(observed.receipt);
        s.advance();
        assert.equal((await s.review.pickup()).reason, "PROVIDER_QUOTA_EXHAUSTED");
      }
      const paused = await s.store.read();
      const { lifecycle } = await s.store.load(s.id, paused);
      assert.equal(lifecycle.status, "waiting-provider");
      assert.equal(lifecycle.consumed.inputTokens, 23);
      assert.deepEqual(lifecycle.approved, result.lifecycle.approved);
      assert.equal(paused.state.providerBlocks.seven_day.lifecycleId, s.id);
      assert.equal(paused.state.dependencyQuotaReceipts, undefined);
      assert.equal(s.state.posts.length, 1);
    }
  );
}

// A live included-model request must hold if the installed role has no proof.
test("dependency review rechecks the owner stop immediately before the model launch", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  assert.ok((await review.pickup()).owner);
  const child = review.child();
  const runtime = require("./helpers/runtime-fixture.cjs");
  const read = s.store.read.bind(s.store);
  let stop = false;
  s.store.read = async () => {
    const snapshot = await read();
    return stop ? { ...snapshot, state: { ...snapshot.state, stopped: true } } : snapshot;
  };
  let launches = 0;
  const result = await require("../factory/stage-child.cjs").runDependencyReviewStage({
    ...child,
    mode: "dependency-review",
    env: { ...child.env, CLAUDE_CODE_OAUTH_TOKEN: runtime.cost().env.CLAUDE_CODE_OAUTH_TOKEN },
    prepareInput: async () => ({ files: [{ path: "yarn.lock", patch: "fixture diff" }] }),
    scan: async () => ({ clean: true }),
    runtimeOptions: {
      capability: runtime.capability(),
      deadlineTimer() {
        stop = true;
        return () => {};
      },
      query() {
        launches++;
        return (async function* () {})();
      },
    },
  });
  assert.equal(stop, true);
  assert.equal(launches, 0);
  assert.equal(result.reason, "FACTORY_STOPPED");
});

test("dependency reviewer holds before reading model input without installed capability", async t => {
  // Exercise an empty registry even after a production capability is installed.
  const fs = require("node:fs");
  const registry = require.resolve("../factory/runtime-capabilities.json");
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) =>
    file === registry ? JSON.stringify({ version: 1, records: [] }) : read(file, ...args)
  );
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const launched = await review.pickup();
  assert.ok(launched.owner, launched.reason);
  const child = review.child();
  const { runDependencyReviewStage } = require("../factory/stage-child.cjs");
  const result = await runDependencyReviewStage({
    ...child,
    mode: "dependency-review",
    env: { ...child.env, CLAUDE_CODE_OAUTH_TOKEN: cost().env.CLAUDE_CODE_OAUTH_TOKEN },
    prepareInput: () => assert.fail("input read without installed runtime"),
  });
  assert.equal(result.reason, "HOLD_RUNTIME_CAPABILITY");
});

test("direct review reservation without the native CI claim cannot spend the dependency allowance", async () => {
  const s = await queuedDependencyReview();
  const snapshot = await s.store.read();
  const grantId = "unverified-dependency-review";
  const { lifecycle } = await s.store.load(s.id, snapshot);
  const nativeCI = r.reserveStage({
    lifecycle,
    phase: "review",
    grantId,
    identity: {
      workflowPath: require("../factory/stage-dispatch-contract.cjs").STAGE_WORKFLOW,
      workflowSha: host,
      head: dependencyHead,
      requestKey: grantId,
    },
  });
  assert.equal(nativeCI.decision.ok, true);
  await assert.rejects(
    () =>
      s.store.mutateLifecycle(
        {
          id: s.id,
          expectedRef: snapshot.ref,
          mutationId: "unverified-dependency-review",
        },
        () => ({ lifecycle: nativeCI.lifecycle })
      ),
    { code: "HOLD_DEPENDENCY_REVIEW_EVIDENCE" }
  );
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("a failed protected metadata read after arming cannot strand an unsent dependency grant", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s, {
    invalidate() {
      throw Error("Synthetic tag read failed");
    },
  });
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.deepEqual(s.state.posts, []);
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stageIntent ?? null, null);
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.reviewReserve.runnerMs, 122000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
});

test("an edit while reading the latest CI roster after arming prevents sending dependency review", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const request = s.api.request;
  let changed = false;
  s.api.request = async (method, path, body) => {
    const reply = await request(method, path, body);
    if (
      !changed &&
      method === "GET" &&
      path === ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100" &&
      (await s.store.read()).state.stageIntent?.dispatch
    ) {
      changed = true;
      s.issueData.body = "Changed during the CI roster read";
    }
    return reply;
  };
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.equal(changed, true);
  assert.deepEqual(s.state.posts, []);
  assert.equal((await s.store.load(s.id)).lifecycle.reviewReserve.runnerMs, 122000);
});

test("the dependency child refuses an issue edited during its final native CI roster read", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  assert.ok((await review.pickup()).owner);
  const request = s.api.request;
  let reads = 0;
  s.api.request = async (method, path, body) => {
    const reply = await request(method, path, body);
    if (
      method === "GET" &&
      path === ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100" &&
      ++reads === 2
    )
      s.issueData.body = "Changed during the child CI check";
    return reply;
  };
  const admitted = await require("../factory/stage-child.cjs").runDependencyReviewAdmission(
    review.child()
  );
  assert.equal(reads, 2);
  assert.equal(admitted.reason, "HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  assert.equal(admitted.receipt, undefined);
});

test("losing the dispatch response retains the original dependency review reservation without a second send", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const request = s.api.request;
  let dispatchWorkflow;
  s.api.request = async (method, path, body) => {
    if (method === "GET" && dispatchWorkflow && path.startsWith(dispatchWorkflow + "/runs?"))
      return { total_count: 0, workflow_runs: [] };
    const reply = await request(method, path, body);
    if (method === "POST" && path.endsWith("/dispatches")) {
      dispatchWorkflow = path.slice(0, -"/dispatches".length);
      throw Error("Synthetic dispatch response lost");
    }
    return reply;
  };
  assert.equal((await review.pickup()).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  s.advance();
  assert.equal((await review.pickup()).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(lifecycle.reserved.runnerMs, 122000);
  assert.equal(lifecycle.reviewReserve.runnerMs, 0);
  assert.ok(snapshot.state.stageIntent.dispatch);
  assert.equal(s.state.posts.length, 1);
});

test("a worker that ends during the final authorization cannot issue dependency review evidence", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  assert.ok((await review.pickup()).owner);
  const request = s.api.request;
  let nativeReads = 0;
  s.api.request = async (method, path, body) => {
    const reply = await request(method, path, body);
    if (method === "GET" && path === ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100")
      nativeReads++;
    if (
      method === "GET" &&
      path === ROOT + "/actions/runs/552/attempts/1/jobs?per_page=100" &&
      nativeReads >= 2
    )
      return {
        ...reply,
        jobs: reply.jobs.map((job) => ({
          ...job,
          status: "completed",
          conclusion: "cancelled",
          completed_at: new Date(s.clock.value).toISOString(),
        })),
      };
    return reply;
  };
  const admitted = await require("../factory/stage-child.cjs").runDependencyReviewAdmission(
    review.child()
  );
  assert.equal(nativeReads, 2);
  assert.equal(admitted.reason, "HOLD_STAGE_JOB_PROVENANCE");
  assert.equal(admitted.receipt, undefined);
});

test("a production incident opened during final native CI verification prevents dependency review dispatch", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const request = s.api.request;
  let opened = false;
  s.api.request = async (method, path, body) => {
    const reply = await request(method, path, body);
    if (
      !opened &&
      method === "GET" &&
      path === ROOT + "/actions/runs/550/attempts/1/jobs?per_page=100" &&
      (await s.store.read()).state.stageIntent?.dispatch
    ) {
      opened = true;
      await openProductionIncident(s);
    }
    return reply;
  };
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.equal(opened, true);
  assert.deepEqual(s.state.posts, []);
  assert.equal((await s.store.load(s.id)).lifecycle.reviewReserve.runnerMs, 122000);
});

test("a transient final ledger read failure releases a dependency review that never sent", async () => {
  const s = await queuedDependencyReview();
  let checking = false;
  const review = dependencyReviewTransport(s, {
    invalidate() {
      checking = true;
    },
  });
  const read = s.store.read.bind(s.store);
  let reads = 0;
  s.store.read = async () => {
    if (checking && ++reads === 3) throw Error("Synthetic final ledger read failure");
    return read();
  };
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.ok(reads >= 3);
  assert.deepEqual(s.state.posts, []);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(snapshot.state.stageIntent ?? null, null);
  assert.equal(lifecycle.reviewReserve.runnerMs, 122000);
});

test("a lost acknowledgment for a saved arm marker unwinds a review before the worker POST", async () => {
  const s = await queuedDependencyReview();
  const review = dependencyReviewTransport(s);
  const request = s.metadata.request.bind(s.metadata);
  let lost = false;
  s.metadata.request = async (method, path, body) => {
    const reply = await request(method, path, body);
    if (
      !lost &&
      method === "PATCH" &&
      path === ROOT + "/git/refs/heads/factory/state" &&
      (await s.store.read()).state.stageIntent?.dispatch
    ) {
      lost = true;
      throw Error("Synthetic arm acknowledgment lost");
    }
    return reply;
  };
  assert.equal((await review.pickup()).reason, "STAGE_UNSENT_RECONCILED");
  assert.equal(lost, true);
  assert.deepEqual(s.state.posts, []);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.id, snapshot);
  assert.equal(snapshot.state.stageIntent ?? null, null);
  assert.equal(lifecycle.reviewReserve.runnerMs, 122000);
});


// Use the real ordinary admission and release an unsent fixture dispatch.
// No agent, hosted runner or external API is used.
async function twoReadyIssues(phase, status) {
  const s = await setup();
  const user = { login: OWNER, id: OWNER_ID, type: "User" };
  Object.assign(s.env, {
    FACTORY_ORDINARY_PICKUP_ENABLED: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_ACTIVITY_ISSUE_NUMBER: "1",
    FACTORY_DEPLOYMENT_HOLD: "true",
  });
  const a = issue(13, { user }), b = issue(14, { user });
  s.state.issueChanges[13] = s.state.issueChanges[14] = { user };
  s.store.selectRunnerProfile = () => ({ ok: true, digest: c.hash(profile), profile });
  s.state.rows = [a];
  assert.equal((await s.pickup()).ok, true);
  s.advance();
  delete s.env.FACTORY_ORDINARY_PICKUP_ENABLED;
  s.state.rows = [];
  await s.pickup();
  s.advance();
  const seen = await s.store.read();
  assert.equal(seen.state.stageIntent, null);
  const id = seen.state.sources["issue:13"];
  assert.ok(require("../factory/ordinary-admission.cjs").isAdmitted(seen, 13));
  await s.store.mutateLifecycle(
    { id, expectedRef: seen.ref, mutationId: "test-ticket-order-" + phase },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase, status } })
  );
  s.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
  s.state.rows = [a, b];
  s.state.posts.length = 0;
  s.state.preflights.length = 0;
  s.hostEligible = async () => require("../factory/hosted-reserved-supervision.cjs").eligibleOrdinary({
    reader: s.api, store: s.store, view: await s.store.read(), env: s.env, head: host,
    now: () => s.clock.value, signal: new AbortController().signal,
  });
  return s;
}

test("ticket order holds the next issue throughout CI, with no second claim or funded wake", async () => {
  const s = await twoReadyIssues("ci", "waiting-ci");
  const result = await s.pickup();
  assert.equal(result.reason, "WORKER_BUSY");
  assert.deepEqual(s.state.preflights, []);
  assert.deepEqual(s.state.posts, []);
  const after = await s.store.read();
  assert.equal(after.state.sources["issue:14"], undefined);
  assert.equal(await s.hostEligible(), false);
});

test("ticket order keeps a pending review ahead of older newly labeled work", async () => {
  const s = await twoReadyIssues("review", "queued");
  s.state.rows[1].created_at = "2026-11-27T00:00:00Z";
  // This fixture has no review worker. A missing review worker may not start another ticket.
  const result = await s.pickup();
  assert.equal(result.reason, "HOLD_STAGE_WORKFLOW_AUTHORITY");
  assert.deepEqual(s.state.preflights, [13]);
  assert.equal(s.state.posts.length, 0);
  assert.equal((await s.store.read()).state.sources["issue:14"], undefined);
});

test("a confirmed failed merge gate yields in both queue readers without a repeated wake", async (t) => {
  const s = await twoReadyIssues("merge", "queued");
  const check = require("../factory/initial-review-check.cjs");
  const before = await s.store.read();
  const id = before.state.sources["issue:13"];
  const original = before.state.lifecycleIndex[id].digest;
  t.mock.method(check, "settledNegativeReview", async ({ lifecycle }) => lifecycle.id === id);
  const next = s.state.rows.pop();
  assert.equal(await s.hostEligible(), false, "failed gate alone must not fund another pickup");
  assert.equal((await s.pickup()).ok, false);
  assert.deepEqual(s.state.preflights, []);
  assert.equal(s.state.posts.length, 0);
  s.advance();
  s.state.rows.push(next);
  assert.equal(await s.hostEligible(), true, "new work can start");
  const result = await s.pickup();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(s.state.preflights, [14]);
  const after = await s.store.read();
  assert.equal(s.state.posts.length, 1);
  assert.equal(s.state.posts[0].lifecycleId, after.state.sources["issue:14"]);
  assert.equal(after.state.lifecycleIndex[id].digest, original);
});

test("ticket order releases the next issue after merge without requiring Render approval", async () => {
  const s = await twoReadyIssues("deployment", "awaiting-production-approval");
  assert.equal(await s.hostEligible(), true);
  const result = await s.pickup();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(s.state.preflights, [14]);
  assert.equal(s.state.posts.length, 1);
  const after = await s.store.read();
  assert.equal(s.state.posts[0].lifecycleId, after.state.sources["issue:14"]);
  assert.equal((await s.store.load(after.state.sources["issue:13"], after)).lifecycle.status, "awaiting-production-approval");
});

test("ticket order honors revoked readiness and resumes the same ticket when CI hands it to review", async () => {
  const s = await twoReadyIssues("ci", "waiting-ci");
  const actual = await s.store.read();
  const id = actual.state.sources["issue:13"];
  const view = await require("../factory/ordinary-admission.cjs").ordinaryTurn({
    reader: s.api, store: s.store, view: actual, env: s.env, now: () => s.clock.value,
  });
  assert.equal(view.hold, "WORKER_BUSY");
  await assert.rejects(() => s.store.mutateLifecycle({ id, expectedRef: actual.ref, mutationId: "test-ci-handoff" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "review", status: "queued" } })),
    error => error.code === "HOLD_CI_EVIDENCE_CHANGED");
  assert.equal((await s.store.read()).ref, actual.ref);
  const review = await twoReadyIssues("review", "queued");
  assert.equal(await review.hostEligible(), true);
  const next = await require("../factory/ordinary-admission.cjs").ordinaryTurn({
    reader: review.api, store: review.store, view: await review.store.read(), env: review.env, now: () => review.clock.value,
  });
  assert.equal(next.current.id, id);
  review.state.rows.shift();
  review.state.issueChanges[13] = { labels: [] };
  const result = await review.pickup();
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(review.state.preflights, [14]);
});

test("ticket order keeps a waiting repair on a later page ahead of a newly labeled issue", async () => {
  const s = await twoReadyIssues("ci", "waiting-ci");
  const [first, second] = s.state.rows, pageOne = [second];
  for (let n = 21; n < 120; n++) pageOne.push(issue(n, { user: { login: "other" } }));
  const read = s.api.request.bind(s.api);
  let pages = 0;
  s.api.request = async (method, path) => {
    if (!path.startsWith(ROOT + "/issues?")) return read(method, path);
    pages++;
    return path.endsWith("&page=1") ? pageOne : [first];
  };
  assert.equal((await s.pickup()).reason, "WORKER_BUSY");
  assert.equal(pages, 2);
  assert.equal(await s.hostEligible(), false);
  assert.equal(pages, 4);
  assert.deepEqual(s.state.posts, []);
});

test("ticket order declines ambiguous or incomplete queues without a claim", async () => {
  const s = await twoReadyIssues("review", "queued");
  const read = s.api.request.bind(s.api);
  let duplicate = true;
  s.api.request = async (method, path) => {
    if (!path.startsWith(ROOT + "/issues?")) return read(method, path);
    if (duplicate) return [s.state.rows[0], s.state.rows[0]];
    const start = Number(path.split("&page=").pop()) * 100;
    return Array.from({ length: 100 }, (_, i) => issue(start + i, { user: { login: "other" } }));
  };
  assert.equal(await s.hostEligible(), false);
  assert.equal((await s.pickup()).reason, "HOLD_QUEUE_EVIDENCE");
  duplicate = false;
  s.advance();
  assert.equal(await s.hostEligible(), false);
  assert.equal((await s.pickup()).reason, "HOLD_QUEUE_EVIDENCE");
  assert.deepEqual(s.state.posts, []);
});

test("ordinary pilot creates and claims only its exact fresh owner issue at the tested head", async () => {
  const s = await setup();
  const owner = { login: OWNER, id: OWNER_ID, type: "User" };
  s.env.FACTORY_ORDINARY_PILOT_ISSUE = "13";
  s.env.FACTORY_ACTIVITY_ISSUE_NUMBER = "1";
  s.state.rows = [issue(10), issue(13, { user: owner })];
  s.state.issueChanges[13] = { user: owner };
  s.store.selectRunnerProfile = () => ({ ok: true, digest: c.hash(profile), profile });
  const result = await s.pickup();
  assert.equal(result.ok, true, result.reason);
  const snapshot = await s.store.read();
  const id = "lc-" + c.hash("issue:13");
  assert.equal(snapshot.state.sources["issue:13"], id);
  const { lifecycle } = await s.store.load(id, snapshot);
  assert.equal(lifecycle.head, host);
  assert.equal(lifecycle.criteriaHash, criteriaHash(issue(13)));
  assert.equal(s.state.posts.length, 1);
  assert.equal(s.state.posts[0].lifecycleId, id);

  // The fake dispatcher leaves the stage unsent. Removing the pilot must close it before any POST.
  delete s.env.FACTORY_ORDINARY_PILOT_ISSUE;
  s.advance();
  await s.pickup();
  assert.equal(s.state.posts.length, 1);
  assert.equal((await s.store.read()).state.stageIntent, null);
});

test("ordinary admission fails closed when disabled or when issue or tested-head evidence changes", async () => {
  for (const reason of [
    "off",
    "edited",
    "wrong-owner-id",
    "no-ci",
    "forged-source",
    "worker-unavailable",
  ]) {
    const s = await setup();
    const owner = { login: OWNER, id: OWNER_ID, type: "User" };
    if (reason !== "off") s.env.FACTORY_ORDINARY_PILOT_ISSUE = "13";
    s.env.FACTORY_ACTIVITY_ISSUE_NUMBER = "1";
    s.state.rows = [issue(13, { user: owner })];
    s.state.issueChanges[13] = { user: reason === "wrong-owner-id" ? { ...owner, id: 37 } : owner };
    if (reason === "edited") s.state.issueChanges[13].body = "Changed acceptance criteria";
    if (reason === "no-ci") s.state.ciPassed = false;
    if (reason === "forged-source") s.env.GITHUB_WORKFLOW_REF = "untrusted";
    if (reason === "worker-unavailable")
      s.state.outcome = { ok: false, reason: "HOLD_STAGE_WORKFLOW_AUTHORITY" };
    s.store.selectRunnerProfile = () => ({ ok: true, digest: c.hash(profile), profile });
    await s.pickup();
    assert.equal((await s.store.read()).state.sources["issue:13"], undefined, reason);
    assert.deepEqual(s.state.posts, [], reason);
  }
});

test("a pinned issue cannot fall back to another queue lane or enable general pickup", async () => {
  const s = await setup();
  s.env.FACTORY_ORDINARY_PILOT_ISSUE = "13";
  s.env.FACTORY_FEATURE_MODE = "live";
  s.env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED = "true";
  s.state.rows = [issue(10), issue(13)];
  s.state.issueChanges[13] = { labels: [] };
  assert.equal((await s.pickup()).reason, "HOLD_ORDINARY_ADMISSION");
  s.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
  s.advance();
  assert.equal((await s.pickup()).reason, "HOLD_ORDINARY_ADMISSION");
  assert.deepEqual(s.state.posts, []);
});

test("ordinary admission rechecks removed readiness at the final ref move and rejects a fabricated pickup proof", async () => {
  const s = await setup();
  const owner = { login: OWNER, id: OWNER_ID, type: "User" };
  s.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
  s.env.FACTORY_ACTIVITY_ISSUE_NUMBER = "1";
  s.state.rows = [issue(13, { user: owner })];
  s.state.issueChanges[13] = { user: owner };
  s.store.selectRunnerProfile = () => ({ ok: true, digest: c.hash(profile), profile });
  const original = s.store.save.bind(s.store);
  let changed = false;
  s.store.save = (state, ...args) => {
    if (state.sources["issue:13"]) {
      changed = true;
      s.state.issueChanges[13].labels = [];
    }
    return original(state, ...args);
  };
  assert.equal((await s.pickup()).reason, "HOLD_ORDINARY_ADMISSION");
  assert.ok(changed);
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.sources["issue:13"], undefined);
  assert.deepEqual(s.state.posts, []);
  await assert.rejects(
    () =>
      s.store.admit({
        expectedRef: snapshot.ref,
        mutationId: "ordinary-admit:" + c.hash("issue:13"),
        lifecycle: root(13),
        ordinaryPickup: { proof: {}, api: s.api },
      }),
    (error) => error.code === "HOLD_ORDINARY_ADMISSION"
  );
});

test("an unsent prior ordinary root cannot consume a new one-ticket pilot", async () => {
  const s = await setup();
  s.state.rows = [issue(11)];
  assert.equal((await s.pickup()).ok, true);
  assert.equal(s.state.posts.length, 1);
  s.env.FACTORY_ORDINARY_PILOT_ISSUE = "13";
  s.advance();
  await s.pickup();
  assert.equal(s.state.posts.length, 1);
  assert.equal((await s.store.read()).state.stageIntent, null);
});
