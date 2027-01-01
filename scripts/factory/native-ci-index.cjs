const c = require("./lifecycle-contract.cjs");
const { FACTORY_APP_ID } = require("./discovery-contract.cjs");

const CI_WORKFLOW = ".github/workflows/factory-ci.yml";
// Bind the checked job bounds and runner classes to these exact workflow bytes.
const CI_WORKFLOW_BLOB = "61416a2324d2700501d5f8a1ad3f03fcdef76d39";
const CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB = "08a98bc4f9629be4313700e059fbcc360a87d834";
const COMBINED_CI_WORKFLOW_BLOB = "052438f144d3ac42225276a8aad44b0ee7fc7fe7";
const PICKUP_CI_WORKFLOW_BLOB = "f89bc596e04c88bceb030b57ecb1cbabbb9d01ae";
const SUCCESSOR_CI_WORKFLOW_BLOB = "29fa37da7e91bc5d3326c68f9c3bf2b8dde5d7e2";
const TRIAGE_RECOVERY_CI_WORKFLOW_BLOB = "591ebc6c138e25a705d137f121be8263de992005";
const DURABLE_APPROVAL_CI_WORKFLOW_BLOB = "037372bda3b5b41865e1438601f1b493c7424480";
const DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB = "89d7a872e333231f8999037fed877cabf99c7515";
const BUDGET_RELEASE_CI_WORKFLOW_BLOB = "991e965720c7d2e887a8b31f6174260afd5f5ccf";
const OWNER_PR_BOOTSTRAP_CI_WORKFLOW_BLOB = "ec0d2da2e3884a6dbc3a72687326703f6525036b";
const MANUAL_TRIAL_CI_WORKFLOW_BLOB = "33fa28699abff01dd793071fb12295931a6973e9";
const REGISTRY_RECOVERY_CI_WORKFLOW_BLOB = "2c072f20dc19468e0d8cc6ef1e2a3f78438bacec";
const REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB = "1e20979c04199e16b9cfb864707ad71d1399bc82";
const PILOT_RENEWAL_CI_WORKFLOW_BLOB = "9d860a30d22b383f24669b3467d69ea826ea2cb7";
const HANDOFF_CI_WORKFLOW_BLOB = "67bb416792cbbfce1480e745464c9f4e1e5fd88b";
const PREVIOUS_PUBLICATION_CI_WORKFLOW_BLOB = "d12acdeae11349c30a139bbc1e53d2291f9c640e";
const LIVE_BASE_CI_WORKFLOW_BLOB = "fe9fb62f1c616749ba61addc6f06f0b5db50f102";
const PUBLICATION_CI_WORKFLOW_BLOB = "76d9fcd11cdfc0ded5106532339fa2f4642e934a";
const VERDICT_CI_WORKFLOW_BLOB = "c867a49792002b9b97ead311767e6d5aba9547e2";
const RECEIPT_CI_BLOB = "3ff5bd161b9faa4104fda9d8fd172ef1d332dee4";
const CORRECTION_CI_BLOB = "768b7238c416d81af27ad40eacc57b226a3ea800";
const CLOSURE_CI_BLOB = "1abd4b788a93ec3fb5c93f8007caf7f6873ea225";
const BOUNDS_CI_BLOB = "7c461eb26785ef1688c2c9f58ee5a57ffc9e6cec";
const WEEKLY_CI_BLOB = "67def364e0869cab3ac12f10beb6e1a66d9eb87f";
const MEASURED_CI_BLOB = "7b699b924b3d1ae2c126f176d9763cd41fb54954";
const TERMINAL_CI_BLOB = "e444d6b55779e4544a5522a13c37563dc94c8ec1";
const PAGINATION_CI_BLOB = "a1a949f12fb6c29459ce26cdc6c202004b9d9134";
const HANDOFF_CI_455_BLOB = "87c6430fb989d672c96a5e65c2de507f23d9b1b6";
const RENEW_CI_WORKFLOW_BLOB = "e272aec9fdb8b3f1f99e1bcbeb831e615be805ef";
const REWORK_CI_WORKFLOW_BLOB = "bd9fefcc7f4c2b225da8f4daf934880afb8f1cb9";
const DURABLE_CI_WORKFLOW_BLOB = "0ce04313ec097957b1eed0ce1b7290290d30205d";
const RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB = "0d7870fe04eed482aa35585a92c1152e9223df1b";
const QUALIFICATION_CI_WORKFLOW_BLOB = "f9ff04d4933b5afeefacfacb109299c8e3eb9068";
const CHECKPOINT_CI_WORKFLOW_BLOB = "c46003783786a32e82ff311615956159d5ef373c";
const isManualTrialCI = (blob) =>
  blob === MANUAL_TRIAL_CI_WORKFLOW_BLOB || blob === REGISTRY_RECOVERY_CI_WORKFLOW_BLOB ||
  blob === REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB || blob === PILOT_RENEWAL_CI_WORKFLOW_BLOB ||
  blob === HANDOFF_CI_WORKFLOW_BLOB || blob === CHECKPOINT_CI_WORKFLOW_BLOB;
