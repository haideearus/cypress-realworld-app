const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const ix = require("./native-ci-index.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");
const { hasReportedModelUsage, selectProfile, stageRunnerMs, available } = require("./resource-policy.cjs");
const { companionId } = require("./metered-completion-contract.cjs");
const { PICKUP_WINDOW_MS } = require("./wake-contract.cjs");
const { validRecovery, recoveryHistory, recoveryRelease } = require("./successor-recovery.cjs");
const { validTriageRetry, matchesFailedTriage, carriedFailedTriage, triageRetryRelease } =
  require("./failed-triage-recovery.cjs");
const replacementReservations = new WeakMap();
const recoveryBridge = {
  pull: 394,
  original: "098d90f93a3d4accde8230f0b507fa162a94177b",
  head: "19f0762226b6f3b465433b5912f9209441b1001c",
  tree: "20821e7993451b92901b8191853c11ab4bdc7b8e",
  candidate: "74f307cc0dee2b0005d313ddd7bd985993640b4b",
};
const failedReplacement = {
  pull: 395,
  original: recoveryBridge.original,
  parent: recoveryBridge.head,
  head: "1a9ad1000953702554603f88e988a7bea0689934",
  tree: "3f38d6ea1863569b97a3ec37862b0ba72605530b",
  candidate: "c78c2bc9c7aa64ba0f2dd7db0e8ab1042fc49247",
  runId: "48516998605",
  jobId: 149049573215,
};
const settledPickupBase = "bdd7c09ff3bda8a58f58d56c1cecd97218555fee";
const settledPickupLedger = "eeb5dc5cb56647b697bf7c09ee364c0b32acf06f";
const bridgeFor = head => [recoveryBridge, failedReplacement].find(bridge => bridge.head === head);
const replacementMutation = (ticketId, retry) => (retry ? "first-main-retry:" : "first-main-replacement:") + ticketId;

const fields = [
  "version", "predecessor", "successor", "predecessorCriteriaHash", "successorCriteriaHash", "prior", "expiresAt",
];
const digest = value => c.stringMatch(c.DIGEST, value);
const disabled = value => [undefined, "", "false"].includes(value);
const source = issue => "issue:" + issue;

function readHandoff(env) {
  const raw = env.FACTORY_ORDINARY_PILOT_ISSUE;
  if (typeof raw !== "string" || raw.length > 4096 || raw[0] !== "{" ||
      !disabled(env.FACTORY_ORDINARY_PICKUP_ENABLED)) return null;
  try {
    const plan = JSON.parse(raw);
    if (JSON.stringify(plan) !== raw) return null;
    const replacement = plan?.version === 2;
    const recovery = Object.hasOwn(plan ?? {}, "recovery");
    const retry = Object.hasOwn(plan ?? {}, "retry");
    if (!c.exact(plan, replacement ? [...fields, "replacement", ...(recovery ? ["recovery"] : []),
      ...(retry ? ["retry"] : [])] : fields) ||
        (!replacement && plan.version !== 1) ||
        (replacement && !validReplacementTarget(plan.replacement)) ||
        (recovery && (!replacement || !validRecovery(plan.recovery) || plan.predecessor !== 372 ||
          plan.successor !== 373 || plan.replacement.head !== settledPickupBase)) ||
        (retry && (!recovery || !validTriageRetry(plan.retry))) ||
        !ix.positive(plan.predecessor) || !ix.positive(plan.successor) || plan.predecessor === plan.successor ||
        !digest(plan.predecessorCriteriaHash) || !digest(plan.successorCriteriaHash) ||
        !c.isCanonicalDate(plan.expiresAt)) return null;
    const { prior } = plan;
    if (!c.exact(prior, ["grantIds", "grantsDigest", "runnerMs", "capMs"]) || !digest(prior.grantsDigest) ||
        !ix.positive(prior.runnerMs) || !ix.positive(prior.capMs) || prior.runnerMs > prior.capMs ||
        !Array.isArray(prior.grantIds) || !prior.grantIds.length ||
        prior.grantIds.length > 24 || new Set(prior.grantIds).size !== prior.grantIds.length ||
        prior.grantIds.some(id => !c.stringMatch(c.MUTATION, id))) return null;
    return plan;
  } catch {
    return null;
  }
}

function validReplacementTarget(target) {
  const bridge = Object.hasOwn(target ?? {}, "reviewedBase");
  const reviewed = bridgeFor(target?.reviewedBase);
  return c.exact(target, ["originalHead", "originalRunId", "verifyJobId", "head", "tree", "pullRequest",
    ...(bridge ? ["reviewedBase"] : [])]) &&
    [target.originalHead, target.head, target.tree].every(value => c.stringMatch(c.SHA, value)) &&
    target.originalHead !== target.head && ix.numericId(target.originalRunId) &&
    ix.numericId(target.verifyJobId) && ix.positive(target.pullRequest) &&
    (!bridge || (reviewed && target.originalHead === reviewed.original &&
      target.head !== reviewed.head && target.pullRequest !== reviewed.pull));
}

function open(plan, state, now) {
  return plan && Number.isSafeInteger(now) && now < Date.parse(plan.expiresAt) && state.stopped === false;
}

