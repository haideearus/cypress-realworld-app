const assert = require("node:assert/strict");
const test = require("node:test");
const f = require("./helpers/lifecycle-fixture.cjs");
const { vars, context } = require("./helpers/factory-fixtures.cjs");
const policy = require("../factory/policy.cjs");
const { ROOT } = require("../factory/github.cjs");
const { SWITCHES } = require("../factory/stop-contract.cjs");
const { inventoryGate } = require("../factory/lifecycle-migrate.cjs");

const main = "a".repeat(40);
const owner = { id: 101267861, login: "haideearus", type: "User" };
const repo = { id: 1453935262, full_name: policy.REPOSITORY, private: false, owner };
const deployPath = ".github/workflows/factory-deploy.yml";
const deployWorkflow = 417660213;
const holdName = "FACTORY_DEPLOYMENT_HOLD";
const pins = {
  [deployPath]: "58bbaf4cb17ced028ae37bdf017769ac52419def",
  "scripts/factory/deploy.cjs": "cdfabd6e3a36f37a59db1757c26ccf94ac1e5099",
  "scripts/factory/deploy-render.cjs": "5a3197db3bfc773e89e12d3a946275a799cd10cd",
};
const observedAt = Date.parse("2026-11-29T18:00:00Z");
const recorded = "2026-11-29T17:10:00Z";
const start = "2026-11-29T17:10:02Z";
const finish = "2026-11-29T17:10:04Z";
const rows = (workflow_runs) => ({ total_count: workflow_runs.length, workflow_runs });

function run(id, path, workflow_id, overrides = {}) {
  return {
    id,
    path,
    workflow_id,
    head_branch: "main",
    head_sha: main,
    repository: repo,
    head_repository: repo,
    run_attempt: 1,
    status: "completed",
    conclusion: "cancelled",
    event: "workflow_dispatch",
    created_at: recorded,
    run_started_at: start,
    updated_at: finish,
    actor: owner,
    triggering_actor: owner,
    ...overrides,
  };
}

function fixtureJob(workflow, index, name, runnerless = false) {
  return {
    id: 900 + index,
    name,
    run_id: workflow.id,
    run_attempt: workflow.run_attempt,
    head_sha: workflow.head_sha,
    status: "completed",
    conclusion: runnerless ? "cancelled" : "success",
    started_at: start,
    completed_at: finish,
    runner_id: runnerless ? 0 : 35,
    runner_group_id: runnerless ? 0 : 19,
    runner_name: runnerless ? "" : "GitHub Actions 1",
    runner_group_name: runnerless ? "" : "GitHub Actions",
    steps: runnerless ? [] : [{ name: "Run worker", status: "completed", conclusion: "success" }],
  };
}