const isQualificationCI = blob => blob === QUALIFICATION_CI_WORKFLOW_BLOB ||
  blob === RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB || blob === DURABLE_CI_WORKFLOW_BLOB ||
  blob === PREVIOUS_PUBLICATION_CI_WORKFLOW_BLOB || blob === LIVE_BASE_CI_WORKFLOW_BLOB ||
  blob === PUBLICATION_CI_WORKFLOW_BLOB || blob === VERDICT_CI_WORKFLOW_BLOB || blob === REWORK_CI_WORKFLOW_BLOB ||
  blob === RENEW_CI_WORKFLOW_BLOB || blob === HANDOFF_CI_455_BLOB || blob === PAGINATION_CI_BLOB || blob === TERMINAL_CI_BLOB ||
  blob === MEASURED_CI_BLOB || blob === WEEKLY_CI_BLOB || blob === BOUNDS_CI_BLOB || blob === CLOSURE_CI_BLOB ||
  blob === RECEIPT_CI_BLOB || blob === CORRECTION_CI_BLOB;
const projectedCI = blob => isManualTrialCI(blob) || isQualificationCI(blob);
const ticketCI = blob => blob === CI_WORKFLOW_BLOB || isQualificationCI(blob);
// GitHub enforces cancellation five minutes after it starts. Include timestamp precision.
const CI_CLEANUP_MS = 300000 + 999;
const CI_TIMEOUTS = Object.freeze({ admission: 2, app: 30, discovery_image: 25, verify: 2 });
const COMBINED_CI_TIMEOUTS = Object.freeze({
  verify: CI_TIMEOUTS.admission + CI_TIMEOUTS.app + CI_TIMEOUTS.discovery_image,
});
const isCombinedCI = (blob) => projectedCI(blob) || [COMBINED_CI_WORKFLOW_BLOB, CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB,
  PICKUP_CI_WORKFLOW_BLOB, SUCCESSOR_CI_WORKFLOW_BLOB, TRIAGE_RECOVERY_CI_WORKFLOW_BLOB,
  DURABLE_APPROVAL_CI_WORKFLOW_BLOB, DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB,
  BUDGET_RELEASE_CI_WORKFLOW_BLOB, OWNER_PR_BOOTSTRAP_CI_WORKFLOW_BLOB].includes(blob);