function successorSelection({ plan, state, lifecycle, now }) {
  if (!open(plan, state, now) || lifecycle?.issue !== plan.successor || lifecycle.kind !== "ticket" ||
      lifecycle.sourceKey !== source(plan.successor) || lifecycle.id !== state.sources[lifecycle.sourceKey] ||
      lifecycle.criteriaHash !== plan.successorCriteriaHash || lifecycle.phase !== "triage") return false;
  const { activeTickets, stageIntent, meteredCompletion } = state;
  if (Object.keys(activeTickets).some(id => id !== lifecycle.id) ||
      (stageIntent && stageIntent.lifecycleId !== lifecycle.id) ||
      (meteredCompletion && meteredCompletion.lifecycleId !== lifecycle.id)) return false;
  const pending = activeTickets[lifecycle.id] ?? stageIntent;
  const grants = lifecycle.runnerBudget?.grants ?? {};
  const prior = plan.retry ? carriedFailedTriage({ plan, state, lifecycle }) : recoveryHistory({ plan, state, lifecycle });
  if (plan.retry && !prior) return false;
  if (plan.recovery && lifecycle.head !== plan.recovery.priorHead && !prior) return false;
  if (!pending) return lifecycle.status === "queued" && Object.keys(grants).length === (prior?.length ?? 0) && !meteredCompletion;
  return grants[pending.grantId]?.phase === "triage" && grants[pending.grantId].status === "reserved" &&
    Object.keys(grants).every(id => prior?.includes(id) || id === pending.grantId ||
      (id === companionId(pending.grantId) && grants[id].phase === "completion"));
}

async function mutationReceipt(store, snapshot, id, lifecycleId) {
  const pointer = snapshot.state.mutations[id];
  if (pointer?.lifecycleId !== lifecycleId || pointer.operation !== "update" ||
      pointer.path !== "mutations/" + c.hash(id) + ".json" || !digest(pointer.digest)) return null;
  const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  return receipt?.mutationId === id && receipt.operation === "update" &&
    receipt.lifecycle?.id === lifecycleId && !receipt.interruption ? receipt : null;
}

function archivedGrant(receipt, grant, grantId) {
  return grant?.run?.runAttempt === 1 && grant.status === "settled" &&
    c.json(receipt?.lifecycle.runnerBudget?.grants?.[grantId]) === c.json(grant) &&
    validCompletion(receipt?.completion, { grantId, runId: grant.run.runId, runAttempt: 1 });
}

async function readPredecessor({ plan, store, snapshot }) {
  const sourceKey = source(plan.predecessor);
  const id = snapshot.state.sources[sourceKey];
  if (id !== "lc-" + c.hash(sourceKey)) return null;
  const { lifecycle } = await store.load(id, snapshot);
  const grants = lifecycle.runnerBudget?.grants ?? {};
  const history = Object.fromEntries(plan.prior.grantIds.map(key => [key, grants[key]]));
  if (snapshot.legacy || lifecycle.id !== id || lifecycle.sourceKey !== sourceKey || lifecycle.kind !== "ticket" ||
      lifecycle.legacy !== null || !require("./ordinary-admission.cjs").isAdmitted(snapshot, plan.predecessor) ||
      lifecycle.issue !== plan.predecessor || lifecycle.criteriaHash !== plan.predecessorCriteriaHash ||
      lifecycle.approved.runnerMs !== plan.prior.capMs || lifecycle.consumed.runnerMs < plan.prior.runnerMs ||
      Object.values(history).some(grant => !["settled", "unsent"].includes(grant?.status)) ||
      Object.values(grants).some(grant => grant.status === "overrun") || c.hash(history) !== plan.prior.grantsDigest) return null;
  return lifecycle;
}

async function stagedPrimaryCurrent({ plan, store, snapshot }) {
  return Boolean(open(plan, snapshot.state, store.now()) &&
    await readPredecessor({ plan, store, snapshot }) && (await store.read()).ref === snapshot.ref &&
    open(plan, snapshot.state, store.now()));
}

function triageCeilingMs(profile) {
  const jobs = [...(profile.jobs.triage ?? []), ...(profile.jobs.completion ?? [])];
  return jobs.reduce((sum, job) => sum + job.timeoutMinutes * 60000 + job.cleanupMs, 0);
}

function triageRunway(profile, now, deadline) {
  const ceiling = triageCeilingMs(profile);
  return ix.positive(ceiling) && Number.isSafeInteger(now) && Number.isSafeInteger(deadline) && deadline - now >= ceiling;
}

function handoffTriageRunway(plan, lifecycle, now, costDeadline) {
  return triageRunway(lifecycle.runnerBudget.profile, now, Math.min(Date.parse(plan.expiresAt), costDeadline));
}

