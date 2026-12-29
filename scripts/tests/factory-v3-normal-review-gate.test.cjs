const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const { REPOSITORY } = require("../factory/policy.cjs");
const { ROOT } = require("../factory/github.cjs");
const { routeKey, CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const { lifecycle: seed } = require("./helpers/lifecycle-fixture.cjs");
const { initializeRunnerBudget, reserveStage } = require("../factory/resource-policy.cjs");

const head = "a".repeat(40);
const base = "b".repeat(40);
const ref = "c".repeat(40);
const grantId = "review-normal-1";
const publishedBranch = "agent/factory-10";
const repo = { full_name: REPOSITORY, id: 501, private: false };
const factoryAuthor = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: base, head, requestKey: grantId };
const context = { number: 73, head, base };
const digest = c.hash("review evidence");
const ci = { ok: true, runId: "110", runAttempt: 1, head, terminalDigest: digest };

function fixture({ helperComplete = true, finalPresent = true } = {}) {
  const values = { inputTokens: 19, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const run = { ...identity, runId: "208", runAttempt: 1 };
  const { requestKey, ...workflow } = run;
  const receiptEvent = {
    eventId: c.hash("fixture final"),
    lifecycleId: seed().id,
    grantId: requestKey,
    identity: { ...workflow, jobId: "101" },
    sessionId: c.hash("fixture session"),
    model: "all",
    sourceDigest: c.hash("fixture SDK result"),
    kind: "final",
    delta: values,
    values,
    accounting: "delta",
    duplicate: false,
    reportedComplete: true,
    complete: helperComplete,
    observedAt: "2026-11-29T08:01:00.000Z",
    policyDigest: c.hash("fixture cost policy"),
  };
  require("../factory/resource-policy.cjs").assertTokenReceipt(receiptEvent, {
    lifecycleId: receiptEvent.lifecycleId,
    grantId,
    run,
    modelJobIds: ["101"],
  });
  const lifecycle = {
    ...seed(),
    phase: "merge",
    normalReviewGrantId: grantId,
    runnerBudget: {
      grants: {
        published: { phase: "code", status: "settled", identity: { head: base } },
        [grantId]: {
          phase: "review",
          identity,
          status: "settled",
          run,
          tokenCoverage: helperComplete ? "reported" : "incomplete",
          terminalModelJobIds: ["101"],
          tokenEvents: {
            [receiptEvent.eventId]: {
              digest: c.hash(receiptEvent),
              jobId: "101",
              sessionId: receiptEvent.sessionId,
              kind: "final",
              complete: helperComplete,
              ...(helperComplete ? {} : { reportedComplete: true }),
              values,
            },
          },
          terminalDigest: digest,
        },
      },
    },
  };
  if (!finalPresent) {
    const grant = lifecycle.runnerBudget.grants[grantId];
    grant.tokenEvents = {};
    grant.tokenCoverage = "none";
  }
  const normalReview = {
    version: 1,
    lifecycleId: lifecycle.id,
    grantId,
    pullRequest: context.number,
    head,
    base,
    criteriaHash: lifecycle.criteriaHash,
    ciRunId: ci.runId,
    ciRunAttempt: ci.runAttempt,
    ciTerminalDigest: ci.terminalDigest,
    runId: "208",
    runAttempt: 1,
    jobId: "101",
    observerJobId: "102",
    outcome: "passed",
    reviewDigest: digest,
    resultDigest: c.hash("observer"),
  };
  const mutationId = "stage-release:" + c.hash(grantId);
  const receipt = {
    mutationId,
    operation: "update",
    lifecycle: structuredClone(lifecycle),
    normalReview,
    completion: {
      outcome: "passed",
      runId: "208",
      runAttempt: 1,
      grantId,
      outcomeDigest: digest,
      effectDigest: c.hash(normalReview),
    },
  };
  const target = {
    event: "pull_request",
    head,
    headBranch: publishedBranch,
    workflowBlob: CI_WORKFLOW_BLOB,
    pullRequest: null,
    repositoryId: String(repo.id),
    actorId: "502",
  };
  const key = routeKey(target);
  const trace = {
    ref,
    state: {
      stopped: false,
      nativeCI: {
        [key]: {
          target,
          lifecycleId: lifecycle.id,
          publication: { grantId: "published", base },
          attempts: { 1: { pullRequest: context.number } },
        },
      },
      mutations: {
        [mutationId]: {
          lifecycleId: lifecycle.id,
          operation: "update",
          path: "mutations/" + c.hash(mutationId) + ".json",
          digest: c.hash(receipt),
        },
      },
    },
    lifecycle,
    receipt,
    ci: { ...ci },
    pr: {
      ...context,
      state: "open",
      draft: false,
      user: { id: 502 },
      head: { sha: head, ref: publishedBranch, repo },
      base: { sha: base, ref: "main", repo },
    },
    main: { name: "main", protected: true, commit: { sha: base } },
    issueCurrent: true,
    afterCheck() {},
    afterMainRead() {},
    duringFinalCI() {},
    ciIsCurrent: true,
    reads: [],
  };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      if (trace.readCommit && path.startsWith(`${ROOT}/commits/`))
        return trace.readCommit(path.slice(`${ROOT}/commits/`.length));
      if (path === `${ROOT}/pulls/${context.number}`) return structuredClone(trace.pr);
      if (path === `${ROOT}/branches/main`) {
        trace.afterMainRead();
        return structuredClone(trace.main);
      }
      if (path === `${ROOT}/issues/10`) return { number: 10, state: "open" };
      assert.fail(`Unexpected API request ${path}`);
    },
  };
  const store = {
    async read() {
      return { ref: trace.ref, state: structuredClone(trace.state), legacy: false };
    },
    async load(id) {
      assert.equal(id, lifecycle.id);
      return { lifecycle: structuredClone(trace.lifecycle) };
    },
    async readJson(path, sha, hash) {
      trace.reads.push({ path, sha, hash });
      return c.hash(trace.receipt) === hash ? structuredClone(trace.receipt) : null;
    },
  };
  const check = () =>
    require("../factory/normal-review-gate.cjs").verifyNormalPRReview({
      api,
      store,
      context,
      async acceptedIssue() {
        return trace.issueCurrent;
      },
      async readCI(input) {
        assert.deepEqual(
          {
            lifecycleId: input.lifecycleId,
            head: input.head,
            branch: input.branch,
            pullRequest: input.pullRequest,
          },
          { lifecycleId: lifecycle.id, head, branch: publishedBranch, pullRequest: context.number }
        );
        trace.afterCheck();
        return trace.ci;
      },
      currentCICheck() {
        return async () => {
          trace.duringFinalCI();
          if (!trace.ciIsCurrent) throw Error("CI reran");
        };
      },
    });
  return {
    trace,
    check,
    resign() {
      trace.receipt.completion.effectDigest = c.hash(trace.receipt.normalReview);
      trace.state.mutations[mutationId].digest = c.hash(trace.receipt);
    },
  };
}

