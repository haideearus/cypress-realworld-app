const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const express = require("express");
require("ts-node").register({
  project: path.resolve(__dirname, "../../tsconfig.tsnode.json"),
  transpileOnly: true,
});
const {
  createObservationTrialFault,
  readObservationTrialFault,
} = require("../../backend/factory-observation-trial-fault.ts");
const { factoryObservationRoutes } = require("../../backend/factory-observation-routes.ts");
const { FactoryObservations } = require("../../backend/factory-observations.ts");

const release = "a".repeat(40);
const accountId = "factory-trial-fixture-account";
const optIn = "b".repeat(64);
const header = "X-Factory-Observation-Trial";
const at = Date.now();
const options = { storageLimitBytes: 1024 * 1024, retentionDays: 14 };
const settings = {
  version: 1,
  release,
  accountId,
  startsAt: new Date(at - 60000).toISOString(),
  expiresAt: new Date(at + 300000).toISOString(),
  optInSha256: createHash("sha256").update(optIn).digest("hex"),
};
const config = (value = settings, deployed = release) =>
  readObservationTrialFault(
    {
      FACTORY_OBSERVATION_TRIAL_FAULT: JSON.stringify(value),
    },
    deployed,
    at
  );

test("the fault is default-off and accepts only an exact release, bounded UTC window and opt-in digest", () => {
  assert.equal(readObservationTrialFault({}, release, at), undefined);
  assert.equal(config(undefined, "c".repeat(40)), undefined);
  assert.ok(config());
  for (const invalid of [
    { accountId: "" },
    { release: "0".repeat(40) },
    { optInSha256: optIn.slice(1) },
    { expiresAt: new Date(at).toISOString() },
    { expiresAt: new Date(at + 60 * 60000).toISOString() },
    { startsAt: new Date(at + 300000).toISOString() },
    { extra: true },
  ]) {
    assert.equal(config({ ...settings, ...invalid }), undefined);
  }
  const raw = JSON.stringify(settings).replace("{", '{"version":1,');
  assert.equal(
    readObservationTrialFault({ FACTORY_OBSERVATION_TRIAL_FAULT: raw }, release, at),
    undefined
  );
});

async function fixtureApp(t, consume, fault = config(), realStore, now = () => at) {
  const app = express();
  const recorded = [];
  const route = factoryObservationRoutes(
    {
      capture: true,
      store: realStore ?? {
        async recordObservation(fault, commit, source) {
          recorded.push({ fault, commit, source });
          return {
            status: "recorded",
            id: "local-mock-observation",
            created: recorded.length === 1,
          };
        },
      },
    },
    "https://example.test",
    release,
    (_req, _res, next) => next()
  );
  // Only test-local requests can select these synthetic session identities.
  app.use((req, _res, next) => {
    const account = req.get("X-Fixture-Session");
    if (account) {
      req.session = { passport: { user: account } };
      req.user = { id: account };
    }
    req.isAuthenticated = () => Boolean(account);
    next();
  });
  app.use(route.serverErrors);
  const api = express.Router();
  if (fault) api.use(createObservationTrialFault(fault, consume, now));
  api.use((_req, res) => res.status(200).json({ ordinary: true }));
  app.use("/api", api);
  const listener = app.listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const request = (route, { account, token, method = "GET" } = {}) =>
    fetch(`http://127.0.0.1:${listener.address().port}${route}`, {
      method,
      headers: {
        ...(account === undefined ? {} : { "X-Fixture-Session": account }),
        ...(token === undefined ? {} : { [header]: token }),
      },
    });
  return { request, recorded };
}

