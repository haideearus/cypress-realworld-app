const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Pool } = require("pg");
const { FactoryObservations } = require("../../dist/server/backend/factory-observations.js");
const compiled = "../../dist/server/backend/factory-observation-publisher.js";

const uri = process.env.TEST_DATABASE_URL;
if (!uri || !new URL(uri).pathname.endsWith("_test"))
  throw new Error("Use a disposable database whose name ends with _test");
const defaults = { storageLimitBytes: 1024 * 1024, retentionDays: 14 };
const fault = { version: 1, category: "server-error", routeKey: "notifications" };
const sha = "a".repeat(40);
const root = "https://api.github.com/repos/haideearus/cypress-realworld-app";
const bot = { login: "factory-observations[bot]", id: 70031, type: "Bot" };

function issue(text, number = 401, user = bot) {
  return { ...text, number, user, url: root + "/issues/" + number, repository_url: root };
}

async function setup(t, overrides = {}) {
  const pool = new Pool({ connectionString: uri });
  t.after(() => pool.end());
  await pool.query("DROP TABLE IF EXISTS rwa_factory_observations, rwa_factory_observation_state");
  let publisher;
  const store = new FactoryObservations(pool, {
    ...defaults,
    onPending: () => publisher?.wake(),
  });
  await store.initialize();
  const actual = [];
  const github = {
    botLogin: bot.login,
    botId: bot.id,
    async prepare() {
      return { kind: "ready" };
    },
    async createIssue(text) {
      const row = issue(text, 401 + actual.length);
      actual.push(row);
      return { kind: "received", issue: row };
    },
    async findIssues() {
      return { kind: "received", issues: actual };
    },
    ...overrides,
  };
  const make = async (decorate = () => {}) => {
    const { FactoryObservationPublisher } = require(compiled);
    const db = new FactoryObservations(pool, defaults);
    await db.initialize();
    decorate(db);
    const instance = new FactoryObservationPublisher(db, github);
    t.after(() => instance.stop());
    return instance;
  };
  return {
    pool,
    store,
    github,
    actual,
    make,
    connect(instance) {
      publisher = instance;
    },
  };
}

async function waitFor(store, id, expected) {
  for (let i = 0; i !== 100; ++i) {
    const row = await store.readReceipt(id);
    if (row.publication.state === expected) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("Observation did not reach " + expected);
}

async function due(pool) {
  await pool.query(
    "UPDATE rwa_factory_observations SET publication_due_at = '-infinity'; " +
      "UPDATE rwa_factory_observation_state SET publisher_ready_at = '-infinity', " +
      "publisher_pause_until = '-infinity'"
  );
}

test("a new committed observation wakes real publication before any scheduled sweep and repeats reuse the issue", async (t) => {
  const { store, make, actual, connect } = await setup(t);
  const publisher = await make();
  connect(publisher);
  // No startup sweep. The first call can only come from the post-commit wake.
  const row = await store.recordObservation(fault, sha, "server-confirmed");
  const published = await waitFor(store, row.id, "published");
  assert.equal(published.publication.issueNumber, 401);
  assert.equal(actual.length, 1);
  assert.match(actual[0].title, /notifications/);
  assert.match(actual[0].body, /awaiting automated verification/i);
  assert.ok(actual[0].body.includes(sha));
  assert.ok(actual[0].body.includes(row.id));
  assert.ok(actual[0].body.includes(published.fingerprint));
  assert.ok(actual[0].body.includes(published.firstObservedAt));
  assert.ok(!actual[0].body.includes("factory-ready"));
  const duplicate = await store.recordObservation(fault, "b".repeat(40), "browser-hint");
  assert.equal(duplicate.id, row.id);
  await publisher.wake();
  assert.equal(actual.length, 1);
  assert.equal((await store.readReceipt(row.id)).count, 2);
});

test(
  "one database claim fences concurrent app instances before GitHub submission",
  { timeout: 5000 },
  async (t) => {
    const { store, github, make, actual } = await setup(t);
    const create = github.createIssue;
    let entered;
    const started = new Promise((resolve) => (entered = resolve));
    let release;
    const blocked = new Promise((resolve) => (release = resolve));
    t.after(release);
    let calls = 0;
    github.createIssue = async (text) => {
      calls++;
      entered();
      await blocked;
      return create(text);
    };
    const first = await make();
    const second = await make();
    const row = await store.recordObservation(fault, sha, "server-confirmed");
    const running = first.wake();
    await started;
    await second.wake();
    assert.equal(calls, 1);
    assert.equal((await store.readReceipt(row.id)).publication.state, "uncertain");
    release();
    await running;
    assert.equal(actual.length, 1);
    assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 401);
  }
);

