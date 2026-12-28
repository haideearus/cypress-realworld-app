// The only installed authority produced here is a scoped, expiring review
// measurement. The previously qualified controller and every prior debit
// must remain in the history. No general role can be issued by this file.
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const ix = require("./native-ci-index.cjs");
const pilot = require("./pilot-runtime-scope.cjs");
const resource = require("./resource-policy.cjs");
const base = "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e";
const head = "0dd4ac58b0d0f28c17b7365f73dec2f031beff1f";
const ticketDigest = "5d0605ca87ac813305c836ff3fa39b452c36b93950e963f6ad43b442310eaba7";
const routeDigest = "f333517b4f0e8b634a2b7da287b4d885cf8becdcb7c9f5b5741f7bdff93d4efb";
function lane(rework) {
  const prior = rework ? require("./published-rework.cjs") : { base, head, ticketDigest, predecessor };
  const owner = require("./owner-pr-evidence.cjs");
  return {
    ...prior,
    setupKey: rework ? owner.REWORK_RETRY_LANE : owner.VERDICT_LANE,
    permitKey: rework ? owner.REWORK_PERMIT_LANE : owner.VERDICT_PERMIT_LANE,
    pull: rework ? 440 : 437,
    branch: rework ? "codex/439-published-rework" : "codex/436-held-verdict-retry",
    permitBranch: rework ? "codex/439-review-measurement" : "codex/436-review-measurement",
    workflowBlob: rework ? ix.REWORK_CI_WORKFLOW_BLOB : ix.VERDICT_CI_WORKFLOW_BLOB,
  };
}

const same = (left, right) => c.json(left) === c.json(right);

async function predecessor(context) {
  try {
    const { store, snapshot } = context;
    const { ref, state } = snapshot;
    const merge = state.nativeMerges?.[434];
    if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || merge?.releaseSha !== base ||
        c.hash(merge) !== "4a263565f3d01a0974bf507a03e38896f2da7fc41a3229f3d5f4a42d35d0f713") return false;
    const key = ix.routeKey({ event: "push", headBranch: "main", head: base });
    const target = "431/73f12b2ea7c8cdc2f21467e57eb65cbf562cc27c.json";
    const [settled, installed, release, ticket] = await Promise.all([
      store.readJson("owner-pr/settled/" + target, ref),
      store.readJson("owner-pr/qualified-release/" + target, ref),
      store.load(state.sources["release:" + base], snapshot),
      store.load(state.sources["issue:433"], snapshot),
    ]);
    const first = release.lifecycle.runnerBudget.grants[ix.runnerGrantId(key, 1)];
    const { lifecycle } = ticket;
    const route = require("./normal-review-context.cjs").normalReviewRoute(state, lifecycle);
    return c.hash(settled) === "e9328902bdd3690307433f297369ba4b465952f1c054ddab65fa271073e33c13" &&
      c.hash(installed) === "b8d43c3f4fc9316fc88c233e4535397e00dc7f660f74b5bb0b80d51f4aaf1ac0" &&
      c.hash(first) === "e7984e767a35c02bd689674c006ac904cac813120248896bccbd1a236a2be45d" &&
      c.hash(lifecycle) === ticketDigest && c.hash(route) === routeDigest &&
      require("./factory-pr-identity.cjs").measuredVerdictOrigin(lifecycle, route, state, lifecycle.normalReviewGrantId) &&
      resource.availableClaudeUsage(lifecycle.runnerBudget, "review") === 417780;
  } catch {
    return false;
  }
}

function reviewRecord({ receipt, report, lifecycle, cost, verifiedAt, now, rework = false }) {
  const expected = lane(rework);
  const probe = require("./manual-v3-pilot-proof.cjs");
  const { issue, criteriaHash, policyId } = lifecycle;
  const cleanupReserveMs = probe.manualPilotCleanupReserve(policyId);
  const renew = cost.costPolicyDigest !== receipt.costPolicyDigest;
  if (issue !== 433 || !cleanupReserveMs || receipt.pull !== expected.pull || receipt.qualification !== true ||
      receipt.workflowBlob !== expected.workflowBlob || report.source.commit !== receipt.head ||
      (!renew && receipt.costPolicyExpiresAt !== cost.costPolicyExpiresAt)) return null;
  const scope = { issue, criteriaHash, policyId, expiresAt: cost.costPolicyExpiresAt,
    ...(renew ? { renewal: { verifiedAt, costPolicyDigest: cost.costPolicyDigest,
      priorExpiresAt: receipt.costPolicyExpiresAt } } : {}) };
  const proof = {
    version: 3, kind: pilot.kind, runtime: pilot.runtime, verified: true, helperCoverage: "unknown",
    cleanupReserveMs, controllerVersion: report.source.controllerDigest, sdkLockDigest: report.source.sdkLockDigest,
    roles: ["review"], scope, hostedEvidence: probe.manualHostedEvidence(receipt, report),
  };
  return pilot.exactPilot(proof, "review", { ...scope, now }) ? { digest: c.hash(proof), proof } : null;
}