test("only deliberate authenticated read-only requests can reach the durable budget and existing response recorder", async (t) => {
  const attempted = [];
  const present = config();
  const { request, recorded } = await fixtureApp(
    t,
    async (scope, route) => {
      attempted.push({ scope, route });
      return true;
    },
    present
  );
  for (const [path, params] of [
    ["/api/transactions", { token: optIn }],
    ["/api/transactions", { account: "different-fixture-account", token: optIn }],
    ["/api/transactions", { account: accountId }],
    ["/api/transactions", { account: accountId, token: "c".repeat(64) }],
    ["/api/transactions", { account: accountId, token: optIn, method: "POST" }],
    ["/api/transactions/public", { account: accountId, token: optIn }],
    ["/api/notifications/fake", { account: accountId, token: optIn }],
  ])
    assert.equal((await request(path, params)).status, 200);
  assert.deepEqual(attempted, []);
  const chosen = await request("/api/transactions", { account: accountId, token: optIn });
  assert.equal(chosen.status, 503);
  assert.deepEqual(await chosen.json(), { error: "Request failed" });
  assert.equal(
    (await request("/api/notifications", { account: accountId, token: optIn })).status,
    503
  );
  assert.deepEqual(
    attempted.map(({ route }) => route),
    ["transaction-feed", "notifications"]
  );
  assert.equal(attempted[0].scope.scopeDigest, present.scopeDigest);
  assert.equal(JSON.stringify(recorded).includes(accountId), false);
  assert.deepEqual(recorded[0], {
    fault: { version: 1, category: "server-error", routeKey: "transaction-feed" },
    commit: release,
    source: "server-confirmed",
  });
  assert.deepEqual(recorded[1], {
    fault: { version: 1, category: "server-error", routeKey: "notifications" },
    commit: release,
    source: "server-confirmed",
  });
});

test("exhaustion or a failed persistence check leaves the ordinary response and produces no observation", async (t) => {
  const { request, recorded } = await fixtureApp(t, async (_scope, route) => {
    if (route === "notifications") throw Error("Synthetic database unavailable");
    return false;
  });
  for (const path of ["/api/transactions", "/api/notifications"])
    assert.equal((await request(path, { account: accountId, token: optIn })).status, 200);
  assert.deepEqual(recorded, []);
});

test("an approved future window can be configured at deploy time without starting early", async (t) => {
  const future = config({ ...settings, startsAt: new Date(at + 60000).toISOString() });
  assert.ok(future);
  const { request } = await fixtureApp(
    t,
    () => {
      assert.fail("The fixture window has not opened");
    },
    future
  );
  assert.equal(
    (await request("/api/transactions", { account: accountId, token: optIn })).status,
    200
  );
});

test("the disabled fixture leaves even a matching authenticated request alone", async (t) => {
  const { request } = await fixtureApp(
    t,
    () => {
      assert.fail("The fixture is disabled");
    },
    null
  );
  assert.equal(
    (await request("/api/transactions", { account: accountId, token: optIn })).status,
    200
  );
});