// This read-only check sizes a replacement. It cannot create a runner grant.
async function checkFirstMainReplacementBudget({
  plan, store, api, snapshot, target, protectedHead = target.head, allowSuccessor = false,
}) {
  const hold = reason => ({ ok: false, reason });
  if (snapshot.legacy || !open(plan, snapshot.state, store.now()) ||
      !c.exact(target, ["head", "runId", "verifyJobId"]) || !c.stringMatch(c.SHA, target.head) ||
      !ix.numericId(target.runId) || !ix.numericId(target.verifyJobId))
    return hold("HOLD_FIRST_MAIN_REPLACEMENT_SCOPE");
  const { state } = snapshot;
  const ticket = await readPredecessor({ plan, store, snapshot });
  if (ticket?.phase !== "deployment" || ticket.status !== "awaiting-production-approval" ||
      ticket.reserved.runnerMs !== 0)
    return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  if (state.stageIntent || state.meteredCompletion || Object.keys(state.activeTickets).length) {
    const successorId = allowSuccessor && state.sources[source(plan.successor)];
    if (!successorId || !successorSelection({
      plan, state, lifecycle: (await store.load(successorId, snapshot)).lifecycle, now: store.now(),
    })) return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  }
  const matches = Object.entries(state.nativeMerges ?? {}).filter(([, row]) => row.ticketId === ticket.id);
  if (matches.length !== 1) return hold("HOLD_FIRST_MAIN_REPLACEMENT_SCOPE");
  const [[number, merge]] = matches;
  const key = ix.routeKey({ event: "push", head: target.head, headBranch: "main" });
  const route = state.nativeCI?.[key];
  if (!ix.numericId(number) || merge.releaseSha !== target.head || merge.resolution !== null ||
      merge.actorId !== "356310548" || !ix.protectedMergeOrigin(ticket, merge) ||
      !ix.protectedFirstMainReserve(ticket, merge) ||
      !route || route.lifecycleId !== state.sources["release:" + target.head] ||
      route.target?.head !== target.head || route.target.actorId !== merge.actorId ||
      route.target.workflowBlob !== ix.CI_WORKFLOW_BLOB || route.attempts?.[1]?.runId !== target.runId)
    return hold("HOLD_FIRST_MAIN_REPLACEMENT_SCOPE");

  const grantId = ix.runnerGrantId(key, 1);
  const [{ lifecycle: release }, accounted, main] = await Promise.all([
    store.load(route.lifecycleId, snapshot),
    mutationReceipt(store, snapshot, "settle-" + grantId, route.lifecycleId),
    api.request("GET", ROOT + "/branches/main"),
  ]);
  const grant = release.runnerBudget?.grants?.[grantId];
  if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== protectedHead ||
      release.head !== target.head || release.kind !== "release" ||
      release.reserved.runnerMs !== 0 || !c.exact(release.runnerBudget?.grants, [grantId]) ||
      grant?.status !== "settled" || grant.runnerMs !== merge.runnerMs ||
      !ix.positive(grant.actualRunnerMs) || grant.actualRunnerMs > grant.runnerMs ||
      release.consumed.runnerMs !== grant.actualRunnerMs || !accounted ||
      c.json(grant) !== c.json(accounted.lifecycle.runnerBudget.grants[grantId]))
    return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  const terminal = await require("./ci-admission.cjs").readCancelledFirstMainCI({
    api, lifecycle: release, route, key, runId: target.runId, verifyJobId: target.verifyJobId,
  });
  if (!terminal.ok) return terminal;
  const retry = plan.replacement?.reviewedBase === failedReplacement.head;
  const previousCI = retry ? await previousReplacementCost({ store, api, snapshot, originalKey: key, ticket }) : null;
  if (retry && !previousCI) return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  const [fresh, currentMain] = await Promise.all([
    store.read(), api.request("GET", ROOT + "/branches/main"),
  ]);
  if (terminal.terminalDigest !== grant.terminalDigest || terminal.runnerMs !== grant.actualRunnerMs ||
      fresh.legacy || fresh.ref !== snapshot.ref || !open(plan, fresh.state, store.now()) ||
      currentMain?.name !== "main" || currentMain.protected !== true || currentMain.commit?.sha !== protectedHead)
    return hold("HOLD_FIRST_MAIN_ACCOUNTING");
  const replacementRunnerMs = ix.ciTimeouts(ix.COMBINED_CI_WORKFLOW_BLOB).verify * 60000 + ix.CI_CLEANUP_MS;
  const cap = plan.prior.capMs;
  const remainingRunnerMs = cap - ticket.consumed.runnerMs - terminal.runnerMs -
    (previousCI?.runnerMs ?? 0) - replacementRunnerMs;
  if (!Number.isSafeInteger(remainingRunnerMs) || remainingRunnerMs < 0)
    return hold("RUN_RESOURCES_EXHAUSTED");
  return {
    ok: true, ledgerRef: snapshot.ref, terminalDigest: terminal.terminalDigest,
    ticketId: ticket.id, ticketPolicyId: ticket.policyId, originalKey: key,
    settlementDigest: state.mutations["settle-" + grantId].digest,
    originalRunnerMs: terminal.runnerMs, replacementRunnerMs, remainingRunnerMs, wholeTicketCapMs: cap,
    ...(previousCI ? { previousCI } : {}),
  };
}

async function previousReplacementCost({ store, api, snapshot, originalKey, ticket }) {
  const { state } = snapshot;
  const key = ix.routeKey({ event: "push", headBranch: "main", head: failedReplacement.head });
  const route = state.nativeCI?.[key];
  const initialMutation = replacementMutation(ticket.id, false);
  const pointer = state.mutations[initialMutation];
  if (!route || route.lifecycleId !== state.sources["release:" + failedReplacement.head] ||
      route.replacement?.originalKey !== originalKey || route.replacement.mutationId !== initialMutation ||
      route.replacement.previousKey !== undefined || pointer?.lifecycleId !== route.lifecycleId ||
      pointer.operation !== "admit" || !digest(pointer.digest)) return null;
  const grantId = ix.runnerGrantId(key, 1);
  const settlement = "settle-" + grantId;
  const [{ lifecycle }, accounted, reservation] = await Promise.all([
    store.load(route.lifecycleId, snapshot),
    mutationReceipt(store, snapshot, settlement, route.lifecycleId),
    store.readJson(pointer.path, snapshot.ref, pointer.digest),
  ]);
  const reserved = reservation?.firstMainReplacement;
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (reservation?.mutationId !== initialMutation || reservation.lifecycle?.id !== lifecycle.id ||
      reserved?.ticketId !== ticket.id || reserved.originalKey !== originalKey ||
      reserved.replacement?.head !== failedReplacement.head || reserved.replacement.tree !== failedReplacement.tree ||
      reserved.replacement.pullRequest !== failedReplacement.pull || !accounted ||
      !c.exact(lifecycle.runnerBudget?.grants, [grantId]) ||
      !grant || c.json(accounted.lifecycle.runnerBudget.grants[grantId]) !== c.json(grant) ||
      !ix.positive(grant.actualRunnerMs) || grant.actualRunnerMs > grant.runnerMs ||
      grant.runnerMs !== reserved.replacementRunnerMs || lifecycle.reserved.runnerMs !== 0 ||
      lifecycle.consumed.runnerMs !== grant.actualRunnerMs) return null;
  const result = await require("./ci-admission.cjs").readFailedFirstMainCI({
    api, store, snapshot, lifecycle, route, key, runId: failedReplacement.runId, jobId: failedReplacement.jobId,
  });
  return result.ok && result.terminalDigest === grant.terminalDigest && result.runnerMs === grant.actualRunnerMs
    ? { key, terminalDigest: result.terminalDigest, settlementDigest: state.mutations[settlement].digest, runnerMs: result.runnerMs }
    : null;
}

