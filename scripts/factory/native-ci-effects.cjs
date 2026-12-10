const c = require("./lifecycle-contract.cjs");
const ci = require("./ci-admission.cjs");
const ix = require("./native-ci-index.cjs");
const policy = require("./resource-policy.cjs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");

const hold = (reason) => ({ ok: false, reason });
const sha = (value) => c.stringMatch(c.SHA, value);
const repoMatches = (repo, id) => repo?.full_name === REPOSITORY && String(repo.id) === id;
const get = (api, path) => api.request("GET", ROOT + path);
const mainHead = async (api) => (await get(api, "/git/ref/heads/main"))?.object?.sha;
const conflict = (error) =>
  hold(error?.code === "REF_CONFLICT" ? "HOLD_CI_LEDGER_CHANGED" : "HOLD_CI_EFFECT_EVIDENCE");

function claimPublicationCI(input) {
  return ci.reserveExpectedCI(input);
}

function releaseRoot(head, criteriaHash, profile) {
  const sourceKey = "release:" + head;
  return policy.initializeRunnerBudget(
    {
      id: c.resolveRoot({ sourceKey, criteriaHash }).id,
      kind: "release",
      sourceKey,
      issue: null,
      criteriaHash,
      phase: "ci",
      status: "queued",
      head,
      policyId: "unselected",
      approved: c.zero(),
      consumed: c.zero(),
      reserved: c.zero(),
      reviewReserve: c.zero(),
      nextEligibleAt: null,
      reason: null,
      amendments: [],
      legacy: null,
    },
    profile
  );
}
function releaseProfile(store, head, criteriaHash, workflowBlob) {
  const selected = (store.selectRunnerProfile || policy.selectProfile)("release");
  if (selected?.ok !== true) return null;
  const lifecycle = releaseRoot(head, criteriaHash, selected.profile);
  if (selected.digest !== lifecycle.policyId || !ci.hasCIJobBounds(lifecycle, workflowBlob)) return null;
  const runnerMs = lifecycle.runnerBudget.profile.jobs.ci.reduce(
    (sum, job) => sum + job.timeoutMinutes * 60000 + job.cleanupMs,
    0
  );
  if (runnerMs > policy.available(lifecycle, "ci")) return null;
  return { lifecycle, runnerMs };
}
function correctPull(pr, number, head, repositoryId, branch) {
  return (
    pr?.number === number &&
    pr.head?.sha === head &&
    pr.head.ref === branch &&
    pr.base?.ref === "main" &&
    repoMatches(pr.head.repo, repositoryId) &&
    repoMatches(pr.base.repo, repositoryId) &&
    pr.draft === false
  );
}

async function claimSquashCI({
  store,
  api,
  lifecycleId,
  pullRequest,
  head,
  actorId,
  repositoryId,
  owner,
}) {
  if (
    !ix.positive(pullRequest) ||
    !sha(head) ||
    !ix.numericId(actorId) ||
    !ix.numericId(repositoryId)
  )
    return hold("HOLD_CI_PROVENANCE");
  try {
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("HOLD_CI_LEDGER");
    if (
      snapshot.state.nativeMerges?.[pullRequest] ||
      Object.values(snapshot.state.nativeMerges || {}).some(
        ({ releaseSha, resolution }) => releaseSha === null && resolution === null
      )
    )
      return hold("HOLD_CI_MERGE_PENDING");
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const active = snapshot.state.activeTickets[lifecycleId];
    if (
      lifecycle.kind !== "ticket" ||
      lifecycle.head !== head ||
      lifecycle.phase !== "merge" ||
      lifecycle.status !== "running" ||
      !active ||
      ((owner || active.dispatch) && c.json(active) !== c.json(owner))
    )
      return hold("HOLD_CI_MERGE_OWNER");
    const [base, pr] = await Promise.all([mainHead(api), get(api, "/pulls/" + pullRequest)]);
    const workflowBlob = sha(base) ? await ci.workflowAt(api, base) : null;
    if (
      !sha(base) ||
      base === head ||
      !ix.ciTimeouts(workflowBlob) ||
      (await ci.workflowAt(api, head)) !== workflowBlob ||
      (workflowBlob === ix.COMBINED_CI_WORKFLOW_BLOB && !ci.hasCIJobBounds(lifecycle, workflowBlob)) ||
      !correctPull(pr, pullRequest, head, repositoryId, "agent/factory-" + lifecycle.issue) ||
      pr.state !== "open" ||
      pr.merged !== false ||
      pr.base.sha !== base
    )
      return hold("HOLD_CI_PROVENANCE");
    const profile = releaseProfile(store, head, c.hash("release CI sizing"), workflowBlob);
    if (!profile) return hold("HOLD_POLICY_NOT_SELECTED");
    const record = {
      ticketId: lifecycleId,
      head,
      base,
      actorId,
      repositoryId,
      profileId: profile.lifecycle.policyId,
      runnerMs: profile.runnerMs,
      ...(active.dispatch ? { mergeGrantId: active.grantId } : {}),
      releaseSha: null,
      resolution: null,
    };
    if (ix.requiresTicketFirstMain(lifecycle, record)) {
      record.ticketPolicyId = lifecycle.policyId;
      if (
        !ix.protectedFirstMainReserve(lifecycle, record) ||
        record.runnerMs > policy.available(lifecycle, "merge", { includeFirstMain: true })
      )
        return hold("RUN_RESOURCES_EXHAUSTED");
    }
    const made = await store.mutateLifecycle(
      { expectedRef: snapshot.ref, id: lifecycleId, mutationId: "merge-ci-" + pullRequest },
      ({ state }) => ({ lifecycle, nativeMerges: { ...state.nativeMerges, [pullRequest]: record } })
    );
    const fresh = await store.read();
    return !made.replayed && !fresh.legacy && !fresh.state.stopped && fresh.ref === made.ref
      ? { ok: true, base }
      : hold("HOLD_CI_LEDGER_CHANGED");
  } catch (error) {
    return conflict(error);
  }
}