// GitHub can leave the comparison SHA at the previous head's main. A
// comparison is never authority for a new base. Require the exact owner
// squash chain and independently read the tip of protected main.
async function comparisonBase(api, recorded, live, withPermit, rework = false) {
  const { base, pull: setupPull, branch, permitBranch } = lane(rework);
  const { owner } = require("./protected-job-claim.cjs");
  const { publicRepository } = require("./stage-dispatch-contract.cjs");
  const get = path => api.request("GET", ROOT + path);
  const valid = value => c.stringMatch(c.SHA, value);
  const squash = async (sha, number, branch) => {
    const [commit, pull] = await Promise.all([get("/git/commits/" + sha), get("/pulls/" + number)]);
    if (commit?.sha !== sha || commit.parents?.length !== 1 ||
        pull?.number !== number || pull.merged !== true || pull.state !== "closed" || pull.draft !== false ||
        pull.merge_commit_sha !== sha || pull.head?.ref !== branch || pull.base?.ref !== "main" ||
        !valid(pull.base.sha) || pull.base.sha !== commit.parents[0].sha ||
        !owner(pull.user) || !owner(pull.merged_by) ||
        ![pull.head.repo, pull.base.repo].every(repo => publicRepository(repo, "1453935262"))) return null;
    return pull.base.sha;
  };
  if (!valid(recorded) || !valid(live) || live === base) return false;
  let setup = live;
  if (withPermit) {
    const page = await api.readPage(ROOT + "/commits/" + live + "/pulls?per_page=100");
    const number = page?.value?.[0]?.number;
    if (page?.link !== null || !Array.isArray(page.value) || page.value.length !== 1 ||
        !ix.positive(number) || number <= setupPull) return false;
    setup = await squash(live, number, permitBranch);
    if (!setup || setup === live || setup === base) return false;
  }
  if (![base, setup, live].includes(recorded) ||
      await squash(setup, setupPull, branch) !== base) return false;
  const tip = await get("/git/ref/heads/main");
  return tip?.ref === "refs/heads/main" && tip.object?.type === "commit" && tip.object.sha === live;
}

async function measurement({ api, store, snapshot, testedHead, runId, cost, verifiedAt, restricted, rework = false }) {
  const { base, head, predecessor, setupKey, pull: setupPull } = lane(rework);
  const probe = require("./manual-v3-pilot-proof.cjs");
  const authority = require("./runtime-authority.cjs");
  if (!ix.numericId(runId) || !c.stringMatch(c.SHA, testedHead) || !await predecessor({ store, snapshot }))
    return null;
  const setup = await require("./qualification-evidence.cjs").setupFor(store, snapshot, setupKey);
  if (!setup || setup.target.pull !== setupPull || setup.target.base !== base) return null;
  const read = suffix => api.request("GET", ROOT + suffix);
  const [{ lifecycle }, tested, receipt, issue, pull] = await Promise.all([
    store.load(snapshot.state.sources["issue:433"], snapshot),
    require("./feature-run.cjs").verifyWeeklyTestedMain(api, testedHead),
    require("./owner-main-ci.cjs").readOwnerMainCIReceipt({ api, store, snapshot, head: testedHead, runId }),
    restricted ? null : read("/issues/433"),
    read("/pulls/435"),
  ]);
  if (!tested.ok || String(tested.ciRunId) !== runId || receipt?.head !== testedHead ||
      receipt.runId !== runId || receipt.planDigest !== setup.receipt.planDigest ||
      pull?.number !== 435 || pull.state !== "open" || pull.draft !== false || pull.merged !== false ||
      pull.head?.sha !== head || pull.base?.ref !== "main" ||
      !await comparisonBase(api, pull.base.sha, testedHead, false, rework) ||
      !require("./factory-pr-identity.cjs").isFactoryPullForIssue(pull, 433) ||
      ![pull.head.repo, pull.base.repo].every(repo =>
        require("./stage-dispatch-contract.cjs").publicRepository(repo, "1453935262"))) return null;
  // The verifier runs with read-only CI permissions. Independent review,
  // both approvals, reservation and merge require the live issue as well.
  if (!restricted && (issue?.number !== 433 || issue.state !== "open" || issue.pull_request ||
      !require("./protected-job-claim.cjs").owner(issue.user) ||
      issue.labels?.length !== 1 || issue.labels[0]?.name !== "factory-ready" ||
      require("./controller.cjs").criteriaHash(issue) !== lifecycle.criteriaHash)) return null;
  const report = probe.verifyManualPilotReport(await probe.readManualPilotJobLog(api, receipt.jobId), {
    commit: testedHead, runId, controllerDigest: authority.controllerVersion(), sdkLockDigest: authority.sdkLockDigest(),
  });
  return report && reviewRecord({ receipt, report, lifecycle, cost, verifiedAt, now: store.now(), rework });
}

