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
      : value.issue !== null ||
        value.kind !==
          { plan: "plan", discover: "discovery", release: "release", supervision: "supervision" }[
            value.sourceKey.split(":")[0]
          ]
  )
    fail("Invalid source kind or issue");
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
    ]) ||
    state.version !== 3 ||
    state.repository !== REPOSITORY ||
    typeof state.stopped !== "boolean" ||
    ![state.activeTickets, state.lifecycleIndex, state.sources, state.mutations].every(record)
  )
    fail("Invalid lifecycle ledger schema 3");
  if (Object.keys(state.activeTickets).length > 1)
    fail("Only one lifecycle worker slot is allowed");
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
      !exact(entry, ["lifecycleId", "grantId", "runId", "runAttempt"]) ||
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
  if (Object.hasOwn(state, "nativeCI"))
    require("./native-ci-index.cjs").validateIndex(state.nativeCI, state.lifecycleIndex);
  if (Object.hasOwn(state, "nativeMerges"))
    require("./native-ci-index.cjs").validateMergeIndex(state);
  return state;
}
module.exports = {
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
  zero,
  sum,
  fail,
  validateSource,
  validateResources,
  validateLifecycle,
  validateLedgerV3,
  emptyV3,
  resolveRoot,
};
