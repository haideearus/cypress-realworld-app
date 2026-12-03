const assert = require("node:assert/strict");
const test = require("node:test");
const { join } = require("node:path");
const { mkdtempSync, rmSync, mkdirSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");
const c = require("../factory/lifecycle-contract.cjs");
const runtime = require("./helpers/runtime-fixture.cjs");

test("the ordinary coding worker witnesses a screened patch and its exact included usage", async (t) => {
  const {
    runTicketCode,
    encodeCodeReceipt,
    readCodeReceipt,
  } = require("../factory/stage-ticket-code.cjs");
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
    calls = 0;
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
        assert.match(name, /\/actions\/runs\/50\/attempts\/1\/jobs\?/);
        const roster = [job("stage", 60, 0, observing ? 3000 : null)];
        if (observing) roster.push(job("observe", 61, 4000));
        return { total_count: roster.length, jobs: roster };
      },
    },
    transport: {
      async authorize() {
        return {
          ok: true,
          lifecycleId: lifecycle.id,
          phase: "code",
          grantId: "code-f44",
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
  const admitted = await runTicketCode({ ...args, env, mode: "code-evidence" });
  assert.equal(admitted.ok, true, admitted.reason);
  assert.equal(calls, 0);
  const produced = await runTicketCode({
    ...args,
    env: { ...env, CLAUDE_CODE_OAUTH_TOKEN },
    mode: "code",
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(calls, 1);
  observing = true;
  time = baseTime + 5000;
  const observe = {
    ...args,
    env: { ...env, GITHUB_JOB: "observe" },
    mode: "observe-code",
    prior: JSON.stringify(produced.packet),
  };
  const witness = await runTicketCode(observe);
  assert.equal(witness.ok, true, witness.reason);
  const bad = { ...produced.packet, jobId: "62" };
  assert.equal((await runTicketCode({ ...observe, prior: JSON.stringify(bad) })).ok, false);
  assert.equal(
    (await runTicketCode({ ...observe, env: { ...observe.env, CLAUDE_CODE_OAUTH_TOKEN } })).ok,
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
