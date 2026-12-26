const c = require("./lifecycle-contract.cjs");
const TOKEN_KEYS = c.KEYS.filter((key) => key !== "runnerMs");
const PHASES = [
  "triage",
  "code",
  "ci",
  "review",
  "review-check",
  "merge",
  "deployment",
  "verify-live",
  "plan",
  "discover",
  "completion",
];
const KINDS = ["ticket", "plan", "discovery", "release", "supervision"];
const OBSERVATION_TRIAL_SCOPE = "observation-trial";
const FUNCTIONAL_QUALIFICATION_SCOPE = "functional-qualification";
const TERMINAL = new Set([
  "success",
  "failure",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "neutral",
  "stale",
  "startup_failure",
]);
const id = (value) => c.stringMatch(c.MUTATION, value);
const numericId = (value) => typeof value === "string" && /^[1-9]\d*$/.test(value);
const digest = (value) => c.stringMatch(c.DIGEST, value);
const ms = (value) => Number.isSafeInteger(value) && value >= 0;
const decision = (reason) => ({ ok: false, reason });
const bounds = (job) => job.timeoutMinutes * 60000 + job.cleanupMs;
const sum = (values) => {
  const total = values.reduce((result, value) => result + value, 0);
  if (!ms(total)) c.fail("Invalid runner-time arithmetic");
  return total;
};
const emptyVector = (runnerMs) => ({ ...c.zero(), runnerMs });
function validateProfile(profile) {
  const observationTrial = profile?.scope === OBSERVATION_TRIAL_SCOPE;
  const functionalQualification = profile?.scope === FUNCTIONAL_QUALIFICATION_SCOPE;
  const firstMain = Object.hasOwn(profile ?? {}, "firstMainReserveMs");
  if (
    !c.exact(profile, [
      "version",
      "kind",
      "model",
      "runtime",
      "totalRunnerMs",
      "reviewReserveMs",
      "evidenceDigest",
      "jobs",
      ...(observationTrial || functionalQualification ? ["scope"] : []),
      ...(firstMain ? ["firstMainReserveMs"] : []),
    ]) ||
    profile.version !== 1 ||
    !KINDS.includes(profile.kind) ||
    profile.model !== "claude-sonnet-5" ||
    profile.runtime !== "factory-supervisor-sdk@0.3.322" ||
    !ms(profile.totalRunnerMs) ||
    profile.totalRunnerMs === 0 ||
    !ms(profile.reviewReserveMs) ||
    profile.reviewReserveMs > profile.totalRunnerMs ||
    (firstMain &&
      (profile.kind !== "ticket" || observationTrial || !ms(profile.firstMainReserveMs) ||
        profile.firstMainReserveMs === 0 ||
        profile.firstMainReserveMs > profile.totalRunnerMs - profile.reviewReserveMs)) ||
    !digest(profile.evidenceDigest) ||
    !c.record(profile.jobs) ||
    !Object.keys(profile.jobs).length
  )
    c.fail("Invalid runner quota profile");
  for (const [phase, jobs] of Object.entries(profile.jobs)) {
    if (
      !PHASES.includes(phase) ||
      (phase === "review-check" && profile.kind !== "ticket") ||
      (profile.kind === "supervision" && phase !== "triage") ||
      !Array.isArray(jobs) ||
      !jobs.length ||
      jobs.length > 64 ||
      jobs.some(
        (job) =>
          !c.exact(job, ["key", "timeoutMinutes", "cleanupMs", "recordsTokens"]) ||
          !id(job.key) ||
          typeof job.recordsTokens !== "boolean" ||
          (profile.kind === "supervision" && job.recordsTokens) ||
          !Number.isSafeInteger(job.timeoutMinutes) ||
          job.timeoutMinutes < 1 ||
          job.timeoutMinutes > 360 ||
          !ms(job.cleanupMs) ||
          job.cleanupMs === 0
      ) ||
      new Set(jobs.map(({ key }) => key)).size !== jobs.length ||
      sum(jobs.map(bounds)) > profile.totalRunnerMs
    )
      c.fail("Invalid protected job bounds");
  }
  if (observationTrial) {
    const { CLEANUP_MS, hasBounds } = require("./metered-completion-contract.cjs");
    const triage = profile.jobs.triage;
    if (
      profile.kind !== "ticket" ||
      profile.reviewReserveMs !== 0 ||
      Object.keys(profile.jobs).some((phase) => !["triage", "completion"].includes(phase)) ||
      triage?.length !== 2 ||
      !["stage", "observe"].every((key) =>
        triage.some(
          (job) =>
            job.key === key &&
            job.timeoutMinutes === 2 &&
            job.cleanupMs >= CLEANUP_MS &&
            !job.recordsTokens
        )
      ) ||
      (profile.jobs.completion && !hasBounds({ runnerBudget: { profile } })) ||
      sum(Object.values(profile.jobs).flat().map(bounds)) > profile.totalRunnerMs
    )
      c.fail("Invalid model-free observation trial runner quota profile");
    return profile;
  }
  if (functionalQualification) {
    const { CLEANUP_MS, hasBounds } = require("./metered-completion-contract.cjs");
    const discover = profile.jobs.discover;
    if (
      profile.kind !== "discovery" ||
      profile.reviewReserveMs !== 0 ||
      !c.exact(profile.jobs, ["discover", "completion"]) ||
      discover.length !== 2 ||
      !["stage", "observe"].every((key) => discover.some(
        (job) => job.key === key && job.cleanupMs >= CLEANUP_MS && !job.recordsTokens
      )) ||
      !hasBounds({ runnerBudget: { profile } }) ||
      sum(Object.values(profile.jobs).flat().map(bounds)) !== profile.totalRunnerMs
    ) c.fail("Invalid model-free browser qualification runner quota profile");
  }
  if (
    profile.kind === "ticket" &&
    (!profile.jobs.review || profile.reviewReserveMs < sum(profile.jobs.review.map(bounds)))
  )
    c.fail("Independent review must be fully reserved");
  // The release can hand off to a manual Render deploy after first-main CI.
  // GitHub deployment and live verification budgets must be supplied together.
  const manualRelease = profile.kind === "release" && c.exact(profile.jobs, ["ci"]);
  if (manualRelease && sum(profile.jobs.ci.map(bounds)) !== profile.totalRunnerMs)
    c.fail("Manual releases fund only their exact CI allowance");
  const required = {
    ticket: ["code", "ci", "review", "merge"],
    plan: ["plan"],
    discovery: ["discover"],
    release: manualRelease ? ["ci"] : ["ci", "deployment", "verify-live"],
    supervision: ["triage"],
  }[profile.kind];
  if (
    required.some((phase) => !profile.jobs[phase]) ||
    Object.entries(profile.jobs).some(
      ([phase, jobs]) =>
        phase !== "review" &&
        sum(jobs.map(bounds)) >
          profile.totalRunnerMs - profile.reviewReserveMs - (profile.firstMainReserveMs ?? 0)
    )
  )
    c.fail("Runner quota profile cannot admit its required stages");
  if (!profile.jobs.review && profile.reviewReserveMs !== 0)
    c.fail("Review reserve has no job bounds");
  return profile;
}
function selectProfile(kind, scope) {
  const registry = require("./resource-profiles.json");
  const entries = Array.isArray(registry?.profiles)
    ? registry.profiles.filter(
        (entry) => entry?.profile?.kind === kind && entry.profile.scope === scope
      )
    : [];
  if (registry.version !== 1 || entries.length !== 1) return decision("HOLD_POLICY_NOT_SELECTED");
  const entry = entries[0];
  try {
    const profile = validateProfile(entry.profile);
    if (entry.digest !== c.hash(profile)) return decision("HOLD_POLICY_NOT_SELECTED");
    return { ok: true, profile: structuredClone(profile), digest: entry.digest };
  } catch {
    return decision("HOLD_POLICY_NOT_SELECTED");
  }
}
function initializeRunnerBudget(lifecycle, input, trial) {
  c.validateLifecycle(lifecycle);
  const profile = structuredClone(validateProfile(input));
  const policyId = c.hash(profile);
  if (
    profile.kind !== lifecycle.kind ||
    lifecycle.runnerBudget ||
    lifecycle.legacy !== null ||
    lifecycle.status !== "queued" ||
    (profile.scope === OBSERVATION_TRIAL_SCOPE) !== (trial !== undefined) ||
    c.KEYS.some((key) => lifecycle.consumed[key] || lifecycle.reserved[key])
  )
    c.fail("Runner quota can only initialize a new lifecycle");
  return c.validateLifecycle({
    ...lifecycle,
    ...(trial ? { observationTrial: trial.policy, observationOrigin: trial.origin } : {}),
    policyId,
    approved: emptyVector(profile.totalRunnerMs),
    reviewReserve: emptyVector(profile.reviewReserveMs),
    runnerBudget: {
      profile,
      grants: {},
      ...(require("./resource-profiles.json").profiles.some(entry => entry.digest === policyId) &&
        Object.values(profile.jobs).some(jobs => jobs.some(job => job.recordsTokens))
        ? { claudeUsageCapMicroUsd: 1500000 } : {}),
    },
  });
}
const expectedKeys = ["workflowPath", "workflowSha", "head", "requestKey"];
const runKeys = [...expectedKeys, "runId", "runAttempt"];
function validExpected(value, { bound = false } = {}) {
  return (
    c.exact(value, bound ? runKeys : expectedKeys) &&
    typeof value.workflowPath === "string" &&
    /^\.github\/workflows\/[a-zA-Z0-9_-]+\.ya?ml$/.test(value.workflowPath) &&
    c.stringMatch(c.SHA, value.workflowSha) &&
    c.stringMatch(c.SHA, value.head) &&
    id(value.requestKey) &&
    (!bound ||
      (numericId(value.runId) && Number.isSafeInteger(value.runAttempt) && value.runAttempt > 0))
  );
}
const validUnsentReason = (reason) =>
  [
    "OWNER_STOP",
    "WORKFLOW_REVISION_CHANGED",
    "SOURCE_EVIDENCE_CHANGED",
    "SOURCE_EVIDENCE_UNAVAILABLE",
    "WEEKLY_PLAN_DEFERRED",
    "WEEKLY_FEATURE_DEFERRED",
  ].includes(reason);

