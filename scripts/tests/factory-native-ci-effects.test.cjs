const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const ci = require("../factory/ci-admission.cjs");
const ix = require("../factory/native-ci-index.cjs");
const { ROOT } = require("../factory/github.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const reviewWorkflow = ".github/workflows/factory-review-status.yml";
const issue = {
  number: 10,
  title: "Synthetic bug",
  body: "Expected result",
  state: "open",
  user: { login: "haideearus" },
};

const prior = "a".repeat(40);
const candidate = "b".repeat(40);
const base = "c".repeat(40);
const release = "d".repeat(40);
const repo = { full_name: "haideearus/cypress-realworld-app", id: 100, private: false };
const sender = { id: 900, login: "factory-app[bot]" };
const owner = { id: 101267861, login: "haideearus", type: "User" };
const factoryAuthor = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const pull = {
  number: 18,
  state: "open",
  merged: false,
  draft: false,
  user: sender,
  head: { repo, sha: candidate, ref: "agent/factory-10" },
  base: { repo, sha: base, ref: "main" },
};
const target = {
  event: "pull_request",
  head: candidate,
  headBranch: pull.head.ref,
  pullRequest: null,
  repositoryId: "100",
  actorId: "900",
  workflowSha: base,
  workflowBlob: ix.CI_WORKFLOW_BLOB,
};
const job = (key, timeoutMinutes = 1) => ({
  key,
  timeoutMinutes,
  cleanupMs: ix.CI_CLEANUP_MS,
  recordsTokens: false,
});
const checks = Object.entries(ix.CI_TIMEOUTS).map(([key, timeout]) => job(key, timeout));
const common = {
  version: 1,
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 12000000,
  evidenceDigest: c.hash("fixture"),
};
const ticketProfile = {
  ...common,
  kind: "ticket",
  reviewReserveMs: 360999,
  jobs: { code: [job("code")], ci: checks, review: [job("review")], merge: [job("merge")] },
};
const releaseProfile = {
  ...common,
  kind: "release",
  reviewReserveMs: 0,
  jobs: { ci: checks, deployment: [job("deployment")], "verify-live": [job("verify-live")] },
};
const select = (kind) => {
  const profile = kind === "ticket" ? ticketProfile : releaseProfile;
  return { ok: true, profile, digest: c.hash(profile) };
};
const load = () => require("../factory/native-ci-effects.cjs");

async function setup(profile = ticketProfile) {
  const s = await f.setup({
    selectRunnerProfile: (kind) =>
      kind === "ticket" ? { ok: true, profile, digest: c.hash(profile) } : select(kind),
  });
  const initial = r.initializeRunnerBudget(f.lifecycle("issue:10", criteriaHash(issue)), profile);
  await f.admit(s.store, initial);
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: initial.id, mutationId: "run-1" },
    ({ lifecycle }) => ({
      stopped: false,
      lifecycle: { ...lifecycle, status: "running" },
      activeTickets: {
        [initial.id]: { lifecycleId: initial.id, grantId: "code-work", runId: "77", runAttempt: 1 },
      },
    })
  );
  const data = { main: base, pr: pull, parent: base, request: [], issue };
  const api = {
    async request(method, endpoint) {
      data.request.push([method, endpoint]);
      if (method === "GET" && endpoint === ROOT + "/issues/10") return data.issue;
      if (method === "GET" && endpoint === ROOT + "/git/ref/heads/main")
        return { object: { sha: data.main } };
      if (method === "GET" && endpoint === ROOT + "/branches/main")
        return { name: "main", protected: data.protected !== false, commit: { sha: data.main } };
      if (method === "GET" && endpoint.startsWith(ROOT + "/contents/" + ix.CI_WORKFLOW))
        return { path: ix.CI_WORKFLOW, type: "file",
          sha: data.ciBlobs?.[endpoint.split("?ref=")[1]] ?? ix.CI_WORKFLOW_BLOB };
      if (method === "GET" && endpoint.startsWith(ROOT + "/contents/" + reviewWorkflow))
        return {
          path: reviewWorkflow,
          type: "file",
          sha: data.reviewBlob ?? "e".repeat(40),
        };
      if (method === "GET" && endpoint === ROOT + "/pulls/18") return structuredClone(data.pr);
      if (method === "GET" && endpoint === ROOT + "/git/commits/" + release)
        return { sha: release, parents: [{ sha: data.parent }] };
      throw Error("unexpected request: " + endpoint);
    },
  };
  return { ...s, api, initial, data };
}

const reviewProfile = {
  ...ticketProfile,
  jobs: { ...ticketProfile.jobs, "review-check": [job("gate", 5)] },
};

test("initial PR review check and CI reserve are one publication claim against the same ticket", async () => {
  const s = await setup(reviewProfile);
  s.data.reviewBlob = require("../factory/initial-review-check.cjs").WORKFLOW_BLOB;
  await codeProof(s);
  const before = await s.store.read();
  const reserved = await load().claimPublicationCI({
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    expectedHead: prior,
    owner: before.state.activeTickets[s.initial.id],
    target,
  });
  assert.equal(reserved.ok, true, reserved.reason);
  const current = await s.store.read();
  const route = current.state.nativeCI[ix.routeKey(target)];
  const { lifecycle } = await s.store.load(s.initial.id, current);
  const grant = lifecycle.runnerBudget.grants[route.initialReview.grantId];
  assert.equal(route.initialReview.workflowBlob, s.data.reviewBlob);
  assert.equal(grant.phase, "review-check");
  assert.equal(grant.run, null);
  assert.equal(grant.runnerMs, 600999);
  assert.equal(grant.identity.workflowSha, base);
  assert.equal(grant.identity.head, candidate);
  assert.equal(
    lifecycle.reserved.runnerMs,
    lifecycle.runnerBudget.grants[reserved.grantId].runnerMs + grant.runnerMs
  );
  assert.equal(lifecycle.reviewReserve.runnerMs, reviewProfile.reviewReserveMs);
});

test("an unfunded initial review denies publication without writing the CI reservation", async () => {
  const nativeMs = checks.reduce(
    (sum, item) => sum + item.timeoutMinutes * 60000 + item.cleanupMs,
    0
  );
  const s = await setup({
    ...reviewProfile,
    totalRunnerMs: nativeMs + reviewProfile.reviewReserveMs + 1000 + 600999 - 1,
  });
  s.data.reviewBlob = require("../factory/initial-review-check.cjs").WORKFLOW_BLOB;
  await codeProof(s);
  const before = await s.store.read();
  const decision = await load().claimPublicationCI({
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    expectedHead: prior,
    owner: before.state.activeTickets[s.initial.id],
    target,
  });
  assert.equal(decision.reason, "RUN_RESOURCES_EXHAUSTED");
  const current = await s.store.read();
  assert.equal(current.ref, before.ref);
  assert.equal(current.state.nativeCI?.[ix.routeKey(target)], undefined);
});

test("v3 publication requires a calibrated first review runner bound", async () => {
  const s = await setup();
  await codeProof(s);
  const before = await s.store.read();
  const decision = await load().claimPublicationCI({
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    expectedHead: prior,
    owner: before.state.activeTickets[s.initial.id],
    target,
  });
  assert.equal(decision.reason, "HOLD_NATIVE_INITIAL_REVIEW");
  assert.equal((await s.store.read()).ref, before.ref);
});

