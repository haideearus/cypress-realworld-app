const c = require("./lifecycle-contract.cjs");
const d = require("./dependency-contract.cjs");
const { ROOT } = require("./github.cjs");
const ci = require("./native-ci-index.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { weeklyMainMatches } = require("./feature-contract.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");
const alerts = require("./dependency-alert-repair.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");

const hold = (reason) => ({ ok: false, reason });
const scopeKey = (key) => "dependency-alert:" + key;
const fixKey = (name, fix) => "dependency-fix:" + c.hash({ name, fix });

function enabled(env) {
  return env?.FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED === "true";
}

function targetFor(lifecycle) {
  const origin = lifecycle.dependencyOrigin;
  return {
    event: "pull_request",
    head: lifecycle.head,
    headBranch: d.alertBranch(origin.key),
    pullRequest: origin.pullRequest,
    repositoryId: origin.repositoryId,
    actorId: origin.actorId,
    workflowSha: origin.base,
    workflowBlob: ci.CI_WORKFLOW_BLOB,
  };
}

async function readExactProposal(api, key, { base, repositoryId, appSlug }, registry) {
  const store = alerts.storeFor(api);
  registry ??= await store.read({ allowMissing: true });
  const row = registry.state.records[key];
  if (!row || row.phase !== "ready" || row.base !== base) return null;
  const config = { alertRepair: true, appSlug };
  try {
    await alerts.verifyAlertGitDiff(api, row);
    if ((await weeklyMainMatches(api, base)) !== true) return null;
    const pr = d.prOK(await api.request("GET", ROOT + "/pulls/" + row.pr), false, config);
    if (
      pr.number !== row.pr ||
      pr.head.ref !== d.alertBranch(key) ||
      pr.head.sha !== row.head ||
      !publicRepository(pr.head.repo, repositoryId) ||
      !publicRepository(pr.base.repo, repositoryId) ||
      !ci.numericId(String(pr.user.id))
    )
      return null;
    const read = await alerts.verifyAlertPR(api, pr, config, store);
    if (c.json(read) !== c.json(row)) return null;
    return {
      head: row.head,
      origin: {
        key,
        name: row.name,
        fix: row.candidate,
        issue: row.issue,
        pullRequest: row.pr,
        appSlug,
        actorId: String(pr.user.id),
        repositoryId,
        base,
      },
    };
  } catch {
    return null;
  }
}

async function matchesCurrentProposal(api, lifecycle) {
  const origin = lifecycle.dependencyOrigin;
  if ((await weeklyMainMatches(api, origin.base)) !== true) return false;
  const candidate = await readExactProposal(api, origin.key, origin);
  return candidate?.head === lifecycle.head && c.json(candidate.origin) === c.json(origin);
}

async function checkAdmission(input, source, origin) {
  const { store, api, env, services } = input;
  if (
    !enabled(env) ||
    env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
    env.FACTORY_ENABLED !== "true" ||
    env.FACTORY_AUTOMATION_ENABLED !== "true" ||
    env.GITHUB_WORKFLOW_SHA !== source.workflowSha ||
    env.FACTORY_GITHUB_APP_SLUG !== origin.appSlug ||
    pickupWindowStart(store.now()) !== source.window
  )
    c.fail("Dependency pickup changed", "HOLD_DEPENDENCY_SOURCE");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) c.fail("Paid path forbidden", "PAID_PATH_FORBIDDEN");
  assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
  if (
    (await require("./ci-admission.cjs").workflowAt(api, source.workflowSha)) !==
    ci.CI_WORKFLOW_BLOB
  )
    c.fail("Dependency CI workflow changed", "HOLD_CI_PROVENANCE");
  if (await productionIncident(api))
    c.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
  if ((await weeklyMainMatches(api, origin.base)) !== true)
    c.fail("Dependency base changed", "HOLD_DEPENDENCY_SOURCE");
}

