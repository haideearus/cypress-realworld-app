// Recompute every registry append from protected records. The registry holds
// only public measurements and hashes. No log text, model output or keys.
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const profiles = require("./qualification-exercise.cjs");
const authority = require("./runtime-authority.cjs");
const pilot = require("./pilot-runtime-scope.cjs");
const ix = require("./native-ci-index.cjs");
const owner = require("./owner-pr-evidence.cjs");
const probe = require("./manual-v3-pilot-proof.cjs");
const resource = require("./resource-policy.cjs");
const registryPath = "scripts/factory/runtime-capabilities.json";
// Both activation procedures issue the same opaque historical-run binding.
// The older procedure still authenticates #418 and its exact original grants.
const archives = new WeakMap();
function evidenceFor(q, pagination = false, correcting = false, replay) {
const retry = correcting ? require("./bounds-recovery.cjs") : null;
const sourceBlob = q.receiverIdentity ? "c32f6a2ff9b2f3709e4f4bd0c385c28590500176" :
  q.displayName ? "644c1e94c8eef012db88b3e51d9183b448b74912" :
  q.amountBounds ? "8c1122537b9815b163c4dd6ecf32810978e1c2e2" :
  q.exactFunds || q.calendarDate ? "4388118cfffc8c330f7a6b45915714fb6c979844" :
  q.label ? "d1869c80bee743ea7175f4ecf5c08712e86d2871" : "3a4e727376db25a94cfedf2a303b8491bfcc4d72";
const same = (left, right) => c.json(left) === c.json(right);
const get = (api, path) => api.request("GET", ROOT + path);
const seal = proof => ({ proof, digest: c.hash(proof) });
const idle = snapshot => !snapshot.legacy && snapshot.state.stopped === false &&
  !snapshot.state.stageIntent && !snapshot.state.meteredCompletion &&
  !Object.keys(snapshot.state.activeTickets).length;

// A later exercise never widens the profile or changes an earlier grant.
// Each path requires its own setup, policy-bound check pair and consecutive history.
function profile(recovery, submission, formatted) {
  if (correcting) return {
    exercise: q.correction, base: owner.BOUNDS_BASE, after: q.issue, pull: owner.BOUNDS_PULL, workflow: ix.BOUNDS_CI_BLOB,
    setup: owner.BOUNDS_LANE, permit: owner.BOUNDS_PERMIT_LANE, history: [retry.priorPermit],
  };
  if (q.receiverIdentity) return {
    exercise: q.exercise, base: owner.CORRECTION_BASE, after: 510, pull: owner.CORRECTION_PULL,
    workflow: ix.CORRECTION_CI_BLOB, setup: owner.CORRECTION_LANE, permit: owner.CORRECTION_PERMIT_LANE, history: [],
  };
  if (q.displayName) return {
    exercise: q.exercise, base: owner.RECEIPT_BASE, after: 500, pull: owner.RECEIPT_PULL,
    workflow: ix.RECEIPT_CI_BLOB, setup: owner.RECEIPT_LANE, permit: owner.RECEIPT_PERMIT_LANE, history: [],
  };
  if (q.amountBounds) return {
    exercise: q.exercise, base: owner.WEEKLY_BASE, after: q.issue, pull: owner.WEEKLY_PULL, workflow: ix.WEEKLY_CI_BLOB,
    setup: owner.WEEKLY_LANE, permit: owner.WEEKLY_PERMIT_LANE, history: [],
  };
  if (q.calendarDate) return {
    exercise: q.exercise, base: owner.MEASUREMENT_BASE, after: q.issue, pull: owner.MEASUREMENT_PULL, workflow: ix.MEASURED_CI_BLOB,
    setup: owner.MEASUREMENT_LANE, permit: owner.TERMINAL_PERMIT_LANE, history: [],
  };
  if (pagination) return {
    exercise: q.exercise, base: owner.PAGINATION_BASE, after: 459, workflow: ix.PAGINATION_CI_BLOB,
    setup: owner.PAGINATION_LANE, permit: owner.PAGINATION_PERMIT_LANE,
    history: ["dcbdf9f19ff2cf9fafc780ebeefe8f9a075b564a4389eded5fb4fded97423024"],
  };
  if (q.exactFunds) return {
    exercise: q.exercise, base: owner.CONTINUOUS_BASE, after: 455, workflow: ix.HANDOFF_CI_455_BLOB,
    setup: owner.CONTINUOUS_LANE, permit: owner.BALANCE_PERMIT_LANE, history: [],
  };
  if (q.label) return {
    exercise: q.exercise, base: owner.RENEW_BASE, after: q.issue, workflow: ix.RENEW_CI_WORKFLOW_BLOB,
    setup: owner.RENEW_LANE, permit: owner.RENEW_PERMIT_LANE, history: [],
  };
  if (formatted) return {
    exercise: q.formatted, base: owner.ORDER_START, after: 427, workflow: ix.PUBLICATION_CI_WORKFLOW_BLOB,
    setup: owner.ORDER_LANE, permit: owner.PUBLICATION_PERMIT_LANE,
    history: [q.previousPermit, q.secondPermit, q.thirdPermit],
  };
  if (submission) return {
    exercise: q.submission, base: owner.DURABLE_SETUP_BASE, after: 422, workflow: ix.DURABLE_CI_WORKFLOW_BLOB,
    setup: owner.DURABLE_SETUP_LANE, permit: owner.DURABLE_PERMIT_LANE, history: [q.previousPermit, q.secondPermit],
  };
  if (recovery) return {
    exercise: q.recovery, base: owner.RECOVERY_SETUP_BASE, after: 420, workflow: ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB,
    setup: owner.RECOVERY_SETUP_LANE, permit: owner.RECOVERY_PERMIT_LANE, history: [q.previousPermit],
  };
  return {
    exercise: q.exercise, base: owner.QUALIFICATION_BASE, after: q.issue, workflow: ix.QUALIFICATION_CI_WORKFLOW_BLOB,
    setup: owner.QUALIFICATION_LANE, permit: owner.EXERCISE_PERMIT_LANE, history: [],
  };
}

function permitRecord({ receipt, report, cost, verifiedAt, now, recovery = false, submission = false, formatted = false }) {
  if ((q.singleCheckpoint && recovery) || (formatted && !submission) || (submission && !recovery)) return null;
  const { base, workflow, after, exercise, pull } = profile(recovery, submission, formatted);
  const cleanupReserveMs = probe.manualPilotCleanupReserve(q.policyId);
  if (!cleanupReserveMs || !receipt?.qualification || receipt.base !== base ||
      !ix.positive(receipt.pull) || receipt.pull <= after || (pull !== undefined && receipt.pull !== pull) ||
      (q.exactFunds && receipt.pull !== (pagination ? 460 : 456)) || receipt.runAttempt !== 1 ||
      receipt.workflowBlob !== workflow ||
      receipt.environmentId !== owner.specs.verify.id || receipt.protectionRuleId !== owner.specs.verify.ruleId ||
      !report || report.modelCalls !== 0 || report.run?.id !== receipt.runId || report.run.attempt !== 1 ||
      report.source?.commit !== receipt.head || report.source.controllerDigest !== authority.controllerVersion() ||
      report.source.sdkLockDigest !== authority.sdkLockDigest() || !cost ||
      Date.parse(receipt.completedAt) > Date.parse(receipt.costPolicyExpiresAt)) return null;
  const renewed = cost.costPolicyDigest !== receipt.costPolicyDigest;
  if (!renewed && receipt.costPolicyExpiresAt !== cost.costPolicyExpiresAt) return null;
  const scope = {
    issue: q.issue, criteriaHash: q.criteriaHash, policyId: q.policyId, exercise,
    ...(q.needsMeasurement ? { measurementHead: receipt.head } : {}),
    expiresAt: cost.costPolicyExpiresAt,
    ...(renewed ? { renewal: { verifiedAt, priorExpiresAt: receipt.costPolicyExpiresAt,
      costPolicyDigest: cost.costPolicyDigest } } : {}),
  };
  const proof = {
    version: 3, kind: pilot.kind, runtime: pilot.runtime, verified: true, helperCoverage: "unknown",
    cleanupReserveMs, controllerVersion: report.source.controllerDigest, sdkLockDigest: report.source.sdkLockDigest,
    roles: ["code", "review"], scope, hostedEvidence: probe.manualHostedEvidence(receipt, report),
  };
  return pilot.exactPilot(proof, "code", { ...scope, now }) ? seal(proof) : null;
}

async function setupFor(store, snapshot, key) {
  const { plan, receipt } = await require("./owner-pr-bootstrap-state.cjs").readBootstrap(store, snapshot, key);
  if (!plan?.target || receipt?.overrun !== false || receipt.checks?.verify?.conclusion !== "success" ||
      receipt.checks?.review?.conclusion !== "success") return null;
  return { target: plan.target, receipt };
}

async function measuredPermit({ api, store, snapshot, head, runId, cost, verifiedAt, restrictedVerify = false,
  recovery = false, submission = false, formatted = false }) {
  if ((q.singleCheckpoint && recovery) || (formatted && !submission) || (submission && !recovery) || !idle(snapshot) || !ix.numericId(runId) || !c.stringMatch(c.SHA, head)) return null;
  const target = profile(recovery, submission, formatted);
  if (correcting) {
    if (!await retry.readHold(store, snapshot)) return null;
  } else if (recovery) {
    if (!await require("./qualification-recovery.cjs").readHold(store, snapshot, submission, formatted)) return null;
  } else if (snapshot.state.sources["issue:" + q.issue] ||
      snapshot.state.mutations["ordinary-admit:" + c.hash("issue:" + q.issue)]) return null;
  const setup = await setupFor(store, snapshot, target.setup);
  if (!setup || setup.target.base !== target.base ||
      (q.singleCheckpoint && setup.target.branch !== (q.receiverIdentity ? owner.CORRECTION_BRANCH :
        q.displayName ? owner.RECEIPT_BRANCH :
        correcting ? owner.BOUNDS_BRANCH : q.amountBounds ? owner.WEEKLY_BRANCH :
        q.calendarDate ? owner.MEASUREMENT_BRANCH :
        pagination ? "codex/459-synchronize-feed-pagination" :
        q.exactFunds ? "codex/455-verify-run-deployments" : "codex/442-restore-regular-pickup")))
    return null;
  // Only the in-run verify token lacks issues:read. Reservation, both
  // approvals, hosted review and final merge must all recheck the issue.
  const [issue, tested] = await Promise.all([
    restrictedVerify ? null : get(api, "/issues/" + q.issue),
    require("./feature-run.cjs").verifyWeeklyTestedMain(api, head),
  ]);
  if (!tested.ok || String(tested.ciRunId) !== runId) return null;
  if (!restrictedVerify && (issue?.number !== q.issue || issue.state !== "open" || issue.pull_request ||
      issue.user?.id !== 101267861 || issue.user.login !== "haideearus" || issue.user.type !== "User" ||
      !Array.isArray(issue.labels) || ((correcting || recovery) ? issue.labels.length !== 1 || issue.labels[0]?.name !== "factory-ready"
        : issue.labels.length !== 0) ||
      require("./controller.cjs").criteriaHash(issue) !== q.criteriaHash)) return null;
  const [receipt, file] = await Promise.all([
    require("./owner-main-ci.cjs").readOwnerMainCIReceipt({ api, store, snapshot, head, runId }),
    get(api, "/contents/" + q.sourceFile + "?ref=" + head),
  ]);
  if (receipt?.head !== head || receipt.runId !== runId || receipt.pull !== setup.target.pull ||
      receipt.planDigest !== setup.receipt.planDigest || file?.type !== "file" ||
      file.path !== q.sourceFile || file.sha !== sourceBlob) return null;
  const report = probe.verifyManualPilotReport(await probe.readManualPilotJobLog(api, receipt.jobId), {
    commit: head, runId, controllerDigest: authority.controllerVersion(), sdkLockDigest: authority.sdkLockDigest(),
  });
  return permitRecord({ receipt, report, cost, verifiedAt, recovery, submission, formatted, now: store.now() });
}

async function preparePermit({ api, store, head, runId, env, recovery = false, submission = false, formatted = false }) {
  const snapshot = await store.read();
  const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(env, store.now());
  if (!cost || !idle(snapshot) || store.now() + owner.specs.verify.runnerMs + owner.specs.review.runnerMs >=
      Date.parse(cost.costPolicyExpiresAt)) return null;
  const record = await measuredPermit({ api, store, snapshot, head, runId, cost, recovery, submission, formatted,
    verifiedAt: JSON.parse(env.FACTORY_ZERO_COST_POLICY).verifiedAt });
  return (await store.read()).ref === snapshot.ref ? record : null;
}

async function registryAt(api, ref) {
  const row = await get(api, "/contents/" + registryPath + "?ref=" + ref);
  if (row?.type !== "file" || row.path !== registryPath || row.encoding !== "base64" ||
      typeof row.content !== "string" || row.content.length > 1360000 || !c.stringMatch(c.SHA, row.sha)) return null;
  const bytes = Buffer.from(row.content, "base64");
  if (bytes.length > 1000000) return null;
  const registry = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!c.exact(registry, ["version", "records"]) || registry.version !== 1 || !Array.isArray(registry.records)) return null;
  return { sha: row.sha, records: registry.records };
}

