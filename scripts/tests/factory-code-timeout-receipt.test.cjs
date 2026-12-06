const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const { boundStageFingerprint } = require("../factory/stage-dispatch-contract.cjs");
const {
  encodeCodeReceipt,
  readCodeReceipt,
  runTicketCode,
} = require("../factory/stage-ticket-code.cjs");
const runtime = require("./helpers/runtime-fixture.cjs");

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "factory-code-timeout-fixture-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "base"
  );
  const head = git("rev-parse", "HEAD");
  const at = Date.parse("2026-11-29T04:00:00Z");
  const iso = (offset) => new Date(at + offset).toISOString();
  const workCutoffMs = 15 * 60_000 - 300999;
  const issue = {
    number: 44,
    state: "open",
    created_at: iso(0),
    user: { login: "haideearus", type: "User" },
    title: "Synthetic arithmetic contract",
    body: "The result must be one.",
    labels: [{ name: "factory-ready" }],
  };
  const run = {
    workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
    workflowSha: head,
    head,
    runId: "50",
    runAttempt: 1,
    requestKey: "code-f44",
  };
  const grant = { phase: "code", status: "reserved", run, identity: { head } };
  const lifecycle = {
    id: "lc-" + "c".repeat(64),
    kind: "ticket",
    phase: "code",
    status: "running",
    sourceKey: "issue:44",
    issue: 44,
    criteriaHash: criteriaHash(issue),
    head,
    policyId: c.hash("fixture budget"),
    runnerBudget: { grants: { "code-f44": grant } },
  };
  const snapshot = {
    state: {
      stopped: false,
      lifecycleIndex: { [lifecycle.id]: { digest: c.hash(lifecycle) } },
      activeTickets: { [lifecycle.id]: { grantId: "code-f44" } },
    },
  };
  const jobs = [
    { key: "stage", timeoutMinutes: 15, cleanupMs: 300999, recordsTokens: true },
    { key: "observe", timeoutMinutes: 8, cleanupMs: 300999, recordsTokens: false },
  ];
  const {
    env: { CLAUDE_CODE_OAUTH_TOKEN, ...baseEnv },
    services,
  } = runtime.cost();
  const env = { ...baseEnv, GITHUB_WORKSPACE: cwd };
  let time = at + 1000;
  let observing = false;
  let abortRuntime;
  let queryCount = 0;
  const completedAt = workCutoffMs + 4000;
  const job = (name, id, start, end = null) => ({
    name,
    id,
    run_id: 50,
    run_attempt: 1,
    head_sha: head,
    status: end ? "completed" : "in_progress",
    conclusion: end ? "success" : null,
    started_at: iso(start),
    completed_at: end && iso(end),
  });
  const args = {
    services,
    inputs: {},
    now: () => time,
    scan: async () => ({ clean: true }),
    store: { read: async () => snapshot, load: async () => ({ lifecycle }) },
    api: {
      async request(method, name) {
        assert.equal(method, "GET");
        if (name.endsWith("/issues/44")) return issue;
        if (name.endsWith("/git/ref/heads/main")) return { object: { sha: head } };
        assert.match(name, /actions\/runs\/50\/attempts\/1\/jobs\?/);
        const roster = [job("stage", 60, 0, observing ? completedAt : null)];
        if (observing) roster.push(job("observe", 61, completedAt + 1000));
        return { total_count: roster.length, jobs: roster };
      },
    },
    transport: {
      async authorize() {
        return {
          ok: true,
          lifecycleId: lifecycle.id,
          phase: "code",
          grantId: run.requestKey,
          head,
          ownership: boundStageFingerprint(snapshot, lifecycle.id),
          jobs,
        };
      },
    },
  };
  return {
    launch({ snapshots = true, expiredJob = false, finish = false, stopped = false } = {}) {
      const ownerStop = new AbortController();
      return runTicketCode({
        ...args,
        mode: "code",
        env: { ...env, GITHUB_JOB: "stage", CLAUDE_CODE_OAUTH_TOKEN },
        signal: ownerStop.signal,
        runtimeOptions: {
          capability: runtime.capability({ helperCoverage: "unknown" }),
          sessionIdFactory: () => runtime.sessionId,
          deadlineTimer(callback) {
            abortRuntime = callback;
            return () => {};
          },
          async *query({ options }) {
            queryCount++;
            writeFileSync(join(options.cwd, "unfinished.txt"), "PRIVATE unfinished patch");
            if (snapshots) {
              const assistant = runtime.assistant("published-before-timeout", 19);
              yield assistant;
              yield assistant;
            }
            if (finish) {
              const result = runtime.result(24);
              // Fire the watchdog while the already delivered final receipt is normalized.
              Object.defineProperty(result, "fixtureWindDown", {
                enumerable: true,
                get() {
                  time = at + workCutoffMs + 2000;
                  abortRuntime();
                  return true;
                },
              });
              yield result;
              return;
            }
            if (stopped) {
              ownerStop.abort();
              return;
            }
            time = at + (expiredJob ? 15 * 60_000 : workCutoffMs + 2000);
            abortRuntime();
          },
        },
      });
    },
    observe(packet) {
      observing = true;
      time = at + completedAt + 1100;
      return runTicketCode({
        ...args,
        prior: JSON.stringify(packet),
        mode: "observe-code",
        env: { ...env, GITHUB_JOB: "observe" },
      });
    },
    queryCount: () => queryCount,
    read(receipt, status = "success") {
      return readCodeReceipt({
        log: encodeCodeReceipt(receipt),
        lifecycle,
        grant,
        witness: { outcome: "passed" },
        evidence: {
          jobs: [
            {
              key: "stage",
              jobId: "60",
              conclusion: "success",
              startedAt: iso(0),
              completedAt: iso(completedAt),
            },
            { key: "observe", jobId: "61", conclusion: status },
          ],
        },
      });
    },
  };
}

