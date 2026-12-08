const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY, pickupWindowStart, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
const funding = require("../factory/supervision-funding.cjs");
const registry = require("../factory/supervision-authority.json");
const ledger = require("./helpers/lifecycle-fixture.cjs");
const { trialRulesetId, trialRulesetRevision } = require("../factory/trial-tag-ruleset.cjs");

const head = "a".repeat(40);
const blob = "b".repeat(40);
const environment = "factory-funded-supervision-pickup";
// Test-only identifiers. The production protector has no installed environment record.
const binding = { id: 501, ruleId: 502, branchPolicyId: 503, workflowBlob: blob };
const repo = { id: 1453935262, full_name: REPOSITORY, private: false };
const actor = { id: 505, login: "fixture-sponsor[bot]", type: "Bot" };
const runId = 506;
const runPath = `${ROOT}/actions/runs/${runId}`;
const environmentPath = `${ROOT}/environments/${environment}`;
const apiUrl = "https://api.github.com";
const providerPath = `${ROOT}/deployments/507`;
const jobUrl = `https://github.com/${REPOSITORY}/actions/runs/${runId}/job/508`;
const profile = {
  version: 1,
  kind: "supervision",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 1201998,
  reviewReserveMs: 0,
  evidenceDigest: c.hash("fixture measurement"),
  jobs: { triage: [{ key: "pickup", timeoutMinutes: 5, cleanupMs: 300999, recordsTokens: false }] },
};
const policyId = c.hash(profile);
const sponsor = { policyId, workflowId: "504", workflowBlob: blob, repositoryId: String(repo.id),
  appId: "509", actorId: String(actor.id), actorLogin: actor.login };

test("the funded supervisor declares its quota environment before assigning a runner", () => {
  const workflow = readFileSync(".github/workflows/factory-funded-supervision.yml", "utf8");
  assert.match(workflow, /vars\.FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID != ''/);
  assert.match(workflow, /environment:\s+name: factory-funded-supervision-pickup\s+deployment: true/);
});

