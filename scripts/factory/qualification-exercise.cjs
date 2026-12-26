// The first-pass permit for this one owner exercise is opt-in. The measured
// controller, SDK, trial issue and policy must all match the protected record.
const c = require("./lifecycle-contract.cjs");
const issue = 418;
const criteriaHash = "35ccd8b0fdddb2279d2350cdf6a86e400d4401c823cd5807aeb777f36c779500";
const policyId = "bf323cd2965fe13b72ebb3060c2c1f82a78f1b24e092f5f9b0b26627181f7721";
const lifecycleId = "lc-" + c.hash("issue:" + issue);
const exercise = "one-turn-checkpoint";
const testFile = "src/utils/__tests__/amountRangePrecision.test.ts";
const sourceFile = "src/utils/transactionUtils.ts";
const interruption = "error_max_turns";
const codingLimit = 1200000;
const firstLimit = codingLimit * 3 / 4;
const recovery = "one-turn-checkpoint-recovery";
const priorGrant = "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5";
const priorCharge = 21780;
const priorHead = "a460dbf29ca56b45b6a8225b161781431041a36d";
const heldDigest = "63864238124b22ecfad337f09a68be8057fa56b98f26a11ad27d2f6ce302a4c3";
const previousPermit = "9d5825c7fbbd95e6d926198081cd7996f827797bfe96239ea6c654b28878a747";
const rebaseId = "qualification-recovery:418:" + heldDigest;

function allowance(scope) {
  return scope?.exercise === recovery ? codingLimit - priorCharge : codingLimit;
}

function firstAllocation(scope) {
  const available = allowance(scope);
  return available - Math.floor(available / 4);
}

// Return null for altered history. Older, never-recovered receipts still
// validate on their original controller. They cannot consume this permit.
function debit(lifecycle) {
  const grant = lifecycle?.runnerBudget?.grants?.[priorGrant];
  if (!grant) return 0;
  return c.hash(grant) === "92352d1bcd65dc762bceffe5ed51b8984c4f5fe96a39daf415cad67290081803"
    ? priorCharge : null;
}

function requeue(before, head) {
  if (!matchesTicket(before) || c.hash(before) !== heldDigest || debit(before) !== priorCharge ||
      !c.stringMatch(c.SHA, head) || head === before.head ||
      require("./resource-policy.cjs").availableClaudeUsage(before.runnerBudget, "code") !== codingLimit - priorCharge)
    return null;
  return { ...before, head, reason: null, status: "queued" };
}

function recoveryMatches(state, lifecycle, scope) {
  const mutation = state.mutations?.[rebaseId];
  if (scope?.exercise !== recovery) return !mutation && debit(lifecycle) === 0;
  return selected(scope) && matchesTicket(lifecycle) && debit(lifecycle) === priorCharge &&
    lifecycle.head !== priorHead && state.sources?.["issue:" + issue] === lifecycleId &&
    mutation?.operation === "update" && mutation.lifecycleId === lifecycleId &&
    mutation.path === "mutations/" + c.hash(rebaseId) + ".json" && c.stringMatch(c.DIGEST, mutation.digest);
}

function selected(scope) {
  return [exercise, recovery].includes(scope?.exercise) && scope.issue === issue && scope.criteriaHash === criteriaHash &&
    scope.policyId === policyId && !Object.hasOwn(scope, "codeContinuation");
}

function controls(env, { preparing = false } = {}) {
  return env?.FACTORY_ORDINARY_PILOT_ISSUE === String(issue) &&
    env.FACTORY_LIFECYCLE_MODE === "runner-time" && env.FACTORY_ENABLED === "true" &&
    env.FACTORY_AUTOMATION_ENABLED === (preparing ? "false" : "true") &&
    env.FACTORY_ORDINARY_PICKUP_ENABLED === "false" &&
    env.FACTORY_AUTOMERGE_ENABLED === "false" && env.FACTORY_DEPLOYMENT_HOLD === "true" &&
    env.FACTORY_MAX_CONCURRENT_TICKETS === "1" && env.FACTORY_EVENT_PICKUP_ENABLED === "false" &&
    env.FACTORY_DISCOVERY_ENABLED === "false" &&
    [env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED, env.FACTORY_EXTERNAL_PICKUP_ENABLED]
      .every(value => [undefined, "", "false"].includes(value)) &&
    [env.FACTORY_OBSERVATION_TRIAL_POLICY, env.FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION]
      .every(value => value === undefined || value === "");
}

const pinned = env => env?.FACTORY_ORDINARY_PILOT_ISSUE === String(issue);

