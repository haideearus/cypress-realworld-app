const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const r = require("../factory/resource-policy.cjs");
const f = require("./helpers/lifecycle-fixture.cjs");
const { cost } = require("./helpers/runtime-fixture.cjs");
const engine = require("../factory/lifecycle-engine.cjs");
const { ROOT } = require("../factory/github.cjs");
const native = require("../factory/native-ci-index.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const { trialRulesetId, trialRulesetRevision } = require("../factory/trial-tag-ruleset.cjs");
const transport = () => require("../factory/stage-transport.cjs");

const workflowPath = ".github/workflows/factory-lifecycle-stage.yml";
const hostHead = "b".repeat(40);
const workflowBlob = "c".repeat(40);
const tag = "factory-stage-" + hostHead;
const grantId = "test-dispatch-stage";
const now = Date.parse("2026-11-29T08:00:00.000Z");
const repo = { id: 300, full_name: "haideearus/cypress-realworld-app", private: false };
const actor = { id: 600 };
const triageIssue = {
  number: 10,
  title: "Reproduce the dashboard filter regression",
  body: "Keep the filter after refreshing the page.",
  state: "open",
  user: { login: "haideearus" },
  created_at: "2026-11-28T08:00:00Z",
  labels: [{ name: "factory-ready" }],
};
const control = {
  workflowId: "12",
  rulesetId: "25",
  repositoryId: "300",
  actorId: "600",
  workflowBlob,
  jobs: [{ key: "stage", timeoutMinutes: 1, cleanupMs: 300999, recordsTokens: true }],
};
const job = (key) => ({
  key,
  timeoutMinutes: 1,
  cleanupMs: 300999,
  recordsTokens: key === "stage",
});
const profile = {
  version: 1,
  kind: "ticket",
  model: "claude-sonnet-5",
  runtime: "factory-supervisor-sdk@0.3.322",
  totalRunnerMs: 2200000,
  reviewReserveMs: 360999,
  evidenceDigest: c.hash("fixture evidence"),
  jobs: {
    code: [job("stage")],
    ci: [job("verify")],
    review: [job("stage")],
    merge: [job("merge")],
  },
};

async function setup({
  phase = "code",
  witnessed = false,
  publication = false,
  ordinaryCode = false,
  head,
  releaseProfile,
  totalRunnerMs,
} = {}) {
  const initialReview = require("../factory/initial-review-check.cjs");
  const configured =
    phase === "plan"
      ? {
          ...profile,
          kind: "plan",
          reviewReserveMs: 0,
          jobs: { plan: ["stage", "observe"].map(job) },
        }
      : witnessed
        ? {
            ...profile,
            reviewReserveMs: 721998,
            totalRunnerMs: totalRunnerMs ?? (publication ? 10000000 : profile.totalRunnerMs),
            ...(ordinaryCode ? { firstMainReserveMs: 200000 } : {}),
            jobs: {
              ...profile.jobs,
              [phase]: ["stage", "observe"].map((key) =>
                phase === "triage"
                  ? { ...job(key), timeoutMinutes: 2, recordsTokens: false }
                  : job(key)
              ),
              ...(publication
                ? {
                    review: ["stage", "observe"].map(job),
                    "review-check": [{ ...job("gate"), timeoutMinutes: 5 }],
                    ci: Object.entries(native.CI_TIMEOUTS).map(([key, timeoutMinutes]) => ({
                      key,
                      timeoutMinutes,
                      cleanupMs: native.CI_CLEANUP_MS,
                      recordsTokens: false,
                    })),
                  }
                : {}),
            },
          }
        : profile;
  const clock = { value: now };
  const fixture = await f.setup({
    selectRunnerProfile: (kind) => {
      const selected = kind === "release" && releaseProfile ? releaseProfile : configured;
      return { ok: true, digest: c.hash(selected), profile: selected };
    },
    now: () => clock.value,
  });
  const source = f.lifecycle("issue:10", criteriaHash(triageIssue));
  const planWeek = require("../factory/feature-contract.cjs").weekKey(new Date(now));
  const sourceKey = "plan:" + planWeek;
  const ticket = r.initializeRunnerBudget(
    phase === "plan"
      ? {
          ...source,
          id: "lc-" + c.hash(sourceKey),
          sourceKey,
          kind: "plan",
          issue: null,
          phase,
          head: hostHead,
          reviewReserve: c.zero(),
        }
      : { ...source, phase, ...(head ? { head } : {}) },
    configured
  );
  await f.admit(fixture.store, ticket);
  const admitted = await fixture.store.read();
  await fixture.store.mutateLifecycle(
    { expectedRef: admitted.ref, id: ticket.id, mutationId: "resume-fixture" },
    ({ lifecycle }) => ({ lifecycle, stopped: false })
  );
  const snapshot = await fixture.store.read();
  const selection = engine.selectNextStage({
    state: snapshot.state,
    queue: [ticket],
    now: new Date(now).toISOString(),
  });
  const claim = await engine.claimStage({
    store: fixture.store,
    ...(phase === "plan"
      ? { api: { request: async () => ({ protected: true, commit: { sha: hostHead } }) } }
      : {}),
    selection,
    expectedRef: snapshot.ref,
    grantId,
    now,
    identity: { workflowPath, workflowSha: hostHead, head: ticket.head, requestKey: grantId },
  });
  assert.equal(claim.ok, true);
  const state = {
    posts: 0,
    runId: 45,
    response: { workflow_run_id: 45 },
    branch: hostHead,
    terminal: false,
  };
  const api = {
    async request(method, path, body) {
      if (method === "GET" && path === ROOT)
        return { ...repo, private: state.repositoryPrivate ?? false };
      if (
        method === "GET" &&
        [
          ROOT + "/git/ref/heads/factory/monitor-drill",
          ROOT + "/git/ref/heads/factory/monitor",
        ].includes(path)
      )
        return fixture.api.request(method, path);
      if (method === "GET" && path === ROOT + "/issues/10") {
        state.issueReads = (state.issueReads || 0) + 1;
        if (state.onIssue) await state.onIssue();
        return { ...triageIssue, ...state.issueOverrides };
      }
      if (publication && method === "GET") {
        if (path === ROOT + "/git/ref/heads/main") return { object: { sha: hostHead } };
        if (path === ROOT + "/contents/" + native.CI_WORKFLOW + "?ref=" + hostHead)
          return { type: "file", path: native.CI_WORKFLOW, sha: native.CI_WORKFLOW_BLOB };
        if (path.startsWith(ROOT + "/contents/" + initialReview.WORKFLOW + "?ref="))
          return { type: "file", path: initialReview.WORKFLOW, sha: initialReview.WORKFLOW_BLOB };
        if (path === ROOT + "/git/ref/heads/agent/factory-10")
          return { ref: "refs/heads/agent/factory-10", object: { sha: state.publicationHead } };
        if (path === ROOT + "/git/commits/" + state.publicationHead)
          return { sha: state.publicationHead, parents: [{ sha: ticket.head }] };
        if (path === ROOT + "/pulls/33")
          return {
            number: 33,
            state: "open",
            draft: false,
            user: state.pullAuthor ?? { id: state.publisherId ?? actor.id },
            head: { ref: "agent/factory-10", sha: state.publicationHead, repo },
            base: { ref: "main", sha: hostHead, repo },
          };
      }
      if (method === "GET" && path === ROOT + "/branches/main")
        return { name: "main", protected: true, commit: { sha: state.branch } };
      if (method === "GET" && path === ROOT + "/git/ref/tags/" + tag)
        return {
          ref: "refs/tags/" + tag,
          object: { type: "commit", sha: state.tagHead ?? hostHead },
        };
      if (method === "GET" && path === ROOT + "/rulesets/" + trialRulesetId) {
        if (state.onRuleset) await state.onRuleset();
        return { ...structuredClone(trialRulesetRevision), bypass_actors: state.bypass ?? [] };
      }
      if (method === "GET" && path === ROOT + "/rulesets/25") {
        if (state.onRuleset) await state.onRuleset();
        return {
          id: 25,
          source: repo.full_name,
          source_type: "Repository",
          target: "tag",
          enforcement: "active",
          conditions: { ref_name: { include: ["refs/tags/" + tag], exclude: [] } },
          rules: [{ type: "update" }, { type: "deletion" }],
          bypass_actors: state.bypass ?? [],
        };
      }
      if (method === "GET" && path === ROOT + "/actions/workflows/12")
        return { id: 12, state: "active", path: workflowPath };
      if (method === "GET" && path === ROOT + "/contents/" + workflowPath + "?ref=" + hostHead)
        return { type: "file", path: workflowPath, sha: workflowBlob };
      if (method === "POST" && path === ROOT + "/actions/workflows/12/dispatches") {
        state.posts++;
        assert.equal(body.ref, "refs/tags/" + tag);
        assert.equal(body.return_run_details, true);
        assert.equal(body.inputs.controller_sha, hostHead);
        assert.deepEqual(Object.keys(body.inputs).sort(), ["controller_sha", "grant_id", "nonce"]);
        const durable = (await fixture.store.read()).state.stageIntent;
        assert.equal(body.inputs.nonce, durable.dispatch.nonce);
        assert.equal(body.inputs.grant_id, durable.grantId);
        return state.response;
      }
      if (method === "GET" && path === ROOT + "/actions/runs/" + state.runId + "/attempts/1") {
        if (state.onAttempt) await state.onAttempt();
        const view = await fixture.store.read();
        const mark =
          view.state.stageIntent?.dispatch ||
          Object.values(view.state.activeTickets).find(({ runId }) => Number(runId) === state.runId)
            ?.dispatch;
        return {
          id: state.runId,
          status: state.terminal ? "completed" : "queued",
          conclusion: state.terminal ? "success" : null,
          workflow_id: 12,
          run_attempt: 1,
          event: "workflow_dispatch",
          head_branch: tag,
          path: workflowPath,
          repository: repo,
          head_repository: repo,
          actor,
          triggering_actor: actor,
          head_sha: hostHead,
          created_at: new Date(Date.parse(mark.requestedAt) + 1000).toISOString(),
          display_title: "Factory stage " + mark.nonce,
          ...(state.runOverrides || {}),
        };
      }
      if (
        method === "GET" &&
        path === ROOT + "/actions/runs/" + state.runId + "/attempts/1/jobs?per_page=100"
      ) {
        if (state.onJobs) await state.onJobs();
        const jobTime = (seconds) => {
          const base = Math.floor((state.runId === 45 ? now : clock.value) / 1000);
          const offset = seconds >= 9 ? (state.extraStageSeconds ?? 0) : 0;
          return new Date((base + seconds + offset) * 1000).toISOString().replace(".000Z", "Z");
        };
        const jobId = 71 + (state.runId - 45) * 2;
        return {
          total_count: witnessed ? 2 : 1,
          jobs: [
            {
              id: jobId,
              run_id: state.runId,
              run_attempt: 1,
              name: "stage",
              head_sha: hostHead,
              status: "completed",
              conclusion: "success",
              started_at: jobTime(5),
              completed_at: jobTime(9),
              ...(state.jobOverrides || {}),
            },
            ...(witnessed
              ? [
                  {
                    id: jobId + 1,
                    run_id: state.runId,
                    run_attempt: 1,
                    name: "observe",
                    head_sha: hostHead,
                    status: "completed",
                    conclusion: "success",
                    started_at: jobTime(10),
                    completed_at: jobTime(13),
                    steps: [
                      ...["passed", "rework", "failed"].map((outcome, i) => ({
                        name: "Factory result " + outcome,
                        number: i + 2,
                        status: "completed",
                        conclusion: (state.outcome || "passed") === outcome ? "success" : "skipped",
                        started_at: jobTime(11),
                        completed_at: jobTime(12),
                      })),
                      ...(state.failureMarker
                        ? [
                            {
                              name: state.failureMarker,
                              number: 5,
                              status: "completed",
                              conclusion: "success",
                              started_at: jobTime(12),
                              completed_at: jobTime(13),
                            },
                          ]
                        : []),
                    ],
                    ...(state.observerOverrides || {}),
                  },
                ]
              : []),
          ],
        };
      }
      throw Error("Unexpected fixture request: " + path);
    },
  };
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  env.FACTORY_LIFECYCLE_MODE = "runner-time";
  if (phase === "plan") env.FACTORY_FEATURE_MODE = "live";
  const inputs = { store: fixture.store, api, grantId, env, services };
  const worker = witnessed
    ? { ...control, outcomeJob: "observe", jobs: configured.jobs[phase] }
    : control;
  const create = () =>
    transport().createStageTransport({ lookupWorker: () => worker, now: () => clock.value });
  return { ...fixture, ticket, inputs, state, create, clock };
}

async function ordinaryCodingQuota(t, { unknownReset = false, totalRunnerMs } = {}) {
  const s = await setup({ witnessed: true, ordinaryCode: true, head: hostHead, totalRunnerMs });
  const runtime = require("./helpers/runtime-fixture.cjs");
  const capability = runtime.capability();
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedRoleCapability", () => capability);
  const worker = s.create();
  const dispatched = await worker.dispatch(s.inputs);
  assert.equal(dispatched.ok, true, dispatched.reason);
  const { owner } = dispatched;
  const { lifecycle: running } = await s.store.load(s.ticket.id);
  const { run } = running.runnerBudget.grants[owner.grantId];
  const observed = now + 7000;
  const reset = now + 3600000;
  const receipt = require("../factory/usage-receipts.cjs").normalizeUsage({
    event: runtime.assistant("coding-before-quota", 19),
    scope: runtime.scope({ id: owner.grantId, lifecycleId: running.id, identity: { ...runtime.identity,
      runId: run.runId, workflowPath, workflowSha: hostHead, head: hostHead, jobId: "71" } }),
    seen: new Map(),
  });
  const providerWait = {
    scope: "seven_day",
    source: "subscription-rate-limit",
    observedAt: new Date(observed).toISOString(),
    resetAt: unknownReset ? null : new Date(reset).toISOString(),
  };
  const packet = {
    version: 1, lifecycleId: running.id, grantId: owner.grantId, head: hostHead,
    criteriaHash: running.criteriaHash, runId: run.runId, runAttempt: run.runAttempt, jobId: "71",
    observerJobId: "72", providerWait,
    receipts: [{ ...receipt, values: receipt.delta, observedAt: new Date(observed - 1).toISOString(),
      accounting: "delta", policyDigest: c.hash("fixture coding policy") }],
  };
  s.inputs.api.readJobLog = async id => {
    assert.equal(id, "72");
    return require("../factory/stage-ticket-code.cjs").encodeCodeReceipt(packet);
  };
  s.state.terminal = true;
  s.clock.value = now + 14000;
  return { s, worker, owner, running, providerWait, reset, packet };
}

test("hosted ordinary coding quota records partial usage and retries the same ticket only after reset", async t => {
  const { s, worker, owner, running, providerWait, reset } = await ordinaryCodingQuota(t);
  const complete = () => require("../factory/stage-completion.cjs").completeOwnedStage({
    store: s.store, api: s.inputs.api, transport: worker, owner,
    codePublisher: { publishLifecycle: () => assert.fail("Interrupted code must never publish") },
  });
  const readLog = s.inputs.api.readJobLog;
  s.inputs.api.readJobLog = async () => "observer log has not arrived";
  const delayed = await complete();
  assert.equal(delayed.reason, "HOLD_ORDINARY_CODE_RESULT");
  assert.deepEqual((await s.store.read()).state.activeTickets[running.id], owner);
  const { lifecycle: measured } = await s.store.load(running.id);
  assert.equal(measured.consumed.runnerMs, 8998);
  assert.equal(measured.consumed.inputTokens, 0);

  s.inputs.api.readJobLog = readLog;
  const settled = await complete();
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(running.id, snapshot);
  assert.equal(lifecycle.phase, "code");
  assert.equal(lifecycle.status, "waiting-provider");
  assert.equal(lifecycle.nextEligibleAt, providerWait.resetAt);
  assert.equal(lifecycle.consumed.inputTokens, 19);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.deepEqual(lifecycle.approved, running.approved);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.providerBlocks.seven_day.resetAt, providerWait.resetAt);
  assert.equal(lifecycle.codeCheckpoint, undefined);
  const release = snapshot.state.mutations["stage-release:" + c.hash(owner.grantId)];
  assert.equal((await s.store.readJson(release.path, snapshot.ref, release.digest)).completion.outcome, "failed");
  const selectAt = at => engine.selectNextStage({ state: snapshot.state, queue: [lifecycle], now: new Date(at).toISOString() });
  assert.equal(selectAt(reset - 1).ok, false);
  const selection = selectAt(reset);
  assert.equal(selection.ok, true);
  s.clock.value = reset;
  const replacement = "ordinary-coding-recovery";
  const claim = await engine.claimStage({
    store: s.store, selection, expectedRef: snapshot.ref, grantId: replacement, now: reset,
    identity: { workflowPath, workflowSha: hostHead, head: hostHead, requestKey: replacement },
  });
  assert.equal(claim.ok, true, claim.reason);
  const resumed = (await s.store.load(running.id)).lifecycle;
  assert.equal(resumed.providerWait, undefined);
  assert.deepEqual(resumed.approved, running.approved);
  assert.deepEqual(resumed.consumed, lifecycle.consumed);
});

test("Stop preserves authenticated coding quota and partial usage, releasing only the unused companion", async t => {
  const { s, worker, owner, running, providerWait } = await ordinaryCodingQuota(t, { unknownReset: true });
  const { completionId, initial } = await stopReviewWithCompanion(s, owner, running);
  const input = { store: s.store, api: s.inputs.api, runId: owner.runId, workflowSha: hostHead,
    repositoryId: String(repo.id), transport: worker };
  const reconcile = () => require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage(input);
  const readLog = s.inputs.api.readJobLog;
  s.inputs.api.readJobLog = async () => "unverified coding receipt";
  const missing = await reconcile();
  assert.equal(missing.ok, false);
  assert.deepEqual(Object.values((await s.store.read()).state.activeTickets), [owner]);

  s.inputs.api.readJobLog = readLog;
  const settled = await reconcile();
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  const { lifecycle: waiting } = await s.store.load(running.id, snapshot);
  const waitId = snapshot.state.providerBlocks.seven_day.mutationId;
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(waitId, "stage-stop:" + c.hash([running.id, owner.grantId]));
  assert.equal(waiting.status, "waiting-provider");
  assert.equal(waiting.reason, "QUOTA_RESET_UNKNOWN");
  assert.equal(waiting.providerWait.observedAt, providerWait.observedAt);
  assert.equal(waiting.runnerBudget.grants[completionId].status, "unsent");
  assert.equal(waiting.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.equal(waiting.consumed.runnerMs - initial.consumed.runnerMs, 8998);
  assert.equal(waiting.consumed.inputTokens - initial.consumed.inputTokens, 19);

  const cli = ownerQuotaCommand(s);
  const resume = () => cli.run(["--scope", "seven_day", "--wait", waitId, "--execute"]);
  assert.equal((await resume()).reason, "FACTORY_STOPPED");
  const restarted = await require("../factory/stop-v3.cjs").controlV3({
    ...input, snapshot, resume: true, execute: true, activeWorkflows: [], clock: () => 0, started: 0,
  });
  assert.equal(restarted.resumed, true);
  const resumed = await resume();
  assert.equal(resumed.ok, true, resumed.reason);
  assert.equal(resumed.status, "queued");
  const after = await s.store.read();
  assert.equal(after.state.stopped, false);
  assert.equal(after.state.providerBlocks?.seven_day, undefined);
  const { lifecycle } = await s.store.load(running.id, after);
  assert.deepEqual(lifecycle.approved, waiting.approved);
  assert.deepEqual(lifecycle.consumed, waiting.consumed);
});

test("Stop releases exact ordinary coding timeout with authenticated partial usage and no retry", async (t) => {
  const { s, worker, owner, running, packet } = await ordinaryCodingQuota(t);
  const { completionId, initial } = await stopReviewWithCompanion(s, owner, running);
  const receipt = { ...packet, runnerTimeout: true };
  delete receipt.providerWait;
  s.inputs.api.readJobLog = async (id) => {
    assert.equal(id, "72");
    return require("../factory/stage-ticket-code.cjs").encodeCodeReceipt(receipt);
  };
  const input = { store: s.store, api: s.inputs.api, runId: owner.runId, workflowSha: hostHead,
    repositoryId: String(repo.id), transport: worker };
  const settled = await require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage(input);
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.nextEligibleAt, null);
  assert.equal(lifecycle.stageFailure, undefined);
  assert.equal(lifecycle.runnerBudget.grants[completionId].status, "unsent");
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.equal(lifecycle.consumed.runnerMs - initial.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.inputTokens - initial.consumed.inputTokens, 19);
  assert.equal(s.state.posts, 1);
});

async function stoppedCodingRun(t, { lostResponse, stageResult, observerResult }) {
    const s = await setup({ witnessed: true, ordinaryCode: true, head: hostHead });
    const runtime = require("./helpers/runtime-fixture.cjs");
    t.mock.method(require("../factory/runtime-authority.cjs"), "installedRoleCapability", () => runtime.capability());
    const worker = s.create();
    if (lostResponse) s.state.response = null;
    const dispatched = await worker.dispatch(s.inputs);
    assert.equal(dispatched.ok, !lostResponse);
    if (lostResponse) assert.equal(dispatched.reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
    s.state.terminal = true;
    s.state.runOverrides = {
      conclusion: ["cancelled", "timed_out"].includes(stageResult) ? stageResult : "failure",
    };
    s.state.jobOverrides = { conclusion: stageResult, runner_id: 17 };
    s.state.observerOverrides = observerResult === "skipped"
      ? { conclusion: "skipped", started_at: null, completed_at: null, runner_id: null, steps: [] }
      : { conclusion: "failure", runner_id: 18, steps: [] };
    const attemptPath = ROOT + "/actions/runs/45/attempts/1";
    let observerReads = 0;
    const api = {
      async request(method, path) {
        assert.equal(method, "GET", "terminal reconciliation cannot make a GitHub side effect");
        if (path === ROOT + "/actions/runs/45") return s.inputs.api.request("GET", attemptPath);
        if (path.startsWith(ROOT + "/actions/workflows/12/runs?")) {
          const run = await s.inputs.api.request("GET", attemptPath);
          return { total_count: 1, workflow_runs: [run] };
        }
        return s.inputs.api.request(method, path);
      },
      async readJobLog() { observerReads++; return "no verified observer receipt"; },
    };
    const { controlV3 } = require("../factory/stop-v3.cjs");
    let tick = 0;
    const invoke = async (resume) => controlV3({
      api, store: s.store, snapshot: await s.store.read(), execute: true, resume,
      clock: () => tick, sleep: async ms => { tick += ms; }, started: tick,
      activeWorkflows: [], stageTransport: worker,
    });
  return { s, invoke, observerReads: () => observerReads };
}

async function assertUnobservedOrdinaryCodeSettles(t, conclusion) {
  const s = await setup({ witnessed: true, ordinaryCode: true, head: hostHead });
  const runtime = require("./helpers/runtime-fixture.cjs");
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedRoleCapability", () => runtime.capability());
  const worker = s.create();
  const dispatched = await worker.dispatch(s.inputs);
  assert.equal(dispatched.ok, true, dispatched.reason);
  const { owner } = dispatched;
  s.state.terminal = true;
  s.state.runOverrides = { conclusion };
  s.state.jobOverrides = { conclusion, runner_id: 17 };
  s.state.observerOverrides = { conclusion: "skipped", started_at: null, completed_at: null, runner_id: null, steps: [] };
  s.inputs.api.readJobLog = async () => assert.fail("A runnerless observer has no authentic result log");
  const input = { store: s.store, api: s.inputs.api, transport: worker, owner,
    codePublisher: { publishLifecycle: () => assert.fail("Unobserved terminal code must never publish") } };
  const observed = await worker.readOutcome(input);
  assert.equal(observed.codeProof, undefined);
  assert.equal(transport().readCodeProof(observed.codeTimeoutProof, s.store), null);
  const failure = transport().readCodeTimeoutProof(observed.codeTimeoutProof, s.store);
  assert.ok(failure, observed.reason);
  assert.equal(failure.unobservedFailure, true);
  assert.equal(failure.result, null);
  if (conclusion === "failure") {
    // Match a companion that durably recorded the timing before it could release the slot.
    await s.store.mutateLifecycle({
      expectedRef: observed.ref,
      id: owner.lifecycleId,
      mutationId: "stage-timing:" + c.hash(owner.grantId),
    }, ({ lifecycle }) => {
      const debited = r.settleGrant({ lifecycle, grantId: owner.grantId, terminalEvidence: observed.evidence });
      assert.equal(debited.settled, true);
      assert.equal(debited.lifecycle.consumed.runnerMs, 4999);
      return { lifecycle: debited.lifecycle };
    });
  }
  const complete = () => require("../factory/stage-completion.cjs").completeOwnedStage(input);
  const settled = await complete();
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets, {});
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  assert.equal(lifecycle.phase, "code");
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "HOLD_ORDINARY_CODE_OUTCOME");
  assert.equal(lifecycle.head, hostHead);
  assert.equal(lifecycle.consumed.runnerMs, 4999);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "none");
  assert.equal(lifecycle.providerWait, undefined);
  assert.equal(engine.selectNextStage({ state: snapshot.state, queue: [lifecycle], now: new Date(now).toISOString() }).ok, false);
  await complete();
  assert.equal((await s.store.read()).ref, snapshot.ref, "a later reconciliation cannot charge again");
  assert.equal(s.state.posts, 1);
}

test("terminal ordinary coding with a skipped runnerless observer settles without a published result or retry", async (t) => {
  for (const conclusion of ["failure", "timed_out"])
    await t.test(conclusion, (child) => assertUnobservedOrdinaryCodeSettles(child, conclusion));
});

test("an authenticated truncated coding timeout settles partial usage without authorizing publication", async (t) => {
  const { s, worker, owner, packet } = await ordinaryCodingQuota(t);
  const receipt = { ...packet, runnerTimeout: true, receiptsTruncated: true };
  delete receipt.providerWait;
  s.inputs.api.readJobLog = async (id) => {
    assert.equal(id, "72");
    return require("../factory/stage-ticket-code.cjs").encodeCodeReceipt(receipt);
  };
  const input = { store: s.store, api: s.inputs.api, transport: worker, owner,
    codePublisher: { publishLifecycle: () => assert.fail("A timeout receipt must never authorize publication") } };
  const observed = await worker.readOutcome(input);
  assert.ok(observed.codeTimeoutProof, observed.reason);
  assert.equal(observed.codeProof, undefined);
  assert.equal(observed.codeWaitProof, undefined);
  assert.equal(transport().readCodeProof(observed.codeTimeoutProof, s.store), null);
  const proof = transport().readCodeTimeoutProof(observed.codeTimeoutProof, s.store);
  assert.equal(proof.unobservedFailure, false);
  const authenticated = { ...receipt };
  delete authenticated.observerJobId;
  assert.deepEqual(proof.result, authenticated);
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage(input);
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.reason, "STAGE_RETRY_SCHEDULED");
  assert.equal(lifecycle.stageFailure.errorCode, "CODE_RUNNER_TIMEOUT");
  assert.ok(Date.parse(lifecycle.nextEligibleAt) > s.clock.value);
  assert.equal(engine.selectNextStage({ state: snapshot.state, queue: [lifecycle], now: new Date(s.clock.value).toISOString() }).ok, false);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.inputTokens, 19);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(s.state.posts, 1);
});

async function codingWithheld(t) {
  const { s, worker, owner, running, packet } = await ordinaryCodingQuota(t);
  const runtime = require("./helpers/runtime-fixture.cjs");
  const { run } = running.runnerBudget.grants[owner.grantId];
  const usage = require("../factory/usage-receipts.cjs").normalizeUsage({
    event: runtime.result(23),
    scope: runtime.scope({ id: owner.grantId, lifecycleId: running.id, helperCoverage: "unknown",
      identity: { ...runtime.identity, runId: run.runId, runAttempt: run.runAttempt,
        workflowPath, workflowSha: hostHead, head: hostHead, jobId: "71" } }),
    seen: new Map(),
  });
  assert.equal(usage.kind, "final");
  assert.equal(usage.reportedComplete, true);
  const receipt = { ...packet, publicationHold: "HOLD_ORDINARY_CODE_PACKET_LIMIT", receipts: [
    { ...usage, values: usage.delta, accounting: "delta", observedAt: new Date(now + 6000).toISOString(),
      policyDigest: c.hash("fixture coding policy") },
  ] };
  delete receipt.providerWait;
  s.inputs.api.readJobLog = async id => {
    assert.equal(id, "72");
    const { observerJobId, ...body } = receipt;
    const raw = JSON.stringify(body);
    const wire = { version: 2, codec: "gzip", nonce: owner.dispatch.nonce, decodedBytes: Buffer.byteLength(raw),
      decodedDigest: c.hash(raw), payload: require("node:zlib").gzipSync(raw).toString("base64"), observerJobId };
    return require("../factory/stage-ticket-code.cjs").encodeCodeReceipt(wire);
  };
  const input = { store: s.store, api: s.inputs.api, transport: worker, owner,
    codePublisher: { publishLifecycle: () => assert.fail("A receipt-only coding result must never publish") } };
  return { s, worker, owner, running, input, receipt };
}

function assertWithheldUsage(lifecycle, grantId) {
  const grant = lifecycle.runnerBudget.grants[grantId];
  assert.equal(grant.tokenCoverage, "incomplete");
  assert.equal(Object.keys(grant.tokenEvents).length, 1);
  for (const key of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"])
    assert.equal(lifecycle.consumed[key], 23);
  assert.equal(lifecycle.stageFailure, undefined);
  assert.equal(lifecycle.providerWait, undefined);
}

test("receipt-only ordinary coding settles reported usage without publication or an automatic retry", async (t) => {
  const { s, worker, owner, input } = await codingWithheld(t);
  const observed = await worker.readOutcome(input);
  assert.ok(observed.codeWithheldProof, observed.reason);
  assert.equal(observed.codeProof, undefined);
  assert.equal(observed.codeTimeoutProof, undefined);
  assert.equal(transport().readCodeProof(observed.codeWithheldProof, s.store), null);
  const completed = await require("../factory/stage-completion.cjs").completeOwnedStage(input);
  assert.equal(completed.ok, true, completed.reason);
  assert.equal(completed.reason, "HOLD_ORDINARY_CODE_PACKET_LIMIT");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "HOLD_ORDINARY_CODE_OUTCOME");
  assert.equal(lifecycle.nextEligibleAt, null);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assertWithheldUsage(lifecycle, owner.grantId);
  assert.deepEqual(snapshot.state.activeTickets, {});
  const release = snapshot.state.mutations["stage-release:" + c.hash(owner.grantId)];
  const record = await s.store.readJson(release.path, snapshot.ref, release.digest);
  assert.equal(record.completion.outcome, "failed");
  assert.equal(record.completion.effectDigest, c.hash({ kind: "no-publication", head: lifecycle.head }));
  await require("../factory/stage-completion.cjs").completeOwnedStage(input);
  assert.equal((await s.store.read()).ref, snapshot.ref);
  assert.equal(s.state.posts, 1);
});

test("Stop retains the authenticated receipt-only usage without requeuing code", async (t) => {
  const { s, worker, owner, running } = await codingWithheld(t);
  const { completionId } = await stopReviewWithCompanion(s, owner, running);
  const settled = await require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage({
    store: s.store, api: s.inputs.api, runId: owner.runId, workflowSha: hostHead,
    repositoryId: String(repo.id), transport: worker,
  });
  assert.equal(settled.ok, true, settled.reason);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.nextEligibleAt, null);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assertWithheldUsage(lifecycle, owner.grantId);
  assert.equal(lifecycle.runnerBudget.grants[completionId].status, "unsent");
  assert.equal(s.state.posts, 1);
});

test("receipt-only accounting conflicts preserve the runner debit and previously verified usage", async (t) => {
  const { s, worker, owner, input, receipt } = await codingWithheld(t);
  const final = receipt.receipts[0];
  const values = { inputTokens: 19 };
  const prior = { ...final, eventId: c.hash("prior verified token event"), kind: "snapshot",
    values, delta: values, reportedComplete: false, complete: false, observedAt: new Date(now + 5000).toISOString() };
  const observed = await worker.readOutcome(input);
  assert.ok(observed.codeWithheldProof, observed.reason);
  const written = await s.store.mutateLifecycle({ expectedRef: observed.ref, id: owner.lifecycleId,
    mutationId: "fixture-prior-code-usage" }, ({ lifecycle }) => {
    const terminal = r.settleGrant({ lifecycle, grantId: owner.grantId, terminalEvidence: observed.evidence });
    assert.equal(terminal.settled, true);
    return { lifecycle: r.recordTokenReceipts({ lifecycle: terminal.lifecycle, grantId: owner.grantId, receipts: [prior] }) };
  });
  const priorEvents = written.lifecycle.runnerBudget.grants[owner.grantId].tokenEvents;
  const overflow = { inputTokens: Number.MAX_SAFE_INTEGER };
  receipt.receipts.unshift({ ...prior, eventId: c.hash("overflow fixture event"), values: overflow, delta: overflow });
  const result = await require("../factory/stage-completion.cjs").completeOwnedStage(input);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reason, "HOLD_ORDINARY_CODE_USAGE");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.nextEligibleAt, null);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.inputTokens, 19);
  assert.equal(lifecycle.consumed.outputTokens, 0);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.deepEqual(lifecycle.runnerBudget.grants[owner.grantId].tokenEvents, priorEvents);
  assert.deepEqual(snapshot.state.activeTickets, {});
});

test("receipt-only overflow preserves authenticated usage on runner overrun without freeing the owner", async (t) => {
  const { s, owner, running, input } = await codingWithheld(t);
  s.state.extraStageSeconds = 370;
  s.clock.value += 370000;
  const complete = () => require("../factory/stage-completion.cjs").completeOwnedStage(input);
  assert.equal((await complete()).reason, "HOLD_RUNNER_OVERRUN");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
  const grant = lifecycle.runnerBudget.grants[owner.grantId];
  assert.equal(grant.status, "overrun");
  assert.equal(grant.actualRunnerMs, 378998);
  assertWithheldUsage(lifecycle, owner.grantId);
  assert.deepEqual(lifecycle.approved, running.approved);
  assert.deepEqual(lifecycle.reserved, running.reserved);
  assert.deepEqual(snapshot.state.activeTickets[owner.lifecycleId], owner);
  assert.equal((await complete()).reason, "HOLD_RUNNER_OVERRUN");
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("terminal coding without exact allocated failure and runnerless skipped observer retains the outcome hold", async (t) => {
  const { s, worker, owner } = await ordinaryCodingQuota(t);
  s.state.runOverrides = { conclusion: "failure" };
  s.state.jobOverrides = { conclusion: "failure", runner_id: 17 };
  s.state.observerOverrides = { conclusion: "failure", runner_id: 18, steps: [] };
  const input = { store: s.store, api: s.inputs.api, owner };
  assert.equal((await worker.readOutcome(input)).reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  s.state.observerOverrides = { conclusion: "skipped", started_at: null, completed_at: null, runner_id: null, steps: [] };
  s.state.jobOverrides = { conclusion: "failure" };
  assert.equal((await worker.readOutcome(input)).reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  s.state.runOverrides = { conclusion: "cancelled" };
  s.state.jobOverrides = { conclusion: "cancelled", runner_id: 17 };
  assert.equal((await worker.readOutcome(input)).reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  assert.deepEqual((await s.store.read()).state.activeTickets[owner.lifecycleId], owner);
});

test("protected Stop reconciles interrupted ordinary code before it can produce an observer receipt", async (t) => {
  for (const [label, lostResponse, stageResult, observerResult, runnerMs] of [
    ["cancelled model, skipped observer", false, "cancelled", "skipped", 4999],
    ["successful model, failed observer", false, "success", "failure", 8998],
    ["lost dispatch response, cancelled model", true, "cancelled", "skipped", 4999],
  ]) await t.test(label, async (t) => {
    const { s, invoke, observerReads } = await stoppedCodingRun(t, { lostResponse, stageResult, observerResult });
    const stopped = await invoke(false);
    assert.equal(stopped.stopped, true);
    assert.deepEqual(stopped.terminalRunIds, [45]);
    const snapshot = await s.store.read();
    assert.equal(snapshot.state.stopped, true);
    assert.deepEqual(snapshot.state.activeTickets, {});
    assert.equal(snapshot.state.stageIntent, null);
    const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
    assert.equal(lifecycle.phase, "code");
    assert.equal(lifecycle.status, "queued");
    assert.equal(lifecycle.reason, "OWNER_STOP");
    assert.equal(lifecycle.providerWait, undefined);
    assert.equal(lifecycle.codeCheckpoint, undefined);
    assert.equal(lifecycle.consumed.runnerMs, runnerMs);
    assert.equal(lifecycle.consumed.inputTokens, 0);
    assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "none");
    assert.deepEqual(lifecycle.approved, s.ticket.approved);
    assert.equal(engine.selectNextStage({ state: snapshot.state, queue: [lifecycle], now: new Date(now).toISOString() }).reason, "FACTORY_STOPPED");
    assert.equal((await invoke(true)).resumed, true);
    assert.equal(observerReads(), 0);
    assert.equal(s.state.posts, 1);
  });
});

test("protected Stop keeps exact terminal unobserved coding failures held after Resume", async (t) => {
  for (const stageResult of ["failure", "timed_out"]) await t.test(stageResult, async (child) => {
    const { s, invoke, observerReads } = await stoppedCodingRun(child, {
      lostResponse: false, stageResult, observerResult: "skipped",
    });
    const stopped = await invoke(false);
    assert.equal(stopped.stopped, true);
    assert.deepEqual(stopped.terminalRunIds, [45]);
    const stoppedSnapshot = await s.store.read();
    assert.deepEqual(stoppedSnapshot.state.activeTickets, {});
    const { lifecycle: settled } = await s.store.load(s.ticket.id, stoppedSnapshot);
    assert.equal(settled.phase, "code");
    assert.equal(settled.reason, "OWNER_STOP");
    assert.equal(settled.status, "held-evidence");
    assert.equal(settled.nextEligibleAt, null);
    assert.equal(settled.consumed.runnerMs, 4999);
    assert.equal(settled.consumed.inputTokens, 0);
    assert.equal(settled.runnerBudget.grants[grantId].tokenCoverage, "none");
    assert.equal((await invoke(true)).resumed, true);
    const resumed = await s.store.read();
    const { lifecycle } = await s.store.load(s.ticket.id, resumed);
    assert.equal(engine.selectNextStage({ state: resumed.state, queue: [lifecycle], now: new Date(now).toISOString() }).ok, false);
    assert.equal(s.state.posts, 1);
    assert.equal(observerReads(), 0);
  });
});

test("protected Stop binds a lost-response coding overrun without freeing the owner or its companion", async t => {
  const { s, invoke, observerReads } = await stoppedCodingRun(t, {
    lostResponse: true, stageResult: "cancelled", observerResult: "skipped",
  });
  s.state.extraStageSeconds = 370;
  s.clock.value += 384000;
  const armed = await s.store.read();
  const intent = armed.state.stageIntent;
  const { lifecycle: pending } = await s.store.load(s.ticket.id, armed);
  const { entry, initial } = await stopReviewWithCompanion(s, intent, pending);

  const identity = s.state.runOverrides;
  s.state.runOverrides = { ...identity, actor: { id: 601 } };
  assert.equal((await invoke(false)).pendingDispatch, true);
  const rejected = await s.store.read();
  assert.deepEqual(rejected.state.stageIntent, intent);
  assert.deepEqual(rejected.state.activeTickets, {});
  assert.deepEqual(rejected.state.meteredCompletion, entry);
  s.state.runOverrides = identity;

  const stopped = await invoke(false);
  assert.equal(stopped.stopped, false);
  assert.equal(stopped.durableStop, true);
  assert.deepEqual(stopped.terminalRunIds, [45]);
  assert.equal(stopped.pendingStageRecovery, "HOLD_RUNNER_OVERRUN");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.equal(snapshot.state.stageIntent, null);
  assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], {
    lifecycleId: s.ticket.id, grantId, runId: "45", runAttempt: 1, dispatch: intent.dispatch,
  });
  assert.deepEqual(snapshot.state.meteredCompletion, entry);
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  const overrun = lifecycle.runnerBudget.grants[grantId];
  assert.equal(lifecycle.status, "running");
  assert.equal(overrun.status, "overrun");
  assert.equal(overrun.actualRunnerMs, 374999);
  assert.equal(overrun.tokenCoverage, "none");
  assert.equal(lifecycle.providerWait, undefined);
  assert.deepEqual(lifecycle.approved, initial.approved);
  assert.deepEqual(lifecycle.consumed, initial.consumed);
  assert.deepEqual(lifecycle.reserved, initial.reserved);
  const mutation = snapshot.state.mutations["stage-code-overrun:" + c.hash(grantId)];
  const receipt = await s.store.readJson(mutation.path, snapshot.ref, mutation.digest);
  assert.equal(receipt.interruption.runId, "45");
  assert.equal(receipt.interruption.dispatchDigest, c.hash(intent.dispatch));
  assert.equal(receipt.lifecycle.runnerBudget.grants[grantId].actualRunnerMs, 374999);
  assert.equal((await invoke(false)).pendingStageRecovery, "HOLD_RUNNER_OVERRUN");
  assert.deepEqual((await s.store.read()).state, snapshot.state);
  await assert.rejects(invoke(true), /worker slot still needs terminal reconciliation/);
  assert.equal(observerReads(), 0);
  assert.equal(s.state.posts, 1);
});

test("an authenticated coding quota receipt does not free an overrun grant", async t => {
  const { s, worker, owner, running } = await ordinaryCodingQuota(t);
  s.state.extraStageSeconds = 370;
  s.clock.value += 370000;
  const complete = () => require("../factory/stage-completion.cjs").completeOwnedStage({
    store: s.store, api: s.inputs.api, transport: worker, owner,
  });
  assert.equal((await complete()).reason, "HOLD_RUNNER_OVERRUN");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(running.id, snapshot);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].status, "overrun");
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].actualRunnerMs, 378998);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "incomplete");
  assert.equal(lifecycle.consumed.inputTokens, 19);
  assert.deepEqual(lifecycle.approved, running.approved);
  assert.deepEqual(lifecycle.reserved, running.reserved);
  assert.deepEqual(snapshot.state.activeTickets[running.id], owner);
  assert.equal(lifecycle.providerWait, undefined);
  assert.equal((await complete()).reason, "HOLD_RUNNER_OVERRUN");
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("the provider reset cannot renew an exhausted coding allowance", async t => {
  const { timeoutMinutes, cleanupMs } = job("stage");
  const startBudget = 2 * (timeoutMinutes * 60000 + cleanupMs) + 721998 + 200000;
  const { s, worker, owner, running, reset } = await ordinaryCodingQuota(t, { totalRunnerMs: startBudget });
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: s.store, api: s.inputs.api, transport: worker, owner,
  });
  assert.equal(settled.ok, true, settled.reason);
  s.clock.value = reset;
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(running.id, snapshot);
  assert.equal(lifecycle.approved.runnerMs, startBudget);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(r.available(lifecycle, "code"), r.stageRunnerMs(lifecycle, "code") - 8998);
  const next = engine.selectNextStage({ state: snapshot.state, queue: [lifecycle], now: new Date(reset).toISOString() });
  assert.equal(next.reason, "NO_ELIGIBLE_STAGE");
  assert.equal(s.state.posts, 1);
});

test("dispatch preflight leaves the ledger untouched and rejects an invalid host or paid controls", async () => {
  const s = await setup();
  const adapter = s.create();
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  const grant = lifecycle.runnerBudget.grants[grantId];
  const preflight = (changes = {}) =>
    adapter.preflight({ ...s.inputs, lifecycle, grant, ...changes });
  assert.equal((await preflight()).ok, true);
  assert.equal(
    (
      await preflight({
        grant: { ...grant, identity: { ...grant.identity, workflowSha: "d".repeat(40) } },
      })
    ).ok,
    false
  );
  assert.equal(
    (await preflight({ services: { ...s.inputs.services, additionalSpendUsd: 10 } })).reason,
    "PAID_PATH_FORBIDDEN"
  );
  assert.equal(s.state.posts, 0);
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("a full code capability cannot preflight a held continuation with an expired scoped permit", async (t) => {
  const s = await setup({ witnessed: true, ordinaryCode: true, head: hostHead });
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  const authority = require("../factory/runtime-authority.cjs");
  t.mock.method(authority, "installedRoleCapability", () => ({ version: 2 }));
  t.mock.method(require("../factory/pilot-stage.cjs"), "firstPassStage", () => null);
  const worker = s.create();
  const args = { ...s.inputs, state: snapshot.state, lifecycle, grant: lifecycle.runnerBudget.grants[grantId] };
  assert.equal((await worker.preflight(args)).ok, true);
  assert.equal((await worker.preflight({
    ...args, lifecycle: { ...lifecycle, reason: "PILOT_CODE_CONTINUATION" },
  })).reason, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(s.state.posts, 0);
});

test("two protected senders of one durable claim produce exactly one dispatch", async () => {
  const s = await setup();
  const adapter = s.create();
  const outcomes = await Promise.all([adapter.dispatch(s.inputs), adapter.dispatch(s.inputs)]);
  assert.equal(s.state.posts, 1);
  assert.equal(outcomes.filter(({ ok }) => ok).length, 1);
  const view = await s.store.read();
  const owner = view.state.activeTickets[s.ticket.id];
  assert.equal(owner.runId, "45");
  assert.equal(owner.dispatch.workflowId, "12");
  assert.equal(view.state.stageIntent, null);
});

test("read-after-dispatch accepts the exact stage once its title and actor are visible", async () => {
  const s = await setup();
  let reads = 0;
  s.state.onAttempt = async () => {
    reads++;
    s.state.runOverrides = reads === 1 ? { display_title: null, triggering_actor: null } : {};
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.state.posts, 1);
  assert.equal(reads, 2);
  assert.equal((await s.store.read()).state.activeTickets[s.ticket.id].runId, "45");
});

test("read-after-dispatch never adopts a different actor or sends a second request", async () => {
  const s = await setup();
  let reads = 0;
  s.state.onAttempt = async () => {
    s.state.runOverrides = ++reads === 1 ? { actor: { id: 602 }, triggering_actor: null } : {};
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.reason, "HOLD_STAGE_RUN_PROVENANCE");
  assert.equal(reads, 1);
  assert.equal(s.state.posts, 1);
  assert.ok((await s.store.read()).state.stageIntent.dispatch);
});

test("read-after-dispatch honors Stop arriving between two exact attempt reads", async () => {
  const s = await setup();
  let reads = 0;
  s.state.onAttempt = async () => {
    if (++reads === 1) throw Object.assign(Error("not visible"), { status: 404 });
    const saved = await s.store.read();
    await s.store.save({ ...saved.state, stopped: true }, {}, saved.ref);
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.reason, "FACTORY_STOPPED");
  assert.equal(s.state.posts, 1);
  assert.equal(reads, 2);
  const view = await s.store.read();
  assert.ok(view.state.stageIntent.dispatch);
  assert.deepEqual(view.state.activeTickets, {});
});

test("read-after-dispatch gives up on an incomplete first attempt without losing the claim", async () => {
  const s = await setup();
  let reads = 0;
  s.state.onAttempt = async () => {
    reads++;
    s.state.runOverrides = { display_title: "Factory lifecycle stage" };
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.reason, "HOLD_STAGE_RUN_PROVENANCE");
  assert.equal(reads, 4);
  assert.equal(s.state.posts, 1);
  const view = await s.store.read();
  assert.ok(view.state.stageIntent.dispatch);
  assert.deepEqual(view.state.activeTickets, {});
});

test("read-after-dispatch never waits through contradictory branch, path, time or repository evidence", async () => {
  for (const bad of [
    { head_branch: "main" },
    { path: "other.yml" },
    { created_at: "2020-01-01T00:00:00.000Z" },
    { repository: { ...repo, private: true } },
  ]) {
    const s = await setup();
    let reads = 0;
    s.state.onAttempt = async () => {
      s.state.runOverrides = ++reads === 1 ? { ...bad, display_title: null } : {};
    };
    const result = await s.create().dispatch(s.inputs);
    assert.equal(result.reason, "HOLD_STAGE_RUN_PROVENANCE");
    assert.equal(reads, 1);
    assert.equal(s.state.posts, 1);
    assert.ok((await s.store.read()).state.stageIntent.dispatch);
  }
});

test("a delayed scoped triage holds before arming when the remaining window cannot cover the grant", async () => {
  const s = await setup({ phase: "triage", witnessed: true, head: hostHead });
  const env = { ...s.inputs.env, FACTORY_ORDINARY_PICKUP_ENABLED: "false", FACTORY_ORDINARY_PILOT_ISSUE: JSON.stringify({
    version: 1, predecessor: 9, successor: s.ticket.issue, predecessorCriteriaHash: c.hash("predecessor"),
    successorCriteriaHash: s.ticket.criteriaHash,
    prior: { grantIds: ["historical-grant"], grantsDigest: c.hash("grants"), runnerMs: 1, capMs: 2 },
    expiresAt: new Date(s.clock.value + 1000).toISOString(),
  }) };
  const before = await s.store.read();
  assert.equal((await s.create().dispatch({ ...s.inputs, env })).reason, "HOLD_SUPERVISION_WINDOW");
  assert.equal(s.state.posts, 0);
  assert.equal((await s.store.read()).ref, before.ref);
});

test("admitting another issue during the armed send and attempt lookup cannot strand a protected dispatch", async () => {
  const s = await setup();
  let rulesetReads = 0;
  s.state.onRuleset = async () => {
    if (++rulesetReads === 2)
      await f.admit(s.store, f.lifecycle("issue:11"), "intake-while-send-armed");
  };
  s.state.onAttempt = async () => {
    delete s.state.onAttempt;
    await f.admit(s.store, f.lifecycle("issue:12"), "intake-while-reading-attempt");
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.ok, true, result.reason);
  assert.equal(s.state.posts, 1);
  const view = await s.store.read();
  assert.equal(view.state.activeTickets[s.ticket.id].runId, "45");
  assert.equal(view.state.stageIntent, null);
});

test("a missing dispatch response stays held and permits read-only adoption of the exact run", async () => {
  const s = await setup();
  const adapter = s.create();
  s.state.response = null;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  assert.equal(s.state.posts, 1);
  s.state.runOverrides = { actor: { id: 601 } };
  const recover = () => adapter.reconcile({ ...s.inputs, runId: "45" });
  assert.equal((await recover()).reason, "HOLD_STAGE_RUN_PROVENANCE");
  s.state.runOverrides = {};
  assert.equal((await recover()).ok, true);
  assert.equal(s.state.posts, 1);
});

test("wrong workflow revision, missing installed authority and paid controls never dispatch", async () => {
  const s = await setup();
  const adapter = s.create();
  const blocked = await transport()
    .createStageTransport({ now: () => now })
    .dispatch(s.inputs);
  assert.equal(blocked.reason, "HOLD_STAGE_WORKFLOW_AUTHORITY");
  const legacy = await adapter.dispatch({
    ...s.inputs,
    env: { ...s.inputs.env, FACTORY_LIFECYCLE_MODE: "legacy" },
  });
  assert.equal(legacy.reason, "HOLD_STAGE_MODE");
  s.state.repositoryPrivate = true;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "PAID_PATH_FORBIDDEN");
  s.state.repositoryPrivate = false;
  s.state.branch = workflowBlob;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_WORKFLOW_PROVENANCE");
  s.state.branch = hostHead;
  s.state.bypass = [{ actor_id: 600, actor_type: "Integration" }];
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_WORKFLOW_PROVENANCE");
  s.state.bypass = [];
  assert.equal(
    (
      await adapter.dispatch({
        ...s.inputs,
        services: { ...s.inputs.services, additionalSpendUsd: 1 },
      })
    ).ok,
    false
  );
  assert.equal(s.state.posts, 0);
  assert.equal((await s.store.read()).state.stageIntent.dispatch, undefined);
});

test("terminal accounting verifies host SHA separately from candidate SHA and refuses stale jobs", async () => {
  const s = await setup();
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  const inspect = () => adapter.readTerminal({ store: s.store, api: s.inputs.api, owner });
  assert.equal((await inspect()).ok, false);
  s.state.terminal = true;
  const proof = await inspect();
  assert.equal(proof.ok, true);
  assert.equal(proof.evidence.run.head, s.ticket.head);
  assert.equal(proof.evidence.jobs[0].head, s.ticket.head);
  assert.equal(proof.evidence.jobs[0].jobId, "71");
  s.state.jobOverrides = { head_sha: s.ticket.head };
  assert.equal((await inspect()).reason, "HOLD_STAGE_JOB_ROSTER");
  s.state.jobOverrides = { run_attempt: 2 };
  assert.equal((await inspect()).reason, "HOLD_STAGE_JOB_ROSTER");
  // GitHub terminal accounting says nothing about stage outcome or side effects.
  assert.equal(proof.outcome, undefined);
});

test("the child must wait for exact ledger ownership and fresh cost evidence before starting", async () => {
  const s = await setup();
  const adapter = s.create();
  const { env, services, store, api } = s.inputs;
  const child = {
    ...env,
    FACTORY_LIFECYCLE_MODE: "runner-time",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: repo.full_name + "/" + workflowPath + "@refs/tags/" + tag,
    GITHUB_REF: "refs/tags/" + tag,
    GITHUB_WORKFLOW_SHA: hostHead,
    GITHUB_SHA: hostHead,
    GITHUB_RUN_ID: "45",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "600",
  };
  const inputs = { grant_id: grantId, controller_sha: hostHead, nonce: "d".repeat(64) };
  const gate = (changes = {}) =>
    adapter.authorize({ store, api, env: child, services, inputs, ...changes });
  assert.equal((await gate()).ok, false);
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  inputs.nonce = owner.dispatch.nonce;
  const unavailable = await transport()
    .createStageTransport({ now: () => now })
    .authorize({
      store,
      api,
      env: child,
      services,
      inputs,
    });
  assert.equal(unavailable.reason, "HOLD_STAGE_WORKFLOW_AUTHORITY");
  assert.deepEqual(await gate(), {
    ok: true,
    lifecycleId: s.ticket.id,
    grantId,
    head: s.ticket.head,
    phase: "code",
    ownership: require("../factory/stage-dispatch-contract.cjs").boundStageFingerprint(
      await store.read(),
      s.ticket.id
    ),
  });
  assert.equal((await gate({ env: { ...child, GITHUB_RUN_ATTEMPT: "2" } })).ok, false);
  assert.equal((await gate({ env: { ...child, GITHUB_REF: "refs/heads/main" } })).ok, false);
  assert.equal((await gate({ inputs: { ...inputs, nonce: "d".repeat(64) } })).ok, false);
  assert.equal(
    (await gate({ services: { ...services, validUntil: new Date(now).toISOString() } })).ok,
    false
  );
  const snapshot = await store.read();
  await store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  assert.equal((await gate()).reason, "FACTORY_STOPPED");
});

test("a stopped pending dispatch is inspectable without binding or releasing it", async () => {
  const s = await setup();
  const adapter = s.create();
  s.state.response = null;
  await adapter.dispatch(s.inputs);
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  s.state.terminal = true;
  const inspected = await adapter.inspectPending({ ...s.inputs, runId: "45" });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.terminal, true);
  assert.equal(inspected.stopped, true);
  assert.equal((await adapter.reconcile({ ...s.inputs, runId: "45" })).reason, "FACTORY_STOPPED");
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
  assert.ok((await s.store.read()).state.stageIntent.dispatch);
});

test("a stop recorded during final tag verification blocks the outgoing send", async () => {
  const s = await setup();
  let observed = 0;
  s.state.onRuleset = async () => {
    if (++observed !== 2) return;
    const latest = await s.store.read();
    await s.store.save({ ...latest.state, stopped: true }, {}, latest.ref);
  };
  const result = await s.create().dispatch(s.inputs);
  assert.equal(result.reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  assert.equal(s.state.posts, 0);
  const view = await s.store.read();
  assert.equal(view.state.stopped, true);
  assert.ok(view.state.stageIntent.dispatch);
});

test("the real worker entry emits only a typed hold if protected stage inputs are malformed", async (t) => {
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "factory-stage-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const event = path.join(dir, "event.json");
  fs.writeFileSync(event, JSON.stringify({ inputs: {} }));
  await assert.rejects(
    () =>
      require("../factory/worker.cjs").main({
        FACTORY_OPERATION: "authorize-lifecycle-stage",
        GITHUB_TOKEN: "fixture-only-github-token",
        GITHUB_EVENT_PATH: event,
        FACTORY_ZERO_COST_POLICY: "synthetic-private-invalid-json",
      }),
    { message: "HOLD_STAGE_INPUT_UNAVAILABLE" }
  );
});

test("a successful GitHub run alone cannot advance an owned production stage", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  s.state.observerOverrides = { steps: [] };
  const result = await require("../factory/stage-completion.cjs").completeOwnedStage({
    ...s.inputs,
    owner,
    transport: adapter,
    outcome: "passed",
    effectsReconciled: true,
  });
  assert.equal(result.reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], owner);
  await assert.rejects(
    () =>
      s.store.mutateLifecycle(
        {
          expectedRef: snapshot.ref,
          id: s.ticket.id,
          mutationId: "no-completion-receipt",
        },
        ({ lifecycle }) => ({ lifecycle: { ...lifecycle, status: "queued" }, activeTickets: {} })
      ),
    /requires its protected completion receipt/
  );
});

test("the exact protected result witness releases review to rework and journals both proofs", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  s.state.outcome = "rework";
  const complete = () =>
    require("../factory/stage-completion.cjs").completeOwnedStage({
      ...s.inputs,
      owner,
      transport: adapter,
    });
  s.state.observerOverrides = {
    steps: ["passed", "rework", "failed"].map((outcome, i) => ({
      name: "Factory result " + outcome,
      number: i + 2,
      status: "completed",
      conclusion: outcome === "rework" ? "success" : "skipped",
      started_at: "2026-11-29T08:00:06Z",
      completed_at: "2026-11-29T08:00:08Z",
    })),
  };
  assert.equal((await complete()).reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  s.state.observerOverrides = {};
  const result = await complete();
  assert.equal(result.ok, true);
  assert.equal(result.lifecycle.phase, "code");
  assert.equal(result.lifecycle.status, "queued");
  assert.equal(result.lifecycle.consumed.runnerMs > 0, true);
  assert.deepEqual(result.lifecycle.approved, s.ticket.approved);
  assert.equal(result.lifecycle.id, s.ticket.id);
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets, {});
  const entry = snapshot.state.mutations["stage-release:" + c.hash(grantId)];
  const receipt = await s.store.readJson(entry.path, snapshot.ref, entry.digest);
  assert.equal(receipt.completion.outcome, "rework");
  assert.equal(receipt.completion.runId, "45");
  assert.match(receipt.completion.effectDigest, c.DIGEST);
  assert.match(receipt.completion.outcomeDigest, c.DIGEST);
  assert.equal((await complete()).reason, "HOLD_STAGE_OWNER");
});

test("code timing settles while publication is missing and retains the worker slot", async () => {
  const s = await setup({ witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  const result = await require("../factory/stage-completion.cjs").completeOwnedStage({
    ...s.inputs,
    owner,
    transport: adapter,
  });
  assert.equal(result.reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], owner);
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "settled");
  assert.equal(lifecycle.phase, "code");
});

const completionEnvironment = {
  GITHUB_REPOSITORY: repo.full_name,
  GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF:
    repo.full_name + "/.github/workflows/factory-lifecycle-completion.yml@refs/heads/main",
  GITHUB_WORKFLOW_SHA: hostHead,
  GITHUB_SHA: hostHead,
  GITHUB_EVENT_NAME: "workflow_run",
  FACTORY_LIFECYCLE_MODE: "runner-time",
};
const completionEvent = {
  action: "completed",
  repository: repo,
  workflow_run: {
    id: 45,
    run_attempt: 1,
    event: "workflow_dispatch",
    path: workflowPath,
    head_sha: hostHead,
    head_branch: tag,
    repository: repo,
    head_repository: repo,
  },
};
const completionListener =
  (s, worker) =>
  (overrides = {}) =>
    require("../factory/stage-completion-cli.cjs").handleCompletion({
      ...s.inputs,
      env: completionEnvironment,
      event: completionEvent,
      transport: worker,
      ...overrides,
    });

test("the protected completion listener can adopt and settle an exact lost-response run", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const worker = s.create();
  s.state.response = null;
  assert.equal((await worker.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  s.state.terminal = true;
  const listen = completionListener(s, worker);
  const env = completionEnvironment;
  const event = completionEvent;
  assert.equal((await listen({ env: { ...env, GITHUB_REF: "refs/heads/synthetic" } })).ok, false);
  assert.equal(
    (await listen({ event: { ...event, workflow_run: { ...event.workflow_run, run_attempt: 2 } } }))
      .ok,
    false
  );
  s.state.terminal = false;
  assert.equal((await listen()).reason, "HOLD_STAGE_RUN_PENDING");
  assert.equal((await s.store.read()).state.stageIntent.grantId, grantId);
  s.state.terminal = true;
  const result = await listen();
  assert.equal(result.ok, true);
  assert.equal(result.phase, "merge");
  assert.equal(s.state.posts, 1);
  assert.equal((await listen()).reason, "HOLD_STAGE_OWNER");
});

test("a stopped lost-response triage run settles exact cancelled time without acquiring a worker slot", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  const stopped = await s.store.read();
  const finish = completionListener(s, adapter);
  assert.equal((await finish()).ok, false);
  s.state.terminal = true;
  s.state.runOverrides = { conclusion: "cancelled", triggering_actor: { id: 999 } };
  assert.equal((await finish()).ok, false);
  s.state.runOverrides = { conclusion: "cancelled" };
  s.state.jobOverrides = { conclusion: "cancelled", completed_at: null };
  assert.equal((await finish()).ok, false);
  assert.deepEqual(await s.store.read(), stopped);

  s.state.jobOverrides = { conclusion: "cancelled" };
  s.state.observerOverrides = {
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    runner_id: null,
    steps: [],
  };
  const result = await finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reason, "OWNER_STOP");
  assert.equal(result.phase, "triage");
  const after = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, after);
  assert.equal(after.state.stopped, true);
  assert.equal(after.state.stageIntent, null);
  assert.deepEqual(after.state.activeTickets, {});
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.consumed.runnerMs, 4999);
  assert.deepEqual(lifecycle.approved, s.ticket.approved);
  assert.equal(lifecycle.runnerBudget.grants[grantId].run.runId, "45");
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "settled");
  assert.equal(s.state.posts, 1);
  assert.equal((await finish()).reason, "HOLD_STAGE_OWNER");
  assert.equal((await s.store.read()).ref, after.ref);
});

test("a stopped armed run needs the approved read-only workflow and cannot use a fabricated recovery receipt", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  const stopped = await s.store.read();
  s.state.terminal = true;
  const { createStageTransport } = transport();
  assert.equal((await completionListener(s, createStageTransport())()).ok, false);
  assert.equal(
    (
      await completionListener(
        s,
        adapter
      )({
        event: {
          ...completionEvent,
          workflow_run: {
            ...completionEvent.workflow_run,
            head_sha: "d".repeat(40),
            head_branch: "factory-stage-" + "d".repeat(40),
          },
        },
      })
    ).ok,
    false
  );
  await assert.rejects(
    async () => s.store.recordStoppedStage({ evidence: { runId: "45" } }),
    /Unverified stopped stage/
  );
  assert.equal((await s.store.read()).ref, stopped.ref);
  assert.equal(s.state.posts, 1);
});

test("missing read-only workflow proof preserves stopped bound runner time without releasing the slot", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  s.state.terminal = true;
  const api = {
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/contents/" + workflowPath + "?ref=" + hostHead)
        throw Error("Workflow blob temporarily unavailable");
      return s.inputs.api.request(method, path, body);
    },
  };
  assert.equal((await completionListener(s, adapter)({ api })).reason, "FACTORY_STOPPED");
  const after = await s.store.read();
  assert.deepEqual(after.state.activeTickets[s.ticket.id], owner);
  const { lifecycle } = await s.store.load(s.ticket.id, after);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "settled");
  assert.equal(lifecycle.consumed.runnerMs, 8998);
});

test("a stopped interruption cannot trigger pickup even if the owner resumes immediately", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  assert.equal((await adapter.dispatch(s.inputs)).ok, true);
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  s.state.terminal = true;
  const record = s.store.recordStoppedStage.bind(s.store);
  s.store.recordStoppedStage = async (proof) => {
    const result = await record(proof);
    const resumed = await s.store.read();
    await s.store.save({ ...resumed.state, stopped: false }, {}, resumed.ref);
    return result;
  };
  let queueReads = 0;
  const api = {
    async request(method, path, body) {
      if (path.startsWith(ROOT + "/issues?")) {
        queueReads++;
        return [];
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const result = await require("../factory/stage-pickup.cjs").continueAfterStage({
    ...s.inputs,
    api,
    env: {
      ...s.inputs.env,
      ...completionEnvironment,
      GITHUB_RUN_ATTEMPT: "1",
      FACTORY_ENABLED: "true",
      FACTORY_AUTOMATION_ENABLED: "true",
    },
    event: completionEvent,
    transport: adapter,
    now: () => now,
  });
  assert.equal(result.ok, true);
  assert.equal(result.interrupted, true);
  assert.equal(result.nextDispatched, undefined);
  assert.equal(queueReads, 0);
  assert.equal(s.state.posts, 1);
});

test("owner stop can find, cancel and settle an exact lost-response triage run without a webhook", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const routes = [];
  const attemptPath = ROOT + "/actions/runs/45/attempts/1";
  const api = {
    async request(method, path, body) {
      routes.push([method, path]);
      if (method === "GET" && path.startsWith(ROOT + "/actions/workflows/12/runs?")) {
        const query = new URL("https://api.github.com" + path).searchParams;
        assert.equal(query.get("head_sha"), hostHead);
        assert.equal(query.get("event"), "workflow_dispatch");
        const raw = await s.inputs.api.request("GET", attemptPath);
        return {
          total_count: 2,
          workflow_runs: [{ ...raw, id: 92, display_title: "Other run" }, raw],
        };
      }
      if (method === "GET" && path === ROOT + "/actions/runs/45")
        return s.inputs.api.request("GET", attemptPath);
      if (method === "POST" && path === ROOT + "/actions/runs/45/cancel") {
        assert.equal((await s.store.read()).state.stopped, true);
        s.state.terminal = true;
        s.state.runOverrides = { conclusion: "cancelled" };
        s.state.jobOverrides = { conclusion: "cancelled" };
        s.state.observerOverrides = {
          conclusion: "skipped",
          started_at: null,
          completed_at: null,
          runner_id: null,
          steps: [],
        };
        return {};
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const { controlV3 } = require("../factory/stop-v3.cjs");
  let tick = 0;
  const stopped = await controlV3({
    api,
    store: s.store,
    snapshot: await s.store.read(),
    execute: true,
    resume: false,
    clock: () => tick,
    sleep: async (ms) => {
      tick += ms;
    },
    started: 0,
    activeWorkflows: [],
    stageTransport: adapter,
  });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.pendingDispatch, undefined);
  assert.deepEqual(stopped.terminalRunIds, [45]);
  assert.deepEqual(
    routes.filter(([method]) => method === "POST"),
    [["POST", ROOT + "/actions/runs/45/cancel"]]
  );
  assert.equal((await s.store.load(s.ticket.id)).lifecycle.consumed.runnerMs, 4999);
  assert.equal(s.state.posts, 1);
});

test("owner stop settles already-bound terminal triage when the completion event is missing", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  assert.equal((await adapter.dispatch(s.inputs)).ok, true);
  s.state.terminal = true;
  const { controlV3 } = require("../factory/stop-v3.cjs");
  const invokeStop = async (resume) =>
    controlV3({
      ...s.inputs,
      snapshot: await s.store.read(),
      execute: true,
      resume,
      clock: () => 0,
      sleep: async () => assert.fail("No polling delay expected for a terminal worker"),
      started: 0,
      activeWorkflows: [],
      stageTransport: adapter,
    });
  const result = await invokeStop(false);
  assert.equal(result.stopped, true);
  assert.deepEqual(result.terminalRunIds, [45]);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.phase, "triage");
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal((await invokeStop(true)).resumed, true);
  assert.deepEqual((await s.store.load(s.ticket.id)).lifecycle, lifecycle);
});

test("armed dispatch inventory retains the slot on incomplete, empty or ambiguous listings", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  await adapter.dispatch(s.inputs);
  const before = await s.store.read();
  const raw = await s.inputs.api.request("GET", ROOT + "/actions/runs/45/attempts/1");
  for (const [page, reason] of [
    [{ total_count: 0, workflow_runs: [] }, "HOLD_STAGE_DISPATCH_UNCONFIRMED"],
    [{ total_count: 3, workflow_runs: [raw] }, "HOLD_STAGE_INVENTORY_INCOMPLETE"],
    [{ total_count: 2, workflow_runs: [raw, { ...raw, id: 46 }] }, "HOLD_STAGE_DISPATCH_AMBIGUOUS"],
  ]) {
    const api = {
      async request(method, path) {
        assert.equal(method, "GET");
        assert.match(path, /\/actions\/workflows\/12\/runs\?/);
        return page;
      },
    };
    assert.equal(
      (await adapter.findPendingAttempt({ store: s.store, api, grantId })).reason,
      reason
    );
  }
  assert.equal((await s.store.read()).ref, before.ref);
  assert.equal(s.state.posts, 1);
});

async function quotaReview(s, owner, resetsAt, alterations = {}, role = "review") {
  const fixture = require("./helpers/runtime-fixture.cjs");
  const { createRuntime } = require("../factory/model-runtime.cjs");
  const { env, services } = fixture.cost();
  const policy = fixture.toolPolicy(role);
  const { lifecycle } = await s.store.load(s.ticket.id);
  return createRuntime({
    env,
    services,
    capability: fixture.capability(),
    now: () => now,
    onStructuredOutput: async () => {},
    sessionIdFactory: () => fixture.sessionId,
    query: async function* () {
      s.state.modelCalls = (s.state.modelCalls || 0) + 1;
      yield {
        type: "rate_limit_event",
        session_id: fixture.sessionId,
        rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt },
      };
    },
  }).runIncludedStage({
    role,
    toolPolicy: policy,
    prompt: "Run deterministic fixture",
    onReceipt: async () => {},
    grant: {
      ...fixture.grant(role, policy),
      reserved: fixture.resources(job("stage").timeoutMinutes * 60_000),
      id: owner.grantId,
      lifecycleId: lifecycle.id,
      policyId: lifecycle.policyId,
      acceptanceDigest: lifecycle.criteriaHash,
      head: lifecycle.head,
      identity: {
        workflowPath,
        workflowSha: hostHead,
        runId: owner.runId,
        runAttempt: 1,
        jobId: "71",
        head: lifecycle.head,
      },
      ...alterations,
    },
  });
}

async function codeRecoveryFixture(
  t,
  { corrupt = false, forged = false, known = true, realCheckout = false, sourceJob = "71", sourceCap } = {}
) {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const fixture = require("./helpers/runtime-fixture.cjs");
  const { createCheckpointStore } = require("../factory/checkpoint.cjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "factory-stage-checkpoint-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const checkout = path.join(folder, "checkout");
  const git = (...args) =>
    require("node:child_process")
      .execFileSync(
        "git",
        ["-c", "user.name=Factory Fixture", "-c", "user.email=fixture@example.invalid", ...args],
        { cwd: checkout, encoding: "utf8" }
      )
      .trim();
  let head;
  if (realCheckout) {
    fs.mkdirSync(checkout);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "Accepted fixture base");
    head = git("rev-parse", "HEAD");
  }
  const s = await setup({ witnessed: true, head });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  const policy = fixture.toolPolicy("code");
  const latest = async () => (await s.store.load(s.ticket.id)).lifecycle;
  const makeGrant = (attempt, jobId = "71") => ({
    ...fixture.grant("code", policy),
    reserved: fixture.resources(job("stage").timeoutMinutes * 60_000),
    id: attempt.grantId,
    lifecycleId: s.ticket.id,
    head: s.ticket.head,
    policyId: s.ticket.policyId,
    acceptanceDigest: s.ticket.criteriaHash,
    identity: {
      workflowPath,
      workflowSha: hostHead,
      runId: attempt.runId,
      runAttempt: attempt.runAttempt,
      jobId,
      head: s.ticket.head,
    },
  });
  const origin = path.join(folder, "old-runner"),
    retained = path.join(folder, "new-runner");
  fs.mkdirSync(origin);
  fs.mkdirSync(retained);
  const scan = async () => ({ clean: true });
  const storage = createCheckpointStore({ directory: origin, toolPolicy: policy, scan });
  const patch = [{ path: "src/recovery.ts", mode: "100644", content: "export const n = 17;\n" }];
  const input = {
    grant: { ...makeGrant(owner, sourceJob), ...(sourceCap ? { claudeUsageMicroUsd: sourceCap } : {}) },
    base: s.ticket.head,
    head: s.ticket.head,
    patch,
    testEvidence: [],
    results: { status: "incomplete" },
  };
  const ref = await storage.saveCheckpoint(input);
  const proof = await storage.saveCheckpointEvidence(input);
  fs.copyFileSync(storage.pathFor(ref.digest), path.join(retained, ref.digest + ".json"));
  if (corrupt) fs.appendFileSync(path.join(retained, ref.digest + ".json"), "tampered");
  const reset = now + 3600000;
  const outcome = await quotaReview(s, owner, known ? reset / 1000 : undefined, {}, "code");
  s.state.terminal = true;
  s.state.outcome = "failed";
  const waited = await completionListener(
    s,
    worker
  )({
    providerOutcome: outcome,
    checkpointProof: forged ? structuredClone(proof) : proof,
  });
  assert.equal(waited.status, "waiting-provider", waited.reason);
  const waiting = await latest();
  const releaseId = "stage-release:" + c.hash(owner.grantId);
  if (!known) {
    const args = ["--scope", "seven_day", "--wait", releaseId, "--execute"];
    assert.equal((await ownerQuotaCommand(s).run(args)).ok, true);
  }
  s.clock.value = reset;
  const snapshot = await s.store.read();
  const release = snapshot.state.mutations[releaseId];
  const receipt = await s.store.readJson(release.path, snapshot.ref, release.digest);
  const selection = engine.selectNextStage({
    state: snapshot.state,
    queue: [await latest()],
    now: new Date(reset).toISOString(),
  });
  const nextId = "resume-code-checkpoint";
  const claim = await engine.claimStage({
    store: s.store,
    selection,
    expectedRef: snapshot.ref,
    grantId: nextId,
    now: reset,
    identity: { workflowPath, workflowSha: hostHead, head: s.ticket.head, requestKey: nextId },
  });
  assert.equal(claim.ok, true, claim.reason);
  s.state.runId = 46;
  s.state.response = { workflow_run_id: 46 };
  s.state.terminal = false;
  const next = await worker.dispatch({ ...s.inputs, grantId: nextId });
  assert.equal(next.ok, true, next.reason);
  return {
    s,
    waiting,
    latest,
    receipt,
    ref,
    policy,
    patch,
    checkout,
    git,
    grant: makeGrant(next.owner, "73"),
    checkpointStore: createCheckpointStore({ directory: retained, toolPolicy: policy, scan }),
  };
}

test("a settled code quota wait carries an exact scanned checkpoint into the next protected grant", async (t) => {
  const state = await codeRecoveryFixture(t, { realCheckout: true });
  const fs = require("node:fs"),
    path = require("node:path");
  const file = path.join(state.checkout, state.patch[0].path);
  const { createCodeRecovery } = require("../factory/stage-checkpoint.cjs");
  const { createRuntime } = require("../factory/model-runtime.cjs");
  const fixture = require("./helpers/runtime-fixture.cjs");
  const next = await state.latest();
  assert.deepEqual(state.receipt.lifecycle.codeCheckpoint, { ref: state.ref, continuation: null });
  assert.deepEqual(next.codeCheckpoint, { ref: state.ref, continuation: state.grant.id });
  assert.deepEqual(next.approved, state.waiting.approved);
  assert.deepEqual(next.consumed, state.waiting.consumed);
  const actions = [];
  const codeRecovery = createCodeRecovery({
    store: state.s.store,
    checkpointStore: state.checkpointStore,
    cleanCheckout: {
      get base() {
        return state.git("rev-parse", "HEAD");
      },
      get clean() {
        return state.git("status", "--porcelain=v1", "--untracked-files=all") === "";
      },
      async apply(patch) {
        assert.deepEqual(patch, state.patch);
        fs.mkdirSync(path.dirname(file));
        fs.writeFileSync(file, patch[0].content);
        actions.push("restored");
      },
    },
  });
  const { env, services } = fixture.cost();
  env.GITHUB_WORKSPACE = state.checkout;
  const result = await createRuntime({
    env,
    services,
    capability: fixture.capability(),
    codeRecovery,
    now: () => now,
    sessionIdFactory: () => fixture.sessionId,
    query: async function* (request) {
      assert.equal(request.checkpoint, null);
      assert.equal(request.options.resume, undefined);
      assert.equal(fs.readFileSync(file, "utf8"), state.patch[0].content);
      actions.push("fresh-session");
      yield fixture.result(1);
    },
  }).runIncludedStage({
    role: "code",
    toolPolicy: state.policy,
    prompt: "Continue the accepted change.",
    onReceipt: async () => {},
    grant: state.grant,
  });
  assert.equal(result.status, "completed", result.reason);
  assert.deepEqual(actions, ["restored", "fresh-session"]);
});

test("unknown reset owner clearance preserves the exact recovery pointer", async (t) => {
  const state = await codeRecoveryFixture(t, { known: false });
  assert.deepEqual((await state.latest()).codeCheckpoint, {
    ref: state.ref,
    continuation: state.grant.id,
  });
});

test("untrusted retained bytes replay only on the exact clean checkout", async (t) => {
  const state = await codeRecoveryFixture(t, { corrupt: true });
  const { createCodeRecovery } = require("../factory/stage-checkpoint.cjs");
  const cleanCheckout = {
    clean: true,
    base: state.ref.base,
    apply: () => assert.fail("untrusted bytes applied"),
  };
  const recover = createCodeRecovery({
    store: state.s.store,
    checkpointStore: state.checkpointStore,
    cleanCheckout,
  });
  assert.deepEqual(await recover(state.grant), { ok: true, mode: "replay" });
  cleanCheckout.clean = false;
  assert.equal((await recover(state.grant)).ok, false);
});

test("copying a checkpoint proof cannot add a durable pointer or prevent the quota hold", async (t) => {
  const state = await codeRecoveryFixture(t, { forged: true });
  assert.equal(state.receipt.lifecycle.codeCheckpoint, undefined);
  assert.equal((await state.latest()).codeCheckpoint, undefined);
});

test("a checkpoint saved for a different model job never attaches to the released grant", async (t) => {
  const state = await codeRecoveryFixture(t, { sourceJob: "69" });
  assert.equal(state.receipt.lifecycle.codeCheckpoint, undefined);
  assert.equal((await state.latest()).codeCheckpoint, undefined);
});

test("a cap absent from the source grant cannot be attached through checkpoint progress", async (t) => {
  const state = await codeRecoveryFixture(t, { sourceCap: 1200000 });
  assert.equal(state.receipt.lifecycle.codeCheckpoint, undefined);
  assert.equal((await state.latest()).codeCheckpoint, undefined);
});

test("checkpoint restoration rejects a coding allowance absent from the live grant", async (t) => {
  const state = await codeRecoveryFixture(t);
  let writes = 0;
  const { createCodeRecovery } = require("../factory/stage-checkpoint.cjs");
  const recover = createCodeRecovery({
    store: state.s.store,
    checkpointStore: state.checkpointStore,
    cleanCheckout: {
      clean: true,
      base: state.ref.base,
      apply: () => { writes++; },
    },
  });
  assert.equal((await recover({ ...state.grant, claudeUsageMicroUsd: 1200000 })).ok, false);
  assert.equal(writes, 0);
});

test("checkpoint recovery does not replay after a partial application", async (t) => {
  const state = await codeRecoveryFixture(t);
  const { createCodeRecovery } = require("../factory/stage-checkpoint.cjs");
  const writes = [];
  const recover = createCodeRecovery({
    store: state.s.store,
    checkpointStore: state.checkpointStore,
    cleanCheckout: {
      clean: true,
      base: state.ref.base,
      apply(patch) {
        writes.push(patch[0]);
        throw Error("Simulated partial write");
      },
    },
  });
  assert.equal((await recover(state.grant)).ok, false);
  assert.deepEqual(writes, state.patch);
});

test("an owner stop during the restore scan prevents both patch application and replay", async (t) => {
  const state = await codeRecoveryFixture(t);
  const { createCodeRecovery } = require("../factory/stage-checkpoint.cjs");
  const checkpointStore = {
    async restoreCheckpoint(request) {
      const before = await state.s.store.read();
      await state.s.store.mutateLifecycle(
        {
          expectedRef: before.ref,
          id: state.s.ticket.id,
          mutationId: "stop-during-checkpoint-scan",
        },
        ({ lifecycle }) => ({ lifecycle, stopped: true })
      );
      return state.checkpointStore.restoreCheckpoint(request);
    },
  };
  const recover = createCodeRecovery({
    store: state.s.store,
    checkpointStore,
    cleanCheckout: {
      clean: true,
      base: state.ref.base,
      apply: () => assert.fail("stop fenced apply"),
    },
  });
  assert.equal((await recover(state.grant)).ok, false);
});

test("trusted SDK rejection waits for its reset and claims the same review budget only when due", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  const reset = now + 3600000;
  const outcome = await quotaReview(s, owner, reset / 1000);
  assert.equal(outcome.status, "waiting-provider");
  s.state.terminal = true;
  s.state.outcome = "failed";
  const parked = await completionListener(s, worker)({ providerOutcome: outcome });
  assert.equal(parked.ok, true, parked.reason);
  assert.equal(parked.status, "waiting-provider");
  assert.equal(parked.reason, "PROVIDER_QUOTA_EXHAUSTED");
  assert.equal(parked.providerScope, "seven_day");
  assert.equal(parked.nextEligibleAt, new Date(reset).toISOString());
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  assert.equal(lifecycle.status, "waiting-provider");
  assert.equal(lifecycle.providerWait.scope, "seven_day");
  const releaseId = "stage-release:" + c.hash(owner.grantId);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.deepEqual(snapshot.state.providerBlocks.seven_day, {
    lifecycleId: lifecycle.id,
    mutationId: releaseId,
    resetAt: new Date(reset).toISOString(),
  });
  const pointer = snapshot.state.mutations[releaseId];
  const receipt = await s.store.readJson(pointer.path, snapshot.ref, pointer.digest);
  assert.equal(receipt.completion.outcome, "failed");
  assert.deepEqual(receipt.lifecycle.providerWait, lifecycle.providerWait);
  assert.equal(lifecycle.nextEligibleAt, new Date(reset).toISOString());
  assert.deepEqual(lifecycle.approved, s.ticket.approved);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  const select = (at) =>
    engine.selectNextStage({
      state: snapshot.state,
      now: new Date(at).toISOString(),
      queue: [lifecycle],
    });
  assert.equal(select(reset - 1).ok, false);
  const selection = select(reset);
  assert.equal(selection.ok, true);
  assert.equal(selection.phase, "review");
  const grantId = "resume-after-provider-reset";
  const claim = () =>
    engine.claimStage({
      store: s.store,
      selection,
      expectedRef: snapshot.ref,
      grantId,
      now: reset,
      identity: { workflowPath, workflowSha: hostHead, head: lifecycle.head, requestKey: grantId },
    });
  assert.equal((await claim()).ok, false, "ledger clock must also reach the reset");
  s.clock.value = reset;
  assert.equal((await claim()).ok, true);
  const resumed = (await s.store.load(lifecycle.id)).lifecycle;
  assert.equal(resumed.id, s.ticket.id);
  assert.equal(resumed.phase, "review");
  assert.equal(resumed.providerWait, undefined);
  assert.deepEqual(resumed.approved, lifecycle.approved);
  assert.deepEqual(resumed.consumed, lifecycle.consumed);
  assert.equal(s.state.modelCalls, 1);
});

test("unknown and untrusted quota evidence cannot authorize a replacement stage", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  const outcome = await quotaReview(s, owner);
  assert.equal(outcome.reason, "QUOTA_RESET_UNKNOWN");
  const finish = completionListener(s, worker);
  assert.equal((await finish({ providerOutcome: outcome })).ok, false);
  s.state.terminal = true;
  s.state.outcome = "failed";
  assert.equal((await finish({ providerOutcome: structuredClone(outcome) })).ok, false);
  assert.deepEqual((await s.store.read()).state.activeTickets[s.ticket.id], owner);
  assert.equal((await finish({ providerOutcome: outcome })).status, "waiting-provider");
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
  assert.equal(lifecycle.nextEligibleAt, null);
  assert.equal(lifecycle.reason, "QUOTA_RESET_UNKNOWN");
  assert.equal(
    engine.selectNextStage({
      state: snapshot.state,
      now: "2040-12-01T00:00:00.000Z",
      queue: [lifecycle],
    }).ok,
    false
  );
  const sibling = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:11"), phase: "code" },
    s.ticket.runnerBudget.profile
  );
  const modelFree = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:12"), phase: "merge" },
    s.ticket.runnerBudget.profile
  );
  const select = (queue) =>
    engine.selectNextStage({
      state: snapshot.state,
      now: "2040-12-01T00:00:00.000Z",
      queue,
    });
  assert.equal(select([sibling]).reason, "QUOTA_RESET_UNKNOWN");
  assert.equal(select([sibling, modelFree]).lifecycleId, modelFree.id);
  const preflight = await worker.preflight({
    ...s.inputs,
    state: snapshot.state,
    lifecycle: s.ticket,
    grant: { ...lifecycle.runnerBudget.grants[grantId], phase: "review" },
  });
  assert.equal(preflight.reason, "QUOTA_RESET_UNKNOWN");
  await assert.rejects(
    s.store.mutateLifecycle(
      { id: lifecycle.id, expectedRef: snapshot.ref, mutationId: "forge-provider-resume" },
      ({ lifecycle: copy }) => {
        delete copy.providerWait;
        return { lifecycle: { ...copy, status: "queued", reason: null, nextEligibleAt: null } };
      }
    ),
    /Provider reset/
  );
  assert.equal(s.state.modelCalls, 1);
});

async function parkForOwner(s, resetsAt) {
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  const outcome = await quotaReview(s, owner, resetsAt);
  s.state.terminal = true;
  s.state.outcome = "failed";
  const result = await completionListener(s, worker)({ providerOutcome: outcome });
  assert.equal(result.status, "waiting-provider");
  const snapshot = await s.store.read();
  return { snapshot, waitId: snapshot.state.providerBlocks.seven_day.mutationId };
}

function ownerQuotaCommand(s, options = {}) {
  const { main } = require("../factory/provider-resume.cjs");
  const calls = [];
  const user = { id: 19, login: "haideearus", type: "User", ...options.user };
  const repository = {
    ...repo,
    owner: { id: 19, login: "haideearus", type: "User", ...options.repositoryOwner },
  };
  const token = "fixture-owner-no-real-token";
  const fetch = async (url, request) => {
    const path = new URL(url).pathname + new URL(url).search;
    const method = request.method || "GET";
    calls.push({ method, path });
    assert.equal(new URL(url).origin, "https://api.github.com");
    assert.equal(request.headers.Authorization, "Bearer " + token);
    assert.equal(request.redirect, "error");
    if (method === "GET" && path === "/user") return Response.json(user);
    if (method === "GET" && path === ROOT) return Response.json(repository);
    if (
      method === "PATCH" &&
      path === ROOT + "/git/refs/heads/factory/state" &&
      options.beforeWrite
    )
      await options.beforeWrite();
    try {
      const value = await s.api.request(method, path, request.body && JSON.parse(request.body));
      return Response.json(value);
    } catch (error) {
      return Response.json({}, { status: error.status ?? 500 });
    }
  };
  const run = (args = []) => main({ GH_TOKEN: token }, args, { fetch, now: () => s.clock.value });
  return { calls, run };
}

test("authenticated owner resume clears only the exact unknown wait and preserves its lifecycle balance", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const { waitId, snapshot } = await parkForOwner(s);
  const { lifecycle: waiting } = await s.store.load(s.ticket.id);
  const cli = ownerQuotaCommand(s);
  const preview = await cli.run();
  assert.equal(preview.preview, true);
  assert.deepEqual(preview.waits, [
    { scope: "seven_day", waitId, lifecycleId: s.ticket.id, resetAt: null },
  ]);
  assert.equal((await s.store.read()).ref, snapshot.ref);
  assert.ok(cli.calls.every(({ method }) => method === "GET"));

  const args = ["--scope", "seven_day", "--wait", waitId, "--execute"];
  const resumed = await cli.run(args);
  assert.equal(resumed.ok, true, resumed.reason);
  assert.equal(resumed.status, "queued");
  const after = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, after);
  assert.equal(lifecycle.phase, waiting.phase);
  assert.equal(lifecycle.head, waiting.head);
  assert.equal(lifecycle.criteriaHash, waiting.criteriaHash);
  assert.deepEqual(lifecycle.approved, waiting.approved);
  assert.deepEqual(lifecycle.consumed, waiting.consumed);
  assert.deepEqual(lifecycle.reserved, waiting.reserved);
  assert.deepEqual(lifecycle.reviewReserve, waiting.reviewReserve);
  assert.deepEqual(lifecycle.runnerBudget, waiting.runnerBudget);
  assert.equal(after.state.providerBlocks.seven_day, undefined);
  assert.equal(after.state.stageIntent ?? null, null);
  const pointer = after.state.mutations[resumed.receipt];
  const audit = await s.store.readJson(pointer.path, after.ref, pointer.digest);
  assert.equal(audit.providerResume.source, "owner-confirmation");
  assert.equal(audit.providerResume.actor, "haideearus");
  assert.equal(audit.providerResume.waitId, waitId);
  assert.equal((await cli.run(args)).replayed, true);
  assert.equal((await s.store.read()).ref, after.ref);
  assert.equal(s.state.modelCalls, 1);
  assert.equal(s.state.posts, 1);
  assert.deepEqual(
    cli.calls.filter(({ method }) => method === "PATCH"),
    [{ method: "PATCH", path: ROOT + "/git/refs/heads/factory/state" }]
  );
  assert.ok(
    cli.calls
      .filter(({ method }) => method === "POST")
      .every(({ path }) =>
        ["/git/blobs", "/git/trees", "/git/commits"].includes(path.slice(ROOT.length))
      )
  );
  assert.equal(
    engine.selectNextStage({
      state: after.state,
      now: new Date(now).toISOString(),
      queue: [lifecycle],
    }).lifecycleId,
    lifecycle.id
  );
  const tampered = c.json({
    ...audit,
    providerResume: { ...audit.providerResume, scope: "five_hour" },
  });
  await s.store.save(
    {
      ...after.state,
      mutations: {
        ...after.state.mutations,
        [resumed.receipt]: { ...pointer, digest: c.hash(tampered) },
      },
    },
    { [pointer.path]: tampered },
    after.ref
  );
  const altered = await s.store.read();
  assert.equal((await cli.run(args)).reason, "HOLD_PROVIDER_WAIT_EVIDENCE");
  assert.equal((await s.store.read()).ref, altered.ref);
});

test("provider resume refuses a forged owner, a stale hold generation and a known future reset", async () => {
  const unknown = await setup({ phase: "review", witnessed: true });
  const { waitId, snapshot } = await parkForOwner(unknown);
  const args = ["--scope", "seven_day", "--wait", waitId, "--execute"];
  assert.equal(
    (
      await unknown.store.resumeProviderWait({
        execute: true,
        scope: "seven_day",
        waitId,
      })
    ).reason,
    "HOLD_PROVIDER_RESUME_AUTHORITY"
  );
  const invalid = ownerQuotaCommand(unknown);
  await assert.rejects(invalid.run(args.slice(0, -1)), /Usage:/);
  assert.deepEqual(invalid.calls, []);
  for (const identity of [{ user: { login: "someone-else" } }, { repositoryOwner: { id: 20 } }]) {
    const cli = ownerQuotaCommand(unknown, identity);
    assert.equal((await cli.run(args)).reason, "HOLD_PROVIDER_RESUME_AUTHORITY");
    assert.ok(cli.calls.every(({ method }) => method === "GET"));
  }
  const cli = ownerQuotaCommand(unknown);
  assert.equal(
    (
      await cli.run([
        "--scope",
        "seven_day",
        "--wait",
        "stage-release:" + "f".repeat(64),
        "--execute",
      ])
    ).reason,
    "HOLD_PROVIDER_WAIT_CHANGED"
  );
  assert.equal((await unknown.store.read()).ref, snapshot.ref);

  const known = await setup({ phase: "review", witnessed: true });
  const future = await parkForOwner(known, (now + 3600000) / 1000);
  assert.equal(
    (
      await ownerQuotaCommand(known).run([
        "--scope",
        "seven_day",
        "--wait",
        future.waitId,
        "--execute",
      ])
    ).reason,
    "HOLD_PROVIDER_RESET_KNOWN"
  );
  assert.equal((await known.store.read()).ref, future.snapshot.ref);
});

test("a durable owner stop racing provider clearance wins the ledger CAS", async () => {
  const s = await setup({ phase: "review", witnessed: true });
  const { waitId } = await parkForOwner(s);
  const cli = ownerQuotaCommand(s, {
    beforeWrite: async () => {
      const latest = await s.store.read();
      await s.store.save({ ...latest.state, stopped: true }, {}, latest.ref);
    },
  });
  const args = ["--scope", "seven_day", "--wait", waitId, "--execute"];
  assert.equal((await cli.run(args)).reason, "HOLD_PROVIDER_WAIT_CHANGED");
  const after = await s.store.read();
  assert.equal(after.state.stopped, true);
  assert.equal(after.state.providerBlocks.seven_day.mutationId, waitId);
  assert.equal((await ownerQuotaCommand(s).run(args)).reason, "FACTORY_STOPPED");
  assert.equal((await s.store.read()).ref, after.ref);
});

for (const stateAfterWrite of ["stale", "changed", "stop", "never visible", "unreadable stop"]) {
  test(
    "read-after-reservation checks the CI grant once even if the ledger is " + stateAfterWrite,
    async () => {
      const s = await setup({ witnessed: true, publication: true });
      const worker = s.create();
      const { owner } = await worker.dispatch(s.inputs);
      s.state.terminal = true;
      const pending = await require("../factory/stage-completion.cjs").completeOwnedStage({
        ...s.inputs,
        owner,
        transport: worker,
      });
      assert.equal(pending.reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
      const prior = await s.store.read();
      const mutate = s.store.mutateLifecycle.bind(s.store);
      const read = s.store.read.bind(s.store);
      let mutations = 0;
      let laterReads = 0;
      let grantView, stoppedView;
      s.store.mutateLifecycle = async (...args) => {
        const outcome = await mutate(...args);
        if (stateAfterWrite === "unreadable stop") {
          grantView = await read();
          await s.store.save({ ...grantView.state, stopped: true }, {}, grantView.ref);
          stoppedView = await read();
          assert.notEqual(stoppedView.ref, grantView.ref);
          assert.equal(stoppedView.state.stopped, true);
        }
        mutations++;
        return outcome;
      };
      s.store.read = async (...args) => {
        if (!mutations) return read(...args);
        laterReads++;
        if (stateAfterWrite === "unreadable stop") {
          // A second read from a lagging replica could hide the new Stop revision.
          if (laterReads > 1) return grantView;
          const json = s.store.readJson.bind(s.store);
          try {
            s.store.readJson = async (path, ref) => {
              assert.equal(path, "state.json");
              assert.equal(ref, stoppedView.ref);
              throw Object.assign(Error("new revision not visible"), { status: 404 });
            };
            return await read(...args);
          } finally {
            s.store.readJson = json;
          }
        }
        if (stateAfterWrite === "never visible") return prior;
        if (stateAfterWrite === "changed" && laterReads === 1)
          return { ...prior, ref: "f".repeat(40) };
        if (stateAfterWrite === "stop" && laterReads === 1)
          return { ...prior, state: { ...prior.state, stopped: true } };
        return laterReads === 1 ? prior : read(...args);
      };
      const claimed = await require("../factory/native-ci-effects.cjs").claimPublicationCI({
        ...s.inputs,
        lifecycleId: s.ticket.id,
        expectedHead: s.ticket.head,
        owner,
        target: {
          event: "pull_request",
          head: "e".repeat(40),
          headBranch: "agent/factory-10",
          pullRequest: 33,
          repositoryId: String(repo.id),
          actorId: String(actor.id),
          workflowSha: hostHead,
          workflowBlob: native.CI_WORKFLOW_BLOB,
        },
      });
      if (stateAfterWrite === "stale") assert.equal(claimed.ok, true, claimed.reason);
      else if (stateAfterWrite === "unreadable stop")
        assert.equal(claimed.reason, "HOLD_CI_EVIDENCE_UNAVAILABLE");
      else assert.equal(claimed.reason, "HOLD_CI_LEDGER");
      assert.equal(mutations, 1);
      assert.equal(
        laterReads,
        stateAfterWrite === "never visible" ? 4 : stateAfterWrite === "stale" ? 2 : 1
      );
      const snapshot = await read();
      const { lifecycle } = await s.store.load(s.ticket.id, snapshot);
      const grants = Object.values(lifecycle.runnerBudget.grants);
      assert.equal(grants.filter((g) => g.phase === "ci" && g.status === "reserved").length, 1);
      assert.equal(
        grants.filter((g) => g.phase === "review-check" && g.status === "reserved").length,
        1
      );
    }
  );
}

test("verified publication advances a tightly bound code stage to CI on the same runner budget", async () => {
  const s = await setup({ witnessed: true, publication: true });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  s.state.terminal = true;
  const finish = () =>
    require("../factory/stage-completion.cjs").completeOwnedStage({
      ...s.inputs,
      owner,
      transport: worker,
    });
  assert.equal((await finish()).reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  s.state.publicationHead = "e".repeat(40);
  const claimed = await require("../factory/native-ci-effects.cjs").claimPublicationCI({
    ...s.inputs,
    lifecycleId: s.ticket.id,
    expectedHead: s.ticket.head,
    owner,
    target: {
      event: "pull_request",
      head: s.state.publicationHead,
      headBranch: "agent/factory-10",
      pullRequest: 33,
      repositoryId: String(repo.id),
      actorId: String(actor.id),
      workflowSha: hostHead,
      workflowBlob: native.CI_WORKFLOW_BLOB,
    },
  });
  assert.equal(claimed.ok, true, claimed.reason);
  s.state.publisherId = 612;
  assert.equal((await finish()).reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  s.state.publisherId = actor.id;
  const result = await finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.head, s.state.publicationHead);
  assert.equal(result.lifecycle.phase, "ci");
  assert.equal(result.lifecycle.status, "waiting-ci");
  assert.deepEqual(result.lifecycle.approved, s.ticket.approved);
  assert.ok(result.lifecycle.reserved.runnerMs > 0);
});

test("owner synchronization advances only the funded publication of the existing factory PR", async () => {
  const s = await setup({ witnessed: true, publication: true });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  s.state.terminal = true;
  const finish = () =>
    require("../factory/stage-completion.cjs").completeOwnedStage({
      ...s.inputs,
      owner,
      transport: worker,
    });
  assert.equal((await finish()).reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  s.state.publicationHead = "e".repeat(40);
  const result = await require("../factory/native-ci-effects.cjs").claimPublicationCI({
    ...s.inputs,
    lifecycleId: s.ticket.id,
    expectedHead: s.ticket.head,
    owner,
    target: {
      event: "pull_request",
      head: s.state.publicationHead,
      headBranch: "agent/factory-10",
      pullRequest: 33,
      repositoryId: String(repo.id),
      actorId: "101267861",
      workflowSha: hostHead,
      workflowBlob: native.CI_WORKFLOW_BLOB,
    },
  });
  assert.equal(result.ok, true, result.reason);
  s.state.pullAuthor = { id: 356310548, login: "unrelated-factory[bot]", type: "Bot" };
  assert.equal((await finish()).reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  s.state.pullAuthor.login = "haideearus-software-factory[bot]";
  const completed = await finish();
  assert.equal(completed.ok, true, completed.reason);
  assert.equal(completed.lifecycle.phase, "ci");
  assert.deepEqual(completed.lifecycle.approved, s.ticket.approved);
});

async function lostPublication({ prAccepted = true } = {}) {
  const s = await setup({ witnessed: true, publication: true });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  s.state.terminal = true;
  const branch = "agent/factory-10";
  const candidate = "e".repeat(40);
  const requests = [];
  let pullVisible = false;
  const api = {
    async request(method, path, body) {
      requests.push({ method, path });
      if (path === ROOT + "/git/ref/heads/" + branch && !s.state.publicationHead)
        throw Object.assign(Error("fixture branch absent"), { status: 404 });
      if (method === "GET" && path === ROOT + "/git/commits/" + s.ticket.head)
        return { sha: s.ticket.head, tree: s.ticket.head };
      if (method === "POST" && path === ROOT + "/git/blobs") return { sha: "f".repeat(40) };
      if (method === "POST" && path === ROOT + "/git/trees") return { sha: "f".repeat(40) };
      if (method === "POST" && path === ROOT + "/git/commits") return { sha: candidate };
      if (method === "POST" && path === ROOT + "/git/refs") {
        assert.deepEqual(body, { ref: "refs/heads/" + branch, sha: candidate });
        s.state.publicationHead = candidate;
        return { ref: body.ref, object: { sha: candidate } };
      }
      if (method === "POST" && path === ROOT + "/pulls") {
        pullVisible = prAccepted;
        throw Error("fixture lost publication response");
      }
      if (method === "GET" && path.startsWith(ROOT + "/pulls?state=open&head=")) {
        await s.state.onPublishedPull?.();
        if (!pullVisible) return [];
        const pr = await s.inputs.api.request("GET", ROOT + "/pulls/33");
        return s.state.duplicatePull ? [pr, { ...pr, number: 34 }] : [pr];
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const finish = () => completionListener(s, worker)({ api });
  const prepublication = await finish();
  assert.equal(prepublication.reason, "HOLD_STAGE_PUBLICATION_EVIDENCE");
  const { Controller } = require("../factory/controller.cjs");
  const { AUTOMATIC_WORKFLOW_REF } = require("../factory/policy.cjs");
  const controller = new Controller(
    api,
    { enabled: true, automatic: true, appSlug: "factory" },
    {
      repository: repo.full_name,
      actor: "haideearus",
      triggeringActor: "haideearus",
      event: "workflow_dispatch",
      ref: "refs/heads/main",
      workflowRef: AUTOMATIC_WORKFLOW_REF,
      workflowSha: hostHead,
      runId: owner.runId,
      runAttempt: owner.runAttempt,
      ticket: s.ticket.issue,
      phase: "code",
      slot: "cycle1",
      head: s.ticket.head,
    }
  );
  const published = await controller.publishLifecycle({
    store: s.store,
    lifecycleId: s.ticket.id,
    codeGrantId: owner.grantId,
    repositoryId: String(repo.id),
    actorId: String(actor.id),
    bundle: {
      kind: "code",
      base: s.ticket.head,
      grantId: owner.grantId,
      evidence: "Local test evidence",
      files: [{ path: "src/fixture.ts", mode: "100644", content: "export {};" }],
    },
  });
  assert.equal(published.reason, "HOLD_CI_PUBLICATION_PENDING");
  assert.equal(
    requests.filter((call) => call.method === "POST" && call.path === ROOT + "/pulls").length,
    1
  );
  s.state.outcome = "failed";
  const claim = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, claim);
  assert.equal(lifecycle.head, candidate);
  return { s, owner, candidate, lifecycle, claim, finish, requests };
}

test("terminal completion recovers an accepted publication after its response was lost", async () => {
  const { s, owner, candidate, lifecycle, finish, requests } = await lostPublication();
  const readsBegin = requests.length;
  const result = await finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reason, "PUBLICATION_RECOVERED");
  assert.equal(result.status, "waiting-ci");
  assert.equal(result.phase, "ci");
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets, {});
  const { lifecycle: current } = await s.store.load(s.ticket.id, snapshot);
  assert.equal(current.head, candidate);
  for (const key of ["approved", "consumed", "reserved", "reviewReserve", "runnerBudget"])
    assert.deepEqual(current[key], lifecycle[key]);
  const release = snapshot.state.mutations["stage-release:" + c.hash(owner.grantId)];
  const receipt = await s.store.readJson(release.path, snapshot.ref, release.digest);
  assert.equal(receipt.completion.outcome, "failed");
  assert.equal(receipt.completion.disposition, "publication-recovered");
  assert.equal(receipt.completion.pullRequest, 33);
  assert.equal((await finish()).reason, "HOLD_STAGE_OWNER");
  assert.equal((await s.store.read()).ref, snapshot.ref);
  assert.ok(requests.slice(readsBegin).every((call) => call.method === "GET"));
});

test("branch-only publication stays held and repeated completion does not resend writes", async () => {
  const { s, owner, claim, finish, requests } = await lostPublication({ prAccepted: false });
  const readsBegin = requests.length;
  assert.equal((await finish()).reason, "SIDE_EFFECT_UNCERTAIN");
  assert.equal((await finish()).reason, "SIDE_EFFECT_UNCERTAIN");
  const snapshot = await s.store.read();
  assert.equal(snapshot.ref, claim.ref);
  assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], owner);
  assert.ok(requests.slice(readsBegin).every((call) => call.method === "GET"));
});

test("publication recovery holds on a different publisher, duplicate PRs or changed criteria", async () => {
  const { s, claim, finish } = await lostPublication();
  for (const changed of [
    { publisherId: 919 },
    { duplicatePull: true },
    { issueOverrides: { body: "Changed accepted criteria" } },
  ]) {
    Object.assign(
      s.state,
      { publisherId: undefined, duplicatePull: false, issueOverrides: {} },
      changed
    );
    assert.equal((await finish()).reason, "SIDE_EFFECT_UNCERTAIN");
    assert.equal((await s.store.read()).ref, claim.ref);
  }
});

test("a durable stop during publication recovery prevents release", async () => {
  const { s, owner, finish } = await lostPublication();
  s.state.onPublishedPull = async () => {
    s.state.onPublishedPull = null;
    const snapshot = await s.store.read();
    await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  };
  assert.equal((await finish()).reason, "FACTORY_STOPPED");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], owner);
});

async function exerciseNormalReview(completeUsage, completeHelperUsage = true, {
  stopBeforeModel = false, failedUsage = false, overflow = false, quota = null, stopWithQuota = false,
  delayQuotaReceipt = false,
} = {}) {
  const { s, candidate, finish } = await lostPublication();
  assert.equal((await finish()).status, "waiting-ci");
  const key = native.routeKey({
    event: "pull_request",
    head: candidate,
    headBranch: "agent/factory-10",
  });
  const recovered = await s.store.read();
  assert.equal(recovered.state.nativeCI[key].publicationPull, 33);
  const ci = require("../factory/ci-admission.cjs");
  const foundPR = await s.inputs.api.request("GET", ROOT + "/pulls/33");
  const pr = { ...foundPR, base: { ...foundPR.base, sha: hostHead } };
  const run = {
    id: 80,
    run_attempt: 1,
    status: "in_progress",
    event: "pull_request",
    head_sha: candidate,
    head_branch: pr.head.ref,
    workflow_id: 22,
    path: native.CI_WORKFLOW,
    repository: repo,
    head_repository: repo,
    actor,
    triggering_actor: actor,
    pull_requests: [{ ...pr, number: 34 }],
  };
  const attempt = ROOT + "/actions/runs/80/attempts/1";
  const secondAttempt = ROOT + "/actions/runs/80/attempts/2";
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      if (path === ROOT + "/actions/runs/80" || path === secondAttempt) return structuredClone(run);
      if (path === attempt)
        return run.run_attempt === 1
          ? structuredClone(run)
          : { ...run, run_attempt: 1, status: "completed", conclusion: "success" };
      if (path === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: 22, path: native.CI_WORKFLOW, state: "active" };
      if (path === ROOT + "/pulls/34") return { ...pr, number: 34 };
      if (path === ROOT + "/pulls/33") return structuredClone(pr);
      if (path === ROOT + "/branches/main")
        return { name: "main", protected: true, commit: { sha: hostHead } };
      if ([attempt, secondAttempt].some((item) => path === item + "/jobs?per_page=100")) {
        const runAttempt = path.startsWith(secondAttempt) ? 2 : 1;
        const jobs = Object.keys(native.CI_TIMEOUTS).map((name, index) => ({
          id: 810 + index + 4 * (runAttempt - 1),
          run_id: 80,
          run_attempt: runAttempt,
          name,
          head_sha: candidate,
          status: "completed",
          conclusion: "success",
          started_at: "2026-11-29T08:01:00Z",
          completed_at: "2026-11-29T08:01:02Z",
        }));
        if (runAttempt === 2 && run.status === "in_progress") {
          const [first] = jobs;
          return { jobs: [{ ...first, status: "queued", conclusion: null }], total_count: 1 };
        }
        return { jobs, total_count: jobs.length };
      }
      return s.inputs.api.request(method, path);
    },
  };
  const args = { store: s.store, api, runId: "80", runAttempt: 1 };
  const authorize = () =>
    ci.authorizeNativeCI({
      store: s.store,
      api,
      context: { runId: args.runId, runAttempt: 1, workflowSha: hostHead },
    });
  assert.equal((await ci.bindNativeCI(args)).ok, false);
  assert.equal((await authorize()).ok, false);
  assert.equal((await s.store.read()).ref, recovered.ref);
  run.pull_requests = [pr];
  assert.equal((await authorize()).ok, false);
  assert.equal((await ci.bindNativeCI(args)).ok, true);
  assert.equal((await authorize()).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  const settled = await ci.settleNativeCI(args);
  assert.equal(settled.reviewQueued, true, settled.reviewReason);
  assert.equal(
    (await ci.advanceWaitingPullCI({ store: s.store, api, lifecycleId: s.ticket.id })).ok,
    false
  );
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.phase, "review");
  assert.equal(lifecycle.status, "queued");
  assert.deepEqual(lifecycle.approved, s.ticket.approved);

  const snapshot = await s.store.read();
  const reviewGrantId = "normal-exact-review";
  s.clock.value += 120000;
  const claimReview = await engine.claimStage({
    store: s.store,
    selection: engine.selectNextStage({
      state: snapshot.state,
      queue: [lifecycle],
      now: new Date(s.clock.value).toISOString(),
    }),
    expectedRef: snapshot.ref,
    grantId: reviewGrantId,
    now: s.clock.value,
    identity: { workflowPath, workflowSha: hostHead, head: candidate, requestKey: reviewGrantId },
  });
  assert.equal(claimReview.ok, true, claimReview.reason);
  s.state.terminal = false;
  s.state.outcome = quota ? "failed" : "passed";
  s.state.runId = stopBeforeModel ? 47236306620 : 46;
  s.state.response = { workflow_run_id: s.state.runId };
  const worker = s.create();
  const stageAPI = {
    request: (method, path, body) =>
      method === "GET" ? api.request(method, path) : s.inputs.api.request(method, path, body),
  };
  const bound = await worker.dispatch({ ...s.inputs, api: stageAPI, grantId: reviewGrantId });
  assert.equal(bound.ok, true, bound.reason);
  const { lifecycle: running } = await s.store.load(lifecycle.id);
  const nativeCI = await ci.currentPullCI({
    store: s.store,
    api,
    lifecycleId: lifecycle.id,
    head: candidate,
    branch: pr.head.ref,
    pullRequest: pr.number,
  });
  assert.equal(nativeCI.ok, true, nativeCI.reason);
  if (stopBeforeModel) return { s, worker, owner: bound.owner };
  assert.equal(Reflect.set(nativeCI, "runAttempt", nativeCI.runAttempt + 1), false);
  const reviewGrant = running.runnerBudget.grants[reviewGrantId];
  const { marker, normalReviewIdentity } = require("../factory/normal-review-evidence.cjs");
  const modelJob = "73";
  const identity = normalReviewIdentity({
    lifecycle: running,
    grant: reviewGrant,
    jobId: modelJob,
    ci: { ...nativeCI, base: hostHead, pullRequest: pr.number },
  });
  const values = { inputTokens: 19, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const receipt = {
    eventId: c.hash("token event"),
    sourceDigest: c.hash("source"),
    sessionId: c.hash("session"),
    policyDigest: c.hash("policy"),
    lifecycleId: lifecycle.id,
    grantId: reviewGrantId,
    identity: {
      workflowPath,
      workflowSha: hostHead,
      head: candidate,
      runId: "46",
      runAttempt: 1,
      jobId: modelJob,
    },
    observedAt: new Date(s.clock.value + 6000).toISOString(),
    kind: "final",
    model: "all",
    accounting: "delta",
    duplicate: false,
    reportedComplete: true,
    complete: completeHelperUsage,
    values,
    delta: values,
  };
  const providerWait = quota && {
    scope: quota === "known" ? "seven_day" : "unknown",
    source: quota === "known" ? "subscription-rate-limit" : "sdk-retry-429",
    observedAt: new Date(s.clock.value + 7000).toISOString(),
    resetAt: quota === "known" ? new Date(s.clock.value + 3600000).toISOString() : null,
  };
  let quotaLogUnavailable = delayQuotaReceipt;
  stageAPI.readJobLog = async (jobId) => {
    if (failedUsage) {
      assert.equal(jobId, modelJob);
      const { encodeNormalReviewUsage } = require("../factory/normal-review-evidence.cjs");
      const observed = overflow ? [{
        ...receipt, kind: "snapshot", complete: false, reportedComplete: false,
        eventId: c.hash("overflow usage"), values: { inputTokens: Number.MAX_SAFE_INTEGER },
        delta: { inputTokens: Number.MAX_SAFE_INTEGER },
      }, receipt] : [receipt];
      return new Date(s.clock.value + 8000).toISOString() + " " + encodeNormalReviewUsage({
        reason: "HOLD_NORMAL_REVIEW_VERDICT", receipts: observed,
      });
    }
    assert.equal(jobId, "74");
    if (providerWait) {
      if (quotaLogUnavailable) throw Error("Synthetic delay delivering the exact observer log");
      s.clock.value += 14000;
      return marker + JSON.stringify({
        ...identity,
        observerJobId: "74",
        outcome: "failed",
        providerWait,
        receipts: [{ ...receipt, kind: "snapshot", reportedComplete: false, complete: false }],
      });
    }
    return (
      marker +
      JSON.stringify({
        ...identity,
        observerJobId: "74",
        outcome: "passed",
        reviewDigest: c.hash("structured review"),
        receipts: completeUsage ? [receipt] : [],
      })
    );
  };
  s.state.terminal = true;
  if (failedUsage) {
    s.state.runOverrides = { conclusion: "failure" };
    s.state.jobOverrides = { conclusion: "failure", runner_id: 17 };
    s.state.observerOverrides = { conclusion: "skipped", started_at: null, completed_at: null,
      runner_id: null, runner_group_id: null, runner_name: null, runner_group_name: null, steps: [] };
  }
  const reconcile = require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage;
  const companion = stopWithQuota ? await stopReviewWithCompanion(s, bound.owner, running) : null;
  const settle = () => require("../factory/stage-completion.cjs").completeOwnedStage({
    store: s.store, api: stageAPI, owner: bound.owner, transport: worker,
  });
  if (delayQuotaReceipt) {
    assert.equal((await settle()).reason, "HOLD_NORMAL_REVIEW_PROVIDER_RECEIPT");
    const waiting = await s.store.read();
    assert.deepEqual(waiting.state.activeTickets[running.id], bound.owner);
    assert.equal(waiting.state.providerBlocks?.[providerWait.scope], undefined);
    quotaLogUnavailable = false;
  }
  const done = stopWithQuota
    ? await reconcile({ store: s.store, api: stageAPI, runId: bound.owner.runId,
      workflowSha: hostHead, repositoryId: String(repo.id), transport: worker })
    : await settle();
  assert.equal(done.ok, true, done.reason);
  if (providerWait) {
    const snapshot = await s.store.read();
    const releaseId = stopWithQuota ? "stage-stop:" + c.hash([running.id, reviewGrantId]) :
      "stage-release:" + c.hash(reviewGrantId);
    const pointer = snapshot.state.mutations[releaseId];
    const archived = await s.store.readJson(pointer.path, snapshot.ref, pointer.digest);
    const durable = done.lifecycle;
    assert.equal(durable.phase, "review");
    assert.equal(durable.status, "waiting-provider", done.reason);
    assert.equal(durable.reason, quota === "known" ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN");
    assert.equal(durable.nextEligibleAt, providerWait.resetAt);
    assert.deepEqual(durable.approved, running.approved);
    assert.equal(durable.consumed.inputTokens, 19);
    assert.ok(durable.consumed.runnerMs > running.consumed.runnerMs);
    assert.equal(durable.runnerBudget.grants[reviewGrantId].tokenCoverage, "incomplete");
    assert.equal(archived.normalReview, undefined);
    if (stopWithQuota) {
      assert.equal(snapshot.state.stopped, true);
      assert.equal(snapshot.state.meteredCompletion, undefined);
      assert.equal(archived.interruption.tokenEvidenceDigest, durable.providerWait.evidenceDigest);
      assert.equal(durable.runnerBudget.grants[companion.completionId].status, "unsent");
    } else assert.equal(archived.completion.outcome, "failed");
    assert.deepEqual(archived.lifecycle.providerWait, durable.providerWait);
    assert.deepEqual(snapshot.state.activeTickets, {});
    assert.deepEqual(snapshot.state.providerBlocks[providerWait.scope], {
      lifecycleId: running.id, mutationId: releaseId, resetAt: providerWait.resetAt,
    });
    const check = await require("../factory/normal-review-gate.cjs").verifyNormalPRReview({
      api: stageAPI, store: s.store, context: { number: pr.number, head: candidate, base: hostHead },
    });
    assert.equal(check.ok, false);
    const select = (time) => engine.selectNextStage({ state: snapshot.state, queue: [durable], now: new Date(time).toISOString() });
    if (providerWait.resetAt) {
      const reset = Date.parse(providerWait.resetAt);
      assert.equal(select(reset - 1).ok, false);
      const selection = select(reset);
      assert.equal(selection.phase, "review");
      const resumeGrant = "ordinary-review-after-provider-reset";
      const claim = () => engine.claimStage({ store: s.store, selection, expectedRef: snapshot.ref,
        grantId: resumeGrant, now: reset,
        identity: { workflowPath, workflowSha: hostHead, head: candidate, requestKey: resumeGrant },
      });
      assert.equal((await claim()).ok, false);
      s.clock.value = reset;
      assert.equal((await claim()).ok, true);
    } else {
      const cli = ownerQuotaCommand(s);
      const preview = await cli.run();
      assert.deepEqual(preview.waits, [{ scope: "unknown", waitId: releaseId, lifecycleId: running.id, resetAt: null }]);
      assert.equal((await s.store.read()).ref, snapshot.ref);
      const approve = () => cli.run(["--scope", "unknown", "--wait", releaseId, "--execute"]);
      if (stopWithQuota) {
        assert.equal(select(s.clock.value + 86400000).reason, "FACTORY_STOPPED");
        assert.equal((await approve()).reason, "FACTORY_STOPPED");
        await s.store.save({ ...snapshot.state, stopped: false }, {}, snapshot.ref);
      } else assert.equal(select(s.clock.value + 86400000).reason, "QUOTA_RESET_UNKNOWN");
      assert.equal((await approve()).ok, true);
    }
    const resumed = (await s.store.load(durable.id)).lifecycle;
    assert.equal(resumed.id, durable.id);
    assert.equal(resumed.phase, "review");
    assert.equal(resumed.status, "queued");
    assert.equal(resumed.providerWait, undefined);
    assert.deepEqual(resumed.approved, durable.approved);
    assert.deepEqual(resumed.consumed, durable.consumed);
    return;
  }
  assert.equal(done.lifecycle.phase, completeUsage ? "merge" : "review");
  assert.equal(done.lifecycle.consumed.inputTokens, completeUsage || failedUsage && !overflow ? 19 : 0);
  if (completeUsage && !completeHelperUsage)
    assert.equal(done.lifecycle.runnerBudget.grants[reviewGrantId].tokenCoverage, "incomplete");
  assert.ok(done.lifecycle.consumed.runnerMs > running.consumed.runnerMs);
  if (!completeUsage) assert.equal(done.reason, "NORMAL_REVIEW_RESULT_UNAVAILABLE");
  if (failedUsage) {
    assert.equal(done.lifecycle.status, "held-evidence");
    assert.equal(done.lifecycle.runnerBudget.grants[reviewGrantId].tokenCoverage, overflow ? "none" : "reported");
    assert.deepEqual(done.lifecycle.approved, running.approved);
  }
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
  const verify = () =>
    require("../factory/normal-review-gate.cjs").verifyNormalPRReview({
      api: stageAPI,
      store: s.store,
      context: { number: pr.number, head: candidate, base: hostHead },
    });
  assert.equal((await verify()).ok, completeUsage);
  run.run_attempt = 2;
  run.status = "queued";
  assert.equal((await verify()).ok, false);
  if (!completeUsage) return;
  run.status = "in_progress";
  run.conclusion = null;
  const second = { ...args, runAttempt: 2 };
  assert.equal((await ci.bindNativeCI(second)).reason, "HOLD_CI_RESERVING");
  assert.equal((await ci.bindNativeCI(second)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  const settledAgain = await ci.settleNativeCI(second);
  assert.equal(settledAgain.reviewQueued, true, settledAgain.reviewReason);
  const { lifecycle: waitingReview } = await s.store.load(lifecycle.id);
  assert.equal(waitingReview.phase, "review");
  assert.deepEqual(waitingReview.approved, done.lifecycle.approved);
  assert.ok(waitingReview.consumed.runnerMs > done.lifecycle.consumed.runnerMs);
  assert.equal(waitingReview.consumed.inputTokens, 19);
}

test("recovered publication advances exact native CI through protected review settlement and its gate", () =>
  exerciseNormalReview(true));

test("ordinary review can pass with complete provider totals and unknown helper usage", () =>
  exerciseNormalReview(true, false));

test("a review with unavailable token evidence settles runner time, releases the slot and holds the gate", () =>
  exerciseNormalReview(false));

test("a failed ordinary verdict preserves authenticated usage without opening the required review gate", () =>
  exerciseNormalReview(false, true, { failedUsage: true }));

test("out-of-range failed review usage cannot block terminal runner settlement", () =>
  exerciseNormalReview(false, true, { failedUsage: true, overflow: true }));

test("ordinary review releases its runner and waits in the same budget for an authenticated provider reset", () =>
  exerciseNormalReview(false, true, { quota: "known" }));

test("an ordinary review with unknown provider capacity stays paused and cannot open the review gate", () =>
  exerciseNormalReview(false, true, { quota: "unknown" }));

test("Stop preserves an already verified ordinary quota wait and frees the unused companion", () =>
  exerciseNormalReview(false, true, { quota: "unknown", stopWithQuota: true }));

test("a delayed ordinary quota receipt keeps its owner until authenticated evidence arrives", () =>
  exerciseNormalReview(false, true, { quota: "known", delayQuotaReceipt: true }));

async function stopReviewWithCompanion(s, owner, running, armed = false) {
  const snapshot = await s.store.read();
  const { companionId, receiverIdentity } = require("../factory/metered-completion-contract.cjs");
  const completionId = companionId(owner.grantId);
  const profile = structuredClone(running.runnerBudget.profile);
  profile.jobs.completion = [{ key: "complete", timeoutMinutes: 2, cleanupMs: 300999, recordsTokens: false }];
  const stage = running.runnerBudget.grants[owner.grantId];
  const paired = r.reserveStage({
    lifecycle: { ...running, policyId: c.hash(profile), runnerBudget: { ...running.runnerBudget, profile } },
    phase: "completion", grantId: completionId, identity: receiverIdentity(stage.identity),
  });
  assert.equal(paired.decision.ok, true, paired.decision.reason);
  const entry = {
    lifecycleId: running.id, stageGrantId: owner.grantId, grantId: completionId,
    dispatch: armed ? { ...owner.dispatch, workflowId: "19", nonce: c.hash("possibly sent") } : null,
  };
  const path = snapshot.state.lifecycleIndex[running.id].path;
  const content = c.json(paired.lifecycle);
  await s.store.save({ ...snapshot.state, stopped: true, meteredCompletion: entry,
    lifecycleIndex: { ...snapshot.state.lifecycleIndex, [running.id]: { path, digest: c.hash(content) } } },
  { [path]: content }, snapshot.ref);
  return { completionId, entry, initial: paired.lifecycle };
}

async function stoppedNormalReview({ armed = false, runner = { runner_id: 17 } } = {}) {
  const { s, worker, owner } = await exerciseNormalReview(false, true, { stopBeforeModel: true });
  const { lifecycle: running } = await s.store.load(s.ticket.id);
  const { completionId, entry, initial } = await stopReviewWithCompanion(s, owner, running, armed);
  s.state.terminal = true;
  s.state.runOverrides = { conclusion: "failure" };
  s.state.jobOverrides = { id: 144716253020, conclusion: "failure", steps: [], ...runner,
    started_at: "2026-12-04T00:40:00Z", completed_at: "2026-12-04T00:42:57Z" };
  s.state.observerOverrides = { conclusion: "skipped", started_at: null, completed_at: null,
    runner_id: null, steps: [] };
  const api = { request(method, path) {
    assert.equal(method, "GET", "stopped settlement must not perform an external effect");
    return s.inputs.api.request(method, path);
  } };
  const input = { store: s.store, api, runId: owner.runId, workflowSha: hostHead,
    repositoryId: String(repo.id), transport: worker };
  const observed = await worker.readStoppedStage(input);
  assert.equal(observed.ok, true, observed.reason);
  const reconcile = () => require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage(input);
  const control = async (options = {}) => require("../factory/stop-v3.cjs").controlV3({
    ...input, snapshot: await s.store.read(), execute: true, stageTransport: worker,
    activeWorkflows: [], clock: () => 0, started: 0,
    sleep: () => assert.fail("terminal runner must settle without another poll"), ...options,
  });
  return { s, owner, completionId, entry, initial, proof: observed.proof,
    posts: s.state.posts, reconcile, control };
}

test("stopped failed native review debits the protected terminal evidence and retires its unused companion", async () => {
  const { s, owner, completionId, initial, proof, posts, reconcile } = await stoppedNormalReview();
  const result = await s.store.recordStoppedStage(proof);
  assert.equal(result.ok, true, result.reason);
  const snapshot = await s.store.read();
  const { lifecycle } = await s.store.load(initial.id, snapshot);
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.meteredCompletion, undefined);
  assert.equal(lifecycle.phase, "review");
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.normalReviewGrantId, owner.grantId);
  assert.equal(lifecycle.consumed.runnerMs - initial.consumed.runnerMs, 177999);
  assert.deepEqual({ ...lifecycle.consumed, runnerMs: 0 }, { ...initial.consumed, runnerMs: 0 });
  assert.equal(lifecycle.reserved.runnerMs, initial.reserved.runnerMs -
    initial.runnerBudget.grants[owner.grantId].runnerMs - 420999);
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].status, "settled");
  assert.equal(lifecycle.runnerBudget.grants[owner.grantId].tokenCoverage, "none");
  assert.deepEqual(lifecycle.runnerBudget.grants[owner.grantId].tokenEvents, {});
  assert.equal(lifecycle.runnerBudget.grants[completionId].status, "unsent");
  assert.equal(lifecycle.runnerBudget.grants[completionId].unsentReason, "OWNER_STOP");
  const mutation = snapshot.state.mutations["stage-stop:" + c.hash([initial.id, owner.grantId])];
  const receipt = await s.store.readJson(mutation.path, snapshot.ref, mutation.digest);
  assert.equal(receipt.interruption.runId, owner.runId);
  assert.equal(receipt.interruption.conclusion, "failure");
  assert.equal(receipt.interruption.tokenEvidenceDigest, undefined);
  assert.equal(receipt.normalReview, undefined);
  assert.equal(s.state.posts, posts);
  assert.equal((await s.store.recordStoppedStage(proof)).replayed, true);
  assert.equal((await reconcile()).reason, "HOLD_STAGE_OWNER");
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("stopped failed native review preserves a possibly sent completion grant", async () => {
  const { s, owner, completionId, entry, initial, proof, posts } = await stoppedNormalReview({ armed: true });
  const result = await s.store.recordStoppedStage(proof);
  assert.equal(result.ok, true, result.reason);
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.meteredCompletion, entry);
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  const { lifecycle } = await s.store.load(initial.id, snapshot);
  assert.equal(lifecycle.consumed.runnerMs - initial.consumed.runnerMs, 177999);
  assert.equal(lifecycle.runnerBudget.grants[completionId].status, "reserved");
  assert.equal(lifecycle.reserved.runnerMs, initial.reserved.runnerMs -
    initial.runnerBudget.grants[owner.grantId].runnerMs);
  assert.equal(lifecycle.normalReviewGrantId, owner.grantId);
  assert.equal(s.state.posts, posts);
});

test("stopped failed native review holds when the provider has no valid assigned runner ID", async () => {
  for (const runner of [{}, { runner_id: -1 }, { runner_id: "17" }]) {
    const { s, owner, initial, proof } = await stoppedNormalReview({ runner });
    const before = await s.store.read();
    assert.equal((await s.store.recordStoppedStage(proof)).reason, "HOLD_STAGE_RECOVERY_POLICY");
    assert.deepEqual(await s.store.read(), before);
    assert.deepEqual(before.state.activeTickets[initial.id], owner);
  }
});

test("owner Stop reaches stopped native review accounting and leaves possibly sent completion held", async () => {
  for (const armed of [false, true]) {
    const { s, control, owner, initial } = await stoppedNormalReview({ armed });
    const stopped = await control();
    assert.equal(stopped.durableStop, true);
    assert.equal(stopped.stopped, !armed);
    assert.equal(stopped.pendingCompletionRecovery, armed ? "HOLD_COMPLETION_STOP_RECONCILIATION" : undefined);
    const snapshot = await s.store.read();
    assert.deepEqual(snapshot.state.activeTickets, {});
    const { lifecycle } = await s.store.load(initial.id, snapshot);
    assert.equal(lifecycle.runnerBudget.grants[owner.grantId].actualRunnerMs, 177999);
    if (armed) {
      await assert.rejects(control({ resume: true, execute: false }), /completion still needs reconciliation/);
      assert.equal((await s.store.read()).ref, snapshot.ref);
    }
  }
});

test("completion supervision cannot arm a receiver for a stopped native review", async () => {
  const { s } = await stoppedNormalReview();
  const stopped = await s.store.read();
  let considered = 0;
  const result = await require("../factory/metered-completion.cjs").superviseCompletion({
    store: s.store,
    api: { request: () => assert.fail("completion should not read or dispatch") },
    transport: { readTerminal() { considered++; return { ok: false }; } },
  });
  assert.equal(considered, 0);
  assert.equal(result.reason, "FACTORY_STOPPED");
  assert.equal((await s.store.read()).ref, stopped.ref);
});

test("ordinary lifecycle mutation cannot forge a recovered publication receipt", async () => {
  const { s, owner, claim } = await lostPublication();
  await assert.rejects(
    s.store.mutateLifecycle(
      {
        expectedRef: claim.ref,
        id: s.ticket.id,
        mutationId: "stage-release:" + c.hash(owner.grantId),
      },
      ({ lifecycle }) => ({
        lifecycle: { ...lifecycle, phase: "ci", status: "waiting-ci" },
        activeTickets: {},
        completion: {
          outcome: "failed",
          disposition: "publication-recovered",
          pullRequest: 33,
          grantId: owner.grantId,
          runId: owner.runId,
          runAttempt: owner.runAttempt,
          outcomeDigest: c.hash("synthetic witness"),
          effectDigest: c.hash("synthetic evidence"),
        },
        effectRecovery: {},
      })
    ),
    /protected publication recovery evidence/
  );
  assert.equal((await s.store.read()).ref, claim.ref);
});

test("a failed whole run cannot be cleared by an observed publication", async () => {
  const { s, claim, finish } = await lostPublication();
  s.state.runOverrides = { conclusion: "failure" };
  assert.equal((await finish()).reason, "SIDE_EFFECT_UNCERTAIN");
  assert.equal((await s.store.read()).ref, claim.ref);
});

async function lostSquash({ accepted = true } = {}) {
  const releaseProfile = {
    ...profile,
    kind: "release",
    totalRunnerMs: 10000000,
    reviewReserveMs: 0,
    jobs: {
      ci: Object.entries(native.CI_TIMEOUTS).map(([key, timeoutMinutes]) => ({
        key,
        timeoutMinutes,
        cleanupMs: native.CI_CLEANUP_MS,
        recordsTokens: false,
      })),
      deployment: [job("deployment")],
      "verify-live": [job("verify-live")],
    },
  };
  const s = await setup({ phase: "merge", witnessed: true, releaseProfile });
  const worker = s.create();
  const { owner } = await worker.dispatch(s.inputs);
  const release = "e".repeat(40);
  const olderMain = "f".repeat(40);
  const requests = [];
  let main = hostHead;
  const pull = {
    number: 33,
    state: "open",
    merged: false,
    draft: false,
    head: { ref: "agent/factory-10", sha: s.ticket.head, repo },
    base: { ref: "main", sha: hostHead, repo },
  };
  const run = {
    id: 80,
    run_attempt: 1,
    status: "in_progress",
    event: "push",
    head_sha: release,
    head_branch: "main",
    workflow_id: 22,
    path: native.CI_WORKFLOW,
    repository: repo,
    head_repository: repo,
    actor,
    triggering_actor: actor,
    pull_requests: [],
  };
  const attempt = ROOT + "/actions/runs/80/attempts/1";
  const api = {
    async request(method, path, body) {
      requests.push({ method, path });
      if (method === "PUT" && path === ROOT + "/pulls/33/merge") {
        assert.deepEqual(body, { sha: s.ticket.head, merge_method: "squash" });
        assert.ok((await s.store.read()).state.nativeMerges["33"]);
        if (accepted) {
          main = release;
          Object.assign(pull, {
            state: "closed",
            merged: true,
            merge_commit_sha: release,
            merged_by: actor,
          });
        }
        throw Error("fixture lost squash response");
      }
      if (path === ROOT + "/git/ref/heads/main") {
        await s.state.onReleaseHead?.();
        return { object: { sha: main } };
      }
      if (
        [hostHead, s.ticket.head, release].some(
          (sha) => path === ROOT + "/contents/" + native.CI_WORKFLOW + "?ref=" + sha
        )
      )
        return { type: "file", path: native.CI_WORKFLOW, sha: native.CI_WORKFLOW_BLOB };
      if (path === ROOT + "/pulls/33") return structuredClone(pull);
      if (path === ROOT + "/git/commits/" + release)
        return { sha: release, parents: [{ sha: s.state.squashParent ?? hostHead }] };
      if (path === ROOT + "/compare/" + release + "..." + olderMain)
        return {
          status: "ahead",
          base_commit: { sha: release },
          merge_base_commit: { sha: release },
        };
      if (s.state.priorNativeRequest && path === attempt)
        return structuredClone(s.state.priorNativeRequest);
      if (path === ROOT + "/actions/runs/80/attempts/" + run.run_attempt)
        return { ...structuredClone(run), conclusion: s.state.exactCIConclusion ?? run.conclusion };
      if (
        path === ROOT + "/actions/runs/80/attempts/2/jobs?per_page=100" &&
        s.state.priorNativeRequest
      )
        return {
          jobs: [
            {
              id: 850,
              name: "admission",
              run_id: 80,
              run_attempt: 2,
              head_sha: release,
              status: "in_progress",
            },
          ],
        };
      if (path === ROOT + "/actions/runs/80") return structuredClone(run);
      if (path === ROOT + "/actions/workflows/factory-ci.yml")
        return { id: 22, path: native.CI_WORKFLOW, state: "active" };
      if (path === attempt + "/jobs?per_page=100") {
        if (s.state.ciGateOnly) {
          const jobs = require("./helpers/native-ci-fixture.cjs").deniedNativeJobs({
            runId: 80,
            runAttempt: 1,
            head: release,
          });
          if (s.state.ciUnknownTiming) jobs[0].completed_at = null;
          return { jobs, total_count: jobs.length };
        }
        const jobs = Object.keys(native.CI_TIMEOUTS).map((name, index) => ({
          id: 810 + index,
          run_id: 80,
          run_attempt: 1,
          name,
          head_sha: release,
          status: "completed",
          conclusion: s.state.ciJobConclusion ?? "success",
          started_at: "2026-11-29T08:01:00Z",
          completed_at: "2026-11-29T08:01:02Z",
        }));
        return { jobs, total_count: jobs.length };
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const { AutomaticMerger } = require("../factory/merge.cjs");
  const { AUTOMATIC_WORKFLOW_REF } = require("../factory/policy.cjs");
  const merger = new AutomaticMerger(
    api,
    { enabled: true, automatic: true, autoMerge: true, appSlug: "factory" },
    {
      repository: repo.full_name,
      actor: "haideearus",
      triggeringActor: "haideearus",
      event: "workflow_dispatch",
      ref: "refs/heads/main",
      workflowRef: AUTOMATIC_WORKFLOW_REF,
      workflowSha: hostHead,
      runId: owner.runId,
      runAttempt: owner.runAttempt,
      ticket: s.ticket.issue,
      phase: "code",
      slot: "cycle1",
      head: s.ticket.head,
    }
  );
  merger.controller.ciLifecycle = async () => ({
    ok: true,
    runId: "321",
    runAttempt: 1,
    head: s.ticket.head,
  });
  merger.pr = async () => ({ ...pull, mergeable: true, mergeable_state: "clean" });
  merger.checks = async () => ({ passed: true });
  merger.verifyLifecycleReview = async () => true;
  const tryMerge = () =>
    merger.mergeLifecycle({
      store: s.store,
      lifecycleId: s.ticket.id,
      pullRequest: 33,
      repositoryId: String(repo.id),
      actorId: String(actor.id),
    });
  assert.equal((await tryMerge()).reason, "HOLD_CI_MERGE_PENDING");
  s.state.terminal = true;
  s.state.outcome = "failed";
  return {
    s,
    owner,
    release,
    requests,
    pull,
    run,
    tryMerge,
    supersede: () => {
      main = olderMain;
    },
    finish: () => completionListener(s, worker)({ api }),
    ciArgs: { store: s.store, api, runId: "80", runAttempt: 1 },
    current: async () => (await s.store.load(s.ticket.id)).lifecycle,
  };
}

function bindSignedMainAttempt({ ciArgs, run }, overrides = {}) {
  const { bindReservedNativeCI } = require("../factory/ci-admission.cjs");
  return bindReservedNativeCI({
    ...ciArgs,
    notification: {
      workflowId: run.workflow_id,
      repositoryId: run.repository.id,
      event: run.event,
      head: run.head_sha,
      branch: run.head_branch,
      actorId: run.actor.id,
      triggeringActorId: run.triggering_actor.id,
      ...overrides,
    },
  });
}

test("the signed first-main wake recovers a bound squash escrow before native admission", async () => {
  const x = await lostSquash();
  const { s, owner, release, ciArgs } = x;
  const before = await s.store.read();
  const escrow = before.state.nativeMerges["33"];
  assert.equal(escrow.mergeGrantId, owner.grantId);
  assert.equal(escrow.releaseSha, null);
  assert.equal(before.state.sources["release:" + release], undefined);
  assert.equal((await bindSignedMainAttempt(x, { actorId: 999 })).ok, false);
  assert.equal((await s.store.read()).ref, before.ref);
  const result = await bindSignedMainAttempt(x);
  assert.equal(result.ok, true, result.reason);
  const bound = await s.store.read();
  const key = native.routeKey({ event: "push", headBranch: "main", head: release });
  const root = bound.state.sources["release:" + release];
  assert.equal(bound.state.nativeMerges["33"].releaseSha, release);
  assert.equal(bound.state.nativeCI[key].lifecycleId, root);
  const { lifecycle } = await s.store.load(root, bound);
  assert.equal(lifecycle.policyId, escrow.profileId);
  assert.equal(lifecycle.reserved.runnerMs, escrow.runnerMs);
  assert.equal(Object.keys(lifecycle.runnerBudget.grants).length, 1);
  const grant = lifecycle.runnerBudget.grants[native.runnerGrantId(key, 1)];
  assert.equal(grant.run.runId, ciArgs.runId);
  assert.equal(grant.run.runAttempt, 1);
  const authorized = await require("../factory/ci-admission.cjs").authorizeNativeCI({
    ...ciArgs,
    context: { runId: ciArgs.runId, runAttempt: 1, workflowSha: release },
  });
  assert.equal(authorized.ok, true, authorized.reason);
  assert.equal((await bindSignedMainAttempt(x)).ok, true);
  assert.equal((await s.store.read()).ref, bound.ref);
  assert.equal(x.requests.filter(({ method }) => method === "PUT").length, 1);
});

for (const scenario of ["unmerged", "wrong parent", "unbound escrow", "stopped"]) {
  test(`the signed first-main wake holds ${scenario} squash evidence without granting a runner`, async () => {
    const x = await lostSquash({ accepted: scenario !== "unmerged" });
    const { s, release } = x;
    if (scenario === "wrong parent") s.state.squashParent = "1".repeat(40);
    if (scenario === "unbound escrow") {
      const current = await s.store.read();
      delete current.state.nativeMerges["33"].mergeGrantId;
      await s.store.save(current.state, {}, current.ref);
    }
    if (scenario === "stopped") {
      const current = await s.store.read();
      await s.store.save({ ...current.state, stopped: true }, {}, current.ref);
    }
    const before = await s.store.read();
    assert.equal((await bindSignedMainAttempt(x)).ok, false);
    const held = await s.store.read();
    assert.equal(held.ref, before.ref);
    assert.equal(held.state.sources["release:" + release], undefined);
  });
}

test("the signed first-main wake cannot grant a runner if a stop races squash verification", async () => {
  const x = await lostSquash();
  const { s, release } = x;
  s.state.onReleaseHead = async () => {
    delete s.state.onReleaseHead;
    const current = await s.store.read();
    await s.store.save({ ...current.state, stopped: true }, {}, current.ref);
  };
  assert.equal((await bindSignedMainAttempt(x)).ok, false);
  const stopped = await s.store.read();
  assert.equal(stopped.state.stopped, true);
  assert.equal(stopped.state.sources["release:" + release], undefined);
  assert.equal(stopped.state.nativeMerges["33"].releaseSha, null);
});

test("the release CI grant CAS refuses an originating merge overrun recorded after release admission", async () => {
  const { settleGrant } = require("../factory/resource-policy.cjs");
  const x = await lostSquash();
  const { s, owner, release } = x;
  let mainReads = 0;
  s.state.onReleaseHead = async () => {
    if (++mainReads !== 2) return;
    const snapshot = await s.store.read();
    assert.ok(snapshot.state.sources["release:" + release]);
    const { lifecycle } = await s.store.load(owner.lifecycleId, snapshot);
    const { run } = lifecycle.runnerBudget.grants[owner.grantId];
    const jobs = lifecycle.runnerBudget.profile.jobs.merge.map(({ key }, i) => ({
      ...run,
      key,
      jobId: String(451 + i),
      status: "completed",
      conclusion: "failure",
      startedAt: "2026-11-29T08:01:00.000Z",
      completedAt: "2026-11-29T08:08:00.000Z",
    }));
    const metered = settleGrant({
      lifecycle,
      grantId: owner.grantId,
      terminalEvidence: { run, jobs, evidenceDigest: c.hash({ run, jobs }) },
    });
    assert.equal(metered.reason, "HOLD_RUNNER_OVERRUN");
    await s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: owner.lifecycleId, mutationId: "merge-overrun-fixture" },
      () => ({ lifecycle: metered.lifecycle })
    );
  };
  const result = await bindSignedMainAttempt(x);
  assert.equal(result.ok, false, result.reason);
  const after = await s.store.read();
  const { lifecycle: ticket } = await s.store.load(owner.lifecycleId, after);
  assert.equal(ticket.runnerBudget.grants[owner.grantId].status, "overrun");
  assert.equal(after.state.nativeMerges["33"].releaseSha, null);
  const { lifecycle: root } = await s.store.load(after.state.sources["release:" + release], after);
  assert.equal(root.reserved.runnerMs, 0);
  assert.deepEqual(Object.keys(root.runnerBudget.grants), []);
});

test("a lost successful squash is recovered once and waits for exact native main CI", async () => {
  const { s, owner, release, requests, run, finish, ciArgs, current } = await lostSquash();
  const recovered = await finish();
  assert.equal(recovered.reason, "MERGE_RECOVERED");
  assert.equal(recovered.status, "waiting-ci");
  assert.equal(recovered.phase, "deployment");
  const waiting = await current();
  assert.equal(waiting.reason, "CURRENT_MAIN_CI_REQUIRED");
  assert.equal(waiting.head, s.ticket.head);
  assert.deepEqual(waiting.approved, s.ticket.approved);
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets, {});
  assert.equal(snapshot.state.nativeMerges["33"].releaseSha, release);
  const releaseId = snapshot.state.sources["release:" + release];
  const proof = snapshot.state.mutations["stage-release:" + c.hash(owner.grantId)];
  const receipt = await s.store.readJson(proof.path, snapshot.ref, proof.digest);
  assert.equal(receipt.completion.outcome, "failed");
  assert.equal(receipt.completion.disposition, "merge-recovered");
  assert.equal(receipt.completion.releaseSha, release);
  assert.equal((await finish()).reason, "HOLD_STAGE_OWNER");
  const ci = require("../factory/ci-admission.cjs");
  assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
  const nativeGrant = (await s.store.load(releaseId)).lifecycle;
  assert.equal(nativeGrant.reserved.runnerMs, snapshot.state.nativeMerges["33"].runnerMs);
  const permitted = await ci.authorizeNativeCI({
    ...ciArgs,
    context: { runId: "80", runAttempt: 1, workflowSha: release },
  });
  assert.equal(permitted.ok, true, permitted.reason);
  assert.equal((await current()).status, "waiting-ci");
  run.status = "completed";
  run.conclusion = "success";
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
  const next = await current();
  assert.equal(next.status, "awaiting-production-approval");
  assert.deepEqual(next.runnerBudget, waiting.runnerBudget);
  assert.equal(next.consumed.runnerMs, waiting.consumed.runnerMs);
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
  assert.ok(
    requests
      .slice(requests.findIndex(({ method }) => method === "PUT") + 1)
      .every(({ method }) => method === "GET")
  );
});

test("a completed main CI wake reconciles an existing squash escrow after both earlier events were missed", async () => {
  const { s, release, run, ciArgs, finish, requests } = await lostSquash();
  const ci = require("../factory/ci-admission.cjs");
  s.state.ciGateOnly = true;
  run.status = "completed";
  run.conclusion = "failure";
  const initial = await s.store.read();
  assert.equal(initial.state.sources["release:" + release], undefined);
  s.state.ciUnknownTiming = true;
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, false);
  assert.equal((await s.store.read()).ref, initial.ref);
  s.state.ciUnknownTiming = false;
  assert.equal((await ci.settleNativeCI(ciArgs)).reason, "CI_MISSED_ADMISSION_RECORDED");
  const recorded = await s.store.read();
  assert.equal(recorded.state.nativeMerges["33"].releaseSha, release);
  const { lifecycle } = await s.store.load(recorded.state.sources["release:" + release], recorded);
  assert.equal(lifecycle.consumed.runnerMs, 48000);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal((await finish()).status, "waiting-ci");
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
});

test("a native main full rerun can recover a missed first attempt from the exact squash escrow", async () => {
  const { s, release, run, ciArgs, requests } = await lostSquash();
  const ci = require("../factory/ci-admission.cjs");
  s.state.ciGateOnly = true;
  s.state.priorNativeRequest = {
    ...structuredClone(run),
    status: "completed",
    conclusion: "failure",
  };
  run.run_attempt = 2;
  const second = { ...ciArgs, runAttempt: 2 };
  assert.equal((await ci.bindNativeCI(second)).reason, "HOLD_CI_LEDGER_CHANGED");
  const caughtUp = await s.store.read();
  const releaseId = caughtUp.state.sources["release:" + release];
  assert.equal(caughtUp.state.nativeMerges["33"].releaseSha, release);
  assert.equal((await s.store.load(releaseId)).lifecycle.consumed.runnerMs, 48000);
  assert.equal((await ci.bindNativeCI(second)).reason, "HOLD_CI_RESERVING");
  assert.equal((await ci.bindNativeCI(second)).ok, true);
  assert.equal(
    (
      await ci.authorizeNativeCI({
        ...second,
        context: { runId: "80", runAttempt: 2, workflowSha: release },
      })
    ).ok,
    true
  );
  assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
});

test("squash recovery advances to named approval if exact native CI settled first", async () => {
  const { finish, run, ciArgs, current } = await lostSquash();
  const ci = require("../factory/ci-admission.cjs");
  assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
  assert.equal((await current()).phase, "merge");
  const recovered = await finish();
  assert.equal(recovered.reason, "MERGE_RECOVERED");
  assert.equal((await current()).status, "awaiting-production-approval");
});

test("open, wrong-parent and superseded squash evidence stays held without a repeat PUT", async () => {
  for (const scenario of ["open", "wrong-parent", "superseded"]) {
    const { s, owner, release, requests, finish, supersede } = await lostSquash({
      accepted: scenario !== "open",
    });
    if (scenario === "wrong-parent") s.state.squashParent = "1".repeat(40);
    if (scenario === "superseded") supersede();
    const result = await finish();
    assert.equal(result.ok, false, scenario);
    assert.equal(
      result.reason,
      scenario === "superseded" ? "HOLD_CI_RELEASE_SUPERSEDED" : "SIDE_EFFECT_UNCERTAIN"
    );
    const snapshot = await s.store.read();
    assert.equal(snapshot.state.sources["release:" + release], undefined);
    assert.deepEqual(snapshot.state.activeTickets[s.ticket.id], owner);
    assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
  }
});

test("successful historical CI cannot make a superseded recovered merge eligible for approval", async () => {
  const { finish, run, ciArgs, current, supersede } = await lostSquash();
  assert.equal((await finish()).status, "waiting-ci");
  const ci = require("../factory/ci-admission.cjs");
  assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  supersede();
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
  assert.equal((await current()).status, "waiting-ci");
});

test("a recovered merge cannot enter approval through a generic ledger mutation", async () => {
  const { s, finish } = await lostSquash();
  assert.equal((await finish()).status, "waiting-ci");
  const snapshot = await s.store.read();
  await assert.rejects(
    s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: s.ticket.id, mutationId: "forged-recovered-approval" },
      ({ lifecycle }) => ({
        lifecycle: { ...lifecycle, status: "awaiting-production-approval", reason: null },
      })
    ),
    /requires current native main CI/
  );
  assert.equal((await s.store.read()).ref, snapshot.ref);
});

test("failed native CI and a concurrent owner stop leave recovered merges waiting", async () => {
  for (const stopped of [false, true]) {
    const { s, run, finish, ciArgs, current } = await lostSquash();
    assert.equal((await finish()).status, "waiting-ci");
    const ci = require("../factory/ci-admission.cjs");
    assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
    run.status = "completed";
    run.conclusion = stopped ? "success" : "failure";
    s.state.ciJobConclusion = stopped ? "success" : "failure";
    if (stopped) {
      s.state.onReleaseHead = async () => {
        s.state.onReleaseHead = null;
        const snapshot = await s.store.read();
        await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
      };
    }
    assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
    assert.equal((await current()).status, "waiting-ci");
    assert.equal((await s.store.read()).state.stopped, stopped);
  }
});

test("a newer native main rerun arriving during the final read holds named approval", async () => {
  const { s, run, finish, ciArgs, current } = await lostSquash();
  assert.equal((await finish()).status, "waiting-ci");
  const ci = require("../factory/ci-admission.cjs");
  assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  s.state.onReleaseHead = () => {
    s.state.onReleaseHead = null;
    run.run_attempt = 2;
    run.status = "in_progress";
    run.conclusion = null;
  };
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
  assert.equal((await current()).status, "waiting-ci");
});

test("a successful latest summary cannot override a failed exact main CI attempt", async () => {
  const { s, run, finish, ciArgs, current } = await lostSquash();
  assert.equal((await finish()).status, "waiting-ci");
  const ci = require("../factory/ci-admission.cjs");
  assert.equal((await ci.bindNativeCI(ciArgs)).ok, true);
  run.status = "completed";
  run.conclusion = "success";
  s.state.exactCIConclusion = "failure";
  assert.equal((await ci.settleNativeCI(ciArgs)).ok, true);
  assert.equal((await current()).status, "waiting-ci");
});

async function retryStageFixture(options = {}) {
  const s = await setup({ phase: "review", witnessed: true, ...options });
  const worker = s.create();
  assert.equal((await worker.dispatch(s.inputs)).ok, true);
  const load = async () => (await s.store.load(s.ticket.id)).lifecycle;
  const selection = (snapshot, lifecycle, at) =>
    engine.selectNextStage({
      state: snapshot.state,
      queue: [lifecycle],
      now: new Date(at).toISOString(),
    });
  const claim = (snapshot, selected, id, at) =>
    engine.claimStage({
      store: s.store,
      api: s.inputs.api,
      selection: selected,
      expectedRef: snapshot.ref,
      grantId: id,
      now: at,
      identity: { workflowPath, workflowSha: hostHead, head: s.ticket.head, requestKey: id },
    });
  return {
    s,
    load,
    selection,
    claim,
    async finish(errorCode, evidenceDigest = c.hash("stable failing check")) {
      s.state.terminal = true;
      s.state.outcome = "failed";
      s.state.failureMarker = errorCode
        ? "Factory failure " + errorCode + " " + evidenceDigest
        : null;
      return completionListener(
        s,
        worker
      )({
        event: {
          ...completionEvent,
          workflow_run: { ...completionEvent.workflow_run, id: s.state.runId },
        },
      });
    },
    async next() {
      const snapshot = await s.store.read();
      const lifecycle = await load();
      const due = Date.parse(lifecycle.nextEligibleAt);
      s.clock.value = due;
      const id = "fixture-retry-" + (s.state.runId + 1);
      const chosen = selection(snapshot, lifecycle, due);
      assert.equal(chosen.ok, true, chosen.reason);
      assert.equal((await claim(snapshot, chosen, id, due)).ok, true);
      s.state.runId++;
      s.state.response = { workflow_run_id: s.state.runId };
      s.state.terminal = false;
      const sent = await worker.dispatch({ ...s.inputs, grantId: id });
      assert.equal(sent.ok, true, sent.reason);
    },
  };
}

test("exact terminal triage settles once and retries when GitHub skipped its observer", async (t) => {
  for (const conclusion of ["failure", "timed_out"]) {
    await t.test(conclusion, async () => {
      const fixture = await retryStageFixture({ phase: "triage" });
      const { s, load } = fixture;
      const snapshot = await s.store.read();
      const owner = snapshot.state.activeTickets[s.ticket.id];
      const transport = s.create();
      const input = { store: s.store, api: s.inputs.api, transport, owner };
      s.state.terminal = true;
      s.state.runOverrides = { conclusion };
      s.state.jobOverrides = { conclusion, runner_id: 17 };
      s.state.observerOverrides = {
        conclusion: "skipped", started_at: null, completed_at: null, runner_id: null, steps: [],
      };
      const observed = await transport.readTerminal(input);
      assert.equal(observed.ok, true, observed.reason);
      await s.store.mutateLifecycle({
        expectedRef: snapshot.ref, id: owner.lifecycleId, mutationId: "stage-timing:" + c.hash(owner.grantId),
      }, ({ lifecycle }) => {
        const debited = r.settleGrant({ lifecycle, grantId: owner.grantId, terminalEvidence: observed.evidence });
        assert.equal(debited.settled, true);
        return { lifecycle: debited.lifecycle };
      });
      const charged = await load();
      const { completeOwnedStage } = require("../factory/stage-completion.cjs");
      const completed = await completeOwnedStage(input);
      assert.equal(completed.ok, true, completed.reason);
      const queued = await load();
      assert.equal(queued.phase, "triage");
      assert.equal(queued.status, "queued");
      assert.equal(queued.reason, "STAGE_RETRY_SCHEDULED");
      assert.equal(queued.stageFailure.errorCode, "INFRASTRUCTURE_UNAVAILABLE");
      assert.deepEqual(queued.approved, charged.approved);
      assert.deepEqual(queued.consumed, charged.consumed);
      assert.deepEqual(queued.runnerBudget.grants, charged.runnerBudget.grants);
      assert.ok(Date.parse(queued.nextEligibleAt) > s.clock.value);
      const released = await s.store.read();
      assert.deepEqual(released.state.activeTickets, {});
      await completeOwnedStage(input);
      assert.equal((await s.store.read()).ref, released.ref);
      assert.equal(s.state.posts, 1, "settlement does not dispatch the retry");
    });
  }
});

test("triage cannot infer a failure without an exact failed producer and skipped observer", async (t) => {
  const cases = [
    { name: "passing producer", run: "success", producer: "success", runner: 17, observer: "skipped" },
    { name: "unassigned producer", run: "failure", producer: "failure", runner: null, observer: "skipped" },
    { name: "attempted observer", run: "failure", producer: "failure", runner: 17, observer: "failure" },
  ];
  for (const { name, run, producer, runner, observer } of cases) {
    await t.test(name, async () => {
      const { s } = await retryStageFixture({ phase: "triage" });
      const snapshot = await s.store.read();
      const owner = snapshot.state.activeTickets[s.ticket.id];
      s.state.terminal = true;
      s.state.runOverrides = { conclusion: run };
      s.state.jobOverrides = { conclusion: producer, runner_id: runner };
      s.state.observerOverrides = {
        conclusion: observer,
        ...(observer === "skipped" ? { started_at: null, completed_at: null, runner_id: null } : {}),
        steps: [],
      };
      const result = await s.create().readOutcome({ store: s.store, api: s.inputs.api, owner });
      assert.equal(result.reason, runner ? "HOLD_STAGE_OUTCOME_EVIDENCE" : "HOLD_STAGE_JOB_ROSTER");
      assert.equal(result.outcome, undefined);
    });
  }
});

test("an unchanged deterministic failure parks the same lifecycle after a delayed retry", async () => {
  const fixture = await retryStageFixture();
  const { s, load } = fixture;
  const first = await fixture.finish("CHECK_FAILED");
  assert.equal(first.reason, "STAGE_RETRY_SCHEDULED");
  assert.equal(first.status, "queued");
  const delayed = await load();
  assert.ok(Date.parse(delayed.nextEligibleAt) > s.clock.value);
  assert.equal(delayed.phase, "review");
  assert.deepEqual(delayed.approved, s.ticket.approved);
  const snapshot = await s.store.read();
  assert.deepEqual(snapshot.state.activeTickets, {});
  const target = fixture.selection(snapshot, delayed, Date.parse(delayed.nextEligibleAt));
  assert.equal(target.ok, true);
  assert.equal(
    (await fixture.claim(snapshot, target, "early-retry", Date.parse(delayed.nextEligibleAt)))
      .reason,
    "HOLD_STAGE_NOT_DUE"
  );
  assert.equal((await s.store.read()).ref, snapshot.ref);

  await fixture.next();
  const sameFailure = await fixture.finish("CHECK_FAILED");
  assert.equal(sameFailure.reason, "NO_PROGRESS");
  const parked = await load();
  assert.equal(parked.kind, "ticket");
  assert.equal(parked.phase, "review");
  assert.equal(parked.status, "held-evidence");
  assert.equal(parked.nextEligibleAt, null);
  assert.deepEqual(parked.approved, delayed.approved);
  assert.equal(parked.consumed.runnerMs, 2 * delayed.consumed.runnerMs);
  assert.equal(parked.stageFailure.fingerprint, delayed.stageFailure.fingerprint);
  const other = r.initializeRunnerBudget(f.lifecycle("issue:11"), parked.runnerBudget.profile);
  await f.admit(s.store, other, "admit-after-park");
  const latest = await s.store.read();
  assert.deepEqual(latest.state.activeTickets, {});
  const next = engine.selectNextStage({
    state: latest.state,
    queue: [parked, other],
    now: new Date(s.clock.value).toISOString(),
  });
  assert.equal(next.lifecycleId, other.id);
  assert.equal((await fixture.claim(latest, next, "different-ticket", s.clock.value)).ok, true);
  assert.equal((await s.store.read()).state.stageIntent.lifecycleId, other.id);
});

test("changed retry evidence can progress and a transient wait does not erase deterministic history", async () => {
  const fixture = await retryStageFixture();
  assert.equal((await fixture.finish("CHECK_FAILED")).reason, "STAGE_RETRY_SCHEDULED");
  const first = await fixture.load();
  await fixture.next();
  assert.equal(
    (await fixture.finish("CHECK_FAILED", c.hash("different exact failing check"))).reason,
    "STAGE_RETRY_SCHEDULED"
  );
  const second = await fixture.load();
  assert.notEqual(second.stageFailure.fingerprint, first.stageFailure.fingerprint);
  await fixture.next();
  assert.equal(
    (await fixture.finish("INFRASTRUCTURE_UNAVAILABLE")).reason,
    "STAGE_RETRY_SCHEDULED"
  );
  assert.equal(
    (await fixture.load()).stageFailure.deterministicFingerprint,
    second.stageFailure.fingerprint
  );
  await fixture.next();
  assert.equal(
    (await fixture.finish("CHECK_FAILED", c.hash("different exact failing check"))).reason,
    "NO_PROGRESS"
  );
});

test("untagged or stale failure never creates automatic retry eligibility", async () => {
  const missing = await retryStageFixture();
  const one = await missing.finish();
  assert.equal(one.status, "held-evidence");
  assert.equal((await missing.load()).stageFailure, undefined);
  const stale = await retryStageFixture();
  stale.s.state.issueOverrides = { body: "Changed accepted issue scope" };
  const two = await stale.finish("CHECK_FAILED");
  assert.equal(two.reason, "EVIDENCE_STALE");
  assert.equal(two.status, "held-evidence");
  assert.equal(two.nextEligibleAt, null);
  const unready = await retryStageFixture();
  unready.s.state.issueOverrides = { labels: [] };
  assert.equal((await unready.finish("CHECK_FAILED")).reason, "EVIDENCE_STALE");
});

test("retry holds when the same lifecycle cannot fund another protected stage", async () => {
  const fixture = await retryStageFixture({ totalRunnerMs: 1082997 });
  fixture.s.state.extraStageSeconds = 355;
  const result = await fixture.finish("CHECK_FAILED");
  assert.equal(result.status, "held-resources");
  assert.equal(result.reason, "RUN_RESOURCES_EXHAUSTED");
  assert.equal(result.nextEligibleAt, null);
  const { lifecycle } = await fixture.s.store.load(fixture.s.ticket.id);
  assert.deepEqual(lifecycle.approved, fixture.s.ticket.approved);
  assert.equal(lifecycle.consumed.runnerMs, 363998);
});

test("ordinary lifecycle writes cannot shorten a delay or release a no-progress hold", async () => {
  const fixture = await retryStageFixture();
  const { s } = fixture;
  const mutate = async (id, fields) => {
    const snapshot = await s.store.read();
    await assert.rejects(
      s.store.mutateLifecycle(
        { expectedRef: snapshot.ref, id: s.ticket.id, mutationId: id },
        ({ lifecycle }) => ({ lifecycle: { ...lifecycle, ...fields } })
      ),
      /Retry eligibility requires fresh protected evidence/
    );
    assert.equal((await s.store.read()).ref, snapshot.ref);
  };
  assert.equal((await fixture.finish("CHECK_FAILED")).reason, "STAGE_RETRY_SCHEDULED");
  await mutate("unsafe-delay-clear", { nextEligibleAt: null });
  await fixture.next();
  assert.equal((await fixture.finish("CHECK_FAILED")).reason, "NO_PROGRESS");
  await mutate("unsafe-requeue", { status: "queued", reason: null });
});

test("an ordinary head change cannot erase a settled failure fingerprint", async () => {
  const fixture = await retryStageFixture();
  const { s } = fixture;
  assert.equal((await fixture.finish("CHECK_FAILED")).reason, "STAGE_RETRY_SCHEDULED");
  const { fingerprint } = (await fixture.load()).stageFailure;
  await fixture.next();
  for (const [index, head] of ["b".repeat(40), s.ticket.head].entries()) {
    const snapshot = await s.store.read();
    await s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: s.ticket.id, mutationId: "change-then-restore-" + index },
      ({ lifecycle }) => ({ lifecycle: { ...lifecycle, head } })
    );
    assert.equal((await fixture.load()).stageFailure.fingerprint, fingerprint);
  }
  assert.equal((await fixture.finish("CHECK_FAILED")).reason, "NO_PROGRESS");
});

test("malformed observer failure and a concurrent stop cannot authorize a retry", async () => {
  const malformed = await retryStageFixture();
  assert.equal((await malformed.finish("UNTRUSTED_INPUT")).reason, "HOLD_STAGE_OUTCOME_EVIDENCE");
  const held = await malformed.s.store.read();
  assert.ok(held.state.activeTickets[malformed.s.ticket.id]);
  assert.equal((await malformed.load()).stageFailure, undefined);

  const stopped = await retryStageFixture();
  stopped.s.state.onIssue = async () => {
    stopped.s.state.onIssue = null;
    const snapshot = await stopped.s.store.read();
    await stopped.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  };
  assert.equal((await stopped.finish("CHECK_FAILED")).reason, "FACTORY_STOPPED");
  const after = await stopped.s.store.read();
  assert.equal(after.state.stopped, true);
  assert.ok(after.state.activeTickets[stopped.s.ticket.id]);
  assert.equal((await stopped.load()).stageFailure, undefined);
});

test("the protected listener has one completion event and no model or deployment credentials", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const workflow = require("js-yaml").load(
    fs.readFileSync(
      path.join(__dirname, "../../.github/workflows/factory-lifecycle-completion.yml"),
      "utf8"
    )
  );
  assert.deepEqual(workflow.on, {
    workflow_run: { workflows: ["Factory lifecycle stage"], types: ["completed"] },
  });
  const job = workflow.jobs.complete;
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job["timeout-minutes"], 2);
  assert.match(job.if, /FACTORY_LIFECYCLE_MODE == 'runner-time'/);
  assert.equal(job.steps[0].with["persist-credentials"], false);
  assert.equal(job.steps.at(-1).run, "node scripts/factory/stage-completion-cli.cjs");
  assert.doesNotMatch(
    JSON.stringify(workflow),
    /ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|RENDER_DEPLOY_HOOK|DATABASE_URL/
  );
});

function childEnvironment(s, job) {
  return {
    ...s.inputs.env,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: repo.full_name + "/" + workflowPath + "@refs/tags/" + tag,
    GITHUB_REF: "refs/tags/" + tag,
    GITHUB_WORKFLOW_SHA: hostHead,
    GITHUB_SHA: hostHead,
    GITHUB_RUN_ID: "45",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "600",
    GITHUB_JOB: job,
  };
}

async function triagePair(s, transport, nonce, job, env = {}) {
  return require("../factory/stage-child.cjs").runTriage({
    ...s.inputs,
    transport,
    mode: job,
    env: { ...childEnvironment(s, job), ...env },
    inputs: { grant_id: grantId, controller_sha: hostHead, nonce },
  });
}

test("protected triage uses one grant for both isolated jobs and settles both before code queues", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  const stage = await triagePair(s, adapter, owner.dispatch.nonce, "stage");
  assert.deepEqual(stage, { ok: true, outcome: "passed" });
  assert.equal(s.state.issueReads, 1);
  const observe = await triagePair(s, adapter, owner.dispatch.nonce, "observe", {
    FACTORY_PRIOR_TRIAGE_OUTCOME: stage.outcome,
  });
  assert.deepEqual(observe, { ok: true, outcome: "passed" });
  assert.equal(s.state.issueReads, 2);
  assert.equal((await s.store.read()).state.activeTickets[s.ticket.id].grantId, grantId);
  s.state.terminal = true;
  s.state.runOverrides = {};
  s.state.outcome = observe.outcome;
  const finish = completionListener(s, adapter);
  assert.deepEqual(await finish(), {
    ok: true,
    lifecycleId: s.ticket.id,
    phase: "code",
    status: "queued",
  });
  const { lifecycle } = await s.store.load(s.ticket.id);
  // GitHub's second-resolution timestamps reserve an extra 999 ms per job.
  assert.equal(lifecycle.consumed.runnerMs, 4000 + 3000 + 2 * 999);
  assert.equal(lifecycle.consumed.outputTokens, 0);
  assert.equal((await finish()).reason, "HOLD_STAGE_OWNER");
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
});

test("the exact completed run releases one slot and hands off to one admitted queued issue", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const original = await adapter.dispatch(s.inputs);
  assert.equal(original.ok, true);
  const nextIssue = {
    ...triageIssue,
    number: 11,
    title: "Fix the new filter bug",
  };
  const waiting = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:11", criteriaHash(nextIssue)), phase: "triage" },
    s.ticket.runnerBudget.profile
  );
  await f.admit(s.store, waiting, "admit-while-working");
  s.state.terminal = true;
  const { OWNER, OWNER_ID, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
  const controller = (id, event, file, createdAt) => ({
    id,
    run_attempt: 1,
    status: "in_progress",
    event,
    path: ".github/workflows/" + file,
    created_at: new Date(createdAt).toISOString(),
    head_branch: "main",
    head_sha: hostHead,
    repository: repo,
    head_repository: repo,
    actor: { login: OWNER, id: OWNER_ID },
    triggering_actor: { login: OWNER, id: OWNER_ID },
  });
  const api = {
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/480")
        return controller(480, "schedule", "factory-automatic.yml", now);
      if (method === "GET" && path === ROOT + "/actions/runs/481")
        return controller(
          481,
          "workflow_run",
          "factory-lifecycle-completion.yml",
          now - PICKUP_WINDOW_MS
        );
      if (method === "GET" && path.startsWith(ROOT + "/issues?")) {
        assert.deepEqual((await s.store.read()).state.activeTickets, {});
        return [triageIssue, nextIssue];
      }
      if (method === "GET" && path === ROOT + "/issues/11") return nextIssue;
      if (method === "POST" && path.endsWith("/dispatches")) {
        s.state.runId = 46;
        s.state.response = { workflow_run_id: 46 };
        s.state.terminal = false;
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const { continueAfterStage, pickupStage } = require("../factory/stage-pickup.cjs");
  const periodic = await pickupStage({
    store: s.store,
    api,
    services: s.inputs.services,
    transport: adapter,
    now: () => now,
    env: {
      ...s.inputs.env,
      ...completionEnvironment,
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_WORKFLOW_REF:
        repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "480",
      FACTORY_ENABLED: "true",
      FACTORY_AUTOMATION_ENABLED: "true",
    },
  });
  assert.equal(periodic.reason, "WORKER_BUSY");
  const completion = (event = completionEvent, env = {}) =>
    continueAfterStage({
      store: s.store,
      api,
      env: {
        ...s.inputs.env,
        ...completionEnvironment,
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RUN_ID: "481",
        FACTORY_ENABLED: "true",
        FACTORY_AUTOMATION_ENABLED: "true",
        ...env,
      },
      event,
      services: s.inputs.services,
      transport: adapter,
      now: () => now,
    });
  assert.equal(
    (await completion(completionEvent, { GITHUB_RUN_ATTEMPT: "2" })).reason,
    "HOLD_STAGE_PICKUP_PROVENANCE"
  );
  assert.equal(
    (await completion({ ...completionEvent, action: "requested" })).reason,
    "HOLD_STAGE_EVENT_PROVENANCE"
  );
  assert.equal(s.state.posts, 1);
  assert.equal((await s.store.read()).state.activeTickets[s.ticket.id].runId, "45");

  const result = await completion();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.nextDispatched, true, result.nextReason);
  const after = await s.store.read();
  assert.equal(after.state.activeTickets[waiting.id].runId, "46");
  const held = await s.store.readJson("supervision/480.json", after.ref);
  const resumed = await s.store.readJson("supervision/481.json", after.ref);
  assert.equal(held.window, resumed.window);
  assert.equal(held.decision.reason, "WORKER_BUSY");
  assert.equal(resumed.source, "completion");
  assert.equal(resumed.decision.lifecycleId, waiting.id);
  assert.equal((await s.store.load(s.ticket.id, after)).lifecycle.phase, "code");
  assert.equal(s.state.posts, 2);
  assert.equal((await completion()).reason, "HOLD_STAGE_OWNER");
  assert.equal(s.state.posts, 2);
});

test("a new report can queue during authorization, triage, and terminal evidence reads", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  const enqueueOnRead = (hook, issue) => {
    s.state[hook] = async () => {
      delete s.state[hook];
      await f.admit(s.store, f.lifecycle("issue:" + issue), "admit-while-busy-" + issue);
    };
  };
  enqueueOnRead("onAttempt", 11);
  enqueueOnRead("onIssue", 12);
  const stage = await triagePair(s, adapter, owner.dispatch.nonce, "stage");
  assert.deepEqual(stage, { ok: true, outcome: "passed" });
  const observe = await triagePair(s, adapter, owner.dispatch.nonce, "observe", {
    FACTORY_PRIOR_TRIAGE_OUTCOME: stage.outcome,
  });
  assert.deepEqual(observe, { ok: true, outcome: "passed" });
  s.state.terminal = true;
  s.state.runOverrides = {};
  enqueueOnRead("onJobs", 13);
  assert.equal((await completionListener(s, adapter)()).ok, true);
  for (const issue of [11, 12, 13]) {
    const { lifecycle } = await s.store.load(f.lifecycle("issue:" + issue).id);
    assert.equal(lifecycle.status, "queued");
  }
});

test("a concurrent intake CAS conflict is re-read in the same completion invocation", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  let reads = 0;
  const finish = completionListener(s, {
    ...adapter,
    async readOutcome(input) {
      const evidence = await adapter.readOutcome(input);
      if (++reads === 1)
        await f.admit(s.store, f.lifecycle("issue:11"), "admit-before-completion-cas");
      return evidence;
    },
  });
  assert.equal((await finish()).ok, true);
  assert.equal(reads, 2);
  assert.equal((await s.store.load(s.ticket.id)).lifecycle.consumed.runnerMs, 8998);
  assert.equal((await s.store.load(f.lifecycle("issue:11").id)).lifecycle.status, "queued");
});

test("a real metadata ref PATCH conflict re-evaluates the terminal owner once", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  let interleaved = false;
  const request = s.api.request.bind(s.api);
  s.api.request = async (method, path, body) => {
    if (!interleaved && method === "PATCH" && path === ROOT + "/git/refs/heads/factory/state") {
      interleaved = true;
      await f.admit(s.store, f.lifecycle("issue:11"), "admit-inside-ref-patch");
    }
    return request(method, path, body);
  };
  assert.equal((await completionListener(s, adapter)()).ok, true);
  assert.equal(interleaved, true);
  assert.equal((await s.store.load(s.ticket.id)).lifecycle.consumed.runnerMs, 8998);
  assert.equal((await s.store.load(f.lifecycle("issue:11").id)).lifecycle.status, "queued");
});

test("a change to the protected root during issue lookup still invalidates triage", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  s.state.onIssue = async () => {
    const snapshot = await s.store.read();
    await s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: s.ticket.id, mutationId: "edit-owned-root" },
      ({ lifecycle }) => ({ lifecycle: { ...lifecycle, reason: "TRIAGE_EVIDENCE_CHANGED" } })
    );
  };
  assert.deepEqual(await triagePair(s, adapter, owner.dispatch.nonce, "stage"), {
    ok: false,
    reason: "HOLD_STAGE_CHANGED",
  });
});

test("stop after a triage witness settles and frees the slot without advancing the ticket", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.terminal = true;
  const snapshot = await s.store.read();
  await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  const finish = completionListener(s, adapter);
  const { ref } = await s.store.load(s.ticket.id);
  const evidence = await adapter.readOutcome({ ...s.inputs, owner });
  assert.equal(evidence.ok, true);
  assert.equal(
    (
      await engine.releaseSlot({
        store: s.store,
        owner,
        expectedRef: ref,
        terminalEvidence: evidence.evidence,
        effectsReconciled: true,
        outcome: evidence.outcome,
        completion: {
          outcome: evidence.outcome,
          runId: owner.runId,
          runAttempt: owner.runAttempt,
          grantId,
          outcomeDigest: evidence.outcomeDigest,
          effectDigest: c.hash("Fixture protected effect"),
        },
      })
    ).reason,
    "FACTORY_STOPPED"
  );
  const result = await finish();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reason, "OWNER_STOP");
  const after = await s.store.read();
  const { lifecycle } = await s.store.load(s.ticket.id, after);
  assert.equal(lifecycle.phase, "triage");
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "settled");
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.deepEqual(after.state.activeTickets, {});
  assert.equal(after.state.stopped, true);
  const receipt = Object.entries(after.state.mutations).find(([key]) =>
    key.startsWith("stage-stop:")
  );
  assert.ok(receipt);
  const proof = await s.store.readJson(receipt[1].path, after.ref, receipt[1].digest);
  assert.equal(proof.interruption.reason, "OWNER_STOP");
  assert.equal(proof.interruption.runId, "45");
  assert.equal(proof.completion, undefined);
  assert.equal((await finish()).reason, "HOLD_STAGE_OWNER");
});

test("triage cannot accept a forged outcome, edited criteria, or a stop during issue lookup", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  const nonce = owner.dispatch.nonce;
  assert.equal((await triagePair(s, adapter, nonce, "observe")).ok, false);
  assert.equal((await triagePair(s, adapter, nonce, "stage", { GITHUB_JOB: "observe" })).ok, false);
  assert.equal((await triagePair(s, adapter, "f".repeat(64), "stage")).ok, false);
  assert.equal(s.state.issueReads, undefined);
  s.state.issueOverrides = { body: "Changed since admission" };
  assert.deepEqual(
    await triagePair(s, adapter, nonce, "observe", { FACTORY_PRIOR_TRIAGE_OUTCOME: "passed" }),
    { ok: true, outcome: "failed" }
  );
  s.state.issueOverrides = {};
  assert.deepEqual(
    await triagePair(s, adapter, nonce, "observe", { FACTORY_PRIOR_TRIAGE_OUTCOME: "failed" }),
    { ok: true, outcome: "failed" }
  );
  s.state.onIssue = async () => {
    const snapshot = await s.store.read();
    await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  };
  assert.deepEqual(await triagePair(s, adapter, nonce, "stage"), {
    ok: false,
    reason: "FACTORY_STOPPED",
  });
});

test("only a child matching the exact pending dispatch can wait briefly for binding", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  await adapter.dispatch(s.inputs);
  const { dispatch } = (await s.store.read()).state.stageIntent;
  const options = {
    ...s.inputs,
    transport: adapter,
    mode: "stage",
    env: childEnvironment(s, "stage"),
    inputs: { grant_id: grantId, controller_sha: hostHead, nonce: dispatch.nonce },
  };
  const { runTriage } = require("../factory/stage-child.cjs");
  let waits = 0;
  const sleep = async () => {
    waits++;
    const result = await adapter.reconcile({ ...s.inputs, runId: "45" });
    assert.equal(result.ok, true);
    s.state.runOverrides = { status: "in_progress" };
  };
  assert.equal(
    await runTriage({
      ...options,
      inputs: { ...options.inputs, nonce: "e".repeat(64) },
      sleep,
    }).then((decision) => decision.ok),
    false
  );
  assert.equal(waits, 0);
  assert.deepEqual(await runTriage({ ...options, sleep }), { ok: true, outcome: "passed" });
  assert.equal(waits, 1);
});

test("the model-free triage child waits for status propagation on its exact bound attempt", async () => {
  const s = await setup({ phase: "triage", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  const { runTriage } = require("../factory/stage-child.cjs");
  let time = now;
  const options = {
    ...s.inputs,
    transport: adapter,
    mode: "stage",
    env: childEnvironment(s, "stage"),
    inputs: { grant_id: grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    now: () => time,
  };
  s.state.runOverrides = { status: "queued" };
  let waits = 0;
  const sleep = async ms => {
    waits++;
    time += ms;
    if (waits === 2) s.state.runOverrides = { status: "in_progress" };
  };
  assert.deepEqual(await runTriage({ ...options, sleep }), { ok: true, outcome: "passed" });
  assert.equal(waits, 2);

  s.state.runOverrides = { status: "queued", head_sha: "e".repeat(40) };
  assert.equal((await runTriage({ ...options, sleep })).reason, "HOLD_STAGE_RUN_PROVENANCE");
  assert.equal(waits, 2);

  s.state.runOverrides = { status: "waiting" };
  const overDeadline = async () => { time += 60 * 60_000; };
  assert.equal((await runTriage({ ...options, sleep: overDeadline })).reason, "HOLD_TRIAGE_RUN_METADATA_PENDING");

  const stopDuringWait = async ms => {
    time += ms;
    const snapshot = await s.store.read();
    await s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
    s.state.runOverrides = { status: "in_progress" };
  };
  assert.equal((await runTriage({ ...options, sleep: stopDuringWait })).reason, "FACTORY_STOPPED");
});

test("the stage definition bounds both jobs and supplies OAuth only to admitted coding or review", () => {
  const fs = require("node:fs");
  const { load } = require("js-yaml");
  const flow = load(fs.readFileSync(workflowPath, "utf8"));
  assert.equal(flow.name, "Factory lifecycle stage");
  assert.equal(flow["run-name"], "Factory stage ${{ inputs.nonce }}");
  assert.deepEqual(Object.keys(flow.on.workflow_dispatch.inputs).sort(), [
    "controller_sha",
    "grant_id",
    "nonce",
  ]);
  assert.deepEqual(Object.keys(flow.jobs), ["stage", "observe"]);
  assert.equal(flow.jobs.observe.needs, "stage");
  assert.deepEqual(flow.permissions, {});
  for (const [key, job] of Object.entries(flow.jobs)) {
    assert.equal(job["runs-on"], "ubuntu-latest");
    assert.equal(
      job["timeout-minutes"],
      "${{ vars.FACTORY_OBSERVATION_TRIAL_POLICY != '' && 2 || " +
        (key === "stage" ? 15 : 8) +
        " }}"
    );
    assert.match(job.if, /github\.run_attempt == 1/);
    assert.match(job.if, /github\.event\.repository\.private == false/);
    assert.match(job.if, /github\.workflow_sha == inputs\.controller_sha/);
    assert.deepEqual(job.permissions, {
      actions: "read",
      ...(key === "stage" ? { checks: "read" } : {}),
      contents: "read",
      issues: "read",
      "pull-requests": "read",
    });
    const [checkout, node] = job.steps;
    const worker = job.steps.find(
      ({ run }) => run === "node scripts/factory/stage-child.cjs " + key
    );
    assert.match(checkout.uses, /^actions\/checkout@[a-f0-9]{40}$/);
    assert.equal(checkout.with.ref, "${{ github.workflow_sha }}");
    assert.equal(checkout.with["persist-credentials"], false);
    assert.ok(checkout.with["sparse-checkout"].split(/\s+/).includes("scripts/factory"));
    assert.match(node.uses, /^actions\/setup-node@[a-f0-9]{40}$/);
    assert.doesNotMatch(
      JSON.stringify(worker),
      /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|upload-artifact|download-artifact/
    );
  }
  const review = flow.jobs.stage.steps.find(({ id }) => id === "review");
  assert.equal(
    review.if,
    "vars.FACTORY_OBSERVATION_TRIAL_POLICY == '' && steps.review_admission.outputs.reviewAdmitted == 'true'"
  );
  assert.match(JSON.stringify(review), /CLAUDE_CODE_OAUTH_TOKEN/);
  const code = flow.jobs.stage.steps.find(({ id }) => id === "code");
  assert.equal(code.if, "steps.code_admission.outputs.codeAdmitted == 'true'");
  assert.match(JSON.stringify(code), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.doesNotMatch(
    JSON.stringify(code),
    /FACTORY_TICKET_EFFECT_TOKEN|FACTORY_GITHUB_APP_PRIVATE_KEY/
  );
  assert.deepEqual(
    flow.jobs.stage.steps
      .filter((step) => step.env?.CLAUDE_CODE_OAUTH_TOKEN)
      .map((step) => step.id),
    ["review", "code"]
  );
  assert.doesNotMatch(JSON.stringify(flow), /upload-artifact|download-artifact/);
  assert.doesNotMatch(
    JSON.stringify(flow.jobs.observe),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY/
  );
  assert.deepEqual(
    flow.jobs.observe.steps
      .filter(({ name }) => name?.startsWith("Factory result "))
      .map(({ name }) => name),
    ["Factory result passed", "Factory result rework", "Factory result failed"]
  );
});

test("the protected trial uses only shared pickup and read-only children for admission", () => {
  const { readFileSync } = require("node:fs");
  const { resolve } = require("node:path");
  const { load } = require("js-yaml");
  const workflow = (filename) =>
    load(readFileSync(resolve(__dirname, `../../.github/workflows/${filename}`), "utf8"));
  const scope = "${{ vars.FACTORY_OBSERVATION_TRIAL_POLICY }}";
  const routed = workflow("factory-automatic.yml").jobs.pickup;
  const pickup = routed.steps.find(
    ({ run }) => run === "node scripts/factory/stage-pickup-cli.cjs"
  );
  assert.equal(pickup.env.FACTORY_OBSERVATION_TRIAL_POLICY, scope);
  assert.deepEqual(routed.permissions, { contents: "write", actions: "read", issues: "write" });
  assert.doesNotMatch(
    JSON.stringify(routed),
    /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|RENDER_DEPLOY_HOOK|DATABASE_URL|upload-artifact/
  );
  assert.deepEqual(
    Object.keys(pickup.env)
      .filter((key) => pickup.env[key].includes("secrets."))
      .sort(),
    ["FACTORY_OBSERVATION_READ_SECRET", "FACTORY_ZERO_COST_POLICY"]
  );

  const workers = workflow("factory-lifecycle-stage.yml").jobs;
  for (const [mode, job] of Object.entries(workers)) {
    const worker = job.steps.find(
      ({ run }) => run === `node scripts/factory/stage-child.cjs ${mode}`
    );
    assert.equal(worker.env.FACTORY_OBSERVATION_TRIAL_POLICY, scope);
    assert.equal(
      worker.env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT,
      "${{ vars.FACTORY_OBSERVATION_TRIAL_POLICY != '' && secrets.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT || '' }}"
    );
    assert.deepEqual(job.permissions, {
      actions: "read",
      ...(mode === "stage" ? { checks: "read" } : {}),
      contents: "read",
      issues: "read",
      "pull-requests": "read",
    });
    assert.deepEqual(
      Object.keys(worker.env)
        .filter((key) => worker.env[key].includes("secrets."))
        .sort(),
      ["FACTORY_OBSERVATION_TRIAL_COST_RECEIPT", "FACTORY_ZERO_COST_POLICY"]
    );
  }

  const wakes = workflow("factory-wake.yml").jobs;
  const completion = workflow("factory-lifecycle-completion.yml").jobs;
  const nontrial = /vars\.FACTORY_OBSERVATION_TRIAL_POLICY == ''/;
  assert.match(wakes.observation_intake.if, nontrial);
  assert.match(wakes.observation_pickup.if, nontrial);
  assert.match(completion.continue.if, nontrial);
  assert.doesNotMatch(
    completion.complete.if,
    /FACTORY_OBSERVATION_TRIAL_POLICY|FACTORY_ENABLED|FACTORY_AUTOMATION_ENABLED/
  );
});

test("a terminal failed weekly plan can reserve its same root with only the remaining allowance", async () => {
  const fixture = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  const { s, load } = fixture;
  const result = await fixture.complete();
  assert.equal(result.reason, "STAGE_RETRY_SCHEDULED");
  const after = await load();
  assert.equal(after.id, s.ticket.id);
  assert.equal(after.phase, "plan");
  assert.ok(after.consumed.runnerMs > 0);
  assert.deepEqual(after.approved, s.ticket.approved);
  assert.equal(after.runnerBudget.grants[grantId].status, "settled");
  const { continueWeeklyPlan } = require("../factory/feature-run.cjs");
  const request = {
    store: s.store,
    api: s.inputs.api,
    rootId: after.id,
    week: after.sourceKey.slice(5),
  };
  assert.equal((await continueWeeklyPlan(request)).ok, false);
  s.clock.value = Date.parse(after.nextEligibleAt);
  s.state.branch = "d".repeat(40);
  assert.equal((await continueWeeklyPlan(request)).reason, "HOLD_WEEKLY_PLAN_HEAD");
  s.state.branch = after.head;
  const due = await continueWeeklyPlan(request);
  assert.equal(due.ok, true, due.reason);
  assert.equal(due.selection.lifecycleId, after.id);
  const secondGrantId = "weekly-retry-after-settlement";
  const wrongRevision = await engine.claimStage({
    store: s.store,
    api: s.inputs.api,
    selection: due.selection,
    expectedRef: due.ref,
    grantId: secondGrantId,
    now: s.clock.value,
    identity: {
      workflowPath,
      workflowSha: "d".repeat(40),
      head: after.head,
      requestKey: secondGrantId,
    },
  });
  assert.equal(wrongRevision.reason, "HOLD_WEEKLY_PLAN_HEAD");
  s.state.branch = "e".repeat(40);
  const staleDecision = await fixture.claim(
    { ref: due.ref },
    due.selection,
    secondGrantId,
    s.clock.value
  );
  assert.equal(staleDecision.reason, "HOLD_WEEKLY_PLAN_HEAD");
  assert.equal((await s.store.read()).ref, due.ref);
  s.state.branch = after.head;
  const claimed = await fixture.claim(
    { ref: due.ref },
    due.selection,
    secondGrantId,
    s.clock.value
  );
  assert.equal(claimed.ok, true, claimed.reason);
  const retried = await load();
  assert.deepEqual(retried.approved, after.approved);
  assert.deepEqual(retried.consumed, after.consumed);
  assert.equal(retried.runnerBudget.grants[grantId].status, "settled");
  assert.equal(retried.runnerBudget.grants[secondGrantId].status, "reserved");
});

test("a stale weekly plan source does not retry and a success marker alone cannot publish", async () => {
  const failed = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  failed.s.state.branch = "d".repeat(40);
  const held = await failed.complete();
  assert.equal(held.reason, "EVIDENCE_STALE");
  assert.equal((await failed.load()).status, "held-evidence");

  const passed = await setup({ phase: "plan", witnessed: true });
  const worker = passed.create();
  assert.equal((await worker.dispatch(passed.inputs)).ok, true);
  passed.state.terminal = true;
  const result = await completionListener(passed, worker)();
  assert.equal(result.reason, "HOLD_WEEKLY_PLAN_RESULT");
  const snapshot = await passed.store.read();
  assert.equal(snapshot.state.activeTickets[passed.ticket.id].grantId, grantId);
  const { lifecycle } = await passed.store.load(passed.ticket.id, snapshot);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "settled");
  assert.equal(lifecycle.status, "running");
});

test("a weekly head that changes after reservation releases only the unsent retry grant", async () => {
  const fixture = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  const { s, load } = fixture;
  assert.equal((await fixture.complete()).reason, "STAGE_RETRY_SCHEDULED");
  const before = await load();
  s.clock.value = Date.parse(before.nextEligibleAt);
  const { continueWeeklyPlan } = require("../factory/feature-run.cjs");
  const due = await continueWeeklyPlan({
    store: s.store,
    api: s.inputs.api,
    rootId: before.id,
    week: before.sourceKey.slice(5),
  });
  assert.equal(due.ok, true, due.reason);
  const nextGrant = "unsent-weekly-retry";
  assert.equal(
    (await fixture.claim({ ref: due.ref }, due.selection, nextGrant, s.clock.value)).ok,
    true
  );
  s.state.branch = "d".repeat(40);
  const result = await s.create().dispatch({ ...s.inputs, grantId: nextGrant });
  assert.equal(result.reason, "STAGE_UNSENT_RECONCILED");
  assert.equal(s.state.posts, 1);
  const after = await load();
  assert.equal(after.runnerBudget.grants[nextGrant].status, "unsent");
  assert.equal(after.runnerBudget.grants[grantId].status, "settled");
  assert.equal(after.reserved.runnerMs, 0);
  assert.deepEqual(after.consumed, before.consumed);
  assert.equal((await s.store.read()).state.stageIntent, null);
});

async function plannerChildFixture(structuredOutput) {
  const s = await setup({ phase: "plan", witnessed: true });
  const runtime = require("./helpers/runtime-fixture.cjs");
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  s.state.runOverrides = { status: "in_progress" };
  const planner = require("../factory/feature-planner.cjs");
  const secrets = runtime.cost().env;
  const evidence = { product: { paths: [], excerpts: [] }, issues: [], previous: [] };
  const prepareEvidence = async () => evidence;
  const api = {
    async request(method, requestPath, body) {
      if (method === "GET" && requestPath.startsWith(ROOT + "/issues?")) return [];
      if (method === "GET" && requestPath === ROOT + "/git/ref/heads/factory/features")
        return s.api.request(method, requestPath, body);
      if (
        method === "GET" &&
        requestPath === ROOT + "/contents/" + planner.PILOT.evidence.path + "?ref=" + hostHead
      )
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(planner.PILOT.evidence.quote).toString("base64"),
        };
      return s.inputs.api.request(method, requestPath, body);
    },
  };
  let calls = 0,
    options;
  const runtimeOptions = {
    capability: runtime.capability(),
    sessionIdFactory: () => runtime.sessionId,
    elapsedNow: () => 0,
    scanOutput: async () => ({ clean: true }),
    query: async function* (request) {
      calls++;
      options = request.options;
      yield runtime.assistant("plan-one", 2);
      yield runtime.result(3, {
        structured_output: structuredOutput ?? { proposals: [planner.PILOT] },
      });
    },
  };
  function run(mode, overrides = {}) {
    const job = mode === "plan" ? "stage" : "observe";
    s.clock.value = now + (job === "stage" ? 7000 : 11000);
    s.state.jobOverrides =
      job === "stage" ? { status: "in_progress", conclusion: null, completed_at: null } : {};
    s.state.observerOverrides =
      job === "observe" ? { status: "in_progress", conclusion: null, completed_at: null } : {};
    return require("../factory/stage-planner.cjs").runPlanStage({
      store: s.store,
      api,
      inputs: { grant_id: grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
      env: {
        ...childEnvironment(s, job),
        FACTORY_FEATURE_MODE: "live",
        ...(mode === "plan" ? { CLAUDE_CODE_OAUTH_TOKEN: secrets.CLAUDE_CODE_OAUTH_TOKEN } : {}),
      },
      services: s.inputs.services,
      transport: adapter,
      mode,
      now: () => s.clock.value,
      prepareEvidence,
      scan: async () => ({ clean: true }),
      runtimeOptions,
      ...overrides,
    });
  }
  return {
    s,
    api,
    run,
    adapter,
    calls: () => calls,
    options: () => options,
    planner,
    runtimeOptions,
  };
}

test("the exact weekly child runs the included planner and its successor independently verifies source", async () => {
  const x = await plannerChildFixture();
  const result = await x.run("plan");
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.packet.proposals, [x.planner.PILOT]);
  assert.equal(result.packet.jobId, "71");
  assert.equal(result.packet.usageComplete, true);
  assert.ok(result.packet.receipts.length);
  assert.equal(x.options().maxTurns, undefined);
  assert.equal(x.options().env.GITHUB_TOKEN, undefined);
  const accepted = await x.run("observe-plan", { prior: JSON.stringify(result.packet) });
  assert.equal(accepted.ok, true, accepted.reason);
  assert.deepEqual(accepted.proposals, [x.planner.PILOT]);
  const { planStageOutputs } = require("../factory/stage-planner.cjs");
  const handoff = JSON.parse(planStageOutputs(accepted).verifiedPlan);
  assert.equal(handoff.runId, "45");
  assert.equal(handoff.jobId, "71");
  assert.equal(handoff.grantId, grantId);
  assert.equal(handoff.observerJobId, "72");
  assert.equal(
    handoff.evidenceDigest,
    c.hash({
      packet: result.packet,
      proposals: accepted.proposals,
      reason: accepted.reason,
      observerJobId: "72",
    })
  );
  assert.deepEqual(handoff.proposals, accepted.proposals);
  assert.deepEqual(handoff.receipts, result.packet.receipts);
  assert.equal(x.calls(), 1);
  assert.equal((await x.s.store.read()).state.activeTickets[x.s.ticket.id].grantId, grantId);
});

test("the read-only weekly observer holds wrong identity, source evidence or injected model credentials", async () => {
  const x = await plannerChildFixture();
  const result = await x.run("plan");
  assert.equal(result.ok, true, result.reason);
  const prior = JSON.stringify(result.packet);
  const altered = { ...result.packet, jobId: "990" };
  assert.equal(
    (await x.run("observe-plan", { prior: JSON.stringify(altered) })).reason,
    "HOLD_WEEKLY_PLAN_RESULT"
  );
  const forgedUsage = structuredClone(result.packet);
  forgedUsage.receipts[0].identity.jobId = "990";
  assert.equal(
    (await x.run("observe-plan", { prior: JSON.stringify(forgedUsage) })).reason,
    "HOLD_WEEKLY_PLAN_RESULT"
  );
  const wrongType = structuredClone(result.packet);
  wrongType.receipts[0].delta = c.json(wrongType.receipts[0].values);
  assert.equal(
    (await x.run("observe-plan", { prior: JSON.stringify(wrongType) })).reason,
    "HOLD_WEEKLY_PLAN_RESULT"
  );
  const jobEnv = { ...childEnvironment(x.s, "observe"), FACTORY_FEATURE_MODE: "live" };
  assert.equal(
    (
      await x.run("observe-plan", {
        prior,
        env: { ...jobEnv, CLAUDE_CODE_OAUTH_TOKEN: "fixture-secret" },
      })
    ).reason,
    "HOLD_WEEKLY_PLAN_OBSERVER_CREDENTIAL"
  );
  const request = x.api.request.bind(x.api);
  x.api.request = (method, path, body) =>
    path.includes("/contents/" + x.planner.PILOT.evidence.path)
      ? Promise.resolve({
          type: "file",
          encoding: "base64",
          content: Buffer.from("different text").toString("base64"),
        })
      : request(method, path, body);
  const filtered = await x.run("observe-plan", { prior });
  assert.equal(filtered.ok, true, filtered.reason);
  assert.equal(filtered.reason, "PLAN_NO_ELIGIBLE_PROPOSALS");
  assert.deepEqual(filtered.proposals, []);
  assert.equal(x.calls(), 1);
});

test("a stopped weekly child and a nearly expired job cannot start a model query", async () => {
  const expired = await plannerChildFixture();
  const window = await expired.run("plan", {
    prepareEvidence: async () => {
      expired.s.clock.value = now + 66_000;
      return { product: {}, issues: [], previous: [] };
    },
  });
  assert.equal(window.reason, "RUNNER_RESOURCES_EXHAUSTED");
  assert.equal(expired.calls(), 0);
  const stopped = await plannerChildFixture();
  const result = await stopped.run("plan", {
    prepareEvidence: async () => {
      const snapshot = await stopped.s.store.read();
      await stopped.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
      return { product: {}, issues: [], previous: [] };
    },
  });
  assert.equal(result.reason, "FACTORY_STOPPED");
  assert.equal(stopped.calls(), 0);
});

test("the weekly worker cannot launch without the installed runtime capability", async () => {
  const x = await plannerChildFixture();
  const outcome = await x.run("plan", { runtimeOptions: undefined });
  assert.equal(outcome.reason, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(x.calls(), 0);
});

test("the protected planner checks the wall deadline after supervisor preparation and before query", async () => {
  const x = await plannerChildFixture();
  const outcome = await x.run("plan", {
    runtimeOptions: {
      ...x.runtimeOptions,
      sessionIdFactory() {
        x.s.clock.value = now + 66_000;
        return require("./helpers/runtime-fixture.cjs").sessionId;
      },
    },
  });
  assert.equal(outcome.reason, "RUNNER_RESOURCES_EXHAUSTED");
  assert.equal(x.calls(), 0);
});

test("the protected weekly observer accepts a valid empty output and rejects mismatched billing evidence", async () => {
  const x = await plannerChildFixture({ proposals: [] });
  const created = await x.run("plan");
  assert.equal(created.ok, true, created.reason);
  const accepted = await x.run("observe-plan", { prior: JSON.stringify(created.packet) });
  assert.equal(accepted.reason, "PLAN_NO_PROPOSALS");
  assert.deepEqual(accepted.proposals, []);
  const unreachable = structuredClone(created.packet);
  unreachable.receipts[0].observedAt = new Date(now + 18500).toISOString();
  assert.equal(
    (await x.run("observe-plan", { prior: JSON.stringify(unreachable) })).reason,
    "HOLD_WEEKLY_PLAN_RESULT"
  );
  const forged = structuredClone(created.packet);
  forged.receipts[0].policyDigest = c.hash("different cost configuration");
  assert.equal(
    (await x.run("observe-plan", { prior: JSON.stringify(forged) })).reason,
    "HOLD_WEEKLY_PLAN_RESULT"
  );
});

test("default plan authority admits only the scoped model and read-only observer roster", async () => {
  const s = await setup({ phase: "plan", witnessed: true });
  const { installedWorker } = transport();
  const { lifecycle } = await s.store.load(s.ticket.id);
  const grant = lifecycle.runnerBudget.grants[grantId];
  const authority = {
    ...control,
    outcomeJob: "observe",
    jobs: lifecycle.runnerBudget.profile.jobs.plan,
  };
  const proposal = { policyId: lifecycle.policyId, phase: "plan", worker: authority };
  assert.equal(installedWorker({ lifecycle, grant }), null);
  assert.deepEqual(
    installedWorker({ lifecycle, grant }, { version: 1, records: [proposal] }),
    authority
  );
  const unsafe = structuredClone(proposal);
  unsafe.worker.jobs[1].recordsTokens = true;
  assert.equal(installedWorker({ lifecycle, grant }, { version: 1, records: [unsafe] }), null);
  assert.equal(
    installedWorker({ lifecycle, grant }, { version: 1, records: [proposal, proposal] }),
    null
  );
});

test("a failed included model keeps scoped token observations without authorizing proposals", async () => {
  const x = await plannerChildFixture();
  const runtime = require("./helpers/runtime-fixture.cjs");
  const result = await x.run("plan", {
    runtimeOptions: {
      ...x.runtimeOptions,
      query: async function* () {
        yield runtime.assistant("plan-failed", 1);
        yield runtime.result(2, { subtype: "error_during_execution", is_error: true });
      },
    },
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.packet.modelFailure, "MODEL_STAGE_FAILED");
  assert.deepEqual(result.packet.proposals, []);
  assert.equal(result.packet.receipts.length, 2);
  const observed = await x.run("observe-plan", { prior: JSON.stringify(result.packet) });
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.outcome, "failed");
  assert.equal(observed.reason, "MODEL_STAGE_FAILED");
  assert.deepEqual(observed.receipts, result.packet.receipts);
  assert.deepEqual(observed.proposals, []);
});

test("invalid planner output keeps complete usage observations when the model reported a final receipt", async () => {
  const x = await plannerChildFixture({ proposals: [], unexpected: true });
  const result = await x.run("plan");
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.packet.modelFailure, "PLAN_OUTPUT_INVALID");
  assert.equal(result.packet.usageComplete, true);
  const verified = await x.run("observe-plan", { prior: JSON.stringify(result.packet) });
  assert.equal(verified.outcome, "failed");
  assert.equal(verified.usageComplete, true);
  assert.deepEqual(verified.proposals, []);
});

async function weeklyTerminalFixture(structuredOutput) {
  const x = await plannerChildFixture(structuredOutput);
  const produced = await x.run("plan");
  assert.equal(produced.ok, true, produced.reason);
  const verified = await x.run("observe-plan", { prior: JSON.stringify(produced.packet) });
  assert.equal(verified.ok, true, verified.reason);
  const result = JSON.parse(
    require("../factory/stage-planner.cjs").planStageOutputs(verified).verifiedPlan
  );
  x.s.state.runOverrides = {};
  x.s.state.jobOverrides = {};
  x.s.state.observerOverrides = {};
  x.s.state.terminal = true;
  x.s.state.outcome = result.outcome;
  x.s.clock.value = now + 15000;
  const reads = [];
  x.api.readJobLog = async (job) => {
    reads.push(job);
    return "2026-11-29T08:00:12.0000000Z Factory weekly result " + c.hash(result) + "\n";
  };
  return {
    ...x,
    result,
    reads,
    complete: (data = result) =>
      completionListener(x.s, x.adapter)({ api: x.api, planResult: data }),
    load: async () => (await x.s.store.load(x.s.ticket.id)).lifecycle,
    claim: (snapshot, selection, key, at) =>
      engine.claimStage({
        store: x.s.store,
        api: x.api,
        expectedRef: snapshot.ref,
        selection,
        grantId: key,
        now: at,
        identity: { workflowPath, workflowSha: hostHead, head: hostHead, requestKey: key },
      }),
  };
}

test("one verified terminal weekly receipt settles runner time and tokens and admits publication once", async () => {
  const x = await weeklyTerminalFixture();
  const before = await x.s.store.read();
  const done = await x.complete();
  assert.equal(done.ok, true, done.reason);
  assert.equal(done.status, "completed");
  assert.equal(done.reason, "PLAN_VERIFIED");
  assert.deepEqual(x.reads, ["72"]);
  const latest = await x.s.store.read();
  assert.notEqual(latest.ref, before.ref);
  assert.deepEqual(latest.state.activeTickets, {});
  const { lifecycle } = await x.s.store.load(x.s.ticket.id, latest);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.ok(lifecycle.consumed.inputTokens > 0);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "reported");
  const publication = await x.s.store.readWeeklyPlan(x.s.ticket.id);
  assert.deepEqual(publication.plan.proposals, [x.planner.PILOT]);
  assert.equal(publication.plan.observerJobId, "72");
  assert.equal(Object.hasOwn(publication.plan, "receipts"), false);
  const replay = await x.complete();
  assert.equal(replay.reason, "HOLD_STAGE_OWNER");
  assert.equal((await x.s.store.read()).ref, latest.ref);
  assert.deepEqual(await x.s.store.readWeeklyPlan(x.s.ticket.id), publication);
});

test("a caller-supplied weekly result needs one exact observer commitment before publication", async () => {
  const x = await weeklyTerminalFixture();
  const forged = structuredClone(x.result);
  forged.proposals[0].benefit += " Extra unverified claims.";
  const rejected = await x.complete(forged);
  assert.equal(rejected.reason, "HOLD_WEEKLY_PLAN_RESULT");
  const held = await x.s.store.read();
  assert.equal(held.state.activeTickets[x.s.ticket.id].grantId, grantId);
  const { lifecycle } = await x.s.store.load(x.s.ticket.id, held);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.inputTokens, 0);
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
  assert.equal((await x.complete()).ok, true);
  const completed = (await x.s.store.load(x.s.ticket.id)).lifecycle;
  assert.equal(completed.consumed.runnerMs, 8998);
  assert.ok(completed.consumed.inputTokens > 0);
});

test("an explicitly empty verified weekly result produces no publishable proposal", async () => {
  const x = await weeklyTerminalFixture({ proposals: [] });
  const done = await x.complete();
  assert.equal(done.status, "completed");
  assert.equal(done.reason, "PLAN_NO_PROPOSALS");
  const accepted = await x.s.store.readWeeklyPlan(x.s.ticket.id);
  assert.deepEqual(accepted.plan.proposals, []);
  assert.equal(accepted.plan.reason, "PLAN_NO_PROPOSALS");
});

test("a verified result snapshot cannot be changed while protected main is checked", async () => {
  const x = await weeklyTerminalFixture();
  const submitted = structuredClone(x.result);
  const request = x.api.request.bind(x.api);
  x.api.request = async (method, path, body) => {
    if (path === ROOT + "/branches/main")
      submitted.proposals[0].benefit += " Unexpected alteration.";
    return request(method, path, body);
  };
  assert.equal((await x.complete(submitted)).ok, true);
  const { plan } = await x.s.store.readWeeklyPlan(x.s.ticket.id);
  assert.deepEqual(plan.proposals, x.result.proposals);
});

test("duplicate observer commitments hold the weekly result without minting a proposal", async () => {
  const x = await weeklyTerminalFixture();
  x.api.readJobLog = async () => ("Factory weekly result " + c.hash(x.result) + "\n").repeat(2);
  assert.equal((await x.complete()).reason, "HOLD_WEEKLY_PLAN_RESULT");
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
  assert.ok((await x.s.store.read()).state.activeTickets[x.s.ticket.id]);
});

test("a verified failed weekly result archives tokens and uses the original allowance on retry", async () => {
  const x = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  const completed = await x.complete();
  assert.equal(completed.ok, true, completed.reason);
  assert.equal(completed.status, "queued");
  assert.equal(completed.reason, "STAGE_RETRY_SCHEDULED");
  const { lifecycle } = await x.s.store.load(x.s.ticket.id);
  assert.equal(lifecycle.approved.runnerMs, x.s.ticket.approved.runnerMs);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.ok(lifecycle.consumed.inputTokens > 0);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "reported");
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
});

test("the job log client never forwards a GitHub token or follows a second redirect", async () => {
  const { GitHub } = require("../factory/github.cjs");
  const destination = "https://logs.example.invalid/run?signature=fixture-only";
  const requests = [];
  const gh = new GitHub({
    token: "fixture-only",
    async fetch(url, options) {
      requests.push([url.href, options]);
      return requests.length === 1
        ? new Response(null, { status: 302, headers: { location: destination } })
        : new Response("observer log", { status: 200 });
    },
  });
  assert.equal(await gh.readJobLog("72"), "observer log");
  assert.equal(requests[0][0], "https://api.github.com" + ROOT + "/actions/jobs/72/logs");
  assert.equal(requests[0][1].headers.Authorization, "Bearer fixture-only");
  assert.equal(requests[0][1].redirect, "manual");
  assert.equal(requests[1][0], destination);
  assert.equal(requests[1][1].headers, undefined);
  assert.equal(requests[1][1].redirect, "error");

  const large = new GitHub({
    token: "fixture-only",
    async fetch(url) {
      return url.origin === "https://api.github.com"
        ? new Response(null, { status: 302, headers: { location: destination } })
        : new Response("x".repeat(262145), { status: 200 });
    },
  });
  await assert.rejects(large.readJobLog("72"), /read bound/);
});

test("a failed weekly witness without the result handoff records timing only", async () => {
  const x = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  const result = await completionListener(x.s, x.adapter)({ api: x.api });
  assert.equal(result.reason, "HOLD_WEEKLY_PLAN_RESULT");
  const snapshot = await x.s.store.read();
  assert.equal(snapshot.state.activeTickets[x.s.ticket.id].grantId, grantId);
  const { lifecycle } = await x.s.store.load(x.s.ticket.id, snapshot);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.inputTokens, 0);
  assert.equal(lifecycle.status, "running");
});

test("a protected main advance at the weekly failure write cannot leave a stale retry queued", async () => {
  const x = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  const request = x.s.api.request.bind(x.s.api);
  x.s.api.request = async (method, path, body) => {
    const response = await request(method, path, body);
    if (method === "POST" && path === ROOT + "/git/trees") x.s.state.branch = "e".repeat(40);
    return response;
  };
  const result = await x.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.status, "held-evidence");
  assert.equal(result.reason, "EVIDENCE_STALE");
  const { lifecycle } = await x.s.store.load(x.s.ticket.id);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.ok(lifecycle.consumed.inputTokens > 0);
  assert.equal((await x.s.store.read()).state.activeTickets[x.s.ticket.id], undefined);
});

test("a generic mutation cannot move a weekly root with an unsettled owner", async () => {
  const x = await weeklyTerminalFixture();
  const snapshot = await x.s.store.read();
  await assert.rejects(
    x.s.store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: x.s.ticket.id, mutationId: "fixture-plan-root-advanced" },
      ({ lifecycle }) => ({ lifecycle: { ...lifecycle, head: "f".repeat(40) } })
    ),
    /Weekly planner head requires protected pickup evidence/
  );
  assert.equal((await x.s.store.read()).ref, snapshot.ref);
  assert.equal((await x.load()).head, hostHead);
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
});

test("concurrent verified weekly terminal deliveries leave one receipt and one usage charge", async () => {
  const x = await weeklyTerminalFixture();
  const results = await Promise.all([x.complete(), x.complete()]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const latest = await x.s.store.read();
  assert.deepEqual(latest.state.activeTickets, {});
  const { lifecycle } = await x.s.store.load(x.s.ticket.id, latest);
  const summed = x.result.receipts.reduce((total, row) => total + (row.values.inputTokens || 0), 0);
  assert.equal(lifecycle.consumed.inputTokens, summed);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(Object.hasOwn(latest.state.mutations, "stage-release:" + c.hash(grantId)), true);
  const verified = await x.s.store.readWeeklyPlan(x.s.ticket.id);
  assert.deepEqual(verified.plan.proposals, x.result.proposals);
});

test("an expired weekly result settles once and archives its digest without preparing proposals", async () => {
  const x = await weeklyTerminalFixture();
  x.s.clock.value = Date.parse("2026-11-29T22:00:00.000Z");
  const start = x.s.api.calls.length;
  const result = await x.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.reason, "WEEKLY_PLAN_WINDOW_CLOSED");
  assert.equal((await x.load()).consumed.runnerMs, 8998);
  assert.deepEqual((await x.s.store.read()).state.activeTickets, {});
  const release = "mutations/" + c.hash("stage-release:" + c.hash(grantId)) + ".json";
  assert.equal(
    x.s.api.calls
      .slice(start)
      .some(
        ({ method, path, body }) =>
          method === "POST" &&
          path === ROOT + "/git/trees" &&
          body.tree.some(
            (entry) =>
              entry.path === release &&
              Object.hasOwn(
                JSON.parse(Buffer.from(x.s.api.objects.get(entry.sha).content, "base64")),
                "weeklyPlan"
              )
          )
      ),
    false
  );
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
});

function weeklyPublicationFixture(x, { loseReply = false } = {}) {
  const { REPOSITORY, OWNER } = require("../factory/policy.cjs");
  const feature = require("../factory/feature-contract.cjs");
  const publication = require("../factory/feature-publication.cjs");
  const publisher = { id: 101267861, login: OWNER, type: "User" };
  const env = {
    ...x.s.inputs.env,
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_FEATURE_MODE: "live",
    FACTORY_OPERATION: "select",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: hostHead,
    GITHUB_WORKFLOW_SHA: hostHead,
    GITHUB_WORKFLOW_REF: REPOSITORY + "/" + feature.WORKFLOW + "@refs/heads/main",
    GITHUB_RUN_ID: "120",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
  };
  const issues = [];
  const posts = [];
  const links = new Map();
  const actor = { ...publisher };
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/issues?state=all")) return structuredClone(issues);
      if (path.endsWith("/sub_issues"))
        return structuredClone(issues.filter(({ id }) => (links.get(path) || []).includes(id)));
      throw Error("Unexpected pages fixture route " + path);
    },
    async request(method, path, data) {
      if (method === "GET" && path === ROOT + "/actions/runs/120/attempts/1")
        return {
          id: 120,
          run_attempt: 1,
          head_sha: env.GITHUB_WORKFLOW_SHA,
          head_branch: "main",
          event: env.GITHUB_EVENT_NAME,
          path: feature.WORKFLOW,
          actor,
          triggering_actor: actor,
          repository: repo,
          head_repository: repo,
          status: "in_progress",
        };
      if (method === "GET" && path.startsWith(ROOT + "/issues?")) return structuredClone(issues);
      if (method === "POST" && path === ROOT + "/issues") {
        const issue = {
          ...data,
          id: 5000 + issues.length,
          number: 80 + issues.length,
          state: "open",
          user: feature.BOT,
          labels: [],
        };
        issues.push(issue);
        posts.push(issue.number);
        if (loseReply) {
          loseReply = false;
          throw Error("Synthetic response lost after issue creation");
        }
        return structuredClone(issue);
      }
      const item = issues.find(({ number }) => path === ROOT + "/issues/" + number);
      if (method === "GET" && item) return structuredClone(item);
      if (method === "POST" && path.endsWith("/sub_issues")) {
        links.set(path, [...(links.get(path) || []), data.sub_issue_id]);
        return {};
      }
      if (method === "POST" && path.endsWith("/labels")) {
        const entry = issues.find(({ number }) => path === ROOT + "/issues/" + number + "/labels");
        entry.labels = data.labels.map((name) => ({ name }));
        return entry.labels;
      }
      if (path.startsWith(ROOT + "/git/") || path.startsWith(ROOT + "/contents/features.json?"))
        return x.s.api.request(method, path, data);
      return x.api.request(method, path, data);
    },
  };
  const store = publication.storeFor(api);
  return {
    env,
    api,
    store,
    posts,
    issues,
    actor,
    publish: (overrides = {}, options = {}) =>
      require("../factory/feature-run.cjs").main(
        { ...env, ...overrides },
        { api, store, lifecycleStore: x.s.store, services: x.s.inputs.services, ...options }
      ),
  };
}

const exampleMajor = () => {
  const minor = require("../factory/feature-planner.cjs").PILOT;
  return {
    ...minor,
    size: "major",
    steps: [minor.steps[0], { ...minor.steps[0], title: "Clarify the amount range reset state" }],
  };
};

test("a verified weekly proposal registers once and recovers an accepted parent whose reply was lost", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x, { loseReply: true });
  assert.equal((await f.publish()).reason, "HOLD_WEEKLY_PUBLICATION");
  assert.deepEqual(f.posts, [80]);
  const replay = await f.publish();
  assert.equal(replay.ok, true, replay.reason);
  assert.equal(replay.issue, 80);
  assert.equal(replay.phase, "linked");
  assert.deepEqual(f.posts, [80]);
  const { state } = await f.store.read();
  const [row] = Object.values(state.records);
  assert.equal(row.weeklyRoot.lifecycleId, x.s.ticket.id);
  assert.equal(row.weeklyRoot.resultDigest, c.hash(x.result));
  assert.deepEqual(row.proposal, exampleMajor());
  assert.equal(row.parent.issue, 80);
});

test("the version 3 publisher requires a durable plan and the exact protected GitHub actor", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  const f = weeklyPublicationFixture(x);
  assert.equal((await f.publish()).reason, "WORKER_BUSY");
  assert.deepEqual(f.posts, []);
  assert.equal((await x.complete()).ok, true);
  f.actor.id = 999;
  assert.equal((await f.publish()).reason, "HOLD_WEEKLY_PUBLICATION_PROVENANCE");
  assert.deepEqual(f.posts, []);
  assert.equal((await f.store.read({ allowMissing: true })).commit, null);
});

test("the next major issue waits for approved deployment and the exact observed production release", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x);
  assert.equal((await f.publish()).phase, "linked");
  assert.equal((await f.publish()).phase, "ready");
  assert.deepEqual(f.posts, [80, 81]);
  assert.equal((await f.publish()).reason, "HOLD_PRIOR_FEATURE_RELEASE");

  const issue = f.issues[1];
  const [key, row] = Object.entries((await f.store.read()).state.records)[0];
  const candidate = "d".repeat(40);
  const release = "e".repeat(40);
  x.s.state.branch = release;
  f.env.GITHUB_WORKFLOW_SHA = f.env.GITHUB_SHA = release;
  const ticket = {
    ...require("./helpers/lifecycle-fixture.cjs").lifecycle(
      "issue:" + issue.number,
      criteriaHash(issue)
    ),
    head: candidate,
    featureOrigin: { key, index: 0, ...row.weeklyRoot },
    runnerBudget: {
      grants: {
        previous: {
          phase: "merge",
          status: "settled",
          identity: { head: candidate },
          run: { runId: "122", runAttempt: 1 },
        },
      },
    },
  };
  const merge = {
    ticketId: ticket.id,
    mergeGrantId: "previous",
    head: candidate,
    releaseSha: release,
    resolution: null,
    actorId: "600",
    repositoryId: "300",
  };
  const lifecycles = {
    now: x.s.store.now,
    readWeeklyPlan: x.s.store.readWeeklyPlan.bind(x.s.store),
    async read() {
      const before = await x.s.store.read();
      before.state.sources["issue:" + issue.number] = ticket.id;
      before.state.lifecycleIndex[ticket.id] = { digest: c.hash(ticket) };
      before.state.nativeMerges = { 21: merge };
      return before;
    },
    async load(id) {
      assert.equal(id, ticket.id);
      return { lifecycle: ticket };
    },
  };
  const deployFile = ".github/workflows/factory-deploy.yml";
  const ciFile = ".github/workflows/factory-ci.yml";
  const deployRun = {
    id: 90,
    workflow_id: 40,
    path: deployFile,
    head_sha: release,
    head_branch: "main",
    event: "workflow_dispatch",
    display_title: "Production deployment / CI 92",
    run_attempt: 1,
    actor: f.actor,
    triggering_actor: f.actor,
    repository: repo,
    head_repository: repo,
    status: "completed",
    conclusion: "success",
  };
  let approved = false,
    liveRelease = "f".repeat(40);
  const request = f.api.request.bind(f.api);
  f.api.request = async (method, path, data) => {
    if (method === "GET" && path === ROOT + "/pulls/21")
      return {
        number: 21,
        merged: true,
        state: "closed",
        merge_commit_sha: release,
        merged_by: { id: 600 },
        head: { sha: candidate, ref: "agent/factory-81", repo },
        base: { ref: "main", repo },
      };
    if (method === "GET" && path.startsWith(ROOT + "/actions/workflows/factory-deploy.yml/runs?"))
      return { workflow_runs: [deployRun], total_count: 1 };
    if (method === "GET" && path === ROOT + "/actions/runs/90") return deployRun;
    if (method === "GET" && path === ROOT + "/actions/runs/92")
      return { ...deployRun, id: 92, workflow_id: 42, path: ciFile, event: "push" };
    if (method === "GET" && path === ROOT + "/actions/workflows/factory-deploy.yml")
      return { id: 40, path: deployFile };
    if (method === "GET" && path === ROOT + "/actions/workflows/factory-ci.yml")
      return { id: 42, path: ciFile };
    if (method === "GET" && path.startsWith(ROOT + "/contents/.github/workflows/"))
      return { type: "file", sha: workflowBlob };
    if (method === "GET" && path === ROOT + "/actions/runs/90/approvals")
      return approved
        ? [{ state: "approved", user: f.actor, environments: [{ name: "production", id: 4 }] }]
        : [];
    if (method === "GET" && /\/actions\/runs\/(?:90|92)\/attempts\/1\/jobs\?/.test(path)) {
      const job = (name, step) => ({
        name,
        status: "completed",
        conclusion: "success",
        head_sha: release,
        steps: step ? [{ name: step, status: "completed", conclusion: "success" }] : [],
      });
      const jobs = path.includes("/92/")
        ? [job("verify")]
        : [
            job("prepare", "Validate tested commit without deployment credentials"),
            job(
              "Deploy tested commit " + release,
              "Revalidate human approval, deploy once, and verify the live release"
            ),
          ];
      return { jobs, total_count: jobs.length };
    }
    return request(method, path, data);
  };
  const invoke = () =>
    f.publish(
      {},
      {
        lifecycleStore: lifecycles,
        verifyLive: async () => ({
          release: liveRelease,
          health: true,
          ready: true,
          frontend: true,
        }),
      }
    );
  assert.equal((await invoke()).reason, "HOLD_PRIOR_FEATURE_RELEASE");
  approved = true;
  assert.equal((await invoke()).reason, "HOLD_PRIOR_FEATURE_RELEASE");
  assert.deepEqual(f.posts, [80, 81]);
  liveRelease = release;
  const next = await invoke();
  assert.equal(next.phase, "ready", next.reason);
  assert.equal(next.issue, 82);
  assert.deepEqual(f.posts, [80, 81, 82]);
});

test("the weekly turn helper cannot publish from a supplied result without the protected run proof", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x);
  const { publishWeeklyTurn } = require("../factory/weekly-feature-publication.cjs");
  const direct = await publishWeeklyTurn({
    api: f.api,
    env: f.env,
    lifecycles: x.s.store,
    registry: f.store,
    services: x.s.inputs.services,
    proof: {},
  });
  assert.equal(direct.reason, "HOLD_WEEKLY_PUBLICATION_PROVENANCE");
  assert.deepEqual(f.posts, []);
  assert.equal(
    (await f.publish({ ANTHROPIC_API_KEY: "synthetic-forbidden-route" })).reason,
    "PAID_PATH_FORBIDDEN"
  );
  assert.deepEqual(f.posts, []);
});

test("an already linked major parent can start its first stage after main advances", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x);
  assert.equal((await f.publish()).phase, "linked");
  const nextMain = "f".repeat(40);
  x.s.state.branch = nextMain;
  f.env.GITHUB_WORKFLOW_SHA = f.env.GITHUB_SHA = nextMain;
  const before = await f.publish();
  assert.equal(before.phase, "ready", before.reason);
  assert.deepEqual(f.posts, [80, 81]);
});

test("a stop during weekly registry preparation prevents any reachable proposal or issue write", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x);
  const request = x.s.api.request.bind(x.s.api);
  let stopped = false;
  x.s.api.request = async (method, path, body) => {
    const response = await request(method, path, body);
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some((entry) => entry.path === "features.json")
    ) {
      const snapshot = await x.s.store.read();
      await x.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
      stopped = true;
    }
    return response;
  };
  assert.equal((await f.publish()).reason, "FACTORY_STOPPED");
  assert.equal(stopped, true);
  assert.equal((await f.store.read({ allowMissing: true })).commit, null);
  assert.deepEqual(f.posts, []);
});

test("an edited tracking parent prevents even the child issue create request", async () => {
  const x = await weeklyTerminalFixture({ proposals: [exampleMajor()] });
  assert.equal((await x.complete()).ok, true);
  const f = weeklyPublicationFixture(x);
  assert.equal((await f.publish()).phase, "linked");
  f.issues[0].body += " Changed tracking issue identity.";
  assert.equal((await f.publish()).reason, "HOLD_WEEKLY_PUBLICATION");
  assert.deepEqual(f.posts, [80]);
  const { state } = await f.store.read();
  assert.equal(Object.values(state.records)[0].stages[0], null);
});

async function readyWeeklyTicketFixture() {
  const x = await weeklyTerminalFixture();
  assert.equal((await x.complete()).ok, true);
  const publication = weeklyPublicationFixture(x);
  assert.equal((await publication.publish()).phase, "ready");
  const issue = publication.issues[0];
  issue.created_at = "2026-11-29T07:00:00Z";
  const ticketProfile = {
    ...profile,
    jobs: {
      ...profile.jobs,
      triage: ["stage", "observe"].map((key) => ({
        ...job(key),
        timeoutMinutes: 2,
        recordsTokens: false,
      })),
    },
  };
  x.s.store.selectRunnerProfile = (kind) =>
    kind === "ticket"
      ? { ok: true, digest: c.hash(ticketProfile), profile: ticketProfile }
      : { ok: false };
  const adapter = transport().createStageTransport({
    now: () => x.s.clock.value,
    lookupWorker: ({ grant }) =>
      grant.phase === "triage"
        ? { ...control, outcomeJob: "observe", jobs: ticketProfile.jobs.triage }
        : null,
  });
  const env = {
    ...publication.env,
    GITHUB_WORKFLOW_REF:
      repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_RUN_ID: "480",
  };
  const options = { rows: null };
  const { OWNER, OWNER_ID, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?"))
        return [
          {
            id: 99,
            run_attempt: 1,
            head_sha: hostHead,
            head_branch: "main",
            event: "push",
            path: ".github/workflows/factory-ci.yml",
            status: "completed",
            conclusion: "success",
            repository: repo,
          },
        ];
      if (path === ROOT + "/actions/runs/99/attempts/1/jobs?per_page=100")
        return [{ name: "verify", head_sha: hostHead, conclusion: "success" }];
      return publication.api.pages(path);
    },
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/" + env.GITHUB_RUN_ID)
        return {
          id: Number(env.GITHUB_RUN_ID),
          run_attempt: 1,
          status: "in_progress",
          event: "schedule",
          path: ".github/workflows/factory-automatic.yml",
          created_at: new Date(x.s.clock.value).toISOString(),
          head_branch: "main",
          head_sha: hostHead,
          repository: repo,
          head_repository: repo,
          actor: { login: OWNER, id: OWNER_ID },
          triggering_actor: { login: OWNER, id: OWNER_ID },
        };
      if (
        method === "GET" &&
        path.startsWith(ROOT + "/issues?") &&
        path.includes("labels=factory-ready")
      )
        return options.rows ? options.rows(path) : [structuredClone(issue)];
      if (method === "GET" && [ROOT + "/issues/10", ROOT + "/git/ref/tags/" + tag].includes(path))
        return x.s.inputs.api.request(method, path, body);
      if (method === "GET" && path === ROOT + "/git/ref/heads/factory/monitor")
        return x.s.api.request(method, path);
      if (method === "POST" && path.endsWith("/dispatches")) {
        x.s.state.runId = 46;
        x.s.state.response = { workflow_run_id: 46 };
        x.s.state.terminal = false;
      }
      return publication.api.request(method, path, body);
    },
  };
  const pickup = () =>
    require("../factory/stage-pickup.cjs").pickupStage({
      store: x.s.store,
      api,
      env,
      services: x.s.inputs.services,
      now: () => x.s.clock.value,
      transport: adapter,
    });
  const nextWake = () => {
    x.s.clock.value += PICKUP_WINDOW_MS;
    env.GITHUB_RUN_ID = String(Number(env.GITHUB_RUN_ID) + 1);
  };
  const read = () => x.s.store.read();
  const load = async () =>
    (await x.s.store.load((await read()).state.sources["issue:" + issue.number])).lifecycle;
  return {
    x,
    issue,
    publication,
    options,
    api,
    env,
    read,
    load,
    pickup,
    nextWake,
    ticketProfile,
    adapter,
  };
}

test("verified weekly ready issues enter the shared runner-time queue and independently pass triage", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue, api, adapter } = fixture;
  const admitted = await fixture.pickup();
  assert.equal(admitted.ok, true, admitted.reason);
  const ticket = await fixture.load();
  const { owner } = admitted;
  assert.equal(owner.lifecycleId, ticket.id);
  assert.equal(ticket.criteriaHash, criteriaHash(issue));
  assert.equal(ticket.head, hostHead);
  assert.equal(ticket.approved.runnerMs, fixture.ticketProfile.totalRunnerMs);
  assert.equal(ticket.featureOrigin.resultDigest, c.hash(x.result));
  assert.equal(x.s.state.posts, 2);
  x.s.state.runOverrides = { status: "in_progress" };
  const triage = (mode, prior) =>
    require("../factory/stage-child.cjs").runTriage({
      ...x.s.inputs,
      api,
      transport: adapter,
      mode,
      env: {
        ...childEnvironment(x.s, mode),
        GITHUB_RUN_ID: "46",
        FACTORY_PRIOR_TRIAGE_OUTCOME: prior,
      },
      inputs: { grant_id: owner.grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    });
  const stage = await triage("stage");
  assert.deepEqual(stage, { ok: true, outcome: "passed" });
  assert.deepEqual(await triage("observe", stage.outcome), stage);
  x.s.state.runOverrides = {};
  x.s.state.terminal = true;
  const completed = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: x.s.store,
    api,
    owner,
    transport: adapter,
  });
  assert.equal(completed.ok, true, completed.reason);
  assert.equal(completed.lifecycle.phase, "code");
  assert.deepEqual(completed.lifecycle.approved, ticket.approved);
  assert.equal(completed.lifecycle.consumed.runnerMs, 8998);
  assert.equal(completed.lifecycle.consumed.outputTokens, 0);
  fixture.nextWake();
  await fixture.pickup();
  assert.equal(x.s.state.posts, 2);
  assert.equal((await fixture.load()).id, ticket.id);
  assert.equal((await fixture.load()).consumed.runnerMs, 8998);
});

test("an owner repair on a later queue page takes the slot before a ready weekly feature", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue, options } = fixture;
  const repair = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:10", criteriaHash(triageIssue)), phase: "triage" },
    fixture.ticketProfile
  );
  await f.admit(x.s.store, repair, "admit-repair-after-weekly-plan");
  options.rows = (path) =>
    path.endsWith("&page=1")
      ? [issue, ...Array.from({ length: 99 }, (_, index) => ({ number: 100 + index }))]
      : [triageIssue];
  const result = await fixture.pickup();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.owner.lifecycleId, repair.id);
  assert.equal((await fixture.read()).state.sources["issue:" + issue.number], undefined);
});

test("copied or edited weekly issues do not receive runner-time admission", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { issue, options, publication, x } = fixture;
  const copy = { ...structuredClone(issue), number: issue.number + 1 };
  publication.issues.push(copy);
  issue.body += "\nEdited acceptance";
  options.rows = () => [issue, copy];
  await fixture.pickup();
  const { state } = await fixture.read();
  assert.equal(state.sources["issue:" + issue.number], undefined);
  assert.equal(state.sources["issue:" + (issue.number + 1)], undefined);
  assert.equal(x.s.state.posts, 1);
});

test("a weekly issue changed during Git object preparation has no reachable admission or runner grant", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue } = fixture;
  const request = x.s.api.request.bind(x.s.api);
  let edited = false;
  x.s.api.request = async (method, path, body) => {
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(
        ({ path }) => path === "lifecycles/lc-" + c.hash("issue:" + issue.number) + ".json"
      )
    ) {
      edited = true;
      issue.title = "Change the ready weekly criteria during preparation";
    }
    return request(method, path, body);
  };
  const result = await fixture.pickup();
  assert.equal(edited, true);
  assert.equal(result.reason, "HOLD_FEATURE_ADMISSION");
  const { state } = await fixture.read();
  assert.equal(state.sources["issue:" + issue.number], undefined);
  assert.equal(state.stageIntent, null);
  assert.deepEqual(state.activeTickets, {});
  assert.equal(x.s.state.posts, 1);
});

test("a ready scope cannot obtain a second allocation after its registry issue number changes", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue, publication } = fixture;
  const admitted = await fixture.pickup();
  assert.equal(admitted.ok, true, admitted.reason);
  const ticket = await fixture.load();
  x.s.state.terminal = true;
  await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: x.s.store,
    api: fixture.api,
    owner: admitted.owner,
    transport: fixture.adapter,
  });
  const initialNumber = issue.number;
  issue.number += 1;
  await publication.store.update((state) => {
    state.records[ticket.featureOrigin.key].stages[0].issue = issue.number;
    return { state };
  });
  fixture.nextWake();
  await fixture.pickup();
  const { state } = await fixture.read();
  assert.equal(state.sources["issue:" + initialNumber], ticket.id);
  assert.equal(state.sources["issue:" + issue.number], undefined);
  assert.equal(x.s.state.posts, 2);
});

test("an edit during weekly dispatch preparation withdraws the exact grant and frees the slot", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue } = fixture;
  const request = x.s.api.request.bind(x.s.api);
  let edited = false;
  x.s.api.request = async (method, path, body) => {
    if (!edited && method === "POST" && path === ROOT + "/git/trees") {
      const { state } = await fixture.read();
      if (state.stageIntent && !state.stageIntent.dispatch) {
        edited = true;
        issue.body += "\nChanged while arming";
      }
    }
    return request(method, path, body);
  };
  const result = await fixture.pickup();
  assert.equal(edited, true);
  assert.equal(result.reason, "STAGE_UNSENT_RECONCILED");
  const { state } = await fixture.read();
  assert.equal(state.stageIntent, null);
  assert.deepEqual(state.activeTickets, {});
  const lifecycle = await fixture.load();
  assert.equal(lifecycle.status, "held-evidence");
  assert.equal(lifecycle.reason, "EVIDENCE_STALE");
  assert.equal(lifecycle.consumed.runnerMs, 0);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  const [grant] = Object.values(lifecycle.runnerBudget.grants);
  assert.equal(grant.status, "unsent");
  assert.equal(x.s.state.posts, 1);
});

test("an edit after weekly dispatch is armed still returns runner time if no request was sent", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue, api } = fixture;
  const request = api.request.bind(api);
  let edited = false;
  api.request = async (method, path, body) => {
    if (
      !edited &&
      method === "GET" &&
      path === ROOT + "/git/ref/tags/" + tag &&
      (await fixture.read()).state.stageIntent?.dispatch
    ) {
      edited = true;
      issue.body += "\nChanged after arming";
    }
    return request(method, path, body);
  };
  const result = await fixture.pickup();
  assert.equal(edited, true);
  assert.equal(result.reason, "STAGE_UNSENT_RECONCILED");
  const { state } = await fixture.read();
  assert.equal(state.stageIntent, null);
  assert.deepEqual(state.activeTickets, {});
  const lifecycle = await fixture.load();
  assert.equal(lifecycle.reason, "EVIDENCE_STALE");
  assert.equal(lifecycle.consumed.runnerMs, 0);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(Object.values(lifecycle.runnerBudget.grants)[0].status, "unsent");
  assert.equal(x.s.state.posts, 1);
});

test("a weekly dispatch with a lost response cannot be withdrawn after a later issue edit", async () => {
  const fixture = await readyWeeklyTicketFixture();
  const { x, issue, api } = fixture;
  const request = api.request.bind(api);
  let dispatchWorkflow;
  api.request = async (method, path, body) => {
    if (method === "GET" && dispatchWorkflow && path.startsWith(dispatchWorkflow + "/runs?"))
      return { total_count: 0, workflow_runs: [] };
    const result = await request(method, path, body);
    if (method === "POST" && path.endsWith("/dispatches")) {
      dispatchWorkflow = path.slice(0, -"/dispatches".length);
      return null;
    }
    return result;
  };
  const result = await fixture.pickup();
  assert.equal(result.reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const { stageIntent } = (await fixture.read()).state;
  const original = await fixture.load();
  assert.ok(stageIntent.dispatch);
  issue.body += "\nChanged after POST";
  fixture.nextWake();
  assert.equal((await fixture.pickup()).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  await assert.rejects(
    x.s.store.withdrawUnsentStage({
      expectedRef: (await fixture.read()).ref,
      id: stageIntent.lifecycleId,
      grantId: stageIntent.grantId,
      reason: "SOURCE_EVIDENCE_CHANGED",
      unsentDispatch: {},
    }),
    /Unsent stage evidence changed/
  );
  assert.deepEqual((await fixture.read()).state.stageIntent, stageIntent);
  assert.deepEqual((await fixture.load()).reserved, original.reserved);
  assert.equal(x.s.state.posts, 2);
});

function cancelledPlanner(s) {
  s.state.terminal = true;
  s.state.runOverrides = { conclusion: "cancelled" };
  s.state.jobOverrides = { conclusion: "cancelled" };
  s.state.observerOverrides = {
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    runner_id: null,
    steps: [],
  };
}

test("owner stop cancels a bound weekly planner and resumes the same funded root", async () => {
  const s = await setup({ phase: "plan", witnessed: true });
  const adapter = s.create();
  assert.equal((await adapter.dispatch(s.inputs)).ok, true);
  const runPath = ROOT + "/actions/runs/45";
  const cancels = [];
  const api = {
    async request(method, path, body) {
      if (path === runPath && method === "GET")
        return s.inputs.api.request("GET", runPath + "/attempts/1");
      if (path === runPath + "/cancel" && method === "POST") {
        assert.equal((await s.store.read()).state.stopped, true);
        cancels.push(path);
        cancelledPlanner(s);
        return {};
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  let tick = 0;
  const control = async (resume) =>
    require("../factory/stop-v3.cjs").controlV3({
      store: s.store,
      api,
      snapshot: await s.store.read(),
      execute: true,
      resume,
      clock: () => tick,
      started: 0,
      sleep: async (ms) => {
        tick += ms;
      },
      activeWorkflows: [],
      stageTransport: adapter,
    });
  const stopped = await control(false);
  assert.equal(stopped.durableStop, true);
  assert.equal(stopped.stopped, true);
  assert.deepEqual(cancels, [runPath + "/cancel"]);
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.deepEqual((await s.store.read()).state.activeTickets, {});
  assert.equal(lifecycle.phase, "plan");
  assert.equal(lifecycle.reason, "OWNER_STOP");
  assert.equal(lifecycle.consumed.runnerMs, 4999);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "none");
  assert.deepEqual(lifecycle.approved, s.ticket.approved);
  assert.equal((await s.store.readWeeklyPlan(s.ticket.id)).ok, false);
  assert.equal((await control(true)).resumed, true);
  const continued = await require("../factory/feature-run.cjs").continueWeeklyPlan({
    store: s.store,
    api,
    rootId: s.ticket.id,
    week: s.ticket.sourceKey.slice(5),
  });
  assert.equal(continued.ok, true, continued.reason);
  assert.equal(continued.selection.lifecycleId, s.ticket.id);
});

test("stopped weekly lost-response completion needs the exact terminal roster to release the slot", async () => {
  const s = await setup({ phase: "plan", witnessed: true });
  const adapter = s.create();
  s.state.response = null;
  assert.equal((await adapter.dispatch(s.inputs)).reason, "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  const active = await s.store.read();
  await s.store.save({ ...active.state, stopped: true }, {}, active.ref);
  const stopped = await s.store.read();
  const finish = completionListener(s, adapter);
  assert.equal((await finish()).ok, false);
  cancelledPlanner(s);
  s.state.jobOverrides.completed_at = null;
  assert.equal((await finish()).ok, false);
  assert.deepEqual(await s.store.read(), stopped);
  delete s.state.jobOverrides.completed_at;
  s.state.runOverrides.actor = { id: 999 };
  assert.equal((await finish()).ok, false);
  assert.deepEqual(await s.store.read(), stopped);
  delete s.state.runOverrides.actor;
  const released = await finish();
  assert.equal(released.reason, "OWNER_STOP");
  assert.equal(released.interrupted, true);
  const { state, ref } = await s.store.read();
  assert.equal(state.stopped, true);
  assert.equal(state.stageIntent, null);
  assert.deepEqual(state.activeTickets, {});
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.consumed.runnerMs, 4999);
  assert.equal(lifecycle.runnerBudget.grants[grantId].run.runId, "45");
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "none");
  assert.equal((await finish()).ok, false);
  assert.equal((await s.store.read()).ref, ref);
  assert.equal(s.state.posts, 1);
});

test("a stopped successful weekly result can contribute verified tokens without authorizing publication", async () => {
  const x = await weeklyTerminalFixture();
  const active = await x.s.store.read();
  await x.s.store.save({ ...active.state, stopped: true }, {}, active.ref);
  x.s.state.branch = "d".repeat(40);
  const result = await x.complete();
  assert.equal(result.reason, "OWNER_STOP");
  assert.equal(result.interrupted, true);
  const lifecycle = await x.load();
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.phase, "plan");
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.ok(lifecycle.consumed.outputTokens > 0);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "reported");
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
  const { state, ref } = await x.s.store.read();
  assert.deepEqual(state.activeTickets, {});
  const pointer = state.mutations["stage-stop:" + c.hash([x.s.ticket.id, grantId])];
  const saved = await x.s.store.readJson(pointer.path, ref, pointer.digest);
  assert.equal(saved.completion, undefined);
  assert.equal(saved.weeklyPlan, undefined);
  assert.equal(saved.interruption.reason, "OWNER_STOP");
  assert.equal((await x.complete()).ok, false);
  assert.equal((await x.load()).consumed.outputTokens, lifecycle.consumed.outputTokens);
});

test("owner stop reports a terminal weekly planner as unresolved while its evidence is missing", async () => {
  const s = await setup({ phase: "plan", witnessed: true });
  const adapter = s.create();
  const { owner } = await adapter.dispatch(s.inputs);
  assert.ok(owner);
  cancelledPlanner(s);
  s.state.jobOverrides.completed_at = null;
  const control = async (resume) =>
    require("../factory/stop-v3.cjs").controlV3({
      ...s.inputs,
      snapshot: await s.store.read(),
      execute: true,
      resume,
      clock: () => 0,
      started: 0,
      sleep: async () => assert.fail("The attempt is terminal"),
      activeWorkflows: [],
      stageTransport: adapter,
    });
  const result = await control(false);
  assert.equal(result.durableStop, true);
  assert.equal(result.stopped, false);
  assert.equal(result.pendingStageRecovery, "HOLD_STAGE_JOB_ROSTER");
  assert.deepEqual((await s.store.read()).state.activeTickets[s.ticket.id], owner);
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "reserved");
  assert.equal(lifecycle.consumed.runnerMs, 0);
  await assert.rejects(control(true), /still needs terminal reconciliation/);

  const load = s.store.load.bind(s.store);
  let reads = 0;
  s.store.load = async (id, snapshot) => {
    if (id === s.ticket.id && snapshot.state.stopped && ++reads === 2)
      throw Error("Runner ledger read interrupted");
    return load(id, snapshot);
  };
  const transient = await control(false);
  assert.equal(transient.durableStop, true);
  assert.equal(transient.stopped, false);
  assert.equal(transient.pendingStageRecovery, "HOLD_STAGE_EVIDENCE_UNAVAILABLE");
  assert.deepEqual((await s.store.read()).state.activeTickets[s.ticket.id], owner);
});

test("unverified observer bytes from a stopped weekly run do not add tokens or authorize publication", async () => {
  const x = await weeklyTerminalFixture();
  const started = await x.s.store.read();
  await x.s.store.save({ ...started.state, stopped: true }, {}, started.ref);
  x.api.readJobLog = async () => "Factory weekly result " + "0".repeat(64);
  const recovered = await x.complete();
  assert.equal(recovered.reason, "OWNER_STOP");
  const lifecycle = await x.load();
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.consumed.outputTokens, 0);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "none");
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
});

test("a durable stop winning the weekly-result CAS archives an interruption and prevents proposals", async () => {
  const x = await weeklyTerminalFixture();
  const request = x.s.api.request.bind(x.s.api);
  const releasePath = "mutations/" + c.hash("stage-release:" + c.hash(grantId)) + ".json";
  let raced = false;
  x.s.api.request = async (method, path, body) => {
    if (
      !raced &&
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some((entry) => entry.path === releasePath)
    ) {
      raced = true;
      const snapshot = await x.s.store.read();
      await x.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
    }
    return request(method, path, body);
  };
  const result = await x.complete();
  assert.equal(raced, true);
  assert.equal(result.reason, "OWNER_STOP");
  const { state } = await x.s.store.read();
  assert.equal(state.stopped, true);
  assert.deepEqual(state.activeTickets, {});
  assert.equal(state.mutations["stage-release:" + c.hash(grantId)], undefined);
  const lifecycle = await x.load();
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.runnerBudget.grants[grantId].tokenCoverage, "reported");
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
});

test("a verified success from a former main settles usage and releases the planner without proposal authority", async () => {
  const x = await weeklyTerminalFixture();
  x.s.state.branch = "d".repeat(40);
  const result = await x.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.status, "held-evidence");
  assert.equal(result.reason, "EVIDENCE_STALE");
  const after = await x.s.store.read();
  assert.deepEqual(after.state.activeTickets, {});
  const lifecycle = await x.load();
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.ok(lifecycle.consumed.inputTokens > 0);
  assert.deepEqual(lifecycle.approved, x.s.ticket.approved);
  assert.equal((await x.s.store.readWeeklyPlan(x.s.ticket.id)).ok, false);
  const entry = after.state.mutations["stage-release:" + c.hash(grantId)];
  const receipt = await x.s.store.readJson(entry.path, after.ref, entry.digest);
  assert.equal(receipt.weeklyPlan, undefined);
  assert.equal(receipt.weeklyDiscard.resultDigest, c.hash(x.result));
});

test("a weekly sender that observes changed main after arming can prove it never dispatched", async () => {
  const s = await setup({ phase: "plan", witnessed: true });
  const adapter = s.create();
  const request = s.inputs.api.request.bind(s.inputs.api);
  let changed = false;
  s.inputs.api.request = async (method, path, body) => {
    if (
      !changed &&
      method === "GET" &&
      path === ROOT + "/branches/main" &&
      (await s.store.read()).state.stageIntent?.dispatch
    ) {
      changed = true;
      s.state.branch = "d".repeat(40);
    }
    return request(method, path, body);
  };
  const decision = await adapter.dispatch(s.inputs);
  assert.equal(changed, true);
  assert.equal(decision.reason, "STAGE_UNSENT_RECONCILED");
  assert.equal((await s.store.read()).state.stageIntent, null);
  const { lifecycle } = await s.store.load(s.ticket.id);
  assert.equal(lifecycle.runnerBudget.grants[grantId].status, "unsent");
  assert.equal(lifecycle.consumed.runnerMs, 0);
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(s.state.posts, 0);
});

function weeklyRefreshPickup(x, head) {
  const { OWNER, OWNER_ID } = require("../factory/wake-contract.cjs");
  const env = {
    ...x.s.inputs.env,
    ...completionEnvironment,
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_FEATURE_MODE: "live",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_WORKFLOW_REF:
      repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_RUN_ID: "480",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_SHA: head,
    GITHUB_SHA: head,
  };
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?"))
        return [
          {
            id: 229,
            run_attempt: 1,
            head_sha: head,
            head_branch: "main",
            event: "push",
            path: ".github/workflows/factory-ci.yml",
            status: "completed",
            conclusion: "success",
            repository: repo,
          },
        ];
      if (path === ROOT + "/actions/runs/229/attempts/1/jobs?per_page=100")
        return [{ name: "verify", head_sha: head, conclusion: "success" }];
      throw Error("Unexpected CI proof path");
    },
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/480")
        return {
          id: 480,
          run_attempt: 1,
          status: "in_progress",
          event: "schedule",
          path: ".github/workflows/factory-automatic.yml",
          created_at: new Date(x.s.clock.value).toISOString(),
          head_branch: "main",
          head_sha: head,
          repository: repo,
          head_repository: repo,
          actor: { login: OWNER, id: OWNER_ID },
          triggering_actor: { login: OWNER, id: OWNER_ID },
        };
      if (path === ROOT + "/git/ref/heads/factory/monitor")
        return x.s.api.request(method, path, body);
      return x.api.request(method, path, body);
    },
  };
  const sends = [];
  const pickup = () =>
    require("../factory/stage-pickup.cjs").pickupStage({
      store: x.s.store,
      api,
      env,
      services: x.s.inputs.services,
      now: () => x.s.clock.value,
      transport: {
        async preflight({ lifecycle, grant }) {
          assert.equal(lifecycle.head, head);
          assert.equal(grant.identity.head, head);
          return { ok: true };
        },
        async dispatch({ grantId }) {
          sends.push(grantId);
          return { ok: true, owner: { runId: "90", lifecycleId: x.s.ticket.id } };
        },
      },
    });
  return { pickup, sends };
}

test("a settled obsolete planner refreshes its root while retaining runner time, tokens, and exact old evidence", async () => {
  const x = await weeklyTerminalFixture();
  const head = "e".repeat(40);
  x.s.state.branch = head;
  assert.equal((await x.complete()).reason, "EVIDENCE_STALE");
  const stale = await x.load();
  const { pickup, sends } = weeklyRefreshPickup(x, head);
  const next = await pickup();
  assert.equal(next.ok, true, next.reason);
  const newer = await x.load();
  assert.equal(newer.id, stale.id);
  assert.equal(newer.head, head);
  assert.deepEqual(newer.approved, stale.approved);
  assert.deepEqual(newer.consumed, stale.consumed);
  assert.deepEqual(newer.runnerBudget.grants[grantId], stale.runnerBudget.grants[grantId]);
  assert.equal(sends.length, 1);
  const newGrant = newer.runnerBudget.grants[sends[0]];
  assert.equal(newGrant.status, "reserved");
  assert.ok(newGrant.runnerMs <= stale.approved.runnerMs - stale.consumed.runnerMs);
  const snapshot = await x.s.store.read();
  const [, anchor] = Object.entries(snapshot.state.mutations).find(([key]) =>
    key.startsWith("weekly-anchor:")
  );
  const proof = await x.s.store.readJson(anchor.path, snapshot.ref, anchor.digest);
  assert.deepEqual(proof.weeklyAnchor, {
    from: hostHead,
    to: head,
    pickupRunId: "480",
    ciRunId: "229",
  });
  assert.equal((await x.s.store.readWeeklyPlan(stale.id)).ok, false);
});

test("settled timing without a result does not let a new weekly wake clear an unresolved worker", async () => {
  const x = await weeklyTerminalFixture();
  const head = "e".repeat(40);
  x.s.state.branch = head;
  assert.equal((await x.complete(null)).reason, "HOLD_WEEKLY_PLAN_RESULT");
  const stale = await x.load();
  assert.equal(stale.runnerBudget.grants[grantId].status, "settled");
  const { pickup, sends } = weeklyRefreshPickup(x, head);
  assert.equal((await pickup()).reason, "WORKER_BUSY");
  assert.deepEqual(await x.load(), stale);
  assert.deepEqual(sends, []);
});

test("a new tested weekly head preserves a scheduled failure delay and its original fingerprint", async () => {
  const x = await weeklyTerminalFixture({ proposals: [], unexpected: true });
  assert.equal((await x.complete()).reason, "STAGE_RETRY_SCHEDULED");
  const delayed = await x.load();
  const head = "e".repeat(40);
  x.s.state.branch = head;
  const { pickup, sends } = weeklyRefreshPickup(x, head);
  assert.equal((await pickup()).reason, "NO_ELIGIBLE_STAGE");
  const refreshed = await x.load();
  assert.equal(refreshed.head, head);
  assert.equal(refreshed.nextEligibleAt, delayed.nextEligibleAt);
  assert.equal(refreshed.reason, delayed.reason);
  assert.deepEqual(refreshed.stageFailure, delayed.stageFailure);
  assert.deepEqual(refreshed.runnerBudget, delayed.runnerBudget);
  assert.deepEqual(refreshed.consumed, delayed.consumed);
  assert.deepEqual(sends, []);
});

async function fixedBrowserStageFixture(intakeEnabled) {
  const s = await setup({ phase: "plan", witnessed: true });
  const initial = await s.store.read();
  await s.store.withdrawUnsentStage({
    expectedRef: initial.ref,
    id: s.ticket.id,
    grantId,
    reason: "WEEKLY_PLAN_DEFERRED",
  });
  const jobs = ["stage", "observe"].map((key) => ({
    ...job(key),
    timeoutMinutes: key === "stage" ? 5 : 2,
    cleanupMs: 1000,
    recordsTokens: false,
  }));
  const selectedProfile = {
    ...profile,
    kind: "discovery",
    reviewReserveMs: 0,
    jobs: { discover: jobs },
  };
  s.store.selectRunnerProfile = () => ({
    ok: true,
    profile: selectedProfile,
    digest: c.hash(selectedProfile),
  });
  const adapter = transport().createStageTransport({
    now: () => s.clock.value,
    lookupWorker: ({ lifecycle, grant }) =>
      transport().installedWorker(
        { lifecycle, grant },
        {
          version: 1,
          records: [
            {
              policyId: c.hash(selectedProfile),
              phase: "discover",
              worker: {
                ...control,
                jobs,
                outcomeJob: "observe",
              },
            },
          ],
        }
      ),
  });
  const { OWNER, OWNER_ID } = require("../factory/wake-contract.cjs");
  const owner = { login: OWNER, id: OWNER_ID };
  const enabled = {
    FACTORY_FUNCTIONAL_DISCOVERY_ENABLED: "true",
    FACTORY_FEATURE_MODE: "off",
    ...(intakeEnabled !== undefined ? { FACTORY_OBSERVATION_INTAKE_ENABLED: intakeEnabled } : {}),
  };
  const env = {
    ...s.inputs.env,
    ...completionEnvironment,
    ...enabled,
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_WORKFLOW_REF:
      repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_RUN_ID: "480",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?"))
        return [
          {
            id: 229,
            run_attempt: 1,
            head_sha: hostHead,
            head_branch: "main",
            event: "push",
            path: ".github/workflows/factory-ci.yml",
            status: "completed",
            conclusion: "success",
            repository: repo,
          },
        ];
      if (path === ROOT + "/actions/runs/229/attempts/1/jobs?per_page=100")
        return [{ name: "verify", head_sha: hostHead, conclusion: "success" }];
      throw Error("Unexpected fixture CI path");
    },
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/480")
        return {
          id: 480,
          run_attempt: 1,
          event: "schedule",
          status: "in_progress",
          head_branch: "main",
          path: ".github/workflows/factory-automatic.yml",
          head_sha: hostHead,
          created_at: new Date(s.clock.value).toISOString(),
          repository: repo,
          head_repository: repo,
          actor: owner,
          triggering_actor: owner,
        };
      if (method === "GET" && path.startsWith(ROOT + "/issues?")) return [];
      return s.inputs.api.request(method, path, body);
    },
  };
  const pickup = await require("../factory/stage-pickup.cjs").pickupStage({
    store: s.store,
    api,
    env,
    services: s.inputs.services,
    now: () => s.clock.value,
    transport: adapter,
  });
  assert.equal(pickup.ok, true, pickup.reason);
  s.state.runOverrides = { status: "in_progress" };
  const claim = pickup.owner;
  const run = (mode, options = {}) => {
    const key = mode === "discover" ? "stage" : "observe";
    s.clock.value = now + (key === "stage" ? 7000 : 11000);
    s.state.jobOverrides =
      key === "stage" ? { status: "in_progress", conclusion: null, completed_at: null } : {};
    s.state.observerOverrides =
      key === "observe" ? { status: "in_progress", conclusion: null, completed_at: null } : {};
    return require("../factory/stage-functional-browser.cjs").runFunctionalStage({
      store: s.store,
      api,
      transport: adapter,
      services: s.inputs.services,
      mode,
      now: () => s.clock.value,
      env: {
        ...childEnvironment(s, key),
        ...enabled,
        TEST_DATABASE_URL: "postgresql://test:fixture@127.0.0.1:5432/rwa_test",
      },
      inputs: { grant_id: claim.grantId, controller_sha: hostHead, nonce: claim.dispatch.nonce },
      ...options,
    });
  };
  return { s, api, adapter, claim, run };
}

test("the disabled observation switch keeps the fixed worker on its ordinary browser checks", async () => {
  const x = await fixedBrowserStageFixture("false");
  let ran = false;
  const result = await x.run("discover", {
    runBrowser: async ({ observations }) => {
      ran = true;
      assert.equal(observations, false);
      return { status: "healthy", check: "", assertion: "", passedChecks: [] };
    },
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(ran, true);
});

test("protected fixed discovery repeats a named failure then settles one verified model-free verdict", async () => {
  const { s, api, adapter, claim, run } = await fixedBrowserStageFixture();
  const { verifyFunctionalChecks } = require("../factory/functional-browser.cjs");
  const failure = { status: "failed", failures: { "sign-in": "sign-in-form" } };
  let checks = 0;
  const runBrowser = ({ beforeAttempt }) =>
    verifyFunctionalChecks(async () => {
      assert.equal(await beforeAttempt(), true);
      checks++;
      return failure;
    });
  assert.equal(
    (await run("discover", { inputs: { grant_id: "untrusted" }, runBrowser })).ok,
    false
  );
  assert.equal(checks, 0);
  const result = await run("discover", { runBrowser });
  assert.equal(result.ok, true, result.reason);
  assert.equal(checks, 2);
  let packet = { ...result.packet, jobId: "888" };
  assert.equal((await run("observe-discover", { prior: JSON.stringify(packet) })).ok, false);
  const verified = await run("observe-discover", { prior: JSON.stringify(result.packet) });
  assert.equal(verified.ok, true, verified.reason);
  assert.equal(verified.packet.verdict.status, "confirmed_failure");
  s.state.runOverrides = s.state.jobOverrides = s.state.observerOverrides = {};
  s.state.terminal = true;
  const { marker } = require("../factory/stage-functional-browser.cjs");
  const line = marker + JSON.stringify(verified.packet);
  api.readJobLog = async (jobId) => {
    assert.equal(jobId, verified.packet.observerJobId);
    return line;
  };
  const finish = completionListener(s, adapter);
  const completed = await finish({ api });
  assert.equal(completed.reason, "FUNCTIONAL_FAILURE_CONFIRMED");
  assert.equal(completed.lifecycleId, claim.lifecycleId);
  const { state, ref } = await s.store.read();
  assert.deepEqual(state.activeTickets, {});
  const { lifecycle } = await s.store.load(claim.lifecycleId);
  assert.deepEqual(lifecycle.consumed, { ...c.zero(), runnerMs: 8998 });
  assert.equal(lifecycle.runnerBudget.grants[claim.grantId].tokenCoverage, "not-applicable");
  const release = state.mutations["stage-release:" + c.hash(claim.grantId)];
  const receipt = await s.store.readJson(release.path, ref, release.digest);
  assert.deepEqual(receipt.functionalResult, verified.packet);
  assert.equal((await finish({ api })).reason, "HOLD_STAGE_OWNER");
  assert.equal(s.state.posts, 1);
});

test("an owner stop before the second functional check prevents confirmation and settles only exact runner time", async () => {
  const { s, api, adapter, claim, run } = await fixedBrowserStageFixture();
  const { verifyFunctionalChecks } = require("../factory/functional-browser.cjs");
  let checks = 0;
  const verdict = await run("discover", {
    runBrowser: ({ beforeAttempt }) =>
      verifyFunctionalChecks(async () => {
        if (!(await beforeAttempt())) return undefined;
        checks++;
        const current = await s.store.read();
        await s.store.save({ ...current.state, stopped: true }, {}, current.ref);
        return { status: "failed", failures: { "sign-in": "sign-in-form" } };
      }),
  });
  assert.equal(checks, 1);
  assert.equal(verdict.ok, false);
  s.state.terminal = true;
  s.state.runOverrides = { conclusion: "cancelled" };
  s.state.jobOverrides = { conclusion: "cancelled" };
  s.state.observerOverrides = {
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    runner_id: null,
    steps: [],
  };
  const recovered = await completionListener(s, adapter)({ api });
  assert.equal(recovered.reason, "OWNER_STOP");
  const snapshot = await s.store.read();
  assert.equal(snapshot.state.stopped, true);
  assert.deepEqual(snapshot.state.activeTickets, {});
  const { lifecycle } = await s.store.load(claim.lifecycleId);
  assert.equal(lifecycle.status, "queued");
  assert.deepEqual(lifecycle.consumed, { ...c.zero(), runnerMs: 4999 });
  assert.equal(snapshot.state.mutations["stage-release:" + c.hash(claim.grantId)], undefined);
});

test("a fixed discovery fenced by changed main releases the slot after exact terminal runner evidence", async () => {
  const { s, api, adapter, claim, run } = await fixedBrowserStageFixture();
  s.state.branch = "d".repeat(40);
  let checks = 0;
  const result = await run("discover", {
    runBrowser: async () => {
      ++checks;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(checks, 0);
  s.state.terminal = true;
  s.state.runOverrides = { conclusion: "failure" };
  s.state.jobOverrides = { conclusion: "failure", completed_at: null };
  s.state.observerOverrides = {
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    runner_id: null,
    steps: [],
  };
  const finish = completionListener(s, adapter);
  assert.equal((await finish({ api })).reason, "HOLD_STAGE_JOB_ROSTER");
  assert.ok((await s.store.read()).state.activeTickets[claim.lifecycleId]);
  delete s.state.jobOverrides.completed_at;
  const released = await finish({ api });
  assert.equal(released.reason, "FUNCTIONAL_RESULT_UNAVAILABLE");
  assert.equal(released.status, "held-evidence");
  const { state, ref } = await s.store.read();
  assert.deepEqual(state.activeTickets, {});
  const { lifecycle } = await s.store.load(claim.lifecycleId);
  assert.deepEqual(lifecycle.consumed, { ...c.zero(), runnerMs: 4999 });
  const release = state.mutations["stage-release:" + c.hash(claim.grantId)];
  const receipt = await s.store.readJson(release.path, ref, release.digest);
  assert.equal(receipt.functionalResult, undefined);
  assert.equal(receipt.functionalIncomplete.reason, "FUNCTIONAL_RESULT_UNAVAILABLE");
});

async function verifiedFunctionalPublicationFixture({
  check = "sign-in",
  assertion = "sign-in-form",
  observationAssertions,
} = {}) {
  const includesBrowserProof = Boolean(observationAssertions || check.startsWith("observation-"));
  const x = await fixedBrowserStageFixture(includesBrowserProof ? "true" : undefined);
  const verdict = {
    status: "confirmed_failure",
    check,
    assertion,
    passedChecks: [],
    ...(observationAssertions ? { observationAssertions } : {}),
  };
  const produced = await x.run("discover", {
    runBrowser: async ({ observations }) => {
      assert.equal(observations, includesBrowserProof);
      return verdict;
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  const observed = await x.run("observe-discover", { prior: JSON.stringify(produced.packet) });
  assert.equal(observed.ok, true, observed.reason);
  x.s.state.runOverrides = x.s.state.jobOverrides = x.s.state.observerOverrides = {};
  x.s.state.terminal = true;
  const { marker } = require("../factory/stage-functional-browser.cjs");
  x.api.readJobLog = async () => marker + JSON.stringify(observed.packet);
  assert.equal(
    (await completionListener(x.s, x.adapter)({ api: x.api })).reason,
    "FUNCTIONAL_FAILURE_CONFIRMED"
  );
  const ticketProfile = {
    ...profile,
    jobs: {
      ...profile.jobs,
      triage: ["stage", "observe"].map((key) => ({
        ...job(key),
        timeoutMinutes: 2,
        recordsTokens: false,
      })),
    },
  };
  const ordinaryProfile = x.s.store.selectRunnerProfile;
  x.s.store.selectRunnerProfile = (kind) =>
    kind === "ticket"
      ? { ok: true, profile: ticketProfile, digest: c.hash(ticketProfile) }
      : ordinaryProfile(kind);
  const { OWNER, OWNER_ID, PICKUP_WINDOW_MS } = require("../factory/wake-contract.cjs");
  const env = {
    ...x.s.inputs.env,
    ...completionEnvironment,
    FACTORY_FEATURE_MODE: "off",
    FACTORY_FUNCTIONAL_DISCOVERY_ENABLED: "true",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF:
      repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
    GITHUB_RUN_ID: "501",
  };
  const posts = [],
    issues = [],
    dispatches = [];
  const options = { loseCreateReply: true };
  const api = {
    pages: x.api.pages,
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/" + env.GITHUB_RUN_ID)
        return {
          ...repo,
          id: Number(env.GITHUB_RUN_ID),
          status: "in_progress",
          run_attempt: 1,
          event: "schedule",
          path: ".github/workflows/factory-automatic.yml",
          head_sha: env.GITHUB_WORKFLOW_SHA,
          head_branch: "main",
          created_at: new Date(x.s.clock.value).toISOString(),
          repository: repo,
          head_repository: repo,
          actor: { login: OWNER, id: OWNER_ID },
          triggering_actor: { login: OWNER, id: OWNER_ID },
        };
      if (method === "POST" && path === ROOT + "/issues") {
        const issue = {
          ...body,
          number: 80 + issues.length,
          state: "open",
          labels: [],
          user: require("../factory/feature-contract.cjs").BOT,
          created_at: new Date(x.s.clock.value).toISOString(),
        };
        posts.push(issue.number);
        issues.push(issue);
        if (options.loseCreateReply) {
          options.loseCreateReply = false;
          throw Error("Simulated lost create response");
        }
        return structuredClone(issue);
      }
      if (method === "GET" && path.startsWith(ROOT + "/issues?"))
        return structuredClone(
          path.includes("labels=factory-ready")
            ? issues.filter(({ labels }) => labels.some(({ name }) => name === "factory-ready"))
            : issues
        );
      if (method === "GET" && issues.some(({ number }) => path === ROOT + "/issues/" + number))
        return structuredClone(issues.find(({ number }) => path === ROOT + "/issues/" + number));
      if (method === "POST" && path.endsWith("/labels")) {
        const issue = issues.find(({ number }) => path === ROOT + "/issues/" + number + "/labels");
        issue.labels = body.labels.map((name) => ({ name }));
        return structuredClone(issue.labels);
      }
      if (
        (path.startsWith(ROOT + "/git/") && !path.includes("/ref/tags/")) ||
        path.startsWith(ROOT + "/contents/functional-findings.json?")
      )
        return x.s.api.request(method, path, body);
      return x.api.request(method, path, body);
    },
  };
  const pickup = (overrides = {}) =>
    require("../factory/stage-pickup.cjs").pickupStage({
      store: x.s.store,
      api,
      env,
      ...overrides,
      services: x.s.inputs.services,
      now: () => x.s.clock.value,
      transport: {
        async preflight() {
          return { ok: true };
        },
        async dispatch({ grantId }) {
          const { lifecycleId } = (await x.s.store.read()).state.stageIntent;
          dispatches.push({ grantId, lifecycleId });
          return { ok: true, owner: { runId: "92", lifecycleId } };
        },
      },
    });
  const advance = () => {
    x.s.clock.value += PICKUP_WINDOW_MS;
    env.GITHUB_RUN_ID = String(Number(env.GITHUB_RUN_ID) + 1);
  };
  return { ...x, api, env, issues, posts, pickup, advance, dispatches, options, ticketProfile };
}

test("a settled exact browser fault promotes only its published observation through intake and pickup verification", async () => {
  const intake = require("../factory/observation-intake.cjs");
  const repair = require("../factory/observation-repair.cjs");
  const { observationIssueText } = require("../factory/observation-issue-contract.cjs");
  const { APP_URL } = require("../factory/deploy-render.cjs");
  const category = "render-error";
  const routeKey = "notifications";
  const x = await verifiedFunctionalPublicationFixture({
    check: "observation-notifications",
    assertion: "render-error-notifications",
  });
  x.advance();
  await x.pickup();
  assert.deepEqual(x.posts, [], "the fixed verifier must not file a second finding");
  const firstObservedAt = "2026-11-29T08:00:01.000Z";
  const observation = {
    version: 1,
    category,
    routeKey,
    fingerprint: require("node:crypto")
      .createHash("sha256")
      .update(["1", category, routeKey].join("\n"))
      .digest("hex"),
    id: "c2d90187-9d45-4f34-996e-b60832398017",
    release: hostHead,
    firstRelease: hostHead,
    firstObservedAt,
    lastObservedAt: firstObservedAt,
    count: 1,
    evidenceStatus: "current",
    serverConfirmation: null,
    publication: { state: "published", issueNumber: 831 },
  };
  const app = { id: 510, slug: "factory-observations" };
  const bot = { login: app.slug + "[bot]", id: 701, type: "Bot" };
  const number = observation.publication.issueNumber;
  const issue = {
    ...observationIssueText(observation),
    number,
    created_at: firstObservedAt,
    state: "open",
    repository_url: "https://api.github.com" + ROOT,
    url: "https://api.github.com" + ROOT + "/issues/" + number,
    labels: [],
    user: bot,
    performed_via_github_app: app,
  };
  const workflow = { id: 501, path: ".github/workflows/factory-wake.yml" };
  let jobOverride = {};
  const api = {
    async request(method, path, body) {
      if (
        method === "GET" &&
        path === ROOT + "/actions/runs/" + x.claim.runId + "/attempts/1/jobs?per_page=100"
      ) {
        const roster = await x.api.request(method, path, body);
        return {
          ...roster,
          jobs: roster.jobs.map((job) => (job.name === "stage" ? { ...job, ...jobOverride } : job)),
        };
      }
      if (method === "GET" && path === ROOT + "/actions/runs/811/attempts/1")
        return {
          ...workflow,
          id: 811,
          workflow_id: workflow.id,
          run_attempt: 1,
          status: "in_progress",
          repository: repo,
          head_repository: repo,
          head_branch: "main",
          head_sha: hostHead,
          actor: bot,
          triggering_actor: bot,
          event: "issues",
        };
      if (method === "GET" && path === ROOT + "/actions/workflows/factory-wake.yml")
        return workflow;
      if (method === "GET" && path === ROOT + "/issues/" + number) return issue;
      if (path.startsWith(ROOT + "/git/") || path.startsWith(ROOT + "/contents/"))
        return x.s.api.request(method, path, body);
      return x.api.request(method, path, body);
    },
  };
  const secret = "synthetic-fixed-browser-collector-secret";
  let live = hostHead;
  const inputs = {
    api,
    env: {
      ...x.env,
      GITHUB_WORKFLOW_REF: repo.full_name + "/" + workflow.path + "@refs/heads/main",
      GITHUB_RUN_ID: "811",
      GITHUB_EVENT_NAME: "issues",
      GITHUB_ACTOR: bot.login,
      GITHUB_TRIGGERING_ACTOR: bot.login,
      FACTORY_OBSERVATION_INTAKE_ENABLED: "true",
      FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID: String(repo.id),
      FACTORY_OBSERVATION_GITHUB_APP_ID: String(app.id),
      FACTORY_OBSERVATION_GITHUB_BOT_ID: String(bot.id),
      FACTORY_OBSERVATION_GITHUB_BOT_LOGIN: bot.login,
      FACTORY_OBSERVATION_READ_SECRET: secret,
    },
    event: { action: "opened", repository: repo, sender: bot, issue },
    services: x.s.inputs.services,
    now: () => x.s.clock.value,
    async fetch(url, opts) {
      if (String(url) === APP_URL + "/healthz")
        return Response.json({ status: "ok", release: live });
      assert.equal(String(url), APP_URL + "/api/factory/observations/" + observation.id);
      assert.equal(new Headers(opts.headers).get("authorization"), "Bearer " + secret);
      return Response.json(observation);
    },
  };
  const ledgerRef = (await x.s.store.read()).ref;
  const result = await intake.runIntake(inputs);
  assert.equal(result.reason, "OBSERVATION_VERIFIED");
  assert.equal(result.modelCalls, 0);
  const row = (await intake.registryFor(api).read()).state.records[observation.fingerprint];
  assert.equal(row.verification.lifecycleId, x.claim.lifecycleId);
  const lifecycle = {
    issue: number,
    criteriaHash: criteriaHash(issue),
    observationOrigin: await repair.readOrigin(api, issue),
  };
  assert.equal(await repair.verifySource({ ...inputs, lifecycle }), true);
  for (const change of [
    { run_attempt: 2 },
    { head_sha: "1".repeat(40) },
    { started_at: firstObservedAt.replace("01.", "00.") },
  ]) {
    jobOverride = change;
    assert.equal(await repair.verifySource({ ...inputs, lifecycle }), false);
  }
  jobOverride = {};
  live = "c".repeat(40);
  assert.equal(await repair.verifySource({ ...inputs, lifecycle }), false);
  assert.equal((await x.s.store.read()).ref, ledgerRef);
});

test("one settled discovery publishes its ordinary finding and verifies two independent browser faults", async () => {
  const { readBrowserVerification } = require("../factory/observation-browser-evidence.cjs");
  const observations = [
    { category: "render-error", routeKey: "bank-accounts" },
    { category: "unhandled-error", routeKey: "notifications" },
  ];
  const observationAssertions = observations.map(({ category, routeKey }) => ({
    check: "observation-" + routeKey,
    assertion: category + "-" + routeKey,
  }));
  const x = await verifiedFunctionalPublicationFixture({ observationAssertions });
  x.options.loseCreateReply = false;
  x.advance();
  const result = await x.pickup();
  assert.equal(result.functionalPublication?.ok, true, result.functionalPublication?.reason);
  assert.deepEqual(x.posts, [80]);
  assert.match(x.issues[0].title, /sign-in/i);
  const firstObservedAt = "2026-11-29T02:11:59.000Z";
  for (const scope of observations) {
    const proof = await readBrowserVerification(x.s.store, { ...scope, firstObservedAt }, hostHead);
    assert.equal(proof?.lifecycleId, x.claim.lifecycleId);
  }
  assert.equal(
    await readBrowserVerification(
      x.s.store,
      { firstObservedAt, category: "render-error", routeKey: "notifications" },
      hostHead
    ),
    null
  );
});

test("an exact fixed finding reconciles one lost issue reply and draws one durable repair allowance", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  const { readFunctionalResult } = require("../factory/functional-finding.cjs");
  const verified = await readFunctionalResult(f.s.store, f.claim.lifecycleId);
  assert.equal(verified?.verdict.status, "confirmed_failure");
  f.advance();
  const initial = await f.pickup();
  assert.equal(
    initial.functionalPublication?.reason,
    "HOLD_FUNCTIONAL_PUBLICATION",
    JSON.stringify(initial)
  );
  assert.deepEqual(f.posts, [80]);
  assert.equal(f.issues[0].labels.length, 0);
  assert.deepEqual(f.dispatches, []);
  const request = f.api.request.bind(f.api);
  f.api.request = async (method, path, body) => {
    if (method === "GET" && path.includes("/issues?state=all")) {
      assert.match(path, /&page=1$/);
      return [
        f.issues[0],
        ...Array.from({ length: 99 }, (_, index) => ({
          number: 101 + index,
          created_at: "2026-11-28T12:00:00.000Z",
        })),
      ];
    }
    return request(method, path, body);
  };
  f.advance();
  const retry = await f.pickup();
  assert.equal(retry.ok, true, retry.reason);
  assert.deepEqual(f.posts, [80]);
  assert.equal(f.issues[0].labels[0].name, "factory-ready");
  const current = await f.s.store.read();
  const id = current.state.sources["issue:80"];
  assert.equal(retry.owner.lifecycleId, id);
  const { lifecycle } = await f.s.store.load(id, current);
  assert.equal(lifecycle.functionalOrigin.lifecycleId, f.claim.lifecycleId);
  assert.equal(lifecycle.approved.runnerMs, f.ticketProfile.totalRunnerMs);
  assert.equal(lifecycle.phase, "triage");
  assert.equal(f.dispatches.length, 1);
  assert.equal(
    Object.values(current.state.mutations).filter(
      (entry) => entry.lifecycleId === id && entry.operation === "admit"
    ).length,
    1
  );
});

test("protected functional publication uses its separately authenticated repository token", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  f.advance();
  const paths = { pickup: [], publication: [] };
  const client = (lane) => ({
    ...f.api,
    request(method, path, body) {
      paths[lane].push(path);
      if (lane === "pickup") assert.ok(method !== "POST" || !path.startsWith(ROOT + "/issues"));
      else assert.ok(!path.endsWith("/dispatches"));
      return f.api.request(method, path, body);
    },
  });
  const result = await f.pickup({ api: client("pickup"), publicationApi: client("publication") });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.functionalPublication?.ok, true, result.functionalPublication?.reason);
  assert.deepEqual(f.posts, [80]);
  assert.deepEqual(f.issues[0].labels, [{ name: "factory-ready" }]);
  for (const reads of Object.values(paths))
    assert.ok(reads.includes(ROOT + "/actions/runs/" + f.env.GITHUB_RUN_ID));
  assert.ok(paths.publication.includes(ROOT + "/issues/80/labels"));
  assert.equal(f.dispatches.length, 1);
});

async function occupyFunctionalRepairSlot(fixture) {
  const { s, ticketProfile } = fixture;
  const ticket = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:10", criteriaHash(triageIssue)), phase: "triage" },
    ticketProfile
  );
  await f.admit(s.store, ticket, "owner-repair-before-functional");
  const snapshot = await s.store.read();
  const selected = engine.selectNextStage({
    state: snapshot.state,
    queue: [ticket],
    now: new Date(s.clock.value).toISOString(),
  });
  const id = "already-processing";
  const identity = { workflowPath, workflowSha: hostHead, head: ticket.head, requestKey: id };
  assert.equal(
    (
      await engine.claimStage({
        store: s.store,
        selection: selected,
        expectedRef: snapshot.ref,
        grantId: id,
        identity,
        now: s.clock.value,
      })
    ).ok,
    true
  );
  const run = { ...identity, runId: "91", runAttempt: 1 };
  const bound = await engine.bindStage({ store: s.store, grantId: id, run });
  assert.equal(bound.ok, true, bound.reason);
  return async () => {
    const result = await engine.releaseSlot({
      store: s.store,
      owner: bound.owner,
      outcome: "failed",
      effectsReconciled: true,
      terminalEvidence: {
        run,
        evidenceDigest: c.hash("bound fixture terminal"),
        jobs: ["stage", "observe"].map((key, index) => ({
          ...run,
          key,
          jobId: String(index + 100),
          status: "completed",
          conclusion: "success",
          startedAt: "2026-11-29T08:10:00.000Z",
          completedAt: "2026-11-29T08:10:01.000Z",
        })),
      },
    });
    assert.equal(result.ok, true, result.reason);
  };
}

test("a verified browser finding becomes ready while the shared worker is busy and starts after release", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  const settleCurrentWork = await occupyFunctionalRepairSlot(f);
  f.advance();
  const busy = await f.pickup();
  assert.equal(busy.reason, "WORKER_BUSY");
  assert.equal(busy.functionalPublication?.issue, 80);
  assert.equal(f.issues[0].labels[0].name, "factory-ready");
  assert.deepEqual(f.dispatches, []);
  assert.equal((await f.s.store.read()).state.sources["issue:80"], undefined);
  await settleCurrentWork();
  f.advance();
  const started = await f.pickup();
  assert.equal(started.ok, true, started.reason);
  assert.equal(f.dispatches.length, 1);
  const state = (await f.s.store.read()).state;
  assert.equal(started.owner.lifecycleId, state.sources["issue:80"]);
  assert.deepEqual(f.posts, [80]);
});

test("a copied ready bot ticket and edited original do not admit even after the current worker releases", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  const settleCurrentWork = await occupyFunctionalRepairSlot(f);
  f.advance();
  assert.equal((await f.pickup()).functionalPublication?.issue, 80);
  f.issues.push({ ...structuredClone(f.issues[0]), number: 81 });
  f.issues[0].body += "\nModified criteria";
  await settleCurrentWork();
  f.advance();
  await f.pickup();
  const state = (await f.s.store.read()).state;
  assert.equal(state.sources["issue:80"], undefined);
  assert.equal(state.sources["issue:81"], undefined);
  assert.deepEqual(f.dispatches, []);
  assert.deepEqual(f.posts, [80]);
});

test("a stop during functional issue-intent preparation keeps the finding unpublished", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  const request = f.s.api.request.bind(f.s.api);
  let raced = false;
  f.s.api.request = async (method, path, body) => {
    if (
      !raced &&
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      body.tree.some(({ path }) => path === "functional-findings.json")
    ) {
      raced = true;
      const snapshot = await f.s.store.read();
      await f.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
    }
    return request(method, path, body);
  };
  f.advance();
  const stopped = await f.pickup();
  assert.equal(raced, true);
  assert.equal(stopped.reason, "FACTORY_STOPPED");
  assert.equal(stopped.functionalPublication?.reason, "FACTORY_STOPPED");
  assert.deepEqual(f.posts, []);
  assert.equal(f.s.api.refs.has("factory/functional-findings"), false);
});

test("a main change during the final finding lookup withdraws the armed repair without sending", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  f.advance();
  const admitted = await f.pickup();
  assert.equal(admitted.ok, true, admitted.reason);
  const pending = (await f.s.store.read()).state.stageIntent;
  const request = f.api.request.bind(f.api);
  let changed = false;
  f.api.request = async (method, path, body) => {
    if (
      !changed &&
      method === "GET" &&
      path === ROOT + "/issues/80" &&
      (await f.s.store.read()).state.stageIntent?.dispatch
    ) {
      changed = true;
      f.s.state.branch = "e".repeat(40);
    }
    return request(method, path, body);
  };
  const worker = transport().createStageTransport({
    now: () => f.s.clock.value,
    lookupWorker: () => ({ ...control, jobs: f.ticketProfile.jobs.triage, outcomeJob: "observe" }),
  });
  const result = await worker.dispatch({
    store: f.s.store,
    api: f.api,
    env: f.env,
    services: f.s.inputs.services,
    grantId: pending.grantId,
  });
  assert.equal(changed, true);
  assert.equal(result.reason, "STAGE_UNSENT_RECONCILED");
  const current = await f.s.store.read();
  assert.equal(current.state.stageIntent, null);
  assert.deepEqual(current.state.activeTickets, {});
  const { lifecycle } = await f.s.store.load(pending.lifecycleId, current);
  assert.equal(lifecycle.runnerBudget.grants[pending.grantId].status, "unsent");
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(f.s.state.posts, 1);
});

test("editing the issue during final functional admission evidence checks leaves no repair budget", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  const metadata = f.s.api.request.bind(f.s.api);
  const request = f.api.request.bind(f.api);
  const expected = "lifecycles/lc-" + c.hash("issue:80") + ".json";
  let prepared = false,
    edited = false;
  f.s.api.request = async (method, path, data) => {
    if (
      method === "POST" &&
      path === ROOT + "/git/trees" &&
      data.tree.some(({ path }) => path === expected)
    )
      prepared = true;
    return metadata(method, path, data);
  };
  f.api.request = async (method, path, data) => {
    if (prepared && !edited && method === "GET" && path === ROOT + "/branches/main") {
      edited = true;
      f.issues[0].title += " (edited during admission)";
    }
    return request(method, path, data);
  };
  f.advance();
  const result = await f.pickup();
  assert.equal(edited, true);
  assert.equal(result.reason, "HOLD_FUNCTIONAL_SOURCE");
  assert.equal((await f.s.store.read()).state.sources["issue:80"], undefined);
  assert.deepEqual(f.dispatches, []);
});

test("a recreated registry issue for an already admitted finding cannot create a second repair allowance", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  f.advance();
  assert.equal((await f.pickup()).ok, true);
  let snapshot = await f.s.store.read();
  const pending = snapshot.state.stageIntent;
  await f.s.store.withdrawUnsentStage({
    expectedRef: snapshot.ref,
    id: pending.lifecycleId,
    grantId: pending.grantId,
    reason: "SOURCE_EVIDENCE_UNAVAILABLE",
  });
  const namespace = new (require("../factory/metadata-store.cjs").MetadataStore)(
    f.api,
    "functional-findings",
    () => assert.fail("Expected a known finding"),
    (state) => state
  );
  const original = f.issues[0];
  const copy = { ...structuredClone(original), number: 81 };
  f.issues.push(copy);
  original.state = "closed";
  await namespace.update((state) => {
    Object.values(state.records)[0].issue = 81;
    return { state };
  });
  f.advance();
  await f.pickup();
  snapshot = await f.s.store.read();
  assert.equal(snapshot.state.sources["issue:80"], pending.lifecycleId);
  assert.equal(snapshot.state.sources["issue:81"], undefined);
  assert.deepEqual(f.posts, [80]);
  assert.equal(f.dispatches.length, 1);
});

test("the functional repair does not jump ahead of eligible owner work on a later queue page", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  const ticket = r.initializeRunnerBudget(
    {
      ...require("./helpers/lifecycle-fixture.cjs").lifecycle(
        "issue:10",
        criteriaHash(triageIssue)
      ),
      phase: "triage",
    },
    f.ticketProfile
  );
  await require("./helpers/lifecycle-fixture.cjs").admit(f.s.store, ticket, "owner-queued");
  const request = f.api.request.bind(f.api);
  f.api.request = async (method, path, data) => {
    if (method === "GET" && path.includes("labels=factory-ready")) {
      return path.endsWith("&page=1")
        ? [f.issues[0], ...Array.from({ length: 99 }, (_, i) => ({ number: 101 + i }))]
        : [triageIssue];
    }
    return request(method, path, data);
  };
  f.advance();
  const next = await f.pickup();
  assert.equal(next.functionalPublication?.issue, 80);
  assert.equal(next.owner?.lifecycleId, ticket.id);
  assert.equal((await f.s.store.read()).state.sources["issue:80"], undefined);
});

test("both protected triage jobs verify the exact functional repair before code can queue", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  f.advance();
  assert.equal((await f.pickup()).ok, true);
  const pending = (await f.s.store.read()).state.stageIntent;
  const adapter = transport().createStageTransport({
    now: () => f.s.clock.value,
    lookupWorker: () => ({ ...control, jobs: f.ticketProfile.jobs.triage, outcomeJob: "observe" }),
  });
  f.s.state.runId = 46;
  f.s.state.response = { workflow_run_id: 46 };
  f.s.state.terminal = false;
  const sent = await adapter.dispatch({
    store: f.s.store,
    api: f.api,
    env: f.env,
    services: f.s.inputs.services,
    grantId: pending.grantId,
  });
  assert.equal(sent.ok, true, sent.reason);
  f.s.state.runOverrides = { status: "in_progress" };
  const triage = (mode, prior) =>
    require("../factory/stage-child.cjs").runTriage({
      ...f.s.inputs,
      api: f.api,
      transport: adapter,
      mode,
      env: {
        ...childEnvironment(f.s, mode),
        GITHUB_RUN_ID: "46",
        FACTORY_PRIOR_TRIAGE_OUTCOME: prior,
      },
      inputs: {
        grant_id: pending.grantId,
        controller_sha: hostHead,
        nonce: sent.owner.dispatch.nonce,
      },
    });
  const first = await triage("stage");
  assert.deepEqual(first, { ok: true, outcome: "passed" });
  assert.deepEqual(await triage("observe", first.outcome), first);
  f.s.state.runOverrides = {};
  f.s.state.terminal = true;
  const finished = await completionListener(
    f.s,
    adapter
  )({
    api: f.api,
    event: { ...completionEvent, workflow_run: { ...completionEvent.workflow_run, id: 46 } },
  });
  assert.equal(finished.ok, true, finished.reason);
  assert.equal(finished.phase, "code");
  const { lifecycle } = await f.s.store.load(pending.lifecycleId);
  assert.equal(lifecycle.id, sent.owner.lifecycleId);
  assert.equal(lifecycle.functionalOrigin.lifecycleId, f.claim.lifecycleId);
  assert.equal(lifecycle.approved.runnerMs, f.ticketProfile.totalRunnerMs);
  assert.equal(lifecycle.consumed.runnerMs, 8998);
});

test("a functional issue edit during the last origin read prevents an already armed repair dispatch", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  f.advance();
  assert.equal((await f.pickup()).ok, true);
  const pending = (await f.s.store.read()).state.stageIntent;
  const request = f.api.request.bind(f.api);
  let changed = false;
  f.api.request = async (method, path, body) => {
    if (
      !changed &&
      method === "GET" &&
      path.startsWith(ROOT + "/contents/functional-findings.json?") &&
      (await f.s.store.read()).state.stageIntent?.dispatch
    ) {
      changed = true;
      f.issues[0].body += "\nChanged while checking the origin";
    }
    return request(method, path, body);
  };
  const adapter = transport().createStageTransport({
    now: () => f.s.clock.value,
    lookupWorker: () => ({ ...control, jobs: f.ticketProfile.jobs.triage, outcomeJob: "observe" }),
  });
  const result = await adapter.dispatch({
    store: f.s.store,
    api: f.api,
    env: f.env,
    services: f.s.inputs.services,
    grantId: pending.grantId,
  });
  assert.equal(changed, true);
  assert.equal(result.reason, "STAGE_UNSENT_RECONCILED");
  assert.equal((await f.s.store.read()).state.stageIntent, null);
  const { lifecycle } = await f.s.store.load(pending.lifecycleId);
  assert.equal(lifecycle.reason, "EVIDENCE_STALE");
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(f.s.state.posts, 1);
});

test("an issue edited during final ready evidence cannot gain a durable ready receipt", async () => {
  const f = await verifiedFunctionalPublicationFixture();
  f.options.loseCreateReply = false;
  const request = f.api.request.bind(f.api);
  let labelled = false,
    changed = false;
  f.api.request = async (method, path, body) => {
    if (!changed && labelled && method === "GET" && path === ROOT + "/branches/main") {
      changed = true;
      f.issues[0].title += " (edited during ready evidence)";
    }
    const response = await request(method, path, body);
    if (method === "POST" && path === ROOT + "/issues/80/labels") labelled = true;
    return response;
  };
  f.advance();
  const result = await f.pickup();
  assert.equal(labelled, true);
  assert.equal(changed, true);
  assert.equal(result.functionalPublication?.reason, "HOLD_FUNCTIONAL_PUBLICATION");
  assert.equal((await f.s.store.read()).state.sources["issue:80"], undefined);
  assert.deepEqual(f.dispatches, []);
});

async function observationQueueFixture({
  status = "verified",
  lowBudget = false,
  hostedEntrypoints = false,
  listPublished = false,
} = {}) {
  const s = await setup({ phase: "triage", witnessed: true });
  const selectOrdinary = s.store.selectRunnerProfile;
  s.store.selectRunnerProfile = (kind, scope) => {
    if (scope !== "observation-trial") return selectOrdinary(kind);
    const scoped = observationTrialProfile(false);
    return { ok: true, profile: scoped, digest: c.hash(scoped) };
  };
  const adapter = s.create();
  const firstOwner = await adapter.dispatch(s.inputs);
  assert.equal(firstOwner.ok, true, firstOwner.reason);
  const { observationIssueText } = require("../factory/observation-issue-contract.cjs");
  const { registryFor } = require("../factory/observation-intake.cjs");
  const { createHash } = require("node:crypto");
  const { APP_URL } = require("../factory/deploy-render.cjs");
  const { OWNER, OWNER_ID, pickupWindowStart } = require("../factory/wake-contract.cjs");
  const category = "server-error";
  const routeKey = "notifications";
  const fingerprint = createHash("sha256")
    .update(["1", category, routeKey].join("\n"))
    .digest("hex");
  const observedAt = new Date(now - 3000).toISOString();
  const scope = {
    issue: 831,
    id: "c2d90187-9d45-4f34-996e-b60832398017",
    fingerprint,
    category,
    routeKey,
    firstRelease: hostHead,
    firstObservedAt: observedAt,
    appId: 510,
    botLogin: "factory-observations[bot]",
    botId: 701,
  };
  const botIssue = {
    ...observationIssueText(scope),
    number: scope.issue,
    state: "open",
    user: { login: scope.botLogin, id: scope.botId, type: "Bot" },
    performed_via_github_app: { id: scope.appId, slug: "factory-observations" },
    url: "https://api.github.com" + ROOT + "/issues/" + scope.issue,
    repository_url: "https://api.github.com" + ROOT,
    created_at: new Date(now - 2000).toISOString(),
    labels: [],
  };
  const issueData = structuredClone(botIssue);
  const sourceKey = "issue:" + scope.issue;
  const lifecycleId = "lc-" + c.hash(sourceKey);
  const verification = { release: hostHead, serverObservedAt: observedAt };
  const verified = { scope, status, verification: status === "verified" ? verification : null };
  if (status !== "missing")
    await registryFor(s.api).update(
      (state) => {
        state.records[fingerprint] = verified;
        return { state };
      },
      { allowMissing: true }
    );
  if (lowBudget)
    s.store.selectRunnerProfile = () => ({ ok: false, reason: "HOLD_POLICY_NOT_SELECTED" });
  const collectorSecret = "synthetic-collector-for-protected-queue-fixture";
  let release = hostHead;
  let observation = {
    id: scope.id,
    version: 1,
    fingerprint,
    category,
    routeKey,
    firstRelease: hostHead,
    release: hostHead,
    firstObservedAt: observedAt,
    lastObservedAt: observedAt,
    count: 1,
    evidenceStatus: "current",
    serverConfirmation: { release: hostHead, observedAt },
    publication: { state: "published", issueNumber: botIssue.number },
  };
  const renderCalls = [];
  const otherIssues = new Map();
  const otherObservations = new Map();
  const addNewer = async () => {
    const next = {
      ...scope,
      issue: 832,
      id: "c2d90187-9d45-4f34-996e-b60832398018",
      routeKey: "bank-accounts",
      fingerprint: createHash("sha256")
        .update(["1", category, "bank-accounts"].join("\n"))
        .digest("hex"),
    };
    const exact = {
      ...botIssue,
      ...observationIssueText(next),
      number: next.issue,
      url: "https://api.github.com" + ROOT + "/issues/" + next.issue,
      created_at: new Date(now - 1000).toISOString(),
    };
    otherIssues.set(next.issue, exact);
    otherObservations.set(next.id, {
      ...observation,
      id: next.id,
      routeKey: next.routeKey,
      fingerprint: next.fingerprint,
      serverConfirmation: { release: hostHead, observedAt },
      publication: { state: "published", issueNumber: next.issue },
    });
    await registryFor(s.api).update((state) => {
      state.records[next.fingerprint] = { scope: next, status: "verified", verification };
      return { state };
    });
    return "lc-" + c.hash("issue:" + next.issue);
  };
  const observationFetch = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    renderCalls.push(String(url));
    if (String(url) === APP_URL + "/healthz") {
      assert.equal(new Headers(opts.headers).has("authorization"), false);
      return Response.json({ status: "ok", release });
    }
    assert.equal(new Headers(opts.headers).get("authorization"), "Bearer " + collectorSecret);
    assert.ok(String(url).startsWith(APP_URL + "/api/factory/observations/"));
    const id = String(url).split("/").at(-1);
    const value = id === scope.id ? observation : otherObservations.get(id);
    assert.ok(value);
    return Response.json(value);
  };
  const controller = (id, event, file) => ({
    id,
    event,
    run_attempt: 1,
    status: "in_progress",
    path: ".github/workflows/" + file,
    created_at: new Date(s.clock.value).toISOString(),
    head_branch: "main",
    head_sha: hostHead,
    repository: repo,
    head_repository: repo,
    actor: { login: OWNER, id: OWNER_ID },
    triggering_actor: { login: OWNER, id: OWNER_ID },
  });
  let terminalRun;
  const terminalAttemptPath = ROOT + "/actions/runs/45/attempts/1";
  const api = {
    async pages(path) {
      if (path.startsWith(ROOT + "/actions/workflows/factory-ci.yml/runs?"))
        return [
          {
            id: 99,
            run_attempt: 1,
            head_sha: hostHead,
            head_branch: "main",
            event: "push",
            path: ".github/workflows/factory-ci.yml",
            status: "completed",
            conclusion: "success",
            repository: repo,
          },
        ];
      if (path === ROOT + "/actions/runs/99/attempts/1/jobs?per_page=100")
        return [{ name: "verify", head_sha: hostHead, conclusion: "success" }];
      throw Error("Unexpected observation queue pages " + path);
    },
    async request(method, path, body) {
      if (method === "GET" && path === ROOT + "/actions/runs/480")
        return controller(480, "schedule", "factory-automatic.yml");
      if (method === "GET" && path === ROOT + "/actions/runs/483")
        return {
          ...controller(483, "workflow_dispatch", "factory-automatic.yml"),
          display_title: `Automatic factory / timer ${pickupWindowStart(s.clock.value)}`,
        };
      if (method === "GET" && path === ROOT + "/actions/runs/482")
        return {
          ...controller(482, "issues", "factory-wake.yml"),
          actor: botIssue.user,
          triggering_actor: botIssue.user,
        };
      if (method === "GET" && path === ROOT + "/actions/runs/481")
        return controller(481, "workflow_run", "factory-lifecycle-completion.yml");
      if (method === "GET" && path === terminalAttemptPath && terminalRun)
        return structuredClone(terminalRun);
      if (method === "GET" && path === ROOT + "/issues/" + scope.issue) return issueData;
      const number = Number(path.match(/\/issues\/(\d+)$/)?.[1]);
      if (method === "GET" && otherIssues.has(number)) return otherIssues.get(number);
      if (method === "GET" && path.startsWith(ROOT + "/issues?")) {
        const query = new URL("https://api.github.com" + path).searchParams;
        return listPublished && query.get("creator") === scope.botLogin
          ? [issueData, ...otherIssues.values()]
          : [];
      }
      if (
        path.includes("factory/app-observations") ||
        path.startsWith(ROOT + "/contents/app-observations.json?") ||
        (method === "POST" &&
          ["blobs", "trees", "commits", "refs"].some((name) => path === ROOT + "/git/" + name)) ||
        path.startsWith(ROOT + "/git/commits/")
      )
        return s.api.request(method, path, body);
      if (method === "POST" && path.endsWith("/dispatches")) {
        assert.deepEqual((await s.store.read()).state.activeTickets, {});
        s.state.runId = 45 + s.state.posts;
        s.state.response = { workflow_run_id: s.state.runId };
        s.state.terminal = false;
      }
      return s.inputs.api.request(method, path, body);
    },
  };
  const { continueAfterStage, pickupStage } = require("../factory/stage-pickup.cjs");
  const args = {
    store: s.store,
    api,
    services: s.inputs.services,
    transport: adapter,
    now: () => s.clock.value,
    observationFetch,
  };
  const env = {
    ...s.inputs.env,
    ...completionEnvironment,
    GITHUB_RUN_ATTEMPT: "1",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_OBSERVATION_INTAKE_ENABLED: "true",
    FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID: String(repo.id),
    FACTORY_OBSERVATION_GITHUB_APP_ID: String(scope.appId),
    FACTORY_OBSERVATION_GITHUB_BOT_ID: String(scope.botId),
    FACTORY_OBSERVATION_GITHUB_BOT_LOGIN: scope.botLogin,
    FACTORY_OBSERVATION_READ_SECRET: collectorSecret,
  };
  const trace = [];
  const metadataToken = "synthetic-hosted-metadata-token";
  const dispatchToken = "synthetic-hosted-app-token";
  const metadataApi = {
    ...api,
    request(method, path, body) {
      trace.push({ lane: "metadata", method, path });
      assert.ok(!path.endsWith("/dispatches"), "the metadata token never submits worker dispatch");
      return api.request(method, path, body);
    },
  };
  const dispatchApi = {
    ...api,
    request(method, path, body) {
      trace.push({ lane: "pickup", method, path });
      return api.request(method, path, body);
    },
  };
  const runEntrypoint = async (cli, context, event, overrides) => {
    const { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmdirSync } = require("node:fs");
    const { join } = require("node:path");
    const folder = mkdtempSync(join(require("node:os").tmpdir(), "factory-stage-parent-"));
    const file = join(folder, "event.json");
    const output = join(folder, "output.txt");
    writeFileSync(file, JSON.stringify(event));
    writeFileSync(output, "");
    try {
      const result = await cli.main(
        {
          ...context,
          GITHUB_EVENT_PATH: file,
          GITHUB_OUTPUT: output,
          GITHUB_TOKEN: metadataToken,
          FACTORY_STAGE_PICKUP_TOKEN: dispatchToken,
          FACTORY_ZERO_COST_POLICY: JSON.stringify(args.services),
          ...overrides,
        },
        {
          makeApi(token) {
            trace.push({
              lane: "constructor",
              token: token === metadataToken ? "metadata" : "pickup",
            });
            assert.ok(token === metadataToken || token === dispatchToken);
            return token === metadataToken ? metadataApi : dispatchApi;
          },
          makeStore(ledgerApi) {
            assert.equal(ledgerApi, metadataApi);
            return s.store;
          },
          transport: args.transport,
          now: args.now,
          observationFetch,
        }
      );
      const outputs = Object.fromEntries(
        readFileSync(output, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
      );
      return { result, outputs };
    } finally {
      unlinkSync(file);
      unlinkSync(output);
      rmdirSync(folder);
    }
  };
  const pickup = async (overrides = {}) => {
    const scheduled = {
      ...env,
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_WORKFLOW_REF:
        repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
      GITHUB_RUN_ID: "480",
    };
    return hostedEntrypoints
      ? (
          await runEntrypoint(
            require("../factory/stage-pickup-cli.cjs"),
            scheduled,
            { schedule: "3,13,23,33,43,53 * * * *" },
            overrides
          )
        ).result
      : pickupStage({ ...args, env: { ...scheduled, ...overrides } });
  };
  const complete = async (overrides = {}) => {
    s.state.terminal = true;
    const completion = { ...env, GITHUB_RUN_ID: "481" };
    if (!hostedEntrypoints)
      return continueAfterStage({
        ...args,
        env: { ...completion, ...overrides },
        event: completionEvent,
      });
    terminalRun = await s.inputs.api.request("GET", terminalAttemptPath);
    const { result, outputs } = await runEntrypoint(
      require("../factory/stage-completion-cli.cjs"),
      completion,
      completionEvent,
      overrides
    );
    if (outputs.released !== "true") return result;
    const next = (
      await runEntrypoint(require("../factory/stage-pickup-cli.cjs"), completion, completionEvent, {
        FACTORY_SETTLED_STAGE_LIFECYCLE_ID: outputs.lifecycleId,
        FACTORY_SETTLED_STAGE_GRANT_ID: outputs.grantId,
        ...overrides,
      })
    ).result;
    return { ...result, nextDispatched: next.ok && Boolean(next.owner), nextReason: next.reason };
  };
  return {
    s,
    adapter,
    pickup,
    complete,
    env,
    async timer(overrides) {
      const services = structuredClone(args.services);
      services.controls.cloudflare = {
        status: "verified",
        plan: "free",
        paidUsageBlocked: true,
        evidenceDigest: c.hash("synthetic timer allowance"),
      };
      const { result } = await runEntrypoint(
        require("../factory/stage-pickup-cli.cjs"),
        {
          ...env,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_WORKFLOW_REF:
            repo.full_name + "/.github/workflows/factory-automatic.yml@refs/heads/main",
          GITHUB_RUN_ID: "483",
          FACTORY_EXTERNAL_PICKUP_ENABLED: "true",
          FACTORY_MAX_CONCURRENT_TICKETS: "1",
        },
        {
          inputs: {
            operation: "run",
            dry_run: false,
            timer_tick: String(pickupWindowStart(s.clock.value)),
          },
        },
        { ...overrides, FACTORY_ZERO_COST_POLICY: JSON.stringify(services) }
      );
      return result;
    },
    async issueWake({ issue = botIssue, sender = botIssue.user, overrides = {} } = {}) {
      const { result } = await runEntrypoint(
        require("../factory/stage-pickup-cli.cjs"),
        {
          ...env,
          GITHUB_EVENT_NAME: "issues",
          GITHUB_WORKFLOW_REF:
            repo.full_name + "/.github/workflows/factory-wake.yml@refs/heads/main",
          GITHUB_RUN_ID: "482",
          FACTORY_EVENT_PICKUP_ENABLED: "true",
        },
        { action: "opened", issue, sender, repository: repo },
        overrides
      );
      return result;
    },
    scope,
    botIssue,
    issueData,
    renderCalls,
    observationFetch,
    addNewer,
    trace,
    lifecycleId,
    sourceKey,
    api,
    setRelease(value) {
      release = value;
    },
    setObservation(value) {
      observation = { ...observation, ...value };
    },
  };
}

test("a verified observation waits for terminal slot release then starts exactly one budgeted triage", async () => {
  const f = await observationQueueFixture();
  assert.equal((await f.pickup()).reason, "WORKER_BUSY");
  assert.deepEqual(f.renderCalls, []);
  assert.equal((await f.s.store.read()).state.sources[f.sourceKey], undefined);
  const result = await f.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.nextDispatched, true, result.nextReason);
  const active = await f.s.store.read();
  const owner = active.state.activeTickets[f.lifecycleId];
  assert.equal(owner.runId, "46");
  const { lifecycle } = await f.s.store.load(f.lifecycleId, active);
  assert.equal(lifecycle.issue, 831);
  assert.equal(lifecycle.criteriaHash, criteriaHash(f.botIssue));
  assert.equal(lifecycle.observationOrigin.key, f.scope.fingerprint);
  assert.equal(lifecycle.approved.runnerMs, f.s.ticket.approved.runnerMs);
  assert.equal(Object.keys(lifecycle.runnerBudget.grants).length, 1);
  assert.equal(f.s.state.posts, 2);

  f.s.state.runOverrides = { status: "in_progress" };
  const triage = (mode, prior) =>
    require("../factory/stage-child.cjs").runTriage({
      ...f.s.inputs,
      api: f.api,
      transport: f.adapter,
      mode,
      env: {
        ...childEnvironment(f.s, mode),
        GITHUB_RUN_ID: "46",
        FACTORY_PRIOR_TRIAGE_OUTCOME: prior,
      },
      inputs: { grant_id: owner.grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    });
  const stage = await triage("stage");
  assert.deepEqual(stage, { ok: true, outcome: "passed" });
  assert.deepEqual(await triage("observe", stage.outcome), stage);
});

test("observation pickup refuses browser-only, stale, forged and unfunded evidence after release", async (t) => {
  for (const [label, opts, change] of [
    ["browser-only metadata", { status: "awaiting-verification" }, () => {}],
    [
      "browser-only receipt after stale proof",
      {},
      (f) => f.setObservation({ serverConfirmation: null }),
    ],
    ["changed live release", {}, (f) => f.setRelease("e".repeat(40))],
    ["changed issue report", {}, (f) => Object.assign(f.issueData, { body: "edited" })],
    [
      "different issue in receipt",
      {},
      (f) => f.setObservation({ publication: { state: "published", issueNumber: 832 } }),
    ],
    ["no approved runner allowance", { lowBudget: true }, () => {}],
  ]) {
    await t.test(label, async () => {
      const fixture = await observationQueueFixture(opts);
      change(fixture);
      assert.equal((await fixture.pickup()).reason, "WORKER_BUSY");
      const result = await fixture.complete();
      assert.equal(result.ok, true, result.reason);
      assert.equal(result.nextDispatched, false);
      const view = await fixture.s.store.read();
      assert.deepEqual(view.state.activeTickets, {});
      assert.equal(view.state.stageIntent, null);
      assert.equal(view.state.sources[fixture.sourceKey], undefined);
      assert.equal(fixture.s.state.posts, 1);
    });
  }
});

test("a verified observation disappearing after listing leaves the same wake free to dispatch the next repair", async () => {
  const fixture = await observationQueueFixture({ hostedEntrypoints: true });
  await fixture.complete({ FACTORY_ENABLED: "false" });
  const nextId = await fixture.addNewer();
  const request = fixture.api.request.bind(fixture.api);
  let olderReads = 0;
  fixture.api.request = async (method, path, body) => {
    if (method === "GET" && path === ROOT + "/issues/" + fixture.scope.issue && ++olderReads > 1)
      throw Object.assign(Error("Issue disappeared after listing"), { status: 404 });
    return request(method, path, body);
  };
  const result = await fixture.pickup();
  assert.equal(olderReads, 2);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.owner.lifecycleId, nextId);
  const { state } = await fixture.s.store.read();
  assert.equal(state.sources[fixture.sourceKey], undefined);
  assert.equal(state.activeTickets[nextId].runId, "46");
  assert.equal(fixture.s.state.posts, 2);
});

test("an older stale observation cannot starve the next verified repair", async () => {
  const f = await observationQueueFixture();
  f.setObservation({ serverConfirmation: null });
  const nextId = await f.addNewer();
  const result = await f.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.nextDispatched, true, result.nextReason);
  const state = (await f.s.store.read()).state;
  assert.equal(state.sources[f.sourceKey], undefined);
  assert.equal(state.activeTickets[nextId].runId, "46");
});

test("observation reservation cannot be forged using a no-op source callback", async () => {
  const f = await observationQueueFixture();
  assert.equal((await f.complete()).nextDispatched, true);
  let snapshot = await f.s.store.read();
  const owner = snapshot.state.activeTickets[f.lifecycleId];
  f.s.state.terminal = true;
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(settled.ok, true, settled.reason);
  snapshot = await f.s.store.read();
  const { lifecycle } = await f.s.store.load(f.lifecycleId, snapshot);
  assert.equal(lifecycle.phase, "code");
  assert.equal(lifecycle.consumed.runnerMs, 8998);
  assert.equal(lifecycle.approved.runnerMs, f.s.ticket.approved.runnerMs);

  const fakeGrant = "pretend-observation-source";
  const identity = {
    workflowPath,
    workflowSha: hostHead,
    head: lifecycle.head,
    requestKey: fakeGrant,
  };
  const result = r.reserveStage({ lifecycle, phase: "code", grantId: fakeGrant, identity });
  assert.equal(result.decision.ok, true);
  await assert.rejects(
    f.s.store.mutateLifecycle(
      {
        expectedRef: snapshot.ref,
        id: lifecycle.id,
        mutationId: "fake-observation-claim",
        beforeFeatureDispatch: async () => {},
      },
      () => ({
        lifecycle: result.lifecycle,
        stageIntent: { lifecycleId: lifecycle.id, grantId: fakeGrant, phase: "code" },
      })
    ),
    { code: "HOLD_OBSERVATION_REPAIR" }
  );
  assert.equal((await f.s.store.read()).ref, snapshot.ref);
});

test("an unavailable observation registry does not block the rest of the protected queue", async () => {
  const f = await readyWeeklyTicketFixture();
  Object.assign(f.env, {
    FACTORY_OBSERVATION_INTAKE_ENABLED: "true",
    FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID: String(repo.id),
    FACTORY_OBSERVATION_GITHUB_APP_ID: "810",
    FACTORY_OBSERVATION_GITHUB_BOT_ID: "812",
    FACTORY_OBSERVATION_GITHUB_BOT_LOGIN: "factory-observations[bot]",
    FACTORY_OBSERVATION_READ_SECRET: "synthetic-observation-collector-no-access",
  });
  const request = f.api.request.bind(f.api);
  f.api.request = (method, path, body) => {
    if (method === "GET" && path === ROOT + "/git/ref/heads/factory/app-observations")
      throw Object.assign(Error("synthetic observation ref unavailable"), { status: 503 });
    return request(method, path, body);
  };
  const advanced = await f.pickup();
  assert.equal(advanced.ok, true, advanced.reason);
  assert.equal((await f.load()).issue, f.issue.number);
});

test("observation triage cannot record a model job in its terminal accounting", async () => {
  const f = await observationQueueFixture();
  assert.equal((await f.complete()).nextDispatched, true);
  const owner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
  f.s.state.terminal = true;
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(settled.ok, true, settled.reason);
  const forged = structuredClone(settled.lifecycle);
  const grant = forged.runnerBudget.grants[owner.grantId];
  assert.deepEqual(grant.terminalModelJobIds, []);
  grant.terminalModelJobIds.push("73");
  grant.tokenCoverage = "none";
  assert.throws(() => c.validateLifecycle(forged), /Observation triage must stay model-free/i);
});

test("an observation whose live release changes after arm returns unused runner time", async () => {
  const f = await observationQueueFixture();
  f.s.state.onRuleset = async () => {
    const { state } = await f.s.store.read();
    if (state.stageIntent?.lifecycleId === f.lifecycleId && state.stageIntent.dispatch)
      f.setRelease("e".repeat(40));
  };
  const result = await f.complete();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.nextDispatched, false);
  assert.equal(f.s.state.posts, 1);
  const state = (await f.s.store.read()).state;
  assert.equal(state.stageIntent, null);
  assert.deepEqual(state.activeTickets, {});
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.equal(lifecycle.status, "queued");
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.consumed.runnerMs, 0);
  assert.equal(Object.values(lifecycle.runnerBudget.grants)[0].status, "unsent");
});

test("observation evidence outages return a precisely matched unarmed reservation", async (t) => {
  for (const [label, throwOn] of [
    ["initial send check", 1],
    ["proof before arm", 3],
  ]) {
    await t.test(label, async () => {
      const fixture = await observationQueueFixture();
      const request = fixture.api.request.bind(fixture.api);
      let reads = 0;
      fixture.api.request = async (method, path, body) => {
        if (method === "GET" && path === ROOT + "/git/ref/heads/factory/app-observations") {
          const { state } = await fixture.s.store.read();
          if (
            state.stageIntent?.lifecycleId === fixture.lifecycleId &&
            !state.stageIntent.dispatch
          ) {
            if (++reads >= throwOn)
              throw Object.assign(Error("synthetic receipt GitHub outage"), { status: 503 });
          }
        }
        return request(method, path, body);
      };
      assert.equal((await fixture.complete()).nextDispatched, false);
      assert.ok(reads >= throwOn);
      const after = await fixture.s.store.read();
      assert.equal(after.state.stageIntent, null);
      assert.deepEqual(after.state.activeTickets, {});
      const { lifecycle } = await fixture.s.store.load(fixture.lifecycleId, after);
      assert.equal(lifecycle.status, "queued");
      assert.equal(lifecycle.reserved.runnerMs, 0);
      assert.equal(lifecycle.consumed.runnerMs, 0);
      assert.deepEqual(
        Object.values(lifecycle.runnerBudget.grants).map((grant) => grant.status),
        ["unsent"]
      );
      assert.equal(fixture.s.state.posts, 1);
    });
  }
});

test("an unchanged native CI index cannot authorize a new observation CI reservation", async () => {
  const f = await observationQueueFixture();
  assert.equal((await f.complete()).nextDispatched, true);
  let snapshot = await f.s.store.read();
  const owner = snapshot.state.activeTickets[f.lifecycleId];
  f.s.state.terminal = true;
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(settled.ok, true, settled.reason);
  snapshot = await f.s.store.read();
  const { lifecycle } = await f.s.store.load(f.lifecycleId, snapshot);
  const grantId = "unowned-observation-ci";
  const next = r.reserveStage({
    lifecycle,
    phase: "ci",
    grantId,
    identity: {
      workflowPath: native.CI_WORKFLOW,
      workflowSha: hostHead,
      head: lifecycle.head,
      requestKey: grantId,
    },
  });
  assert.equal(next.decision.ok, true, next.decision.reason);
  await assert.rejects(
    f.s.store.mutateLifecycle(
      {
        expectedRef: snapshot.ref,
        id: f.lifecycleId,
        mutationId: "fake-observation-ci-grant",
      },
      ({ state }) => ({ lifecycle: next.lifecycle, nativeCI: { ...(state.nativeCI || {}) } })
    ),
    {
      code: "HOLD_OBSERVATION_REPAIR",
    }
  );
  assert.equal((await f.s.store.read()).ref, snapshot.ref);
});

test("the protected workflow CLIs hold a busy queue and dispatch after exact settlement using separate tokens", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  assert.equal((await f.pickup()).reason, "WORKER_BUSY");
  assert.ok(
    f.trace.some((entry) => entry.lane === "pickup" && entry.path.endsWith("/actions/runs/480"))
  );
  assert.equal(
    f.trace.some((entry) => entry.method === "POST"),
    false
  );
  assert.deepEqual(f.renderCalls, []);

  f.trace.length = 0;
  const released = await f.complete();
  assert.equal(released.ok, true, released.reason);
  assert.equal(released.nextDispatched, true, released.nextReason);
  const terminal = f.trace.findIndex(
    (entry) =>
      entry.lane === "metadata" &&
      entry.path.endsWith("/actions/runs/45/attempts/1/jobs?per_page=100")
  );
  const dispatch = f.trace.findIndex(
    (entry) =>
      entry.lane === "pickup" && entry.method === "POST" && entry.path.endsWith("/dispatches")
  );
  const receipt = f.trace.findIndex(
    (entry) => entry.lane === "pickup" && entry.path.endsWith("/actions/runs/45/attempts/1")
  );
  assert.ok(terminal >= 0 && receipt > terminal && dispatch > receipt);
  assert.equal(f.trace.filter((entry) => entry.path?.endsWith("/dispatches")).length, 1);
  assert.equal((await f.s.store.read()).state.activeTickets[f.lifecycleId].runId, "46");
});

test("the terminal workflow CLI settles when pickup credentials or zero-cost evidence cannot be verified", async (t) => {
  for (const [label, overrides, reason] of [
    ["missing App token", { FACTORY_STAGE_PICKUP_TOKEN: "" }, "HOLD_STAGE_PICKUP_AUTHORITY"],
    [
      "shared instead of App token",
      { FACTORY_STAGE_PICKUP_TOKEN: "synthetic-hosted-metadata-token" },
      "HOLD_STAGE_PICKUP_AUTHORITY",
    ],
    ["missing policy", { FACTORY_ZERO_COST_POLICY: "" }, "HOLD_COST_CONFIGURATION"],
    ["malformed policy", { FACTORY_ZERO_COST_POLICY: "{bad" }, "HOLD_COST_CONFIGURATION"],
    ["rerun of the parent listener", { GITHUB_RUN_ATTEMPT: "2" }, "HOLD_STAGE_PICKUP_PROVENANCE"],
    [
      "unintended model credential",
      { CLAUDE_CODE_OAUTH_TOKEN: "synthetic-never-used" },
      "PAID_PATH_FORBIDDEN",
    ],
  ]) {
    await t.test(label, async () => {
      const f = await observationQueueFixture({ hostedEntrypoints: true });
      const result = await f.complete(overrides);
      assert.equal(result.ok, true, result.reason);
      assert.equal(result.nextDispatched, false);
      assert.equal(result.nextReason, reason);
      const state = (await f.s.store.read()).state;
      assert.deepEqual(state.activeTickets, {});
      assert.equal((await f.s.store.load(f.s.ticket.id)).lifecycle.consumed.runnerMs, 8998);
      assert.equal(f.s.state.posts, 1, "the only send is the fixture's original active worker");
      assert.deepEqual(
        f.trace.filter((item) => item.lane === "constructor"),
        [{ lane: "constructor", token: "metadata" }]
      );
    });
  }
});

test("the continuation CLI treats a forged terminal grant output only as a lookup hint", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  const result = await f.complete({ FACTORY_SETTLED_STAGE_GRANT_ID: "forged-fixture-grant" });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.nextDispatched, false);
  assert.equal(result.nextReason, "HOLD_STAGE_RELEASE_RECEIPT");
  assert.equal(f.s.state.posts, 1);
  assert.equal((await f.s.store.load(f.s.ticket.id)).lifecycle.consumed.runnerMs, 8998);
  assert.equal((await f.s.store.read()).state.sources[f.sourceKey], undefined);
});

test("the verified issue event starts only its own model-free triage when the slot is idle", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  assert.equal((await f.issueWake()).reason, "WORKER_BUSY");
  assert.deepEqual(f.renderCalls, []);
  await f.complete({ FACTORY_ENABLED: "false" });
  const result = await f.issueWake();
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.owner.lifecycleId, f.lifecycleId);
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.equal(lifecycle.phase, "triage");
  assert.equal(Object.keys(lifecycle.runnerBudget.grants).length, 1);
  assert.equal((await f.issueWake()).reason, "WORKER_BUSY");
  assert.equal(f.s.state.posts, 2);
  assert.equal((await f.s.store.read()).state.supervision, undefined);
});

function observationTrialEnv(f, changes = {}) {
  return {
    FACTORY_OBSERVATION_TRIAL_POLICY: JSON.stringify({
      version: 1,
      repositoryId: String(repo.id),
      controllerSha: hostHead,
      releaseSha: hostHead,
      fingerprints: [f.scope.fingerprint, "f".repeat(64)],
      startsAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 60000).toISOString(),
      ...changes,
    }),
  };
}

function observationTrialProfile(withCompletion) {
  const protectedJob = (key) => ({
    ...job(key),
    timeoutMinutes: 2,
    recordsTokens: false,
  });
  return {
    ...profile,
    scope: "observation-trial",
    reviewReserveMs: 0,
    totalRunnerMs: (withCompletion ? 3 : 2) * 420999,
    jobs: {
      triage: [protectedJob("stage"), protectedJob("observe")],
      ...(withCompletion ? { completion: [protectedJob("complete")] } : {}),
    },
  };
}

test("an installed observation trial quota cannot replace or widen an ordinary ticket quota", (t) => {
  const registry = require("../factory/resource-profiles.json").profiles;
  const scoped = observationTrialProfile(true);
  const saved = registry.splice(
    0,
    registry.length,
    ...[profile, scoped].map((installed) => ({
      profile: installed,
      digest: c.hash(installed),
    }))
  );
  t.after(() => registry.splice(0, registry.length, ...saved));
  assert.equal(r.selectProfile("ticket").digest, c.hash(profile));
  assert.equal(r.selectProfile("ticket", "observation-trial").digest, c.hash(scoped));
  assert.throws(() => r.initializeRunnerBudget(f.lifecycle("issue:31"), scoped), /initialize/);
  assert.throws(
    () => r.validateProfile({ ...scoped, jobs: { ...scoped.jobs, code: [job("stage")] } }),
    /model-free/
  );
  const unfundedPair = { ...scoped, totalRunnerMs: scoped.totalRunnerMs - 1 };
  assert.throws(() => r.validateProfile(unfundedPair), /model-free/);
});

async function exerciseMeteredObservationTrial(
  t,
  receiverVerdict,
  stopped = false,
  { missedIssue = false, expireDuringCompletionProof = false } = {}
) {
  const repositoryId = repo.id;
  const workerRepositoryId = control.repositoryId;
  const workerRulesetId = control.rulesetId;
  t.after(() => {
    repo.id = repositoryId;
    control.repositoryId = workerRepositoryId;
    control.rulesetId = workerRulesetId;
  });
  repo.id = 1453935262;
  control.repositoryId = String(repo.id);
  control.rulesetId = trialRulesetId;
  const f = await observationQueueFixture(
    missedIssue ? { status: "missing", listPublished: true } : {}
  );
  const store = f.s.store;
  const scoped = r.selectProfile("ticket", "observation-trial").profile;
  const supervision = require("../factory/supervision-funding.cjs");
  const sponsor = { id: 920, login: "fixture-sponsor[bot]" };
  const supervisionProfile = {
    ...profile,
    kind: "supervision",
    reviewReserveMs: 0,
    jobs: { triage: [{ ...job("pickup"), timeoutMinutes: 5 }] },
  };
  const sponsorAuthority = {
    policyId: c.hash(supervisionProfile),
    workflowId: "32",
    workflowBlob: "d".repeat(40),
    repositoryId: String(repo.id),
    actorId: String(sponsor.id),
    actorLogin: sponsor.login,
    appId: "91",
  };
  const sponsorRegistry = require("../factory/supervision-authority.json").records;
  sponsorRegistry.push(sponsorAuthority);
  t.after(() => sponsorRegistry.pop());
  const selectOrdinary = f.s.store.selectRunnerProfile;
  f.s.store.selectRunnerProfile = (kind, scope) => {
    const installed =
      kind === "supervision" ? supervisionProfile : scope === "observation-trial" ? scoped : null;
    return installed
      ? { ok: true, profile: installed, digest: c.hash(installed) }
      : selectOrdinary(kind, scope);
  };
  const {
    WORKFLOW,
    companionId,
    receiverIdentity,
  } = require("../factory/metered-completion-contract.cjs");
  const completion = require("../factory/metered-completion.cjs");
  const authority = {
    policyId: c.hash(scoped),
    workflowId: "31",
    workflowBlob: "c".repeat(40),
    repositoryId: String(repo.id),
    actorId: String(actor.id),
    rulesetId: trialRulesetId,
  };
  const registry = require("../factory/metered-completion-authority.json").records;
  const savedAuthority = [...registry];
  registry.splice(
    0,
    registry.length,
    ...savedAuthority.filter((row) => row.policyId !== authority.policyId)
  );
  registry.push(authority);
  t.after(() => registry.splice(0, registry.length, ...savedAuthority));
  const original = f.api.request.bind(f.api);
  let receiverInputs,
    receiverPosts = 0,
    receiverComplete = false,
    receiverCancels = 0,
    receiverCreatedAt,
    receiverLaterAttempt = false,
    receiverWrongWorkflow = false,
    receiverMissingRoster = false,
    sponsorPosts = 0,
    sponsorRun,
    sponsorTrialSetting;
  const receiverRun = 47;
  f.api.request = async (method, path, body) => {
    if (method === "GET" && path === ROOT + "/rulesets/" + trialRulesetId)
      return structuredClone(trialRulesetRevision);
    if (method === "GET" && path === ROOT + "/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY")
      return { name: "FACTORY_OBSERVATION_TRIAL_POLICY", value: sponsorTrialSetting };
    if (method === "GET" && path === ROOT + "/branches/main")
      return { ...(await original(method, path, body)), name: "main" };
    if (method === "GET" && path === ROOT + "/actions/workflows/32")
      return { id: 32, state: "active", path: supervision.path };
    if (method === "GET" && path === ROOT + "/contents/" + supervision.path + "?ref=" + hostHead)
      return { type: "file", path: supervision.path, sha: sponsorAuthority.workflowBlob };
    if (method === "POST" && path === ROOT + "/actions/workflows/32/dispatches") {
      const { inputs } = body;
      const receipt = await supervision.loadWindow(
        store,
        await store.read(),
        Number(inputs.timer_tick)
      );
      assert.equal(receipt.grant.runnerMs, 600999);
      assert.equal(receipt.stamp.nonce, inputs.supervision_nonce);
      sponsorRun = {
        id: 92 + sponsorPosts++,
        run_attempt: 1,
        workflow_id: 32,
        path: supervision.path,
        status: "in_progress",
        event: "workflow_dispatch",
        head_branch: "main",
        head_sha: hostHead,
        repository: repo,
        head_repository: repo,
        actor: sponsor,
        triggering_actor: sponsor,
        inputs,
        display_title: supervision.fundedTimerTitle(inputs.timer_tick, inputs.supervision_nonce),
        created_at: new Date(store.now()).toISOString(),
      };
      return { workflow_run_id: sponsorRun.id };
    }
    if (
      sponsorRun &&
      method === "GET" &&
      ["", "/attempts/1"].some(
        (ending) => path === ROOT + "/actions/runs/" + sponsorRun.id + ending
      )
    )
      return sponsorRun;
    if (method === "GET" && path === ROOT + "/actions/workflows/31")
      return { id: 31, state: "active", path: WORKFLOW };
    if (method === "GET" && path === ROOT + "/contents/" + WORKFLOW + "?ref=" + hostHead) {
      if (expireDuringCompletionProof && (await store.read()).state.stageIntent?.dispatch)
        f.s.clock.value += 60000;
      return {
        type: "file",
        path: WORKFLOW,
        sha: receiverWrongWorkflow ? "e".repeat(40) : authority.workflowBlob,
      };
    }
    if (method === "POST" && path === ROOT + "/actions/workflows/31/dispatches") {
      receiverPosts++;
      receiverInputs = body.inputs;
      receiverCreatedAt = new Date(f.s.clock.value).toISOString();
      const snapshot = await f.s.store.read();
      assert.equal(snapshot.state.meteredCompletion.dispatch.nonce, receiverInputs.nonce);
      return { workflow_run_id: receiverRun };
    }
    if (method === "POST" && path === ROOT + "/actions/runs/47/cancel") {
      assert.equal(receiverVerdict, "cancelled");
      const current = await store.read();
      assert.equal(current.state.stopped, true);
      assert.equal(current.state.activeTickets[f.lifecycleId], undefined);
      receiverCancels++;
      receiverComplete = true;
      return null;
    }
    if (
      method === "GET" &&
      ["/actions/runs/47", "/actions/runs/47/attempts/1"].some((suffix) => path === ROOT + suffix)
    )
      return {
        id: receiverRun,
        run_attempt: path.endsWith("/47") && receiverLaterAttempt ? 2 : 1,
        workflow_id: 31,
        path: WORKFLOW,
        status: receiverComplete
          ? "completed"
          : receiverVerdict === "cancelled"
            ? "waiting"
            : "in_progress",
        event: "workflow_dispatch",
        head_branch: tag,
        head_sha: hostHead,
        repository: repo,
        head_repository: repo,
        actor,
        triggering_actor: actor,
        display_title: "Factory completion " + receiverInputs.nonce,
        created_at: receiverCreatedAt,
      };
    if (method === "GET" && path === ROOT + "/actions/runs/47/attempts/1/jobs?per_page=100")
      return receiverMissingRoster
        ? { total_count: 0, jobs: [] }
        : {
            total_count: 1,
            jobs: [
              {
                id: 470,
                run_id: receiverRun,
                run_attempt: 1,
                head_sha: hostHead,
                name: "complete",
                status: "completed",
                conclusion: receiverVerdict,
                runner_id: receiverVerdict === "cancelled" ? null : 3,
                runner_name: receiverVerdict === "cancelled" ? null : "GitHub Actions 3",
                runner_group_id: receiverVerdict === "cancelled" ? null : 3,
                runner_group_name: receiverVerdict === "cancelled" ? null : "GitHub Actions",
                started_at: new Date(Date.parse(receiverCreatedAt) + 1000).toISOString(),
                completed_at: new Date(Date.parse(receiverCreatedAt) + 4000).toISOString(),
                steps: [],
              },
            ],
          };
    return original(method, path, body);
  };
  f.api.readPage = async (path) => ({ value: await f.api.request("GET", path), link: null });
  const env = {
    ...f.env,
    ...observationTrialEnv(f),
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_METERED_COMPLETION_ACTOR_ID: authority.actorId,
    FACTORY_SUPERVISION_MODE: "reserved",
    FACTORY_SUPERVISION_APP_ID: sponsorAuthority.appId,
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
  };
  const pickupSettings = (settings) => {
    const policy = require("../factory/observation-trial-policy.cjs").readObservationTrialPolicy(
      settings
    );
    const receipt = {
      version: 1,
      scope: "model-free-observation-queue-trial",
      repository: repo.full_name,
      repositoryId: repo.id,
      owner: "haideearus",
      ownerId: 101267861,
      verifiedAt: new Date(now - 1000).toISOString(),
      validUntil: policy.expiresAt,
      proofDigest: c.hash("fixture owner billing evidence"),
      trialPolicyDigest: policy.digest,
      resourcePolicyDigest: c.hash(scoped),
      controls: {
        github: { actionsBudgetUsd: 0, stopUsage: true, runner: "github-standard-public" },
        render: { workspacePlan: "hobby", servicePlan: "free", paidOverages: false },
        neon: { plan: "free" },
      },
    };
    return { ...settings, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT: JSON.stringify(receipt) };
  };
  const fundedPickup = async (settings) => {
    const checkedSettings = pickupSettings(settings);
    sponsorTrialSetting = checkedSettings.FACTORY_OBSERVATION_TRIAL_POLICY;
    const core = { api: f.api, store, services: f.s.inputs.services };
    const tick = require("../factory/wake-contract.cjs").pickupWindowStart(store.now());
    const requested = await supervision
      .createSupervisionFunding({ verifyEnvironment: async () => true })
      .request({
        ...core,
        env: {
          ...checkedSettings,
          FACTORY_SUPERVISION_PROTECTION_BINDING: JSON.stringify({
            id: 501,
            ruleId: 502,
            branchPolicyId: 503,
            workflowBlob: sponsorAuthority.workflowBlob,
          }),
        },
        tick,
      });
    assert.equal(requested.ok, true, requested.reason);
    return require("../factory/stage-pickup.cjs").pickupStage({
      ...core,
      services: undefined,
      transport: f.adapter,
      observationFetch: f.observationFetch,
      now: () => store.now(),
      inputs: sponsorRun.inputs,
      env: {
        ...checkedSettings,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ID: String(sponsorRun.id),
        GITHUB_WORKFLOW_REF: repo.full_name + "/" + supervision.path + "@refs/heads/main",
      },
    });
  };
  const whileBusy = await fundedPickup(env);
  assert.equal(whileBusy.reason, "WORKER_BUSY");
  if (missedIssue) {
    assert.equal(whileBusy.observationRecovery?.reason, "OBSERVATION_RECOVERY");
    assert.equal(whileBusy.observationRecovery?.verified, 1);
  }
  assert.equal((await f.s.store.read()).state.sources[f.sourceKey], undefined);
  f.s.state.terminal = true;
  const { completeOwnedStage } = require("../factory/stage-completion.cjs");
  const firstOwner = Object.values((await store.read()).state.activeTickets)[0];
  assert.equal(
    (await completeOwnedStage({ store, api: f.api, owner: firstOwner, transport: f.adapter })).ok,
    true
  );
  f.s.clock.value += 10 * 60000;
  const installedSettings = {
    ...env,
    ...observationTrialEnv(f, {
      expiresAt: new Date(f.s.clock.value + 60000).toISOString(),
    }),
  };
  const pickup = await fundedPickup(installedSettings);
  if (expireDuringCompletionProof) {
    assert.equal(f.s.clock.value, now + 660000);
    assert.equal(f.s.state.posts, 1, "expiry at the last provider read prevents target dispatch");
    assert.equal((await store.read()).state.stageIntent, null);
    return;
  }
  assert.equal(pickup.ok, true, pickup.reason);
  const snapshot = await store.read();
  const owner = snapshot.state.activeTickets[f.lifecycleId];
  const { lifecycle } = await store.load(f.lifecycleId, snapshot);
  const [stage, receiver] = [owner.grantId, companionId(owner.grantId)];
  assert.deepEqual(Object.keys(lifecycle.runnerBudget.grants).sort(), [stage, receiver].sort());
  assert.deepEqual(
    lifecycle.runnerBudget.grants[receiver].identity,
    receiverIdentity(lifecycle.runnerBudget.grants[stage].identity)
  );
  assert.equal(lifecycle.policyId, authority.policyId);
  assert.equal(lifecycle.reserved.runnerMs, scoped.totalRunnerMs);
  assert.equal(snapshot.state.meteredCompletion.grantId, receiver);
  assert.equal(
    r.reserveStage({
      lifecycle,
      phase: "review",
      grantId: "cannot-review",
      identity: {
        workflowPath,
        workflowSha: hostHead,
        head: hostHead,
        requestKey: "cannot-review",
      },
    }).decision.reason,
    "HOLD_STAGE_BOUNDS"
  );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "cannot-upgrade-trial" },
      ({ lifecycle: current }) => ({ lifecycle: { ...current, approved: f.s.ticket.approved } })
    )
  );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycle.id, mutationId: "cannot-remove-trial" },
      ({ lifecycle: { observationTrial: _trial, ...unscoped } }) => ({ lifecycle: unscoped })
    )
  );
  f.s.state.runOverrides = { status: "in_progress" };
  const { FACTORY_OBSERVATION_TRIAL_POLICY, FACTORY_OBSERVATION_TRIAL_COST_RECEIPT } =
    pickupSettings(installedSettings);
  const triage = (mode, prior) =>
    require("../factory/stage-child.cjs").runTriage({
      ...f.s.inputs,
      services: undefined,
      api: f.api,
      transport: f.adapter,
      observationFetch: f.observationFetch,
      mode,
      env: {
        ...childEnvironment(f.s, mode),
        FACTORY_OBSERVATION_TRIAL_POLICY,
        FACTORY_OBSERVATION_TRIAL_COST_RECEIPT,
        GITHUB_RUN_ID: owner.runId,
        FACTORY_PRIOR_TRIAGE_OUTCOME: prior,
      },
      inputs: { grant_id: stage, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    });
  const first = await triage("stage");
  assert.deepEqual(first, { ok: true, outcome: "passed" });
  assert.deepEqual(await triage("observe", first.outcome), first);
  f.s.state.runOverrides = {};
  f.s.state.terminal = true;
  f.s.clock.value += 30000;
  const completionEnv = pickupSettings(installedSettings);
  const { readObservationTrialPolicy } = require("../factory/observation-trial-policy.cjs");
  const completionTrial = readObservationTrialPolicy(completionEnv);
  const supervise = () =>
    completion.superviseCompletion({
      api: f.api,
      store,
      transport: f.adapter,
      expectedActorId: authority.actorId,
      env: completionEnv,
      trial: completionTrial,
    });
  assert.equal((await supervise()).ok, true);
  assert.equal((await supervise()).ok, false);
  assert.equal(receiverPosts, 1);
  if (receiverVerdict === "cancelled") {
    const current = await store.read();
    await store.save({ ...current.state, stopped: true }, {}, current.ref);
    const stoppedStage = await require("../factory/lifecycle-recovery.cjs").reconcileStoppedStage({
      store,
      api: f.api,
      transport: f.adapter,
      runId: owner.runId,
      workflowSha: hostHead,
      repositoryId: String(repo.id),
    });
    assert.equal(stoppedStage.ok, true, stoppedStage.reason);
    const snapshot = await store.read();
    assert.deepEqual(snapshot.state.activeTickets, {});
    assert.equal(snapshot.state.meteredCompletion.grantId, receiver);
    const { controlV3 } = require("../factory/stop-v3.cjs");
    const stop = (snapshot, overrides = {}) =>
      controlV3({
        api: f.api,
        store,
        snapshot,
        execute: true,
        resume: false,
        started: f.s.clock.value,
        clock: () => f.s.clock.value,
        sleep: async (ms) => {
          f.s.clock.value += ms;
        },
        activeWorkflows: [],
        stageTransport: f.adapter,
        ...overrides,
      });
    await assert.rejects(stop(snapshot, { execute: false, resume: true }), /reconciliation/);
    receiverWrongWorkflow = true;
    const wrongWorkflow = await stop(snapshot);
    assert.equal(wrongWorkflow.stopped, false);
    assert.equal(wrongWorkflow.pendingCompletionRecovery, "HOLD_COMPLETION_WORKFLOW_AUTHORITY");
    receiverWrongWorkflow = false;
    receiverLaterAttempt = true;
    const laterAttempt = await stop(await store.read(), {
      sleep: async () => {
        f.s.clock.value += 55000;
      },
    });
    assert.equal(laterAttempt.stopped, false);
    assert.deepEqual(laterAttempt.pendingRunIds, [47]);
    assert.equal(receiverCancels, 0);
    receiverLaterAttempt = false;
    receiverMissingRoster = true;
    const withoutRoster = await stop(await store.read());
    assert.equal(withoutRoster.stopped, false);
    assert.equal(withoutRoster.pendingCompletionRecovery, "HOLD_COMPLETION_RECEIPT");
    assert.equal(receiverCancels, 1);
    assert.equal((await store.load(f.lifecycleId)).lifecycle.reserved.runnerMs, 420999);
    receiverMissingRoster = false;
    const result = await stop(await store.read());
    assert.equal(result.stopped, true, result.pendingCompletionRecovery);
    assert.equal(receiverCancels, 1);
    assert.equal(receiverPosts, 1);
    assert.deepEqual(result.terminalRunIds, [47]);
    const terminal = await store.read();
    assert.equal(terminal.state.stopped, true);
    assert.equal(terminal.state.meteredCompletion, undefined);
    const { lifecycle: settled } = await store.load(f.lifecycleId, terminal);
    assert.deepEqual(settled.approved, lifecycle.approved);
    assert.equal(settled.consumed.runnerMs, 8998);
    assert.equal(settled.reserved.runnerMs, 0);
    assert.equal(settled.runnerBudget.grants[receiver].actualRunnerMs, 0);
    assert.equal(settled.runnerBudget.grants[receiver].status, "settled");
    assert.deepEqual(Object.keys(settled.runnerBudget.grants).sort(), [stage, receiver].sort());
    return;
  }
  if (receiverVerdict === "success") {
    f.s.clock.value = Date.parse(completionTrial.expiresAt);
    const completed = await completion.runReceiver({
      store,
      api: f.api,
      transport: f.adapter,
      inputs: receiverInputs,
      env: {
        ...completionEnv,
        FACTORY_OBSERVATION_TRIAL_POLICY: "",
        FACTORY_LIFECYCLE_MODE: "runner-time",
        GITHUB_REPOSITORY: repo.full_name,
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_RUN_ID: String(receiverRun),
        GITHUB_REF: "refs/tags/" + tag,
        GITHUB_WORKFLOW_REF: repo.full_name + "/" + WORKFLOW + "@refs/tags/" + tag,
        GITHUB_WORKFLOW_SHA: hostHead,
      },
    });
    assert.equal(completed.ok, true, completed.reason);
  }
  receiverComplete = true;
  if (receiverVerdict === "failure") {
    assert.equal((await supervise()).reason, "HOLD_COMPLETION_STAGE_UNSETTLED");
    if (stopped) {
      const current = await store.read();
      await store.save({ ...current.state, stopped: true }, {}, current.ref);
    }
    f.s.clock.value += 10 * 60000;
    const recovered = await completion.reconcileTrialCompletion({
      store,
      api: f.api,
      transport: f.adapter,
      trial: completionTrial,
    });
    assert.equal(recovered.ok, true, recovered.reason);
    assert.deepEqual((await store.read()).state.activeTickets, {});
  }
  assert.equal((await supervise()).ok, true);
  assert.equal((await supervise()).reason, "NO_METERED_COMPLETION");
  const terminal = await store.read();
  const { lifecycle: settled } = await store.load(f.lifecycleId, terminal);
  assert.deepEqual(terminal.state.activeTickets, {});
  assert.equal(settled.phase, "triage");
  assert.equal(settled.reason, stopped ? "OWNER_STOP" : "OBSERVATION_TRIAL_TRIAGE_COMPLETE");
  assert.equal(terminal.state.stopped, stopped);
  assert.equal(settled.consumed.runnerMs, 11998);
  assert.equal(settled.reserved.runnerMs, 0);
  assert.equal(settled.runnerBudget.grants[receiver].tokenCoverage, "not-applicable");
  assert.deepEqual(settled.approved, lifecycle.approved);
  assert.deepEqual(Object.keys(settled.runnerBudget.grants).sort(), [stage, receiver].sort());
  assert.equal(receiverPosts, 1);
  assert.equal(sponsorPosts, 2);
}

test("the scoped observation uses one immutable allowance for two triage jobs and funded completion", async (t) => {
  await exerciseMeteredObservationTrial(t, "success");
});

test("funded supervision verifies a missed observation while the previous slot is busy", async (t) => {
  await exerciseMeteredObservationTrial(t, "success", false, { missedIssue: true });
});

test("the final completion authority read cannot dispatch triage after trial expiry", async (t) => {
  await exerciseMeteredObservationTrial(t, "success", false, { expireDuringCompletionProof: true });
});

test("the funded controller recovers and starts protected trial triage using only the scoped cost receipt", async (t) => {
  await exerciseMeteredObservationTrial(t, "success", false, { missedIssue: true });
});

test("a failed trial completion settles the exact expired stage without another supervisor run", async (t) => {
  await exerciseMeteredObservationTrial(t, "failure");
});

test("a failed trial completion recovers terminal timing without lifting the durable stop", async (t) => {
  await exerciseMeteredObservationTrial(t, "failure", true);
});

test("owner stop cancels and settles only the waiting trial completion after releasing the triage owner", async (t) => {
  await exerciseMeteredObservationTrial(t, "cancelled", true);
});

test("the shared schedule verifies a missed canonical issue while a worker is busy", async (t) => {
  for (const [label, method] of [
    ["native schedule", "pickup"],
    ["authenticated Free timer", "timer"],
  ]) {
    await t.test(label, async () => {
      const f = await observationQueueFixture({
        hostedEntrypoints: true,
        status: "missing",
        listPublished: true,
      });
      const { registryFor } = require("../factory/observation-intake.cjs");
      const registry = registryFor(f.s.api);
      assert.equal((await registry.read({ allowMissing: true })).commit, null);
      const first = (await f.s.store.read()).state.activeTickets;

      const result = await f[method](observationTrialEnv(f));

      assert.equal(result.reason, "WORKER_BUSY");
      assert.equal(
        result.observationRecovery?.reason,
        "OBSERVATION_RECOVERY",
        JSON.stringify(f.trace)
      );
      assert.equal(result.observationRecovery?.verified, 1, JSON.stringify(f.renderCalls));
      assert.deepEqual((await f.s.store.read()).state.activeTickets, first);
      assert.equal((await registry.read()).state.records[f.scope.fingerprint].status, "verified");
      assert.equal(f.s.state.posts, 1);
      assert.ok(f.trace.some(({ lane, path }) => lane === "metadata" && path.includes("/issues?")));
      assert.ok(!f.trace.some(({ lane, path }) => lane === "pickup" && path.includes("/issues?")));
    });
  }
});

test("shared observation scanning respects the trial fingerprints before consulting Render", async () => {
  const f = await observationQueueFixture({ status: "missing", listPublished: true });
  const { registryFor } = require("../factory/observation-intake.cjs");
  const registry = registryFor(f.s.api);
  const result = await f.pickup(
    observationTrialEnv(f, {
      fingerprints: ["e".repeat(64), "f".repeat(64)],
    })
  );
  assert.equal(result.reason, "WORKER_BUSY");
  assert.deepEqual(f.renderCalls, []);
  assert.equal((await registry.read({ allowMissing: true })).commit, null);
  assert.equal(f.s.state.posts, 1);
});

test("the shared observation scan leaves stopped and nontrial intake unchanged", async () => {
  const { registryFor } = require("../factory/observation-intake.cjs");
  const opts = { status: "missing", listPublished: true };
  const ordinary = await observationQueueFixture(opts);
  assert.equal((await ordinary.pickup()).reason, "WORKER_BUSY");
  assert.deepEqual(ordinary.renderCalls, []);
  assert.equal((await registryFor(ordinary.s.api).read({ allowMissing: true })).commit, null);

  const stopped = await observationQueueFixture(opts);
  const snapshot = await stopped.s.store.read();
  await stopped.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
  const result = await stopped.pickup(observationTrialEnv(stopped));
  assert.equal(result.reason, "FACTORY_STOPPED");
  assert.deepEqual(stopped.renderCalls, []);
  assert.equal((await registryFor(stopped.s.api).read({ allowMissing: true })).commit, null);
  assert.deepEqual(
    (await stopped.s.store.read()).state.activeTickets,
    snapshot.state.activeTickets
  );
  assert.equal(stopped.s.state.posts, 1);
});

test("the shared schedule settles only an exact terminal trial owner before dispatching the next issue", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  const secondId = await f.addNewer();
  const secondFingerprint = require("node:crypto")
    .createHash("sha256")
    .update(["1", "server-error", "bank-accounts"].join("\n"))
    .digest("hex");
  const policy = observationTrialEnv(f, {
    fingerprints: [f.scope.fingerprint, secondFingerprint],
    expiresAt: new Date(now + 1800000).toISOString(),
  });
  assert.equal((await f.complete(policy)).nextDispatched, true);
  const firstOwner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
  assert.equal(firstOwner.runId, "46");
  f.s.clock.value = now + 600000;
  assert.equal((await f.pickup(policy)).reason, "WORKER_BUSY");
  assert.deepEqual((await f.s.store.read()).state.activeTickets[f.lifecycleId], firstOwner);
  assert.equal(f.s.state.posts, 2);

  f.s.clock.value = now + 1200000;
  f.s.state.terminal = true;
  const result = await f.pickup(policy);

  assert.equal(result.owner?.lifecycleId, secondId, result.reason);
  assert.equal(result.owner.runId, "47");
  const snapshot = await f.s.store.read();
  assert.equal(snapshot.state.activeTickets[f.lifecycleId], undefined);
  const { lifecycle: first } = await f.s.store.load(f.lifecycleId, snapshot);
  assert.equal(first.runnerBudget.grants[firstOwner.grantId].status, "settled");
  assert.equal(first.consumed.runnerMs, 8998);
  assert.equal(first.phase, "triage");
  assert.equal(f.s.state.posts, 3);
});

test("shared recovery still settles an exact active lease after capture is disabled or the trial expires", async (t) => {
  for (const label of ["capture disabled", "trial expired"]) {
    await t.test(label, async () => {
      const f = await observationQueueFixture({ hostedEntrypoints: true });
      const policy = observationTrialEnv(f, {
        expiresAt: new Date(now + (label === "trial expired" ? 60_000 : 1_800_000)).toISOString(),
      });
      assert.equal((await f.complete(policy)).nextDispatched, true);
      const owner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
      f.s.clock.value = now + 600000;
      f.s.state.terminal = true;

      const result = await f.pickup({
        ...policy,
        ...(label === "capture disabled" ? { FACTORY_OBSERVATION_INTAKE_ENABLED: "false" } : {}),
      });

      assert.equal(result.trialSettlement?.ok, true, result.reason);
      assert.equal(result.reason, "HOLD_OBSERVATION_TRIAL");
      assert.deepEqual((await f.s.store.read()).state.activeTickets, {});
      const { lifecycle } = await f.s.store.load(f.lifecycleId);
      assert.equal(lifecycle.runnerBudget.grants[owner.grantId].status, "settled");
      assert.equal(lifecycle.consumed.runnerMs, 8998);
      assert.equal(f.s.state.posts, 2);
    });
  }
});

test("scoped observation issue pickup rejects unrelated and malformed trial scopes before reserve", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  await f.complete({ FACTORY_ENABLED: "false" });
  for (const overrides of [
    observationTrialEnv(f, { fingerprints: ["e".repeat(64), "f".repeat(64)] }),
    observationTrialEnv(f, { releaseSha: "e".repeat(40) }),
    observationTrialEnv(f, { controllerSha: "e".repeat(40) }),
    observationTrialEnv(f, { repositoryId: "12345" }),
    { FACTORY_OBSERVATION_TRIAL_POLICY: "malformed" },
  ]) {
    const ref = (await f.s.store.read()).ref;
    const result = await f.issueWake({ overrides });
    assert.equal(result.ok, false);
    assert.equal((await f.s.store.read()).ref, ref);
    assert.equal(f.s.state.posts, 1);
  }
  const result = await f.issueWake({ overrides: observationTrialEnv(f) });
  assert.equal(result.owner?.lifecycleId, f.lifecycleId, result.reason);
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.ok(lifecycle.observationTrial);
  assert.equal(lifecycle.approved.runnerMs, observationTrialProfile(false).totalRunnerMs);
});

test("scoped terminal continuation rejects other observations and settles its exact triage after expiry", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  const onlyNewer = require("node:crypto")
    .createHash("sha256")
    .update(["1", "server-error", "bank-accounts"].join("\n"))
    .digest("hex");
  const newer = await f.addNewer();
  const runtimePolicy = observationTrialEnv(f, { fingerprints: [onlyNewer, "f".repeat(64)] });
  const result = await f.complete(runtimePolicy);
  assert.equal(result.nextDispatched, true, result.nextReason);
  const active = await f.s.store.read();
  assert.equal(active.state.sources[f.sourceKey], undefined);
  const owner = active.state.activeTickets[newer];
  assert.equal(owner?.runId, "46");
  f.s.state.runOverrides = { status: "in_progress" };
  const triage = (policy = runtimePolicy) =>
    require("../factory/stage-child.cjs").runTriage({
      ...f.s.inputs,
      api: f.api,
      transport: f.adapter,
      observationFetch: f.observationFetch,
      mode: "stage",
      env: { ...childEnvironment(f.s, "stage"), GITHUB_RUN_ID: "46", ...policy },
      inputs: { grant_id: owner.grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    });
  assert.deepEqual(await triage(), { ok: true, outcome: "passed" });
  assert.equal(
    (await triage({ FACTORY_OBSERVATION_TRIAL_POLICY: "" })).reason,
    "HOLD_OBSERVATION_TRIAL"
  );
  f.setRelease("e".repeat(40));
  assert.equal((await triage()).ok, false);
  f.setRelease(hostHead);
  const request = f.api.request.bind(f.api);
  let issueReads = 0;
  f.api.request = async (method, path, body) => {
    const result = await request(method, path, body);
    if (method === "GET" && path === ROOT + "/issues/832" && ++issueReads === 2)
      f.setRelease("e".repeat(40));
    return result;
  };
  assert.equal((await triage()).ok, false, "release changed during the child issue reread");
  assert.equal(issueReads, 2);
  f.api.request = request;
  f.setRelease(hostHead);
  f.s.clock.value = now + 60000;
  assert.equal((await triage()).ok, false);
  f.s.state.runOverrides = undefined;
  f.s.state.terminal = true;
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(settled.ok, true, settled.reason);
  assert.equal(settled.lifecycle.status, "held-evidence");
  assert.equal(settled.lifecycle.phase, "triage");
  assert.equal(settled.lifecycle.consumed.runnerMs, 8998);
  assert.deepEqual((await f.s.store.read()).state.activeTickets, {});
  assert.ok(settled.lifecycle.observationTrial);
});

test("scoped schedule releases an expired unarmed trial grant and sends nothing", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  const dispatch = f.adapter.dispatch;
  f.adapter.dispatch = async () => ({ ok: false, reason: "SIMULATED_BEFORE_ARM" });
  const overrides = observationTrialEnv(f);
  assert.equal((await f.complete(overrides)).nextReason, "SIMULATED_BEFORE_ARM");
  const pending = (await f.s.store.read()).state.stageIntent;
  assert.equal(pending?.lifecycleId, f.lifecycleId);
  assert.equal(pending.dispatch, undefined);
  f.adapter.dispatch = dispatch;
  f.s.clock.value = now + 600000;
  await f.pickup(overrides);
  assert.equal(f.s.state.posts, 1);
  assert.equal((await f.s.store.read()).state.stageIntent, null);
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.equal(lifecycle.runnerBudget.grants[pending.grantId].status, "unsent");
  assert.equal(lifecycle.reserved.runnerMs, 0);
  assert.equal(lifecycle.consumed.runnerMs, 0);
});

test("trial expiry after arming returns only the provably unsent runner allocation", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  f.s.state.onRuleset = async () => {
    const { state } = await f.s.store.read();
    if (state.stageIntent?.lifecycleId === f.lifecycleId && state.stageIntent.dispatch)
      f.s.clock.value = now + 60000;
  };
  const result = await f.complete(observationTrialEnv(f));
  assert.equal(result.nextDispatched, false);
  assert.equal(f.s.state.posts, 1);
  assert.equal((await f.s.store.read()).state.stageIntent, null);
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.equal(lifecycle.approved.runnerMs, observationTrialProfile(false).totalRunnerMs);
  assert.equal(Object.values(lifecycle.runnerBudget.grants)[0].status, "unsent");
});

test("trial rechecks live Render after a release change during the final armed ledger read", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  const read = f.s.store.read.bind(f.s.store);
  let finalReadsArmed = false;
  let shifted = false;
  f.s.state.onRuleset = async () => {
    const { state } = await read();
    if (state.stageIntent?.lifecycleId === f.lifecycleId && state.stageIntent.dispatch) {
      f.renderCalls.length = 0;
      finalReadsArmed = true;
    }
  };
  f.s.store.read = async (...args) => {
    const snapshot = await read(...args);
    if (finalReadsArmed && !shifted && f.renderCalls.some((url) => url.endsWith("/healthz"))) {
      shifted = true;
      f.setRelease("e".repeat(40));
    }
    return snapshot;
  };
  const result = await f.complete(observationTrialEnv(f));
  assert.equal(shifted, true);
  assert.equal(result.nextDispatched, false);
  assert.equal(f.s.state.posts, 1);
  assert.equal((await read()).state.stageIntent, null);
  const { lifecycle } = await f.s.store.load(f.lifecycleId);
  assert.equal(Object.values(lifecycle.runnerBudget.grants)[0].status, "unsent");
});

test("the final trial source proof refuses a release change during its repository reread", async () => {
  const f = await observationQueueFixture();
  const repair = require("../factory/observation-repair.cjs");
  const policy = require("../factory/observation-trial-policy.cjs");
  const env = { ...f.env, ...observationTrialEnv(f) };
  const configured = policy.readObservationTrialPolicy(env);
  const observationOrigin = await repair.readOrigin(f.api, f.botIssue);
  const original = f.api.request.bind(f.api);
  let shifted = false;
  f.api.request = async (method, path, body) => {
    const result = await original(method, path, body);
    if (
      !shifted &&
      method === "GET" &&
      path === ROOT &&
      f.renderCalls.some((url) => url.endsWith("/healthz"))
    ) {
      shifted = true;
      f.setRelease("e".repeat(40));
    }
    return result;
  };
  const verified = await repair.verifySource({
    api: f.api,
    env,
    services: f.s.inputs.services,
    lifecycle: {
      observationOrigin,
      observationTrial: policy.serializeObservationTrialPolicy(configured),
      phase: "triage",
      head: hostHead,
      issue: f.scope.issue,
      criteriaHash: criteriaHash(f.botIssue),
    },
    fetch: f.observationFetch,
    now: () => now,
  });
  assert.equal(shifted, true);
  assert.equal(verified, false);
});

test("the exact trial roster settles after expiry when the observer has no authorized result", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  assert.equal((await f.complete(observationTrialEnv(f))).nextDispatched, true);
  const owner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
  f.s.clock.value = now + 60000;
  f.s.state.terminal = true;
  f.s.state.observerOverrides = { steps: [] };
  const result = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.lifecycle.phase, "triage");
  assert.equal(result.lifecycle.status, "held-evidence");
  assert.equal(result.lifecycle.reason, "STAGE_FAILED");
  assert.equal(result.lifecycle.consumed.runnerMs, 8998);
  assert.deepEqual((await f.s.store.read()).state.activeTickets, {});
});

test("trial child sees an owner stop committed during its final live Render check", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  assert.equal((await f.complete(observationTrialEnv(f))).nextDispatched, true);
  const owner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
  f.s.state.runOverrides = { status: "in_progress" };
  let healthReads = 0;
  const result = await require("../factory/stage-child.cjs").runTriage({
    ...f.s.inputs,
    api: f.api,
    transport: f.adapter,
    mode: "stage",
    env: { ...childEnvironment(f.s, "stage"), GITHUB_RUN_ID: "46" },
    inputs: { grant_id: owner.grantId, controller_sha: hostHead, nonce: owner.dispatch.nonce },
    async observationFetch(url, options) {
      const response = await f.observationFetch(url, options);
      if (String(url).endsWith("/healthz") && ++healthReads === 2) {
        const snapshot = await f.s.store.read();
        await f.s.store.save({ ...snapshot.state, stopped: true }, {}, snapshot.ref);
      }
      return response;
    },
  });
  assert.equal(healthReads, 2);
  assert.deepEqual(result, { ok: false, reason: "FACTORY_STOPPED" });
});

test("the issue event leaves an earlier eligible observation for a trusted full queue check", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  await f.complete({ FACTORY_ENABLED: "false" });
  const newer = await f.addNewer();
  const issue = await f.api.request("GET", ROOT + "/issues/832");
  const ref = (await f.s.store.read()).ref;
  assert.equal((await f.issueWake({ issue })).reason, "HIGHER_PRIORITY_REPAIR");
  assert.equal((await f.s.store.read()).ref, ref);
  assert.equal((await f.s.store.read()).state.sources["issue:832"], undefined);
  assert.equal((await f.issueWake()).owner.lifecycleId, f.lifecycleId);
  assert.equal((await f.s.store.read()).state.activeTickets[newer], undefined);
});

test("pending, stale, forged and disabled observation events leave the idle worker untouched", async (t) => {
  for (const [label, opts, change, context] of [
    ["unverified registry", { status: "awaiting-verification" }, () => {}, {}],
    ["stale receipt", {}, (f) => f.setRelease("e".repeat(40)), {}],
    ["untrusted sender", {}, () => {}, { sender: { login: "other", id: 850, type: "User" } }],
    [
      "disabled event pickup",
      {},
      () => {},
      { overrides: { FACTORY_EVENT_PICKUP_ENABLED: "false" } },
    ],
    [
      "disabled intake",
      {},
      () => {},
      { overrides: { FACTORY_OBSERVATION_INTAKE_ENABLED: "false" } },
    ],
    ["parent rerun", {}, () => {}, { overrides: { GITHUB_RUN_ATTEMPT: "2" } }],
  ]) {
    await t.test(label, async () => {
      const f = await observationQueueFixture({ ...opts, hostedEntrypoints: true });
      await f.complete({ FACTORY_ENABLED: "false" });
      await f.addNewer();
      change(f);
      const before = (await f.s.store.read()).ref;
      assert.equal((await f.issueWake(context)).ok, false);
      assert.equal((await f.s.store.read()).ref, before);
      assert.equal(f.s.state.posts, 1);
    });
  }
});

test("a verified issue event can claim triage after an already consumed cadence window", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  await f.complete({ FACTORY_ENABLED: "false" });
  f.setObservation({ serverConfirmation: null });
  assert.equal((await f.pickup()).ok, false);
  const prior = (await f.s.store.read()).state.supervision;
  assert.equal(Object.values(prior.windows)[0].last.source, "schedule");
  f.setObservation({
    serverConfirmation: { release: hostHead, observedAt: f.scope.firstObservedAt },
  });
  assert.equal((await f.issueWake()).owner.lifecycleId, f.lifecycleId);
  assert.deepEqual((await f.s.store.read()).state.supervision, prior);
});

test("a verified issue event cannot launch the next model stage after its exact triage", async () => {
  const f = await observationQueueFixture({ hostedEntrypoints: true });
  await f.complete({ FACTORY_ENABLED: "false" });
  assert.equal((await f.issueWake()).owner.lifecycleId, f.lifecycleId);
  const owner = (await f.s.store.read()).state.activeTickets[f.lifecycleId];
  f.s.state.terminal = true;
  const settled = await require("../factory/stage-completion.cjs").completeOwnedStage({
    store: f.s.store,
    api: f.api,
    owner,
    transport: f.adapter,
  });
  assert.equal(settled.ok, true, settled.reason);
  const before = await f.s.store.read();
  assert.equal((await f.s.store.load(f.lifecycleId, before)).lifecycle.phase, "code");
  const replay = await f.issueWake();
  assert.equal(replay.ok, false);
  assert.equal((await f.s.store.read()).ref, before.ref);
  assert.equal(f.s.state.posts, 2);
});

test("an admitted owner repair keeps priority on an observation issue event", async () => {
  const fixture = await observationQueueFixture({ hostedEntrypoints: true });
  await fixture.complete({ FACTORY_ENABLED: "false" });
  const ownerIssue = { ...triageIssue, number: 9 };
  const lifecycle = r.initializeRunnerBudget(
    { ...f.lifecycle("issue:9", criteriaHash(ownerIssue)), phase: "triage" },
    fixture.s.store.selectRunnerProfile("ticket").profile
  );
  await f.admit(fixture.s.store, lifecycle, "accepted-priority-owner-ticket");
  const request = fixture.api.request.bind(fixture.api);
  fixture.api.request = async (method, path, body) => {
    if (method === "GET" && path.startsWith(ROOT + "/issues?state=open&labels=factory-ready"))
      return [ownerIssue];
    if (method === "GET" && path === ROOT + "/issues/9") return ownerIssue;
    return request(method, path, body);
  };
  const before = (await fixture.s.store.read()).ref;
  const result = await fixture.issueWake();
  assert.equal(result.reason, "HIGHER_PRIORITY_REPAIR");
  assert.equal((await fixture.s.store.read()).ref, before);
  assert.equal(fixture.s.state.posts, 1);
});

test("a native schedule and a verified observation issue event racing for one slot send once", async () => {
  const fixture = await observationQueueFixture({ hostedEntrypoints: true });
  await fixture.complete({ FACTORY_ENABLED: "false" });
  await Promise.all([fixture.pickup(), fixture.issueWake()]);
  const view = await fixture.s.store.read();
  assert.equal(view.state.activeTickets[fixture.lifecycleId]?.runId, "46");
  assert.equal(fixture.s.state.posts, 2);
  assert.equal(
    Object.keys((await fixture.s.store.load(fixture.lifecycleId)).lifecycle.runnerBudget.grants)
      .length,
    1
  );
});
