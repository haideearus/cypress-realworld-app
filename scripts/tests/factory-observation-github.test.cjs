const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, verify } = require("node:crypto");
const { mkdtempSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const transport = () => require("../../backend/factory-observation-github.ts");
const repo = "haideearus/cypress-realworld-app";
const issues = "https://api.github.com/repos/" + repo + "/issues";
const bot = "test-observations[bot]";
const fixedTime = Date.UTC(2026, 10, 30, 12);
const permissions = { issues: "write", metadata: "read" };
const issue = {
  number: 123,
  url: issues + "/123",
  title: "Transactions",
  body: "Fixed content",
  user: { login: bot, id: 33, type: "Bot" },
};
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });

let dir, keyFile, publicKey;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "factory-github-"));
  keyFile = join(dir, "test.pem");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  publicKey = pair.publicKey;
  writeFileSync(keyFile, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
});
after(() => rmSync(dir, { recursive: true, force: true }));

function config(overrides = {}) {
  const values = {
    APP_ID: "11",
    INSTALLATION_ID: "22",
    REPOSITORY_ID: "44",
    BOT_LOGIN: bot,
    BOT_ID: "33",
    KEY_FILE: keyFile,
    ...overrides,
  };
  const env = Object.fromEntries(
    Object.entries(values).map(([k, v]) => ["FACTORY_OBSERVATION_GITHUB_" + k, v])
  );
  return transport().readObservationGitHubConfig(env);
}
function minted(now, n = 1, overrides = {}) {
  return json(
    {
      token: "synthetic-installation-" + n,
      expires_at: new Date(now + 3600000).toISOString(),
      permissions,
      repositories: [{ id: 44, full_name: repo }],
      ...overrides,
    },
    201
  );
}
function fixture(handler, grant = (time, n) => minted(time, n)) {
  const calls = [],
    tokens = [];
  let time = fixedTime;
  const client = transport().createObservationGitHub(config(), {
    now: () => time,
    fetch: async (target, init) => {
      const url = new URL(target);
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      const request = {
        url,
        headers: new Headers(init.headers),
        method: init.method,
        body: init.body && JSON.parse(init.body),
      };
      if (url.pathname === "/app/installations/22/access_tokens") {
        tokens.push(request);
        return grant(time, tokens.length);
      }
      assert.equal(url.pathname, "/repos/" + repo + "/issues");
      calls.push(request);
      return handler(request, calls.length);
    },
  });
  return {
    client,
    calls,
    tokens,
    advance(ms) {
      time += ms;
    },
  };
}

test("requires explicit local server key, numeric identities and a bot account", () => {
  assert.doesNotThrow(() => config());
  for (const invalid of [
    { APP_ID: "1e3" },
    { REPOSITORY_ID: "001" },
    { INSTALLATION_ID: "0" },
    { BOT_ID: "9007199254740992" },
    { BOT_LOGIN: "alice" },
    { BOT_LOGIN: "a[bOt]/issues" },
    { KEY_FILE: "relative.pem" },
    { KEY_FILE: "https://example.invalid/private" },
    { KEY_FILE: keyFile + "\n" },
  ])
    assert.throws(() => config(invalid));
});

test("signs a short RS256 JWT, narrows the token, caches concurrent preparation and sends only issue text", async () => {
  const f = fixture(() => json(issue, 201));
  assert.deepEqual(await Promise.all([f.client.prepare(), f.client.prepare()]), [
    { kind: "ready" },
    { kind: "ready" },
  ]);
  assert.equal(f.tokens.length, 1);
  assert.deepEqual(f.tokens[0].body, { repository_ids: [44], permissions });
  const jwt = f.tokens[0].headers.get("authorization").slice(7).split(".");
  assert.equal(JSON.parse(Buffer.from(jwt[0], "base64url")).alg, "RS256");
  const claims = JSON.parse(Buffer.from(jwt[1], "base64url"));
  assert.equal(String(claims.iss), "11");
  assert.ok(
    claims.iat <= fixedTime / 1000 &&
      claims.exp > fixedTime / 1000 &&
      claims.exp <= fixedTime / 1000 + 600
  );
  assert.ok(
    verify(
      "RSA-SHA256",
      Buffer.from(jwt.slice(0, 2).join(".")),
      publicKey,
      Buffer.from(jwt[2], "base64url")
    )
  );
  assert.deepEqual(
    await f.client.createIssue({ title: issue.title, body: issue.body, labels: ["ignored"] }),
    { kind: "received", issue }
  );
  assert.equal(f.calls[0].method, "POST");
  assert.deepEqual(f.calls[0].body, { title: issue.title, body: issue.body });
  assert.equal(f.calls[0].headers.get("authorization"), "Bearer synthetic-installation-1");
  assert.equal(f.calls[0].headers.get("x-github-api-version"), "2022-11-28");
  f.advance(3600000);
  assert.deepEqual(await f.client.prepare(), { kind: "ready" });
  assert.equal(f.tokens.length, 2);
});