async function verifyCandidate({ api, subject, files, context, activation, recovery = false, submission = false, formatted = false }) {
  try {
    if ((q.singleCheckpoint && (recovery || submission || formatted)) || !context?.store || !context.snapshot || !idle(context.snapshot) ||
        files.length !== 1 || files[0].filename !== registryPath || files[0].status !== "modified") return false;
    const { store, snapshot, registryCost } = context;
    const [base, candidate] = await Promise.all([registryAt(api, subject.base), registryAt(api, subject.head)]);
    if (!base || !candidate || candidate.sha !== files[0].sha || base.sha === candidate.sha ||
        candidate.records.length !== base.records.length + 1 ||
        !same(candidate.records.slice(0, -1), base.records)) return false;
    // #458 was never exercised. Preserve its permit and all earlier records byte for byte
    // under the canonical ledger encoding, then append only this controller's new evidence.
    if (q.receiverIdentity && (base.records.length !== (activation ? 31 : 30) ||
        profiles.receiverFrom(candidate.records)?.issue !== q.issue || !ix.positive(subject.pull) ||
        subject.pull <= q.issue)) return false;
    if (q.displayName && (base.records.length !== (activation ? 29 : 28) ||
        c.hash(base.records.slice(0, 28)) !== "fbd37845737d0f68485eae6872b4766b84f22220eaacddde53bd9e55569b0971")) return false;
    if (correcting && (base.records.length !== (activation ? 27 : 26) ||
        c.hash(base.records.slice(0, 26)) !== "62311db2f1acefd12b15e4d9db3548d53c4fbc10bf68f1a78fa371e9b0ee72ba")) return false;
    if (!correcting && q.amountBounds && (base.records.length !== (activation ? 26 : 25) ||
        c.hash(base.records.slice(0, 25)) !== "255a6dbe3b9348572b0f357005bdd48a095493f0c0d3cd104854ec5f92636894")) return false;
    if (q.calendarDate && (base.records.length !== (activation ? 24 : 23) ||
        c.hash(base.records.slice(0, 23)) !== "f7350fa6748479f0809e52a65f182a4cb8bf66e367f72dfee3ab5ca8594e2571")) return false;
    if (pagination && (base.records.length !== (activation ? 23 : 22) ||
        c.hash(base.records.slice(0, 22)) !== "3b54dc537128dd107c8f4501f44ac08304a735d2a8821169ec37d1baa99e968f")) return false;
    const record = candidate.records.at(-1), proof = record?.proof;
    if (!c.exact(record, ["digest", "proof"]) || record.digest !== c.hash(proof) ||
        base.records.some(row => row?.digest === record.digest || (row?.proof?.version === 2 &&
          row.proof.controllerVersion === proof.controllerVersion && row.proof.roles?.some(role =>
            ["code", "review"].includes(role))))) return false;
    let expected;
    if (activation) {
      if (proof.version !== 2 || (q.singleCheckpoint && (
          base.records.filter(row => row?.proof?.scope?.issue === q.issue).length !== (pagination || correcting ? 2 : 1) ||
          !q.selected(base.records.at(-1)?.proof?.scope)))) return false;
      expected = await activationRecord({ api, store, snapshot, head: subject.base, permit: base.records.at(-1) });
    } else {
      const prior = base.records.filter(row => row?.proof?.scope?.issue === q.issue);
      const target = profile(recovery, submission, formatted);
      if ((formatted && !submission) || (submission && !recovery) || proof.version !== 3 || !q.selected(proof.scope) ||
          proof.scope.exercise !== target.exercise || prior.length !== target.history.length ||
          target.history.some((digest, i) => prior[i].digest !== digest || c.hash(prior[i].proof) !== digest) ||
          ((recovery || correcting) && base.records.at(-1) !== prior.at(-1))) return false;
      const cost = { costPolicyDigest: pilot.pilotCostDigest(proof), costPolicyExpiresAt: proof.scope.expiresAt };
      if (registryCost !== undefined && !same(cost, registryCost)) return false;
      expected = await measuredPermit({ api, store, snapshot, head: subject.base, runId: proof.hostedEvidence.runId,
        cost, verifiedAt: proof.scope.renewal?.verifiedAt, recovery, submission, formatted,
        restrictedVerify: registryCost === undefined && context.hostedCheck === "verify" });
    }
    return Boolean(expected && same(record, expected) && (await store.read()).ref === snapshot.ref);
  } catch {
    return false;
  }
}