function validateBudget(root) {
  const budget = root.runnerBudget;
  const claudeUsage = Object.hasOwn(budget ?? {}, "claudeUsageCapMicroUsd");
  if (!c.exact(budget, ["profile", "grants", ...(claudeUsage ? ["claudeUsageCapMicroUsd"] : [])]) ||
      !c.record(budget.grants))
    c.fail("Invalid runner quota record");
  const profile = validateProfile(budget.profile);
  if (claudeUsage &&
      (budget.claudeUsageCapMicroUsd !== 1500000 ||
        !Object.values(profile.jobs).some(jobs => jobs.some(job => job.recordsTokens)) ||
        Object.values(profile.jobs).some(jobs => jobs.filter(job => job.recordsTokens).length > 1)))
    c.fail("Invalid Claude run usage policy");
  if (
    profile.kind !== root.kind ||
    (profile.scope === OBSERVATION_TRIAL_SCOPE && !root.observationTrial) ||
    c.hash(profile) !== root.policyId ||
    root.approved.runnerMs !== profile.totalRunnerMs ||
    TOKEN_KEYS.some((k) => root.approved[k] || root.reserved[k] || root.reviewReserve[k])
  )
    c.fail("Runner quota profile mismatch");
  const grants = Object.entries(budget.grants);
  const seenRuns = new Set();
  for (const [key, grant] of grants) {
    const unsent = grant?.status === "unsent";
    const usesClaude = claudeUsage &&
      profile.jobs[grant?.phase]?.some(job => job.recordsTokens);
    if (
      !id(key) ||
      !c.exact(grant, [
        "phase",
        "identity",
        "run",
        "runnerMs",
        "drawnReviewMs",
        "status",
        "terminalDigest",
        "actualRunnerMs",
        "tokenCoverage",
        "terminalModelJobIds",
        "tokenEvents",
        ...(usesClaude ? ["claudeUsageMicroUsd"] : []),
        ...(unsent ? ["unsentReason"] : []),
      ]) ||
      !Object.hasOwn(profile.jobs, grant.phase) ||
      (usesClaude &&
        (!Number.isSafeInteger(grant.claudeUsageMicroUsd) || grant.claudeUsageMicroUsd < 1 ||
          grant.claudeUsageMicroUsd > budget.claudeUsageCapMicroUsd)) ||
      !validExpected(grant.identity) ||
      grant.identity.requestKey !== key ||
      grant.runnerMs !== sum(profile.jobs[grant.phase].map(bounds)) ||
      !ms(grant.drawnReviewMs) ||
      grant.drawnReviewMs > Math.min(grant.runnerMs, profile.reviewReserveMs) ||
      (grant.phase !== "review" && grant.drawnReviewMs !== 0) ||
      !["reserved", "settled", "overrun", "unsent"].includes(grant.status) ||
      (unsent && (grant.run !== null || !validUnsentReason(grant.unsentReason))) ||
      (grant.run !== null &&
        (!validExpected(grant.run, { bound: true }) ||
          expectedKeys.some((k) => grant.run[k] !== grant.identity[k]))) ||
      (grant.status === "reserved" || unsent
        ? grant.terminalDigest !== null ||
          grant.actualRunnerMs !== null ||
          grant.tokenCoverage !== null ||
          grant.terminalModelJobIds !== null
        : !grant.run ||
          !digest(grant.terminalDigest) ||
          !ms(grant.actualRunnerMs) ||
          !["reported", "incomplete", "none", "not-applicable"].includes(grant.tokenCoverage)) ||
      (grant.status === "settled" && grant.actualRunnerMs > grant.runnerMs)
    )
      c.fail("Invalid runner grant record");
    if (grant.run) {
      const runKey = `${grant.run.runId}:${grant.run.runAttempt}`;
      if (seenRuns.has(runKey)) c.fail("Duplicate platform run attempt in lifecycle");
      seenRuns.add(runKey);
    }
  }
  const records = grants.map(([, grant]) => grant);
  const tokenTotals = c.zero();
  for (const grant of records) {
    const measured = grant.status === "settled" || grant.status === "overrun";
    if (!c.record(grant.tokenEvents) || (!measured && Object.keys(grant.tokenEvents).length))
      c.fail("Invalid token observation journal");
    if (measured) {
      if (
        !Array.isArray(grant.terminalModelJobIds) ||
        grant.terminalModelJobIds.some((key) => !numericId(key)) ||
        new Set(grant.terminalModelJobIds).size !== grant.terminalModelJobIds.length ||
        grant.tokenCoverage !== summarizeTokenEvents(grant, tokenTotals)
      )
        c.fail("Invalid terminal job or token observations");
    }
  }
  if (TOKEN_KEYS.some((key) => root.consumed[key] !== tokenTotals[key]))
    c.fail("Token observation totals differ from journal");
  const reserved = sum(
    records.filter((g) => g.status === "reserved" || g.status === "overrun").map((g) => g.runnerMs)
  );
  const consumed = sum(records.filter((g) => g.status === "settled").map((g) => g.actualRunnerMs));
  const reviewSpent = sum(
    records
      .filter((g) => g.status !== "unsent")
      .map((g) =>
        g.status === "settled" ? Math.min(g.drawnReviewMs, g.actualRunnerMs) : g.drawnReviewMs
      )
  );
  if (
    reserved !== root.reserved.runnerMs ||
    consumed !== root.consumed.runnerMs ||
    reviewSpent + root.reviewReserve.runnerMs !== profile.reviewReserveMs ||
    (profile.firstMainReserveMs !== undefined &&
      sum([reserved, consumed, root.reviewReserve.runnerMs, profile.firstMainReserveMs]) >
        profile.totalRunnerMs)
  )
    c.fail("Invalid runner balance");
}
function stageRunnerMs(lifecycle, phase) {
  const jobs = lifecycle.runnerBudget?.profile.jobs[phase];
  return jobs ? sum(jobs.map(bounds)) : Infinity;
}
function available(lifecycle, phase, { includeFirstMain = false } = {}) {
  c.validateLifecycle(lifecycle);
  if (
    !lifecycle.runnerBudget ||
    Object.values(lifecycle.runnerBudget.grants).some((grant) => grant.status === "overrun")
  )
    return 0;
  return (
    lifecycle.approved.runnerMs -
    lifecycle.consumed.runnerMs -
    lifecycle.reserved.runnerMs -
    (includeFirstMain && phase === "merge" ? 0 : (lifecycle.runnerBudget.profile.firstMainReserveMs ?? 0)) -
    (phase === "review" ? 0 : lifecycle.reviewReserve.runnerMs)
  );
}
function claudeUsageCharge(grant) {
  if (!grant.claudeUsageMicroUsd || grant.status === "unsent") return 0;
  if (grant.status === "settled" && grant.terminalModelJobIds.length === 0) return 0;
  if (grant.status !== "settled") return grant.claudeUsageMicroUsd;
  const [job] = grant.terminalModelJobIds;
  const events = Object.values(grant.tokenEvents).filter(event => event.jobId === job);
  const finals = events.filter(event => event.kind === "final" && event.estimatedUsageMicroUsd !== undefined);
  const measured = sum(finals.map(event => event.estimatedUsageMicroUsd));
  const sessionCount = new Set(events.map(event => event.sessionId)).size;
  return sessionCount && finals.length === sessionCount && finals.every(event => event.complete || event.reportedComplete)
    ? measured : Math.max(measured, grant.claudeUsageMicroUsd);
}

