const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  findContinuation,
  verifyContinuation,
  verifyRepairCI,
} = require("../factory/dependency-continuation.cjs");
const d = require("../factory/dependency-contract.cjs");
const dep = require("../factory/dependency-policy.cjs");
const policy = require("../factory/policy.cjs");
const c = require("../factory/wake-contract.cjs");
const { ROOT } = require("../factory/github.cjs");
const { context, vars } = require("./helpers/factory-fixtures.cjs");
const { stamp, transcript } = require("./helpers/discovery-image-failure-fixture.cjs");

const number = 232;
const base = "208b46d876af98ca5a8ea2ebba5deaadfbb5508a";
const nativeHead = "b982755266a5a71567e81fa8199230a805afd5d2";
const reviewedHead = "8077bf2c47bbcbf83d5db8108edaaabbcd87b62b";
const correctedHead = "a157cd416e489c7114534fed82ef2001dc85633b";
const refreshedBase = "e0660a39b05316eea211523f4e8157100ce25bb0";
const refreshedHead = "421d7787d21a133223c46d1d72677f0ab48f87fd";
const reviewParent = 46148977824;
const correctedParent = 46186595865;
const refreshedParent = 46265493273;
const refreshedCI = 46265855255;
const discoveryImageJob = 141355539463;
const request = {
  package: { name: "@faker-js/faker", version: "10.5.0" },
  reason: "native_ci_failure",
};
const workflowPath = ".github/workflows/factory-dependencies.yml";
const ciPath = ".github/workflows/factory-ci.yml";
const repo = { full_name: c.REPOSITORY };
const owner = { login: c.OWNER, id: c.OWNER_ID, type: "User" };
const actionBot = { login: c.BOT, id: c.BOT_ID, type: "Bot" };
const settings = {
  ...vars,
  FACTORY_AUTOMATION_ENABLED: "true",
  FACTORY_EVENT_PICKUP_ENABLED: "true",
  FACTORY_GITHUB_APP_CLIENT_ID: "Iv123456789",
  FACTORY_GITHUB_APP_SLUG: "factory-example",
  FACTORY_MAX_CODING_ATTEMPTS_PER_TICKET: "3",
  FACTORY_MAX_REVIEWS_PER_TICKET: "3",
  FACTORY_MAX_AUTOMATIC_RETRIES: "2",
  FACTORY_MAX_AI_SESSIONS_PER_TICKET: "5",
};
const config = policy.readConfig(settings);

const scheduled = (id, workflowSha = base) => ({
  ...context,
  runId: String(id),
  workflowSha,
  workflowRef: d.WORKFLOW,
  event: "schedule",
});