async function replacementScope({ api, store, snapshot, variables }) {
  const settings = variables ?? Object.fromEntries((await Promise.all(
    ["FACTORY_ORDINARY_PILOT_ISSUE", "FACTORY_ORDINARY_PICKUP_ENABLED",
      "FACTORY_DEPLOYMENT_HOLD", "FACTORY_LIFECYCLE_MODE"].map(name =>
      api.request("GET", ROOT + "/actions/variables/" + name))
  )).map(setting => [setting?.name, setting?.value]));
  const plan = readHandoff(settings);
  return plan?.version === 2 && settings.FACTORY_DEPLOYMENT_HOLD === "true" &&
    settings.FACTORY_LIFECYCLE_MODE === "runner-time" && !snapshot.legacy &&
    open(plan, snapshot.state, store.now()) ? plan : null;
}

async function reviewedReplacement(api, target) {
  const [main, commit, pull, blob] = await Promise.all([
    api.request("GET", ROOT + "/branches/main"),
    api.request("GET", ROOT + "/git/commits/" + target.head),
    api.request("GET", ROOT + "/pulls/" + target.pullRequest),
    require("./ci-admission.cjs").workflowAt(api, target.head),
  ]);
  const { factoryBot } = require("./main-ci-protection.cjs");
  const { publicRepository } = require("./stage-dispatch-contract.cjs");
  const parent = target.reviewedBase ?? target.originalHead;
  if (target.reviewedBase) {
    const prior = bridgeFor(parent);
    if (!prior) return false;
    const previous = prior.parent ?? prior.original;
    const [bridge, merged] = await Promise.all([
      api.request("GET", ROOT + "/git/commits/" + prior.head),
      api.request("GET", ROOT + "/pulls/" + prior.pull),
    ]);
    if (bridge?.sha !== prior.head || bridge.tree?.sha !== prior.tree ||
        bridge.parents?.length !== 1 || bridge.parents[0]?.sha !== previous ||
        merged?.number !== prior.pull || merged.merged !== true || merged.merge_commit_sha !== prior.head ||
        merged.head?.sha !== prior.candidate || merged.base?.sha !== previous ||
        merged.base?.ref !== "main" || !factoryBot(merged.merged_by) ||
        !publicRepository(merged.base.repo, "1453935262") || !publicRepository(merged.head.repo, "1453935262")) return false;
  }
  return main?.name === "main" && main.protected === true && main.commit?.sha === target.head &&
    commit?.sha === target.head && commit.tree?.sha === target.tree &&
    commit.parents?.length === 1 && commit.parents[0]?.sha === parent &&
    pull?.number === target.pullRequest && pull.state === "closed" && pull.merged === true &&
    pull.draft === false && pull.merge_commit_sha === target.head && factoryBot(pull.merged_by) &&
    pull.base?.sha === parent && pull.base.ref === "main" &&
    publicRepository(pull.base.repo, "1453935262") && publicRepository(pull.head?.repo, "1453935262") &&
    blob === ix.COMBINED_CI_WORKFLOW_BLOB;
}

function readFirstMainReplacementReservation(proof, store) {
  const grant = replacementReservations.get(proof);
  return grant?.store === store ? grant : null;
}

