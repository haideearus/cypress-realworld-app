const assert = require("node:assert/strict");
const { test } = require("node:test");
const { available, initializeRunnerBudget, selectProfile, validateProfile } = require("../factory/resource-policy.cjs");
const { hash } = require("../factory/lifecycle-contract.cjs");
const { lifecycle } = require("./helpers/lifecycle-fixture.cjs");
const { buildTicketRunnerCandidate } = require("../factory/ticket-runner-candidate.cjs");

const evidenceDigest = "1".repeat(64);

test("the ordinary profile budgets each paired completion and one held review-status check", () => {
  const installed = selectProfile("ticket");
  const result = buildTicketRunnerCandidate({ stageTimeoutMinutes: 15, observeTimeoutMinutes: 8, evidenceDigest });
  assert.equal(result.activation, "candidate");
  assert.equal(result.profile.totalRunnerMs, 19700979);
  assert.equal(result.profile.firstMainReserveMs, 4743996);
  assert.equal(result.profile.reviewReserveMs, 1981998);
  assert.equal(result.ticketCosts.completion, 1683996);
  assert.equal(result.ticketCosts.reviewChecks, 600999);
  assert.equal(result.ticketCosts.prCI, 4743996);
  assert.equal(result.releaseFirstMainMs, 4743996);
  assert.equal(result.linkedThroughFirstMainMs, 19700979);
  assert.deepEqual(result.profile.jobs.code.map(({ recordsTokens }) => recordsTokens), [true, false]);
  assert.deepEqual(result.profile.jobs.review.map(({ recordsTokens }) => recordsTokens), [true, false]);
  assert.ok(result.profile.jobs.merge.every(({ recordsTokens }) => !recordsTokens));
  assert.equal(result.profile.evidenceDigest, evidenceDigest);
  assert.deepEqual(validateProfile(result.profile), result.profile);
  assert.equal(result.digest, hash(result.profile));
  assert.deepEqual(selectProfile("ticket"), installed);
  const ticket = initializeRunnerBudget(lifecycle("issue:21", evidenceDigest), result.profile);
  assert.equal(available(ticket, "code"), 14956983 - 1981998);
  assert.equal(available(ticket, "review"), 14956983);
});

test("a missing or invalid reviewed workflow ceiling cannot produce a quota candidate", () => {
  assert.throws(() => buildTicketRunnerCandidate({ stageTimeoutMinutes: 15, evidenceDigest }));
  assert.throws(() => buildTicketRunnerCandidate({ stageTimeoutMinutes: 15, observeTimeoutMinutes: 8, evidenceDigest: "unknown" }));
});