test("the immutable historical review workflow blob remains readable after a workflow edit", () => {
  const checker = require("../factory/initial-review-check.cjs");
  const key = ix.routeKey(target);
  const ticket = f.lifecycle("issue:10");
  const historicalBlob = "f".repeat(40);
  assert.notEqual(historicalBlob, checker.WORKFLOW_BLOB);
  const route = {
    lifecycleId: ticket.id,
    target,
    attempts: {},
    publication: { grantId: "code-work", base: prior },
    initialReview: { grantId: checker.grantIdFor(key), workflowBlob: historicalBlob },
  };
  assert.doesNotThrow(() => ix.validateIndex({ [key]: route }, { [ticket.id]: {} }));
  assert.throws(
    () =>
      ix.assertIndexUpdate(
        { [key]: route },
        {
          [key]: {
            ...route,
            initialReview: { ...route.initialReview, workflowBlob: checker.WORKFLOW_BLOB },
          },
        },
        ticket,
        {}
      ),
    /ownership and bindings are immutable/
  );
});

async function initialCheck({
  pullRequest = null,
  publisher = sender,
  repository = repo,
  workflowId = 81,
  reviewBlob,
} = {}) {
  const checker = require("../factory/initial-review-check.cjs");
  const s = await setup(reviewProfile);
  s.data.reviewBlob = reviewBlob ?? checker.WORKFLOW_BLOB;
  await codeProof(s);
  const targetForPull = {
    ...target,
    pullRequest,
    actorId: String(publisher.id),
    repositoryId: String(repository.id),
  };
  const before = await s.store.read();
  const decision = await load().claimPublicationCI({
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    expectedHead: prior,
    owner: before.state.activeTickets[s.initial.id],
    target: targetForPull,
  });
  assert.equal(decision.ok, true, decision.reason);
  const associationRepo = { id: repository.id, url: `https://api.github.com${ROOT}` };
  const association = {
    number: pull.number,
    url: `https://api.github.com${ROOT}/pulls/${pull.number}`,
    head: { ...pull.head, repo: associationRepo },
    base: { ...pull.base, repo: associationRepo },
  };
  const action = pullRequest === null ? "opened" : "synchronize";
  const run = {
    id: 80,
    run_attempt: 1,
    workflow_id: workflowId,
    check_suite_id: 82,
    path: reviewWorkflow,
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_sha: candidate,
    head_branch: pull.head.ref,
    repository,
    head_repository: repository,
    pull_requests: [association],
    actor: publisher,
    triggering_actor: publisher,
    display_title: `Factory review PR #${pull.number} ${candidate} ${action}`,
  };
  const job = {
    id: 83,
    run_id: 80,
    run_attempt: 1,
    head_sha: candidate,
    name: "Factory review gate",
    status: "completed",
    conclusion: "failure",
    started_at: "2026-11-29T04:00:00Z",
    completed_at: "2026-11-29T04:00:03Z",
    runner_id: 97,
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion: "failure" }],
    check_run_url: `https://api.github.com${ROOT}/check-runs/84`,
  };
  const check = {
    id: 84,
    name: job.name,
    head_sha: candidate,
    status: "completed",
    conclusion: "failure",
    app: { id: 15368 },
    check_suite: { id: 82 },
    pull_requests: [association],
    details_url: "https://github.com/haideearus/cypress-realworld-app/actions/runs/80/job/83",
  };
  const env = {
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "80",
    GITHUB_WORKFLOW_SHA: prior,
    FACTORY_PR_ACTION: action,
  };
  const listing = [run];
  const api = {
    async request(method, endpoint) {
      assert.equal(method, "GET");
      if (endpoint === ROOT + "/actions/workflows/factory-review-status.yml")
        return { id: workflowId, state: "active", path: reviewWorkflow };
      if (
        endpoint ===
        `${ROOT}/actions/workflows/factory-review-status.yml/runs?event=pull_request&head_sha=${candidate}&per_page=100`
      )
        return { total_count: listing.length, workflow_runs: listing };
      if (endpoint === ROOT + "/actions/runs/80/attempts/1") return run;
      if (endpoint === ROOT + "/actions/runs/80/attempts/1/jobs?per_page=100")
        return { total_count: 1, jobs: [job] };
      if (endpoint === ROOT + "/check-runs/84") return check;
      return s.api.request(method, endpoint);
    },
  };
  return { ...s, api, checker, env, run, job, check, listing, key: ix.routeKey(targetForPull) };
}

async function protectedInitial({ publisher = owner, reviewBlob } = {}) {
  const repository = { ...repo, id: 1453935262 };
  const s = await initialCheck({
    pullRequest: publisher === owner ? pull.number : null,
    publisher,
    repository,
    workflowId: 417149120,
    reviewBlob,
  });
  const environment = "factory-pr-quota-review-status";
  const env = { id: 29289116929, name: environment, can_admins_bypass: false };
  const rule = { id: 74884479, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } };
  s.data.pr = {
    ...pull,
    user: factoryAuthor,
    merge_commit_sha: prior,
    head: { ...pull.head, repo: repository },
    base: { ...pull.base, repo: repository },
  };
  Object.assign(s.run, { status: "waiting", conclusion: null });
  Object.assign(s.job, {
    status: "waiting",
    conclusion: null,
    completed_at: null,
    runner_id: 0,
    runner_group_id: 0,
    runner_name: "",
    runner_group_name: "",
    steps: [],
    labels: ["ubuntu-latest"],
  });
  const sent = [];
  const approvalState = { pending: [{ environment: env }], approvals: [], incomplete: false };
  const mode = { name: "FACTORY_LIFECYCLE_MODE", value: "runner-time" };
  const api = {
    async request(method, path) {
      if (path === ROOT + "/actions/runs/80/pending_deployments") return approvalState.pending;
      if (path === ROOT + "/actions/runs/80/approvals?per_page=100") return approvalState.approvals;
      if (path === ROOT + "/actions/runs/80") return s.run;
      if (path.startsWith(`${ROOT}/commits/${candidate}/check-runs?`))
        return { total_count: 1, check_runs: [s.check] };
      if (path === ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE") return mode;
      if (path === ROOT + "/environments/" + environment) return env;
      if (path === ROOT + "/environments/" + environment + "/deployment_protection_rules")
        return { total_count: 1, custom_deployment_protection_rules: [rule] };
      return s.api.request(method, path);
    },
    async readPage(path) {
      const incomplete = approvalState.incomplete && path.includes("approvals?");
      return { value: await this.request("GET", path), link: incomplete ? "more" : null };
    },
  };
  const deployment = { id: 91, sha: prior, environment, creator: publisher };
  const afterClaim = { run() {} };
  async function bridge({
    role,
    scope,
    readWaitingJob,
    verify,
    claimAvailable,
    claim,
    approve,
    inspectOnly,
  }) {
    assert.equal(role, "review-status");
    assert.equal(scope.roles[role].runnerMs, 600999);
    if (publisher === factoryAuthor) {
      assert.equal(scope.creators?.deployment(factoryAuthor), true);
      assert.equal(scope.creators?.deployment(owner), false);
      assert.equal(scope.creators?.status(factoryAuthor), true);
      assert.equal(scope.matchesDeploymentApp(null), true);
      assert.equal(scope.matchesDeploymentApp({ id: 900 }), false);
    }
    async function observe() {
      if (!(await readWaitingJob())) return null;
      const observed = await verify({ deployment, statusId: 92 });
      return (
        observed && { ...observed, authorizationSource: "github-rest", deploymentStatusId: 92 }
      );
    }
    const first = await observe();
    if (inspectOnly) return { status: first && (await claimAvailable(first)) ? 200 : 503 };
    if (!first || !(await claim(first))) return { status: 503 };
    await afterClaim.run();
    if (!(await observe())) return { status: 503 };
    await approve(scope.runPath + "/deployment_protection_rule", {
      environment_name: environment,
      state: "approved",
    }, observe);
    return { status: 204 };
  }
  const protect = (overrides = {}) =>
    s.checker.approveWaitingInitialReview({
      api,
      store: s.store,
      runId: "80",
      role: "review-status",
      approveWaitingProtection: bridge,
      checkMainCost: () => true,
      requestApproval: async (path, body) => sent.push([path, body]),
      ...overrides,
    });
  return { ...s, api, sent, mode, env, rule, afterClaim, protect, approvalState };
}

