const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const {
  checkQualification,
  createWakeQualification,
  isQualificationRun,
  qualificationTransport,
  qualifyPublic,
} = require("../runtime-authorization/qualification.cjs");
const { hash } = require("../factory/lifecycle-contract.cjs");

const root = "/repos/haideearus/cypress-realworld-app";
const commit = "b".repeat(40);
const digest = "d".repeat(64);
const checkpoint = { commit: "a".repeat(40), revision: 1, digest };
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const synthetic = (name) => hash("synthetic-runtime-authorization-v1:never-admit:" + name);
const expected = {
  controllerDigest: synthetic("controller"),
  sdkDigest: synthetic("sdk"),
  policyDigest: synthetic("policy"),
  scopeDigest: synthetic("scope"),
  policyExpiresAt: expiresAt,
};
const receipt = {
  version: 1,
  config: JSON.stringify({ issuerSpki: "A".repeat(59), checkpoint }),
  expected,
  revision: 2,
  commit,
  digest,
  expiresAt,
};
const config = JSON.stringify(receipt);

test("exact immutable revision, commit and digest are required for qualification", async () => {
  const api = {};
  const run = (inspect) =>
    checkQualification({ raw: config, makeReader: async () => api, inspect });
  assert.deepEqual(
    await run(async (input) => {
      assert.equal(input.config, receipt.config);
      assert.equal(input.api, api);
      assert.deepEqual(input.expected, expected);
      return { code: "MATCH", revision: 2, commit, digest };
    }),
    { code: "MATCH", revision: 2, commit, digest }
  );
  assert.deepEqual(await run(async () => ({ code: "MATCH", revision: 1, commit, digest })), {
    code: "PIN_MISMATCH",
  });
});

test("invalid qualification input cannot construct a credentialed reader", async () => {
  assert.deepEqual(
    await checkQualification({
      raw: "{}",
      makeReader() {
        assert.fail();
      },
    }),
    { code: "INVALID_CONFIGURATION" }
  );
});

test("an expired fixture stops retries before scoped authentication", async () => {
  assert.deepEqual(
    await checkQualification({
      raw: config,
      now: () => Date.parse(expiresAt),
      makeReader() {
        assert.fail();
      },
    }),
    { code: "EXPIRED" }
  );
});

test("timeouts retry on later signed ticks and a match completes the probe", async () => {
  const outcomes = ["APP_AUTH_TIMEOUT", "READ_TIMEOUT", "MATCH"];
  const ticks = [];
  const retry = createWakeQualification(async (tick) => {
    ticks.push(tick);
    return { code: outcomes.shift() };
  });
  await retry(1000);
  await retry(1000);
  await retry(2000);
  await retry(1500);
  await retry(3000);
  await retry(4000);
  assert.deepEqual(ticks, [1000, 2000, 3000]);
});

test("the signed wake probe never overlaps or retries a terminal verdict", async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const ticks = [];
  const retry = createWakeQualification(async (tick) => {
    ticks.push(tick);
    return pending;
  });
  const first = retry(1000);
  await retry(1000);
  await retry(2000);
  release({ code: "MISMATCH" });
  await first;
  await retry(3000);
  assert.deepEqual(ticks, [1000]);
});

test("a hosted authenticated read has its own deadline after minting", async () => {
  const authentication = new AbortController();
  authentication.abort();
  let requestSignal;
  const transport = qualificationTransport(
    receipt,
    authentication.signal,
    true,
    async (_url, request) => {
      requestSignal = request.signal;
      return new Response("{}");
    }
  );
  await transport(new URL("https://api.github.com" + root), { method: "GET" });
  assert.equal(requestSignal.aborted, false);
});

test("workflow transport only permits the exact read routes", async () => {
  const fetched = [];
  const transport = qualificationTransport(
    receipt,
    AbortSignal.timeout(2000),
    false,
    async (url, opts) => {
      fetched.push([url.pathname, opts.redirect, opts.headers.has("Authorization")]);
      return new Response("{}");
    }
  );
  await transport(new URL("https://api.github.com" + root), {
    method: "GET",
    headers: { Authorization: "Bearer placeholder" },
  });
  await assert.rejects(
    transport(new URL("https://api.github.com" + root + "/issues"), { method: "GET" })
  );
  await assert.rejects(transport(new URL("https://api.github.com" + root), { method: "PATCH" }));
  await assert.rejects(
    transport(
      new URL(
        "https://api.github.com" +
          root +
          "/contents/runtime-authorization.json?ref=" +
          "c".repeat(40)
      ),
      { method: "GET" }
    )
  );
  assert.deepEqual(fetched, [[root, "error", false]]);
});

test("the hosted reader can mint only its exact sponsor token without other writes", async () => {
  const calls = [];
  const transport = qualificationTransport(
    receipt,
    AbortSignal.timeout(2000),
    true,
    async (url, opts) => {
      calls.push([url.pathname, opts.method]);
      return new Response("{}");
    }
  );
  const quota = new URL("https://api.github.com/app/installations/188163703/access_tokens");
  const sponsor = new URL("https://api.github.com/app/installations/181647118/access_tokens");
  const body = JSON.stringify({
    repository_ids: [1453935262],
    permissions: {
      actions: "write",
      contents: "write",
      pull_requests: "read",
      actions_variables: "read",
      issues: "read",
    },
  });
  await assert.rejects(transport(quota, { method: "POST", body }));
  await assert.rejects(
    transport(sponsor, { method: "POST", body: body.replace("1453935262", "1") })
  );
  await transport(sponsor, { method: "POST", body });
  await assert.rejects(transport(sponsor, { method: "POST", body }));
  await assert.rejects(
    transport(new URL("https://api.github.com" + root + "/deployments"), { method: "POST", body })
  );
  assert.deepEqual(calls, [[sponsor.pathname, "POST"]]);
});

test("qualification is confined to the first protected-main landing", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "haideearus/cypress-realworld-app",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "push",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: commit,
  };
  const event = {
    repository: { id: 1453935262, private: false },
    ref: env.GITHUB_REF,
    after: commit,
    before: "767c9efd698c0c307a72ec94ecb62df08d6a8faf",
    forced: false,
  };
  assert.equal(isQualificationRun(env, event), true);
  assert.equal(isQualificationRun({ ...env, GITHUB_RUN_ATTEMPT: "2" }, event), false);
  assert.equal(isQualificationRun(env, { ...event, before: "a".repeat(40) }), false);
  assert.equal(isQualificationRun(env, { ...event, forced: true }), false);
});

const event =
  process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_EVENT_NAME === "push"
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"))
    : undefined;
test(
  "protected main reads the exact signed fixture without a model",
  {
    skip: !isQualificationRun(process.env, event),
  },
  async (t) => {
    const proof = require("../runtime-authorization/qualification-receipt.json");
    const result = await qualifyPublic(JSON.stringify(proof));
    assert.deepEqual(result, {
      code: "MATCH",
      revision: proof.revision,
      commit: proof.commit,
      digest: proof.digest,
    });
    t.diagnostic(JSON.stringify(result));
  }
);

test("declared and actual response sizes are bounded", async () => {
  for (const response of [
    new Response("{}", { headers: { "content-length": "65537" } }),
    new Response("x".repeat(65537)),
  ]) {
    const transport = qualificationTransport(
      receipt,
      AbortSignal.timeout(2000),
      false,
      async () => response
    );
    await assert.rejects(transport(new URL("https://api.github.com" + root), { method: "GET" }));
  }
});
