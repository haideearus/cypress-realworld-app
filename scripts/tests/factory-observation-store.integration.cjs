const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const { Pool } = require("pg");
const { FactoryObservations } = require("../../dist/server/backend/factory-observations.js");
const { createApp } = require("../../dist/server/backend/app.js");
const { PostgresState } = require("../../dist/server/backend/postgres-state.js");
const database = require("../../dist/server/backend/database.js");

const uri = process.env.TEST_DATABASE_URL;
if (!uri || !new URL(uri).pathname.endsWith("_test"))
  throw new Error("Use a disposable database whose name ends with _test");
const origin = "https://rwa.example.test";
const commit = "a".repeat(40);
const collectorSecret = "synthetic-collector-secret-not-used-outside-tests";
const fixtureSecret = "private-checkout-account-123456";
const capturePath = "/api/factory/observations";
const browserFault = { version: 1, category: "render-error", routeKey: "account-settings" };
const serverFault = { version: 1, category: "server-error", routeKey: "transaction-feed" };
const defaults = { storageLimitBytes: 1024 * 1024, retentionDays: 14 };

async function fixture(t, options = {}) {
  const pool = new Pool({ connectionString: uri });
  t.after(() => pool.end());
  await pool.query("DROP TABLE IF EXISTS rwa_factory_observations, rwa_factory_observation_state");
  const calls = [];
  const store = new FactoryObservations(pool, {
    ...defaults,
    ...options,
    async onPending(id) {
      calls.push(await store.readReceipt(id));
    },
  });
  await store.initialize();
  return { pool, store, calls };
}

test("first observation commits a durable pending issue and repeat sightings aggregate across releases", async (t) => {
  const { pool, store, calls } = await fixture(t);
  await store.initialize();
  const first = await store.recordObservation(browserFault, commit, "browser-hint");
  assert.equal(first.status, "recorded");
  assert.equal(first.created, true);
  const second = await store.recordObservation(browserFault, "b".repeat(40), "browser-hint");
  assert.equal(second.created, false);
  assert.equal(second.id, first.id);
  const raw = await pool.query("SELECT COUNT(*) AS groups FROM rwa_factory_observations");
  assert.equal(raw.rows[0].groups, "1");
  const restarted = new FactoryObservations(pool, defaults);
  await restarted.initialize();
  const receipt = await restarted.readReceipt(first.id);
  assert.equal(receipt.id, first.id);
  assert.equal(receipt.publication.state, "pending");
  assert.equal(receipt.publication.issueNumber, null);
  assert.equal(receipt.firstRelease, commit);
  assert.equal(receipt.release, "b".repeat(40));
  assert.equal(receipt.count, 2);
  assert.equal(receipt.evidenceStatus, "current");
  assert.equal(receipt.serverConfirmation, null);
  assert.ok(Date.parse(receipt.firstObservedAt) <= Date.parse(receipt.lastObservedAt));
  for (let attempts = 0; !calls.length && attempts < 25; attempts++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.length, 1, "Only the new committed pending record wakes the publisher");
  assert.equal(calls[0].id, first.id);
});

test("capture holds at its storage allocation and expired evidence cannot be treated as current", async (t) => {
  const { pool, store } = await fixture(t);
  const seen = await store.recordObservation(serverFault, commit, "server-confirmed");
  assert.equal((await store.readReceipt(seen.id)).serverConfirmation.release, commit);
  await pool.query(
    "UPDATE rwa_factory_observations SET first_observed_at = CURRENT_TIMESTAMP - INTERVAL '15 days', last_observed_at = CURRENT_TIMESTAMP - INTERVAL '15 days', server_observed_at = CURRENT_TIMESTAMP - INTERVAL '15 days'"
  );
  const expired = await store.readReceipt(seen.id);
  assert.equal(expired.evidenceStatus, "expired");
  assert.equal(expired.serverConfirmation, null);
  assert.equal(expired.publication.state, "pending");
  const narrow = new FactoryObservations(pool, { ...defaults, storageLimitBytes: 32768 });
  const result = await narrow.recordObservation(browserFault, commit, "browser-hint");
  assert.deepEqual(result, { status: "held", reason: "storage-limit" });
  assert.equal((await narrow.readStatus()).overflow, true);
  assert.equal(
    (await pool.query("SELECT COUNT(*) AS rows FROM rwa_factory_observations")).rows[0].rows,
    "1"
  );
});

