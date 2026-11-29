const c = require("./lifecycle-contract.cjs");

const CI_WORKFLOW = ".github/workflows/factory-ci.yml";
// Bind the checked job bounds and runner classes to these exact workflow bytes.
const CI_WORKFLOW_BLOB = "3960bbc83f1a920407b291e6f8a6ca0c5cec2d6e";
// GitHub enforces cancellation five minutes after it starts. Include timestamp precision.
const CI_CLEANUP_MS = 300000 + 999;
const CI_TIMEOUTS = Object.freeze({ admission: 2, app: 30, discovery_image: 25, verify: 2 });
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
  for (const [key, record] of Object.entries(index)) {
    if (
      !c.exact(record, ["lifecycleId", "target", "attempts"]) ||
      !Object.hasOwn(lifecycles, record.lifecycleId) ||
      !validTarget(record.target) ||
      routeKey(record.target) !== key ||
      !c.record(record.attempts)
    )
      c.fail("Invalid native CI route");
    const attempts = Object.entries(record.attempts);
    const first = record.attempts["1"];
    for (const [attempt, binding] of attempts) {
      if (
        !numericId(attempt) ||
        Number(attempt) > 51 ||
        !validBinding(binding, record.target) ||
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
function assertIndexUpdate(previous, next, lifecycle) {
  for (const [key, record] of Object.entries(previous)) {
    const replacement = next[key];
    if (
      !replacement ||
      !same(record.target, replacement.target) ||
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
      ]) ||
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
        !["unsent", "rejected", "superseded"].includes(item.resolution.kind) ||
        (item.resolution.kind === "superseded"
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

function assertMergeUpdate(previous, next, lifecycle) {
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
  }
}
module.exports = {
  CI_WORKFLOW,
  CI_WORKFLOW_BLOB,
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
  assertMergeUpdate,
};
