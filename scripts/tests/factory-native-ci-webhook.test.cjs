const assert = require("node:assert/strict");
const { createHmac, generateKeyPairSync, verify } = require("node:crypto");
const { mkdtemp, writeFile, unlink, rmdir } = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { PassThrough, Readable } = require("node:stream");
const test = require("node:test");

const secret = "local-webhook-fixture-key-0123456789abcdef";
const installationId = 123;
const workflowId = 42;
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const workflowPath = ".github/workflows/factory-ci.yml";
const env = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_NATIVE_CI_RECEIVER: "offrunner-reserved",
  FACTORY_NATIVE_CI_WEBHOOK_SECRET: secret,
  FACTORY_NATIVE_CI_WEBHOOK_WORKFLOW_ID: String(workflowId),
  FACTORY_NATIVE_CI_APP_INSTALLATION_ID: String(installationId),
  FACTORY_NATIVE_CI_APP_ID: "222",
  FACTORY_NATIVE_CI_APP_KEY_FILE: path.resolve("fixture-app-key.pem"),
};
const payload = {
  action: "requested",
  repository: repo,
  installation: { id: installationId },
  sender: { id: 457, login: "factory-test[bot]" },
  workflow: { id: workflowId, path: workflowPath },
  workflow_run: {
    id: 987,
    run_attempt: 1,
    workflow_id: workflowId,
    path: workflowPath,
    event: "pull_request",
    status: "queued",
    head_branch: "agent/factory-8",
    head_sha: "a".repeat(40),
    repository: repo,
    head_repository: repo,
    actor: { id: 457 },
    triggering_actor: { id: 457 },
  },
};

function delivery(value = payload, { event = "workflow_run", signingSecret = secret } = {}) {
  const rawBody = Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  const signature = createHmac("sha256", signingSecret).update(rawBody).digest("hex");
  return {
    rawBody,
    headers: {
      "x-hub-signature-256": "sha256=" + signature,
      "x-github-event": event,
      "x-github-delivery": "43fd42f4-d26f-4ae1-bd2f-aa021ac58c6e",
      "content-type": "application/json",
    },
    signal: AbortSignal.timeout(8000),
  };
}

function createHandler({
  handlerEnv = env,
  finish = async () => ({ ok: true }),
  connector = async () => ({}),
} = {}) {
  const calls = [];
  const { createNativeCIWebhook } = require("../factory/native-ci-webhook.cjs");
  const handle = createNativeCIWebhook({
    env: handlerEnv,
    makeApi: connector,
    makeStore: () => ({}),
    bind: async (input) => {
      calls.push(input);
      return finish(input);
    },
    sleep: async () => {},
  });
  return { calls, handle };
}

test("the webhook defaults off and rejects invalid authentication and oversized bodies before I/O", async () => {
  const { calls, handle } = createHandler({
    connector: async () => assert.fail("Bearer token requested for an unauthenticated delivery"),
  });
  const enabled = delivery();
  const off = createHandler({ handlerEnv: {} });
  assert.equal(await off.handle(enabled), 404);
  assert.equal(await handle(delivery(payload, { signingSecret: secret + "x" })), 401);
  const tampered = delivery();
  tampered.rawBody = Buffer.concat([tampered.rawBody, Buffer.from(" ")]);
  assert.equal(await handle(tampered), 401);
  assert.equal(await handle(delivery("x".repeat(1024 * 1024 + 1))), 413);
  assert.equal(await handle(delivery("{")), 400);
  assert.deepEqual(calls, []);
});

test("only the correct publicly hosted App installation and exact signed workflow attempt nominate a bind", async () => {
  const { calls, handle } = createHandler();
  for (const bad of [
    { ...payload, repository: { ...repo, private: true } },
    { ...payload, installation: { id: 678 } },
    { ...payload, sender: { id: "457" } },
    { ...payload, workflow: { ...payload.workflow, id: 8 } },
    { ...payload, workflow_run: { ...payload.workflow_run, head_repository: { ...repo, id: 2 } } },
    { ...payload, workflow_run: { ...payload.workflow_run, run_attempt: 0 } },
  ])
    await handle(delivery(bad));
  assert.equal(await handle(delivery({ ...payload, action: "completed" })), 204);
  assert.equal(await handle(delivery(payload, { event: "push" })), 204);
  assert.deepEqual(calls, []);
  assert.equal(await handle(delivery()), 204);
  assert.deepEqual(calls[0].notification, {
    workflowId,
    repositoryId: repo.id,
    event: "pull_request",
    head: "a".repeat(40),
    branch: "agent/factory-8",
    actorId: 457,
    triggeringActorId: 457,
  });
  assert.equal(calls[0].runId, "987");
  assert.equal(calls[0].runAttempt, 1);
});