async function prepareDependencyCI(input, snapshot) {
  const { store, api, env, services, proof } = input;
  const source = require("./stage-pickup.cjs").readPickupSource(proof, store, api);
  const appSlug = env?.FACTORY_GITHUB_APP_SLUG;
  if (!source || !enabled(env) || !c.stringMatch(/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/, appSlug))
    return hold("HOLD_DEPENDENCY_SOURCE");
  const config = { base: source.workflowSha, repositoryId: source.repositoryId, appSlug };
  const registry = await alerts.storeFor(api).read({ allowMissing: true });
  const records = Object.entries(registry.state.records);
  const sources = snapshot.state.sources;
  const priorFixes = new Set(
    records
      .filter(
        ([key, row]) =>
          row.candidate &&
          (sources[scopeKey(key)] || sources["issue:" + row.pr] || sources["issue:" + row.issue])
      )
      .map(([, row]) => fixKey(row.name, row.candidate))
  );
  const fresh = records
    .filter(([, row]) => row.phase === "ready" && row.base === config.base)
    .sort(([, a], [, b]) => a.day.localeCompare(b.day) || a.issue - b.issue);
  let postponed = hold("NO_DEPENDENCY_CANDIDATE");
  for (const [key, row] of fresh) {
    const id = sources[scopeKey(key)];
    if (id) {
      const current = (await store.load(id, snapshot)).lifecycle;
      if (current.legacy || !current.dependencyOrigin)
        postponed = hold("HOLD_DEPENDENCY_LEGACY_USAGE");
      else if (
        current.head !== row.head ||
        current.dependencyOrigin.issue !== row.issue ||
        current.dependencyOrigin.pullRequest !== row.pr ||
        current.dependencyOrigin.name !== row.name ||
        current.dependencyOrigin.fix !== row.candidate
      )
        postponed = hold("HOLD_DEPENDENCY_PROPOSAL_CHANGED");
      continue;
    }
    const alias = fixKey(row.name, row.candidate);
    if (sources[alias]) {
      postponed = hold("HOLD_DEPENDENCY_SCOPE_EXISTS");
      continue;
    }
    if (priorFixes.has(alias)) {
      postponed = hold("HOLD_DEPENDENCY_LEGACY_USAGE");
      continue;
    }
    const candidate = await readExactProposal(api, key, config, registry);
    if (!candidate) {
      postponed = hold("HOLD_DEPENDENCY_SOURCE");
      continue;
    }
    const { origin, head } = candidate;
    await checkAdmission(input, source, origin);
    const sourceKey = scopeKey(key);
    const criteriaHash = c.dependencyCriteria(origin);
    const selectProfile =
      store.selectRunnerProfile || require("./resource-policy.cjs").selectProfile;
    const selected = selectProfile("ticket");
    if (!selected?.ok || !selected.profile) return hold("HOLD_POLICY_NOT_SELECTED");
    const lifecycle = require("./resource-policy.cjs").initializeRunnerBudget(
      {
        id: c.resolveRoot({ sourceKey, criteriaHash }).id,
        kind: "ticket",
        sourceKey,
        issue: null,
        criteriaHash,
        phase: "ci",
        status: "queued",
        head,
        policyId: "unselected",
        approved: c.zero(),
        consumed: c.zero(),
        reserved: c.zero(),
        reviewReserve: c.zero(),
        nextEligibleAt: null,
        reason: null,
        amendments: [],
        legacy: null,
        dependencyOrigin: origin,
      },
      selected.profile
    );
    if (selected.digest !== lifecycle.policyId) return hold("HOLD_POLICY_NOT_SELECTED");
    return {
      ok: true,
      lifecycle,
      alias,
      async beforeRef() {
        await checkAdmission(input, source, origin);
        if (
          !(await matchesCurrentProposal(api, lifecycle)) ||
          pickupWindowStart(store.now()) !== source.window
        )
          c.fail("Dependency proposal changed before admission", "HOLD_DEPENDENCY_SOURCE");
        assertZeroCostConfig({ env, services, requiresModel: false, now: store.now() });
      },
    };
  }
  return postponed;
}

const isDependencyReview = (lifecycle) =>
  Boolean(lifecycle.dependencyOrigin && lifecycle.phase === "review");

function dependencyReviewCIBinding(snapshot, lifecycle, candidate) {
  if (
    !isDependencyReview(lifecycle) ||
    !ci.numericId(candidate?.runId) ||
    !ci.positive(candidate.runAttempt)
  )
    return false;
  const target = targetFor(lifecycle);
  const key = ci.routeKey(target);
  const route = snapshot.state.nativeCI?.[key];
  const binding = route?.attempts[candidate.runAttempt];
  const grant = lifecycle.runnerBudget?.grants[ci.runnerGrantId(key, candidate.runAttempt)];
  return route?.lifecycleId === lifecycle.id &&
    c.json(route.target) === c.json(target) &&
    binding?.pullRequest === target.pullRequest &&
    binding.runId === candidate.runId &&
    grant?.phase === "ci" &&
    grant.status === "settled" &&
    grant.run?.runId === candidate.runId &&
    grant.run.runAttempt === candidate.runAttempt
    ? { route, key }
    : null;
}

async function settledDependencyReviewCI(api, snapshot, lifecycle, candidate) {
  const binding = dependencyReviewCIBinding(snapshot, lifecycle, candidate);
  if (!binding) return false;
  const observed = await require("./ci-admission.cjs").readHistoricalSettledCI({
    api,
    lifecycle,
    ...binding,
    ...candidate,
  });
  return observed.ok;
}

async function dependencyReviewEvidence({ api, store, lifecycle, env }) {
  const origin = lifecycle.dependencyOrigin;
  if (
    !origin ||
    lifecycle.phase !== "review" ||
    (env &&
      (!enabled(env) ||
        env.FACTORY_GITHUB_APP_SLUG !== origin.appSlug ||
        env.GITHUB_WORKFLOW_SHA !== origin.base))
  )
    return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  try {
    if (await productionIncident(api)) return hold("PRODUCTION_INCIDENT_ACTIVE");
    return await require("./ci-admission.cjs").currentPullCI({
      store,
      api,
      lifecycleId: lifecycle.id,
      head: lifecycle.head,
      branch: d.alertBranch(origin.key),
      pullRequest: origin.pullRequest,
    });
  } catch {
    return hold("HOLD_DEPENDENCY_REVIEW_EVIDENCE");
  }
}

module.exports = {
  enabled,
  matchesCurrentProposal,
  prepareDependencyCI,
  targetFor,
  isDependencyReview,
  dependencyReviewCIBinding,
  settledDependencyReviewCI,
  dependencyReviewEvidence,
};
