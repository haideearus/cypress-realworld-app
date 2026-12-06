const assert = require("node:assert/strict");
const { createHash, createHmac } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const {
  clockWorkflowBlob,
  clockWorkflowPath,
  createGitHubClockReceiver,
  maxClockWebhookBytes,
} = require("../factory/hosted-github-clock.cjs");

const secret = "fixture-github-app-clock-secret-2026";
const installationId = 1101;
const workflowId = 2202;
const runId = 3303;
const head = "d".repeat(40);
const now = Date.parse("2026-12-06T09:08:00Z");
const tick = Date.parse("2026-12-06T09:03:00Z");
const delayNextWindow = Date.parse("2026-12-06T09:13:00Z");
const repository = Object.freeze({ id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false });
const actor = Object.freeze({ id: 101267861, login: "haideearus" });
const run = Object.freeze({
  id: runId,
  workflow_id: workflowId,
  run_attempt: 1,
  event: "schedule",
  status: "completed",
  conclusion: "skipped",
  path: clockWorkflowPath,
  head_branch: "main",
  head_sha: head,
  head_repository: repository,
  repository,
  actor,
  triggering_actor: actor,
  created_at: "2026-12-06T09:03:06Z",
  updated_at: "2026-12-06T09:03:09Z",
});

function payload(changes = {}, runChanges = {}) {
  return {
    action: "completed",
    installation: { id: installationId },
    repository,
    workflow: { id: workflowId, path: clockWorkflowPath },
    workflow_run: { ...run, ...runChanges },
    ...changes,
  };
}

function signed(envelope, headerChanges = {}) {
  const rawBody = Buffer.isBuffer(envelope) ? envelope : Buffer.from(JSON.stringify(envelope));
  return {
    rawBody,
    headers: {
      "content-type": "application/json",
      "x-github-delivery": "223c611c-c902-489a-9c27-cefa1bba2111",
      "x-github-event": "workflow_run",
      "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"),
      ...headerChanges,
    },
  };
}

const runPath = `/actions/runs/${runId}`;
const attemptPath = `${runPath}/attempts/1`;
const jobPath = `${attemptPath}/jobs?per_page=100`;
const artifactsPath = `${runPath}/artifacts?per_page=100`;
const filePath = `/contents/${clockWorkflowPath}?ref=${head}`;
const skipped = Object.freeze({
  id: 4404,
  name: "tick",
  run_id: runId,
  run_attempt: 1,
  head_sha: head,
  status: "completed",
  conclusion: "skipped",
  runner_id: null,
  runner_name: null,
  runner_group_id: null,
  runner_group_name: null,
  steps: [],
});

function fixture(changes = {}, tools = {}) {
  const values = {
    "": { ...repository, default_branch: "main" },
    "/branches/main": { name: "main", protected: true, commit: { sha: head } },
    [runPath]: run,
    [attemptPath]: { ...run, created_at: "2026-12-06T09:03:07Z" },
    [filePath]: { type: "file", path: clockWorkflowPath, sha: clockWorkflowBlob },
    [jobPath]: { value: { total_count: 1, jobs: [skipped] }, link: null },
    [artifactsPath]: { value: { total_count: 0, artifacts: [] }, link: null },
    ...changes,
  };
  const reads = [];
  const ticks = [];
  function read(path) {
    assert.ok(path.startsWith(ROOT));
    reads.push(path);
    const key = path.slice(ROOT.length);
    assert.ok(Object.hasOwn(values, key), "unexpected provider path " + key);
    return values[key];
  }
  const receive = createGitHubClockReceiver({
    secret,
    installationId,
    workflowId,
    now: () => now,
    makeReader: async ({ signal }) => {
      assert.ok(signal instanceof AbortSignal);
      return {
        async request(method, path) {
          assert.equal(method, "GET");
          return read(path);
        },
        async readPage(path) {
          return read(path);
        },
      };
    },
    runTick: async ({ tick: received, signal }) => {
      assert.ok(signal instanceof AbortSignal);
      ticks.push(received);
      return { code: "TICK_HANDLED" };
    },
    ...tools,
  });
  return { receive, reads, ticks };
}

