const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { cost } = require("./helpers/runtime-fixture.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY, pickupWindowStart, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
const {
  createSupervisionFunding,
  loadMeter,
  loadWindow,
  runSponsorTick,
  path,
} = require("../factory/supervision-funding.cjs");

const head = "a".repeat(40);
const blob = "b".repeat(40);
const repo = { id: 21, full_name: REPOSITORY, private: false };
const actor = { id: 22, login: "fixture-sponsor[bot]" };
const profile = (runnerMs) => ({
  version: 1,
  kind: "supervision",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: runnerMs,
  reviewReserveMs: 0,
  evidenceDigest: c.hash("fixture measurement"),
  jobs: { triage: [{ key: "pickup", timeoutMinutes: 5, cleanupMs: 300999, recordsTokens: false }] },
});

async function setup({ maximum = 1300000, installed = true, dispatchLost = false } = {}) {
  const clock = { now: Date.parse("2026-12-02T10:04:00.000Z") };
  const view = { posts: 0, repo: { ...repo }, attempts: [], stop: true };
  const chosen = profile(maximum);
  const selection = { ok: true, profile: chosen, digest: c.hash(chosen) };
  // The empty ledger is stopped. Accounting and exact terminal recovery must remain available.
  const s = await f.setup({ now: () => clock.now, selectRunnerProfile: () => selection });
  const api = {
    async request(method, route, body, options) {
      if (method === "POST") {
        assert.equal(route, `${ROOT}/actions/workflows/31/dispatches`);
        assert.equal(options?.retryQuota, false);
        const state = await s.store.read();
        const tick = Number(body.inputs.timer_tick);
        const { grant, stamp } = await loadWindow(s.store, state, tick);
        assert.equal(grant.runnerMs, 600999, "fund first, then POST");
        assert.equal(stamp.nonce, body.inputs.supervision_nonce);
        assert.equal(stamp.workflowSha, body.inputs.supervision_sha);
        view.posts++;
        const run = {
          id: 41 + view.posts,
          run_attempt: 1,
          workflow_id: 31,
          path,
          status: "queued",
          event: "workflow_dispatch",
          head_sha: head,
          head_branch: "main",
          repository: repo,
          head_repository: repo,
          actor,
          triggering_actor: actor,
          display_title: `Funded supervision / ${body.inputs.timer_tick} ${body.inputs.supervision_nonce}`,
          created_at: new Date(clock.now).toISOString(),
          inputs: body.inputs,
        };
        view.attempts.push(run);
        if (dispatchLost) throw Error("Synthetic lost dispatch acknowledgment");
        return { workflow_run_id: run.id };
      }
      assert.equal(method, "GET");
      if (route === ROOT) return view.repo;
      if (route.endsWith("/branches/main")) {
        view.branchReads = (view.branchReads || 0) + 1;
        if (view.branchReads === 2) view.onFinalRevision?.();
        return { name: "main", protected: true, commit: { sha: head } };
      }
      if (route.endsWith("/actions/workflows/31")) return { id: 31, path, state: "active" };
      if (route.includes(`/contents/${path}?ref=`)) return { type: "file", path, sha: blob };
      if (route.includes("/actions/workflows/31/runs?"))
        return { total_count: view.attempts.length, workflow_runs: view.attempts };
      const attempt = /\/actions\/runs\/(\d+)(?:\/attempts\/1(\/jobs\?per_page=100)?)?$/.exec(
        route
      );
      if (!attempt) throw Error(`Unexpected request ${route}`);
      const run = view.attempts.find(({ id }) => id === Number(attempt[1]));
      if (!attempt[2]) return run;
      const jobs = [
        {
          id: 500,
          run_id: run.id,
          run_attempt: 1,
          status: "completed",
          head_sha: head,
          name: "pickup",
          conclusion: "success",
          runner_id: 99,
          steps: [],
          started_at: run.created_at,
          completed_at: new Date(
            Date.parse(run.created_at) + (view.durationMs ?? 4000)
          ).toISOString(),
        },
      ];
      if (view.extraRunner) jobs.push({ ...jobs[0], id: 501, name: "unexpected" });
      return { total_count: jobs.length, jobs };
    },
  };
  const controller = createSupervisionFunding({
    checkCost() {},
    authorityFor: () =>
      installed
        ? {
            policyId: selection.digest,
            workflowId: "31",
            workflowBlob: blob,
            repositoryId: "21",
            appId: "10",
            actorId: String(actor.id),
            actorLogin: actor.login,
          }
        : null,
  });
  const params = () => ({
    api,
    store: s.store,
    env: { FACTORY_SUPERVISION_MODE: "reserved", FACTORY_SUPERVISION_APP_ID: "10" },
    tick: pickupWindowStart(clock.now),
  });
  const launch = () => controller.request(params());
  return { ...s, view, launch, controller, clock, params };
}

test("one funded shared pickup per window uses its weekly allowance before dispatch", async () => {
  const s = await setup({ maximum: 700000 });
  const starting = (await s.store.read()).state;
  const results = await Promise.all([s.launch(), s.launch()]);
  assert.ok(results.some((result) => result.ok));
  assert.equal(s.view.posts, 1);
  const state = await s.store.read();
  assert.deepEqual(
    state.state,
    starting,
    "frequent funding leaves the ticket and stop index bounded"
  );
  const before = await loadMeter(s.store, state, s.params().tick);
  assert.equal(before.committedMs, 600999);
  assert.equal(before.approvedMs, 700000);
  s.clock.now += PICKUP_WINDOW_MS;
  assert.equal((await s.launch()).reason, "RUN_RESOURCES_EXHAUSTED");
  assert.equal(s.view.posts, 1);
});

test("a lost response is adopted by the exact funded attempt and settles while stopped", async () => {
  const s = await setup({ dispatchLost: true });
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED");
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_DUPLICATE");
  const [run] = s.view.attempts;
  run.status = "in_progress";
  const result = await s.controller.admit({
    ...s.params(),
    raw: run,
    nonce: run.inputs.supervision_nonce,
  });
  assert.equal(result.ok, true, result.reason);
  run.status = "completed";
  const args = s.params();
  s.view.extraRunner = true;
  assert.equal((await s.controller.settle(args)).reason, "HOLD_SUPERVISION_TERMINAL");
  s.view.extraRunner = false;
  assert.equal((await s.controller.settle(args)).ok, true);
  assert.equal((await s.controller.settle(args)).ok, true);
  const meter = await loadMeter(s.store, await s.store.read(), args.tick);
  assert.equal(meter.consumedMs, 4000);
  assert.equal(meter.committedMs, 0);
  assert.equal((await s.store.read()).state.stopped, true);
});

test("missing authority and forged nonce or actor hold before shared pickup", async () => {
  const locked = await setup({ installed: false });
  assert.equal((await locked.launch()).reason, "HOLD_SUPERVISION_AUTHORITY");
  assert.equal(locked.view.posts, 0);
  const s = await setup();
  assert.equal((await s.store.updateSupervisionFunding({})).reason, "HOLD_SUPERVISION_FUNDING");
  assert.equal((await s.launch()).ok, true);
  const [run] = s.view.attempts;
  run.status = "in_progress";
  assert.equal(
    (await s.controller.admit({ ...s.params(), raw: run, nonce: "1".repeat(64) })).ok,
    false
  );
  run.actor = { ...actor, id: 93 };
  assert.equal(
    (await s.controller.admit({ ...s.params(), raw: run, nonce: run.inputs.supervision_nonce })).ok,
    false
  );
});

test("the timer refuses a different scoped App before reserving or dispatching", async () => {
  const s = await setup();
  const params = s.params();
  params.env.FACTORY_SUPERVISION_APP_ID = "11";
  const prior = await s.store.read();
  assert.equal((await s.controller.request(params)).reason, "HOLD_SUPERVISION_AUTHORITY");
  assert.equal(s.view.posts, 0);
  assert.equal((await s.store.read()).ref, prior.ref);
  assert.equal((await s.launch()).ok, true, "the pinned App can fund the same window");
});

test("terminal evidence recovers a runner which never reached startup and keeps an overrun held", async () => {
  const s = await setup({ dispatchLost: true });
  const request = s.params();
  assert.equal((await s.launch()).ok, false);
  s.view.attempts[0].status = "completed";
  s.view.durationMs = 601000;
  s.clock.now += PICKUP_WINDOW_MS;
  assert.equal((await s.controller.settle(request)).reason, "HOLD_RUNNER_OVERRUN");
  assert.equal((await s.launch()).reason, "HOLD_RUNNER_OVERRUN");
  assert.equal(s.view.posts, 1);
  const meter = await loadMeter(s.store, await s.store.read(), request.tick);
  assert.equal(meter.overrun, true);
  assert.equal(meter.committedMs, 600999);
});

test("a terminal receipt updates the original week after a new week opens", async () => {
  const s = await setup({ maximum: 700000 });
  s.clock.now = Date.parse("2026-12-06T21:59:00Z");
  const request = s.params();
  assert.equal((await s.launch()).ok, true);
  s.view.attempts[0].status = "completed";
  s.clock.now += PICKUP_WINDOW_MS;
  assert.equal((await s.launch()).ok, true);
  s.view.attempts[1].status = "completed";
  const first = s.view.attempts[0];
  assert.equal((await s.controller.settle(request)).ok, true);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, request.tick)).consumedMs, 4000);
  assert.equal((await loadMeter(s.store, snapshot, s.params().tick)).committedMs, 600999);
  assert.equal(s.view.attempts[0].id, first.id);
});