function ciTimeouts(workflowBlob) {
  if (workflowBlob === CI_WORKFLOW_BLOB) return CI_TIMEOUTS;
  if (isCombinedCI(workflowBlob)) return COMBINED_CI_TIMEOUTS;
  return null;
}
const numeric = /^[1-9]\d*$/;
const numericId = (value) => c.stringMatch(numeric, value) && Number.isSafeInteger(Number(value));
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const same = (left, right) => c.json(left) === c.json(right);
const routeKey = ({ event, head, headBranch }) => c.hash({ event, head, headBranch });
function validTarget(v) {
  return (
    c.exact(v, [
      "event",
      "head",
      "headBranch",
      "pullRequest",
      "repositoryId",
      "actorId",
      "workflowSha",
      "workflowBlob",
    ]) &&
    c.stringMatch(c.SHA, v.head) &&
    c.stringMatch(c.SHA, v.workflowSha) &&
    c.stringMatch(c.SHA, v.workflowBlob) &&
    c.stringMatch(/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,199}$/, v.headBranch) &&
    !v.headBranch.includes("..") &&
    numericId(v.repositoryId) &&
    numericId(v.actorId) &&
    (v.event === "pull_request"
      ? v.headBranch !== "main" && (v.pullRequest === null || positive(v.pullRequest))
      : v.event === "push" && v.headBranch === "main" && v.pullRequest === null)
  );
}
function runnerGrantId(key, attempt) {
  return "native-ci:" + key + ":" + attempt;
}
function validBinding(v, target) {
  return (
    c.exact(v, ["runId", "workflowId", "triggeringActorId", "pullRequest"]) &&
    [v.runId, v.workflowId, v.triggeringActorId].every(numericId) &&
    (target.event === "push"
      ? v.pullRequest === null
      : positive(v.pullRequest) &&
        (target.pullRequest === null || target.pullRequest === v.pullRequest))
  );
}
function validateIndex(index, lifecycles) {
  if (!c.record(index)) c.fail("Invalid native CI index");
  const owners = new Map();
  const replacements = new Set();
  const corrections = new Set();
  for (const [key, record] of Object.entries(index)) {
    if (
      !c.exact(record, [
        "lifecycleId",
        "target",
        "attempts",
        ...(Object.hasOwn(record ?? {}, "publication") ? ["publication"] : []),
        ...(Object.hasOwn(record ?? {}, "publicationPull") ? ["publicationPull"] : []),
        ...(Object.hasOwn(record ?? {}, "initialReview") ? ["initialReview"] : []),
        ...(Object.hasOwn(record ?? {}, "reviewRetry") ? ["reviewRetry"] : []),
        ...(Object.hasOwn(record ?? {}, "correction") ? ["correction"] : []),
        ...(Object.hasOwn(record ?? {}, "replacement") ? ["replacement"] : []),
      ]) ||
      !Object.hasOwn(lifecycles, record.lifecycleId) ||
      !validTarget(record.target) ||
      routeKey(record.target) !== key ||
      !c.record(record.attempts) ||
      (Object.hasOwn(record, "publication") &&
        (!c.exact(record.publication, ["grantId", "base"]) ||
          record.target.event !== "pull_request" ||
          !c.stringMatch(c.MUTATION, record.publication.grantId) ||
          !c.stringMatch(c.SHA, record.publication.base) ||
          record.publication.base === record.target.head)) ||
      (Object.hasOwn(record, "publicationPull") &&
        (!record.publication ||
          !positive(record.publicationPull) ||
          (record.target.pullRequest !== null &&
            record.target.pullRequest !== record.publicationPull))) ||
      (Object.hasOwn(record, "initialReview") && !validInitialReview(record, key)) ||
      (Object.hasOwn(record, "reviewRetry") && !validReviewRetry(index, record, key)) ||
      (Object.hasOwn(record, "correction") &&
        (!require("./ordinary-recovery.cjs").validCorrection(index, record) ||
          corrections.has(record.lifecycleId))) ||
      (Object.hasOwn(record, "replacement") &&
        (!validFirstMainReplacement(index, record, key) ||
          replacements.has(record.replacement.previousKey ?? record.replacement.originalKey)))
    )
      c.fail("Invalid native CI route");
    if (record.replacement) replacements.add(record.replacement.previousKey ?? record.replacement.originalKey);
    if (record.correction) corrections.add(record.lifecycleId);
    const attempts = Object.entries(record.attempts);
    const first = record.attempts["1"];
    for (const [attempt, binding] of attempts) {
      if (
        !numericId(attempt) ||
        Number(attempt) > 51 ||
        !validBinding(binding, record.target) ||
        (record.publicationPull !== undefined && binding.pullRequest !== record.publicationPull) ||
        !first ||
        binding.runId !== first.runId ||
        binding.workflowId !== first.workflowId ||
        binding.pullRequest !== first.pullRequest ||
        (owners.has(binding.runId) && owners.get(binding.runId) !== key)
      )
        c.fail("Invalid or duplicate native CI run binding");
      owners.set(binding.runId, key);
    }
  }
}
function validFirstMainReplacement(index, record, key) {
  const replacement = record.replacement;
  const retry = Object.hasOwn(replacement ?? {}, "previousKey");
  if (!c.exact(replacement, retry ? ["originalKey", "mutationId", "previousKey"] : ["originalKey", "mutationId"]) ||
      !c.stringMatch(c.DIGEST, replacement.originalKey) ||
      !(retry ? /^first-main-retry:lc-[a-f0-9]{64}$/ : /^first-main-replacement:lc-[a-f0-9]{64}$/)
        .test(replacement.mutationId) ||
      replacement.originalKey === key) return false;
  const original = index[replacement.originalKey];
  if (retry) {
    const previous = index[replacement.previousKey];
    if (!c.stringMatch(c.DIGEST, replacement.previousKey) || replacement.previousKey === key ||
        !previous?.replacement || Object.hasOwn(previous.replacement, "previousKey") ||
        previous.replacement.originalKey !== replacement.originalKey || !c.exact(previous.attempts, ["1"]) ||
        previous.lifecycleId === record.lifecycleId ||
        previous.replacement.mutationId.replace(/^first-main-replacement:/, "first-main-retry:") !== replacement.mutationId)
      return false;
  }
  return record.target.event === "push" && isCombinedCI(record.target.workflowBlob) &&
    record.target.workflowSha === record.target.head &&
    !record.publication && !record.initialReview && !record.reviewRetry &&
    Object.keys(record.attempts).every(attempt => attempt === "1") &&
    original?.target.event === "push" && original.target.workflowBlob === CI_WORKFLOW_BLOB &&
    c.exact(original.attempts, ["1"]) && original.target.actorId === record.target.actorId &&
    original.target.repositoryId === record.target.repositoryId &&
    original.lifecycleId !== record.lifecycleId;
}
function validInitialReview(record, key) {
  const initial = require("./initial-review-check.cjs");
  return (
    record.publication &&
    c.exact(record.initialReview, ["grantId", "workflowBlob"]) &&
    record.initialReview.grantId === initial.grantIdFor(key) &&
    c.stringMatch(c.SHA, record.initialReview.workflowBlob)
  );
}
function validReviewRetry(index, record, key) {
  const retry = record.reviewRetry;
  if (!c.exact(retry, ["priorKey", "grantId", "patchDigest"]) ||
      !c.stringMatch(c.DIGEST, retry.priorKey) ||
      !c.stringMatch(c.MUTATION, retry.grantId) ||
      !c.stringMatch(c.DIGEST, retry.patchDigest) || retry.priorKey === key)
    return false;
  const prior = index[retry.priorKey];
  return prior?.target.event === "pull_request" &&
    prior.lifecycleId === record.lifecycleId &&
    prior.attempts[1]?.pullRequest === record.target.pullRequest &&
    prior.target.repositoryId === record.target.repositoryId &&
    prior.target.headBranch === record.target.headBranch &&
    prior.target.workflowSha !== record.target.workflowSha &&
    record.target.actorId === String(require("./wake-contract.cjs").OWNER_ID) &&
    record.target.event === "pull_request" && record.publication && record.initialReview &&
    same(prior.publication, record.publication);
}
function assertIndexUpdate(previous, next, lifecycle, { priorOwner, previousHead, reviewRetry, correction, firstMainReplacement }) {
  for (const [key, record] of Object.entries(previous)) {
    const replacement = next[key];
    if (
      !replacement ||
      !same(record.target, replacement.target) ||
      !same(record.publication, replacement.publication) ||
      !same(record.initialReview, replacement.initialReview) ||
      !same(record.reviewRetry, replacement.reviewRetry) ||
      !same(record.correction, replacement.correction) ||
      !same(record.replacement, replacement.replacement) ||
      record.publicationPull !== replacement.publicationPull ||
      record.lifecycleId !== replacement.lifecycleId ||
      (record.lifecycleId !== lifecycle.id && !same(record, replacement)) ||
      Object.entries(record.attempts).some(
        ([id, binding]) => !same(binding, replacement.attempts[id])
      )
    )
      c.fail("Native CI ownership and bindings are immutable");
  }
  for (const [key, record] of Object.entries(next)) {
    if (same(record, previous[key])) continue;
    const { target } = record;
    const grants = lifecycle.runnerBudget?.grants;
    if (
      record.lifecycleId !== lifecycle.id ||
      lifecycle.head !== target.head ||
      !grants ||
      (target.event === "push"
        ? lifecycle.sourceKey !== "release:" + target.head
        : lifecycle.kind !== "ticket")
    )
      c.fail("Native CI route must belong to the exact lifecycle and head");
    if (
      lifecycle.dependencyOrigin &&
      (!same(target, require("./dependency-stage.cjs").targetFor(lifecycle)) || record.publication)
    )
      c.fail("Dependency CI target must match the accepted proposal");
    if (!previous[key] && Object.hasOwn(record, "publicationPull"))
      c.fail("Verified publication requires its exact recovery receipt");
    if (!previous[key] && record.replacement &&
        (!same(record.replacement, firstMainReplacement) || Object.keys(record.attempts).length ||
          !validFirstMainReplacement(next, record, key)))
      c.fail("First-main replacement requires its exact reservation");
    if (!previous[key] && record.publication) {
      const { grantId, base } = record.publication;
      const code = grants[grantId];
      const validCode = code?.phase === "code" && code.status === "settled" && code.identity.head === base;
      const continuation = record.reviewRetry;
      if (record.correction) {
        const origin = previous[record.correction.priorKey];
        if (!same(correction, record.correction) || previousHead !== origin?.target.head ||
            record.correction.issue !== lifecycle.issue || !validCode || priorOwner ||
            lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci" ||
            Object.keys(record.attempts).length ||
            !require("./ordinary-recovery.cjs").validCorrection(previous, record) ||
            Object.values(previous).some(old => old.lifecycleId === lifecycle.id && old.correction))
          c.fail("Correction requires the original publication and a single protected reservation");
      } else if (continuation) {
        const failed = grants[continuation.grantId];
        if (
          !same(continuation, reviewRetry) ||
          !validReviewRetry(previous, record, key) ||
          !validCode || lifecycle.phase !== "ci" || lifecycle.status !== "waiting-ci" ||
          Object.keys(record.attempts).length ||
          lifecycle.normalReviewGrantId !== continuation.grantId ||
          failed?.phase !== "review" || failed.status !== "settled" ||
          failed.identity.head !== previous[continuation.priorKey].target.head ||
          Object.values(previous).some((route) =>
            route.lifecycleId === lifecycle.id && route.reviewRetry?.grantId === continuation.grantId)
        ) c.fail("Review continuation requires its exact protected reservation");
      } else if (
        !validCode ||
        lifecycle.phase !== "code" ||
        lifecycle.status !== "running" ||
        target.headBranch !== "agent/factory-" + lifecycle.issue ||
        previousHead !== base ||
        priorOwner?.grantId !== grantId ||
        Object.values(previous).some(
          (old) => old.lifecycleId === lifecycle.id && old.publication?.grantId === grantId
        ) ||
        code.run?.runId !== priorOwner.runId ||
        code.run.runAttempt !== priorOwner.runAttempt
      )
        c.fail("Publication must belong to the exact settled code attempt");
      const initial = require("./initial-review-check.cjs");
      const review = grants[initial.grantIdFor(key)];
      if (
        !validInitialReview(record, key) ||
        !initial.protectedWorkflow(record.initialReview.workflowBlob) ||
        !initial.hasJobBounds(lifecycle) ||
        review?.phase !== "review-check" ||
        review.status !== "reserved" ||
        review.run !== null ||
        !same(review.identity, initial.identityFor(target, key))
      )
        c.fail("Publication requires its pre-reserved initial review check");
    }
    for (const attempt of new Set(["1", ...Object.keys(record.attempts)])) {
      const grant = grants[runnerGrantId(key, attempt)];
      const binding = record.attempts[attempt];
      if (
        grant?.phase !== "ci" ||
        grant.identity.head !== target.head ||
        grant.identity.workflowPath !== CI_WORKFLOW ||
        grant.identity.workflowSha !== target.workflowSha ||
        (binding
          ? !grant.run ||
            grant.run.runId !== binding.runId ||
            grant.run.runAttempt !== Number(attempt)
          : grant.run !== null)
      )
        c.fail("Native CI route needs a matching runner grant");
    }
  }
}
function validateMergeIndex(state) {
  const merges = state.nativeMerges;
  if (!c.record(merges)) c.fail("Invalid merge CI reservation index");
  const releases = new Set();
  let pending = 0;
  for (const [pr, item] of Object.entries(merges)) {
    if (
      !numericId(pr) ||
      !c.exact(item, [
        "ticketId",
        "head",
        "base",
        "actorId",
        "repositoryId",
        "profileId",
        "runnerMs",
        "releaseSha",
        "resolution",
        ...(Object.hasOwn(item ?? {}, "mergeGrantId") ? ["mergeGrantId"] : []),
        ...(Object.hasOwn(item ?? {}, "ticketPolicyId") ? ["ticketPolicyId"] : []),
      ]) ||
      (Object.hasOwn(item, "mergeGrantId") && !c.stringMatch(c.MUTATION, item.mergeGrantId)) ||
      (Object.hasOwn(item, "ticketPolicyId") &&
        (!item.mergeGrantId || !c.stringMatch(c.DIGEST, item.ticketPolicyId))) ||
      !Object.hasOwn(state.lifecycleIndex, item.ticketId) ||
      !c.stringMatch(c.SHA, item.head) ||
      !c.stringMatch(c.SHA, item.base) ||
      item.head === item.base ||
      !numericId(item.actorId) ||
      !numericId(item.repositoryId) ||
      !c.stringMatch(c.DIGEST, item.profileId) ||
      !positive(item.runnerMs)
    )
      c.fail("Invalid merge CI reservation");
    if (item.resolution !== null) {
      if (
        item.releaseSha !== null ||
        !c.exact(item.resolution, ["kind", "sha", "evidenceDigest"]) ||
        !["unsent", "rejected", "superseded", "stopped"].includes(item.resolution.kind) ||
        (["superseded", "stopped"].includes(item.resolution.kind)
          ? !c.stringMatch(c.SHA, item.resolution.sha)
          : item.resolution.sha !== null) ||
        !c.stringMatch(c.DIGEST, item.resolution.evidenceDigest)
      )
        c.fail("Invalid closed merge CI reservation");
      continue;
    }
    if (item.releaseSha === null) {
      pending++;
      continue;
    }
    const source = "release:" + item.releaseSha;
    const registered =
      state.nativeCI?.[routeKey({ event: "push", headBranch: "main", head: item.releaseSha })];
    if (
      !c.stringMatch(c.SHA, item.releaseSha) ||
      releases.has(item.releaseSha) ||
      !registered ||
      state.sources[source] !== registered.lifecycleId ||
      registered.target.actorId !== item.actorId ||
      registered.target.repositoryId !== item.repositoryId
    )
      c.fail("Invalid merge CI release binding");
    releases.add(item.releaseSha);
  }
  if (pending > 1) c.fail("A previous squash merge requires reconciliation");
}

