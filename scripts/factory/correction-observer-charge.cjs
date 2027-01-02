// Local, stopped maintenance only. A GitHub log may restore the missing debit.
// It cannot authorize a merge, produce a review result or replace a terminal job.
const c = require("./lifecycle-contract.cjs");
const { validateReview } = require("./artifacts.cjs");
const { maxResultBytes, verifyReviewUsage } = require("./dependency-review-evidence.cjs");
const marker = "  FACTORY_PRIOR_NORMAL_REVIEW: ";
const group = "##[group]Run node scripts/factory/stage-child.cjs observe-normal-review";
const hold = "HOLD_STAGE_JOB_PROVENANCE";
const prefix = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z) (.*)$/;

function readCharge({ log, identity, run, start, end, policyDigest, observerStart, observerEnd, packetDigest }) {
  try {
    if (typeof log !== "string" || log.length > 2000000 ||
        !c.stringMatch(c.DIGEST, policyDigest) || !c.stringMatch(c.DIGEST, packetDigest) ||
        !(start <= end && end <= observerStart && observerStart <= observerEnd)) return null;
    const rows = log.split(/\r?\n/).map(line => prefix.exec(line));
    const unique = match => {
      const indexes = rows.flatMap((r, i) => r && match(r[2]) ? [i] : []);
      return indexes.length === 1 ? indexes[0] : -1;
    };
    const first = unique(s => s === group);
    const pos = unique(s => s.startsWith(marker));
    if (first < 0 || pos < first + 2 || pos - first > 64 ||
        rows[pos + 1]?.[2] !== "##[endgroup]" || unique(s => s === hold) !== pos + 2 ||
        rows[pos + 3]?.[2] !== "##[error]Process completed with exit code 1.") return null;
    let previous = observerStart;
    let inEnv = false;
    for (let i = first; i <= pos + 3; i++) {
      const row = rows[i];
      if (!row) return null;
      const at = Date.parse(row[1]);
      if (!(previous <= at && at <= observerEnd)) return null;
      previous = at;
      if (i <= first || i >= pos) continue;
      if (row[2].startsWith("##[") || (inEnv && !/^  [A-Z][A-Z_0-9]*: /.test(row[2]))) return null;
      if (row[2] === "env:") inEnv = true;
    }
    const text = rows[pos][2].slice(marker.length);
    if (!inEnv || Buffer.byteLength(text) > maxResultBytes) return null;
    const packet = JSON.parse(text);
    if (JSON.stringify(packet) !== text || c.hash(packet) !== packetDigest ||
        !c.exact(packet, [...Object.keys(identity), "review", "receipts"]) ||
        Object.keys(identity).some(k => packet[k] !== identity[k]) ||
        validateReview(packet.review, identity.head).verdict !== "pass" ||
        !verifyReviewUsage(packet.receipts, identity, run, start, end, { policyDigest })) return null;
    const final = packet.receipts.at(-1);
    if (!(final.complete || final.reportedComplete) || !Number.isSafeInteger(final.estimatedUsageMicroUsd) ||
        final.estimatedUsageMicroUsd < 1) return null;
    return packet.receipts;
  } catch {
    return null;
  }
}

// Pin the two protected job approvals and the original packet from #479.
// No other observer, log, workflow or run attempt inherits it.
const incident = Object.freeze({
  issue: 476, pr: 479, run: "53256976316", model: "164927014698", observer: "164930510311",
  ci: "53254134365",
  workflow: "492b31fdd7f14732685caf149c18d22ae6b0f88e",
  stageClaim: "b7e249566c16fcbcdf90f5782665f5b561c28bf8a75d0f66d48db3494596a3cf",
  observerClaim: "27d6c37f6ccf2e53286ae9bfdbd41bad0d9263682338efdd250db29eacd962ef",
  packet: "09419f028139297b258e6b4ab7e9b35cd387f5a9d619a3fcd110e99cfacd2869",
});

