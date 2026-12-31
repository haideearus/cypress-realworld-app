const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { runClosure } = require("../factory/ticket-closure.cjs");

const hash = (x) => x.repeat(40);
const repo = "haideearus/cypress-realworld-app";
const context = {
  repository: repo, eventName: "schedule", ref: "refs/heads/main", runId: "52746453276",
  runAttempt: "1", actor: "haideearus", triggeringActor: "haideearus",
  sha: hash("a"), workflowSha: hash("a"),
  workflowRef: repo + "/.github/workflows/factory-ticket-closure.yml@refs/heads/main",
};

test("scheduled closure accepts a V3 ledger, honors a stop and leaves held tickets alone", async () => {
  for (const stopped of [true, false]) {
    const state = { ...c.emptyV3(), stopped };
    const seen = [];
    const api = {
      async request(method, url) {
        assert.equal(method, "GET");
        seen.push(url);
        if (url === ROOT + "/git/ref/heads/factory/state") return { object: { sha: hash("f") } };
        assert.equal(url, ROOT + "/contents/state.json?ref=" + hash("f"));
        return { type: "file", encoding: "base64", content: Buffer.from(JSON.stringify(state)).toString("base64") };
      },
      async pages(url) {
        seen.push(url);
        return [{ number: 500, state: "open", labels: [{ name: "factory-ready" }] }];
      },
    };
    const out = await runClosure({ api, context, event: {}, enabled: true });
    assert.equal(out.outcome, stopped ? "stopped" : "completed");
    assert.equal(seen.length, stopped ? 2 : 3);
    assert.deepEqual(out.closed, []);
  }
});

test("the release upgrade is pinned to one base and two reviewed heads", () => {
  const subject = { pull: 504, branch: "codex/502-close-verified-repairs",
    base: "e43247d4eafe0296f6ce8b8eb69387d0272cbeef", head: hash("3") };
  const owner = require("../factory/owner-pr-evidence.cjs");
  assert.equal(owner.bootstrapKeyFor(subject), "closure-502");
  for (const delta of [{ pull: 505 }, { base: hash("4") }, { head: "bad" }, { branch: "fork" }])
    assert.equal(owner.bootstrapKeyFor({ ...subject, ...delta }), null);
  const next = { ...subject, pull: 494, branch: "codex/492-recover-stalled-completion", base: hash("b") };
  assert.equal(owner.bootstrapKeyFor(next), "completion-492");
  assert.equal(owner.bootstrapKeyFor({ ...next, pull: 504 }), null);
});

const ciRun = 80;
const owner = { id: 101267861, login: "haideearus", type: "User" };
const verification = "factory-render-receipt.yml";
const deployment = { ...context, eventName: "workflow_dispatch", runId: "90",
  workflowRef: repo + "/.github/workflows/" + verification + "@refs/heads/main" };
const green = { status: "completed", conclusion: "success" };