test("the protected pickup path binds its exact funded attempt and preserves the stop", async () => {
  const { pickupStage } = require("../factory/stage-pickup.cjs");
  const s = await setup();
  assert.equal((await s.launch()).ok, true);
  const [run] = s.view.attempts;
  run.status = "in_progress";
  const { env, services } = cost();
  services.verifiedAt = new Date(s.clock.now - 1000).toISOString();
  services.validUntil = new Date(s.clock.now + 60000).toISOString();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  Object.assign(env, s.params().env, {
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_SHA: head,
    GITHUB_WORKFLOW_SHA: head,
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: `${REPOSITORY}/${path}@refs/heads/main`,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: String(run.id),
  });
  const input = { ...s.params(), env, services, inputs: run.inputs };
  const wrong = await pickupStage({
    ...input,
    inputs: { ...run.inputs, supervision_nonce: "0".repeat(64) },
  });
  assert.equal(wrong.reason, "HOLD_STAGE_PICKUP_PROVENANCE");
  assert.equal((await loadWindow(s.store, await s.store.read(), input.tick)).grant.run, null);
  const valid = await pickupStage(input);
  assert.notEqual(valid.reason, "HOLD_STAGE_PICKUP_PROVENANCE");
  const snapshot = await s.store.read();
  assert.equal((await loadWindow(s.store, snapshot, input.tick)).grant.run.runId, String(run.id));
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
});

