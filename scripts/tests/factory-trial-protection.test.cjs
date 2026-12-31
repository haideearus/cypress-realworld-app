const assert = require("node:assert/strict");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const { STAGE_WORKFLOW, stageTag, runTitle } = require("../factory/stage-dispatch-contract.cjs");
const {
  WORKFLOW,
  companionId,
  receiverIdentity,
  runName,
} = require("../factory/metered-completion-contract.cjs");
const { approveTrialJob, trialRoles, trialCandidates } = require("../factory/trial-protection.cjs");
const { approveWaitingProtection } = require("../factory/pr-protection-poll.cjs");
const { parseObservationTrialPolicy } = require("../factory/observation-trial-policy.cjs");
const { trialRulesetId, trialRulesetRevision } = require("../factory/trial-tag-ruleset.cjs");

const head = "a".repeat(40);
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const date = "2026-12-02T10:00:00.000Z";
const costDeadline = Date.parse("2026-12-02T10:01:00.000Z");
const trialPolicy = JSON.stringify({
  version: 1,
  repositoryId: String(repo.id),
  controllerSha: head,
  releaseSha: head,
  fingerprints: ["1".repeat(64), "2".repeat(64)],
  startsAt: date,
  expiresAt: "2026-12-02T10:02:00.000Z",
});
const grantId = "trial-triage";
const completionId = companionId(grantId);
const lifecycleId = "lc-" + "c".repeat(64);
const tag = stageTag(head);
const jobSpec = (key) => ({ key, timeoutMinutes: 2, cleanupMs: 300999, recordsTokens: false });

function fixture(role) {
  const isComplete = role === "trial-complete";
  const stage = {
    workflowId: "51",
    workflowBlob: "b".repeat(40),
    repositoryId: String(repo.id),
    actorId: String(bot.id),
    nonce: "d".repeat(64),
    requestedAt: date,
  };
  const completion = {
    ...stage,
    workflowId: "52",
    workflowBlob: "e".repeat(40),
    nonce: "f".repeat(64),
  };
  const marked = isComplete ? completion : stage;
  const runId = isComplete ? "92" : "91";
  const runPath = ROOT + "/actions/runs/" + runId;
  const expected = { workflowPath: STAGE_WORKFLOW, workflowSha: head, head, requestKey: grantId };
  const grants = {
    [grantId]: {
      phase: "triage",
      status: "reserved",
      runnerMs: 841998,
      identity: expected,
      run: { ...expected, runId: "91", runAttempt: 1 },
    },
    [completionId]: {
      phase: "completion",
      status: "reserved",
      runnerMs: 420999,
      identity: receiverIdentity(expected),
      run: null,
    },
  };
  if (isComplete)
    grants[completionId].run = { ...grants[completionId].identity, runId, runAttempt: 1 };
  const profile = {
    scope: "observation-trial",
    jobs: { triage: [jobSpec("stage"), jobSpec("observe")], completion: [jobSpec("complete")] },
  };
  const lifecycle = {
    id: lifecycleId,
    head,
    kind: "ticket",
    status: "running",
    phase: "triage",
    observationTrial: trialPolicy,
    policyId: c.hash(profile),
    runnerBudget: { profile, grants },
  };
  const owner = { lifecycleId, grantId, runId: "91", runAttempt: 1, dispatch: stage };
  const entry = {
    lifecycleId,
    stageGrantId: grantId,
    grantId: completionId,
    dispatch: isComplete ? completion : null,
  };
  const snapshot = {
    legacy: false,
    ref: "one",
    state: { stopped: false, activeTickets: { [lifecycleId]: owner }, meteredCompletion: entry },
  };
  const claimed = new Map(),
    posts = [];
  const behavior = { verified: true, terminal: true, now: Date.parse(date), witness: true };
  let commits = 0;
  const store = {
    read: async () => ({ ...snapshot }),
    now: () => behavior.now,
    load: async () => ({ lifecycle }),
    async readJson(path, _ref, digest) {
      if (!claimed.has(path)) throw Object.assign(Error(), { status: 404 });
      if (digest) assert.equal(c.hash(claimed.get(path)), digest);
      return JSON.parse(claimed.get(path));
    },
    async save(_state, records, parent, { beforeRef } = {}) {
      if (beforeRef) await beforeRef();
      assert.equal(parent, snapshot.ref);
      for (const [path, content] of Object.entries(records)) claimed.set(path, content);
      snapshot.ref = String(++commits);
      return snapshot.ref;
    },
  };
  const path = isComplete ? WORKFLOW : STAGE_WORKFLOW;
  const rawRun = {
    id: Number(runId),
    run_attempt: 1,
    workflow_id: Number(marked.workflowId),
    path,
    event: "workflow_dispatch",
    created_at: date,
    head_sha: head,
    head_branch: tag,
    repository: repo,
    head_repository: repo,
    actor: bot,
    triggering_actor: bot,
    display_title: isComplete ? runName(marked.nonce) : runTitle(marked.nonce),
    status: role === "trial-observe" ? "in_progress" : "waiting",
    conclusion: null,
  };
  const spec = trialRoles[role];
  const env = spec.environment;
  const job = {
    name: spec.job,
    id: 19,
    run_id: Number(runId),
    run_attempt: 1,
    head_sha: head,
    status: "waiting",
    conclusion: null,
    completed_at: null,
    runner_id: 0,
    runner_group_id: 0,
    runner_name: "",
    runner_group_name: "",
    steps: [],
    labels: ["ubuntu-latest"],
  };
  const deployment = {
    id: 22,
    sha: head,
    environment: env,
    task: "deploy",
    created_at: date,
    creator: bot,
    url: "https://api.github.com" + ROOT + "/deployments/22",
    performed_via_github_app: null,
  };
  const jobUrl = "https://github.com/" + repo.full_name + "/actions/runs/" + runId + "/job/19";
  const status = {
    id: 23,
    deployment_url: deployment.url,
    environment: env,
    creator: bot,
    performed_via_github_app: null,
    log_url: jobUrl,
    target_url: jobUrl,
    created_at: date,
    updated_at: date,
    state: "waiting",
  };
  const endpoints = {
    [ROOT]: repo,
    [ROOT + "/branches/main"]: { name: "main", protected: true, commit: { sha: head } },
    [ROOT + "/git/ref/tags/" + tag]: {
      ref: "refs/tags/" + tag,
      object: { type: "commit", sha: head },
    },
    [ROOT + "/rulesets/" + trialRulesetId]: {
      ...structuredClone(trialRulesetRevision),
      bypass_actors: [],
    },
    [ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE"]: {
      name: "FACTORY_LIFECYCLE_MODE",
      value: "runner-time",
    },
    [ROOT + "/actions/variables/FACTORY_OBSERVATION_TRIAL_POLICY"]: {
      name: "FACTORY_OBSERVATION_TRIAL_POLICY",
      value: trialPolicy,
    },
    [ROOT + "/actions/variables/FACTORY_METERED_COMPLETION"]: {
      name: "FACTORY_METERED_COMPLETION",
      value: "reserved",
    },
    [ROOT + "/actions/variables/FACTORY_METERED_COMPLETION_ACTOR_ID"]: {
      name: "FACTORY_METERED_COMPLETION_ACTOR_ID",
      value: String(bot.id),
    },
    [ROOT + "/actions/workflows/" + marked.workflowId]: {
      id: Number(marked.workflowId),
      path,
      state: "active",
    },
    [ROOT + "/contents/" + path + "?ref=" + head]: { type: "file", path, sha: marked.workflowBlob },
    [runPath]: rawRun,
    [runPath + "/attempts/1"]: rawRun,
    [runPath + "/attempts/1/jobs?per_page=100"]: { total_count: 1, jobs: [job] },
    [runPath + "/pending_deployments"]: [
      {
        environment: {
          name: env,
          id: spec.id,
          url: "https://api.github.com" + ROOT + "/environments/" + env,
        },
      },
    ],
    [ROOT + "/deployments?sha=" + head + "&environment=" + env + "&per_page=100"]: [deployment],
    [ROOT + "/deployments/22/statuses?per_page=100"]: [status],
    [ROOT + "/environments/" + env]: { id: spec.id, name: env, can_admins_bypass: false },
    [ROOT + "/environments/" + env + "/deployment_protection_rules"]: {
      total_count: 1,
      custom_deployment_protection_rules: [
        { id: spec.ruleId, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } },
      ],
    },
  };
  const api = {
    async request(method, key) {
      assert.equal(method, "GET");
      assert.ok(Object.hasOwn(endpoints, key), key);
      return structuredClone(endpoints[key]);
    },
    async readPage(key) {
      return { value: await this.request("GET", key), link: null };
    },
  };
  const input = {
    api,
    store,
    runId,
    role,
    approveWaitingProtection,
    requestApproval: async (...args) => posts.push(args),
    witness: {
      version: 1,
      evidenceRunId: "99",
      deploymentCreator: bot,
      deploymentApp: null,
      statusCreator: bot,
    },
    workerFor: () => ({ ...stage, rulesetId: trialRulesetId, jobs: profile.jobs.triage }),
    completionFor: () => ({
      workflowId: completion.workflowId,
      workflowBlob: completion.workflowBlob,
      repositoryId: completion.repositoryId,
      actorId: completion.actorId,
      rulesetId: trialRulesetId,
      policyId: lifecycle.policyId,
    }),
    verifyTrialChild: async () => behavior.verified,
    trialGate: {
      deadlineFor: ({ head: sha, trialPolicyDigest }, now) =>
        sha === head &&
        trialPolicyDigest === parseObservationTrialPolicy(trialPolicy).digest &&
        now < costDeadline
          ? costDeadline
          : null,
      verify: async () => behavior.verified,
    },
    readTerminal: async () => ({ ok: behavior.terminal, evidence: behavior.terminal ? {} : null }),
    readCompletionArm: async () =>
      behavior.witness
        ? {
            trialPolicyDigest: parseObservationTrialPolicy(trialPolicy).digest,
            deadlineAt: "2026-12-02T10:01:00.000Z",
          }
        : null,
  };
  return {
    input,
    behavior,
    snapshot,
    lifecycle,
    claimed,
    posts,
    deployment,
    status,
    rawRun,
    job,
    endpoints,
  };
}

