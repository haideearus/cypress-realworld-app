const { createHash } = require("node:crypto");
const { REPOSITORY } = require("./policy.cjs");
const KEYS = Object.freeze([
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "runnerMs",
]);
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^lc-[a-f0-9]{64}$/;
const stringMatch = (pattern, value) => typeof value === "string" && pattern.test(value);
const MUTATION = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/;
const PHASES = [
  "triage",
  "code",
  "ci",
  "review",
  "merge",
  "deployment",
  "verify-live",
  "plan",
  "discover",
];
const STATUSES = [
  "queued",
  "running",
  "waiting-provider",
  "waiting-ci",
  "awaiting-production-approval",
  "held-resources",
  "held-evidence",
  "held-side-effect",
  "stopped",
  "completed",
  "observed-recovered",
  "failed",
];
const record = (v) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
function fail(message, code = "INVALID_LIFECYCLE") {
  throw Object.assign(Error(message), { code });
}
function exact(v, keys) {
  return (
    record(v) && Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key))
  );
}
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (record(v))
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])])
    );
  return v;
}
const json = (v) => JSON.stringify(canonical(v)) + "\n";
const hash = (v) =>
  createHash("sha256")
    .update(typeof v === "string" ? v : json(v))
    .digest("hex");
const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
function validateResources(value) {
  if (!exact(value, KEYS) || KEYS.some((k) => !Number.isSafeInteger(value[k]) || value[k] < 0))
    fail("Invalid lifecycle resources");
  return value;
}
function sum(...values) {
  values.forEach(validateResources);
  const value = Object.fromEntries(KEYS.map((k) => [k, values.reduce((n, v) => n + v[k], 0)]));
  return validateResources(value);
}
function date(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
function monday(value) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    date(value + "T00:00:00.000Z") &&
    new Date(value + "T00:00:00.000Z").getUTCDay() === 1
  );
}
function validateSource(source) {
  if (typeof source !== "string" || source.length > 240) fail("Invalid lifecycle source");
  const parts = source.split(":");
  if (
    parts.length === 2 &&
    parts[0] === "issue" &&
    /^[1-9]\d*$/.test(parts[1]) &&
    Number.isSafeInteger(Number(parts[1]))
  )
    return source;
  if (parts.length === 2 && ["plan", "supervision"].includes(parts[0]) && monday(parts[1]))
    return source;
  if (parts.length === 2 && parts[0] === "release" && stringMatch(SHA, parts[1])) return source;
  if (
    parts.length === 2 &&
    ["dependency-alert", "dependency-fix"].includes(parts[0]) &&
    stringMatch(DIGEST, parts[1])
  )
    return source;
  if (
    parts.length === 4 &&
    parts[0] === "discover" &&
    stringMatch(SHA, parts[1]) &&
    /^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[2]) &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(parts[3])
  )
    return source;
  fail("Invalid lifecycle source");
}
function resolveRoot({ sourceKey, criteriaHash, relatedRoots = [] }) {
  validateSource(sourceKey);
  if (!stringMatch(DIGEST, criteriaHash || "") || !Array.isArray(relatedRoots))
    fail("Invalid criteria hash or related roots");
  relatedRoots.forEach(validateLifecycle);
  const ids = new Set(relatedRoots.map((v) => v.id));
  if (ids.size > 1) fail("RELATED_SCOPE_AMBIGUOUS");
  const prior = relatedRoots[0];
  if (prior && prior.sourceKey !== sourceKey && prior.criteriaHash !== criteriaHash)
    fail("RELATED_SCOPE_MISMATCH");
  return {
    id: prior?.id || "lc-" + hash(sourceKey),
    amendmentRequired: Boolean(prior && prior.criteriaHash !== criteriaHash),
  };
}
const CHECKPOINT_REF_FIELDS = Object.freeze([
  "digest",
  "grantId",
  "lifecycleId",
  "base",
  "head",
  "controllerVersion",
  "stage",
  "acceptanceDigest",
  "toolPolicyDigest",
]);
function validCheckpointRef(ref) {
  return (
    exact(ref, CHECKPOINT_REF_FIELDS) &&
    stringMatch(MUTATION, ref.grantId) &&
    stringMatch(ID, ref.lifecycleId) &&
    stringMatch(SHA, ref.base) &&
    stringMatch(SHA, ref.head) &&
    ref.stage === "code" &&
    ["digest", "controllerVersion", "acceptanceDigest", "toolPolicyDigest"].every((key) =>
      stringMatch(DIGEST, ref[key])
    )
  );
}
function validateCodeCheckpoint(checkpoint, root) {
  const ref = checkpoint?.ref;
  const grants = root.runnerBudget?.grants;
  const origin = grants?.[ref?.grantId];
  const continuation = grants?.[checkpoint?.continuation];
  if (
    !exact(checkpoint, ["ref", "continuation"]) ||
    !validCheckpointRef(ref) ||
    ref.lifecycleId !== root.id ||
    ref.base !== ref.head ||
    ref.acceptanceDigest !== root.criteriaHash ||
    origin?.phase !== "code" ||
    origin?.status !== "settled" ||
    origin.identity.head !== ref.base ||
    (checkpoint.continuation !== null &&
      (!stringMatch(MUTATION, checkpoint.continuation) ||
        checkpoint.continuation === ref.grantId ||
        continuation?.phase !== "code" ||
        continuation.identity.head !== ref.base))
  )
    fail("Invalid code checkpoint provenance");
}