async function setup({ stopped = true, worker = false, deployment = true } = {}) {
  const state = worker
    ? policy.reserve(policy.emptyState(policy.REPOSITORY), context, policy.readConfig(vars)).state
    : policy.emptyState(policy.REPOSITORY);
  if (stopped) state.stop = f.stop;
  const seed = await f.seed(state);
  const reads = [];
  const data = {
    main,
    mainProtected: true,
    worker: run(Number(context.runId), ".github/workflows/factory-agents.yml", 7),
    deploy: run(200, deployPath, deployWorkflow),
    deployStatus: "active",
    active: [],
    pending: [],
    production: deployment ? [{ id: 601, sha: main, environment: "production" }] : [],
    effect: "failure",
    switches: { ...Object.fromEntries(SWITCHES.map((name) => [name, "false"])), [holdName]: "true" },
  };
  data.workerJobs = [fixtureJob(data.worker, 1, "worker")];
  data.deployedJobs = [
    fixtureJob(data.deploy, 2, "prepare"),
    fixtureJob(data.deploy, 3, "Deploy tested commit " + main, true),
  ];
  const api = {
    authenticatedUser: async () => owner,
    async readPage(endpoint) {
      return {
        value: await api.request("GET", endpoint),
        link: data.links?.get(endpoint) ?? null,
      };
    },
    async request(method, endpoint, body) {
      assert.equal(method, "GET");
      assert.equal(body, undefined);
      reads.push(endpoint);
      await data.beforeRequest?.(endpoint);
      if (endpoint === ROOT) return structuredClone(repo);
      if (endpoint === ROOT + "/git/ref/heads/main") return { object: { sha: data.main } };
      if (endpoint === ROOT + "/branches/main")
        return { name: "main", protected: data.mainProtected, commit: { sha: data.main } };
      if (endpoint.startsWith(ROOT + "/actions/variables/")) {
        const name = endpoint.slice((ROOT + "/actions/variables/").length);
        return { name, value: data.switches[name], updated_at: data.switchesUpdated ?? recorded };
      }
      if (endpoint === ROOT + "/actions/workflows/factory-deploy.yml")
        return {
          id: deployWorkflow,
          path: deployPath,
          state: data.deployStatus,
          updated_at: data.deployFenceUpdated ?? recorded,
        };
      const active = /^\/actions\/runs\?status=([a-z_]+)&per_page=100&page=1$/.exec(
        endpoint.slice(ROOT.length)
      );
      if (active)
        return data.invalidActive ?? rows(data.active.filter((r) => r.status === active[1]));
      if (endpoint === ROOT + "/actions/workflows/" + deployWorkflow + "/runs?per_page=100&page=1")
        return data.deploymentRunsPage ?? rows(deployment ? [data.deploy] : []);
      if (endpoint === ROOT + "/actions/runs/" + data.deploy.id + "/pending_deployments")
        return data.pending;
      if (endpoint === ROOT + "/deployments?environment=production&per_page=100&page=1")
        return data.production;
      if (endpoint === ROOT + "/deployments/601/statuses?per_page=100&page=1")
        return (
          data.productionStatuses ?? [
            {
              id: 602,
              state: data.effect,
              environment: "production",
              created_at: finish,
              log_url:
                data.effectUrl ??
                "https://github.com/" + policy.REPOSITORY + "/actions/runs/200/job/903",
            },
          ]
        );
      for (const [file, blob] of Object.entries(pins)) {
        if (endpoint === ROOT + "/contents/" + file + "?ref=" + main)
          return { type: "file", path: file, sha: data.blobOverrides?.[file] ?? blob };
        if (endpoint === ROOT + "/contents/" + file + "?ref=" + data.deploy.head_sha)
          return { type: "file", path: file, sha: data.historicalBlobs?.[file] ?? blob };
      }
      if (data.extra?.has(endpoint)) return structuredClone(data.extra.get(endpoint));
      for (const [item, jobs] of [
        [data.worker, data.workerJobs],
        [data.deploy, data.deployedJobs],
      ]) {
        const base = ROOT + "/actions/runs/" + item.id;
        if (endpoint === base || endpoint === base + "/attempts/1") return structuredClone(item);
        if (endpoint === base + "/attempts/1/jobs?per_page=100")
          return { total_count: jobs.length, jobs: structuredClone(jobs) };
      }
      return seed.api.request(method, endpoint);
    },
  };
  const collect = (overrides = {}) =>
    require("../factory/lifecycle-migration-inventory.cjs").collectLegacyInventory({
      api,
      expectedRef: seed.ref,
      expectedMainRef: main,
      now: () => observedAt,
      ...overrides,
    });
  return { ...seed, api, collect, data, reads };
}

test("the read-only inventory proves the exact stopped refs, terminal worker and no-allocation deployment", async () => {
  const s = await setup({ worker: true });
  const result = await s.collect();
  assert.equal(result.ok, true);
  assert.deepEqual(result.holds, []);
  assert.equal(result.sourceRef, s.ref);
  assert.equal(result.mainRef, main);
  assert.equal(result.observedAt, new Date(observedAt).toISOString());
  const [worker] = result.inventory.workers;
  assert.equal(worker.runId, context.runId);
  assert.equal(worker.runAttempt, 1);
  assert.equal(worker.status, "completed");
  assert.match(worker.evidenceDigest, /^[a-f0-9]{64}$/);
  const [deployment] = result.inventory.deployments;
  assert.equal(deployment.sideEffect, "not-started");
  assert.equal(deployment.runId, "200");
  assert.equal(inventoryGate(s.state, s.ref, result.inventory), null);
});

