const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { gzipSync } = require("node:zlib");
const c = require("../factory/lifecycle-contract.cjs");
const { criteriaHash } = require("../factory/controller.cjs");
const { boundStageFingerprint } = require("../factory/stage-dispatch-contract.cjs");
const {
  encodeCodeReceipt,
  readCodeReceipt,
  runTicketCode,
} = require("../factory/stage-ticket-code.cjs");
const runtime = require("./helpers/runtime-fixture.cjs");

const dispatchNonce = "b".repeat(64);

const filterExercise = require("./helpers/qualification-exercise.cjs");

function exerciseConfiguration(t, { head, env, services, lifecycle, at, run, recovery, submission, formatted }) {
  const temp = mkdtempSync(join(tmpdir(), "factory-scope-observation-"));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  Object.assign(env, {
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: run.runId, GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "356310548", GITHUB_WORKFLOW_SHA: head, GITHUB_REF: "refs/tags/factory-stage-" + head,
    GITHUB_WORKFLOW_REF: "haideearus/cypress-realworld-app/" + run.workflowPath + "@refs/tags/factory-stage-" + head,
    FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ORDINARY_PILOT_ISSUE: String(lifecycle.issue),
    FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "false", FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_MAX_CONCURRENT_TICKETS: "1", RUNNER_TEMP: temp,
  });
  const authority = require("../factory/runtime-authority.cjs");
  const { policyDigest } = require("../factory/cost-guard.cjs").assertZeroCostConfig({
    env, services, requiresModel: false, now: at,
  });
  const corrected = lifecycle.issue === 483 && lifecycle.runnerBudget.grants[run.requestKey].claudeUsageMicroUsd === 935104;
  const capability = {
    version: 3, kind: "ordinary-first-pass-pilot", runtime: runtime.runtime,
    verified: true, helperCoverage: "unknown", cleanupReserveMs: 2000,
    controllerVersion: authority.controllerVersion(), sdkLockDigest: authority.sdkLockDigest(),
    roles: ["code", "review"],
    scope: {
      issue: lifecycle.issue, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId,
      ...([464, 483].includes(lifecycle.issue) ? { measurementHead: "c".repeat(40) } : {}),
      exercise: corrected ? "amount-bounds-correction" : lifecycle.issue === 483 ? "amount-bounds-checkpoint" : lifecycle.issue === 464 ? "calendar-checkpoint" : lifecycle.issue === 457 ? "balance-checkpoint" : lifecycle.issue === 443 ? "amount-label-checkpoint" : formatted ? "format-verified-checkpoint" : submission ? "test-submission-checkpoint" : recovery ? "one-turn-checkpoint-recovery" : "one-turn-checkpoint", expiresAt: services.validUntil,
    },
    hostedEvidence: {
      repositoryId: "1453935262", workflowId: "450", runId: "501", jobId: "502", environmentId: "503",
      protectionRuleId: "504", runAttempt: 1, checkout: "c".repeat(40),
      workflowBlob: corrected ? require("../factory/native-ci-index.cjs").BOUNDS_CI_BLOB :
        lifecycle.issue === 483 ? require("../factory/native-ci-index.cjs").WEEKLY_CI_BLOB :
        lifecycle.issue === 464 ? require("../factory/native-ci-index.cjs").MEASURED_CI_BLOB :
        lifecycle.issue === 457 ? require("../factory/native-ci-index.cjs").PAGINATION_CI_BLOB :
        lifecycle.issue === 443 ? require("../factory/native-ci-index.cjs").RENEW_CI_WORKFLOW_BLOB :
        formatted ? require("../factory/native-ci-index.cjs").PUBLICATION_CI_WORKFLOW_BLOB : submission ? require("../factory/native-ci-index.cjs").DURABLE_CI_WORKFLOW_BLOB : recovery ? require("../factory/native-ci-index.cjs").RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB
        : require("../factory/native-ci-index.cjs").QUALIFICATION_CI_WORKFLOW_BLOB,
      observedAt: new Date(at - 1000).toISOString(), terminalDigest: c.hash("no inference fixture"),
      costPolicyDigest: policyDigest, normalCloseMs: 25, abortProcessExitMs: 40,
    },
  };
  t.mock.method(authority, "installedPilotCapability", () => structuredClone(capability));
  t.mock.method(require("../factory/pilot-stage.cjs"), "authorizedFirstPassStage", async () =>
    structuredClone(capability));
  return capability;
}

