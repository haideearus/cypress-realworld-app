// A protected CI observation is durable. Permission to spend the included
// allowance is short-lived, checked separately, and never enables pickup.
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { checkPausedControls, optional } = require("./owner-pr-maintenance.cjs");
const { PILOT_RENEWAL_BASE, specs } = require("./owner-pr-evidence.cjs");
const { PILOT_RENEWAL_CI_WORKFLOW_BLOB } = require("./native-ci-index.cjs");
const { controllerVersion, sdkLockDigest } = require("./runtime-authority.cjs");
const { exactPilot, pilotCostDigest } = require("./pilot-runtime-scope.cjs");
const { qualificationReport, ownerMainWorkflowRef } = require("./v3-runtime-qualification-report.cjs");
const { stageRunnerMs, reserveStage } = require("./resource-policy.cjs");
const { MANUAL_PILOT_ISSUE: issue, REBASE_ID, manualPilotLifecycle, manualPilotPhaseAvailable,
  manualPilotRebased, rebaseAvailable, readManualPilotMode } = require("./manual-v3-pilot.cjs");
const { manualPilotCleanupReserve, manualHostedEvidence, buildManualPilotRecord, verifyManualPilotReport,
  readManualPilotJobLog } = require("./manual-v3-pilot-proof.cjs");
const { isAdmitted, ownerIssue } = require("./ordinary-admission.cjs");

const anchorDigest = "87f409168dd159d16cf4bc3802c6bfb613068311942362037a65e7107a9f2bc2";
const folder = head => "manual-pilot/" + issue + "/" + head;
const observationPath = head => folder(head) + "/observation.json";
const currentPath = head => folder(head) + "/current.json";
const historyPath = (head, digest) => folder(head) + "/history/" + digest + ".json";
const digest = value => c.stringMatch(c.DIGEST, value);
const hold = reason => ({ ok: false, reason: "HOLD_MANUAL_RENEWAL_" + reason });
const same = (left, right) => c.json(left) === c.json(right);

function matchesScope(lifecycle) {
  const registry = require("./runtime-capabilities.json");
  const rows = registry.records.filter(row => row.proof?.scope?.issue === issue);
  const scope = rows[0]?.proof?.scope;
  return manualPilotLifecycle(lifecycle) && registry.version === 1 && rows.length === 1 &&
    rows[0].digest === anchorDigest && c.hash(rows[0].proof) === anchorDigest &&
    scope.criteriaHash === lifecycle.criteriaHash && scope.policyId === lifecycle.policyId &&
    c.hash(lifecycle.runnerBudget.profile) === scope.policyId && manualPilotCleanupReserve(scope.policyId) !== null;
}

// This legacy ticket has never used a model. A separate, explicit rebase can
// apply the standard cap once, without restarting its clock or changing grants.
function boundedLifecycle(lifecycle, head) {
  if (!matchesScope(lifecycle) ||
      !same(lifecycle.consumed, { ...c.zero(), runnerMs: lifecycle.consumed.runnerMs }) ||
      !same(lifecycle.reserved, c.zero()) ||
      Object.values(lifecycle.runnerBudget.grants).some(grant =>
        !["triage", "completion"].includes(grant.phase) || !["settled", "unsent"].includes(grant.status) ||
        Object.keys(grant.tokenEvents ?? {}).length || grant.terminalModelJobIds?.length ||
        Object.hasOwn(grant, "claudeUsageMicroUsd"))) return null;
  const budget = lifecycle.runnerBudget;
  if (Object.hasOwn(budget, "claudeUsageCapMicroUsd") && budget.claudeUsageCapMicroUsd !== 1500000) return null;
  return structuredClone({ ...lifecycle, head, runnerBudget: { ...budget, claudeUsageCapMicroUsd: 1500000 } });
}

// Protect the stage and its settlement, including one pickup window for
// the observer and another for the companion. Check again at each boundary.
function manualStartDeadline(lifecycle, expiresAt) {
  const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
  const bound = stageRunnerMs(lifecycle, lifecycle.phase) + stageRunnerMs(lifecycle, "completion") +
    2 * PICKUP_WINDOW_MS;
  const deadline = Date.parse(expiresAt) - bound;
  return Number.isSafeInteger(deadline) && bound > 0 ? deadline : -Infinity;
}

