const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { initializeRunnerBudget } = require("../factory/resource-policy.cjs");
const { CI_WORKFLOW, CI_WORKFLOW_BLOB, CI_TIMEOUTS, CI_CLEANUP_MS } = require("../factory/native-ci-index.cjs");
const { reserveExpectedCI, bindNativeCI, approveWaitingNativeCI } = require("../factory/ci-admission.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");

const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const owner = { id: 101267861, login: "haideearus", type: "User" };
const factoryBot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const workflowId = 414781558;
const head = "a".repeat(40), base = "b".repeat(40), merge = "c".repeat(40);
const runPath = `${ROOT}/actions/runs/123`;
const environment = "factory-pr-quota-ci-app";
const environmentId = 29289038801;
const rulePath = `${ROOT}/environments/${environment}`;

async function fixture() {
  const jobs = Object.entries(CI_TIMEOUTS).map(([key, timeoutMinutes]) => ({
    key, timeoutMinutes, cleanupMs: CI_CLEANUP_MS, recordsTokens: false,
  }));
  const stageJob = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false });
  const profile = {
    version: 1, kind: "ticket", model: "claude-sonnet-5", runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 12000000, reviewReserveMs: 61000, evidenceDigest: c.hash("fixture"),
    jobs: { ci: jobs, code: [stageJob("code")], review: [stageJob("review")], merge: [stageJob("merge")] },
  };
  const { store, api: ledger } = await f.setup({ selectRunnerProfile: () => ({ ok: true, digest: c.hash(profile) }) });
  const ticket = initializeRunnerBudget(f.lifecycle(), profile);
  await f.admit(store, ticket);
  await store.mutateLifecycle({ expectedRef: (await store.read()).ref, id: ticket.id, mutationId: "resume" },
    ({ lifecycle }) => ({ lifecycle, stopped: false }));
  const pull = {
    number: 18, state: "open", draft: false, merge_commit_sha: merge, user: factoryBot,
    head: { sha: head, ref: "agent/factory-10", repo }, base: { ref: "main", sha: base, repo },
  };
  const target = {
    event: "pull_request", head, headBranch: pull.head.ref, pullRequest: pull.number,
    repositoryId: String(repo.id), actorId: String(owner.id), workflowSha: base, workflowBlob: CI_WORKFLOW_BLOB,
  };
  const raw = {
    id: 123, run_attempt: 1, event: target.event, head_branch: pull.head.ref, head_sha: head,
    workflow_id: workflowId, check_suite_id: 456, path: CI_WORKFLOW, repository: repo,
    head_repository: repo, actor: owner, triggering_actor: owner,
    pull_requests: [pull], status: "waiting", conclusion: null,
  };
  const job = {
    name: "app", id: 789, run_id: 123, run_attempt: 1, head_sha: head, status: "waiting",
    conclusion: null, completed_at: null, runner_id: null, runner_group_id: null,
    runner_name: null, runner_group_name: null, labels: ["ubuntu-latest"], steps: [],
  };
  const endpoints = {
    [runPath]: raw, [runPath + "/attempts/1"]: raw,
    [runPath + "/attempts/1/jobs?per_page=100"]: { jobs: [job], total_count: 1 },
    [ROOT + "/actions/workflows/factory-ci.yml"]: { id: workflowId, state: "active", path: CI_WORKFLOW },
    [ROOT + "/branches/main"]: { protected: true, name: "main", commit: { sha: base } },
    [ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE"]: { name: "FACTORY_LIFECYCLE_MODE", value: "runner-time" },
    [ROOT + "/git/ref/heads/main"]: { object: { sha: base } },
    [ROOT + "/pulls/18"]: pull,
    [rulePath]: { id: environmentId, name: environment, can_admins_bypass: false },
    [rulePath + "/deployment_protection_rules"]: {
      total_count: 1,
      custom_deployment_protection_rules: [{ id: 74884403, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } }],
    },
  };
  for (const sha of [base, head, merge]) endpoints[`${ROOT}/contents/${CI_WORKFLOW}?ref=${sha}`] =
    { type: "file", path: CI_WORKFLOW, sha: CI_WORKFLOW_BLOB };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      assert.ok(Object.hasOwn(endpoints, path), path);
      return structuredClone(endpoints[path]);
    },
    async readPage(path) { return { value: await this.request("GET", path), link: null }; },
  };
  assert.equal((await reserveExpectedCI({ store, api, lifecycleId: ticket.id, target })).ok, true);
  assert.equal((await bindNativeCI({ store, api, runId: "123", runAttempt: 1 })).ok, true);
  const requests = [];
  const behavior = {};
  const options = {
    store, api, runId: "123", role: "ci-app",
    async approveWaitingProtection({ scope, readWaitingJob, verify, claim, approve }) {
      const current = await readWaitingJob();
      if (!current) return { code: "HOLD_PROVIDER_PROOF" };
      const observation = { deployment: { id: 555, sha: merge, environment, creator: owner }, statusId: 666 };
      const proof = await verify(observation);
      if (!proof) return { code: "HOLD_PROVIDER_PROOF" };
      if (!(await claim({
        ...proof, ...behavior.forgedProof, authorizationSource: "github-rest", deploymentStatusId: 666,
      })))
        return { code: "HOLD_BOOTSTRAP_RESERVATION" };
      if (!await verify(observation)) return { code: "HOLD_PROVIDER_PROOF" };
      await behavior.beforeApprove?.();
      await approve(scope.runPath + "/deployment_protection_rule", { environment_name: environment, state: "approved" });
      if (behavior.doubleApprove)
        await approve(scope.runPath + "/deployment_protection_rule", { environment_name: environment, state: "approved" });
      return { status: 204, code: "APPROVED" };
    },
    async requestApproval(...args) {
      requests.push(args);
      if (behavior.ambiguous) throw Error("Synthetic lost GitHub acknowledgement");
    },
  };
  return { store, ledger, ticket, raw, job, endpoints, requests, options, behavior };
}

