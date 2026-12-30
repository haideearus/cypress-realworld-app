const assert = require("node:assert/strict");
const { generateKeyPairSync, verify } = require("node:crypto");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { makeHostedClients } = require("../factory/hosted-supervision-github.cjs");
const { verifyWeeklyTestedMain } = require("../factory/feature-run.cjs");
const { trialRulesetRevision, trialRulesetId } = require("../factory/trial-tag-ruleset.cjs");
const { pickupWindowStart } = require("../factory/wake-contract.cjs");

const now = Date.parse("2026-12-04T13:04:00.000Z");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" });
const config = { sponsorPrivateKey: pem, quotaPrivateKey: pem };
const sponsor = {
  actions: "write", contents: "write", pull_requests: "read", actions_variables: "read", issues: "read",
};
const quota = { deployments: "write" };
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const sha = "a".repeat(40);
const digest = "b".repeat(64);
const environment = "factory-funded-supervision-pickup";
const callback = ROOT + "/actions/runs/400/deployment_protection_rule";

function tagFixture(head, initial = {}) {
  const f = fixture();
  const ref = "refs/tags/factory-stage-" + head;
  const pointer = { ref, object: { type: "commit", sha: head } };
  const state = {
    pointer: null, repo: { ...repo, default_branch: "main" },
    main: { name: "main", protected: true, commit: { sha: head } },
    ruleset: structuredClone(trialRulesetRevision), posts: 0, ...initial,
  };
  const fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/access_tokens")) return f.options.fetch(url, init);
    assert.equal(init.headers.Authorization, "Bearer minted-5746792");
    assert.equal(url.search, "");
    if (init.method === "POST") {
      assert.equal(url.pathname, ROOT + "/git/refs");
      assert.deepEqual(JSON.parse(init.body), { ref, sha: head });
      state.posts++;
      if (state.create) return state.create({ pointer, state });
      state.pointer = pointer;
      return Response.json(pointer, { status: 201 });
    }
    assert.equal(init.method, "GET");
    switch (url.pathname.slice(ROOT.length)) {
      case "": return Response.json(state.repo);
      case "/branches/main": return Response.json(state.main);
      case "/rulesets/" + trialRulesetId: return Response.json(state.ruleset);
      case "/git/ref/tags/factory-stage-" + head:
        return state.pointer ? Response.json(state.pointer) : new Response(null, { status: state.refStatus ?? 404 });
      default: assert.fail("Unexpected GitHub route");
    }
  };
  return { state, pointer, options: { ...f.options, fetch } };
}

function fixture(permissions = (_, requested) => ({ ...requested, metadata: "read" })) {
  const calls = [];
  const mints = [];
  const options = {
    now: () => now,
    fetch: async (url, init) => {
      if (url.pathname.endsWith("/access_tokens")) {
        const owner = url.pathname.includes("/181647118/") ? "5746792" : "6021221";
        const token = init.headers.Authorization.slice(7).split(".");
        assert.equal(token.length, 3);
        assert.equal(JSON.parse(Buffer.from(token[1], "base64url")).iss, owner);
        assert.ok(verify("sha256", Buffer.from(token.slice(0, 2).join(".")), publicKey, Buffer.from(token[2], "base64url")));
        const body = JSON.parse(init.body);
        assert.deepEqual(body.repository_ids, [repo.id]);
        mints.push(body.permissions);
        return Response.json({
          token: "minted-" + owner,
          expires_at: new Date(now + 3600000).toISOString(),
          repositories: [repo],
          permissions: permissions(owner, body.permissions),
        });
      }
      calls.push({ path: url.pathname + url.search, method: init.method, token: init.headers.Authorization,
        body: init.body === undefined ? undefined : JSON.parse(init.body) });
      return Response.json({ accepted: true }, { headers: { Link: "<https://api.github.com/next>; rel=\"next\"" } });
    },
  };
  return { calls, mints, options };
}

test("the two exact Apps hide credentials and preserve deployment pagination", async () => {
  const f = fixture();
  const { api, reader, configApi, openApproval } = await makeHostedClients(config, f.options);
  assert.deepEqual(f.mints, [sponsor, quota]);
  assert.ok([api, reader, configApi].every(client => !("token" in client)));
  await configApi.request("GET", ROOT + "/actions/variables/FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID");
  await reader.request("GET", ROOT + "/commits/" + sha + "/check-runs?per_page=100");
  const status = await reader.readPage(ROOT + "/deployments/500/statuses?per_page=100");
  assert.equal(status.link, '<https://api.github.com/next>; rel="next"');
  const approve = await openApproval({ runId: "400", environment });
  await assert.rejects(approve(callback, { environment_name: "production", state: "approved" }), /scope/i);
  await approve(callback, { environment_name: environment, state: "approved" });
  await assert.rejects(approve(callback, { environment_name: environment, state: "approved" }), /scope/i);
  assert.deepEqual(f.calls.map(row => row.token),
    ["Bearer minted-5746792", "Bearer minted-5746792", "Bearer minted-6021221", "Bearer minted-6021221"]);
  await assert.rejects(openApproval({ runId: "400", environment: "production" }), /scope/i);
});