async function observerDebit({ store, api, before, prior, original, owner, route, stage, observer,
  rawStage, roster }) {
  const { ROOT } = require("./github.cjs");
  const ix = require("./native-ci-index.cjs");
  const { run } = original;
  if (prior.issue !== incident.issue || route.correction?.issue !== incident.issue ||
      route.target.pullRequest !== incident.pr || route.reviewRetry || run.runId !== incident.run ||
      run.runAttempt !== 1 || stage.jobId !== incident.model || observer.jobId !== incident.observer ||
      owner.dispatch.workflowBlob !== incident.workflow || roster.total_count !== 2 ||
      prior.normalReviewGrantId !== run.requestKey ||
      Object.values(prior.runnerBudget.grants).filter(g => g.phase === "review").length !== 1 ||
      !require("./ordinary-recovery.cjs").publicationMatches(prior, route, before.state)) return null;
  const ci = prior.runnerBudget.grants[ix.runnerGrantId(ix.routeKey(route.target), 1)];
  if (ci?.phase !== "ci" || ci.status !== "settled" || ci.run?.head !== prior.head ||
      ci.run.runId !== incident.ci || ci.run.runAttempt !== 1 ||
      route.attempts[1]?.runId !== ci.run.runId || !c.stringMatch(c.DIGEST, ci.terminalDigest)) return null;
  const identity = require("./normal-review-evidence.cjs").normalReviewIdentity({
    lifecycle: prior, grant: original, jobId: stage.jobId, ci: { base: run.workflowSha,
      pullRequest: incident.pr, runId: ci.run.runId, runAttempt: 1, terminalDigest: ci.terminalDigest },
  });
  const claim = role => store.readJson("trial-job-protection/" +
    c.hash([prior.id, owner.grantId, role]) + ".json", before.ref);
  const [producer, checker, rawObserver, log] = await Promise.all([
    claim("trial-stage"), claim("trial-observe"),
    api.request("GET", ROOT + "/actions/jobs/" + observer.jobId), api.readJobLog(observer.jobId),
  ]);
  if (c.hash(producer) !== incident.stageClaim || c.hash(checker) !== incident.observerClaim) return null;
  for (const [approval, job, raw] of [[producer, stage, rawStage], [checker, observer, rawObserver]]) {
    const remote = roster.jobs.find(item => item.name === job.key);
    if (!remote || !ix.positive(remote.runner_id) || raw.runner_id !== remote.runner_id ||
        raw.id !== remote.id || raw.name !== job.key || String(raw.id) !== job.jobId ||
        raw.run_id !== Number(run.runId) || raw.run_attempt !== 1 || raw.head_sha !== run.workflowSha ||
        raw.status !== "completed" || raw.started_at !== job.startedAt || raw.completed_at !== job.completedAt ||
        raw.conclusion !== job.conclusion || approval.jobId !== raw.id || approval.runId !== run.runId ||
        approval.grantId !== owner.grantId || approval.lifecycleId !== prior.id ||
        !(Date.parse(job.startedAt) < approval.approvalDeadlineMs)) return null;
  }
  const stages = rawStage.steps.filter(s => s.name === "Independently review the exact ordinary PR");
  const observers = rawObserver.steps.filter(s => s.conclusion === "failure");
  const [producerStep] = stages, [failed] = observers;
  if (stages.length !== 1 || producerStep.conclusion !== "success" ||
      observers.length !== 1 || failed.status !== "completed" ||
      failed.name !== "Observe the exact ordinary review without model credentials" ||
      rawObserver.steps.some(s => s.name.startsWith("Factory result ") && s.conclusion !== "skipped") ||
      !(Date.parse(stage.startedAt) <= Date.parse(producerStep.started_at) &&
        Date.parse(producerStep.completed_at) <= Date.parse(stage.completedAt) &&
        Date.parse(stage.completedAt) <= Date.parse(observer.startedAt) &&
        Date.parse(observer.startedAt) <= Date.parse(failed.started_at) &&
        Date.parse(failed.completed_at) <= Date.parse(observer.completedAt))) return null;

  // Compare the policy digest in the packet to the current policy. Never retain the job log or the review.
  const policy = await api.request("GET", ROOT + "/actions/variables/FACTORY_SHARED_ZERO_COST_POLICY");
  const service = JSON.parse(policy.value);
  if (policy.name !== "FACTORY_SHARED_ZERO_COST_POLICY" || service.additionalSpendUsd !== 0) return null;
  const policyDigest = require("node:crypto").createHash("sha256").update(c.json(service).trim()).digest("hex");
  return readCharge({ log, identity, run, start: Date.parse(producerStep.started_at),
    end: Date.parse(producerStep.completed_at) + 999, policyDigest,
    observerStart: Date.parse(failed.started_at), observerEnd: Date.parse(failed.completed_at) + 999,
    packetDigest: incident.packet });
}

// The two callers use only private, rechecked proofs. Attach the missing
// receipts and queue a new review in one ledger update, or do neither.
function withCharge(lifecycle, evidence) {
  const { grantId, observerReceipts } = evidence;
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (lifecycle.issue !== incident.issue || evidence.pullRequest !== incident.pr ||
      grant?.run?.runId !== incident.run || lifecycle.normalReviewGrantId !== grantId ||
      grant.phase !== "review" || grant.status !== "settled" || grant.tokenCoverage !== "none" ||
      Object.keys(grant.tokenEvents).length || !Array.isArray(observerReceipts) ||
      c.hash(observerReceipts) !== evidence.failureUsageDigest) return null;
  const resource = require("./resource-policy.cjs");
  const charged = resource.recordTokenReceipts({ lifecycle, grantId, receipts: observerReceipts });
  resource.assertBudgetTransition(lifecycle, charged);
  if (!resource.hasReportedModelUsage(charged.runnerBudget.grants[grantId]) ||
      resource.availableClaudeUsage(charged.runnerBudget, "review") < 1 ||
      resource.available(charged, "review") < resource.stageRunnerMs(charged, "review") +
        resource.stageRunnerMs(charged, "merge") + 2 * resource.stageRunnerMs(charged, "completion"))
    return null;
  return charged;
}

module.exports = { readCharge, observerDebit, withCharge };
