const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { GitHub, ROOT } = require("./github.cjs");
const { MetadataStore } = require("./metadata-store.cjs");
const { APP_URL, readLiveRelease } = require("./deploy-render.cjs");
const {
  observationIssueText,
  observationIssueNumber,
} = require("./observation-issue-contract.cjs");
const { numericId, publicRepository } = require("./stage-dispatch-contract.cjs");
const { runtimeContext, readJson, output } = require("./controller.cjs");
const { verifyProducer } = require("./wake-controller.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const {
  readObservationTrialPolicy,
  observationTrialWindowOpen,
} = require("./observation-trial-policy.cjs");
const c = require("./lifecycle-contract.cjs");

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const categories = ["render-error", "unhandled-error", "server-error"];
const routes = [
  "transaction-feed",
  "transaction-create",
  "transaction-detail",
  "account-settings",
  "notifications",
  "bank-accounts",
  "other",
];
const statuses = ["pending-receipt", "awaiting-verification", "verified"];
const maxGroups = categories.length * routes.length;
const recoveryBatch = 4;
const recoveryInterval = 20 * 60_000;
const receiptByteCap = 4096;
const same = (left, right) => c.json(left) === c.json(right);
const issueId = (value) => Number.isSafeInteger(value) && value > 0;
const loginPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*\[bot\]$/;
const fingerprintFor = (category, routeKey) =>
  createHash("sha256").update(["1", category, routeKey].join("\n")).digest("hex");
const hold = (reason) => ({ ok: false, reason, modelCalls: 0 });

function readSettings(env) {
  const repositoryId = env.FACTORY_OBSERVATION_GITHUB_REPOSITORY_ID;
  const { FACTORY_OBSERVATION_GITHUB_APP_ID: app, FACTORY_OBSERVATION_GITHUB_BOT_ID: bot } = env;
  const botLogin = env.FACTORY_OBSERVATION_GITHUB_BOT_LOGIN;
  const secret = env.FACTORY_OBSERVATION_READ_SECRET;
  if (
    ![repositoryId, app, bot].every(numericId) ||
    !c.stringMatch(loginPattern, botLogin) ||
    botLogin.length > 100 ||
    !c.stringMatch(/^[\x21-\x7e]{32,256}$/, secret)
  )
    return null;
  return { repositoryId, appId: Number(app), botId: Number(bot), botLogin, secret };
}

function validScope(scope) {
  return (
    c.exact(scope, [
      "issue",
      "id",
      "fingerprint",
      "category",
      "routeKey",
      "firstRelease",
      "firstObservedAt",
      "appId",
      "botId",
      "botLogin",
    ]) &&
    issueId(scope.issue) &&
    c.stringMatch(uuid, scope.id) &&
    categories.includes(scope.category) &&
    routes.includes(scope.routeKey) &&
    scope.fingerprint === fingerprintFor(scope.category, scope.routeKey) &&
    c.stringMatch(c.SHA, scope.firstRelease) &&
    c.isCanonicalDate(scope.firstObservedAt) &&
    issueId(scope.appId) &&
    issueId(scope.botId) &&
    c.stringMatch(loginPattern, scope.botLogin) &&
    scope.botLogin.length <= 100
  );
}

function validServerVerification(verification, scope) {
  return (
    scope.category === "server-error" &&
    c.exact(verification, ["release", "serverObservedAt"]) &&
    c.stringMatch(c.SHA, verification.release) &&
    c.isCanonicalDate(verification.serverObservedAt) &&
    verification.serverObservedAt >= scope.firstObservedAt
  );
}

function validVerification(verification, scope) {
  return (
    validServerVerification(verification, scope) ||
    require("./observation-browser-evidence.cjs").validBrowserVerification(verification, scope)
  );
}

function browserProof(api, scope, release, now) {
  const { LifecycleStore } = require("./lifecycle-store.cjs");
  return require("./observation-browser-evidence.cjs").readBrowserVerification(
    new LifecycleStore(api, { now }),
    scope,
    release
  );
}

