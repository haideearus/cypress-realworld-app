// The first-pass permit for this one owner exercise is opt-in. The measured
// controller, SDK, trial issue and policy must all match the protected record.
const c = require("./lifecycle-contract.cjs");
// Each profile is constructed here, never from a workflow input. Earlier
// exercises must still verify under their original limits and history.
// The later exercises share an isolated two-session submission protocol.
// Only the original #418 profile can select any historical recovery.
const receiverTicket = Object.freeze({
  title: "Hide pending request actions when the recipient identity is missing",
  body: "TransactionDetail uses receiverIsCurrentUser to decide whether to show Accept and Reject. The helper treats two missing IDs, two empty IDs and two whitespace-only IDs as a match. A local test reproduced all three cases on 270f3d5b.\n\nOnly return true for two identical nonblank string IDs. Do not trim valid IDs before comparing. Keep exact matches working and leave both inputs unchanged. Cover distinct, missing, empty and whitespace-only IDs with synthetic data and no network. Change only receiverIsCurrentUser in src/utils/transactionUtils.ts and add src/utils/__tests__/receiverIdentity.test.ts.",
});
const receiverCriteria = "4abd13b2c9d2cf80f0cc0a9f19f6f9a5c810ae4e4c6a5ca23523956335e2ccc4";
const receiverExercise = "receiver-identity-checkpoint";
const priorRegistry = "c739acf4b504f8621426a88160295a2e3b05346e2a9e9ad06bd456c1ca6b9acf";

