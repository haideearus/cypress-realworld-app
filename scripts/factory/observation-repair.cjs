const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { assertObservationStageCost } = require("./observation-trial-cost.cjs");
const { criteriaHash, drillIssueReason } = require("./controller.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { readLiveRelease } = require("./deploy-render.cjs");
const {
  parseObservationTrialPolicy,
  allowsObservationTrialTriage,
  observationTrialWindowOpen,
  readObservationTrialPolicy,
  serializeObservationTrialPolicy,
} = require("./observation-trial-policy.cjs");
const {
  registryFor,
  scopeForIssue,
  readSettings,
  readEvidence,
  currentRelease,
} = require("./observation-intake.cjs");

const same = (left, right) => c.json(left) === c.json(right);
const enabled = (env) =>
  env?.FACTORY_LIFECYCLE_MODE === "runner-time" &&
  env.FACTORY_OBSERVATION_INTAKE_ENABLED === "true";
const admissionId = (origin) => "observation-repair-admit:" + origin.key;
const pickupGuards = new WeakMap();

function trialParentAllows(lifecycle, env, now) {
  const trial = readObservationTrialPolicy(env);
  if (trial === undefined) return lifecycle.observationTrial === undefined;
  return (
    observationTrialWindowOpen(trial, now) &&
    lifecycle.observationTrial === serializeObservationTrialPolicy(trial) &&
    lifecycle.phase === "triage" &&
    lifecycle.head === trial.controllerSha &&
    env.GITHUB_WORKFLOW_SHA === trial.controllerSha &&
    trial.fingerprints.includes(lifecycle.observationOrigin?.key)
  );
}

function trialContext(lifecycle, repository, releaseSha) {
  return {
    repository,
    controllerSha: lifecycle.head,
    releaseSha,
    fingerprint: lifecycle.observationOrigin?.key,
    phase: lifecycle.phase,
    receiptStatus: "verified",
  };
}

async function verifyCurrentTrialRelease(lifecycle, fetch) {
  const trial = parseObservationTrialPolicy(lifecycle.observationTrial);
  return Boolean(trial && (await readLiveRelease(fetch).catch(() => null)) === trial.releaseSha);
}

async function verifyTrialChild({ api, lifecycle, env, now, fetch }) {
  const configured = readObservationTrialPolicy(env);
  if (lifecycle.observationTrial === undefined) return configured === undefined;
  const trial = parseObservationTrialPolicy(lifecycle.observationTrial);
  if (
    !observationTrialWindowOpen(trial, now()) ||
    (Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_POLICY") &&
      serializeObservationTrialPolicy(configured) !== lifecycle.observationTrial) ||
    env.GITHUB_WORKFLOW_SHA !== trial.controllerSha
  )
    return false;
  const [main, repository, issue, release, { state }] = await Promise.all([
    api.request("GET", ROOT + "/branches/main"),
    api.request("GET", ROOT),
    currentIssue(api, lifecycle.issue),
    readLiveRelease(fetch),
    registryFor(api).read({ allowMissing: true }),
  ]);
  const row = state.records[lifecycle.observationOrigin.key];
  return (
    main?.protected === true &&
    main.commit?.sha === trial.controllerSha &&
    matchesRow(issue, row) &&
    row.verification?.release === release &&
    same(lifecycle.observationOrigin, originForScope(row.scope)) &&
    criteriaHash(issue) === lifecycle.criteriaHash &&
    allowsObservationTrialTriage(trial, trialContext(lifecycle, repository, release), now())
  );
}

function originForScope(scope) {
  return { key: scope.fingerprint, id: scope.id, scopeDigest: c.hash(scope) };
}

async function currentIssue(api, number) {
  try {
    const issue = await api.request("GET", ROOT + "/issues/" + number);
    return issue?.number === number ? issue : null;
  } catch (error) {
    if ([404, 410].includes(error?.status)) return null;
    throw error;
  }
}

function matchesRow(issue, row) {
  return row?.status === "verified" && same(scopeForIssue(issue, row.scope), row.scope);
}

// Read-only stage and observer jobs use the protected, immutable issue origin.
// The model-free parent additionally proves a fresh live receipt before dispatch.
async function readOrigin(api, issue) {
  if (
    typeof issue?.body !== "string" ||
    !issue.body.startsWith("<!-- factory-observation:v1:") ||
    !Number.isSafeInteger(issue.number) ||
    issue.number < 1
  )
    return null;
  const { state } = await registryFor(api).read({ allowMissing: true });
  const row = Object.values(state.records).find((value) => value.scope.issue === issue.number);
  return matchesRow(issue, row) ? originForScope(row.scope) : null;
}

async function verifiedCandidates(api, env, trial) {
  if (!enabled(env)) return [];
  const settings = readSettings(env);
  if (!settings) return [];
  const { state } = await registryFor(api).read({ allowMissing: true });
  const entries = [];
  for (const row of Object.values(state.records)) {
    if (
      row.status !== "verified" ||
      (trial &&
        (row.verification?.release !== trial.releaseSha ||
          !trial.fingerprints.includes(row.scope.fingerprint)))
    )
      continue;
    const issue = await currentIssue(api, row.scope.issue);
    if (issue && same(scopeForIssue(issue, settings), row.scope)) entries.push(issue);
  }
  return entries.sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.number - b.number
  );
}