function fixture(t, { observerJobId = 61, reason, claudeUsageMicroUsd, sparse = false, exercise = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "factory-code-timeout-fixture-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  let cwd = root;
  if (sparse) {
    cwd = join(root, "origin");
    mkdirSync(cwd);
  }
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  if (sparse) {
    git("config", "core.autocrlf", "false");
    git("config", "uploadpack.allowFilter", "true");
    mkdirSync(join(cwd, "src"));
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "src", "active.ts"), "export const active = true;\n");
    writeFileSync(join(cwd, "docs", "skipped.md"), "Absent from the stage sparse checkout.\n");
    git("add", "--", "src", "docs");
    if (exercise === "bounds") {
      mkdirSync(join(cwd, "backend"));
      writeFileSync(join(cwd, "backend", "database.ts"), "export const precision = 0;\n");
      git("add", "--", "backend/database.ts");
    }
  }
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
  if (sparse) {
    // Match the protected stage. Unselected blobs were never downloaded by actions/checkout.
    const dest = join(root, "job");
    git("-c", "protocol.file.allow=always", "clone", "-q", "--no-local", "--depth=1",
      "--filter=blob:none", "--sparse", "--no-tags", "--config", "core.autocrlf=false", cwd, dest);
    cwd = dest;
    git("sparse-checkout", "set", "--cone", "scripts/factory", "scripts/tests", "src",
      "backend", "cypress/tests", ".github/actions/factory-app-token");
    git("remote", "set-url", "origin", join(root, "offline"));
    assert.equal(git("rev-parse", "--is-shallow-repository"), "true");
    assert.match(git("rev-list", "--objects", "--missing=print", "HEAD"), /^\?[a-f0-9]{40}$/m);
  }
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
    ...(exercise === "bounds" ? boundsExercise : exercise === "calendar" ? calendarExercise : exercise === "balance" ? balanceExercise : exercise === "label" ? require("./helpers/label-exercise.cjs") :
      exercise ? { number: filterExercise.number, body: filterExercise.body, title: filterExercise.title } : {}),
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
  const grant = {
    phase: "code", status: "reserved", run, identity: { head },
    ...(claudeUsageMicroUsd === undefined ? {} : { claudeUsageMicroUsd }),
  };
  const lifecycle = {
    id: "lc-" + (exercise ? c.hash("issue:" + issue.number) : "c".repeat(64)),
    kind: "ticket",
    phase: "code",
    status: "running",
    reason,
    sourceKey: "issue:" + issue.number,
    issue: issue.number,
    criteriaHash: criteriaHash(issue),
    head,
    policyId: exercise ? filterExercise.policyId : c.hash("fixture budget"),
    runnerBudget: { grants: { "code-f44": grant } },
  };
  const snapshot = {
    state: {
      stopped: false,
      lifecycleIndex: { [lifecycle.id]: { digest: c.hash(lifecycle) } },
      activeTickets: { [lifecycle.id]: { grantId: "code-f44", dispatch: { nonce: dispatchNonce } } },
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
  const exerciseProof = exercise && exerciseConfiguration(t,
    { head, env, services, lifecycle, at, run, recovery: exercise === "recovery", submission: exercise === "submission", formatted: exercise === "formatted" });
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
        if (name.endsWith("/issues/" + issue.number)) return issue;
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
      claudeBudgetStop = false,
      continueAfterBudgetStop = false,
      onCodeSession = () => {},
      exerciseQuery,
      scanCheckpoint,
      observeWindow = false,
      continuationWithoutUsage = false,
      providerWaitDuringContinuation = false,
      failFirstCleanup = false,
      providerWait = false,
      sourceContent,
      stopped = false,
    } = {}) {
      const ownerStop = new AbortController();
      return runTicketCode({
        ...args,
        mode: "code",
        ...(scanCheckpoint ? { scan: scanCheckpoint } : {}),
        env: { ...env, GITHUB_JOB: "stage", CLAUDE_CODE_OAUTH_TOKEN },
        signal: ownerStop.signal,
        runtimeOptions: {
          capability: exerciseProof || runtime.capability({ helperCoverage: "unknown" }),
          sessionIdFactory: () => queryCount === 0 ? runtime.sessionId : "22222222-2222-4222-8222-222222222222",
          deadlineTimer(callback) {
            abortRuntime = callback;
            return () => {};
          },
          async *query({ options, prompt }) {
            queryCount++;
            if (exerciseQuery) return yield* exerciseQuery({ options, prompt }, queryCount);
            if (observeWindow && queryCount === 1) yield {
              type: "rate_limit_event", session_id: options.sessionId,
              uuid: "99111111-1111-4111-8111-111111111111",
              rate_limit_info: { status: "allowed", rateLimitType: "seven_day",
                resetsAt: (at + 3600000) / 1000, utilization: 0.1 },
            };
            if (continueAfterBudgetStop) {
              onCodeSession(options.cwd, queryCount);
              const candidate = join(options.cwd, "src", "selected.ts");
              if (queryCount === 1) {
                assert.equal(options.maxBudgetUsd, 0.81);
                mkdirSync(join(options.cwd, "src"), { recursive: true });
                writeFileSync(candidate, "// First pass progress\n");
                try {
                  for (let index = 0; index < extraSnapshots; index++)
                    yield runtime.assistant("before-restore-" + index, 1);
                  yield runtime.result(24 + extraSnapshots, {
                    subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.84,
                  });
                } finally {
                  if (failFirstCleanup) throw Error("Synthetic process did not close cleanly");
                }
                return;
              }
              assert.equal(options.maxBudgetUsd, 0.324);
              assert.equal(readFileSync(candidate, "utf8"), "// First pass progress\n");
              if (continuationWithoutUsage) return;
              if (providerWaitDuringContinuation) {
                yield { type: "rate_limit_event", uuid: "quota", session_id: options.sessionId,
                  rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: (at + 60000) / 1000 } };
                return;
              }
              writeFileSync(candidate, "// Completed continuation\n");
              writeFileSync(join(options.cwd, ".factory-output", "evidence.md"),
                "Completed the remaining synthetic acceptance criterion.");
              yield runtime.result(8, { session_id: options.sessionId, total_cost_usd: 0.12 });
              return;
            }
            if (sourceContent === undefined) {
              writeFileSync(join(options.cwd, "unfinished.txt"), "PRIVATE unfinished patch");
            } else {
              mkdirSync(join(options.cwd, "src"), { recursive: true });
              writeFileSync(join(options.cwd, "src", "selected.ts"), sourceContent);
              writeFileSync(join(options.cwd, ".factory-output", "evidence.md"),
                "Locally exercised a synthetic fixture.");
            }
            if (snapshots) {
              const assistant = runtime.assistant("published-before-timeout", 19);
              yield assistant;
              yield assistant;
            }
            for (const [index, tokens] of snapshotTokenCounts.entries()) {
              yield runtime.assistant(`timeout-snapshot-${index}`, tokens);
            }
            if (providerWait) {
              yield { type: "rate_limit_event", uuid: "quota", session_id: runtime.sessionId,
                rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: (at + 60000) / 1000 } };
              return;
            }
            if (claudeBudgetStop) {
              assert.equal(options.maxBudgetUsd, 0.81);
              yield runtime.result(24 + extraSnapshots, {
                subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 1.12,
              });
              return;
            }
            if (finishBeforeWatchdog) {
              yield runtime.result(24 + extraSnapshots, observeWindow ? { total_cost_usd: 0.12 } : {});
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
    read(receipt, status = "success", nonce = dispatchNonce) {
      return readCodeReceipt({
        log: encodeCodeReceipt(receipt),
        dispatchNonce: nonce,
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

test("#500 keeps every capped usage event when only the unpacked list exceeds the transport limit", async t => {
  const s = fixture(t, { observerJobId: Number.MAX_SAFE_INTEGER, claudeUsageMicroUsd: 1200000 });
  const sourceContent = "// selected synthetic repair\n";
  const produced = await s.launch({
    extraSnapshots: 120, finishBeforeWatchdog: true, sourceContent, observeWindow: true,
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(produced.packet.version, 2);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  assert.ok(Buffer.byteLength(JSON.stringify(observed.receipt)) <= 96000);
  const original = s.read(observed.receipt);
  assert.ok(original?.bundle, original?.publicationHold);
  assert.equal(original.bundle.files[0].content, sourceContent);
  assert.ok(Buffer.byteLength(JSON.stringify(original.receipts)) - 2 > 96000);
  assert.equal(original.receipts.length, 122);
  assert.equal(new Set(original.receipts.map(row => row.eventId)).size, 122);
  assert.equal(original.receipts.reduce((sum, row) => sum + row.values.inputTokens, 0), 144);
  assert.equal(original.receipts.at(-1).kind, "final");
  assert.equal(original.receipts.at(-1).estimatedUsageMicroUsd, 120000);
  assert.equal(original.includedWindow.scope, "seven_day");
  assert.equal(s.queryCount(), 1);
  // A recomputed envelope never substitutes for the inner run, usage and grant checks.
  for (const change of [
    rows => rows.pop(),
    rows => { rows[105].identity.jobId = "81"; },
    rows => { rows[105].eventId = rows[0].eventId; },
    rows => { rows.at(-1).estimatedUsageMicroUsd = 1200001; },
    rows => {
      const entries = Array.from({ length: 400 }, (_, i) =>
        ({ ...rows[0], eventId: c.hash("overflow " + i) }));
      rows.splice(1, 0, ...entries);
    },
  ]) {
    const altered = structuredClone(original);
    change(altered.receipts);
    const raw = JSON.stringify(altered);
    const replacements = {
      payload: gzipSync(raw).toString("base64"), decodedDigest: c.hash(raw), decodedBytes: Buffer.byteLength(raw),
    };
    const forged = { ...observed.receipt, ...replacements };
    assert.ok(Buffer.byteLength(JSON.stringify(forged)) <= 96000);
    assert.equal((await s.observe({ ...produced.packet, ...replacements })).ok, false);
    assert.equal(s.read(forged), null);
  }
});

test("#500 a capped interruption can continue once after the old receipt threshold", async t => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ extraSnapshots: 120, continueAfterBudgetStop: true });
  assert.equal(produced.ok, true, produced.reason);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const original = s.read(observed.receipt);
  assert.equal(original.bundle.files[0].content, "// Completed continuation\n");
  assert.equal(original.receipts.length, 122);
  assert.deepEqual(original.receipts.slice(-2).map(row => row.estimatedUsageMicroUsd), [840000, 120000]);
  assert.equal(original.progress.remainingMicroUsd, 360000);
  assert.equal(new Set(original.receipts.map(row => row.sessionId)).size, 2);
  assert.equal(s.queryCount(), 2);
});

test("#500 capped provider waits and budget stops keep all snapshots without publishing", async t => {
  for (const stop of [{ providerWait: true }, { claudeBudgetStop: true }]) {
    const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
    const produced = await s.launch({ ...stop, extraSnapshots: 120 });
    assert.equal(produced.ok, true, produced.reason);
    const observed = await s.observe(produced.packet);
    assert.equal(observed.ok, true, observed.reason);
    const original = s.read(observed.receipt);
    assert.equal(original.bundle, undefined);
    assert.equal(original.receipts.filter(row => row.kind === "snapshot").length, 121);
    if (stop.providerWait) {
      assert.equal(original.providerWait.scope, "seven_day");
      assert.equal(original.receipts.length, 121);
    } else {
      assert.equal(original.publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
      assert.equal(original.receipts.at(-1).estimatedUsageMicroUsd, 1120000);
    }
    assert.equal(s.queryCount(), 1);
  }
});

test("#500 keeps verified usage alone when JSON escaping puts the bundle over the decode limit", async t => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const source = "\u0001".repeat(165000);
  const produced = await s.launch({
    async *exerciseQuery({ options }) {
      mkdirSync(join(options.cwd, "src"), { recursive: true });
      for (let n = 0; n < 3; n++) writeFileSync(join(options.cwd, "src", n + ".txt"), source);
      writeFileSync(join(options.cwd, ".factory-output", "evidence.md"), "Large synthetic bundle.");
      for (let n = 0; n < 360; n++) yield runtime.assistant("fixture-" + n, 1);
      yield runtime.result(364, { total_cost_usd: 0.12 });
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.ok(3 * Buffer.byteLength(JSON.stringify(source)) +
    Buffer.byteLength(JSON.stringify(result.receipts)) > 3296192);
  assert.equal(result.publicationHold, "HOLD_ORDINARY_CODE_PACKET_LIMIT");
  assert.equal(result.bundle, undefined);
  assert.equal(result.receipts.length, 361);
  assert.equal(result.receipts.at(-1).estimatedUsageMicroUsd, 120000);
  assert.equal(s.queryCount(), 1);
});

test("#500 remains bounded and cannot convert stopped or truncated evidence into a repair", async t => {
  const capped = { claudeUsageMicroUsd: 1200000 };
  const oversized = await fixture(t, capped).launch({
    extraSnapshots: 500, finishBeforeWatchdog: true, sourceContent: "// fixture\n", observeWindow: true,
  });
  assert.deepEqual(oversized, { ok: false, reason: "HOLD_ORDINARY_CODE_RECEIPT_LIMIT" });
  const s = fixture(t, capped);
  const timedOut = await s.launch({ extraSnapshots: 120, finish: true });
  assert.equal(timedOut.ok, true, timedOut.reason);
  const observed = await s.observe(timedOut.packet);
  assert.equal(observed.ok, true, observed.reason);
  const receipt = s.read(observed.receipt);
  assert.equal(receipt.runnerTimeout, true);
  assert.equal(receipt.receiptsTruncated, true);
  assert.equal(receipt.bundle, undefined);
  assert.ok(receipt.receipts.every(row => row.kind === "snapshot"));
  const stopped = await fixture(t, capped).launch({ extraSnapshots: 120, stopped: true });
  assert.deepEqual(stopped, { ok: false, reason: "STOPPED" });
});

test("a valid completed bundle and every usage receipt survive a packet above the legacy limit", async (t) => {
  const sourceContent = "// fixture line that represents a source file body\n".repeat(900);
  const s = fixture(t, { observerJobId: Number.MAX_SAFE_INTEGER });
  const produced = await s.launch({ extraSnapshots: 60, finishBeforeWatchdog: true, sourceContent });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(produced.packet.version, 2);
  assert.ok(Buffer.byteLength(JSON.stringify(produced.packet)) < 96000);

  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.receipt.payload, produced.packet.payload);
  assert.ok(Buffer.byteLength(JSON.stringify(observed.receipt)) <= 96000);
  const original = s.read(observed.receipt);
  assert.equal(original.bundle.files[0].content, sourceContent);
  assert.equal(original.receipts.length, 62);
  assert.equal(original.receipts.at(-1).kind, "final");
  assert.equal(original.receipts.at(-1).reportedComplete, true);
  assert.equal(original.receipts.at(-1).complete, false);
  assert.equal(original.receipts.reduce((total, row) => total + row.values.inputTokens, 0), 84);
  assert.ok(Buffer.byteLength(JSON.stringify(original)) > 96000);
  assert.equal(s.queryCount(), 1);
});

test("compressed coding packets hold corrupted, misbound and oversized evidence", async (t) => {
  const s = fixture(t);
  const produced = await s.launch({ extraSnapshots: 60, finishBeforeWatchdog: true,
    sourceContent: "// a bounded test file\n".repeat(2000) });
  assert.equal(produced.ok, true, produced.reason);
  const { packet } = produced;
  assert.equal(packet.version, 2);
  const observed = await s.observe(packet);
  assert.equal(observed.ok, true, observed.reason);
  const original = s.read(observed.receipt);
  assert.ok(original);

  const gzip = raw => {
    const packed = gzipSync(raw);
    packed[9] = 255;
    return packed;
  };
  const replaceRaw = raw => ({ decodedBytes: Buffer.byteLength(raw), decodedDigest: c.hash(raw),
    payload: gzip(raw).toString("base64") });
  const replaceBody = change => {
    const altered = structuredClone(original);
    change(altered);
    return replaceRaw(JSON.stringify(altered));
  };
  const gzipBytes = Buffer.from(packet.payload, "base64");
  const withComment = Buffer.concat([gzipBytes.subarray(0, 10), Buffer.from("opaque comment\0"), gzipBytes.subarray(10)]);
  withComment[3] = 16;
  for (const change of [
    { codec: "br" }, { nonce: "c".repeat(64) }, { decodedDigest: "a".repeat(64) },
    { decodedBytes: packet.decodedBytes - 1 }, { decodedBytes: packet.decodedBytes + 1 },
    { decodedBytes: 4 * 1024 * 1024 }, { extra: true },
    { payload: packet.payload.slice(0, -4) }, { payload: packet.payload + "=" },
    { payload: withComment.toString("base64") },
    { payload: Buffer.concat([gzipBytes, Buffer.alloc(8)]).toString("base64") },
    { payload: Buffer.concat([gzipBytes, gzip("")]).toString("base64") },
    replaceRaw(JSON.stringify(original).replace('"version":1', '"version":1,"version":1')),
    replaceBody(value => { value.jobId = "999"; }),
    replaceBody(value => { value.receipts.pop(); }),
    replaceBody(value => {
      const snapshots = Array.from({ length: 60 }, (_, index) => ({ ...value.receipts[0],
        eventId: c.hash("overflow fixture " + index) }));
      value.receipts.splice(-1, 0, ...snapshots);
      assert.ok(Buffer.byteLength(JSON.stringify(value.receipts)) - 2 > 96000);
    }),
    replaceBody(value => { value.receipts[0].policyDigest = "0".repeat(64); }),
    replaceBody(value => { value.bundle.files[0].content = "sk-ant-api1-" + "a".repeat(24); }),
    replaceBody(value => { delete value.bundle; value.runnerTimeout = true; }),
  ]) {
    assert.equal((await s.observe({ ...packet, ...change })).ok, false);
    assert.equal(s.read({ ...observed.receipt, ...change }), null);
  }
  assert.equal(s.read(observed.receipt, "success", "c".repeat(64)), null);
  assert.equal(s.read({ ...observed.receipt, observerJobId: "62" }), null);
  assert.equal(s.read(observed.receipt, "failure"), null);
  assert.deepEqual(await s.observe({ ...packet, payload: "A".repeat(96000) }),
    { ok: false, reason: "HOLD_ORDINARY_CODE_OBSERVER_PACKET_LIMIT" });
});

test("a valid provider wait and every snapshot survive a packet above the legacy limit", async (t) => {
  const counts = [1, 10, 100, 1000, 10000, 1000000, 10000000000];
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const example = await fixture(t).launch({ snapshots: false, snapshotTokenCounts: counts, providerWait: true });
  assert.equal(example.ok, true, example.reason);
  assert.equal(example.packet.version, 1);
  const overhead = bytes({ ...example.packet, receipts: [] });
  const sizes = example.packet.receipts.map(row => bytes(row) + 1);
  const targetBytes = 96030;
  const numberOfReceipts = Math.floor((targetBytes - overhead + 1) / sizes[0]);
  let packetSize = overhead + numberOfReceipts * sizes[0] - 1;
  const snapshotTokenCounts = Array.from({ length: numberOfReceipts }, () => {
    const index = sizes.findLastIndex(size => packetSize + size - sizes[0] <= targetBytes);
    packetSize += sizes[index] - sizes[0];
    return counts[index];
  });
  assert.ok(packetSize > 96000 && packetSize - overhead <= 96000);
  const s = fixture(t);
  const produced = await s.launch({ snapshots: false, snapshotTokenCounts, providerWait: true });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(produced.packet.version, 2);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.deepEqual(result.providerWait, example.packet.providerWait);
  assert.equal(result.bundle, undefined);
  assert.equal(result.runnerTimeout, undefined);
  assert.equal(result.receipts.length, numberOfReceipts);
  assert.ok(result.receipts.every(row => row.kind === "snapshot"));
  assert.equal(result.receipts.reduce((total, row) => total + row.values.inputTokens, 0),
    snapshotTokenCounts.reduce((sum, value) => sum + value, 0));
});

test("a Claude cap stop transports usage without a publishable patch", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ claudeBudgetStop: true });
  assert.equal(produced.ok, true, produced.reason);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(result.bundle, undefined);
  assert.equal(result.receipts.at(-1).estimatedUsageMicroUsd, 1120000);
});

test("the observer binds an included reset window to a completed capped coding session", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const result = await s.launch({
    finishBeforeWatchdog: true, sourceContent: "// intended\n", observeWindow: true,
  });
  assert.equal(result.ok, true, result.reason);
  const observed = await s.observe(result.packet);
  assert.ok(observed.ok, observed.reason);
  const packet = s.read(observed.receipt);
  assert.equal(packet.includedWindow.scope, "seven_day");
  assert.equal(packet.includedWindow.sessionId, packet.receipts[0].sessionId);
  assert.equal(packet.providerWait, undefined);
  for (const change of [
    { scope: "seven_day_opus" }, { status: "rejected" }, { sessionId: c.hash("other") },
    { resetAt: packet.includedWindow.observedAt }, { observedAt: "2099-12-01T00:00:00.000Z" },
    { raw: "unknown" }, { eventDigest: "" },
  ]) {
    const changed = structuredClone(observed.receipt);
    Object.assign(changed.includedWindow, change);
    assert.equal(s.read(changed), null);
  }
});

test("a budget interruption uses only the local objects of the stage's sparse partial clone", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000, sparse: true });
  const copies = [];
  const produced = await s.launch({
    continueAfterBudgetStop: true,
    onCodeSession(cwd, attempt) {
      copies.push(cwd);
      assert.equal(readFileSync(join(cwd, "src", "active.ts"), "utf8"), "export const active = true;\n");
      assert.equal(require("node:fs").existsSync(join(cwd, "docs", "skipped.md")), false);
      if (attempt === 2)
        assert.equal(execFileSync("git", ["remote"], { cwd, encoding: "utf8" }).trim(), "");
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(s.queryCount(), 2);
  assert.notEqual(copies[0], copies[1]);
  const observed = await s.observe(produced.packet);
  assert.ok(observed.ok, observed.reason);
  const result = s.read(observed.receipt);
  assert.deepEqual(result.receipts.map(row => row.estimatedUsageMicroUsd), [840000, 120000]);
  assert.equal(result.progress.remainingMicroUsd, 360000);
  assert.equal(result.bundle.files[0].content, "// Completed continuation\n");
});

test("a budget interruption restores only scanned progress on a fresh checkout under the same grant", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const fs = require("node:fs");
  const sessions = [];
  const scans = [];
  const produced = await s.launch({
    continueAfterBudgetStop: true,
    onCodeSession(cwd, attempt) {
      if (attempt === 1) {
        writeFileSync(join(cwd, ".factory-output", "evidence.md"), "stale evidence");
        mkdirSync(join(cwd, ".claude"));
        writeFileSync(join(cwd, ".claude", "leftover.txt"), "not progress");
      }
      sessions.push({
        cwd,
        input: JSON.parse(readFileSync(join(cwd, ".factory-input", "context.json"))),
        stale: fs.existsSync(join(cwd, ".factory-output", "evidence.md")),
        other: fs.existsSync(join(cwd, ".claude", "leftover.txt")),
        head: execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim(),
      });
    },
    async scanCheckpoint(files) {
      if (files.some(file => file.path === "checkpoint.json")) scans.push(c.hash(files));
      return { clean: true };
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[0].cwd, sessions[1].cwd);
  assert.equal(sessions[0].head, sessions[1].head);
  assert.deepEqual(sessions[1].input, sessions[0].input);
  assert.equal(sessions[1].other || sessions[1].stale, false);
  assert.equal(fs.existsSync(sessions[1].cwd), false);
  assert.equal(scans.length, 2);
  assert.equal(scans[0], scans[1]);
  const observed = await s.observe(produced.packet);
  assert.ok(observed.ok, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.progress.remainingMicroUsd, 360000);
  assert.equal(result.progress.firstLimitMicroUsd, 900000);
  assert.equal(result.progress.ref.grantId, result.grantId);
  assert.equal(result.progress.ref.base, sessions[0].head);
  assert.equal(result.progress.ref.controllerVersion, require("../factory/runtime-authority.cjs").controllerVersion());
  assert.doesNotMatch(JSON.stringify(observed.receipt), /First pass progress|stale evidence|not progress/);
  for (const tamper of [
    progress => { progress.ref.base = "d".repeat(40); },
    progress => { progress.remainingMicroUsd++; },
    progress => { progress.firstLimitMicroUsd++; },
    progress => { progress.ref.grantId = "other"; },
    progress => { progress.ref.controllerVersion = "1".repeat(64); },
    progress => { progress.raw = "untrusted"; },
  ]) {
    const changed = structuredClone(observed.receipt);
    tamper(changed.progress);
    assert.equal(s.read(changed), null);
  }
});

for (const attempt of [1, 2]) {
  test("raw first session files are scanned on " + (attempt === 1 ? "save" : "restore"), async (t) => {
    const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
    let seen = 0;
    const produced = await s.launch({
      continueAfterBudgetStop: true,
      async scanCheckpoint(files) {
        const original = files.some(file =>
          file.path === "src/selected.ts" && file.content === "// First pass progress\n");
        return { clean: !original || ++seen !== attempt };
      },
    });
    assert.equal(produced.ok, true, produced.reason);
    assert.equal(s.queryCount(), 1);
    assert.equal(seen, attempt);
    const observed = await s.observe(produced.packet);
    assert.ok(observed.ok, observed.reason);
    const result = s.read(observed.receipt);
    assert.equal(result.publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
    assert.deepEqual(result.receipts.map(row => row.estimatedUsageMicroUsd), [840000]);
    assert.equal(result.progress, undefined);
    assert.equal(result.bundle, undefined);
  });
}

test("a failed restore scan prevents another session and preserves the first charge", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  let calls = 0;
  const produced = await s.launch({
    continueAfterBudgetStop: true,
    async scanCheckpoint(files) {
      return { clean: !files.some(file => file.path === "checkpoint.json") || ++calls === 1 };
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(s.queryCount(), 1);
  assert.equal(calls, 2);
  const observed = await s.observe(produced.packet);
  assert.ok(observed.ok, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(result.receipts.length, 1);
  assert.equal(result.receipts[0].estimatedUsageMicroUsd, 840000);
  assert.equal(result.progress, undefined);
});

test("a completed continuation retains an included window signaled only before interruption", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const result = await s.launch({ continueAfterBudgetStop: true, observeWindow: true });
  assert.ok(result.ok, result.reason);
  const observed = await s.observe(result.packet);
  assert.ok(observed.ok, observed.reason);
  const packet = s.read(observed.receipt);
  assert.equal(s.queryCount(), 2);
  assert.equal(packet.includedWindow?.scope, "seven_day");
  assert.equal(packet.includedWindow.sessionId, packet.receipts[0].sessionId);
  assert.notEqual(packet.includedWindow.sessionId, packet.receipts[1].sessionId);
  assert.equal(packet.providerWait, undefined);
});

test("ordinary coding continues once using the remaining grant", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ continueAfterBudgetStop: true });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(s.queryCount(), 2);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.bundle.files[0].content, "// Completed continuation\n");
  assert.deepEqual(result.receipts.map(row => row.estimatedUsageMicroUsd), [840000, 120000]);
  assert.equal(new Set(result.receipts.map(row => row.sessionId)).size, 2);
  const overrun = structuredClone(observed.receipt);
  overrun.receipts.at(-1).estimatedUsageMicroUsd = 361000;
  assert.equal(s.read(overrun), null);
  delete overrun.receipts.at(-1).estimatedUsageMicroUsd;
  assert.equal(s.read(overrun), null);
});

test("an unreported continuation withholds publication and keeps the original estimate incomplete", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ continueAfterBudgetStop: true, continuationWithoutUsage: true });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(s.queryCount(), 2);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.bundle, undefined);
  assert.equal(result.publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
  assert.equal(result.receipts.at(-1).estimatedUsageMicroUsd, 840000);
  assert.equal(result.receipts.at(-1).reportedComplete, false);
});

test("provider quota during continuation preserves the provider reset and holds unknown usage", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ continueAfterBudgetStop: true, providerWaitDuringContinuation: true });
  assert.equal(produced.ok, true, produced.reason);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.bundle, undefined);
  assert.ok(result.providerWait.resetAt);
  assert.equal(result.continuationUnreported, true);
  assert.equal(result.receipts.at(-1).reportedComplete, false);
});

