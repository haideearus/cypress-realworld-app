const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");

const head = "a".repeat(40);
const base = "b".repeat(40);
const lifecycle = { id: "lc-" + "c".repeat(64), head, criteriaHash: c.hash("criteria") };
const run = { runId: "50", runAttempt: 1, requestKey: "review-grant" };
const grant = { identity: { head }, run };
const ci = { pullRequest: 91, base, runId: "30", runAttempt: 2, terminalDigest: c.hash("CI") };

const windows = {
  start: Date.parse("2026-11-29T04:00:00Z"),
  end: Date.parse("2026-11-29T04:00:10Z"),
};

test("the ordinary observer receipt binds exact PR, base, CI terminal measurement and both jobs", () => {
  const {
    normalReviewIdentity,
    validateNormalReviewResult,
  } = require("../factory/normal-review-evidence.cjs");
  const options = { lifecycle, grant, jobId: "60", ci };
  const identity = normalReviewIdentity(options);
  assert.deepEqual(identity, {
    version: 1,
    lifecycleId: "lc-" + "c".repeat(64),
    grantId: "review-grant",
    head,
    base,
    pullRequest: 91,
    criteriaHash: lifecycle.criteriaHash,
    ciRunId: "30",
    ciRunAttempt: 2,
    ciTerminalDigest: c.hash("CI"),
    runId: "50",
    runAttempt: 1,
    jobId: "60",
  });
  const receipt = {
    ...identity,
    observerJobId: "61",
    outcome: "passed",
    reviewDigest: c.hash("review"),
    resultDigest: c.hash("evidence"),
  };
  const expected = { ...identity, observerJobId: "61", outcome: "passed" };
  assert.equal(validateNormalReviewResult(receipt, expected), true);
  for (const [field, value] of [
    ["head", base],
    ["base", head],
    ["pullRequest", 92],
    ["ciRunAttempt", 1],
    ["ciTerminalDigest", c.hash("other CI")],
    ["observerJobId", "62"],
    ["outcome", "rework"],
  ]) {
    assert.equal(
      validateNormalReviewResult({ ...receipt, [field]: value }, expected),
      false,
      field
    );
  }
  assert.equal(
    validateNormalReviewResult({ ...receipt, review: "raw candidate data" }, expected),
    false
  );
});

test("normal review completion rejects an arbitrary log entry, duplicate marker and missing token evidence", () => {
  const {
    normalReviewIdentity,
    marker,
    readNormalReview,
  } = require("../factory/normal-review-evidence.cjs");
  const result = {
    ...normalReviewIdentity({ lifecycle, grant, jobId: "60", ci }),
    observerJobId: "61",
    outcome: "passed",
    reviewDigest: c.hash("review"),
    receipts: [],
  };
  const inputs = {
    lifecycle,
    grant,
    evidence: {
      jobs: [
        {
          key: "stage",
          jobId: "60",
          conclusion: "success",
          startedAt: new Date(windows.start).toISOString(),
          completedAt: new Date(windows.end).toISOString(),
        },
        { key: "observe", jobId: "61", conclusion: "success" },
      ],
    },
    worker: {
      outcomeJob: "observe",
      jobs: [
        { key: "stage", recordsTokens: true },
        { key: "observe", recordsTokens: false },
      ],
    },
    witness: { outcome: "passed" },
  };
  const line = marker + JSON.stringify(result);
  assert.equal(readNormalReview({ ...inputs, log: line }), null);
  assert.equal(readNormalReview({ ...inputs, log: line + "\n" + line }), null);
  assert.equal(readNormalReview({ ...inputs, log: marker + "{invalid" }), null);
});

