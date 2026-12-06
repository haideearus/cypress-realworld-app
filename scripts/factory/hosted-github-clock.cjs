const { createHmac, timingSafeEqual } = require("node:crypto");
const { ROOT } = require("./github.cjs");
const { expectedPublicRepository } = require("./offrunner-github.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const clockWorkflowPath = ".github/workflows/factory-hosted-clock.yml";
// Git blob of the reviewed schedule-only workflow. Changes must be reviewed together.
const clockWorkflowBlob = "7cf5fb834386e5bf09d3fcb28a5ee1b32259a2f1";
const maxClockWebhookBytes = 128_000;
const mediaType = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const signatureHeader = /^sha256=([a-f0-9]{64})$/;
const deliveryId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const gitSha = /^[a-f0-9]{40}$/;
const numericId = value => Number.isSafeInteger(value) && value > 0;
const reply = (status, code) => ({ status, code });
const testString = (pattern, value) => typeof value === "string" && pattern.test(value);
const actor = value => numericId(value?.id) && testString(/^[a-zA-Z0-9][a-zA-Z0-9[\]-]{0,100}$/, value.login);
const sameActor = (one, other) => actor(one) && one.id === other.id && one.login === other.login;
const noRunnerName = value => value === undefined || value === null || value === "";
const noRunnerGroup = value => value === undefined || value === null || value === 0;

function parseTime(value) {
  if (!testString(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/, value)) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const canonical = new Date(parsed).toISOString();
  return value === canonical || value === canonical.replace(/\.000Z$/, "Z") ? parsed : NaN;
}

function validClockRun(run, workflowId) {
  return numericId(run?.id) && run.workflow_id === workflowId && run.path === clockWorkflowPath &&
    run.run_attempt === 1 && run.event === "schedule" && run.status === "completed" &&
    ["success", "skipped"].includes(run.conclusion) && run.head_branch === "main" &&
    testString(gitSha, run.head_sha) && expectedPublicRepository(run.repository) &&
    expectedPublicRepository(run.head_repository) && actor(run.actor) && actor(run.triggering_actor);
}

function matchesLiveClockRun(run, wake, workflowId, current) {
  const signed = wake.run;
  if (!validClockRun(run, workflowId) || run.id !== signed.id || run.head_sha !== signed.head_sha ||
    run.conclusion !== signed.conclusion || !sameActor(run.actor, signed.actor) ||
    !sameActor(run.triggering_actor, signed.triggering_actor)) return false;
  const created = parseTime(run.created_at);
  const updated = parseTime(run.updated_at);
  // The run and its attempt can have different provider timestamps.
  return pickupWindowStart(created) === wake.tick && created <= updated && updated <= current;
}

function readGitHubClockDelivery({ headers, rawBody, secret, installationId, workflowId, now = Date.now }) {
  if (!testString(/^[!-~]{32,512}$/, secret) || !numericId(installationId) || !numericId(workflowId))
    return reply(503, "HOLD_CLOCK_CONFIGURATION");
  if (!testString(mediaType, headers?.["content-type"])) return reply(415, "INVALID_MEDIA_TYPE");
  if (!Buffer.isBuffer(rawBody)) return reply(400, "INVALID_CLOCK_PAYLOAD");
  if (rawBody.length > maxClockWebhookBytes) return reply(413, "CLOCK_PAYLOAD_TOO_LARGE");
  const signature = headers["x-hub-signature-256"];
  const match = typeof signature === "string" && signatureHeader.exec(signature);
  if (!match || !timingSafeEqual(createHmac("sha256", secret).update(rawBody).digest(), Buffer.from(match[1], "hex")))
    return reply(403, "UNTRUSTED_CLOCK_SIGNATURE");
  if (!testString(deliveryId, headers["x-github-delivery"])) return reply(400, "INVALID_CLOCK_DELIVERY");
  const event = headers["x-github-event"];
  if (event !== "workflow_run" && event !== "ping") return reply(204, "IGNORED_CLOCK_EVENT");

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return reply(400, "INVALID_CLOCK_PAYLOAD");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return reply(400, "INVALID_CLOCK_PAYLOAD");
  if (event === "ping")
    return numericId(payload.hook_id) && typeof payload.zen === "string" && payload.zen &&
      !Object.hasOwn(payload, "action") && !Object.hasOwn(payload, "workflow_run")
      ? reply(200, "CLOCK_WEBHOOK_READY")
      : reply(400, "INVALID_CLOCK_PING");
  if (payload.action !== "completed") return reply(204, "IGNORED_CLOCK_EVENT");
  if (!expectedPublicRepository(payload.repository) || payload.installation?.id !== installationId)
    return reply(403, "UNTRUSTED_CLOCK_INSTALLATION");
  const { workflow, workflow_run: run } = payload;
  if (workflow?.id !== workflowId && workflow?.path !== clockWorkflowPath &&
    run?.workflow_id !== workflowId && run?.path !== clockWorkflowPath)
    return reply(204, "IGNORED_CLOCK_EVENT");
  if (workflow?.id !== workflowId || workflow.path !== clockWorkflowPath || !validClockRun(run, workflowId))
    return reply(400, "INVALID_CLOCK_RUN");

  const created = parseTime(run.created_at);
  const updated = parseTime(run.updated_at);
  if (!Number.isFinite(created) || !Number.isFinite(updated) || created > updated)
    return reply(400, "INVALID_CLOCK_TIMESTAMPS");
  const current = now();
  const tick = pickupWindowStart(created);
  if (updated > current || tick !== pickupWindowStart(current)) return reply(409, "STALE_TICK");

  return { ...reply(202, "CLOCK_ACCEPTED"), wake: { run, tick } };
}

async function proveRunnerlessClock(reader, wake, workflowId, now) {
  const signed = wake.run;
  const runPath = `${ROOT}/actions/runs/${signed.id}`;
  const attemptPath = `${runPath}/attempts/1`;
  const [repo, main, run, attempt, source, page, artifacts] = await Promise.all([
    reader.request("GET", ROOT),
    reader.request("GET", `${ROOT}/branches/main`),
    reader.request("GET", runPath),
    reader.request("GET", attemptPath),
    reader.request("GET", `${ROOT}/contents/${clockWorkflowPath}?ref=${signed.head_sha}`),
    reader.readPage(`${attemptPath}/jobs?per_page=100`),
    reader.readPage(`${runPath}/artifacts?per_page=100`),
  ]);
  const current = now();
  if (!expectedPublicRepository(repo) || repo.default_branch !== "main" || main?.name !== "main" ||
    main.protected !== true || main.commit?.sha !== signed.head_sha ||
    !matchesLiveClockRun(run, wake, workflowId, current) || !matchesLiveClockRun(attempt, wake, workflowId, current) ||
    source?.type !== "file" || source.path !== clockWorkflowPath || source.sha !== clockWorkflowBlob ||
    page?.link !== null || page.value?.total_count !== 1 ||
    !Array.isArray(page.value.jobs) || page.value.jobs.length !== 1 ||
    artifacts?.link !== null || artifacts.value?.total_count !== 0 ||
    !Array.isArray(artifacts.value.artifacts) || artifacts.value.artifacts.length !== 0) return false;

  const [job] = page.value.jobs;
  return numericId(job?.id) && job.name === "tick" && job.run_id === signed.id &&
    job.run_attempt === 1 && job.head_sha === signed.head_sha && job.status === "completed" &&
    job.conclusion === "skipped" && (job.runner_id === null || job.runner_id === 0) &&
    noRunnerName(job.runner_name) && noRunnerName(job.runner_group_name) && noRunnerGroup(job.runner_group_id) &&
    Array.isArray(job.steps) && job.steps.length === 0;
}

function createGitHubClockReceiver({ secret, installationId, workflowId, makeReader, runTick, now = Date.now }) {
  if (!testString(/^[!-~]{32,512}$/, secret) || !numericId(installationId) || !numericId(workflowId) ||
    typeof makeReader !== "function" || typeof runTick !== "function" || typeof now !== "function")
    throw Error("Hosted GitHub clock configuration unavailable");

  let checkingTick;
  let latestTick = -1;
  const authenticate = ({ headers, rawBody }) =>
    readGitHubClockDelivery({ headers, rawBody, secret, installationId, workflowId, now });

  async function receive(request) {
    const delivery = authenticate(request);
    if (delivery.status !== 202) return delivery;
    const { wake } = delivery;
    const { tick } = wake;
    if (tick <= latestTick || tick === checkingTick) return reply(200, "DUPLICATE_TICK");
    if (checkingTick !== undefined) return reply(503, "HOLD_SUPERVISION_HOST");
    checkingTick = tick;
    const signal = request.signal ?? AbortSignal.timeout(60_000);

    try {
      let verified;
      try {
        const reader = await makeReader({ signal });
        verified = await proveRunnerlessClock(reader, wake, workflowId, now);
      } catch {
        verified = false;
      }
      if (tick !== pickupWindowStart(now())) return reply(409, "STALE_TICK");
      if (!verified || signal.aborted) return reply(503, "HOLD_CLOCK_EVIDENCE");

      latestTick = tick;
      const { code } = await runTick({ tick, signal });
      if (!testString(/^[A-Z_]{1,48}$/, code)) return reply(503, "HOLD_SUPERVISION_HOST");
      return reply(code.startsWith("HOLD_") ? 503 : 200, code);
    } catch {
      return reply(503, "HOLD_SUPERVISION_HOST");
    } finally {
      checkingTick = undefined;
    }
  }

  return Object.assign(receive, { authenticate });
}

module.exports = { clockWorkflowBlob, clockWorkflowPath, createGitHubClockReceiver, maxClockWebhookBytes, readGitHubClockDelivery };