test("the funded first required review stays runnerless before independent review completes", async () => {
  const s = await protectedInitial();
  const before = (await s.store.read()).ref;
  assert.equal((await s.protect({ inspectOnly: true })).status, 503);
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
  assert.equal((await s.store.read()).ref, before);
});

async function reviewedInitial(t, options) {
  const s = await protectedInitial(options);
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "fixture-reviewed" },
    ({ lifecycle }) => {
      const grantId = "fixture-independent-review";
      const review = r.reserveStage({
        lifecycle,
        phase: "review",
        grantId,
        identity: {
          workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
          workflowSha: base,
          head: candidate,
          requestKey: grantId,
        },
      });
      assert.equal(review.decision.ok, true);
      return {
        lifecycle: { ...review.lifecycle, phase: "merge", status: "queued" },
        activeTickets: {},
      };
    }
  );
  const snapshot = await s.store.read();
  const route = snapshot.state.nativeCI[s.key];
  route.attempts[1] = {
    runId: "79",
    workflowId: "414781558",
    triggeringActorId: route.target.actorId,
    pullRequest: pull.number,
  };
  await s.store.save(snapshot.state, {}, snapshot.ref);
  s.review = { approved: true };
  t.mock.method(
    require("../factory/normal-review-gate.cjs"),
    "verifyNormalPRReview",
    async ({ context }) => {
      assert.deepEqual(context, { number: pull.number, head: candidate, base });
      return { ok: s.review.approved };
    }
  );
  return s;
}

test("the pre-runner initial review spends its funded grant once", async (t) => {
  const s = await reviewedInitial(t);
  const before = (await s.store.read()).ref;
  assert.equal((await s.protect({ inspectOnly: true })).status, 200);
  assert.equal((await s.store.read()).ref, before);
  assert.equal(s.sent.length, 0);
  assert.equal((await s.protect()).status, 204);
  assert.equal((await s.protect({ inspectOnly: true })).status, 503);
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 1);
});

test("an App-published PR releases the original required check after its independent review", async (t) => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const before = (await s.store.read()).ref;
  s.review.approved = false;
  assert.equal((await s.protect()).status, 503);
  assert.equal((await s.store.read()).ref, before);
  s.review.approved = true;
  s.run.triggering_actor = owner;
  assert.equal((await s.protect()).status, 503);
  s.run.triggering_actor = factoryAuthor;
  assert.equal((await s.protect({ checkMainCost: () => false })).status, 503);
  assert.equal((await s.protect()).status, 204);
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 1);
});

test("another active ticket keeps the funded required gate runnerless", async (t) => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const read = s.store.read.bind(s.store);
  t.mock.method(s.store, "read", async () => {
    const snapshot = await read();
    snapshot.state.activeTickets["another-ticket"] = { runId: "54" };
    return snapshot;
  });
  assert.equal((await s.protect({ inspectOnly: true })).status, 503);
  assert.equal(s.sent.length, 0);
});

test("a stale or unfunded review cannot start a runner", async (t) => {
  const s = await reviewedInitial(t);
  for (const [object, key, wrong] of [
    [s.run, "run_attempt", 2],
    [s.run, "display_title", s.run.display_title.replace("synchronize", "labeled")],
    [s.run, "check_suite_id", 0],
    [s.env, "can_admins_bypass", true],
    [s.rule, "enabled", false],
    [s.job, "runner_id", 321],
    [s.mode, "value", "legacy"],
    [s.data, "main", prior],
    [s.data.pr.head, "sha", prior],
    [s.data.pr, "merge_commit_sha", null],
  ]) {
    const saved = object[key];
    object[key] = wrong;
    assert.equal((await s.protect()).status, 503, key);
    object[key] = saved;
  }
  assert.equal((await s.protect({ role: "ci-app" })).status, 503);
  s.afterClaim.run = async () => {
    s.mode.value = "legacy";
  };
  assert.equal((await s.protect()).status, 503);
  s.mode.value = "runner-time";
  assert.equal((await s.protect()).status, 503, "an ambiguous claim cannot be sent later");
  assert.equal(s.sent.length, 0);
});

test("two simultaneous requests cannot send identical Git protection claims twice", async (t) => {
  const s = await reviewedInitial(t);
  const save = s.store.save.bind(s.store);
  const bothArrived = Promise.withResolvers();
  let firstWrite;
  s.store.save = async (state, records, parent) => {
    const identity = c.hash([parent, state, records]);
    if (firstWrite) {
      bothArrived.resolve();
      // GitHub can acknowledge advancing to the exact same content-addressed commit twice.
      if (firstWrite.identity === identity) return firstWrite.result;
      throw Object.assign(Error("sibling CAS"), { status: 422 });
    }
    const result = bothArrived.promise.then(() => save(state, records, parent));
    firstWrite = { identity, result };
    return result;
  };
  const attempts = await Promise.all([s.protect(), s.protect()]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [204, 503]);
  assert.equal(s.sent.length, 1);
});

test("stopping the ticket after review claim prevents the callback", async (t) => {
  const s = await reviewedInitial(t);
  s.afterClaim.run = async () => {
    const snapshot = await s.store.read();
    await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  };
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
});

test("the initial review accepts exact owner synchronization of the original factory PR", async () => {
  const s = await initialCheck({ pullRequest: pull.number, publisher: owner });
  s.run.status = "in_progress";
  const pr = { ...pull, user: factoryAuthor };
  const verify = (pr, store = s.store) =>
    s.checker.authorize({ api: s.api, store, pr, base, env: s.env });
  const unchanged = (await s.store.read()).ref;
  assert.deepEqual(await verify(pr), { ok: true });
  for (const changed of [
    { ...pr, user: { ...factoryAuthor, id: sender.id } },
    { ...pr, user: { ...factoryAuthor, type: "User" } },
    { ...pr, head: { ...pr.head, ref: "agent/factory-11" } },
    { ...pr, head: { ...pr.head, sha: prior } },
    { ...pr, head: { ...pr.head, repo: { ...repo, id: 101 } } },
    { ...pr, number: 19 },
  ])
    assert.equal((await verify(changed)).ok, false);
  const unboundStore = {
    load: s.store.load.bind(s.store),
    async read() {
      const snapshot = await s.store.read();
      delete snapshot.state.nativeCI[s.key].publication;
      return snapshot;
    },
  };
  assert.equal((await verify(pr, unboundStore)).ok, false);
  s.data.protected = false;
  assert.equal((await verify(pr)).ok, false);
  s.data.protected = true;
  s.run.triggering_actor = factoryAuthor;
  assert.equal((await verify(pr)).ok, false);
  assert.equal((await s.store.read()).ref, unchanged);
});

for (const pullRequest of [null, pull.number]) {
  const action = pullRequest === null ? "opened" : "synchronize";
  test(`required review only admits the exact reserved initial ${action} workflow`, async () => {
    const s = await initialCheck({ pullRequest });
    s.run.status = "in_progress";
    const verify = (env = s.env) =>
      s.checker.authorize({ api: s.api, store: s.store, pr: pull, base, env });
    assert.deepEqual(await verify(), { ok: true });
    assert.equal((await verify({ ...s.env, GITHUB_RUN_ID: "99" })).ok, false);
    assert.equal((await verify({ ...s.env, FACTORY_PR_ACTION: "reopened" })).ok, false);
    s.listing.push({
      ...s.run,
      id: 99,
      display_title: s.run.display_title.replace(action, "labeled"),
    });
    assert.equal((await verify()).ok, true);
    s.listing.push({ ...s.run, id: 100 });
    assert.equal((await verify()).ok, false);
    s.listing.pop();
    s.run.triggering_actor = { id: 808 };
    assert.equal((await verify()).ok, false);
  });
}

