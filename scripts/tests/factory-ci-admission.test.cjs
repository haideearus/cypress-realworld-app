const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../factory/lifecycle-contract.cjs");
const policy = require("../factory/resource-policy.cjs");
const fixture = require("./helpers/lifecycle-fixture.cjs");
const { GitHub, ROOT } = require("../factory/github.cjs");
const workflowPath = ".github/workflows/factory-ci.yml";
const workflowSha = "b".repeat(40);
const head = "a".repeat(40);
const grantId = "pr-ci";
const runId = "50";
const jobNames = ["app", "discovery_image", "verify"];
const path = ROOT + "/actions/runs/50/attempts/2";
const allJobsPath = ROOT + "/actions/runs/50/jobs?filter=all&per_page=100";
const repository = { id: 100, full_name: "haideearus/cypress-realworld-app" };
const provenance = {
  workflowId: "42",
  workflowSha,
  runPath: workflowPath,
  repositoryId: "100",
  actorId: "900",
  triggeringActorId: "901",
  event: "pull_request",
  pullRequest: 18,
};
const nativeRun = {
  id: 50,
  run_attempt: 2,
  workflow_id: 42,
  event: "pull_request",
  head_sha: head,
  head_branch: "agent/ticket",
  path: workflowPath,
  repository,
  head_repository: repository,
  actor: { id: 900 },
  triggering_actor: { id: 901 },
  status: "completed",
  pull_requests: [
    {
      number: 18,
      head: { sha: head, repo: { id: 100 } },
      base: { ref: "main", repo: { id: 100 } },
    },
  ],
};

test("ticket order parks only a settled failed pull attempt with the same live identity", async () => {
  const { settledNegativePullCI } = require("../factory/ci-admission.cjs");
  const ix = require("../factory/native-ci-index.cjs");
  const branch = "agent/factory-10";
  const target = { event: "pull_request", head, headBranch: branch, pullRequest: null,
    repositoryId: "100", actorId: "900", workflowSha, workflowBlob: ix.PUBLICATION_CI_WORKFLOW_BLOB };
  const key = ix.routeKey(target);
  const binding = { runId, workflowId: "42", triggeringActorId: "901", pullRequest: 18 };
  const grant = { phase: "ci", status: "settled", terminalDigest: c.hash("terminal"),
    run: { runId, runAttempt: 2, workflowPath, workflowSha, head, requestKey: ix.runnerGrantId(key, 2) } };
  const lifecycle = { id: "fixture", issue: 10, head, phase: "ci", status: "waiting-ci",
    runnerBudget: { grants: { [ix.runnerGrantId(key, 2)]: grant } } };
  const route = { lifecycleId: lifecycle.id, target, attempts: { 1: binding, 2: binding } };
  const view = { state: { nativeCI: { [key]: route } } };
  const confirm = (changes = {}) => settledNegativePullCI({
    async request(method, url) {
      assert.equal(method, "GET");
      assert.equal(url, ROOT + "/actions/runs/50");
      return { ...nativeRun, head_branch: branch, conclusion: "failure", ...changes };
    },
  }, view, lifecycle);
  assert.equal(await confirm(), true);
  assert.equal(await confirm({ conclusion: "cancelled" }), true);
  for (const change of [{ run_attempt: 3 }, { status: "queued" }, { head_sha: "f".repeat(40) },
    { conclusion: "success" }, { conclusion: null }, { head_branch: "unrelated" }, { pull_requests: [] },
    { actor: { id: 8 } }, { path: "other.yml" }, { id: 99 }]) assert.equal(await confirm(change), false);
  lifecycle.runnerBudget.grants[ix.runnerGrantId(key, 3)] = { status: "reserved" };
  assert.equal(await confirm(), false);
  delete lifecycle.runnerBudget.grants[ix.runnerGrantId(key, 3)];
  grant.status = "reserved";
  assert.equal(await confirm(), false);
  grant.status = "settled";
  route.lifecycleId = "other";
  assert.equal(await confirm(), false);
});