async function verifyReplacementReservation({ store, api, snapshot, route, lifecycle, settled = false, variables }) {
  const marker = route?.replacement;
  if (!marker || route.lifecycleId !== lifecycle.id || lifecycle.kind !== "release") return null;
  const { state } = snapshot;
  const pointer = state.mutations[marker.mutationId];
  if (pointer?.lifecycleId !== lifecycle.id || pointer.operation !== "admit" ||
      pointer.path !== "mutations/" + c.hash(marker.mutationId) + ".json" || !digest(pointer.digest))
    return null;
  const record = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
  const receipt = record?.firstMainReplacement;
  // GitHub queues the push before the landed SHA can be added to repository variables.
  // The runner uses the selector approved for this immutable reservation. App approvals
  // and the hosted controller still consult the live repository settings.
  const approvedSelector = receipt?.approvedSelector;
  const scopeVariables = variables && approvedSelector !== undefined
    ? { ...variables, FACTORY_ORDINARY_PILOT_ISSUE: approvedSelector } : variables;
  const plan = await replacementScope({ api, store, snapshot, variables: scopeVariables });
  if (!receipt || !plan || record.mutationId !== marker.mutationId || record.operation !== "admit" ||
      record.lifecycle?.id !== lifecycle.id || receipt.version !== 1 || receipt.planDigest !== c.hash(plan) ||
      (approvedSelector !== undefined && approvedSelector !== c.json(plan).trimEnd()) ||
      c.json(receipt.replacement) !== c.json(plan.replacement) ||
      !c.stringMatch(c.SHA, receipt.ledgerParent) || receipt.ledgerParent === snapshot.ref ||
      receipt.originalKey !== marker.originalKey || receipt.profileId !== lifecycle.policyId ||
      marker.previousKey !== receipt.previousCI?.key ||
      marker.mutationId !== replacementMutation(receipt.ticketId, Boolean(receipt.previousCI)))
    return null;
  const replacement = plan.replacement;
  if (Object.values(state.nativeMerges ?? {}).some(item => item.releaseSha === replacement.head))
    return null;
  const key = ix.routeKey(route.target);
  const grantId = ix.runnerGrantId(key, 1);
  const current = lifecycle.runnerBudget?.grants?.[grantId];
  const archived = record.lifecycle.runnerBudget?.grants?.[grantId];
  if (!c.exact(lifecycle.runnerBudget?.grants, [grantId]) ||
      !c.exact(record.lifecycle.runnerBudget?.grants, [grantId]) ||
      lifecycle.head !== replacement.head || route.target?.head !== replacement.head ||
      route.target.workflowBlob !== ix.COMBINED_CI_WORKFLOW_BLOB || !current || !archived ||
      record.lifecycle.policyId !== receipt.profileId ||
      record.intentDigest !== c.hash({ mutationId: marker.mutationId, profileId: receipt.profileId,
        planDigest: receipt.planDigest }) ||
      c.json(current.identity) !== c.json(archived.identity) ||
      current.runnerMs !== receipt.replacementRunnerMs || archived.runnerMs !== receipt.replacementRunnerMs ||
      archived.status !== "reserved" || archived.run !== null ||
      current.status !== (settled ? "settled" : "reserved") ||
      lifecycle.reserved.runnerMs !== (settled ? 0 : receipt.replacementRunnerMs) ||
      (settled && lifecycle.consumed.runnerMs !== current.actualRunnerMs)) return null;
  const originalSettlement = "settle-" + ix.runnerGrantId(marker.originalKey, 1);
  const [parent, ancestry, budget, tree] = await Promise.all([
    store.readJson("state.json", receipt.ledgerParent),
    api.request("GET", ROOT + "/compare/" + receipt.ledgerParent + "..." + snapshot.ref),
    checkFirstMainReplacementBudget({
      plan, store, api, snapshot, protectedHead: replacement.head, allowSuccessor: settled,
      target: { head: replacement.originalHead, runId: replacement.originalRunId, verifyJobId: replacement.verifyJobId },
    }),
    reviewedReplacement(api, replacement),
  ]);
  if (parent.version !== 3 || parent.repository !== state.repository || parent.stopped ||
      ancestry?.status !== "ahead" || ancestry.base_commit?.sha !== receipt.ledgerParent ||
      ancestry.merge_base_commit?.sha !== receipt.ledgerParent ||
      parent.mutations?.[marker.mutationId] || parent.nativeCI?.[key] ||
      parent.sources?.["release:" + replacement.head] ||
      parent.mutations?.[originalSettlement]?.digest !== receipt.originalSettlementDigest ||
      !budget.ok || !tree || budget.originalKey !== receipt.originalKey ||
      budget.ticketId !== receipt.ticketId || budget.ticketPolicyId !== receipt.ticketPolicyId ||
      budget.terminalDigest !== receipt.originalTerminalDigest || budget.settlementDigest !== receipt.originalSettlementDigest ||
      budget.originalRunnerMs !== receipt.originalRunnerMs || budget.replacementRunnerMs !== receipt.replacementRunnerMs ||
      budget.wholeTicketCapMs !== receipt.wholeTicketCapMs || budget.remainingRunnerMs !== receipt.remainingRunnerMs ||
      c.json(budget.previousCI) !== c.json(receipt.previousCI) ||
      (receipt.previousCI && parent.mutations?.["settle-" + ix.runnerGrantId(receipt.previousCI.key, 1)]?.digest !==
        receipt.previousCI.settlementDigest) ||
      (await store.read()).ref !== snapshot.ref || !open(plan, state, store.now())) return null;
  return { receipt, plan };
}

async function reserveFirstMainReplacement({ store, api, expectedHead }) {
  const hold = reason => ({ ok: false, reason });
  try {
    const snapshot = await store.read();
    const plan = await replacementScope({ api, store, snapshot });
    if (!plan || (expectedHead !== undefined && plan.replacement.head !== expectedHead))
      return hold("HOLD_FIRST_MAIN_REPLACEMENT_SCOPE");
    const replacement = plan.replacement;
    const openBudget = view => checkFirstMainReplacementBudget({
      plan, store, api, snapshot: view, protectedHead: replacement.head,
      target: { head: replacement.originalHead, runId: replacement.originalRunId, verifyJobId: replacement.verifyJobId },
    });
    const [budget, reviewed] = await Promise.all([openBudget(snapshot), reviewedReplacement(api, replacement)]);
    if (!budget.ok) return budget;
    if (!reviewed) return hold("HOLD_FIRST_MAIN_REPLACEMENT_TREE");
    const selected = (store.selectRunnerProfile || selectProfile)("release");
    const ci = require("./ci-admission.cjs");
    if (!selected?.ok || selected.digest !== c.hash(selected.profile) ||
        !ci.hasCIJobBounds({ runnerBudget: { profile: selected.profile } }, ix.COMBINED_CI_WORKFLOW_BLOB))
      return hold("HOLD_POLICY_NOT_SELECTED");
    const target = {
      event: "push", head: replacement.head, headBranch: "main", pullRequest: null,
      repositoryId: "1453935262", actorId: "356310548",
      workflowSha: replacement.head, workflowBlob: ix.COMBINED_CI_WORKFLOW_BLOB,
    };
    const key = ix.routeKey(target);
    const grantId = ix.runnerGrantId(key, 1);
    const mutationId = replacementMutation(budget.ticketId, Boolean(budget.previousCI));
    if (snapshot.state.mutations[mutationId] || snapshot.state.nativeCI?.[key] ||
        snapshot.state.sources["release:" + target.head])
      return hold("HOLD_FIRST_MAIN_REPLACEMENT_USED");
    const receipt = {
      version: 1, ledgerParent: snapshot.ref, planDigest: c.hash(plan), replacement,
      approvedSelector: c.json(plan).trimEnd(),
      ticketId: budget.ticketId, ticketPolicyId: budget.ticketPolicyId,
      originalKey: budget.originalKey, originalTerminalDigest: budget.terminalDigest,
      originalSettlementDigest: budget.settlementDigest,
      originalRunnerMs: budget.originalRunnerMs, replacementRunnerMs: budget.replacementRunnerMs,
      wholeTicketCapMs: budget.wholeTicketCapMs, remainingRunnerMs: budget.remainingRunnerMs,
      ...(budget.previousCI ? { previousCI: budget.previousCI } : {}),
      profileId: selected.digest,
    };
    const root = require("./native-ci-effects.cjs").releaseRoot(target.head, c.hash(receipt), selected.profile);
    const reservation = require("./resource-policy.cjs").reserveStage({
      lifecycle: root, phase: "ci", grantId, identity: ci.runnerIdentity(target, grantId),
    });
    if (!reservation.decision.ok) return reservation.decision;
    if (reservation.lifecycle.reserved.runnerMs !== budget.replacementRunnerMs)
      return hold("HOLD_CI_JOB_BOUNDS");
    const proof = Object.freeze({});
    replacementReservations.set(proof, {
      store, snapshot, lifecycle: reservation.lifecycle, key, target, mutationId, receipt,
      async beforeRef() {
        const fresh = await store.read();
        const [current, funding, tree] = await Promise.all([
          replacementScope({ api, store, snapshot: fresh }), openBudget(fresh), reviewedReplacement(api, replacement),
        ]);
        const profile = (store.selectRunnerProfile || selectProfile)("release");
        if (fresh.ref !== snapshot.ref || c.hash(current) !== receipt.planDigest ||
            !profile?.ok || profile.digest !== selected.digest ||
            c.json(funding) !== c.json(budget) || !tree)
          c.fail("Replacement approval changed before allocation", "HOLD_FIRST_MAIN_REPLACEMENT_SCOPE");
      },
    });
    return await store.reserveFirstMainReplacement(proof);
  } catch (error) {
    return hold(error?.code === "REF_CONFLICT" ? "HOLD_CI_LEDGER_CHANGED" : "HOLD_FIRST_MAIN_REPLACEMENT_EVIDENCE");
  }
}