test("startup recovers an expired unarmed claim and rejects the old owner's attempt to arm", async (t) => {
  const { pool, store, make, actual } = await setup(t);
  const row = await store.recordObservation(fault, sha, "browser-hint");
  const crashed = await store.claimPublication();
  assert.equal(crashed.kind, "claim");
  await due(pool);
  assert.equal(await store.armPublication(crashed), false);
  await (await make()).wake();
  assert.equal(actual.length, 1);
  assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 401);
  assert.equal(await store.armPublication(crashed), false);
});

test("lost GitHub response is reconciled by exact bot identity and immutable observation text after restart", async (t) => {
  const { pool, store, github, make, actual } = await setup(t);
  github.createIssue = async (text) => {
    actual.push(issue(text, 400, { ...bot, id: 99999 }), issue(text, 401));
    throw new Error("synthetic response lost");
  };
  const row = await store.recordObservation(fault, sha, "browser-hint");
  const first = await make();
  await first.wake();
  assert.equal((await store.readReceipt(row.id)).publication.state, "uncertain");
  await store.recordObservation(fault, "b".repeat(40), "server-confirmed");
  await first.stop();
  await due(pool);
  await (await make()).wake();
  assert.equal(actual.length, 2);
  assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 401);
});

test("an ambiguous submission with no exact issue found is never resubmitted", async (t) => {
  const { pool, store, github, make } = await setup(t);
  let creates = 0;
  github.createIssue = async () => {
    creates++;
    return { kind: "uncertain" };
  };
  const row = await store.recordObservation(fault, sha, "browser-hint");
  await (await make()).wake();
  await due(pool);
  await (await make()).wake();
  assert.equal(creates, 1);
  assert.deepEqual((await store.readReceipt(row.id)).publication, {
    state: "uncertain",
    issueNumber: null,
  });
});

test("a confirmed GitHub rate rejection postpones all issue creates durably and resumes after the wait", async (t) => {
  const { pool, store, github, make, actual } = await setup(t);
  const create = github.createIssue;
  let prepares = 0;
  let creates = 0;
  github.prepare = async () => {
    prepares++;
    return { kind: "ready" };
  };
  github.createIssue = async (text) => {
    if (++creates === 1) return { kind: "retry", afterMs: 120000 };
    return create(text);
  };
  const first = await store.recordObservation(fault, sha, "browser-hint");
  await (await make()).wake();
  const second = await store.recordObservation(
    { ...fault, routeKey: "transaction-feed" },
    sha,
    "server-confirmed"
  );
  const restarted = await make();
  await restarted.wake();
  assert.equal(prepares, 1);
  assert.equal(actual.length, 0);
  assert.equal((await store.readReceipt(first.id)).publication.state, "pending");
  assert.equal((await store.readReceipt(second.id)).publication.state, "pending");
  const {
    rows: [{ delayed }],
  } = await pool.query(
    "SELECT publisher_pause_until >= CURRENT_TIMESTAMP + INTERVAL '110 seconds' AS delayed FROM rwa_factory_observation_state"
  );
  assert.equal(delayed, true);
  await due(pool);
  await restarted.wake();
  assert.equal(actual.length, 1);
  assert.equal((await store.readReceipt(first.id)).publication.issueNumber, 401);
});

test("a wrong issue identity or a conflicting reconciliation keeps the outbox uncertain", async (t) => {
  const { pool, store, github, make, actual } = await setup(t);
  github.createIssue = async (text) => {
    actual.push(issue(text, 401), issue(text, 402));
    return {
      kind: "received",
      issue: { ...actual[0], url: "https://unrelated.invalid/issues/401" },
    };
  };
  const row = await store.recordObservation(fault, sha, "browser-hint");
  await (await make()).wake();
  assert.equal((await store.readReceipt(row.id)).publication.state, "uncertain");
  await due(pool);
  await (await make()).wake();
  assert.equal((await store.readReceipt(row.id)).publication.state, "uncertain");
  assert.equal(actual.length, 2);
});

