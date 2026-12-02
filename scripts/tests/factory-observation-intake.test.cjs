const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { ROOT } = require("../factory/github.cjs");
const { APP_URL } = require("../factory/deploy-render.cjs");
const { MetadataFixture } = require("./helpers/metadata-fixture.cjs");
const { cost } = require("./helpers/runtime-fixture.cjs");
const { observationIssueText } = require("../factory/observation-issue-contract.cjs");

const repository = { full_name: "haideearus/cypress-realworld-app", id: 401, private: false };
const bot = { login: "factory-observations[bot]", type: "Bot", id: 701 };
const app = { id: 510, slug: "factory-observations" };
const owner = { login: "haideearus", id: 101267861, type: "User" };
const head = "b".repeat(40);
const live = "a".repeat(40);
const at = "2026-11-29T08:00:00.000Z";
const first = "2026-11-29T07:59:30.405Z";
const seen = "2026-11-29T07:59:58.204Z";
const secret = "synthetic-collector-secret-never-live";
const fingerprint = (category, routeKey) =>
  createHash("sha256").update(["1", category, routeKey].join("\n")).digest("hex");
const receipt = (overrides = {}) => ({
  id: "c2d90187-9d45-4f34-996e-b60832398017",
  version: 1,
  fingerprint: fingerprint("server-error", "notifications"),
  category: "server-error",
  routeKey: "notifications",
  firstRelease: live,
  release: live,
  firstObservedAt: first,
  lastObservedAt: seen,
  count: 2,
  evidenceStatus: "current",
  serverConfirmation: { release: live, observedAt: seen },
  publication: { state: "published", issueNumber: 831 },
  ...overrides,
});

function issue(observation, overrides = {}) {
  const number = observation.publication.issueNumber || 831;
  return {
    ...observationIssueText(observation),
    number,
    state: "open",
    user: bot,
    url: "https://api.github.com" + ROOT + "/issues/" + number,
    repository_url: "https://api.github.com" + ROOT,
    created_at: "2026-11-29T07:59:31Z",
    labels: [],
    performed_via_github_app: app,
    ...overrides,
  };
}

