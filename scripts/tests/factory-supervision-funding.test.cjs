const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { cost } = require("./helpers/runtime-fixture.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY, pickupWindowStart, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
const { selectProfile } = require("../factory/resource-policy.cjs");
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
const binding = { id: 51, ruleId: 52, branchPolicyId: 53, workflowBlob: blob };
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

async function setup({ maximum = 1300000, installed = true, dispatchLost = false,
  repositoryId = repo.id, initiallyStopped = false, profileFor, registered = false } = {}) {
  const registeredRow = registered && require("../factory/supervision-authority.json").records
    .find(row => row.policyId === selectProfile("supervision").digest);
  const workflow = registered ? Number(registeredRow.workflowId) : 31;
  const sender = registered ? { id: Number(registeredRow.actorId), login: registeredRow.actorLogin } : actor;
  const bound = registered ? { ...binding, workflowBlob: registeredRow.workflowBlob } : binding;
  if (registered) repositoryId = Number(registeredRow.repositoryId);
  const clock = { now: Date.parse("2026-12-02T10:04:00.000Z") };
  const view = { posts: 0, repo: { ...repo, id: repositoryId }, attempts: [], environmentReads: 0,
    environmentSafe: true, normalCostChecks: 0 };
  const chosen = profile(maximum);
  const selection = () => profileFor ? profileFor() : { ok: true, profile: chosen, digest: c.hash(chosen) };
  const s = await f.setup({ now: () => clock.now, selectRunnerProfile: selection });
  const initial = await s.store.read();
  if (!initiallyStopped) await s.store.save({ ...initial.state, stopped: false }, {}, initial.ref);
  const stop = async () => {
    const snapshot = await s.store.read();
    await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  };
  const api = {
    async request(method, route, body, options) {
      if (method === "POST") {
        assert.equal(route, `${ROOT}/actions/workflows/${workflow}/dispatches`);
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
          workflow_id: workflow,
          path,
          status: "queued",
          event: "workflow_dispatch",
          head_sha: head,
          head_branch: "main",
          repository: view.repo,
          head_repository: view.repo,
          actor: sender,
          triggering_actor: sender,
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
      if (route.endsWith("/actions/workflows/" + workflow)) return { id: workflow, path, state: "active" };
      if (route.includes(`/contents/${path}?ref=`)) return { type: "file", path, sha: bound.workflowBlob };
      if (route.endsWith("/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY"))
        return { name: "FACTORY_OBSERVATION_TRIAL_POLICY", value: view.liveTrialPolicy };
      if (route.includes("/actions/workflows/" + workflow + "/runs?"))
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
    checkCost() { view.normalCostChecks++; },
    async verifyEnvironment(input) {
      assert.equal(input.api, api);
      assert.deepEqual(input.binding, bound);
      view.environmentReads++;
      await view.onEnvironmentRead?.(view.environmentReads);
      return view.environmentSafe;
    },
    authorityFor: registered ? undefined : () =>
      installed
        ? {
            policyId: selection().digest,
            workflowId: "31",
            workflowBlob: blob,
            repositoryId: String(repositoryId),
            appId: "10",
            actorId: String(actor.id),
            actorLogin: actor.login,
          }
        : null,
  });
  const params = () => ({
    api,
    store: s.store,
    env: { FACTORY_SUPERVISION_MODE: "reserved", FACTORY_SUPERVISION_APP_ID: registered ? registeredRow.appId : "10",
      FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify(bound) },
    tick: pickupWindowStart(clock.now),
  });
  const launch = (overrides = {}) => {
    const input = params();
    return controller.request({ ...input, env: { ...input.env, ...overrides } });
  };
  return { ...s, view, launch, controller, clock, params, stop };
}

async function admitFixturePickup(s) {
  const input = s.params();
  const first = await s.launch();
  assert.equal(first.ok, true, first.reason);
  const run = s.view.attempts.at(-1);
  run.status = "in_progress";
  const started = await s.controller.admit({ ...input, raw: run, nonce: run.inputs.supervision_nonce });
  assert.equal(started.ok, true, started.reason);
  return { input, run };
}

const sixPickupProfile = () => {
  const historical = {
    ...selectProfile("supervision").profile,
    totalRunnerMs: 3605994,
    evidenceDigest: "3cc82050dcd6c622e5e638ee4fc73f8d64ee83fac10034201efa56eeb4a30bd8",
  };
  assert.equal(c.hash(historical), "c53ab976d037ee92c4c2eb5c31cc926da156c326a8f074623d334d53bf97d2e3");
  return { ok: true, profile: historical, digest: c.hash(historical) };
};

test("the #481 weekly shortfall carries every debit into the reviewed pickup allowance once", async () => {
  // Measured runner milliseconds from the 51 completed pickups in the week of 28 December.
  const durations = [
    56999, 47999, 64999, 52999, 67999, 69999, 59999, 56999, 61999, 82999,
    62999, 64999, 73999, 53999, 42999, 66999, 60999, 52999, 52999, 34999,
    69999, 58999, 69999, 32999, 34999, 38999, 50999, 68999, 60999, 49999,
    64999, 59999, 62999, 63999, 82999, 71999, 75999, 46999, 78999, 65999,
    79999, 62999, 65999, 74999, 70999, 44999, 42999, 45999, 35999, 44999,
    63999,
  ];
  let selected = sixPickupProfile();
  const old = selected;
  const s = await setup({ profileFor: () => selected, registered: true });
  s.clock.now = Date.parse("2026-12-28T00:04:00Z");
  const first = s.params().tick;
  for (const ms of durations) {
    s.view.durationMs = ms;
    const { run, input } = await admitFixturePickup(s);
    run.status = "completed";
    s.clock.now += PICKUP_WINDOW_MS;
    assert.equal((await s.controller.settle(input)).ok, true);
  }
  s.clock.now = Date.parse("2026-12-30T03:55:00Z");
  const prior = await s.store.read();
  const priorMeter = await loadMeter(s.store, prior, first);
  const original = await loadWindow(s.store, prior, first);
  assert.equal(priorMeter.consumedMs, 3036949);
  assert.equal((await s.launch()).reason, "RUN_RESOURCES_EXHAUSTED");
  assert.equal(s.view.posts, 51);
  selected = selectProfile("supervision");
  const outcomes = await Promise.all([s.launch(), s.launch()]);
  assert.equal(outcomes.filter(v => v.ok).length, 1, JSON.stringify(outcomes));
  assert.equal(s.view.posts, 52);
  const { tick } = s.params();
  const now = await s.store.read();
  const current = await loadMeter(s.store, now, first);
  assert.deepEqual(current, { ...priorMeter, approvedMs: 36 * 600999, policyId: selected.digest, committedMs: 600999 });
  const receipt = "supervision-funding/2026-12-28/allowance.json";
  const upgrade = await s.store.readJson(receipt, now.ref);
  assert.deepEqual(upgrade, { version: 1, from: priorMeter, priorRef: prior.ref, tick,
    workflowSha: head, policyId: selected.digest, approvedMs: current.approvedMs });
  assert.deepEqual(await loadWindow(s.store, now, first), original);
  assert.deepEqual(await loadMeter(s.store, prior, first), priorMeter);
  assert.deepEqual(now.state, prior.state);
  const last = s.view.attempts.at(-1);
  last.status = "in_progress";
  assert.equal((await s.controller.admit({ ...s.params(), raw: last, nonce: last.inputs.supervision_nonce })).ok, true);
  last.status = "completed";
  s.clock.now += PICKUP_WINDOW_MS;
  assert.equal((await s.controller.settle({ ...s.params(), tick })).ok, true);
  selected = old;
  assert.equal((await s.launch()).reason, "HOLD_POLICY_NOT_SELECTED", "old software must not reverse the change");
  selected = selectProfile("supervision");
  assert.equal((await s.launch()).ok, true);
  const final = await s.store.read();
  assert.equal((await loadMeter(s.store, final, first)).consumedMs, 3036949 + durations.at(-1));
  assert.deepEqual(await s.store.readJson(receipt, final.ref), upgrade);
});

test("pickup funding stays finite and announces the first Bucharest window of the next week", async () => {
  const s = await setup({ profileFor: () => selectProfile("supervision") });
  s.clock.now = Date.parse("2026-12-30T03:55:00Z");
  s.view.durationMs = 600999;
  for (let i = 0; i < 36; i++) {
    const { run, input } = await admitFixturePickup(s);
    run.status = "completed";
    s.clock.now += PICKUP_WINDOW_MS * 2;
    assert.equal((await s.controller.settle(input)).ok, true);
  }
  const cutoff = await s.launch();
  assert.equal(cutoff.reason, "RUN_RESOURCES_EXHAUSTED");
  assert.deepEqual(cutoff.allowance, {
    availableMs: 0, committedMs: 0, requiredMs: 600999, nextWeek: "2027-01-03T22:03:00.000Z",
  });
  assert.equal(s.view.posts, 36);
  s.clock.now = Date.parse(cutoff.allowance.nextWeek);
  assert.equal((await s.launch()).ok, true);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, s.params().tick)).consumedMs, 0);
  assert.equal((await loadMeter(s.store, snapshot, s.params().tick - PICKUP_WINDOW_MS)).consumedMs, 36 * 600999);
});

