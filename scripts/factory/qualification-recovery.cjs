// A failed, fully accounted first attempt has no checkpoint we can trust.
// Rebase the same ticket once, after a separate measured and protected permit.
// No token, grant, profile, history or review reservation is ever replaced.
const c = require("./lifecycle-contract.cjs");
const q = require("./qualification-exercise.cjs");
const { ROOT } = require("./github.cjs");
const beforeRelease = "507c4871436b77345d7f2936d22f8390f8cc0b36832bf69e00f85e2175ad18e8";
const secondRelease = "686e2612930153889a2d8e93bc01b5c64e7d13e7c6e01a1a0009b1f08943d261";
const thirdRelease = "84d317807b149aab4e2d4e9896932b6fb0d018623ffff6f723ef9c9665c62bf3";
const proofs = new WeakMap();
const hold = () => ({ ok: false, reason: "HOLD_QUALIFICATION_RECOVERY" });

async function priorReleased(store, snapshot) {
  const receipt = await require("./qualification-evidence.cjs").mutation(
    store, snapshot, "stage-release:" + c.hash(q.priorGrant));
  const effect = receipt?.completion;
  return effect?.grantId === q.priorGrant && effect.outcome === "failed" &&
    effect.runAttempt === 1 && effect.runId === "51971443582" && c.hash(receipt) === beforeRelease &&
    effect.outcomeDigest === "a51066c7ce50ace3045b7f556dc85a071fb58610e72a17e4d44a40ee941c2cf0";
}

async function historyIntact(store, snapshot, submission, formatted) {
  if (!await priorReleased(store, snapshot)) return false;
  if (!submission) return true;
  const { mutation } = require("./qualification-evidence.cjs");
  const [rebase, release] = await Promise.all([
    mutation(store, snapshot, q.rebaseId),
    mutation(store, snapshot, "stage-release:" + c.hash(q.secondGrant)),
  ]);
  if (formatted) {
    const [submissionRebase, published] = await Promise.all([
      mutation(store, snapshot, q.submissionRebaseId),
      mutation(store, snapshot, "stage-release:" + c.hash(q.thirdGrant)),
    ]);
    if (!submissionRebase || c.hash(submissionRebase) !== q.verifiedSubmissionRebase ||
        !published || c.hash(published) !== thirdRelease || published.completion?.outcome !== "passed" ||
        published.completion.grantId !== q.thirdGrant || published.completion.runAttempt !== 1 ||
        published.completion.runId !== "52019293500" || !q.priorPublication(snapshot.state)) return false;
  }
  return !!rebase && c.hash(rebase) === q.verifiedRebase && !!release && c.hash(release) === secondRelease &&
    release.completion?.grantId === q.secondGrant && release.completion.outcome === "failed" &&
    release.completion.runAttempt === 1 && release.completion.runId === "51993481046";
}

async function readHold(store, snapshot, submission = false, formatted = false) {
  const { state } = snapshot;
  const routes = Object.values(state.nativeCI ?? {}).filter(row => row.lifecycleId === q.lifecycleId);
  if ((formatted && (!submission || !q.priorPublication(state))) || snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
      Object.keys(state.activeTickets).length || state.sources["issue:418"] !== q.lifecycleId ||
      !require("./ordinary-admission.cjs").isAdmitted(snapshot, q.issue) ||
      Object.hasOwn(state.mutations, q.rebaseId) !== submission ||
      Object.hasOwn(state.mutations, q.submissionRebaseId) !== formatted ||
      Object.hasOwn(state.mutations, q.publicationRebaseId) ||
      routes.length !== (formatted ? 1 : 0) ||
      Object.values(state.nativeMerges ?? {}).some(row => row.ticketId === q.lifecycleId)) return null;
  const { lifecycle } = await store.load(q.lifecycleId, snapshot);
  const expected = formatted ? q.thirdHeldDigest : submission ? q.secondHeldDigest : q.heldDigest;
  return c.hash(lifecycle) === expected && await historyIntact(store, snapshot, submission, formatted) ? lifecycle : null;
}

function intent(head, digest, submission, formatted) {
  if (formatted) return c.hash({ mutation: q.publicationRebaseId, held: q.thirdHeldDigest,
    release: thirdRelease, previous: q.verifiedSubmissionRebase, source: q.failedHead, head, permit: digest });
  if (submission) return c.hash({ mutation: q.submissionRebaseId, held: q.secondHeldDigest, release: secondRelease,
    head, permit: digest });
  return c.hash({ mutation: q.rebaseId, held: q.heldDigest, release: beforeRelease, head, permit: digest });
}

async function validResumption({ store, snapshot, head, permit, queued }) {
  const row = queued.lifecycle;
  if (permit.proof?.scope?.exercise === q.formatted) {
    const before = { ...row, head: q.failedHead, phase: "ci", status: "waiting-ci", reason: null };
    const expected = q.requeue(before, head);
    return !!expected && c.json(expected) === c.json(row) && queued.intentDigest === intent(head, permit.digest, true, true) &&
      await historyIntact(store, snapshot, true, true);
  }
  const submission = permit.proof?.scope?.exercise === q.submission;
  const before = { ...row, head: submission ? q.secondHead : q.priorHead, reason: "HOLD_ORDINARY_CODE_OUTCOME", status: "held-evidence" };
  const expected = q.requeue(before, head);
  return !!expected && c.json(expected) === c.json(row) && queued.intentDigest === intent(head, permit.digest, submission) &&
    await historyIntact(store, snapshot, submission);
}