async function readControls(read) {
  const keys = [
    "FACTORY_LIFECYCLE_MODE", "FACTORY_ENABLED", "FACTORY_AUTOMATION_ENABLED", "FACTORY_AUTOMERGE_ENABLED",
    "FACTORY_ORDINARY_PILOT_ISSUE", "FACTORY_ORDINARY_PICKUP_ENABLED", "FACTORY_DEPLOYMENT_HOLD",
    "FACTORY_MAX_CONCURRENT_TICKETS", "FACTORY_EVENT_PICKUP_ENABLED", "FACTORY_DISCOVERY_ENABLED",
    "FACTORY_OBSERVATION_TRIAL_POLICY", "FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION",
    "FACTORY_FUNCTIONAL_DISCOVERY_ENABLED", "FACTORY_EXTERNAL_PICKUP_ENABLED",
  ];
  return Object.fromEntries(await Promise.all(keys.map(async key => [key, await read(key, true)])));
}

function witness(env, tick, now) {
  if (!controls(env) || !Number.isSafeInteger(tick)) return null;
  const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
  const expiresAt = new Date(tick + PICKUP_WINDOW_MS).toISOString();
  return require("./ordinary-handoff.cjs").scopeWitness({
    plan: { expiresAt }, selector: c.json({ issue, criteriaHash, policyId, exercise }), tick, now,
  });
}

function permitAt(now, cost) {
  const { installedPilotCapability, installedRoleCapability } = require("./runtime-authority.cjs");
  const { pilotCostDigest } = require("./pilot-runtime-scope.cjs");
  const pilot = installedPilotCapability("code", { issue, criteriaHash, policyId, now });
  if (!selected(pilot?.scope) || installedRoleCapability("code") || installedRoleCapability("review") ||
      (cost !== undefined && (!cost || pilotCostDigest(pilot) !== cost.costPolicyDigest ||
        pilot.scope.expiresAt !== cost.costPolicyExpiresAt))) return null;
  return pilot;
}

function mergeMode(env) {
  return env?.FACTORY_AUTOMERGE_ENABLED === "true" &&
    controls({ ...env, FACTORY_AUTOMERGE_ENABLED: "false" });
}

function pickupWitness(env, tick, now) {
  if (!mergeMode(env)) return witness(env, tick, now);
  if (!Number.isSafeInteger(tick)) return null;
  const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
  const expiresAt = new Date(tick + PICKUP_WINDOW_MS).toISOString();
  return require("./ordinary-handoff.cjs").scopeWitness({
    plan: { expiresAt }, selector: c.json({ issue, criteriaHash, policyId, exercise, phase: "merge" }), tick, now,
  });
}

function matchesTicket(lifecycle) {
  return lifecycle?.id === lifecycleId && lifecycle.issue === issue && lifecycle.sourceKey === "issue:" + issue &&
    lifecycle.kind === "ticket" && lifecycle.criteriaHash === criteriaHash && lifecycle.policyId === policyId &&
    lifecycle.runnerBudget?.claudeUsageCapMicroUsd === 1500000 && c.record(lifecycle.runnerBudget.grants);
}

function settledRoles(lifecycle) {
  if (!matchesTicket(lifecycle)) return null;
  const grants = lifecycle.runnerBudget.grants;
  const spent = debit(lifecycle);
  if (spent === null) return null;
  const sessions = Object.entries(grants).filter(([id]) => id !== priorGrant).map(([, grant]) => grant);
  const group = phase => sessions.filter(grant => grant.phase === phase);
  const completed = phase => group(phase).length === 1 && group(phase)[0].status === "settled";
  if (!["code", "review", "ci", "review-check"].every(completed) ||
      Object.values(grants).some(grant => grant.status === "overrun")) return null;
  const [code] = group("code"), [review] = group("review");
  const { hasReportedModelUsage } = require("./resource-policy.cjs");
  if (code.claudeUsageMicroUsd !== codingLimit - spent || grants[lifecycle.normalReviewGrantId] !== review ||
      !hasReportedModelUsage(code) || !hasReportedModelUsage(review)) return null;
  return { code, review, ci: group("ci")[0], gate: group("review-check")[0] };
}

// Enabling protected merge rotates the pickup witness. No coding or review
// grant can be issued under this second witness, including on a replay.
function claimInMode(env, lifecycle, current) {
  if (!mergeMode(env)) return controls(env) && canClaim(lifecycle, current);
  if (lifecycle?.phase !== "merge" || !settledRoles(lifecycle)) return false;
  const grants = lifecycle.runnerBudget.grants;
  const merges = Object.keys(grants).filter(key => grants[key].phase === "merge");
  return current === undefined ? !merges.length
    : merges.length === 1 && merges[0] === current && grants[current].status === "reserved";
}