test("coding does not continue while the first session lacks clean shutdown", async (t) => {
  const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
  const produced = await s.launch({ continueAfterBudgetStop: true, failFirstCleanup: true });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(s.queryCount(), 1);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(s.read(observed.receipt).publicationHold, "CLAUDE_RUN_BUDGET_EXHAUSTED");
});

test("small completed coding packets preserve the legacy format and data", async (t) => {
  const s = fixture(t);
  const sourceContent = "// Small fixture\n";
  const produced = await s.launch({ finishBeforeWatchdog: true, sourceContent });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(produced.packet.version, 1);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.receipt.version, 1);
  assert.deepEqual(s.read(observed.receipt), produced.packet);
  assert.equal(produced.packet.bundle.files[0].content, sourceContent);
});

test("irreducible coding packet overflow attests complete usage with publication withheld", async (t) => {
  const sourceContent = Array.from({ length: 2700 }, (_, index) => "// " + c.hash(String(index)) + "\n").join("");
  const s = fixture(t);
  const produced = await s.launch({ finishBeforeWatchdog: true, sourceContent });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(produced.packet.version, 2);
  const observed = await s.observe(produced.packet);
  assert.equal(observed.ok, true, observed.reason);
  const result = s.read(observed.receipt);
  assert.equal(result.publicationHold, "HOLD_ORDINARY_CODE_PACKET_LIMIT");
  assert.equal(result.bundle, undefined);
  assert.equal(result.runnerTimeout, undefined);
  assert.equal(result.providerWait, undefined);
  assert.equal(result.receipts.length, 2);
  assert.equal(result.receipts.at(-1).kind, "final");
  assert.equal(result.receipts.at(-1).reportedComplete, true);
  assert.equal(result.receipts.reduce((total, row) => total + row.values.inputTokens, 0), 24);
  assert.equal((await s.observe(result)).ok, false);
  assert.equal(s.queryCount(), 1);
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

const exerciseTest = "src/utils/__tests__/amountRangePrecision.test.ts";
const exerciseSource = "src/utils/transactionUtils.ts";

function interruptedFilterTrial(events, parameters = {}) {
  return async function* ({ options, prompt }, index) {
    events.push({ cwd: options.cwd, session: options.sessionId, options: {
      maxBudgetUsd: options.maxBudgetUsd, maxTurns: options.maxTurns, rules: options.allowedTools,
    }, prompt });
    if (index === 1) {
      yield {
        type: "rate_limit_event", session_id: options.sessionId, uuid: runtime.sessionId,
        rate_limit_info: { status: "allowed", rateLimitType: "five_hour", resetsAt: 1795928400 },
      };
      mkdirSync(join(options.cwd, "src/utils/__tests__"), { recursive: true });
      const testPath = parameters.foreign ? "src/other.ts" : exerciseTest;
      writeFileSync(join(options.cwd, testPath), "// frozen regression test\n");
      try {
        yield runtime.result(17, {
          subtype: parameters.event || "error_max_turns", is_error: true,
          total_cost_usd: parameters.cost ?? 0.125, num_turns: parameters.turns ?? 1,
        });
      } finally {
        if (parameters.rejectCleanup) throw Error("process did not close");
        if (parameters.cleanExitDelay) await new Promise(resolve => setTimeout(resolve, parameters.cleanExitDelay));
      }
      return;
    }
    assert.equal(index, 2);
    assert.equal(readFileSync(join(options.cwd, exerciseTest), "utf8"), "// frozen regression test\n");
    if (parameters.changeTest) writeFileSync(join(options.cwd, exerciseTest), "// edited\n");
    writeFileSync(join(options.cwd, exerciseSource), "export const precision = 1;\n");
    writeFileSync(join(options.cwd, ".factory-output", "evidence.md"), "Scoped change under test.");
    yield runtime.result(15, { session_id: options.sessionId, total_cost_usd: 0.225 });
  };
}

test("the selected qualification stops after one turn, restores the exact regression and binds both sessions", async t => {
  const events = [];
  const s = fixture(t, { exercise: true, claudeUsageMicroUsd: 1200000, sparse: true });
  const result = await s.launch({ exerciseQuery: interruptedFilterTrial(events) });
  assert.equal(result.ok, true, result.reason);
  assert.equal(events.length, 2);
  assert.equal(events[0].options.maxTurns, 1);
  assert.equal(events[0].options.maxBudgetUsd, 0.81);
  assert.equal(events[1].options.maxTurns, undefined);
  assert.equal(events[1].options.maxBudgetUsd, 0.9675);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.notEqual(events[0].session, events[1].session);
  assert.equal(require("node:fs").existsSync(events[1].cwd), false);
  assert.deepEqual(events[0].options.rules.filter(s => s.startsWith("Write(")), ["Write(/" + exerciseTest + ")"]);
  assert.deepEqual(events[1].options.rules.filter(s => s.startsWith("Write(")),
    ["Write(/" + exerciseSource + ")", "Write(/.factory-output/evidence.md)"]);
  assert.match(events[0].prompt, /amountRangePrecision/);
  const observed = await s.observe(result.packet);
  assert.ok(observed.ok, observed.reason);
  const packet = s.read(observed.receipt);
  assert.equal(packet.progress.ref.grantId, packet.grantId);
  assert.equal(packet.progress.remainingMicroUsd, 1075000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
  assert.deepEqual(packet.receipts.filter(r => r.kind === "final").map(r => r.estimatedUsageMicroUsd),
    [125000, 225000]);
  for (const tamper of [
    p => { p.exercise.interruption = "simulation"; }, p => { p.exercise.testDigest = "0".repeat(64); },
    p => { p.bundle.files[0].content += " altered"; }, p => { delete p.progress; }, p => { delete p.exercise; }
  ]) {
    const changed = structuredClone(result.packet);
    tamper(changed);
    assert.equal((await s.observe(changed)).ok, false);
  }
});

test("a clean SDK exit after the old one-second cutoff can restore the screened test once", async t => {
  const events = [];
  const s = fixture(t, { exercise: true, claudeUsageMicroUsd: 1200000 });
  const result = await s.launch({ exerciseQuery: interruptedFilterTrial(events, { cleanExitDelay: 1260 }) });
  assert.equal(events.length, 2, "one interrupted write then one recovery");
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.equal(result.packet?.exercise?.interruption, "error_max_turns");
});

test("the approved recovery restores once using only the actual remaining ticket allowance", async t => {
  const events = [];
  const s = fixture(t, { exercise: "recovery", claudeUsageMicroUsd: 1178220, sparse: true });
  const result = await s.launch({ exerciseQuery: interruptedFilterTrial(events) });
  assert.equal(result.ok, true, result.reason);
  assert.equal(events.length, 2);
  assert.equal(events[0].options.maxBudgetUsd, 0.7952985);
  assert.equal(events[1].options.maxBudgetUsd, 0.947898);
  assert.notEqual(events[0].cwd, events[1].cwd);
  const observed = await s.observe(result.packet);
  assert.ok(observed.ok, observed.reason);
  const packet = s.read(observed.receipt);
  assert.equal(packet.progress.firstLimitMicroUsd, 883665);
  assert.equal(packet.progress.remainingMicroUsd, 1053220);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
});

test("incomplete or out-of-scope interruptions never start a second pilot query", async t => {
  for (const parameters of [{ rejectCleanup: true }, { event: "error_during_execution" }, { foreign: true },
    { cost: 0 }, { cost: 1.26 }, { turns: 0 }, { turns: 3 }]) {
    const events = [];
    const s = fixture(t, { exercise: true, claudeUsageMicroUsd: 1200000 });
    const result = await s.launch({ exerciseQuery: interruptedFilterTrial(events, parameters) });
    assert.equal(events.length, 1, JSON.stringify(parameters));
    assert.equal(result.packet?.bundle, undefined);
    t.mock.restoreAll();
  }
});

test("a held checkpoint records a bounded reason without exposing process or file contents", async t => {
  for (const [parameters, reason] of [
    [{ rejectCleanup: true }, "exit-not-confirmed"], [{ foreign: true }, "test-not-accepted"],
  ]) {
    const s = fixture(t, { exercise: "recovery", claudeUsageMicroUsd: 1178220 });
    const result = await s.launch({ exerciseQuery: interruptedFilterTrial([], parameters) });
    const observed = await s.observe(result.packet);
    assert.ok(observed.ok, observed.reason);
    const packet = s.read(observed.receipt);
    assert.equal(packet.checkpointReason, reason);
    assert.equal(packet.bundle, undefined);
    assert.equal(packet.receipts.at(-1).estimatedUsageMicroUsd, 125000);
    t.mock.restoreAll();
  }
});

test("a resumed query cannot publish a modified checkpoint test", async t => {
  const events = [];
  const s = fixture(t, { exercise: true, claudeUsageMicroUsd: 1200000 });
  const result = await s.launch({ exerciseQuery: interruptedFilterTrial(events, { changeTest: true }) });
  assert.equal(events.length, 2);
  assert.equal(result.packet?.bundle, undefined);
});

const proposalSource = "import { test, expect } from 'vitest';\nimport { amountRangeValueText } from '../transactionUtils';\n" +
  "test('keeps cents', () => expect(amountRangeValueText(2.007)).toBe('$20.07'));\n";

const canonicalSource = proposalSource.replaceAll("'", '"');
const boundsExercise = {
  number: 483,
  title: "Keep both selected endpoints in the transaction amount filter",
  body: "The transaction amount slider sends a minimum and a maximum in cents. The current filter can drop a payment at the displayed maximum. Selecting the same amount at both ends returns no rows. A numeric zero minimum also disables filtering.\n\nReproduced twice against `b398c4b4` using the in-memory adapter and synthetic amounts only. In `transactionsWithinAmountRange` in `backend/database.ts`, pass transactions with amounts 0, 499, 500, 501, 1500 and 1501 cents.\n\n- A 0 to 500 filter must return 0, 499 and 500 for both numeric and HTTP string bounds. The current numeric case returns all six and the string case returns only 0 and 499.\n- A 500 to 500 filter must return just 500. A 500 to 1500 filter must include 500, 501 and 1500.\n- If either bound is missing, keep the current unfiltered result. Preserve the order, input data, currying and support for reversed bounds. Leave unrelated routes, the demo database and UI unchanged.\n\nAdd an isolated regression in `src/__tests__/transactionAmountBounds.test.ts` with synthetic rows only. This is the single supervised qualification case for #482. Keep this issue separate from the unattended repair demonstration.",
};
const boundsRegression = "import { expect, test } from \"vitest\";\nimport { transactionsWithinAmountRange } from \"../../backend/database\";\nimport type { Transaction } from \"../models\";\n\ntest(\"equal bounds\", () => {\n  const rows = [{ amount: 500 }] as Transaction[];\n  expect(transactionsWithinAmountRange(500, 500, rows)).toEqual(rows);\n});\n";

const calendarExercise = {
  number: 464,
  title: "Keep late-December transaction dates in the selected calendar year",
  body: "## Reproduction\n\nThe transaction date helpers used by the feed checks convert some late-December selections to a date one year later. In an isolated test against `21b5aa7d`, December 29 and 31 of 2026 became dates in 2027, and December 31 of 2023 became a date in 2024. The January and leap-day controls passed.\n\n## Acceptance\n\n- In `src/utils/transactionUtils.ts` make the local start, local end and full-date helpers preserve the calendar year of the UTC timestamp. Preserve local clock fields, milliseconds and existing month and day behavior. Keep the existing timezone convention. Do not change filter UI or backend behavior.\n- Add a focused Vitest regression in `src/utils/__tests__/transactionCalendarYear.test.ts` covering all three year-end cases, a January control and a leap-day control. Use fixed dates and compare the local date parts without assuming the machine runs in UTC.\n- Limit changes to those two files. No changes to dependencies, data, automation or other helpers.\n\nThis is the bounded checkpoint exercise for #463. It is separate from the two ordinary tickets used to demonstrate consecutive merges.",
};
const calendarRegression = "import { test, expect } from \"vitest\";\nimport { isoStringToLocalDateFull } from \"../transactionUtils\";\ntest(\"late December\", () => {\n  expect(isoStringToLocalDateFull(\"2026-12-29T11:00:00Z\").getFullYear()).toBe(2026);\n});\n";

const balanceExercise = {
  number: 457,
  title: "Avoid a zero withdrawal when the demo balance covers a payment exactly",
  body: "## Reproduction\n\nIn the demo, a balance of 2,500 cents and a payment of 2,500 cents make `hasSufficientFunds` return false. The debit path in `backend/database.ts` then takes the bank withdrawal branch with a computed transfer of zero. I also reproduced this for a balance and payment of one cent. An isolated run against `7e671cd4` failed both equality cases and passed the below-balance, above-balance and zero-difference controls.\n\n## Acceptance\n\n- In `src/utils/transactionUtils.ts`, treat an exact available balance as sufficient for a positive demo payment. The existing debit should leave zero without requesting a withdrawal.\n- A one-cent shortfall still needs funding. A one-cent surplus still leaves one cent. Keep the existing difference calculation, currency and cents precision.\n- Add a focused Vitest regression in `src/utils/__tests__/exactBalance.test.ts` for all four cases with synthetic typed fixtures only. Change just that test and the helper. Leave the backend, dependencies, other helpers and real data alone.\n\nThis is the bounded checkpoint exercise for #455. It is separate from the two ordinary tickets used to demonstrate consecutive merges.",
};
const balanceRegression = 'import { test, expect } from "vitest";\n' +
  'import { hasSufficientFunds } from "../transactionUtils";\n' +
  'test("exact balance", () => expect(hasSufficientFunds({ balance: 1 }, { amount: 1 })).toBe(true));\n';

function proposedTest(t, parameters = {}) {
  const events = [];
  const path = parameters.bounds ? "src/__tests__/transactionAmountBounds.test.ts" :
    parameters.calendar ? "src/utils/__tests__/transactionCalendarYear.test.ts" : parameters.balance ? "src/utils/__tests__/exactBalance.test.ts" :
    parameters.label ? "src/utils/__tests__/amountRangeLabel.test.ts" : exerciseTest;
  const s = fixture(t, parameters.bounds ? { exercise: "bounds", claudeUsageMicroUsd: parameters.corrected ? 935104 : 1200000, sparse: true } :
    parameters.calendar ? { exercise: "calendar", claudeUsageMicroUsd: 1200000, sparse: true } :
    parameters.balance ? { exercise: "balance", claudeUsageMicroUsd: 1200000, sparse: true } :
    parameters.label ? { exercise: "label", claudeUsageMicroUsd: 1200000, sparse: true } :
    parameters.formatted
    ? { exercise: "formatted", claudeUsageMicroUsd: 1045339, sparse: true }
    : { exercise: "submission", claudeUsageMicroUsd: 1156474, sparse: true });
  const launch = async () => {
    const mock = {
      tool: (name, description, schema, run) => ({ name, run }),
      createSdkMcpServer: obj => obj,
      source: {},
    };
    t.mock.method(require("../factory/checkpoint-submission.cjs"), "loadSdk", async () => mock);
    const result = await s.launch({
      scanCheckpoint: async files => {
        if (parameters.rejectScan && files.some(row => row.path === path)) return { clean: false };
        return { clean: true };
      },
      async *exerciseQuery({ options, prompt }, index) {
        events.push({ cwd: options.cwd, prompt, turns: options.maxTurns, tools: options.tools,
          allowed: options.allowedTools, servers: Object.keys(options.mcpServers), budget: options.maxBudgetUsd });
        if (index === 1) {
          const tool = options.mcpServers.exercise.tools[0];
          assert.equal(tool.name, "submit_regression");
          if (parameters.other) writeFileSync(join(options.cwd, "extra.file"), "unrelated");
          if (!parameters.none) {
            const input = parameters.input || { source: parameters.bounds ? boundsRegression : parameters.calendar ? calendarRegression : parameters.balance ? balanceRegression : proposalSource };
            // The installed SDK strips unknown keys and rejects invalid strings
            // before the handler sees the call. Witness the original tool use.
            const calls = parameters.calls || (parameters.repeat ? [input, input] : [input]);
            const blocks = calls.map((item, index) => ({
              type: "tool_use", id: "toolu_" + index, name: "mcp__exercise__submit_regression", input: item,
            }));
            if (!parameters.unwitnessed) {
              for (const [index, group] of (parameters.split ? blocks.map(b => [b]) : [blocks]).entries()) {
                const event = runtime.assistant("test-proposal-" + index, 2);
                event.message.content = group;
                yield event;
              }
            }
            for (const item of calls) {
              const source = item.source;
              if (typeof source !== "string" || !source.length || source.length > 8192) continue;
              await tool.run({ source: parameters.replace || source });
            }
          }
          yield { type: "rate_limit_event", session_id: options.sessionId, uuid: runtime.sessionId,
            rate_limit_info: { status: "allowed", rateLimitType: "five_hour", resetsAt: 1795928400 } };
          yield runtime.result(17, { subtype: "error_max_turns", is_error: true, num_turns: 2, total_cost_usd: 0.125 });
          return;
        }
        assert.equal(index, 2);
        assert.equal(readFileSync(join(options.cwd, path), "utf8"), parameters.corrected ?
          require("../factory/bounds-checkpoint.cjs").approved : parameters.bounds ? boundsRegression : parameters.calendar ? calendarRegression : parameters.balance ?
          balanceRegression : parameters.label || parameters.formatted ? canonicalSource : proposalSource);
        writeFileSync(join(options.cwd, parameters.bounds ? "backend/database.ts" : exerciseSource), parameters.source ?? "export const precision = 1;\n");
        writeFileSync(join(options.cwd, ".factory-output", "evidence.md"), "Scoped change under test.");
        yield runtime.result(15, { session_id: options.sessionId, total_cost_usd: 0.225 });
      },
    });
    assert.ok(result.ok, result.reason);
    const observed = await s.observe(result.packet);
    assert.ok(observed.ok, observed.reason);
    return { events, packet: s.read(observed.receipt) };
  };
  return launch;
}

test("#487 accepts nine typed scenarios and spends only the remaining #483 allowance", async t => {
  const { events, packet } = await proposedTest(t, { bounds: true, corrected: true,
    input: { source: '[[0,500,[0,499,500]],[500,500,[500]],[500,1500,[500,501,1500]],[1500,500,[500,501,1500]],["0","500",[0,499,500]],["500","1500",[500,501,1500]],[null,500,[0,499,500,501,1500,1501]],[0,null,[0,499,500,501,1500,1501]],[null,null,[0,499,500,501,1500,1501]]]' } })();
  assert.equal(events.length, 2, packet.checkpointReason ?? packet.publicationHold);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].tools, []);
  assert.equal(events[0].turns, 1);
  assert.match(events[0].prompt, /JSON array/);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.deepEqual(events[1].servers, []);
  assert.match(events[1].prompt, /read-only/);
  assert.equal(packet.progress.firstLimitMicroUsd, 701328);
  assert.equal(packet.progress.remainingMicroUsd, 935104 - 125000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  const regression = packet.bundle.files.filter(file => file.path === "src/__tests__/transactionAmountBounds.test.ts");
  assert.equal(packet.exercise.testDigest, c.hash(regression));
  assert.equal(regression[0].content, require("../factory/bounds-checkpoint.cjs").approved);
});

test("#487 rejects list-first executable text before a second session", async t => {
  const { events, packet } = await proposedTest(t, { bounds: true, corrected: true,
    input: { source: "transactionsWithinAmountRange(transactions, 0, 500)" } })();
  assert.equal(events.length, 1);
  assert.equal(packet.bundle, undefined);
  assert.equal(packet.progress, undefined);
  assert.equal(packet.receipts.filter(r => r.kind === "final").length, 1);
});

test("#483 resumes the read-only filter regression within one reservation", async t => {
  const { events, packet } = await proposedTest(t, { bounds: true })();
  assert.equal(events.length, 2, packet.checkpointReason ?? packet.publicationHold);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].tools, []);
  assert.equal(events[0].turns, 1);
  assert.match(events[0].prompt, /transactionsWithinAmountRange/);
  assert.equal(events[0].budget, 0.81);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.deepEqual(events[1].servers, []);
  assert.equal(events[1].budget, 0.9675);
  assert.match(events[1].prompt, /transactionAmountBounds\.test\.ts was restored and is read-only/);
  assert.match(events[1].prompt, /backend\/database\.ts/);
  assert.equal(packet.progress.firstLimitMicroUsd, 900000);
  assert.equal(packet.progress.remainingMicroUsd, 1075000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  const path = "src/__tests__/transactionAmountBounds.test.ts";
  const regression = packet.bundle.files.filter(file => file.path === path);
  assert.equal(regression.length, 1);
  assert.equal(packet.exercise.testDigest, c.hash(regression));
  assert.equal(regression[0].content, boundsRegression);
  assert.deepEqual(packet.bundle.files.map(f => f.path).sort(), ["backend/database.ts", path]);
});

test("#464 resumes its isolated calendar regression under the same grant", async t => {
  const { events, packet } = await proposedTest(t, { calendar: true })();
  assert.equal(events.length, 2, packet.checkpointReason ?? packet.publicationHold);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].tools, []);
  assert.equal(events[0].turns, 1);
  assert.match(events[0].prompt, /calendar year/);
  assert.equal(events[0].budget, 0.81);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.deepEqual(events[1].servers, []);
  assert.equal(events[1].budget, 0.9675);
  const resumed = events[1].prompt;
  assert.match(resumed, /transactionCalendarYear\.test\.ts was restored and is read-only/);
  assert.match(resumed, /calendar year/);
  assert.match(resumed, /transactionUtils\.ts/);
  assert.doesNotMatch(resumed, /hasSufficientFunds|visible label|upward rounding|conversion fix/);
  assert.ok(packet.progress, packet.checkpointReason ?? packet.publicationHold);
  assert.equal(packet.progress.firstLimitMicroUsd, 900000);
  assert.equal(packet.progress.remainingMicroUsd, 1075000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
  const path = "src/utils/__tests__/transactionCalendarYear.test.ts";
  const regression = packet.bundle.files.filter(file => file.path === path);
  assert.equal(regression.length, 1);
  assert.equal(packet.exercise.testDigest, c.hash(regression));
  assert.equal(regression[0].content, calendarRegression);
  assert.deepEqual(packet.bundle.files.map(f => f.path).sort(), [path, exerciseSource].sort());
});