// The correction entry point selects a fixed, reviewed profile. No input
// can supply a ticket, prior grant, authority, branch, charge or callback.
function prepareRecovery(args) {
  return prepare(args, false);
}
function prepareBoundsCorrection(args) {
  return prepare(args, true);
}
async function prepare({ api, store, head, env }, correcting) {
  const profiles = require("./qualification-exercise.cjs");
  const q = correcting ? profiles.bounds : profiles;
  const retry = correcting ? require("./bounds-recovery.cjs") : null;
  if (!api || api !== store?.api || !c.stringMatch(c.SHA, head) || head === q.priorHead) return hold();
  const evidence = correcting ? require("./qualification-evidence.cjs").corrective
    : require("./qualification-evidence.cjs");
  const owner = require("./owner-pr-evidence.cjs");
  const snapshot = await store.read();
  const submission = !correcting && Object.hasOwn(snapshot.state.mutations, q.rebaseId);
  const formatted = !correcting && Object.hasOwn(snapshot.state.mutations, q.submissionRebaseId);
  const before = correcting ? await retry.readHold(store, snapshot) : await readHold(store, snapshot, submission, formatted);
  const lifecycle = before && q.requeue(before, head);
  if (!lifecycle) return hold();
  const setup = await evidence.setupFor(store, snapshot,
    correcting ? owner.BOUNDS_PERMIT_LANE : formatted ? owner.PUBLICATION_PERMIT_LANE : submission ? owner.DURABLE_PERMIT_LANE : owner.RECOVERY_PERMIT_LANE);
  if (!setup || setup.target.branch !== (correcting ? owner.BOUNDS_PERMIT_BRANCH : formatted ? owner.PUBLICATION_PERMIT_BRANCH : submission ? owner.DURABLE_PERMIT_BRANCH : owner.RECOVERY_PERMIT_BRANCH))
    return hold();
  const ix = require("./native-ci-index.cjs");
  const workflow = correcting ? ix.BOUNDS_CI_BLOB : formatted ? ix.PUBLICATION_CI_WORKFLOW_BLOB : submission ? ix.DURABLE_CI_WORKFLOW_BLOB : ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB;
  const get = path => api.request("GET", ROOT + path);
  const configuration = (key, optional) => get("/actions/variables/" + key)
    .then(row => row?.name === key && typeof row.value === "string" ? row.value : null)
    .catch(error => {
      if (optional && error?.status === 404) return undefined;
      throw error;
    });
  const observe = async () => {
    const [main, checks, controls, issue, activity, tested] = await Promise.all([
      get("/branches/main"), get("/branches/main/protection/required_status_checks"),
      q.readControls(configuration), get("/issues/" + q.issue), configuration("FACTORY_ACTIVITY_ISSUE_NUMBER"),
      require("./feature-run.cjs").verifyWeeklyTestedMain(api, head),
    ]);
    if (!q.controls(controls, { preparing: true }) || main?.name !== "main" || main.protected !== true ||
        main.commit?.sha !== head || checks?.strict !== true || !Array.isArray(checks.checks) ||
        c.json(checks.checks.map(row => [row.context, row.app_id]).sort()) !==
          c.json([["Factory review gate", 15368], ["verify", 15368]]) ||
        !c.stringMatch(/^[1-9]\d*$/, activity) ||
        issue?.number !== q.issue || !require("./ordinary-admission.cjs").ownerIssue(issue, Number(activity)) ||
        issue.labels.length !== 1 || issue.labels[0]?.name !== "factory-ready" ||
        require("./controller.cjs").criteriaHash(issue) !== q.criteriaHash || !tested.ok) return null;
    if ((correcting || formatted) && !await require("./publication-recovery.cjs").verifyFailedPublication(api, snapshot.state, head, q))
      return null;
    const receipt = await require("./owner-main-ci.cjs").readOwnerMainCIReceipt({
      api, store, snapshot, head, runId: String(tested.ciRunId),
    });
    if (receipt?.head !== head || receipt.base !== setup.target.base || receipt.pull !== setup.target.pull ||
        receipt.planDigest !== setup.receipt.planDigest ||
        receipt.workflowBlob !== workflow)
      return null;
    const now = store.now();
    const cost = require("./pr-protection-host.cjs").ordinaryCostAuthorization(env, now);
    const code = cost && q.permitAt(now, cost);
    if (!code || code.scope.exercise !== (correcting ? q.correction : formatted ? q.formatted : submission ? q.submission : q.recovery)) return null;
    const review = require("./runtime-authority.cjs").installedPilotCapability("review",
      { issue: q.issue, criteriaHash: q.criteriaHash, policyId: q.policyId, now });
    const permit = { proof: code, digest: c.hash(code) };
    if (!review || c.hash(review) !== permit.digest ||
        !await evidence.permitLanded(api, setup.target, head, permit) ||
        store.now() >= Date.parse(code.scope.expiresAt)) return null;
    return { permit: permit.digest, ci: receipt.terminalDigest };
  };
  const verified = await observe();
  if (!verified || (await store.read()).ref !== snapshot.ref) return hold();
  const proof = Object.freeze({});
  proofs.set(proof, {
    store, expectedRef: snapshot.ref, lifecycle, correcting,
    intentDigest: correcting ? retry.intent(head, verified.permit) : intent(head, verified.permit, submission, formatted),
    submission, formatted, mutationId: correcting || formatted ? q.publicationRebaseId : submission ? q.submissionRebaseId : q.rebaseId,
    async check() {
      const current = await observe();
      if (!current || c.json(current) !== c.json(verified) || (await store.read()).ref !== snapshot.ref)
        c.fail("Checkpoint recovery evidence changed", hold().reason);
    },
  });
  return { ok: true, proof };
}

function consume(proof, store) {
  const data = proofs.get(proof);
  if (!data || data.store !== store) return null;
  proofs.delete(proof);
  return data;
}

module.exports = { prepareRecovery, prepareBoundsCorrection, readHold, validResumption, consume };