function requiresTicketFirstMain(ticket, item) {
  return (
    item.actorId === String(FACTORY_APP_ID) &&
    item.mergeGrantId !== undefined &&
    ticket.kind === "ticket" &&
    ticket.legacy === null &&
    ticket.sourceKey === "issue:" + ticket.issue &&
    !ticket.dependencyOrigin &&
    !ticket.observationTrial
  );
}

function protectedFirstMainReserve(ticket, item) {
  const reserve = ticket.runnerBudget?.profile?.firstMainReserveMs;
  return (
    requiresTicketFirstMain(ticket, item) &&
    c.stringMatch(c.DIGEST, item.ticketPolicyId) &&
    ticket.policyId === item.ticketPolicyId &&
    positive(reserve) &&
    positive(item.runnerMs) &&
    item.runnerMs <= reserve
  );
}

function protectedMergeOrigin(ticket, item) {
  const grants = ticket.runnerBudget?.grants;
  const merge = grants?.[item.mergeGrantId];
  return (
    ticket.kind === "ticket" &&
    ticket.id === item.ticketId &&
    ticket.head === item.head &&
    merge?.phase === "merge" &&
    ["reserved", "settled"].includes(merge.status) &&
    merge.identity.head === item.head &&
    merge.run?.head === item.head &&
    merge.run.requestKey === item.mergeGrantId &&
    (!(requiresTicketFirstMain(ticket, item) || item.ticketPolicyId !== undefined) ||
      protectedFirstMainReserve(ticket, item)) &&
    !Object.values(grants).some(({ status }) => status === "overrun")
  );
}

