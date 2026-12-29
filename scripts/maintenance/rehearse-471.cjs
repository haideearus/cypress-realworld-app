// Opt-in local replay. Uses the frozen public git objects and in-memory test doubles.
// Never constructs a network client, reads a token or changes a real ref.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const { MetadataFixture } = require("../tests/helpers/metadata-fixture.cjs");
const factory = (name) => require("../factory/" + name + ".cjs");
const c = factory("lifecycle-contract");
const { ROOT } = factory("github");
const { LifecycleStore } = factory("lifecycle-store");
const { ledgerApi } = factory("pr-protection-host");
const incident = factory("incident-471");
const ref = "b372d139850534434d276ec2c0f0a957c4475f54";
const base = "79b8456470d242d5efad25e587dc1dc322c49bdb";
const s = JSON.parse(cp.execFileSync("git", ["show", ref + ":state.json"], { maxBuffer: 1e6 }));
const t = s.stageIntent,
  p = s.meteredCompletion,
  m = "stage-dispatch:" + c.hash(t.grantId);
const batch = (paths) => {
  const data = cp.execFileSync("git", ["cat-file", "--batch"], {
    input: paths.map((x) => ref + ":" + x + "\n").join(""),
    maxBuffer: 32 * 1024 * 1024,
  });
  let at = 0;
  const pairs = paths.map((x) => {
    const sep = data.indexOf(10, at);
    const len = Number(data.subarray(at, sep).toString().split(" ")[2]);
    if (!Number.isInteger(len)) throw Error("missing object");
    at = sep + len + 2;
    return [x, JSON.parse(data.subarray(sep + 1, at - 1))];
  });
  return Object.fromEntries(pairs);
};
const roots = batch([...Object.values(s.lifecycleIndex).map((x) => x.path), s.mutations[m].path]);
const source = roots[s.lifecycleIndex[t.lifecycleId].path];
const stop = "c".repeat(40),
  head = "d".repeat(40),
  tree = "a".repeat(40);
const pull = 9999,
  reviewId = 12345,
  subject = { head, tree, pull, reviewId, expectedRef: stop };