const PROVIDER_SCOPES = Object.freeze(["five_hour", "seven_day", "seven_day_sonnet"]);

const validProviderScope = (scope) => scope === "unknown" || PROVIDER_SCOPES.includes(scope);
const validProviderWaitId = (value) =>
  stringMatch(/^(?:stage-release|stage-stop|dependency-review-receipt):[a-f0-9]{64}$/, value);

function validateProviderWait(wait, root) {
  const grant = root.runnerBudget?.grants[wait?.grantId];
  if (
    !exact(wait, ["grantId", "source", "scope", "observedAt", "resetAt", "evidenceDigest"]) ||
    !stringMatch(MUTATION, wait.grantId) ||
    !stringMatch(DIGEST, wait.evidenceDigest) ||
    !["subscription-rate-limit", "sdk-retry-429"].includes(wait.source) ||
    !validProviderScope(wait.scope) ||
    !date(wait.observedAt) ||
    (wait.source === "sdk-retry-429" && (wait.scope !== "unknown" || wait.resetAt !== null)) ||
    (wait.resetAt !== null &&
      (wait.scope === "unknown" ||
        !date(wait.resetAt) ||
        Date.parse(wait.resetAt) <= Date.parse(wait.observedAt))) ||
    root.status !== "waiting-provider" ||
    root.reason !== (wait.resetAt ? "PROVIDER_QUOTA_EXHAUSTED" : "QUOTA_RESET_UNKNOWN") ||
    root.nextEligibleAt !== wait.resetAt ||
    grant?.status !== "settled" ||
    grant.phase !== root.phase ||
    grant.identity.head !== root.head ||
    !grant.run
  )
    fail("Invalid provider wait evidence");
}

function providerPauseReason(state, phase, now, lifecycle) {
  if (!["code", "review", "plan", "discover"].includes(phase)) return null;
  if (phase === "discover" && require("./functional-stage.cjs").isFunctionalLifecycle(lifecycle))
    return null;
  const blocks = Object.values(state.providerBlocks || {});
  if (
    Object.keys(state.dependencyQuotaReceipts || {}).length ||
    blocks.some(({ resetAt }) => resetAt === null)
  )
    return "QUOTA_RESET_UNKNOWN";
  return blocks.some(({ resetAt }) => !Number.isFinite(now) || Date.parse(resetAt) > now)
    ? "PROVIDER_QUOTA_EXHAUSTED"
    : null;
}

function providerResetDue(lifecycle, now) {
  const reset = lifecycle.providerWait?.resetAt;
  return (
    lifecycle.status === "waiting-provider" &&
    typeof reset === "string" &&
    Number.isFinite(now) &&
    Date.parse(reset) <= now
  );
}