test("v3 normal review gate requires an exact protected, metered review and current native CI", async () => {
  const { trace, check } = fixture();
  assert.equal((await check()).ok, true);
  assert.deepEqual(trace.reads, [
    {
      path: "mutations/" + c.hash("stage-release:" + c.hash(grantId)) + ".json",
      sha: ref,
      hash: c.hash(trace.receipt),
    },
  ]);
});

test("the gate accepts a settled final provider report while helper coverage remains unknown", async () => {
  const { check, trace } = fixture({ helperComplete: false });
  assert.equal((await check()).ok, true);
  assert.equal(trace.lifecycle.runnerBudget.grants[grantId].tokenCoverage, "incomplete");
});

test("the gate holds if the exact terminal model job has no final provider report", async () => {
  const { check } = fixture({ finalPresent: false });
  assert.equal((await check()).ok, false);
});

test("the required review accepts the existing factory author without changing the owner run evidence", async () => {
  const setup = () => {
    const sample = fixture();
    const route = Object.values(sample.trace.state.nativeCI)[0];
    Object.assign(route.target, { actorId: "101267861", pullRequest: context.number, workflowSha: base });
    sample.trace.pr.user = { ...factoryAuthor };
    return { ...sample, route };
  };
  assert.equal((await setup().check()).ok, true);
  for (const change of [
    ({ trace }) => { trace.pr.user.login = "unknown-factory[bot]"; },
    ({ trace }) => { trace.pr.head.repo = { ...repo, private: true }; },
    ({ trace }) => { trace.pr.head.ref = "agent/factory-11"; },
    ({ route }) => { route.target.pullRequest = null; },
    ({ route }) => { route.target.workflowSha = ref; },
    ({ route }) => { delete route.publication; },
    ({ trace }) => { trace.lifecycle.runnerBudget.grants.published.status = "reserved"; },
    ({ trace }) => { trace.afterMainRead = () => { trace.pr.user = { id: 111 }; }; },
    ({ trace }) => { trace.afterMainRead = () => { trace.pr.user = { id: 101267861 }; }; },
  ]) {
    const sample = setup();
    change(sample);
    assert.equal((await sample.check()).ok, false);
  }
});

