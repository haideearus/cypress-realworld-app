const c = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const { releaseSlot } = require("./lifecycle-engine.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { routeKey, runnerGrantId, ticketCI } = require("./native-ci-index.cjs");
const { drillIssueReason } = require("./controller.cjs");
const { acceptedTicketIssue } = require("./feature-origin.cjs");
const { matchesPublishedPullAuthor } = require("./factory-pr-identity.cjs");
const recoveredEffects = new WeakMap();
const stageFailures = new WeakMap();
function readRecoveredEffect(proof, store) {
  const observed = recoveredEffects.get(proof);
  return observed && observed.store === store ? structuredClone(observed.data) : null;
}

function readStageFailure(proof, store) {
  const observed = stageFailures.get(proof);
  return observed && observed.store === store ? structuredClone(observed.data) : null;
}

const hold = (reason) => ({ ok: false, reason });
const same = (a, b) => c.json(a) === c.json(b);
const read = (api, path) => api.request("GET", ROOT + path);
const digest = (value) => ({
  ok: true,
  effectDigest: c.hash(value),
  retrySafe: ["no-publication", "no-merge-intent", "read-only"].includes(value.kind),
});

async function recordStageTiming({ store, owner, evidence, expectedRef }) {
  const snapshot = await store.read();
  if (snapshot.legacy || !same(snapshot.state.activeTickets[owner.lifecycleId], owner))
    return hold("HOLD_STAGE_OWNER");
  if (snapshot.ref !== expectedRef) return hold("HOLD_STAGE_CHANGED");
  const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
  const grant = lifecycle.runnerBudget?.grants[owner.grantId];
  if (
    grant?.phase !== lifecycle.phase ||
    grant.run?.runId !== owner.runId ||
    grant.run.runAttempt !== owner.runAttempt
  )
    return hold("HOLD_STAGE_TERMINAL");
  const settlement = resource.settleGrant({
    lifecycle,
    grantId: owner.grantId,
    terminalEvidence: evidence,
  });
  if (!settlement.replayed && settlement.lifecycle !== lifecycle) {
    const saved = await store.mutateLifecycle(
      {
        expectedRef: snapshot.ref,
        id: lifecycle.id,
        mutationId: "stage-timing:" + c.hash(owner.grantId),
      },
      () => ({ lifecycle: settlement.lifecycle })
    );
    if (saved.replayed) return hold("HOLD_STAGE_CHANGED");
    if (settlement.settled) return { ok: true, ref: saved.ref };
  } else if (settlement.settled) {
    return { ok: true, ref: snapshot.ref };
  }
  return hold(settlement.reason || "HOLD_STAGE_TERMINAL");
}

async function recordCodeUsage({ store, owner, observed, snapshot }) {
  const proof = require("./stage-transport.cjs").readCodeProof(observed.codeProof, store);
  if (
    !proof ||
    proof.ref !== observed.ref ||
    !same(proof.owner, owner) ||
    !same(proof.evidence, observed.evidence)
  )
    return hold("HOLD_ORDINARY_CODE_RESULT");
  const { lifecycle } = await store.load(owner.lifecycleId, snapshot);
  const metered = resource.recordTokenReceipts({
    lifecycle,
    grantId: owner.grantId,
    receipts: proof.result.receipts,
  });
  if (!resource.hasReportedModelUsage(metered.runnerBudget.grants[owner.grantId]))
    return hold("HOLD_ORDINARY_CODE_USAGE");
  if (same(lifecycle, metered)) return { ok: true, snapshot, lifecycle, proof };
  const saved = await store.mutateLifecycle(
    {
      expectedRef: snapshot.ref,
      id: lifecycle.id,
      mutationId: "stage-code-tokens:" + c.hash(owner.grantId),
    },
    () => ({ lifecycle: metered })
  );
  const current = await store.read();
  return !saved.replayed && current.ref === saved.ref && !current.state.stopped
    ? { ok: true, snapshot: current, lifecycle: metered, proof }
    : hold("HOLD_STAGE_CHANGED");
}

async function verifyPublication({ api, store, state, lifecycle, grant, owner, observed }) {
  const recovery = observed.outcome === "failed";
  const reason = recovery ? "SIDE_EFFECT_UNCERTAIN" : "HOLD_STAGE_PUBLICATION_EVIDENCE";
  if (lifecycle.head === grant.identity.head) {
    if (
      recovery &&
      !Object.values(state.nativeCI || {}).some(
        (route) =>
          route.lifecycleId === lifecycle.id && route.publication?.grantId === owner.grantId
      )
    )
      return digest({ kind: "no-publication", head: lifecycle.head });
    return hold(reason);
  }
  if (observed.outcome !== "passed" && !recovery) return hold(reason);
  const branch = "agent/factory-" + lifecycle.issue;
  const key = routeKey({ event: "pull_request", head: lifecycle.head, headBranch: branch });
  const route = state.nativeCI?.[key];
  if (route?.lifecycleId !== lifecycle.id) return hold(reason);
  const expectedOrigin = { grantId: owner.grantId, base: grant.identity.head };
  if (
    (route.publication && !same(route.publication, expectedOrigin)) ||
    (recovery &&
      (!same(route.publication, expectedOrigin) ||
        observed.runConclusion !== "success" ||
        !["reserved", "settled"].includes(
          lifecycle.runnerBudget.grants[runnerGrantId(key, 1)]?.status
        ) ||
        !observed.evidence.jobs.every(({ conclusion }) => conclusion === "success")))
  )
    return hold(reason);
  const { actorId, repositoryId } = route.target;
  const pullRequest =
    route.publicationPull ?? route.attempts["1"]?.pullRequest ?? route.target.pullRequest;
  const refPath = "/git/ref/heads/" + branch;
  const [ref, commit, payload] = await Promise.all([
    read(api, refPath),
    read(api, "/git/commits/" + lifecycle.head),
    pullRequest === null
      ? read(
          api,
          "/pulls?state=open&head=" +
            encodeURIComponent(REPOSITORY.split("/")[0] + ":" + branch) +
            "&base=main&per_page=2"
        )
      : read(api, "/pulls/" + pullRequest).then((pr) => [pr]),
  ]).catch((error) => {
    if (!recovery) throw error;
    return [];
  });
  const pr = payload?.[0];
  if (
    !Array.isArray(payload) ||
    payload.length !== 1 ||
    ref?.ref !== "refs/heads/" + branch ||
    ref.object?.sha !== lifecycle.head ||
    commit?.sha !== lifecycle.head ||
    !require("./publication-recovery.cjs").matchesParents({
      state, lifecycle, route, pr, base: grant.identity.head, parents: commit.parents,
    }) ||
    !Number.isSafeInteger(pr?.number) ||
    pr.number < 1 ||
    (pullRequest !== null && pr.number !== pullRequest) ||
    pr.state !== "open" ||
    pr.draft !== false ||
    pr.head?.ref !== branch ||
    pr.head.sha !== lifecycle.head ||
    !publicRepository(pr.head.repo, repositoryId) ||
    pr.base?.ref !== "main" ||
    !publicRepository(pr.base.repo, repositoryId) ||
    !matchesPublishedPullAuthor(pr, route, lifecycle, state)
  )
    return hold(reason);
  if (pr.user.id !== Number(actorId)) {
    const main = await read(api, "/branches/main");
    if (
      main?.name !== "main" ||
      main.protected !== true ||
      main.commit?.sha !== route.target.workflowSha
    )
      return hold(reason);
  }
  if (recovery) {
    const issue = await read(api, "/issues/" + lifecycle.issue).catch(() => null);
    if (!(await acceptedTicketIssue({ api, store, lifecycle, issue }))) return hold(reason);
  }
  return {
    ...(recovery
      ? {
          recovery: { disposition: "publication-recovered", routeKey: key, pullRequest: pr.number },
        }
      : {}),
    ...digest({
      kind: recovery ? "publication-recovered" : "published",
      routeKey: key,
      pullRequest: pr.number,
      branch,
      head: lifecycle.head,
    }),
  };
}

async function verifyMerge({ api, store, snapshot, lifecycle, owner, observed }) {
  const { state } = snapshot;
  const { outcome } = observed;
  const recovering = outcome === "failed";
  const matches = Object.entries(state.nativeMerges || {}).filter(
    ([, effect]) => effect.ticketId === lifecycle.id && effect.head === lifecycle.head
  );
  if (recovering && matches.length === 0)
    return digest({ kind: "no-merge-intent", head: lifecycle.head });
  const reason = recovering ? "SIDE_EFFECT_UNCERTAIN" : "HOLD_STAGE_MERGE_EVIDENCE";
  if (matches.length !== 1) return hold(reason);
  const [number, intent] = matches[0];
  const pullRequest = Number(number);
  const pull = await read(api, "/pulls/" + number).catch(() => null);
  if (
    pull?.number !== pullRequest ||
    pull.head?.sha !== lifecycle.head ||
    pull.head.ref !== "agent/factory-" + lifecycle.issue ||
    !publicRepository(pull.head.repo, intent.repositoryId) ||
    pull.base?.ref !== "main" ||
    !publicRepository(pull.base.repo, intent.repositoryId)
  )
    return hold(reason);
  if (intent.mergeGrantId !== undefined && intent.mergeGrantId !== owner.grantId)
    return hold(reason);
  if (
    recovering &&
    pull.merged === false &&
    intent.releaseSha === null &&
    ["unsent", "rejected"].includes(intent.resolution?.kind)
  )
    return digest({
      kind: "merge-closed",
      pullRequest: number,
      head: lifecycle.head,
      resolution: intent.resolution,
    });
  if (intent.resolution?.kind === "superseded") return hold("HOLD_CI_RELEASE_SUPERSEDED");
  const releaseSha = pull.merge_commit_sha;
  if (
    (outcome !== "passed" && !recovering) ||
    intent.resolution !== null ||
    pull.merged !== true ||
    pull.merged_by?.id !== Number(intent.actorId) ||
    !c.stringMatch(c.SHA, releaseSha) ||
    (intent.releaseSha !== null && intent.releaseSha !== releaseSha)
  )
    return hold(reason);

  // Existing positive observations may finish previously bound releases.
  // Discovery of a lost effect requires the current protected attempt.
  if (recovering || intent.releaseSha === null) {
    if (
      intent.mergeGrantId !== owner.grantId ||
      observed.runConclusion !== "success" ||
      !observed.evidence.jobs.every(({ conclusion }) => conclusion === "success")
    )
      return hold(reason);
    const issue = await read(api, "/issues/" + lifecycle.issue).catch(() => null);
    if (!(await acceptedTicketIssue({ api, store, lifecycle, issue }))) return hold(reason);

    const effects = require("./native-ci-effects.cjs");
    if (intent.releaseSha === null) {
      const result = await effects.materializeSquashCI({
        store,
        api,
        head: releaseSha,
        actorId: intent.actorId,
        expectedMerge: { pullRequest, ticketId: lifecycle.id, mergeGrantId: owner.grantId },
      });
      if (result.ok || result.reason === "HOLD_CI_LEDGER_CHANGED")
        return hold("HOLD_STAGE_CHANGED");
      if (result.reason === "HOLD_CI_RELEASE_STOPPED") return hold("FACTORY_STOPPED");
      if (result.reason === "HOLD_CI_RELEASE_SUPERSEDED") return result;
      return hold(reason);
    }
    const key = routeKey({ event: "push", headBranch: "main", head: releaseSha });
    const route = state.nativeCI?.[key];
    if (
      !ticketCI(route?.target.workflowBlob) ||
      !(await effects.verifiedSquash({
        workflowBlob: route.target.workflowBlob,
        api,
        ticket: lifecycle,
        pullRequest,
        item: intent,
        head: releaseSha,
        pull,
      })) ||
      (await effects.mainHead(api)) !== releaseSha
    )
      return hold(reason);

    const releaseId = state.sources["release:" + releaseSha];
    if (
      !releaseId ||
      route?.lifecycleId !== releaseId ||
      route.target.actorId !== intent.actorId ||
      route.target.repositoryId !== intent.repositoryId ||
      route.target.workflowSha !== releaseSha
    )
      return hold(reason);
    const { lifecycle: release } = await store.load(releaseId, snapshot);
    const grant = release.runnerBudget?.grants[runnerGrantId(key, 1)];
    if (
      release.head !== releaseSha ||
      release.policyId !== intent.profileId ||
      grant?.runnerMs !== intent.runnerMs ||
      !["reserved", "settled"].includes(grant.status)
    )
      return hold(reason);
  }
  if (!state.sources["release:" + releaseSha]) return hold(reason);
  return {
    ...digest({
      kind: recovering ? "merge-recovered" : "merged",
      pullRequest,
      head: lifecycle.head,
      release: releaseSha,
    }),
    ...(recovering
      ? { recovery: { disposition: "merge-recovered", pullRequest, releaseSha } }
      : {}),
  };
}

async function effectEvidence({ api, store, snapshot, lifecycle, grant, owner, observed }) {
  if (lifecycle.phase === "code")
    return verifyPublication({
      api,
      store,
      state: snapshot.state,
      lifecycle,
      grant,
      owner,
      observed,
    });
  if (lifecycle.phase === "merge")
    return verifyMerge({ api, store, snapshot, lifecycle, owner, observed });
  if (lifecycle.dependencyOrigin && lifecycle.phase === "review")
    return hold("HOLD_DEPENDENCY_REVIEW_RESULT");
  if (
    require("./normal-review-context.cjs").normalReviewRoute(snapshot.state, lifecycle) &&
    observed.outcome !== "failed"
  )
    return hold("HOLD_NORMAL_REVIEW_RESULT");
  const readOnly = ["triage", "review"].includes(lifecycle.phase);
  if (readOnly && lifecycle.head === grant.identity.head)
    return digest({ kind: "read-only", phase: lifecycle.phase, head: lifecycle.head });
  return hold("HOLD_STAGE_EFFECT_POLICY");
}

async function retrySourceCurrent(api, store, lifecycle) {
  if (lifecycle.kind === "plan") {
    const { weeklyMainMatches, currentPlanWeek } = require("./feature-contract.cjs");
    const matches = await weeklyMainMatches(api, lifecycle.head);
    return matches === null ? null : matches && currentPlanWeek(lifecycle.sourceKey, store.now());
  }
  if (lifecycle.kind !== "ticket") return null;
  const issue = await read(api, "/issues/" + lifecycle.issue).catch(() => null);
  if (
    issue?.number !== lifecycle.issue ||
    !["open", "closed"].includes(issue.state) ||
    typeof issue.title !== "string" ||
    (typeof issue.body !== "string" && issue.body !== null) ||
    typeof issue.user?.login !== "string" ||
    !Array.isArray(issue.labels) ||
    issue.labels.some((label) => typeof label?.name !== "string")
  )
    return null;
  return (
    (await acceptedTicketIssue({ api, store, lifecycle, issue, readyOwner: true })) &&
    !(await drillIssueReason(api, issue))
  );
}

async function completeOnce({
  store,
  api,
  owner,
  transport,
  providerOutcome,
  checkpointProof,
  planResult,
  codePublisher,
}) {
  try {
    const observed = await transport.readOutcome({ store, api, owner, planResult });
    if (!observed.evidence) return observed;
    let resultReason = observed.weeklyResultReason ?? observed.functionalResultReason;
    if (observed.weeklyProof) {
      const weekly = await store.settleWeeklyPlan(observed.weeklyProof);
      if (weekly.ok || weekly.reason === "HOLD_STAGE_CHANGED") return weekly;
      resultReason = weekly.reason;
    }
    if (observed.functionalProof) {
      const functional = await store.settleFunctionalDiscovery(observed.functionalProof);
      if (functional.ok || functional.reason === "HOLD_STAGE_CHANGED") return functional;
      resultReason = functional.reason;
    }
    if (observed.dependencyProof) {
      const review = await store.settleDependencyReview(observed.dependencyProof);
      if (review.ok || review.reason === "HOLD_STAGE_CHANGED") return review;
      resultReason = review.reason;
    }
    if (observed.normalReviewProof)
      return await store.settleNormalReview(observed.normalReviewProof);
    if (observed.codeWaitProof)
      return await store.settleOrdinaryCodeWait(observed.codeWaitProof);
    if (observed.codeTimeoutProof)
      return await store.settleOrdinaryCodeTimeout(observed.codeTimeoutProof);
    if (observed.codeWithheldProof)
      return await store.settleOrdinaryCodeWithheld(observed.codeWithheldProof);
    const timing = await recordStageTiming({
      store,
      owner,
      evidence: observed.evidence,
      expectedRef: observed.ref,
    });
    if (!timing.ok) return timing;
    let snapshot = await store.read();
    if (snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (!observed.ok) return hold(observed.reason);
    if (resultReason) return hold(resultReason);
    if (
      snapshot.ref !== timing.ref ||
      !same(snapshot.state.activeTickets[owner.lifecycleId], owner)
    )
      return hold("HOLD_STAGE_CHANGED");
    let { lifecycle } = await store.load(owner.lifecycleId, snapshot);
    if (lifecycle.phase === "code" && observed.codeProof) {
      const metered = await recordCodeUsage({ store, owner, observed, snapshot });
      if (!metered.ok) return metered;
      ({ snapshot, lifecycle } = metered);
      if (lifecycle.head === metered.proof.result.bundle.base) {
        if (!codePublisher) return hold("HOLD_ORDINARY_CODE_PUBLISHER");
        const published = await codePublisher.publishLifecycle({
          store,
          lifecycleId: lifecycle.id,
          codeGrantId: owner.grantId,
          bundle: metered.proof.result.bundle,
          repositoryId: owner.dispatch.repositoryId,
          actorId: owner.dispatch.actorId,
          codeProof: observed.codeProof,
        });
        if (!published.ok) return published;
        snapshot = await store.read();
        if (
          snapshot.legacy ||
          snapshot.state.stopped ||
          !same(snapshot.state.activeTickets[owner.lifecycleId], owner)
        )
          return hold("HOLD_STAGE_CHANGED");
        ({ lifecycle } = await store.load(owner.lifecycleId, snapshot));
      }
    }
    const grant = lifecycle.runnerBudget.grants[owner.grantId];
    const effect = await effectEvidence({
      api,
      store,
      snapshot,
      lifecycle,
      grant,
      owner,
      observed,
    });
    if (!effect.ok) return effect;
    let effectRecovery;
    if (effect.recovery) {
      if (providerOutcome !== undefined || checkpointProof !== undefined)
        return hold("SIDE_EFFECT_UNCERTAIN");
      effectRecovery = Object.freeze({});
      recoveredEffects.set(effectRecovery, {
        store,
        data: {
          stateRef: snapshot.ref,
          lifecycleId: lifecycle.id,
          grantId: owner.grantId,
          head: lifecycle.head,
          ...effect.recovery,
          effectDigest: effect.effectDigest,
          outcomeDigest: observed.outcomeDigest,
        },
      });
    }
    let failureProof;
    if (
      observed.failure &&
      effect.retrySafe &&
      providerOutcome === undefined &&
      checkpointProof === undefined
    ) {
      const sourceCurrent = await retrySourceCurrent(api, store, lifecycle);
      if (sourceCurrent !== null) {
        failureProof = Object.freeze({});
        stageFailures.set(failureProof, {
          store,
          data: {
            stateRef: snapshot.ref,
            lifecycleId: lifecycle.id,
            grantId: owner.grantId,
            sourceCurrent,
            failure: observed.failure,
            effectDigest: effect.effectDigest,
            outcomeDigest: observed.outcomeDigest,
          },
        });
      }
    }
    const completion = {
      outcome: observed.outcome,
      ...(failureProof ? { failure: observed.failure } : {}),
      runId: owner.runId,
      runAttempt: owner.runAttempt,
      grantId: owner.grantId,
      outcomeDigest: observed.outcomeDigest,
      effectDigest: effect.effectDigest,
      ...(effectRecovery
        ? {
            disposition: effect.recovery.disposition,
            pullRequest: effect.recovery.pullRequest,
            ...(effect.recovery.releaseSha ? { releaseSha: effect.recovery.releaseSha } : {}),
          }
        : {}),
    };
    const released = await releaseSlot({
      store,
      owner,
      expectedRef: snapshot.ref,
      terminalEvidence: observed.evidence,
      effectsReconciled: true,
      outcome: observed.outcome,
      completion,
      providerOutcome,
      checkpointProof,
      effectRecovery,
      failureProof,
    });
    if (released.ok && effect.recovery?.disposition === "merge-recovered") {
      const advanced = await require("./ci-admission.cjs").advanceRecoveredMergeCI({
        store,
        api,
        head: effect.recovery.releaseSha,
      });
      if (advanced.ok) return { ...released, lifecycle: advanced.lifecycle, ref: advanced.ref };
    }
    if (released.ok && lifecycle.phase === "code" && released.lifecycle?.phase === "ci") {
      const advanced = await require("./ci-admission.cjs").advanceWaitingPullCI({
        store,
        api,
        lifecycleId: lifecycle.id,
      });
      if (advanced.ok) return { ...released, lifecycle: advanced.lifecycle, ref: advanced.ref };
    }
    return released;
  } catch (error) {
    return hold(
      error?.code === "REF_CONFLICT" ? "HOLD_STAGE_CHANGED" : "HOLD_STAGE_EVIDENCE_UNAVAILABLE"
    );
  }
}

async function completeOwnedStage({
  store,
  api,
  owner,
  transport = createStageTransport(),
  providerOutcome,
  checkpointProof,
  planResult,
  codePublisher,
}) {
  // A competing ledger write can invalidate this CAS while the same worker is
  // terminal. Read the same owner and evidence again within this invocation.
  const input = {
    store,
    api,
    owner,
    transport,
    providerOutcome,
    checkpointProof,
    planResult,
    codePublisher,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await completeOnce(input);
    if (result.reason !== "HOLD_STAGE_CHANGED") return result;
  }
  return hold("HOLD_STAGE_CHANGED");
}

module.exports = { completeOwnedStage, readRecoveredEffect, readStageFailure };
