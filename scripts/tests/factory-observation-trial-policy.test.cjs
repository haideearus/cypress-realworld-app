const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  parseObservationTrialPolicy,
  allowsObservationTrialTriage,
  matchesObservationTrial,
  readObservationTrialPolicy,
} = require("../factory/observation-trial-policy.cjs");

const settings = {
  version: 1,
  repositoryId: "12345",
  controllerSha: "a".repeat(40),
  releaseSha: "b".repeat(40),
  fingerprints: ["c".repeat(64), "d".repeat(64)],
  startsAt: "2026-12-01T10:00:00Z",
  expiresAt: "2026-12-01T10:05:00Z",
};
const starts = Date.UTC(2026, 11, 1, 10, 0);
const expires = Date.UTC(2026, 11, 1, 10, 5);
const repository = {
  full_name: "haideearus/cypress-realworld-app",
  id: 12345,
  private: false,
};
const verified = {
  repository,
  controllerSha: settings.controllerSha,
  releaseSha: settings.releaseSha,
  fingerprint: settings.fingerprints[0],
  phase: "triage",
  receiptStatus: "verified",
};
const rawPolicy = (override = {}) => JSON.stringify({ ...settings, ...override });

test("parses an exact immutable trial scope with an order-independent identity", () => {
  const policy = parseObservationTrialPolicy(rawPolicy());
  assert.deepEqual(policy.fingerprints, settings.fingerprints);
  assert.match(policy.digest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(policy));
  assert.ok(Object.isFrozen(policy.fingerprints));
  assert.equal(
    parseObservationTrialPolicy(rawPolicy({ fingerprints: [...settings.fingerprints].reverse() }))
      .digest,
    policy.digest
  );
  assert.notEqual(
    parseObservationTrialPolicy(rawPolicy({ expiresAt: "2026-12-01T10:06:00Z" })).digest,
    policy.digest
  );
});

test("rejects absent, malformed, oversized, and ambiguous policy JSON", () => {
  for (const raw of [
    undefined,
    null,
    settings,
    "",
    "not json",
    "[]",
    "null",
    rawPolicy() + " ".repeat(4096),
    rawPolicy({ extra: true }),
    rawPolicy({ version: undefined }),
    rawPolicy().replace('"version":1', '"version":2,"version":1'),
  ]) {
    assert.equal(parseObservationTrialPolicy(raw), null);
  }
});

test("an unset GitHub Actions variable keeps nontrial mode without accepting malformed scopes", () => {
  assert.equal(readObservationTrialPolicy({}), undefined);
  assert.equal(readObservationTrialPolicy({ FACTORY_OBSERVATION_TRIAL_POLICY: "" }), undefined);
  assert.equal(readObservationTrialPolicy({ FACTORY_OBSERVATION_TRIAL_POLICY: " " }), null);
  assert.equal(readObservationTrialPolicy({ FACTORY_OBSERVATION_TRIAL_POLICY: "invalid" }), null);
});

test("rejects invalid pins, fingerprint counts, and incomplete or invalid UTC intervals", () => {
  for (const fields of [
    { version: 2 },
    { repositoryId: 12345 },
    { repositoryId: "012345" },
    { repositoryId: "9007199254740992" },
    { controllerSha: "abc" },
    { releaseSha: "b".repeat(64) },
    { releaseSha: "0".repeat(40) },
    { fingerprints: [settings.fingerprints[0]] },
    { fingerprints: [settings.fingerprints[0], settings.fingerprints[0]] },
    { fingerprints: [...settings.fingerprints, "f".repeat(64)] },
    { fingerprints: [settings.fingerprints[0], "d".repeat(63)] },
    { startsAt: null },
    { startsAt: "2026-12-01T10:00:00+00:00" },
    { startsAt: "2026-11-31T10:00:00Z" },
    { expiresAt: settings.startsAt },
    { expiresAt: "2026-12-01T09:59:59Z" },
  ]) {
    assert.equal(parseObservationTrialPolicy(rawPolicy(fields)), null, JSON.stringify(fields));
  }
});

test("only exact verified triage on the public pinned repository is eligible", () => {
  const policy = parseObservationTrialPolicy(rawPolicy());
  assert.equal(allowsObservationTrialTriage(policy, verified, starts), true);
  assert.equal(
    allowsObservationTrialTriage(
      policy,
      { ...verified, fingerprint: settings.fingerprints[1] },
      starts
    ),
    true
  );
  for (const fields of [
    { repository: { ...repository, id: 12346 } },
    { repository: { ...repository, id: "12345" } },
    { repository: { ...repository, full_name: "somebody/cypress-realworld-app" } },
    { repository: { ...repository, private: true } },
    { repository: { ...repository, private: undefined } },
    { controllerSha: "e".repeat(40) },
    { releaseSha: "e".repeat(40) },
    { fingerprint: "e".repeat(64) },
    { phase: "code" },
    { receiptStatus: "pending" },
  ]) {
    const context = { ...verified, ...fields };
    assert.equal(allowsObservationTrialTriage(policy, context, starts), false);
    assert.equal(matchesObservationTrial(policy, context), false);
  }
  assert.equal(allowsObservationTrialTriage(null, verified, starts), false);
  assert.equal(allowsObservationTrialTriage({ ...policy }, verified, starts), false);
  assert.equal(allowsObservationTrialTriage(policy, null, starts), false);
});

test("triage uses a half-open UTC window while terminal identity survives expiry", () => {
  const policy = parseObservationTrialPolicy(rawPolicy());
  for (const now of [starts - 1, expires, expires + 1000, NaN, Infinity, String(starts)]) {
    assert.equal(allowsObservationTrialTriage(policy, verified, now), false);
  }
  assert.equal(allowsObservationTrialTriage(policy, verified, starts), true);
  assert.equal(allowsObservationTrialTriage(policy, verified, expires - 1), true);
  assert.equal(matchesObservationTrial(policy, verified), true);
  assert.equal(matchesObservationTrial(parseObservationTrialPolicy(rawPolicy()), verified), true);
  assert.equal(matchesObservationTrial(policy, { ...verified, phase: "review" }), false);
});
