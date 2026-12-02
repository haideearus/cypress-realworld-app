const test = require("node:test");
const assert = require("node:assert/strict");
const f = require("./helpers/lifecycle-fixture.cjs");
const policy = require("../factory/policy.cjs");
const { vars, context } = require("./helpers/factory-fixtures.cjs");
const { ROOT } = require("../factory/github.cjs");
function modules() {
  return {
    ...require("../factory/lifecycle-store.cjs"),
    ...require("../factory/lifecycle-migrate.cjs"),
  };
}
async function legacyFixture() {
  let state = policy.reserve(
    policy.emptyState(policy.REPOSITORY),
    context,
    policy.readConfig(vars)
  ).state;
  state.stop = f.stop;
  return f.seed(state);
}
function terminal(ref, overrides = {}) {
  return f.inventory(ref, {
    workers: [
      {
        runId: context.runId,
        runAttempt: 1,
        status: "completed",
        evidenceDigest: f.hash("terminal worker"),
      },
    ],
    ...overrides,
  });
}
test("unsettled_worker_or_deploy_blocks_migration and no durable stop means no writes", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const fixture = await legacyFixture();
  const { api, ref } = fixture;
  const store = new LifecycleStore(api, { writeEnabled: true });
  for (const [inventory, reason] of [
    [f.inventory(ref), "LEGACY_WORKER_UNSETTLED"],
    [
      terminal(ref, {
        workers: [
          { runId: "100", runAttempt: 1, status: "in_progress", evidenceDigest: f.hash("running") },
        ],
      }),
      "LEGACY_WORKER_UNSETTLED",
    ],
    [
      terminal(ref, {
        deployments: [
          {
            runId: "200",
            runAttempt: 1,
            status: "waiting",
            sideEffect: "not-started",
            evidenceDigest: f.hash("waiting"),
          },
        ],
      }),
      "LEGACY_DEPLOY_UNSETTLED",
    ],
    [
      terminal(ref, {
        deployments: [
          {
            runId: "200",
            runAttempt: 1,
            status: "completed",
            sideEffect: "unknown",
            evidenceDigest: f.hash("unknown"),
          },
        ],
      }),
      "LEGACY_DEPLOY_UNSETTLED",
    ],
    [terminal(ref, { deploymentsComplete: false }), "LEGACY_INVENTORY_INCOMPLETE"],
  ]) {
    const report = await migrateV3({
      store,
      expectedRef: ref,
      inventory,
      legacyUsage: {},
      dryRun: false,
    });
    assert.equal(report.reason, reason);
    assert.equal(api.refs.get("factory/state"), ref);
  }
  const plain = await f.seed(policy.emptyState(policy.REPOSITORY));
  const blocked = await migrateV3({
    store: new LifecycleStore(plain.api, { writeEnabled: true }),
    expectedRef: plain.ref,
    inventory: f.inventory(plain.ref),
    legacyUsage: {},
    dryRun: false,
  });
  assert.equal(blocked.reason, "ADMISSIONS_NOT_STOPPED");
});
test("migration dry-run has no writes; known and unknown historical allocations never become fresh allowance", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const { api, ref, state } = await legacyFixture();
  const store = new LifecycleStore(api, { writeEnabled: true });
  const usage = {
    "issue:10": {
      consumed: f.resources(7),
      unknownAllocation: f.resources(3),
      complete: false,
      evidenceDigest: f.hash("partial trusted usage"),
    },
  };
  const options = { store, expectedRef: ref, inventory: terminal(ref), legacyUsage: usage };
  const count = api.calls.filter((x) => x.method !== "GET").length;
  const preview = await migrateV3({ ...options, dryRun: true });
  assert.equal(preview.ok, true);
  assert.equal(api.calls.filter((x) => x.method !== "GET").length, count);
  const applied = await migrateV3({ ...options, dryRun: false });
  assert.equal(applied.reportDigest, preview.reportDigest);
  const root = await store.load((await store.read()).state.sources["issue:10"]);
  assert.deepEqual(root.lifecycle.consumed, f.resources(7));
  assert.deepEqual(root.lifecycle.reserved, f.resources(3));
  assert.deepEqual(root.lifecycle.approved, f.resources(10));
  assert.equal(root.lifecycle.status, "held-evidence");
  assert.equal(root.lifecycle.reason, "LEGACY_USAGE_UNKNOWN");
  assert.equal(Object.keys((await store.read()).state.activeTickets).length, 0);
  assert.deepEqual(
    JSON.parse(
      Buffer.from(
        (await api.request("GET", ROOT + `/contents/state.json?ref=${ref}`)).content,
        "base64"
      )
    ),
    state
  );
  const again = await migrateV3({ ...options, dryRun: false });
  assert.equal(again.alreadyMigrated, true);
  assert.equal(again.ref, applied.ref);
});
test("missing legacy usage is explicit unknown, malformed or extraneous receipts are rejected", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const { api, ref } = await legacyFixture();
  const store = new LifecycleStore(api, { writeEnabled: true });
  const options = { store, expectedRef: ref, inventory: terminal(ref), dryRun: false };
  await assert.rejects(
    migrateV3({
      ...options,
      legacyUsage: {
        "issue:999": {
          consumed: f.resources(1),
          unknownAllocation: f.resources(0),
          complete: true,
          evidenceDigest: f.hash("bad"),
        },
      },
    }),
    /usage/
  );
  const result = await migrateV3({ ...options, legacyUsage: {} });
  assert.equal(result.ok, true);
  const lifecycle = (await store.load((await store.read()).state.sources["issue:10"])).lifecycle;
  assert.equal(lifecycle.legacy.usageComplete, false);
  assert.equal(lifecycle.reason, "LEGACY_USAGE_UNKNOWN");
  assert.deepEqual(lifecycle.approved, f.resources(0));
});
test("expected ref, inventory identity and stopped new writer are mandatory", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const { api, ref } = await f.seed();
  const store = new LifecycleStore(api, { writeEnabled: true });
  await assert.rejects(
    migrateV3({
      store,
      expectedRef: "b".repeat(40),
      inventory: f.inventory(ref),
      legacyUsage: {},
      dryRun: false,
    }),
    /REF_CONFLICT/
  );
  const report = await migrateV3({
    store,
    expectedRef: ref,
    inventory: f.inventory("b".repeat(40)),
    legacyUsage: {},
    dryRun: false,
  });
  assert.equal(report.reason, "LEGACY_INVENTORY_INCOMPLETE");
  await assert.rejects(
    migrateV3({
      store: new LifecycleStore(api),
      expectedRef: ref,
      inventory: f.inventory(ref),
      legacyUsage: {},
      dryRun: false,
    }),
    /DISABLED/
  );
});
test("interrupted migration before ref update is retryable without dropping unrelated parent files", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const { api, ref } = await f.seed();
  const store = new LifecycleStore(api, { writeEnabled: true });
  const tree = api.objects.get(api.objects.get(ref).tree);
  const sha = api.object({ content: Buffer.from("preserved").toString("base64") });
  tree.tree.push({ path: "evidence/proof.json", mode: "100644", type: "blob", sha });
  const original = api.request.bind(api);
  let fail = true;
  api.request = async (...args) => {
    if (args[0] === "PATCH" && fail) {
      fail = false;
      throw Error("runner interrupted");
    }
    return original(...args);
  };
  const options = {
    store,
    expectedRef: ref,
    inventory: f.inventory(ref),
    legacyUsage: {},
    dryRun: false,
  };
  await assert.rejects(migrateV3(options), /interrupted/);
  assert.equal(api.refs.get("factory/state"), ref);
  const done = await migrateV3(options);
  const final = api.objects.get(api.objects.get(done.ref).tree);
  assert.equal(final.tree.find((x) => x.path === "evidence/proof.json").sha, sha);
});

