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

function fixture(t, { observerJobId = 61, reason } = {}) {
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
    reason,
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
        if (observing) roster.push(job("observe", observerJobId, completedAt + 1000));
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
    launch({
      snapshots = true,
      extraSnapshots = 0,
      snapshotTokenCounts = Array(extraSnapshots).fill(1),
      expiredJob = false,
      finish = false,
      finishBeforeWatchdog = false,
      stopped = false,
    } = {}) {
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
            for (const [index, tokens] of snapshotTokenCounts.entries()) {
              yield runtime.assistant(`timeout-snapshot-${index}`, tokens);
            }
            if (finishBeforeWatchdog) {
              yield runtime.result(24 + extraSnapshots);
              return;
            }
            if (finish) {
              const result = runtime.result(24 + extraSnapshots);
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
            { key: "observe", jobId: String(observerJobId), conclusion: status },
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

test("an oversized watchdog result preserves a bounded authenticated prefix through the observer", async (t) => {
  const s = fixture(t, { observerJobId: Number.MAX_SAFE_INTEGER });
  const outcome = await s.launch({ extraSnapshots: 120, finish: true });
  assert.equal(outcome.ok, true, outcome.reason);
  assert.equal(outcome.packet.runnerTimeout, true);
  assert.equal(outcome.packet.receiptsTruncated, true);
  assert.ok(outcome.packet.receipts.length > 1 && outcome.packet.receipts.length < 121);
  assert.equal(outcome.packet.receipts[0].values.inputTokens, 19);
  assert.ok(outcome.packet.receipts.every(row => row.kind === "snapshot" && !row.complete));

  const witness = await s.observe(outcome.packet);
  assert.equal(witness.ok, true, witness.reason);
  assert.ok(Buffer.byteLength(JSON.stringify(witness.receipt)) <= 96000);
  assert.deepEqual(s.read(witness.receipt), outcome.packet);
  assert.equal(s.queryCount(), 1);

  const final = await fixture(t).launch({ finish: true });
  const forged = { ...final.packet, receiptsTruncated: true };
  assert.equal((await s.observe(forged)).ok, false);
  assert.equal((await s.observe({ ...outcome.packet, receiptsTruncated: false })).ok, false);
});

test("an ordinary completed model result with oversized usage cannot publish truncated evidence", async (t) => {
  const s = fixture(t);
  const outcome = await s.launch({ extraSnapshots: 120, finishBeforeWatchdog: true });
  assert.deepEqual(outcome, { ok: false, reason: "HOLD_ORDINARY_CODE_RECEIPT_LIMIT" });
});

test("the watchdog also trims usage when only adding the protected observer ID would overflow", async (t) => {
  const counts = [1, 10, 100, 1000, 10000, 1000000, 10000000000];
  const example = await fixture(t).launch({ snapshots: false, snapshotTokenCounts: counts });
  assert.equal(example.ok, true, example.reason);
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const withoutUsage = { ...example.packet, receipts: [] };
  const overhead = bytes(withoutUsage);
  const observerOverhead = bytes({ ...withoutUsage, observerJobId: String(Number.MAX_SAFE_INTEGER) }) - overhead;
  const sizes = example.packet.receipts.map(row => bytes(row) + 1);
  const numberOfReceipts = Math.floor((96000 - overhead + 1) / sizes[0]);
  let packetSize = overhead + numberOfReceipts * sizes[0] - 1;
  const snapshotTokenCounts = Array.from({ length: numberOfReceipts }, () => {
    const index = sizes.findLastIndex(size => packetSize + size - sizes[0] <= 96000);
    packetSize += sizes[index] - sizes[0];
    return counts[index];
  });
  assert.ok(packetSize <= 96000 && packetSize + observerOverhead > 96000);

  const s = fixture(t, { observerJobId: Number.MAX_SAFE_INTEGER });
  const outcome = await s.launch({ snapshots: false, snapshotTokenCounts });
  assert.equal(outcome.ok, true, outcome.reason);
  assert.equal(outcome.packet.receiptsTruncated, true);
  assert.equal(outcome.packet.receipts.length, numberOfReceipts - 1);
  const witness = await s.observe(outcome.packet);
  assert.equal(witness.ok, true, witness.reason);
  assert.deepEqual(s.read(witness.receipt), outcome.packet);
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

test("held coding recovery requires its scoped permit even when a general runtime is available", async (t) => {
  const { heldCodeQueuedReason } = require("../factory/pilot-runtime-scope.cjs");
  const s = fixture(t, { reason: heldCodeQueuedReason });
  assert.deepEqual(await s.launch(), { ok: false, reason: "HOLD_RUNTIME_CAPABILITY" });
  assert.equal(s.queryCount(), 0);
});