test("operator host inspects and approves the same funded waiting job once through GitHub REST", async () => {
  const { decideProtection } = require("../factory/pr-protection-host.cjs");
  const s = await fixture();
  const apiRoot = "https://api.github.com" + ROOT;
  const deployment = {
    id: 555, sha: merge, url: apiRoot + "/deployments/555", task: "deploy", environment,
    created_at: "2026-12-01T10:00:00Z", creator: owner,
    performed_via_github_app: { id: 15368, slug: "github-actions", owner: { id: 9919, login: "github" } },
  };
  const jobUrl = "https://github.com/" + repo.full_name + "/actions/runs/123/job/789";
  Object.assign(s.endpoints, {
    [runPath + "/pending_deployments"]: [{ environment: { name: environment, id: environmentId, url: "https://api.github.com" + rulePath } }],
    [ROOT + "/deployments?sha=" + head + "&environment=" + environment + "&per_page=100"]: [],
    [ROOT + "/deployments?sha=" + merge + "&environment=" + environment + "&per_page=100"]: [deployment],
    [ROOT + "/deployments/555/statuses?per_page=100"]: [{
      id: 666, deployment_url: deployment.url, environment, creator: owner, performed_via_github_app: null,
      log_url: jobUrl, target_url: jobUrl, state: "waiting",
      created_at: "2026-12-01T10:00:01Z", updated_at: "2026-12-01T10:00:01Z",
    }],
  });
  let credentials = 0;
  const input = {
    store: s.store, api: s.options.api, runId: "123", role: "ci-app",
    openApproval: async () => { credentials++; return s.options.requestApproval; },
  };
  const before = (await s.store.read()).ref;
  assert.equal((await decideProtection(input)).code, "READY");
  assert.equal((await s.store.read()).ref, before);
  assert.equal(credentials, 0);
  assert.equal((await decideProtection({ ...input, mode: "approve" })).code, "APPROVED");
  const after = await s.store.read();
  assert.equal((await s.store.readJson("native-ci-protection/123-ci-app.json", after.ref)).jobId, 789);
  assert.notEqual(after.ref, before);
  assert.deepEqual(s.requests, [[runPath + "/deployment_protection_rule", { environment_name: environment, state: "approved" }]]);
  assert.equal((await decideProtection({ ...input, mode: "approve" })).code, "HOLD_RESERVATION");
  assert.equal((await decideProtection(input)).code, "HOLD_RESERVATION");
  assert.equal(s.requests.length, 1);
});