async function preparePermit({ api, store, head: testedHead, runId, env, rework = false }) {
  const snapshot = await store.read();
  const { specs } = require("./owner-pr-evidence.cjs");
  const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(env, store.now());
  if (!cost || store.now() + specs.verify.runnerMs + specs.review.runnerMs >= Date.parse(cost.costPolicyExpiresAt))
    return null;
  const record = await measurement({ api, store, snapshot, testedHead, runId, cost, rework,
    verifiedAt: JSON.parse(env.FACTORY_ZERO_COST_POLICY).verifiedAt });
  return record && (await store.read()).ref === snapshot.ref ? record : null;
}

async function verifyCandidate({ api, subject, files, context, rework = false }) {
  try {
    const { store, snapshot, registryCost, hostedCheck } = context;
    if (files.length !== 1 || files[0].filename !== "scripts/factory/runtime-capabilities.json" ||
        files[0].status !== "modified") return false;
    const { registryAt } = require("./qualification-evidence.cjs");
    const [before, after] = await Promise.all([registryAt(api, subject.base), registryAt(api, subject.head)]);
    if (!before || !after || before.sha === after.sha || after.sha !== files[0].sha ||
        after.records.length !== before.records.length + 1 ||
        !same(before.records, after.records.slice(0, -1))) return false;
    const row = after.records.at(-1), { proof, digest } = row;
    if (!c.exact(row, ["proof", "digest"]) || digest !== c.hash(proof) ||
        (rework && c.hash(before.records) !== lane(true).priorRegistry) ||
        before.records.some(prior => prior.digest === digest || (!rework && prior.proof.scope?.issue === 433) ||
          prior.proof.controllerVersion === proof.controllerVersion)) return false;
    const cost = { costPolicyDigest: pilot.pilotCostDigest(proof), costPolicyExpiresAt: proof.scope.expiresAt };
    if (registryCost !== undefined && !same(cost, registryCost)) return false;
    const expected = await measurement({ api, store, snapshot, testedHead: subject.base, rework,
      runId: proof.hostedEvidence.runId, cost, verifiedAt: proof.scope.renewal?.verifiedAt,
      restricted: registryCost === undefined && hostedCheck === "verify" });
    return Boolean(expected && same(row, expected) && (await store.read()).ref === snapshot.ref);
  } catch {
    return false;
  }
}

// Verify the *second* protected owner release before spending CI. The
// setup squash alone contains identical workflow blobs but no capability.
async function installedReviewRelease({ store, snapshot, lifecycle, base: live, rework = false }) {
  try {
    const api = store.api;
    const { state } = snapshot;
    const { installedPilotCapability } = require("./runtime-authority.cjs");
    const { registryAt, setupFor } = require("./qualification-evidence.cjs");
    const { ticketDigest, base, permitKey, workflowBlob, pull: setupPull } = lane(rework);
    const { owner } = require("./protected-job-claim.cjs");
    if (!state.stopped || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || c.hash(lifecycle) !== ticketDigest ||
        state.sources["issue:433"] !== lifecycle.id || !c.stringMatch(c.SHA, live) || live === base)
      return false;
    const scope = { issue: 433, criteriaHash: lifecycle.criteriaHash, policyId: lifecycle.policyId, now: store.now() };
    const permit = installedPilotCapability("review", scope);
    if (!permit || permit.hostedEvidence.checkout === live || !same(permit.roles, ["review"])) return false;
    const [setup, registry, tested, issue] = await Promise.all([
      setupFor(store, snapshot, permitKey),
      registryAt(api, live),
      require("./feature-run.cjs").verifyWeeklyTestedMain(api, live),
      api.request("GET", ROOT + "/issues/433"),
    ]);
    if (!tested.ok || !ix.numericId(String(tested.ciRunId)) || !setup ||
        setup.target.base !== permit.hostedEvidence.checkout || setup.target.pull <= setupPull ||
        !same(registry?.records.at(-1), { proof: permit, digest: c.hash(permit) }) ||
        issue?.number !== 433 || issue.state !== "open" || issue.pull_request || !owner(issue.user) ||
        issue.labels?.length !== 1 || issue.labels[0]?.name !== "factory-ready" ||
        require("./controller.cjs").criteriaHash(issue) !== lifecycle.criteriaHash) return false;
    const receipt = await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api, store, snapshot, head: live, runId: String(tested.ciRunId),
    });
    return receipt?.head === live && receipt.pull === setup.target.pull &&
      receipt.planDigest === setup.receipt.planDigest && receipt.base === setup.target.base &&
      receipt.workflowBlob === workflowBlob &&
      store.now() < Date.parse(permit.scope.expiresAt) && (await store.read()).ref === snapshot.ref;
  } catch {
    return false;
  }
}

module.exports = { predecessor, reviewRecord, comparisonBase, preparePermit, verifyCandidate, installedReviewRelease };