function fixture(t) {
  const sha = context.sha;
  const manifest = { id: 1453935262, full_name: repo, private: false };
  const confirmation = {
    ...green, id: 90, name: "Verify manual Render release", workflow_id: 12345,
    display_title: "Render receipt / CI 80", path: ".github/workflows/" + verification,
    event: "workflow_dispatch", run_attempt: 1, actor: owner, triggering_actor: owner,
    head_sha: sha, head_branch: "main", repository: manifest, head_repository: manifest,
  };
  const verify = { ...confirmation, path: ".github/workflows/factory-ci.yml", workflow_id: 414781558,
    event: "push", id: ciRun, name: "Factory CI" };
  const approved = { user: owner, state: "approved", environments: [{ name: "production", id: 27231852704 }] };
  const issue = {
    id: 1500, number: 478, title: "Test display behavior", body: "Synthetic only",
    state: "open", user: owner, labels: [{ name: "factory-ready" }], created_at: "2026-11-29T17:00:00Z",
  };
  const iid = "lc-" + c.hash("issue:478"), rid = "lc-" + c.hash("release:" + sha);
  const target = { actorId: "356310548", repositoryId: "1453935262",
    workflowSha: hash("b"), workflowBlob: hash("e") };
  const item = { ticketId: iid, actorId: target.actorId, repositoryId: target.repositoryId, resolution: null,
    base: target.workflowSha, releaseSha: sha, head: hash("c") };
  const ix = require("../factory/native-ci-index.cjs");
  const key = ix.routeKey({ event: "pull_request", head: item.head, headBranch: "agent/factory-478" });
  const push = ix.routeKey({ event: "push", head: sha, headBranch: "main" });
  const snapshot = {
    ref: hash("f"), legacy: false, state: { ...c.emptyV3(), stopped: false, nativeMerges: { 480: item },
      lifecycleIndex: { [iid]: { digest: "ticket" }, [rid]: { digest: "release" } },
      sources: { "issue:478": iid, ["release:" + sha]: rid },
      nativeCI: {
        [key]: { lifecycleId: iid, target, attempts: { 1: { pullRequest: 480 } }, initialReview: {}, publication: {} },
        [push]: { lifecycleId: rid, target: { ...target, workflowSha: sha }, attempts: { 1: { runId: "71" } } },
      }, mutations: { ["ordinary-admit:" + c.hash("issue:478")]: { lifecycleId: iid, operation: "admit" } },
    },
  };
  const live = { release: sha, health: true, ready: true, frontend: true };
  const calls = [], writes = [];
  const f = { issue, snapshot, confirmation, verify, approved, live, writes, calls, checks: 0 };
  const api = {
    async pages(url) {
      assert.equal(url, ROOT + "/issues?state=open&labels=factory-ready");
      return [structuredClone(issue)];
    },
    async request(method, url, body) {
      const p = url.slice(ROOT.length);
      calls.push([method, p]);
      if (method === "PATCH") {
        assert.equal(p, "/issues/478");
        assert.deepEqual(body, { state: "closed", state_reason: "completed" });
        writes.push(body);
        if (!f.unapplied) Object.assign(issue, body);
        throw Error("connection interrupted after sending update");
      }
      assert.equal(method, "GET");
      if (p === "/issues/478") return structuredClone(issue);
      if (p === "/actions/runs/90/approvals") return [approved];
      if (p === "/actions/runs/90/attempts/1" || p === "/actions/runs/90") return confirmation;
      if (p === "/actions/runs/80") return verify;
      if (p === "/actions/workflows/" + verification + "/runs?branch=main&head_sha=" + sha +
          "&status=success&per_page=5") return { workflow_runs: [confirmation] };
      if (p.includes("/workflows/factory-deploy.yml/runs?")) return { workflow_runs: [] };
      if (p === "/actions/workflows/" + verification) return { path: ".github/workflows/" + verification, id: 12345 };
      if (p === "/actions/workflows/factory-ci.yml") return { path: ".github/workflows/factory-ci.yml", id: 414781558 };
      if (p.startsWith("/contents/.github/workflows/")) return { type: "file", sha: hash("d") };
      if (p === "/actions/runs/90/attempts/1/jobs?per_page=100") return { total_count: 1, jobs: [
        { ...green, head_sha: sha, name: "Confirm live release " + sha, steps: [
          { ...green, name: "Verify the approved SHA on Render without deploying" },
        ] },
      ] };
      if (p === "/actions/runs/80/attempts/1/jobs?per_page=100") return { total_count: 1, jobs: [
        { ...green, head_sha: sha, name: "verify" },
      ] };
      throw Error("Unexpected route " + p);
    },
  };
  const input = {
    api, context, event: {}, enabled: true, readLiveRelease: async () => sha,
    verifyLive: async () => { if (++f.checks > 1 && f.flip) f.flip(); return live; },
    ledger: { read: async () => structuredClone(snapshot) },
  };
  if (t) t.mock.method(require("../factory/qualification-evidence.cjs"), "readReleasedApplication",
    async args => {
      assert.equal(args.issue, 478);
      if (f.unverified) return null;
      const b = require("../factory/released-application.cjs").binding(args.snapshot, args.issue);
      return { digest: b.digest, pr: { number: 480 },
        proof: { issue: 478, pr: 480, merge: f.original || sha } };
    });
  return Object.assign(f, { input, iid, key });
}

