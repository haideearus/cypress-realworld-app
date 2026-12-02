const c = require("./lifecycle-contract.cjs");

const ORIGIN = "https://api.render.com";
const APP = "https://haide-software-factory.onrender.com";
const REPO = "https://github.com/haideearus/cypress-realworld-app";
const SERVICE_ID = /^srv-[a-zA-Z0-9]{12,64}$/;
const DEPLOY_ID = /^dep-[a-zA-Z0-9]{8,64}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const TERMINAL = new Set([
  "live",
  "deactivated",
  "build_failed",
  "update_failed",
  "canceled",
  "pre_deploy_failed",
]);
const time = (s) => typeof s === "string" && TIME.test(s) && Number.isFinite(Date.parse(s));
const fail = (code) => c.fail(code, code);

function renderReader({ token, fetch, signal }) {
  if (
    typeof token !== "string" ||
    token.length > 1000 ||
    !/^[\x21-\x7e]+$/.test(token) ||
    typeof fetch !== "function"
  )
    fail("LEGACY_RENDER_READ_AUTHORITY_UNAVAILABLE");
  return async (path, params) => {
    const url = new URL(path, ORIGIN);
    if (params) url.search = new URLSearchParams(params);
    const deadline = AbortSignal.timeout(10000);
    let response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer " + token,
          "Cache-Control": "no-cache",
        },
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
    }
    if ([401, 403].includes(response?.status)) fail("LEGACY_RENDER_READ_AUTHORITY_UNAVAILABLE");
    if (response?.status !== 200) fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
    try {
      const body = await response.text();
      if (body.length > 1024 * 1024) fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
      return JSON.parse(body);
    } catch {
      fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
    }
  };
}

function serviceState(row, serviceId) {
  if (
    row?.id !== serviceId ||
    typeof row.ownerId !== "string" ||
    !/^(?:tea|usr)-[a-zA-Z0-9]{8,64}$/.test(row.ownerId) ||
    ![REPO, REPO + ".git"].includes(row.repo) ||
    row.branch !== "main" ||
    row.type !== "web_service" ||
    row.suspended !== "not_suspended" ||
    row.serviceDetails?.plan !== "free" ||
    ![APP, APP + "/"].includes(row.serviceDetails?.url) ||
    (row.autoDeployTrigger ?? (row.autoDeploy === "no" ? "off" : null)) !== "off" ||
    (row.autoDeploy !== undefined && row.autoDeploy !== "no") ||
    !time(row.updatedAt)
  )
    fail("LEGACY_RENDER_SERVICE_UNSAFE");
  return { ownerId: row.ownerId, updatedAt: row.updatedAt };
}

function deployState(row) {
  if (typeof row?.id !== "string" || !DEPLOY_ID.test(row.id))
    fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
  if (!TERMINAL.has(row.status)) fail("LEGACY_RENDER_QUEUE_UNSETTLED");
  if (
    !time(row.createdAt) ||
    !time(row.updatedAt) ||
    Date.parse(row.createdAt) > Date.parse(row.updatedAt)
  )
    fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
  for (const value of [row.startedAt, row.finishedAt]) {
    if (value != null && !time(value)) fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
  }
  return {
    deployId: row.id,
    head: c.stringMatch(c.SHA, row.commit?.id) ? row.commit.id : null,
    status: row.status,
    trigger: row.trigger === "deploy_hook" ? "deploy_hook" : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    startedAt: row.startedAt ?? null,
    finishedAt: row.finishedAt ?? null,
  };
}

async function listDeployments(read, path) {
  const rows = new Map(),
    cursors = new Set();
  let cursor;
  for (let page = 0; page <= 10; page++) {
    const result = await read(path, cursor ? { limit: "100", cursor } : { limit: "100" });
    if (!Array.isArray(result) || result.length > 100) fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
    if (!result.length)
      return [...rows.values()].sort((a, b) => a.deployId.localeCompare(b.deployId));
    for (const item of result) {
      const deployment = deployState(item?.deploy);
      if (
        typeof item?.cursor !== "string" ||
        !/^[\x21-\x7e]{1,2048}$/.test(item.cursor) ||
        cursors.has(item.cursor) ||
        rows.has(deployment.deployId)
      )
        fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
      cursor = item.cursor;
      cursors.add(cursor);
      rows.set(deployment.deployId, deployment);
    }
  }
  fail("LEGACY_RENDER_CENSUS_INCOMPLETE");
}

async function readRenderCutover({
  serviceId,
  expectedHead,
  expectedDeployId,
  token,
  fetch = globalThis.fetch,
  signal,
}) {
  if (typeof serviceId !== "string" || !SERVICE_ID.test(serviceId))
    fail("LEGACY_RENDER_SERVICE_ID_REQUIRED");
  const read = renderReader({ token, fetch, signal });
  const path = "/v1/services/" + serviceId;
  const service = serviceState(await read(path), serviceId);
  const deployments = await listDeployments(read, path + "/deploys");
  const liveRows = deployments.filter((row) => row.status === "live");
  const [live] = liveRows;
  if (
    liveRows.length !== 1 ||
    !live.head ||
    live.head !== expectedHead ||
    (expectedDeployId && live.deployId !== expectedDeployId) ||
    live.trigger !== "deploy_hook" ||
    !live.startedAt ||
    !live.finishedAt ||
    Date.parse(live.createdAt) > Date.parse(live.startedAt) ||
    Date.parse(live.startedAt) > Date.parse(live.finishedAt) ||
    Date.parse(live.finishedAt) > Date.parse(live.updatedAt)
  )
    fail("LEGACY_RENDER_LIVE_RELEASE_UNVERIFIED");
  if (
    deployments.some(
      (row) =>
        row.deployId !== live.deployId && Date.parse(row.createdAt) >= Date.parse(live.createdAt)
    )
  )
    fail("LEGACY_RENDER_POST_CHECKPOINT_DEPLOYMENT");
  const individual = deployState(await read(path + "/deploys/" + live.deployId));
  if (c.hash(individual) !== c.hash(live)) fail("LEGACY_RENDER_WATERMARK_CHANGED");
  return {
    serviceId,
    service,
    live,
    deploymentCount: deployments.length,
    queueDigest: c.hash(deployments),
  };
}

module.exports = { readRenderCutover };