function waitingForReview(state, lifecycle, head) {
  const initial = require("./initial-review-check.cjs");
  const { routeKey, runnerGrantId, CI_WORKFLOW } = require("./native-ci-index.cjs");
  const { normalReviewPublicationMatches } = require("./factory-pr-identity.cjs");
  const key = routeKey({ event: "pull_request", head: lifecycle.head, headBranch: "agent/factory-" + issue });
  const route = state.nativeCI?.[key], target = route?.target;
  const checkId = initial.grantIdFor(key), ciId = runnerGrantId(key, 1);
  const grants = lifecycle.runnerBudget.grants;
  const check = grants[checkId], ci = grants[ciId], attempt = route?.attempts?.[1];
  const held = Object.keys(grants).filter(id => grants[id].status === "reserved");
  return target?.workflowSha === head && target.workflowBlob === PILOT_RENEWAL_CI_WORKFLOW_BLOB &&
    route.publication?.base === head && normalReviewPublicationMatches(lifecycle, route, state) &&
    route.initialReview?.grantId === checkId &&
    route.initialReview.workflowBlob === initial.PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB &&
    attempt?.triggeringActorId === target.actorId && Number.isSafeInteger(attempt.pullRequest) && attempt.pullRequest > 0 &&
    ci?.phase === "ci" && ci.status === "settled" && ci.run?.runId === attempt.runId &&
    ci.run.runAttempt === 1 && digest(ci.terminalDigest) && same(ci.identity, {
      workflowPath: CI_WORKFLOW, workflowSha: head, head: lifecycle.head, requestKey: ciId,
    }) && same(held, [checkId]) && check.phase === "review-check" && check.run === null &&
    check.runnerMs === stageRunnerMs(lifecycle, "review-check") &&
    same(lifecycle.reserved, { ...c.zero(), runnerMs: check.runnerMs }) &&
    same(check.identity, initial.identityFor(target, key)) && !state.mutations["settle:" + c.hash(checkId)];
}

function pilotMutation(state, key) {
  const entry = state.mutations[key];
  if (!entry || entry.lifecycleId !== state.sources["issue:" + issue] || entry.operation !== "update" ||
      entry.path !== "mutations/" + c.hash(key) + ".json" || !digest(entry.digest))
    throw Error("Missing or unrelated pilot mutation");
  return entry;
}

// A reservation is durable before dispatch. Reconstruct the queue entry only
// in memory, then require an exact replay of both allocations and the original
// claim. Renewal never writes that reconstruction or creates a second grant.
async function beforeUnsentClaim(store, snapshot, lifecycle, head) {
  const { state, ref } = snapshot;
  const { stageIntent: intent, meteredCompletion: receiver } = state;
  const { id, phase } = lifecycle;
  const { STAGE_WORKFLOW } = require("./stage-dispatch-contract.cjs");
  const { receiverIdentity } = require("./metered-completion-contract.cjs");
  const grantId = intent?.grantId;
  if (!c.stringMatch(/^pickup:[a-f0-9]{64}$/, grantId) ||
      !same(intent, { lifecycleId: id, grantId, phase }) || state.lifecycleIndex?.[id]?.digest !== c.hash(lifecycle) ||
      state.mutations[manualDispatchSlot(state, grantId).dispatch] ||
      state.mutations["stage-unsent:" + c.hash([id, grantId])]) return null;
  const identity = { workflowPath: STAGE_WORKFLOW, workflowSha: head, head: lifecycle.head, requestKey: grantId };
  const companion = receiverIdentity(identity);
  if (!same(receiver, { lifecycleId: id, stageGrantId: grantId, grantId: companion.requestKey, dispatch: null }))
    return null;
  const mutationId = "stage-claim:" + c.hash(grantId);
  const claim = pilotMutation(state, mutationId);
  const saved = await store.readJson(claim.path, ref, claim.digest);
  if (saved.mutationId !== mutationId || saved.operation !== "update" ||
      saved.intentDigest !== c.hash({ id, mutationId }) || !same(saved.lifecycle, lifecycle)) return null;

  const prior = structuredClone(lifecycle);
  const grants = prior.runnerBudget.grants;
  for (const key of [grantId, companion.requestKey]) {
    const grant = grants[key];
    if (grant?.status !== "reserved" || grant.run !== null) return null;
    prior.reserved.runnerMs -= grant.runnerMs;
    prior.reviewReserve.runnerMs += grant.drawnReviewMs;
    delete grants[key];
  }
  if (phase === "review") delete prior.normalReviewGrantId;
  if (!manualPilotPhaseAvailable(prior, phase)) return null;
  const stage = reserveStage({ lifecycle: prior, phase, grantId, identity });
  if (!stage.decision.ok) return null;
  const pair = reserveStage({ lifecycle: stage.lifecycle, phase: "completion",
    grantId: companion.requestKey, identity: companion });
  return pair.decision.ok && same(pair.lifecycle, lifecycle) ? prior : null;
}