test("release admission must replay the original, complete and unamended pickup receipt", async () => {
  const { admitted } = require("../factory/released-application.cjs");
  const { initialLifecycle } = require("../factory/ordinary-admission.cjs");
  const criteria = c.hash("original"), issue = 478;
  const { profile } = require("../factory/resource-policy.cjs").selectProfile("ticket");
  const lifecycle = initialLifecycle(issue, criteria, hash("7"), profile);
  const mutationId = "ordinary-admit:" + c.hash("issue:478");
  const original = { mutationId, operation: "admit", lifecycle, amendmentRequired: false,
    intentDigest: c.hash({ lifecycle, relatedRoots: [] }) };
  const path = "mutations/" + c.hash(mutationId) + ".json", ref = hash("8");
  async function check(receipt, changes = {}) {
    const link = { operation: "admit", lifecycleId: lifecycle.id, path,
      digest: c.hash(receipt), ...changes };
    const snapshot = { state: { mutations: { [mutationId]: link } }, ref };
    const store = { readJson: async (...args) => {
      assert.deepEqual(args, [path, ref, link.digest]);
      return receipt;
    } };
    return admitted({ store, snapshot, issue, criteria }, { ...lifecycle, head: hash("c") });
  }
  assert.equal(await check(original), true);
  for (const edit of [{ operation: "update" }, { path: "other.json" }, { digest: c.hash("wrong") },
    { lifecycleId: "lc-" + c.hash("issue:477") }])
    assert.equal(await check(original, edit), false);
  for (const edit of [{ operation: "update" }, { mutationId: "other" },
    { amendmentRequired: true }, { intentDigest: c.hash("wrong") }])
    assert.equal(await check({ ...original, ...edit }), false);
  for (const edit of [{ id: "lc-" + c.hash("issue:1") }, { sourceKey: "issue:1" }, { issue: 1 },
    { criteriaHash: c.hash("changed") }, { phase: "code" }, { status: "running" }, { amended: true }]) {
    const changed = { ...lifecycle, ...edit };
    assert.equal(await check({ ...original, lifecycle: changed,
      intentDigest: c.hash({ lifecycle: changed, relatedRoots: [] }) }), false);
  }
  assert.equal(await check(null, { digest: c.hash(original) }), false);
});

test("in-flight ticket and release work holds closure even when it arrives after replay", async t => {
  const { binding, candidate } = require("../factory/released-application.cjs");
  const f = fixture(t), s = f.snapshot.state, release = s.sources["release:" + context.sha];
  const before = binding(f.snapshot, 478).digest;
  for (const id of [f.iid, release]) {
    for (const key of ["stageIntent", "meteredCompletion"]) {
      s[key] = { lifecycleId: id };
      assert.equal(binding(f.snapshot, 478), null);
      s[key] = { lifecycleId: "unrelated" };
      assert.equal(binding(f.snapshot, 478).digest, before);
      s[key] = null;
    }
    s.activeTickets[id] = { id };
    assert.equal(binding(f.snapshot, 478), null);
    delete s.activeTickets[id];
  }
  const link = s.mutations["ordinary-admit:" + c.hash("issue:478")];
  link.operation = "update";
  assert.equal(candidate(f.snapshot, 478), null);
  link.operation = "admit";
  link.lifecycleId = release;
  assert.equal(candidate(f.snapshot, 478), null);
  link.lifecycleId = f.iid;
  f.flip = () => { s.stageIntent = { lifecycleId: release }; };
  const result = await runClosure(f.input);
  assert.deepEqual(result.closed, []);
  assert.equal(f.writes.length, 0);
});

test("owner dashboard confirmation requires the exact approval and current tested live release", async () => {
  const { confirm } = require("../factory/render-receipt.cjs");
  const f = fixture();
  const data = { context: deployment, api: f.input.api, release: context.sha, ciRunId: "80",
    test: async () => ({ ok: true, ciRunId: "80" }), live: async () => f.live };
  assert.deepEqual(await confirm(data), { release: context.sha, ciRunId: "80" });
  for (const edit of [{ ciRunId: "81" }, { release: hash("b") },
    { context: { ...deployment, actor: "other" } }, { context: { ...deployment, runAttempt: "2" } },
    { live: async () => ({ ...f.live, ready: false }) }, { test: async () => ({ ok: false }) }])
    await assert.rejects(confirm({ ...data, ...edit }));
  f.approved.environments[0].id = 4;
  await assert.rejects(confirm(data));
  assert.equal(f.writes.length, 0);
});

