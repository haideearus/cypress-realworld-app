const test = require("node:test");
const assert = require("node:assert/strict");
const { ROOT } = require("../factory/github.cjs");
const { routeKey } = require("../factory/native-ci-index.cjs");
const { scanOnce, watchProtection } = require("../factory/pr-protection-scan.cjs");

function fixture() {
  const head = "b".repeat(40);
  const branch = "agent/factory-333";
  const target = { event: "pull_request", head, headBranch: branch };
  const route = { target };
  const snapshot = {
    legacy: false,
    state: { stopped: false, nativeCI: { [routeKey(target)]: route } },
  };
  const roster = [
    { id: 101, workflow_id: 414781558, path: ".github/workflows/factory-ci.yml" },
    { id: 102, workflow_id: 417149120, path: ".github/workflows/factory-review-status.yml" },
    { id: 103, workflow_id: 414781558, path: ".github/workflows/other.yml" },
  ].map((run) => ({
    ...run,
    event: target.event,
    head_sha: head,
    head_branch: branch,
    run_attempt: 1,
    status: "waiting",
    conclusion: null,
  }));
  const environments = new Map([
    [101, ["ci-admission", "ci-app", "ci-discovery", "ci-verify", "review-status", "rerun-denied"]],
    [102, ["review-status", "ci-app", "rerun-denied"]],
  ]);
  const calls = [];
  const sent = [];
  const variable = { name: "FACTORY_LIFECYCLE_MODE", value: "runner-time" };
  const store = {
    read: async () => snapshot,
    async readJson() {
      throw Object.assign(Error("absent"), { status: 404 });
    },
  };
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      calls.push(path);
      if (path === ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE") return variable;
      const id = Number(path.match(/\/actions\/runs\/(\d+)\/pending_deployments$/)?.[1]);
      return environments
        .get(id)
        .map((suffix) => ({ environment: { name: "factory-pr-quota-" + suffix } }));
    },
    async readPage(path) {
      calls.push(path);
      const query = new URL(path, "https://api.github.com").searchParams;
      const runs = roster.filter((run) => run.status === query.get("status"));
      return { value: { total_count: runs.length, workflow_runs: runs }, link: null };
    },
  };
  const decide = async ({ runId, role }) => {
    sent.push([runId, role]);
    return { status: 204, code: "APPROVED" };
  };
  return { store, api, decide, sent, calls, snapshot, roster, variable, environments };
}

test("scan finds the five supported pending roles on their own workflows and owned PR heads", async () => {
  const s = fixture();
  s.roster.push(
    { ...s.roster[0], id: 301, run_attempt: 2 },
    { ...s.roster[0], id: 302, head_sha: "a".repeat(40) },
    { ...s.roster[0], id: 303, event: "push" }
  );
  s.environments.get(101).push("ci-app");
  const result = await scanOnce(s);
  assert.equal(result.status, 200);
  assert.deepEqual(s.sent, [
    ["101", "ci-admission"],
    ["101", "ci-app"],
    ["101", "ci-discovery"],
    ["101", "ci-verify"],
    ["102", "review-status"],
  ]);
  assert.equal(result.decisions.length, 5);
});

test("legacy, stopped, empty-ledger and disabled runner-time scans never enter approval", async () => {
  for (const change of ["legacy", "stopped", "empty", "wrongMode"]) {
    const s = fixture();
    if (change === "legacy") s.snapshot.legacy = true;
    if (change === "stopped") s.snapshot.state.stopped = true;
    if (change === "empty") s.snapshot.state.nativeCI = {};
    if (change === "wrongMode") s.variable.value = "legacy";
    await scanOnce(s);
    assert.equal(s.sent.length, 0);
    assert.equal(s.calls.length, change === "wrongMode" ? 1 : 0);
  }
});

