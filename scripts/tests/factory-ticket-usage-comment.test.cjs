const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { publishTicketUsage } = require("../factory/ticket-usage-comment.cjs");

const bot = { login: "github-actions[bot]", type: "Bot", id: 41898282 };
const issue = 373;
const id = "lc-" + "a".repeat(64);
const commentsRoute = `${ROOT}/issues/${issue}/comments`;
const lifecycle = {
  id, issue, kind: "ticket", sourceKey: "issue:373",
  consumed: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  runnerBudget: { grants: {} },
};

function fixture() {
  const rows = [];
  const writes = [];
  const snapshot = { state: { sources: { "issue:373": id } } };
  const store = {
    async read() { return snapshot; },
    async load() { return { lifecycle }; },
  };
  const api = {
    async request(method, route, payload) {
      writes.push({ method, route });
      if (method === "POST") {
        assert.equal(route, commentsRoute);
        const row = { id: 21, user: bot, body: payload.body };
        rows.push(row);
        return row;
      }
      assert.equal(method, "PATCH");
      assert.equal(route, ROOT + "/issues/comments/21");
      rows.find(row => row.id === 21).body = payload.body;
      return rows.find(row => row.id === 21);
    },
    async readPage(route) {
      assert.equal(route, commentsRoute + "?per_page=100&page=1");
      return { value: rows, link: null };
    },
  };
  return { rows, writes, snapshot, store, publish: runId =>
    publishTicketUsage({ api, store, id, issue, runId }) };
}

test("a completed triage displays zero recorded tokens with no model jobs", async () => {
  const f = fixture();
  await f.publish("50");
  assert.equal(f.writes[0].method, "POST");
  assert.match(f.rows[0].body, /Recorded tokens \| 0/);
  assert.match(f.rows[0].body, /No model jobs/);
  assert.doesNotMatch(f.rows[0].body, /[0-9]%|OAuth/i);
});

test("a newer receipt updates the existing bot comment and an older one changes nothing", async () => {
  const f = fixture();
  f.rows.push({ id: 20, user: { login: "someone", type: "User", id: 201 },
    body: "<!-- factory-claude-usage:v1 -->" });
  await f.publish("50");
  await f.publish("51");
  await f.publish("50");
  assert.deepEqual(f.writes.map(write => write.method), ["POST", "PATCH"]);
  assert.equal(f.rows.length, 2);
  assert.match(f.rows[1].body, /actions\/runs\/51/);
});

test("a mismatched ticket lifecycle cannot publish a usage comment", async () => {
  const f = fixture();
  f.snapshot.state.sources["issue:373"] = "lc-" + "b".repeat(64);
  await f.publish("50");
  assert.equal(f.writes.length, 0);
});

test("Factory Stop during the comment lookup prevents publication", async () => {
  const f = fixture();
  let reads = 0;
  f.store.read = async () => ++reads === 1 ? f.snapshot : {
    ...f.snapshot, state: { ...f.snapshot.state, stopped: true },
  };
  await f.publish("50");
  assert.equal(f.writes.length, 0);
});