// Receipts are independently authenticated by their two credential-free
// observers below before this cross-stage accounting comparison.
function exerciseUsage({ code, review, lifecycle, permit }) {
  const roles = q.settledRoles(lifecycle);
  if (!roles || !q.selected(permit?.proof?.scope) || code?.exercise?.interruption !== q.interruption ||
      code.progress?.firstLimitMicroUsd !== q.firstAllocation(permit.proof.scope) || !code.includedWindow ||
      review?.outcome !== "passed" || !Array.isArray(code.receipts) || !Array.isArray(review.receipts))
    return null;
  const finals = list => list.filter(row => row?.kind === "final");
  const coding = finals(code.receipts), checking = finals(review.receipts);
  if (coding.length !== 2 || checking.length !== 1 ||
      !coding.some(row => row.sessionId === code.includedWindow.sessionId)) return null;
  const sessions = new Set([...coding, ...checking].map(row => row.sessionId));
  const digest = pilot.pilotCostDigest(permit.proof);
  const scope = permit.proof.scope;
  const all = [...code.receipts, ...review.receipts];
  if (sessions.size !== 3 || !all.every(row => c.stringMatch(c.DIGEST, row.sessionId) &&
        sessions.has(row.sessionId) && row.policyDigest === digest &&
        pilot.exactPilot(permit.proof, "code", { ...scope, now: Date.parse(row.observedAt) })) ||
      ![...coding, ...checking].every(row => row.reportedComplete === true &&
        ix.positive(row.estimatedUsageMicroUsd)) ||
      Date.parse(coding[1].observedAt) > Date.parse(checking[0].observedAt)) return null;
  const first = coding[0].estimatedUsageMicroUsd;
  const spent = first + coding[1].estimatedUsageMicroUsd;
  const reviewed = checking[0].estimatedUsageMicroUsd;
  const consumed = q.debit(lifecycle);
  if (consumed !== q.codingLimit - q.allowance(scope) ||
      first > q.firstAllocation(scope) || code.progress.remainingMicroUsd !== q.allowance(scope) - first ||
      spent > q.allowance(scope) || roles.review.claudeUsageMicroUsd !==
        lifecycle.runnerBudget.claudeUsageCapMicroUsd - consumed - spent ||
      reviewed > roles.review.claudeUsageMicroUsd) return null;
  return consumed + spent + reviewed;
}