test("scan considers only the native roles named by an owner PR reservation without ordinary routes", async () => {
  const s = fixture();
  const { specs } = require("../factory/owner-pr-evidence.cjs");
  const head = "a".repeat(40);
  const plan = {
    version: 1,
    target: {
      pull: 13,
      branch: "codex/maintenance",
      head,
      base: "b".repeat(40),
      merge: "c".repeat(40),
      tree: "d".repeat(40),
      reviewId: 71,
      reviewerId: 72,
      reviewDigest: "e".repeat(64),
      workflowBlobs: { verify: specs.verify.workflowBlob, review: specs.review.workflowBlob },
    },
    jobs: {
      verify: {
        kind: "verify",
        runId: "101",
        jobId: 111,
        checkSuiteId: 112,
        head,
        status: "waiting",
        conclusion: null,
      },
      review: {
        kind: "review",
        runId: "102",
        jobId: 121,
        checkSuiteId: 122,
        head,
        status: "waiting",
        conclusion: null,
        action: "opened",
      },
    },
    issuedAt: "2026-12-23T12:00:00.000Z",
    expiresAt: "2026-12-24T12:00:00.000Z",
  };
  s.snapshot.state.nativeCI = {};
  s.store.readJson = async (path) => {
    assert.ok(["owner-pr/active.json", `owner-pr/history/13/${head}.json`].includes(path));
    return plan;
  };
  const result = await scanOnce(s);
  assert.equal(result.status, 200);
  assert.deepEqual(s.sent, [
    ["101", "ci-verify"],
    ["102", "review-status"],
  ]);
  assert.equal(s.calls.filter((path) => path.includes("per_page=")).length, 0);
});

test("watch recovers from a read failure and stops before another decision after cancellation", async () => {
  const s = fixture();
  const original = s.store.read;
  s.store.read = async () => {
    s.store.read = original;
    throw Error("synthetic read outage");
  };
  const controller = new AbortController();
  const scans = [];
  let sleeps = 0;
  await watchProtection({
    ...s,
    signal: controller.signal,
    intervalMs: 1000,
    sleep: async () => {
      sleeps++;
    },
    onScan: async (scan) => {
      scans.push(scan.status);
      if (scans.length === 2) controller.abort();
    },
  });
  assert.deepEqual(scans, [503, 200]);
  assert.equal(sleeps, 1);
  assert.equal(s.sent.length, 5);
});

test("scan constructs its own pagination URLs and handles state changes across pages once", async () => {
  const s = fixture();
  const original = s.api.readPage;
  s.api.readPage = async (path) => {
    const url = new URL(path, "https://api.github.com");
    assert.equal(url.origin, "https://api.github.com");
    if (url.searchParams.get("status") !== "waiting") return original(path);
    if (url.searchParams.get("page") === "1") {
      return {
        value: {
          total_count: 101,
          workflow_runs: [
            s.roster[0],
            ...Array.from({ length: 99 }, (_, i) => ({ ...s.roster[2], id: 1000 + i })),
          ],
        },
        link: '<https://unrelated.invalid/secret>; rel="next"',
      };
    }
    assert.equal(url.searchParams.get("page"), "2");
    return { value: { total_count: 101, workflow_runs: [s.roster[1]] }, link: null };
  };
  const result = await scanOnce(s);
  assert.equal(result.status, 200);
  assert.equal(s.sent.length, 5);
});

test("one unavailable run cannot starve the independent review candidate", async () => {
  const s = fixture();
  s.environments.delete(101);
  const result = await scanOnce(s);
  assert.equal(result.status, 503);
  assert.deepEqual(s.sent, [["102", "review-status"]]);
});

test("a failed middle status listing preserves earlier matches and scans later statuses", async () => {
  const s = fixture();
  s.roster[1].status = "queued";
  const original = s.api.readPage;
  s.api.readPage = async (path) => {
    if (new URL(path, "https://api.github.com").searchParams.get("status") === "in_progress")
      throw Error("unavailable status listing");
    return original(path);
  };
  const result = await scanOnce(s);
  assert.equal(result.code, "SCAN_PARTIAL");
  assert.equal(s.sent.length, 5);
  assert.ok(s.sent.some(([id]) => id === "102"));
});

test("a provider-truncated 1,000-row listing reports partial and preserves discovered work", async () => {
  const s = fixture();
  s.roster[1].status = "queued";
  const original = s.api.readPage;
  s.api.readPage = async (path) => {
    const url = new URL(path, "https://api.github.com");
    if (url.searchParams.get("status") !== "waiting") return original(path);
    const page = Number(url.searchParams.get("page"));
    assert.ok(page <= 10);
    const rows = Array.from({ length: 100 }, (_, i) => ({
      ...s.roster[2],
      id: 1000 + page * 100 + i,
    }));
    if (page === 1) rows[0] = s.roster[0];
    return {
      value: { total_count: 1001, workflow_runs: rows },
      link: page < 10 ? '<next>; rel="next"' : null,
    };
  };
  const scan = await scanOnce(s);
  assert.equal(scan.code, "SCAN_PARTIAL");
  assert.equal(s.sent.length, 5);
});