function fixture() {
  const first = scheduled(reviewParent);
  const f = {
    main: base,
    pr: {
      number,
      state: "open",
      draft: false,
      user: { login: "dependabot[bot]", type: "Bot", id: 49699333 },
      head: { sha: nativeHead, ref: "dependabot/npm_and_yarn/faker-js/faker-10.5.0", repo },
      base: { sha: base, ref: "main", repo },
    },
    wakes: c.emptyWakes(),
    runs: new Map(),
    jobs: new Map(),
  };
  f.api = {
    async request(method, path) {
      assert.equal(method, "GET");
      if (path === `${ROOT}/pulls/${number}`) return structuredClone(f.pr);
      if (path === `${ROOT}/git/ref/heads/main`) return { object: { sha: f.main } };
      if (path === `${ROOT}/compare/${f.pr.base.sha}...${f.pr.head.sha}?per_page=1`)
        return { behind_by: 0, merge_base_commit: { sha: f.pr.base.sha } };
      if (path === `${ROOT}/git/ref/heads/factory/state`) return { object: { sha: base } };
      if (path === `${ROOT}/git/ref/heads/factory/wakes`) return { object: { sha: base } };
      if (
        path.startsWith(`${ROOT}/contents/state.json?ref=`) ||
        path.startsWith(`${ROOT}/contents/wakes.json?ref=`)
      )
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(
            JSON.stringify(path.includes("state.json") ? f.state : f.wakes)
          ).toString("base64"),
        };
      if (path === `${ROOT}/actions/workflows/factory-dependencies.yml`)
        return { id: 91, path: workflowPath };
      if (path === `${ROOT}/actions/workflows/factory-ci.yml`) return { id: 92, path: ciPath };
      if (path === `${ROOT}/actions/workflows/factory-wake.yml`)
        return { id: 93, path: c.WORKFLOW };
      const match = /\/actions\/runs\/(\d+)(?:\/attempts\/1)?(\/jobs\?per_page=100)?$/.exec(path);
      if (match && f.runs.has(Number(match[1]))) {
        const id = Number(match[1]);
        return structuredClone(match[2] ? { jobs: f.jobs.get(id) } : f.runs.get(id));
      }
      throw Error(`Unexpected fixture request ${path}`);
    },
  };
  f.parent = (id, workflowSha = base) => {
    const row = {
      id,
      run_attempt: 1,
      workflow_id: 91,
      path: workflowPath,
      status: "completed",
      conclusion: "success",
      event: "schedule",
      head_branch: "main",
      head_sha: workflowSha,
      actor: owner,
      triggering_actor: owner,
      repository: repo,
      head_repository: repo,
    };
    f.runs.set(id, row);
    return row;
  };
  f.publish = (state, run, head, reason) => {
    const { state: reserved, grant } = dep.reserveDependencyCompatibility(
      state,
      number,
      run,
      config,
      {
        ...request,
        reason,
      }
    );
    const proof = { grantId: grant.id, originalHead: f.pr.head.sha, head, base };
    const intent = dep.beginDependencyCompatibilityPublish(reserved, number, run, config, proof);
    f.pr.head.sha = head;
    return dep.recordDependencyCompatibility(intent, number, run, config, proof);
  };
  f.saveCI = (
    state,
    passed,
    runId = passed ? 46149515838 : 46187024805,
    requestId = passed
      ? "41044d12-e67d-49a0-bde5-48cdaa7b9f5e"
      : "91dd3953-da47-4e93-85ee-498b29740c3e"
  ) => {
    const head = f.pr.head.sha;
    const conclusion = passed ? "success" : "failure";
    state.tickets[number].ci = { head, requestId, runId, passed };
    const run = {
      id: runId,
      run_attempt: 1,
      workflow_id: 92,
      path: ciPath,
      status: "completed",
      conclusion,
      event: "workflow_dispatch",
      display_title: `Factory CI / ${requestId}`,
      head_branch: f.pr.head.ref,
      head_sha: head,
      actor: actionBot,
      triggering_actor: actionBot,
      repository: repo,
      head_repository: repo,
    };
    f.runs.set(runId, run);
    const job = { run_id: runId, run_attempt: 1, head_sha: head, status: "completed", conclusion };
    f.jobs.set(runId, [
      { ...job, name: "verify" },
      {
        ...job,
        name: "app",
        steps: [
          {
            name: "Run yarn types && yarn lint && yarn test:unit:ci",
            status: "completed",
            conclusion,
          },
        ],
      },
    ]);
    return run;
  };
  const initial = dep.claimDependency(policy.emptyState(c.REPOSITORY), f.pr, first, config);
  const published = f.publish(initial, first, reviewedHead, "native_ci_failure");
  f.reviewCI = f.saveCI(published, true);
  const t = published.tickets[number];
  const attempt = t.dependency.attempts.at(-1);
  attempt.evidence = [
    { status: "ready", at: attempt.at, finishedAt: attempt.at, digest: "a".repeat(64) },
  ];
  t.status = "reviewing";
  t.reviews = 1;
  const grantId = "541ac440-eba4-4e9a-84d8-ff5e1e154831";
  published.grants[grantId] = {
    id: grantId,
    ticket: number,
    phase: "review",
    slot: "dependency",
    head: reviewedHead,
    runId: first.runId,
    runAttempt: first.runAttempt,
    status: "reserved",
    at: attempt.at,
  };
  f.state = policy.finish(published, grantId, { status: "blocked" });
  f.state.tickets[number].feedback = JSON.stringify({
    head: reviewedHead,
    verdict: "changes_requested",
    summary: "The Faker upgrade needs a regression test for deterministic seed generation.",
    findings: [
      { severity: "important", message: "Cover notifications when transactions have no likes." },
    ],
  });
  f.reviewParent = f.parent(reviewParent);
  f.correct = () => {
    const run = scheduled(correctedParent);
    const claim = dep.claimDependency(f.state, f.pr, run, config, new Date(), undefined, {
      compatibility: true,
    });
    const corrected = f.publish(claim, run, correctedHead, "review_blocked");
    const ci = f.saveCI(corrected, false);
    f.state = dep.finishPreparation(corrected, number, run);
    return { run, ci, parent: f.parent(correctedParent) };
  };
  return f;
}

