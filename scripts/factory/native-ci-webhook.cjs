const { createHmac, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { setTimeout: delay } = require("node:timers/promises");
const { SHA } = require("./lifecycle-contract.cjs");
const { CI_WORKFLOW, numericId, positive } = require("./native-ci-index.cjs");
const { createOffRunnerGitHub, expectedPublicRepository } = require("./offrunner-github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { bindReservedNativeCI } = require("./ci-admission.cjs");

const WEBHOOK_PATH = "/webhooks/factory/native-ci";
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_PENDING_BODIES = 16;
const MAX_ACTIVE_ATTEMPTS = 8;
const DELIVERY_DEADLINE_MS = 8500;
const MEDIA_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const DELIVERY_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SIGNATURE = /^sha256=([a-f0-9]{64})$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,199}$/;
const RETRY_HOLDS = new Set([
  "HOLD_CI_LEDGER_CHANGED",
  "HOLD_CI_EVIDENCE_UNAVAILABLE",
  "HOLD_CI_RESERVATION",
  "HOLD_CI_REQUIRES_FULL_RERUN",
]);
const UNAVAILABLE = new Set(["HOLD_CI_LEDGER_CHANGED", "HOLD_CI_EVIDENCE_UNAVAILABLE"]);

function enabled(env) {
  return (
    env.FACTORY_LIFECYCLE_MODE === "runner-time" &&
    env.FACTORY_NATIVE_CI_RECEIVER === "offrunner-reserved"
  );
}

function readConfig(env) {
  const secret = env.FACTORY_NATIVE_CI_WEBHOOK_SECRET;
  const workflow = env.FACTORY_NATIVE_CI_WEBHOOK_WORKFLOW_ID;
  const installation = env.FACTORY_NATIVE_CI_APP_INSTALLATION_ID;
  const appId = env.FACTORY_NATIVE_CI_APP_ID;
  const keyFile = env.FACTORY_NATIVE_CI_APP_KEY_FILE;
  if (
    typeof secret !== "string" ||
    !/^[!-~]{32,512}$/.test(secret) ||
    ![workflow, installation, appId].every(numericId) ||
    typeof keyFile !== "string" ||
    !keyFile
  )
    throw Error("Native CI webhook configuration unavailable");
  return {
    secret,
    workflowId: Number(workflow),
    installationId: Number(installation),
    appId,
    keyFile,
  };
}

function validSignature(rawBody, header, secret) {
  const match = typeof header === "string" && SIGNATURE.exec(header);
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(match[1], "hex"));
}

function headerStatus(headers) {
  if (!MEDIA_TYPE.test(headers["content-type"] ?? "")) return 415;
  if (!SIGNATURE.test(headers["x-hub-signature-256"] ?? "")) return 401;
  if (!DELIVERY_ID.test(headers["x-github-delivery"] ?? "")) return 400;
  return null;
}

function identifyDelivery(payload, config) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { status: 400 };
  if (!["requested", "in_progress"].includes(payload.action)) return { status: 204 };
  if (
    !expectedPublicRepository(payload.repository) ||
    payload.installation?.id !== config.installationId
  )
    return { status: 403 };
  const run = payload.workflow_run;
  if (payload.workflow?.id !== config.workflowId || payload.workflow.path !== CI_WORKFLOW)
    return { status: 204 };
  if (
    !positive(payload.sender?.id) ||
    typeof payload.sender.login !== "string" ||
    !positive(run?.id) ||
    !positive(run.run_attempt) ||
    run.run_attempt > 51 ||
    run.workflow_id !== config.workflowId ||
    run.path !== CI_WORKFLOW ||
    !["push", "pull_request"].includes(run.event) ||
    !["requested", "queued", "pending", "waiting", "in_progress"].includes(run.status) ||
    (payload.action === "in_progress" && run.status !== "in_progress") ||
    typeof run.head_sha !== "string" ||
    !SHA.test(run.head_sha) ||
    typeof run.head_branch !== "string" ||
    !BRANCH.test(run.head_branch) ||
    run.head_branch.includes("..") ||
    (run.event === "push") !== (run.head_branch === "main") ||
    !expectedPublicRepository(run.repository) ||
    !expectedPublicRepository(run.head_repository) ||
    !positive(run.actor?.id) ||
    !positive(run.triggering_actor?.id)
  )
    return { status: 400 };
  return {
    runId: String(run.id),
    runAttempt: run.run_attempt,
    notification: {
      workflowId: run.workflow_id,
      repositoryId: run.repository.id,
      event: run.event,
      head: run.head_sha,
      branch: run.head_branch,
      actorId: run.actor.id,
      triggeringActorId: run.triggering_actor.id,
    },
  };
}

