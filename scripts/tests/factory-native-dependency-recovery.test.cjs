const assert = require("node:assert/strict");
const test = require("node:test");
const Module = require("node:module");
const { appFailed, verifyNativeFailure } = require("../factory/dependency-native-recovery.cjs");
const { ROOT } = require("../factory/github.cjs");
const { REPOSITORY } = require("../factory/policy.cjs");
const { canRequestNativeBranchUpdate } = require("../factory/dependency-tracking.cjs");

const head = "580ad5765e63a4380ca2a63b724d3cceca084cb9";
const ref = "dependabot/npm_and_yarn/faker-js/faker-10.5.0";
const actor = { login: "dependabot[bot]", id: 49699333, type: "Bot" };
const repo = { full_name: REPOSITORY };
const pr = {
  number: 232,
  state: "open",
  draft: false,
  user: actor,
  head: { sha: head, ref, repo },
  base: { sha: "12815b31fc33e2335f7f17fb1fdfd858b95ab51d", ref: "main", repo },
};
const candidate = {
  id: 46139647441,
  display_title: "Factory CI / 232",
  actor,
  path: ".github/workflows/factory-ci.yml",
  status: "completed",
  conclusion: "failure",
  event: "pull_request",
  head_sha: head,
  head_branch: ref,
  head_repository: { full_name: REPOSITORY },
  repository: { full_name: REPOSITORY },
  pull_requests: [{ number: pr.number }],
  run_attempt: 1,
};

test("only a completed exact native app CI failure permits compatibility coding", async () => {
  const calls = [];
  const fixture = (
    run,
    job = "app",
    step = "Run yarn types && yarn lint && yarn test:unit:ci"
  ) => ({
    async request(method, url) {
      calls.push([method, url]);
      if (url.includes("/workflows/factory-ci.yml/runs?")) return { workflow_runs: [run] };
      assert.equal(url, `${ROOT}/actions/runs/${candidate.id}/attempts/1/jobs?per_page=100`);
      return {
        jobs: [
          { name: "verify", status: "completed", conclusion: "failure" },
          {
            name: job,
            status: "completed",
            conclusion: "failure",
            steps: [{ name: step, conclusion: "failure" }],
          },
        ],
      };
    },
  });
  assert.equal(await verifyNativeFailure(fixture(candidate), pr), true);
  assert.equal(
    await verifyNativeFailure(fixture({ ...candidate, head_sha: "b".repeat(40) }), pr),
    false
  );
  assert.equal(
    await verifyNativeFailure(fixture({ ...candidate, pull_requests: [{ number: 4 }] }), pr),
    false
  );
  assert.equal(await verifyNativeFailure(fixture({ ...candidate, status: "queued" }), pr), false);
  assert.equal(
    await verifyNativeFailure(fixture({ ...candidate, actor: { ...actor, id: 12 } }), pr),
    false
  );
  assert.equal(
    await verifyNativeFailure(fixture({ ...candidate, display_title: "Factory CI / 233" }), pr),
    false
  );
  assert.equal(await verifyNativeFailure(fixture(candidate, "review"), pr), false);
  assert.equal(await verifyNativeFailure(fixture(candidate, "app", "Set up job"), pr), false);
  assert.ok(calls.every(([method]) => method === "GET"));
});