function validateRegistry(state) {
  if (
    !c.exact(state, ["version", "records"]) ||
    state.version !== 1 ||
    !c.record(state.records) ||
    Object.keys(state.records).length > maxGroups
  )
    throw Error("Invalid observation intake registry");
  const issues = new Set();
  const ids = new Set();
  for (const [key, row] of Object.entries(state.records)) {
    if (
      !c.exact(row, ["scope", "status", "verification"]) ||
      !validScope(row.scope) ||
      row.scope.fingerprint !== key ||
      issues.has(row.scope.issue) ||
      ids.has(row.scope.id) ||
      !statuses.includes(row.status) ||
      (row.status === "verified"
        ? !validVerification(row.verification, row.scope)
        : row.verification !== null)
    )
      throw Error("Invalid observation intake record");
    issues.add(row.scope.issue);
    ids.add(row.scope.id);
  }
  return state;
}

const registryFor = (api) =>
  new MetadataStore(api, "app-observations", () => ({ version: 1, records: {} }), validateRegistry);

function isBot(actor, { botId, botLogin }) {
  return actor?.login === botLogin && actor.id === botId && actor.type === "Bot";
}

function scopeForIssue(issue, { appId, botId, botLogin }) {
  if (
    issue?.state !== "open" ||
    !isBot(issue.user, { botId, botLogin }) ||
    typeof issue.body !== "string" ||
    issue.body.length > 1024 ||
    !Number.isFinite(Date.parse(issue.created_at))
  )
    return null;
  const app = issue.performed_via_github_app;
  if (app != null && (app.id !== appId || app.slug + "[bot]" !== botLogin)) return null;
  const lines = issue.body.split("\n");
  const marker = /^<!-- factory-observation:v1:([a-f0-9-]{36}):([a-f0-9]{64}) -->$/.exec(lines[0]);
  if (!marker) return null;
  const field = (line) => /\x60([^\x60]+)\x60$/.exec(line)?.[1];
  const scope = {
    issue: issue.number,
    id: marker[1],
    fingerprint: marker[2],
    routeKey: field(lines[4]),
    category: field(lines[5]),
    firstRelease: field(lines[6]),
    firstObservedAt: field(lines[7]),
    appId,
    botLogin,
    botId,
  };
  if (
    !validScope(scope) ||
    observationIssueNumber(issue, observationIssueText(scope), botLogin, botId) !== scope.issue
  )
    return null;
  return scope;
}

async function currentScope(api, number, settings) {
  try {
    const issue = await api.request("GET", ROOT + "/issues/" + number);
    return issue?.number === number ? scopeForIssue(issue, settings) : null;
  } catch (error) {
    if (error?.status === 404 || error?.status === 410) return null;
    throw error;
  }
}

async function boundedReceipt(response) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  try {
    if (
      response.redirected ||
      response.status !== 200 ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
      Number(response.headers.get("content-length")) > receiptByteCap
    )
      return null;
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > receiptByteCap) return null;
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function classifyReceipt(receipt, scope, now) {
  if (
    !c.exact(receipt, [
      "id",
      "fingerprint",
      "version",
      "category",
      "routeKey",
      "firstRelease",
      "release",
      "firstObservedAt",
      "lastObservedAt",
      "count",
      "evidenceStatus",
      "serverConfirmation",
      "publication",
    ]) ||
    receipt.version !== 1 ||
    ["id", "fingerprint", "category", "routeKey", "firstRelease", "firstObservedAt"].some(
      (key) => receipt[key] !== scope[key]
    ) ||
    !c.stringMatch(c.SHA, receipt.release) ||
    !c.isCanonicalDate(receipt.lastObservedAt) ||
    receipt.lastObservedAt < scope.firstObservedAt ||
    Date.parse(receipt.lastObservedAt) > now + 60_000 ||
    !Number.isSafeInteger(receipt.count) ||
    receipt.count < 1 ||
    receipt.count > 2147483647 ||
    !["current", "expired"].includes(receipt.evidenceStatus) ||
    !c.exact(receipt.publication, ["state", "issueNumber"])
  )
    return { status: "pending-receipt", retry: false };
  if (
    ["pending", "claimed", "uncertain", "held"].includes(receipt.publication.state) &&
    receipt.publication.issueNumber === null
  )
    return { status: "pending-receipt", retry: true };
  if (receipt.publication.state !== "published" || receipt.publication.issueNumber !== scope.issue)
    return { status: "pending-receipt", retry: false };
  const confirmation = receipt.serverConfirmation;
  if (confirmation === null) {
    if (
      receipt.evidenceStatus === "current" &&
      scope.routeKey !== "other" &&
      ["render-error", "unhandled-error"].includes(scope.category)
    )
      return { status: "browser-hint", release: receipt.release };
    return { status: "awaiting-verification", verification: null };
  }
  if (
    !c.exact(confirmation, ["release", "observedAt"]) ||
    !validServerVerification(
      { release: confirmation.release, serverObservedAt: confirmation.observedAt },
      scope
    ) ||
    confirmation.release !== receipt.release ||
    confirmation.observedAt > receipt.lastObservedAt ||
    receipt.evidenceStatus !== "current"
  )
    return { status: "pending-receipt", retry: false };
  return {
    status: "server-confirmed",
    verification: { release: confirmation.release, serverObservedAt: confirmation.observedAt },
  };
}