test("overlapping notifications share one exact operation and retry only bounded transient holds", async () => {
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  let first = true;
  const { calls, handle } = createHandler({
    finish: async () => {
      if (!first) return { ok: true };
      first = false;
      await pending;
      return { ok: false, reason: "HOLD_CI_LEDGER_CHANGED" };
    },
  });
  const requested = handle(delivery());
  const started = handle(
    delivery({
      ...payload,
      action: "in_progress",
      workflow_run: { ...payload.workflow_run, status: "in_progress" },
    })
  );
  release();
  assert.deepEqual(await Promise.all([requested, started]), [204, 204]);
  assert.equal(calls.length, 2);
  const unavailable = createHandler({
    finish: async () => ({ ok: false, reason: "HOLD_CI_EVIDENCE_UNAVAILABLE" }),
  });
  assert.equal(await unavailable.handle(delivery()), 503);
  assert.equal(unavailable.calls.length, 3);
  const stopped = createHandler({ finish: async () => ({ ok: false, reason: "FACTORY_STOPPED" }) });
  assert.equal(await stopped.handle(delivery()), 204);
  assert.equal(stopped.calls.length, 1);
});

test("the hosted prompt job's legacy automatic path is suppressed only by explicit opt-in", () => {
  const source = readFileSync(
    path.join(__dirname, "../../.github/workflows/factory-ci-admission.yml"),
    "utf8"
  );
  assert.match(
    source,
    /github\.event\.action != 'completed' &&\s*vars\.FACTORY_NATIVE_CI_RECEIVER != 'offrunner-reserved'/
  );
  assert.match(source, /github\.event\.action == 'completed'/);
  assert.match(
    source,
    /github\.actor == github\.triggering_actor &&\s*vars\.FACTORY_NATIVE_CI_RECEIVER != 'offrunner-reserved'/
  );
});

test("the Node receiver verifies the raw stream, bounds chunked bodies and rejects ambiguous encodings", async () => {
  const { createNativeCIWebhookServer } = require("../factory/native-ci-webhook.cjs");
  let bound = 0;
  const server = createNativeCIWebhookServer({
    env,
    makeApi: async () => ({}),
    makeStore: () => ({}),
    bind: async () => {
      bound += 1;
      return { ok: true };
    },
  });
  const { rawBody, headers } = delivery();
  const plain = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, [value]]));
  const request = (chunks, extra = {}) =>
    new Promise((resolve) => {
      const stream = Object.assign(Readable.from(chunks), {
        url: "/webhooks/factory/native-ci",
        method: "POST",
        headersDistinct: { ...plain, ...extra },
      });
      server.emit("request", stream, { writeHead: (status) => ({ end: () => resolve(status) }) });
    });
  assert.equal(await request([rawBody.subarray(0, 15), rawBody.subarray(15)]), 204);
  assert.equal(await request([Buffer.alloc(1024 * 1024), Buffer.alloc(1)]), 413);
  assert.equal(await request([rawBody], { "content-encoding": ["gzip", "identity"] }), 415);
  assert.equal(bound, 1);
});

test("the Node receiver rejects excess unauthenticated streams before buffering them", async () => {
  const { createNativeCIWebhookServer } = require("../factory/native-ci-webhook.cjs");
  const server = createNativeCIWebhookServer({
    env,
    makeApi: async () => ({}),
    makeStore: () => ({}),
    bind: async () => ({ ok: true }),
  });
  const { rawBody, headers } = delivery();
  const headersDistinct = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name, [value]])
  );
  const start = () => {
    const stream = Object.assign(new PassThrough(), {
      url: "/webhooks/factory/native-ci",
      method: "POST",
      headersDistinct,
    });
    const status = new Promise((resolve) => {
      server.emit("request", stream, { writeHead: (code) => ({ end: () => resolve(code) }) });
    });
    return { stream, status };
  };
  const held = Array.from({ length: 16 }, start);
  const overflow = start();
  overflow.stream.end(rawBody);
  try {
    assert.equal(await overflow.status, 503);
  } finally {
    for (const { stream } of held) stream.end("unsigned");
  }
  assert.deepEqual(await Promise.all(held.map(({ status }) => status)), Array(16).fill(401));
  const admitted = start();
  admitted.stream.end(rawBody);
  assert.equal(await admitted.status, 204);
});

