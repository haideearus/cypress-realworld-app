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
};
