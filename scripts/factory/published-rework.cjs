// A changes-requested verdict belongs to a published patch. Do not retry
// the rejected bytes or allocate another coding session. Bind the correction
// and its tests to the measured controller before publishing either file.
const c = require("./lifecycle-contract.cjs");
const ix = require("./native-ci-index.cjs");
const resource = require("./resource-policy.cjs");
const base = "2b06ad9e82a0186565d3e9e94155e01328191f3f";
const head = "124ee4c4f528477137606f85496ddf9541bd6f27";
const ticketDigest = "3202376fd6a78164453a96e16ebb1bab6a6d5358dfec5bfab0a17481e3874816";
const priorKey = ix.routeKey({ event: "pull_request", head, headBranch: "agent/factory-433" });
const priorGrant = "pickup:8aefb5fda6d8a7d7190526182d2b16a3634d25b26d03566cc32b4737eecdf1cc";
const previousHead = "0dd4ac58b0d0f28c17b7365f73dec2f031beff1f";
const previousDigest = "8850a5099574bff408c3f5d43a85e996e8aec8f9f61226d8b2a0177b33e4482a";
const priorRegistry = "1dbc546c6b44dca397c7ded01cadd15934139eb50654deefee588b1dfe9e9190";
const expected = [
  { path: "src/components/TransactionCreateStepTwo.tsx", status: "modified",
    oldBlob: "65e44c5ec61d955b2d7f8415eb0c1d328dd52cbf", newBlob: "0b6f5b3fba7a9144b04d3aaf8e626fe7f1dc5654" },
  { path: "src/components/__tests__/TransactionCreateStepTwo.test.tsx", status: "added",
    oldBlob: null, newBlob: "d1e84ce3878bcf8bffa98c4e98fd5091cb57f8a2" },
];
const corrected = [
  { ...expected[0], newBlob: "f27e8864dbca17c88e05fb1dea6eb2ebe21bcbd4" },
  { ...expected[1], newBlob: "1f498802324eed97f958d35651b6343a2be65bb1" },
];
const approvedDelta = (original, updated) =>
  c.json(original) === c.json(expected) && c.json(updated) === c.json(corrected);

// This identity is historical. It must still match after the next review
// replaces normalReviewGrantId and additional CI grants have been settled.
function reviewedPublication(lifecycle, state, grantId) {
  const prior = state?.nativeCI?.[priorKey];
  const grant = lifecycle?.runnerBudget?.grants?.[grantId];
  return grantId === priorGrant && lifecycle?.issue === 433 &&
    grant?.phase === "review" && grant.status === "settled" &&
    grant.run?.head === head && grant.run.workflowSha === base &&
    grant.run.runId === "52210602225" && grant.run.requestKey === priorGrant &&
    grant.run.runAttempt === 1 && resource.hasReportedModelUsage(grant) &&
    c.hash(grant) === "1323386b4a7f671771d68a12391c92a8b942cc58179553ae5969de0162cbea5a" &&
    prior?.target.head === head && prior.target.workflowSha === base &&
    prior.target.pullRequest === 435 && prior.attempts[1]?.runId === "52208028523" &&
    prior.reviewRetry?.patchDigest === previousDigest &&
    c.hash(prior) === "016c20e571b2a2fbc23986b895c15050e8d472ba3802463387234de25364ba82" &&
    require("./factory-pr-identity.cjs").normalReviewPublicationMatches({ ...lifecycle, head }, prior, state);
}

// The first owner pair failed the source scan. Its reservation stays
// charged at the original address. The second pair can never replace it.
async function scannerFailureSettled({ store, snapshot }) {
  try {
    const { REWORK_LANE } = require("./owner-pr-evidence.cjs");
    const { readBootstrap } = require("./owner-pr-bootstrap-state.cjs");
    const { plan, receipt } = await readBootstrap(store, snapshot, REWORK_LANE);
    return plan?.target.pull === 440 && plan.target.base === base &&
      plan.target.head === "4868dc2b68cc3f0cbb2855949d0a225431ce9f9e" &&
      c.hash(plan) === "4d8037c487b4a7466839b913b0915a8e3f9f905a58a0d9779233142cbd8e5989" &&
      receipt?.overrun === false && receipt.checks.verify.conclusion === "failure" &&
      receipt.checks.review.conclusion === "cancelled" && receipt.checks.review.runnerMs === 0 &&
      c.hash(receipt) === "34816e6eb37545a1458dac6bc9ff80ef022087699de6605f95ad57c0c5e42d1a";
  } catch {
    return false;
  }
}