async function setup(t, { dispatch = true, registered = true } = {}) {
  let now = Date.parse("2026-12-03T10:04:00.000Z");
  const { store } = await ledger.setup({
    now: () => now,
    selectRunnerProfile: () => ({ ok: true, profile, digest: policyId }),
  });
  const frozen = await store.read();
  await store.save({ ...frozen.state, stopped: false }, {}, frozen.ref);
  if (registered && registry.records[0] !== sponsor) {
    const old = registry.records;
    registry.records = [sponsor];
    t.after(() => { registry.records = old; });
  }
  const tick = pickupWindowStart(now);
  const timestamp = new Date(now).toISOString();
  const vars = {
    FACTORY_SUPERVISION_SPONSOR_LOGIN: actor.login,
    FACTORY_SUPERVISION_SPONSOR_ACTOR_ID: String(actor.id),
    FACTORY_SUPERVISION_MODE: "reserved",
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID: String(binding.id),
  };
  const required = [{ id: binding.ruleId, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } }];
  const job = { id: 508, run_id: runId, run_attempt: 1, head_sha: head, head_branch: "main", name: "pickup",
    status: "waiting", conclusion: null, completed_at: null, labels: ["ubuntu-latest"], steps: [],
    runner_id: null, runner_group_id: null, runner_name: null, runner_group_name: null };
  const deployment = { id: 507, sha: head, url: apiUrl + providerPath, creator: actor,
    task: "deploy", created_at: timestamp, environment, production_environment: false,
    performed_via_github_app: null };
  const deploymentStatus = { id: 510, deployment_url: deployment.url, creator: actor,
    state: "waiting", environment, performed_via_github_app: null, created_at: timestamp, updated_at: timestamp,
    log_url: jobUrl, target_url: jobUrl };
  const runPage = `${ROOT}/actions/workflows/${sponsor.workflowId}/runs?`;
  const rows = new Map([
    [ROOT, repo], [`${ROOT}/branches/main`, { name: "main", protected: true, commit: { sha: head } }],
    [`${ROOT}/actions/workflows/${sponsor.workflowId}`, { id: Number(sponsor.workflowId), path: funding.path, state: "active" }],
    [`${ROOT}/contents/${funding.path}?ref=${head}`, { type: "file", path: funding.path, sha: blob }],
    ...Object.entries(vars).map(([name, value]) => [`${ROOT}/actions/variables/${name}`, { name, value }]),
    [environmentPath, { id: binding.id, name: environment, can_admins_bypass: false,
      deployment_branch_policy: { custom_branch_policies: true, protected_branches: false },
      protection_rules: [{ type: "branch_policy" }] }],
    [environmentPath + "/deployment_protection_rules", { total_count: 1, custom_deployment_protection_rules: required }],
    [environmentPath + "/deployment-branch-policies?per_page=100", { total_count: 1, branch_policies: [
      { id: binding.branchPolicyId, name: "main", type: "branch" },
    ] }],
    [runPath + "/attempts/1/jobs?per_page=100", { total_count: 1, jobs: [job] }],
    [runPath + "/pending_deployments", [{ environment: { id: binding.id, name: environment,
      url: apiUrl + environmentPath }, reviewers: [], current_user_can_approve: false,
      wait_timer: 0, wait_timer_started_at: null }]],
    [runPath + "/artifacts?per_page=100", { total_count: 0, artifacts: [] }],
    [`${ROOT}/deployments?sha=${head}&environment=${environment}&per_page=100`, [deployment]],
    [providerPath + "/statuses?per_page=100", [deploymentStatus]],
  ]);
  const readLog = [], linked = new Set(), calls = { dispatch: 0, reads: 0 }, listed = [];
  function read(path) {
    calls.reads++;
    readLog.push(path);
    if (path.startsWith(runPage)) return { total_count: listed.length, workflow_runs: structuredClone(listed) };
    assert.ok(rows.has(path), path);
    return structuredClone(rows.get(path));
  }
  const api = {
    async request(method, path) { assert.equal(method, "GET"); return read(path); },
    async readPage(path) { return { value: read(path), link: linked.has(path) ? "next page" : null }; },
  };
  const sponsorApi = {
    readPage: (path) => api.readPage(path),
    async request(method, path, body) {
      if (method === "GET") return api.request(method, path);
      assert.equal(path, `${ROOT}/actions/workflows/${sponsor.workflowId}/dispatches`);
      assert.equal(method, "POST");
      calls.dispatch++;
      const { supervision_nonce: nonce, supervision_sha: dispatchedHead, timer_tick } = body.inputs;
      const run = { id: runId, run_attempt: 1, workflow_id: Number(sponsor.workflowId), path: funding.path,
        check_suite_id: 511, event: "workflow_dispatch", head_sha: dispatchedHead, head_branch: "main",
        repository: repo, head_repository: repo, actor, triggering_actor: actor, status: "waiting",
        conclusion: null, created_at: timestamp, display_title: funding.fundedTimerTitle(Number(timer_tick), nonce) };
      for (const suffix of ["", "/attempts/1"]) rows.set(runPath + suffix, structuredClone(run));
      listed.push(run);
    },
  };
  if (dispatch) {
    const result = await funding.createSupervisionFunding({ checkCost() {}, authorityFor: () => sponsor })
      .request({ store, api: sponsorApi, tick,
        env: { FACTORY_SUPERVISION_MODE: "reserved", FACTORY_SUPERVISION_APP_ID: sponsor.appId,
          FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify(binding) } });
    assert.equal(result.ok, true, result.reason);
  }
  const inspect = (overrides = {}) => require("../factory/supervision-protection.cjs")
    .inspectFundedSupervisionProtection({ api, store, runId: String(runId), binding, ...overrides });
  const approve = (openApproval, overrides = {}) => require("../factory/supervision-protection.cjs")
    .approveFundedSupervisionProtection({ api, store, runId: String(runId), binding, openApproval, ...overrides });
  return { inspect, approve, store, rows, calls, readLog, linked, listed, tick, api, advance: (ms) => { now += ms; } };
}

test("the trusted sponsor binding must match live protection and its published environment ID", async (t) => {
  const { parseFundedSupervisionBinding, verifyFundedSupervisionEnvironment } =
    require("../factory/supervision-protection.cjs");
  const s = await setup(t, { dispatch: false });
  const raw = JSON.stringify(binding);
  const config = parseFundedSupervisionBinding(raw);
  assert.deepEqual(config, binding);
  assert.equal(Object.isFrozen(config), true);
  for (const invalid of [undefined, "", "{}", raw.replace('"id":', '"id":1,"id":'),
    raw.replace(blob, "0".repeat(40)), raw.replace("501", '"501"')])
    assert.equal(parseFundedSupervisionBinding(invalid), null);
  assert.equal(await verifyFundedSupervisionEnvironment({ api: s.api, binding: config }), true);
  const published = s.rows.get(`${ROOT}/actions/variables/FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID`);
  published.value = String(binding.id + 1);
  assert.equal(await verifyFundedSupervisionEnvironment({ api: s.api, binding: config }), false);
  published.value = String(binding.id);
  s.linked.add(environmentPath + "/deployment-branch-policies?per_page=100");
  assert.equal(await verifyFundedSupervisionEnvironment({ api: s.api, binding: config }), false);
});

