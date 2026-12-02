const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { ROOT } = require("../factory/github.cjs");
const { collectLegacyInventory } = require("../factory/lifecycle-migration-inventory.cjs");
const { SWITCHES } = require("../factory/stop-contract.cjs");
const { seed } = require("./helpers/lifecycle-fixture.cjs");

const deployPath = ".github/workflows/factory-deploy.yml";
const workflowFile = readFileSync(resolve(__dirname, "../..", deployPath));
const workflowBlob = createHash("sha1")
  .update("blob " + workflowFile.length + "\0")
  .update(workflowFile)
  .digest("hex");
const main = "a".repeat(40);
const workflowId = 417660213;
const earlier = "2026-12-02T18:54:01Z";
const later = "2026-12-02T18:54:02Z";
const holdPath = "/actions/variables/FACTORY_DEPLOYMENT_HOLD";
const fileAt = (path) => "/contents/" + path + "?ref=" + main;

async function fixture() {
  const legacy = await seed();
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
  const owner = { id: 101267861, login: "haideearus", type: "User" };
  const control = {
    value: "true",
    updated: earlier,
    blob: workflowBlob,
    workflow: "active",
    holdReads: 0,
    censusReads: 0,
  };
  const currentFiles = {
    [deployPath]: () => control.blob,
    "scripts/factory/deploy.cjs": () => "cdfabd6e3a36f37a59db1757c26ccf94ac1e5099",
    "scripts/factory/deploy-render.cjs": () => "5a3197db3bfc773e89e12d3a946275a799cd10cd",
  };
  const api = {
    authenticatedUser: async () => owner,
    async readPage(path) {
      return { value: await this.request("GET", path), link: null };
    },
    async request(method, endpoint, body) {
      assert.equal(method, "GET");
      assert.equal(body, undefined);
      const path = endpoint.slice(ROOT.length);
      if (path === "") return repo;
      if (path === "/branches/main")
        return { name: "main", protected: true, commit: { sha: main } };
      if (path === "/git/ref/heads/main") return { object: { sha: main } };
      if (path === "/actions/workflows/factory-deploy.yml")
        return { id: workflowId, state: control.workflow, path: deployPath, updated_at: earlier };
      if (path === holdPath) {
        control.holdReads++;
        if (control.value === null) throw Object.assign(Error("Variable absent"), { status: 404 });
        return {
          name: "FACTORY_DEPLOYMENT_HOLD",
          value: control.value,
          updated_at: control.changeOnClose && control.holdReads > 1 ? later : control.updated,
        };
      }
      for (const name of SWITCHES)
        if (path === "/actions/variables/" + name)
          return { name, value: "false", updated_at: earlier };
      for (const [file, blob] of Object.entries(currentFiles))
        if (path === fileAt(file)) return { type: "file", path: file, sha: blob() };
      if (path.startsWith("/actions/runs?status=")) {
        control.censusReads++;
        const status = control.activeStatus;
        const runs =
          status && path.startsWith("/actions/runs?status=" + status + "&")
            ? [{ id: 12, status, repository: repo }]
            : [];
        return { total_count: runs.length, workflow_runs: runs };
      }
      if (path.startsWith("/actions/workflows/" + workflowId + "/runs?"))
        return { total_count: 0, workflow_runs: [] };
      if (path.startsWith("/deployments?environment=production")) return [];
      return legacy.api.request(method, endpoint);
    },
  };
  const collect = () =>
    collectLegacyInventory({
      api,
      expectedRef: legacy.ref,
      expectedMainRef: main,
      now: () => Date.parse("2026-12-02T18:57:00Z"),
    });
  return { collect, control };
}

test("the deployment hold gates both jobs while preserving their normal selectors and approval", () => {
  const { jobs } = yaml.load(workflowFile.toString("utf8"));
  for (const job of [jobs.prepare, jobs.deploy])
    assert.match(job.if, /^\$\{\{\s*vars\.FACTORY_DEPLOYMENT_HOLD != 'true' &&/);
  assert.match(jobs.prepare.if, /github\.actor == 'haideearus'/);
  assert.match(jobs.prepare.if, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(jobs.deploy.if, /needs\.prepare\.result == 'success'/);
  assert.equal(jobs.deploy.environment.name, "production");
});

test("migration accepts the exact active workflow and unchanged hold surrounding the run census", async () => {
  const { collect, control } = await fixture();
  const result = await collect();
  assert.deepEqual(result.holds, []);
  assert.equal(result.ok, true);
  assert.equal(result.frozen.deploymentFrozenAt, earlier);
  assert.equal(result.frozen.deploymentHoldBlob, workflowBlob);
  assert.equal(control.holdReads, 2);
  assert.equal(control.censusReads, 10);
});

test("migration refuses an absent hold, wrong workflow bytes, an inactive workflow, or hold drift", async () => {
  for (const [override, reason] of [
    [{ value: null }, "LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE"],
    [{ value: "false" }, "LEGACY_DEPLOYMENT_UNFROZEN"],
    [{ blob: "b".repeat(40) }, "LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE"],
    [{ workflow: "disabled_manually" }, "LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE"],
    [{ updated: "2026-12-02T19:00:00Z" }, "LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE"],
    [{ changeOnClose: true }, "LEGACY_FREEZE_CHANGED"],
    [{ activeStatus: "waiting" }, "LEGACY_WORKER_UNSETTLED"],
  ]) {
    const { collect, control } = await fixture();
    Object.assign(control, override);
    const result = await collect();
    assert.equal(result.ok, false);
    assert.equal(result.inventory, null);
    assert.ok(result.holds.includes(reason), JSON.stringify({ override, holds: result.holds }));
  }
});