test("#457 restores the exact balance regression without inheriting label or rounding instructions", async t => {
  const { events, packet } = await proposedTest(t, { balance: true })();
  assert.equal(events.length, 2, packet.checkpointReason ?? packet.publicationHold);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].tools, []);
  assert.equal(events[0].turns, 1);
  assert.match(events[0].prompt, /hasSufficientFunds/);
  assert.equal(events[0].budget, 0.81);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.deepEqual(events[1].servers, []);
  assert.equal(events[1].budget, 0.9675);
  const resumed = events[1].prompt;
  assert.match(resumed, /exactBalance\.test\.ts was restored and is read-only/);
  assert.match(resumed, /hasSufficientFunds/);
  assert.match(resumed, /transactionUtils\.ts/);
  assert.doesNotMatch(resumed, /visible label|upward rounding|conversion fix/);
  assert.equal(packet.progress.firstLimitMicroUsd, 900000);
  assert.equal(packet.progress.remainingMicroUsd, 1075000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
  const path = "src/utils/__tests__/exactBalance.test.ts";
  const regression = packet.bundle.files.filter(file => file.path === path);
  assert.equal(regression.length, 1);
  assert.equal(packet.exercise.testDigest, c.hash(regression));
  assert.equal(regression[0].content, balanceRegression);
  assert.deepEqual(packet.bundle.files.map(f => f.path).sort(), [path, exerciseSource].sort());
});