test("the hosted App can read both shared policy variables without variable write permission", async () => {
  const f = fixture();
  const originalFetch = f.options.fetch;
  const policy = { controls: { cloudflare: { status: "not-used" } } };
  const values = {
    FACTORY_SHARED_ZERO_COST_POLICY_ENABLED: "true",
    FACTORY_SHARED_ZERO_COST_POLICY: JSON.stringify(policy),
  };
  const read = [];
  f.options.fetch = async (url, init) => {
    const name = url.pathname.split("/").at(-1);
    if (!Object.hasOwn(values, name)) return originalFetch(url, init);
    assert.equal(url.pathname, `${ROOT}/actions/variables/${name}`);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.Authorization, "Bearer minted-5746792");
    read.push(name);
    return Response.json({ name, value: values[name] });
  };
  const { configApi } = await makeHostedClients(config, f.options);
  const { readHostedCostPolicy } = require("../factory/hosted-reserved-supervision.cjs");
  assert.deepEqual(await readHostedCostPolicy(configApi), policy);
  assert.deepEqual(read, Object.keys(values));
  await assert.rejects(configApi.request("PATCH", ROOT + "/actions/variables/FACTORY_SHARED_ZERO_COST_POLICY"), /scope/i);
});

test("the sponsor can only dispatch the two funded routes and advance the ledger ref without force", async () => {
  const f = fixture();
  const { api, reader, configApi } = await makeHostedClients(config, f.options);
  const funded = ROOT + "/actions/workflows/438552921/dispatches";
  const complete = ROOT + "/actions/workflows/438552919/dispatches";
  const fundedBody = { ref: "main", inputs: { timer_tick: String(pickupWindowStart(now)), supervision_nonce: digest, supervision_sha: sha } };
  const completeBody = { ref: "refs/tags/factory-stage-" + sha, return_run_details: true,
    inputs: { controller_sha: sha, grant_id: "completion:" + digest, nonce: digest } };
  await api.request("POST", funded, fundedBody);
  await api.request("POST", complete, completeBody);
  await api.request("PATCH", ROOT + "/git/refs/heads/factory/state", { sha, force: false });
  const blocked = [
    () => api.request("POST", funded, { ...fundedBody, ref: "elsewhere" }),
    () => api.request("POST", complete, { ...completeBody, ref: "main" }),
    () => api.request("POST", ROOT + "/actions/workflows/438552918/dispatches", completeBody),
    () => api.request("PATCH", ROOT + "/git/refs/heads/main", { sha, force: false }),
    () => api.request("PATCH", ROOT + "/git/refs/heads/factory/state", { sha, force: true }),
    () => reader.request("POST", complete, completeBody),
    () => reader.request("GET", ROOT + "/actions/secrets"),
    () => reader.readPage(ROOT + "/%2e%2e/other"),
    () => configApi.request("GET", ROOT + "/actions/variables/UNKNOWN_SETTING"),
  ];
  for (const attempt of blocked) await assert.rejects(attempt, /scope/i);
  assert.equal(f.calls.length, 3);
});