test("the model watchdog preserves deduplicated receipts in the cleanup window for authenticated observation", async (t) => {
  const s = fixture(t);
  const outcome = await s.launch();
  assert.equal(outcome.ok, true, outcome.reason);
  assert.equal(outcome.packet.runnerTimeout, true);
  assert.equal(outcome.packet.bundle, undefined);
  assert.equal(outcome.packet.providerWait, undefined);
  assert.equal(outcome.packet.receipts.length, 1);
  assert.equal(outcome.packet.receipts[0].values.inputTokens, 19);
  assert.equal(outcome.packet.receipts[0].complete, false);
  assert.doesNotMatch(
    JSON.stringify(outcome.packet),
    /PRIVATE unfinished patch|private model text/
  );
  assert.equal(s.queryCount(), 1);

  const witness = await s.observe(outcome.packet);
  assert.equal(witness.ok, true, witness.reason);
  assert.equal(witness.receipt.observerJobId, "61");
  assert.deepEqual(s.read(witness.receipt), outcome.packet);
  assert.equal(s.read(witness.receipt, "cancelled"), null);
});

test("watchdog evidence allows missing or authenticated terminal coverage and rejects altered packets", async (t) => {
  const noUsage = fixture(t);
  const empty = await noUsage.launch({ snapshots: false });
  assert.equal(empty.ok, true, empty.reason);
  assert.deepEqual(empty.packet.receipts, []);
  const emptyWitness = await noUsage.observe(empty.packet);
  assert.equal(emptyWitness.ok, true, emptyWitness.reason);
  assert.deepEqual(noUsage.read(emptyWitness.receipt), empty.packet);

  const withFinal = fixture(t);
  const terminal = await withFinal.launch({ finish: true });
  assert.equal(terminal.ok, true, terminal.reason);
  assert.equal(terminal.packet.runnerTimeout, true);
  assert.equal(terminal.packet.receipts.at(-1).kind, "final");
  assert.equal(terminal.packet.receipts.at(-1).reportedComplete, true);
  assert.equal(terminal.packet.receipts.at(-1).complete, false);
  assert.equal(
    terminal.packet.receipts.reduce((total, row) => total + row.values.inputTokens, 0),
    24
  );
  const terminalWitness = await withFinal.observe(terminal.packet);
  assert.deepEqual(withFinal.read(terminalWitness.receipt), terminal.packet);
  for (const change of [
    (packet) => {
      packet.runnerTimeout = false;
    },
    (packet) => {
      packet.bundle = {};
    },
    (packet) => {
      packet.providerWait = {};
    },
    (packet) => {
      packet.receipts[0].policyDigest = "0".repeat(64);
    },
    (packet) => {
      packet.receipts[0].identity.jobId = "62";
    },
    (packet) => {
      packet.receipts.push(packet.receipts[0]);
    },
  ]) {
    const changed = structuredClone(terminal.packet);
    change(changed);
    assert.equal((await withFinal.observe(changed)).ok, false);
  }
});

test("the post-timeout evidence path cannot emit after the outer job deadline", async (t) => {
  const s = fixture(t);
  assert.deepEqual(await s.launch({ expiredJob: true }), {
    ok: false,
    reason: "RUNNER_RESOURCES_EXHAUSTED",
  });
});

test("owner Stop does not emit a watchdog packet", async (t) => {
  const s = fixture(t);
  assert.deepEqual(await s.launch({ stopped: true }), { ok: false, reason: "STOPPED" });
});