// Only the original sender can prove a marker was withdrawn before its POST.
// Each later marker has a new receipt, even though the two grants stay fixed.
function manualDispatchSlot(state, grantId) {
  const key = c.hash(grantId);
  for (let index = 0; ; index++) {
    const dispatch = "stage-dispatch:" + key + (index ? ":" + index : "");
    const park = "stage-unsent:park:" + key + ":" + index;
    if (state.mutations[dispatch]) pilotMutation(state, dispatch);
    if (!state.mutations[park]) return { dispatch, park };
    if (!state.mutations[dispatch]) throw Error("Missing dispatch receipt");
    pilotMutation(state, park);
  }
}

async function canRenew(store, snapshot, lifecycle, head) {
  if (!matchesScope(lifecycle) || !isAdmitted(snapshot, issue)) return false;
  if (rebaseAvailable(snapshot, lifecycle)) return Boolean(boundedLifecycle(lifecycle, head));
  if (!manualPilotRebased(snapshot.state, lifecycle)) return false;
  if (snapshot.state.stageIntent || snapshot.state.meteredCompletion) {
    lifecycle = await beforeUnsentClaim(store, snapshot, lifecycle, head);
    if (!lifecycle) return false;
  }
  if (!manualPilotPhaseAvailable(lifecycle, lifecycle.phase) ||
      lifecycle.status !== "queued" || lifecycle.runnerBudget.claudeUsageCapMicroUsd !== 1500000 ||
      Object.values(lifecycle.runnerBudget.grants).some(g => g.status === "overrun")) return false;
  if (lifecycle.phase === "review" ? !waitingForReview(snapshot.state, lifecycle, head)
    : lifecycle.head !== head || !boundedLifecycle(lifecycle, head)) return false;
  const pointer = snapshot.state.mutations[REBASE_ID];
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  return receipt.mutationId === REBASE_ID && receipt.operation === "update" &&
    receipt.lifecycle.id === lifecycle.id && receipt.lifecycle.head === head;
}

function source(head, runId) {
  return { commit: head, runId, controllerDigest: controllerVersion(), sdkLockDigest: sdkLockDigest() };
}

function validRecord(entry, lifecycle, head, now) {
  const { proof, report } = entry;
  if (!c.exact(entry, ["version", "anchorDigest", "previous", "verifiedAt", "proof", "report"]) ||
      entry.version !== 1 || entry.anchorDigest !== anchorDigest || !c.isCanonicalDate(entry.verifiedAt) ||
      !(entry.previous === null || digest(entry.previous)) || !matchesScope(lifecycle)) return false;
  const hosted = proof.hostedEvidence;
  const spec = specs.verify;
  const binding = { issue, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId, now };
  return hosted.checkout === head && hosted.workflowBlob === PILOT_RENEWAL_CI_WORKFLOW_BLOB &&
    hosted.workflowId === String(spec.workflowId) && hosted.environmentId === String(spec.id) &&
    hosted.protectionRuleId === String(spec.ruleId) && Date.parse(entry.verifiedAt) <= now &&
    !proof.scope.codeContinuation && (!proof.scope.renewal || proof.scope.renewal.verifiedAt === entry.verifiedAt) &&
    exactPilot(proof, "code", binding) && exactPilot(proof, "review", binding) &&
    proof.cleanupReserveMs === manualPilotCleanupReserve(lifecycle.policyId) &&
    proof.controllerVersion === report.source.controllerDigest && proof.sdkLockDigest === report.source.sdkLockDigest &&
    hosted.normalCloseMs === report.sdk.normalCloseMs && hosted.abortProcessExitMs === report.sdk.abortProcessExitMs &&
    same(report, qualificationReport({ ...source(head, hosted.runId), runAttempt: "1",
      sourceWorkflowRef: ownerMainWorkflowRef, sdk: report.sdk }));
}