const productionList = ROOT + "/deployments?environment=production&per_page=100&page=";
const productionStatusList = ROOT + "/deployments/601/statuses?per_page=100&page=";
const workflowRunList = ROOT + "/actions/workflows/" + deployWorkflow + "/runs?per_page=100&page=";
const pagination = (endpoint, relation = "next") =>
  "<https://api.github.com" +
  endpoint.replace(ROOT, "/repositories/1453935262") +
  '>; rel="' +
  relation +
  '"';

test("the GitHub production census follows a short linked page and observes an unsettled row", async () => {
  const s = await setup();
  s.data.links = new Map([[productionList + 1, pagination(productionList + 2)]]);
  s.data.extra = new Map([
    [productionList + 2, [{ ...s.data.production[0], id: 604 }]],
    [
      ROOT + "/deployments/604/statuses?per_page=100&page=1",
      [{ id: 605, state: "pending", environment: "production", created_at: finish }],
    ],
  ]);
  const held = await s.collect();
  assert.ok(held.holds.includes("LEGACY_DEPLOY_UNSETTLED"), JSON.stringify(held));
  assert.ok(s.reads.includes(productionList + 2));
  assert.equal(held.inventory, null);
});

test("cutover requires the full structured list even if GitHub splits it into short pages", async () => {
  const s = await setupCutover();
  s.data.deploymentRunsPage = { total_count: 2, workflow_runs: [s.anchor] };
  s.data.links = new Map([
    [
      workflowRunList + 1,
      pagination(workflowRunList + 2) + ", " + pagination(workflowRunList + 2, "last"),
    ],
    [workflowRunList + 2, pagination(workflowRunList + 1, "prev")],
  ]);
  s.data.extra.set(workflowRunList + 2, { total_count: 2, workflow_runs: [s.older] });
  const settled = await s.runCutover();
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.equal(s.reads.filter((endpoint) => endpoint === workflowRunList + 2).length, 2);
  s.data.extra.get(workflowRunList + 2).total_count = 3;
  assert.ok((await s.runCutover()).holds.includes("LEGACY_DEPLOY_UNSETTLED"));
});

test("a linked production page still closes the stable switch and branch fence", async () => {
  const s = await setup();
  const past = { id: 603, state: "pending", environment: "production", created_at: start };
  s.data.links = new Map([[productionStatusList + 1, pagination(productionStatusList + 2)]]);
  s.data.extra = new Map([[productionStatusList + 2, [past]]]);
  s.data.beforeRequest = (url) => {
    if (url === productionStatusList + 2) s.data.switchesUpdated = finish;
  };
  const result = await s.collect();
  assert.ok(result.holds.includes("LEGACY_FREEZE_CHANGED"), JSON.stringify(result));
  assert.equal(result.inventory, null);
});

test("foreign, modified, repeated and over-budget pagination links hold before any second request", async () => {
  const normal = pagination(productionList + 2);
  for (const link of [
    normal.replace("https://api.github.com", "https://example.test"),
    normal.replace("1453935262", "1453935263"),
    normal.replace("/deployments?", "/actions/runs?"),
    normal.replace("environment=production", "environment=staging"),
    normal.replace("&page=2", "&page=2&page=2"),
    normal.replace("&page=2", "&page=3"),
    normal + ", " + normal,
    normal + ", " + pagination(productionList + 11, "last"),
  ]) {
    const s = await setup();
    s.data.links = new Map([[productionList + 1, link]]);
    const result = await s.collect();
    assert.ok(result.holds.includes("LEGACY_DEPLOY_UNSETTLED"), JSON.stringify(result));
    assert.equal(
      s.reads.some((url) => url.startsWith(productionList) && url !== productionList + 1),
      false
    );
  }
});

test("an exact one-page attempt roster holds if GitHub links to additional jobs", async () => {
  const s = await setup();
  const jobs = ROOT + "/actions/runs/200/attempts/1/jobs?per_page=100";
  s.data.links = new Map([[jobs, pagination(jobs + "&page=2")]]);
  const held = await s.collect();
  assert.ok(held.holds.includes("LEGACY_DEPLOY_UNSETTLED"), JSON.stringify(held));
  assert.equal(held.inventory, null);
  assert.equal(s.reads.includes(jobs + "&page=2"), false);
});