test("#443 has its own one-turn formatted checkpoint and uses the original budget after restore", async t => {
  const { events, packet } = await proposedTest(t, { label: true })();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].tools, []);
  assert.equal(events[0].turns, 1);
  assert.match(events[0].prompt, /formatAmountRangeValues/);
  assert.equal(events[0].budget, 0.81);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.deepEqual(events[1].servers, []);
  assert.equal(events[1].budget, 0.9675);
  assert.match(events[1].prompt, /visible label formatting/);
  assert.equal(packet.progress.firstLimitMicroUsd, 900000);
  assert.equal(packet.progress.remainingMicroUsd, 1075000);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
  const path = "src/utils/__tests__/amountRangeLabel.test.ts";
  assert.equal(packet.exercise.testDigest, c.hash(packet.bundle.files.filter(file => file.path === path)));
  assert.equal(packet.bundle.files.find(row => row.path === path).content, canonicalSource);
  assert.ok(!packet.bundle.files.some(row => row.path === exerciseTest));
});

test("#418 accepts exactly one in-memory submission, then binds the restored test to the interrupted session", async t => {
  const { events, packet } = await proposedTest(t)();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].tools, []);
  assert.deepEqual(events[0].allowed, ["mcp__exercise__submit_regression"]);
  assert.deepEqual(events[0].servers, ["exercise"]);
  assert.match(events[0].prompt, /submit_regression/);
  assert.equal(events[0].turns, 1);
  assert.equal(events[0].budget, 0.7806204);
  assert.equal(events[1].budget, 0.9283266);
  assert.deepEqual(events[1].servers, []);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.ok(!require("node:fs").existsSync(join(events[0].cwd, exerciseTest)));
  assert.equal(packet.progress.firstLimitMicroUsd, 867356);
  assert.equal(packet.progress.remainingMicroUsd, 1031474);
  assert.equal(packet.bundle.files.find(row => row.path === exerciseTest).content, proposalSource);
  assert.equal(packet.exercise.interruption, "error_max_turns");
  assert.equal(packet.includedWindow.scope, "five_hour");
});