test("pre-run evidence matches an armed real sponsorship, exact attempt, and sole protected pickup", async (t) => {
  const s = await setup(t);
  const before = await s.store.read();
  const proof = await s.inspect();
  assert.equal(proof.status, 200);
  assert.equal(proof.code, "READY");
  assert.deepEqual({ runId: proof.runId, jobId: proof.jobId, deploymentId: proof.deploymentId,
    deploymentStatusId: proof.deploymentStatusId, runnerMs: proof.runnerMs },
  { runId, jobId: 508, deploymentId: 507, deploymentStatusId: 510, runnerMs: 600999 });
  assert.equal(proof.claimPath, `supervision-protection/${s.tick}.json`);
  assert.equal(proof.ledgerRef, before.ref);
  assert.equal((await s.store.read()).ref, before.ref);
  assert.equal(s.calls.dispatch, 1);
});

test("the first attempt may be created after the run inside the same signed window", async (t) => {
  const s = await setup(t);
  const run = s.rows.get(runPath);
  const attempt = s.rows.get(runPath + "/attempts/1");
  attempt.created_at = new Date(Date.parse(run.created_at) + 1000).toISOString();
  s.advance(2000);

  const proof = await s.inspect();
  assert.equal(proof.code, "READY");
  assert.equal(proof.reservation.runCreatedAt, run.created_at);
});

test("the attempt must still be from the armed, current window and exact check suite", async (t) => {
  const s = await setup(t);
  const attempt = s.rows.get(runPath + "/attempts/1");
  const created = Date.parse(attempt.created_at);
  s.advance(2000);

  for (const time of [created - 1000, created + 3000, s.tick + PICKUP_WINDOW_MS]) {
    attempt.created_at = new Date(time).toISOString();
    assert.equal((await s.inspect()).status, 503);
  }
  attempt.created_at = new Date(created + 1000).toISOString();
  attempt.check_suite_id++;
  assert.equal((await s.inspect()).status, 503);
});

test("unregistered scope, unfunded pickup, stopped ledger and expired window fail closed", async (t) => {
  const pending = await setup(t);
  assert.equal((await pending.inspect({ binding: undefined })).status, 503);
  const now = await pending.store.read();
  await pending.store.save({ ...now.state, stopped: true }, {}, now.ref);
  assert.equal((await pending.inspect()).status, 503);
  const unfunded = await setup(t, { dispatch: false });
  assert.equal((await unfunded.inspect()).status, 503);
  const expired = await setup(t);
  expired.advance(PICKUP_WINDOW_MS);
  assert.equal((await expired.inspect()).status, 503);
  const unregistered = await setup(t);
  assert.equal((await unregistered.inspect()).status, 200);
  registry.records = [];
  assert.equal((await unregistered.inspect()).status, 503);
});

test("wrong head, bot, nonce, duplicate tries, job allocation and changed protection fail closed", async (t) => {
  const s = await setup(t);
  const [run] = s.listed;
  const path = `${ROOT}/contents/${funding.path}?ref=${head}`;
  const changes = [
    [path, { ...s.rows.get(path), sha: "e".repeat(40) }],
    [runPath, { ...run, actor: { ...actor, id: actor.id + 1 } }],
    [runPath + "/attempts/1", { ...run, display_title: funding.fundedTimerTitle(s.tick, "e".repeat(64)) }],
    [runPath + "/attempts/1/jobs?per_page=100", { total_count: 1, jobs: [
      { ...s.rows.get(runPath + "/attempts/1/jobs?per_page=100").jobs[0], runner_id: 955 },
    ] }],
    [environmentPath, { ...s.rows.get(environmentPath), can_admins_bypass: true }],
    [environmentPath + "/deployment-branch-policies?per_page=100", { total_count: 1,
      branch_policies: [{ id: binding.branchPolicyId, name: "*", type: "branch" }] }],
    [providerPath + "/statuses?per_page=100", [{ ...s.rows.get(providerPath + "/statuses?per_page=100")[0], state: "success" }]],
  ];
  for (const [route, changed] of changes) {
    const original = s.rows.get(route);
    s.rows.set(route, changed);
    assert.equal((await s.inspect()).status, 503, route);
    s.rows.set(route, original);
  }
  s.listed.push({ ...run, id: runId + 1 });
  assert.equal((await s.inspect()).status, 503);
  s.listed.pop();
  s.linked.add(providerPath + "/statuses?per_page=100");
  assert.equal((await s.inspect()).status, 503);
});