function coversVerification(evidence, recorded) {
  if (!evidence.verification || evidence.verification.release !== recorded.release) return false;
  if (evidence.status === "browser-confirmed") return same(evidence.verification, recorded);
  return (
    evidence.status === "server-confirmed" &&
    typeof recorded.serverObservedAt === "string" &&
    evidence.verification.serverObservedAt >= recorded.serverObservedAt
  );
}

async function verifySource({
  api,
  lifecycle,
  env,
  services,
  now = Date.now,
  fetch = globalThis.fetch,
}) {
  if (
    !enabled(env) ||
    !lifecycle.observationOrigin ||
    lifecycle.issue === Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER) ||
    env.CLAUDE_CODE_OAUTH_TOKEN ||
    !trialParentAllows(lifecycle, env, now())
  )
    return false;
  const settings = readSettings(env);
  const head = env.GITHUB_WORKFLOW_SHA;
  if (!settings || !c.stringMatch(c.SHA, head) || head !== env.GITHUB_SHA) return false;

  assertObservationStageCost({ env, services, lifecycle, now: now() });
  const protectedRepository = async () => {
    const [main, repository] = await Promise.all([
      api.request("GET", ROOT + "/branches/main"),
      api.request("GET", ROOT),
    ]);
    return main?.protected === true &&
      main.commit?.sha === head &&
      publicRepository(repository, settings.repositoryId)
      ? repository
      : null;
  };
  if (!(await protectedRepository()) || (await productionIncident(api))) return false;
  const registry = registryFor(api);
  const { state } = await registry.read({ allowMissing: true });
  const row = state.records[lifecycle.observationOrigin.key];
  if (
    row?.status !== "verified" ||
    row.scope.issue !== lifecycle.issue ||
    !same(lifecycle.observationOrigin, originForScope(row.scope))
  )
    return false;
  const exactIssue = async () => {
    const issue = await currentIssue(api, lifecycle.issue);
    return (
      issue &&
      same(scopeForIssue(issue, settings), row.scope) &&
      criteriaHash(issue) === lifecycle.criteriaHash &&
      !(await drillIssueReason(api, issue))
    );
  };
  if (!(await exactIssue())) return false;

  const evidence = await readEvidence(row.scope, settings, fetch, now, api);
  if (
    !coversVerification(evidence, row.verification) ||
    !(await currentRelease(api, fetch, evidence.verification.release, head))
  )
    return false;
  const latest = (await registry.read()).state.records[lifecycle.observationOrigin.key];
  if (
    latest?.status !== "verified" ||
    !same(latest.scope, row.scope) ||
    !coversVerification(evidence, latest.verification) ||
    !(await exactIssue())
  )
    return false;

  const repository = await protectedRepository();
  const safe = repository && !(await productionIncident(api));
  const trial = readObservationTrialPolicy(env);
  if (safe && trial && !(await verifyCurrentTrialRelease(lifecycle, fetch))) return false;
  assertObservationStageCost({ env, services, lifecycle, now: now() });
  return (
    Boolean(safe) &&
    trialParentAllows(lifecycle, env, now()) &&
    (trial === undefined ||
      allowsObservationTrialTriage(
        trial,
        trialContext(lifecycle, repository, evidence.verification.release),
        now()
      ))
  );
}

function guardScope(lifecycle) {
  return c.hash([
    lifecycle.id,
    lifecycle.issue,
    lifecycle.head,
    lifecycle.criteriaHash,
    lifecycle.phase,
    lifecycle.observationOrigin,
    lifecycle.observationTrial,
  ]);
}

function pickupGuard({ store, api, proof, lifecycle, env, services, fetch }) {
  const { readPickupSource } = require("./stage-pickup.cjs");
  const source = readPickupSource(proof, store, api, lifecycle);
  const settings = readSettings(env ?? {});
  if (
    !source ||
    !settings ||
    source.repositoryId !== settings.repositoryId ||
    source.workflowSha !== env.GITHUB_WORKFLOW_SHA ||
    !lifecycle.observationOrigin
  )
    return null;
  const guard = Object.freeze({});
  pickupGuards.set(guard, {
    store,
    api,
    scope: guardScope(lifecycle),
    source,
    env,
    services,
    fetch,
  });
  return guard;
}

function checkPickupGuard(guard, store, lifecycle) {
  const record = pickupGuards.get(guard);
  if (!record || record.store !== store || record.scope !== guardScope(lifecycle)) return null;
  const { api, source, env, services, fetch } = record;
  const current = () =>
    enabled(env) &&
    env.FACTORY_ENABLED === "true" &&
    env.FACTORY_AUTOMATION_ENABLED === "true" &&
    (source.source !== "issues" || env.FACTORY_EVENT_PICKUP_ENABLED === "true") &&
    env.GITHUB_WORKFLOW_SHA === source.workflowSha &&
    require("./wake-contract.cjs").pickupWindowStart(store.now()) === source.window;
  return async () => {
    let verified = false;
    if (current()) {
      try {
        verified = await verifySource({
          api,
          lifecycle,
          env,
          services,
          fetch,
          now: () => store.now(),
        });
      } catch (error) {
        if (["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code)) throw error;
      }
    }
    if (!verified || !current())
      c.fail("Observation repair pickup no longer has current evidence", "HOLD_OBSERVATION_REPAIR");
  };
}

module.exports = {
  enabled,
  admissionId,
  readOrigin,
  verifiedCandidates,
  verifySource,
  pickupGuard,
  checkPickupGuard,
  trialParentAllows,
  verifyCurrentTrialRelease,
  verifyTrialChild,
};