test("operator host holds a legacy ticket and an unknown role before requesting App authority", async () => {
  const { decideProtection } = require("../factory/pr-protection-host.cjs");
  const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
  const legacy = await f.seed();
  const store = new LifecycleStore(legacy.api);
  const ref = (await store.read()).ref;
  const args = { store, api: {}, runId: "123", role: "ci-app", mode: "approve" };
  assert.equal((await decideProtection(args)).code, "HOLD_LEGACY_LEDGER");
  assert.equal((await decideProtection({ ...args, role: "production" })).code, "HOLD_PROTECTION_INPUT");
  assert.equal((await store.read()).ref, ref);
});

test("operator access permits only Git object writes and a non-force factory ledger update", async () => {
  const { ledgerApi } = require("../factory/pr-protection-host.cjs");
  const calls = [];
  const client = { request: (...args) => { calls.push(args); } };
  const readOnly = ledgerApi(client, false);
  const write = ledgerApi(client, true);
  const target = ROOT + "/git/refs/heads/factory/state";
  const update = { sha: head, force: false };
  assert.throws(() => readOnly.request("PATCH", target, update));
  assert.throws(() => write.request("PATCH", ROOT + "/git/refs/heads/main", update));
  assert.throws(() => write.request("PATCH", target, { ...update, force: true }));
  assert.throws(() => write.request("POST", runPath + "/deployment_protection_rule", {}));
  write.request("PATCH", target, update);
  assert.deepEqual(calls, [["PATCH", target, update]]);
});

