const c = require("./lifecycle-contract.cjs");
const { REPOSITORY } = require("./policy.cjs");

const STAGE_WORKFLOW = ".github/workflows/factory-lifecycle-stage.yml";
const activeStatuses = ["queued", "in_progress", "waiting", "pending", "requested"];
const numericId = (value) =>
  typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const runTitle = (nonce) => "Factory stage " + nonce;
const stageTag = (sha) => "factory-stage-" + sha;

function validDispatch(mark) {
  if (
    !c.exact(mark, [
      "workflowId",
      "repositoryId",
      "actorId",
      "workflowBlob",
      "nonce",
      "requestedAt",
    ]) ||
    ![mark.workflowId, mark.repositoryId, mark.actorId].every(numericId) ||
    !c.stringMatch(c.SHA, mark.workflowBlob) ||
    !c.stringMatch(c.DIGEST, mark.nonce) ||
    typeof mark.requestedAt !== "string" ||
    !Number.isFinite(Date.parse(mark.requestedAt))
  )
    return false;
  return new Date(mark.requestedAt).toISOString() === mark.requestedAt;
}

function publicRepository(repo, id) {
  return (
    typeof repo?.full_name === "string" &&
    repo.full_name.toLowerCase() === REPOSITORY.toLowerCase() &&
    repo.private === false &&
    Number.isSafeInteger(repo.id) &&
    String(repo.id) === id
  );
}

function matchesStageRun(raw, run, mark, { terminal = false } = {}) {
  const created = Date.parse(raw?.created_at);
  const tag = stageTag(run.workflowSha);
  return (
    validDispatch(mark) &&
    run.workflowPath === STAGE_WORKFLOW &&
    run.runAttempt === 1 &&
    numericId(run.runId) &&
    raw?.run_attempt === 1 &&
    raw.id === Number(run.runId) &&
    raw.workflow_id === Number(mark.workflowId) &&
    [STAGE_WORKFLOW, STAGE_WORKFLOW + "@refs/tags/" + tag].includes(raw.path) &&
    raw.event === "workflow_dispatch" &&
    raw.head_branch === tag &&
    raw.head_sha === run.workflowSha &&
    publicRepository(raw.repository, mark.repositoryId) &&
    publicRepository(raw.head_repository, mark.repositoryId) &&
    raw.actor?.id === Number(mark.actorId) &&
    raw.triggering_actor?.id === Number(mark.actorId) &&
    raw.display_title === runTitle(mark.nonce) &&
    Number.isFinite(created) &&
    created >= Math.floor(Date.parse(mark.requestedAt) / 1000) * 1000 &&
    (terminal ? raw.status === "completed" : [...activeStatuses, "completed"].includes(raw.status))
  );
}

// The protected slot and exact root are immutable for reads of this stage.
// Admission of another root can advance the branch without changing this proof.
function boundStageFingerprint(snapshot, lifecycleId) {
  if (snapshot.legacy) return null;
  const owner = snapshot.state.activeTickets[lifecycleId];
  const root = snapshot.state.lifecycleIndex[lifecycleId];
  return owner && root ? c.hash({ owner, root }) : null;
}

function matchesPendingStage(snapshot, intent, lifecycleDigest) {
  return (
    !snapshot.legacy &&
    snapshot.state.lifecycleIndex[intent.lifecycleId]?.digest === lifecycleDigest &&
    c.json(snapshot.state.stageIntent) === c.json(intent)
  );
}

module.exports = {
  STAGE_WORKFLOW,
  stageTag,
  runTitle,
  numericId,
  validDispatch,
  matchesStageRun,
  publicRepository,
  boundStageFingerprint,
  matchesPendingStage,
};