function assertDelivery(f, status) {
  const pending = [...f.claimed].find(([path]) => path.endsWith("-delivery.json"));
  assert.ok(pending);
  const [deliveryPath, content] = pending;
  const claimPath = deliveryPath.replace(/-delivery\.json$/, ".json");
  assert.equal(f.claimed.size, 2);
  const record = JSON.parse(content);
  assert.equal(record.status, status);
  assert.equal(record.claimDigest, c.hash(f.claimed.get(claimPath)));
}

for (const role of ["trial-stage", "trial-observe", "trial-complete"]) {
  test(role + " never allocates a runner from the scoped ruleset response", async () => {
    const f = fixture(role);
    delete f.endpoints[ROOT + "/rulesets/" + trialRulesetId].bypass_actors;
    assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
    assert.equal(f.claimed.size, 0);
    assert.equal(f.posts.length, 0);
  });

  test(role + " approves an exact, pre-funded waiting job only once", async () => {
    const f = fixture(role);
    assert.equal((await approveTrialJob({ ...f.input, inspectOnly: true })).code, "READY");
    assert.equal(f.claimed.size, 0);
    assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
    assertDelivery(f, "sending");
    assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
    assert.equal(f.posts.length, 1);
  });
}

function makeOrdinary(role = "trial-stage") {
  const f = fixture(role);
  const { lifecycle, endpoints } = f;
  delete lifecycle.observationTrial;
  Object.assign(lifecycle, { sourceKey: "issue:44", issue: 44, legacy: null });
  const { profile } = lifecycle.runnerBudget;
  delete profile.scope;
  profile.firstMainReserveMs = 4743996;
  lifecycle.policyId = c.hash(profile);
  f.snapshot.state.mutations = { ["ordinary-admit:" + c.hash("issue:44")]: true };
  f.input.store.selectRunnerProfile = () => ({ ok: true, profile, digest: lifecycle.policyId });
  for (const [name, value] of Object.entries({
    FACTORY_ORDINARY_PILOT_ISSUE: "44",
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_AUTOMERGE_ENABLED: "true",
    FACTORY_OBSERVATION_TRIAL_POLICY: "",
  }))
    endpoints[ROOT + "/actions/variables/" + name] = { name, value };
  f.input.ordinaryCostDeadline = (time) => (time < costDeadline ? costDeadline : null);
  return f;
}

function withHistory(role, count = 12) {
  const f = makeOrdinary(role);
  const path = Object.keys(f.endpoints).find((key) => key.includes("/deployments?sha="));
  const rows = f.endpoints[path];
  const older = new Date(Date.parse(date) - 1000).toISOString();
  for (let i = 0; i < count; ++i) {
    const id = 100 + i;
    rows.push({
      ...f.deployment,
      id,
      url: "https://api.github.com" + ROOT + "/deployments/" + id,
      created_at: older,
    });
  }
  return { ...f, rows };
}

test("the thirteenth deployment on a controller still needs only the current job's history", async () => {
  for (const role of ["trial-complete", "trial-stage", "trial-observe"]) {
    const f = withHistory(role, role === "trial-observe" ? 99 : 12);
    f.rows.reverse();
    const requested = [];
    const read = f.input.api.readPage.bind(f.input.api);
    f.input.api.readPage = async (path) => {
      if (path.includes("/statuses?")) requested.push(path);
      return read(path);
    };
    const result = await approveTrialJob({ ...f.input, inspectOnly: true });
    assert.equal(result.code, "READY", role);
    assert.deepEqual(requested, [ROOT + "/deployments/22/statuses?per_page=100"]);
    assert.equal(f.claimed.size, 0);
    assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
    assert.equal(f.posts.length, 1);
    assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
  }
});

function firstAttempt(f, offsetMs) {
  const attempt = { ...f.rawRun, created_at: new Date(Date.parse(date) + offsetMs).toISOString() };
  f.endpoints[ROOT + "/actions/runs/" + f.input.runId + "/attempts/1"] = attempt;
  return attempt;
}

test("GitHub can create attempt 1 a second later than its run", async () => {
  for (const role of ["trial-complete", "trial-stage", "trial-observe"]) {
    for (const count of [0, 12]) {
      const f = withHistory(role, count);
      f.behavior.now += 3000;
      f.rawRun.created_at = date.replace(".000Z", "Z");
      firstAttempt(f, 1000);
      f.deployment.created_at =
        f.status.created_at =
        f.status.updated_at =
          new Date(Date.parse(date) + 2000).toISOString();
      assert.equal((await approveTrialJob(f.input)).code, "APPROVED", role);
      assert.equal(f.posts.length, 1);
    }
  }
});

test("run binding rejects invalid timestamps, malformed history and ambiguous same-second routes", async () => {
  for (const change of [
    (f) => {
      firstAttempt(f, 1000);
    },
    (f) => {
      f.behavior.now += 3000;
      firstAttempt(f, -1000);
    },
    (f) => {
      firstAttempt(f, 0).created_at = "2026-12-02 10:00:00Z";
    },
    (f) => {
      f.rawRun.created_at = "2026-12-02 10:00:00Z";
    },
    (f) => {
      f.rows[1].created_at = "yesterday";
    },
    (f) => {
      f.rows[1].id = f.rows[2].id;
      f.rows[1].url = f.rows[2].url;
    },
    (f) => {
      f.rows[1].creator = { ...bot, id: 8 };
    },
    (f) => {
      f.rows[1].sha = "f".repeat(40);
    },
    (f) => {
      f.deployment.created_at = f.rows[1].created_at;
    },
    (f) => {
      for (const row of f.rows) row.created_at = date;
    },
    (f) => {
      f.rows[1].created_at = date;
      f.endpoints[ROOT + "/deployments/100/statuses?per_page=100"] = [
        { ...f.status, id: 42, deployment_url: f.rows[1].url },
      ];
    },
  ]) {
    const f = withHistory("trial-complete");
    change(f);
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED", change.toString());
    assert.equal(f.claimed.size, 0);
    assert.equal(f.posts.length, 0);
  }
});