function setup(run = nativeRun, jobsOverride = {}, { apiError, jobsError, fallback = {} } = {}) {
  const job = (key) => ({ key, timeoutMinutes: 1, cleanupMs: 1000, recordsTokens: false });
  const root = policy.initializeRunnerBudget(fixture.lifecycle("issue:10"), {
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs: 244000,
    reviewReserveMs: 61000,
    evidenceDigest: c.hash("fixture"),
    jobs: {
      code: [job("code")],
      review: [job("review")],
      merge: [job("merge")],
      ci: jobNames.map(job),
    },
  });
  const identity = { workflowPath, workflowSha, head, requestKey: grantId };
  const { lifecycle: reserved } = policy.reserveStage({
    lifecycle: root,
    phase: "ci",
    grantId,
    identity,
  });
  const lifecycle = policy.bindRunnerGrant(reserved, grantId, {
    ...identity,
    runId,
    runAttempt: 2,
  });
  const requests = [];
  const jobs = jobNames.map((name, index) => ({
    id: 500 + index,
    run_id: 50,
    run_attempt: 2,
    head_sha: head,
    name,
    status: "completed",
    conclusion: index === 1 ? "cancelled" : "success",
    started_at: "2026-11-29T21:00:00.000Z",
    completed_at: "2026-11-29T21:00:20.000Z",
  }));
  const api = {
    async request(method, url) {
      requests.push([method, url]);
      assert.equal(method, "GET");
      if (apiError)
        throw Object.assign(new Error("private transport diagnostic"), { status: apiError });
      if (url === path) return structuredClone(run);
      assert.equal(url, path + "/jobs?per_page=100");
      if (jobsError)
        throw Object.assign(new Error("private transport diagnostic"), { status: jobsError });
      return structuredClone({ total_count: jobs.length, jobs, ...jobsOverride });
    },
    async readPage(url) {
      requests.push(["GET", url]);
      assert.equal(url, allJobsPath);
      return structuredClone({
        link: null,
        value: { total_count: jobs.length, jobs: [...jobs].reverse() },
        ...fallback,
      });
    },
  };
  const read = (overrides = {}) =>
    require("../factory/ci-admission.cjs").readTerminalCI({
      api,
      lifecycle,
      grantId,
      provenance,
      ...overrides,
    });
  return { lifecycle, jobs, requests, read };
}

test("reads the exact native attempt and settles overlapping and cancelled CI jobs", async () => {
  const s = setup();
  const read = await s.read();
  assert.equal(read.ok, true);
  assert.deepEqual(s.requests, [
    ["GET", path],
    ["GET", path + "/jobs?per_page=100"],
  ]);
  const result = policy.settleGrant({
    lifecycle: s.lifecycle,
    grantId,
    terminalEvidence: read.evidence,
  });
  assert.equal(result.settled, true);
  assert.equal(result.lifecycle.consumed.runnerMs, 60000);
  assert.equal(result.lifecycle.reserved.runnerMs, 0);
});