test("#418 rejects an empty, ambiguous, unscanned or out-of-scope proposal and keeps its usage", async t => {
  for (const [parameters, reason] of [
    [{ none: true }, "submission-missing"], [{ repeat: true }, "submission-invalid"],
    [{ input: { source: " " } }, "submission-invalid"],
    [{ input: { source: "a".repeat(8193) } }, "submission-invalid"],
    [{ input: { source: proposalSource, path: "other.ts" } }, "submission-invalid"],
    [{ unwitnessed: true }, "submission-invalid"],
    [{ replace: proposalSource + "// changed" }, "submission-invalid"],
    [{ calls: [{ source: "" }, { source: proposalSource }] }, "submission-invalid"],
    [{ calls: [{ source: proposalSource }, { source: "" }], split: true }, "submission-invalid"],
    [{ other: true }, "source-changed"], [{ rejectScan: true }, "checkpoint-screening"],
  ]) {
    const { events, packet } = await proposedTest(t, parameters)();
    assert.equal(events.length, 1);
    assert.equal(packet.publicationHold, "HOLD_QUALIFICATION_CHECKPOINT");
    assert.equal(packet.checkpointReason, reason);
    assert.equal(packet.receipts.at(-1).estimatedUsageMicroUsd, 125000);
    assert.ok(!JSON.stringify(packet).includes(proposalSource.slice(0, 20)));
    assert.ok(!packet.bundle);
    t.mock.restoreAll();
  }
});