test("missing read permission, broader returned permission, and invalid PEM fail closed", async () => {
  for (const permissions of [
    (owner, requested) => owner === "5746792" ? { ...requested, actions_variables: undefined } : requested,
    (owner, requested) => owner === "5746792" ? { ...requested, issues: undefined } : requested,
    (owner, requested) => owner === "5746792" ? { ...requested, issues: "write" } : requested,
    (owner, requested) => owner === "6021221" ? { ...requested, contents: "write" } : requested,
  ]) {
    const f = fixture(permissions);
    await assert.rejects(makeHostedClients(config, f.options), /Scoped GitHub App authentication unavailable/);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  await assert.rejects(makeHostedClients({ ...config, sponsorPrivateKey: "not a PEM" }, f.options),
    /Scoped GitHub App authentication unavailable/);
  assert.equal(f.calls.length, 0);
});

test("the stock current-main CI verifier can page exact run and attempt-job evidence", async () => {
  const f = fixture();
  const paths = [];
  const get = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/access_tokens")) return f.options.fetch(url, init);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.Authorization, "Bearer minted-5746792");
    paths.push(url.pathname.slice(ROOT.length) + url.search);
    switch (url.pathname.slice(ROOT.length)) {
      case "/branches/main":
        return Response.json({ protected: true, commit: { sha } });
      case "/actions/workflows/factory-ci.yml/runs":
        assert.deepEqual(url.searchParams.getAll("per_page"), ["100"]);
        return Response.json({ workflow_runs: url.searchParams.get("page") === "1"
          ? Array(100).fill({ head_sha: "c".repeat(40) })
          : [{ id: 700, run_attempt: 2, head_sha: sha, head_branch: "main", event: "push",
            path: ".github/workflows/factory-ci.yml", status: "completed", conclusion: "success", repository: repo }] });
      case "/actions/runs/700/attempts/2/jobs":
        return Response.json({ jobs: [{ name: "verify", head_sha: sha, conclusion: "success" }] });
      default:
        assert.fail("Unexpected GitHub route");
    }
  };
  const { reader } = await makeHostedClients(config, { ...f.options, fetch: get });
  assert.deepEqual(await verifyWeeklyTestedMain(reader, sha), { ok: true, ciRunId: "700" });
  const runs = "/actions/workflows/factory-ci.yml/runs?branch=main&event=push&status=success&head_sha=" + sha;
  assert.deepEqual(paths, ["/branches/main", "/branches/main", runs + "&per_page=100&page=1",
    runs + "&per_page=100&page=2", "/actions/runs/700/attempts/2/jobs?per_page=100&page=1"]);
  await assert.rejects(reader.pages(ROOT + "/actions/workflows/other.yml/runs?per_page=100", "workflow_runs"), /scope/i);
  await assert.rejects(reader.pages(ROOT + "/actions/runs/700/attempts/2/jobs?per_page=100", "artifacts"), /scope/i);
  assert.equal(paths.length, 5);
});

test("hosted supervision can read the initial review for a factory-authored pull request", async () => {
  const f = fixture();
  const gate = require("../factory/initial-review-check.cjs");
  const base = "b".repeat(40);
  const user = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
  const branch = "agent/factory-432";
  const linked = { ...repo, url: "https://api.github.com" + ROOT };
  const pr = {
    number: 434, url: "https://api.github.com" + ROOT + "/pulls/434", state: "open", draft: false, user,
    head: { ref: branch, sha, repo: linked }, base: { ref: "main", sha: base, repo: linked },
  };
  const target = {
    event: "pull_request", head: sha, headBranch: branch, actorId: String(user.id),
    repositoryId: String(repo.id), workflowSha: base, pullRequest: null,
  };
  const key = require("../factory/native-ci-index.cjs").routeKey(target);
  const grantId = gate.grantIdFor(key);
  const route = {
    lifecycleId: "issue:432", target, publicationPull: 434, attempts: {},
    initialReview: { grantId, workflowBlob: gate.WORKFLOW_BLOB },
  };
  const grant = { identity: gate.identityFor(target, key), status: "reserved", run: null };
  const store = {
    read: async () => ({ ref: base, state: { stopped: false, nativeCI: { [key]: route } } }),
    load: async () => ({ lifecycle: { head: sha, runnerBudget: { grants: { [grantId]: grant } } } }),
  };
  const run = {
    id: 800, workflow_id: 417149120, run_attempt: 1, check_suite_id: 900,
    path: ".github/workflows/factory-review-status.yml", status: "in_progress", event: "pull_request",
    repository: repo, head_repository: repo, head_sha: sha, head_branch: branch,
    actor: user, triggering_actor: user, pull_requests: [pr],
    display_title: "Factory review PR #434 " + sha + " opened",
  };
  const workflow = ROOT + "/actions/workflows/factory-review-status.yml";
  const listing = workflow + "/runs?event=pull_request&head_sha=" + sha + "&per_page=100";
  const fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/access_tokens")) return f.options.fetch(url, init);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.Authorization, "Bearer minted-5746792");
    const path = url.pathname + url.search;
    if (path === workflow) return Response.json({ id: 417149120, state: "active", path: run.path });
    if (path === listing) return Response.json({ total_count: 1, workflow_runs: [run] });
    if (path === ROOT + "/actions/runs/800/attempts/1") return Response.json(run);
    if (path === ROOT + "/branches/main")
      return Response.json({ name: "main", protected: true, commit: { sha: base } });
    if (url.pathname === ROOT + "/contents/" + run.path && [base, sha].includes(url.searchParams.get("ref")))
      return Response.json({ path: run.path, type: "file", sha: gate.WORKFLOW_BLOB });
    assert.fail("Unexpected review evidence route");
  };
  const { reader } = await makeHostedClients(config, { ...f.options, fetch });
  const env = {
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "800", GITHUB_WORKFLOW_SHA: base, FACTORY_PR_ACTION: "opened",
  };
  const verify = () => gate.authorize({ api: reader, store, pr, base, env });
  assert.deepEqual(await verify(), { ok: true });
  assert.equal((await reader.readPage(listing)).value.workflow_runs[0].id, 800);
  run.triggering_actor = { id: 999 };
  assert.equal((await verify()).ok, false);
});