test("authenticated capture and scoped collector keep private payloads out of storage and receipts", async (t) => {
  const { pool, store } = await fixture(t);
  const { request, login } = await testApp(t, pool, store);
  assert.equal((await request(capturePath, { method: "POST", body: browserFault })).status, 401);
  assert.equal((await login("wrong-password")).status, 401);
  await login();
  assert.equal(
    (
      await request(capturePath, {
        method: "POST",
        body: browserFault,
        origin: "https://untrusted.invalid",
      })
    ).status,
    403
  );
  for (const payload of [
    { ...browserFault, session: fixtureSecret },
    { ...browserFault, release: "d".repeat(40) },
    { ...browserFault, routeKey: "/transaction/" + fixtureSecret },
    { ...browserFault, reason: fixtureSecret },
    { ...browserFault, body: fixtureSecret.repeat(24) },
  ]) {
    assert.ok(
      [400, 413].includes((await request(capturePath, { method: "POST", body: payload })).status)
    );
  }
  assert.equal(
    (await pool.query("SELECT COUNT(*) AS rows FROM rwa_factory_observations")).rows[0].rows,
    "0"
  );
  assert.equal((await request(capturePath, { method: "POST", body: browserFault })).status, 204);
  const { rows } = await pool.query("SELECT * FROM rwa_factory_observations");
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(fixtureSecret));
  const readPath = capturePath + "/" + rows[0].id;
  assert.equal((await request(readPath)).status, 401);
  assert.equal((await request(readPath, { token: fixtureSecret })).status, 401);
  assert.equal(
    (await request(readPath, { token: collectorSecret, method: "POST", body: browserFault }))
      .status,
    404
  );
  const response = await request(readPath, { token: collectorSecret });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const receipt = await response.json();
  assert.ok(!JSON.stringify(receipt).includes(fixtureSecret));
  assert.equal(receipt.release, commit);
  assert.equal(receipt.serverConfirmation, null);
  assert.equal(receipt.category, browserFault.category);
  assert.equal(receipt.routeKey, browserFault.routeKey);
  const repeat = await request(readPath, { token: collectorSecret });
  assert.deepEqual(await repeat.json(), receipt);
});

