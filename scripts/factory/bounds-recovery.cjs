// The correction is a new allocation from the same lifecycle. Keep all six
// original grants, including the failed CI and the unused gate, addressable.
const c = require("./lifecycle-contract.cjs");
const base = "03d66b56d722dec811b4ed17826cce44e8e36486";
const head = "24e460d3f3b97b28cc034c9ea3bac99468172e07";
const pull = 486;
const held = "a48d9eee480f09f59c20b2932899ea08c48faa8ef0dd2b87b786cd0984f35850";
const key = c.hash({ event: "pull_request", head, headBranch: "agent/factory-483" });
const grantId = "pickup:f0527a5b65b9b8695ef0837b15ad334f407951fef0804155b18454d82048a5da";
const priorPermit = "f58f215dda944632d94df223ca1ecc33bd422405e81b453764e088f45b9b267b";
const recoveryId = "qualification-recovery:483:" + held;
const correction = "amount-bounds-correction";
const charge = 264896;
const remaining = 1200000 - charge;
const triage = "pickup:599d7d2d5be95e21447a60b43c967caa270f22b9dca0dcbfd261739da0aaa09a";
const originals = [
  triage, grantId, "completion:" + c.hash(triage), "completion:" + c.hash(grantId),
  "native-ci:" + key + ":1", "native-review-initial:" + key,
];

function debit(grants) {
  const prior = Object.fromEntries(Object.entries(grants).filter(([id]) => originals.includes(id)));
  if (!Object.keys(prior).length) return 0;
  return c.hash(prior) === "ff1586b1c930ae06f4319b9bd1b081e8d0c018af356af6558788c767097992b0"
    ? charge : null;
}

function route(state) {
  const row = state?.nativeCI?.[key];
  return row && c.hash(row) === "f2e4569e92a6cc427f658bd0a1bd65c0d398733971d02535c96c2f89adf83dd5" ? row : null;
}

function requeue(before, target) {
  if (!before || c.hash(before) !== held || !c.stringMatch(c.SHA, target) ||
      [head, base].includes(target) || debit(before.runnerBudget.grants) !== charge ||
      require("./resource-policy.cjs").availableClaudeUsage(before.runnerBudget, "code") !== remaining)
    return null;
  return { ...before, head: target, phase: "code", status: "queued", reason: null };
}

async function historyIntact(store, snapshot) {
  const evidence = require("./qualification-evidence.cjs").weekly;
  const release = await evidence.mutation(store, snapshot, "stage-release:" + c.hash(grantId));
  return release?.completion?.grantId === grantId &&
    c.hash(release) === "5a86db7f088350cb23a1ffaa97fb23aa21cee1e4c7d5d1d43d56bc4b3ac5a2ab" &&
    route(snapshot.state) !== null;
}

async function readHold(store, snapshot) {
  const { state } = snapshot;
  const q = require("./qualification-exercise.cjs").bounds;
  if (snapshot.legacy || state.stopped !== false || state.stageIntent || state.meteredCompletion ||
      Object.keys(state.activeTickets).length || state.sources["issue:483"] !== q.lifecycleId ||
      !require("./ordinary-admission.cjs").isAdmitted(snapshot, q.issue) ||
      Object.hasOwn(state.mutations, recoveryId) || !route(state) ||
      Object.values(state.nativeCI).filter(row => row.lifecycleId === q.lifecycleId).length !== 1 ||
      Object.values(state.nativeMerges ?? {}).some(row => row.ticketId === q.lifecycleId)) return null;
  const { lifecycle } = await store.load(q.lifecycleId, snapshot);
  return c.hash(lifecycle) === held && debit(lifecycle.runnerBudget.grants) === charge &&
    await historyIntact(store, snapshot) ? lifecycle : null;
}

function intent(target, permit) {
  return c.hash({ mutation: recoveryId, held, source: head, original: priorPermit, head: target, permit });
}

async function validResumption({ store, snapshot, head: target, permit, queued }) {
  if (permit?.proof?.scope?.exercise !== correction || !queued?.lifecycle ||
      queued.mutationId !== recoveryId || queued.intentDigest !== intent(target, permit.digest)) return false;
  const before = { ...queued.lifecycle, head, phase: "ci", status: "waiting-ci", reason: null };
  const expected = requeue(before, target);
  return !!expected && c.json(expected) === c.json(queued.lifecycle) && await historyIntact(store, snapshot);
}

module.exports = Object.freeze({ base, head, pull, held, key, grantId, charge, remaining, recoveryId,
  correction, priorPermit, historic: id => originals.includes(id), route, debit, requeue,
  readHold, intent, validResumption });