function createNativeCIWebhook({
  env = process.env,
  makeApi = createOffRunnerGitHub,
  makeStore = (api) => new LifecycleStore(api, { writeEnabled: true }),
  bind = bindReservedNativeCI,
  sleep = delay,
} = {}) {
  if (!enabled(env)) return async () => 404;
  const { secret, workflowId, ...app } = readConfig(env);
  const active = new Map();
  async function bindDelivery(input, signal) {
    try {
      const api = await makeApi({
        ...app,
        permissions: { actions: "read", contents: "write", pull_requests: "read" },
        signal,
      });
      const store = makeStore(api);
      let result;
      for (let attempt = 0; attempt < 3; attempt++) {
        signal.throwIfAborted();
        result = await bind({ ...input, store, api });
        if (result.ok || !RETRY_HOLDS.has(result.reason)) break;
        if (attempt < 2) await sleep(350, null, { signal });
      }
      return UNAVAILABLE.has(result.reason) ? 503 : 204;
    } catch {
      return 503;
    }
  }
  return async ({ headers, rawBody, signal = AbortSignal.timeout(DELIVERY_DEADLINE_MS) }) => {
    if (!Buffer.isBuffer(rawBody)) return 400;
    if (rawBody.length > MAX_BODY_BYTES) return 413;
    const invalid = headerStatus(headers);
    if (invalid) return invalid;
    if (!validSignature(rawBody, headers["x-hub-signature-256"], secret)) return 401;
    if (headers["x-github-event"] !== "workflow_run") return 204;
    let payload;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    } catch {
      return 400;
    }
    const delivery = identifyDelivery(payload, { ...app, workflowId });
    if (delivery.status) return delivery.status;
    const key = JSON.stringify(delivery);
    if (!active.has(key)) {
      if (active.size >= MAX_ACTIVE_ATTEMPTS) return 503;
      // Delivery headers are not in the MAC. Use the signed attempt identity
      // for in-flight dedupe and the durable grant/CAS for completed replay.
      active.set(
        key,
        bindDelivery(delivery, signal).finally(() => active.delete(key))
      );
    }
    return active.get(key);
  };
}

function readRawBody(req, signal) {
  return new Promise((resolve) => {
    let bytes = 0;
    const chunks = [];
    const finish = (result) => {
      req.pause();
      req.removeListener("data", data);
      req.removeListener("end", end);
      req.removeListener("aborted", aborted);
      signal.removeEventListener("abort", timeout);
      resolve(result);
    };
    const data = (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) finish({ status: 413 });
      else chunks.push(chunk);
    };
    const end = () => finish({ rawBody: Buffer.concat(chunks, bytes) });
    const aborted = () => finish({ status: 400 });
    const timeout = () => finish({ status: 503 });
    req.on("data", data).once("end", end).once("aborted", aborted).once("error", aborted);
    signal.addEventListener("abort", timeout, { once: true });
  });
}

function createNativeCIWebhookServer(options = {}) {
  const env = options.env ?? process.env;
  const handle = createNativeCIWebhook(options);
  let pendingBodies = 0;
  const server = createServer(
    {
      headersTimeout: 5000,
      requestTimeout: DELIVERY_DEADLINE_MS,
      connectionsCheckingInterval: 1000,
    },
    async (req, res) => {
      const send = (status) => {
        if (!res.headersSent && !res.destroyed)
          res.writeHead(status, { Connection: "close" }).end();
      };
      if (!enabled(env) || req.method !== "POST" || req.url !== WEBHOOK_PATH) return send(404);
      const signal = AbortSignal.timeout(DELIVERY_DEADLINE_MS);
      const headers = Object.fromEntries(
        Object.entries(req.headersDistinct).map(([name, values]) => [
          name,
          values.length === 1 ? values[0] : null,
        ])
      );
      if (Object.hasOwn(headers, "content-encoding") && headers["content-encoding"] !== "identity")
        return send(415);
      if (Number(headers["content-length"]) > MAX_BODY_BYTES) return send(413);
      const invalid = headerStatus(headers);
      if (invalid) return send(invalid);
      if (pendingBodies >= MAX_PENDING_BODIES) return send(503);
      const onDeadline = () => send(503);
      signal.addEventListener("abort", onDeadline, { once: true });
      try {
        pendingBodies += 1;
        const body = await readRawBody(req, signal).finally(() => (pendingBodies -= 1));
        send(body.status ?? (await handle({ rawBody: body.rawBody, headers, signal })));
      } catch {
        send(503);
      } finally {
        signal.removeEventListener("abort", onDeadline);
      }
    }
  );
  server.maxConnections = 2 * MAX_PENDING_BODIES;
  return server;
}

if (require.main === module) {
  try {
    const port = Number(process.env.PORT ?? "3002");
    if (!enabled(process.env) || !positive(port) || port > 65535) throw Error();
    createNativeCIWebhookServer()
      .once("error", () => {
        process.stderr.write("Native CI receiver unavailable.\n");
        process.exitCode = 1;
      })
      .listen(port, "127.0.0.1");
  } catch {
    process.stderr.write("Native CI receiver unavailable.\n");
    process.exitCode = 1;
  }
}

module.exports = { createNativeCIWebhook, createNativeCIWebhookServer };
