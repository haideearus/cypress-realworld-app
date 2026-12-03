const c = require("./lifecycle-contract.cjs");
const { validateProfile } = require("./resource-policy.cjs");
const { CI_TIMEOUTS, CI_CLEANUP_MS } = require("./native-ci-index.cjs");
const { hasJobBounds } = require("./initial-review-check.cjs");
const { TIMEOUT_MINUTES, CLEANUP_MS } = require("./metered-completion-contract.cjs");

const job = (key, timeoutMinutes, cleanupMs, recordsTokens = false) =>
  ({ key, timeoutMinutes, cleanupMs, recordsTokens });
const total = (jobs) => jobs.reduce((sum, item) => sum + item.timeoutMinutes * 60000 + item.cleanupMs, 0);

// An upper bound for one attempt at each phase. Production installation requires
// the exact workflow and provider evidence. Checkout/build/model jobs use one
// timeout per job, including setup.
function buildTicketRunnerCandidate({ stageTimeoutMinutes, observeTimeoutMinutes, evidenceDigest }) {
  const stage = (recordsTokens) => [
    job("stage", stageTimeoutMinutes, CI_CLEANUP_MS, recordsTokens),
    job("observe", observeTimeoutMinutes, CI_CLEANUP_MS),
  ];
  const jobs = {
    triage: stage(false),
    code: stage(true),
    ci: Object.entries(CI_TIMEOUTS).map(([key, minutes]) => job(key, minutes, CI_CLEANUP_MS)),
    review: stage(true),
    "review-check": [job("gate", 5, CI_CLEANUP_MS)],
    merge: stage(false),
    completion: [job("complete", TIMEOUT_MINUTES, CLEANUP_MS)],
  };
  const stages = [jobs.triage, jobs.code, jobs.review, jobs.merge];
  const ticketCosts = {
    stageWorkers: stages.reduce((sum, entry) => sum + total(entry), 0),
    completion: stages.length * total(jobs.completion),
    prCI: total(jobs.ci),
    reviewChecks: total(jobs["review-check"]),
  };
  const releaseFirstMainMs = total(jobs.ci);
  const totalRunnerMs = Object.values(ticketCosts).reduce((sum, measure) => sum + measure, 0) +
    releaseFirstMainMs;
  const profile = validateProfile({
    version: 1,
    kind: "ticket",
    model: "claude-sonnet-5",
    runtime: "factory-supervisor-sdk@0.3.322",
    totalRunnerMs,
    firstMainReserveMs: releaseFirstMainMs,
    reviewReserveMs: total(jobs.review),
    evidenceDigest,
    jobs,
  });
  if (!hasJobBounds({ runnerBudget: { profile } })) c.fail("Required native review bounds changed");
  return {
    activation: "candidate",
    digest: c.hash(profile),
    profile,
    ticketCosts,
    releaseFirstMainMs,
    linkedThroughFirstMainMs: totalRunnerMs,
  };
}

module.exports = { buildTicketRunnerCandidate };