test("the off-runner clock reconciles an earlier week and funds only its current wake", async () => {
  assert.equal(typeof runSponsorTick, "function", "a scheduled sponsor entry point is required");
  const s = await setup({ dispatchLost: true });
  s.clock.now = Date.parse("2026-12-06T21:59:00Z");
  const previous = s.params();
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED");
  assert.equal(s.view.posts, 1);
  s.view.attempts[0].status = "completed";
  s.clock.now += 3 * PICKUP_WINDOW_MS;
  const current = s.params();
  const stale = await runSponsorTick({ ...previous, controller: s.controller });
  assert.equal(stale.reason, "HOLD_SUPERVISION_WINDOW");
  assert.equal(s.view.posts, 1);
  const result = await runSponsorTick({ ...current, controller: s.controller });
  assert.equal(result.settled, 1);
  assert.equal(result.reason, "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED");
  assert.equal(s.view.posts, 2);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, previous.tick)).consumedMs, 4000);
  assert.equal((await loadMeter(s.store, snapshot, previous.tick)).committedMs, 0);
  assert.equal((await loadMeter(s.store, snapshot, current.tick)).committedMs, 600999);
  assert.equal(snapshot.state.stopped, true);
  const duplicate = await runSponsorTick({ ...current, controller: s.controller });
  assert.equal(duplicate.reason, "HOLD_SUPERVISION_DUPLICATE");
  assert.equal(s.view.posts, 2);
});