async function ordinaryGateTurn(s) {
  const view = await s.store.read();
  const admitted = { ...issue, user: owner, created_at: "2026-11-28T08:00:00Z", labels: [{ name: "factory-ready" }] };
  // Only the queue marker is synthetic. Preserve the actual claim, native
  // check, job, settlement and the original review reserve on this ticket.
  view.state.mutations["ordinary-admit:" + c.hash("issue:10")] = { fixture: true };
  const reader = {
    request(method, path, body) {
      if (path.startsWith(ROOT + "/issues?state=open&labels="))
        return Promise.resolve([admitted, { ...admitted, number: 14 }]);
      return s.api.request(method, path, body);
    },
  };
  return require("../factory/ordinary-admission.cjs").ordinaryTurn({
    reader, store: s.store, view, env: { FACTORY_ACTIVITY_ISSUE_NUMBER: "84" }, now: () => s.store.now(),
  });
}

test("an ordinary current review settles ahead of unrelated history without funding pending checks", async (t) => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  assert.equal((await s.protect()).status, 204);
  const { prepareOrdinaryMerge } = require("../factory/hosted-reserved-supervision.cjs");
  const input = async () => {
    const view = await s.store.read();
    const { lifecycle } = await s.store.load(s.initial.id, view);
    return { reader: s.api, store: s.store, head: base, view, lifecycle, allowSettlement: true };
  };
  const stale = await input();
  const before = stale.view.ref;
  assert.equal(await prepareOrdinaryMerge(stale), "WAITING_FOR_REVIEW_GATE");
  assert.equal((await s.store.read()).ref, before);
  Object.assign(s.run, { status: "completed", conclusion: "success" });
  Object.assign(s.job, { status: "completed", conclusion: "success", runner_id: 97,
    completed_at: "2026-11-29T04:00:03Z",
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion: "success" }] });
  s.check.conclusion = "success";
  s.check.app.id = 900;
  assert.equal(await prepareOrdinaryMerge(stale), "WAITING_FOR_REVIEW_GATE");
  s.check.app.id = 15368;
  assert.equal(await prepareOrdinaryMerge({ ...stale, head: "8".repeat(40) }), "WAITING_FOR_REVIEW_GATE");
  assert.equal(await prepareOrdinaryMerge({ ...stale, allowSettlement: false }), "WAITING_FOR_REVIEW_GATE");
  assert.equal((await s.store.read()).ref, before);
  assert.equal(await prepareOrdinaryMerge(stale), "INITIAL_REVIEW_SETTLED");
  const after = await input();
  assert.notEqual(after.view.ref, before);
  assert.equal(after.lifecycle.consumed.runnerMs - stale.lifecycle.consumed.runnerMs, 3999);
  assert.equal(await prepareOrdinaryMerge(after), true);
  assert.equal(await prepareOrdinaryMerge(stale), "WAITING_FOR_REVIEW_GATE");
  s.run.run_attempt = 2;
  assert.equal(await prepareOrdinaryMerge(after), "WAITING_FOR_REVIEW_GATE");
  assert.equal((await s.store.read()).ref, after.view.ref);
  assert.equal(s.sent.length, 1, "no additional approval");
});

test("ordinary review accounting can settle a failure but must never represent it as a pass", async (t) => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  assert.equal((await s.protect()).status, 204);
  Object.assign(s.run, { status: "completed", conclusion: "failure" });
  Object.assign(s.job, { status: "completed", conclusion: "failure", runner_id: 97,
    completed_at: "2026-11-29T04:00:03Z",
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion: "failure" }] });
  s.check.conclusion = "failure";
  const { prepareOrdinaryMerge } = require("../factory/hosted-reserved-supervision.cjs");
  async function check() {
    const view = await s.store.read();
    const { lifecycle } = await s.store.load(s.initial.id, view);
    return prepareOrdinaryMerge({ reader: s.api, store: s.store, view, lifecycle, head: base, allowSettlement: true });
  }
  assert.equal(await check(), "INITIAL_REVIEW_SETTLED");
  assert.equal(await check(), "WAITING_FOR_REVIEW_GATE");
  assert.ok((await ordinaryGateTurn(s)).yielded.has(s.initial.id));
});

test("the supervisor settles the exact failed initial review once and releases unused runner time", async (t) => {
  const s = await reviewedInitial(t);
  assert.equal((await s.protect()).status, 204);
  Object.assign(s.run, { status: "completed", conclusion: "failure" });
  Object.assign(s.job, {
    status: "completed",
    conclusion: "failure",
    runner_id: 97,
    completed_at: "2026-11-29T04:00:03Z",
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion: "failure" }],
  });
  const { superviseReviewCheck } = require("../factory/review-check-refresh.cjs");
  const run = () => superviseReviewCheck({ store: s.store, api: s.api, allowRequests: false });
  const before = await s.store.read();
  const { lifecycle: armed } = await s.store.load(s.initial.id, before);
  const grantId = before.state.nativeCI[s.key].initialReview.grantId;
  s.job.id = 85;
  s.check.details_url = s.check.details_url.replace("/job/83", "/job/85");
  assert.equal((await run()).ok, false, "a different job cannot settle this grant");
  s.job.id = 83;
  s.check.details_url = s.check.details_url.replace("/job/85", "/job/83");
  s.check.app.id = 900;
  assert.equal((await run()).ok, false);
  assert.equal((await s.store.read()).ref, before.ref);
  s.check.app.id = 15368;
  assert.deepEqual(await run(), { ok: true, reason: "INITIAL_REVIEW_SETTLED" });
  const current = await s.store.read();
  const { lifecycle } = await s.store.load(s.initial.id, current);
  const grant = lifecycle.runnerBudget.grants[grantId];
  assert.equal(grant.status, "settled");
  assert.equal(grant.run.runId, "80");
  assert.equal(grant.run.runAttempt, 1);
  assert.equal(lifecycle.consumed.runnerMs - armed.consumed.runnerMs, 3999);
  assert.equal(armed.reserved.runnerMs - lifecycle.reserved.runnerMs, 600999);
  assert.deepEqual(lifecycle.reviewReserve, armed.reviewReserve);
  assert.equal((await run()).ok, false);

  const failed = await ordinaryGateTurn(s);
  assert.equal(failed.current, null, "a settled negative must not take the next turn");
  assert.equal(failed.yielded.has(lifecycle.id), true);
  assert.equal(await s.checker.readPassedCheck({
    api: s.api, store: s.store, snapshot: current, key: s.key, route: current.state.nativeCI[s.key], lifecycle,
  }), null);
  const original = s.api.request.bind(s.api);
  t.mock.method(s.api, "request", async (method, path, body) => {
    const data = await original(method, path, body);
    return path === ROOT + "/actions/runs/80" ? { ...data, run_attempt: 2 } : data;
  });
  assert.equal((await ordinaryGateTurn(s)).current?.id, lifecycle.id, "changed attempt");
  s.api.request.mock.restore();
  s.check.app.id = 901;
  assert.equal((await ordinaryGateTurn(s)).current?.id, lifecycle.id, "other issuer");
  s.check.app.id = 15368;
  t.mock.method(s.api, "request", (method, path, body) =>
    path.startsWith(ROOT + "/commits/" + candidate + "/check-runs?")
      ? Promise.resolve({ total_count: 1, check_runs: [{ ...s.check, id: s.check.id + 1 }] })
      : original(method, path, body));
  assert.equal((await ordinaryGateTurn(s)).current?.id, lifecycle.id, "replacement check");
  assert.equal((await s.store.read()).ref, current.ref);
});