function failedDiscoveryImage() {
  const f = fixture();
  f.correct();
  const run = scheduled(refreshedParent, refreshedBase);
  const recorded = dep.beginDependencyCompatibilityRefresh(f.state, number, run, config, {
    head: correctedHead,
    base: refreshedBase,
  });
  f.pr.head.sha = refreshedHead;
  f.pr.base.sha = f.main = refreshedBase;
  const adopted = dep.claimDependency(recorded, f.pr, run, config, new Date(), undefined, {
    refreshReceipt: { originalHead: correctedHead, head: refreshedHead, base: refreshedBase },
  });
  const ci = f.saveCI(adopted, false, refreshedCI, "808c0ce7-64d1-4f06-af9f-890f7543f16c");
  f.state = dep.finishPreparation(adopted, number, run);
  const producer = {
    ...f.parent(46265466567, refreshedBase),
    workflow_id: 93,
    path: c.WORKFLOW,
    event: "workflow_run",
  };
  f.runs.set(producer.id, producer);
  const receipt = c.createWake({
    signal: {
      kind: "dependency-compatibility-refresh",
      lane: "dependency",
      number,
      head: correctedHead,
      revision: refreshedBase,
      criteriaHash: d.criteria(number),
      sourceRun: "46264674867",
      sourceAttempt: 1,
      actor: { login: owner.login, id: owner.id },
    },
    producer: {
      runId: String(producer.id),
      runAttempt: 1,
      workflowSha: refreshedBase,
      actor: { login: owner.login, id: owner.id },
      event: producer.event,
    },
  });
  f.wakes.receipts[receipt.id] = {
    ...receipt,
    status: "bound",
    receiver: { runId: String(refreshedParent), runAttempt: 1, workflowSha: refreshedBase },
  };
  const parent = Object.assign(f.parent(refreshedParent, refreshedBase), {
    actor: actionBot,
    triggering_actor: actionBot,
    event: "workflow_dispatch",
    display_title: `Dependency maintenance / wake ${receipt.id}`,
  });
  const job = { run_id: ci.id, run_attempt: 1, head_sha: refreshedHead, status: "completed" };
  const step = (name, conclusion, number) => ({ name, conclusion, number, status: "completed" });
  f.jobs.set(ci.id, [
    {
      ...job,
      id: 141355539717,
      name: "app",
      conclusion: "success",
      steps: [step("Run yarn types && yarn lint && yarn test:unit:ci", "success", 9)],
    },
    {
      ...job,
      id: discoveryImageJob,
      name: "discovery_image",
      conclusion: "failure",
      steps: [
        step("Install the checksum-pinned secret scanner", "success", 4),
        step("Reject secrets in the complete tracked source snapshot", "success", 5),
        step("Smoke-test actual discovery image and browser login without AI", "failure", 6),
      ],
    },
    {
      ...job,
      id: 141357503163,
      name: "verify",
      conclusion: "failure",
      steps: [step("Require both test jobs to pass", "failure", 2)],
    },
  ]);
  f.logCalls = 0;
  f.log = stamp(transcript);
  f.api.token = "ci-log-fixture-token";
  f.api.fetch = async (target, options) => {
    const url = new URL(target);
    const location = "https://factorylogs.blob.core.windows.net/logs/ci-fixture";
    if (url.href === location) {
      assert.equal(new Headers(options.headers).has("authorization"), false);
      return new Response(f.log, { headers: { "content-type": "text/plain" } });
    }
    assert.equal(url.href, `https://api.github.com${ROOT}/actions/jobs/${discoveryImageJob}/logs`);
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer ci-log-fixture-token");
    f.logCalls++;
    return f.log === null ? new Response(null, { status: 404 }) : Response.redirect(location);
  };
  return { f, parent };
}

