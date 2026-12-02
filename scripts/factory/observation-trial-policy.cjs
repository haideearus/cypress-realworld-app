const { createHash } = require("node:crypto");
const { REPOSITORY, SHA } = require("./policy.cjs");

const policyFields = [
  "version",
  "repositoryId",
  "controllerSha",
  "releaseSha",
  "fingerprints",
  "startsAt",
  "expiresAt",
];
const maxPolicyBytes = 2048;
const fingerprintPattern = /^[a-f0-9]{64}$/;
const utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const parsedWindows = new WeakMap();

function utcTimestamp(value) {
  if (typeof value !== "string" || !utcPattern.test(value)) return NaN;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return NaN;
  const canonical = new Date(timestamp).toISOString();
  return value === canonical || value === canonical.replace(/\.000Z$/, "Z") ? timestamp : NaN;
}

function validCommit(value) {
  return typeof value === "string" && SHA.test(value) && value !== "0".repeat(40);
}

function parseObservationTrialPolicy(raw) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maxPolicyBytes) return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== policyFields.length ||
    !policyFields.every((field) => Object.hasOwn(value, field))
  )
    return null;

  // The schema contains no nested objects. Each colon outside a JSON string
  // declares one property, including duplicate properties discarded by JSON.parse.
  const tokens = raw.match(/"(?:[^"\\]|\\.)*"|:/g);
  if (tokens.filter((token) => token === ":").length !== policyFields.length) return null;

  const { version, repositoryId, controllerSha, releaseSha, fingerprints } = value;
  const start = utcTimestamp(value.startsAt);
  const end = utcTimestamp(value.expiresAt);
  if (
    version !== 1 ||
    typeof repositoryId !== "string" ||
    !/^[1-9]\d*$/.test(repositoryId) ||
    !Number.isSafeInteger(Number(repositoryId)) ||
    !validCommit(controllerSha) ||
    !validCommit(releaseSha) ||
    !Array.isArray(fingerprints) ||
    fingerprints.length !== 2 ||
    fingerprints[0] === fingerprints[1] ||
    !fingerprints.every(
      (fingerprint) => typeof fingerprint === "string" && fingerprintPattern.test(fingerprint)
    ) ||
    !(start < end)
  )
    return null;

  const identity = {
    version,
    repositoryId,
    controllerSha,
    releaseSha,
    fingerprints: Object.freeze([...fingerprints].sort()),
    startsAt: new Date(start).toISOString(),
    expiresAt: new Date(end).toISOString(),
  };
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const policy = Object.freeze({ ...identity, digest });
  parsedWindows.set(policy, { start, end });
  return policy;
}

// Context comes from trusted repository and receipt verification. This match is
// independent of time so a previously authorized attempt can settle after expiry.
function matchesObservationTrial(policy, context) {
  if (!parsedWindows.has(policy) || !context) return false;
  const { repository, controllerSha, releaseSha, fingerprint, phase, receiptStatus } = context;
  return (
    repository?.full_name === REPOSITORY &&
    repository.private === false &&
    Number.isSafeInteger(repository.id) &&
    String(repository.id) === policy.repositoryId &&
    controllerSha === policy.controllerSha &&
    releaseSha === policy.releaseSha &&
    policy.fingerprints.includes(fingerprint) &&
    phase === "triage" &&
    receiptStatus === "verified"
  );
}

function observationTrialWindowOpen(policy, now) {
  const window = parsedWindows.get(policy);
  return Boolean(window) && Number.isSafeInteger(now) && window.start <= now && now < window.end;
}

function allowsObservationTrialTriage(policy, context, now = Date.now()) {
  return observationTrialWindowOpen(policy, now) && matchesObservationTrial(policy, context);
}

function readObservationTrialPolicy(env) {
  const raw = env?.FACTORY_OBSERVATION_TRIAL_POLICY;
  return raw === undefined || raw === "" ? undefined : parseObservationTrialPolicy(raw);
}

function serializeObservationTrialPolicy(policy) {
  if (!parsedWindows.has(policy)) return null;
  const { digest: _digest, ...fields } = policy;
  return JSON.stringify(fields);
}

module.exports = {
  parseObservationTrialPolicy,
  allowsObservationTrialTriage,
  matchesObservationTrial,
  observationTrialWindowOpen,
  readObservationTrialPolicy,
  serializeObservationTrialPolicy,
};