async function verifyHandoff({ plan, store, api, snapshot, head, pickupVariables, now = store.now }) {
  const { state } = snapshot;
  const carried = plan?.version === 2 && head !== plan.replacement.head;
  if (snapshot.legacy || !open(plan, state, now()) ||
      (plan.recovery && (plan.retry?.head ?? plan.recovery.head) !== head) ||
      (carried && (plan.replacement.head !== settledPickupBase || plan.predecessor !== 372 ||
        plan.successor !== 373))) return null;
  const originalHead = plan.version === 2 ? plan.replacement.originalHead : head;
  const successorId = state.sources[source(plan.successor)];
  const successor = successorId ? (await store.load(successorId, snapshot)).lifecycle : null;
  const profile = (store.selectRunnerProfile || selectProfile)("ticket");
  const needsRunway = !state.stageIntent && !Object.keys(state.activeTickets).length;
  if (!profile?.ok || !require("./ordinary-admission.cjs").fullTicket(profile.profile) ||
      (needsRunway && !triageRunway(profile.profile, now(), Date.parse(plan.expiresAt))) ||
      (successor && successor.policyId !== profile.digest) ||
      (successor && !state.stageIntent && !Object.keys(state.activeTickets).length &&
        stageRunnerMs(successor, "triage") + stageRunnerMs(successor, "completion") > available(successor, "triage"))) return null;
  if (successor ? !(successorSelection({ plan, state, lifecycle: successor, now: now() }) ||
    (plan.retry && successor.criteriaHash === plan.successorCriteriaHash && matchesFailedTriage(snapshot))) :
    plan.retry || state.stageIntent || state.meteredCompletion || Object.keys(state.activeTickets).length) return null;
  const ticket = await readPredecessor({ plan, store, snapshot });
  if (ticket?.phase !== "deployment" || ticket.status !== "awaiting-production-approval" ||
      ticket.reserved.runnerMs !== 0) return null;
  const predecessorId = ticket.id;
  const grants = ticket.runnerBudget.grants;

  const matches = Object.entries(state.nativeMerges ?? {}).filter(([, row]) => row.ticketId === predecessorId &&
    row.releaseSha === originalHead && row.resolution === null);
  if (matches.length !== 1) return null;
  const [[number, merge]] = matches;
  const pull = Number(number);
  const key = ix.routeKey({ event: "push", head: originalHead, headBranch: "main" });
  const route = state.nativeCI?.[key];
  const run = route?.attempts?.[1];
  if (!ix.numericId(number) || merge.actorId !== "356310548" || !ix.protectedMergeOrigin(ticket, merge) ||
      !ix.protectedFirstMainReserve(ticket, merge) || !c.stringMatch(c.MUTATION, ticket.normalReviewGrantId) ||
      !route || route.lifecycleId !== state.sources["release:" + originalHead] || route.target?.head !== originalHead ||
      route.target.actorId !== merge.actorId || route.target.workflowBlob !== ix.CI_WORKFLOW_BLOB ||
      !ix.numericId(run?.runId)) return null;
  const mergeGrant = grants[merge.mergeGrantId];
  const reviewGrant = grants[ticket.normalReviewGrantId];
  const companion = companionId(merge.mergeGrantId);
  const [released, reviewed, accounted, paired, main, issue] = await Promise.all([
    mutationReceipt(store, snapshot, "stage-release:" + c.hash(merge.mergeGrantId), predecessorId),
    mutationReceipt(store, snapshot, "stage-release:" + c.hash(ticket.normalReviewGrantId), predecessorId),
    mutationReceipt(store, snapshot, "settle-" + ix.runnerGrantId(key, 1), route.lifecycleId),
    mutationReceipt(store, snapshot, "completion-settle:" + c.hash(companion), predecessorId),
    api.request("GET", ROOT + "/branches/main"),
    api.request("GET", ROOT + "/issues/" + plan.successor),
  ]);
  if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== head ||
      issue?.number !== plan.successor || !require("./ordinary-admission.cjs").ownerIssue(issue) ||
      require("./controller.cjs").criteriaHash(issue) !== plan.successorCriteriaHash ||
      !archivedGrant(released, mergeGrant, merge.mergeGrantId) ||
      released.completion.effectDigest !== c.hash({
        kind: released.completion.disposition === "merge-recovered" ? "merge-recovered" : "merged",
        pullRequest: pull, head: merge.head, release: originalHead,
      }) ||
      grants[companion]?.phase !== "completion" || grants[companion].status !== "settled" ||
      c.json(paired?.lifecycle.runnerBudget?.grants?.[companion]) !== c.json(grants[companion]) ||
      (released.completion.outcome !== "passed" &&
        !(released.completion.disposition === "merge-recovered" && released.completion.releaseSha === originalHead)) ||
      reviewGrant?.phase !== "review" || !hasReportedModelUsage(reviewGrant) ||
      !require("./normal-review-gate.cjs").validReviewReceipt(reviewed,
        "stage-release:" + c.hash(ticket.normalReviewGrantId), ticket, { number: pull, head: merge.head, base: merge.base }, reviewGrant) ||
      !accounted || accounted.lifecycle.head !== originalHead || accounted.lifecycle.kind !== "release") return null;
  const grantId = ix.runnerGrantId(key, 1);
  const { lifecycle: release } = await store.load(route.lifecycleId, snapshot);
  const grant = release.runnerBudget?.grants?.[grantId];
  if (release.reserved.runnerMs !== 0 || release.consumed.runnerMs > merge.runnerMs ||
      ticket.consumed.runnerMs + release.consumed.runnerMs > plan.prior.capMs ||
      grant?.status !== "settled" || grant.run?.runId !== run.runId ||
      c.json(grant) !== c.json(accounted.lifecycle.runnerBudget.grants[grantId])) return null;
  const [squashed, terminal] = await Promise.all([
    require("./native-ci-effects.cjs").verifiedSquash({ api, ticket, pullRequest: pull, item: merge, head: originalHead }),
    plan.version === 2 ? readReplacementHandoff({ plan, store, api, snapshot, head, key, pickupVariables, carried }) :
      require("./ci-admission.cjs").readHistoricalSettledCI({
      api, lifecycle: release, route, key, runId: run.runId, runAttempt: 1,
    }),
  ]);
  return squashed && terminal?.ok && (plan.version === 2 || terminal.terminalDigest === grant.terminalDigest) &&
    (await store.read()).ref === snapshot.ref && open(plan, state, now()) &&
    (!needsRunway || triageRunway(profile.profile, now(), Date.parse(plan.expiresAt)))
    ? { issue, head, pull, mainRun: terminal.run?.runId ?? run.runId } : null;
}