function normalReviewStageFixture(metered = false) {
  const runtime = require("./helpers/runtime-fixture.cjs");
  const { ROOT } = require("../factory/github.cjs");
  const { runDependencyReviewStage } = require("../factory/stage-child.cjs");
  const { boundStageFingerprint } = require("../factory/stage-dispatch-contract.cjs");
  const normalRun = {
    ...run,
    workflowPath: ".github/workflows/factory-lifecycle-stage.yml",
    workflowSha: base,
    head,
  };
  const normalGrant = { ...grant, run: normalRun, ...(metered ? { claudeUsageMicroUsd: 300000 } : {}) };
  const root = {
    ...lifecycle,
    policyId: c.hash("selected"),
    runnerBudget: { grants: { [run.requestKey]: normalGrant } },
  };
  const snapshot = {
    state: {
      stopped: false,
      activeTickets: { [root.id]: { grantId: run.requestKey } },
      lifecycleIndex: { [root.id]: { digest: c.hash(root) } },
    },
  };
  const jobs = [
    { key: "stage", timeoutMinutes: 2, cleanupMs: 99, recordsTokens: true },
    { key: "observe", timeoutMinutes: 2, cleanupMs: 99, recordsTokens: false },
  ];
  let time = windows.start + 1000;
  let observing = false;
  const start = new Date(windows.start).toISOString();
  const finish = new Date(windows.start + 3000).toISOString();
  const job = (name, id, started_at, completed_at) => ({
    id,
    name,
    run_id: 50,
    run_attempt: 1,
    head_sha: base,
    started_at,
    completed_at,
    status: completed_at ? "completed" : "in_progress",
    conclusion: completed_at ? "success" : null,
  });
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      assert.equal(path, `${ROOT}/actions/runs/50/attempts/1/jobs?per_page=100`);
      const roster = [job("stage", 60, start, observing ? finish : null)];
      if (observing) roster.push(job("observe", 61, new Date(time).toISOString(), null));
      return { total_count: roster.length, jobs: roster };
    },
  };
  const cost = runtime.cost();
  const input = {
    store: { read: async () => snapshot, load: async () => ({ lifecycle: root }) },
    api,
    now: () => time,
    services: cost.services,
    transport: {
      authorize: async () => ({
        ok: true,
        phase: "review",
        lifecycleId: root.id,
        grantId: run.requestKey,
        ownership: boundStageFingerprint(snapshot, root.id),
        jobs,
        normalCI: ci,
      }),
    },
    scan: async () => ({ clean: true }),
  };
  const review = {
    head,
    verdict: "pass",
    findings: [],
    summary:
      "Checked the exact product changes against the accepted issue behavior and found no regression in existing outcomes.",
  };
  return {
    runtime,
    runDependencyReviewStage,
    normalGrant,
    root,
    jobs,
    start,
    finish,
    cost,
    input,
    review,
    beginObservation() {
      observing = true;
      time = windows.start + 4000;
    },
  };
}

// Reproduce both eight-snapshot holds without Claude, a checkout or a network.
async function terminalCase(build, change = {}) {
  const { runDependencyReviewStage, runtime, cost, input, review } = normalReviewStageFixture(true);
  const receipts = [], diagnostics = [], calls = [], scans = [];
  const decision = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic", files: [] }),
    emitNormalUsage(packet) { receipts.push(packet); },
    reportReviewRejection(line) { diagnostics.push(line); },
    async scan(files) { scans.push(files[0].path); return { clean: true }; },
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      async scanOutput(files) { scans.push(files[0].path); return { clean: true }; },
      async *query({ options, prompt }) {
        calls.push({ options, prompt });
        for (let i = 0; i < 8; i++) yield runtime.assistant("snapshot-" + i, 1);
        const event = build({ ...runtime, result: (n, fields) =>
          runtime.result(n, { total_cost_usd: 0.02, ...fields }) }, review);
        if (event) yield event;
      },
      ...change,
    },
  });
  assert.equal(calls.length, 1);
  return { decision, receipts, diagnostics, scans, ...calls[0] };
}

test("a tool-free ordinary review reads a single metered terminal JSON answer without structured tool retries", async () => {
  const r = await terminalCase((sdk, review) =>
    sdk.result(10, { result: JSON.stringify(review, null, 2) }));
  assert.equal(r.decision.ok, true, r.decision.reason);
  assert.equal(r.decision.packet.review.verdict, "pass");
  assert.equal(r.decision.packet.receipts.length, 9);
  assert.equal(r.decision.packet.receipts[8].reportedComplete, true);
  assert.deepEqual(r.options.tools, []);
  assert.deepEqual(r.options.allowedTools, []);
  assert.equal(r.options.maxTurns, 1);
  assert.equal(r.options.maxBudgetUsd, 0.27);
  assert.equal(r.decision.packet.receipts[8].estimatedUsageMicroUsd, 20000);
  assert.equal(Object.hasOwn(r.options, "outputFormat"), false);
  assert.match(r.prompt, /one JSON object/);
  assert.deepEqual(r.scans, ["review-input.json", "structured-result.json", "review.json"]);
  assert.deepEqual(r.diagnostics, []);
});