test("stopped and frozen controls are separate and a foreign owner holds before collection", async () => {
  for (const [options, mutate, reason] of [
    [{ stopped: false }, () => {}, "ADMISSIONS_NOT_STOPPED"],
    [{}, (s) => (s.data.switches.FACTORY_ENABLED = "true"), "LEGACY_SWITCHES_ENABLED"],
    [{}, (s) => (s.data.switches[holdName] = "false"), "LEGACY_DEPLOYMENT_UNFROZEN"],
    [
      {},
      (s) => (s.api.authenticatedUser = async () => ({ ...owner, id: 82 })),
      "LEGACY_OWNER_AUTHORITY_UNAVAILABLE",
    ],
    [{}, (s) => (s.data.mainProtected = false), "LEGACY_MAIN_PROTECTION_UNAVAILABLE"],
  ]) {
    const s = await setup(options);
    mutate(s);
    const result = await s.collect();
    assert.ok(result.holds.includes(reason));
    assert.equal(result.inventory, null);
  }
});

test("an unknown active route and an incomplete GitHub roster never produce inventory", async () => {
  const s = await setup();
  s.data.active = [
    run(403, ".github/workflows/unclassified-retired.yml", 62, {
      status: "waiting",
      conclusion: null,
    }),
  ];
  assert.ok((await s.collect()).holds.includes("LEGACY_WORKER_UNSETTLED"));
  s.data.active = [];
  s.data.invalidActive = { total_count: 1110, workflow_runs: [] };
  const blocked = await s.collect();
  assert.ok(blocked.holds.includes("LEGACY_ACTIVE_INVENTORY_UNAVAILABLE"));
  assert.equal(blocked.inventory, null);
});

test("an allocated failed hook, active production effect, or uncorrelated deployment stays held", async () => {
  for (const mutate of [
    (s) =>
      (s.data.deployedJobs[1] = {
        ...fixtureJob(s.data.deploy, 3, "Deploy tested commit " + main),
        conclusion: "failure",
        steps: [
          {
            name: "Revalidate human approval, deploy once, and verify the live release",
            status: "completed",
            conclusion: "failure",
          },
        ],
      }),
    (s) => (s.data.effect = "in_progress"),
    (s) => (s.data.effect = "success"),
    (s) =>
      (s.data.effectUrl = "https://github.com/" + policy.REPOSITORY + "/actions/runs/999/job/403"),
    (s) => (s.data.pending = [{ environment: { name: "production" } }]),
  ]) {
    const s = await setup();
    mutate(s);
    const result = await s.collect();
    assert.ok(result.holds.includes("LEGACY_DEPLOY_UNSETTLED"));
    assert.equal(result.inventory, null);
  }
});

test("a worker attempt mismatch or control change during the evidence window fails closed", async () => {
  const worker = await setup({ worker: true });
  worker.data.workerJobs[0].run_attempt = 2;
  assert.ok((await worker.collect()).holds.includes("LEGACY_WORKER_UNSETTLED"));
  const moving = await setup();
  moving.data.beforeRequest = (endpoint) => {
    if (endpoint.endsWith("/deployments/601/statuses?per_page=100&page=1"))
      moving.data.switchesUpdated = finish;
  };
  const result = await moving.collect();
  assert.ok(result.holds.includes("LEGACY_FREEZE_CHANGED"));
  assert.equal(result.inventory, null);
});