test("the store bounds the SQL update, accepts only the confirmed commit and refuses unavailable persistence", async () => {
  const calls = [];
  let rowCount = 1,
    failCommit = false,
    overflow = false;
  const pool = {
    async connect() {
      return {
        async query(text, values) {
          calls.push({ text, values });
          if (text === "COMMIT" && failCommit) throw Error("Unknown database response");
          if (text.startsWith("SELECT overflow"))
            return { rows: [{ bytes: "32768", headroom: 262144, overflow }] };
          return { rowCount };
        },
        release() {},
      };
    },
  };
  const store = new FactoryObservations(pool, options);
  const trial = config();
  assert.equal(await store.consumeTrialFault(trial, "transaction-feed"), true);
  assert.equal(calls[0].text, "BEGIN");
  assert.match(calls[1].text, /statement_timeout.*lock_timeout/);
  assert.match(calls[2].text, /rwa_factory_observation_state WHERE id = 1 FOR UPDATE/);
  assert.match(calls[3].text, /SELECT overflow, pg_total_relation_size/);
  assert.match(
    calls[4].text,
    /UPDATE rwa_factory_observation_state[\s\S]*clock_timestamp\(\)[\s\S]*BETWEEN 1 AND 2/
  );
  assert.deepEqual(calls[4].values, [
    trial.scopeDigest,
    trial.startsAt,
    trial.expiresAt,
    "transaction-feed",
  ]);
  assert.equal(calls.at(-1).text, "COMMIT");
  rowCount = 0;
  assert.equal(await store.consumeTrialFault(trial, "notifications"), false);
  rowCount = 1;
  failCommit = true;
  assert.equal(await store.consumeTrialFault(trial, "notifications"), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
  overflow = true;
  assert.equal(await store.consumeTrialFault(trial, "notifications"), false);
  assert.doesNotMatch(calls.at(-2).text, /UPDATE/);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

const localPostgres = process.env.FACTORY_TRIAL_FAULT_LOCAL_TEST_DATABASE_URL;
const previousScope = "15dbbd55c4e80fff1b6f806f8abdf0e83d96e7bc2418fce0d4784d0a4f05cfe2";
const previousRelease = "3b8852aa0fae772a786eff752e5e9284afa1750a";
const accountIdSha256 = "47c7871689b7d1d0e21698c81d383fd92daea9907d85e885311c6792427349c1";
const continuation = {
  version: 2,
  release,
  accountIdSha256,
  startsAt: settings.startsAt,
  expiresAt: settings.expiresAt,
  optInSha256: settings.optInSha256,
};

test("the continuation cannot start a second fixture or use an unrelated account", () => {
  assert.ok(config(continuation));
  assert.equal(config({ ...continuation, accountIdSha256: "f".repeat(64) }), undefined);
  assert.equal(config({ ...continuation, release: previousRelease }, previousRelease), undefined);
  assert.equal(config({ ...settings, version: 2 }), undefined);
  assert.equal(
    config({ ...settings, version: 2, release: previousRelease }, previousRelease),
    undefined
  );
  assert.equal(config({ ...settings, version: 3 }), undefined);
});

test("a committed successor returns its selected fault when the ACK crosses expiry", async (t) => {
  const parsed = config(continuation);
  const sessionScope = {
    ...parsed,
    accountIdSha256: createHash("sha256").update(accountId).digest("hex"),
  };
  let time = at;
  let consumes = 0;
  const app = await fixtureApp(
    t,
    async () => {
      consumes++;
      time = Date.parse(parsed.expiresAt);
      return true;
    },
    sessionScope,
    undefined,
    () => time
  );
  const request = { account: accountId, token: optIn };
  assert.equal((await app.request("/api/transactions", request)).status, 503);
  assert.equal((await app.request("/api/transactions", request)).status, 200);
  assert.equal(consumes, 1);
  assert.deepEqual(app.recorded, []);
});

test(
  "a one-time continuation re-confirms the published feed and preserves its remaining notification uses",
  { skip: !localPostgres },
  async (t) => {
    const { pool, store } = await localFaultStore(t);
    const next = config(continuation);
    const feed = { version: 1, category: "server-error", routeKey: "transaction-feed" };
    const target = { ...feed, routeKey: "notifications" };
    const consume = (s = next) => store.consumeTrialFault(s, "transaction-feed");
    const counter = async (digest, uses) =>
      pool.query(
        "UPDATE rwa_factory_observation_state SET trial_fault_scope = $1, trial_fault_uses = $2 WHERE id = 1",
        [digest, uses]
      );
    assert.equal(await consume(), false);
    await counter(previousScope, 1);
    assert.equal(await store.consumeTrialFault(next, "notifications"), false);
    assert.equal(await consume(), false);
    const { id } = await store.recordObservation(feed, previousRelease, "server-confirmed");
    const published = async (n) =>
      pool.query(
        "UPDATE rwa_factory_observations SET publication_state = 'published', issue_number = $2 WHERE id = $1",
        [id, n]
      );
    await published(354);
    assert.equal(await consume(), false);
    await published(355);
    const first = await store.readReceipt(id);
    await pool.query("UPDATE rwa_factory_observations SET first_release = $2 WHERE id = $1", [
      id,
      release,
    ]);
    assert.equal(await consume(), false);
    await pool.query("UPDATE rwa_factory_observations SET first_release = $2 WHERE id = $1", [
      id,
      previousRelease,
    ]);
    await counter("d".repeat(64), 1);
    assert.equal(await consume(), false);
    await counter(previousScope, 2);
    assert.equal(await consume(), false);
    await counter(previousScope, 1);
    assert.equal(await consume({ ...next, expiresAt: new Date(at - 1000).toISOString() }), false);
    const other = await store.recordObservation(target, previousRelease, "browser-hint");
    assert.equal(await consume(), false);
    await pool.query("DELETE FROM rwa_factory_observations WHERE id = $1", [other.id]);
    // A server-confirmation write failure must preserve the predecessor and bar notifications.
    await pool.query(`ALTER TABLE rwa_factory_observations ADD CONSTRAINT fixture_reject_successor
                      CHECK (server_release <> '${release}')`);
    assert.equal(await consume(), false);
    assert.deepEqual(await store.readReceipt(id), first);
    assert.equal(await store.consumeTrialFault(next, "notifications"), false);
    await pool.query(
      "ALTER TABLE rwa_factory_observations DROP CONSTRAINT fixture_reject_successor"
    );
    // The test session has a synthetic ID. Production compares its signed-in ID to the pinned hash.
    const sessionScope = {
      ...next,
      accountIdSha256: createHash("sha256").update(accountId).digest("hex"),
    };
    let beforeFinish;
    let finishCaptures = 0;
    const app = await fixtureApp(
      t,
      async (scope, route) => {
        const accepted = await store.consumeTrialFault(scope, route);
        if (accepted) beforeFinish = await store.readReceipt(id);
        return accepted;
      },
      sessionScope,
      {
        recordObservation(...args) {
          finishCaptures++;
          return store.recordObservation(...args);
        },
      }
    );
    const authorized = { account: accountId, token: optIn };
    for (const invalid of [{ account: "unrelated", token: optIn }, { account: accountId }, {}])
      assert.equal((await app.request("/api/transactions", invalid)).status, 200);
    const sightings = await Promise.all(
      Array.from({ length: 5 }, () => app.request("/api/transactions", authorized))
    );
    assert.deepEqual(sightings.map((r) => r.status).sort(), [200, 200, 200, 200, 503]);
    assert.equal(beforeFinish.serverConfirmation.release, release);
    assert.equal(finishCaptures, 0);
    const updated = await store.readReceipt(id);
    assert.equal(updated.serverConfirmation?.release, release);
    for (const key of ["id", "fingerprint", "firstRelease", "firstObservedAt", "publication"])
      assert.deepEqual(updated[key], first[key]);
    assert.deepEqual(updated.publication, { state: "published", issueNumber: 355 });
    assert.equal(updated.count, first.count + 1);
    const restarted = new FactoryObservations(pool, options);
    assert.equal(await restarted.consumeTrialFault(next, "transaction-feed"), false);
    assert.equal(
      await store.consumeTrialFault({ ...config(), scopeDigest: previousScope }, "notifications"),
      false
    );
    const targets = await Promise.all(
      Array.from({ length: 5 }, () => restarted.consumeTrialFault(next, "notifications"))
    );
    assert.equal(targets.filter(Boolean).length, 2);
    assert.equal(
      await restarted.consumeTrialFault(
        { ...next, scopeDigest: "e".repeat(64) },
        "transaction-feed"
      ),
      false
    );
    const raw = await pool.query(
      "SELECT trial_fault_scope, trial_fault_uses FROM rwa_factory_observation_state"
    );
    assert.deepEqual(raw.rows, [{ trial_fault_scope: next.scopeDigest, trial_fault_uses: 3 }]);
  }
);

async function localFaultStore(t) {
  const url = new URL(localPostgres);
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/[a-zA-Z0-9_]+_test$/);
  assert.equal(url.search, "");
  const { Pool } = require("pg");
  const clean = new Pool({ connectionString: localPostgres });
  const schema = "factory_trial_fault_" + randomUUID().replaceAll("-", "");
  await clean.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: localPostgres, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await clean.query(`DROP SCHEMA ${schema} CASCADE`);
    await clean.end();
  });
  const store = new FactoryObservations(pool, options);
  await store.initialize();
  await store.initializeTrialFault();
  return { pool, store };
}