test("an already claimed window and a root change during read cannot report ready", async (t) => {
  const s = await setup(t);
  const before = await s.store.read();
  let changed = false;
  const racingApi = { ...s.api, async readPage(path) {
    const row = await s.api.readPage(path);
    if (!changed && path.endsWith("/branches/main")) {
      changed = true;
      await s.store.save({ ...before.state, stopped: true }, {}, before.ref);
    }
    return row;
  } };
  assert.equal((await s.inspect({ api: racingApi })).status, 503);
  assert.equal(changed, true);
  const current = await s.store.read();
  await s.store.save({ ...current.state, stopped: false }, {
    [`supervision-protection/${s.tick}.json`]: c.json({ fixture: "another claimant" }),
  }, current.ref);
  assert.equal((await s.inspect()).status, 503);
});

test("older provider deployments on the same head cannot exhaust the exact-run evidence fanout", async (t) => {
  const s = await setup(t);
  const listPath = `${ROOT}/deployments?sha=${head}&environment=${environment}&per_page=100`;
  const deployments = s.rows.get(listPath);
  for (let id = 1001; id <= 1013; id++) {
    deployments.push({
      ...deployments[0], id, url: apiUrl + ROOT + "/deployments/" + id,
      created_at: "2026-12-03T10:03:59.000Z",
    });
  }
  assert.equal((await s.inspect()).status, 200);
  assert.equal(s.readLog.filter((path) => path.endsWith("/statuses?per_page=100")).length, 2);
  s.linked.add(listPath);
  assert.equal((await s.inspect()).status, 503);
  s.linked.delete(listPath);
  deployments[1].created_at = deployments[0].created_at;
  assert.equal((await s.inspect()).status, 503);
});

test("one persisted window claim releases the exact job, even with competing approvals", async (t) => {
  const s = await setup(t);
  const path = `supervision-protection/${s.tick}.json`;
  let sends = 0;
  const openApproval = async () => async (endpoint, body) => {
    sends++;
    assert.equal(endpoint, runPath + "/deployment_protection_rule");
    assert.deepEqual(body, { environment_name: environment, state: "approved" });
    const current = await s.store.read();
    const claim = await s.store.readJson(path, current.ref);
    assert.equal(claim.tick, s.tick);
    assert.equal(claim.jobId, 508);
    assert.equal(claim.deploymentId, 507);
    assert.equal(claim.deploymentStatusId, 510);
    assert.equal(claim.runnerMs, 600999);
    return null;
  };
  const results = await Promise.all([s.approve(openApproval), s.approve(openApproval)]);
  assert.equal(results.filter((result) => result.status === 204).length, 1);
  assert.equal(sends, 1);
  let reopened = false;
  assert.equal((await s.approve(async () => { reopened = true; })).status, 503);
  assert.equal(reopened, false);
  assert.equal((await s.inspect()).status, 503);
});

test("expired windows, provider drift and stop after the durable claim keep the runner held", async (t) => {
  for (const change of [
    async (s) => { s.advance(PICKUP_WINDOW_MS); },
    async (s) => {
      s.rows.get(providerPath + "/statuses?per_page=100")[0].id++;
    },
    async (s, save, ref) => {
      const current = await s.store.read();
      await save({ ...current.state, stopped: true }, {}, ref);
    },
  ]) {
    const s = await setup(t);
    const save = s.store.save.bind(s.store);
    s.store.save = async (state, records, parent, options) => {
      const ref = await save(state, records, parent, options);
      await change(s, save, ref);
      return ref;
    };
    let sends = 0;
    const result = await s.approve(async () => async () => { sends++; return null; });
    assert.equal(result.status, 503);
    assert.equal(sends, 0);
    const current = await s.store.read();
    assert.ok(await s.store.readJson(`supervision-protection/${s.tick}.json`, current.ref));
  }
});