async function carriedReplacement({ plan, store, api, snapshot, head, route, settlement, pickupVariables }) {
  const { state } = snapshot;
  const { readPickupMaintenanceMain } = require("./recovery-pr-qualification-main.cjs");
  const [scope, archive, maintenance] = await Promise.all([
    replacementScope({ api, store, snapshot, variables: pickupVariables }),
    store.readJson("state.json", settledPickupLedger),
    readPickupMaintenanceMain({ store, snapshot, head: plan.recovery?.priorHead ?? head,
      historical: Boolean(plan.recovery), get: path => api.request("GET", ROOT + path) }),
  ]);
  if (!scope || c.json(scope) !== c.json(plan) || maintenance?.head !== (plan.recovery?.priorHead ?? head) ||
      archive.version !== 3 || archive.repository !== state.repository || archive.stopped ||
      c.json(archive.nativeCI?.[ix.routeKey(route.target)]) !== c.json(route)) return false;

  const ticketId = archive.sources?.[source(plan.predecessor)];
  const releaseId = archive.sources?.["release:" + settledPickupBase];
  if (!ticketId || ticketId !== state.sources[source(plan.predecessor)] || releaseId !== route.lifecycleId ||
      [ticketId, releaseId].some(id => !archive.lifecycleIndex?.[id] ||
        c.json(archive.lifecycleIndex[id]) !== c.json(state.lifecycleIndex[id]))) return false;

  const ids = [route.replacement.mutationId, settlement];
  if (ids.some(id => !archive.mutations?.[id] ||
      c.json(archive.mutations[id]) !== c.json(state.mutations[id]))) return false;

  // The settled ledger point already contains the original and retry debits.
  // Carry their exact selector and record forward without making a new ticket reservation.
  const admitted = archive.mutations[ids[0]];
  if (admitted.operation !== "admit" || admitted.lifecycleId !== releaseId ||
      admitted.path !== "mutations/" + c.hash(ids[0]) + ".json" || !digest(admitted.digest)) return false;
  const reservation = await store.readJson(admitted.path, settledPickupLedger, admitted.digest);
  const receipt = reservation?.firstMainReplacement;
  if (reservation?.mutationId !== ids[0] || receipt?.ticketId !== ticketId) return false;
  if (!plan.recovery) return receipt.planDigest === c.hash(plan) && receipt.approvedSelector === c.json(plan).trimEnd();
  const original = readHandoff({ FACTORY_ORDINARY_PILOT_ISSUE: receipt.approvedSelector });
  const { retry, ...planBeforeRetry } = plan;
  if (!original || original.recovery || receipt.planDigest !== c.hash(original) ||
      receipt.planDigest !== plan.recovery.previousSelectorDigest ||
      c.json({ ...original, expiresAt: plan.expiresAt, recovery: plan.recovery }) !== c.json(planBeforeRetry)) return false;
  const prior = await recoveryRelease({ plan, api, store, snapshot, oldHead: maintenance.head, historical: Boolean(retry) });
  return prior && (!retry || await triageRetryRelease({ plan, api, store, snapshot }));
}