test("old supervision commitments, invalid policy changes and unsettled windows cannot gain time", async () => {
  let selected = sixPickupProfile();
  const s = await setup({ profileFor: () => selected });
  const { input, run } = await admitFixturePickup(s);
  s.clock.now += PICKUP_WINDOW_MS;
  selected = selectProfile("supervision");
  const reserved = await s.store.read();
  assert.equal((await s.launch()).ok, false);
  assert.equal((await s.store.read()).ref, reserved.ref);
  run.status = "completed";
  assert.equal((await s.controller.settle(input)).ok, true);
  const previous = await s.store.read();
  const changed = { ...selected.profile, totalRunnerMs: selected.profile.totalRunnerMs + 1 };
  selected = { ok: true, digest: c.hash(changed), profile: changed };
  assert.equal((await s.launch()).reason, "HOLD_POLICY_NOT_SELECTED");
  assert.equal((await s.store.read()).ref, previous.ref);
  assert.equal(s.view.posts, 1);
});

test("only the registered historical issuer and an unambiguous original meter can migrate", async () => {
  const funded = require("../factory/supervision-funding.cjs");
  const current = selectProfile("supervision");
  const records = require("../factory/supervision-authority.json").records;
  const stamp = { workflowSha: head, authority: records.find(r => r.policyId === current.digest) };
  const s = await setup();
  const view = await s.store.read();
  const { tick } = s.params();
  const { meterPath, week } = funded.ledgerPaths(tick);
  const known = { policyId: sixPickupProfile().digest, week, approvedMs: 3605994,
    consumedMs: 3036949, committedMs: 0, overrun: false };
  const update = (patch, input = stamp, v = view) =>
    funded.weeklyAmendment(s.store, v, tick, { ...known, ...patch }, current.profile, input);
  assert.ok(await update({}));
  for (const patch of [{ overrun: true }, { week: "2026-01-05" }, { approvedMs: 3605993 },
    { policyId: "a".repeat(64) }, { committedMs: 1 }]) assert.equal(await update(patch), null);
  assert.equal(await update({}, { ...stamp, authority: { ...stamp.authority, appId: "123" } }), null);
  const prefix = meterPath.slice(0, -"meter.json".length);
  await s.store.save(view.state, { [prefix + "pending.json"]: c.json([tick - PICKUP_WINDOW_MS]) }, view.ref);
  const inconsistent = await s.store.read();
  assert.equal(await update({}, stamp, inconsistent), null);
  await s.store.save(view.state, {
    [prefix + "pending.json"]: c.json([]), [prefix + "allowance.json"]: c.json({ already: true }),
  }, inconsistent.ref);
  assert.equal(await update({}, stamp, await s.store.read()), null);
  const old = await s.store.read();
  await s.store.save(old.state, { [prefix + "allowance.json"]: c.json(null) }, old.ref);
  await assert.rejects(async () => update({}, stamp, await s.store.read()), /malformed supervision/i);
  for (const raw of [null, 0, false, ""]) {
    const current = await s.store.read();
    await s.store.save(current.state, { [meterPath]: c.json(raw) }, current.ref);
    await assert.rejects(async () => loadMeter(s.store, await s.store.read(), tick), /malformed supervision/i);
  }
});

