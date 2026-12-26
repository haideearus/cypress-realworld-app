const { publicRepository, stageTag } = require("./stage-dispatch-contract.cjs");
const { setTimeout: delay } = require("node:timers/promises");

// Only pass side-effect-free reads of a *known* write. The caller must validate
// the last response as strictly as the first, even when the retry limit expires.
async function readAfterWrite(read, pending) {
  const waits = [400, 1200, 2400];
  for (let attempt = 0; ; attempt++) {
    let value;
    try {
      value = await read();
    } catch (error) {
      if (attempt === waits.length || ![404, 502, 503, 504].includes(error?.status)) throw error;
      await delay(waits[attempt]);
      continue;
    }
    if (attempt === waits.length || !pending(value)) return value;
    await delay(waits[attempt]);
  }
}

// GitHub can assign an ID before resolving the run-name or triggering actor.
// Missing metadata is a reason to wait, never evidence to bind a job.
function runPending(raw, { runId, mark, sha, title, workflowName, workflowPath }) {
  const tag = stageTag(sha);
  const created = Date.parse(raw?.created_at);
  if (
    raw?.id !== Number(runId) ||
    raw.run_attempt !== 1 ||
    raw.workflow_id !== Number(mark.workflowId) ||
    raw.event !== "workflow_dispatch" ||
    raw.head_sha !== sha ||
    (raw.head_branch != null && raw.head_branch !== tag) ||
    (raw.path != null && ![workflowPath, workflowPath + "@refs/tags/" + tag].includes(raw.path)) ||
    (raw.created_at != null &&
      (!Number.isFinite(created) ||
        created < Math.floor(Date.parse(mark.requestedAt) / 1000) * 1000)) ||
    [raw.actor, raw.triggering_actor].some(
      (actor) => actor != null && actor.id !== Number(mark.actorId)
    ) ||
    [raw.repository, raw.head_repository].some(
      (repo) => repo != null && !publicRepository(repo, mark.repositoryId)
    )
  )
    return false;
  const temporary =
    raw.display_title == null ||
    ["", workflowName, workflowPath, title.slice(0, -mark.nonce.length).trimEnd()].includes(
      raw.display_title
    );
  return (
    temporary ||
    (raw.display_title === title &&
      [
        raw.actor,
        raw.triggering_actor,
        raw.repository,
        raw.head_repository,
        raw.path,
        raw.head_branch,
        raw.created_at,
        raw.status,
      ].some((value) => value == null))
  );
}

module.exports = { readAfterWrite, runPending };