test("discovery image CI reads proof only for the exact factory-dispatched job and attempt", async (t) => {
  const bot = { login: "github-actions[bot]", id: 41898282, type: "Bot" };
  const run = {
    ...candidate,
    id: 46265855255,
    workflow_id: 414781558,
    head_sha: "421d7787d21a133223c46d1d72677f0ab48f87fd",
    display_title: "Factory CI / 808c0ce7-64d1-4f06-af9f-890f7543f16c",
    event: "workflow_dispatch",
    actor: bot,
    triggering_actor: bot,
  };
  const job = (id, name, conclusion, steps = []) => ({
    id,
    name,
    head_sha: run.head_sha,
    run_id: run.id,
    run_attempt: run.run_attempt,
    status: "completed",
    conclusion,
    steps,
  });
  const step = (name, conclusion) => ({ name, status: "completed", conclusion });
  const app = job(141355539717, "app", "success");
  const image = job(141355539463, "discovery_image", "failure", [
    step("Reject secrets in the complete tracked source snapshot", "success"),
    step("Smoke-test actual discovery image and browser login without AI", "failure"),
  ]);
  const verify = job(141357503163, "verify", "failure", [
    step("Require both test jobs to pass", "failure"),
  ]);
  let jobs = [app, image, verify];
  let workflowId = run.workflow_id;
  const api = {
    request: async (method, route) => {
      assert.equal(method, "GET");
      if (route === `${ROOT}/actions/workflows/factory-ci.yml`)
        return { id: workflowId, path: run.path };
      assert.equal(route, `${ROOT}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`);
      return { jobs };
    },
  };
  const readCIJobLog = t.mock.fn(async () => "parsed evidence");
  const load = Module._load;
  t.mock.method(Module, "_load", function (id, ...args) {
    if (id === "./ci-job-log.cjs") return { readCIJobLog };
    if (id === "./discovery-image-failure.cjs")
      return { isDiscoveryImageUnitFailure: (value) => value === "parsed evidence" };
    return load.call(this, id, ...args);
  });
  assert.equal(await appFailed(api, run), true);
  assert.deepEqual(
    readCIJobLog.mock.calls.map((c) => c.arguments),
    [[api, image.id]]
  );
  for (const invalid of [
    { ...image, run_attempt: 2 },
    { ...image, run_id: run.id + 1 },
    { ...image, head_sha: head },
    { ...image, steps: [step("Set up job", "failure")] },
    { ...image, steps: image.steps.slice(1) },
  ]) {
    jobs = [app, invalid, verify];
    assert.equal(await appFailed(api, run), false);
  }
  jobs = [app, image, { ...verify, steps: [step("Set up job", "failure")] }];
  assert.equal(await appFailed(api, run), false);
  jobs = [app, image, { ...image, id: image.id + 1 }, verify];
  assert.equal(await appFailed(api, run), false);
  for (const invalid of [
    [],
    [{ ...app, conclusion: "cancelled" }],
    [{ ...app, conclusion: "failure", steps: [step("Set up job", "failure")] }],
    [app, { ...app, id: app.id + 1 }],
  ]) {
    jobs = [...invalid, image, verify];
    assert.equal(await appFailed(api, run), false);
  }
  jobs = [app, image, verify];
  workflowId++;
  assert.equal(await appFailed(api, run), false);
  workflowId--;
  assert.equal(await appFailed(api, { ...run, triggering_actor: actor }), false);
  assert.equal(await appFailed(api, { ...run, event: "pull_request" }), false);
  assert.equal(readCIJobLog.mock.callCount(), 1);
  readCIJobLog.mock.mockImplementation(async () => "Docker outage");
  assert.equal(await appFailed(api, run), false);
  readCIJobLog.mock.mockImplementation(async () => {
    throw Error("Unavailable");
  });
  assert.equal(await appFailed(api, run), false);
});

test("a stale native PR can get one App branch refresh after its normal rebase request", () => {
  const base = "b".repeat(40);
  const row = { status: "open", branch: ref, recovery: { [head]: { bases: {} } } };
  assert.equal(canRequestNativeBranchUpdate(row, pr, base), false);
  row.recovery[head].bases[base] = { refresh: "confirmed", stale: "requested" };
  assert.equal(canRequestNativeBranchUpdate(row, pr, base), true);
  assert.equal(
    canRequestNativeBranchUpdate(row, { ...pr, head: { ...pr.head, sha: base } }, base),
    false
  );
  row.recovery[head].bases[base].branchUpdate = true;
  assert.equal(canRequestNativeBranchUpdate(row, pr, base), false);
});