function dependencyCriteria({ key, name, fix }) {
  return hash({ key, name, fix });
}
function validDependencyOrigin(origin, lifecycle) {
  return (
    exact(origin, [
      "key",
      "name",
      "fix",
      "issue",
      "pullRequest",
      "appSlug",
      "actorId",
      "repositoryId",
      "base",
    ]) &&
    lifecycle.sourceKey === "dependency-alert:" + origin.key &&
    lifecycle.criteriaHash === dependencyCriteria(origin) &&
    stringMatch(DIGEST, origin.key) &&
    stringMatch(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/, origin.name) &&
    origin.name.length <= 214 &&
    stringMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, origin.fix) &&
    [origin.issue, origin.pullRequest].every((value) => Number.isSafeInteger(value) && value > 0) &&
    origin.issue !== origin.pullRequest &&
    stringMatch(/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/, origin.appSlug) &&
    [origin.actorId, origin.repositoryId].every(require("./native-ci-index.cjs").numericId) &&
    stringMatch(SHA, origin.base) &&
    origin.base !== lifecycle.head &&
    !Object.hasOwn(lifecycle, "featureOrigin") &&
    !Object.hasOwn(lifecycle, "functionalOrigin") &&
    lifecycle.legacy === null
  );
}

function validateLifecycle(value) {
  const fields = [
    "id",
    "kind",
    "sourceKey",
    "issue",
    "criteriaHash",
    "phase",
    "status",
    "head",
    "policyId",
    "approved",
    "consumed",
    "reserved",
    "reviewReserve",
    "nextEligibleAt",
    "reason",
    "amendments",
    "legacy",
    ...(record(value) && Object.hasOwn(value, "runnerBudget") ? ["runnerBudget"] : []),
    ...(record(value) && Object.hasOwn(value, "providerWait") ? ["providerWait"] : []),
    ...(record(value) && Object.hasOwn(value, "codeCheckpoint") ? ["codeCheckpoint"] : []),
    ...(record(value) && Object.hasOwn(value, "stageFailure") ? ["stageFailure"] : []),
    ...(record(value) && Object.hasOwn(value, "featureOrigin") ? ["featureOrigin"] : []),
    ...(record(value) && Object.hasOwn(value, "functionalOrigin") ? ["functionalOrigin"] : []),
    ...(record(value) && Object.hasOwn(value, "observationOrigin") ? ["observationOrigin"] : []),
    ...(record(value) && Object.hasOwn(value, "observationTrial") ? ["observationTrial"] : []),
    ...(record(value) && Object.hasOwn(value, "dependencyOrigin") ? ["dependencyOrigin"] : []),
    ...(record(value) && Object.hasOwn(value, "normalReviewGrantId")
      ? ["normalReviewGrantId"]
      : []),
    ...(record(value) && Object.hasOwn(value, "pendingDependencyReview")
      ? ["pendingDependencyReview"]
      : []),
  ];
  if (
    !exact(value, fields) ||
    !stringMatch(ID, value.id) ||
    !["ticket", "plan", "discovery", "release", "supervision"].includes(value.kind)
  )
    fail("Invalid lifecycle identity");
  validateSource(value.sourceKey);
  if (
    value.id !== "lc-" + hash(value.sourceKey) ||
    !stringMatch(DIGEST, value.criteriaHash) ||
    !stringMatch(SHA, value.head) ||
    (!["unselected", "legacy-unselected"].includes(value.policyId) &&
      !stringMatch(DIGEST, value.policyId))
  )
    fail("Invalid lifecycle source/criteria/policy");
  if (
    value.sourceKey.startsWith("issue:")
      ? value.kind !== "ticket" || value.issue !== Number(value.sourceKey.slice(6))
      : value.sourceKey.startsWith("dependency-alert:")
        ? value.kind !== "ticket" ||
          value.issue !== null ||
          !validDependencyOrigin(value.dependencyOrigin, value)
        : value.issue !== null ||
          Object.hasOwn(value, "dependencyOrigin") ||
          value.kind !==
            { plan: "plan", discover: "discovery", release: "release", supervision: "supervision" }[
              value.sourceKey.split(":")[0]
            ]
  )
    fail("Invalid source kind or issue");
  if (value.sourceKey.startsWith("issue:") && Object.hasOwn(value, "dependencyOrigin"))
    fail("Invalid dependency lifecycle source");
  if (
    Object.hasOwn(value, "normalReviewGrantId") &&
    (value.kind !== "ticket" ||
      value.dependencyOrigin ||
      value.legacy !== null ||
      !stringMatch(MUTATION, value.normalReviewGrantId) ||
      !Object.hasOwn(value.runnerBudget?.grants ?? {}, value.normalReviewGrantId) ||
      value.runnerBudget.grants[value.normalReviewGrantId]?.phase !== "review")
  )
    fail("Invalid normal review grant pointer");
  if (Object.hasOwn(value, "featureOrigin")) {
    const origin = value.featureOrigin;
    if (
      value.kind !== "ticket" ||
      !value.runnerBudget ||
      value.legacy !== null ||
      !exact(origin, ["key", "index", "lifecycleId", "resultDigest"]) ||
      !stringMatch(DIGEST, origin.key) ||
      !Number.isSafeInteger(origin.index) ||
      origin.index < 0 ||
      origin.index > 4 ||
      !stringMatch(ID, origin.lifecycleId) ||
      !stringMatch(DIGEST, origin.resultDigest)
    )
      fail("Invalid weekly feature lifecycle origin");
  }
  if (Object.hasOwn(value, "functionalOrigin")) {
    const origin = value.functionalOrigin;
    if (
      value.kind !== "ticket" ||
      !value.runnerBudget ||
      value.legacy !== null ||
      Object.hasOwn(value, "featureOrigin") ||
      !exact(origin, ["key", "lifecycleId", "resultDigest"]) ||
      !stringMatch(DIGEST, origin.key) ||
      !stringMatch(ID, origin.lifecycleId) ||
      !stringMatch(DIGEST, origin.resultDigest)
    )
      fail("Invalid functional repair origin");
  }
  if (Object.hasOwn(value, "observationOrigin")) {
    const origin = value.observationOrigin;
    const id = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    if (
      value.kind !== "ticket" ||
      !value.sourceKey.startsWith("issue:") ||
      !value.runnerBudget ||
      value.legacy !== null ||
      Object.hasOwn(value, "functionalOrigin") ||
      Object.hasOwn(value, "featureOrigin") ||
      Object.hasOwn(value, "dependencyOrigin") ||
      !exact(origin, ["key", "id", "scopeDigest"]) ||
      !stringMatch(DIGEST, origin.key) ||
      !stringMatch(id, origin.id) ||
      !stringMatch(DIGEST, origin.scopeDigest)
    )
      fail("Invalid app observation repair origin");
    const triage = value.runnerBudget.profile?.jobs?.triage;
    if (
      !Array.isArray(triage) ||
      !triage.length ||
      triage.some((job) => job?.recordsTokens !== false) ||
      Object.values(value.runnerBudget.grants ?? {}).some(
        (grant) =>
          grant?.phase === "triage" &&
          (Object.keys(grant.tokenEvents ?? {}).length || grant.terminalModelJobIds?.length)
      )
    )
      fail("Observation triage must stay model-free");
  }
  if (Object.hasOwn(value, "observationTrial")) {
    const policy = require("./observation-trial-policy.cjs");
    const trial = policy.parseObservationTrialPolicy(value.observationTrial);
    const { OBSERVATION_TRIAL_SCOPE } = require("./resource-policy.cjs");
    if (
      !trial ||
      policy.serializeObservationTrialPolicy(trial) !== value.observationTrial ||
      !value.observationOrigin ||
      value.phase !== "triage" ||
      value.head !== trial.controllerSha ||
      !trial.fingerprints.includes(value.observationOrigin.key) ||
      (value.runnerBudget.profile.scope === OBSERVATION_TRIAL_SCOPE
        ? !require("./metered-completion-contract.cjs").trialGrantsMatch(value.runnerBudget.grants)
        : Object.values(value.runnerBudget.grants).some((grant) => grant.phase !== "triage"))
    )
      fail("Invalid observation trial scope");
  }
  if (
    !PHASES.includes(value.phase) ||
    !STATUSES.includes(value.status) ||
    (value.nextEligibleAt !== null && !date(value.nextEligibleAt)) ||
    (value.reason !== null &&
      (typeof value.reason !== "string" || !/^[A-Z][A-Z0-9_]{0,119}$/.test(value.reason)))
  )
    fail("Invalid lifecycle status");
  for (const k of ["approved", "consumed", "reserved", "reviewReserve"])
    validateResources(value[k]);
  const allocated = sum(value.consumed, value.reserved, value.reviewReserve);
  const quotaKeys = Object.hasOwn(value, "runnerBudget") ? ["runnerMs"] : KEYS;
  if (quotaKeys.some((k) => allocated[k] > value.approved[k]))
    fail("Invalid lifecycle resource balance");
  if (
    !Array.isArray(value.amendments) ||
    value.amendments.some(
      (a) =>
        !exact(a, ["criteriaHash", "mutationId"]) ||
        !stringMatch(DIGEST, a.criteriaHash) ||
        !stringMatch(MUTATION, a.mutationId)
    ) ||
    new Set(value.amendments.map((a) => a.mutationId)).size !== value.amendments.length
  )
    fail("Invalid lifecycle amendments");
  if (
    value.legacy !== null &&
    (!exact(value.legacy, [
      "sourceRef",
      "stateDigest",
      "usageComplete",
      "evidenceDigest",
      "status",
    ]) ||
      !stringMatch(SHA, value.legacy.sourceRef) ||
      !stringMatch(DIGEST, value.legacy.stateDigest) ||
      typeof value.legacy.usageComplete !== "boolean" ||
      (value.legacy.evidenceDigest !== null && !stringMatch(DIGEST, value.legacy.evidenceDigest)) ||
      typeof value.legacy.status !== "string" ||
      !/^[a-z_]{1,60}$/.test(value.legacy.status))
  )
    fail("Invalid legacy usage provenance");
  if (
    value.legacy?.usageComplete === false &&
    (value.status !== "held-evidence" || value.reason !== "LEGACY_USAGE_UNKNOWN")
  )
    fail("Unknown legacy usage must remain held");
  if (Object.hasOwn(value, "runnerBudget")) require("./resource-policy.cjs").validateBudget(value);
  if (
    Object.hasOwn(value, "pendingDependencyReview") ||
    value.reason === "DEPENDENCY_REVIEW_RECEIPT_PENDING"
  ) {
    const key = value.pendingDependencyReview;
    const grant = value.runnerBudget?.grants[key];
    if (
      !value.dependencyOrigin ||
      value.phase !== "review" ||
      value.status !== "held-evidence" ||
      value.reason !== "DEPENDENCY_REVIEW_RECEIPT_PENDING" ||
      value.nextEligibleAt !== null ||
      !stringMatch(MUTATION, key) ||
      grant?.phase !== "review" ||
      grant.status !== "settled"
    )
      fail("Invalid pending dependency review receipt");
  }
  if (Object.hasOwn(value, "providerWait")) validateProviderWait(value.providerWait, value);
  if (Object.hasOwn(value, "codeCheckpoint")) validateCodeCheckpoint(value.codeCheckpoint, value);
  if (Object.hasOwn(value, "stageFailure"))
    require("./lifecycle-recovery.cjs").validateStageFailure(value.stageFailure, value);
  if (
    (value.reason === "STAGE_RETRY_SCHEDULED" &&
      (!value.stageFailure ||
        !["queued", "running"].includes(value.status) ||
        !date(value.nextEligibleAt))) ||
    (value.reason === "NO_PROGRESS" &&
      (value.stageFailure?.errorCode !== "CHECK_FAILED" ||
        value.status !== "held-evidence" ||
        value.nextEligibleAt !== null))
  )
    fail("Retry eligibility requires fresh protected evidence");
  return value;
}
function emptyV3(migration = null) {
  return {
    version: 3,
    repository: REPOSITORY,
    stopped: true,
    activeTickets: {},
    lifecycleIndex: {},
    sources: {},
    mutations: {},
    migration,
  };
}
function validateLedgerV3(state) {
  if (
    !exact(state, [
      "version",
      "repository",
      "stopped",
      "activeTickets",
      "lifecycleIndex",
      "sources",
      "mutations",
      "migration",
      ...(record(state) && Object.hasOwn(state, "nativeCI") ? ["nativeCI"] : []),
      ...(record(state) && Object.hasOwn(state, "nativeMerges") ? ["nativeMerges"] : []),
      ...(record(state) && Object.hasOwn(state, "stageIntent") ? ["stageIntent"] : []),
      ...(record(state) && Object.hasOwn(state, "providerBlocks") ? ["providerBlocks"] : []),
      ...(record(state) && Object.hasOwn(state, "providerClearances")
        ? ["providerClearances"]
        : []),
      ...(record(state) && Object.hasOwn(state, "dependencyQuotaReceipts")
        ? ["dependencyQuotaReceipts"]
        : []),
      ...(record(state) && Object.hasOwn(state, "supervision") ? ["supervision"] : []),
      ...(record(state) && Object.hasOwn(state, "meteredCompletion") ? ["meteredCompletion"] : []),
    ]) ||
    state.version !== 3 ||
    state.repository !== REPOSITORY ||
    typeof state.stopped !== "boolean" ||
    ![state.activeTickets, state.lifecycleIndex, state.sources, state.mutations].every(record)
  )
    fail("Invalid lifecycle ledger schema 3");
  if (Object.hasOwn(state, "stageIntent") && state.stageIntent !== null) {
    const intent = state.stageIntent;
    if (
      !exact(intent, [
        "lifecycleId",
        "grantId",
        "phase",
        ...(record(intent) && Object.hasOwn(intent, "dispatch") ? ["dispatch"] : []),
      ]) ||
      (Object.hasOwn(intent, "dispatch") &&
        !require("./stage-dispatch-contract.cjs").validDispatch(intent.dispatch)) ||
      !Object.hasOwn(state.lifecycleIndex, intent.lifecycleId) ||
      !stringMatch(MUTATION, intent.grantId) ||
      !PHASES.includes(intent.phase) ||
      Object.keys(state.activeTickets).length
    )
      fail("Invalid pending lifecycle dispatch");
  }
  if (Object.keys(state.activeTickets).length > 1)
    fail("Only one lifecycle worker slot is allowed");
  if (
    Object.hasOwn(state, "meteredCompletion") &&
    !require("./metered-completion-contract.cjs").validIndex(
      state.meteredCompletion,
      state.lifecycleIndex
    )
  )
    fail("Invalid metered completion index");
  for (const [id, ref] of Object.entries(state.lifecycleIndex))
    if (
      !stringMatch(ID, id) ||
      !exact(ref, ["path", "digest"]) ||
      ref.path !== `lifecycles/${id}.json` ||
      !stringMatch(DIGEST, ref.digest)
    )
      fail("Invalid lifecycle index");
  for (const [source, id] of Object.entries(state.sources)) {
    validateSource(source);
    if (!Object.hasOwn(state.lifecycleIndex, id)) fail("Invalid lifecycle source index");
  }
  for (const [id, entry] of Object.entries(state.activeTickets))
    if (
      !exact(entry, [
        "lifecycleId",
        "grantId",
        "runId",
        "runAttempt",
        ...(record(entry) && Object.hasOwn(entry, "dispatch") ? ["dispatch"] : []),
      ]) ||
      (Object.hasOwn(entry, "dispatch") &&
        (entry.runAttempt !== 1 ||
          !require("./stage-dispatch-contract.cjs").validDispatch(entry.dispatch))) ||
      id !== entry.lifecycleId ||
      !Object.hasOwn(state.lifecycleIndex, id) ||
      !stringMatch(MUTATION, entry.grantId) ||
      typeof entry.runId !== "string" ||
      !/^[1-9]\d*$/.test(entry.runId) ||
      !Number.isSafeInteger(entry.runAttempt) ||
      entry.runAttempt < 1
    )
      fail("Invalid lifecycle worker slot identity");
  for (const [id, m] of Object.entries(state.mutations))
    if (
      !stringMatch(MUTATION, id) ||
      !exact(m, ["lifecycleId", "path", "digest", "operation"]) ||
      !stringMatch(ID, m.lifecycleId) ||
      !Object.hasOwn(state.lifecycleIndex, m.lifecycleId) ||
      m.path !== `mutations/${hash(id)}.json` ||
      !stringMatch(DIGEST, m.digest) ||
      !["admit", "update"].includes(m.operation)
    )
      fail("Invalid lifecycle mutation index");
  if (Object.hasOwn(state, "providerClearances")) {
    if (!record(state.providerClearances)) fail("Invalid provider clearance index");
    for (const [scope, entry] of Object.entries(state.providerClearances)) {
      if (
        !validProviderScope(scope) ||
        !exact(entry, ["mutationId", "observedAt"]) ||
        !stringMatch(/^stage-provider-resume:[a-f0-9]{64}$/, entry.mutationId) ||
        state.mutations[entry.mutationId]?.operation !== "update" ||
        !date(entry.observedAt)
      )
        fail("Invalid provider clearance evidence");
    }
  }
  if (Object.hasOwn(state, "dependencyQuotaReceipts")) {
    if (!record(state.dependencyQuotaReceipts)) fail("Invalid dependency quota receipt index");
    for (const [id, grantId] of Object.entries(state.dependencyQuotaReceipts)) {
      if (
        !stringMatch(ID, id) ||
        !stringMatch(MUTATION, grantId) ||
        (state.mutations["stage-release:" + hash(grantId)]?.lifecycleId !== id &&
          state.mutations["stage-stop:" + hash([id, grantId])]?.lifecycleId !== id) ||
        state.activeTickets[id]
      )
        fail("Invalid pending dependency quota receipt");
    }
  }
  if (Object.hasOwn(state, "providerBlocks")) {
    if (!record(state.providerBlocks)) fail("Invalid provider pause index");
    for (const [scope, entry] of Object.entries(state.providerBlocks)) {
      if (
        !validProviderScope(scope) ||
        !exact(entry, ["lifecycleId", "mutationId", "resetAt"]) ||
        !stringMatch(ID, entry.lifecycleId) ||
        !validProviderWaitId(entry.mutationId) ||
        state.mutations[entry.mutationId]?.lifecycleId !== entry.lifecycleId ||
        state.mutations[entry.mutationId].operation !== "update" ||
        (entry.resetAt !== null && (scope === "unknown" || !date(entry.resetAt)))
      )
        fail("Invalid provider pause evidence");
    }
  }
  if (
    state.migration !== null &&
    (!exact(state.migration, [
      "sourceRef",
      "stateDigest",
      "inventoryDigest",
      "usageDigest",
      "reportDigest",
      "reportPath",
    ]) ||
      !stringMatch(SHA, state.migration.sourceRef) ||
      ["stateDigest", "inventoryDigest", "usageDigest", "reportDigest"].some(
        (k) => !stringMatch(DIGEST, state.migration[k])
      ) ||
      state.migration.reportPath !== `migrations/${state.migration.sourceRef}.json`)
  )
    fail("Invalid lifecycle migration receipt");
  if (Object.hasOwn(state, "supervision"))
    require("./supervision-health.cjs").validateSupervision(state.supervision);
  if (Object.hasOwn(state, "nativeCI"))
    require("./native-ci-index.cjs").validateIndex(state.nativeCI, state.lifecycleIndex);
  if (Object.hasOwn(state, "nativeMerges"))
    require("./native-ci-index.cjs").validateMergeIndex(state);
  return state;
}
module.exports = {
  CHECKPOINT_REF_FIELDS,
  validCheckpointRef,
  PROVIDER_SCOPES,
  validProviderScope,
  validProviderWaitId,
  providerResetDue,
  providerPauseReason,
  KEYS,
  SHA,
  DIGEST,
  ID,
  MUTATION,
  stringMatch,
  record,
  exact,
  json,
  hash,
  isCanonicalDate: date,
  zero,
  sum,
  fail,
  validateSource,
  validateResources,
  validateLifecycle,
  validateLedgerV3,
  emptyV3,
  resolveRoot,
  dependencyCriteria,
};