test("#232 can continue after a verified app unit failure in the refreshed discovery image", async () => {
  const { f, parent } = failedDiscoveryImage();
  const before = structuredClone(f.state);
  const signal = await findContinuation(f.api, f.state, parent, settings);
  assert.deepEqual(signal, {
    kind: "dependency-ci-continuation",
    lane: "dependency",
    number,
    head: refreshedHead,
    revision: refreshedBase,
    criteriaHash: d.criteria(number),
    sourceRun: String(refreshedParent),
    sourceAttempt: 1,
    actor: { login: actionBot.login, id: actionBot.id },
  });
  await verifyContinuation(f.api, signal, settings);
  const savedCI = before.tickets[number].ci;
  const verifiedCI = await verifyRepairCI(f.api, f.state.tickets[number]);
  assert.deepEqual(verifiedCI, { kind: signal.kind, ci: savedCI });
  assert.deepEqual(f.state, before);
  assert.equal(f.logCalls, 3);

  const resumed = dep.claimDependency(
    f.state,
    f.pr,
    scheduled(46270000000, refreshedBase),
    config,
    new Date(),
    undefined,
    { compatibility: true, verifiedCI }
  );
  const ticket = resumed.tickets[number];
  assert.equal(ticket.head, refreshedHead);
  assert.equal(ticket.dependency.attempts.at(-2).ci.runId, refreshedCI);
  assert.equal(ticket.ci, null);
  assert.equal(resumed.active.ticket, number);
  for (const key of ["coding", "reviews", "retries", "aiSessionLimit"])
    assert.equal(ticket[key], before.tickets[number][key]);
  assert.deepEqual(resumed.grants, before.grants);
});

test("#232 stays held if discovery-image failure evidence is unrelated or unavailable", async () => {
  const { f, parent } = failedDiscoveryImage();
  const image = f.jobs.get(refreshedCI)[1];
  const smoke = image.steps.at(-1);
  const original = smoke.name;
  smoke.name = "Set up job";
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  smoke.name = original;
  image.run_id = refreshedCI + 1;
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  image.run_id = refreshedCI;
  assert.equal(f.logCalls, 0);

  f.log = stamp(["Discovery baseline build failed; no model may start. Docker daemon unavailable"]);
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  f.log = null;
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  assert.equal(await verifyRepairCI(f.api, f.state.tickets[number]), undefined);
  assert.equal(f.state.active, null);
});

test("#232 review verdict wakes the exact original PR and still verifies after owned correction", async () => {
  const f = fixture();
  const signal = await findContinuation(f.api, f.state, f.reviewParent, settings);
  assert.deepEqual(signal, {
    kind: "dependency-review-continuation",
    lane: "dependency",
    number,
    head: reviewedHead,
    revision: base,
    criteriaHash: d.criteria(number),
    sourceRun: String(reviewParent),
    sourceAttempt: 1,
    actor: { login: c.OWNER, id: c.OWNER_ID },
  });
  await verifyContinuation(f.api, signal, settings);
  f.main = "1".repeat(40);
  await assert.rejects(() => verifyContinuation(f.api, signal, settings), c.StaleWakeSource);
  assert.equal(await findContinuation(f.api, f.state, f.reviewParent, settings), null);
  f.main = base;
  const { run } = f.correct();
  await assert.rejects(() => verifyContinuation(f.api, signal, settings), c.StaleWakeSource);
  await verifyContinuation(f.api, signal, settings, run);
  await assert.rejects(
    () => verifyContinuation(f.api, signal, settings, scheduled(10)),
    c.StaleWakeSource
  );
});

test("#232 correction uses the saved app failure instead of an unrelated PR run", async () => {
  const f = fixture();
  const { ci, parent } = f.correct();
  const signal = await findContinuation(f.api, f.state, parent, settings);
  assert.equal(signal.kind, "dependency-ci-continuation");
  assert.equal(signal.head, correctedHead);
  assert.equal(signal.sourceRun, String(correctedParent));
  await verifyContinuation(f.api, signal, settings);
  const ticket = f.state.tickets[number];
  assert.deepEqual(await verifyRepairCI(f.api, ticket), { kind: signal.kind, ci: ticket.ci });
  f.jobs.get(ci.id)[1].steps[0].name = "Set up job";
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  assert.equal(await verifyRepairCI(f.api, ticket), undefined);
  await assert.rejects(() => verifyContinuation(f.api, signal, settings));
});