function profile(kind, futureIssue) {
const label = kind === "label";
const exactFunds = kind === "balance";
const calendar = kind === "calendar";
const displayName = kind === "display-name";
const receiverIdentity = kind === "receiver-identity";
const amountBounds = kind === "bounds";
const retry = amountBounds ? require("./bounds-recovery.cjs") : null;
const correction = retry?.correction;
const singleCheckpoint = label || exactFunds || calendar || amountBounds || displayName || receiverIdentity;
const needsMeasurement = calendar || amountBounds || displayName || receiverIdentity;
const issue = receiverIdentity ? futureIssue :
  displayName ? 503 : amountBounds ? 483 : calendar ? 464 : exactFunds ? 457 : label ? 443 : 418;
const criteriaHash = receiverIdentity ? receiverCriteria :
  displayName ? "ae8c72aa9d22d805613271c3890d1aadd11f3782f77e0b01a04aeea2cf000b04" :
  amountBounds ? "f62e24480c7576729ebee2712d7f58d7a6c024687a3ccf21087e4d460b599e7e" :
  calendar ? "60594fb8f400e940a352c3767b4583c2e4f474734687ce33ee301c846cda7c5e" :
  exactFunds ? "9207e18a258034bbe706fa8f41cc7c0ed0c21617eb72692fa9ea4c2a133ab68e" :
  label ? "a4655d2e91e220f95a72f12249fb019090ea45758b1bbd5a70d9cc29c0c846b8" : "35ccd8b0fdddb2279d2350cdf6a86e400d4401c823cd5807aeb777f36c779500";
const policyId = "bf323cd2965fe13b72ebb3060c2c1f82a78f1b24e092f5f9b0b26627181f7721";
const lifecycleId = "lc-" + c.hash("issue:" + issue);
const exercise = receiverIdentity ? receiverExercise :
  displayName ? "display-name-checkpoint" : amountBounds ? "amount-bounds-checkpoint" : calendar ? "calendar-checkpoint" : exactFunds ? "balance-checkpoint" : label ? "amount-label-checkpoint" : "one-turn-checkpoint";
const testFile = receiverIdentity ? "src/utils/__tests__/receiverIdentity.test.ts" :
  displayName ? "src/utils/__tests__/displayNameSpacing.test.ts" :
  amountBounds ? "src/__tests__/transactionAmountBounds.test.ts" :
  calendar ? "src/utils/__tests__/transactionCalendarYear.test.ts" :
  exactFunds ? "src/utils/__tests__/exactBalance.test.ts" :
  label ? "src/utils/__tests__/amountRangeLabel.test.ts" : "src/utils/__tests__/amountRangePrecision.test.ts";
const sourceFile = amountBounds ? "backend/database.ts" : "src/utils/transactionUtils.ts";
const interruption = "error_max_turns";
const codingLimit = 1200000;
const firstLimit = codingLimit * 3 / 4;
const recovery = "one-turn-checkpoint-recovery";
const submission = "test-submission-checkpoint";
// A submitted patch failed formatting. Record all its charges (including the
// two model sessions) and both terminal checks before admitting a new grant.
const formatted = "format-verified-checkpoint";
const thirdGrant = "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287";
const thirdCharge = 111135;
const thirdHead = "7eeaf60bea3c70fddeb3d514a66d071f825a24df";
const failedHead = retry?.head ?? "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56";
const failedPull = retry?.pull ?? 425;
const thirdHeldDigest = "c857bec8483e81d4f70392484ce8e24f56ed35cf131f18989e26aa42d3590e3c";
const thirdPermit = "aa781ff3c467965317b3e33a140e8dba07cc5e8a57064daa90716891fac55571";
const publicationRebaseId = retry?.recoveryId ?? "qualification-recovery:418:" + thirdHeldDigest;
const verifiedSubmissionRebase = "7f1ef5fb83330472cf4f38117dbf49b498472b66d1d2ed8b4b28fcdd709bdfb0";
const failedRoute = "985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd";
const failedRouteDigest = "c646031a77ec6c43552399af79dc3c3c6182ca1f371301899ee1e86b3e08cf06";
const thirdGrants = [
  thirdGrant, "completion:" + c.hash(thirdGrant),
  "native-ci:" + failedRoute + ":1", "native-review-initial:" + failedRoute,
];
const secondCharge = 21746;
const validAllowance = value => singleCheckpoint ? value === codingLimit || (amountBounds && value === retry.remaining) : [codingLimit, codingLimit - priorCharge, submissionAllowance, formattedAllowance].includes(value);
const priorGrant = "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5";
const priorCharge = 21780;
const submissionAllowance = codingLimit - priorCharge - secondCharge;
const priorHead = "a460dbf29ca56b45b6a8225b161781431041a36d";
const heldDigest = "63864238124b22ecfad337f09a68be8057fa56b98f26a11ad27d2f6ce302a4c3";
const previousPermit = "9d5825c7fbbd95e6d926198081cd7996f827797bfe96239ea6c654b28878a747";
const rebaseId = "qualification-recovery:418:" + heldDigest;
const secondHead = "b7109d44e4369f7ea7b036af89667c714fcba428";
const secondGrant = "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e";
const secondHeldDigest = "4e01b83bab89ea8ea1570de486e11c0947c1fd0bbe3cea1f0c82495da7c23ada";
const secondPermit = "14de9dbe9ec15e9acbaa27db991069c8df45f2d3a0773baae38bdf0fc1076ef1";
const submissionRebaseId = "qualification-recovery:418:" + secondHeldDigest;
const verifiedRebase = "b8f1edb40ac25a738429f76cd9d0aeaa0e0b2742bd275a37c99b943264227b72";
const formattedAllowance = submissionAllowance - thirdCharge;
const historic = id => (amountBounds && retry.historic(id)) || id === priorGrant || id === secondGrant || thirdGrants.includes(id);
function priorPublication(state) {
  if (amountBounds) return retry.route(state);
  const prior = state?.nativeCI?.[failedRoute];
  return prior && c.hash(prior) === failedRouteDigest ? prior : null;
}
function recorded(state, id) {
  const row = state?.mutations?.[id];
  return row?.operation === "update" && row.lifecycleId === lifecycleId &&
    row.path === "mutations/" + c.hash(id) + ".json" && c.stringMatch(c.DIGEST, row.digest);
}

function publicationRecovery(state, lifecycle) {
  if (amountBounds) return matchesTicket(lifecycle) && debit(lifecycle) === retry.charge &&
    state.sources?.["issue:" + issue] === lifecycleId && recorded(state, publicationRebaseId) &&
    !!priorPublication(state) && ![failedHead, retry.base].includes(lifecycle.head);
  return [rebaseId, submissionRebaseId, publicationRebaseId].every(id => recorded(state, id)) &&
    matchesTicket(lifecycle) && debit(lifecycle) === codingLimit - formattedAllowance &&
    state.mutations[rebaseId]?.digest === verifiedRebase &&
    state.mutations[submissionRebaseId]?.digest === verifiedSubmissionRebase &&
    state.sources?.["issue:" + issue] === lifecycleId && !!priorPublication(state);
}

function allowance(scope) {
  if (amountBounds && scope?.exercise === correction) return retry.remaining;
  if (singleCheckpoint) return codingLimit;
  if (scope?.exercise === formatted) return formattedAllowance;
  if (scope?.exercise === submission) return submissionAllowance;
  return scope?.exercise === recovery ? codingLimit - priorCharge : codingLimit;
}

function firstAllocation(scope) {
  const available = allowance(scope);
  return available - Math.floor(available / 4);
}

// Return null for altered history. Older, never-recovered receipts still
// validate on their original controller. They cannot consume this permit.
function debit(lifecycle) {
  const grants = lifecycle?.runnerBudget?.grants ?? {};
  if (amountBounds) {
    if (Object.hasOwn(grants, priorGrant) || Object.hasOwn(grants, secondGrant) ||
        thirdGrants.some(id => Object.hasOwn(grants, id))) return null;
    return retry.debit(grants);
  }
  if (singleCheckpoint) return Object.keys(grants).some(historic) ? null : 0;
  const published = thirdGrants.some(id => Object.hasOwn(grants, id));
  if (published && (!Object.hasOwn(grants, priorGrant) || !Object.hasOwn(grants, secondGrant))) return null;
  if (!Object.hasOwn(grants, priorGrant)) return Object.hasOwn(grants, secondGrant) ? null : 0;
  if (c.hash(grants[priorGrant]) !== "92352d1bcd65dc762bceffe5ed51b8984c4f5fe96a39daf415cad67290081803")
    return null;
  if (!Object.hasOwn(grants, secondGrant)) return priorCharge;
  if (c.hash(grants[secondGrant]) !== "ad2d0afbf1705976076b6d0a5d23d0ed56d11d6f7c6cd41ae17b6d3b4d0c2151") return null;
  if (!published) return priorCharge + secondCharge;
  const previous = Object.fromEntries(Object.entries(grants).filter(([id]) => thirdGrants.includes(id)));
  return c.hash(previous) === "d5aba19d38aef7660136f5ecd8944773f09fd7820348b60cd3fedc9940fc7151"
    ? priorCharge + secondCharge + thirdCharge : null;
}

function requeue(before, head) {
  if (amountBounds) return retry.requeue(before, head);
  if (singleCheckpoint) return null;
  if (!matchesTicket(before) || !c.stringMatch(c.SHA, head) || head === before.head || head === priorHead)
    return null;
  if (c.hash(before) === thirdHeldDigest) {
    if ([secondHead, thirdHead].includes(head) || debit(before) !== codingLimit - formattedAllowance ||
        require("./resource-policy.cjs").availableClaudeUsage(before.runnerBudget, "code") !== formattedAllowance)
      return null;
    return { ...before, head, reason: null, status: "queued", phase: "code" };
  }
  const fresh = c.hash(before) === secondHeldDigest;
  const available = fresh ? submissionAllowance : codingLimit - priorCharge;
  if ((!fresh && c.hash(before) !== heldDigest) || debit(before) !== codingLimit - available ||
      require("./resource-policy.cjs").availableClaudeUsage(before.runnerBudget, "code") !== available)
    return null;
  return { ...before, head, reason: null, status: "queued" };
}

function recoveryMatches(state, lifecycle, scope) {
  if (amountBounds && scope?.exercise === correction)
    return selected(scope) && publicationRecovery(state, lifecycle);
  if (singleCheckpoint) return selected(scope) && matchesTicket(lifecycle) && debit(lifecycle) === 0 &&
    state.sources?.["issue:" + issue] === lifecycleId;
  const has = id => Object.hasOwn(state.mutations ?? {}, id);
  if (scope?.exercise === formatted) return selected(scope) && publicationRecovery(state, lifecycle) &&
    ![priorHead, secondHead, thirdHead, failedHead].includes(lifecycle.head);
  if (has(publicationRebaseId)) return false;
  if (![recovery, submission].includes(scope?.exercise))
    return !has(rebaseId) && !has(submissionRebaseId) && debit(lifecycle) === 0;
  if (!selected(scope) || !matchesTicket(lifecycle) || debit(lifecycle) !== codingLimit - allowance(scope) ||
      lifecycle.head === priorHead || state.sources?.["issue:" + issue] !== lifecycleId || !recorded(state, rebaseId))
    return false;
  return scope.exercise === submission
    ? lifecycle.head !== secondHead && state.mutations[rebaseId].digest === verifiedRebase && recorded(state, submissionRebaseId)
    : !has(submissionRebaseId);
}

function selected(scope) {
  return (singleCheckpoint ? scope?.exercise === exercise || (amountBounds && scope?.exercise === correction) : [exercise, recovery, submission, formatted].includes(scope?.exercise)) && scope.issue === issue && scope.criteriaHash === criteriaHash &&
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
  const sessions = Object.entries(grants).filter(([id]) => !historic(id)).map(([, grant]) => grant);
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
  if (amountBounds && spent && (lifecycle.phase === "triage" || lifecycle.status === "held-evidence" ||
      [failedHead, retry.base].includes(lifecycle.head) || historic(current) || (current && lifecycle.phase === "code" &&
      grants[current].claudeUsageMicroUsd !== retry.remaining))) return false;
  if (spent === null || (!amountBounds && spent && (lifecycle.head === priorHead || lifecycle.phase === "triage" ||
      lifecycle.status === "held-evidence" || historic(current) ||
      (spent > priorCharge && lifecycle.head === secondHead) ||
      (spent > priorCharge + secondCharge && [thirdHead, failedHead].includes(lifecycle.head)) ||
      (current && lifecycle.phase === "code" && grants[current].claudeUsageMicroUsd !== codingLimit - spent))))
    return false;
  const earlier = Object.entries(grants).filter(([id]) => id !== current && !historic(id))
    .map(([, grant]) => grant);
  const code = earlier.filter(grant => grant.phase === "code");
  return !earlier.some(grant => grant.phase === lifecycle.phase || grant.status === "overrun" ||
      ["merge", "review"].includes(grant.phase)) && (lifecycle.phase === "review"
    ? code.length === 1 && code[0].status === "settled" && code[0].claudeUsageMicroUsd === codingLimit - spent
    : code.length === 0);
}

const submits = value => singleCheckpoint ? value === exercise || (amountBounds && value === correction) : [submission, formatted].includes(value);
const submitsAt = available => singleCheckpoint ? validAllowance(available) : [submissionAllowance, formattedAllowance].includes(available);
const formats = value => singleCheckpoint ? submits(value) : value === formatted;
const formatLimit = firstAllocation({ exercise: singleCheckpoint ? exercise : formatted });

function role(resuming, available) {
  if (!resuming && submitsAt(available))
    return { tools: [], testSubmission: true, editablePaths: [testFile] };
  return {
    tools: [...require("./role-policy.cjs").FILE_TOOLS],
    editablePaths: resuming ? [sourceFile, ".factory-output/evidence.md"] : [testFile],
  };
}

function openingPrompt(root, available) {
  if (amountBounds && available === retry.remaining) return require("./bounds-checkpoint.cjs").prompt;
  if (receiverIdentity) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest, receiverIsCurrentUser from ../transactionUtils and type User and Transaction from ../../models.",
    "Use synthetic objects with id and receiverId, cast as User and Transaction. Check the inputs stay unchanged.",
    "Two identical nonblank string IDs must match. Different IDs, a missing field, both fields missing, two empty strings,",
    "two whitespace-only strings and 'ada' versus ' ada' must not match. Do not normalize nonblank IDs.",
    "No network, filesystem, other tools or prose. Keep it under 8192 UTF-8 bytes. The next session receives a read-only test.",
  ].join(" ");
  if (displayName) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest, formatFullName from ../transactionUtils and type User from ../../models.",
    "Use synthetic firstName and lastName fields only and cast the object as User. Check the original fields stay unchanged.",
    "Use these name pairs and expected strings, preserving internal spaces.",
    "['  Jo  ', '  Harper '] gives 'Jo Harper', ['  Ana  Maria ', '    '] gives 'Ana  Maria',",
    "['', ' Doe '] gives 'Doe', ['', ''] gives '' and ['Pat', 'Jones'] gives 'Pat Jones'.",
    "Keep the source under 8192 UTF-8 bytes. No other tools or prose. The submitted test will be read-only for a separate session.",
  ].join(" ");
  if (amountBounds) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest, transactionsWithinAmountRange from ../../backend/database and type Transaction from ../models.",
    "Use synthetic rows with amounts [0,499,500,501,1500,1501]. Map with amount => ({ amount } as Transaction).",
    "Call transactionsWithinAmountRange(amountMin, amountMax, transactions). Compare ordered output amounts using explicitly typed map callbacks.",
    "Assert 0 to 500 yields [0,499,500], 500 to 500 yields [500], 500 to 1500 yields [500,501,1500] and reversed bounds give the same result.",
    "Check string bounds by casting the strings through unknown to number. Test a missing bound returns every row the same way.",
    "No database setup, network or filesystem operations. No markdown or file edits. Stay under 8192 UTF-8 bytes.",
  ].join(" ");
  if (calendar) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest and isoStringToLocalMidnightStart, isoStringToLocalMidnightEnd and isoStringToLocalDateFull from ../transactionUtils.",
    "Check the local calendar year, month, day and time fields using getFullYear, getMonth, getDate and local time getters.",
    "Use start for 2026-12-29T16:47:32.123Z, end for 2026-12-31T12:15:40.750Z and full for 2023-12-31T23:59:59.568Z.",
    "Preserve the UTC calendar dates, with local times 00:00:00.000, 23:59:59.999 and 23:59:59.568 respectively.",
    "Include controls for full 2027-01-01T04:05:06.876Z and start 2024-02-29T11:22:33.099Z. Month indices start at zero.",
    "No markdown or file edits. Stay under 8192 UTF-8 bytes. The next session gets the scanned test read-only.",
  ].join(" ");
  if (exactFunds) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest and hasSufficientFunds, getChargeAmount and getTransferAmount from ../transactionUtils.",
    "Import type { User, Transaction } from ../../models. Use synthetic fixtures { balance } as User and { amount } as Transaction.",
    "Expect balances 2500 and 1 to cover payments of exactly 2500 and 1 cents respectively. The exact charge leaves zero.",
    "For a payment of 2500, expect 2499 to be insufficient with a transfer of 1, and 2501 to be sufficient with 1 left.",
    "No markdown, file edits or other actions. Stay under 8192 UTF-8 bytes. A new session gets the scanned test read-only.",
  ].join(" ");
  if (label) return [
    "You have one turn. Immediately call submit_regression once with only a complete Vitest file in the source field.",
    "Import test and expect from vitest and the named helpers from ../transactionUtils. Use exact string equality.",
    "Check amountRangeValueTextLabel(amountToSliderValue(2007)) and amountRangeValueText(amountToSliderValue(2007))",
    "both return '$20.07'. Check formatAmountRangeValues([2007, 2010].map(amountToSliderValue)) returns",
    "'$20.07 - $20.10', and [1, 50] mapped the same way displays '$0.01 - $0.50'.",
    "Also check formatAmountRangeValues([0, 100]) remains '$0 - $1,000'.",
    "No markdown or file edits. Stay under 8192 UTF-8 bytes. A new session gets the scanned test read-only.",
  ].join(" ");
  if ([submissionAllowance, formattedAllowance].includes(available)) return [
    "You have one turn. Call submit_regression once with only the source string for a complete Vitest test file.",
    "Use the tool immediately. Do not write a file yourself, propose application changes or include markdown.",
    "Import test and expect from vitest and the three named functions from ../transactionUtils.",
    "padAmountWithZeros(amountToSliderValue(cents)) must equal cents for every integer from 0 to 100000.",
    "Use a simple loop and one assertion on failures. In particular 2007 must stay 2007.",
    "Also assert amountRangeValueText(amountToSliderValue(2007)) is '$20.07', padAmountWithZeros(1) is 1000",
    "and padAmountWithZeros(1.0001) is 1001. Keep test source under 8192 UTF-8 bytes.",
    "Your submitted test is scanned and read-only for a separate coding session.",
  ].join(" ");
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
      !packet.progress || !validAllowance(allowance) || !Array.isArray(files) || files.length !== 2 ||
      !c.exact(marker, ["interruption", "testDigest", "filesDigest"]) ||
      marker.interruption !== interruption || marker.filesDigest !== c.hash(files)) return false;
  const test = files.filter(row => row?.path === testFile);
  return validTest(test) && c.hash(test) === marker.testDigest &&
    (!amountBounds || allowance !== retry.remaining || test[0].content === require("./bounds-checkpoint.cjs").approved) &&
    files.some(file => file?.path === sourceFile && file.mode === "100644" &&
      typeof file.content === "string" && file.content.trim().length > 0);
}
return {
  label, exactFunds, calendarDate: calendar, amountBounds, displayName, receiverIdentity, needsMeasurement, singleCheckpoint, submits, formats, formatLimit,
  issue, criteriaHash, policyId, lifecycleId, exercise, testFile, sourceFile, interruption,
  recovery, submission, submissionAllowance, validAllowance, secondCharge, priorGrant, priorCharge, priorHead, previousPermit, heldDigest, rebaseId,
  secondHead, secondGrant, secondHeldDigest, secondPermit, submissionRebaseId, verifiedRebase,
  formatted, thirdGrant, thirdHead, thirdCharge, thirdPermit, thirdHeldDigest, formattedAllowance,
  failedPull, failedHead, publicationRebaseId, verifiedSubmissionRebase, priorPublication, publicationRecovery,
  correction, publicationAllowance: amountBounds ? retry.remaining : formattedAllowance,
  debit, allowance, firstAllocation, requeue, recoveryMatches,
  codingLimit, firstLimit, selected, controls, pinned, readControls, canClaim, witness, permitAt,
  role, openingPrompt, validTest, verifyExercise,
  mergeMode, pickupWitness, claimInMode, settledRoles, ciScope,
};
}

