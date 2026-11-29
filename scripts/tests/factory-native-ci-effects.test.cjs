const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const ci = require("../factory/ci-admission.cjs");
const ix = require("../factory/native-ci-index.cjs");
const { ROOT } = require("../factory/github.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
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

async function setup() {
  const s = await f.setup({ selectRunnerProfile: select });
  const initial = r.initializeRunnerBudget(
    f.lifecycle("issue:10", criteriaHash(issue)),
    ticketProfile
  );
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
      if (method === "GET" && endpoint === ROOT + "/pulls/18") return structuredClone(data.pr);
      if (method === "GET" && endpoint === ROOT + "/git/commits/" + release)
        return { sha: release, parents: [{ sha: data.parent }] };
      throw Error("unexpected request: " + endpoint);
    },
  };
  return { ...s, api, initial, data };
}

test("candidate head and its CI reserve are durable before a publisher acquires its one-write claim", async () => {
  const s = await setup();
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
  const first = await load().claimPublicationCI(args);
  assert.equal(first.ok, true);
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
  const s = await setup();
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
        assert.ok((await s.store.load(s.initial.id, snapshot)).lifecycle.reserved.runnerMs > 0);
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