test("publication can drain with capture off and stays off by default", () => {
  const { readObservationSettings } = require("../../dist/server/backend/factory-observations.js");
  const env = {
    FACTORY_OBSERVATION_STORAGE_BYTES: String(defaults.storageLimitBytes),
    FACTORY_OBSERVATION_RETENTION_DAYS: String(defaults.retentionDays),
  };
  assert.equal(readObservationSettings(env, sha), null);
  const publisherOnly = readObservationSettings(
    { ...env, FACTORY_OBSERVATION_PUBLISH_ENABLED: "true" },
    "local"
  );
  assert.equal(publisherOnly.publish, true);
  assert.equal(publisherOnly.capture, false);
  assert.equal(publisherOnly.collectorSecret, undefined);
  const captureOnly = readObservationSettings(
    { ...env, FACTORY_OBSERVATION_CAPTURE_ENABLED: "true" },
    sha
  );
  assert.equal(captureOnly.publish, false);
  assert.equal(captureOnly.capture, true);
});

test("idempotent migration keeps an existing P11 pending row eligible for publication", async (t) => {
  const { pool, store, make, actual } = await setup(t);
  const row = await store.recordObservation(fault, sha, "browser-hint");
  await pool.query(
    `ALTER TABLE rwa_factory_observations
       DROP COLUMN publication_token, DROP COLUMN publication_due_at, DROP COLUMN publication_attempts;
     ALTER TABLE rwa_factory_observation_state
       DROP COLUMN publisher_token, DROP COLUMN publisher_ready_at, DROP COLUMN publisher_pause_until`
  );
  await (await make()).wake();
  assert.equal(actual.length, 1);
  assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 401);
});

test("a server-committed observation still wakes publication if the database commit acknowledgment is lost", async (t) => {
  const { pool, store, make, actual, connect } = await setup(t);
  const publisher = await make();
  connect(publisher);
  const connectPool = pool.connect.bind(pool);
  pool.connect = async () => {
    pool.connect = connectPool;
    const client = await connectPool();
    const query = client.query.bind(client);
    client.query = async (...args) => {
      const result = await query(...args);
      if (args[0] === "COMMIT") {
        client.query = query;
        throw new Error("synthetic commit response lost");
      }
      return result;
    };
    return client;
  };
  const lost = await store.recordObservation(fault, sha, "server-confirmed");
  assert.equal(lost.status, "held");
  const { rows } = await pool.query("SELECT id FROM rwa_factory_observations");
  assert.equal(rows.length, 1, "The server committed before the response was lost");
  const receipt = await waitFor(store, rows[0].id, "published");
  assert.equal(receipt.publication.issueNumber, 401);
  assert.equal(actual.length, 1);
});

test("temporary permission and key holds recover without losing a fingerprint", async (t) => {
  const { pool, store, github, make, actual } = await setup(t);
  let ready = false;
  github.prepare = async () => ({ kind: ready ? "ready" : "held" });
  const first = await make();
  const row = await store.recordObservation(fault, sha, "browser-hint");
  await first.wake();
  assert.equal((await store.readReceipt(row.id)).publication.state, "held");
  const duplicate = await store.recordObservation(fault, sha, "browser-hint");
  assert.equal(duplicate.id, row.id);
  await first.stop();
  ready = true;
  await due(pool);
  await (await make()).wake();
  assert.equal(actual.length, 1);
  assert.equal((await store.readReceipt(row.id)).publication.issueNumber, 401);
});