test("holds invalid or excessive grants without attempting any issue write", async () => {
  for (const invalid of [
    { permissions: { ...permissions, contents: "read" } },
    { repositories: [{ id: 55, full_name: repo }] },
    { expires_at: new Date(fixedTime).toISOString() },
    { token: "invalid\nheader" },
  ]) {
    const f = fixture(
      () => json(issue, 201),
      (t) => minted(t, 1, invalid)
    );
    assert.deepEqual(await f.client.createIssue(issue), { kind: "held" });
    assert.equal(f.calls.length, 0);
  }
});

test("a known 401 permits fresh authentication on a later call without replaying the POST", async () => {
  const f = fixture(() => json({}, 401));
  const result = await f.client.createIssue(issue);
  assert.equal(result.kind, "retry");
  assert.ok(result.afterMs > 0);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(await f.client.prepare(), { kind: "ready" });
  assert.equal(f.tokens.length, 2);
});

test("distinguishes proved rate delays from permissions and permanent write rejections", async () => {
  for (const [status, headers, body, kind, minimum] of [
    [429, { "retry-after": "120" }, {}, "retry", 120000],
    [
      403,
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(fixedTime / 1000 + 180) },
      {},
      "retry",
      180000,
    ],
    [403, {}, { message: "You have exceeded a secondary rate limit." }, "retry", 60000],
    [
      403,
      { "x-ratelimit-remaining": "25" },
      { message: "Resource not accessible by integration" },
      "held",
    ],
    [404, {}, {}, "held"],
    [410, {}, {}, "held"],
    [422, {}, {}, "held"],
  ]) {
    const f = fixture(() => json(body, status, headers));
    const result = await f.client.createIssue(issue);
    assert.equal(result.kind, kind);
    if (minimum) assert.ok(result.afterMs >= minimum);
    assert.equal(f.calls.length, 1);
  }
});

test("unconfirmed issue outcomes are uncertain and never replayed, including oversized replies", async () => {
  for (const respond of [
    () => {
      throw new TypeError("fetch failed");
    },
    () => {
      throw new DOMException("timeout", "TimeoutError");
    },
    () => new Response("", { status: 307 }),
    () => json({}, 502),
    () => json({}, 201),
    () => new Response("{", { status: 201 }),
    () => json(issue, 201, { "content-length": "99000000" }),
    () => json({ ...issue, body: "x".repeat(2200000) }, 201),
  ]) {
    const f = fixture(respond);
    assert.equal((await f.client.createIssue(issue)).kind, "uncertain");
    assert.equal(f.calls.length, 1);
  }
});

test("reconciliation requests all states from the exact bot and never follows a supplied URL", async () => {
  const f = fixture(({ url, method }, page) => {
    assert.equal(method, "GET");
    assert.equal(url.searchParams.get("state"), "all");
    assert.equal(url.searchParams.get("creator"), bot);
    assert.equal(url.searchParams.get("page"), String(page));
    return page === 1
      ? json([issue], 200, {
          link: '<https://api.github.com/repositories/44/issues?page=2>; rel="next"',
        })
      : json([{ ...issue, number: 124, url: issues + "/124", state: "closed" }]);
  });
  const result = await f.client.findIssues();
  assert.equal(result.kind, "received");
  assert.deepEqual(
    result.issues.map((x) => x.number),
    [123, 124]
  );
  assert.equal(f.calls.length, 2);
});

test("incomplete or malformed issue pages cannot establish that an issue is absent", async () => {
  for (const handler of [
    () => json({}),
    () => json([null]),
    () => json([], 200, { link: "malformed" }),
    () => json([], 200, { link: '<https://api.github.com/next>; rel="next"' }),
    () => json({}, 404),
  ]) {
    const f = fixture(handler);
    assert.deepEqual(await f.client.findIssues(), { kind: "held" });
    assert.ok(f.calls.length > 0 && f.calls.length <= 10);
  }
  const f = fixture(() => json({}, 503));
  assert.equal((await f.client.findIssues()).kind, "retry");
  const many = fixture((_, page) =>
    json([], 200, { link: "<" + issues + "?page=" + (page + 1) + '>; rel="next"' })
  );
  assert.deepEqual(await many.client.findIssues(), { kind: "held" });
  assert.ok(many.calls.length > 1 && many.calls.length <= 10);
});

test("a dropped listing response is retryable and a broken server-side creator filter is held", async () => {
  const interrupted = fixture(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError("response interrupted"));
          },
        })
      )
  );
  assert.equal((await interrupted.client.findIssues()).kind, "retry");
  const other = fixture(() =>
    json([{ ...issue, user: { login: "other[bot]", type: "Bot", id: 33 } }])
  );
  assert.deepEqual(await other.client.findIssues(), { kind: "held" });
  const foreign = fixture(() =>
    json([], 200, {
      link: '<https://elsewhere.invalid/repos/haideearus/cypress-realworld-app/issues?page=2>; rel="next"',
    })
  );
  assert.deepEqual(await foreign.client.findIssues(), { kind: "held" });
  assert.equal(foreign.calls.length, 1);
});

test("temporary authentication failure is retryable before any issue write", async () => {
  const f = fixture(
    () => json(issue, 201),
    (time, n) => (n === 1 ? json({}, 503) : minted(time, n))
  );
  assert.equal((await f.client.createIssue(issue)).kind, "retry");
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await f.client.prepare(), { kind: "ready" });
  assert.equal(f.tokens.length, 2);
});
