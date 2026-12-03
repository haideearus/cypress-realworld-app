const test = require("node:test");
const assert = require("node:assert/strict");
const { ROOT } = require("../factory/github.cjs");
const { verifyPr347BootstrapDeploymentRun } = require("../factory/monitor-recovery.cjs");

const head = "7025a247cf8bf8e7fecf58612a18f5e7a3446726";
const release = 46965333825;
const ciId = 46962800515;
const repository = { id: 1453935262, full_name: "haideearus/cypress-realworld-app" };
const owner = { id: 101267861, login: "haideearus", type: "User" };
const deployPath = ".github/workflows/factory-deploy.yml";
const ciPath = ".github/workflows/factory-ci.yml";

function fixture() {
  const runState = {
    head_sha: head,
    head_branch: "main",
    repository,
    head_repository: repository,
    run_attempt: 1,
    actor: owner,
    triggering_actor: owner,
    status: "completed",
    conclusion: "success",
  };
  const run = {
    ...runState,
    id: release,
    workflow_id: 417660213,
    display_title: `Factory V3 bootstrap deployment from fcca996 / CI ${ciId}`,
    event: "workflow_dispatch",
    path: deployPath,
  };
  const ci = {
    ...runState,
    id: ciId,
    workflow_id: 414781558,
    display_title: "Factory CI / first-main V3 bootstrap from fcca996",
    event: "push",
    path: ciPath,
  };
  const happy = { status: "completed", conclusion: "success" };
  const job = (id, name, step) => ({
    id, name, head_sha: head, ...happy,
    steps: step ? [{ name: step, ...happy }] : [],
  });
  const ciJobs = [
    job(143755288069, "app"),
    job(143755288549, "discovery"),
    { ...job(143755290213, "require-admission"), conclusion: "skipped" },
    job(143763833136, "verify"),
  ];
  const deployJobs = [
    job(143764556934, "prepare", "Validate tested commit without deployment credentials"),
    job(143764762156, `Deploy tested commit ${head}`, "Revalidate human approval, deploy once, and verify the live release"),
  ];
  const approvals = [{ state: "approved", user: owner, environments: [{ id: 27231852704, name: "production" }] }];
  const blobs = {
    [deployPath]: "27e51a42fa1dc4f099ae8b51098b4b504bed7914",
    [ciPath]: "132f3b640302b5b964e1628f5061e883917e7ad0",
    "scripts/factory/deploy.cjs": "cdfabd6e3a36f37a59db1757c26ccf94ac1e5099",
    "scripts/factory/deploy-render.cjs": "5a3197db3bfc773e89e12d3a946275a799cd10cd",
  };
  const routes = new Map([
    ["/actions/workflows/factory-deploy.yml", { path: deployPath, id: run.workflow_id }],
    ["/actions/workflows/factory-ci.yml", { path: ciPath, id: ci.workflow_id }],
    [`/actions/runs/${ciId}`, ci],
    [`/actions/runs/${ciId}/attempts/1/jobs?per_page=100`, { total_count: ciJobs.length, jobs: ciJobs }],
    [`/actions/runs/${release}/attempts/1/jobs?per_page=100`, { total_count: deployJobs.length, jobs: deployJobs }],
    [`/actions/runs/${release}/approvals`, approvals],
  ]);
  for (const [path, blob] of Object.entries(blobs)) {
    routes.set(`/contents/${path}?ref=${head}`, { path, sha: blob, type: "file" });
  }
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      assert.ok(path.startsWith(ROOT));
      const target = routes.get(path.slice(ROOT.length));
      assert.ok(target, `unexpected ${path}`);
      return structuredClone(target);
    },
  };
  return { api, run, ci, ciJobs, deployJobs, approvals, routes };
}

test("accepts the exact completed, approved first-main production release", async () => {
  const { api, run } = fixture();
  assert.deepEqual(await verifyPr347BootstrapDeploymentRun(api, run, head), {
    deployRunId: String(release),
    ciRunId: String(ciId),
  });
});

const invalid = {
  "another deploy run": ({ run }) => { run.id++; },
  "an ordinary production title": ({ run }) => { run.display_title = `Production deployment / CI ${ciId}`; },
  "a different first attempt": ({ run }) => { run.run_attempt++; },
  "another repository with the same name": ({ run }) => { run.head_repository = { ...repository, id: 1 }; },
  "a differently authenticated dispatch": ({ run }) => { run.triggering_actor = { ...owner, id: 1 }; },
  "a changed archived workflow": ({ routes }) => { routes.get(`/contents/${ciPath}?ref=${head}`).sha = "a".repeat(40); },
  "a different main CI run": ({ ci }) => { ci.id++; },
  "a different main CI attempt": ({ ci }) => { ci.run_attempt++; },
  "an ordinary main CI title": ({ ci }) => { ci.display_title = "Factory CI"; },
  "different main CI actor": ({ ci }) => { ci.actor = { ...owner, id: 1 }; },
  "a different verify job": ({ ciJobs }) => { ciJobs[3].id++; },
  "a failed main CI job": ({ ciJobs }) => { ciJobs[0].conclusion = "failure"; },
  "a different deploy job": ({ deployJobs }) => { deployJobs[1].id++; },
  "the wrong environment ID": ({ approvals }) => { approvals[0].environments[0].id++; },
  "the wrong approver ID": ({ approvals }) => { approvals[0].user = { ...owner, id: 1 }; },
  "duplicated production decisions": ({ approvals }) => { approvals.push(approvals[0]); },
};

for (const [name, change] of Object.entries(invalid)) {
  test(`rejects ${name}`, async () => {
    const data = fixture();
    change(data);
    await assert.rejects(verifyPr347BootstrapDeploymentRun(data.api, data.run, head), /Monitor repair proof unavailable or inconsistent/);
  });
}

test("rejects if the requested released commit is not the fixed checkpoint", async () => {
  const { api, run } = fixture();
  await assert.rejects(verifyPr347BootstrapDeploymentRun(api, run, "a".repeat(40)), /Monitor repair proof unavailable or inconsistent/);
});
