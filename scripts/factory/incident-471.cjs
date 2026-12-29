// Operator incident 474. This is a quarantine, never permission to send another
// workflow, release a grant, settle a charge, approve a job or deploy a build.
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const { OWNER_ID } = require("./wake-contract.cjs");
const { availableClaudeUsage, assertBudgetTransition } = require("./resource-policy.cjs");
const { reviewedByBootstrapApp } = require("./owner-pr-evidence.cjs");
const { createStageTransport } = require("./stage-transport.cjs");

const base = "79b8456470d242d5efad25e587dc1dc322c49bdb";
const frozen = "b372d139850534434d276ec2c0f0a957c4475f54";
const original = "1dd07f8ede9261903a17e3aad71657c7ad2f5e7db5a5499380af040b66a1c96c";
const root = "b057feb487dc66e729081eb68eef68304826d6f97574c16aecaefbbafde321f4";
const sealed = "4ef6abb1318ee492b2f66f18d22a664a1d0effa9d73cab4d0739a925be7d14e5";
const key = "397969446ff887565c6660d4246c7d41cff0ef9551f20af1477806c53afa8665";
const companionKey = "4da6273ffd408cc52d83dc459d67945c4fecc2c420c600a75561fefbf7618434";
const nonceKey = "3e140a4c60289ab5f1d2044fc15df7ae4992e2369f9fd4a94009c0e03067fc68";
const mutation = "stage-quarantine:" + key;
const branch = "codex/474-retain-unconfirmed-stage";
const sender = 52596271636;
const hold = () => c.fail("Cannot quarantine this dispatch", "HOLD_UNCONFIRMED_471");
const ensure = (value) => {
  if (!value) hold();
};
const sha = (value) => c.stringMatch(c.SHA, value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const owner = (value) => value?.id === OWNER_ID && value.login === OWNER && value.type === "User";
const repository = (value) =>
  value?.id === 1453935262 && value.full_name === REPOSITORY && value.private === false;
const same = (a, b) => c.json(a) === c.json(b);
const get = (api, route) => api.request("GET", ROOT + route);

// The receipt and held root are immutable. Later tickets and Stop/resume
// can change the rest of the ledger. Do not copy a retired grant to them.
function protect(prior, next, files) {
  const pointer = prior?.mutations?.[mutation];
  if (!pointer) return;
  const id = pointer.lifecycleId;
  const record = prior.lifecycleIndex[id];
  ensure(
    record?.digest === sealed &&
      next.sources["issue:471"] === id &&
      same(next.lifecycleIndex[id], record) &&
      same(next.mutations[mutation], pointer) &&
      !Object.hasOwn(files, pointer.path) &&
      !Object.hasOwn(files, record.path)
  );
  for (const row of [
    next.stageIntent,
    next.meteredCompletion,
    ...Object.values(next.activeTickets),
  ]) {
    if (!row) continue;
    ensure(
      row.lifecycleId !== id &&
        (!row.dispatch?.nonce || c.hash(row.dispatch.nonce) !== nonceKey) &&
        ![row.grantId, row.stageGrantId].some(
          (value) => typeof value === "string" && [key, companionKey].includes(c.hash(value))
        )
    );
  }
}

function assertEmpty(page) {
  ensure(
    page?.link === null &&
      page.value?.total_count === 0 &&
      Array.isArray(page.value.workflow_runs) &&
      page.value.workflow_runs.length === 0
  );
}

function assertIdle(value) {
  ensure(
    same(value, {
      preview: true,
      mode: "v3",
      stopped: true,
      unresolvedSquash: 0,
      runIds: [],
      pendingDispatch: true,
      pendingCompletionRecovery: "HOLD_COMPLETION_STOP_RECONCILIATION",
    })
  );
}

async function evidence(api, { pull, head, tree, reviewId }, expectedRef) {
  ensure(
    positive(pull) && pull > 474 && sha(head) && head !== base && sha(tree) && positive(reviewId)
  );
  const [pr, commit, stop, main, maintenance] = await Promise.all([
    get(api, "/pulls/" + pull),
    get(api, "/git/commits/" + head),
    get(api, "/commits/" + expectedRef),
    get(api, "/branches/main"),
    get(api, "/issues/474"),
  ]);
  ensure(
    owner(maintenance.user) &&
      maintenance.state === "open" &&
      !maintenance.pull_request &&
      maintenance.number === 474 &&
      maintenance.labels?.length === 0
  );
  ensure(
    pr.number === pull &&
      pr.state === "open" &&
      pr.draft === true &&
      owner(pr.user) &&
      pr.head.ref === branch &&
      pr.head.sha === head &&
      repository(pr.head.repo) &&
      pr.base.ref === "main" &&
      pr.base.sha === base &&
      repository(pr.base.repo) &&
      main.protected === true &&
      main.name === "main" &&
      main.commit.sha === base &&
      commit.sha === head &&
      commit.tree.sha === tree &&
      commit.parents.length === 1 &&
      commit.parents[0].sha === base
  );
  ensure(
    stop.sha === expectedRef &&
      owner(stop.author) &&
      owner(stop.committer) &&
      stop.parents.length === 1 &&
      stop.parents[0].sha === frozen &&
      stop.files?.length === 1 &&
      stop.files[0].filename === "state.json" &&
      stop.files[0].status === "modified"
  );
  const subject = { pull, head, branch, base };
  const review = await reviewedByBootstrapApp(api, subject, tree, reviewId);
  ensure(review?.reviewSource === "codex-check" && review.reviewerId === 6022589);
  return { ...subject, tree, reviewId, reviewDigest: review.reviewDigest };
}

async function verifySender(api) {
  const path = "/actions/runs/" + sender;
  const [latest, attempt, jobs, decisions] = await Promise.all([
    get(api, path),
    get(api, path + "/attempts/1"),
    get(api, path + "/attempts/1/jobs"),
    get(api, path + "/approvals"),
  ]);
  for (const row of [latest, attempt])
    ensure(
      row.id === sender &&
        row.run_attempt === 1 &&
        row.workflow_id === 438552921 &&
        row.path === ".github/workflows/factory-funded-supervision.yml" &&
        row.actor?.id === 356310548 &&
        row.triggering_actor?.id === 356310548 &&
        row.head_branch === "main" &&
        row.head_sha === base &&
        row.event === "workflow_dispatch" &&
        row.status === "completed" &&
        row.conclusion === "success"
    );
  ensure(
    jobs.total_count === 1 &&
      jobs.jobs.length === 1 &&
      jobs.jobs[0].id === 162750310908 &&
      jobs.jobs[0].name === "pickup" &&
      jobs.jobs[0].conclusion === "success" &&
      jobs.jobs[0].completed_at === "2026-12-29T19:27:59Z"
  );
  ensure(
    Array.isArray(decisions) &&
      decisions.length === 1 &&
      decisions[0].state === "approved" &&
      decisions[0].user?.id === 363868726 &&
      decisions[0].environments[0]?.name === "factory-funded-supervision-pickup"
  );
}

// The repository variables endpoint can silently cap a page at 30.
async function readFlags(api) {
  const rows = [];
  let count;
  for (let page = 1; page <= 4; page++) {
    const result = await api.readPage(ROOT + "/actions/variables?per_page=30&page=" + page);
    const items = result?.value?.variables;
    count ??= result?.value?.total_count;
    ensure(
      positive(count) &&
        count <= 120 &&
        result.value.total_count === count &&
        Array.isArray(items) &&
        items.length === Math.min(30, count - rows.length) &&
        items.every((x) => typeof x.name === "string" && typeof x.value === "string")
    );
    rows.push(...items);
    const next = typeof result.link === "string" && result.link.includes('rel="next"');
    ensure(
      (result.link === null || typeof result.link === "string") && next === rows.length < count
    );
    if (rows.length === count) break;
  }
  ensure(rows.length === count && new Set(rows.map((x) => x.name)).size === count);
  return Object.fromEntries(rows.map((x) => [x.name, x.value]));
}

async function controls(api) {
  const expected = {
    ENABLED: "true",
    LIFECYCLE_MODE: "runner-time",
    MAX_CONCURRENT_TICKETS: "1",
    DEPLOYMENT_HOLD: "true",
    AUTOMATION_ENABLED: "false",
    AUTOMERGE_ENABLED: "false",
    ORDINARY_PICKUP_ENABLED: "false",
    EVENT_PICKUP_ENABLED: "false",
    DISCOVERY_ENABLED: "false",
    FUNCTIONAL_DISCOVERY_ENABLED: "false",
    MONITOR_ENABLED: "false",
    DEPENDENCY_ALERT_REPAIR_ENABLED: "false",
    EXTERNAL_PICKUP_ENABLED: "false",
    FEATURE_MODE: "off",
    OBSERVATION_INTAKE_ENABLED: "false",
  };
  const [flags, security, production, actor] = await Promise.all([
    readFlags(api),
    get(api, "/branches/main/protection"),
    get(api, "/environments/production"),
    api.authenticatedUser(),
  ]);
  ensure(
    owner(actor) &&
      !flags.FACTORY_ORDINARY_PILOT_ISSUE &&
      !flags.FACTORY_OBSERVATION_TRIAL_POLICY &&
      Object.keys(expected).every((k) => flags["FACTORY_" + k] === expected[k])
  );
  const checks = security.required_status_checks;
  const rules = production.protection_rules.filter((rule) => rule.type === "required_reviewers");
  ensure(
    security.enforce_admins?.enabled === true &&
      checks?.strict === true &&
      ["verify", "Factory review gate"].every((name) =>
        checks.checks.some((x) => x.context === name && x.app_id === 15368)
      ) &&
      production.name === "production" &&
      rules.length === 1 &&
      rules[0].reviewers.length === 1 &&
      rules[0].reviewers[0].type === "User" &&
      owner(rules[0].reviewers[0].reviewer)
  );
}

// Missing evidence does not mean unsent. Any new child or approval evidence,
// even an unusable one, sends the operator back to the existing reconciliation flow.
async function inventory(store, api, snapshot) {
  const intent = snapshot.state.stageIntent;
  const since = encodeURIComponent(">=2026-12-29T19:27:49Z");
  const [raw, filtered, deployments, found] = await Promise.all([
    api.readPage(ROOT + "/actions/workflows/438552918/runs?created=" + since + "&per_page=100"),
    api.readPage(
      ROOT +
        "/actions/runs?event=workflow_dispatch&head_sha=" +
        base +
        "&created=" +
        since +
        "&per_page=100"
    ),
    get(api, "/deployments?environment=factory-ticket-trial-stage&per_page=5"),
    createStageTransport().findPendingAttempt({ store, api, grantId: intent.grantId }),
  ]);
  assertEmpty(raw);
  assertEmpty(filtered);
  ensure(!found.ok && found.reason === "HOLD_STAGE_DISPATCH_UNCONFIRMED");
  ensure(
    Array.isArray(deployments) &&
      deployments.length === 5 &&
      deployments[0].id === 8939256363 &&
      deployments.every(
        (row) => Date.parse(row.created_at) < Date.parse(intent.dispatch.requestedAt)
      )
  );
  const companion = snapshot.state.meteredCompletion;
  await Promise.all(
    ["trial-stage", "trial-observe", "trial-complete"].map(async (role) => {
      const grantId = role === "trial-complete" ? companion.grantId : intent.grantId;
      const prefix = "trial-job-protection/" + c.hash([intent.lifecycleId, grantId, role]);
      for (const suffix of [".json", "-delivery.json"]) {
        try {
          await store.readJson(prefix + suffix, snapshot.ref);
        } catch (e) {
          if (e.status === 404) continue;
          throw e;
        }
        hold();
      }
    })
  );
}

function held(state, lifecycle) {
  const { stageIntent: t, meteredCompletion: m } = state;
  ensure(
    state.stopped === true &&
      c.hash({ ...state, stopped: false }) === original &&
      Object.keys(state.activeTickets).length === 0 &&
      !state.mutations[mutation] &&
      t.lifecycleId === state.sources["issue:471"] &&
      c.hash(t.grantId) === key &&
      t.dispatch &&
      c.hash(m.grantId) === companionKey &&
      c.hash(t.dispatch.nonce) === nonceKey &&
      m.stageGrantId === t.grantId &&
      m.lifecycleId === t.lifecycleId &&
      m.dispatch === null &&
      c.hash(lifecycle) === root &&
      lifecycle.status === "queued" &&
      lifecycle.phase === "code"
  );
  const grants = lifecycle.runnerBudget.grants;
  for (const id of [t.grantId, m.grantId])
    ensure(
      grants[id].status === "reserved" &&
        grants[id].run === null &&
        grants[id].terminalDigest === null
    );
  const next = c.validateLifecycle({
    ...lifecycle,
    status: "held-evidence",
    reason: "UNCONFIRMED_CODE_QUARANTINED",
  });
  assertBudgetTransition(lifecycle, next);
  ensure(c.hash(next) === sealed && availableClaudeUsage(next.runnerBudget, "code") === 0);
  return next;
}

async function prepare(store, snapshot, subject) {
  ensure(
    !snapshot.legacy &&
      snapshot.ref === subject.expectedRef &&
      sha(snapshot.ref) &&
      snapshot.state.stopped === true &&
      c.hash({ ...snapshot.state, stopped: false }) === original &&
      store.now() >= Date.parse("2026-12-29T20:00:00Z")
  );
  const api = store.api;
  const { stageIntent, meteredCompletion } = snapshot.state;
  const prior = await store.readJson("state.json", frozen);
  ensure(c.hash(prior) === original);
  const { lifecycle } = await store.load(stageIntent.lifecycleId, snapshot);
  const next = held(snapshot.state, lifecycle);
  const pointer = prior.mutations["stage-dispatch:" + key];
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  ensure(receipt.mutationId === "stage-dispatch:" + key && same(receipt.lifecycle, lifecycle));
  const check = async () => {
    const [review, idle] = await Promise.all([
      evidence(api, subject, snapshot.ref),
      require("./stop-v3.cjs").controlV3({
        store,
        api,
        snapshot,
        execute: false,
        resume: false,
        clock: Date.now,
        started: Date.now(),
        activeWorkflows: require("./stop.cjs").AGENT_WORKFLOWS,
      }),
      verifySender(api),
      controls(api),
    ]);
    assertIdle(idle);
    await inventory(store, api, snapshot);
    ensure((await store.read()).ref === snapshot.ref);
    return review;
  };
  const reviewed = await check();
  const archive = {
    version: 1,
    subject: reviewed,
    owner: OWNER_ID,
    maintenance: 474,
    source: frozen,
    stopRef: snapshot.ref,
    stageIntent,
    meteredCompletion,
    incidentRun: sender,
    priorRoot: root,
  };
  return {
    next,
    archive,
    async beforeRef() {
      ensure(same(await check(), reviewed));
    },
  };
}

module.exports = { mutation, sealed, protect, held, prepare, assertEmpty, assertIdle, readFlags };
