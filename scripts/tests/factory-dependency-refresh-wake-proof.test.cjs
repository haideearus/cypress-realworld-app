const { test } = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/wake-contract.cjs");
const d = require("../factory/dependency-contract.cjs");
const lifecycle = require("../factory/dependency-policy.cjs");
const policy = require("../factory/policy.cjs");
const trusted = require("../factory/trusted-wake.cjs");
const compatibility = require("../factory/dependency-compatibility.cjs");
const { ROOT } = require("../factory/github.cjs");
const { fixture, sha: main } = require("./helpers/event-fixtures.cjs");
const { context: ownerContext, vars } = require("./helpers/factory-fixtures.cjs");

const number = 232;
const oldBase = "208b46d876af98ca5a8ea2ebba5deaadfbb5508a";
const original = "8077bf2c47bbcbf83d5db8108edaaabbcd87b62b";
const repaired = "a157cd416e489c7114534fed82ef2001dc85633b";
const refreshed = "d".repeat(40);
const branch = "dependabot/npm_and_yarn/faker-js/faker-10.5.0";
const ciRunId = 46259264886;
const ciPath = ".github/workflows/factory-ci.yml";
const depPath = ".github/workflows/factory-dependencies.yml";
const settings = {
  ...vars,
  FACTORY_AUTOMATION_ENABLED: "true",
  FACTORY_EVENT_PICKUP_ENABLED: "true",
  FACTORY_GITHUB_APP_CLIENT_ID: "Iv123456789",
  FACTORY_GITHUB_APP_SLUG: "factory-example",
};
const config = policy.readConfig(settings);

function scenario() {
  const s = fixture();
  const repo = { full_name: c.REPOSITORY };
  const owner = { login: c.OWNER, id: c.OWNER_ID, type: "User" };
  const bot = { login: c.BOT, id: c.BOT_ID, type: "Bot" };
  s.pr = {
    number,
    state: "open",
    draft: false,
    user: { login: "dependabot[bot]", id: 49699333, type: "Bot" },
    head: { sha: original, ref: branch, repo },
    base: { sha: oldBase, ref: "main", repo },
  };
  s.parent = {
    ...ownerContext,
    event: "schedule",
    runId: "46186595865",
    workflowSha: oldBase,
    workflowRef: d.WORKFLOW,
  };
  const claimed = lifecycle.claimDependency(
    policy.emptyState(c.REPOSITORY),
    s.pr,
    s.parent,
    config
  );
  const setup = lifecycle.reserveDependencyCompatibility(claimed, number, s.parent, config, {
    package: { name: "@faker-js/faker", version: "10.5.0" },
    reason: "native_ci_failure",
  });
  const receipt = {
    grantId: setup.grant.id,
    originalHead: original,
    head: repaired,
    base: oldBase,
  };
  const intent = lifecycle.beginDependencyCompatibilityPublish(
    setup.state,
    number,
    s.parent,
    config,
    receipt
  );
  const state = lifecycle.recordDependencyCompatibility(intent, number, s.parent, config, receipt);
  state.tickets[number].ci = {
    requestId: "91dd3953-da47-4e93-85ee-498b29740c3e",
    head: repaired,
    runId: 46187024805,
    passed: false,
  };
  s.ledger.state = lifecycle.finishPreparation(state, number, s.parent);
  s.pr.head.sha = repaired;
  s.latestMain = main;
  s.compare = { behind_by: 4, merge_base_commit: { sha: oldBase } };
  s.ci = {
    ...s.run,
    id: ciRunId,
    workflow_id: 70,
    path: ciPath,
    actor: owner,
    triggering_actor: owner,
    status: "completed",
    conclusion: "success",
    event: "push",
  };
  s.jobs = [
    { name: "verify", run_id: ciRunId, head_sha: main, status: "completed", conclusion: "success" },
  ];
  s.signal = {
    kind: "dependency-compatibility-refresh",
    lane: "dependency",
    number,
    head: repaired,
    revision: main,
    criteriaHash: d.criteria(number),
    actor: { login: owner.login, id: owner.id },
    sourceRun: String(ciRunId),
    sourceAttempt: 1,
  };
  s.context.event = s.run.event = "workflow_run";
  s.caller = {
    ...s.context,
    actor: bot.login,
    triggeringActor: bot.login,
    event: "workflow_dispatch",
    runId: "900",
    workflowRef: d.WORKFLOW,
  };
  const request = s.api.request;
  s.api.request = async (method, path, body) => {
    if (method === "GET") {
      if (path.endsWith("/actions/workflows/factory-ci.yml")) return { id: 70, path: ciPath };
      if (path.endsWith(`/actions/runs/${ciRunId}/attempts/1`)) return structuredClone(s.ci);
      if (path.endsWith("/actions/workflows/factory-dependencies.yml"))
        return { id: 90, path: depPath };
      if (path.endsWith("/actions/runs/900/attempts/1")) return structuredClone(s.receiver);
      if (path.endsWith(`/pulls/${number}`)) return structuredClone(s.pr);
      if (path.includes(`/compare/${main}...${repaired}`)) return structuredClone(s.compare);
      if (path.endsWith("/git/ref/heads/main")) return { object: { sha: s.latestMain } };
      if (path.endsWith("/git/ref/heads/factory/state")) return { object: { sha: oldBase } };
      if (path.includes("/contents/state.json?ref="))
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(JSON.stringify(s.ledger.state)).toString("base64"),
        };
    }
    return request(method, path, body);
  };
  s.api.pages = async (path, key) => {
    assert.equal(path, `${ROOT}/actions/runs/${ciRunId}/attempts/1/jobs`);
    assert.equal(key, "jobs");
    return structuredClone(s.jobs);
  };
  s.addReceipt = () => {
    const receipt = c.createWake({
      signal: s.signal,
      producer: {
        runId: s.context.runId,
        runAttempt: 1,
        workflowSha: main,
        actor: { login: owner.login, id: owner.id },
        event: "workflow_run",
      },
    });
    receipt.status = "sent";
    s.store.state.receipts[receipt.id] = receipt;
    s.receiver = {
      ...s.run,
      id: 900,
      workflow_id: 90,
      path: depPath,
      event: "workflow_dispatch",
      actor: bot,
      triggering_actor: bot,
      display_title: `Dependency maintenance / wake ${receipt.id}`,
    };
    s.bind = () =>
      trusted.verifyWake({
        api: s.api,
        context: s.caller,
        receiptId: receipt.id,
        lane: "dependency",
        bind: true,
        store: s.store,
        vars: settings,
      });
  };
  return s;
}