function fixture(observation = receipt()) {
  const { env, services } = cost();
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const metadata = new MetadataFixture();
  const inputs = {
    env: {
      ...env,
      GITHUB_SHA: head,
      GITHUB_WORKFLOW_SHA: head,
      GITHUB_WORKFLOW_REF:
        repository.full_name + "/.github/workflows/factory-wake.yml@refs/heads/main",
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ID: "810",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_ACTOR: bot.login,
      GITHUB_TRIGGERING_ACTOR: bot.login,
      GITHUB_EVENT_NAME: "issues",
      FACTORY_OBSERVATION_INTAKE_ENABLED: "true",
      FACTORY_LIFECYCLE_MODE: "runner-time",
      FACTORY_OBSERVATION_GITHUB_BOT_ID: String(bot.id),
      FACTORY_OBSERVATION_GITHUB_BOT_LOGIN: bot.login,
      FACTORY_OBSERVATION_GITHUB_APP_ID: String(app.id),
      FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID: String(repository.id),
      FACTORY_OBSERVATION_READ_SECRET: secret,
    },
    services,
    event: { action: "opened", repository, sender: bot, issue: issue(observation) },
    now: () => Date.parse(at),
  };
  const state = {
    githubIssue: issue(observation),
    branch: { protected: true, commit: { sha: head } },
    live,
    receipts: [observation],
    requests: [],
    compares: 0,
    sleeps: [],
    repo: repository,
    afterObservation: () => {},
  };
  const api = {
    async request(method, path, body) {
      if (method === "GET" && path === ROOT) return state.repo;
      if (method === "GET" && path === ROOT + "/branches/main") return state.branch;
      if (method === "GET" && path === ROOT + "/actions/runs/810/attempts/1")
        return {
          id: 810,
          run_attempt: 1,
          workflow_id: 501,
          path: ".github/workflows/factory-wake.yml",
          status: "in_progress",
          head_branch: "main",
          head_sha: head,
          actor: inputs.env.GITHUB_EVENT_NAME === "schedule" ? owner : bot,
          triggering_actor: inputs.env.GITHUB_EVENT_NAME === "schedule" ? owner : bot,
          event: inputs.env.GITHUB_EVENT_NAME,
          created_at: at,
          repository,
          head_repository: repository,
        };
      if (method === "GET" && path === ROOT + "/actions/workflows/factory-wake.yml")
        return { id: 501, path: ".github/workflows/factory-wake.yml" };
      if (method === "GET" && path === ROOT + "/issues/831") return state.githubIssue;
      if (method === "GET" && path.startsWith(ROOT + "/issues?")) {
        const query = new URL("https://api.github.com" + path).searchParams;
        assert.equal(query.get("creator"), bot.login);
        assert.equal(query.get("state"), "open");
        return [state.githubIssue];
      }
      if (method === "GET" && path === ROOT + "/compare/" + live + "..." + head) {
        state.compares++;
        return { merge_base_commit: { sha: live }, status: "ahead", behind_by: 0 };
      }
      return metadata.request(method, path, body);
    },
  };
  inputs.api = api;
  inputs.sleep = async (ms) => state.sleeps.push(ms);
  inputs.fetch = async (url, opts) => {
    state.requests.push({ url: String(url), opts });
    assert.equal(opts.redirect, "error");
    if (String(url) === APP_URL + "/healthz") {
      assert.equal(new Headers(opts.headers).has("authorization"), false);
      return Response.json({ status: "ok", release: state.live });
    }
    assert.equal(String(url), APP_URL + "/api/factory/observations/" + observation.id);
    assert.equal(new Headers(opts.headers).get("authorization"), "Bearer " + secret);
    const next = state.receipts.length > 1 ? state.receipts.shift() : state.receipts[0];
    state.afterObservation();
    if (next instanceof Response) return next;
    return Response.json(next);
  };
  function registry() {
    return require("../factory/observation-intake.cjs").registryFor(api);
  }
  async function run() {
    return require("../factory/observation-intake.cjs").runIntake(inputs);
  }
  function schedule() {
    inputs.env.GITHUB_EVENT_NAME = "schedule";
    inputs.env.GITHUB_ACTOR = owner.login;
    inputs.env.GITHUB_TRIGGERING_ACTOR = owner.login;
    inputs.event = { repository };
  }
  return { inputs, state, registry, run, schedule, metadata };
}

test("a bot issue event before the Neon receipt commit rechecks and verifies the exact issue once", async () => {
  const f = fixture();
  f.state.receipts.unshift(receipt({ publication: { state: "uncertain", issueNumber: null } }));
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  assert.ok(f.state.sleeps.length >= 1);
  const firstView = await f.registry().read();
  assert.equal(firstView.state.records[receipt().fingerprint].status, "verified");
  assert.equal(firstView.state.records[receipt().fingerprint].scope.issue, 831);
  assert.equal(firstView.state.records[receipt().fingerprint].verification.release, live);
  const readCount = f.state.requests.length;
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  assert.equal((await f.registry().read()).commit, firstView.commit);
  assert.ok(f.state.requests.length > readCount);
  assert.ok(
    f.metadata.calls.filter((x) => x.method !== "GET").every((x) => x.path.includes("/git/"))
  );
  assert.ok(!JSON.stringify(firstView).includes(secret));
});

test("a durable pending record survives exhausted inline checks and is reconciled on the next trusted wake", async () => {
  const f = fixture();
  f.state.receipts = [receipt({ publication: { state: "uncertain", issueNumber: null } })];
  assert.equal((await f.run()).reason, "OBSERVATION_PENDING_RECEIPT");
  const pending = await f.registry().read();
  assert.equal(pending.state.records[receipt().fingerprint].status, "pending-receipt");
  assert.ok(f.state.sleeps.length > 0 && f.state.sleeps.length < 4);
  f.schedule();
  f.state.receipts = [receipt()];
  const recovery = await f.run();
  assert.equal(recovery.verified, 1);
  assert.equal((await f.registry().read()).state.records[receipt().fingerprint].status, "verified");
});