function assertMergeUpdate(previous, next, lifecycle, priorOwner) {
  if (!c.record(next)) c.fail("Invalid merge CI update");
  const changed = Object.keys(next).filter((key) => !same(next[key], previous[key]));
  if (changed.length !== 1 || Object.keys(previous).some((key) => !Object.hasOwn(next, key)))
    c.fail("Only one merge CI reservation can change");
  const key = changed[0];
  const old = previous[key];
  const current = next[key];
  if (old && current?.resolution !== null) {
    if (
      old.releaseSha !== null ||
      old.resolution !== null ||
      !same({ ...current, resolution: null }, old) ||
      lifecycle.id !== old.ticketId
    )
      c.fail("Merge CI reconciliation cannot replace an existing record");
    return;
  }
  if (old) {
    if (
      old.resolution !== null ||
      old.releaseSha !== null ||
      current?.releaseSha === null ||
      !same({ ...current, releaseSha: null }, old) ||
      lifecycle.sourceKey !== "release:" + current.releaseSha ||
      lifecycle.policyId !== old.profileId
    )
      c.fail("Merge CI reservation ownership is immutable");
    const route = routeKey({ event: "push", headBranch: "main", head: current.releaseSha });
    const grant = lifecycle.runnerBudget?.grants[runnerGrantId(route, 1)];
    if (grant?.runnerMs !== old.runnerMs) c.fail("Merge CI release grant differs from its reserve");
  } else if (
    current?.ticketId !== lifecycle.id ||
    lifecycle.kind !== "ticket" ||
    lifecycle.status !== "running" ||
    lifecycle.phase !== "merge" ||
    current.head !== lifecycle.head ||
    current.releaseSha !== null ||
    current.resolution !== null
  ) {
    c.fail("Merge CI reserve requires the running ticket at its reviewed head");
  } else if (priorOwner?.dispatch || Object.hasOwn(current, "mergeGrantId")) {
    const grant = lifecycle.runnerBudget?.grants[current.mergeGrantId];
    if (
      !priorOwner?.dispatch ||
      current.mergeGrantId !== priorOwner.grantId ||
      grant?.phase !== "merge" ||
      !["reserved", "settled"].includes(grant.status) ||
      grant.identity.head !== current.head ||
      grant.run?.runId !== priorOwner.runId ||
      grant.run.runAttempt !== priorOwner.runAttempt
    )
      c.fail("Merge CI reserve requires the exact protected merge attempt");
    if (requiresTicketFirstMain(lifecycle, current) || current.ticketPolicyId !== undefined) {
      if (
        !protectedFirstMainReserve(lifecycle, current) ||
        current.runnerMs >
          require("./resource-policy.cjs").available(lifecycle, "merge", { includeFirstMain: true }) ||
        Object.values(previous).some(
          (item) => item.ticketId === lifecycle.id && item.ticketPolicyId !== undefined &&
            !["unsent", "rejected"].includes(item.resolution?.kind)
        )
      )
        c.fail("Merge CI reserve requires unspent first-main capacity on the exact ticket");
    }
  }
}
module.exports = {
  CI_WORKFLOW,
  CI_WORKFLOW_BLOB,
  COMBINED_CI_WORKFLOW_BLOB,
  PICKUP_CI_WORKFLOW_BLOB,
  SUCCESSOR_CI_WORKFLOW_BLOB,
  TRIAGE_RECOVERY_CI_WORKFLOW_BLOB,
  DURABLE_APPROVAL_CI_WORKFLOW_BLOB,
  DURABLE_APPROVAL_RETRY_CI_WORKFLOW_BLOB,
  BUDGET_RELEASE_CI_WORKFLOW_BLOB,
  OWNER_PR_BOOTSTRAP_CI_WORKFLOW_BLOB,
  MANUAL_TRIAL_CI_WORKFLOW_BLOB,
  REGISTRY_RECOVERY_CI_WORKFLOW_BLOB,
  REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
  PILOT_RENEWAL_CI_WORKFLOW_BLOB,
  HANDOFF_CI_WORKFLOW_BLOB,
  QUALIFICATION_CI_WORKFLOW_BLOB,
  PREVIOUS_PUBLICATION_CI_WORKFLOW_BLOB, LIVE_BASE_CI_WORKFLOW_BLOB, PUBLICATION_CI_WORKFLOW_BLOB,
  VERDICT_CI_WORKFLOW_BLOB,
  PAGINATION_CI_BLOB,
  TERMINAL_CI_BLOB,
  MEASURED_CI_BLOB,
  WEEKLY_CI_BLOB,
  RECEIPT_CI_BLOB,
  CORRECTION_CI_BLOB,
  CLOSURE_CI_BLOB,
  BOUNDS_CI_BLOB,
  HANDOFF_CI_455_BLOB,
  RENEW_CI_WORKFLOW_BLOB,
  REWORK_CI_WORKFLOW_BLOB,
  DURABLE_CI_WORKFLOW_BLOB,
  RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB,
  isQualificationCI,
  CHECKPOINT_CI_WORKFLOW_BLOB,
  isManualTrialCI,
  projectedCI,
  ticketCI,
  CANCELLED_ACCOUNTING_CI_WORKFLOW_BLOB,
  isCombinedCI,
  ciTimeouts,
  CI_CLEANUP_MS,
  CI_TIMEOUTS,
  numericId,
  positive,
  routeKey,
  validTarget,
  runnerGrantId,
  validateIndex,
  assertIndexUpdate,
  validateMergeIndex,
  requiresTicketFirstMain,
  protectedFirstMainReserve,
  protectedMergeOrigin,
  assertMergeUpdate,
};