test("an allocated successful deployment still requires pinned passing CI and exact human approval", async () => {
  const s = await setup();
  const ciPath = ".github/workflows/factory-ci.yml";
  const ci = run(220, ciPath, 9, { event: "push", conclusion: "success" });
  s.data.deploy.conclusion = "success";
  s.data.deploy.display_title = "Production deployment / CI 220";
  s.data.deployedJobs[0].steps[0].name = "Validate tested commit without deployment credentials";
  s.data.deployedJobs[1] = {
    ...fixtureJob(s.data.deploy, 3, "Deploy tested commit " + main),
    steps: [
      {
        name: "Revalidate human approval, deploy once, and verify the live release",
        status: "completed",
        conclusion: "success",
      },
    ],
  };
  s.data.effect = "success";
  const approval = [
    { state: "approved", user: owner, environments: [{ name: "production", id: 11 }] },
  ];
  s.data.extra = new Map([
    [ROOT + "/actions/runs/220", ci],
    [ROOT + "/actions/workflows/factory-ci.yml", { id: 9, path: ciPath }],
    [
      ROOT + "/contents/" + ciPath + "?ref=" + main,
      { type: "file", path: ciPath, sha: "b".repeat(40) },
    ],
    [
      ROOT + "/actions/runs/220/attempts/1/jobs?per_page=100",
      { total_count: 1, jobs: [fixtureJob(ci, 4, "verify")] },
    ],
    [ROOT + "/actions/runs/200/approvals", approval],
  ]);
  const verified = await s.collect();
  assert.equal(verified.ok, true);
  assert.equal(verified.inventory.deployments[0].sideEffect, "reconciled");
  approval[0].state = "rejected";
  const held = await s.collect();
  assert.ok(held.holds.includes("LEGACY_DEPLOY_UNSETTLED"));
  assert.equal(held.inventory, null);
});

test("equally timed provider states with an unsettled alternative remain held", async () => {
  const s = await setup();
  const base = {
    environment: "production",
    created_at: finish,
    log_url: "https://github.com/" + policy.REPOSITORY + "/actions/runs/200/job/903",
  };
  s.data.productionStatuses = [
    { ...base, id: 602, state: "failure" },
    { ...base, id: 603, state: "pending" },
  ];
  assert.ok((await s.collect()).holds.includes("LEGACY_DEPLOY_UNSETTLED"));
});

test("the reviewed workflow proves historical runnerless denial independently of transport bytes", async () => {
  const s = await setup();
  const head = "c".repeat(40);
  s.data.deploy.head_sha = head;
  s.data.production[0].sha = head;
  s.data.deployedJobs = [
    fixtureJob(s.data.deploy, 2, "prepare"),
    fixtureJob(s.data.deploy, 3, "Deploy tested commit " + head, true),
  ];
  s.data.historicalBlobs = {
    [deployPath]: "ed3db9ec226143df80fc4dcba61980dc1c888c41",
    "scripts/factory/deploy-render.cjs": "1837e35be838cf3768dbecef52a2158a07ebec2f",
  };
  const collected = await s.collect();
  assert.equal(collected.ok, true);
  assert.equal(collected.inventory.deployments[0].sideEffect, "not-started");
  s.data.deployedJobs[1] = fixtureJob(s.data.deploy, 3, "Deploy tested commit " + head);
  assert.ok((await s.collect()).holds.includes("LEGACY_DEPLOY_UNSETTLED"));
});

test("GitHub's literal unresolved deployment job name is accepted only for a proven pre-run skip", async () => {
  const s = await setup({ deployment: true });
  const skipped = {
    ...s.data.deployedJobs[1],
    name: "Deploy tested commit ${{ needs.prepare.outputs.sha }}",
    conclusion: "skipped",
    started_at: finish,
    completed_at: start,
  };
  s.data.deployedJobs[1] = skipped;
  assert.equal((await s.collect()).inventory?.deployments[0].sideEffect, "not-started");
  skipped.conclusion = "cancelled";
  skipped.started_at = start;
  skipped.completed_at = finish;
  assert.ok((await s.collect()).holds.includes("LEGACY_DEPLOY_UNSETTLED"));
});

const anchorHead = "7025a247cf8bf8e7fecf58612a18f5e7a3446726";
const badOldHead = "51cf2053c42a7300b346f5a2b246ce4a52591b8b";
const anchorRunId = 46965333825;
const anchorJobId = 143764762156;
const anchorCiId = 46962800515;
const anchorDeploymentId = 8237667894;
const anchorRenderId = "dep-dc886je8bjmc73cokicg";
const anchorArtifactId = 15653256942;
const anchorArtifactDigest = "sha256:5ec35f9321b24a7e6ebcacfbd09aee64d77c6a5f24ddd0c45a9d4146ec1c2368";
const watermark = "2026-12-02T20:45:00.287Z";
const anchorFinished = "2026-12-02T20:47:51.309Z";
const oldDeployId = 7983686428;
const oldRunId = 45059912905;
const oldJobId = 137323363364;