test("review: migrated discovery sweep reuses canonical action root and cannot obtain fresh allowance", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const discovery = require("../factory/discovery-policy.cjs");
  const head = "a".repeat(40),
    day = "2026-11-17",
    charter = "functional-feed";
  const request = {
    ...context,
    ticket: 100,
    runId: "100",
    phase: "discover",
    slot: "discovery",
    origin: "discovery-sweep",
    workflowRef: discovery.WORKFLOW_REF,
    workflowSha: head,
    discovery: {
      version: 1,
      head,
      charter,
      day,
      ciRunId: "99",
      key: discovery.sweepKey(head, charter, day),
      runId: "100",
      runAttempt: 1,
      workflowSha: head,
      workflowRef: discovery.WORKFLOW_REF,
    },
  };
  const reservation = policy.reserve(
    policy.emptyState(policy.REPOSITORY),
    request,
    policy.readConfig({ ...vars, FACTORY_DISCOVERY_ENABLED: "true" }),
    new Date(day + "T14:00:00Z")
  );
  const original = policy.finish(
    reservation.state,
    reservation.grant.id,
    { status: "blocked" },
    new Date(day + "T14:01:00Z")
  );
  original.stop = f.stop;
  const { api, ref } = await f.seed(original),
    store = new LifecycleStore(api, { writeEnabled: true });
  const sourceKey = `discover:${head}:${charter}:${day}`;
  await migrateV3({
    store,
    expectedRef: ref,
    inventory: f.inventory(ref),
    legacyUsage: {
      [sourceKey]: {
        consumed: f.resources(7),
        unknownAllocation: f.resources(3),
        complete: false,
        evidenceDigest: f.hash("sweep usage"),
      },
    },
    dryRun: false,
  });
  const migrated = await store.read();
  assert.ok(migrated.state.sources[sourceKey]);
  assert.equal(migrated.state.sources["issue:100"], undefined);
  const record = {
    ...f.lifecycle("issue:100"),
    sourceKey,
    kind: "discovery",
    issue: null,
    id: require("../factory/lifecycle-contract.cjs").resolveRoot({
      sourceKey,
      criteriaHash: f.hash("accepted criteria"),
    }).id,
    phase: "discover",
  };
  const readmitted = await f.admit(store, record, "repeat-historical-sweep");
  assert.equal(readmitted.lifecycle.id, migrated.state.sources[sourceKey]);
  assert.deepEqual(readmitted.lifecycle.consumed, f.resources(7));
  assert.deepEqual(readmitted.lifecycle.reserved, f.resources(3));
  assert.deepEqual(readmitted.lifecycle.approved, f.resources(10));
  assert.equal(Object.keys((await store.read()).state.lifecycleIndex).length, 1);
});
test("review: unknown imported allocation cannot decrease without an evidence-bearing reconciliation", async () => {
  const { LifecycleStore, migrateV3 } = modules();
  const { api, ref } = await legacyFixture();
  const store = new LifecycleStore(api, { writeEnabled: true });
  await migrateV3({
    store,
    expectedRef: ref,
    inventory: terminal(ref),
    legacyUsage: {
      "issue:10": {
        consumed: f.resources(7),
        unknownAllocation: f.resources(3),
        complete: false,
        evidenceDigest: f.hash("unknown usage"),
      },
    },
    dryRun: false,
  });
  const before = await store.read(),
    id = before.state.sources["issue:10"];
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: before.ref, id, mutationId: "erase-unknown" },
      ({ lifecycle }) => {
        lifecycle.reserved = f.resources(0);
        return { lifecycle };
      }
    ),
    /reconciliation/
  );
  assert.equal((await store.read()).ref, before.ref);
  assert.deepEqual((await store.load(id)).lifecycle.reserved, f.resources(3));
});