async function freshEffect({ store, lifecycleId, owner, head, routeKey, pullRequest }) {
  const snapshot = await store.read();
  if (
    snapshot.legacy ||
    snapshot.state.stopped ||
    c.json(snapshot.state.activeTickets[lifecycleId]) !== c.json(owner)
  )
    return false;
  const { lifecycle } = await store.load(lifecycleId, snapshot);
  if (lifecycle.head !== head || lifecycle.status !== "running") return false;
  if (routeKey) {
    const route = snapshot.state.nativeCI?.[routeKey];
    const grant = lifecycle.runnerBudget?.grants[ix.runnerGrantId(routeKey, 1)];
    if (
      route?.lifecycleId !== lifecycleId ||
      route.target.head !== head ||
      grant?.status !== "reserved"
    )
      return false;
  } else {
    const merge = snapshot.state.nativeMerges?.[pullRequest];
    if (
      merge?.ticketId !== lifecycleId ||
      merge?.head !== head ||
      merge.releaseSha !== null ||
      merge.resolution !== null
    )
      return false;
    if (owner?.dispatch) {
      const grant = lifecycle.runnerBudget?.grants[owner.grantId];
      if (
        merge.mergeGrantId !== owner.grantId ||
        !ix.protectedMergeOrigin(lifecycle, merge) ||
        grant?.phase !== "merge" ||
        !["reserved", "settled"].includes(grant.status) ||
        grant.identity.head !== head ||
        grant.run?.runId !== owner.runId ||
        grant.run.runAttempt !== owner.runAttempt
      )
        return false;
    }
  }
  return (await store.read()).ref === snapshot.ref;
}

async function resolveSquash({
  store,
  lifecycleId,
  pullRequest,
  kind,
  sha: resolvedSha = null,
  evidence,
}) {
  const snapshot = await store.read();
  if (snapshot.legacy) return false;
  const item = snapshot.state.nativeMerges?.[pullRequest];
  if (item?.ticketId !== lifecycleId || item.releaseSha !== null) return false;
  const resolution = {
    kind,
    sha: resolvedSha,
    evidenceDigest: c.hash({ kind, resolvedSha, evidence, item: { ...item, resolution: null } }),
  };
  if (item.resolution !== null) return c.json(item.resolution) === c.json(resolution);
  const { lifecycle } = await store.load(lifecycleId, snapshot);
  await store.mutateLifecycle(
    { expectedRef: snapshot.ref, id: lifecycleId, mutationId: "merge-ci-closed-" + pullRequest },
    ({ state }) => ({
      lifecycle,
      nativeMerges: { ...state.nativeMerges, [pullRequest]: { ...item, resolution } },
    })
  );
  return true;
}