async function mutation(store, snapshot, id) {
  const link = snapshot.state.mutations[id];
  if (link?.operation !== "update" || link.lifecycleId !== q.lifecycleId ||
      link.path !== "mutations/" + c.hash(id) + ".json" || !c.stringMatch(c.DIGEST, link.digest)) return null;
  const receipt = await store.readJson(link.path, snapshot.ref, link.digest);
  return receipt?.mutationId === id && receipt.operation === "update" &&
    receipt.lifecycle?.id === q.lifecycleId && receipt.lifecycle.criteriaHash === q.criteriaHash &&
    receipt.lifecycle.policyId === q.policyId && c.hash(receipt) === link.digest ? receipt : null;
}

async function readRole({ store, snapshot, api, lifecycle }, grant) {
  const { phase, run } = grant;
  const grantId = run.requestKey;
  if (run.runAttempt !== 1 || lifecycle.runnerBudget.grants[grantId] !== grant) return null;
  const receipt = await mutation(store, snapshot, "stage-dispatch:" + c.hash(grantId));
  const dispatch = receipt?.exerciseDispatch;
  if (!require("./stage-dispatch-contract.cjs").validDispatch(dispatch) ||
      receipt.lifecycle.phase !== phase || receipt.lifecycle.head !== run.head ||
      !same(receipt.lifecycle.runnerBudget.grants[grantId].identity, grant.identity)) return null;
  const stages = require("./stage-transport.cjs");
  const worker = stages.installedWorker({ lifecycle: receipt.lifecycle, grant, dispatch });
  if (worker?.outcomeJob !== "observe" || !(await stages.readWorkerBlob(api, run, dispatch))) return null;
  const observed = await stages.readTerminalAttempt({ api, lifecycle, grant, run, dispatch });
  if (!observed.ok || observed.raw.conclusion !== "success") return null;
  const { evidence, roster } = observed;
  const replay = resource.settleGrant({ lifecycle, grantId, terminalEvidence: evidence });
  if (!replay.settled || !replay.replayed) return null;
  const witness = require("./stage-outcome-evidence.cjs").readOutcomeWitness({
    rawJob: roster.jobs.find(row => row.name === worker.outcomeJob),
    jobs: evidence.jobs, phase, runConclusion: observed.raw.conclusion,
  });
  const observer = evidence.jobs.find(job => job.key === worker.outcomeJob);
  if (witness?.outcome !== "passed" || !ix.numericId(observer?.jobId)) return null;
  const log = await probe.readManualPilotJobLog(api, Number(observer.jobId));
  const args = { log, lifecycle, grant, evidence, witness, worker };
  const result = phase === "code"
    ? require("./stage-ticket-code.cjs").readCodeReceipt({ ...args, dispatchNonce: dispatch.nonce })
    : require("./normal-review-evidence.cjs").readNormalReview(args);
  if (!result || !result.receipts?.length ||
      result.receipts.length !== Object.keys(grant.tokenEvents).length ||
      !same(resource.recordTokenReceipts({ lifecycle, grantId, receipts: result.receipts }), lifecycle)) return null;
  return result;
}