test("incomplete or oversized deployment pages hold before spending a reservation", async () => {
  for (const overflow of [false, true]) {
    const f = withHistory("trial-complete", overflow ? 100 : 12);
    const read = f.input.api.readPage.bind(f.input.api);
    f.input.api.readPage = async (path) => {
      const page = await read(path);
      if (!overflow && path.includes("/deployments?")) page.link = '<next>; rel="next"';
      return page;
    };
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
    assert.equal(f.claimed.size, 0);
    assert.equal(f.posts.length, 0);
  }
});

test("a later attempt time cannot discard an ambiguous route at the run time", async () => {
  const f = withHistory("trial-complete");
  f.behavior.now += 3000;
  firstAttempt(f, 1000);
  f.deployment.created_at =
    f.status.created_at =
    f.status.updated_at =
      new Date(Date.parse(date) + 2000).toISOString();
  f.rows[1].created_at = date;
  f.endpoints[ROOT + "/deployments/100/statuses?per_page=100"] = [
    { ...f.status, id: 42, deployment_url: f.rows[1].url },
  ];
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_PROVIDER_PROOF");
  assert.equal(f.claimed.size, 0);
  assert.equal(f.posts.length, 0);
});

test("the run time and first attempt time must each remain stable through approval", async () => {
  for (const change of ["run", "attempt"]) {
    const f = makeOrdinary("trial-complete");
    f.behavior.now += 6000;
    const attempt = firstAttempt(f, 2000);
    f.deployment.created_at =
      f.status.created_at =
      f.status.updated_at =
        new Date(Date.parse(date) + 5000).toISOString();
    const original = f.input.store.save;
    f.input.store.save = async (...args) => {
      const ref = await original(...args);
      const target = change === "run" ? f.rawRun : attempt;
      target.created_at = new Date(Date.parse(date) + 1000).toISOString();
      return ref;
    };
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
    assert.ok(f.claimed.size > 0);
    assert.equal(f.posts.length, 0);
  }
});

async function interruptApproval(f) {
  const result = await approveTrialJob({
    ...f.input,
    approveWaitingProtection(args) {
      return approveWaitingProtection({
        ...args,
        async claim(proof) {
          assert.equal(await args.claim(proof), true);
          throw Error("interrupted before attempting approval");
        },
      });
    },
  });
  assert.equal(result.code, "HOLD_TRIAL_EVIDENCE");
  assert.equal(f.posts.length, 0);
  assertDelivery(f, "pending");
}

test("an interrupted claim resumes while the original protected job is still waiting", async () => {
  const f = makeOrdinary();
  await interruptApproval(f);
  assert.equal((await approveTrialJob({ ...f.input, inspectOnly: true })).code, "READY");
  assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
  assert.equal(f.posts.length, 1);
});

test("racing recoveries issue one callback for an interrupted approval", async () => {
  const f = makeOrdinary();
  await interruptApproval(f);
  const results = await Promise.all([approveTrialJob(f.input), approveTrialJob(f.input)]);
  assert.equal(results.filter(({ code }) => code === "APPROVED").length, 1);
  assert.equal(f.posts.length, 1);
  assertDelivery(f, "sending");
});

test("an interrupted approval stays held when the waiting status changes", async () => {
  const f = makeOrdinary();
  await interruptApproval(f);
  f.status.id++;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
  assert.equal(f.posts.length, 0);
  assertDelivery(f, "pending");
});

test("an ambiguous approval response remains held and cannot send a second callback", async () => {
  const f = makeOrdinary();
  const result = await approveTrialJob({
    ...f.input,
    async requestApproval(...args) {
      f.posts.push(args);
      throw Error("callback acknowledgment unavailable");
    },
  });
  assert.equal(result.code, "HOLD_TRIAL_EVIDENCE");
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
  assert.equal(f.posts.length, 1);
});

test("a Stop committed while recording delivery prevents the approval callback", async () => {
  const f = makeOrdinary();
  await interruptApproval(f);
  const save = f.input.store.save;
  f.input.store.save = async (...args) => {
    const ref = await save(...args);
    f.snapshot.state.stopped = true;
    f.snapshot.ref = "operator-stop";
    return ref;
  };
  assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal(f.posts.length, 0);
});

for (const role of ["trial-stage", "trial-observe"]) {
  test(role + " can use the exact reviewed ruleset when the ordinary App cannot see bypass actors", async () => {
    const f = makeOrdinary(role);
    delete f.endpoints[ROOT + "/rulesets/" + trialRulesetId].bypass_actors;
    assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
    assert.equal(f.posts.length, 1);
  });
}

test("the ordinary App holds on an unreviewed ruleset revision or an explicit bypass actor", async () => {
  const path = ROOT + "/rulesets/" + trialRulesetId;
  const changed = makeOrdinary();
  delete changed.endpoints[path].bypass_actors;
  changed.endpoints[path].updated_at = "2026-12-02T16:01:52.847Z";
  const bypass = makeOrdinary();
  bypass.endpoints[path].bypass_actors = [{ actor_id: 1 }];
  for (const f of [changed, bypass]) {
    assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
    assert.equal(f.claimed.size, 0);
    assert.equal(f.posts.length, 0);
  }
});

test("the ordinary trial gate approves only the exact pinned issue before the zero-cost deadline", async (t) => {
  const f = makeOrdinary();
  assert.deepEqual(await trialCandidates(f.input.store, f.snapshot), [
    { runId: "91", roles: ["trial-stage", "trial-observe"] },
  ]);
  assert.equal((await approveTrialJob({ ...f.input, inspectOnly: true })).code, "READY");
  assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal(f.posts.length, 1);
  const changed = makeOrdinary();
  changed.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "45";
  assert.equal((await approveTrialJob(changed.input)).code, "HOLD_TRIAL_RESERVATION");
  assert.equal(changed.posts.length, 0);
  const expired = makeOrdinary();
  expired.behavior.now = costDeadline;
  assert.equal((await approveTrialJob(expired.input)).code, "HOLD_TRIAL_RESERVATION");
  assert.equal(expired.posts.length, 0);

  const makeHeld = () => {
    const held = makeOrdinary();
    const profile = held.lifecycle.runnerBudget.profile;
    profile.jobs.code = profile.jobs.triage;
    held.lifecycle.phase = "code";
    held.lifecycle.reason = "PILOT_CODE_CONTINUATION";
    held.lifecycle.runnerBudget.grants[grantId].phase = "code";
    held.lifecycle.policyId = c.hash(profile);
    return held;
  };
  const held = makeHeld();
  t.mock.method(require("../factory/runtime-authority.cjs"), "installedRoleCapability", () => ({ version: 2 }));
  const proof = t.mock.method(require("../factory/pilot-stage.cjs"), "firstPassStage", () => null);
  assert.equal((await approveTrialJob(held.input)).code, "HOLD_TRIAL_RESERVATION");
  assert.equal(proof.mock.callCount(), 1);
  assert.equal(held.posts.length, 0);

  const late = makeHeld();
  const deadline = costDeadline - 1000;
  proof.mock.mockImplementation(() => ({ scope: { expiresAt: new Date(deadline).toISOString() } }));
  const readJson = late.input.store.readJson;
  late.input.store.readJson = async (path, ref, digest) => {
    const stored = await readJson(path, ref, digest);
    if (digest) late.behavior.now = deadline;
    return stored;
  };
  assert.notEqual((await approveTrialJob(late.input)).code, "APPROVED");
  assertDelivery(late, "pending");
  assert.equal(late.posts.length, 0);
});

