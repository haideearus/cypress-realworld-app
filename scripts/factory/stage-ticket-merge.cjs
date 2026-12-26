const { setTimeout: delay } = require("node:timers/promises");
const c = require("./lifecycle-contract.cjs");
const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
const {
  isFactoryPullForIssue,
  normalReviewPublicationMatches,
} = require("./factory-pr-identity.cjs");
const { ROOT } = require("./github.cjs");
const { AutomaticMerger } = require("./merge.cjs");
const { ticketCI, positive, routeKey, runnerGrantId } = require("./native-ci-index.cjs");
const { mainHead, verifiedSquash } = require("./native-ci-effects.cjs");
const { STAGE_WORKFLOW, boundStageFingerprint } = require("./stage-dispatch-contract.cjs");
const { createStageTransport } = require("./stage-transport.cjs");

const hold = (reason) => ({ ok: false, reason });
const actorId = String(FACTORY_APP_ID);
const appSlug = FACTORY_APP.slice(0, -"[bot]".length);
const allowed = (env) =>
  !env.FACTORY_OBSERVATION_TRIAL_POLICY &&
  env.FACTORY_ENABLED === "true" &&
  env.FACTORY_AUTOMATION_ENABLED === "true" &&
  env.FACTORY_AUTOMERGE_ENABLED === "true" &&
  env.GITHUB_ACTOR_ID === actorId &&
  env.FACTORY_GITHUB_APP_SLUG === appSlug;

async function readScope({ store, env, inputs, permission }) {
  const { lifecycleId, grantId, head, ownership } = permission;
  const snapshot = await store.read();
  if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
  const owner = snapshot.state.activeTickets[lifecycleId];
  if (
    !owner ||
    !ownership ||
    boundStageFingerprint(snapshot, lifecycleId) !== ownership ||
    grantId !== owner.grantId ||
    grantId !== inputs.grant_id ||
    owner.runId !== env.GITHUB_RUN_ID ||
    owner.runAttempt !== 1 ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    owner.dispatch?.actorId !== actorId
  )
    return hold("HOLD_STAGE_MERGE_OWNER");

  const { lifecycle } = await store.load(lifecycleId, snapshot);
  const grants = lifecycle.runnerBudget?.grants;
  const grant = grants?.[grantId];
  if (
    lifecycle.kind !== "ticket" ||
    lifecycle.legacy !== null ||
    !positive(lifecycle.issue) ||
    lifecycle.sourceKey !== `issue:${lifecycle.issue}` ||
    lifecycle.dependencyOrigin ||
    lifecycle.observationTrial ||
    lifecycle.head !== head ||
    lifecycle.phase !== "merge" ||
    lifecycle.status !== "running" ||
    grant?.phase !== "merge" ||
    grant.status !== "reserved" ||
    grant.run?.runId !== owner.runId ||
    grant.run.runAttempt !== owner.runAttempt ||
    grant.run.head !== head ||
    grant.run.workflowPath !== STAGE_WORKFLOW ||
    grant.run.workflowSha !== inputs.controller_sha ||
    grant.run.requestKey !== grantId ||
    !lifecycle.runnerBudget.profile.jobs["review-check"] ||
    Object.values(grants).some(({ status }) => status === "overrun")
  )
    return hold("HOLD_STAGE_MERGE_OWNER");

  const headBranch = `agent/factory-${lifecycle.issue}`;
  const route = snapshot.state.nativeCI?.[routeKey({ event: "pull_request", headBranch, head })];
  const pullRequest = route?.attempts?.[1]?.pullRequest;
  const repositoryId = owner.dispatch.repositoryId;
  if (
    !normalReviewPublicationMatches(lifecycle, route, snapshot.state) ||
    !positive(pullRequest) ||
    route.target.repositoryId !== repositoryId ||
    route.target.workflowSha !== inputs.controller_sha ||
    (route.publicationPull !== undefined && route.publicationPull !== pullRequest)
  )
    return hold("HOLD_STAGE_MERGE_PUBLICATION");
  return { ok: true, snapshot, lifecycle, owner, pullRequest, repositoryId };
}

