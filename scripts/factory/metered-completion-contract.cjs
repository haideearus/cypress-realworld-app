const c = require("./lifecycle-contract.cjs");
const { STAGE_WORKFLOW, validDispatch } = require("./stage-dispatch-contract.cjs");

const WORKFLOW = ".github/workflows/factory-metered-completion.yml";
const TIMEOUT_MINUTES = 2;
// GitHub allows cancellation cleanup, and reports job timestamps to seconds.
const CLEANUP_MS = 300999;
const companionId = (stageGrantId, attempt = 1) =>
  "completion:" + c.hash(attempt === 1 ? stageGrantId : [stageGrantId, attempt]);
const runName = (nonce) => "Factory completion " + nonce;

function validIndex(entry, lifecycleIndex) {
  return (
    c.exact(entry, [
      "lifecycleId",
      "stageGrantId",
      "grantId",
      "dispatch",
      ...(Object.hasOwn(entry ?? {}, "attempt") ? ["attempt"] : []),
    ]) &&
    (!Object.hasOwn(entry, "attempt") ||
      (Number.isSafeInteger(entry.attempt) && entry.attempt > 1)) &&
    Object.hasOwn(lifecycleIndex, entry.lifecycleId) &&
    c.stringMatch(c.MUTATION, entry.stageGrantId) &&
    entry.grantId === companionId(entry.stageGrantId, entry.attempt) &&
    (entry.dispatch === null || validDispatch(entry.dispatch))
  );
}

function receiverIdentity(identity, attempt = 1) {
  return { ...identity, workflowPath: WORKFLOW, requestKey: companionId(identity.requestKey, attempt) };
}

function trialGrantsMatch(grants) {
  const stages = Object.values(grants).filter(({ phase }) => phase === "triage");
  if (stages.some(({ identity }) => identity?.workflowPath !== STAGE_WORKFLOW)) return false;
  const companions = new Map(
    stages.map(({ identity }) => {
      const expected = receiverIdentity(identity);
      return [expected.requestKey, expected];
    })
  );
  return Object.entries(grants).every(
    ([key, grant]) =>
      grant.phase === "triage" ||
      (grant.phase === "completion" &&
        companions.has(key) &&
        c.json(grant.identity) === c.json(companions.get(key)) &&
        Object.keys(grant.tokenEvents ?? {}).length === 0 &&
        !grant.terminalModelJobIds?.length)
  );
}

function hasBounds(lifecycle) {
  const jobs = lifecycle.runnerBudget?.profile.jobs.completion;
  const first = jobs?.[0];
  return (
    jobs?.length === 1 &&
    first.key === "complete" &&
    first.timeoutMinutes === TIMEOUT_MINUTES &&
    first.cleanupMs >= CLEANUP_MS &&
    first.recordsTokens === false
  );
}

function verifyPairedClaim(snapshot, previous, lifecycle, intent) {
  const prior = previous.runnerBudget?.grants ?? {};
  const additions = Object.entries(lifecycle.runnerBudget?.grants ?? {}).filter(
    ([id, grant]) => grant.phase === "completion" && !Object.hasOwn(prior, id)
  );
  const claiming = !snapshot.state.stageIntent && intent?.lifecycleId === lifecycle.id;
  if (!additions.length && (!claiming || !lifecycle.runnerBudget?.profile.jobs.completion))
    return undefined;
  const stage = lifecycle.runnerBudget?.grants?.[intent?.grantId];
  const [id, grant] = additions[0] ?? [];
  if (
    !claiming ||
    snapshot.state.stopped ||
    snapshot.state.meteredCompletion ||
    !hasBounds(lifecycle) ||
    additions.length !== 1 ||
    !stage ||
    id !== companionId(intent.grantId) ||
    Object.hasOwn(prior, intent.grantId) ||
    stage.status !== "reserved" ||
    stage.run !== null ||
    grant.status !== "reserved" ||
    grant.run !== null ||
    c.json(grant.identity) !== c.json(receiverIdentity(stage.identity))
  )
    c.fail("Completion requires one paired stage reservation", "HOLD_COMPLETION_RESERVATION");
  return { lifecycleId: lifecycle.id, stageGrantId: intent.grantId, grantId: id, dispatch: null };
}

module.exports = {
  WORKFLOW,
  TIMEOUT_MINUTES,
  CLEANUP_MS,
  companionId,
  receiverIdentity,
  trialGrantsMatch,
  runName,
  validIndex,
  hasBounds,
  verifyPairedClaim,
};