async function readReplacementHandoff({ plan, store, api, snapshot, head, key: originalKey, pickupVariables, carried }) {
  if (pickupVariables && c.json(readHandoff(pickupVariables)) !== c.json(plan)) return null;
  const replacementHead = plan.replacement.head;
  const key = ix.routeKey({ event: "push", head: replacementHead, headBranch: "main" });
  const route = snapshot.state.nativeCI?.[key];
  const run = route?.attempts?.[1];
  if (route?.replacement?.originalKey !== originalKey || !ix.numericId(run?.runId) ||
      snapshot.state.sources["release:" + replacementHead] !== route.lifecycleId) return null;
  const grantId = ix.runnerGrantId(key, 1);
  const settlement = "settle-" + grantId;
  const [{ lifecycle }, accounted] = await Promise.all([
    store.load(route.lifecycleId, snapshot),
    mutationReceipt(store, snapshot, settlement, route.lifecycleId),
  ]);
  const grant = lifecycle.runnerBudget?.grants?.[grantId];
  if (!accounted || !grant || c.json(accounted.lifecycle.runnerBudget.grants[grantId]) !== c.json(grant))
    return null;
  if (carried) {
    if (!(await carriedReplacement({ plan, store, api, snapshot, head, route, settlement, pickupVariables }))) return null;
  } else {
    const authorization = await verifyReplacementReservation({ store, api, snapshot, route, lifecycle,
      settled: true, variables: pickupVariables });
    if (!authorization || c.hash(authorization.plan) !== c.hash(plan)) return null;
  }
  const terminal = await require("./ci-admission.cjs").readHistoricalSettledCI({
    api, store, snapshot, lifecycle, route, key, runId: run.runId, runAttempt: 1,
  });
  return terminal.ok && terminal.run.runId === run.runId && terminal.terminalDigest === grant.terminalDigest
    ? terminal : null;
}

function scopedLifecycles({ state }, plan, includeSuccessor = true) {
  if (!plan) return undefined;
  const primary = state.sources[source(plan.predecessor)];
  const successor = includeSuccessor ? state.sources[source(plan.successor)] : null;
  const releases = Object.values(state.nativeMerges ?? {}).filter(item => item.ticketId === primary && item.releaseSha)
    .map(item => state.sources["release:" + item.releaseSha]);
  if (plan.version === 2) {
    const route = state.nativeCI?.[ix.routeKey({ event: "push", head: plan.replacement.head, headBranch: "main" })];
    if (route?.replacement?.mutationId === replacementMutation(primary, Boolean(route.replacement.previousKey)))
      releases.push(route.lifecycleId);
  }
  return new Set([primary, successor, ...releases].filter(Boolean));
}

function scopeWitness({ plan, selector, tick, now }) {
  const expiresAt = Math.min(tick + PICKUP_WINDOW_MS, Date.parse(plan.expiresAt));
  return Number.isSafeInteger(tick) && Number.isSafeInteger(now) && now >= tick && now < expiresAt ?
    { selectorDigest: c.hash(selector), expiresAt: new Date(expiresAt).toISOString() } : null;
}

async function readPickupScopeWitness({ store, snapshot, head, runId, tick, witness, manualPilotIssue }) {
  if (snapshot.legacy || snapshot.state.stopped) return null;
  const expected = witness();
  if (!expected) return null;
  const funding = require("./supervision-funding.cjs");
  try {
    const [window, claim] = await Promise.all([
      funding.loadWindow(store, snapshot, tick),
      store.readJson("supervision-protection/" + tick + ".json", snapshot.ref),
    ]);
    if (!window || window.grant?.status !== "reserved" || window.grant.run?.runId !== runId ||
        window.grant.run.runAttempt !== 1 || claim?.version !== 1 || claim.tick !== tick ||
        claim.runId !== Number(runId) || claim.runAttempt !== 1 || claim.grantId !== funding.grantFor(tick) ||
        claim.head !== head || window.stamp.workflowSha !== claim.head ||
        (manualPilotIssue !== undefined && (window.stamp.manualPilotIssue !== manualPilotIssue ||
          claim.manualPilotIssue !== manualPilotIssue)) ||
        claim.stampDigest !== c.hash({ stamp: window.stamp, dispatchArmedAt: window.dispatchArmedAt }) ||
        claim.authorizationSource !== "github-rest" || claim.environment !== "factory-funded-supervision-pickup" ||
        c.json(claim.stagedScope) !== c.json(expected) || (await store.read()).ref !== snapshot.ref || !witness()) return null;
    return expected;
  } catch {
    return null;
  }
}

function readPickupWitness({ store, snapshot, env, plan, runId, tick }) {
  return readPickupScopeWitness({
    store, snapshot, head: env.GITHUB_WORKFLOW_SHA, runId, tick,
    witness: () => scopeWitness({ plan, selector: env.FACTORY_ORDINARY_PILOT_ISSUE, tick, now: store.now() }),
  });
}

module.exports = { readHandoff, readPredecessor, successorSelection, verifyHandoff,
  scopedLifecycles, scopeWitness, readPickupWitness, readPickupScopeWitness, stagedPrimaryCurrent, triageRunway, triageCeilingMs, handoffTriageRunway,
  checkFirstMainReplacementBudget, reserveFirstMainReplacement, readFirstMainReplacementReservation,
  verifyReplacementReservation,
  replacementMutationFor: (plan, ticketId) => replacementMutation(ticketId, plan.replacement?.reviewedBase === failedReplacement.head) };