const original = profile("precision");
const renewal = Object.freeze(profile("label"));
const balance = Object.freeze(profile("balance"));
const calendar = Object.freeze(profile("calendar"));
const bounds = Object.freeze(profile("bounds"));
const display = Object.freeze(profile("display-name"));
// Preparing an issue description must never enroll it. For pickup, derive the
// one allowed issue only from the reviewed append to the existing registry.
// The usual installed capability, controller, cost and expiry checks still apply.
function receiverFor(issue) {
  return Number.isSafeInteger(issue) && issue > 511 ? Object.freeze(profile("receiver-identity", issue)) : null;
}
function receiverFrom(records) {
  if (!Array.isArray(records) || records.length < 31 || c.hash(records.slice(0, 30)) !== priorRegistry) return null;
  const record = records[30];
  const proof = record?.proof;
  const q = receiverFor(proof?.scope?.issue);
  return q && proof.version === 3 && q.selected(proof.scope) && record.digest === c.hash(proof) ? q : null;
}
const receiver = receiverFrom(require("./runtime-capabilities.json").records);
const checkpoints = [receiver, display, bounds, calendar, balance, renewal].filter(Boolean);
const forEnv = env => checkpoints.find(q => q.pinned(env)) ?? original;
const forId = id => checkpoints.find(q => q.lifecycleId === id) ?? original;
const forIssue = n => checkpoints.find(q => q.issue === n) ?? original;
// Before a permit lands, exactPilot must also be able to check its candidate
// shape. No label, environment variable or untrusted PR can grant this role.
function forScope(scope) {
  if (scope?.exercise === receiverExercise && !receiver) return receiverFor(scope.issue) ?? original;
  return forIssue(scope?.issue);
}
const reservedIssue = n => forIssue(n).issue === n;
const reservedId = id => forId(id).lifecycleId === id;
module.exports = Object.assign(original, { renewal, balance, calendar, bounds, display, receiver, receiverFor,
  receiverFrom, receiverTicket, forScope, forEnv, forId, forIssue, reservedId, reservedIssue });