async function predecessor({ store, snapshot }, stopped = false) {
  try {
    const { state, ref } = snapshot;
    if (snapshot.legacy || state.stopped !== stopped || state.stageIntent || state.meteredCompletion ||
        Object.keys(state.activeTickets).length || !await scannerFailureSettled({ store, snapshot })) return false;
    const owner = require("./owner-pr-evidence.cjs");
    const path = "owner-main-ci/" + base;
    const [setup, claim, delivery, { lifecycle }] = await Promise.all([
      require("./qualification-evidence.cjs").setupFor(store, snapshot, owner.VERDICT_PERMIT_LANE),
      store.readJson(path + ".json", ref),
      store.readJson(path + "-delivery.json", ref),
      store.load(state.sources["issue:433"], snapshot),
    ]);
    return setup?.target.pull === 438 &&
      c.hash(setup.receipt) === "29e7b30ea130b75df1edf6d61065d385025dd508ced4ca11e342281a0ee9e587" &&
      c.hash(claim) === "3c8087d142462077eb7e1ebae60e46c11656752391748b20ee36bea4e9a892fc" &&
      c.hash(delivery) === "418b1454ad552b344bea824d7f6478a35b40a5a1ce74d7b8de8201a808078a0e" &&
      c.hash(lifecycle) === ticketDigest && lifecycle.phase === "code" &&
      lifecycle.status === "queued" && lifecycle.reason === null && lifecycle.head === head &&
      reviewedPublication(lifecycle, state, lifecycle.normalReviewGrantId) &&
      resource.availableClaudeUsage(lifecycle.runnerBudget, "review") === 311921;
  } catch {
    return false;
  }
}

async function readRework(store, snapshot) {
  try {
    if (!await predecessor({ store, snapshot }, true)) return null;
    const { state, ref } = snapshot;
    const { lifecycle } = await store.load(state.sources["issue:433"], snapshot);
    const grant = lifecycle.runnerBudget.grants[priorGrant];
    const { marker } = require("./normal-review-evidence.cjs");
    const log = await store.api.readJobLog("161454992391");
    const lines = log.split(/\r?\n/).map(line => line.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z[ \t]+/, ""))
      .filter(line => line.startsWith(marker));
    if (lines.length !== 1) return null;
    const json = lines[0].slice(marker.length);
    const p = JSON.parse(json);
    if (JSON.stringify(p) !== json || c.hash(p) !== "efcacede411e2720ca906ea94a70625e5de401a6dbd97b5018944591b047b12b" ||
        p.outcome !== "rework" || p.lifecycleId !== lifecycle.id || p.grantId !== priorGrant ||
        p.head !== head || p.base !== base || p.pullRequest !== 435 || p.criteriaHash !== lifecycle.criteriaHash ||
        p.runId !== grant.run.runId || p.runAttempt !== 1 || p.jobId !== "161453374321" ||
        p.observerJobId !== "161454992391" || p.ciRunId !== "52208028523" || p.ciRunAttempt !== 1 ||
        p.reviewDigest !== "cd6471c62c12c9484a8e6ada836fb6e79228887f2f38c63955bc8d87edbba2ce") return null;
    return { ref, lifecycleId: lifecycle.id, grantId: priorGrant, head, base, pullRequest: 435,
      run: grant.run, terminalDigest: grant.terminalDigest, criteriaHash: lifecycle.criteriaHash,
      policyId: lifecycle.policyId, reviewDigest: p.reviewDigest, publicationKey: priorKey };
  } catch {
    return null;
  }
}

module.exports = Object.freeze({ base, head, priorKey, previousHead, previousDigest, ticketDigest,
  priorRegistry, reviewedPublication, scannerFailureSettled, predecessor, approvedDelta, readRework });
