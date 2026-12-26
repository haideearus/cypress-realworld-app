// A failed, fully accounted first attempt has no checkpoint we can trust.
// Rebase the same ticket once, after a separate measured and protected permit.
// No token, grant, profile, history or review reservation is ever replaced.
const c = require("./lifecycle-contract.cjs");
const q = require("./qualification-exercise.cjs");
const { ROOT } = require("./github.cjs");
const beforeRelease = "507c4871436b77345d7f2936d22f8390f8cc0b36832bf69e00f85e2175ad18e8";
const secondRelease = "686e2612930153889a2d8e93bc01b5c64e7d13e7c6e01a1a0009b1f08943d261";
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

async function historyIntact(store, snapshot, submission) {
  if (!await priorReleased(store, snapshot)) return false;
  if (!submission) return true;
  const { mutation } = require("./qualification-evidence.cjs");
  const [rebase, release] = await Promise.all([
    mutation(store, snapshot, q.rebaseId),
    mutation(store, snapshot, "stage-release:" + c.hash(q.secondGrant)),
  ]);
  return !!rebase && c.hash(rebase) === q.verifiedRebase && !!release && c.hash(release) === secondRelease &&
    release.completion?.grantId === q.secondGrant && release.completion.outcome === "failed" &&
    release.completion.runAttempt === 1 && release.completion.runId === "51993481046";
}

async function readHold(store, snapshot, submission = false) {
  const { state } = snapshot;
  if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
      Object.keys(state.activeTickets).length || state.sources["issue:418"] !== q.lifecycleId ||
      !require("./ordinary-admission.cjs").isAdmitted(snapshot, q.issue) ||
      Object.hasOwn(state.mutations, q.rebaseId) !== submission ||
      Object.hasOwn(state.mutations, q.submissionRebaseId) ||
      Object.values(state.nativeCI ?? {}).some(row => row.lifecycleId === q.lifecycleId) ||
      Object.values(state.nativeMerges ?? {}).some(row => row.ticketId === q.lifecycleId)) return null;
  const { lifecycle } = await store.load(q.lifecycleId, snapshot);
  const expected = submission ? q.secondHeldDigest : q.heldDigest;
  return c.hash(lifecycle) === expected && await historyIntact(store, snapshot, submission) ? lifecycle : null;
}

function intent(head, digest, submission) {
  if (submission) return c.hash({ mutation: q.submissionRebaseId, held: q.secondHeldDigest, release: secondRelease,
    head, permit: digest });
  return c.hash({ mutation: q.rebaseId, held: q.heldDigest, release: beforeRelease, head, permit: digest });
}

async function validResumption({ store, snapshot, head, permit, queued }) {
  const row = queued.lifecycle;
  const submission = permit.proof?.scope?.exercise === q.submission;
  const before = { ...row, head: submission ? q.secondHead : q.priorHead, reason: "HOLD_ORDINARY_CODE_OUTCOME", status: "held-evidence" };
  const expected = q.requeue(before, head);
  return !!expected && c.json(expected) === c.json(row) && queued.intentDigest === intent(head, permit.digest, submission) &&
    await historyIntact(store, snapshot, submission);
}

async function prepareRecovery({ api, store, head, env }) {
  if (!api || api !== store?.api || !c.stringMatch(c.SHA, head) || head === q.priorHead) return hold();
  const evidence = require("./qualification-evidence.cjs");
  const owner = require("./owner-pr-evidence.cjs");
  const snapshot = await store.read();
  const submission = Object.hasOwn(snapshot.state.mutations, q.rebaseId);
  const before = await readHold(store, snapshot, submission);
  const lifecycle = before && q.requeue(before, head);
  if (!lifecycle) return hold();
  const setup = await evidence.setupFor(store, snapshot,
    submission ? owner.DURABLE_PERMIT_LANE : owner.RECOVERY_PERMIT_LANE);
  if (!setup || setup.target.branch !== (submission ? owner.DURABLE_PERMIT_BRANCH : owner.RECOVERY_PERMIT_BRANCH))
    return hold();
  const ix = require("./native-ci-index.cjs");
  const workflow = submission ? ix.DURABLE_CI_WORKFLOW_BLOB : ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB;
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
      q.readControls(configuration), get("/issues/418"), configuration("FACTORY_ACTIVITY_ISSUE_NUMBER"),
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
    if (!code || code.scope.exercise !== (submission ? q.submission : q.recovery)) return null;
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
    store, expectedRef: snapshot.ref, lifecycle, intentDigest: intent(head, verified.permit, submission),
    submission, mutationId: submission ? q.submissionRebaseId : q.rebaseId,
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

module.exports = { prepareRecovery, readHold, validResumption, consume };