test("the reviewed supervision profile sizes only pickup and keeps the original workflow", () => {
  const sample = require("../../docs/factory/supervision-calibration.json");
  const previous = sixPickupProfile();
  const installed = selectProfile("supervision");
  const records = require("../factory/supervision-authority.json").records;
  assert.equal(sample.source.policyId, previous.digest);
  assert.equal(sample.jobBoundMs, 600999);
  assert.equal(sample.weeklyBoundedJobs, 36);
  assert.deepEqual(installed.profile, { ...previous.profile, evidenceDigest: c.hash(sample),
    totalRunnerMs: sample.jobBoundMs * sample.weeklyBoundedJobs });
  assert.deepEqual(records.filter(x => x.policyId === installed.digest),
    [{ ...records.find(x => x.policyId === previous.digest), policyId: installed.digest }]);
});

test("weekly allowance reporting respects both Bucharest time changes and outstanding commitments", () => {
  const { allowanceAt } = require("../factory/supervision-funding.cjs");
  for (const [at, nextWeek] of [
    ["2027-03-26T14:03:00Z", "2027-03-28T21:03:00.000Z"],
    ["2027-10-29T04:03:00Z", "2027-10-31T22:03:00.000Z"],
  ]) {
    assert.deepEqual(allowanceAt(Date.parse(at), { approvedMs: 800000, committedMs: 600999, consumedMs: 1000 }, 600999),
      { availableMs: 198001, requiredMs: 600999, committedMs: 600999, nextWeek });
  }
});