for (const role of ["trial-stage", "trial-observe"]) {
  test(role + " needs a current cost receipt before opening the approval credential", async () => {
    for (const missing of [false, true]) {
      const f = fixture(role);
      if (missing) delete f.input.trialGate;
      else f.behavior.now = costDeadline;
      let opened = 0;
      f.input.approveWaitingProtection = (input) =>
        approveWaitingProtection({
          ...input,
          async claim(proof) {
            if (!(await input.claimAvailable(proof))) return false;
            opened++;
            return input.claim(proof);
          },
        });
      assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
      assert.equal(opened, 0);
      assert.equal(f.claimed.size, 0);
      assert.equal(f.posts.length, 0);
    }
  });

  test(role + " checks cost expiry after rereading the committed claim", async () => {
    const f = fixture(role);
    const readJson = f.input.store.readJson;
    f.input.store.readJson = async (path, ref, digest) => {
      const row = await readJson(path, ref, digest);
      if (digest) f.behavior.now = costDeadline;
      return row;
    };
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
    assertDelivery(f, "pending");
    assert.equal(f.posts.length, 0);
  });

  test(
    role + " does not open the approval credential if claim availability crosses the deadline",
    async () => {
      const f = fixture(role);
      const readJson = f.input.store.readJson;
      f.input.store.readJson = async (...args) => {
        try {
          return await readJson(...args);
        } catch (error) {
          if (error.status === 404) f.behavior.now = costDeadline;
          throw error;
        }
      };
      f.input.approveWaitingProtection = (input) =>
        approveWaitingProtection({
          ...input,
          async claim(proof) {
            if (!(await input.claimAvailable(proof))) return false;
            assert.fail("App credential must remain untouched after the cost cutoff");
          },
        });
      assert.equal((await approveTrialJob(f.input)).code, "HOLD_RESERVATION");
      assert.equal(f.claimed.size, 0);
      assert.equal(f.posts.length, 0);
    }
  );
}

test("the operator requires its scoped cost setting for trial stage and observe approvals", async () => {
  const { decideProtection } = require("../factory/pr-protection-host.cjs");
  for (const role of ["trial-stage", "trial-observe"]) {
    const f = fixture(role);
    const result = await decideProtection({
      ...f.input,
      mode: "approve",
      env: { FACTORY_OBSERVATION_TRIAL_POLICY: trialPolicy },
      openApproval: () => assert.fail("App credential needs an explicit scoped cost receipt"),
    });
    assert.equal(result.code, "HOLD_COST_CONFIGURATION");
    assert.equal(f.claimed.size, 0);
  }
});

test("identity evidence, owner stop, an allocated runner and mismatched status creator hold", async () => {
  const f = fixture("trial-stage");
  assert.equal(
    (await approveTrialJob({ ...f.input, witness: null })).code,
    "HOLD_TRIAL_PROVIDER_IDENTITY"
  );
  f.snapshot.state.stopped = true;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
  f.snapshot.state.stopped = false;
  f.job.runner_id = 44;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_PROVIDER_PROOF");
  f.job.runner_id = 0;
  f.status.creator = { ...bot, id: 42 };
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_PROVIDER_PROOF");
  f.status.creator = bot;
  delete f.deployment.performed_via_github_app;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_PROVIDER_PROOF");
  assert.equal(f.claimed.size, 0);
});

test("completion waits for the exact terminal triage owner and a bound completion run", async () => {
  const f = fixture("trial-complete");
  f.behavior.terminal = false;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
  f.behavior.terminal = true;
  f.lifecycle.runnerBudget.grants[completionId].run = null;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
  assert.equal(f.claimed.size, 0);
});

test("a bound completion can account for terminal work after main advances", async () => {
  const f = fixture("trial-complete");
  const lookup = f.input.completionFor;
  f.input.completionFor = (lifecycle, dispatch) => {
    assert.deepEqual(dispatch, f.snapshot.state.meteredCompletion.dispatch);
    return lookup(lifecycle);
  };
  f.endpoints[ROOT + "/branches/main"].commit.sha = "3".repeat(40);
  assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
});

test("a completion with withdrawn immutable tag protection stays off the runner", async () => {
  const f = fixture("trial-complete");
  f.endpoints[ROOT + "/rulesets/" + trialRulesetId].enforcement = "disabled";
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
  assert.equal(f.claimed.size, 0);
});

test("a waiting completion needs the exact arm receipt and cannot receive a runner after its cost deadline", async () => {
  const f = fixture("trial-complete");
  f.behavior.witness = false;
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_TRIAL_RESERVATION");
  f.behavior.witness = true;
  const readJson = f.input.store.readJson;
  f.input.store.readJson = async (path, ref, digest) => {
    const row = await readJson(path, ref, digest);
    if (digest) f.behavior.now = Date.parse("2026-12-02T10:01:00.000Z");
    return row;
  };
  assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal(f.posts.length, 0);
});

test("stopping after the approval claim keeps the bound completion off the runner", async () => {
  const f = fixture("trial-complete");
  const save = f.input.store.save;
  f.input.store.save = async (...args) => {
    await save(...args);
    f.snapshot.state.stopped = true;
  };
  assert.equal((await approveTrialJob(f.input)).code, "HOLD_PROVIDER_PROOF");
  assert.equal(f.posts.length, 0);
  assertDelivery(f, "pending");
});

test("the watcher reads only the trial's bound run ids and prevents approvals after stop", async () => {
  const f = fixture("trial-complete");
  assert.deepEqual(await trialCandidates(f.input.store, f.snapshot), [
    { runId: "91", roles: ["trial-stage", "trial-observe"] },
    { runId: "92", roles: ["trial-complete"] },
  ]);
  f.endpoints[ROOT + "/actions/runs/91/pending_deployments"] = [];
  const { scanOnce } = require("../factory/pr-protection-scan.cjs");
  const scan = await scanOnce({
    store: f.input.store,
    api: f.input.api,
    decide: async ({ role }) => ({ status: 204, code: role }),
  });
  assert.deepEqual(scan.decisions, [
    { runId: "92", role: "trial-complete", status: 204, code: "trial-complete" },
  ]);
  const { decideProtection } = require("../factory/pr-protection-host.cjs");
  f.snapshot.state.stopped = true;
  assert.deepEqual(await trialCandidates(f.input.store, f.snapshot), []);
  assert.equal(
    (await scanOnce({ store: f.input.store, api: f.input.api })).code,
    "FACTORY_STOPPED"
  );
  const blocked = await decideProtection({
    ...f.input,
    mode: "approve",
    openApproval: () =>
      assert.fail("App credential must remain untouched until evidence is installed"),
  });
  assert.equal(blocked.code, "FACTORY_STOPPED");
});

// #418. The first job was cancelled before a runner started. Only the new
// accounting reservation can be approved. The coding owner does not change.
function completionRetry(attempt = 2, scoped = false) {
  const f = scoped ? fixture("trial-complete") : makeOrdinary("trial-complete");
  const { grants } = f.lifecycle.runnerBudget;
  const entry = f.snapshot.state.meteredCompletion;
  const current = structuredClone(grants[completionId]);
  for (let n = 1; n < attempt; ++n) {
    const key = companionId(grantId, n);
    const identity = { ...current.identity, requestKey: key };
    grants[key] = {
      ...current, identity, status: "settled", terminalDigest: c.hash(["terminal", n]),
      run: { ...identity, runId: String(800 + n), runAttempt: 1 },
      actualRunnerMs: 0, terminalModelJobIds: [], tokenCoverage: "not-applicable",
    };
  }
  entry.attempt = attempt;
  entry.grantId = companionId(grantId, attempt);
  current.run.requestKey = current.identity.requestKey = entry.grantId;
  grants[entry.grantId] = current;
  return { ...f, current, entry, grants, first: grants[completionId] };
}

test("#418 approves just the bound completion retry after a cancelled receiver", async () => {
  for (const n of [2, 3]) {
    const f = completionRetry(n);
    const prior = c.hash(f.lifecycle);
    assert.equal((await approveTrialJob(f.input)).code, "APPROVED");
    assert.equal(f.posts.length, 1);
    assert.equal(c.hash(f.lifecycle), prior);
    const claim = [...f.claimed].find(([name]) => !name.endsWith("-delivery.json"));
    assert.equal(JSON.parse(claim[1]).grantId, f.entry.grantId);
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
    assert.equal(f.posts.length, 1);
  }
});

