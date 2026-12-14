const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { functionalSource } = require("../factory/functional-stage.cjs");

const head = "a".repeat(40);
const at = (time) => Date.parse(time);

test("functional qualification is one exact revision and cadence, with foreground pickup held", () => {
  const { readQualification, qualificationSource, qualificationMatches } = require("../factory/functional-stage.cjs");
  const now = at("2026-12-10T02:15:00.000Z");
  const env = {
    FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION: JSON.stringify({
      version: 1, head, cadence: "2026-12-10T0212Z", expiresAt: "2026-12-10T03:30:00.000Z",
    }),
    FACTORY_FUNCTIONAL_DISCOVERY_ENABLED: "true",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_EXTERNAL_PICKUP_ENABLED: "false",
  };
  const plan = readQualification(env);
  assert.ok(plan);
  assert.match(qualificationSource(plan).sourceKey, /:functional-browser-qualification:2026-12-10T0212Z$/);
  assert.equal(qualificationMatches(plan, head, now), true);
  assert.equal(qualificationMatches(plan, "b".repeat(40), now), false);
  assert.equal(qualificationMatches(plan, head, at("2026-12-10T03:30:00.000Z")), false);
  assert.equal(qualificationMatches(plan, head, at("2026-12-10T02:11:59.999Z")), false);
  assert.equal(readQualification({ ...env, FACTORY_ORDINARY_PICKUP_ENABLED: "true" }), null);
  assert.equal(readQualification({ ...env, FACTORY_ORDINARY_PILOT_ISSUE: "42" }), null);
});

test("the installed discovery qualification binds every model-free job and its exact workflow", () => {
  const { execFileSync } = require("node:child_process");
  const path = require("node:path");
  const root = path.resolve(__dirname, "../..");
  const profile = require("../factory/resource-policy.cjs").selectProfile("discovery", "functional-qualification");
  assert.equal(profile.ok, true);
  assert.deepEqual(Object.keys(profile.profile.jobs).sort(), ["completion", "discover"]);
  const jobs = [...profile.profile.jobs.discover, ...profile.profile.jobs.completion];
  assert.deepEqual(jobs.map((job) => [job.key, job.timeoutMinutes, job.recordsTokens]), [
    ["stage", 15, false], ["observe", 8, false], ["complete", 2, false],
  ]);
  assert.equal(profile.profile.totalRunnerMs, jobs.reduce((sum, job) => sum + job.timeoutMinutes * 60000 + job.cleanupMs, 0));
  const workers = require("../factory/stage-worker-authority.json").records;
  const completion = require("../factory/metered-completion-authority.json").records;
  const blob = (name) => execFileSync("git", ["hash-object", ".github/workflows/" + name], { cwd: root, encoding: "utf8" }).trim();
  assert.equal(workers.find((entry) => entry.policyId === profile.digest && entry.phase === "discover").worker.workflowBlob, blob("factory-lifecycle-stage.yml"));
  assert.equal(completion.find((entry) => entry.policyId === profile.digest).workflowBlob, blob("factory-metered-completion.yml"));
  const supervision = require("../factory/resource-policy.cjs").selectProfile("supervision");
  assert.equal(require("../factory/supervision-authority.json").records.find((entry) =>
    entry.policyId === supervision.digest).workflowBlob, blob("factory-funded-supervision.yml"));
  assert.equal(profile.profile.evidenceDigest, c.hash(require("../../docs/factory/evidence/functional-qualification.json")));
});

test("the completion receiver registers the new workflow and keeps old authority tied to an exact dispatch", () => {
  const { selectedAuthority } = require("../factory/metered-completion.cjs");
  const { digest: policyId } = require("../factory/resource-policy.cjs").selectProfile("ticket");
  const { records } = require("../factory/metered-completion-authority.json");
  const historical = records.find(record => record.policyId === policyId && record.historical);
  assert.ok(historical);
  assert.notEqual(selectedAuthority({ policyId }).workflowBlob, historical.workflowBlob);
  const { historical: _, ...original } = historical;
  assert.deepEqual(selectedAuthority({ policyId }, original), original);
  assert.equal(selectedAuthority({ policyId }, { ...original, actorId: "5" }), null);
});

test("the hosted scheduler will not sponsor a completed qualification and archived results cannot fund repairs", async () => {
  const { eligibleQualification } = require("../factory/hosted-reserved-supervision.cjs");
  const { qualificationSource } = require("../factory/functional-stage.cjs");
  const { readFunctionalResult } = require("../factory/functional-finding.cjs");
  const plan = { version: 1, head, cadence: "2026-12-10T0212Z", expiresAt: "2026-12-10T03:30:00.000Z" };
  const source = qualificationSource(plan);
  const profile = require("../factory/resource-policy.cjs").selectProfile("discovery", "functional-qualification");
  const lifecycle = {
    ...source, head, kind: "discovery", phase: "discover", status: "completed", reason: "FUNCTIONAL_FAILURE_CONFIRMED",
    runnerBudget: { profile: profile.profile },
  };
  const view = { state: { ...c.emptyV3(), sources: { [source.sourceKey]: "qualification" },
    lifecycleIndex: { qualification: {} } } };
  const store = { load: async () => ({ lifecycle }) };
  assert.equal(await eligibleQualification({
    reader: { request: () => assert.fail("Completed qualification should require no further provider calls") },
    store, view, qualification: plan, head, now: () => at("2026-12-10T02:25:00.000Z"),
  }), false);
  assert.equal(await readFunctionalResult(store, "qualification", view), null);
});

test("a companion that appears after funded pickup approval stays outside the qualification", async () => {
  const { pickupCompletionAllowed } = require("../factory/stage-pickup.cjs");
  const { qualificationSource } = require("../factory/functional-stage.cjs");
  const qualification = { version: 1, head, cadence: "2026-12-10T0212Z", expiresAt: "2026-12-10T03:30:00.000Z" };
  const sourceKey = qualificationSource(qualification).sourceKey;
  const state = { ...c.emptyV3(), sources: { [sourceKey]: "qualification" },
    meteredCompletion: { lifecycleId: "unrelated-ticket" } };
  assert.equal(pickupCompletionAllowed({ state }, { qualification }), false);
  assert.equal(pickupCompletionAllowed({ state }, {}), true);
  state.meteredCompletion.lifecycleId = "qualification";
  assert.equal(pickupCompletionAllowed({ state }, { qualification }), true);
  const { superviseCompletion } = require("../factory/metered-completion.cjs");
  const later = { ...state, meteredCompletion: { lifecycleId: "unrelated-ticket" } };
  assert.deepEqual(await superviseCompletion({
    store: { read: async () => ({ state: later }), load: () => assert.fail("Unrelated companion was loaded") },
    lifecycleIds: new Set(["qualification"]),
  }), { ok: false, reason: "NO_METERED_COMPLETION" });
});

test("fresh qualification requires the full native browser, observer and completion reserve before either expiry", () => {
  const { qualificationRunway } = require("../factory/functional-stage.cjs");
  const profile = require("../factory/resource-policy.cjs").selectProfile("discovery", "functional-qualification").profile;
  const now = at("2026-12-10T02:25:00.000Z");
  const end = now + profile.totalRunnerMs;
  const scope = { expiresAt: new Date(end).toISOString() };
  assert.equal(qualificationRunway(scope, profile, now, end), true);
  assert.equal(qualificationRunway(scope, profile, now + 1, end + 1), false);
  assert.equal(qualificationRunway(scope, profile, now, end - 1), false);
});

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