const owner = { id: 101267861, login: "haideearus", type: "User" };
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const check = {
  id: reviewId,
  head_sha: head,
  url: "https://api.github.com" + ROOT + "/check-runs/" + reviewId,
  app: { id: 6022589, slug: "haide-factory-bootstrap-review" },
  name: "Factory bootstrap independent review",
  external_id: "factory-recovery:" + c.hash({ pull, base, head, tree }),
  completed_at: "2026-12-29T20:00:00Z",
  check_suite: { id: 13579 },
  conclusion: "success",
  status: "completed",
};
const path = "/actions/runs/52596271636";
const sender = {
  id: 52596271636,
  run_attempt: 1,
  workflow_id: 438552921,
  path: ".github/workflows/factory-funded-supervision.yml",
  actor: { id: 356310548 },
  triggering_actor: { id: 356310548 },
  head_branch: "main",
  head_sha: base,
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
};
const flags = {
  ENABLED: "true",
  LIFECYCLE_MODE: "runner-time",
  MAX_CONCURRENT_TICKETS: "1",
  DEPLOYMENT_HOLD: "true",
  AUTOMATION_ENABLED: "false",
  AUTOMERGE_ENABLED: "false",
  ORDINARY_PICKUP_ENABLED: "false",
  EVENT_PICKUP_ENABLED: "false",
  DISCOVERY_ENABLED: "false",
  FUNCTIONAL_DISCOVERY_ENABLED: "false",
  MONITOR_ENABLED: "false",
  DEPENDENCY_ALERT_REPAIR_ENABLED: "false",
  EXTERNAL_PICKUP_ENABLED: "false",
  FEATURE_MODE: "off",
  OBSERVATION_INTAKE_ENABLED: "false",
};
const apiResponses = {
  ["/pulls/" + pull]: {
    number: pull,
    user: owner,
    state: "open",
    draft: true,
    head: { ref: "codex/474-retain-unconfirmed-stage", sha: head, repo },
    base: { ref: "main", sha: base, repo },
  },
  ["/git/commits/" + head]: { sha: head, tree: { sha: tree }, parents: [{ sha: base }] },
  ["/commits/" + stop]: {
    sha: stop,
    author: owner,
    committer: owner,
    parents: [{ sha: ref }],
    files: [{ filename: "state.json", status: "modified" }],
  },
  "/branches/main": { protected: true, name: "main", commit: { sha: base } },
  "/issues/474": { number: 474, state: "open", labels: [], user: owner },
  ["/check-runs/" + reviewId]: check,
  [path]: sender,
  [path + "/attempts/1"]: sender,
  [path + "/attempts/1/jobs"]: {
    total_count: 1,
    jobs: [
      {
        id: 162750310908,
        name: "pickup",
        conclusion: "success",
        completed_at: "2026-12-29T19:27:59Z",
      },
    ],
  },
  [path + "/approvals"]: [
    {
      state: "approved",
      user: { id: 363868726 },
      environments: [{ name: "factory-funded-supervision-pickup" }],
    },
  ],
  "/branches/main/protection": {
    enforce_admins: { enabled: true },
    required_status_checks: {
      strict: true,
      checks: ["verify", "Factory review gate"].map((context) => ({ context, app_id: 15368 })),
    },
  },
  "/environments/production": {
    name: "production",
    protection_rules: [
      { type: "required_reviewers", reviewers: [{ type: "User", reviewer: owner }] },
    ],
  },
  "/deployments?environment=factory-ticket-trial-stage&per_page=5": Array.from(
    { length: 5 },
    (_, i) => ({ id: 8939256363 - i, created_at: "2026-12-29T19:00:00Z" })
  ),
};
const seed = new MetadataFixture();
const initial = Object.entries(roots).map(([path, row]) => ({
  path,
  sha: seed.object({ content: Buffer.from(c.json(row)).toString("base64") }),
}));
for (const [id, value] of [
  [ref, s],
  [stop, { ...s, stopped: true }],
]) {
  const sha = seed.object({ content: Buffer.from(c.json(value)).toString("base64") });
  seed.objects.set(id, { tree: seed.object({ tree: [...initial, { path: "state.json", sha }] }) });
}
const variables = Object.entries(flags).map(([name, value]) => ({
  name: "FACTORY_" + name,
  value,
}));
function fixture() {
  const meta = new MetadataFixture();
  meta.objects = new Map(seed.objects);
  meta.sequence = seed.sequence;
  meta.refs.set("factory/state", stop);
  const fault = {};
  const current = () => meta.refs.get("factory/state");
  let checks = 0;
  const client = {
    async readPage(route) {
      const r = route.slice(ROOT.length);
      assert.ok(route.startsWith(ROOT));
      if (r === "/actions/variables?per_page=30&page=1")
        return { link: null, value: { total_count: variables.length, variables } };
      if (r.startsWith("/commits/" + head + "/check-runs?"))
        return { link: null, value: { total_count: 1, check_runs: [check] } };
      if (r.startsWith("/actions/")) {
        if (r.startsWith("/actions/workflows/438552918/runs?created=")) {
          checks++;
          if (fault.late && checks > 1)
            return { link: null, value: { total_count: 1, workflow_runs: [{ id: 1 }] } };
        }
        return {
          link: fault.truncated ? "next" : null,
          value: { total_count: 0, workflow_runs: [] },
        };
      }
      throw Error("Unexpected inventory");
    },
    async request(method, route, body) {
      assert.ok(route.startsWith(ROOT));
      const r = route.slice(ROOT.length);
      if (method === "GET") {
        if (fault.badReview && r === "/check-runs/" + reviewId)
          return { ...check, conclusion: "failure" };
        if (fault.staleMain && r === "/branches/main")
          return { ...apiResponses[r], commit: { sha: head } };
        if (fault.staleStop && r === "/commits/" + stop)
          return { ...apiResponses[r], parents: [{ sha: head }] };
        if (fault.approved && r.includes("/contents/trial-job-protection/"))
          return { type: "file", encoding: "base64", content: "e30=" };
        if (Object.hasOwn(apiResponses, r)) return structuredClone(apiResponses[r]);
        if (r.startsWith("/actions/workflows/factory-ci.yml/runs?status="))
          return { workflow_runs: [] };
      }
      if (method === "PATCH" && fault.conflict) meta.refs.set("factory/state", ref);
      const v = await meta.request(method, route, body);
      if (method === "PATCH" && fault.ack) throw Error("Lost ACK");
      return v;
    },
  };
  const api = {
    ...ledgerApi(client, true),
    authenticatedUser: async () => (fault.notOwner ? { ...owner, id: 101 } : owner),
  };
  const store = new LifecycleStore(api, { writeEnabled: true });
  return { meta, api, store, fault, current };
}
async function proveResume(reader, api) {
  const store = new (reader("lifecycle-store").LifecycleStore)(api, { writeEnabled: true });
  const snap = await store.read();
  const runStop = (execute) =>
    reader("stop-v3").controlV3({
      store,
      api,
      snapshot: snap,
      execute,
      resume: true,
      clock: Date.now,
      started: Date.now(),
      activeWorkflows: reader("stop").AGENT_WORKFLOWS,
    });
  assert.equal((await runStop(false)).resumable, true);
  assert.equal((await runStop(true)).resumed, true);
  const fresh = await store.read();
  assert.equal(fresh.state.stopped, false);
  const { lifecycle } = await store.load(t.lifecycleId, fresh);
  assert.equal(c.hash(lifecycle), incident.sealed);
  assert.equal((await reader("trial-protection").trialCandidates(store, fresh)).length, 0);
  const selection = reader("lifecycle-engine").selectNextStage({
    state: fresh.state,
    queue: [lifecycle],
    now: new Date().toISOString(),
  });
  assert.equal(selection.reason, "NO_ELIGIBLE_STAGE");
  const oldGrant = t.grantId;
  const bound = await reader("lifecycle-engine").bindStage({
    store,
    grantId: oldGrant,
    dispatch: t.dispatch,
    run: {},
  });
  assert.equal(bound.reason, "HOLD_STAGE_INTENT");
  const transport = reader("stage-transport").createStageTransport();
  const { stageTag, STAGE_WORKFLOW } = reader("stage-dispatch-contract");
  const tag = "refs/tags/" + stageTag(base);
  const authorization = await transport.authorize({
    store,
    api,
    inputs: { grant_id: oldGrant, controller_sha: base, nonce: t.dispatch.nonce },
    env: {
      GITHUB_REPOSITORY: repo.full_name,
      FACTORY_LIFECYCLE_MODE: "runner-time",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "1234567",
      GITHUB_REF: tag,
      GITHUB_WORKFLOW_REF: repo.full_name + "/" + STAGE_WORKFLOW + "@" + tag,
      GITHUB_SHA: base,
      GITHUB_WORKFLOW_SHA: base,
      GITHUB_ACTOR_ID: t.dispatch.actorId,
    },
  });
  assert.equal(authorization.reason, "HOLD_STAGE_INTENT");
  assert.equal((await store.read()).ref, fresh.ref);
}
async function replay(reader = factory) {
  const { store, api, meta, current } = fixture();
  const before = await store.read();
  const preview = await store.quarantine471(subject);
  assert.equal(preview.preview, true);
  assert.equal(current(), stop);
  assert.ok(meta.calls.every((x) => x.method === "GET"));
  const confirmed = { ...subject, previewDigest: preview.intentDigest };
  const execute = { execute: true };
  await assert.rejects(
    store.quarantine471({ ...confirmed, previewDigest: "e".repeat(64) }, execute)
  );
  const result = await store.quarantine471(confirmed, execute);
  assert.equal(result.preview, false);
  assert.equal(current(), result.ref);
  const after = await store.read();
  const row = after.state.mutations[incident.mutation];
  const receipt = await store.readJson(row.path, result.ref, row.digest);
  assert.deepEqual(receipt.quarantine471.stageIntent, t);
  assert.deepEqual(receipt.quarantine471.meteredCompletion, p);
  assert.equal(c.hash(receipt.quarantine471), preview.intentDigest);
  const { lifecycle } = await store.load(t.lifecycleId, after);
  assert.equal(lifecycle.status, "held-evidence");
  assert.deepEqual(lifecycle.runnerBudget, source.runnerBudget);
  assert.equal(factory("resource-policy").availableClaudeUsage(lifecycle.runnerBudget, "code"), 0);
  const expected = structuredClone(before.state);
  expected.lifecycleIndex[t.lifecycleId] = after.state.lifecycleIndex[t.lifecycleId];
  expected.mutations[incident.mutation] = row;
  expected.stageIntent = null;
  delete expected.meteredCompletion;
  assert.equal(c.hash(after.state), c.hash(expected));
  const files = meta.calls.find((x) => x.method === "POST" && x.path.endsWith("/git/trees"));
  assert.deepEqual(
    files.body.tree.map((x) => x.path).sort(),
    ["state.json", row.path, expected.lifecycleIndex[t.lifecycleId].path].sort()
  );
  await assert.rejects(store.quarantine471(confirmed, execute));
  await assert.rejects(store.save(before.state, {}, after.ref));
  // Rebinding the two reserved grants, or only their nonce under a different lifecycle, must fail.
  for (const patch of [
    { stageIntent: { grantId: p.grantId } },
    { stageIntent: { dispatch: t.dispatch } },
    { meteredCompletion: { stageGrantId: t.grantId } },
    { activeTickets: { other: { grantId: t.grantId } } },
    { meteredCompletion: { grantId: p.grantId } },
  ])
    assert.throws(() => incident.protect(after.state, { ...after.state, ...patch }, {}));
  assert.equal(current(), result.ref);
  await proveResume(reader, api);
  for (const key of [
    "notOwner",
    "badReview",
    "staleMain",
    "staleStop",
    "approved",
    "truncated",
    "late",
    "conflict",
    "ack",
  ]) {
    const sim = fixture();
    sim.fault[key] = true;
    await assert.rejects(sim.store.quarantine471(confirmed, execute), key);
    const patches = sim.meta.calls.filter((x) => x.method === "PATCH").length;
    if (key === "ack") {
      assert.equal(patches, 1);
      const v = await sim.store.read();
      assert.equal(c.hash(v.state), c.hash(after.state));
      await assert.rejects(sim.store.quarantine471(confirmed, execute));
      assert.equal(sim.current(), v.ref);
    } else if (key === "conflict") {
      assert.equal(patches, 1);
      assert.equal(sim.current(), ref);
    } else {
      assert.equal(patches, 0);
      assert.equal(sim.current(), stop);
    }
  }
  console.log(
    JSON.stringify({
      offline: true,
      refsChanged: 0,
      inventory: Object.keys(s.lifecycleIndex).length,
      receipt: true,
      grantsPreserved: Object.keys(source.runnerBudget.grants).length,
      lateDispatch: "denied",
      resume: true,
      rejectedOrReconciled: 12,
    })
  );
}
if (require.main === module)
  replay().catch((e) => {
    console.error(
      e.name,
      e.code,
      e.stack
        .split("\n")
        .filter((x) => x.startsWith("    at "))
        .slice(0, 5)
    );
    process.exitCode = 1;
  });
module.exports = { replay };