test("the historical trial allowance funds the smoke and five distinct full pickups while retaining prior use", async () => {
  const old = require("../factory/supervision-authority.json").records.find(
    (record) => record.policyId === "78adbe92ba9d39bea1947f4e3f13d2dd77781154747c7d4b26fc70934bfbb63b"
  );
  assert.ok(old, "Old installed sponsorship identity remains available");
  const installed = sixPickupProfile();
  assert.ok(installed.ok);
  const previousProfile = {
    ...installed.profile,
    totalRunnerMs: 600999,
    evidenceDigest: "8675431c67749e172d1f691cbdf26d95f0384ff756e4dd4c7dfa207994d64ed4",
  };
  assert.equal(c.hash(previousProfile), old.policyId);
  let selected = { ok: true, profile: previousProfile, digest: old.policyId };
  const s = await setup({ profileFor: () => selected });
  s.clock.now = Date.parse("2026-11-29T18:04:00.000Z");
  const historical = await admitFixturePickup(s);
  historical.run.status = "completed";
  s.clock.now += PICKUP_WINDOW_MS;
  assert.equal((await s.controller.settle(historical.input)).ok, true);
  const previous = await s.store.read();
  const priorMeter = await loadMeter(s.store, previous, historical.input.tick);
  const priorGrant = await loadWindow(s.store, previous, historical.input.tick);
  assert.equal(priorMeter.consumedMs, 4000);
  assert.equal((await s.launch()).reason, "RUN_RESOURCES_EXHAUSTED",
    "The one-run weekly setup blocks a second pickup after positive settlement");
  assert.equal(s.view.posts, 1);

  selected = installed;
  if (selected.digest !== old.policyId) {
    assert.equal((await s.launch()).reason, "HOLD_POLICY_NOT_SELECTED", "Do not replace an existing weekly meter");
    assert.equal(s.view.posts, 1);
  }
  s.clock.now = Date.parse("2026-12-02T10:04:00.000Z");
  s.view.durationMs = 600999;
  let last;
  for (let count = 0; count < 6; count++) {
    const active = await admitFixturePickup(s);
    const reserved = await loadMeter(s.store, await s.store.read(), active.input.tick);
    assert.equal(reserved.committedMs, 600999);
    assert.equal(reserved.consumedMs, count * 600999);
    const live = await loadWindow(s.store, await s.store.read(), active.input.tick);
    assert.equal(live.grant.runnerMs, 600999);
    assert.equal(live.lifecycle.policyId, selected.digest);
    active.run.status = "completed";
    s.clock.now += PICKUP_WINDOW_MS * 2;
    assert.equal((await s.controller.settle(active.input)).ok, true);
    assert.equal((await s.controller.settle(active.input)).ok, true, "Terminal replay is idempotent");
    last = await loadMeter(s.store, await s.store.read(), active.input.tick);
    assert.equal(last.consumedMs, (count + 1) * 600999);
    assert.equal(last.committedMs, 0);
  }
  assert.equal(last.approvedMs, 3605994);
  assert.equal((await s.launch()).reason, "RUN_RESOURCES_EXHAUSTED");
  assert.equal(s.view.posts, 7, "One historical dispatch and six funded trial dispatches");
  const snapshot = await s.store.read();
  assert.deepEqual(await loadMeter(s.store, snapshot, historical.input.tick), priorMeter);
  assert.deepEqual(await loadWindow(s.store, snapshot, historical.input.tick), priorGrant);
  const authority = require("../factory/supervision-authority.json").records.find(
    (record) => record.policyId === selected.digest
  );
  const workflow = require("node:fs").readFileSync(
    require("node:path").resolve(__dirname, "../../.github/workflows/factory-funded-supervision.yml"),
    "utf8"
  ).replace(/\r\n/g, "\n");
  const workflowBlob = require("node:crypto").createHash("sha1")
    .update(`blob ${Buffer.byteLength(workflow)}\0`).update(workflow).digest("hex");
  assert.deepEqual(authority, { ...old, policyId: selected.digest, workflowBlob });
});

test("the paused #373 path cannot reuse a general supervision reservation or start before rebind", async () => {
  const s = await setup();
  const input = s.params();
  const env = {
    ...input.env,
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_ORDINARY_PILOT_ISSUE: "373",
    FACTORY_AUTOMERGE_ENABLED: "false",
    FACTORY_EVENT_PICKUP_ENABLED: "false",
    FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
  };
  const unbound = await s.controller.request({
    ...input, env, manualPilotIssue: 373, expectedControllerSha: head,
  });
  assert.equal(unbound.reason, "HOLD_MANUAL_V3_PILOT");
  assert.equal(s.view.posts, 0);

  assert.equal((await s.launch()).ok, true);
  const run = s.view.attempts.at(-1);
  run.status = "in_progress";
  const reused = await s.controller.admit({ ...input, env, raw: run, nonce: run.inputs.supervision_nonce });
  assert.equal(reused.reason, "HOLD_SUPERVISION_FUNDING");
  const window = await loadWindow(s.store, await s.store.read(), input.tick);
  assert.equal(window.grant.run, null);
  assert.equal(s.view.posts, 1);
});