test("approved dashboard release closes once despite lost write response and a second wake", async t => {
  const f = fixture(t);
  const event = { repository: { full_name: repo }, action: "completed", workflow_run: f.confirmation };
  const out = await runClosure({ ...f.input, event, context: { ...context, eventName: "workflow_run" } });
  assert.equal(out.deployment, 90);
  assert.deepEqual(out.closed.map(x => x.issue), [478]);
  assert.equal(f.issue.state_reason, "completed");
  assert.deepEqual((await runClosure(f.input)).closed, []);
  assert.equal(f.writes.length, 1);
});

test("scheduled recovery can complete after the release event was missed", async t => {
  const f = fixture(t);
  assert.equal((await runClosure(f.input)).closed.length, 1);
  assert.equal(f.writes.length, 1);
});

test("V3 preview stays read only, including a deployment from the Render dashboard", async t => {
  const f = fixture(t);
  const out = await runClosure({ ...f.input, context: { ...context, eventName: "workflow_dispatch" },
    event: { inputs: { deployment_run_id: "90", ticket: "478" } } });
  assert.equal(out.eligible.length, 1);
  assert.deepEqual(out.closed, []);
  assert.equal(f.writes.length, 0);
});

test("an unconfirmed issue write is never replayed in the same run", async t => {
  const f = fixture(t);
  f.unapplied = true;
  await assert.rejects(runClosure(f.input), /could not be confirmed/);
  assert.equal(f.writes.length, 1);
});

for (const [label, change] of Object.entries({
  "wrong production reviewer": f => { f.approved.user = { ...owner, id: 777 }; },
  "wrong approval environment": f => { f.approved.environments[0].id = 11; },
  "rerun of confirmation": f => { f.confirmation.run_attempt = 2; },
  "another repository": f => { f.confirmation.repository = { id: 4, full_name: repo }; },
  "wrong main CI": f => { f.verify.head_sha = hash("7"); },
  "failed main CI": f => { f.verify.conclusion = "failure"; },
  "healthy but different release": f => { f.live.release = hash("8"); },
  "failed review replay": f => { f.unverified = true; },
  "unproven ancestry": f => { f.original = hash("d"); },
  "missing automatic admission": f => { f.snapshot.state.mutations = {}; },
  "changed release after inspection": f => { f.flip = () => { f.live.release = hash("9"); }; },
  "lost label": f => { f.flip = () => { f.issue.labels = []; }; },
  "changed acceptance criteria": f => { f.flip = () => { f.issue.title += " changed"; }; },
  "emergency stop": f => { f.flip = () => { f.snapshot.state.stopped = true; }; },
  "new active claim": f => { f.flip = () => { f.snapshot.state.activeTickets[f.iid] = {}; }; },
  "different ledger proof": f => { f.flip = () => { f.snapshot.state.lifecycleIndex[f.iid].digest = "changed"; }; },
  "second merge for this issue": f => { f.snapshot.state.nativeMerges[481] = f.snapshot.state.nativeMerges[480]; },
})) test("V3 closure holds on " + label, async t => {
  const f = fixture(t);
  change(f);
  assert.deepEqual((await runClosure(f.input)).closed, []);
  assert.equal(f.writes.length, 0);
});

test("release observer reads only and closure can read protected checks", () => {
  const fs = require("node:fs"), yaml = require("js-yaml");
  const workflow = name => yaml.load(fs.readFileSync(".github/workflows/" + name, "utf8"));
  const doc = workflow(verification), close = workflow("factory-ticket-closure.yml");
  assert.deepEqual(Object.keys(doc.on), ["workflow_dispatch"]);
  assert.deepEqual(doc.permissions, { actions: "read", contents: "read" });
  assert.equal(doc.jobs.confirm.environment.name, "production");
  assert.match(doc.jobs.confirm.if, /github\.sha == inputs\.release/);
  assert.doesNotMatch(JSON.stringify(doc), /secrets\.|deploy\.cjs|triggerDeploy/);
  for (const permissions of [close.permissions, close.jobs.close.permissions])
    assert.equal(permissions.checks, "read");
});