test("browser hints remain visible with no verified queue authority and can gain exact server confirmation later", async () => {
  const hint = receipt({ serverConfirmation: null });
  const f = fixture(hint);
  assert.equal((await f.run()).reason, "OBSERVATION_AWAITING_VERIFICATION");
  let row = (await f.registry().read()).state.records[hint.fingerprint];
  assert.equal(row.status, "awaiting-verification");
  assert.equal(row.verification, null);
  assert.equal(f.state.requests.length, 1);
  f.schedule();
  f.state.receipts = [receipt()];
  assert.equal((await f.run()).verified, 1);
  row = (await f.registry().read()).state.records[hint.fingerprint];
  assert.equal(row.status, "verified");
  assert.deepEqual(row.verification, { release: live, serverObservedAt: seen });
});

test("wrong author, webhook identity, repo, workflow head, or billed mode stops before collector or ref write", async (t) => {
  for (const [label, change] of [
    ["wrong webhook sender", (f) => (f.inputs.event.sender = owner)],
    [
      "wrong live issue author",
      (f) => (f.state.githubIssue = issue(receipt(), { user: { ...bot, id: 702 } })),
    ],
    [
      "wrong GitHub App",
      (f) =>
        (f.state.githubIssue = issue(receipt(), { performed_via_github_app: { ...app, id: 520 } })),
    ],
    ["fork", (f) => (f.inputs.event.repository = { ...repository, id: 402 })],
    ["private repo", (f) => (f.state.repo = { ...repository, private: true })],
    [
      "obsolete workflow head",
      (f) => (f.state.branch = { protected: true, commit: { sha: "c".repeat(40) } }),
    ],
    [
      "billed presenter",
      (f) => (f.inputs.services = { ...f.inputs.services, additionalSpendUsd: 1 }),
    ],
    ["model credential", (f) => (f.inputs.env.CLAUDE_CODE_OAUTH_TOKEN = "fixture-forbid")],
  ]) {
    await t.test(label, async () => {
      const f = fixture();
      change(f);
      assert.notEqual((await f.run()).reason, "OBSERVATION_VERIFIED");
      assert.deepEqual(f.state.requests, []);
      assert.ok(f.metadata.calls.every((call) => call.method === "GET"));
    });
  }
});

test("a wrong issue number, forged receipt field, expired evidence or changed release cannot verify", async (t) => {
  for (const [label, change] of [
    [
      "wrong issue number",
      (f) =>
        (f.state.receipts = [receipt({ publication: { state: "published", issueNumber: 99 } })]),
    ],
    ["unexpected data", (f) => (f.state.receipts = [{ ...receipt(), error: "private token" }])],
    [
      "receipt fingerprint mismatch",
      (f) => (f.state.receipts = [receipt({ fingerprint: "1".repeat(64) })]),
    ],
    [
      "expired evidence",
      (f) =>
        (f.state.receipts = [receipt({ evidenceStatus: "expired", serverConfirmation: null })]),
    ],
    ["new live deployment", (f) => (f.state.live = "c".repeat(40))],
    [
      "edited after request",
      (f) =>
        (f.state.afterObservation = () => {
          f.state.githubIssue = { ...f.state.githubIssue, body: "edited" };
        }),
    ],
  ]) {
    await t.test(label, async () => {
      const f = fixture();
      change(f);
      assert.notEqual((await f.run()).reason, "OBSERVATION_VERIFIED");
      const { state } = await f.registry().read();
      assert.equal(state.records[receipt().fingerprint].verification, null);
      assert.ok(!JSON.stringify(state).includes("private token"));
    });
  }
});