for (const [runOutcome, checkOutcome] of [["cancelled", "cancelled"], ["success", "skipped"]]) {
  test(`the funded pilot settles its exact unstarted ${checkOutcome} gate without verifying approval`, async () => {
    const { MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
    const s = await protectedInitial({ publisher: factoryAuthor, reviewBlob: MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB });
    const { superviseReviewCheck } = require("../factory/review-check-refresh.cjs");
    const run = () => superviseReviewCheck({ store: s.store, api: s.api, allowRequests: false });
    const before = await s.store.read();
    const { lifecycle: armed } = await s.store.load(s.initial.id, before);
    const { grantId } = before.state.nativeCI[s.key].initialReview;
    const completeAt = checkOutcome === "skipped" ? s.job.started_at : "2026-11-29T04:00:03Z";
    Object.assign(s.run, { status: "completed", conclusion: runOutcome });
    Object.assign(s.job, { status: "completed", conclusion: checkOutcome, completed_at: completeAt });
    s.check.conclusion = checkOutcome;
    s.check.check_suite.id++;
    assert.equal((await run()).ok, false);
    s.check.check_suite.id--;
    s.job.runner_id = 97;
    assert.equal((await run()).ok, false, "allocated work needs the original protection claim");
    s.job.runner_id = 0;
    assert.equal((await s.store.read()).ref, before.ref);
    assert.deepEqual(await run(), { ok: true, reason: "INITIAL_REVIEW_SETTLED" });
    const snapshot = await s.store.read();
    const { lifecycle } = await s.store.load(s.initial.id, snapshot);
    const grant = lifecycle.runnerBudget.grants[grantId];
    assert.equal(grant.status, "settled");
    assert.equal(grant.run.runId, "80");
    assert.equal(grant.run.runAttempt, 1);
    assert.equal(grant.actualRunnerMs, 0);
    assert.deepEqual(lifecycle.approved, armed.approved);
    assert.deepEqual(lifecycle.consumed, armed.consumed);
    assert.equal(armed.reserved.runnerMs - lifecycle.reserved.runnerMs, 600999);
    assert.deepEqual(lifecycle.reviewReserve, armed.reviewReserve);
    const route = snapshot.state.nativeCI[s.key];
    assert.equal(await s.checker.readPassedCheck({ api: s.api, store: s.store, snapshot, key: s.key, route, lifecycle }), null);
    assert.equal((await run()).ok, false);
    assert.equal((await s.store.read()).ref, snapshot.ref);
    assert.deepEqual(s.sent, []);
  });
}

test("a settled attempt-one provider check is sufficient for ordinary merge without a rerun", async (t) => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  assert.equal((await s.protect()).status, 204);
  Object.assign(s.run, { status: "completed", conclusion: "success" });
  Object.assign(s.job, {
    status: "completed",
    conclusion: "success",
    runner_id: 97,
    completed_at: "2026-11-29T04:00:03Z",
    steps: [{ name: "Verify exact-head review with current trusted main", conclusion: "success" }],
  });
  s.check.conclusion = "success";
  const {
    superviseReviewCheck,
    meteredGatePassed,
  } = require("../factory/review-check-refresh.cjs");
  assert.deepEqual(await superviseReviewCheck({ store: s.store, api: s.api }), {
    ok: true,
    reason: "INITIAL_REVIEW_SETTLED",
  });
  const { lifecycle } = await s.store.load(s.initial.id);
  assert.equal(await meteredGatePassed({ store: s.store, api: s.api, lifecycle }), true);
  assert.equal((await ordinaryGateTurn(s)).current?.id, lifecycle.id, "a passed gate keeps the merge first");
  const request = s.api.request.bind(s.api);
  const checkListing = { ...s.check, status: "in_progress", conclusion: null };
  t.mock.method(s.api, "request", (method, path) =>
    path.startsWith(`${ROOT}/commits/${candidate}/check-runs?`)
      ? Promise.resolve({ total_count: 1, check_runs: [checkListing] })
      : request(method, path)
  );
  assert.equal(await meteredGatePassed({ store: s.store, api: s.api, lifecycle }), false);
  Object.assign(checkListing, { status: "completed", conclusion: "success", app: { id: 501 } });
  assert.equal(await meteredGatePassed({ store: s.store, api: s.api, lifecycle }), false);
  checkListing.app = s.check.app;
  s.run.run_attempt = 2;
  assert.equal(await meteredGatePassed({ store: s.store, api: s.api, lifecycle }), false);
});

test("candidate head and its CI reserve are durable before a publisher acquires its one-write claim", async () => {
  const s = await setup(reviewProfile);
  s.data.reviewBlob = require("../factory/initial-review-check.cjs").WORKFLOW_BLOB;
  const args = {
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    expectedHead: prior,
    owner: (await s.store.read()).state.activeTickets[s.initial.id],
    target,
  };
  assert.equal(
    (await load().claimPublicationCI({ ...args, owner: { ...args.owner, runId: "99" } })).ok,
    false
  );
  assert.equal((await load().claimPublicationCI(args)).reason, "HOLD_CI_PUBLICATION");
  await codeProof(s);
  const first = await load().claimPublicationCI(args);
  assert.equal(first.ok, true, first.reason);
  const current = await s.store.load(s.initial.id);
  assert.equal(current.lifecycle.head, candidate);
  assert.ok(current.lifecycle.reserved.runnerMs > 0);
  assert.equal(
    (await s.store.read()).state.nativeCI[ix.routeKey(target)].lifecycleId,
    s.initial.id
  );
  assert.equal((await load().claimPublicationCI(args)).ok, false);
});

test("the ordinary App cannot submit a squash unless its exact ticket already funds first-main", async () => {
  const { FACTORY_APP_ID } = require("../factory/discovery-contract.cjs");
  const actorId = String(FACTORY_APP_ID);
  const firstMain = checks.reduce(
    (sum, item) => sum + item.timeoutMinutes * 60000 + item.cleanupMs,
    0
  );
  for (const reserve of [undefined, firstMain - 1, firstMain]) {
    const profile = {
      ...ticketProfile,
      ...(reserve === undefined ? {} : { firstMainReserveMs: reserve }),
    };
    const s = await setup(profile);
    const grantId = "merge-now";
    const identity = {
      workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
      workflowSha: base,
      head: candidate,
      requestKey: grantId,
    };
    const run = { ...identity, runId: "712", runAttempt: 1 };
    const controlled = r.initializeRunnerBudget(
      { ...f.lifecycle("issue:10", s.initial.criteriaHash), phase: "merge", head: candidate },
      profile
    );
    const lifecycle = {
      ...r.bindRunnerGrant(
        r.reserveStage({ lifecycle: controlled, phase: "merge", grantId, identity }).lifecycle,
        grantId,
        run
      ),
      status: "running",
    };
    const owner = {
      lifecycleId: lifecycle.id,
      grantId,
      runId: run.runId,
      runAttempt: run.runAttempt,
      dispatch: { actorId, repositoryId: "100" },
    };
    const snapshot = {
      ref: base,
      state: { stopped: false, activeTickets: { [lifecycle.id]: owner } },
    };
    let written;
    const store = {
      selectRunnerProfile: select,
      read: async () => snapshot,
      load: async () => ({ lifecycle }),
      async mutateLifecycle(input, mutate) {
        assert.equal(input.expectedRef, snapshot.ref);
        const { nativeMerges } = mutate(snapshot);
        ix.assertMergeUpdate({}, nativeMerges, lifecycle, owner);
        written = nativeMerges["18"];
        return { ref: snapshot.ref, replayed: false };
      },
    };
    const result = await load().claimSquashCI({
      store,
      api: s.api,
      lifecycleId: lifecycle.id,
      pullRequest: 18,
      head: candidate,
      actorId,
      repositoryId: "100",
      owner,
    });
    if (reserve === firstMain) {
      assert.equal(result.ok, true, result.reason);
      assert.equal(written.ticketPolicyId, lifecycle.policyId);
      assert.equal(written.mergeGrantId, grantId);
      assert.equal(written.runnerMs, firstMain);
      assert.equal(ix.protectedMergeOrigin(lifecycle, written), true);
    } else {
      assert.deepEqual(result, { ok: false, reason: "RUN_RESOURCES_EXHAUSTED" });
      assert.equal(written, undefined);
    }
  }
});