// A receiver can fail after stage-timing is durable but before stage-release.
// Build a real metered lifecycle so the retry has to replay that exact timing.
function interruptedTriage() {
  const f = completionRetry();
  const res = require("../factory/resource-policy.cjs");
  const { lifecycle } = require("./helpers/lifecycle-fixture.cjs");
  const selected = res.selectProfile("ticket");
  let l = res.initializeRunnerBudget({ ...lifecycle("issue:44"), phase: "triage" }, selected.profile);
  l.status = "running";
  const record = (key, completed) => {
    const { phase, identity, run } = f.grants[key];
    const claim = res.reserveStage({ lifecycle: l, phase, grantId: key, identity });
    assert.ok(claim.decision.ok, claim.decision.reason);
    l = res.bindRunnerGrant(claim.lifecycle, key, run);
    if (!completed) return;
    const jobs = selected.profile.jobs[phase].map(({ key }, i) => ({
      ...run, key, jobId: String(1000 + i + Number(run.runId)), status: "completed",
      conclusion: phase === "triage" ? "success" : "failure", startedAt: date,
      completedAt: "2026-12-02T10:00:01.000Z",
    }));
    const evidence = { run, jobs, evidenceDigest: c.hash({ run, jobs }) };
    const result = res.settleGrant({ lifecycle: l, grantId: key, terminalEvidence: evidence });
    assert.equal(result.settled, true);
    l = result.lifecycle;
    return evidence;
  };
  const evidence = record(grantId, true);
  record(completionId, true);
  record(f.entry.grantId, false);
  const owner = f.snapshot.state.activeTickets[lifecycleId];
  owner.lifecycleId = f.entry.lifecycleId = l.id;
  f.snapshot.state.activeTickets = { [l.id]: owner };
  Object.assign(f.lifecycle, l);
  f.input.store.selectRunnerProfile = () => selected;
  f.input.readTerminal = async () => ({ ok: true, evidence });
  return { ...f, evidence, stage: l.runnerBudget.grants[grantId] };
}

test("a completion retry can finish an already timed ordinary triage exactly once", async () => {
  const f = interruptedTriage();
  const before = c.hash(f.lifecycle);
  const first = await approveTrialJob(f.input);
  assert.equal(first.code, "APPROVED");
  assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal(f.posts.length, 1);
  assert.equal(c.hash(f.lifecycle), before);
  const claim = [...f.claimed].find(([name]) => !name.endsWith("-delivery.json"));
  assert.equal(JSON.parse(claim[1]).grantId, f.entry.grantId);
});

test("timed triage never authorizes a different job, changed receipt or new model work", async () => {
  for (const change of [
    f => { f.evidence.evidenceDigest = c.hash("other receipt"); },
    f => { f.evidence.jobs[0].jobId = "8888"; },
    f => { f.evidence.jobs.pop(); },
    f => { f.stage.terminalDigest = null; },
    f => { f.stage.status = "overrun"; },
    f => { delete f.entry.attempt; },
    f => { f.lifecycle.runnerBudget.grants[completionId].status = "reserved"; },
    f => { f.input.role = "trial-stage"; f.input.runId = "91"; },
    f => { f.lifecycle.phase = f.stage.phase = "code"; },
    f => { f.snapshot.state.stopped = true; },
    f => { f.behavior.now = costDeadline; },
  ]) {
    const f = interruptedTriage();
    change(f);
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED", change.toString());
    assert.equal(f.posts.length, 0);
  }
});

test("#418 rejects missing or mismatched completion history and unauthorized retry approval", async () => {
  for (const change of [
    f => { delete f.grants[completionId]; },
    f => { f.first.status = "reserved"; },
    f => { f.first.status = "overrun"; },
    f => { f.first.terminalDigest = null; },
    f => { f.first.run.runAttempt = 2; },
    f => { f.first.run.runId = f.current.run.runId; },
    f => { f.first.identity.requestKey = f.entry.grantId; },
    f => { f.first.run.workflowSha = "0".repeat(40); },
    f => { f.current.identity.requestKey = completionId; },
    f => { f.entry.attempt = 3; },
    f => { f.entry.attempt = Number.MAX_SAFE_INTEGER; },
    f => { f.entry.attempt = null; },
    f => { f.behavior.terminal = false; },
    f => { f.snapshot.state.stopped = true; },
    f => { f.behavior.now = costDeadline; },
  ]) {
    const f = completionRetry();
    change(f);
    assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED", change.toString());
    assert.equal(f.posts.length, 0);
  }
  const f = completionRetry(2, true);
  assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
  assert.equal(f.posts.length, 0);
});

test("only the accounting companion gets a larger operator read window", () => {
  const { operatorTimeout } = require("../factory/pr-protection-host.cjs");
  assert.equal(operatorTimeout("trial-complete"), 300000);
  for (const role of ["trial-stage", "trial-observe", "ci-verify", "review-status", undefined])
    assert.equal(operatorTimeout(role), 120000);
});