test("a generic passed completion or earlier review attempt provides no v3 approval", async () => {
  for (const change of [
    ({ trace }) => {
      delete trace.receipt.normalReview;
    },
    ({ trace }) => {
      trace.lifecycle.normalReviewGrantId = "review-normal-2";
    },
    ({ trace, resign }) => {
      trace.receipt.normalReview.outcome = "rework";
      resign();
    },
    ({ trace, resign }) => {
      trace.receipt.normalReview.observerJobId = "101";
      resign();
    },
    ({ trace }) => {
      trace.lifecycle.runnerBudget.grants[grantId].status = "overrun";
    },
    ({ trace }) => {
      const grant = trace.lifecycle.runnerBudget.grants[grantId];
      const event = Object.values(grant.tokenEvents)[0];
      event.kind = "snapshot";
      event.complete = false;
      grant.tokenCoverage = "incomplete";
    },
  ]) {
    const sample = fixture();
    change(sample);
    assert.equal((await sample.check()).ok, false);
  }
});

test("a moved protected base, case of altered criteria, CI rerun, or concurrent ledger update holds the check", async () => {
  for (const change of [
    ({ trace }) => {
      trace.ci.runAttempt = 2;
    },
    ({ trace }) => {
      trace.ci.terminalDigest = c.hash("other CI jobs");
    },
    ({ trace }) => {
      trace.issueCurrent = false;
    },
    ({ trace }) => {
      trace.afterCheck = () => {
        trace.main.commit.sha = "e".repeat(40);
      };
    },
    ({ trace }) => {
      trace.afterCheck = () => {
        trace.ref = "d".repeat(40);
      };
    },
    ({ trace }) => {
      trace.afterCheck = () => {
        trace.pr.head.sha = "d".repeat(40);
      };
    },
  ]) {
    const sample = fixture();
    change(sample);
    assert.equal((await sample.check()).ok, false);
  }
});

test("the original publisher and exact CI proof must still match after the final reads", async () => {
  for (const change of [
    ({ trace }) => {
      trace.pr.user.id = 503;
    },
    ({ trace }) => {
      delete Object.values(trace.state.nativeCI)[0].publication;
    },
    ({ trace }) => {
      trace.lifecycle.runnerBudget.grants.published.status = "reserved";
    },
    ({ trace }) => {
      trace.afterMainRead = () => {
        trace.ciIsCurrent = false;
      };
    },
    ({ trace }) => {
      trace.duringFinalCI = () => {
        trace.ref = "d".repeat(40);
        trace.state.stopped = true;
      };
    },
    ({ trace }) => {
      trace.duringFinalCI = () => {
        trace.main.commit.sha = trace.pr.base.sha = "e".repeat(40);
      };
    },
    ({ trace }) => {
      trace.duringFinalCI = () => {
        trace.issueCurrent = false;
      };
    },
  ]) {
    const sample = fixture();
    change(sample);
    assert.equal((await sample.check()).ok, false);
  }
});

// PR #453 had passing model evidence. The funding bot advanced factory/state
// during the gate's final reads without changing the state.json blob.
function accountingFixture() {
  const x = fixture({ helperComplete: false });
  const { trace } = x;
  const row = Object.values(trace.state.nativeCI)[0];
  row.target.actorId = String(factoryAuthor.id);
  trace.pr.user = { ...factoryAuthor };
  const id = trace.lifecycle.id, source = trace.lifecycle.sourceKey;
  trace.state.sources = { [source]: id };
  trace.state.mutations["ordinary-admit:" + c.hash(source)] = { lifecycleId: id };
  const to = "f".repeat(40);
  const commit = {
    sha: to,
    parents: [{ sha: ref }],
    author: { ...factoryAuthor },
    commit: { verification: { verified: true, reason: "valid" } },
    files: [
      { status: "added", filename: "supervision-funding/2026-12-28/1798492380000.json" },
      { status: "modified", filename: "supervision-funding/2026-12-28/meter.json" },
      { status: "modified", filename: "supervision-funding/2026-12-28/pending.json" },
      { status: "modified", filename: "supervision-funding/pending-weeks.json" },
    ],
  };
  trace.readCommit = (sha) => {
    assert.equal(sha, to);
    return structuredClone(commit);
  };
  trace.duringFinalCI = () => { trace.ref = to; };
  return { ...x, to, commit };
}