test("merge release reserve exists before submission and materializes only the exact verified squash SHA", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  const args = {
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    pullRequest: 18,
    head: candidate,
    actorId: "900",
    repositoryId: "100",
  };
  for (const sha of [base, candidate]) {
    s.data.ciBlobs = { [sha]: ix.COMBINED_CI_WORKFLOW_BLOB };
    assert.equal((await load().claimSquashCI(args)).reason, "HOLD_CI_PROVENANCE");
    assert.equal((await s.store.read()).state.nativeMerges?.["18"], undefined);
  }
  s.data.ciBlobs = {};
  assert.equal((await load().claimSquashCI(args)).ok, true);
  assert.equal((await load().claimSquashCI(args)).ok, false);
  const claimed = (await s.store.read()).state.nativeMerges["18"];
  assert.equal(claimed.releaseSha, null);
  assert.ok(claimed.runnerMs > 0);
  const settle = () =>
    load().materializeSquashCI({ store: s.store, api: s.api, head: release, actorId: "900" });
  assert.equal((await settle()).ok, false);
  s.data.main = release;
  s.data.pr = {
    ...pull,
    state: "closed",
    merged: true,
    merged_by: sender,
    merge_commit_sha: release,
  };
  s.data.parent = prior;
  assert.equal((await settle()).ok, false);
  s.data.parent = base;
  s.data.ciBlobs = { [release]: ix.COMBINED_CI_WORKFLOW_BLOB };
  assert.equal((await settle()).reason, "HOLD_CI_PROVENANCE");
  assert.equal((await s.store.read()).state.sources["release:" + release], undefined);
  s.data.ciBlobs = {};
  assert.equal((await settle()).ok, true);
  const recorded = await s.store.read();
  const key = "release:" + release;
  const { lifecycle } = await s.store.load(recorded.state.sources[key], recorded);
  assert.equal(lifecycle.reserved.runnerMs, claimed.runnerMs);
  assert.equal(recorded.state.nativeMerges["18"].releaseSha, release);
});

test("opt-in supervision materializes and binds only the reserved first-main run waiting after squash", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  const claim = await load().claimSquashCI({
    store: s.store, api: s.api, lifecycleId: s.initial.id, pullRequest: 18,
    head: candidate, actorId: "900", repositoryId: "100",
  });
  assert.equal(claim.ok, true, claim.reason);
  s.data.main = release;
  s.data.pr = { ...pull, state: "closed", merged: true, merged_by: sender, merge_commit_sha: release };
  const run = {
    id: 501, run_attempt: 1, status: "waiting", conclusion: null, event: "push",
    head_sha: release, head_branch: "main", workflow_id: 414781558, path: ix.CI_WORKFLOW,
    repository: repo, head_repository: repo, actor: sender, triggering_actor: sender, pull_requests: [],
  };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      if (path === ROOT + `/actions/workflows/factory-ci.yml/runs?event=push&head_sha=${release}&per_page=100`)
        return { total_count: 1, workflow_runs: [structuredClone(run)] };
      if (path === ROOT + "/actions/runs/501/attempts/1") return structuredClone(run);
      if (path === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: run.workflow_id, path: ix.CI_WORKFLOW, state: "active" };
      if (path === ROOT + "/actions/runs/501/attempts/1/jobs?per_page=100")
        return { jobs: [{ id: 502, name: "admission", status: "waiting", runner_id: null }], total_count: 1 };
      return s.api.request(method, path);
    },
  };
  const reconcile = (options = {}) => ci.reconcileNativeCI({ store: s.store, api, ...options });
  const before = await s.store.read();
  assert.deepEqual(await reconcile(), { ok: false, reason: "HOLD_NATIVE_CI_RUNNING" });
  assert.equal((await s.store.read()).ref, before.ref);
  s.data.parent = prior;
  assert.equal((await reconcile({ bindWaiting: true })).ok, false);
  assert.equal((await s.store.read()).ref, before.ref);

  s.data.parent = base;
  assert.deepEqual(await reconcile({ bindWaiting: true }), { ok: true, settled: 0, bound: 1 });
  const ledger = await s.store.read();
  const key = ix.routeKey({ event: "push", head: release, headBranch: "main" });
  const route = ledger.state.nativeCI[key];
  assert.equal(ledger.state.nativeMerges["18"].releaseSha, release);
  assert.equal(route.attempts[1].runId, "501");
  const { lifecycle } = await s.store.load(route.lifecycleId, ledger);
  assert.equal(lifecycle.runnerBudget.grants[ix.runnerGrantId(key, 1)].status, "reserved");
  assert.equal(lifecycle.reserved.runnerMs, before.state.nativeMerges["18"].runnerMs);
  assert.equal(lifecycle.consumed.runnerMs, 0);
});

function protectedContext() {
  const { AUTOMATIC_WORKFLOW_REF } = require("../factory/policy.cjs");
  return {
    repository: repo.full_name,
    actor: "haideearus",
    triggeringActor: "haideearus",
    event: "workflow_dispatch",
    ref: "refs/heads/main",
    workflowRef: AUTOMATIC_WORKFLOW_REF,
    workflowSha: base,
    runId: "77",
    runAttempt: 1,
    ticket: 10,
    phase: "code",
    slot: "cycle1",
    head: prior,
  };
}
const config = { enabled: true, automatic: true, autoMerge: true, appSlug: "factory-app" };

async function codeProof(s) {
  const root = s.initial.id;
  const grantId = "code-work";
  const identity = {
    workflowPath: ".github/workflows/factory-model.yml",
    workflowSha: base,
    head: prior,
    requestKey: grantId,
  };
  const run = { ...identity, runId: "77", runAttempt: 1 };
  const update = async (name, apply) => {
    const snapshot = await s.store.read();
    return s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: root, mutationId: name },
      ({ lifecycle }) => ({ lifecycle: apply(lifecycle) })
    );
  };
  await update(
    "code-reserved",
    (lifecycle) => r.reserveStage({ lifecycle, phase: "code", grantId, identity }).lifecycle
  );
  await update("code-bound", (lifecycle) => r.bindRunnerGrant(lifecycle, grantId, run));
  await update(
    "code-settled",
    (lifecycle) =>
      r.settleGrant({
        lifecycle,
        grantId,
        terminalEvidence: {
          run,
          evidenceDigest: c.hash("finished code"),
          jobs: [
            {
              ...run,
              key: "code",
              jobId: "800",
              status: "completed",
              conclusion: "success",
              startedAt: "2026-11-30T06:00:00.000Z",
              completedAt: "2026-11-30T06:00:01.000Z",
            },
          ],
        },
      }).lifecycle
  );
  return grantId;
}