test("hosted review lookups stay read-only and bound to an exact pull request head", async () => {
  const f = fixture();
  const { reader, api } = await makeHostedClients(config, f.options);
  const workflow = ROOT + "/actions/workflows/factory-review-status.yml";
  const listing = workflow + "/runs?event=pull_request&head_sha=" + sha + "&per_page=100";
  for (const path of [
    workflow + "?ref=main", workflow + "/runs", workflow + "/dispatches",
    listing.replace("pull_request", "push"), listing.replace("pull_request", "workflow_dispatch"),
    listing.replace(sha, "main"), listing.replace(sha, sha.slice(0, 39)), listing + "&page=2",
    listing + "&head_sha=" + "c".repeat(40), listing.replace("100", "50"),
    listing.replace("factory-review-status.yml", "other.yml"),
  ]) {
    await assert.rejects(reader.request("GET", path), /scope/i);
    await assert.rejects(reader.readPage(path), /scope/i);
  }
  await assert.rejects(api.request("POST", workflow + "/dispatches", { ref: "main" }), /scope/i);
  await assert.rejects(reader.pages(listing, "workflow_runs"), /scope/i);
  assert.equal(f.calls.length, 0);
});

test("reserved CI can read the exact installed workflow and exact-head native runs", async () => {
  const f = fixture();
  const { reader } = await makeHostedClients(config, f.options);
  const workflow = ROOT + "/actions/workflows/factory-ci.yml";
  await reader.request("GET", workflow);
  for (const event of ["pull_request", "push"]) {
    const path = workflow + "/runs?event=" + event + "&head_sha=" + sha + "&per_page=100";
    await reader.readPage(path);
    assert.equal(f.calls.at(-1).path, path);
  }
  for (const denied of [workflow + "/runs", workflow + "?control=mutable", workflow + "/runs?event=push",
    workflow + "/runs?event=workflow_dispatch&head_sha=" + sha + "&per_page=100",
    workflow + "/runs?event=push&head_sha=" + sha + "&per_page=100&page=3"])
    await assert.rejects(reader.request("GET", denied), /scope/i);
  assert.equal(f.calls.length, 3);
});

test("a hosted deadline aborts an in-flight App read and blocks every later read", async () => {
  const f = fixture();
  const controller = new AbortController();
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let reads = 0;
  const get = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/access_tokens")) return f.options.fetch(url, init);
    reads++;
    markStarted();
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  };
  const { reader } = await makeHostedClients(config, { ...f.options, fetch: get, signal: controller.signal });
  const read = assert.rejects(reader.request("GET", ROOT + "/branches/main"));
  await started;
  controller.abort(Error("Fixture deadline"));
  await read;
  await assert.rejects(reader.request("GET", ROOT + "/branches/main"));
  assert.equal(reads, 1);
});

test("the sponsor publishes only the exact immutable tag of the current protected main", async () => {
  const f = tagFixture("1".repeat(40));
  const head = f.pointer.object.sha;
  const { api, ensureStageTag } = await makeHostedClients(config, f.options);
  await assert.rejects(api.request("POST", ROOT + "/git/refs", { ref: f.pointer.ref, sha: head }), /scope/i);
  await assert.rejects(api.request("PATCH", ROOT + "/git/refs/tags/factory-stage-" + head, { sha: head }), /scope/i);
  await assert.rejects(api.request("DELETE", ROOT + "/git/refs/tags/factory-stage-" + head), /scope/i);
  await assert.rejects(ensureStageTag("HEAD"), /stage tag/i);
  assert.equal(await ensureStageTag(head), true);
  assert.equal(await ensureStageTag(head), true);
  assert.deepEqual(f.state.pointer, f.pointer);
  assert.equal(f.state.posts, 1);
});