async function readEvidence(scope, settings, fetch, now, api) {
  try {
    const response = await fetch(APP_URL + "/api/factory/observations/" + scope.id, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json", Authorization: "Bearer " + settings.secret },
    });
    const data = await boundedReceipt(response);
    if (data === null)
      return { status: "pending-receipt", retry: !response.redirected && response.status === 404 };
    const receipt = classifyReceipt(data, scope, now());
    if (receipt.status !== "browser-hint") return receipt;
    const verification = await browserProof(api, scope, receipt.release, now);
    return verification
      ? { status: "browser-confirmed", verification }
      : { status: "awaiting-verification", verification: null };
  } catch {
    return { status: "pending-receipt", retry: false };
  }
}

async function currentRelease(api, fetch, release, head) {
  if ((await readLiveRelease(fetch).catch(() => null)) !== release) return false;
  if (release === head) return true;
  const comparison = await api.request("GET", ROOT + "/compare/" + release + "..." + head);
  return (
    comparison?.status === "ahead" &&
    comparison.behind_by === 0 &&
    comparison.merge_base_commit?.sha === release
  );
}

async function runIntake({
  env,
  event,
  services,
  api,
  fetch = globalThis.fetch,
  now = Date.now,
  sleep = delay,
  supervision,
}) {
  if (
    env.FACTORY_OBSERVATION_INTAKE_ENABLED !== "true" ||
    env.FACTORY_LIFECYCLE_MODE !== "runner-time"
  )
    return hold("OBSERVATION_INTAKE_DISABLED");
  const settings = readSettings(env);
  const context = runtimeContext(env);
  const opening = context.event === "issues";
  const trial = supervision && readObservationTrialPolicy(env);
  const stagePickup = supervision && require("./stage-pickup.cjs");
  const pickup = stagePickup?.readPickupSource(
    supervision.proof,
    supervision.store,
    supervision.api
  );
  if (
    !settings ||
    (supervision
      ? !pickup ||
        !["schedule", "timer"].includes(pickup.source) ||
        !stagePickup.pickupContext(env, pickup.funded === true ? "funded" : pickup.source) ||
        pickup.runId !== context.runId ||
        pickup.workflowSha !== context.workflowSha ||
        pickup.repositoryId !== settings.repositoryId ||
        !observationTrialWindowOpen(trial, now()) ||
        trial.repositoryId !== pickup.repositoryId ||
        trial.controllerSha !== pickup.workflowSha
      : !opening && context.event !== "schedule") ||
    context.workflowSha !== env.GITHUB_SHA ||
    !numericId(context.runId) ||
    !c.stringMatch(c.SHA, context.workflowSha) ||
    (opening &&
      (!publicRepository(event?.repository, settings.repositoryId) ||
        event.action !== "opened" ||
        !isBot(event.sender, settings) ||
        !isBot(event.issue?.user, settings) ||
        !issueId(event.issue?.number)))
  )
    return hold("HOLD_OBSERVATION_SOURCE");
  const assertCost = () => {
    if (env.CLAUDE_CODE_OAUTH_TOKEN) c.fail("Unexpected model credential", "PAID_PATH_FORBIDDEN");
    if (pickup?.funded === true) stagePickup.assertPickupCost({ env, services, now: now() });
    else assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
  };
  const assertRepo = async () => {
    assertCost();
    const [branch, repository] = await Promise.all([
      api.request("GET", ROOT + "/branches/main"),
      api.request("GET", ROOT),
    ]);
    if (
      branch?.protected !== true ||
      branch.commit?.sha !== context.workflowSha ||
      !publicRepository(repository, settings.repositoryId)
    )
      c.fail("Observation intake requires protected current main", "HOLD_OBSERVATION_SOURCE");
    if (supervision) {
      const { legacy, state } = await supervision.store.read();
      if (legacy || state.stopped || !observationTrialWindowOpen(trial, now()))
        c.fail("Observation trial is no longer active", "HOLD_OBSERVATION_SOURCE");
    }
  };
  try {
    assertCost();
    const producer = supervision ? null : await verifyProducer(api, context);
    if (
      opening &&
      (producer.actor?.login !== settings.botLogin || producer.actor.id !== settings.botId)
    )
      return hold("HOLD_OBSERVATION_SOURCE");
    await assertRepo();
    const allowed = (scope) => !trial || trial.fingerprints.includes(scope.fingerprint);
    const registry = registryFor(api);
    const save = async (scope, row, expected) =>
      registry.update(
        (state) => {
          const previous = state.records[scope.fingerprint];
          if (previous && !same(previous.scope, scope))
            c.fail("Observation scope already bound", "HOLD_OBSERVATION_SCOPE");
          if (previous && (row.status === "pending-receipt" || same(previous, row)))
            return { state, unchanged: true, row: previous };
          if (expected && !same(previous, expected))
            c.fail("Observation evidence advanced", "HOLD_OBSERVATION_SCOPE");
          state.records[scope.fingerprint] = row;
          return { state, row };
        },
        {
          allowMissing: true,
          beforeRef: async () => {
            if (!same(await currentScope(api, scope.issue, settings), scope))
              c.fail("Observation issue changed", "HOLD_OBSERVATION_SCOPE");
            if (trial && (await readLiveRelease(fetch)) !== trial.releaseSha)
              c.fail("Observation trial release changed", "HOLD_OBSERVATION_RELEASE");
            if (
              row.status === "verified" &&
              ((await readLiveRelease(fetch)) !== row.verification.release ||
                (row.verification.lifecycleId &&
                  !same(
                    await browserProof(api, scope, row.verification.release, now),
                    row.verification
                  )))
            )
              c.fail("Observation release changed", "HOLD_OBSERVATION_RELEASE");
            await assertRepo();
          },
        }
      );
    const verify = async (scope, inline, scheduledRelease) => {
      const pending = { scope, status: "pending-receipt", verification: null };
      const awaiting = { scope, status: "awaiting-verification", verification: null };
      const { row } = await save(scope, pending);
      assertCost();
      let evidence = await readEvidence(scope, settings, fetch, now, api);
      if (inline && evidence.retry) {
        for (const backoff of [500, 1000]) {
          await sleep(backoff);
          assertCost();
          evidence = await readEvidence(scope, settings, fetch, now, api);
          if (!evidence.retry) break;
        }
      }
      if (evidence.status === "pending-receipt") {
        if (row.status !== "verified") return row;
        if (scheduledRelease && row.verification.release !== scheduledRelease)
          return (await save(scope, awaiting, row)).row;
        c.fail("Current observation receipt unavailable", "HOLD_OBSERVATION_CURRENT_RECEIPT");
      }
      assertCost();
      if (
        ["server-confirmed", "browser-confirmed"].includes(evidence.status) &&
        (!trial || evidence.verification.release === trial.releaseSha) &&
        (await currentRelease(api, fetch, evidence.verification.release, context.workflowSha))
      )
        return (
          await save(scope, { scope, status: "verified", verification: evidence.verification }, row)
        ).row;
      return (await save(scope, awaiting, row)).row;
    };
    if (opening) {
      const scope = await currentScope(api, event.issue.number, settings);
      if (!scope) return hold("HOLD_OBSERVATION_SCOPE");
      const row = await verify(scope, true);
      return {
        ok: true,
        reason: "OBSERVATION_" + row.status.replaceAll("-", "_").toUpperCase(),
        issue: scope.issue,
        modelCalls: 0,
      };
    }

    const { state } = await registry.read({ allowMissing: true });
    const dueByFingerprint = new Map(
      Object.values(state.records)
        .filter(
          (row) =>
            allowed(row.scope) && (row.status !== "verified" || row.verification?.lifecycleId)
        )
        .map((row) => [row.scope.fingerprint, row.scope])
    );
    // The pinned publisher has one open issue per fixed observation group.
    // The bounded listing recovers events lost before intake could write its ref.
    const query = new URLSearchParams({
      state: "open",
      creator: settings.botLogin,
      sort: "created",
      direction: "asc",
      per_page: "50",
    });
    let scheduledRelease;
    try {
      const open = await api.request("GET", ROOT + "/issues?" + query);
      if (Array.isArray(open) && open.length <= maxGroups) {
        const discovered = new Map();
        const verifiedOpen = [];
        const conflicts = new Set();
        for (const issue of open) {
          const scope = scopeForIssue(issue, settings);
          if (!scope || !allowed(scope)) continue;
          const previous = state.records[scope.fingerprint];
          if (previous) {
            if (previous.status === "verified" && same(previous.scope, scope))
              verifiedOpen.push(previous);
            continue;
          }
          if (discovered.has(scope.fingerprint)) conflicts.add(scope.fingerprint);
          else discovered.set(scope.fingerprint, scope);
        }
        for (const [fingerprint, scope] of discovered) {
          if (!conflicts.has(fingerprint)) dueByFingerprint.set(fingerprint, scope);
        }
        // Refresh server confirmations when the live release advances. Browser
        // confirmations also rotate through the batch as discovery evidence changes.
        if (verifiedOpen.length) {
          assertCost();
          scheduledRelease = await readLiveRelease(fetch).catch(() => null);
          for (const { scope, verification } of verifiedOpen) {
            if (scheduledRelease && scheduledRelease !== verification.release)
              dueByFingerprint.set(scope.fingerprint, scope);
          }
        }
      }
    } catch {
      // Existing exact pending receipts still reconcile when listing is unavailable.
    }
    const due = [...dueByFingerprint.values()].sort((left, right) => left.issue - right.issue);
    let checked = 0;
    let verified = 0;
    if (due.length) {
      // Rotate through unresolved faults so permanent browser-only hints cannot starve the rest.
      const offset = (Math.floor(now() / recoveryInterval) * recoveryBatch) % due.length;
      const batch = [...due.slice(offset), ...due.slice(0, offset)].slice(0, recoveryBatch);
      for (const scope of batch) {
        try {
          const latest = await currentScope(api, scope.issue, settings);
          if (!same(latest, scope)) continue;
          checked++;
          if ((await verify(scope, false, scheduledRelease)).status === "verified") verified++;
        } catch (error) {
          if (
            ![
              "HOLD_OBSERVATION_SCOPE",
              "HOLD_OBSERVATION_RELEASE",
              "HOLD_OBSERVATION_CURRENT_RECEIPT",
            ].includes(error?.code)
          )
            throw error;
        }
      }
    }
    return { ok: true, reason: "OBSERVATION_RECOVERY", checked, verified, modelCalls: 0 };
  } catch (error) {
    const publicReasons = [
      "HOLD_OBSERVATION_SOURCE",
      "HOLD_OBSERVATION_SCOPE",
      "HOLD_OBSERVATION_RELEASE",
      "HOLD_OBSERVATION_CURRENT_RECEIPT",
      "HOLD_COST_CONFIGURATION",
      "PAID_PATH_FORBIDDEN",
    ];
    return hold(publicReasons.includes(error?.code) ? error.code : "HOLD_OBSERVATION_EVIDENCE");
  }
}

async function main(env = process.env) {
  const event = readJson(env.GITHUB_EVENT_PATH, 2000000);
  const policy = env.FACTORY_ZERO_COST_POLICY;
  if (typeof policy !== "string" || policy.length > 24000) return hold("HOLD_COST_CONFIGURATION");
  const services = JSON.parse(policy);
  const api = new GitHub({ token: env.GITHUB_TOKEN, retryReads: true });
  const result = await runIntake({ env, event, services, api });
  output(result, env);
  console.log(JSON.stringify(result));
  return result;
}

if (require.main === module)
  main().catch(() => {
    console.error("Observation intake could not verify its protected configuration");
    process.exitCode = 1;
  });

module.exports = {
  registryFor,
  runIntake,
  scopeForIssue,
  readSettings,
  classifyReceipt,
  readEvidence,
  currentRelease,
};