test("migration indexes a previously admitted dependency scope without granting another allowance", async () => {
  const d = require("../factory/dependency-contract.cjs");
  const c = require("../factory/lifecycle-contract.cjs");
  const key = "e".repeat(64);
  const sourceContext = {
    ...context,
    workflowRef: d.WORKFLOW,
    workflowSha: "a".repeat(40),
    event: "schedule",
  };
  const config = policy.readConfig({
    ...vars,
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED: "true",
    FACTORY_GITHUB_APP_CLIENT_ID: "Iv123456789",
    FACTORY_GITHUB_APP_SLUG: "fixture-publisher",
  });
  const repo = { full_name: policy.REPOSITORY };
  const pr = {
    number: 88,
    state: "open",
    draft: false,
    user: { login: "fixture-publisher[bot]", id: 802, type: "Bot" },
    head: { ref: d.alertBranch(key), sha: "b".repeat(40), repo },
    base: { ref: "main", sha: sourceContext.workflowSha, repo },
  };
  const claim = require("../factory/dependency-policy.cjs").claimDependency(
    policy.emptyState(policy.REPOSITORY),
    pr,
    sourceContext,
    config,
    new Date("2026-11-29T08:00Z"),
    { phase: "ready", pr: pr.number, base: pr.base.sha, head: pr.head.sha }
  );
  const { api, ref } = await f.seed({ ...claim, stop: f.stop });
  const { LifecycleStore, migrateV3 } = modules();
  const store = new LifecycleStore(api, { writeEnabled: true });
  assert.equal(
    (
      await migrateV3({
        store,
        expectedRef: ref,
        inventory: terminal(ref),
        legacyUsage: {},
        dryRun: false,
      })
    ).ok,
    true
  );
  const snapshot = await store.read();
  const id = snapshot.state.sources["issue:88"];
  assert.ok(id);
  assert.equal(snapshot.state.sources["dependency-alert:" + key], id);
  const { lifecycle } = await store.load(id, snapshot);
  assert.equal(lifecycle.reason, "LEGACY_USAGE_UNKNOWN");
  assert.equal(lifecycle.legacy.usageComplete, false);
  assert.deepEqual(lifecycle.approved, c.zero());
  assert.equal(snapshot.state.nativeCI, undefined);
});