test("collector rejects redirects and enforces the streaming byte cap without storing the response", async (t) => {
  for (const [label, response] of [
    [
      "redirect",
      new Response(null, { status: 302, headers: { Location: "https://unrelated.invalid" } }),
    ],
    [
      "oversized valid JSON with no length header",
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from(" ".repeat(8192)));
            controller.enqueue(Buffer.from(JSON.stringify(receipt())));
            controller.close();
          },
        }),
        { headers: { "content-type": "application/json" } }
      ),
    ],
  ]) {
    await t.test(label, async () => {
      const f = fixture();
      f.state.receipts = [response, receipt()];
      assert.equal((await f.run()).reason, "OBSERVATION_PENDING_RECEIPT");
      assert.deepEqual(
        f.state.requests.map((request) => request.url),
        [APP_URL + "/api/factory/observations/" + receipt().id]
      );
      assert.equal(
        (await f.registry().read()).state.records[receipt().fingerprint].verification,
        null
      );
    });
  }
});

test("protected intake never reads or changes the busy repair ledger and keeps exact issue numbering", async () => {
  const f = fixture();
  const sentinel = "c".repeat(40);
  f.metadata.refs.set("factory/state", sentinel);
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  assert.equal(f.metadata.refs.get("factory/state"), sentinel);
  assert.equal(
    f.metadata.calls.some((x) => x.path.endsWith("/factory/state")),
    false
  );
});

test("the public protected wake gives the observation job only metadata and receipt access", () => {
  const { readFileSync } = require("node:fs");
  const { resolve } = require("node:path");
  const { load } = require("js-yaml");
  const workflow = load(
    readFileSync(resolve(__dirname, "../../.github/workflows/factory-wake.yml"), "utf8")
  );
  const job = workflow.jobs.observation_intake;
  assert.ok(workflow.on.issues.types.includes("opened"));
  assert.ok(workflow.on.schedule.length);
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.deepEqual(job.permissions, { actions: "read", contents: "write", issues: "read" });
  assert.match(job.if, /github\.event\.repository\.private == false/);
  assert.match(job.if, /github\.event\.sender\.id/);
  assert.match(job.if, /github\.repository_id == vars\.FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID/);
  assert.match(job.if, /FACTORY_OBSERVATION_INTAKE_ENABLED/);
  assert.match(job.if, /github\.workflow_sha|github\.ref/);
  assert.deepEqual(
    job.steps.filter((step) => step.run).map((step) => step.run),
    ["node scripts/factory/observation-intake.cjs"]
  );
  assert.doesNotMatch(
    JSON.stringify(job),
    /CLAUDE_CODE_OAUTH_TOKEN|PRIVATE_KEY|upload-artifact|actions: write/
  );
  const jobEnv = job.steps.find((step) => step.run).env;
  const stage = load(
    readFileSync(resolve(__dirname, "../../.github/workflows/factory-lifecycle-stage.yml"), "utf8")
  );
  for (const key of [
    "FACTORY_RUNNER_CLASS",
    "FACTORY_CLAUDE_RUNTIME",
    "FACTORY_EXTERNAL_PICKUP_ENABLED",
  ])
    assert.equal(jobEnv[key], stage.env[key]);
  assert.deepEqual(
    Object.keys(jobEnv)
      .filter((key) => jobEnv[key].includes("secrets."))
      .sort(),
    ["FACTORY_OBSERVATION_READ_SECRET", "FACTORY_ZERO_COST_POLICY"]
  );
  assert.equal(
    jobEnv.FACTORY_OBSERVATION_READ_SECRET,
    "$" + "{{ secrets.FACTORY_OBSERVATION_READ_SECRET }}"
  );
  assert.equal(
    jobEnv.FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID,
    "$" + "{{ vars.FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID }}"
  );
});

test("a trusted schedule recovers an exact bot issue that was missed before its event could store a record", async () => {
  const f = fixture();
  f.schedule();
  assert.equal((await f.registry().read({ allowMissing: true })).commit, null);
  const result = await f.run();
  assert.equal(result.verified, 1);
  assert.equal((await f.registry().read()).state.records[receipt().fingerprint].status, "verified");
});