test("transient CI proof applies only to GitHub-confirmed infrastructure failures", async () => {
  const f = fixture();
  const { ci, parent } = f.correct();
  for (const conclusion of ["startup_failure", "timed_out", "cancelled", "failure"]) {
    ci.conclusion = conclusion;
    f.jobs.get(ci.id)[1].steps[0].name = "Set up job";
    const signal = await findContinuation(f.api, f.state, parent, settings);
    assert.equal(
      signal?.kind,
      ["startup_failure", "timed_out"].includes(conclusion) ? "dependency-ci-retry" : undefined
    );
    const ticket = f.state.tickets[number];
    assert.deepEqual(
      await verifyRepairCI(f.api, ticket),
      signal ? { kind: signal.kind, ci: ticket.ci } : undefined
    );
    if (signal) await verifyContinuation(f.api, signal, settings);
  }
});

test("#232 bot-completed review requires a retained authenticated receiver binding", async () => {
  const f = fixture();
  const producer = {
    ...f.reviewParent,
    id: 46148977111,
    workflow_id: 93,
    path: c.WORKFLOW,
    event: "workflow_run",
  };
  f.runs.set(producer.id, producer);
  const receipt = c.createWake({
    signal: {
      kind: "dependency-failed-ci",
      lane: "dependency",
      number,
      head: nativeHead,
      revision: base,
      criteriaHash: d.criteria(number),
      sourceRun: "46139647441",
      sourceAttempt: 1,
      actor: { login: f.pr.user.login, id: f.pr.user.id },
    },
    producer: {
      runId: String(producer.id),
      runAttempt: 1,
      workflowSha: base,
      actor: { login: owner.login, id: owner.id },
      event: producer.event,
    },
  });
  Object.assign(f.reviewParent, {
    actor: actionBot,
    triggering_actor: actionBot,
    event: "workflow_dispatch",
    display_title: `Dependency maintenance / wake ${receipt.id}`,
  });
  assert.equal(await findContinuation(f.api, f.state, f.reviewParent, settings), null);
  f.wakes.receipts[receipt.id] = {
    ...receipt,
    status: "bound",
    receiver: {
      runId: String(reviewParent),
      runAttempt: 1,
      workflowSha: base,
    },
  };
  const signal = await findContinuation(f.api, f.state, f.reviewParent, settings);
  assert.deepEqual(signal.actor, { login: c.BOT, id: c.BOT_ID });
  await verifyContinuation(f.api, signal, settings);
  producer.head_sha = "1".repeat(40);
  await assert.rejects(() => verifyContinuation(f.api, signal, settings), /producer identity/i);
});

test("a rerun of the same CI ID cannot turn interrupted jobs into new recovery evidence", async () => {
  const f = fixture();
  const { ci, parent } = f.correct();
  ci.conclusion = "startup_failure";
  const signal = await findContinuation(f.api, f.state, parent, settings);
  assert.equal(signal.kind, "dependency-ci-retry");
  ci.run_attempt = 2;
  assert.equal(await findContinuation(f.api, f.state, parent, settings), null);
  await assert.rejects(() => verifyContinuation(f.api, signal, settings), c.StaleWakeSource);
});

test("review proof rejects unsupported verdicts, untrusted causes and spent budgets", async () => {
  const f = fixture();
  const t = f.state.tickets[number];
  const feedback = t.feedback;
  t.feedback = JSON.stringify({ ...JSON.parse(feedback), findings: [] });
  assert.equal(await findContinuation(f.api, f.state, f.reviewParent, settings), null);
  t.feedback = feedback;
  f.reviewParent.triggering_actor = actionBot;
  assert.equal(await findContinuation(f.api, f.state, f.reviewParent, settings), null);
  f.reviewParent.triggering_actor = owner;
  assert.equal(
    await findContinuation(f.api, f.state, f.reviewParent, {
      ...settings,
      FACTORY_MAX_CODING_ATTEMPTS_PER_TICKET: "1",
    }),
    null
  );
});