test(
  "disposable PostgreSQL serializes exact roles and preserves usage across store restarts and scope changes",
  {
    skip: !localPostgres,
  },
  async (t) => {
    const { pool, store } = await localFaultStore(t);
    const trial = config();
    const first = await fixtureApp(
      t,
      (scope, route) => store.consumeTrialFault(scope, route),
      trial,
      store
    );
    const request = { account: accountId, token: optIn };
    const {
      rows: [{ limit }],
    } = await pool.query(
      `SELECT (pg_total_relation_size('rwa_factory_observations') +
               pg_total_relation_size('rwa_factory_observation_state') +
               current_setting('block_size')::int * 32)::int AS limit`
    );
    const constrained = new FactoryObservations(pool, { ...options, storageLimitBytes: limit });
    const full = await fixtureApp(
      t,
      (scope, route) => constrained.consumeTrialFault(scope, route),
      trial,
      constrained
    );
    const faultState = async () =>
      (
        await pool.query(
          "SELECT overflow, trial_fault_scope, trial_fault_uses FROM rwa_factory_observation_state WHERE id = 1"
        )
      ).rows[0];
    assert.equal((await full.request("/api/transactions", request)).status, 200);
    assert.deepEqual(await faultState(), {
      overflow: false,
      trial_fault_scope: null,
      trial_fault_uses: 0,
    });
    const normalFault = { version: 1, category: "render-error", routeKey: "other" };
    assert.deepEqual(await constrained.recordObservation(normalFault, release, "browser-hint"), {
      status: "held",
      reason: "storage-limit",
    });
    assert.equal((await first.request("/api/transactions", request)).status, 200);
    assert.deepEqual(await faultState(), {
      overflow: true,
      trial_fault_scope: null,
      trial_fault_uses: 0,
    });
    assert.equal(
      (await store.recordObservation(normalFault, release, "browser-hint")).status,
      "recorded"
    );
    assert.deepEqual(await faultState(), {
      overflow: false,
      trial_fault_scope: null,
      trial_fault_uses: 0,
    });
    assert.equal(await store.consumeTrialFault(trial, "notifications"), false);
    const seeds = await Promise.all(
      Array.from({ length: 5 }, () => first.request("/api/transactions", request))
    );
    assert.deepEqual(seeds.map(({ status }) => status).sort(), [200, 200, 200, 200, 503]);
    const restarted = new FactoryObservations(pool, options);
    await restarted.initializeTrialFault();
    assert.equal(
      await restarted.consumeTrialFault({ ...trial, scopeDigest: "c".repeat(64) }, "notifications"),
      false
    );
    assert.equal(
      await restarted.consumeTrialFault(
        { ...trial, expiresAt: new Date(at - 1000).toISOString() },
        "notifications"
      ),
      false
    );
    const second = await fixtureApp(
      t,
      (scope, route) => restarted.consumeTrialFault(scope, route),
      trial,
      restarted
    );
    const targets = await Promise.all(
      Array.from({ length: 5 }, () => second.request("/api/notifications", request))
    );
    assert.deepEqual(targets.map(({ status }) => status).sort(), [200, 200, 200, 503, 503]);
    assert.equal(await restarted.consumeTrialFault(trial, "notifications"), false);
    assert.equal(
      await restarted.consumeTrialFault(
        { ...trial, scopeDigest: "c".repeat(64) },
        "transaction-feed"
      ),
      false
    );
    const raw = await pool.query(
      "SELECT trial_fault_scope, trial_fault_uses FROM rwa_factory_observation_state WHERE id = 1"
    );
    assert.deepEqual(raw.rows, [{ trial_fault_scope: trial.scopeDigest, trial_fault_uses: 3 }]);
    let observed;
    for (let attempt = 0; attempt < 30; attempt++) {
      observed = await pool.query(
        "SELECT route_key, category, count, server_release FROM rwa_factory_observations WHERE category = 'server-error' ORDER BY route_key"
      );
      if (observed.rows.length === 2 && observed.rows[0].count === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(observed.rows, [
      { route_key: "notifications", category: "server-error", count: 2, server_release: release },
      {
        route_key: "transaction-feed",
        category: "server-error",
        count: 1,
        server_release: release,
      },
    ]);
  }
);