test("the pinned clock defines only the expected runnerless schedule", () => {
  const bytes = Buffer.from(readFileSync(clockWorkflowPath, "utf8").replace(/\r\n/g, "\n"));
  assert.equal(createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"), clockWorkflowBlob);
  assert.match(bytes.toString(), /^on:\n  schedule:\n    - cron: "3,13,23,33,43,53 \* \* \* \*"$/m);
  assert.match(bytes.toString(), /^permissions: \{\}$/m);
  assert.match(bytes.toString(), /^jobs:\n  tick:\n    if: \$\{\{ false \}\}/m);
  assert.doesNotMatch(bytes.toString(), /uses:|workflow_dispatch:|pull_request:|push:/);
});

test("authenticates synchronously, verifies the live protected clock, and supplies only its signed window", async () => {
  const { receive, reads, ticks } = fixture();
  const request = signed(payload(), { "content-type": "application/json; charset=utf-8" });
  assert.equal(receive.authenticate(request).status, 202);
  assert.deepEqual(reads, []);
  assert.deepEqual(await receive(request), { status: 200, code: "TICK_HANDLED" });
  assert.deepEqual(new Set(reads), new Set(["", "/branches/main", runPath, attemptPath, filePath, jobPath, artifactsPath].map(path => ROOT + path)));
  assert.deepEqual(ticks, [tick]);
  assert.deepEqual(await receive(request), { status: 200, code: "DUPLICATE_TICK" });
  assert.equal(reads.length, 7);
});

test("does no provider I/O for wrong authorization, scope or a stale attempt", async () => {
  const { receive, reads, ticks } = fixture();
  const legitimate = signed(payload());
  const invalid = [
    [{ ...legitimate, rawBody: Buffer.concat([legitimate.rawBody, Buffer.from(" ")]) }, 403],
    [signed(payload(), { "x-hub-signature-256": [legitimate.headers["x-hub-signature-256"]] }), 403],
    [signed(payload(), { "x-github-delivery": "not-a-uuid" }), 400],
    [signed(payload(), { "content-type": "text/plain" }), 415],
    [signed(Buffer.alloc(maxClockWebhookBytes + 1)), 413],
    [signed(Buffer.from("{")), 400],
    [signed(payload({ installation: { id: 1555 } })), 403],
    [signed(payload({ repository: { ...repository, id: 1555 } })), 403],
    [signed(payload(), { "x-github-event": "pull_request" }), 204],
    [signed(payload(), { "x-github-event": ["workflow_run"] }), 204],
    [signed(payload({ action: "in_progress" })), 204],
    [signed(payload({ workflow: { id: 1, path: ".github/workflows/other.yml" } }, { workflow_id: 1, path: ".github/workflows/other.yml" })), 204],
    [signed(payload({ workflow: { id: workflowId, path: ".github/workflows/other.yml" } })), 400],
    [signed(payload({}, { event: "workflow_dispatch" })), 400],
    [signed(payload({}, { run_attempt: 2 })), 400],
    [signed(payload({}, { head_branch: "fork" })), 400],
    [signed(payload({}, { head_repository: { ...repository, private: true } })), 400],
    [signed(payload({}, { created_at: "2026-12-06T08:53:06Z", updated_at: "2026-12-06T09:03:09Z" })), 409],
    [signed(payload({}, { updated_at: "2026-12-06T09:09:00Z" })), 409],
  ];
  for (const [request, status] of invalid) {
    assert.equal(receive.authenticate(request).status, status, request.rawBody.toString().slice(0, 100));
    assert.equal((await receive(request)).status, status);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(ticks, []);
});

test("acknowledges an authenticated setup ping without treating spoofed event headers as clock signals", async () => {
  const { receive, reads, ticks } = fixture();
  const setup = { hook_id: 5151, zen: "Keep it logically awesome." };
  const ping = signed(setup, { "x-github-event": "ping" });
  assert.deepEqual(receive.authenticate(ping), { status: 200, code: "CLOCK_WEBHOOK_READY" });
  assert.deepEqual(await receive(ping), { status: 200, code: "CLOCK_WEBHOOK_READY" });
  assert.equal((await receive({ ...ping, headers: { ...ping.headers, "x-hub-signature-256": "sha256=" + "d".repeat(64) } })).status, 403);
  assert.equal((await receive({ ...ping, headers: { ...ping.headers, "x-github-event": "workflow_run" } })).status, 204);
  assert.equal((await receive(signed(payload(), { "x-github-event": "ping" }))).status, 400);
  assert.equal((await receive(signed(Buffer.from("{"), { "x-github-event": "ping" }))).status, 400);
  assert.deepEqual(reads, []);
  assert.deepEqual(ticks, []);
});

test("holds for drift, unapproved source, or any result that could have executed on a runner", async () => {
  const changes = [
    { "": { ...repository, default_branch: "other" } },
    { "/branches/main": { name: "main", protected: false, commit: { sha: head } } },
    { "/branches/main": { name: "main", protected: true, commit: { sha: "e".repeat(40) } } },
    { [filePath]: { type: "file", path: clockWorkflowPath, sha: "0".repeat(40) } },
    { [runPath]: { ...run, run_attempt: 2 } },
    { [runPath]: { ...run, created_at: "2026-12-06T08:53:06Z" } },
    { [runPath]: { ...run, updated_at: "2026-12-06T09:09:00Z" } },
    { [attemptPath]: { ...run, id: 1 } },
    { [attemptPath]: { ...run, event: "workflow_dispatch" } },
    { [attemptPath]: { ...run, conclusion: "failure" } },
    { [attemptPath]: { ...run, actor: { ...actor, id: 1 } } },
    { [jobPath]: { value: { total_count: 1, jobs: [skipped] }, link: "more" } },
    { [jobPath]: { value: { total_count: 2, jobs: [skipped] }, link: null } },
    { [jobPath]: { value: { total_count: 1, jobs: [{ ...skipped, conclusion: "success" }] }, link: null } },
    { [jobPath]: { value: { total_count: 1, jobs: [{ ...skipped, runner_id: 1 }] }, link: null } },
    { [jobPath]: { value: { total_count: 1, jobs: [{ ...skipped, steps: [{}] }] }, link: null } },
    { [artifactsPath]: { value: { total_count: 1, artifacts: [{}] }, link: null } },
    { [artifactsPath]: { value: { total_count: 0, artifacts: [] }, link: "more" } },
  ];
  for (const state of changes) {
    const { receive, ticks } = fixture(state);
    assert.deepEqual(await receive(signed(payload())), { status: 503, code: "HOLD_CLOCK_EVIDENCE" });
    assert.deepEqual(ticks, []);
  }
});

test("coalesces concurrent delivery while checked and never remaps a delayed signal to a later window", async () => {
  let releaseReader;
  const pendingReader = new Promise(resolve => { releaseReader = resolve; });
  let stamp = now;
  const { receive, ticks } = fixture({}, { now: () => stamp, makeReader: () => pendingReader });
  const request = signed(payload());
  const result = receive(request);
  assert.deepEqual(await receive(request), { status: 200, code: "DUPLICATE_TICK" });
  stamp = delayNextWindow;
  releaseReader({ request() { throw Error("late provider response"); } });
  assert.deepEqual(await result, { status: 409, code: "STALE_TICK" });
  assert.deepEqual(ticks, []);
});