function ciScope(state) {
  const ids = new Set([lifecycleId]);
  for (const row of Object.values(state.nativeMerges ?? {})) {
    if (row.ticketId !== lifecycleId || row.resolution !== null || !c.stringMatch(c.SHA, row.releaseSha)) continue;
    const id = state.sources["release:" + row.releaseSha];
    if (id) ids.add(id);
  }
  return ids;
}

function canClaim(lifecycle, current) {
  if (!matchesTicket(lifecycle) || !["triage", "code", "review"].includes(lifecycle.phase)) return false;
  const grants = lifecycle.runnerBudget.grants;
  if (current !== undefined && (grants[current]?.phase !== lifecycle.phase || grants[current].status !== "reserved"))
    return false;
  const spent = debit(lifecycle);
  if (spent === null || (spent && (lifecycle.head === priorHead || lifecycle.phase === "triage" ||
      lifecycle.status === "held-evidence" || current === priorGrant ||
      (current && lifecycle.phase === "code" && grants[current].claudeUsageMicroUsd !== codingLimit - spent))))
    return false;
  const earlier = Object.entries(grants).filter(([id]) => id !== current && id !== priorGrant)
    .map(([, grant]) => grant);
  const code = earlier.filter(grant => grant.phase === "code");
  return !earlier.some(grant => grant.phase === lifecycle.phase || grant.status === "overrun" ||
      ["merge", "review"].includes(grant.phase)) && (lifecycle.phase === "review"
    ? code.length === 1 && code[0].status === "settled" && code[0].claudeUsageMicroUsd === codingLimit - spent
    : code.length === 0);
}

function role(resuming) {
  return {
    tools: [...require("./role-policy.cjs").FILE_TOOLS],
    editablePaths: resuming ? [sourceFile, ".factory-output/evidence.md"] : [testFile],
  };
}

function openingPrompt(root) {
  return [
    "You are writing the failing regression test for the reviewed scope of ticket 418 in a synthetic demo.",
    "This first session has one turn. Use Write as your first and only tool call.",
    "Create " + require("node:path").join(root, testFile) + " containing a concise deterministic Vitest regression.",
    "Import test and expect from vitest. Import padAmountWithZeros, amountToSliderValue and amountRangeValueText from ../transactionUtils.",
    "Check the actual helpers. Round trips from integer cents 0 through 100000 must retain the exact integer, including 2007.",
    "Check that 2007 displays as $20.07, a whole step maps to 1000 cents and 1.0001 rounds upward to 1001.",
    "Use a simple loop with a single assertion on the failures. No changes to application code in this turn.",
    "Do not execute commands, tests, network requests or subagents. Do not write evidence or other files.",
    "A new isolated coding session will receive the checked test and implement the fix.",
  ].join(" ");
}

function validTest(files) {
  return Array.isArray(files) && files.length === 1 && files[0]?.path === testFile &&
    files[0].mode === "100644" && typeof files[0].content === "string" &&
    files[0].content.trim().length > 0 && Buffer.byteLength(files[0].content) <= 8192;
}

function verifyExercise(packet, identity, allowance) {
  const marker = packet.exercise;
  const files = packet.bundle?.files;
  if (identity.lifecycleId !== lifecycleId || identity.criteriaHash !== criteriaHash ||
      !packet.progress || ![codingLimit, codingLimit - priorCharge].includes(allowance) || !Array.isArray(files) || files.length !== 2 ||
      !c.exact(marker, ["interruption", "testDigest", "filesDigest"]) ||
      marker.interruption !== interruption || marker.filesDigest !== c.hash(files)) return false;
  const test = files.filter(row => row?.path === testFile);
  return validTest(test) && c.hash(test) === marker.testDigest &&
    files.some(file => file?.path === sourceFile && file.mode === "100644" &&
      typeof file.content === "string" && file.content.trim().length > 0);
}
module.exports = {
  issue, criteriaHash, policyId, lifecycleId, exercise, testFile, sourceFile, interruption,
  recovery, priorGrant, priorCharge, priorHead, previousPermit, heldDigest, rebaseId,
  debit, allowance, firstAllocation, requeue, recoveryMatches,
  codingLimit, firstLimit, selected, controls, pinned, readControls, canClaim, witness, permitAt,
  role, openingPrompt, validTest, verifyExercise,
  mergeMode, pickupWitness, claimInMode, settledRoles, ciScope,
};