test("first-main cancellation replays the original runner charges without proving a passing check", async () => {
  const ci = require("../factory/ci-admission.cjs");
  const ix = require("../factory/native-ci-index.cjs");
  const target = {
    event: "push", head, headBranch: "main", pullRequest: null, repositoryId: "100",
    actorId: "900", workflowSha: head, workflowBlob: ix.CI_WORKFLOW_BLOB,
  };
  const key = ix.routeKey(target);
  const grantId = ix.runnerGrantId(key, 1);
  const sourceKey = "release:" + head;
  const root = policy.initializeRunnerBudget({
    ...fixture.lifecycle(sourceKey), kind: "release", issue: null, head, phase: "ci",
  }, policy.selectProfile("release").profile);
  const binding = { runId, workflowId: "42", triggeringActorId: "900", pullRequest: null };
  const route = { lifecycleId: root.id, target, attempts: { 1: binding } };
  const identity = ci.runnerIdentity(target, grantId);
  const reserved = policy.reserveStage({ lifecycle: root, phase: "ci", grantId, identity });
  assert.equal(reserved.decision.ok, true);
  const lifecycle = policy.bindRunnerGrant(reserved.lifecycle, grantId, { ...identity, runId, runAttempt: 1 });
  const raw = {
    ...nativeRun, run_attempt: 1, triggering_actor: { id: 900 }, event: "push", head_branch: "main",
    pull_requests: [], conclusion: "cancelled", check_suite_id: 414,
  };
  const jobs = Object.keys(ix.CI_TIMEOUTS).map((name, i) => ({
    id: 500 + i, name, run_id: 50, run_attempt: 1, head_sha: head, status: "completed",
    runner_id: 1, conclusion: "success",
    started_at: "2026-11-29T21:00:00Z", completed_at: "2026-11-29T21:00:20Z",
  }));
  const verify = jobs.find(job => job.name === "verify");
  Object.assign(verify, {
    conclusion: "cancelled", runner_id: null, runner_group_id: null,
    runner_name: null, runner_group_name: null, steps: [],
    completed_at: "2026-11-30T08:00:00Z",
  });
  const attempt = ROOT + "/actions/runs/50/attempts/1";
  let latestAttempt = 1;
  let checkConclusion = "cancelled";
  const api = { async request(method, url) {
    assert.equal(method, "GET");
    if (url === attempt) return structuredClone(raw);
    if (url === ROOT + "/actions/runs/50") return { ...structuredClone(raw), run_attempt: latestAttempt };
    if (url === attempt + "/jobs?per_page=100") return { total_count: 4, jobs: structuredClone(jobs) };
    if (url === ROOT + "/check-runs/503") return { id: 503, name: "verify", head_sha: head,
      status: verify.status, conclusion: checkConclusion, completed_at: verify.completed_at,
      app: { id: 15368 }, check_suite: { id: raw.check_suite_id } };
    assert.equal(url, ROOT + "/contents/" + workflowPath + "?ref=" + head);
    return { type: "file", path: workflowPath, sha: ix.CI_WORKFLOW_BLOB };
  } };
  const terminal = await ci.readTerminalCI({
    api, lifecycle, grantId, provenance: {
      ...provenance, event: "push", triggeringActorId: "900", workflowSha: head, pullRequest: null,
    },
  });
  assert.equal(terminal.ok, true);
  const settled = policy.settleGrant({ lifecycle, grantId, terminalEvidence: terminal.evidence });
  assert.equal(settled.lifecycle.consumed.runnerMs, 62_997);
  const check = () => ci.readCancelledFirstMainCI({
    api, lifecycle: settled.lifecycle, route, key, runId, verifyJobId: "503",
  });
  assert.equal((await check()).runnerMs, 62_997);
  verify.status = "waiting";
  assert.equal((await check()).runnerMs, 62_997, "The exact canceled check charges no runner despite stale job status");
  checkConclusion = "failure";
  assert.equal((await check()).ok, false);
  checkConclusion = "cancelled";
  latestAttempt = 2;
  assert.equal((await check()).ok, false);
  latestAttempt = 1;
  verify.runner_id = 1;
  assert.equal((await check()).ok, false);
  verify.runner_id = null;
  verify.status = "completed";
  assert.equal((await ci.readHistoricalSettledCI({
    api, lifecycle: settled.lifecycle, route, key, runId, runAttempt: 1,
  })).ok, false);
  raw.conclusion = null;
  raw.status = "queued";
  assert.equal((await check()).ok, false);
  raw.conclusion = "cancelled";
  raw.status = "completed";
  verify.id = 504;
  assert.equal((await check()).reason, "HOLD_FIRST_MAIN_CANCELLATION");
  verify.id = 503;
  verify.runner_id = 1;
  assert.equal((await check()).reason, "HOLD_FIRST_MAIN_CANCELLATION");
  verify.runner_id = null;
  latestAttempt = 2;
  assert.equal((await check()).reason, "HOLD_FIRST_MAIN_CANCELLATION");
});