// The original protected job and public measurement live in a write-once
// file. Only a pointer and a new authorization record change on rotation.
function measurement(entry, receipt) {
  return {
    version: 1, receiptDigest: c.hash(receipt), reportDigest: c.hash(entry.report),
    hosted: entry.proof.hostedEvidence, first: c.hash(entry), originalExpiry: receipt.costPolicyExpiresAt,
  };
}

function matchesMeasurement(entry, anchor, lifecycle, head) {
  const { proof } = entry;
  const activated = Math.max(Date.parse(entry.verifiedAt), Date.parse(proof.hostedEvidence.observedAt));
  // An expired authorization can attest to history only, never a new launch.
  return c.hash(entry.report) === anchor.reportDigest && same(proof.hostedEvidence, anchor.hosted) &&
    (proof.scope.renewal?.priorExpiresAt ?? proof.scope.expiresAt) === anchor.originalExpiry &&
    (entry.previous === null) === (anchor.first === c.hash(entry)) &&
    validRecord(entry, lifecycle, head, activated);
}

function protectedJob(receipt, head, runId) {
  return receipt?.qualification === true && receipt.base === PILOT_RENEWAL_BASE &&
    Number.isSafeInteger(receipt.pull) && receipt.pull > 410 && receipt.head === head &&
    receipt.runId === runId && receipt.runAttempt === 1 && receipt.workflowBlob === PILOT_RENEWAL_CI_WORKFLOW_BLOB;
}

async function readRevisions(api, ref, head, first) {
  // A rotation writes its row and pointer in a single state commit. Use
  // GitHub's pinned path history to detect a rollback, deletion or fork.
  const changes = await api.pages(ROOT + "/commits?sha=" + ref + "&path=" + folder(head));
  if (!Array.isArray(changes) || changes.some(row => !c.stringMatch(c.SHA, row?.sha)) ||
      changes.at(-1)?.sha !== first || new Set(changes.map(row => row.sha)).size !== changes.length)
    throw Error("Inconsistent rotation history");
  return changes;
}