test("#453 repeats the entire gate once after the verified funding-only commit", async () => {
  for (const shift of ["duringFinalCI", "afterCheck", "afterMainRead", "duringCIRead"]) {
    const { trace, check, to } = accountingFixture();
    trace.duringFinalCI = () => {};
    if (shift === "duringCIRead") {
      trace.afterCheck = () => {
        if (trace.ref === ref) {
          trace.ref = to;
          trace.ci = { ok: false, reason: "HOLD_CI_LEDGER_CHANGED" };
        } else trace.ci = ci;
      };
    } else trace[shift] = () => { trace.ref = to; };
    assert.equal((await check()).ok, true, shift);
    assert.deepEqual(trace.reads.map(r => r.sha), [ref, to]);
  }
});

test("#453 never treats a changed state, unverifiable sponsor or different files as accounting", async () => {
  for (const tamper of [
    ({ trace }) => { trace.readCommit = () => { throw Error("offline"); }; },
    ({ commit }) => { commit.sha = base; },
    ({ commit }) => { commit.parents = [{ sha: head }]; },
    ({ commit }) => { commit.parents.push({ sha: ref }); },
    ({ commit }) => { commit.author.id++; },
    ({ commit }) => { commit.author.login = "other[bot]"; },
    ({ commit }) => { commit.author.type = "User"; },
    ({ commit }) => { commit.commit.verification.verified = false; },
    ({ commit }) => { commit.files = []; },
    ({ commit }) => { commit.files[0].status = "removed"; },
    ({ commit }) => { commit.files[0].filename = "state.json"; },
    ({ commit }) => { commit.files.push({ status: "modified", filename: "metadata.json" }); },
    ({ commit }) => { commit.files[1].previous_filename = "state.json"; },
    ({ trace }) => { trace.state.sources = {}; },
    ({ trace, to }) => { trace.duringFinalCI = () => { trace.ref = to; trace.state.stopped = true; }; },
    ({ trace, to }) => { trace.duringFinalCI = () => { trace.ref = to; trace.state.extra = 1; }; },
  ]) {
    const x = accountingFixture();
    tamper(x);
    assert.equal((await x.check()).ok, false);
    assert.equal(x.trace.reads.length, 1);
  }
});

test("#453 rejects a second change, a rerun or stale issue, release, receipt or PR on replay", async () => {
  for (const change of [
    trace => { trace.afterMainRead = () => { trace.ref = "e".repeat(40); }; },
    trace => { trace.ci.runAttempt++; },
    trace => { trace.ciIsCurrent = false; },
    trace => { trace.issueCurrent = false; },
    trace => { trace.main.commit.sha = head; },
    trace => { trace.pr.head.sha = base; },
    trace => { trace.receipt.normalReview.reviewDigest = c.hash("changed"); },
    trace => { trace.pr.user.id++; },
  ]) {
    const { trace, check, to } = accountingFixture();
    const read = trace.readCommit;
    trace.readCommit = (sha) => {
      const result = read(sha);
      change(trace);
      return result;
    };
    assert.equal((await check()).ok, false);
    assert.ok(trace.reads.length <= 2 && trace.reads.every(x => [ref, to].includes(x.sha)));
  }
});

test("the newest normal review reservation becomes the only grant eligible for the gate", () => {
  const job = { key: "model", timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false };
  const root = initializeRunnerBudget(seed(), {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 400000,
    reviewReserveMs: 61000,
    evidenceDigest: digest,
    jobs: { code: [job], ci: [job], review: [job], merge: [job] },
  });
  const first = reserveStage({ lifecycle: root, phase: "review", grantId, identity });
  assert.equal(first.lifecycle.normalReviewGrantId, grantId);
  const retryId = "review-normal-2";
  const retry = reserveStage({
    lifecycle: first.lifecycle,
    phase: "review",
    grantId: retryId,
    identity: { ...identity, requestKey: retryId },
  });
  assert.equal(retry.lifecycle.normalReviewGrantId, retryId);
});