test("v3 publisher uses the claim before any branch or PR write and a replay never repeats the write", async () => {
  const s = await setup(reviewProfile);
  s.data.reviewBlob = require("../factory/initial-review-check.cjs").WORKFLOW_BLOB;
  const grantId = await codeProof(s);
  let refWrites = 0;
  let prWrites = 0;
  const api = {
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/git/ref/heads/agent/factory-10")
        throw Object.assign(Error("fixture branch absent"), { status: 404 });
      if (method === "GET" && path === ROOT + "/git/commits/" + prior) return { tree: prior };
      if (method === "POST" && path === ROOT + "/git/blobs") return { sha: release };
      if (method === "POST" && path === ROOT + "/git/trees") return { sha: release };
      if (method === "POST" && path === ROOT + "/git/commits") return { sha: candidate };
      if (method === "POST" && path === ROOT + "/git/refs") {
        refWrites++;
        assert.equal(body.sha, candidate);
        const snapshot = await s.store.read();
        const route = snapshot.state.nativeCI[ix.routeKey(target)];
        assert.equal(route.lifecycleId, s.initial.id);
        const { lifecycle } = await s.store.load(s.initial.id, snapshot);
        assert.ok(lifecycle.reserved.runnerMs > 0);
        assert.equal(lifecycle.runnerBudget.grants[route.initialReview.grantId].status, "reserved");
        return { ref: body.ref, object: { sha: candidate } };
      }
      if (method === "POST" && path === ROOT + "/pulls") {
        prWrites++;
        assert.equal(refWrites, 1);
        return pull;
      }
      return s.api.request(method, path, body);
    },
  };
  const { Controller } = require("../factory/controller.cjs");
  const controller = new Controller(api, config, protectedContext());
  const input = {
    store: s.store,
    lifecycleId: s.initial.id,
    codeGrantId: grantId,
    repositoryId: "100",
    actorId: "900",
    bundle: {
      kind: "code",
      base: prior,
      grantId,
      evidence: "synthetic passing test",
      files: [{ path: "src/fixture.ts", mode: "100644", content: "export {};" }],
    },
  };
  assert.equal((await controller.publishLifecycle(input)).ok, true);
  assert.equal((await controller.publishLifecycle(input)).ok, false);
  assert.equal(refWrites, 1);
  assert.equal(prWrites, 1);
});

test("v3 merger protects the actual squash call with a single release allowance", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  let writes = 0;
  const api = {
    async request(method, path, body) {
      if (method === "PUT" && path === ROOT + "/pulls/18/merge") {
        writes++;
        assert.deepEqual(body, { sha: candidate, merge_method: "squash" });
        const snapshot = await s.store.read();
        assert.equal(snapshot.state.nativeMerges["18"].releaseSha, null);
        assert.ok(snapshot.state.nativeMerges["18"].runnerMs > 0);
        s.data.main = release;
        s.data.pr = {
          ...pull,
          state: "closed",
          merged: true,
          merged_by: sender,
          merge_commit_sha: release,
        };
        return { merged: true, sha: release };
      }
      return s.api.request(method, path, body);
    },
  };
  const { AutomaticMerger } = require("../factory/merge.cjs");
  const merger = new AutomaticMerger(api, config, protectedContext());
  merger.controller.ciLifecycle = async () => ({
    ok: true,
    runId: "321",
    runAttempt: 1,
    head: candidate,
  });
  merger.pr = async () => ({ ...pull, mergeable: true, mergeable_state: "clean" });
  merger.checks = async () => ({ passed: true });
  merger.verifyLifecycleReview = async () => true;
  const input = {
    store: s.store,
    lifecycleId: s.initial.id,
    pullRequest: 18,
    repositoryId: "100",
    actorId: "900",
  };
  assert.equal((await merger.mergeLifecycle(input)).ok, true);
  assert.equal((await merger.mergeLifecycle(input)).ok, false);
  assert.equal(writes, 1);
});

test("a stop during the final main check prevents PUT and durably closes the unsent claim", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  let mainChecks = 0;
  const api = {
    async request(method, path, body) {
      assert.notEqual(method, "PUT");
      if (path === ROOT + "/git/ref/heads/main" && ++mainChecks === 2) {
        const snapshot = await s.store.read();
        await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
      }
      return s.api.request(method, path, body);
    },
  };
  const { AutomaticMerger } = require("../factory/merge.cjs");
  const merger = new AutomaticMerger(api, config, protectedContext());
  merger.controller.ciLifecycle = async () => ({
    ok: true,
    runId: "321",
    runAttempt: 1,
    head: candidate,
  });
  merger.pr = async () => ({ ...pull, mergeable: true, mergeable_state: "clean" });
  merger.checks = async () => ({ passed: true });
  merger.verifyLifecycleReview = async () => true;
  const input = {
    store: s.store,
    lifecycleId: s.initial.id,
    pullRequest: 18,
    repositoryId: "100",
    actorId: "900",
  };
  assert.equal((await merger.mergeLifecycle(input)).reason, "HOLD_CI_MERGE_UNSENT");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.equal(snapshot.state.nativeMerges["18"].resolution.kind, "unsent");
});

test("a previously green status cannot authorize a squash after exact v3 review goes stale", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  let reviewReads = 0;
  let writes = 0;
  const api = {
    async request(method, path, body) {
      if (method === "PUT" && path === ROOT + "/pulls/18/merge") {
        writes++;
        return { merged: false };
      }
      return s.api.request(method, path, body);
    },
  };
  const { AutomaticMerger } = require("../factory/merge.cjs");
  const merger = new AutomaticMerger(api, config, protectedContext());
  merger.controller.ciLifecycle = async () => ({
    ok: true,
    runId: "321",
    runAttempt: 1,
    head: candidate,
  });
  merger.pr = async () => ({ ...pull, mergeable: true, mergeable_state: "clean" });
  merger.checks = async () => ({ passed: true });
  merger.verifyLifecycleReview = async () => ++reviewReads === 1;
  const result = await merger.mergeLifecycle({
    store: s.store,
    lifecycleId: s.initial.id,
    pullRequest: 18,
    repositoryId: "100",
    actorId: "900",
  });
  assert.equal(result.reason, "HOLD_CI_MERGE_UNSENT");
  assert.equal(reviewReads, 2);
  assert.equal(writes, 0);
  assert.equal((await s.store.read()).state.nativeMerges["18"].resolution.kind, "unsent");
});

test("confirmed squash during a stop reconciles the escrow without authorizing a release runner", async () => {
  const s = await setup();
  await s.store.mutateLifecycle(
    { expectedRef: (await s.store.read()).ref, id: s.initial.id, mutationId: "at-merge" },
    ({ lifecycle }) => ({ lifecycle: { ...lifecycle, phase: "merge", head: candidate } })
  );
  const args = {
    store: s.store,
    api: s.api,
    lifecycleId: s.initial.id,
    pullRequest: 18,
    head: candidate,
    actorId: "900",
    repositoryId: "100",
  };
  assert.equal((await load().claimSquashCI(args)).ok, true);
  const before = await s.store.read();
  await s.store.save({ ...before.state, stopped: true }, {}, before.ref);
  s.data.main = release;
  s.data.pr = {
    ...pull,
    state: "closed",
    merged: true,
    merged_by: sender,
    merge_commit_sha: release,
  };
  const held = await load().materializeSquashCI({
    store: s.store,
    api: s.api,
    head: release,
    actorId: "900",
  });
  assert.equal(held.reason, "HOLD_CI_RELEASE_STOPPED");
  const after = await s.store.read();
  assert.equal(after.state.sources["release:" + release], undefined);
  assert.equal(after.state.nativeMerges["18"].resolution.sha, release);
  assert.equal(after.state.nativeMerges["18"].resolution.kind, "stopped");
});

async function deliveryFor(s) {
  const snapshot = await s.store.read();
  const grant = snapshot.state.nativeCI[s.key].initialReview.grantId;
  const path = s.checker.claimPathFor(grant);
  const claim = await s.store.readJson(path, snapshot.ref);
  const delivery = await s.store.readJson(path.replace(/\.json$/, "-delivery.json"), snapshot.ref);
  assert.equal(delivery.claimDigest, c.hash(c.json(claim)));
  return { snapshot, path, claim, delivery };
}

test("a bot review claim interrupted before sending resumes the exact funded job once", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const before = await s.store.read();
  s.afterClaim.run = async () => { throw Error("local read interrupted"); };
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
  const saved = await deliveryFor(s);
  assert.equal(saved.delivery.status, "pending");
  assert.deepEqual(saved.snapshot.state, before.state);
  s.afterClaim.run = async () => {};
  s.review.approved = false;
  assert.equal((await s.protect()).status, 503);
  s.review.approved = true;
  s.job.id++;
  assert.equal((await s.protect()).status, 503);
  s.job.id--;
  assert.equal((await s.protect({ inspectOnly: true })).status, 200);
  assert.equal((await s.store.read()).ref, saved.snapshot.ref);
  assert.equal((await s.protect()).status, 204);
  const final = await deliveryFor(s);
  assert.deepEqual(final.claim, saved.claim);
  assert.equal(final.delivery.status, "sending");
  assert.deepEqual(final.snapshot.state, before.state);
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 1);
});