function stalledReceiver() {
  const f = makeOrdinary("trial-complete");
  const { endpoints, rawRun, job, deployment, status } = f;
  const path = ROOT + "/actions/runs/92";
  const rule = trialRoles["trial-complete"];
  endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "";
  endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PICKUP_ENABLED"].value = "true";
  f.behavior.now += 79 * 60 * 1000;
  f.input.ordinaryCostDeadline = () => Date.parse(date) + 36000000;
  Object.assign(rawRun, { status: "queued", updated_at: date, check_suite_id: 712 });
  Object.assign(job, {
    status: "queued", created_at: date, started_at: date, runner_id: null, runner_group_id: null,
    runner_name: null, runner_group_name: null,
    html_url: status.log_url,
  });
  const check = {
    id: job.id, name: "complete", head_sha: head, status: "queued", conclusion: null,
    completed_at: null, check_suite: { id: 712 }, app: { id: 15368, slug: "github-actions" },
    details_url: status.log_url,
    deployment: { id: deployment.id, environment: rule.environment, url: deployment.url },
  };
  job.check_run_url = "https://api.github.com" + ROOT + "/check-runs/19";
  status.description = "";
  Object.assign(endpoints[ROOT + "/environments/" + rule.environment], {
    updated_at: date,
    protection_rules: [{ type: "branch_policy", id: 74922520 }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  });
  endpoints[ROOT + "/check-runs/19"] = check;
  endpoints[ROOT + "/deployments/22"] = deployment;
  endpoints[path + "/pending_deployments"] = [];
  endpoints[path + "/approvals"] = [];
  const statuses = [status, { ...status, id: 21, state: "queued" }, { ...status, id: 20 }];
  endpoints[ROOT + "/deployments/22/statuses?per_page=100"] = statuses;
  const sent = [];
  const recover = (opts = {}) => require("../factory/metered-completion.cjs").superviseCompletion({
    api: f.input.api, store: f.input.store, env: {},
    recoverQueued: async bound => {
      const stalled = require("../factory/stalled-completion.cjs");
      return stalled.recoverStalledCompletion({
        ...f.input, ...bound, current: () => true, confirmAuthorization: async () => true,
        async cancel(proof) {
          const id = await stalled.authorizeStalledCancellation(proof, f.input.api);
          if (!id) throw Error("No cancellation authority");
          sent.push(id);
        },
        ...opts,
      });
    },
  });
  return { ...f, path, check, statuses, sent, recover };
}

test("#481 cancels only the first unstarted accounting run and awaits real terminal evidence", async () => {
  const f = stalledReceiver();
  const prior = structuredClone([f.lifecycle, f.snapshot.state]);
  const result = await f.recover();
  assert.equal(result.reason, "STALLED_COMPLETION_CANCEL_REQUESTED");
  assert.deepEqual(f.sent, ["92"]);
  assert.deepEqual(f.posts, []);
  assert.equal(f.claimed.size, 1);
  assert.deepEqual([f.lifecycle, f.snapshot.state], prior);
  assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY");
  assert.deepEqual(f.sent, ["92"]);
});

test("#481 the queued run has no reviewable deployment and cannot use the normal callback", async () => {
  const f = stalledReceiver();
  const outcome = await require("../factory/metered-completion.cjs").superviseCompletion({
    api: f.input.api, store: f.input.store, env: {},
  });
  assert.equal(outcome.reason, "HOLD_COMPLETION_RUNNING");
  const approve = await approveTrialJob(f.input);
  assert.equal(approve.code, "HOLD_PROVIDER_PROOF");
  assert.deepEqual(f.posts, []);
  assert.equal(f.claimed.size, 0);
});

test("#481 the age threshold applies to the most recent signal including deployment status", async () => {
  const age = 30 * 60 * 1000;
  const f = stalledReceiver();
  f.behavior.now = Date.parse(date) + age - 1;
  assert.equal((await f.recover()).reason, "HOLD_COMPLETION_RUNNING");
  assert.equal(f.claimed.size, 0);
  f.behavior.now++;
  assert.equal((await f.recover()).reason, "STALLED_COMPLETION_CANCEL_REQUESTED");
  for (const change of [
    (f, t) => { f.rawRun.updated_at = t; },
    (f, t) => { f.job.started_at = t; },
    (f, t) => { f.status.updated_at = f.status.created_at = t; },
    (f, t) => { f.snapshot.state.meteredCompletion.dispatch.requestedAt = t; },
  ]) {
    const x = stalledReceiver();
    change(x, new Date(x.behavior.now - age + 1).toISOString());
    await x.recover();
    assert.equal(x.claimed.size, 0, String(change));
    assert.deepEqual(x.sent, []);
  }
});

test("#481 ordinary delays, other work, missing or conflicting evidence can never cancel", async () => {
  const rule = ROOT + "/environments/factory-ticket-trial-complete";
  for (const change of [
    f => { f.rawRun.status = "waiting"; },
    f => { f.rawRun.status = "in_progress"; },
    f => { f.rawRun.run_attempt = 2; },
    f => { f.rawRun.actor = { ...bot, id: 1 }; },
    f => { f.rawRun.workflow_id = 55; },
    f => { f.rawRun.head_sha = "b".repeat(40); },
    f => { f.rawRun.updated_at = "yesterday"; },
    f => { f.rawRun.conclusion = "cancelled"; },
    f => { f.endpoints[f.path] = { ...f.rawRun, status: "waiting" }; },
    f => { f.job.name = "stage"; },
    f => { f.job.status = "waiting"; },
    f => { f.job.runner_name = "taken"; },
    f => { f.job.runner_id = 12; },
    f => { f.job.runner_group_id = 12; },
    f => { f.job.steps.push({ name: "Set up job" }); },
    f => { f.job.labels = ["self-hosted"]; },
    f => { f.job.head_sha = "b".repeat(40); },
    f => { f.job.run_id = 91; },
    f => { f.job.run_attempt = 2; },
    f => { f.endpoints[f.path + "/attempts/1/jobs?per_page=100"].total_count = 2; },
    f => { f.endpoints[f.path + "/pending_deployments"] = [{ environment: {} }]; },
    f => { f.endpoints[f.path + "/approvals"] = [{ state: "approved" }]; },
    f => { f.check.app.id = 99; },
    f => { f.check.check_suite.id = 99; },
    f => { f.check.details_url += "1"; },
    f => { f.check.status = "waiting"; },
    f => { f.check.deployment.environment = "another"; },
    f => { f.deployment.sha = "b".repeat(40); },
    f => { f.deployment.creator = { ...bot, id: 2 }; },
    f => { f.deployment.performed_via_github_app = {}; },
    f => { f.status.state = "in_progress"; },
    f => { f.status.creator = { ...bot, id: 2 }; },
    f => { f.status.log_url += "1"; },
    f => { f.statuses.pop(); },
    f => { f.statuses[2].id = 21; },
    f => { f.endpoints[rule].can_admins_bypass = true; },
    f => { f.endpoints[rule + "/deployment_protection_rules"].total_count = 2; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "44"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_ENABLED"].value = "false"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_AUTOMATION_ENABLED"].value = "false"; },
    f => { f.endpoints[ROOT + "/branches/main"].protected = false; },
    f => { f.lifecycle.observationTrial = trialPolicy; },
    f => { f.snapshot.state.stopped = true; },
    f => { f.snapshot.state.activeTickets.second = {}; },
    f => { f.snapshot.state.meteredCompletion.attempt = 2; },
    f => { f.snapshot.state.meteredCompletion.stageGrantId = "other"; },
    f => { f.behavior.terminal = false; },
    f => { f.input.ordinaryCostDeadline = () => null; },
    f => { f.input.store.readJson = async () => { throw Error("offline"); }; },
    f => { f.input.api.readPage = async key => ({ value: f.endpoints[key], link: "next" }); },
  ]) {
    const f = stalledReceiver();
    change(f);
    await f.recover();
    assert.equal(f.claimed.size, 0, String(change));
    assert.deepEqual(f.sent, [], String(change));
    assert.deepEqual(f.posts, []);
  }
});

test("#481 an earlier claim or delivery and every uncertain ledger write preclude cancellation", async () => {
  for (const suffix of [".json", "-delivery.json"]) {
    const f = stalledReceiver();
    const path = "trial-job-protection/" + c.hash([lifecycleId, completionId, "trial-complete"]) + suffix;
    f.claimed.set(path, "{}");
    assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY");
    assert.deepEqual([...f.claimed], [[path, "{}"]]);
    assert.deepEqual(f.sent, []);
  }
  for (const change of [
    f => { f.job.runner_id = 44; },
    f => { f.endpoints[f.path + "/pending_deployments"].push({}); },
    f => { f.snapshot.state.stopped = true; },
    f => { f.rawRun.status = "in_progress"; },
    f => { f.status.id++; },
    f => { f.deployment.updated_at = date; },
    f => { f.check.started_at = date; },
    f => { f.endpoints[f.path + "/attempts/1"] = {
      ...f.rawRun, updated_at: new Date(Date.parse(date) + 1000).toISOString(),
    }; },
    f => { f.snapshot.ref = "concurrent"; },
    () => { throw Error("unconfirmed write"); },
  ]) {
    const f = stalledReceiver();
    const save = f.input.store.save;
    f.input.store.save = (...args) => { change(f); return save(...args); };
    assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY", String(change));
    assert.deepEqual(f.sent, []);
    assert.equal(f.claimed.size, 0);
  }
});

test("#481 after the claim the supervisor checks for a stop, moved run or lost authority", async () => {
  for (const change of [
    f => { f.snapshot.state.stopped = true; },
    f => { f.rawRun.run_attempt = 2; },
    f => { f.snapshot.ref = "concurrent"; },
    f => { f.job.steps.push({}); },
    f => { f.endpoints[f.path + "/approvals"].push({}); },
    f => { f.input.ordinaryCostDeadline = () => null; f.behavior.now += 40000000; },
    f => { f.claimed.clear(); },
    (_, controller) => { controller.abort(); },
  ]) {
    const f = stalledReceiver();
    const controller = new AbortController();
    const save = f.input.store.save;
    f.input.store.save = async (...args) => {
      const ref = await save(...args);
      change(f, controller);
      return ref;
    };
    assert.equal((await f.recover({ signal: controller.signal })).reason,
      "HOLD_STALLED_COMPLETION_RECOVERY", String(change));
    assert.deepEqual(f.sent, []);
  }
});