test("collector rate refusal does not trigger an immediate second request", async () => {
  const f = fixture();
  f.state.receipts = [
    new Response(null, { status: 429, headers: { "Retry-After": "45" } }),
    receipt(),
  ];
  assert.equal((await f.run()).reason, "OBSERVATION_PENDING_RECEIPT");
  assert.equal(f.state.requests.length, 1);
  assert.deepEqual(f.state.sleeps, []);
});

test("the trusted schedule refreshes the same verified issue for a later deployed release", async () => {
  const f = fixture();
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  const old = await f.registry().read();
  assert.equal(old.state.records[receipt().fingerprint].verification.release, live);

  f.schedule();
  const priorReads = f.state.requests.length;
  assert.equal((await f.run()).checked, 0);
  assert.deepEqual(
    f.state.requests.slice(priorReads).map(({ url }) => url),
    [APP_URL + "/healthz"]
  );

  f.state.live = head;
  f.state.receipts = [
    receipt({
      release: head,
      lastObservedAt: "2026-11-29T07:59:59.600Z",
      serverConfirmation: { release: head, observedAt: "2026-11-29T07:59:59.600Z" },
    }),
  ];
  assert.equal((await f.run()).verified, 1);
  const updated = await f.registry().read();
  assert.equal(Object.keys(updated.state.records).length, 1);
  const refreshed = updated.state.records[receipt().fingerprint];
  assert.equal(refreshed.scope.issue, 831);
  assert.equal(refreshed.verification.release, head);
  assert.notEqual(updated.commit, old.commit);
});

test("old evidence after a release change returns to awaiting verification without changing the issue", async () => {
  const f = fixture();
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  f.schedule();
  f.state.live = head;
  const result = await f.run();
  assert.equal(result.checked, 1);
  assert.equal(result.verified, 0);
  const row = (await f.registry().read()).state.records[receipt().fingerprint];
  assert.equal(row.status, "awaiting-verification");
  assert.equal(row.verification, null);
  assert.equal(row.scope.issue, 831);
});

test("schedule authority comes from the inspected run and repository even with only the cron payload", async () => {
  const f = fixture();
  f.schedule();
  f.inputs.event = { schedule: "8,28,48 * * * *" };
  assert.equal((await f.run()).verified, 1);
});

test("harmless GitHub and Neon clock skew does not strand an exact published issue", async () => {
  const f = fixture();
  f.state.githubIssue = issue(receipt(), { created_at: "2026-11-29T07:59:29Z" });
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
});

test("temporarily unavailable evidence reports a hold without rewriting the prior verified receipt", async () => {
  const f = fixture();
  assert.equal((await f.run()).reason, "OBSERVATION_VERIFIED");
  const prior = await f.registry().read();
  f.state.receipts = [new Response(null, { status: 503 })];
  assert.equal((await f.run()).reason, "HOLD_OBSERVATION_CURRENT_RECEIPT");
  assert.equal((await f.registry().read()).commit, prior.commit);
});

test("the collector only offers a current published exact browser hint to the fixed verifier", () => {
  const { classifyReceipt } = require("../factory/observation-intake.cjs");
  const hint = receipt({
    category: "render-error",
    routeKey: "account-settings",
    fingerprint: fingerprint("render-error", "account-settings"),
    serverConfirmation: null,
  });
  const scope = require("../factory/observation-intake.cjs").scopeForIssue(issue(hint), {
    appId: app.id,
    botId: bot.id,
    botLogin: bot.login,
  });
  const read = (updates) => classifyReceipt({ ...hint, ...updates }, scope, Date.parse(at));
  assert.deepEqual(read({}), { status: "browser-hint", release: live });
  assert.equal(read({ evidenceStatus: "expired" }).status, "awaiting-verification");
  assert.equal(
    read({ publication: { state: "published", issueNumber: 832 } }).status,
    "pending-receipt"
  );
  assert.equal(
    read({ serverConfirmation: { release: live, observedAt: seen } }).status,
    "pending-receipt"
  );
});