test("a mismatching source, changed protection, moved tag or non-404 read cannot publish", async () => {
  const f = tagFixture("2".repeat(40));
  const head = f.pointer.object.sha;
  const { ensureStageTag } = await makeHostedClients(config, f.options);
  const baseline = structuredClone(f.state);
  const invalid = [
    { main: { ...baseline.main, protected: false } },
    { main: { ...baseline.main, commit: { sha } } },
    { repo: { ...baseline.repo, private: true } },
    { repo: { ...baseline.repo, default_branch: "other" } },
    { ruleset: { ...baseline.ruleset, updated_at: "2026-12-02T16:01:52.847Z" } },
    { ruleset: { ...baseline.ruleset, bypass_actors: [{ actor_id: 1 }] } },
    { ruleset: { ...baseline.ruleset, rules: [...baseline.ruleset.rules, { type: "creation" }] } },
    { pointer: { ...f.pointer, object: { type: "tag", sha: head } } },
    { pointer: { ...f.pointer, object: { type: "commit", sha } } },
    { refStatus: 403 },
  ];
  for (const change of invalid) {
    Object.assign(f.state, baseline, { refStatus: 404 }, change);
    await assert.rejects(ensureStageTag(head), /stage tag/i);
  }
  assert.equal(f.state.posts, 0);
});

test("overlapping or ambiguous creates reconcile only through the protected ref readback", async () => {
  const f = tagFixture("3".repeat(40), { create: () => { throw Error("lost response"); } });
  const head = f.pointer.object.sha;
  const first = await makeHostedClients(config, f.options);
  const second = await makeHostedClients(config, f.options);
  const results = await Promise.allSettled([first.ensureStageTag(head), second.ensureStageTag(head)]);
  assert.ok(results.every(result => result.status === "rejected"));
  assert.equal(f.state.posts, 1);
  f.state.pointer = f.pointer;
  assert.equal(await second.ensureStageTag(head), true);
  assert.equal(f.state.posts, 1);
});

test("a lost response can reconcile the correct tag, and a moved main refuses to sponsor", async () => {
  const acknowledged = tagFixture("4".repeat(40), { create: ({ pointer, state }) => {
    state.pointer = pointer;
    return new Response(null, { status: 422 });
  } });
  const drift = tagFixture("5".repeat(40), { create: ({ pointer, state }) => {
    state.pointer = pointer;
    state.main = { ...state.main, commit: { sha } };
    return Response.json(pointer, { status: 201 });
  } });
  const first = await makeHostedClients(config, acknowledged.options);
  const second = await makeHostedClients(config, drift.options);
  assert.equal(await first.ensureStageTag(acknowledged.pointer.object.sha), true);
  await assert.rejects(second.ensureStageTag(drift.pointer.object.sha), /stage tag/i);
  assert.equal(acknowledged.state.posts, 1);
  assert.equal(drift.state.posts, 1);
});

test("the raw log route cannot leak the App token or follow an unrelated host", async () => {
  const f = fixture();
  for (const [location, expectLog] of [
    ["https://build.blob.core.windows.net/scoped-log", true],
    ["https://repo-mirror.example/scoped-log", false],
  ]) {
    let download = false;
    const fetch = async (input, init) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/access_tokens")) return f.options.fetch(url, init);
      if (url.hostname === "api.github.com") {
        assert.equal(url.pathname, ROOT + "/actions/jobs/701/logs");
        assert.equal(init.headers.Authorization, "Bearer minted-5746792");
        return new Response(null, { status: 302, headers: { Location: location } });
      }
      download = true;
      assert.equal(init.headers.Authorization, undefined);
      return new Response("sanitized proof", { headers: { "Content-Type": "text/plain" } });
    };
    const { reader } = await makeHostedClients(config, { ...f.options, fetch });
    if (expectLog) assert.equal(await reader.readJobLog("701"), "sanitized proof");
    else await assert.rejects(reader.readJobLog("701"), /unsafe GitHub job log redirect/i);
    assert.equal(download, expectLog);
  }
});

test("#481 no caller-supplied run ID or replay can use the cancellation endpoint", async () => {
  const f = fixture();
  const { api, reader, cancelStalledCompletion } = await makeHostedClients(config, f.options);
  for (const proof of ["92", { runId: "92" }, Object.freeze({ runId: "92" }), undefined])
    await assert.rejects(() => cancelStalledCompletion(proof), /scope/i);
  for (const client of [api, reader])
    for (const operation of ["cancel", "force-cancel", "rerun"])
      await assert.rejects(() => client.request("POST", ROOT + "/actions/runs/92/" + operation), /scope/i);
  assert.equal(f.calls.length, 0);
});
