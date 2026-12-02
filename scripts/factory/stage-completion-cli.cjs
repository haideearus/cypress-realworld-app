const c = require("./lifecycle-contract.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { GitHub } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { readJson, output } = require("./controller.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { completeOwnedStage } = require("./stage-completion.cjs");
const { reconcileStoppedStage } = require("./lifecycle-recovery.cjs");
const {
  STAGE_WORKFLOW,
  stageTag,
  validDispatch,
  publicRepository,
} = require("./stage-dispatch-contract.cjs");

const parentRef = "refs/heads/main";
const parentWorkflow =
  REPOSITORY + "/.github/workflows/factory-lifecycle-completion.yml@" + parentRef;
const hold = (reason) => ({ ok: false, reason });
const releasedGrants = new WeakMap();

function resultForWorkflow(result) {
  if (!result.ok) return result;
  const { lifecycle } = result;
  return {
    ok: true,
    lifecycleId: lifecycle.id,
    phase: lifecycle.phase,
    status: lifecycle.status,
    ...(lifecycle.status === "waiting-provider"
      ? {
          reason: lifecycle.reason,
          nextEligibleAt: lifecycle.nextEligibleAt,
          providerScope: lifecycle.providerWait.scope,
        }
      : lifecycle.stageFailure && lifecycle.reason
        ? { reason: lifecycle.reason, nextEligibleAt: lifecycle.nextEligibleAt }
        : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.reason === "OWNER_STOP" ? { interrupted: true } : {}),
  };
}

function terminalEvent(env, event) {
  const run = event?.workflow_run;
  const repoId = String(event?.repository?.id);
  const tag = stageTag(run?.head_sha);
  if (
    env.GITHUB_REPOSITORY !== REPOSITORY ||
    env.GITHUB_REF !== parentRef ||
    env.GITHUB_WORKFLOW_REF !== parentWorkflow ||
    env.GITHUB_EVENT_NAME !== "workflow_run" ||
    env.FACTORY_LIFECYCLE_MODE !== "runner-time" ||
    !c.stringMatch(c.SHA, env.GITHUB_WORKFLOW_SHA) ||
    env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA ||
    event?.action !== "completed" ||
    !publicRepository(event.repository, repoId) ||
    !Number.isSafeInteger(run?.id) ||
    run.id < 1 ||
    run.run_attempt !== 1 ||
    run.event !== "workflow_dispatch" ||
    !c.stringMatch(c.SHA, run.head_sha) ||
    run.head_branch !== tag ||
    ![STAGE_WORKFLOW, STAGE_WORKFLOW + "@refs/tags/" + tag].includes(run.path) ||
    !publicRepository(run.repository, repoId) ||
    !publicRepository(run.head_repository, repoId)
  )
    return null;
  return { run, repoId };
}

async function handleCompletion({
  store,
  api,
  env,
  event,
  transport = createStageTransport(),
  providerOutcome,
  checkpointProof,
  planResult,
}) {
  const source = terminalEvent(env, event);
  if (!source) return hold("HOLD_STAGE_EVENT_PROVENANCE");
  const { run, repoId } = source;
  try {
    const snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_STAGE_OWNER");
    if (snapshot.state.meteredCompletion) return hold("HOLD_COMPLETION_RESERVED_RECEIVER");
    const [bound] = Object.values(snapshot.state.activeTickets);
    let owner = bound;
    const recoverStopped = () =>
      reconcileStoppedStage({
        store,
        api,
        transport,
        runId: String(run.id),
        workflowSha: run.head_sha,
        repositoryId: repoId,
        planResult,
      });
    if (snapshot.state.stopped) {
      const recovered = await recoverStopped();
      // Other bound stages can still account exact terminal time without releasing ownership.
      if (
        !bound ||
        recovered.ok ||
        ![
          "HOLD_STAGE_RECOVERY_POLICY",
          "HOLD_STAGE_WORKFLOW_AUTHORITY",
          "HOLD_RUNNER_OVERRUN",
        ].includes(recovered.reason)
      )
        return resultForWorkflow(recovered);
    }
    if (!owner) {
      const pending = snapshot.state.stageIntent;
      if (!validDispatch(pending?.dispatch) || pending.dispatch.repositoryId !== repoId)
        return hold("HOLD_STAGE_OWNER");
      // The event is only a wake signal. The transport reads the exact attempt
      // and validates the write-ahead nonce, owner, workflow and tag before binding.
      const adopted = await transport.reconcile({
        store,
        api,
        grantId: pending.grantId,
        runId: String(run.id),
        requireTerminal: true,
      });
      if (adopted.reason === "FACTORY_STOPPED") return resultForWorkflow(await recoverStopped());
      if (!adopted.ok) return adopted;
      owner = adopted.owner;
    }
    if (
      !validDispatch(owner?.dispatch) ||
      owner.dispatch.repositoryId !== repoId ||
      owner.runId !== String(run.id) ||
      owner.runAttempt !== run.run_attempt
    )
      return hold("HOLD_STAGE_OWNER");
    const result = await completeOwnedStage({
      store,
      api,
      owner,
      transport,
      providerOutcome,
      checkpointProof,
      planResult,
    });
    if (result.reason === "FACTORY_STOPPED" && !snapshot.state.stopped) {
      const stopped = await recoverStopped();
      if (stopped.reason !== "HOLD_STAGE_RECOVERY_POLICY") return resultForWorkflow(stopped);
    }
    const response = resultForWorkflow(result);
    if (response.ok && !response.interrupted && response.lifecycleId === owner.lifecycleId)
      releasedGrants.set(response, owner.grantId);
    return response;
  } catch {
    return hold("HOLD_STAGE_EVIDENCE_UNAVAILABLE");
  }
}
async function main(
  env = process.env,
  {
    makeApi = (token) => new GitHub({ token, retryReads: true }),
    makeStore = (api) => new LifecycleStore(api, { writeEnabled: true }),
    transport,
  } = {}
) {
  let event;
  try {
    event = readJson(env.GITHUB_EVENT_PATH, 2000000);
  } catch {
    throw Error("HOLD_STAGE_EVENT_UNAVAILABLE");
  }
  const api = makeApi(env.GITHUB_TOKEN);
  const store = makeStore(api);
  let planResult;
  if (env.FACTORY_WEEKLY_PLAN_RESULT_PATH) {
    try {
      planResult = readJson(env.FACTORY_WEEKLY_PLAN_RESULT_PATH, 45000);
    } catch {
      planResult = null;
    }
  }
  const result = await handleCompletion({ store, api, env, event, planResult, transport });
  const grantId = releasedGrants.get(result);
  output(
    {
      completed: result.ok && !result.interrupted && result.status !== "waiting-provider",
      interrupted: Boolean(result.interrupted),
      reason: result.reason,
      phase: result.phase,
      status: result.status,
      nextEligibleAt: result.nextEligibleAt,
      providerScope: result.providerScope,
      released: Boolean(grantId),
      lifecycleId: grantId ? result.lifecycleId : undefined,
      grantId,
    },
    env
  );
  if (!result.ok) process.stdout.write(result.reason + "\n");
  return result;
}
if (require.main === module)
  main().catch(() => {
    console.error("Protected stage completion held");
    process.exitCode = 1;
  });
module.exports = { handleCompletion, main, terminalEvent };