async function verifiedSquash({
  api, ticket, pullRequest, item, head, pull, workflowBlob = ix.CI_WORKFLOW_BLOB,
}) {
  const [pr, commit] = await Promise.all([
    pull ?? get(api, "/pulls/" + pullRequest),
    get(api, "/git/commits/" + head),
  ]);
  return (
    correctPull(pr, pullRequest, item.head, item.repositoryId, "agent/factory-" + ticket.issue) &&
    pr.state === "closed" &&
    pr.merged === true &&
    String(pr.merged_by?.id) === item.actorId &&
    pr.merge_commit_sha === head &&
    commit?.sha === head &&
    commit.parents?.length === 1 &&
    commit.parents[0]?.sha === item.base &&
    ix.ciTimeouts(workflowBlob) !== null &&
    (await ci.workflowAt(api, head)) === workflowBlob &&
    (workflowBlob === ix.CI_WORKFLOW_BLOB ||
      ((await ci.workflowAt(api, item.base)) === workflowBlob &&
        (await ci.workflowAt(api, item.head)) === workflowBlob))
  );
}

async function materializeSquashCI({ store, api, head, actorId, expectedMerge }) {
  if (!sha(head) || !ix.numericId(actorId)) return hold("HOLD_CI_PROVENANCE");
  try {
    let snapshot = await store.read();
    if (snapshot.legacy) return hold("HOLD_CI_LEDGER");
    const matches = Object.entries(snapshot.state.nativeMerges || {}).filter(
      ([number, item]) =>
        item.actorId === actorId &&
        item.resolution === null &&
        (item.releaseSha === null || item.releaseSha === head) &&
        (!expectedMerge ||
          (Number(number) === expectedMerge.pullRequest &&
            item.ticketId === expectedMerge.ticketId &&
            item.mergeGrantId === expectedMerge.mergeGrantId))
    );
    const existing = matches.find(([, item]) => item.releaseSha === head);
    if (existing) return { ok: true, lifecycleId: snapshot.state.sources["release:" + head] };
    if (matches.length !== 1) return hold("HOLD_CI_MERGE_PENDING");
    const [number, item] = matches[0];
    const pullRequest = Number(number);
    const { lifecycle: ticket } = await store.load(item.ticketId, snapshot);
    const workflowBlob = await ci.workflowAt(api, item.base);
    if (!(await verifiedSquash({ api, ticket, pullRequest, item, head, workflowBlob })))
      return hold("HOLD_CI_PROVENANCE");
    const current = await mainHead(api);
    if (current !== head) {
      if (!sha(current)) return hold("HOLD_CI_PROVENANCE");
      const history = await get(api, "/compare/" + head + "..." + current);
      if (
        history?.status !== "ahead" ||
        history.base_commit?.sha !== head ||
        history.merge_base_commit?.sha !== head
      )
        return hold("HOLD_CI_PROVENANCE");
      await resolveSquash({
        store,
        lifecycleId: item.ticketId,
        pullRequest,
        kind: "superseded",
        sha: head,
        evidence: { base: item.base, current },
      });
      return hold("HOLD_CI_RELEASE_SUPERSEDED");
    }
    if (snapshot.state.stopped) {
      await resolveSquash({
        store,
        lifecycleId: item.ticketId,
        pullRequest,
        kind: "stopped",
        sha: head,
        evidence: { base: item.base, current },
      });
      return hold("HOLD_CI_RELEASE_STOPPED");
    }
    if (item.mergeGrantId && !ix.protectedMergeOrigin(ticket, item))
      return hold("HOLD_CI_MERGE_OWNER");
    const profile = releaseProfile(
      store,
      head,
      c.hash({ pullRequest, head, candidate: item.head, base: item.base }),
      workflowBlob
    );
    if (
      !profile ||
      profile.lifecycle.policyId !== item.profileId ||
      profile.runnerMs !== item.runnerMs
    )
      return hold("HOLD_POLICY_NOT_SELECTED");
    const root = profile.lifecycle;
    if (!snapshot.state.sources[root.sourceKey]) {
      await store.admit({
        expectedRef: snapshot.ref,
        mutationId: "merge-release-root-" + head,
        lifecycle: root,
      });
    }
    const target = {
      event: "push",
      head,
      headBranch: "main",
      pullRequest: null,
      repositoryId: item.repositoryId,
      actorId,
      workflowSha: head,
      workflowBlob,
    };
    const reserve = await ci.reserveExpectedCI({
      store,
      api,
      lifecycleId: root.id,
      target,
      mergeClaim: { number, item },
    });
    if (!reserve.ok) {
      const fresh = await store.read();
      if (fresh.state.nativeMerges?.[number]?.releaseSha !== head) return reserve;
    }
    return { ok: true, lifecycleId: root.id };
  } catch (error) {
    return conflict(error);
  }
}

module.exports = {
  releaseRoot,
  claimPublicationCI,
  claimSquashCI,
  materializeSquashCI,
  verifiedSquash,
  mainHead,
  freshEffect,
  resolveSquash,
};