async function setupCutover() {
  const s = await setup({ deployment: false });
  const anchor = run(anchorRunId, deployPath, deployWorkflow, {
    head_sha: anchorHead,
    conclusion: "success",
    created_at: "2026-12-02T20:37:13Z",
    run_started_at: "2026-12-02T20:37:13Z",
    updated_at: "2026-12-02T20:47:57Z",
    display_title: "Factory V3 bootstrap deployment from fcca996 / CI " + anchorCiId,
  });
  const older = run(oldRunId, deployPath, deployWorkflow, { head_sha: badOldHead, conclusion: "failure" });
  const oldJobUrl = `https://github.com/${policy.REPOSITORY}/actions/runs/${oldRunId}/job/${oldJobId}`;
  const anchorJobUrl = `https://github.com/${policy.REPOSITORY}/actions/runs/${anchorRunId}/job/${anchorJobId}`;
  const sideEffect = "Revalidate human approval, deploy once, and verify the live release";
  const deployJobs = (r) => {
    const job = fixtureJob(r, 3, "Deploy tested commit " + r.head_sha);
    job.id = r === anchor ? anchorJobId : oldJobId;
    job.conclusion = r.conclusion;
    job.steps[0] = { name: sideEffect, status: "completed", conclusion: r.conclusion };
    if (r === anchor) {
      job.started_at = "2026-12-02T20:44:47Z";
      job.completed_at = "2026-12-02T20:47:56Z";
    }
    const prep = fixtureJob(r, 2, "prepare");
    if (r === anchor) {
      prep.id = 143764556934;
      prep.started_at = "2026-12-02T20:37:14Z";
      prep.completed_at = "2026-12-02T20:37:29Z";
    }
    prep.steps[0].name = "Validate tested commit without deployment credentials";
    return { total_count: 2, jobs: [prep, job] };
  };
  const ciPath = ".github/workflows/factory-ci.yml";
  const ci = run(anchorCiId, ciPath, 414781558, {
    event: "push",
    conclusion: "success",
    head_sha: anchorHead,
    display_title: "Factory CI / first-main V3 bootstrap from fcca996",
  });
  const atRoot = (path) => ROOT + path;
  s.data.deploymentRunsPage = rows([anchor, older]);
  s.data.deploy = anchor;
  s.data.historicalBlobs = { [deployPath]: "27e51a42fa1dc4f099ae8b51098b4b504bed7914" };
  s.data.deployedJobs = deployJobs(anchor).jobs;
  s.data.production = [
    {
      id: anchorDeploymentId,
      sha: anchorHead,
      environment: "production",
      created_at: anchor.created_at,
    },
    { id: oldDeployId, sha: badOldHead, environment: "production", created_at: older.created_at },
  ];
  s.data.extra = new Map([
    [
      atRoot("/compare/" + anchorHead + "..." + main + "?per_page=1"),
      {
        base_commit: { sha: anchorHead },
        merge_base_commit: { sha: anchorHead },
        status: "ahead",
        ahead_by: 1,
        behind_by: 0,
      },
    ],
    [atRoot("/actions/runs/" + anchorCiId), ci],
    [
      atRoot("/actions/runs/" + anchorCiId + "/attempts/1/jobs?per_page=100"),
      { total_count: 4, jobs: [
        { ...fixtureJob(ci, 1, "app"), id: 143755288069 },
        { ...fixtureJob(ci, 2, "discovery_image"), id: 143755288549 },
        { ...fixtureJob(ci, 3, "admission", true), id: 143755290213, conclusion: "skipped" },
        { ...fixtureJob(ci, 4, "verify"), id: 143763833136 },
      ] },
    ],
    [atRoot("/actions/workflows/factory-ci.yml"), { id: 414781558, path: ciPath }],
    [
      atRoot("/contents/" + ciPath + "?ref=" + anchorHead),
      { type: "file", path: ciPath, sha: "132f3b640302b5b964e1628f5061e883917e7ad0" },
    ],
    [
      atRoot("/contents/" + ciPath + "?ref=" + main),
      { type: "file", path: ciPath, sha: "3960bbc83f1a920407b291e6f8a6ca0c5cec2d6e" },
    ],
    [
      atRoot("/actions/runs/" + anchorRunId + "/approvals"),
      [{ state: "approved", user: owner, environments: [{ name: "production", id: 27231852704 }] }],
    ],
    [atRoot("/actions/artifacts/" + anchorArtifactId), {
      id: anchorArtifactId,
      digest: anchorArtifactDigest,
      name: "deployment-evidence-" + anchorRunId + "-1",
      expired: false,
      size_in_bytes: 574,
      workflow_run: { id: anchorRunId, head_branch: "main", head_sha: anchorHead,
        repository_id: repo.id, head_repository_id: repo.id },
    }],
    [atRoot("/actions/runs/" + oldRunId + "/pending_deployments"), []],
    [atRoot("/actions/runs/" + oldRunId + "/attempts/1"), older],
    [atRoot("/actions/runs/" + oldRunId + "/attempts/1/jobs?per_page=100"), deployJobs(older)],
    [
      atRoot("/deployments/" + oldDeployId + "/statuses?per_page=100&page=1"),
      [
        {
          id: 11,
          state: "failure",
          environment: "production",
          created_at: older.updated_at,
          log_url: oldJobUrl,
        },
      ],
    ],
    [
      atRoot("/deployments/" + anchorDeploymentId + "/statuses?per_page=100&page=1"),
      [
        {
          id: 23774239512,
          state: "success",
          creator: owner,
          environment: "production",
          created_at: anchor.updated_at,
          log_url: anchorJobUrl,
        },
      ],
    ],
  ]);
  const serviceId = "srv-dbq8uvrbc2fs739atj6g";
  const renderPath = "/v1/services/" + serviceId;
  const renderLive = {
    id: anchorRenderId,
    commit: { id: anchorHead },
    status: "live",
    trigger: "deploy_hook",
    createdAt: watermark,
    startedAt: watermark,
    finishedAt: anchorFinished,
    updatedAt: anchorFinished,
  };
  const renderState = { snapshots: 0, live: renderLive, changedSecond: false };
  const runCutover = () =>
    s.collect({
      now: () => Date.parse("2026-12-02T22:00:00Z"),
      render: {
        serviceId,
        token: "local-test-token",
        async fetch(url) {
          const path = url.pathname + url.search;
          if (path === renderPath) {
            renderState.snapshots++;
            return Response.json({
              id: serviceId,
              ownerId: "tea-testworkspace",
              repo: "https://github.com/haideearus/cypress-realworld-app",
              branch: "main",
              type: "web_service",
              suspended: "not_suspended",
              autoDeployTrigger: "off",
              updatedAt: "2026-11-25T18:35:10Z",
              serviceDetails: { plan: "free", url: "https://haide-software-factory.onrender.com" },
            });
          }
          const live = { ...renderState.live };
          if (renderState.changedSecond && renderState.snapshots === 2)
            live.updatedAt = "2026-12-02T20:47:59Z";
          if (path === renderPath + "/deploys?limit=100") {
            return Response.json([{ cursor: "cursor-live", deploy: live }]);
          }
          if (path === renderPath + "/deploys?limit=100&cursor=cursor-live")
            return Response.json([]);
          assert.equal(path, renderPath + "/deploys/" + anchorRenderId);
          if (renderState.moveMainDuringSecond && renderState.snapshots === 2)
            s.data.main = "f".repeat(40);
          return Response.json(live);
        },
      },
    });
  return { ...s, anchor, older, atRoot, renderState, runCutover };
}