async function publishedFiles(api, files, head, merged) {
  if (!Array.isArray(files) || files.length !== 2) return false;
  const { createHash } = require("node:crypto");
  for (const file of files) {
    if (![q.sourceFile, q.testFile].includes(file.path) || file.mode !== "100644") return false;
    const bytes = Buffer.from(file.content, "utf8");
    const id = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    for (const ref of [head, merged]) {
      const row = await get(api, "/contents/" + file.path + "?ref=" + ref);
      if (row?.type !== "file" || row.path !== file.path || row.sha !== id) return false;
    }
  }
  return true;
}

async function permitLanded(api, target, base, permit) {
  if (target.base !== permit.proof.hostedEvidence.checkout || !ix.positive(target.pull)) return false;
  const [pr, commit] = await Promise.all([get(api, "/pulls/" + target.pull), get(api, "/git/commits/" + base)]);
  return pr?.number === target.pull && pr.state === "closed" && pr.merged === true && !pr.draft &&
    pr.merge_commit_sha === base && pr.user?.id === 101267861 && pr.merged_by?.id === pr.user.id &&
    pr.head?.ref === target.branch && pr.head.sha === target.head && pr.base?.ref === "main" &&
    pr.base.sha === target.base && pr.base.repo?.id === 1453935262 && pr.head.repo?.id === pr.base.repo.id &&
    commit?.sha === base && commit.parents?.length === 1 && commit.parents[0].sha === target.base &&
    commit.tree?.sha === target.tree;
}

async function completedMerge(store, snapshot, ticket, release, item, number) {
  const grantId = item.mergeGrantId;
  const pairId = require("./metered-completion-contract.cjs").companionId(grantId);
  const grant = ticket.runnerBudget.grants[grantId], pair = ticket.runnerBudget.grants[pairId];
  if (grant?.run?.runAttempt !== 1 || grant.status !== "settled" ||
      pair?.phase !== "completion" || pair.status !== "settled" ||
      ticket.reserved.runnerMs !== 0 || release.reserved.runnerMs !== 0 ||
      !Number.isSafeInteger(ticket.approved.runnerMs) || !Number.isSafeInteger(release.consumed.runnerMs) ||
      !Number.isSafeInteger(ticket.consumed.runnerMs) || release.consumed.runnerMs > item.runnerMs ||
      release.consumed.runnerMs + ticket.consumed.runnerMs > ticket.approved.runnerMs) return false;
  const [released, accounted] = await Promise.all([
    mutation(store, snapshot, "stage-release:" + c.hash(grantId)),
    mutation(store, snapshot, "completion-settle:" + c.hash(pairId)),
  ]);
  if (!released || !accounted || !same(released.lifecycle.runnerBudget.grants[grantId], grant) ||
      !same(accounted.lifecycle.runnerBudget.grants[pairId], pair) ||
      !require("./stage-outcome-evidence.cjs").validCompletion(released.completion, {
        grantId, runId: grant.run.runId, runAttempt: 1,
      })) return false;
  const { disposition, outcome, effectDigest, releaseSha, pullRequest } = released.completion;
  const recovered = disposition === "merge-recovered" && releaseSha === item.releaseSha && pullRequest === number;
  return (recovered || outcome === "passed") && effectDigest === c.hash({
    kind: recovered ? "merge-recovered" : "merged", pullRequest: number, head: item.head, release: item.releaseSha,
  });
}

