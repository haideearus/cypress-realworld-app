const assert = require("node:assert/strict");
const test = require("node:test");
const { join } = require("node:path");
const { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");
const { gunzipSync } = require("node:zlib");
const c = require("../factory/lifecycle-contract.cjs");
const runtime = require("./helpers/runtime-fixture.cjs");
const { runTicketCode, encodeCodeReceipt, readCodeReceipt } = require("../factory/stage-ticket-code.cjs");

function prepareCodingWorker(t) {
  const { criteriaHash } = require("../factory/controller.cjs");
  const { boundStageFingerprint } = require("../factory/stage-dispatch-contract.cjs");
  const root = mkdtempSync(join(tmpdir(), "factory-code-fixture-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "sample.ts"), "export const value = 0;\n");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "base"
  );
  const head = git("rev-parse", "HEAD");
  const issue = {
    number: 44,
    state: "open",
    created_at: "2026-11-29T04:00:00Z",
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
    policyId: c.hash("fixture ticket budget"),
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
  const baseTime = Date.parse("2026-11-29T04:00:00Z");
  const iso = (offset) => new Date(baseTime + offset).toISOString();
  let time = baseTime + 1000,
    observing = false,
    start = 0,
    calls = 0;
  const job = (name, id, start, end = null) => ({
    name,
    id,
    run_id: Number(run.runId),
    run_attempt: 1,
    head_sha: head,
    status: end ? "completed" : "in_progress",
    conclusion: end ? "success" : null,
    started_at: iso(start),
    completed_at: end && iso(end),
  });
  const cost = runtime.cost();
  const args = {
    now: () => time,
    services: cost.services,
    inputs: {},
    scan: async () => ({ clean: true }),
    store: { read: async () => snapshot, load: async () => ({ lifecycle }) },
    api: {
      async request(method, name) {
        assert.equal(method, "GET");
        if (name.endsWith("/issues/44")) return issue;
        if (name.endsWith("/git/ref/heads/main")) return { object: { sha: head } };
        assert.ok(name.includes(`/actions/runs/${run.runId}/attempts/1/jobs?`));
        const roster = [job("stage", 60, start, observing ? start + 3000 : null)];
        if (observing) roster.push(job("observe", 61, start + 4000));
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
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query({ options }) {
        calls++;
        assert.equal(options.env.GH_TOKEN, undefined);
        assert.equal(
          (await options.canUseTool("Write", { file_path: ".github/workflows/a.yml" })).behavior,
          "deny"
        );
        assert.equal(
          (await options.canUseTool("Read", { file_path: "../credentials" })).behavior,
          "deny"
        );
        assert.equal(
          (await options.canUseTool("Read", { file_path: ".git/config" })).behavior,
          "deny"
        );
        assert.equal(
          (await options.canUseTool("Read", { file_path: ".factory-input/context.json" })).behavior,
          "allow"
        );
        writeFileSync(join(options.cwd, "src", "sample.ts"), "export const value = 1;\n");
        writeFileSync(join(options.cwd, "src", "sample.test.ts"), "// fixture regression\n");
        writeFileSync(
          join(options.cwd, ".factory-output", "evidence.md"),
          "Updated value calculation for the accepted contract."
        );
        yield runtime.result(19);
      },
    },
  };
  const { CLAUDE_CODE_OAUTH_TOKEN, ...withoutOauth } = cost.env;
  const env = { ...withoutOauth, GITHUB_JOB: "stage", GITHUB_WORKSPACE: root };
  return {
    args, env, oauth: CLAUDE_CODE_OAUTH_TOKEN, lifecycle, grant, snapshot, iso, git,
    calls: () => calls,
    observe(prior) {
      observing = true;
      time = baseTime + start + 5000;
      return { ...args, env: { ...env, GITHUB_JOB: "observe" }, mode: "observe-code", prior };
    },
    startNextAttempt(offset) {
      start = offset;
      observing = false;
      time = baseTime + offset + 1000;
      const { requestKey: previous } = run;
      Object.assign(run, { runId: "51", requestKey: "code-f44-replay" });
      delete lifecycle.runnerBudget.grants[previous];
      lifecycle.runnerBudget.grants[run.requestKey] = grant;
      snapshot.state.activeTickets[lifecycle.id] = { grantId: run.requestKey };
      snapshot.state.lifecycleIndex[lifecycle.id].digest = c.hash(lifecycle);
    },
  };
}

test("the ordinary coding worker witnesses a screened patch and its exact included usage", async (t) => {
  const { args, env, oauth, lifecycle, grant, snapshot, iso, calls, observe: observeAfterCode } =
    prepareCodingWorker(t);
  const admitted = await runTicketCode({ ...args, env, mode: "code-evidence" });
  assert.equal(admitted.ok, true, admitted.reason);
  assert.equal(calls(), 0);
  const produced = await runTicketCode({
    ...args,
    env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: oauth },
    mode: "code",
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(calls(), 1);
  const observe = observeAfterCode(JSON.stringify(produced.packet));
  const witness = await runTicketCode(observe);
  assert.equal(witness.ok, true, witness.reason);
  const bad = { ...produced.packet, jobId: "62" };
  assert.equal((await runTicketCode({ ...observe, prior: JSON.stringify(bad) })).ok, false);
  assert.equal(
    (await runTicketCode({ ...observe, env: { ...observe.env, CLAUDE_CODE_OAUTH_TOKEN: oauth } })).ok,
    false
  );
  const log = encodeCodeReceipt(witness.receipt);
  const completion = {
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
          completedAt: iso(3000),
        },
        { key: "observe", jobId: "61", conclusion: "success" },
      ],
    },
  };
  assert.equal(readCodeReceipt({ ...completion, log }).receipts.at(-1).values.inputTokens, 19);
  assert.equal(readCodeReceipt({ ...completion, log: log + "\n" + log }), null);
  snapshot.state.stopped = true;
  assert.equal((await runTicketCode(observe)).reason, "FACTORY_STOPPED");
});

test("seed validation gives Claude the reserved job time before cleanup", async (t) => {
  const { args, env, oauth, lifecycle, snapshot } = prepareCodingWorker(t);
  const seed = require("../factory/seeded-ticket-code.cjs");
  t.mock.method(seed, "seedFor", () => true);
  t.mock.method(seed, "applySeed", () => "a synthetic test patch");
  t.mock.method(seed, "hasSeedRunway", () => true);
  snapshot.state.activeTickets[lifecycle.id].dispatch = { nonce: "d".repeat(64) };
  const initialTime = args.now();
  let time = initialTime;
  let budget;
  const produced = await runTicketCode({
    ...args,
    now: () => time,
    env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: oauth },
    mode: "code",
    runtimeOptions: {
      ...args.runtimeOptions,
      capability: runtime.capability({ cleanupReserveMs: 300999 }),
      elapsedNow: () => time - initialTime,
      deadlineTimer(_onTimeout, ms) {
        budget = ms;
        return () => { time += 15000; };
      },
      async *query() {
        time += 590000;
        yield runtime.result(19);
      },
    },
  });
  assert.equal(budget, 597002, produced.reason);
  assert.equal(produced.ok, true, produced.reason);
  const result = JSON.parse(gunzipSync(Buffer.from(produced.packet.payload, "base64")));
  assert.equal(result.runnerTimeout, undefined);
  assert.equal(result.publicationHold, seed.seedHold);
  assert.equal(result.receipts.at(-1).values.inputTokens, 19);
});

test("a coding worker interruption emits only partial usage and a fresh worker replays the accepted base", async (t) => {
  const { args, env, oauth, lifecycle, iso, git, observe, startNextAttempt } = prepareCodingWorker(t);
  const dirty = "unfinished private fixture patch";
  const reset = 3600000;
  const produce = (workspace, runtimeOptions) => runTicketCode({
    ...args,
    mode: "code",
    env: { ...env, GITHUB_WORKSPACE: workspace, CLAUDE_CODE_OAUTH_TOKEN: oauth },
    runtimeOptions: { ...args.runtimeOptions, ...runtimeOptions },
  });
  const interrupted = await produce(env.GITHUB_WORKSPACE, {
    async *query({ options }) {
      writeFileSync(join(options.cwd, "src", "sample.ts"), dirty);
      yield runtime.assistant("before-coding-quota", 19);
      yield {
        type: "rate_limit_event", session_id: runtime.sessionId,
        rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: Date.parse(iso(reset)) / 1000 },
      };
    },
  });
  assert.equal(interrupted.ok, true, interrupted.reason);
  assert.deepEqual(interrupted.packet.providerWait, {
    scope: "seven_day", source: "subscription-rate-limit", observedAt: iso(1000), resetAt: iso(reset),
  });
  assert.equal(interrupted.packet.bundle, undefined);
  assert.equal(interrupted.packet.receipts.length, 1);
  assert.equal(interrupted.packet.receipts[0].values.inputTokens, 19);
  assert.equal(JSON.stringify(interrupted.packet).includes(dirty), false);
  assert.equal(readFileSync(join(env.GITHUB_WORKSPACE, "src", "sample.ts"), "utf8"), dirty);
  const witnessed = await runTicketCode(observe(JSON.stringify(interrupted.packet)));
  assert.equal(witnessed.ok, true, witnessed.reason);
  assert.equal(witnessed.receipt.observerJobId, "61");
  const forged = structuredClone(interrupted.packet);
  forged.receipts[0].kind = "final";
  assert.equal((await runTicketCode(observe(JSON.stringify(forged)))).reason, "HOLD_ORDINARY_CODE_RESULT");

  startNextAttempt(reset);
  const replayQuery = async function* ({ options }) {
    assert.equal(options.resume, undefined);
    assert.equal(readFileSync(join(options.cwd, "src", "sample.ts"), "utf8").trim(), "export const value = 0;");
    assert.equal(existsSync(join(options.cwd, ".factory-output", "evidence.md")), false);
    writeFileSync(join(options.cwd, "src", "sample.ts"), "export const value = 1;\n");
    writeFileSync(join(options.cwd, ".factory-output", "evidence.md"), "Verified the accepted arithmetic contract.");
    yield { ...runtime.result(11), session_id: options.sessionId };
  };
  assert.equal((await produce(env.GITHUB_WORKSPACE, { query: replayQuery })).reason, "HOLD_ORDINARY_CODE_EVIDENCE");
  const fresh = mkdtempSync(join(tmpdir(), "factory-code-replay-"));
  t.after(() => rmSync(fresh, { force: true, recursive: true }));
  git("clone", "-q", "--no-hardlinks", env.GITHUB_WORKSPACE, fresh);
  const recovered = await produce(fresh, {
    query: replayQuery,
    sessionIdFactory: () => "04d9b21a-db20-4720-95c3-6037ecaa7f4e",
  });
  assert.equal(recovered.ok, true, recovered.reason);
  assert.equal(recovered.packet.grantId, "code-f44-replay");
  assert.equal(recovered.packet.runId, "51");
  assert.equal(recovered.packet.bundle.base, lifecycle.head);
  assert.equal(recovered.packet.bundle.files[0].content.trim(), "export const value = 1;");
  assert.equal(recovered.packet.receipts.at(-1).values.inputTokens, 11);
});