async function readCurrent({ store, snapshot, head, lifecycle, operatorApi, receipt }) {
  if (!c.stringMatch(c.SHA, head) || snapshot.legacy ||
      snapshot.state.sources?.["issue:" + issue] !== lifecycle?.id) throw Error("Scope mismatch");
  const { ref } = snapshot;
  // Both the hosted reader and the operator can verify public ledger history.
  // Only private operations also need the live protected CI receipt below.
  const historyApi = operatorApi ?? store.api;
  const [ptr, anchor, history] = await Promise.all([
    optional(() => store.readJson(currentPath(head), ref)),
    optional(() => store.readJson(observationPath(head), ref)),
    historyApi.readPage(ROOT + "/commits?sha=" + ref + "&path=" + observationPath(head) + "&per_page=2"),
  ]);
  if (history?.link !== null || !Array.isArray(history.value) ||
      history.value.length !== (anchor === undefined ? 0 : 1) ||
      history.value.some(item => !c.stringMatch(c.SHA, item?.sha))) throw Error("Observation changed");
  const revisions = await readRevisions(historyApi, ref, head, history.value[0]?.sha);
  if (ptr === undefined && anchor === undefined) return null;
  if (!c.exact(ptr, ["version", "digest"]) || ptr.version !== 1 || !digest(ptr.digest) ||
      !c.exact(anchor, ["version", "receiptDigest", "reportDigest", "hosted", "first", "originalExpiry"]) ||
      anchor.version !== 1 || ![anchor.first, anchor.receiptDigest, anchor.reportDigest].every(digest))
    throw Error("Invalid pointer");
  const read = async key => {
    const row = await store.readJson(historyPath(head, key), ref, key);
    if (c.hash(row) !== key || !matchesMeasurement(row, anchor, lifecycle, head))
      throw Error("Invalid historical proof");
    return row;
  };
  const entry = await read(ptr.digest);
  // Reconstruct every hosted field from the operator's protected CI receipt,
  // even when the original job log has aged out.
  if (operatorApi) {
    const original = receipt ?? await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api: operatorApi, store, snapshot, head, runId: anchor.hosted.runId,
    });
    if (!protectedJob(original, head, anchor.hosted.runId) || c.hash(original) !== anchor.receiptDigest ||
        original.costPolicyExpiresAt !== anchor.originalExpiry ||
        !same(manualHostedEvidence(original, entry.report), anchor.hosted))
      throw Error("Protected receipt changed");
  }
  let row = entry, index = 0;
  while (row.previous) {
    const previous = await read(row.previous);
    if (Date.parse(previous.verifiedAt) >= Date.parse(row.verifiedAt) ||
        Date.parse(previous.proof.scope.expiresAt) >= Date.parse(row.proof.scope.expiresAt))
      throw Error("Broken predecessor");
    const priorRef = revisions[++index]?.sha;
    if (!priorRef || !same(await store.readJson(currentPath(head), priorRef), { version: 1, digest: row.previous }))
      throw Error("Conflicting authorization history");
    row = previous;
  }
  if (revisions.length !== index + 1) throw Error("Superseded authorization");
  return entry;
}

async function readManualAuthorization({ store, snapshot, lifecycle, head, now, cost, operatorApi }) {
  try {
    if (!cost || !Number.isSafeInteger(now) || !snapshot || snapshot.state.stopped !== false) return null;
    const entry = await readCurrent({ store, snapshot, lifecycle, head, operatorApi });
    if (!entry || !validRecord(entry, lifecycle, head, Math.max(now, store.now())) ||
        pilotCostDigest(entry.proof) !== cost.costPolicyDigest ||
        entry.proof.scope.expiresAt !== cost.costPolicyExpiresAt) return null;
    return entry.proof;
  } catch {
    return null;
  }
}