test("scoped GitHub App authentication signs a short JWT and mints only for the target installation and repository", async (t) => {
  const { createOffRunnerGitHub } = require("../factory/offrunner-github.cjs");
  const folder = await mkdtemp(path.join(tmpdir(), "factory-offrunner-test-"));
  const keyFile = path.join(folder, "fixture.pem");
  t.after(async () => {
    await unlink(keyFile);
    await rmdir(folder);
  });
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(keyFile, privateKey.export({ type: "pkcs1", format: "pem" }));
  const permissions = { actions: "write", contents: "write" };
  const clock = Date.parse("2026-12-02T09:00:00Z");
  const controller = new AbortController();
  const requests = [];
  const fetch = async (target, options) => {
    requests.push(String(target));
    if (options.method === "GET") {
      assert.equal(options.headers.Authorization, "Bearer fixture-token");
      assert.equal(options.signal.aborted, false);
      return Response.json(repo);
    }
    assert.equal(String(target), "https://api.github.com/app/installations/123/access_tokens");
    assert.deepEqual(JSON.parse(options.body), { repository_ids: [repo.id], permissions });
    const jwt = options.headers.Authorization.slice("Bearer ".length).split(".");
    assert.deepEqual(JSON.parse(Buffer.from(jwt[1], "base64url")), {
      iat: clock / 1000 - 60,
      exp: clock / 1000 + 540,
      iss: "222",
    });
    assert.equal(
      verify(
        "RSA-SHA256",
        Buffer.from(jwt.slice(0, 2).join(".")),
        publicKey,
        Buffer.from(jwt[2], "base64url")
      ),
      true
    );
    return Response.json({
      token: "fixture-token",
      permissions: { ...permissions, metadata: "read" },
      repositories: [repo],
      expires_at: new Date(clock + 3600000).toISOString(),
    });
  };
  const input = {
    appId: 222,
    installationId: 123,
    keyFile,
    permissions,
    fetch,
    now: () => clock,
    signal: controller.signal,
  };
  const client = await createOffRunnerGitHub(input);
  assert.deepEqual(await client.request("GET", "/repos/" + repo.full_name), repo);
  assert.equal(requests.length, 2);
  controller.abort();
  await assert.rejects(() => client.request("GET", "/repos/" + repo.full_name));
  assert.equal(requests.length, 2);
  await assert.rejects(() =>
    createOffRunnerGitHub({ ...input, permissions: { ...permissions, issues: "write" } })
  );
  const { createQuotaApprovalGitHub } = require("../factory/offrunner-github.cjs");
  let widened = false;
  const quotaFetch = async (target, options) => {
    assert.equal(String(target), "https://api.github.com/app/installations/188163703/access_tokens");
    const body = JSON.parse(options.body);
    assert.deepEqual(body, { repository_ids: [repo.id], permissions: { deployments: "write" } });
    const jwt = options.headers.Authorization.slice(7).split(".");
    assert.equal(JSON.parse(Buffer.from(jwt[1], "base64url")).iss, "6021221");
    assert.equal(verify("RSA-SHA256", Buffer.from(jwt.slice(0, 2).join(".")), publicKey,
      Buffer.from(jwt[2], "base64url")), true);
    return Response.json({
      token: "fixture-quota", repositories: [repo], expires_at: new Date(clock + 3600000).toISOString(),
      permissions: { deployments: "write", metadata: "read", ...(widened ? { contents: "write" } : {}) },
    });
  };
  const quotaInput = { ...input, fetch: quotaFetch, signal: undefined };
  assert.ok(await createQuotaApprovalGitHub(quotaInput));
  widened = true;
  await assert.rejects(() => createQuotaApprovalGitHub(quotaInput));
});