test("the provider checkpoint bounds historical jobs and separately reproves the exact known approved live release", async () => {
  const s = await setupCutover();
  const result = await s.runCutover();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mode, "render-cutover");
  assert.deepEqual(
    result.inventory.deployments.map(({ runId, sideEffect }) => ({ runId, sideEffect })),
    [{ runId: String(anchorRunId), sideEffect: "reconciled" }]
  );
  assert.equal(result.checkpoint.earlierDeploymentsObserved, 1);
  assert.equal(s.renderState.snapshots, 2);
  assert.equal(
    s.reads.includes(s.atRoot("/actions/runs/" + oldRunId + "/attempts/1/jobs?per_page=100")),
    false
  );
});

test("an earlier run rerun across the watermark cannot hide behind its original creation date", async () => {
  const s = await setupCutover();
  const rerun = { ...s.older, run_attempt: 2, updated_at: anchorFinished };
  s.data.deploymentRunsPage = rows([s.anchor, rerun]);
  s.data.extra.set(s.atRoot("/actions/runs/" + oldRunId + "/attempts/2"), rerun);
  const held = await s.runCutover();
  assert.ok(held.holds.includes("LEGACY_DEPLOY_UNSETTLED"), JSON.stringify(held));
  assert.ok(s.reads.includes(s.atRoot("/actions/runs/" + oldRunId + "/attempts/2")));
  assert.equal(held.inventory, null);
});