test("an unexpected authenticated server failure is observed after its response, and an unavailable observer cannot change the payment state", async (t) => {
  const { pool, store } = await fixture(t);
  const { request, login } = await testApp(t, pool, store);
  assert.equal((await login()).status, 200);
  assert.equal(
    (await request("/api/transactions", { method: "POST", body: { amount: fixtureSecret } }))
      .status,
    422
  );
  assert.equal(
    (await pool.query("SELECT COUNT(*) AS rows FROM rwa_factory_observations")).rows[0].rows,
    "0"
  );
  const original = database.getTransactionsForUserForApi;
  const before = (await pool.query("SELECT revision, payload FROM rwa_state WHERE id = 1")).rows[0];
  database.getTransactionsForUserForApi = () => {
    throw new Error(fixtureSecret);
  };
  t.after(() => {
    database.getTransactionsForUserForApi = original;
  });
  const first = await request("/api/transactions?q=" + fixtureSecret);
  assert.equal(first.status, 500);
  assert.ok(!(await first.text()).includes(fixtureSecret));
  let rows;
  for (let attempts = 0; attempts < 50; attempts++) {
    rows = (await pool.query("SELECT * FROM rwa_factory_observations")).rows;
    if (rows.length) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes(fixtureSecret));
  const confirmed = await store.readReceipt(rows[0].id);
  assert.equal(confirmed.category, "server-error");
  assert.equal(confirmed.routeKey, "transaction-feed");
  assert.equal(confirmed.serverConfirmation.release, commit);
  const record = store.recordObservation.bind(store);
  let called = false;
  store.recordObservation = async () => {
    called = true;
    throw new Error(fixtureSecret);
  };
  t.after(() => {
    store.recordObservation = record;
  });
  assert.equal((await request("/api/transactions")).status, 500);
  for (let attempts = 0; !called && attempts < 25; attempts++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(called, true);
  assert.deepEqual(
    (await pool.query("SELECT revision, payload FROM rwa_state WHERE id = 1")).rows[0],
    before
  );
  database.getTransactionsForUserForApi = original;
  assert.equal((await request("/api/transactions")).status, 200);
});

test("concurrent browser and server sightings retain the confirmed source on the same queued fingerprint", async (t) => {
  const { pool, store } = await fixture(t);
  const { request, login } = await testApp(t, pool, store);
  await login();

  const original = store.recordObservation.bind(store);
  const writes = [];
  let open;
  let entered;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  const began = new Promise((resolve) => {
    entered = resolve;
  });
  store.recordObservation = async (fault, release, source, count) => {
    writes.push({ fault, source, count });
    if (writes.length === 1) {
      entered();
      await gate;
    }
    return original(fault, release, source, count);
  };
  const submit = (body) => request(capturePath, { method: "POST", body });
  const first = submit(browserFault);
  let queued;
  try {
    await began;
    queued = submit(serverFault);
    let status;
    for (let attempts = 0; attempts < 50; attempts++) {
      status = await (await request(capturePath + "/status", { token: collectorSecret })).json();
      if (status.pendingGroups === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(status.pendingGroups, 1);
    const getTransactions = database.getTransactionsForUserForApi;
    database.getTransactionsForUserForApi = () => {
      throw new Error(fixtureSecret);
    };
    try {
      assert.equal((await request("/api/transactions")).status, 500);
    } finally {
      database.getTransactionsForUserForApi = getTransactions;
    }
    open();
    assert.equal((await first).status, 204);
    assert.equal((await queued).status, 204);
    assert.deepEqual(
      writes.map(({ count, source }) => ({ count, source })),
      [
        { count: 1, source: "browser-hint" },
        { count: 2, source: "server-confirmed" },
      ]
    );
    const result = await pool.query(
      "SELECT id FROM rwa_factory_observations WHERE category = 'server-error'"
    );
    const receipt = await store.readReceipt(result.rows[0].id);
    assert.equal(receipt.count, 2);
    assert.equal(receipt.serverConfirmation.release, commit);
  } finally {
    open();
    await Promise.allSettled([first, queued]);
  }
});

test("collector-only rollback configuration can read existing receipts without a new capture release", async (t) => {
  const { pool, store } = await fixture(t);
  const { readObservationSettings } = require("../../dist/server/backend/factory-observations.js");
  const config = readObservationSettings(
    {
      FACTORY_OBSERVATION_CAPTURE_ENABLED: "true",
      FACTORY_OBSERVATION_READ_SECRET: collectorSecret,
      FACTORY_OBSERVATION_STORAGE_BYTES: String(defaults.storageLimitBytes),
      FACTORY_OBSERVATION_RETENTION_DAYS: String(defaults.retentionDays),
    },
    "local"
  );
  assert.equal(config.capture, false);
  assert.equal(config.collectorSecret, collectorSecret);
  const result = await store.recordObservation(browserFault, commit, "browser-hint");
  const { request } = await testApp(t, pool, store, { capture: config.capture, release: "local" });
  assert.equal((await request(capturePath, { method: "POST", body: browserFault })).status, 404);
  assert.equal(
    (await request(capturePath + "/" + result.id, { token: collectorSecret })).status,
    200
  );
});

async function testApp(t, pool, store, options = {}) {
  await pool.query("DROP TABLE IF EXISTS rwa_state, rwa_sessions");
  const state = new PostgresState(pool, database.stateAccess);
  await state.initialize(require("../../dist/server/data/database-seed.json"));
  const app = createApp(
    {
      production: true,
      port: 0,
      host: "127.0.0.1",
      sessionSecret: "a-production-test-session-secret-with-synthetic-value",
      databaseUrl: uri,
      origin,
      release: options.release || commit,
    },
    {
      pool,
      state,
      observations: {
        store,
        capture: options.capture ?? true,
        collectorSecret,
        onActivity: options.onActivity,
      },
    }
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      })
  );
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie;
  const request = (path, opts = {}) =>
    fetch(base + path, {
      method: opts.method || "GET",
      redirect: "manual",
      headers: {
        "x-forwarded-proto": "https",
        origin: opts.origin || origin,
        ...(opts.body ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...(opts.token ? { authorization: "Bearer " + opts.token } : {}),
      },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
    });
  const login = async (password = "s3cret") => {
    const response = await request("/api/login", {
      method: "POST",
      body: { username: "Heath93", password },
    });
    if (response.ok) cookie = response.headers.get("set-cookie").split(";")[0];
    return response;
  };
  return { request, login };
}

test("signed-in app activity recovers a pending observation written during a Render deploy overlap", async (t) => {
  const { pool, store } = await fixture(t);
  const {
    FactoryObservationPublisher,
  } = require("../../dist/server/backend/factory-observation-publisher.js");
  const created = [];
  const username = "observation-fixture[bot]";
  const root = "https://api.github.com/repos/haideearus/cypress-realworld-app";
  const publisher = new FactoryObservationPublisher(store, {
    botLogin: username,
    botId: 3001,
    async prepare() {
      return { kind: "ready" };
    },
    async createIssue(text) {
      created.push(text);
      return {
        kind: "received",
        issue: {
          ...text,
          number: 31,
          url: root + "/issues/31",
          repository_url: root,
          user: { login: username, id: 3001, type: "Bot" },
        },
      };
    },
  });
  t.after(() => publisher.stop());
  await publisher.wake();
  const wake = publisher.wake.bind(publisher);
  let wakes = 0;
  publisher.wake = () => {
    wakes++;
    return wake();
  };
  // Simulate the old instance committing after the new instance's empty sweep.
  // This fixture does not route recordObservation's callback to the publisher.
  const row = await store.recordObservation(serverFault, commit, "server-confirmed");
  const { request, login } = await testApp(t, pool, store, {
    capture: false,
    onActivity: () => publisher.recoverOnActivity(),
  });
  assert.equal((await request("/api/notifications")).status, 401);
  assert.equal(wakes, 0);
  assert.equal((await store.readReceipt(row.id)).publication.state, "pending");
  assert.equal((await login()).status, 200);
  assert.equal((await request("/api/notifications")).status, 200);
  for (let attempt = 0; attempt < 50 && !created.length; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(created.length, 1);
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await store.readReceipt(row.id)).publication.issueNumber === 31) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 31);

  // The next normal request reuses the already scheduled recovery opportunity.
  // It cannot start a second opportunistic sweep in the same interval.
  const later = await store.recordObservation(browserFault, commit, "browser-hint");
  assert.equal((await request("/api/notifications")).status, 200);
  assert.equal((await store.readReceipt(later.id)).publication.state, "pending");
  assert.equal(wakes, 1);
  assert.equal(created.length, 1);
});