test(
  "shutdown while the arm commit returns releases the known-unsent lease for restart",
  { timeout: 5000 },
  async (t) => {
    const { pool, store, make, actual } = await setup(t);
    const row = await store.recordObservation(fault, sha, "browser-hint");
    let notify;
    const armed = new Promise((resolve) => (notify = resolve));
    let finish;
    const finishArm = new Promise((resolve) => (finish = resolve));
    t.after(finish);
    const first = await make((database) => {
      const arm = database.armPublication.bind(database);
      database.armPublication = async (claim) => {
        const result = await arm(claim);
        notify(result);
        await finishArm;
        return result;
      };
    });
    const running = first.wake();
    assert.equal(await armed, true);
    const stopping = first.stop();
    finish();
    await Promise.all([stopping, running]);
    assert.equal(actual.length, 0);
    assert.equal((await store.readReceipt(row.id)).publication.state, "pending");
    await due(pool);
    await (await make()).wake();
    assert.equal(actual.length, 1);
  }
);

test("a stale worker cannot clear a provider wait or let a newer unarmed worker send", async (t) => {
  const { pool, store } = await setup(t);
  const old = await store.recordObservation(fault, sha, "browser-hint");
  const expired = await store.claimPublication();
  assert.equal(expired.id, old.id);
  assert.equal(await store.armPublication(expired), true);
  await pool.query("UPDATE rwa_factory_observation_state SET publisher_ready_at = '-infinity'");
  const newRow = await store.recordObservation(
    { ...fault, routeKey: "transaction-feed" },
    sha,
    "server-confirmed"
  );
  const newer = await store.claimPublication();
  assert.equal(newer.id, newRow.id);
  assert.equal(
    await store.settlePublication(expired, {
      state: "uncertain",
      afterMs: 120000,
      pauseAll: true,
    }),
    false,
    "Expired ownership may not settle another lease"
  );
  assert.equal(
    await store.armPublication(newer),
    false,
    "The late provider wait still fences writes"
  );
  assert.equal((await store.readReceipt(newRow.id)).publication.state, "claimed");
});

test("a live sender recovers a lost arm acknowledgment using its known-unsent lease", async (t) => {
  const { pool, store, make, actual } = await setup(t);
  const row = await store.recordObservation(fault, sha, "browser-hint");
  const first = await make((database) => {
    const arm = database.armPublication.bind(database);
    database.armPublication = async (claim) => {
      assert.equal(await arm(claim), true);
      throw new Error("synthetic arm acknowledgment lost");
    };
  });
  await first.wake();
  assert.equal(actual.length, 0);
  assert.equal((await store.readReceipt(row.id)).publication.state, "pending");
  await first.stop();
  await due(pool);
  await (await make()).wake();
  assert.equal(actual.length, 1);
});

test("publication preserves a pending row while the PostgreSQL headroom gate is held", async (t) => {
  const { pool, store, github, make, actual } = await setup(t);
  const row = await store.recordObservation(fault, sha, "browser-hint");
  const { FactoryObservationPublisher } = require(compiled);
  const narrow = new FactoryObservations(pool, { ...defaults, storageLimitBytes: 32768 });
  const held = new FactoryObservationPublisher(narrow, github);
  t.after(() => held.stop());
  await held.wake();
  assert.equal((await narrow.readStatus()).overflow, true);
  assert.equal((await narrow.readReceipt(row.id)).publication.state, "pending");
  assert.equal(actual.length, 0);
  await held.stop();
  await (await make()).wake();
  assert.equal(actual.length, 1);
});

test(
  "shutdown during reconciliation preparation prevents a post-stop lookup",
  { timeout: 5000 },
  async (t) => {
    const { pool, store, github, make } = await setup(t);
    github.createIssue = async () => ({ kind: "uncertain" });
    const row = await store.recordObservation(fault, sha, "server-confirmed");
    const first = await make();
    await first.wake();
    await first.stop();
    await due(pool);

    let entered;
    const started = new Promise((resolve) => (entered = resolve));
    let finish;
    const preparing = new Promise((resolve) => (finish = resolve));
    t.after(finish);
    let lookups = 0;
    github.prepare = async () => {
      entered();
      await preparing;
      return { kind: "ready" };
    };
    github.findIssues = async () => {
      lookups++;
      return { kind: "received", issues: [] };
    };
    const restarted = await make();
    const running = restarted.wake();
    await started;
    const stopping = restarted.stop();
    finish();
    await Promise.all([stopping, running]);
    assert.equal(lookups, 0);
    assert.equal((await store.readReceipt(row.id)).publication.state, "uncertain");
  }
);