test("#481 no cancellation replay after response loss or competing supervisors", async () => {
  const f = stalledReceiver();
  await Promise.all([f.recover(), f.recover()]);
  assert.deepEqual(f.sent, ["92"]);
  assert.equal(f.claimed.size, 1);
  const x = stalledReceiver();
  const { authorizeStalledCancellation } = require("../factory/stalled-completion.cjs");
  const calls = [];
  const result = await x.recover({ async cancel(proof) {
    calls.push(await authorizeStalledCancellation(proof, x.input.api));
    calls.push(await authorizeStalledCancellation(proof, x.input.api));
    throw Error("Response lost");
  } });
  assert.equal(result.reason, "HOLD_STALLED_COMPLETION_RECOVERY");
  assert.deepEqual(calls, ["92", null]);
  assert.equal((await x.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY");
  assert.deepEqual(x.sent, []);
  assert.equal(x.claimed.size, 1);
});

test("#481 the cancellation claim cannot be turned into a runner approval", async () => {
  const f = stalledReceiver();
  await f.recover();
  assert.equal(f.claimed.size, 1);
  f.rawRun.status = f.job.status = "waiting";
  f.endpoints[f.path + "/pending_deployments"] = makeOrdinary("trial-complete").endpoints[f.path + "/pending_deployments"];
  const claim = [...f.claimed];
  assert.notEqual((await approveTrialJob(f.input)).code, "APPROVED");
  assert.deepEqual(f.posts, []);
  assert.deepEqual([...f.claimed], claim);
});

test("#481 a released pin never converts a pilot or qualification receipt to ordinary work", async () => {
  for (const issue of [373, 418, 443, 457, 464, 483]) {
    const f = stalledReceiver();
    const sourceKey = "issue:" + issue;
    Object.assign(f.lifecycle, { issue, sourceKey });
    f.snapshot.state.mutations["ordinary-admit:" + c.hash(sourceKey)] = true;
    await f.recover();
    assert.equal(f.claimed.size, 0, String(issue));
    assert.deepEqual(f.sent, [], String(issue));
  }
  const f = stalledReceiver();
  f.lifecycle.reason = require("../factory/pilot-runtime-scope.cjs").heldCodeQueuedReason;
  await f.recover();
  assert.equal(f.claimed.size, 0);
  assert.deepEqual(f.sent, []);
});

test("#481 attempt, deployment and check dates and identities must agree with a stale queue", async () => {
  for (const update of [
    (f, t, attempt) => { attempt.updated_at = t; },
    (f, t, attempt) => { attempt.updated_at = ""; },
    (f, t, attempt) => { attempt.check_suite_id++; },
    (f, t, attempt) => { attempt.run_started_at = t; },
    (f, t) => { f.rawRun.run_started_at = t; },
    (f, t) => { f.check.started_at = t; },
    f => { f.check.started_at = "unknown"; },
    (f, t) => { f.deployment.updated_at = t; },
    f => { f.deployment.updated_at = "unknown"; },
    (f, t) => { f.job.updated_at = t; },
  ]) {
    const f = stalledReceiver();
    const attempt = { ...f.rawRun };
    f.endpoints[f.path + "/attempts/1"] = attempt;
    update(f, new Date(f.behavior.now - 5000).toISOString(), attempt);
    await f.recover();
    assert.deepEqual(f.sent, [], String(update));
    assert.equal(f.claimed.size, 0, String(update));
  }
});

test("#481 the last status lookup cannot hide a new runner, permission, or different run identity", async () => {
  for (const change of [
    f => { f.check.status = "in_progress"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_ENABLED"].value = "false"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_AUTOMATION_ENABLED"].value = "false"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PICKUP_ENABLED"].value = "false"; },
    f => { f.endpoints[ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE"].value = "44"; },
    f => { f.endpoints[ROOT + "/environments/factory-ticket-trial-complete"].protection_rules.pop(); },
    f => { f.job.runner_id = 12; },
    f => { f.job.started_at = new Date(f.behavior.now).toISOString(); },
    f => { f.endpoints[f.path + "/pending_deployments"].push({}); },
    f => { f.endpoints[f.path + "/approvals"].push({}); },
    f => { f.rawRun.workflow_id++; },
    f => { f.rawRun.actor = { ...bot, login: "changed" }; },
    f => { f.rawRun.head_branch = "different"; },
    f => { f.rawRun.display_title += "a"; },
    f => { f.endpoints[f.path + "/attempts/1"] = { ...f.rawRun, check_suite_id: 1 }; },
  ]) {
    const f = stalledReceiver();
    const original = f.input.api.request.bind(f.input.api);
    let injected = false;
    f.input.api.request = async (method, key) => {
      const row = await original(method, key);
      if (f.claimed.size && key.endsWith("/statuses?per_page=100")) {
        injected = true;
        change(f);
      }
      return row;
    };
    assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY", String(change));
    assert.equal(injected, true);
    assert.deepEqual(f.sent, [], String(change));
  }
});

test("#481 stop arriving during the last run lookup still prevents the POST", async () => {
  const f = stalledReceiver();
  const original = f.input.api.request.bind(f.input.api);
  let finishing = false, injected = false;
  f.input.api.request = async (method, key) => {
    const row = await original(method, key);
    if (f.claimed.size && key.endsWith("/statuses?per_page=100")) finishing = true;
    if (finishing && key === f.path) {
      f.snapshot.ref = "concurrent-stop";
      f.snapshot.state.stopped = true;
      injected = true;
    }
    return row;
  };
  assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY");
  assert.equal(injected, true);
  assert.deepEqual(f.sent, []);
});

test("#481 the custom app must be the only waiting gate and the check must point back to this job", async () => {
  const env = ROOT + "/environments/factory-ticket-trial-complete";
  for (const change of [
    f => { f.status.description = "Waiting for reviewer approval"; },
    f => { f.statuses[2].description = "Waiting for a timer"; },
    f => { f.endpoints[env].protection_rules = [{ type: "required_reviewers" }]; },
    f => { f.endpoints[env].protection_rules.push({ type: "wait_timer" }); },
    f => { delete f.endpoints[env].protection_rules; },
    f => { f.endpoints[env].protection_rules[0].id++; },
    f => { f.endpoints[env].deployment_branch_policy.custom_branch_policies = false; },
    f => { f.endpoints[env].updated_at = new Date(f.behavior.now - 2000).toISOString(); },
    f => { f.job.check_run_url += "1"; },
    f => { f.check.deployment.sha = "b".repeat(40); },
    f => { f.check.deployment.task = "different"; },
    f => { f.check.deployment.original_environment = "different"; },
    f => { f.check.deployment.updated_at = new Date(f.behavior.now - 5000).toISOString(); },
  ]) {
    const f = stalledReceiver();
    change(f);
    await f.recover();
    assert.deepEqual(f.sent, [], String(change));
    assert.equal(f.claimed.size, 0, String(change));
  }
});

const runnerQueueDelay = 90 * 60 * 1000;

async function approvedReceiver() {
  const f = stalledReceiver();
  const queued = new Date(Date.parse(date) + 10 * 60000).toISOString();
  f.behavior.now = Date.parse(queued) + runnerQueueDelay;
  Object.assign(f.job, { runner_id: 0, runner_group_id: 0, runner_name: "", runner_group_name: "" });
  f.deployment.updated_at = f.rawRun.updated_at = queued;
  f.check.started_at = date;
  f.statuses.splice(0, 3,
    { ...f.status, id: 24, state: "queued", created_at: queued, updated_at: queued }, f.status);
  const binding = await require("../factory/trial-protection.cjs").readQueuedCompletion(f.input);
  assert.ok(binding?.identity);
  const { claimPath, identity, spec } = binding;
  const deliveryPath = claimPath.replace(/\.json$/, "-delivery.json");
  const claimId = "dc4b7323-ee80-42b9-873f-7320216afad4";
  const claim = {
    version: 1, claimId, ...identity, jobId: f.job.id, deploymentId: f.deployment.id,
    authorizationSource: "github-rest", deploymentStatusId: f.status.id,
  };
  const delivery = { version: 1, claimDigest: c.hash(c.json(claim)), status: "sending", sendId: claimId };
  const save = () => {
    f.claimed.set(claimPath, c.json(claim));
    f.claimed.set(deliveryPath, c.json(delivery));
  };
  save();
  const approvals = f.endpoints[f.path + "/approvals"] = [{
    user: { login: "haide-factory-quota[bot]", type: "Bot", id: 363868726 },
    state: "approved",
    environments: [{ id: spec.id, name: spec.environment }],
  }];
  return { ...f, claimPath, deliveryPath, claim, delivery, save, approvals };
}

test("#491 a verified approval followed by 90 minutes without a runner permits one accounting cancellation", async () => {
  const f = await approvedReceiver();
  const before = structuredClone([f.lifecycle, f.snapshot.state]);
  const originals = [...f.claimed];
  f.behavior.now--;
  assert.equal((await f.recover()).reason, "HOLD_COMPLETION_RUNNING");
  assert.deepEqual([...f.claimed], originals);
  f.behavior.now++;
  assert.equal((await f.recover()).reason, "STALLED_COMPLETION_CANCEL_REQUESTED");
  assert.deepEqual(f.sent, ["92"]);
  assert.deepEqual(f.posts, []);
  assert.equal(f.claimed.size, 3);
  assert.deepEqual([...f.claimed].slice(0, 2), originals);
  assert.deepEqual([f.lifecycle, f.snapshot.state], before);
  assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY");
  assert.deepEqual(f.sent, ["92"]);
});

test("#491 the exact approval, authorization, sent record and two deployment states must all agree", async () => {
  for (const change of [
    f => { f.approvals.length = 0; },
    f => { f.approvals.push(f.approvals[0]); },
    f => { f.approvals[0].user.id++; },
    f => { f.approvals[0].user.type = "User"; },
    f => { f.approvals[0].user.login = "different[bot]"; },
    f => { f.approvals[0].state = "rejected"; },
    f => { f.approvals[0].environments[0].id++; },
    f => { f.approvals[0].environments[0].name += "-other"; },
    f => { f.approvals[0].environments.push({}); },
    f => { f.endpoints[f.path + "/pending_deployments"].push({}); },
    f => { f.claimed.delete(f.claimPath); },
    f => { f.claimed.delete(f.deliveryPath); },
    f => { f.delivery.status = "pending"; f.save(); },
    f => { f.delivery.sendId = "invalid"; f.save(); },
    f => { f.delivery.claimDigest = "0".repeat(64); f.save(); },
    f => { f.status.id--; },
    f => { f.statuses[0].id = 20; },
    f => { f.statuses[0].description = "Waiting for review"; },
    f => { f.statuses.push({ ...f.status, id: 13 }); },
    f => { f.statuses[0].state = "in_progress"; },
    f => { f.rawRun.updated_at = date; },
    f => { f.deployment.updated_at = date; },
    f => { f.job.runner_id = 12; },
    f => { f.job.runner_name = "runner"; },
    f => { f.job.steps.push({}); },
    f => { f.job.updated_at = new Date(f.behavior.now - runnerQueueDelay + 1).toISOString(); },
    f => { f.job.started_at = f.rawRun.updated_at; },
    f => { f.check.started_at = f.rawRun.updated_at; },
    f => { f.snapshot.state.stopped = true; },
    f => { f.behavior.terminal = false; },
    f => { f.snapshot.state.meteredCompletion.attempt = 2; },
  ]) {
    const f = await approvedReceiver();
    change(f);
    const before = [...f.claimed];
    await f.recover();
    assert.deepEqual(f.sent, [], String(change));
    assert.deepEqual([...f.claimed], before, String(change));
  }
  for (const key of ["jobId", "deploymentId", "runId", "approvalDeadlineMs", "head",
    "grantId", "authorizationSource", "claimId", "deploymentStatusId", "environmentId"]) {
    const f = await approvedReceiver();
    f.claim[key] = "mismatch";
    f.delivery.claimDigest = c.hash(c.json(f.claim));
    f.save();
    await f.recover();
    assert.deepEqual(f.sent, [], key);
    assert.equal(f.claimed.size, 2, key);
  }
});

test("#491 recheck before sending even after a durable record and never repeat an uncertain cancellation", async () => {
  for (const change of [
    f => { f.claimed.delete(f.deliveryPath); },
    f => { f.claimed.delete(f.claimPath); },
    f => { f.approvals[0].user.id++; },
    f => { f.statuses[0].state = "in_progress"; },
    f => { f.snapshot.state.stopped = true; },
    f => { f.job.runner_id++; },
    f => { f.behavior.terminal = false; },
  ]) {
    const f = await approvedReceiver();
    const save = f.input.store.save;
    f.input.store.save = async (...args) => {
      const next = await save(...args);
      change(f);
      return next;
    };
    assert.equal((await f.recover()).reason, "HOLD_STALLED_COMPLETION_RECOVERY", String(change));
    assert.deepEqual(f.sent, []);
  }
  const f = await approvedReceiver();
  await Promise.all([f.recover(), f.recover()]);
  assert.deepEqual(f.sent, ["92"]);
  const x = await approvedReceiver();
  const { authorizeStalledCancellation } = require("../factory/stalled-completion.cjs");
  const calls = [];
  await x.recover({ async cancel(proof) {
    calls.push(await authorizeStalledCancellation(proof, x.input.api));
    throw Error("No response");
  } });
  assert.deepEqual(calls, ["92"]);
  await x.recover();
  assert.deepEqual(x.sent, []);
});

test("#491 and #481 require fresh single-slot, deployment and cost policy evidence before claiming and sending", async () => {
  const { currentReviewAuthorization } = require("../factory/hosted-reserved-supervision.cjs");
  const live = {
    FACTORY_ENABLED: "true", FACTORY_AUTOMATION_ENABLED: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1", FACTORY_DEPLOYMENT_HOLD: "true",
  };
  const policy = { controls: { cloudflare: { status: "not-used" } }, additionalSpendUsd: 0 };
  for (const fixture of [approvedReceiver, stalledReceiver]) {
    const noProof = await fixture();
    await noProof.recover({ confirmAuthorization: undefined });
    assert.equal(noProof.claimed.size, fixture === approvedReceiver ? 2 : 0);
    assert.deepEqual(noProof.sent, []);
    for (const [key, changed] of Object.entries({
      FACTORY_MAX_CONCURRENT_TICKETS: "2",
      FACTORY_DEPLOYMENT_HOLD: "false",
      FACTORY_SHARED_ZERO_COST_POLICY: "{}",
    })) {
      for (const when of ["before", "after"]) {
        const f = await fixture();
        const original = [...f.claimed];
        const rows = { ...live, FACTORY_SHARED_ZERO_COST_POLICY_ENABLED: "true",
          FACTORY_SHARED_ZERO_COST_POLICY: JSON.stringify(policy) };
        const configApi = { async request(method, path) {
          const name = path.split("/").pop();
          assert.equal(method, "GET");
          return { name, value: rows[name] };
        } };
        if (when === "before") rows[key] = changed;
        const save = f.input.store.save;
        f.input.store.save = async (...args) => {
          const ref = await save(...args);
          rows[key] = changed;
          return ref;
        };
        const confirmAuthorization = () => currentReviewAuthorization({
          live, policy, configApi, legacyPolicy: null, current: () => true,
        });
        await f.recover({ confirmAuthorization });
        assert.deepEqual(f.sent, [], key + " " + when);
        assert.equal(f.claimed.size, original.length + Number(when === "after"), key + " " + when);
        assert.deepEqual([...f.claimed].slice(0, original.length), original);
      }
    }
  }
});

test("#491 rejects incomplete approval and pending histories, even on the last read", async () => {
  for (const fixture of [approvedReceiver, stalledReceiver]) {
    for (const endpoint of ["/approvals", "/pending_deployments"]) {
      for (const at of [1, 4]) {
        const f = await fixture();
        const original = f.claimed.size;
        const read = f.input.api.readPage.bind(f.input.api);
        let observations = 0;
        f.input.api.readPage = async key => {
          const page = await read(key);
          if (key === f.path + endpoint && ++observations === at) page.link = "next";
          return page;
        };
        await f.recover();
        assert.equal(observations, at);
        assert.deepEqual(f.sent, []);
        assert.equal(f.claimed.size, original + Number(at === 4));
      }
    }
  }
});
