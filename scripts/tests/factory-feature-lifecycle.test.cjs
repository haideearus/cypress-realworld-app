const test = require("node:test");
const assert = require("node:assert/strict");
const planner = require("../factory/feature-planner.cjs");
const feature = require("../factory/feature-contract.cjs");
const lifecycle = require("../factory/lifecycle-contract.cjs");
const resource = require("../factory/resource-policy.cjs");
const { claimStage } = require("../factory/lifecycle-engine.cjs");
const { continueWeeklyPlan } = require("../factory/feature-run.cjs");
const { migrateV3 } = require("../factory/lifecycle-migrate.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const policy = require("../factory/policy.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const runtime = require("./helpers/runtime-fixture.cjs");

const clock = Date.parse("2026-11-29T22:31:00Z");
const week = "2026-11-30";
const oldWeek = "2026-11-23";
const evidence = { week, product: { paths: [], excerpts: [] }, issues: [], previous: [] };

function modelFixture(output, { failed = false, paid = false, now = () => clock } = {}) {
  const cost = runtime.cost();
  if (paid) cost.env.ANTHROPIC_API_KEY = "forbidden-fixture-only";
  const toolPolicy = planner.runtimeRoleFor(evidence).toolPolicy;
  const grant = {
    ...runtime.grant("plan", toolPolicy),
    lifecycleId: "lc-" + lifecycle.hash("plan:" + week),
  };
  const receipts = [];
  let options;
  const execute = (overrides = {}) =>
    planner.runMeteredPlan(
      {
        grant,
        evidence,
        onReceipt: async (receipt) => receipts.push(receipt),
        ...overrides,
      },
      {
        ...cost,
        capability: runtime.capability(),
        sessionIdFactory: () => runtime.sessionId,
        elapsedNow: () => 0,
        now,
        scanOutput: async () => ({ clean: true }),
        query: async function* (request) {
          options = request.options;
          yield runtime.assistant("first", 1);
          yield runtime.assistant("second", 2);
          yield runtime.result(3, {
            num_turns: 2,
            ...(failed
              ? { subtype: "error_during_execution", is_error: true }
              : { structured_output: output }),
          });
        },
      }
    );
  return { execute, options: () => options, receipts, grant };
}

test("a valid two-turn plan passes on the existing runner allowance with token receipts", async () => {
  const fixture = modelFixture({ proposals: [planner.PILOT] });
  const result = await fixture.execute();
  assert.equal(result.status, "validated");
  assert.deepEqual(result.proposals, [planner.PILOT]);
  assert.equal(result.usageComplete, true);
  assert.equal(result.reservedRetained, true);
  assert.equal(fixture.receipts.length, 3);
  assert.deepEqual(fixture.options().tools, []);
  assert.equal(fixture.options().maxTurns, undefined);
  assert.equal(fixture.options().extraArgs["max-turns"], undefined);
  assert.equal(fixture.options().env.GH_TOKEN, undefined);
});

test("empty, invalid and failed structured results have different outcomes", async () => {
  const empty = await modelFixture({ proposals: [] }).execute();
  const invalid = await modelFixture({ proposals: [], unexpected: true }).execute();
  const failed = await modelFixture({ proposals: [] }, { failed: true }).execute();
  assert.deepEqual(
    [empty.status, empty.reason, empty.proposals],
    ["empty", "PLAN_NO_PROPOSALS", []]
  );
  assert.deepEqual([invalid.status, invalid.reason], ["failed", "PLAN_OUTPUT_INVALID"]);
  assert.equal(Object.hasOwn(invalid, "proposals"), false);
  assert.equal(failed.reason, "MODEL_STAGE_FAILED");
  assert.equal(Object.hasOwn(failed, "proposals"), false);
});

test("an unrelated weekly grant and a paid entry hold before querying", async () => {
  const wrong = modelFixture({ proposals: [] });
  assert.equal(
    (
      await wrong.execute({
        grant: { ...wrong.grant, lifecycleId: "lc-" + f.hash("plan:" + oldWeek) },
      })
    ).reason,
    "HOLD_GRANT_IDENTITY"
  );
  assert.equal(wrong.options(), undefined);
  const paid = modelFixture({ proposals: [] }, { paid: true });
  assert.equal((await paid.execute()).reason, "PAID_PATH_FORBIDDEN");
  assert.equal(paid.options(), undefined);
});

const profile = {
  version: 1,
  kind: "plan",
  model: "claude-sonnet-5",
  runtime: runtime.runtime,
  totalRunnerMs: 180000,
  reviewReserveMs: 0,
  evidenceDigest: f.hash("local model-free plan profile fixture"),
  jobs: { plan: [{ key: "plan", timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: true }] },
};
const selectedProfile = { ok: true, digest: lifecycle.hash(profile) };

function rootFor(planWeek = week) {
  const sourceKey = "plan:" + planWeek;
  return resource.initializeRunnerBudget(
    {
      ...f.lifecycle(),
      id: "lc-" + lifecycle.hash(sourceKey),
      sourceKey,
      kind: "plan",
      issue: null,
      phase: "plan",
      policyId: "unselected",
      approved: lifecycle.zero(),
      reviewReserve: lifecycle.zero(),
    },
    profile
  );
}

function currentPlanRequest(store, root) {
  return {
    store,
    rootId: root.id,
    week,
    api: { request: async () => ({ protected: true, commit: { sha: root.head } }) },
  };
}

test("the current Bucharest week selects its exact root and shares the normal worker reservation", async () => {
  const { store } = await f.setup({ now: () => clock, selectRunnerProfile: () => selectedProfile });
  const root = rootFor();
  await f.admit(store, root, "weekly-plan-fixture");
  await store.mutateLifecycle(
    { expectedRef: (await store.read()).ref, id: root.id, mutationId: "resume-plan-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const request = currentPlanRequest(store, root);
  const next = await continueWeeklyPlan(request);
  assert.equal(next.ok, true, next.reason);
  const grantId = "fixture-planner-claim";
  const claimed = await claimStage({
    store,
    api: request.api,
    selection: next.selection,
    expectedRef: next.ref,
    grantId,
    identity: {
      workflowPath: STAGE_WORKFLOW,
      workflowSha: root.head,
      head: root.head,
      requestKey: grantId,
    },
    now: clock,
  });
  assert.equal(claimed.ok, true, claimed.reason);
  const current = await store.read();
  const { lifecycle: saved } = await store.load(root.id, current);
  assert.equal(saved.approved.runnerMs, profile.totalRunnerMs);
  assert.equal(saved.reserved.runnerMs, 61000);
  assert.equal((await continueWeeklyPlan(request)).reason, "WORKER_BUSY");
  assert.equal(
    (await continueWeeklyPlan({ ...request, rootId: rootFor(oldWeek).id })).reason,
    "HOLD_WEEKLY_PLAN_SCOPE"
  );
  assert.equal((await store.read()).ref, current.ref);
});

test("the migrated November grant with unknown usage cannot obtain a new envelope", async () => {
  const oldState = {
    ...policy.emptyState(policy.REPOSITORY),
    stop: f.stop,
    featurePlans: {
      [oldWeek]: {
        id: "78a26c73-25e7-406d-9e00-46533088d8b3",
        head: "b".repeat(40),
        runId: "46051615526",
        at: "2026-11-23T09:04:00.000Z",
        status: "blocked",
      },
    },
  };
  const { api, ref } = await f.seed(oldState);
  const store = new LifecycleStore(api, {
    writeEnabled: true,
    selectRunnerProfile: () => selectedProfile,
    now: () => clock,
  });
  await migrateV3({
    store,
    expectedRef: ref,
    inventory: f.inventory(ref),
    legacyUsage: {},
    dryRun: false,
  });
  const rootId = rootFor(oldWeek).id;
  const migrated = await store.read();
  const before = (await store.load(rootId, migrated)).lifecycle;
  assert.equal(before.legacy.usageComplete, false);
  assert.equal(
    (await continueWeeklyPlan({ store, rootId, week: oldWeek })).reason,
    "USAGE_UNAVAILABLE"
  );
  assert.equal(
    (await continueWeeklyPlan({ store, rootId: rootFor().id, week })).reason,
    "NO_WEEKLY_PLAN"
  );
  assert.equal((await store.read()).ref, migrated.ref);
});

test("a past funded week stays separate from the current week and respects durable stop", async () => {
  const { store } = await f.setup({ now: () => clock, selectRunnerProfile: () => selectedProfile });
  const previous = rootFor(oldWeek);
  const current = rootFor();
  await f.admit(store, previous, "previous-funded-week");
  await f.admit(store, current, "current-funded-week");
  assert.equal(
    (await continueWeeklyPlan({ store, rootId: previous.id, week: oldWeek })).reason,
    "WEEKLY_PLAN_WINDOW_CLOSED"
  );
  assert.equal(
    (await continueWeeklyPlan({ store, rootId: current.id, week })).reason,
    "FACTORY_STOPPED"
  );
});

test("a weekly selection cannot reserve runner time after Bucharest rolls into the next week", async () => {
  let currentTime = Date.parse("2026-12-06T21:59:59Z");
  const { store } = await f.setup({
    now: () => currentTime,
    selectRunnerProfile: () => selectedProfile,
  });
  const root = rootFor();
  await f.admit(store, root, "weekly-rollover-fixture");
  await store.mutateLifecycle(
    { expectedRef: (await store.read()).ref, id: root.id, mutationId: "resume-rollover-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const selection = await continueWeeklyPlan(currentPlanRequest(store, root));
  assert.equal(selection.ok, true, selection.reason);
  const staleTime = currentTime;
  currentTime += 1000;
  const grantId = "weekly-rollover-claim";
  const decision = await claimStage({
    store,
    api: currentPlanRequest(store, root).api,
    selection: selection.selection,
    expectedRef: selection.ref,
    grantId,
    identity: {
      workflowPath: STAGE_WORKFLOW,
      workflowSha: root.head,
      head: root.head,
      requestKey: grantId,
    },
    now: staleTime,
  });
  assert.equal(decision.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  const after = await store.read();
  assert.equal(after.ref, selection.ref);
  assert.equal(after.state.stageIntent, undefined);
});

test("a matched prior-week grant cannot start a subscription query after rollover", async () => {
  const fixture = modelFixture({ proposals: [] });
  const plan = { ...evidence, week: oldWeek };
  const result = await fixture.execute({
    evidence: plan,
    grant: {
      ...fixture.grant,
      lifecycleId: "lc-" + f.hash("plan:" + oldWeek),
      toolPolicyDigest: lifecycle.hash(planner.runtimeRoleFor(plan).toolPolicy),
    },
  });
  assert.equal(result.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  assert.equal(fixture.options(), undefined);
});

test("week rollover during Git commit preparation prevents the ledger ref write", async () => {
  let currentTime = Date.parse("2026-12-06T21:59:59.500Z");
  const { store, api } = await f.setup({
    now: () => currentTime,
    selectRunnerProfile: () => selectedProfile,
  });
  const root = rootFor();
  await f.admit(store, root, "weekly-commit-clock-fixture");
  await store.mutateLifecycle(
    {
      expectedRef: (await store.read()).ref,
      id: root.id,
      mutationId: "resume-commit-clock-fixture",
    },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const selection = await continueWeeklyPlan(currentPlanRequest(store, root));
  assert.equal(selection.ok, true, selection.reason);
  const request = api.request.bind(api);
  const { ROOT } = require("../factory/github.cjs");
  api.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (method === "POST" && path === ROOT + "/git/commits") currentTime += 1000;
    return result;
  };
  const grantId = "weekly-commit-clock-claim";
  const decision = await claimStage({
    store,
    api: currentPlanRequest(store, root).api,
    selection: selection.selection,
    expectedRef: selection.ref,
    grantId,
    identity: {
      workflowPath: STAGE_WORKFLOW,
      workflowSha: root.head,
      head: root.head,
      requestKey: grantId,
    },
    now: currentTime,
  });
  assert.equal(decision.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  assert.equal((await store.read()).ref, selection.ref);
});

test("a valid plan still cannot reach the query if its week closes during runtime setup", async () => {
  let samples = 0;
  const boundary = Date.parse("2026-11-29T22:00:00Z");
  const fixture = modelFixture(
    { proposals: [] },
    { now: () => (++samples <= 2 ? boundary - 1 : boundary) }
  );
  const plan = { ...evidence, week: oldWeek };
  const result = await fixture.execute({
    evidence: plan,
    grant: { ...fixture.grant, lifecycleId: "lc-" + f.hash("plan:" + oldWeek) },
  });
  assert.equal(result.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  assert.equal(fixture.options(), undefined);
});

test("the legacy feature workflow cannot reserve a runner-time plan grant", async () => {
  const { store } = await f.setup({ now: () => clock, selectRunnerProfile: () => selectedProfile });
  const root = rootFor();
  await f.admit(store, root, "weekly-legacy-path-fixture");
  await store.mutateLifecycle(
    {
      expectedRef: (await store.read()).ref,
      id: root.id,
      mutationId: "resume-legacy-path-fixture",
    },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const request = currentPlanRequest(store, root);
  const next = await continueWeeklyPlan(request);
  assert.equal(next.ok, true, next.reason);
  const grantId = "weekly-legacy-workflow-path";
  const result = await claimStage({
    store,
    api: request.api,
    selection: next.selection,
    expectedRef: next.ref,
    now: clock,
    grantId,
    identity: {
      workflowPath: feature.WORKFLOW,
      workflowSha: root.head,
      head: root.head,
      requestKey: grantId,
    },
  });
  assert.equal(result.reason, "HOLD_STAGE_WORKFLOW_PROVENANCE");
  assert.equal((await store.read()).ref, next.ref);
});