test("#232's existing native repair is eligible against the verified main CI base", async () => {
  const s = scenario();
  const {
    findCompatibilityRefresh,
    verifyCompatibilityRefresh,
  } = require("../factory/dependency-refresh-wake.cjs");
  assert.deepEqual(await findCompatibilityRefresh(s.api, s.ledger.state, s.ci, settings), s.signal);
  await verifyCompatibilityRefresh(s.api, s.signal, settings);
  s.jobs[0].head_sha = oldBase;
  await assert.rejects(() => verifyCompatibilityRefresh(s.api, s.signal, settings), /CI proof/i);
  s.jobs[0].head_sha = main;
  s.latestMain = "f".repeat(40);
  await assert.rejects(
    () => verifyCompatibilityRefresh(s.api, s.signal, settings),
    c.StaleWakeSource
  );
  s.latestMain = main;
  s.compare.behind_by = 0;
  assert.equal(await findCompatibilityRefresh(s.api, s.ledger.state, s.ci, settings), null);
  s.compare.behind_by = 4;
  const t = s.ledger.state.tickets[number];
  t.aiSessionLimit = t.coding + t.reviews;
  assert.equal(await findCompatibilityRefresh(s.api, s.ledger.state, s.ci, settings), null);
});

test("a refresh receipt reaches only its own admitted head and authorizes only fresh review", async (t) => {
  const s = scenario();
  s.addReceipt();
  const context = { ...s.caller, wake: await s.bind() };
  const target = { number, head: repaired, base: main, refresh: true };
  assert.deepEqual(trusted.dependencyWakeTarget(context), target);
  s.pr.head.sha = refreshed;
  await assert.rejects(() => s.bind(), c.StaleWakeSource);
  s.pr.head.sha = repaired;
  s.ledger.state = lifecycle.beginDependencyCompatibilityRefresh(
    s.ledger.state,
    number,
    s.parent,
    config,
    { head: repaired, base: main }
  );
  s.pr.head.sha = refreshed;
  const clean = t.mock.method(compatibility, "validCompatibilityRefresh", async () => false);
  await assert.rejects(() => s.bind(), c.StaleWakeSource);
  clean.mock.mockImplementation(
    async ({ originalHead, base, originalBase }) =>
      originalHead === repaired && base === main && originalBase === oldBase
  );
  assert.deepEqual(trusted.dependencyWakeTarget({ ...s.caller, wake: await s.bind() }), target);
  // The real coordinator reaches this state through claimDependency with the same receipt.
  const ticket = s.ledger.state.tickets[number];
  const attempt = {
    head: refreshed,
    base: main,
    runId: s.caller.runId,
    runAttempt: 1,
    workflowSha: main,
    at: new Date().toISOString(),
    compatibilityRefreshFrom: repaired,
  };
  ticket.dependency.attempts.push(attempt);
  ticket.head = refreshed;
  ticket.ci = null;
  s.latestMain = "f".repeat(40);
  const caller = { ...s.caller, wake: await s.bind(), ticket: number, head: refreshed };
  s.pr.head.sha = "e".repeat(40);
  await assert.rejects(() => s.bind(), c.StaleWakeSource);
  s.pr.head.sha = refreshed;
  const review = { ...caller, phase: "review", slot: "dependency" };
  assert.equal(trusted.allowedModelBots(review, ticket), "");
  ticket.ci = {
    requestId: "3d7ca06f-19c1-42fb-91e3-26fe43e75505",
    head: refreshed,
    runId: 43,
    passed: true,
  };
  attempt.evidence = [{ status: "ready" }];
  assert.equal(trusted.allowedModelBots(review, ticket), c.BOT);
  assert.equal(
    trusted.allowedModelBots({ ...caller, phase: "code", slot: d.COMPATIBILITY_SLOT }, ticket),
    ""
  );
  assert.equal(
    await trusted.verifyPreparationOrigin(s.api, s.receiver, ticket, attempt, s.store),
    true
  );
  attempt.runId = "901";
  assert.equal(trusted.allowedModelBots(review, ticket), "");
});