// The PR list on a completed GitHub run or check can become empty after
// merge. Only the activation replay owns this proof. Never reinterpret a
// conflicting association, a live PR, a rerun or a check from another run.
function mergedAssociation(raw, proof, kind) {
  const subject = archives.get(proof);
  if (!subject || !Array.isArray(raw?.pull_requests) || raw.pull_requests.length !== 0 ||
      raw.status !== "completed" || raw.conclusion !== "success") return null;
  const { pull, ciRun, gateRun } = subject;
  if (raw.head_sha !== pull.head.sha) return null;
  if (kind === "check") {
    return raw.name === "Factory review gate" && raw.app?.id === 15368 && ix.positive(raw.id) &&
      raw.details_url === "https://github.com/" + pull.head.repo.full_name + "/actions/runs/" +
        gateRun + "/job/" + raw.id ? pull : null;
  }
  const verify = kind === "ci";
  const title = verify ? "Factory CI / " + pull.number :
    "Factory review PR #" + pull.number + " " + pull.head.sha + " " + subject.action;
  if ((!verify && kind !== "gate") || raw.display_title !== title ||
      raw.path !== ".github/workflows/" + (verify ? "factory-ci.yml" : "factory-review-status.yml") ||
      raw.id !== Number(verify ? ciRun : gateRun) || raw.run_attempt !== 1 || raw.event !== "pull_request" ||
      raw.head_branch !== pull.head.ref || raw.actor?.id !== subject.actorId || raw.triggering_actor?.id !== subject.actorId ||
      ![raw.repository, raw.head_repository].every(repo => repo?.id === pull.head.repo.id &&
        repo.full_name === pull.head.repo.full_name && repo.private === false)) return null;
  return pull;
}

function archivedPull(pull, item, number, roles, route) {
  // Retain the action admitted before publication. An empty post-merge
  // association must not let a run choose its own trigger during replay.
  const action = route.target.pullRequest === null ? "opened" : "synchronize";
  const repo = "haideearus/cypress-realworld-app";
  if (pull?.number !== number || pull.state !== "closed" || pull.merged !== true || pull.draft !== false ||
      pull.merge_commit_sha !== item.releaseSha || pull.user?.id !== Number(item.actorId) ||
      pull.merged_by?.id !== pull.user.id || pull.head?.sha !== item.head || pull.base?.sha !== item.base ||
      pull.head.ref !== "agent/factory-" + q.issue || pull.base.ref !== "main" ||
      ![pull.head.repo, pull.base.repo].every(row => row?.id === 1453935262 &&
        row.full_name === repo && row.private === false) ||
      ![roles.ci, roles.gate].every(grant => grant.run?.runAttempt === 1 &&
        grant.run.head === item.head && grant.run.workflowSha === item.base &&
        ix.numericId(grant.run.runId))) return null;
  const proof = Object.freeze({});
  // For closure only, an owner-synchronized PR still belongs to the factory.
  // The trusted route records which actor ran these checks before the merge.
  const actorId = replay ? Number(route.target.actorId) : pull.user.id;
  archives.set(proof, { action, actorId, pull: structuredClone(pull), ciRun: roles.ci.run.runId, gateRun: roles.gate.run.runId });
  return proof;
}