test("the protected #373 window only funds an unused model phase or incomplete accounting", async () => {
  const { REBASE_ID } = require("../factory/manual-v3-pilot.cjs");
  const { manualPilotWindowAvailable } = require("../factory/supervision-funding.cjs");
  const id = "lc-" + c.hash("issue:373");
  const lifecycle = {
    id, kind: "ticket", issue: 373, sourceKey: "issue:373",
    phase: "code", status: "queued",
    runnerBudget: { profile: { firstMainReserveMs: 1 }, grants: {} },
  };
  const mutation = {
    lifecycleId: id, operation: "update", digest: c.hash("fixture"),
    path: "mutations/" + c.hash(REBASE_ID) + ".json",
  };
  const snapshot = { state: { stopped: false, sources: { "issue:373": id }, mutations: { [REBASE_ID]: mutation } } };
  const store = {
    load: async () => ({ lifecycle }),
    readJson: async () => ({ lifecycle: { id, head } }),
  };
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  assert.equal(await manualPilotWindowAvailable(store, snapshot, "c".repeat(40)), false);
  lifecycle.runnerBudget.grants.code = { phase: "code", status: "settled", identity: { workflowSha: head } };
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);

  lifecycle.phase = "review";
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  lifecycle.runnerBudget.grants.review = { phase: "review", status: "settled", identity: { workflowSha: head } };
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);

  lifecycle.phase = "merge";
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  const { companionId, receiverIdentity } = require("../factory/metered-completion-contract.cjs");
  const pairId = companionId("review");
  const pair = {
    phase: "completion", status: "reserved",
    identity: receiverIdentity(lifecycle.runnerBudget.grants.review.identity),
  };
  snapshot.state.meteredCompletion = { lifecycleId: id, stageGrantId: "review", grantId: pairId };
  lifecycle.runnerBudget.grants[pairId] = pair;
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  pair.status = "settled";
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  pair.run = { runAttempt: 1 };
  pair.terminalDigest = c.hash("terminal completion");
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  delete snapshot.state.meteredCompletion;
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);

  const { routeKey, runnerGrantId, CI_WORKFLOW, MANUAL_TRIAL_CI_WORKFLOW_BLOB } =
    require("../factory/native-ci-index.cjs");
  const { FACTORY_APP_ID } = require("../factory/discovery-contract.cjs");
  const initial = require("../factory/initial-review-check.cjs");
  lifecycle.head = "b".repeat(40);
  Object.assign(lifecycle.runnerBudget.grants.review, {
    identity: { workflowSha: head, head: lifecycle.head }, run: { runAttempt: 1 },
  });
  const target = {
    event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-373",
    workflowSha: head, workflowBlob: MANUAL_TRIAL_CI_WORKFLOW_BLOB, actorId: String(FACTORY_APP_ID),
  };
  const key = routeKey(target);
  const grantId = initial.grantIdFor(key);
  const route = {
    target, lifecycleId: id, publication: { grantId: "code", base: head }, attempts: {},
    initialReview: { grantId, workflowBlob: initial.MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB },
  };
  snapshot.state.nativeCI = { [key]: route };
  lifecycle.runnerBudget.grants.code.identity.head = head;
  lifecycle.phase = "ci";
  lifecycle.status = "waiting-ci";
  const ciGrantId = runnerGrantId(key, 1);
  const ci = {
    phase: "ci", status: "reserved", run: null,
    identity: { workflowPath: CI_WORKFLOW, workflowSha: head, head: lifecycle.head, requestKey: ciGrantId },
  };
  lifecycle.runnerBudget.grants[ciGrantId] = ci;
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  Object.assign(ci, {
    status: "settled", run: { runId: "123", runAttempt: 1 }, terminalDigest: c.hash("terminal CI"),
  });
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  route.attempts[1] = { runId: "123", triggeringActorId: target.actorId };
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  route.attempts[1].runId = "124";
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  route.attempts[1].runId = "123";
  lifecycle.phase = "merge";
  lifecycle.status = "queued";
  const check = { phase: "review-check", status: "reserved", run: null, identity: initial.identityFor(target, key) };
  lifecycle.runnerBudget.grants[grantId] = check;
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true);
  for (const [phase, status] of [
    ["code", "queued"],
    ["review", "held-evidence"],
    ["review", "waiting-provider"],
    ["review", "queued"],
  ]) {
    Object.assign(lifecycle, { phase, status });
    assert.equal(await manualPilotWindowAvailable(store, snapshot, head), true, phase + "/" + status);
  }
  Object.assign(lifecycle, { phase: "merge", status: "queued" });
  route.reviewRetry = {};
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  delete route.reviewRetry;
  check.identity.head = head;
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  check.identity.head = lifecycle.head;
  check.run = { runId: "123", runAttempt: 1 };
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  check.run = null;
  snapshot.state.mutations["settle:" + c.hash(grantId)] = {};
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
  delete snapshot.state.mutations["settle:" + c.hash(grantId)];
  check.status = "settled";
  assert.equal(await manualPilotWindowAvailable(store, snapshot, head), false);
});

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
  await s.stop();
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
  await s.stop();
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
  assert.equal(snapshot.state.stopped, false);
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
    FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify(binding),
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
    makeConfigApi: () => s.params().api,
    controller: s.controller,
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.view.posts, 1);
});

