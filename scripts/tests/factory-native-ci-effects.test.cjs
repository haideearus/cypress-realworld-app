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
      if (method === "GET" && endpoint.startsWith(ROOT + "/contents/" + ix.CI_WORKFLOW))
        return { path: ix.CI_WORKFLOW, type: "file", sha: ix.CI_WORKFLOW_BLOB };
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

async function initialCheck({ pullRequest = null } = {}) {
  const checker = require("../factory/initial-review-check.cjs");
  const s = await setup(reviewProfile);
  s.data.reviewBlob = checker.WORKFLOW_BLOB;
  await codeProof(s);
  const targetForPull = { ...target, pullRequest };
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
  const associationRepo = { id: repo.id, url: `https://api.github.com${ROOT}` };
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
    workflow_id: 81,
    check_suite_id: 82,
    path: reviewWorkflow,
    event: "pull_request",
    status: "completed",
    conclusion: "failure",
    head_sha: candidate,
    head_branch: pull.head.ref,
    repository: repo,
    head_repository: repo,
    pull_requests: [association],
    actor: sender,
    triggering_actor: sender,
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
        return { id: 81, state: "active", path: reviewWorkflow };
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

test("the supervisor settles the exact failed initial review once and releases unused runner time", async () => {
  const s = await initialCheck();
  const { superviseReviewCheck } = require("../factory/review-check-refresh.cjs");
  const run = () => superviseReviewCheck({ store: s.store, api: s.api, allowRequests: false });
  const before = await s.store.read();
  const { lifecycle: armed } = await s.store.load(s.initial.id, before);
  const grantId = before.state.nativeCI[s.key].initialReview.grantId;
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
  assert.equal((await s.store.read()).ref, current.ref);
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
  assert.equal((await settle()).ok, true);
  const recorded = await s.store.read();
  const key = "release:" + release;
  const { lifecycle } = await s.store.load(recorded.state.sources[key], recorded);
  assert.equal(lifecycle.reserved.runnerMs, claimed.runnerMs);
  assert.equal(recorded.state.nativeMerges["18"].releaseSha, release);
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