test("the approved deployment artifact must still carry the archived digest and exact run", async () => {
  for (const change of [
    (artifact) => artifact.digest = "sha256:" + "f".repeat(64),
    (artifact) => artifact.expired = true,
    (artifact) => artifact.workflow_run.id++,
  ]) {
    const s = await setupCutover();
    change(s.data.extra.get(s.atRoot("/actions/artifacts/" + anchorArtifactId)));
    const result = await s.runCutover();
    assert.ok(result.holds.includes("LEGACY_RENDER_CHECKPOINT_UNVERIFIED"), JSON.stringify(result));
    assert.equal(result.inventory, null);
  }
});

test("an earlier GitHub deployment with a new uncorrelated success is held", async () => {
  const s = await setupCutover();
  const path = s.atRoot("/deployments/" + oldDeployId + "/statuses?per_page=100&page=1");
  s.data.extra.get(path)[0].created_at = anchorFinished;
  s.data.extra.get(path)[0].state = "success";
  const held = await s.runCutover();
  assert.ok(held.holds.includes("LEGACY_DEPLOY_UNSETTLED"), JSON.stringify(held));
  assert.equal(held.inventory, null);
});

test("the pinned prior GitHub deployment inactivated by the verified release remains historical", async () => {
  const s = await setupCutover();
  const productionId = 8201296238;
  const head = "fcca996cafa06f5bc2876f348b7742877c98eb26";
  const oldUrl = `https://github.com/${policy.REPOSITORY}/actions/runs/46688305492/job/142788531806`;
  s.data.production.push({
    id: productionId,
    sha: head,
    environment: "production",
    created_at: "2026-12-01T16:12:31Z",
  });
  const inactive = {
    id: 23774243658,
    state: "inactive",
    creator: owner,
    environment: "production",
    created_at: "2026-12-02T20:48:01Z",
    log_url: oldUrl,
  };
  s.data.extra.set(s.atRoot("/deployments/" + productionId + "/statuses?per_page=100&page=1"), [
    inactive,
    { ...inactive, id: 23627265212, state: "success", created_at: "2026-12-01T17:38:53Z" },
  ]);
  const accepted = await s.runCutover();
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.checkpoint.earlierDeploymentsObserved, 2);
  assert.equal(accepted.inventory.deployments.length, 1);
  inactive.id++;
  assert.ok((await s.runCutover()).holds.includes("LEGACY_DEPLOY_UNSETTLED"));
});

test("a queue change, incomplete GitHub inventory or GitHub ref move defeats the provider checkpoint", async () => {
  for (const [change, reason] of [
    [(s) => (s.renderState.changedSecond = true), "LEGACY_RENDER_WATERMARK_CHANGED"],
    [(s) => (s.renderState.moveMainDuringSecond = true), "MAIN_REF_CONFLICT"],
    [(s) => (s.data.deploymentRunsPage.total_count = 101), "LEGACY_DEPLOY_UNSETTLED"],
    [
      (s) =>
        (s.data.beforeRequest = (url) => {
          if (url.includes("/deployments/" + anchorDeploymentId + "/statuses"))
            s.data.main = "f".repeat(40);
        }),
      "MAIN_REF_CONFLICT",
    ],
  ]) {
    const s = await setupCutover();
    change(s);
    const held = await s.runCutover();
    assert.ok(held.holds.includes(reason), JSON.stringify(held));
    assert.equal(held.inventory, null);
  }
});