test("the manual sponsor reconciles its final terminal pickup without funding another window", async (t) => {
  const { main } = require("../factory/supervision-sponsor-cli.cjs");
  const { MANUAL_PILOT_ISSUE, REBASE_ID } = require("../factory/manual-v3-pilot.cjs");
  const { OWNER, OWNER_ID } = require("../factory/wake-contract.cjs");
  const paused = {
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_ORDINARY_PILOT_ISSUE: String(MANUAL_PILOT_ISSUE),
    FACTORY_AUTOMERGE_ENABLED: "false",
    FACTORY_EVENT_PICKUP_ENABLED: "false",
    FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_OBSERVATION_TRIAL_POLICY: "",
    FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION: "",
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(options.method, "GET");
    if (url.pathname === "/user") return Response.json({ id: OWNER_ID, login: OWNER, type: "User" });
    const name = url.pathname.split("/").at(-1);
    assert.equal(url.pathname, `${ROOT}/actions/variables/${name}`);
    assert.ok(Object.hasOwn(paused, name));
    return Response.json({ name, value: paused[name] });
  });

  const s = await setup();
  const ordinary = await admitFixturePickup(s);
  ordinary.run.status = "completed";
  s.clock.now += PICKUP_WINDOW_MS;
  const input = s.params();
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  services.verifiedAt = new Date(s.clock.now - 1000).toISOString();
  services.validUntil = new Date(s.clock.now + 3 * PICKUP_WINDOW_MS).toISOString();
  Object.assign(env, input.env, {
    GH_TOKEN: "synthetic-owner-for-mocked-fetch",
    FACTORY_ZERO_COST_POLICY: JSON.stringify(services),
    FACTORY_SUPERVISION_APP_ID: "5746792",
    FACTORY_SUPERVISION_INSTALLATION_ID: "181647118",
  });
  const sponsor = (manualPilotHead = head, overrides = {}) => main({ ...env, ...overrides }, {
    manualPilotHead,
    now: () => s.clock.now,
    makeApi: async () => input.api,
    makeConfigApi: () => input.api,
    makeStore: () => s.store,
    controller: s.controller,
  });
  assert.equal((await sponsor()).reason, "HOLD_MANUAL_V3_PILOT");

  const ticket = f.lifecycle(`issue:${MANUAL_PILOT_ISSUE}`);
  assert.equal((await f.admit(s.store, ticket)).lifecycle.id, ticket.id);
  const snapshot = await s.store.read();
  const rebase = { lifecycle: { id: ticket.id, head } };
  const path = "mutations/" + c.hash(REBASE_ID) + ".json";
  snapshot.state.mutations[REBASE_ID] = {
    lifecycleId: ticket.id, operation: "update", path, digest: c.hash(rebase),
  };
  await s.store.save(snapshot.state, { [path]: c.json(rebase) }, snapshot.ref);
  const grants = {};
  t.mock.method(s.store, "load", async (id) => {
    assert.equal(id, ticket.id);
    return { lifecycle: { ...ticket, runnerBudget: { profile: { firstMainReserveMs: 1 }, grants } } };
  });
  const expired = {
    FACTORY_ZERO_COST_POLICY: JSON.stringify({ ...services, validUntil: new Date(s.clock.now - 1).toISOString() }),
  };
  assert.equal((await sponsor(head, expired)).reason, "HOLD_COST_CONFIGURATION");

  const manual = { ...input, env: { ...input.env, ...paused } };
  const started = await s.controller.request({ ...manual, manualPilotIssue: MANUAL_PILOT_ISSUE, expectedControllerSha: head });
  assert.equal(started.ok, true, started.reason);
  const run = s.view.attempts.at(-1);
  run.status = "in_progress";
  assert.equal((await s.controller.admit({ ...manual, raw: run, nonce: run.inputs.supervision_nonce })).ok, true);
  grants.code = { phase: "code", status: "settled" };
  grants.review = { phase: "review", status: "settled" };
  grants.originalCheck = { phase: "review-check", status: "settled" };
  s.clock.now += PICKUP_WINDOW_MS;

  assert.equal((await sponsor("c".repeat(40))).reason, "HOLD_MANUAL_V3_PILOT");
  assert.equal((await sponsor(head, {
    FACTORY_ZERO_COST_POLICY: "{", ANTHROPIC_API_KEY: "synthetic-forbidden-credential",
  })).reason, "PAID_PATH_FORBIDDEN");
  assert.deepEqual(await sponsor(head, expired), { ok: true, reason: "SUPERVISION_RECONCILED", settled: 0, pending: 1 });
  run.status = "completed";
  const result = await sponsor(head, expired);
  assert.deepEqual(result, { ok: true, reason: "SUPERVISION_RECONCILED", settled: 1, pending: 0 });
  const after = await s.store.read();
  assert.equal((await loadWindow(s.store, after, input.tick)).grant.status, "settled");
  assert.equal((await loadWindow(s.store, after, ordinary.input.tick)).grant.status, "reserved");
  const meter = await loadMeter(s.store, after, input.tick);
  assert.equal(meter.consumedMs, 4000);
  assert.equal(meter.committedMs, 600999);
  assert.equal((await loadWindow(s.store, after, s.params().tick)), null);
  assert.deepEqual(await sponsor(), { ok: true, reason: "SUPERVISION_RECONCILED", settled: 0, pending: 0 });
  assert.equal(s.view.posts, 2);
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

function exactTrialCost(now, validUntil = now + 60000) {
  const { parseObservationTrialPolicy } = require("../factory/observation-trial-policy.cjs");
  const { selectProfile } = require("../factory/resource-policy.cjs");
  const iso = (value) => new Date(value).toISOString();
  const policyRaw = JSON.stringify({ version: 1, repositoryId: "1453935262", controllerSha: head,
    releaseSha: "e".repeat(40), fingerprints: ["1".repeat(64), "2".repeat(64)],
    startsAt: iso(now - 60000), expiresAt: iso(now + 600000) });
  const policy = parseObservationTrialPolicy(policyRaw);
  const receipt = { version: 1, scope: "model-free-observation-queue-trial", repository: REPOSITORY,
    repositoryId: 1453935262, owner: "haideearus", ownerId: 101267861,
    verifiedAt: iso(now - 1000), validUntil: iso(validUntil), proofDigest: c.hash("fixture proof"),
    trialPolicyDigest: policy.digest, resourcePolicyDigest: selectProfile("ticket", "observation-trial").digest,
    controls: { github: { actionsBudgetUsd: 0, stopUsage: true, runner: "github-standard-public" },
      render: { workspacePlan: "hobby", servicePlan: "free", paidOverages: false }, neon: { plan: "free" } } };
  return { GITHUB_REPOSITORY: REPOSITORY, FACTORY_REPOSITORY_PRIVATE: "false", FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_RUNNER_CLASS: "github-standard-public", FACTORY_CLAUDE_RUNTIME: "factory-supervisor-sdk@0.3.322",
    FACTORY_OBSERVATION_TRIAL_POLICY: policyRaw, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: JSON.stringify(receipt) };
}

test("missing, malformed or false environment binding holds before any reservation or dispatch", async () => {
  const s = await setup();
  const before = await s.store.read();
  for (const raw of [undefined, "{", JSON.stringify({ ...binding, workflowBlob: "e".repeat(40) })]) {
    assert.equal((await s.launch({ FACTORY_SUPERVISION_PROTECTION_BINDING: raw })).reason,
      "HOLD_SUPERVISION_ENVIRONMENT");
  }
  s.view.environmentSafe = false;
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_ENVIRONMENT");
  assert.equal(s.view.posts, 0);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("the scoped trial requires the live matching trial policy and its distinct cost receipt", async () => {
  const s = await setup({ repositoryId: 1453935262 });
  const trial = exactTrialCost(s.clock.now);
  const before = await s.store.read();
  s.view.liveTrialPolicy = trial.FACTORY_OBSERVATION_TRIAL_POLICY.replace("1".repeat(64), "3".repeat(64));
  assert.equal((await s.launch(trial)).reason, "HOLD_COST_CONFIGURATION");
  s.view.liveTrialPolicy = trial.FACTORY_OBSERVATION_TRIAL_POLICY;
  assert.equal((await s.launch({ ...trial, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: undefined })).reason,
    "HOLD_COST_CONFIGURATION");
  assert.equal((await s.store.read()).ref, before.ref);
  assert.equal((await s.launch(trial)).ok, true);
  assert.equal(s.view.normalCostChecks, 0);
  assert.equal(s.view.posts, 1);
});

test("trial receipt expiry after the durable arm refunds the exact unsent grant", async () => {
  const s = await setup({ repositoryId: 1453935262 });
  const trial = exactTrialCost(s.clock.now, s.clock.now + 30000);
  const { tick } = s.params();
  s.view.liveTrialPolicy = trial.FACTORY_OBSERVATION_TRIAL_POLICY;
  s.view.onEnvironmentRead = (count) => { if (count === 3) s.clock.now += 30000; };
  assert.equal((await s.launch(trial)).reason, "HOLD_COST_CONFIGURATION");
  assert.equal(s.view.posts, 0);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, tick)).committedMs, 0);
  assert.equal((await loadWindow(s.store, snapshot, tick)).grant.status, "unsent");
});