async function observeMerge({ api, store, scope }) {
  const { snapshot, lifecycle, owner, pullRequest, repositoryId } = scope;
  const claim = snapshot.state.nativeMerges?.[pullRequest];
  if (
    claim?.ticketId !== lifecycle.id ||
    claim.head !== lifecycle.head ||
    claim.mergeGrantId !== owner.grantId ||
    claim.repositoryId !== repositoryId ||
    claim.actorId !== actorId ||
    claim.resolution !== null ||
    !c.stringMatch(c.SHA, claim.releaseSha)
  )
    return false;
  const head = claim.releaseSha;
  const key = routeKey({ event: "push", headBranch: "main", head });
  const route = snapshot.state.nativeCI?.[key];
  const releaseId = snapshot.state.sources[`release:${head}`];
  if (
    !releaseId ||
    route?.lifecycleId !== releaseId ||
    route.target.event !== "push" ||
    route.target.head !== head ||
    route.target.actorId !== actorId ||
    route.target.repositoryId !== repositoryId ||
    route.target.workflowSha !== head ||
    !ticketCI(route.target.workflowBlob)
  )
    return false;
  const { lifecycle: release } = await store.load(releaseId, snapshot);
  const ci = release.runnerBudget?.grants?.[runnerGrantId(key, 1)];
  if (
    release.kind !== "release" ||
    release.head !== head ||
    release.policyId !== claim.profileId ||
    ci?.runnerMs !== claim.runnerMs ||
    !["reserved", "settled"].includes(ci.status)
  )
    return false;
  const pull = await api.request("GET", ROOT + "/pulls/" + pullRequest);
  if (
    !isFactoryPullForIssue(pull, lifecycle.issue) ||
    !(await verifiedSquash({ api, ticket: lifecycle, pullRequest, item: claim, head, pull,
      workflowBlob: route.target.workflowBlob })) ||
    (await mainHead(api)) !== head
  )
    return false;
  const fresh = await store.read();
  return !fresh.legacy && !fresh.state.stopped && fresh.ref === snapshot.ref;
}

async function runMergeStage({
  store,
  api,
  writer,
  inputs,
  env,
  services,
  mode,
  transport = createStageTransport(),
  sleep = delay,
}) {
  if (!["merge-evidence", "merge", "observe-merge"].includes(mode))
    return hold("HOLD_STAGE_MERGE_MODE");
  const observing = mode === "observe-merge";
  if (env?.GITHUB_JOB !== (observing ? "observe" : "stage") || !allowed(env))
    return hold("HOLD_STAGE_MERGE_DISABLED");
  const authorize = () => transport.authorize({ store, api, inputs, env, services });
  try {
    let permission = await authorize();
    for (
      let tries = 0;
      !observing && tries < 4 && permission.reason === "HOLD_STAGE_BIND_PENDING";
      tries++
    ) {
      await sleep(2000);
      permission = await authorize();
    }
    if (!permission.ok) return permission;
    if (permission.phase !== "merge") return hold("HOLD_STAGE_PHASE_UNAVAILABLE");
    const scope = await readScope({ store, env, inputs, permission });
    if (!scope.ok) return scope;
    if (mode === "merge-evidence") return { ok: true };
    if (observing)
      return {
        ok: true,
        outcome: (await observeMerge({ api, store, scope })) ? "passed" : "failed",
      };
    if (!writer?.store?.writeEnabled || typeof writer.api?.request !== "function")
      return hold("HOLD_STAGE_MERGE_WRITER");

    const { owner, lifecycle, pullRequest, repositoryId } = scope;
    const sameScope = async () => {
      const current = await authorize();
      if (!current.ok || current.phase !== "merge") return false;
      const refreshed = await readScope({ store, env, inputs, permission: current });
      return (
        refreshed.ok &&
        refreshed.pullRequest === pullRequest &&
        c.json(refreshed.owner) === c.json(owner)
      );
    };
    const config = { enabled: true, automatic: true, autoMerge: true, appSlug };
    const context = { runId: owner.runId, runAttempt: owner.runAttempt };
    const result = await new AutomaticMerger(api, config, context).mergeLifecycle({
      store: writer.store,
      lifecycleId: lifecycle.id,
      pullRequest,
      repositoryId,
      actorId,
      stage: { grantId: owner.grantId, reauthorize: sameScope, api: writer.api },
    });
    // A held effect still reaches independent observation and terminal settlement.
    return {
      ok: true,
      outcome: result.ok ? "passed" : "failed",
      ...(result.reason ? { reason: result.reason } : {}),
    };
  } catch {
    return hold("HOLD_STAGE_MERGE_EVIDENCE");
  }
}

module.exports = { runMergeStage };