test("gateway errors on the attempt jobs read recover only the exact complete roster", async () => {
  const expected = await setup().read();
  for (const jobsError of [502, 503, 504]) {
    const s = setup(nativeRun, {}, { jobsError });
    assert.deepEqual(await s.read(), expected);
    assert.deepEqual(s.requests, [
      ["GET", path],
      ["GET", path + "/jobs?per_page=100"],
      ["GET", allJobsPath],
    ]);
  }
});

test("no fallback for non-gateway errors or a failed attempt identity read", async () => {
  for (const options of [
    { jobsError: 403 },
    { jobsError: 404 },
    { jobsError: 500 },
    { apiError: 502 },
  ]) {
    const s = setup(nativeRun, {}, options);
    assert.deepEqual(await s.read(), { ok: false, reason: "HOLD_CI_EVIDENCE_UNAVAILABLE" });
    assert.equal(
      s.requests.some(([, url]) => url === allJobsPath),
      false
    );
  }
  const malformed = setup(nativeRun, { total_count: 7 });
  assert.deepEqual(await malformed.read(), { ok: false, reason: "HOLD_CI_JOB_ROSTER" });
  assert.equal(
    malformed.requests.some(([, url]) => url === allJobsPath),
    false
  );
});

test("gateway fallback rejects pagination and every incomplete or changed exact job census", async () => {
  const { jobs } = setup();
  const page = (rows, totalCount = rows.length) => ({
    value: { total_count: totalCount, jobs: rows },
  });
  for (const fallback of [
    { ...page(jobs), link: '<https://api.github.com/next>; rel="next"' },
    { ...page(jobs), link: undefined },
    page(jobs, 4),
    page(jobs.slice(1)),
    page([...jobs.slice(0, 2), { ...jobs[2], id: jobs[1].id }]),
    page([...jobs.slice(0, 2), { ...jobs[2], run_id: 51 }]),
    page([...jobs.slice(0, 2), { ...jobs[2], run_attempt: 1 }]),
    page([...jobs.slice(0, 2), { ...jobs[2], head_sha: "f".repeat(40) }]),
    page([...jobs.slice(0, 2), { ...jobs[2], status: "in_progress" }]),
    page([...jobs.slice(0, 2), { ...jobs[2], name: "unfunded" }]),
  ]) {
    const s = setup(nativeRun, {}, { jobsError: 502, fallback });
    assert.equal((await s.read()).ok, false);
    assert.equal(s.requests.filter(([, url]) => url === allJobsPath).length, 1);
    assert.equal(s.lifecycle.reserved.runnerMs, 183000);
  }
});

test("the authenticated GitHub client supplies the fallback pagination proof", async () => {
  const s = setup();
  for (const link of [null, '<https://api.github.com/next>; rel="next"']) {
    const calls = [];
    const api = new GitHub({
      token: "offline-github-fixture-token",
      async fetch(url, options) {
        assert.equal(url.origin, "https://api.github.com");
        assert.equal(options.method, "GET");
        assert.equal(options.headers.Authorization, "Bearer offline-github-fixture-token");
        const key = url.pathname + url.search;
        calls.push(key);
        if (key === path) return Response.json(nativeRun);
        if (key === path + "/jobs?per_page=100") return Response.json({}, { status: 502 });
        assert.equal(key, allJobsPath);
        return Response.json(
          { total_count: s.jobs.length, jobs: s.jobs },
          link ? { headers: { Link: link } } : undefined
        );
      },
    });
    const result = await s.read({ api });
    assert.equal(result.ok, link === null);
    assert.deepEqual(calls, [path, path + "/jobs?per_page=100", allJobsPath]);
  }
});

test("dispatch, foreign runs, wrong actors and wrong PR or attempt cannot supply native proof", async () => {
  for (const change of [
    { event: "workflow_dispatch" },
    { id: 51 },
    { run_attempt: 1 },
    { workflow_id: 43 },
    { path: ".github/workflows/other.yml" },
    { head_sha: "d".repeat(40) },
    { repository: { ...repository, id: 101 } },
    { head_repository: { ...repository, id: 101 } },
    { actor: { id: 999 } },
    { triggering_actor: { id: 999 } },
    { pull_requests: [] },
    { pull_requests: [{ ...nativeRun.pull_requests[0], number: 19 }] },
    { status: "in_progress" },
  ]) {
    const s = setup({ ...nativeRun, ...change });
    assert.equal((await s.read()).ok, false);
    assert.equal(s.requests.length, 1);
  }
});