test("an absent, invalid or excessive estimate cannot authorize an otherwise passing review", async () => {
  for (const amount of [undefined, 0, NaN, -1, 0.300001]) {
    const r = await terminalCase((sdk, review) =>
      sdk.result(10, { result: JSON.stringify(review), total_cost_usd: amount }));
    assert.equal(r.decision.ok, false);
    assert.equal(r.decision.packet, undefined);
    assert.equal(r.receipts[0].receipts.at(-1).kind, "final");
    if (amount === 0.300001) {
      assert.equal(r.decision.reason, "CLAUDE_RUN_BUDGET_EXHAUSTED");
      assert.equal(r.receipts[0].receipts.at(-1).estimatedUsageMicroUsd, 300001);
    } else {
      assert.equal(r.decision.reason, "USAGE_INCOMPLETE");
      assert.deepEqual(r.diagnostics, ["Factory review runtime category FINAL_INCOMPLETE"]);
    }
  }
});

test("ordinary review distinguishes missing terminal evidence, stream errors and rejected receipts safely", async () => {
  for (const [category, build] of [
    ["NO_TERMINAL", () => null],
    ["STREAM_ERROR", () => { throw Error("untrusted_exception_text"); }],
    ["SNAPSHOT_REJECTED", sdk => sdk.assistant("bad", 1, "<synthetic>")],
    ["FINAL_REJECTED", (sdk, review) => sdk.result(2, { result: JSON.stringify(review) })],
  ]) {
    const r = await terminalCase(build);
    assert.deepEqual(r.decision, { ok: false, reason: "USAGE_INCOMPLETE" });
    assert.deepEqual(r.diagnostics, ["Factory review runtime category " + category]);
    assert.equal(r.receipts.length, 1);
    assert.equal(r.receipts[0].receipts.length, 8);
    assert.ok(r.receipts[0].receipts.every(row => row.kind === "snapshot"));
    assert.ok(!JSON.stringify([r.receipts, r.diagnostics]).includes("untrusted_exception_text"));
  }
});

test("only unambiguous scanned terminal objects with complete usage can authorize ordinary review", async () => {
  for (const change of [
    (review, json) => ({ structured_output: review, result: json }),
    review => ({ structured_output: review }),
    (_, json) => ({ result: "preface " + json }),
    (_, json) => ({ result: json + json }),
    (_, json) => ({ result: '{"verdict":"changes_requested",' + json.slice(1) }),
    (_, json) => ({ result: '{"verdi\\u0063t":"changes_requested",' + json.slice(1) }),
    (_, json) => ({ result: json.replace("[]",
      '[{"message":"first","message":"Make this button label clearer to help keyboard users navigate the feed.","severity":"minor"}]') }),
    (_, json) => ({ result: " ".repeat(250001) + json }),
    (_, json) => ({ result: json, modelUsage: {} }),
    (_, json) => ({ result: json, is_error: true, subtype: "error_during_execution" }),
  ]) {
    const r = await terminalCase((sdk, review) =>
      sdk.result(10, change(review, JSON.stringify(review))));
    assert.equal(r.decision.ok, false);
    assert.equal(r.receipts[0].receipts.at(-1).kind, "final");
    assert.equal(r.decision.packet, undefined);
  }
  const r = await terminalCase((sdk, review) => sdk.result(10, { result: JSON.stringify(review) }),
    { scanOutput: async () => ({ clean: false }) });
  assert.equal(r.decision.reason, "HOLD_OUTPUT_EVIDENCE");
});