test("pre-runner CI approval CAS claims only exact already-funded waiting job, without granting more", async () => {
  const s = await fixture();
  const prior = (await s.store.load(s.ticket.id)).lifecycle;
  assert.equal((await approveWaitingNativeCI(s.options)).code, "APPROVED");
  const snapshot = await s.store.read();
  const claim = await s.store.readJson("native-ci-protection/123-ci-app.json", snapshot.ref);
  assert.equal(claim.runnerMs, 2100999);
  assert.equal(claim.jobId, 789);
  assert.equal(claim.runAttempt, 1);
  assert.equal(claim.deploymentId, 555);
  assert.equal(claim.environmentId, environmentId);
  assert.equal(claim.actorId, owner.id);
  assert.equal(claim.pullAuthorId, factoryBot.id);
  assert.deepEqual((await s.store.load(s.ticket.id)).lifecycle, prior);
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_BOOTSTRAP_RESERVATION");
  assert.equal(s.requests.length, 1);
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("App-published CI needs the settled publication, linked quota and fresh model-free cost gate", async () => {
  const { approveNativeCI } = require("../factory/native-ci-protection.cjs");
  const s = await fixture();
  const { lifecycle: legacyProfileTicket } = await s.store.load(s.ticket.id);
  const lifecycle = structuredClone(legacyProfileTicket);
  const codeGrantId = "code-ordinary";
  lifecycle.runnerBudget.profile.firstMainReserveMs = 4743996;
  lifecycle.runnerBudget.grants[codeGrantId] = {
    phase: "code", status: "settled", identity: { head: base },
  };
  const raw = { ...s.raw, actor: factoryBot, triggering_actor: factoryBot };
  s.endpoints[runPath] = raw;
  for (const [name, value] of Object.entries({
    FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
    FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_ORDINARY_PILOT_ISSUE: "10",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
  })) s.endpoints[ROOT + "/actions/variables/" + name] = { name, value };
  const found = {
    raw, lifecycle, snapshot: await s.store.read(), grantId: "ci-ordinary",
    binding: { runId: "123", pullRequest: 18,
      triggeringActorId: String(factoryBot.id), workflowId: String(workflowId) },
    route: { lifecycleId: lifecycle.id, target: { event: "pull_request", head,
      headBranch: "agent/factory-10", workflowSha: base, workflowBlob: CI_WORKFLOW_BLOB,
      actorId: String(factoryBot.id), repositoryId: String(repo.id) },
    publication: { grantId: codeGrantId, base } },
  };
  let cost = true, detections = 0;
  const input = {
    ...s.options,
    readBound: async () => found,
    checkMainCost: () => cost,
    async approveWaitingProtection({ scope, verify, readWaitingJob }) {
      detections++;
      assert.equal(scope.creators.deployment(factoryBot), true);
      assert.equal(scope.creators.status(owner), false);
      assert.equal(scope.matchesDeploymentApp(null), true);
      assert.equal((await readWaitingJob()).jobId, 789);
      const observation = { deployment: { id: 555, sha: merge, environment, creator: factoryBot }, statusId: 666 };
      assert.equal((await verify(observation)).actorId, factoryBot.id);
      assert.equal(await verify({ ...observation, deployment: { ...observation.deployment, creator: owner } }), null);
      return { code: "READY" };
    },
  };
  assert.equal((await approveNativeCI(input)).code, "READY");
  raw.actor = owner;
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  raw.actor = factoryBot;
  cost = false;
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  cost = true;
  found.route.publication.base = merge;
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  found.route.publication.base = base;
  s.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "11";
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  s.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "10";
  s.endpoints[ROOT + "/actions/variables/FACTORY_NATIVE_CI_RECEIVER"].value = "legacy";
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  assert.equal(detections, 1);
  assert.equal(s.requests.length, 0);
});

test("the paused #373 pilot approves only its exact combined CI and retains its prior reservation", async () => {
  const { approveNativeCI } = require("../factory/native-ci-protection.cjs");
  const { REBASE_ID } = require("../factory/manual-v3-pilot.cjs");
  const { MANUAL_TRIAL_CI_WORKFLOW_BLOB, REGISTRY_RECOVERY_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { stageRunnerMs } = require("../factory/resource-policy.cjs");
  const s = await fixture();
  const { lifecycle } = await s.store.load(s.ticket.id);
  Object.assign(lifecycle, {
    id: "lc-" + c.hash("issue:373"), issue: 373, sourceKey: "issue:373",
    phase: "ci", status: "waiting-ci", head,
  });
  const { profile, grants } = lifecycle.runnerBudget;
  profile.firstMainReserveMs = 4743996;
  grants.code = { phase: "code", status: "settled", identity: { workflowSha: base, head: base },
    run: { runAttempt: 1 } };
  grants.ci = { phase: "ci", status: "reserved", identity: { head }, runnerMs: stageRunnerMs(lifecycle, "ci") };
  const branch = "agent/factory-373";
  const raw = { ...s.raw, head_branch: branch, actor: factoryBot, triggering_actor: factoryBot };
  s.endpoints[runPath] = raw;
  s.endpoints[ROOT + "/pulls/18"].head.ref = branch;
  s.job.name = "verify";
  for (const sha of [base, head, merge])
    s.endpoints[`${ROOT}/contents/${CI_WORKFLOW}?ref=${sha}`].sha = MANUAL_TRIAL_CI_WORKFLOW_BLOB;
  for (const [name, value] of Object.entries({
    FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
    FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_ORDINARY_PILOT_ISSUE: "373",
    FACTORY_AUTOMERGE_ENABLED: "false",
    FACTORY_EVENT_PICKUP_ENABLED: "false",
    FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_OBSERVATION_TRIAL_POLICY: "",
    FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION: "",
  })) s.endpoints[ROOT + "/actions/variables/" + name] = { name, value };
  const snapshot = await s.store.read();
  snapshot.state.sources[lifecycle.sourceKey] = lifecycle.id;
  const marker = {
    lifecycleId: lifecycle.id, operation: "update", digest: c.hash("manual rebase"),
    path: "mutations/" + c.hash(REBASE_ID) + ".json",
  };
  snapshot.state.mutations[REBASE_ID] = marker;
  const found = {
    raw, lifecycle, snapshot, grantId: "ci",
    binding: { runId: "123", pullRequest: 18, triggeringActorId: String(factoryBot.id) },
    route: { lifecycleId: lifecycle.id, target: { event: "pull_request", head,
      headBranch: branch, workflowSha: base, workflowBlob: MANUAL_TRIAL_CI_WORKFLOW_BLOB,
      actorId: String(factoryBot.id), repositoryId: String(repo.id) },
    publication: { grantId: "code", base } },
  };
  const input = {
    ...s.options,
    role: "ci-verify",
    readBound: async () => found,
    checkMainCost: () => true,
    async approveWaitingProtection({ scope, readWaitingJob }) {
      assert.equal(scope.roles["ci-verify"].runnerMs, grants.ci.runnerMs);
      assert.equal((await readWaitingJob()).jobId, 789);
      return { code: "READY" };
    },
  };
  assert.equal((await approveNativeCI(input)).code, "READY");
  found.route.target.workflowBlob = REGISTRY_RECOVERY_CI_WORKFLOW_BLOB;
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  for (const sha of [base, head, merge])
    s.endpoints[ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + sha].sha = REGISTRY_RECOVERY_CI_WORKFLOW_BLOB;
  assert.equal((await approveNativeCI(input)).code, "READY");
  for (const role of ["ci-admission", "ci-app", "ci-discovery"]) {
    assert.equal((await approveNativeCI({ ...input, role })).code, "HOLD_NATIVE_PROTECTION_GRANT");
  }
  const pin = s.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"];
  pin.value = "374";
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  pin.value = "373";
  delete snapshot.state.mutations[REBASE_ID];
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  snapshot.state.mutations[REBASE_ID] = marker;
  found.route.target.workflowBlob = CI_WORKFLOW_BLOB;
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  assert.equal(s.requests.length, 0);
});

test("pre-runner CI holds V1, unsupported roles, changed actor, rerun and unfunded provider job", async () => {
  const s = await fixture();
  for (const role of ["review-status", "review-target", "ci-activity", "ci-wake", "rerun-denied"]) {
    assert.equal((await approveWaitingNativeCI({ ...s.options, role })).code, "HOLD_NATIVE_PROTECTION_ROLE");
  }
  const expectedRef = (await s.store.read()).ref;
  const legacy = await f.seed();
  const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
  assert.equal((await approveWaitingNativeCI({ ...s.options, store: new LifecycleStore(legacy.api) })).code,
    "HOLD_NATIVE_PROTECTION_GRANT");
  s.raw.triggering_actor = { id: 1234 };
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  s.raw.triggering_actor = owner;
  s.raw.run_attempt = 2;
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  s.raw.run_attempt = 1;
  const pull = s.endpoints[ROOT + "/pulls/18"];
  const headFile = s.endpoints[ROOT + "/contents/" + CI_WORKFLOW + "?ref=" + head];
  headFile.sha = "f".repeat(40);
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  headFile.sha = CI_WORKFLOW_BLOB;
  pull.user = { ...factoryBot, id: 1234 };
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  pull.user = factoryBot;
  s.endpoints[ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE"].value = "legacy";
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  s.endpoints[ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE"].value = "runner-time";
  s.job.runner_id = 901;
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_PROVIDER_PROOF");
  assert.equal(s.requests.length, 0);
  assert.equal((await s.store.read()).ref, expectedRef);
});

test("pre-runner CI never resends an ambiguous approval or issues it after owner stop", async () => {
  const s = await fixture();
  s.behavior.forgedProof = { jobId: 777 };
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_BOOTSTRAP_RESERVATION");
  assert.equal(s.requests.length, 0);
  delete s.behavior.forgedProof;
  s.behavior.ambiguous = true;
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_NATIVE_PROTECTION_EVIDENCE");
  assert.equal((await approveWaitingNativeCI(s.options)).code, "HOLD_BOOTSTRAP_RESERVATION");
  assert.equal(s.requests.length, 1);

  const stopped = await fixture();
  stopped.behavior.beforeApprove = async () => stopped.store.mutateLifecycle(
    { expectedRef: (await stopped.store.read()).ref, id: stopped.ticket.id, mutationId: "owner-stop" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  assert.equal((await approveWaitingNativeCI(stopped.options)).code, "HOLD_NATIVE_PROTECTION_EVIDENCE");
  assert.equal(stopped.requests.length, 0);
  assert.equal((await stopped.store.read()).state.stopped, true);

  const duplicate = await fixture();
  duplicate.behavior.doubleApprove = true;
  assert.equal((await approveWaitingNativeCI(duplicate.options)).code, "HOLD_NATIVE_PROTECTION_EVIDENCE");
  assert.equal(duplicate.requests.length, 1);
});

test("owner synchronization for a review retry uses the included-only cost and deployment holds", async () => {
  const { approveNativeCI } = require("../factory/native-ci-protection.cjs");
  const s = await fixture();
  const { lifecycle } = await s.store.load(s.ticket.id);
  const retry = structuredClone(lifecycle);
  retry.phase = "ci";
  retry.runnerBudget.profile.firstMainReserveMs = 4743996;
  retry.runnerBudget.grants["prior-code"] = {
    phase: "code", status: "settled", identity: { head: "f".repeat(40) },
  };
  const raw = { ...s.raw, actor: owner, triggering_actor: owner };
  s.endpoints[runPath] = raw;
  for (const [name, value] of Object.entries({
    FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
    FACTORY_NATIVE_CI_SETTLEMENT: "supervised",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_ORDINARY_PILOT_ISSUE: "10",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
  })) s.endpoints[ROOT + "/actions/variables/" + name] = { name, value };
  const found = {
    raw, lifecycle: retry, snapshot: await s.store.read(), grantId: "ci-retry",
    binding: { runId: "123", pullRequest: 18, triggeringActorId: String(owner.id), workflowId: String(workflowId) },
    route: { lifecycleId: retry.id, target: { event: "pull_request", head,
      headBranch: "agent/factory-10", workflowSha: base, workflowBlob: CI_WORKFLOW_BLOB,
      actorId: String(owner.id), repositoryId: String(repo.id), pullRequest: 18 },
      publication: { grantId: "prior-code", base: "f".repeat(40) },
      reviewRetry: { priorKey: "a".repeat(64), grantId: "original-review", patchDigest: "b".repeat(64) },
    },
  };
  let valid = false, calls = 0;
  const input = {
    ...s.options, readBound: async () => found, checkMainCost: () => valid,
    async approveWaitingProtection({ scope, readWaitingJob }) {
      calls++;
      assert.equal(scope.creators, undefined);
      assert.equal((await readWaitingJob()).jobId, 789);
      return {code: "READY"};
    },
  };
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  valid = true;
  assert.equal((await approveNativeCI(input)).code, "READY");
  s.endpoints[ROOT + "/actions/variables/FACTORY_DEPLOYMENT_HOLD"].value = "false";
  assert.equal((await approveNativeCI(input)).code, "HOLD_NATIVE_PROTECTION_GRANT");
  assert.equal(calls, 1);
});