async function observe({ api, store, head, runId, env, checkoutMatches }) {
  if (env.GITHUB_ACTIONS === "true" || !c.stringMatch(c.SHA, head) ||
      !c.stringMatch(/^[1-9]\d*$/, runId) || !Number.isSafeInteger(Number(runId)) ||
      !checkoutMatches(head)) return hold("SOURCE");
  const snapshot = await store.read();
  const id = snapshot.state.sources?.["issue:" + issue];
  if (!id || snapshot.legacy) return hold("SCOPE");
  const { lifecycle } = await store.load(id, snapshot);
  if (!(await canRenew(store, snapshot, lifecycle, head))) return hold("HISTORY");
  const get = path => api.request("GET", ROOT + path);
  const [paused, mode, ticket, activity, timer, tested, receipt] = await Promise.all([
    checkPausedControls(api, snapshot),
    readManualPilotMode(api, { preparing: true }),
    get("/issues/" + issue),
    get("/actions/variables/FACTORY_ACTIVITY_ISSUE_NUMBER"),
    optional(() => get("/actions/variables/FACTORY_EXTERNAL_PICKUP_ENABLED")),
    require("./feature-run.cjs").verifyWeeklyTestedMain(api, head),
    require("./owner-main-ci.cjs").readOwnerMainCIReceipt({ api, store, snapshot, head, runId }),
  ]);
  if (!paused || !mode || (timer !== undefined && timer?.value !== "false")) return hold("CONTROLS");
  if (ticket?.number !== issue || !ownerIssue(ticket, Number(activity?.value)) ||
      require("./controller.cjs").criteriaHash(ticket) !== lifecycle.criteriaHash) return hold("ISSUE");
  if (!tested.ok || String(tested.ciRunId) !== runId || !protectedJob(receipt, head, runId))
    return hold("PROTECTED_CI");
  const prior = await readCurrent({ store, snapshot, head, lifecycle, operatorApi: api, receipt });
  const report = prior?.report ?? verifyManualPilotReport(await readManualPilotJobLog(api, receipt.jobId), source(head, runId));
  if (!report) return hold("OBSERVATION");
  const now = store.now();
  const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(env, now);
  if (!cost || now >= manualStartDeadline(lifecycle, cost.costPolicyExpiresAt)) return hold("COST_WINDOW");
  const { verifiedAt } = JSON.parse(env.FACTORY_ZERO_COST_POLICY);
  const { record } = buildManualPilotRecord({ receipt, report, lifecycle, cost, verifiedAt, now });
  if (!record) return hold("POLICY");
  const { proof } = record;
  if (prior && !same(prior.proof.hostedEvidence, proof.hostedEvidence)) return hold("CHANGED_EVIDENCE");
  const identical = prior && same(prior.proof, proof) && prior.verifiedAt === verifiedAt;
  if (prior && !identical && (Date.parse(verifiedAt) <= Date.parse(prior.verifiedAt) ||
      Date.parse(cost.costPolicyExpiresAt) <= Date.parse(prior.proof.scope.expiresAt))) return hold("ROLLBACK");
  const entry = identical ? prior : { version: 1, anchorDigest, previous: prior ? c.hash(prior) : null,
    verifiedAt, proof, report };
  if (!validRecord(entry, lifecycle, head, now)) return hold("OBSERVATION");
  const key = c.hash(entry);
  if (!identical && await optional(() => store.readJson(historyPath(head, key), snapshot.ref)) !== undefined)
    return hold("HISTORY");
  return { ok: true, snapshot, entry, key, anchor: prior ? null : measurement(entry, receipt), identical: Boolean(identical), modeDigest: c.hash(mode) };
}

async function renewManualPilot(input) {
  try {
    const { store, head, runId, write } = input;
    const initial = await observe(input);
    if (!initial.ok) return initial;
    const { snapshot, key, entry, identical, modeDigest } = initial;
    const ref = snapshot.ref;
    const ready = { ok: true, issue, head, runId, digest: key, expiresAt: entry.proof.scope.expiresAt };
    if ((await store.read()).ref !== ref) return hold("CHANGED");
    if (identical) return { ...ready, reason: "MANUAL_AUTHORIZATION_CURRENT" };
    if (write !== true) return { ...ready, reason: "MANUAL_RENEWAL_READY" };
    await store.save(snapshot.state, {
      ...(initial.anchor ? { [observationPath(head)]: c.json(initial.anchor) } : {}),
      [historyPath(head, key)]: c.json(entry),
      [currentPath(head)]: c.json({ version: 1, digest: key }),
    }, ref, {
      async beforeRef() {
        const fresh = await observe(input);
        if (!fresh.ok || fresh.key !== key || fresh.modeDigest !== modeDigest || !same(fresh.anchor, initial.anchor) ||
            fresh.snapshot.ref !== ref || (await store.read()).ref !== ref || !input.checkoutMatches(head))
          throw Error("Authorization changed");
      },
    });
    const after = await store.read();
    const { lifecycle } = await store.load(after.state.sources["issue:" + issue], after);
    const accepted = await readManualAuthorization({
      store, snapshot: after, lifecycle, head, now: store.now(), operatorApi: input.api,
      cost: require("./pr-protection-host.cjs").ordinaryCostAuthorization(input.env, store.now()) });
    if (!accepted || !same(accepted, entry.proof)) return hold("VERIFY");
    return { ...ready, reason: "MANUAL_AUTHORIZATION_RECORDED" };
  } catch {
    return hold("UNVERIFIED");
  }
}

module.exports = { renewManualPilot, readManualAuthorization, boundedLifecycle, manualStartDeadline, manualDispatchSlot };