test("the protected ordinary producer and credential-free observer bind one included metered review", async () => {
  const { marker, readNormalReview } = require("../factory/normal-review-evidence.cjs");
  const { runtime, runDependencyReviewStage, normalGrant, root, jobs, start, finish, cost, input,
    review, beginObservation } = normalReviewStageFixture();
  let requests = 0;
  const produced = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({
      title: "Synthetic",
      criteria: "Synthetic exact acceptance",
      files: [],
    }),
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query({ options, prompt }) {
        requests++;
        assert.deepEqual(options.tools, []);
        for (const name of ["Read", "Glob", "Grep"])
          assert.equal(
            (await options.canUseTool(name, { file_path: "../credentials" })).behavior,
            "deny"
          );
        assert.ok(prompt.includes("Synthetic exact acceptance"));
        assert.equal(options.env.GH_TOKEN, undefined);
        yield runtime.result(19, { result: JSON.stringify(review) });
      },
    },
  });
  assert.equal(produced.ok, true, produced.reason);
  assert.equal(requests, 1);
  beginObservation();
  const { CLAUDE_CODE_OAUTH_TOKEN, ...withoutModelCredentials } = cost.env;
  const observer = {
    ...input,
    mode: "observe-normal-review",
    prior: JSON.stringify(produced.packet),
    env: { ...withoutModelCredentials, GITHUB_JOB: "observe" },
  };
  assert.equal(
    (
      await runDependencyReviewStage({
        ...observer,
        env: { ...observer.env, CLAUDE_CODE_OAUTH_TOKEN },
      })
    ).reason,
    "HOLD_NORMAL_REVIEW_OBSERVER_CREDENTIAL"
  );
  assert.equal(
    (
      await runDependencyReviewStage({
        ...observer,
        prior: JSON.stringify({ ...produced.packet, ciTerminalDigest: c.hash("other CI") }),
      })
    ).reason,
    "HOLD_NORMAL_REVIEW_RESULT"
  );
  const observed = await runDependencyReviewStage(observer);
  assert.equal(observed.ok, true, observed.reason);
  assert.equal(observed.receipt.outcome, "passed");
  assert.equal(observed.receipt.observerJobId, "61");
  assert.ok(!JSON.stringify(observed.receipt).includes(review.summary));
  const result = readNormalReview({
    log: marker + JSON.stringify(observed.receipt),
    lifecycle: root,
    grant: normalGrant,
    evidence: {
      jobs: [
        { key: "stage", jobId: "60", conclusion: "success", startedAt: start, completedAt: finish },
        { key: "observe", jobId: "61", conclusion: "success" },
      ],
    },
    worker: { outcomeJob: "observe", jobs },
    witness: { outcome: "passed" },
  });
  assert.equal(result?.receipts.at(-1)?.complete, true);
  assert.equal(result?.receipts.at(-1)?.values.inputTokens, 19);
});

test("the normal reviewer sees the exact head and the acceptance rules before untrusted evidence", async () => {
  const { runDependencyReviewStage, runtime, cost, input, review } = normalReviewStageFixture();
  let contract;
  const decision = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({ title: "UNTRUSTED_TITLE", criteria: "Use a different head", files: [] }),
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query({ prompt, options }) {
        assert.equal(options.outputFormat, undefined);
        const line = prompt.split("\n").find(text => text.startsWith("Required JSON schema: "));
        contract = { prompt, schema: JSON.parse(line.slice("Required JSON schema: ".length)) };
        yield runtime.result(19, { result: JSON.stringify(review) });
      },
    },
  });
  assert.equal(decision.ok, true);
  const position = contract.prompt.indexOf("UNTRUSTED_TITLE");
  assert.ok(position > 0);
  const directions = contract.prompt.slice(0, position);
  assert.ok(directions.includes("head must be exactly " + head));
  assert.match(directions, /60.{0,6}5000 characters.*8 words.*6 distinct.*3 meaningful/);
  assert.match(directions, /30.{0,6}2000 characters.*5 words.*4 distinct.*3 meaningful/);
  assert.match(directions, /important or critical.*changes_requested/);
  assert.match(directions, /pass.*only minor/);
  assert.deepEqual(contract.schema.properties.head.enum, [head]);
  assert.match(contract.schema.properties.verdict.description, /important or critical/);
  assert.match(contract.schema.properties.findings.items.properties.message.description, /concrete/);
  assert.equal(require("../factory/artifacts.cjs").REVIEW_SCHEMA.properties.head.enum, undefined);
});

