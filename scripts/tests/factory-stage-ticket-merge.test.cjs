const test = require("node:test");
const assert = require("node:assert/strict");
const { runMergeStage } = require("../factory/stage-ticket-merge.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const nativeCI = require("../factory/ci-admission.cjs");
const nativeEffects = require("../factory/native-ci-effects.cjs");
const { Controller } = require("../factory/controller.cjs");
const { ROOT } = require("../factory/github.cjs");
const { AutomaticMerger } = require("../factory/merge.cjs");
const { FACTORY_APP, FACTORY_APP_ID } = require("../factory/discovery-contract.cjs");
const { CI_WORKFLOW_BLOB, routeKey, runnerGrantId } = require("../factory/native-ci-index.cjs");
const { STAGE_WORKFLOW, boundStageFingerprint } = require("../factory/stage-dispatch-contract.cjs");

const base = "a".repeat(40);
const head = "b".repeat(40);
const releaseHead = "c".repeat(40);
const repoId = "1453935262";
const actorId = String(FACTORY_APP_ID);
const lifecycleId = "ticket-1";
const releaseId = "release-1";
const grantId = "merge-1";
const issue = 29;
const pull = 51;
const runId = "500";
const profileId = "release-profile";
const branch = `agent/factory-${issue}`;
const prKey = routeKey({ event: "pull_request", head, headBranch: branch });
const releaseKey = routeKey({ event: "push", head: releaseHead, headBranch: "main" });

function fixture() {
  const lifecycle = {
    id: lifecycleId,
    kind: "ticket",
    sourceKey: `issue:${issue}`,
    issue,
    head,
    status: "running",
    phase: "merge",
    legacy: null,
    runnerBudget: {
      profile: { jobs: { "review-check": [{}] } },
      grants: {
        code: { phase: "code", status: "settled", identity: { head: base } },
        [grantId]: {
          phase: "merge",
          status: "reserved",
          identity: { workflowPath: STAGE_WORKFLOW, workflowSha: base, head, requestKey: grantId },
          run: {
            runId,
            runAttempt: 1,
            workflowPath: STAGE_WORKFLOW,
            workflowSha: base,
            head,
            requestKey: grantId,
          },
        },
      },
    },
  };
  const owner = {
    lifecycleId,
    grantId,
    runId,
    runAttempt: 1,
    dispatch: { repositoryId: repoId, actorId },
  };
  const state = {
    stopped: false,
    activeTickets: { [lifecycleId]: owner },
    lifecycleIndex: { [lifecycleId]: { digest: c.hash(lifecycle) } },
    nativeCI: {
      [prKey]: {
        lifecycleId,
        target: {
          event: "pull_request",
          head,
          headBranch: branch,
          repositoryId: repoId,
          workflowSha: base,
          workflowBlob: CI_WORKFLOW_BLOB,
        },
        publication: { grantId: "code", base },
        attempts: { 1: { pullRequest: pull } },
      },
    },
    nativeMerges: {},
    sources: {},
  };
  const snapshot = { state, legacy: false, ref: "a".repeat(40) };
  const release = {
    id: releaseId,
    kind: "release",
    head: releaseHead,
    policyId: profileId,
    runnerBudget: {
      grants: { [runnerGrantId(releaseKey, 1)]: { status: "reserved", runnerMs: 42 } },
    },
  };
  const store = {
    read: async () => snapshot,
    async load(id) {
      return { lifecycle: id === lifecycleId ? lifecycle : release };
    },
  };
  const env = {
    GITHUB_JOB: "stage",
    GITHUB_ACTOR_ID: actorId,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    FACTORY_GITHUB_APP_SLUG: FACTORY_APP.slice(0, -5),
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_AUTOMERGE_ENABLED: "true",
  };
  const inputs = { controller_sha: base, grant_id: grantId };
  const transport = {
    async authorize() {
      return {
        ok: true,
        phase: "merge",
        lifecycleId,
        grantId,
        head,
        ownership: boundStageFingerprint(snapshot, lifecycleId),
      };
    },
  };
  return { store, env, inputs, transport, state, lifecycle, owner, release };
}

test("only the exact ordinary funded stage can advertise merge admission", async () => {
  const f = fixture();
  const args = { ...f, mode: "merge-evidence" };
  assert.equal((await runMergeStage(args)).ok, true);
  f.state.stopped = true;
  assert.equal((await runMergeStage(args)).reason, "FACTORY_STOPPED");
  f.state.stopped = false;
  f.env.FACTORY_AUTOMERGE_ENABLED = "false";
  assert.equal((await runMergeStage(args)).ok, false);
  f.env.FACTORY_AUTOMERGE_ENABLED = "true";
  f.lifecycle.runnerBudget.grants[grantId].status = "settled";
  assert.equal((await runMergeStage(args)).ok, false);
});

test("an ordinary merge needs an authenticated scoped writer after read admission", async () => {
  const f = fixture();
  const refused = await runMergeStage({ ...f, mode: "merge" });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "HOLD_STAGE_MERGE_WRITER");
});

