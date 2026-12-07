const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const { allowsRelative } = require("../factory/role-policy.cjs");
const {
  applySeed,
  hasReportedSeedUsage,
  hasSeedRunway,
  seedReceiptContext,
  seedFor,
  seedRole,
  validateSeedVerdict,
  verifySeedBundle,
} = require("../factory/seeded-ticket-code.cjs");

const digest = "25fa00df23b47519b4b64cf9e614fea635d8498315f2e766c2eefccced4db85c";
const criteriaHash = "92640a7ab667abe77e8fe74ce171ded92b22b93028fe8564c15629070f8125c2";
const policyId = "bf323cd2965fe13b72ebb3060c2c1f82a78f1b24e092f5f9b0b26627181f7721";
const head = "a".repeat(40);
const lifecycle = {
  kind: "ticket",
  issue: 372,
  sourceKey: "issue:372",
  phase: "code",
  status: "running",
  reason: "PILOT_CODE_CONTINUATION",
  criteriaHash,
  policyId,
  head,
};
const grant = {
  phase: "code",
  identity: { workflowSha: head, head },
  run: { workflowSha: head, head },
};
const capability = {
  version: 3,
  kind: "ordinary-first-pass-pilot",
  scope: {
    issue: 372,
    criteriaHash,
    policyId,
    codeContinuation: { kind: "watchdog-timeout", seedDigest: digest },
  },
};

test("seed launch requires the full reserved observer and companion runway", () => {
  const now = Date.parse("2026-12-07T22:00:00.000Z");
  const cutoff = new Date(now + 2402997 + 2 * 600000).toISOString();
  const profile = require("../factory/resource-policy.cjs").selectProfile("ticket").profile;
  const current = { ...lifecycle, runnerBudget: { profile } };
  const installed = { ...capability, scope: { ...capability.scope, expiresAt: cutoff } };
  assert.equal(hasSeedRunway(current, installed, { validUntil: cutoff }, now), true);
  assert.equal(hasSeedRunway(current, installed, { validUntil: cutoff }, now + 1), false);
  assert.equal(
    hasSeedRunway(current, installed, { validUntil: cutoff }, now, now + 2402996),
    false
  );
  assert.equal(hasSeedRunway(current, installed, { validUntil: "unknown" }, now), false);
});

test("seed receipts replay only against the exact durable publication claim for their original base", () => {
  const { CI_WORKFLOW_BLOB, routeKey, runnerGrantId } = require("../factory/native-ci-index.cjs");
  const { runnerIdentity } = require("../factory/ci-admission.cjs");
  const candidate = "b".repeat(40);
  const owner = {
    lifecycleId: "lc-" + c.hash("issue:372"),
    grantId: "coding",
    runId: "11",
    runAttempt: 1,
    dispatch: { repositoryId: "1453935262", actorId: "356310548" },
  };
  const target = {
    event: "pull_request",
    head: candidate,
    headBranch: "agent/factory-372",
    pullRequest: null,
    repositoryId: owner.dispatch.repositoryId,
    actorId: owner.dispatch.actorId,
    workflowSha: head,
    workflowBlob: CI_WORKFLOW_BLOB,
  };
  const key = routeKey(target),
    ciId = runnerGrantId(key, 1);
  const boundGrant = {
    ...grant,
    status: "settled",
    identity: { ...grant.identity, requestKey: owner.grantId },
    run: {
      ...grant.run,
      requestKey: owner.grantId,
      runId: owner.runId,
      runAttempt: owner.runAttempt,
    },
  };
  const advanced = {
    ...lifecycle,
    id: owner.lifecycleId,
    head: candidate,
    runnerBudget: {
      grants: {
        [owner.grantId]: boundGrant,
        [ciId]: { phase: "ci", status: "reserved", identity: runnerIdentity(target, ciId) },
      },
    },
  };
  const route = {
    lifecycleId: owner.lifecycleId,
    target,
    publication: { grantId: owner.grantId, base: head },
  };
  const state = { activeTickets: { [owner.lifecycleId]: owner }, nativeCI: { [key]: route } };
  assert.equal(seedReceiptContext(advanced, boundGrant, { state, owner }).head, head);
  assert.equal(seedReceiptContext(advanced, boundGrant), null);
  assert.equal(
    seedReceiptContext(advanced, boundGrant, { state, owner: { ...owner, runId: "12" } }),
    null
  );
  for (const changed of [
    { ...route, publication: { ...route.publication, base: candidate } },
    { ...route, publication: { ...route.publication, grantId: "different" } },
    { ...route, target: { ...target, head: "d".repeat(40) } },
  ])
    assert.equal(
      seedReceiptContext(advanced, boundGrant, {
        state: { ...state, nativeCI: { [key]: changed } },
        owner,
      }),
      null
    );
  assert.equal(seedFor(advanced, boundGrant, null), false);
  assert.throws(() => seedFor(advanced, boundGrant, capability), /Seed scope/);
});