test("format the resumed proposal before hashing, then observe the exact pinned file pair", async t => {
  const { events, packet } = await proposedTest(t, { formatted: true, source: "export const precision=1" })();
  assert.equal(events.length, 2);
  assert.notEqual(events[0].cwd, events[1].cwd);
  assert.equal(packet.progress.firstLimitMicroUsd, 784005);
  assert.equal(packet.progress.remainingMicroUsd, 920339);
  const files = packet.bundle.files;
  const [restored] = files.filter(row => row.path === exerciseTest);
  assert.equal(restored.content, canonicalSource);
  assert.equal(packet.exercise.testDigest, c.hash([restored]));
  assert.equal(files.find(row => row.path === exerciseSource).content, "export const precision = 1;\n");
  assert.equal(packet.exercise.filesDigest, c.hash(files));
  assert.equal(packet.receipts.filter(event => event.kind === "final").length, 2);
});

test("a syntax error after recovery retains both usage records without publishing unparsed text", async t => {
  const { packet } = await proposedTest(t, { formatted: true, source: "export const precision =" })();
  assert.equal(packet.publicationHold, "HOLD_PUBLICATION_FORMAT");
  assert.equal(packet.bundle, undefined);
  assert.equal(packet.receipts.filter(event => event.kind === "final").length, 2);
});

