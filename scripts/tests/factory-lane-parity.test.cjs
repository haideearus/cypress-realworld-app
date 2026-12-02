const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { functionalSource } = require("../factory/functional-stage.cjs");

const head = "a".repeat(40);
const at = (time) => Date.parse(time);

test("standard browser discovery keeps its existing UTC cadence across Bucharest clock changes", () => {
  assert.match(
    functionalSource(head, at("2026-03-29T02:11:59.999Z")).sourceKey,
    /:2026-03-28T1412Z$/
  );
  const first = functionalSource(head, at("2026-03-29T02:12:00.000Z"));
  assert.match(first.sourceKey, /:2026-03-29T0212Z$/);
  assert.deepEqual(functionalSource(head, at("2026-03-29T14:11:59.999Z")), first);
  assert.match(
    functionalSource(head, at("2026-03-29T14:12:00.000Z")).sourceKey,
    /:2026-03-29T1412Z$/
  );
  assert.notEqual(
    functionalSource("b".repeat(40), at("2026-03-29T03:00:00.000Z")).sourceKey,
    first.sourceKey
  );
});

test("a Claude quota wait never exempts an unsigned discovery charter or an installed model job", () => {
  const state = { providerBlocks: { unknown: { resetAt: null } } };
  const now = at("2026-11-29T08:00:00.000Z");
  const source = functionalSource(head, now);
  const lifecycle = {
    kind: "discovery",
    phase: "discover",
    head,
    ...source,
    runnerBudget: {
      profile: {
        kind: "discovery",
        jobs: {
          discover: [
            { key: "stage", recordsTokens: false },
            { key: "observe", recordsTokens: false },
          ],
        },
      },
    },
  };
  assert.equal(c.providerPauseReason(state, "discover", now, lifecycle), null);
  assert.equal(
    c.providerPauseReason(state, "discover", now, {
      ...lifecycle,
      sourceKey: lifecycle.sourceKey.replace("functional-browser", "functional-feed"),
    }),
    "QUOTA_RESET_UNKNOWN"
  );
  lifecycle.runnerBudget.profile.jobs.discover[0].recordsTokens = true;
  assert.equal(c.providerPauseReason(state, "discover", now, lifecycle), "QUOTA_RESET_UNKNOWN");
  assert.equal(c.providerPauseReason(state, "plan", now, lifecycle), "QUOTA_RESET_UNKNOWN");
});

test("legacy issue selection skips reserved functional markers and still finds eligible owner work", async () => {
  const { AutomaticCoordinator } = require("../factory/automation.cjs");
  const policy = require("../factory/policy.cjs");
  const issue = {
    number: 1,
    state: "open",
    title: "Owner report",
    labels: [{ name: "factory-ready" }],
    user: { login: policy.OWNER },
    created_at: "2026-11-29T02:00:00Z",
  };
  const organizer = new AutomaticCoordinator(
    {
      request: async () => [
        { ...issue, body: "<!-- factory-functional:" + "a".repeat(64) + " -->" },
        { ...issue, number: 2, body: "Restore the application settings form." },
      ],
    },
    {},
    {}
  );
  assert.equal((await organizer.candidate(policy.emptyState(policy.REPOSITORY)))?.number, 2);
});

test("runner-time mode stops legacy dependency entry points before API or worker setup", async (t) => {
  const { main: runDependency } = require("../factory/dependency-run.cjs");
  const { main: repairAlert } = require("../factory/dependency-alert-repair.cjs");
  const { main: previewAlert } = require("../factory/dependency-alerts.cjs");
  const { main: worker } = require("../factory/worker.cjs");
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network request");
  });
  for (const mode of [
    { FACTORY_LIFECYCLE_MODE: "runner-time" },
    { FACTORY_VARIABLES: JSON.stringify({ FACTORY_LIFECYCLE_MODE: "runner-time" }) },
  ]) {
    const env = { GH_TOKEN: "fixture", ...mode };
    for (const operation of [
      "dep_select",
      "dep_track",
      "dep_recover_tracked",
      "dep_reserve",
      "dep_merge",
    ]) {
      await assert.rejects(() => runDependency({ ...env, FACTORY_OPERATION: operation }), {
        code: "HOLD_DEPENDENCY_STAGE_AUTHORITY",
      });
    }
    await assert.rejects(() => repairAlert({ ...env, GITHUB_EVENT_NAME: "workflow_run" }), {
      code: "HOLD_DEPENDENCY_STAGE_AUTHORITY",
    });
    await assert.rejects(() => previewAlert(env), { code: "HOLD_DEPENDENCY_STAGE_AUTHORITY" });
    for (const slot of ["dependency", "dependency_compat"]) {
      await assert.rejects(
        () =>
          worker({
            ...env,
            FACTORY_OPERATION: "prepare",
            FACTORY_INPUTS: JSON.stringify({ slot }),
          }),
        { code: "HOLD_DEPENDENCY_STAGE_AUTHORITY" }
      );
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("dependency selection checks the durable ledger before processing an event wake", async (t) => {
  const { main } = require("../factory/dependency-run.cjs");
  const { ROOT } = require("../factory/github.cjs");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname + new URL(url).search;
    calls.push(path);
    if (path === ROOT + "/git/ref/heads/factory/state")
      return Response.json({ object: { sha: head } });
    if (path === ROOT + "/contents/state.json?ref=" + head)
      return Response.json({
        type: "file",
        encoding: "base64",
        content: Buffer.from(JSON.stringify(c.emptyV3())).toString("base64"),
      });
    throw new Error("Unexpected request " + path);
  });
  await assert.rejects(
    () =>
      main({
        GH_TOKEN: "fixture",
        FACTORY_OPERATION: "dep_select",
        FACTORY_INPUTS: JSON.stringify({ preview: false, wake_id: "1".repeat(64) }),
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_ACTOR: "github-actions[bot]",
        FACTORY_VARIABLES: JSON.stringify(require("./helpers/factory-fixtures.cjs").vars),
      }),
    { code: "HOLD_DEPENDENCY_STAGE_AUTHORITY" }
  );
  assert.deepEqual(calls, [
    ROOT + "/git/ref/heads/factory/state",
    ROOT + "/contents/state.json?ref=" + head,
  ]);
});

test("legacy dependency workflows skip runner allocation in runner-time mode", () => {
  const { readFileSync } = require("node:fs");
  const { resolve } = require("node:path");
  const { load } = require("js-yaml");
  const read = (name) =>
    load(readFileSync(resolve(__dirname, "../../.github/workflows", name), "utf8"));
  const dependencies = read("factory-dependencies.yml");
  const alerts = read("factory-dependency-alerts.yml");
  for (const job of [
    ...Object.entries(dependencies.jobs)
      .filter(([name]) => name !== "finalize")
      .map(([, job]) => job),
    alerts.jobs.preview,
    alerts.jobs.repair,
  ])
    assert.match(job.if, /vars\.FACTORY_LIFECYCLE_MODE != 'runner-time'/);
  assert.doesNotMatch(dependencies.jobs.finalize.if, /FACTORY_LIFECYCLE_MODE/);
});