test("the seed requires the explicit watchdog permit for the same #372 criteria, policy and controller", () => {
  assert.equal(seedFor(lifecycle, grant, capability), true);
  const legacy = structuredClone(capability);
  legacy.scope.codeContinuation.kind = "held-outcome";
  assert.equal(seedFor(lifecycle, grant, legacy), false);
  assert.equal(seedFor(lifecycle, grant, null), false);
  const changed = structuredClone(capability);
  changed.scope.codeContinuation.seedDigest = "b".repeat(64);
  assert.throws(() => seedFor(lifecycle, grant, changed), /Seed scope/);
  assert.throws(() => seedFor({ ...lifecycle, issue: 373 }, grant, capability), /Seed scope/);
  assert.throws(
    () => seedFor({ ...lifecycle, criteriaHash: "b".repeat(64) }, grant, capability),
    /Seed scope/
  );
  assert.throws(
    () =>
      seedFor(
        lifecycle,
        { ...grant, run: { ...grant.run, workflowSha: "b".repeat(40) } },
        capability
      ),
    /Seed scope/
  );
});

test("seed validation denies edits and requires an explicit accept on the exact digest", () => {
  const { toolPolicy } = seedRole(head);
  assert.deepEqual(toolPolicy.editablePaths, []);
  assert.equal(allowsRelative(toolPolicy, "src/containers/TransactionsContainer.tsx"), false);
  assert.equal(allowsRelative(toolPolicy, ".factory-output/evidence.md"), false);
  const verdict = {
    verdict: "accept",
    seedDigest: digest,
    summary: "The applied filters are visible.",
  };
  assert.deepEqual(validateSeedVerdict(verdict), verdict);
  for (const invalid of [
    undefined,
    { ...verdict, verdict: "reject" },
    { ...verdict, summary: " " },
    { ...verdict, seedDigest: "b".repeat(64) },
    { ...verdict, claimedTests: true },
  ])
    assert.equal(validateSeedVerdict(invalid), null);
  assert.equal(
    hasReportedSeedUsage([{ kind: "final", reportedComplete: true, complete: false }]),
    true
  );
  assert.equal(
    hasReportedSeedUsage([{ kind: "final", reportedComplete: false, complete: false }]),
    false
  );
  assert.equal(hasReportedSeedUsage([{ kind: "snapshot", reportedComplete: true }]), false);
});

test("the observer holds an exact seed workflow if a file, its verdict, or its context is wrong", () => {
  const plain = {
    files: [
      { path: "src/containers/TransactionsContainer.tsx", mode: "100644", content: "different" },
    ],
    evidence: "Ordinary code evidence",
  };
  const seeded = {
    ...plain,
    evidence:
      "Factory seed validation v1\n" +
      JSON.stringify({ seedDigest: digest, summary: "Reviewed the patch.", verdict: "accept" }) +
      "\n",
  };
  assert.equal(verifySeedBundle(plain, lifecycle, grant, false), true);
  assert.equal(verifySeedBundle(plain, lifecycle, grant, true), false);
  assert.equal(verifySeedBundle(seeded, lifecycle, grant, true), false);
  assert.equal(verifySeedBundle(seeded, { ...lifecycle, issue: 373 }, grant, false), false);
});

test("a modified seed patch is rejected before touching a checkout", () => {
  assert.throws(
    () => applySeed("unused", head, Buffer.from("modified patch")),
    /Seed patch digest/
  );
});