test("an incomplete or changed roster cannot refund its reservation", async () => {
  const { jobs } = setup();
  for (const override of [
    { total_count: 4 },
    { jobs: jobs.slice(0, 2) },
    { jobs: [...jobs.slice(0, 2), jobs[0]] },
    { jobs: [...jobs.slice(0, 2), { ...jobs[2], run_attempt: 1 }] },
    { jobs: [...jobs.slice(0, 2), { ...jobs[2], completed_at: null }] },
    {
      jobs: [...jobs.slice(0, 2), { ...jobs[2], conclusion: "skipped", runner_id: 12, steps: [] }],
    },
  ]) {
    const s = setup(nativeRun, override);
    assert.equal((await s.read()).ok, false);
    assert.equal(s.lifecycle.reserved.runnerMs, 183000);
  }
});

test("runner-free skipped evidence is explicit and a reordered roster keeps the same digest", async () => {
  const { jobs } = setup();
  const skipped = {
    ...jobs[2],
    conclusion: "skipped",
    started_at: null,
    completed_at: null,
    runner_id: null,
    steps: [],
  };
  const first = setup(nativeRun, { jobs: [jobs[0], jobs[1], skipped] });
  const other = setup(nativeRun, { jobs: [skipped, jobs[1], jobs[0]] });
  const read = await first.read();
  assert.equal(read.ok, true);
  assert.deepEqual(read, await other.read());
  assert.equal(
    policy.settleGrant({ lifecycle: first.lifecycle, grantId, terminalEvidence: read.evidence })
      .lifecycle.consumed.runnerMs,
    40000
  );
});

test("the read fails closed on absent protected provenance and transport errors", async () => {
  const s = setup();
  assert.equal((await s.read({ provenance: { ...provenance, workflowSha: head } })).ok, false);
  assert.equal(s.requests.length, 0);
  const unavailable = setup(nativeRun, {}, { apiError: true });
  const failed = await unavailable.read();
  assert.deepEqual(failed, { ok: false, reason: "HOLD_CI_EVIDENCE_UNAVAILABLE" });
});

test("a later PR head cannot invalidate or substitute for an attempt's immutable execution SHA", async () => {
  const moved = {
    ...nativeRun,
    pull_requests: [
      {
        ...nativeRun.pull_requests[0],
        head: { ...nativeRun.pull_requests[0].head, sha: "f".repeat(40) },
      },
    ],
  };
  const original = await setup(nativeRun).read();
  assert.equal(original.ok, true);
  assert.deepEqual(await setup(moved).read(), original);
  assert.equal((await setup({ ...moved, head_sha: "f".repeat(40) }).read()).ok, false);
});

test("observed GitHub skipped receipts may carry the same timestamp without a runner", async () => {
  const { jobs } = setup();
  const skipped = {
    ...jobs[2],
    conclusion: "skipped",
    completed_at: jobs[2].started_at,
    runner_id: null,
    steps: [],
  };
  const safe = await setup(nativeRun, { jobs: [...jobs.slice(0, 2), skipped] }).read();
  assert.equal(safe.ok, true);
  assert.equal(safe.evidence.jobs.find(({ key }) => key === "verify").startedAt, null);
  for (const bad of [
    { ...skipped, completed_at: "2026-11-29T20:00:00.000Z" },
    { ...skipped, started_at: "bad", completed_at: "bad" },
    { ...skipped, runner_id: 123 },
    { ...skipped, steps: [{ started_at: jobs[2].started_at }] },
  ])
    assert.equal((await setup(nativeRun, { jobs: [...jobs.slice(0, 2), bad] }).read()).ok, false);
});