test("a lost provider or ledger acknowledgment retains the claim and never sends again", async (t) => {
  const s = await setup(t);
  let sends = 0;
  let reopened = 0;
  const unexpectedOpen = async () => { reopened++; };
  const first = await s.approve(async () => async () => {
    sends++;
    throw Error("fixture lost provider acknowledgment");
  });
  assert.deepEqual(first, { status: 503, code: "HOLD_SUPERVISION_APPROVAL_UNCONFIRMED" });
  assert.equal((await s.approve(unexpectedOpen)).status, 503);
  assert.equal(sends, 1);

  const lost = await setup(t);
  const save = lost.store.save.bind(lost.store);
  lost.store.save = async (...args) => {
    await save(...args);
    throw Error("fixture lost ledger acknowledgment");
  };
  const notSent = async () => async () => { sends++; return null; };
  assert.equal((await lost.approve(notSent)).status, 503);
  lost.store.save = save;
  assert.equal((await lost.approve(unexpectedOpen)).status, 503);
  assert.equal(sends, 1);
  assert.equal(reopened, 0);
});

test("an unavailable approval client does not consume the claim", async (t) => {
  const s = await setup(t);
  const initial = await s.store.read();
  const pending = await s.approve(async () => null);
  assert.equal(pending.status, 503);
  assert.equal((await s.store.read()).ref, initial.ref);
  assert.equal((await s.inspect()).status, 200);
});

