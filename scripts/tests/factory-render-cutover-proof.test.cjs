const assert = require("node:assert/strict");
const test = require("node:test");

const serviceId = "srv-abcdefghijklmnopqrst";
const origin = "https://api.render.com";
const servicePath = "/v1/services/" + serviceId;
const activeHead = "fcca996cafa06f5bc2876f348b7742877c98eb26";
const live = {
  id: "dep-abcdefghijklmnopqrst",
  commit: { id: activeHead, message: "Do not include commit messages in the proof" },
  status: "live",
  trigger: "deploy_hook",
  createdAt: "2026-12-01T17:35:10.123456Z",
  startedAt: "2026-12-01T17:35:10.125Z",
  finishedAt: "2026-12-01T17:38:44.344Z",
  updatedAt: "2026-12-01T17:38:44.344Z",
};
const older = {
  ...live,
  id: "dep-olderremoved",
  status: "deactivated",
  createdAt: "2026-11-25T18:35:10Z",
  startedAt: "2026-11-25T18:35:10Z",
  finishedAt: "2026-11-25T18:38:44Z",
  updatedAt: "2026-12-01T17:38:44Z",
};
const providerService = {
  id: serviceId,
  ownerId: "tea-testworkspace",
  repo: "https://github.com/haideearus/cypress-realworld-app",
  branch: "main",
  type: "web_service",
  suspended: "not_suspended",
  autoDeploy: "no",
  autoDeployTrigger: "off",
  updatedAt: "2026-11-25T12:00:00Z",
  serviceDetails: { plan: "free", url: "https://haide-software-factory.onrender.com" },
};

function fixture() {
  const reads = [];
  const routes = new Map([
    [servicePath, providerService],
    [servicePath + "/deploys?limit=100", [{ cursor: "cursor-live", deploy: live }]],
    [
      servicePath + "/deploys?limit=100&cursor=cursor-live",
      [{ cursor: "cursor-old", deploy: older }],
    ],
    [servicePath + "/deploys?limit=100&cursor=cursor-old", []],
    [servicePath + "/deploys/" + live.id, live],
  ]);
  const fetch = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin, origin);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer local-test-token");
    assert.equal(options.body, undefined);
    const path = url.pathname + url.search;
    reads.push(path);
    assert.ok(routes.has(path), path);
    return Response.json(routes.get(path));
  };
  const open = (options = {}) =>
    require("../factory/render-cutover-proof.cjs").readRenderCutover({
      serviceId,
      expectedHead: activeHead,
      token: "local-test-token",
      fetch,
      ...options,
    });
  return { reads, routes, open };
}

test("the exact public Render service and live head are bound through every cursor even if a page is short", async () => {
  const s = fixture();
  const proof = await s.open();
  assert.equal(proof.serviceId, serviceId);
  assert.equal(proof.live.head, activeHead);
  assert.equal(proof.live.createdAt, live.createdAt);
  assert.equal(proof.live.finishedAt, live.finishedAt);
  assert.equal(proof.live.deployId, live.id);
  assert.equal(proof.deploymentCount, 2);
  assert.match(proof.queueDigest, /^[a-f0-9]{64}$/);
  assert.ok(s.reads.includes(servicePath + "/deploys?limit=100&cursor=cursor-old"));
  assert.equal(JSON.stringify(proof).includes(live.commit.message), false);
  assert.equal(JSON.stringify(proof).includes("local-test-token"), false);
});

test("created, queued or unknown status anywhere in the service holds including older rows", async () => {
  for (const status of ["created", "queued", "pre_deploy_in_progress", "next_provider_status"]) {
    const s = fixture();
    s.routes.set(servicePath + "/deploys?limit=100&cursor=cursor-live", [
      { cursor: "cursor-old", deploy: { ...older, status } },
    ]);
    await assert.rejects(s.open(), { code: "LEGACY_RENDER_QUEUE_UNSETTLED" });
  }
});

test("a Render deploy created since the watermark is held even if it is terminal", async () => {
  const s = fixture();
  s.routes.set(servicePath + "/deploys?limit=100&cursor=cursor-live", [
    {
      cursor: "cursor-old",
      deploy: { ...older, status: "build_failed", createdAt: live.createdAt },
    },
  ]);
  await assert.rejects(s.open(), { code: "LEGACY_RENDER_POST_CHECKPOINT_DEPLOYMENT" });
});

test("changing deployment evidence, incomplete pagination and malformed service identity fail closed", async () => {
  const liveChanges = fixture();
  liveChanges.routes.set(servicePath + "/deploys/" + live.id, {
    ...live,
    updatedAt: "2026-12-01T17:38:45Z",
  });
  await assert.rejects(liveChanges.open(), { code: "LEGACY_RENDER_WATERMARK_CHANGED" });
  const loop = fixture();
  loop.routes.set(servicePath + "/deploys?limit=100&cursor=cursor-live", [
    { cursor: "cursor-live", deploy: older },
  ]);
  await assert.rejects(loop.open(), { code: "LEGACY_RENDER_CENSUS_INCOMPLETE" });
  const wrongService = fixture();
  wrongService.routes.set(servicePath, { ...providerService, autoDeployTrigger: "checksPass" });
  await assert.rejects(wrongService.open(), { code: "LEGACY_RENDER_SERVICE_UNSAFE" });
  await assert.rejects(fixture().open({ token: undefined }), {
    code: "LEGACY_RENDER_READ_AUTHORITY_UNAVAILABLE",
  });
  await assert.rejects(fixture().open({ expectedHead: "e".repeat(40) }), {
    code: "LEGACY_RENDER_LIVE_RELEASE_UNVERIFIED",
  });
});