test("rejected normal reviews expose a stable diagnostic only and never replace the independent decision", async () => {
  const privateText = "UNTRUSTED_REVIEW_TEXT Factory normal review result";
  const finding = { severity: "important", message: privateText + " contradicts the supplied evidence." };
  for (const [invalid, category] of [
    [{ head: base }, "HEAD"],
    [{ verdict: privateText }, "FORMAT"],
    [{ [privateText]: 1 }, "FORMAT"],
    [{ summary: privateText }, "SUMMARY"],
    [{ summary: "review summary placeholder ".repeat(5) }, "SUMMARY"],
    [{ findings: [{ severity: "minor", message: "too short" }] }, "FINDING"],
    [{ findings: [{ severity: privateText, message: finding.message }] }, "FINDING"],
    [{ findings: [finding] }, "CONFLICT"],
    [{ findings: [{ ...finding, severity: "critical" }] }, "CONFLICT"],
  ]) {
    const { runDependencyReviewStage, runtime, cost, input, review } = normalReviewStageFixture();
    const recorded = [];
    const diagnostics = [];
    let calls = 0;
    const failure = await runDependencyReviewStage({
      ...input,
      mode: "normal-review",
      env: { ...cost.env, GITHUB_JOB: "stage" },
      prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic", files: [] }),
      emitNormalUsage(packet) { recorded.push(packet); },
      reportReviewRejection(message) { diagnostics.push(message); },
      runtimeOptions: {
        capability: runtime.capability(),
        sessionIdFactory: () => runtime.sessionId,
        scanOutput: async () => ({ clean: true }),
        async *query() {
          calls++;
          yield runtime.result(12, { result: JSON.stringify({ ...review, ...invalid }) });
        },
      },
    });
    assert.equal(calls, 1);
    assert.deepEqual(failure, { ok: false, reason: "HOLD_NORMAL_REVIEW_VERDICT" });
    assert.equal(recorded.length, 1);
    assert.deepEqual(Object.keys(recorded[0]).sort(), ["reason", "receipts"]);
    assert.equal(recorded[0].reason, failure.reason);
    assert.equal(recorded[0].receipts.at(-1).reportedComplete, true);
    assert.deepEqual(diagnostics, ["Factory review rejection category " + category]);
    assert.ok(!JSON.stringify({ recorded, diagnostics, failure }).includes(privateText));
  }
});

test("valid change requests remain rework and never generate rejection diagnostics", async () => {
  const { runDependencyReviewStage, runtime, cost, input, review } = normalReviewStageFixture();
  const diagnostics = [];
  const result = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic", files: [] }),
    reportReviewRejection(message) { diagnostics.push(message); },
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query() {
        yield runtime.result(12, { result: JSON.stringify({
          ...review,
          verdict: "changes_requested",
          summary: "A successful request test still allows a payment to be submitted with a whitespace note.",
          findings: [{ severity: "important", message: "Validate a blank description before calling either callback." }],
        }) });
      },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.packet.review.verdict, "changes_requested");
  assert.deepEqual(diagnostics, []);
});

test("an ordinary review with no valid verdict emits only authenticated multi-turn usage", async () => {
  const { runDependencyReviewStage, runtime, cost, input, review, root } = normalReviewStageFixture();
  const emitted = [];
  let queries = 0;
  const outcome = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic exact acceptance", files: [] }),
    emitNormalUsage(packet) { emitted.push(packet); },
    reportReviewRejection() { throw new Error("diagnostic handler unavailable"); },
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query() {
        queries++;
        yield runtime.assistant("first-review-turn", 4);
        yield runtime.assistant("second-review-turn", 9);
        yield runtime.result(19, { result: JSON.stringify({ ...review, head: base }) });
      },
    },
  });
  assert.equal(queries, 1);
  assert.deepEqual(outcome, { ok: false, reason: "HOLD_NORMAL_REVIEW_VERDICT" });
  assert.equal(emitted.length, 1);
  const [usage] = emitted;
  assert.deepEqual(usage && Object.keys(usage).sort(), ["reason", "receipts"]);
  assert.equal(usage.reason, outcome.reason);
  assert.deepEqual(usage.receipts.map(({ kind }) => kind), ["snapshot", "snapshot", "final"]);
  assert.deepEqual(usage.receipts.map(({ values }) => values.inputTokens), [4, 9, 6]);
  assert.equal(usage.receipts.at(-1).reportedComplete, true);
  for (const receipt of usage.receipts) {
    assert.equal(receipt.lifecycleId, root.id);
    assert.equal(receipt.grantId, run.requestKey);
    assert.equal(receipt.identity.jobId, "60");
    assert.equal(receipt.identity.head, head);
  }
  assert.equal(JSON.stringify(usage).includes(review.summary), false);
});