test("a clock advance during claim creation prevents the ledger ref and runner from advancing", async (t) => {
  const s = await setup(t);
  const before = await s.store.read();
  const save = s.store.save.bind(s.store);
  s.store.save = (state, records, parent, { beforeRef }) => save(state, records, parent, {
    async beforeRef() {
      s.advance(PICKUP_WINDOW_MS);
      await beforeRef();
    },
  });
  let sends = 0;
  assert.equal((await s.approve(async () => async () => { sends++; return null; })).status, 503);
  assert.equal(sends, 0);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("crossing the window during the final claim read keeps the runner held", async (t) => {
  const s = await setup(t);
  const claimPath = `supervision-protection/${s.tick}.json`;
  const readJson = s.store.readJson.bind(s.store);
  s.store.readJson = async (path, ref, digest) => {
    const row = await readJson(path, ref, digest);
    if (path === claimPath && digest) s.advance(PICKUP_WINDOW_MS);
    return row;
  };
  let sends = 0;
  assert.equal((await s.approve(async () => async () => { sends++; return null; })).status, 503);
  assert.equal(sends, 0);
  assert.ok(await readJson(claimPath, (await s.store.read()).ref));
});

test("expiry of the exact trial cost authorization in the final claim read leaves the runner held", async (t) => {
  const s = await setup(t);
  const claimPath = `supervision-protection/${s.tick}.json`;
  const end = s.store.now() + 1000;
  const readJson = s.store.readJson.bind(s.store);
  s.store.readJson = async (path, ref, digest) => {
    const row = await readJson(path, ref, digest);
    if (path === claimPath && digest) s.advance(1000);
    return row;
  };
  let sends = 0;
  const decision = await s.approve(async () => async () => { sends++; return null; }, {
    trialGate: { verify: async (funded) => funded.head === head, current: (_funded, now) => now < end },
  });
  assert.equal(decision.status, 503);
  assert.equal(sends, 0);
  assert.ok(await readJson(claimPath, (await s.store.read()).ref));
});

test("expiry while reading claim availability does not mint the quota App approval token", async (t) => {
  const s = await setup(t);
  const initial = await s.store.read();
  const claimPath = `supervision-protection/${s.tick}.json`;
  const end = s.store.now() + 1000;
  const readJson = s.store.readJson.bind(s.store);
  s.store.readJson = async (path, ref, digest) => {
    if (path === claimPath && digest === undefined) s.advance(1000);
    return readJson(path, ref, digest);
  };
  let reopened = 0;
  const decision = await s.approve(async () => { reopened++; return async () => null; }, {
    trialGate: { verify: async () => true, current: (_funded, now) => now < end },
  });
  assert.equal(decision.status, 503);
  assert.equal(reopened, 0);
  assert.equal((await s.store.read()).ref, initial.ref);
});

test("the operator route signs only a funded supervisor bound to the current trial and Render release", async (t) => {
  const { decideProtection } = require("../factory/pr-protection-host.cjs");
  const policy = require("../factory/observation-trial-policy.cjs");
  const resource = require("../factory/resource-policy.cjs").selectProfile("ticket", "observation-trial");
  const s = await setup(t);
  const release = "c".repeat(40);
  const name = "FACTORY_OBSERVATION_TRIAL_POLICY";
  const raw = JSON.stringify({ version: 1, repositoryId: String(repo.id), controllerSha: head,
    releaseSha: release, fingerprints: ["1".repeat(64), "2".repeat(64)],
    startsAt: new Date(s.tick).toISOString(), expiresAt: new Date(s.tick + PICKUP_WINDOW_MS).toISOString(),
  });
  const receipt = { version: 1, scope: "model-free-observation-queue-trial", repository: REPOSITORY,
    repositoryId: repo.id, owner: "haideearus", ownerId: 101267861,
    verifiedAt: new Date(s.tick).toISOString(), validUntil: new Date(s.tick + PICKUP_WINDOW_MS).toISOString(),
    proofDigest: c.hash("fixture owner control evidence"), trialPolicyDigest: policy.parseObservationTrialPolicy(raw).digest,
    resourcePolicyDigest: resource.digest, controls: { github: { actionsBudgetUsd: 0, stopUsage: true,
      runner: "github-standard-public" }, render: { workspacePlan: "hobby", servicePlan: "free", paidOverages: false },
      neon: { plan: "free" } },
  };
  const env = { [name]: raw, FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify(binding),
    FACTORY_CLAUDE_RUNTIME: resource.profile.runtime,
    FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: JSON.stringify(receipt),
  };
  s.rows.set(`${ROOT}/actions/variables/${name}`, { name, value: raw });
  const external = "FACTORY_EXTERNAL_PICKUP_ENABLED";
  s.rows.set(`${ROOT}/actions/variables/${external}`, { name: external, value: "false" });
  const tag = "refs/tags/factory-stage-" + head;
  s.rows.set(ROOT + "/git/ref/tags/factory-stage-" + head, { ref: tag, object: { type: "commit", sha: head } });
  const ruleset = { ...trialRulesetRevision };
  s.rows.set(ROOT + "/rulesets/" + trialRulesetId, ruleset);
  let sends = 0;
  const input = { api: s.api, store: s.store, runId: String(runId), role: "supervision-pickup",
    mode: "approve", env, verifyRelease: async () => release,
    openApproval: async () => async (endpoint, body) => {
      assert.equal(endpoint, runPath + "/deployment_protection_rule");
      assert.deepEqual(body, { environment_name: environment, state: "approved" });
      sends++;
      return null;
    },
  };
  assert.equal((await decideProtection({ ...input, mode: "inspect" })).code, "READY");
  assert.equal((await decideProtection({ ...input, verifyRelease: async () => "4".repeat(40) })).status, 503);
  assert.equal((await decideProtection({ ...input, env: { ...env, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: "" } })).status, 503);
  assert.equal((await decideProtection(input)).status, 503);
  ruleset.bypass_actors = [];
  ruleset.updated_at = "2026-12-02T16:01:52.847Z";
  assert.equal((await decideProtection(input)).status, 503);
  ruleset.updated_at = trialRulesetRevision.updated_at;
  assert.equal(sends, 0);
  assert.equal((await decideProtection(input)).status, 204);
  assert.equal((await decideProtection(input)).status, 503);
  assert.equal(sends, 1);
});

test("a structured scope is bound into the one-use claim and re-read after it is stored", async t => {
  for (const mode of ["success", "selector-changed", "hold-removed"]) {
    await t.test(mode, async sub => {
      const s = await setup(sub);
      const witness = { selectorDigest: c.hash("configured staged selector"),
        expiresAt: new Date(s.tick + PICKUP_WINDOW_MS).toISOString() };
      let latest = witness;
      const save = s.store.save.bind(s.store);
      s.store.save = async (...args) => {
        const ref = await save(...args);
        if (mode === "selector-changed") latest = { ...witness, selectorDigest: c.hash("different selector") };
        if (mode === "hold-removed") latest = false;
        return ref;
      };
      let sends = 0;
      const trigger = async () => async () => { sends++; return null; };
      const decision = await s.approve(trigger, { trialGate: { verify: async () => latest, current: () => true } });
      assert.equal(decision.status, mode === "success" ? 204 : 503);
      assert.equal(sends, mode === "success" ? 1 : 0);
      assert.deepEqual((await s.store.readJson("supervision-protection/" + s.tick + ".json", (await s.store.read()).ref)).stagedScope, witness);
      assert.equal((await s.approve(trigger, { trialGate: { verify: async () => latest, current: () => true } })).status, 503);
      assert.equal(sends, mode === "success" ? 1 : 0);
    });
  }
});
