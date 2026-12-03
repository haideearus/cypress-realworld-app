const c = require("./lifecycle-contract.cjs");
const { OWNER, REPOSITORY } = require("./policy.cjs");
const { assertSubscriptionEnv, assertZeroCostConfig } = require("./cost-guard.cjs");
const {
  readObservationTrialPolicy,
  serializeObservationTrialPolicy,
  observationTrialWindowOpen,
} = require("./observation-trial-policy.cjs");
const { selectProfile, OBSERVATION_TRIAL_SCOPE } = require("./resource-policy.cjs");

const hold = () => c.fail("Observation trial cost evidence unavailable", "HOLD_COST_CONFIGURATION");
const utc = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

// For new actions inside the authenticated observation trial only. Caller still proves
// the protected controller and exact ledger/worker authorization before any side effect.
function assertObservationTrialCost({ env, controllerSha, receipt, now = Date.now() }) {
  assertSubscriptionEnv(env, false);
  if (env.CLAUDE_CODE_OAUTH_TOKEN)
    c.fail("The observation trial cannot receive model credentials", "PAID_PATH_FORBIDDEN");
  const trial = readObservationTrialPolicy(env);
  if (!observationTrialWindowOpen(trial, now) || trial.repositoryId !== "1453935262" ||
    trial.controllerSha !== controllerSha || env.GITHUB_WORKFLOW_SHA !== controllerSha ||
    env.GITHUB_REPOSITORY !== REPOSITORY || env.FACTORY_REPOSITORY_PRIVATE !== "false" ||
    env.FACTORY_LIFECYCLE_MODE !== "runner-time" || env.FACTORY_RUNNER_CLASS !== "github-standard-public" ||
    ![undefined, "", "false"].includes(env.FACTORY_EXTERNAL_PICKUP_ENABLED)) hold();

  const profile = selectProfile("ticket", OBSERVATION_TRIAL_SCOPE);
  const jobs = profile.profile?.jobs;
  if (!profile.ok || env.FACTORY_CLAUDE_RUNTIME !== profile.profile.runtime ||
    !c.exact(jobs, ["triage", "completion"]) || jobs.triage.length !== 2 || jobs.completion.length !== 1 ||
    [jobs.triage[0].key, jobs.triage[1].key, jobs.completion[0].key].join(",") !== "stage,observe,complete" ||
    [...jobs.triage, ...jobs.completion].some((job) => job.recordsTokens !== false)) hold();

  if (!c.exact(receipt, ["version", "scope", "repository", "repositoryId", "owner", "ownerId", "verifiedAt",
    "validUntil", "proofDigest", "trialPolicyDigest", "resourcePolicyDigest", "controls"]) ||
    receipt.version !== 1 || receipt.scope !== "model-free-observation-queue-trial" ||
    receipt.repository !== REPOSITORY || receipt.repositoryId !== 1453935262 ||
    receipt.owner !== OWNER || receipt.ownerId !== 101267861 ||
    !utc(receipt.verifiedAt) || !utc(receipt.validUntil) || Date.parse(receipt.verifiedAt) > now ||
    Date.parse(receipt.validUntil) <= now || !c.stringMatch(c.DIGEST, receipt.proofDigest) ||
    receipt.trialPolicyDigest !== trial.digest || receipt.resourcePolicyDigest !== profile.digest) hold();

  const { controls } = receipt;
  if (!c.exact(controls, ["github", "render", "neon"]) ||
    !c.exact(controls.github, ["actionsBudgetUsd", "stopUsage", "runner"]) ||
    controls.github.actionsBudgetUsd !== 0 || controls.github.stopUsage !== true ||
    controls.github.runner !== "github-standard-public" ||
    !c.exact(controls.render, ["workspacePlan", "servicePlan", "paidOverages"]) ||
    controls.render.workspacePlan !== "hobby" || controls.render.servicePlan !== "free" ||
    controls.render.paidOverages !== false ||
    !c.exact(controls.neon, ["plan"]) || controls.neon.plan !== "free") hold();

  return { verified: true, policyDigest: c.hash(receipt), trialPolicyDigest: trial.digest,
    resourcePolicyDigest: profile.digest, capRunnerMs: profile.profile.totalRunnerMs };
}

function readObservationTrialCostReceipt(env) {
  const raw = env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT;
  if (typeof raw !== "string" || raw.length > 4096) hold();
  try {
    return JSON.parse(raw);
  } catch {
    return hold();
  }
}

function assertObservationStageCost({ env, services, lifecycle, now }) {
  if (!Object.hasOwn(env, "FACTORY_OBSERVATION_TRIAL_COST_RECEIPT") ||
    (!lifecycle?.observationTrial && !env.FACTORY_OBSERVATION_TRIAL_COST_RECEIPT))
    return assertZeroCostConfig({ env, services, requiresModel: false, now });
  const trial = readObservationTrialPolicy(env);
  if (!trial || lifecycle?.kind !== "ticket" || lifecycle.phase !== "triage" ||
    lifecycle.observationTrial !== serializeObservationTrialPolicy(trial) ||
    !trial.fingerprints.includes(lifecycle.observationOrigin?.key) || !lifecycle.runnerBudget?.profile)
    return hold();
  const evidence = assertObservationTrialCost({
    env, controllerSha: lifecycle.head, receipt: readObservationTrialCostReceipt(env), now,
  });
  if (c.hash(lifecycle.runnerBudget.profile) !== evidence.resourcePolicyDigest) return hold();
  return evidence;
}

module.exports = { assertObservationTrialCost, assertObservationStageCost, readObservationTrialCostReceipt };