// The only regular grant is derived from the exact supervised PR, credential-free
// observer records and the protected CI for its squash. Never extend the permit.
async function activationRecord({ api, store, snapshot, head, permit }) {
  try {
    const { state } = snapshot;
    if (!idle(snapshot) || !c.stringMatch(c.SHA, head) ||
        state.sources["issue:" + q.issue] !== q.lifecycleId ||
        !c.exact(permit, ["proof", "digest"]) || permit.digest !== c.hash(permit.proof) ||
        !q.selected(permit.proof.scope) || permit.proof.controllerVersion !== authority.controllerVersion() ||
        permit.proof.sdkLockDigest !== authority.sdkLockDigest() ||
        permit.proof.cleanupReserveMs !== probe.manualPilotCleanupReserve(q.policyId)) return null;
    const { lifecycle } = await store.load(q.lifecycleId, snapshot);
    if (q.amountBounds && correcting !== (permit.proof.scope.exercise === q.correction)) return null;
    const formatted = permit.proof.scope.exercise === q.formatted;
    const submission = formatted || permit.proof.scope.exercise === q.submission;
    const recovery = submission || permit.proof.scope.exercise === q.recovery;
    const target = profile(recovery, submission, formatted);
    if (((pagination || q.needsMeasurement) && permit.proof.hostedEvidence?.workflowBlob !== target.workflow) ||
        !q.recoveryMatches(state, lifecycle, permit.proof.scope)) return null;
    const roles = q.settledRoles(lifecycle);
    if (!roles || lifecycle.phase !== "deployment" || lifecycle.status !== "awaiting-production-approval")
      return null;
    const key = ix.routeKey({ event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + q.issue });
    const route = state.nativeCI[key];
    const number = route?.attempts?.[1]?.pullRequest;
    const item = state.nativeMerges?.[number];
    if (!ix.positive(number) || ((correcting || formatted) && number !== q.failedPull) ||
        route.target.pullRequest !== (correcting || formatted ? number : null) ||
        item?.releaseSha !== head || item.resolution !== null ||
        route.target.workflowBlob !== target.workflow ||
        !require("./factory-pr-identity.cjs").normalReviewPublicationMatches(lifecycle, route, state) ||
        route.publication.grantId !== roles.code.run.requestKey || route.publication.base !== item.base ||
        item.actorId !== route.target.actorId || item.repositoryId !== route.target.repositoryId ||
        roles.review.run.workflowSha !== item.base || roles.review.run.head !== item.head ||
        roles.review.run.requestKey !== lifecycle.normalReviewGrantId ||
        !ix.protectedMergeOrigin(lifecycle, item) || !ix.protectedFirstMainReserve(lifecycle, item) ||
        lifecycle.runnerBudget.grants[item.mergeGrantId]?.status !== "settled") return null;
    const setup = await setupFor(store, snapshot, target.permit);
    if (correcting) {
      const queued = await mutation(store, snapshot, q.publicationRebaseId);
      if (!queued || !await retry.validResumption({ store, snapshot, head: item.base, permit, queued })) return null;
    } else if (recovery) {
      const queued = await mutation(store, snapshot, formatted ? q.publicationRebaseId : submission ? q.submissionRebaseId : q.rebaseId);
      if (!queued || !await require("./qualification-recovery.cjs").validResumption(
        { store, snapshot, head: item.base, permit, queued })) return null;
    }
    if (!setup || (q.singleCheckpoint && setup.target.branch !== (q.receiverIdentity ? owner.CORRECTION_PERMIT_BRANCH :
        q.displayName ? owner.RECEIPT_PERMIT_BRANCH :
        correcting ? owner.BOUNDS_PERMIT_BRANCH : q.amountBounds ? owner.WEEKLY_PERMIT_BRANCH :
        q.calendarDate ? "codex/463-bind-calendar-measurement" :
        pagination ? "codex/459-bind-balance-measurement" :
        q.exactFunds ? "codex/455-bind-balance-exercise" : "codex/442-bind-label-exercise")) ||
        !await permitLanded(api, setup.target, item.base, permit) ||
        !await require("./native-ci-effects.cjs").verifiedSquash({
          api, ticket: lifecycle, pullRequest: number, item, head, workflowBlob: route.target.workflowBlob,
        })) return null;
    const releaseId = state.sources["release:" + head];
    const releaseKey = ix.routeKey({ event: "push", head, headBranch: "main" });
    const main = state.nativeCI[releaseKey];
    if (!releaseId || main?.lifecycleId !== releaseId || main.target.workflowSha !== head ||
        main.target.actorId !== item.actorId || main.target.workflowBlob !== route.target.workflowBlob) return null;
    const { lifecycle: release } = await store.load(releaseId, snapshot);
    if (release.kind !== "release" || release.head !== head || release.policyId !== item.profileId ||
        release.runnerBudget.grants[ix.runnerGrantId(releaseKey, 1)]?.runnerMs !== item.runnerMs ||
        !await completedMerge(store, snapshot, lifecycle, release, item, number)) return null;
    const mergedProof = archivedPull(await get(api, "/pulls/" + number), item, number, roles, route);
    if (!mergedProof) return null;
    const ci = require("./ci-admission.cjs");
    const ctx = { api, store, snapshot, lifecycle };
    const [branch, check, after, gate] = await Promise.all([
      get(api, "/branches/main"),
      ci.readHistoricalSettledCI({ ...ctx, route, key, runId: route.attempts[1].runId, runAttempt: 1, mergedProof }),
      ci.readLatestSettledCI({ api, store, snapshot, lifecycle: release, route: main, key: releaseKey,
        requireSuccess: true }),
      require("./initial-review-check.cjs").readPassedCheck({ ...ctx, key, route, mergedProof }),
    ]);
    if (branch?.protected !== true || branch.commit?.sha !== head ||
        !check?.ok || check.terminalDigest !== roles.ci.terminalDigest || !after?.ok ||
        after.run.runId !== main.attempts[1].runId || after.run.runAttempt !== 1 ||
        !gate || gate.runId !== roles.gate.run.runId) return null;
    const id = "stage-release:" + c.hash(lifecycle.normalReviewGrantId);
    const receipt = await mutation(store, snapshot, id);
    if (!require("./normal-review-gate.cjs").validReviewReceipt(
      receipt, id, lifecycle, { number, base: item.base, head: item.head }, roles.review
    ) || receipt.normalReview.ciRunId !== check.run.runId ||
        receipt.normalReview.ciRunAttempt !== 1 || receipt.normalReview.ciTerminalDigest !== check.terminalDigest)
      return null;
    const [code, review] = await Promise.all([readRole(ctx, roles.code), readRole(ctx, roles.review)]);
    const usage = exerciseUsage({ code, review, permit, lifecycle });
    if (!usage || !same(require("./normal-review-evidence.cjs").normalReviewSummary(review), receipt.normalReview) ||
        !await publishedFiles(api, code.bundle?.files, lifecycle.head, head) ||
        (await store.read()).ref !== snapshot.ref) return null;
    const evidenceDigest = c.hash({
      ...(correcting ? { original: retry.held, priorPermit: retry.priorPermit, priorCharge: retry.charge,
        failedHead: retry.head, publicationRebase: state.mutations[q.publicationRebaseId].digest } : {}),
      ...(recovery ? { priorGrant: q.priorGrant, priorPermit: q.previousPermit, priorCharge: q.priorCharge,
        rebase: state.mutations[q.rebaseId].digest } : {}),
      ...(submission ? { secondGrant: q.secondGrant, secondPermit: q.secondPermit, secondCharge: q.secondCharge,
        submissionRebase: state.mutations[q.submissionRebaseId].digest } : {}),
      ...(formatted ? { thirdGrant: q.thirdGrant, thirdPermit: q.thirdPermit, thirdCharge: q.thirdCharge,
        failedHead: q.failedHead, publicationRebase: state.mutations[q.publicationRebaseId].digest } : {}),
      permit: permit.digest, permitChecks: c.hash(setup.receipt), pull: number, base: item.base,
      head: item.head, merged: head, code: c.hash(code), review: c.hash(review), usage,
      verify: check.terminalDigest, gate: roles.gate.terminalDigest, main: after.terminalDigest,
      coding: roles.code.terminalDigest, reviewing: roles.review.terminalDigest,
    });
    return seal({
      version: 2, runtime: pilot.runtime, verified: true, helperCoverage: "unknown",
      cleanupReserveMs: permit.proof.cleanupReserveMs, interruptionVerified: true,
      checkpointVerified: true, resetSignalVerified: true, evidenceDigest,
      controllerVersion: permit.proof.controllerVersion, sdkLockDigest: permit.proof.sdkLockDigest,
      roles: ["code", "review"],
    });
  } catch {
    return null;
  }
}