test("an ordinary review retains valid usage when the post-model scanner throws", async () => {
  const { runDependencyReviewStage, runtime, cost, input, review } = normalReviewStageFixture();
  const emitted = [];
  const outcome = await runDependencyReviewStage({
    ...input,
    mode: "normal-review",
    env: { ...cost.env, GITHUB_JOB: "stage" },
    prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic exact acceptance", files: [] }),
    async scan(files) {
      if (files[0].path === "review.json") throw Error("Synthetic protected scan failure");
      return { clean: true };
    },
    emitNormalUsage(packet) { emitted.push(packet); },
    runtimeOptions: {
      capability: runtime.capability(),
      sessionIdFactory: () => runtime.sessionId,
      scanOutput: async () => ({ clean: true }),
      async *query() { yield runtime.result(19, { result: JSON.stringify(review) }); },
    },
  });
  assert.deepEqual(outcome, { ok: false, reason: "HOLD_NORMAL_REVIEW_SCAN" });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].receipts.at(-1).values.inputTokens, 19);
});

test("the protected ordinary review observer attests authentic quota wait with partial usage and no verdict", async () => {
  const { marker, readNormalReview } = require("../factory/normal-review-evidence.cjs");
  for (const scenario of ["known", "unknown", "usage-overflow"]) {
    const { runDependencyReviewStage, runtime, cost, input, start, finish, root, normalGrant,
      jobs, beginObservation } = normalReviewStageFixture();
    const knownReset = scenario !== "unknown";
    const turns = { known: 1, unknown: 0, "usage-overflow": 50 }[scenario];
    const reset = knownReset ? Date.parse(start) + 3600000 : null;
    const observedAt = new Date(Date.parse(start) + 1000).toISOString();
    const wait = knownReset
      ? { scope: "seven_day", source: "subscription-rate-limit", observedAt, resetAt: new Date(reset).toISOString() }
      : { scope: "unknown", source: "sdk-retry-429", observedAt, resetAt: null };
    const produced = await runDependencyReviewStage({
      ...input,
      mode: "normal-review",
      env: { ...cost.env, GITHUB_JOB: "stage" },
      prepareInput: async () => ({ title: "Synthetic", criteria: "Synthetic acceptance", files: [] }),
      runtimeOptions: {
        capability: runtime.capability(),
        sessionIdFactory: () => runtime.sessionId,
        async *query() {
          for (let turn = 0; turn < turns; turn++) yield runtime.assistant("before-quota-wait-" + turn, 12);
          yield knownReset ? {
            type: "rate_limit_event", uuid: "quota-fixture", session_id: runtime.sessionId,
            rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: reset / 1000 },
          } : { type: "system", subtype: "api_retry", error_status: 429, session_id: runtime.sessionId };
        },
      },
    });
    assert.equal(produced.ok, true, produced.reason);
    assert.deepEqual(produced.packet.providerWait, wait);
    assert.equal(Object.hasOwn(produced.packet, "review"), false);
    assert.ok(produced.packet.receipts.every(({ kind }) => kind === "snapshot"));
    if (scenario === "usage-overflow") {
      assert.ok(produced.packet.receipts.length > 1 && produced.packet.receipts.length < turns);
    } else assert.equal(produced.packet.receipts.length, turns);
    beginObservation();
    const { CLAUDE_CODE_OAUTH_TOKEN, ...withoutModelCredentials } = cost.env;
    const observe = (packet) => runDependencyReviewStage({
      ...input, mode: "observe-normal-review", prior: JSON.stringify(packet),
      env: { ...withoutModelCredentials, GITHUB_JOB: "observe" },
    });
    assert.equal((await observe({ ...produced.packet, ciTerminalDigest: c.hash("different check") })).ok, false);
    assert.equal((await observe({ ...produced.packet, providerWait: { ...wait, observedAt: new Date(Date.parse(finish) + 1000).toISOString() } })).ok, false);
    const observed = await observe(produced.packet);
    assert.equal(observed.ok, true, observed.reason);
    assert.equal(observed.receipt.outcome, "failed");
    assert.equal(Object.hasOwn(observed.receipt, "reviewDigest"), false);
    const read = (outcome, runConclusion) => readNormalReview({
      log: marker + JSON.stringify(observed.receipt), lifecycle: root, grant: normalGrant,
      evidence: { jobs: [
        { key: "stage", jobId: "60", conclusion: "success", startedAt: start, completedAt: finish },
        { key: "observe", jobId: "61", conclusion: "success" },
      ] },
      worker: { outcomeJob: "observe", jobs }, witness: { outcome, runConclusion },
    });
    assert.deepEqual(read("failed", "success")?.providerWait, wait);
    assert.equal(read("passed", "success"), null);
    assert.equal(read("failed", "failure"), null);
  }
});
