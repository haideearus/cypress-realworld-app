const c = require("./feature-contract.cjs");
const scope = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { productionIncident } = require("./feature-priority.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { publishPart, storeFor } = require("./feature-publication.cjs");
const { publicRepository, numericId } = require("./stage-dispatch-contract.cjs");
const { criteriaHash } = require("./controller.cjs");
const { approvedDeployment } = require("./monitor-recovery.cjs");
const { waitForRelease } = require("./deploy-render.cjs");

const hold = (reason) => ({ ok: false, reason });
const same = (a, b) => scope.json(a) === scope.json(b);

function sameReceipt(row, plan) {
  return Boolean(
    row.weeklyRoot &&
      plan &&
      row.weeklyRoot.lifecycleId === plan.lifecycleId &&
      row.weeklyRoot.resultDigest === plan.resultDigest &&
      row.week === plan.week &&
      row.producer.mode === "live" &&
      row.producer.runId === plan.runId &&
      row.producer.head === plan.head &&
      plan.proposals.some((proposal) => same(proposal, row.proposal))
  );
}

async function verifyPriorStageLive({
  api,
  lifecycles,
  key,
  row,
  index,
  head,
  verifyLive = waitForRelease,
}) {
  try {
    const prior = row.stages[index - 1];
    if (index < 1 || prior?.phase !== "ready") return false;
    const before = await lifecycles.read();
    if (before.legacy || before.state.stopped) return false;
    const ticketId = before.state.sources["issue:" + prior.issue];
    if (!ticketId || before.state.activeTickets[ticketId]) return false;
    const { lifecycle } = await lifecycles.load(ticketId, before);
    const issue = await api.request("GET", ROOT + "/issues/" + prior.issue);
    if (
      lifecycle.kind !== "ticket" ||
      lifecycle.issue !== prior.issue ||
      !same(lifecycle.featureOrigin, { key, index: index - 1, ...row.weeklyRoot }) ||
      !c.issueMatches(issue, key, row, index - 1, true, true) ||
      criteriaHash(issue) !== lifecycle.criteriaHash
    )
      return false;
    const candidates = Object.entries(before.state.nativeMerges ?? {}).filter(
      ([, entry]) =>
        entry.ticketId === ticketId &&
        entry.head === lifecycle.head &&
        entry.resolution === null &&
        scope.stringMatch(scope.SHA, entry.releaseSha)
    );
    if (candidates.length !== 1) return false;
    const [number, merge] = candidates[0];
    const grant = lifecycle.runnerBudget?.grants[merge.mergeGrantId];
    if (
      !numericId(number) ||
      !grant?.run ||
      grant.phase !== "merge" ||
      grant.status !== "settled" ||
      grant.identity.head !== merge.head
    )
      return false;
    const pr = await api.request("GET", ROOT + "/pulls/" + number);
    if (
      pr?.number !== Number(number) ||
      pr.state !== "closed" ||
      pr.merged !== true ||
      pr.merge_commit_sha !== merge.releaseSha ||
      pr.merged_by?.id !== Number(merge.actorId) ||
      pr.head?.sha !== merge.head ||
      pr.head?.ref !== "agent/factory-" + prior.issue ||
      pr.base?.ref !== "main" ||
      !publicRepository(pr.head.repo, merge.repositoryId) ||
      !publicRepository(pr.base.repo, merge.repositoryId)
    )
      return false;
    await approvedDeployment(api, merge.releaseSha, { workflowSha: head });
    const live = await verifyLive({
      sha: merge.releaseSha,
      timeoutMs: 10000,
      intervalMs: 2000,
      requestTimeoutMs: 5000,
    });
    if (
      live?.release !== merge.releaseSha ||
      live.health !== true ||
      live.ready !== true ||
      live.frontend !== true
    )
      return false;
    const fresh = await lifecycles.read();
    return (
      !fresh.legacy &&
      !fresh.state.stopped &&
      fresh.state.lifecycleIndex[ticketId]?.digest ===
        before.state.lifecycleIndex[ticketId]?.digest &&
      same(fresh.state.nativeMerges?.[number], merge)
    );
  } catch {
    return false;
  }
}

async function registerPlan({ api, registry, plan, beforeWrite }) {
  const { checkPlanProposals } = require("./feature-run.cjs");
  return registry.update(
    async (state) => {
      const proposals = await checkPlanProposals(api, plan.proposals, plan.head, plan.week, state);
      if (!proposals.length) return { state, unchanged: true };
      await beforeWrite();
      for (const proposal of proposals) {
        const key = c.proposalKey(proposal);
        if (state.records[key]) continue;
        state.records[key] = {
          week: plan.week,
          producer: { mode: "live", head: plan.head, runId: plan.runId },
          weeklyRoot: { lifecycleId: plan.lifecycleId, resultDigest: plan.resultDigest },
          proposal,
          parent: null,
          stages: proposal.steps.map(() => null),
        };
      }
      return { state };
    },
    { allowMissing: true, beforeRef: beforeWrite }
  );
}

async function findPart({ api, lifecycles, registry, week, head, verifyLive }) {
  let next,
    waitingOnLive = false;
  const plans = new Map();
  for (const [key, row] of Object.entries(registry.records)) {
    if (!row.weeklyRoot) continue;
    const pending = row.stages.findIndex((stage) => ["intent", "created"].includes(stage?.phase));
    const index = pending >= 0 ? pending : row.stages.indexOf(null);
    const originalHead = row.week === week && row.producer.head === head;
    if (index < 0 || (index === 0 && !row.parent && pending < 0 && !originalHead)) continue;
    const root = row.weeklyRoot.lifecycleId;
    if (!plans.has(root)) plans.set(root, (await lifecycles.readWeeklyPlan(root)).plan);
    if (!sameReceipt(row, plans.get(root))) continue;
    if (row.parent?.phase === "intent") return { part: { key, index: -1 }, row };
    if (row.proposal.size === "major" && !row.parent) {
      if (!next && row.week === week && row.producer.head === head)
        next = { part: { key, index: -1 }, row };
      continue;
    }
    if (
      index > 0 &&
      !(await verifyPriorStageLive({
        api,
        lifecycles,
        key,
        row,
        index,
        head,
        verifyLive,
      }))
    ) {
      waitingOnLive = true;
      continue;
    }
    if (pending >= 0) return { part: { key, index }, row };
    next ??= { part: { key, index }, row };
  }
  return next ?? { waitingOnLive };
}

async function publishWeeklyTurn({
  api,
  lifecycles,
  env,
  services,
  registry = storeFor(api),
  verifyLive,
  proof,
}) {
  if (!require("./feature-run.cjs").matchesWeeklyPublication(proof, api, lifecycles, env))
    return hold("HOLD_WEEKLY_PUBLICATION_PROVENANCE");
  const head = env.GITHUB_WORKFLOW_SHA;
  const week = c.weekKey(new Date(lifecycles.now()));
  const rootId = "lc-" + scope.hash("plan:" + week);
  const requireWritable = async () => {
    assertZeroCostConfig({ env, services, requiresModel: false, now: lifecycles.now() });
    if (
      !c.currentPlanWeek("plan:" + week, lifecycles.now()) ||
      (await c.weeklyMainMatches(api, head)) !== true
    )
      scope.fail("Protected weekly publishing head changed", "HOLD_WEEKLY_PLAN_HEAD");
    if (await productionIncident(api))
      scope.fail("Active production incident", "PRODUCTION_INCIDENT_ACTIVE");
    const snapshot = await lifecycles.read();
    if (snapshot.legacy || snapshot.state.stopped) scope.fail("Factory stopped", "FACTORY_STOPPED");
    if (
      snapshot.state.stageIntent ||
      Object.keys(snapshot.state.activeTickets).length ||
      Object.values(snapshot.state.nativeMerges ?? {}).some(
        (entry) => entry.resolution === null && entry.releaseSha === null
      )
    )
      scope.fail("Factory worker busy", "WORKER_BUSY");
  };

  try {
    await requireWritable();
    const weekly = await lifecycles.readWeeklyPlan(rootId);
    if (weekly.ok && weekly.plan.head === head && weekly.plan.proposals.length)
      await registerPlan({ api, registry, plan: weekly.plan, beforeWrite: requireWritable });
    const { state } = await registry.read({ allowMissing: true });
    const { part, row, waitingOnLive } = await findPart({
      api,
      lifecycles,
      registry: state,
      week,
      head,
      verifyLive,
    });
    if (!part) {
      if (waitingOnLive) return hold("HOLD_PRIOR_FEATURE_RELEASE");
      if (!weekly.ok) return hold("HOLD_WEEKLY_PLAN_RESULT");
      if (weekly.plan.head !== head) return hold("HOLD_WEEKLY_PLAN_HEAD");
      return {
        ok: true,
        reason: weekly.plan.proposals.length ? "NO_FEATURE_PUBLICATION" : weekly.plan.reason,
      };
    }

    const beforeWrite = async () => {
      const { state: latest } = await registry.read();
      const fresh = latest.records[part.key];
      const { plan } = await lifecycles.readWeeklyPlan(row.weeklyRoot.lifecycleId);
      if (
        !fresh ||
        !sameReceipt(fresh, plan) ||
        !same(fresh.weeklyRoot, row.weeklyRoot) ||
        (part.index >= 0 && !same(row.parent, fresh.parent))
      )
        scope.fail("Weekly publication evidence changed", "HOLD_WEEKLY_PLAN_RESULT");
      if (
        part.index > 0 &&
        !(await verifyPriorStageLive({
          api,
          lifecycles,
          key: part.key,
          row: fresh,
          index: part.index,
          head,
          verifyLive,
        }))
      )
        scope.fail("Prior release unavailable", "HOLD_PRIOR_FEATURE_RELEASE");
      await requireWritable();
    };
    const partResult = await publishPart({ api, store: registry, beforeWrite }, part);
    return { ok: true, reason: "FEATURE_PUBLICATION_ADVANCED", ...partResult };
  } catch (error) {
    const known = [
      "HOLD_COST_CONFIGURATION",
      "PAID_PATH_FORBIDDEN",
      "FACTORY_STOPPED",
      "WORKER_BUSY",
      "PRODUCTION_INCIDENT_ACTIVE",
      "HOLD_WEEKLY_PLAN_HEAD",
      "HOLD_WEEKLY_PLAN_RESULT",
      "HOLD_PRIOR_FEATURE_RELEASE",
    ];
    return hold(known.includes(error?.code) ? error.code : "HOLD_WEEKLY_PUBLICATION");
  }
}

module.exports = { publishWeeklyTurn, verifyPriorStageLive, sameReceipt };