test("a bot review gate never repeats a callback after an uncertain GitHub response", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  let calls = 0;
  assert.equal((await s.protect({ requestApproval: async () => {
    calls++;
    throw Error("response lost");
  } })).status, 503);
  assert.equal(calls, 1);
  assert.equal((await deliveryFor(s)).delivery.status, "sending");
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
});

test("an older bot review claim lacking delivery evidence stays held", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const save = s.store.save.bind(s.store);
  s.store.save = (state, files, parent, options) => save(state,
    Object.fromEntries(Object.entries(files).filter(([key]) => !key.endsWith("-delivery.json"))),
    parent, options);
  s.afterClaim.run = async () => { throw Error("older worker stopped"); };
  assert.equal((await s.protect()).status, 503);
  s.store.save = save;
  s.afterClaim.run = async () => {};
  const before = (await s.store.read()).ref;
  assert.equal((await s.protect({ inspectOnly: true })).status, 503);
  assert.equal((await s.protect()).status, 503);
  assert.equal((await s.store.read()).ref, before);
  assert.equal(s.sent.length, 0);
});

test("a bot review gate rechecks pending deployment, approvals and budget before sending", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  for (const [field, value] of [
    ["pending", []],
    ["pending", [{ environment: { ...s.env, id: 33 } }]],
    ["approvals", [{ state: "approved" }]],
    ["incomplete", true],
  ]) {
    const backup = s.approvalState[field];
    s.approvalState[field] = value;
    assert.equal((await s.protect()).status, 503, field);
    assert.equal(s.sent.length, 0);
    s.approvalState[field] = backup;
  }
  assert.equal((await s.protect({ checkMainCost: () => false })).status, 503);
  assert.equal((await s.protect()).status, 204);
  assert.equal(s.sent.length, 1);
});

test("a bot review gate honors a late stop before delivery and restores only an unsent record", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const save = s.store.save.bind(s.store);
  let stop = true;
  s.store.save = async (state, files, ref, options) => {
    const written = await save(state, files, ref, options);
    if (stop && Object.values(files).some(content => content.includes('"status":"sending"'))) {
      stop = false;
      await save({ ...state, stopped: true }, {}, written);
    }
    return written;
  };
  assert.equal((await s.protect()).status, 503);
  const result = await deliveryFor(s);
  assert.equal(result.snapshot.state.stopped, true);
  assert.equal(result.delivery.status, "pending");
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
});

test("concurrent bot workers compete for one pending review delivery", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  s.afterClaim.run = async () => { throw Error("worker interrupted"); };
  assert.equal((await s.protect()).status, 503);
  const saved = await deliveryFor(s);
  s.afterClaim.run = async () => {};
  const save = s.store.save.bind(s.store);
  const race = Promise.withResolvers();
  let first;
  s.store.save = async (state, files, parent, options) => {
    if (parent !== saved.snapshot.ref) return save(state, files, parent, options);
    if (!first) {
      first = c.hash(files);
      await race.promise;
      return save(state, files, parent, options);
    }
    const distinct = first !== c.hash(files);
    race.resolve();
    if (distinct) throw Object.assign(Error("sibling CAS"), { method: "PATCH", status: 422 });
    return save(state, files, parent, options);
  };
  const attempts = await Promise.all([s.protect(), s.protect()]);
  assert.deepEqual(attempts.map(x => x.status).sort(), [204, 503]);
  assert.equal(s.sent.length, 1);
  assert.equal((await s.protect()).status, 503);
});

test("a bot review revalidates the live approval immediately before the single send", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const save = s.store.save.bind(s.store);
  s.store.save = async (state, files, ref, options) => {
    const written = await save(state, files, ref, options);
    if (Object.values(files).some(content => content.includes('"status":"sending"')))
      s.approvalState.approvals = [{ state: "approved" }];
    return written;
  };
  assert.equal((await s.protect()).status, 503);
  assert.equal(s.sent.length, 0);
  assert.equal((await deliveryFor(s)).delivery.status, "pending");
  assert.equal((await s.protect()).status, 503);
});

test("a bot review re-reads the live worker policy after saving sending", async t => {
  const s = await reviewedInitial(t, { publisher: factoryAuthor });
  const save = s.store.save.bind(s.store);
  let live = true;
  let checks = 0;
  s.store.save = async (state, files, parent, options) => {
    const next = await save(state, files, parent, options);
    if (Object.values(files).some(content => content.includes('"status":"sending"'))) live = false;
    return next;
  };
  const confirmReviewApproval = async () => { checks++; return live; };
  assert.equal((await s.protect({ confirmReviewApproval })).status, 503);
  assert.ok(checks > 0);
  assert.equal(s.sent.length, 0);
  assert.equal((await deliveryFor(s)).delivery.status, "pending");
  s.store.save = save;
  live = true;
  assert.equal((await s.protect({ confirmReviewApproval })).status, 204);
  assert.equal(s.sent.length, 1);
});

test("hosted review authorizations reject paused pickup, changed scope and revised budget", async () => {
  const { currentReviewAuthorization } = require("../factory/hosted-reserved-supervision.cjs");
  const original = {
    FACTORY_ENABLED:"true", FACTORY_AUTOMATION_ENABLED:"true", FACTORY_AUTOMERGE_ENABLED:"true",
    FACTORY_LIFECYCLE_MODE:"runner-time", FACTORY_DEPLOYMENT_HOLD:"true",
    FACTORY_MAX_CONCURRENT_TICKETS:"1", FACTORY_ORDINARY_PICKUP_ENABLED:"true",
    FACTORY_ORDINARY_PILOT_ISSUE:"", FACTORY_METERED_COMPLETION:"reserved",
  };
  const policy={controls:{cloudflare:{status:"not-used"}},additionalSpendUsd:0,version:1};
  const rows={ ...original,FACTORY_SHARED_ZERO_COST_POLICY_ENABLED:"true",
    FACTORY_SHARED_ZERO_COST_POLICY:JSON.stringify(policy) };
  const configApi={async request(method,path){
    const name=path.split("/").pop();
    assert.equal(method,"GET");
    if (name in rows) return {name,value:rows[name]};
    throw Object.assign(Error("absent"),{status:404});
  }};
  const validate = options => currentReviewAuthorization({
    configApi,live:original,policy,legacyPolicy:null,current:()=>true,...options
  });
  assert.equal(await validate(),true);
  for(const [key,incorrect] of Object.entries({
    FACTORY_ENABLED:"false", FACTORY_AUTOMATION_ENABLED:"false", FACTORY_AUTOMERGE_ENABLED:"false",
    FACTORY_MAX_CONCURRENT_TICKETS:"2", FACTORY_LIFECYCLE_MODE:"legacy", FACTORY_DEPLOYMENT_HOLD:"false",
    FACTORY_ORDINARY_PILOT_ISSUE:"999", FACTORY_ORDINARY_PICKUP_ENABLED:"false",
    FACTORY_METERED_COMPLETION:"", FACTORY_SHARED_ZERO_COST_POLICY_ENABLED:"false",
    FACTORY_SHARED_ZERO_COST_POLICY:JSON.stringify({...policy,version:2}),
  })) {
    const old=rows[key];
    rows[key]=incorrect;
    assert.equal(await validate(),false,key);
    rows[key]=old;
  }
  assert.equal(await validate({current:()=>false}),false);
  assert.equal(await validate({configApi:{request:async()=>{throw Error("not available");}}}),false);
});