test("durable STOP rejects new requests and still settles an exact previously funded window", async () => {
  const off = await setup({ initiallyStopped: true });
  const initial = await off.store.read();
  assert.equal((await off.launch()).reason, "FACTORY_STOPPED");
  assert.equal(off.view.posts, 0);
  assert.equal((await off.store.read()).ref, initial.ref);

  const s = await setup();
  const previous = s.params();
  assert.equal((await s.launch()).ok, true);
  s.view.attempts[0].status = "completed";
  await s.stop();
  s.clock.now += PICKUP_WINDOW_MS;
  const result = await runSponsorTick({ ...s.params(), controller: s.controller });
  assert.equal(result.reason, "FACTORY_STOPPED");
  assert.equal(result.settled, 1);
  assert.equal(s.view.posts, 1);
  assert.equal((await loadMeter(s.store, await s.store.read(), previous.tick)).consumedMs, 4000);
});

test("environment drift or durable STOP after the arm keeps and refunds only the definitely unsent pickup", async () => {
  for (const [reason, change] of [
    ["HOLD_SUPERVISION_ENVIRONMENT", (s) => { s.view.environmentSafe = false; }],
    ["FACTORY_STOPPED", (s) => s.stop()],
  ]) {
    const s = await setup();
    const { tick } = s.params();
    s.view.onEnvironmentRead = async (count) => {
      if (count === 3) await change(s);
    };
    assert.equal((await s.launch()).reason, reason);
    assert.equal(s.view.posts, 0);
    const snapshot = await s.store.read();
    assert.equal((await loadMeter(s.store, snapshot, tick)).committedMs, 0);
    assert.equal((await loadWindow(s.store, snapshot, tick)).grant.status, "unsent");
  }
});

