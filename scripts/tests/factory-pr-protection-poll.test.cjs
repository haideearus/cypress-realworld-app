const assert = require("node:assert/strict");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const {
  approveWaitingProtection,
  findWaitingDeployment,
} = require("../factory/pr-protection-poll.cjs");

const api = "https://api.github.com" + ROOT;
const job = (runId, jobId) =>
  "https://github.com" + ROOT.slice("/repos".length) + "/actions/runs/" + runId + "/job/" + jobId;
const creator = { id: 101267861, login: "haideearus", type: "User" };
const app = { id: 15368, slug: "github-actions", owner: { id: 9919, login: "github" } };
const environment = "factory-test-stage";
const runId = 123;
const runPath = ROOT + "/actions/runs/" + runId;
const head = "a".repeat(40);
const merge = "b".repeat(40);
const scope = {
  runId,
  runPath,
  runHead: head,
  isPr: true,
  refSha: merge,
  roles: { stage: { environment, runnerMs: 420999 } },
  environments: { [environment]: 48 },
};

function fixture() {
  const reads = [];
  const data = new Map([
    [
      runPath + "/pending_deployments",
      [
        {
          environment: { name: environment, id: 48, url: api + "/environments/" + environment },
        },
      ],
    ],
    ...[head, merge].map((sha) => [
      ROOT + "/deployments?sha=" + sha + "&environment=" + environment + "&per_page=100",
      [],
    ]),
  ]);
  function add(id, route, state = "waiting", sha = head) {
    const url = api + "/deployments/" + id;
    const created = "2026-12-02T10:54:02Z";
    const deployment = {
      id,
      url,
      sha,
      environment,
      creator,
      task: "deploy",
      created_at: created,
      performed_via_github_app: app,
    };
    const statuses = [
      {
        id: id + 1000,
        deployment_url: url,
        environment,
        creator,
        state,
        performed_via_github_app: null,
        target_url: route,
        log_url: route,
        created_at: created,
        updated_at: created,
      },
    ];
    data
      .get(ROOT + "/deployments?sha=" + sha + "&environment=" + environment + "&per_page=100")
      .push(deployment);
    data.set(ROOT + "/deployments/" + id + "/statuses?per_page=100", statuses);
    return { deployment, statuses };
  }
  const read = async (path) => {
    reads.push(path);
    assert.ok(data.has(path), path);
    return structuredClone(data.get(path));
  };
  return { add, read, reads };
}

test("exact waiting job is found alongside older completed deployments of the same head and environment", async () => {
  const s = fixture();
  const older = s.add(234, job(119, 41), "success");
  older.statuses.push({ ...older.statuses[0], id: 1001, state: "waiting" });
  const { deployment } = s.add(235, job(runId, 42));
  assert.deepEqual(await findWaitingDeployment(s.read, scope, "stage", 42), {
    deployment,
    statusId: 1235,
  });
  assert.equal(s.reads.filter((path) => path.includes("/statuses")).length, 2);
});

test("duplicate routes, incomplete statuses and statuses with mixed routes cannot approve a job", async () => {
  const s = fixture();
  const other = s.add(234, job(runId, 42), "success");
  s.add(235, job(runId, 42), "waiting", merge);
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);
  other.statuses[0].log_url = job(119, 41);
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);
  other.statuses.pop();
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);
});

test("a terminal status without a GitHub waiting record cannot exclude a deployment", async () => {
  const s = fixture();
  s.add(234, job(119, 41), "success");
  s.add(235, job(runId, 42), "waiting", merge);
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);
});

test("non-owner or non-canonical status proof and excessive status fanout hold", async () => {
  const s = fixture();
  const { statuses } = s.add(234, job(runId, 42));
  statuses[0].creator = { id: creator.id, login: creator.login, type: "Bot" };
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);
  statuses[0].creator = creator;
  statuses[0].target_url = statuses[0].log_url += "?wrong=1";
  assert.equal(await findWaitingDeployment(s.read, scope, "stage", 42), null);

  const crowded = fixture();
  for (let id = 1; id <= 13; id++) crowded.add(id, job(123 + id, 42), "success");
  assert.equal(await findWaitingDeployment(crowded.read, scope, "stage", 42), null);
  assert.equal(crowded.reads.filter((path) => path.includes("/statuses")).length, 0);
});

test("new evidence after the durable claim must still identify the same waiting deployment", async () => {
  const s = fixture();
  const older = s.add(234, job(119, 41), "success");
  older.statuses.push({ ...older.statuses[0], id: 1001, state: "waiting" });
  s.add(235, job(runId, 42), "waiting", merge);
  let claims = 0;
  const result = await approveWaitingProtection({
    scope,
    read: s.read,
    role: "stage",
    readWaitingJob: async () => ({ jobId: 42 }),
    verify: async ({ deployment }) => ({ jobId: 42, deploymentId: deployment.id }),
    async claim() {
      claims++;
      s.add(236, job(runId, 42), "waiting");
      return true;
    },
    async approve() {
      assert.fail("Ambiguous deployment must never reach approval");
    },
  });
  assert.equal(claims, 1);
  assert.deepEqual(result, { status: 503, code: "HOLD_PROVIDER_PROOF" });
});