test("a failed terminal read retains the reservation without blocking the next funded wake", async () => {
  const s = await setup();
  const previous = s.params();
  assert.equal((await s.launch()).ok, true);
  s.view.attempts[0].status = "completed";
  s.view.extraRunner = true;
  s.clock.now += PICKUP_WINDOW_MS;
  const result = await runSponsorTick({ ...s.params(), controller: s.controller });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.pending, 1);
  assert.equal(result.settled, 0);
  assert.equal(s.view.posts, 2);
  assert.equal(
    (await loadWindow(s.store, await s.store.read(), previous.tick)).grant.status,
    "reserved"
  );
});

test("the standalone sponsor rejects an unauthorized clock or missing cost proof before minting credentials", async () => {
  const { main } = require("../factory/supervision-sponsor-cli.cjs");
  const { env, services } = cost();
  const now = () => Date.parse("2026-11-29T10:39:00Z");
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  Object.assign(env, {
    FACTORY_SUPERVISION_MODE: "reserved",
    FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
  });
  let mints = 0;
  const makeApi = async () => {
    mints++;
    throw new Error("must not create a credential");
  };
  assert.equal(
    (await main({ ...env, GITHUB_ACTIONS: "true" }, { now, makeApi })).reason,
    "HOLD_SUPERVISION_HOST"
  );
  assert.equal(
    (await main({ ...env, FACTORY_ZERO_COST_POLICY: "{}" }, { now, makeApi })).reason,
    "HOLD_COST_CONFIGURATION"
  );
  assert.equal(
    (await main(env, { now, makeApi, tick: pickupWindowStart(now()) - PICKUP_WINDOW_MS })).reason,
    "HOLD_SUPERVISION_WINDOW"
  );
  assert.equal(mints, 0);
});

test("the standalone clock uses only scoped App credentials and funded actions", async () => {
  const { main } = require("../factory/supervision-sponsor-cli.cjs");
  const s = await setup();
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  services.verifiedAt = new Date(s.clock.now - 1000).toISOString();
  services.validUntil = new Date(s.clock.now + 60000).toISOString();
  Object.assign(env, {
    FACTORY_SUPERVISION_MODE: "reserved",
    FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
    FACTORY_SUPERVISION_APP_ID: "10",
    FACTORY_SUPERVISION_INSTALLATION_ID: "20",
    FACTORY_SUPERVISION_KEY_FILE: "fixture/secret.pem",
  });
  const result = await main(env, {
    now: () => s.clock.now,
    async makeApi({ appId, installationId, keyFile, permissions, signal }) {
      assert.deepEqual(
        { appId, installationId, keyFile, permissions },
        {
          appId: "10",
          installationId: "20",
          keyFile: "fixture/secret.pem",
          permissions: { actions: "write", contents: "write" },
        }
      );
      assert.equal(signal.aborted, false);
      return s.params().api;
    },
    makeStore: () => s.store,
    controller: s.controller,
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.view.posts, 1);
});

test("a clock boundary during final revision verification refunds a definitely unsent pickup", async () => {
  const s = await setup();
  const old = s.params();
  s.view.onFinalRevision = () => {
    s.clock.now += PICKUP_WINDOW_MS;
  };
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_WINDOW");
  assert.equal(s.view.posts, 0);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, old.tick)).committedMs, 0);
  assert.equal((await loadWindow(s.store, snapshot, old.tick)).grant.status, "unsent");
});

test("an exact armed dispatch that arrives after its window settles without admitting new work", async () => {
  const s = await setup({ dispatchLost: true });
  const old = s.params();
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED");
  const [run] = s.view.attempts;
  s.clock.now += PICKUP_WINDOW_MS;
  run.created_at = new Date(s.clock.now).toISOString();
  run.status = "in_progress";
  assert.equal(
    (await s.controller.admit({ ...old, raw: run, nonce: run.inputs.supervision_nonce })).reason,
    "HOLD_SUPERVISION_WINDOW"
  );
  run.status = "completed";
  assert.equal((await s.controller.settle(old)).ok, true);
  const meter = await loadMeter(s.store, await s.store.read(), old.tick);
  assert.equal(meter.consumedMs, 4000);
  assert.equal(meter.committedMs, 0);
  assert.equal(s.view.posts, 1);
});