function availableClaudeUsage(budget, phase) {
  if (!budget.claudeUsageCapMicroUsd || !budget.profile.jobs[phase]?.some(job => job.recordsTokens))
    return undefined;
  const grants = Object.values(budget.grants);
  const reviewReserve = phase !== "review" && budget.profile.jobs.review?.some(job => job.recordsTokens)
    ? 300000 : 0;
  return Math.max(0, budget.claudeUsageCapMicroUsd - reviewReserve -
    sum(grants.map(claudeUsageCharge)));
}

function reserveStage({ lifecycle, phase, grantId, identity }) {
  c.validateLifecycle(lifecycle);
  const budget = lifecycle.runnerBudget;
  if (!budget) return { decision: decision("HOLD_POLICY_NOT_SELECTED"), lifecycle };
  if (
    !id(grantId) ||
    !validExpected(identity) ||
    identity.requestKey !== grantId ||
    identity.head !== lifecycle.head
  )
    c.fail("Invalid runner reservation identity");
  if (!Object.hasOwn(budget.profile.jobs, phase))
    return { decision: decision("HOLD_STAGE_BOUNDS"), lifecycle };
  const prior = Object.hasOwn(budget.grants, grantId) ? budget.grants[grantId] : null;
  if (prior) {
    if (prior.phase !== phase || c.hash(prior.identity) !== c.hash(identity))
      c.fail("Runner grant identity conflict");
    return {
      decision: decision("RUNNER_GRANT_ALREADY_EXISTS"),
      lifecycle,
      grant: structuredClone(prior),
    };
  }
  if (Object.values(budget.grants).some((grant) => grant.status === "overrun"))
    return { decision: decision("HOLD_RUNNER_OVERRUN"), lifecycle };
  if (
    ["stopped", "completed", "observed-recovered", "failed", "held-side-effect"].includes(
      lifecycle.status
    )
  )
    return { decision: decision("HOLD_LIFECYCLE_STATUS"), lifecycle };
  const runnerMs = stageRunnerMs(lifecycle, phase);
  if (runnerMs > available(lifecycle, phase))
    return { decision: decision("RUN_RESOURCES_EXHAUSTED"), lifecycle };
  const claudeUsageMicroUsd = availableClaudeUsage(budget, phase);
  if (claudeUsageMicroUsd === 0)
    return { decision: decision("CLAUDE_RUN_BUDGET_EXHAUSTED"), lifecycle };
  const next = structuredClone(lifecycle);
  const drawnReviewMs = phase === "review" ? Math.min(runnerMs, next.reviewReserve.runnerMs) : 0;
  const grant = {
    phase,
    identity: structuredClone(identity),
    run: null,
    runnerMs,
    drawnReviewMs,
    status: "reserved",
    terminalDigest: null,
    actualRunnerMs: null,
    tokenCoverage: null,
    terminalModelJobIds: null,
    tokenEvents: {},
    ...(claudeUsageMicroUsd === undefined ? {} : { claudeUsageMicroUsd }),
  };
  Object.defineProperty(next.runnerBudget.grants, grantId, {
    value: grant,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  next.reserved.runnerMs += runnerMs;
  next.reviewReserve.runnerMs -= drawnReviewMs;
  if (phase === "review" && next.kind === "ticket" && !next.dependencyOrigin)
    next.normalReviewGrantId = grantId;
  return {
    decision: { ok: true },
    lifecycle: c.validateLifecycle(next),
    grant: structuredClone(grant),
  };
}
// The lifecycle store verifies the absence of a send marker under the same CAS.
function withdrawUnsentGrant(lifecycle, grantId, reason) {
  c.validateLifecycle(lifecycle);
  const grant = lifecycle.runnerBudget?.grants[grantId];
  if (grant?.status !== "reserved" || grant.run !== null || !validUnsentReason(reason))
    c.fail("Runner grant does not support unsent disposition");
  const next = structuredClone(lifecycle);
  next.runnerBudget.grants[grantId] = { ...grant, status: "unsent", unsentReason: reason };
  next.reserved.runnerMs -= grant.runnerMs;
  next.reviewReserve.runnerMs += grant.drawnReviewMs;
  if (reason === "SOURCE_EVIDENCE_CHANGED") {
    next.status = "held-evidence";
    next.reason = "EVIDENCE_STALE";
    next.nextEligibleAt = null;
  }
  return c.validateLifecycle(next);
}

function bindRunnerGrant(lifecycle, grantId, run) {
  c.validateLifecycle(lifecycle);
  const grants = lifecycle.runnerBudget?.grants;
  const grant = grants && Object.hasOwn(grants, grantId) ? grants[grantId] : null;
  if (
    !grant ||
    grant.status === "unsent" ||
    !validExpected(run, { bound: true }) ||
    expectedKeys.some((k) => run[k] !== grant.identity[k])
  )
    c.fail("Runner binding identity conflict");
  if (grant.run) {
    if (c.hash(grant.run) !== c.hash(run)) c.fail("Runner binding identity conflict");
    return lifecycle;
  }
  const next = structuredClone(lifecycle);
  next.runnerBudget.grants[grantId].run = structuredClone(run);
  return c.validateLifecycle(next);
}
function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
    return NaN;
  const parsed = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + ".000Z" : value;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical ? parsed : NaN;
}
function measureTerminalJob(job) {
  if (job.status !== "completed" || !TERMINAL.has(job.conclusion)) return null;
  if (Object.hasOwn(job, "runnerless"))
    return job.runnerless === true &&
      ["cancelled", "failure"].includes(job.conclusion) &&
      job.startedAt === null &&
      job.completedAt === null
      ? 0
      : null;
  if (job.conclusion === "skipped")
    return job.startedAt === null && job.completedAt === null ? 0 : null;
  const elapsed = timestamp(job.completedAt) - timestamp(job.startedAt);
  if (!ms(elapsed)) return null;
  return elapsed + (job.startedAt.length === 20 || job.completedAt.length === 20 ? 999 : 0);
}
function summarizeTokenEvents(grant, totals) {
  if (grant.terminalModelJobIds.length === 0 && Object.keys(grant.tokenEvents).length === 0)
    return "not-applicable";
  const sessions = new Map();
  const finals = new Map();
  const events = Object.entries(grant.tokenEvents);
  for (const [key, event] of events) {
    if (
      !digest(key) ||
      !c.exact(event, ["digest", "jobId", "sessionId", "kind", "complete", "values",
        ...(Object.hasOwn(event ?? {}, "reportedComplete") ? ["reportedComplete"] : []),
        ...(Object.hasOwn(event ?? {}, "estimatedUsageMicroUsd") ? ["estimatedUsageMicroUsd"] : [])]) ||
      !digest(event.digest) ||
      !digest(event.sessionId) ||
      !grant.terminalModelJobIds.includes(event.jobId) ||
      !["snapshot", "final", "interrupted"].includes(event.kind) ||
      typeof event.complete !== "boolean" ||
      (Object.hasOwn(event, "estimatedUsageMicroUsd") &&
        (!grant.claudeUsageMicroUsd || !validClaudeUsageEstimate(event))) ||
      !c.record(event.values) ||
      Object.entries(event.values).some(
        ([name, value]) => !TOKEN_KEYS.includes(name) || !ms(value)
      ) ||
      (Object.hasOwn(event, "reportedComplete") && (event.reportedComplete !== true || event.complete)) ||
      ((event.complete || event.reportedComplete) &&
        (event.kind !== "final" || !TOKEN_KEYS.every((name) => Object.hasOwn(event.values, name))))
    )
      c.fail("Invalid token observation journal");
    const jobSessions = sessions.get(event.jobId) ?? new Set();
    jobSessions.add(event.sessionId);
    if (jobSessions.size > (grant.phase === "code" && grant.claudeUsageMicroUsd ? 2 : 1))
      c.fail("Token receipt session conflict");
    sessions.set(event.jobId, jobSessions);
    if (event.kind === "final") {
      const sessionKey = event.jobId + ":" + event.sessionId;
      if (finals.has(sessionKey)) c.fail("Conflicting final token receipts");
      finals.set(sessionKey, event.complete);
    }
    for (const [name, value] of Object.entries(event.values))
      totals[name] = sum([totals[name], value]);
  }
  if (
    grant.terminalModelJobIds.length &&
    grant.terminalModelJobIds.every(job => sessions.has(job) &&
      [...sessions.get(job)].every(session => finals.get(job + ":" + session) === true))
  )
    return "reported";
  return events.length ? "incomplete" : "none";
}

// The SDK may account for every reported model while excluding its own helpers.
// Keep that gap visible in tokenCoverage. Runner time still caps all processes.
function hasReportedModelUsage(grant) {
  if (grant?.status !== "settled" || !grant.terminalModelJobIds?.length) return false;
  const events = Object.values(grant.tokenEvents);
  const reported = new Set(events.filter((event) =>
    event.kind === "final" && (event.complete === true || event.reportedComplete === true)
  ).map(event => event.jobId + ":" + event.sessionId));
  return grant.terminalModelJobIds.every(jobId => events.some(event => event.jobId === jobId)) &&
    events.every(event => reported.has(event.jobId + ":" + event.sessionId));
}
const tokenReceiptFields = [
  "eventId",
  "lifecycleId",
  "grantId",
  "identity",
  "sessionId",
  "model",
  "sourceDigest",
  "kind",
  "delta",
  "duplicate",
  "reportedComplete",
  "complete",
  "values",
  "accounting",
  "observedAt",
  "policyDigest",
];
function validClaudeUsageEstimate(event) {
  return event.kind === "final" &&
    Number.isSafeInteger(event.estimatedUsageMicroUsd) && event.estimatedUsageMicroUsd > 0;
}
function assertTokenReceipt(receipt, { lifecycleId, grantId, run, modelJobIds }) {
  if (
    !c.exact(receipt, [...tokenReceiptFields, ...(Object.hasOwn(receipt ?? {}, "estimatedUsageMicroUsd")
      ? ["estimatedUsageMicroUsd"] : [])]) ||
    (Object.hasOwn(receipt, "estimatedUsageMicroUsd") && !validClaudeUsageEstimate(receipt)) ||
    !digest(receipt.eventId) ||
    !digest(receipt.sourceDigest) ||
    !digest(receipt.sessionId) ||
    !digest(receipt.policyDigest) ||
    !Number.isFinite(timestamp(receipt.observedAt)) ||
    receipt.lifecycleId !== lifecycleId ||
    receipt.grantId !== grantId ||
    receipt.accounting !== "delta" ||
    receipt.model !== "all" ||
    receipt.duplicate !== false ||
    !["snapshot", "final", "interrupted"].includes(receipt.kind) ||
    typeof receipt.reportedComplete !== "boolean" ||
    typeof receipt.complete !== "boolean" ||
    (receipt.complete && !receipt.reportedComplete) ||
    (receipt.reportedComplete &&
      (receipt.kind !== "final" ||
        !TOKEN_KEYS.every((k) => Object.hasOwn(receipt.values ?? {}, k)))) ||
    !c.exact(receipt.identity, [
      "workflowPath",
      "workflowSha",
      "head",
      "runId",
      "runAttempt",
      "jobId",
    ]) ||
    !modelJobIds.includes(receipt.identity.jobId) ||
    ["workflowPath", "workflowSha", "head", "runId", "runAttempt"].some(
      (key) => receipt.identity[key] !== run[key]
    ) ||
    !c.record(receipt.values) ||
    !c.record(receipt.delta) ||
    c.hash(receipt.values) !== c.hash(receipt.delta) ||
    Object.entries(receipt.values).some(([name, value]) => !TOKEN_KEYS.includes(name) || !ms(value))
  )
    c.fail("Invalid token receipt identity or values");
}
function recordTokenReceipts({ lifecycle, grantId, receipts }) {
  c.validateLifecycle(lifecycle);
  const existing = lifecycle.runnerBudget?.grants;
  const grant = existing && Object.hasOwn(existing, grantId) ? existing[grantId] : null;
  if (!grant?.terminalModelJobIds || !Array.isArray(receipts))
    c.fail("Token observations require terminal runner identity");
  const next = structuredClone(lifecycle);
  const journal = next.runnerBudget.grants[grantId];
  const tokenTotals = c.zero();
  for (const receipt of receipts) {
    assertTokenReceipt(receipt, {
      lifecycleId: lifecycle.id,
      grantId,
      run: grant.run,
      modelJobIds: journal.terminalModelJobIds,
    });
    const fingerprint = c.hash(receipt);
    const old = Object.hasOwn(journal.tokenEvents, receipt.eventId)
      ? journal.tokenEvents[receipt.eventId]
      : null;
    if (old) {
      if (old.digest !== fingerprint) c.fail("Token receipt replay conflict");
      continue;
    }
    journal.tokenEvents[receipt.eventId] = {
      digest: fingerprint,
      jobId: receipt.identity.jobId,
      sessionId: receipt.sessionId,
      kind: receipt.kind,
      complete: receipt.complete,
      ...(receipt.reportedComplete && !receipt.complete ? { reportedComplete: true } : {}),
      ...(Object.hasOwn(receipt, "estimatedUsageMicroUsd") ?
        { estimatedUsageMicroUsd: receipt.estimatedUsageMicroUsd } : {}),
      values: structuredClone(receipt.values),
    };
    for (const [key, value] of Object.entries(receipt.values))
      tokenTotals[key] = sum([tokenTotals[key], value]);
  }
  journal.tokenCoverage = summarizeTokenEvents(journal, c.zero());
  next.consumed = c.sum(next.consumed, tokenTotals);
  return c.validateLifecycle(next);
}
function manualPilotCIBounds(lifecycle, workflowBlob) {
  const { isManualTrialCI } = require("./native-ci-index.cjs");
  if (!isManualTrialCI(workflowBlob) ||
      !require("./manual-v3-pilot.cjs").manualPilotLifecycle(lifecycle)) return null;
  return projectVerification(lifecycle, workflowBlob);
}

// The combined job is only a projection of the already reserved CI allocation.
// It never rewrites a ticket's profile, history or first-main reservation.
function combinedCIBounds(lifecycle, workflowBlob) {
  const ix = require("./native-ci-index.cjs");
  if (ix.isManualTrialCI(workflowBlob)) return manualPilotCIBounds(lifecycle, workflowBlob);
  if (workflowBlob !== ix.QUALIFICATION_CI_WORKFLOW_BLOB || !lifecycle?.runnerBudget ||
      lifecycle.legacy !== null || lifecycle.dependencyOrigin || lifecycle.observationTrial) return null;
  const { kind, sourceKey, runnerBudget, policyId } = lifecycle;
  const ticket = kind === "ticket" && ix.positive(lifecycle.issue) && sourceKey === "issue:" + lifecycle.issue &&
    runnerBudget.claudeUsageCapMicroUsd === 1500000 && ix.positive(runnerBudget.profile?.firstMainReserveMs);
  const release = kind === "release" && c.stringMatch(c.SHA, lifecycle.head) &&
    sourceKey === "release:" + lifecycle.head;
  if (!ticket && !release) return null;
  const selected = selectProfile(kind);
  if (!selected.ok || policyId !== selected.digest || !runnerBudget.profile ||
      c.hash(runnerBudget.profile) !== selected.digest) return null;
  return projectVerification(lifecycle, workflowBlob);
}

function projectVerification(lifecycle, workflowBlob) {
  const { CI_TIMEOUTS, CI_CLEANUP_MS, ciTimeouts } = require("./native-ci-index.cjs");
  const jobs = lifecycle.runnerBudget?.profile.jobs.ci;
  if (jobs?.length !== Object.keys(CI_TIMEOUTS).length ||
      jobs.some((job) => !Object.hasOwn(CI_TIMEOUTS, job.key) || job.recordsTokens ||
        job.timeoutMinutes < CI_TIMEOUTS[job.key] || job.cleanupMs < CI_CLEANUP_MS)) return null;
  const verify = { key: "verify", timeoutMinutes: ciTimeouts(workflowBlob).verify,
    cleanupMs: CI_CLEANUP_MS, recordsTokens: false };
  return bounds(verify) <= stageRunnerMs(lifecycle, "ci") ? [verify] : null;
}

function settleGrant({ lifecycle, grantId, terminalEvidence }) {
  c.validateLifecycle(lifecycle);
  const grants = lifecycle.runnerBudget?.grants;
  const grant = grants && Object.hasOwn(grants, grantId) ? grants[grantId] : null;
  const held = () => ({ settled: false, reason: "RUNNER_TERMINAL_EVIDENCE_REQUIRED", lifecycle });
  const scopedCI = Object.hasOwn(terminalEvidence ?? {}, "ciWorkflowBlob");
  if (
    !grant?.run ||
    !c.exact(terminalEvidence, ["run", "jobs", "evidenceDigest", ...(scopedCI ? ["ciWorkflowBlob"] : [])]) ||
    !digest(terminalEvidence.evidenceDigest) ||
    c.hash(terminalEvidence.run) !== c.hash(grant.run) ||
    !Array.isArray(terminalEvidence.jobs)
  )
    return held();
  const jobBounds = scopedCI
    ? grant.phase === "ci" && grant.run.runAttempt === 1 &&
      grant.runnerMs === stageRunnerMs(lifecycle, "ci") && grant.run.head === lifecycle.head &&
      (lifecycle.kind !== "release" || grant.run.workflowSha === lifecycle.head) &&
      combinedCIBounds(lifecycle, terminalEvidence.ciWorkflowBlob)
    : lifecycle.runnerBudget.profile.jobs[grant.phase];
  if (!jobBounds) return held();
  const jobs = terminalEvidence.jobs;
  if (
    jobs.length !== jobBounds.length ||
    new Set(jobs.map((job) => job?.key)).size !== jobs.length ||
    new Set(jobs.map((job) => job?.jobId)).size !== jobs.length
  )
    return held();
  const measurements = [];
  for (const planned of jobBounds) {
    const job = jobs.find((item) => item?.key === planned.key);
    if (
      !c.exact(job, [
        ...runKeys,
        "key",
        "jobId",
        "status",
        "conclusion",
        "startedAt",
        "completedAt",
        ...(Object.hasOwn(job ?? {}, "runnerless") ? ["runnerless"] : []),
      ]) ||
      !numericId(job.jobId) ||
      runKeys.some((key) => job[key] !== grant.run[key])
    )
      return held();
    const actual = measureTerminalJob(job);
    if (actual === null) return held();
    measurements.push({
      job,
      recordsTokens: planned.recordsTokens,
      overrun: actual > bounds(planned),
      actual,
    });
  }
  const terminalDigest = c.hash({
    evidenceDigest: terminalEvidence.evidenceDigest,
    jobs: measurements.map((m) => m.job),
  });
  if (grant.status !== "reserved") {
    if (terminalDigest !== grant.terminalDigest) c.fail("Runner settlement replay conflict");
    return {
      settled: grant.status === "settled",
      replayed: true,
      lifecycle,
      ...(grant.status === "overrun" ? { reason: "HOLD_RUNNER_OVERRUN" } : {}),
    };
  }
  const next = structuredClone(lifecycle);
  const actualRunnerMs = sum(measurements.map((m) => m.actual));
  const overrun = measurements.some((m) => m.overrun);
  const record = next.runnerBudget.grants[grantId];
  const terminalModelJobIds = measurements
    .filter(
      ({ job, recordsTokens }) => recordsTokens && job.conclusion !== "skipped" && !job.runnerless
    )
    .map(({ job }) => job.jobId)
    .sort();
  Object.assign(record, {
    status: overrun ? "overrun" : "settled",
    terminalDigest,
    actualRunnerMs,
    tokenCoverage: terminalModelJobIds.length ? "none" : "not-applicable",
    terminalModelJobIds,
  });
  if (!overrun) {
    next.reserved.runnerMs -= grant.runnerMs;
    next.consumed.runnerMs += actualRunnerMs;
    next.reviewReserve.runnerMs += Math.max(0, grant.drawnReviewMs - actualRunnerMs);
  }
  return {
    settled: !overrun,
    ...(overrun ? { reason: "HOLD_RUNNER_OVERRUN" } : {}),
    lifecycle: c.validateLifecycle(next),
  };
}
function assertBudgetTransition(before, after) {
  const previous = before.runnerBudget;
  const current = after.runnerBudget;
  if (!previous && !current) return;
  if (!previous || !current) c.fail("Runner budget mode is immutable");
  if (previous.claudeUsageCapMicroUsd !== current.claudeUsageCapMicroUsd)
    c.fail("Claude run allowance is immutable");
  if (before.kind === "ticket" && !before.dependencyOrigin) {
    const newReviews = Object.keys(current.grants).filter(
      (key) => !Object.hasOwn(previous.grants, key) && current.grants[key].phase === "review"
    );
    if (
      newReviews.length > 1 ||
      after.normalReviewGrantId !== (newReviews[0] ?? before.normalReviewGrantId)
    )
      c.fail("Normal review pointer must follow the most recent reservation");
  }
  for (const [key, old] of Object.entries(previous.grants)) {
    const next = Object.hasOwn(current.grants, key) ? current.grants[key] : null;
    if (!next) c.fail("Runner grants cannot be deleted");
    if (c.hash(old) === c.hash(next)) continue;
    if (old.status === "unsent" || next.status === "unsent")
      c.fail("Unsent runner disposition requires the protected stage transition");
    if (
      ["phase", "identity", "runnerMs", "drawnReviewMs", "claudeUsageMicroUsd"].some(
        (k) => c.hash(old[k]) !== c.hash(next[k])
      ) ||
      (old.run !== null && c.hash(old.run) !== c.hash(next.run)) ||
      (old.run === null && next.status !== "reserved")
    )
      c.fail("Existing runner grant accounting is immutable");
    if (
      old.status !== "reserved" &&
      ["status", "terminalDigest", "actualRunnerMs", "terminalModelJobIds"].some(
        (k) => c.hash(old[k]) !== c.hash(next[k])
      )
    )
      c.fail("Terminal runner measurement is immutable");
    if (
      Object.entries(old.tokenEvents).some(
        ([id, event]) =>
          !Object.hasOwn(next.tokenEvents, id) || c.hash(event) !== c.hash(next.tokenEvents[id])
      )
    )
      c.fail("Token receipt journal is immutable");
  }
  for (const [key, added] of Object.entries(current.grants)) {
    if (!Object.hasOwn(previous.grants, key) && (added.status !== "reserved" || added.run !== null))
      c.fail("New runner grant must be reserved before binding or settlement");
  }
  const addedClaudeGrants = Object.entries(current.grants).filter(([key, grant]) =>
    !Object.hasOwn(previous.grants, key) && grant.claudeUsageMicroUsd !== undefined);
  if (addedClaudeGrants.length > 1 || addedClaudeGrants.some(([, grant]) =>
    grant.claudeUsageMicroUsd !== availableClaudeUsage(previous, grant.phase)))
    c.fail("Claude grant must fit the current run allowance");
}
module.exports = {
  OBSERVATION_TRIAL_SCOPE,
  validateProfile,
  selectProfile,
  initializeRunnerBudget,
  validateBudget,
  assertBudgetTransition,
  available,
  availableClaudeUsage,
  stageRunnerMs,
  reserveStage,
  validUnsentReason,
  withdrawUnsentGrant,
  bindRunnerGrant,
  settleGrant,
  manualPilotCIBounds,
  combinedCIBounds,
  measureTerminalJob,
  assertTokenReceipt,
  recordTokenReceipts,
  hasReportedModelUsage,
};