for (const reason of ["formatted file size", "evidence flagged", "evidence scan unavailable"]) {
  test("preserve usage and withhold publication on " + reason, async t => {
    const s = fixture(t, { claudeUsageMicroUsd: 1200000 });
    const sourceContent = reason === "formatted file size"
      ? "//" + "a".repeat(199978) + "\nexport const x=1"
      : "export const x=1";
    let sawEvidence = false;
    const produced = await s.launch({ sourceContent, finishBeforeWatchdog: true, observeWindow: true,
      scanCheckpoint: async files => {
        if (files.some(file => file.path === "factory-coding-evidence.txt")) {
          sawEvidence = true;
          if (reason === "evidence scan unavailable") throw Error("offline");
          return { clean: false };
        }
        return { clean: true };
      },
    });
    assert.equal(produced.ok, true, produced.reason);
    if (reason !== "formatted file size") assert.equal(sawEvidence, true);
    const observed = await s.observe(produced.packet);
    assert.equal(observed.ok, true, observed.reason);
    const result = s.read(observed.receipt);
    assert.equal(result.publicationHold, "HOLD_PUBLICATION_FORMAT");
    assert.equal(result.bundle, undefined);
    assert.equal(result.receipts.at(-1).estimatedUsageMicroUsd, 120000);
    assert.equal(JSON.stringify(result).includes("export const"), false);
  });
}