async function prepareActivation({ api, store, head }) {
  if (!c.stringMatch(c.SHA, head)) return null;
  const snapshot = await store.read();
  const base = await registryAt(api, head);
  return activationRecord({ api, store, snapshot, head, permit: base?.records.at(-1) });
}

// A post-release replay may read the original proofs. Never export its
// archive handle or permit operations for an issue selected from the queue.
if (replay) return require("./released-application.cjs").evidence(replay, {
  mutation, completedMerge, archivedPull,
});

// Derive the trigger from the same immutable identities as permitRecord.
const setupMeasurement = q.needsMeasurement ? (() => {
  const { base, workflow: workflowBlob, pull } = profile();
  return Object.freeze({ base, pull, workflowBlob });
})() : undefined;
return { setupMeasurement, registryAt, setupFor, permitLanded, mutation, mergedAssociation, permitRecord, preparePermit, verifyCandidate, exerciseUsage, activationRecord, prepareActivation };
}

module.exports = {
  ...evidenceFor(profiles),
  async readReleasedApplication(input) {
    const { issue, snapshot, store } = input;
    const entry = require("./released-application.cjs").candidate(snapshot, issue);
    if (!entry) return null;
    const { lifecycle: t } = await store.load(entry.id, snapshot);
    return evidenceFor({ lifecycleId: t.id, issue: t.issue, criteriaHash: t.criteriaHash,
      policyId: t.policyId }, false, false, input);
  },
  renewal: evidenceFor(profiles.renewal),
  balance: evidenceFor(profiles.balance),
  pagination: evidenceFor(profiles.balance, true),
  terminal: evidenceFor(profiles.calendar),
  weekly: evidenceFor(profiles.bounds),
  corrective: evidenceFor(profiles.bounds, false, true),
  display: evidenceFor(profiles.display),
  correction: Object.freeze({
    setupMeasurement: Object.freeze({
      base: owner.CORRECTION_BASE, pull: owner.CORRECTION_PULL, workflowBlob: ix.CORRECTION_CI_BLOB,
    }),
    forIssue(issue) {
      const q = profiles.receiverFor(issue);
      return q ? evidenceFor(q) : null;
    },
    // The operator proposes just the future issue number. Rebuild the permit
    // for the fixed criteria, measurement and setup before accepting the append.
    async verifyCandidate(input) {
      try {
        if (!c.stringMatch(c.SHA, input.subject.head) || typeof input.activation !== "boolean") return false;
        const proposed = await module.exports.registryAt(input.api, input.subject.head);
        const q = profiles.receiverFrom(proposed?.records);
        return Boolean(q && await evidenceFor(q).verifyCandidate(input));
      } catch {
        return false;
      }
    },
  }),
};