test("merge observation requires the exact GitHub squash and reserved first-main route", async () => {
  const f = fixture();
  f.env.GITHUB_JOB = "observe";
  const args = { ...f, mode: "observe-merge" };
  assert.equal((await runMergeStage(args)).outcome, "failed");
  f.state.nativeMerges[pull] = {
    ticketId: lifecycleId,
    head,
    base,
    actorId,
    repositoryId: repoId,
    mergeGrantId: grantId,
    releaseSha: releaseHead,
    resolution: null,
    profileId,
    runnerMs: 42,
  };
  f.state.sources[`release:${releaseHead}`] = releaseId;
  f.state.nativeCI[releaseKey] = {
    lifecycleId: releaseId,
    target: {
      event: "push",
      head: releaseHead,
      headBranch: "main",
      pullRequest: null,
      actorId,
      repositoryId: repoId,
      workflowSha: releaseHead,
      workflowBlob: CI_WORKFLOW_BLOB,
    },
  };
  const repo = {
    id: Number(repoId),
    private: false,
    full_name: "haideearus/cypress-realworld-app",
  };
  const paths = new Map([
    [
      ROOT + `/pulls/${pull}`,
      {
        number: pull,
        state: "closed",
        merged: true,
        draft: false,
        user: { id: Number(actorId), login: FACTORY_APP, type: "Bot" },
        merged_by: { id: Number(actorId) },
        merge_commit_sha: releaseHead,
        head: { sha: head, ref: branch, repo },
        base: { ref: "main", repo },
      },
    ],
    [ROOT + `/git/commits/${releaseHead}`, { sha: releaseHead, parents: [{ sha: base }] }],
    [
      ROOT + `/contents/.github/workflows/factory-ci.yml?ref=${releaseHead}`,
      { type: "file", path: ".github/workflows/factory-ci.yml", sha: CI_WORKFLOW_BLOB },
    ],
    [ROOT + "/git/ref/heads/main", { object: { sha: releaseHead } }],
  ]);
  const api = {
    async request(method, name) {
      assert.equal(method, "GET");
      assert.ok(paths.has(name), name);
      return paths.get(name);
    },
  };
  assert.equal((await runMergeStage({ ...args, api })).outcome, "passed");
  f.state.nativeMerges[pull].actorId = "500";
  assert.equal((await runMergeStage({ ...args, api })).outcome, "failed");
});

function stagedEffect(t) {
  const f = fixture();
  const effects = [];
  const repository = {
    id: Number(repoId),
    private: false,
    full_name: "haideearus/cypress-realworld-app",
  };
  const pr = {
    number: pull,
    state: "open",
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    user: { id: Number(actorId), login: FACTORY_APP, type: "Bot" },
    head: { ref: branch, sha: head, repo: repository },
    base: { ref: "main", sha: base, repo: repository },
  };
  const api = {
    async request(method, name) {
      assert.equal(method, "GET");
      assert.equal(name, ROOT + `/pulls/${pull}`);
      return pr;
    },
    async pages(name) {
      assert.equal(name, ROOT + `/pulls/${pull}/files`);
      return [{ filename: "backend/accounts.ts" }];
    },
  };
  const writer = {
    store: Object.assign(f.store, { writeEnabled: true }),
    api: {
      async request(method, name, body) {
        effects.push({ method, name, body });
        throw new Error("Provider may have accepted the squash before a lost response");
      },
    },
  };
  t.mock.method(Controller.prototype, "matchesAcceptedLifecycleTicket", async () => true);
  t.mock.method(nativeCI, "currentPullCI", async () => ({ ok: true, runId: "933", runAttempt: 1 }));
  t.mock.method(nativeEffects, "mainHead", async () => base);
  t.mock.method(nativeEffects, "freshEffect", async () => true);
  t.mock.method(nativeEffects, "claimSquashCI", async () => {
    if (f.state.nativeMerges[pull]) return { ok: false, reason: "HOLD_CI_MERGE_PENDING" };
    f.state.nativeMerges[pull] = { releaseSha: null, resolution: null };
    return { ok: true, base };
  });
  t.mock.method(nativeEffects, "resolveSquash", async ({ kind }) => {
    f.state.nativeMerges[pull].resolution = { kind };
  });
  return { ...f, api, writer, pr, effects, mode: "merge" };
}

test("an accepted but unconfirmed squash holds escrow and does not send a second PUT", async (t) => {
  const args = stagedEffect(t);
  t.mock.method(AutomaticMerger.prototype, "verifyLifecycleReview", async () => true);
  for (let tries = 0; tries < 2; tries++) {
    assert.deepEqual(await runMergeStage(args), {
      ok: true,
      outcome: "failed",
      reason: "HOLD_CI_MERGE_PENDING",
    });
  }
  assert.deepEqual(args.effects, [
    {
      method: "PUT",
      name: ROOT + `/pulls/${pull}/merge`,
      body: { sha: head, merge_method: "squash" },
    },
  ]);
  assert.equal(args.state.nativeMerges[pull].resolution, null);
});

test("a stop observed after review revalidation closes escrow without sending a squash", async (t) => {
  const args = stagedEffect(t);
  let reviewChecks = 0;
  t.mock.method(AutomaticMerger.prototype, "verifyLifecycleReview", async () => {
    if (++reviewChecks === 2) args.state.stopped = true;
    return true;
  });
  assert.equal((await runMergeStage(args)).reason, "HOLD_CI_MERGE_UNSENT");
  assert.deepEqual(args.effects, []);
  assert.equal(args.state.nativeMerges[pull].resolution.kind, "unsent");
});

test("a similarly named author cannot substitute for the factory bot's exact identity", async (t) => {
  const args = stagedEffect(t);
  args.pr.user.id = Number(actorId) - 1;
  t.mock.method(AutomaticMerger.prototype, "verifyLifecycleReview", async () => true);
  assert.equal((await runMergeStage(args)).reason, "HOLD_CI_REQUIRED_CHECKS");
  assert.deepEqual(args.effects, []);
  assert.equal(args.state.nativeMerges[pull], undefined);
});