test("the standalone sponsor accepts only the distinct binding for a model-free trial without the ordinary receipt", async () => {
  const { main } = require("../factory/supervision-sponsor-cli.cjs");
  const s = await setup({ repositoryId: 1453935262 });
  const trial = exactTrialCost(s.clock.now);
  const appApi = s.params().api;
  const reads = [];
  const configApi = { async request(method, path) {
    assert.equal(method, "GET");
    assert.equal(path, `${ROOT}/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY`);
    reads.push(path);
    return { name: "FACTORY_OBSERVATION_TRIAL_POLICY", value: trial.FACTORY_OBSERVATION_TRIAL_POLICY };
  } };
  const env = { ...s.params().env, ...trial };
  const args = { now: () => s.clock.now, makeApi: async () => appApi,
    makeConfigApi: () => configApi, makeStore: (client) => {
      assert.equal(client, appApi);
      return s.store;
    }, controller: s.controller };
  assert.equal((await main({ ...env, FACTORY_SUPERVISION_PROTECTION_BINDING: undefined }, args)).reason,
    "HOLD_SUPERVISION_ENVIRONMENT");
  assert.equal(s.view.posts, 0);
  assert.equal((await main(env, args)).reason, "SUPERVISION_DISPATCH_REQUESTED");
  assert.equal(s.view.posts, 1);
  assert.equal(reads.length, 3);
  assert.equal(s.view.normalCostChecks, 0);
});

test("the owner configuration proxy permits only the two exact GETs after authenticating the owner", async () => {
  const { createOwnerConfigApi } = require("../factory/supervision-sponsor-cli.cjs");
  const environmentPath = `${ROOT}/actions/variables/FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID`;
  const trialPath = `${ROOT}/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY`;
  const calls = [];
  let opened = 0;
  let authenticated = 0;
  const literalResult = { name: "FACTORY_OBSERVATION_TRIAL_POLICY", value: "fixture" };
  const api = createOwnerConfigApi({ makeOwnerClient() {
    opened++;
    return {
      async authenticatedUser() { authenticated++; return { id: 101267861, login: "haideearus", type: "User" }; },
      async request(method, path) { calls.push([method, path]); return literalResult; },
      async readPage(path) { calls.push(["GET pagination", path]); return { value: literalResult, link: null }; },
    };
  } });
  await assert.rejects(api.request("POST", trialPath));
  await assert.rejects(api.request("GET", environmentPath, { invalid: true }));
  await assert.rejects(api.request("GET", `${ROOT}/actions/secrets`));
  await assert.rejects(api.readPage(`${trialPath}?per_page=100`));
  assert.equal(opened, 0);
  assert.deepEqual(await Promise.all([api.request("GET", trialPath), api.readPage(environmentPath)]),
    [literalResult, { value: literalResult, link: null }]);
  assert.equal(opened, 1);
  assert.equal(authenticated, 1);
  assert.deepEqual(calls, [["GET", trialPath], ["GET pagination", environmentPath]]);

  const foreign = createOwnerConfigApi({ makeOwnerClient: () => ({
    async authenticatedUser() { return { id: 101267861, login: "haideearus", type: "Bot" }; },
    async request() { calls.push(["unexpected nonowner read"]); },
  }) });
  await assert.rejects(foreign.request("GET", trialPath));
  assert.equal(calls.length, 2);
});

test("a transient final ledger read failure does not strand a known arm that was never submitted", async () => {
  const s = await setup();
  const { tick } = s.params();
  const read = s.store.read.bind(s.store);
  let failRead = false;
  s.view.onEnvironmentRead = (count) => { failRead = count === 3; };
  s.store.read = () => {
    if (failRead) {
      failRead = false;
      throw Error("Synthetic unavailable final ledger read");
    }
    return read();
  };
  assert.equal((await s.launch()).reason, "HOLD_SUPERVISION_EVIDENCE");
  assert.equal(s.view.posts, 0);
  const snapshot = await s.store.read();
  assert.equal((await loadMeter(s.store, snapshot, tick)).committedMs, 0);
  assert.equal((await loadWindow(s.store, snapshot, tick)).grant.status, "unsent");
});
