const { ROOT } = require("./github.cjs");
const c = require("./feature-contract.cjs");
const { storeFor } = require("./feature-publication.cjs");

async function verifyFeatureIssue(api, issue, { mode, proof, allowClosed = false, state } = {}) {
  if (!c.marked(issue) || issue.user?.id !== c.BOT.id) return null;
  const marker = /<!-- factory-feature:([a-f0-9]{64}):([0-4]) -->$/.exec(issue.body);
  if (!marker) return null;
  const key = marker[1];
  const index = Number(marker[2]);
  const registry = state || (await storeFor(api).read({ allowMissing: true })).state;
  const row = registry.records[key];
  if (
    !row ||
    row.weeklyRoot ||
    row.stages[index]?.phase !== "ready" ||
    (mode && row.producer.mode !== mode) ||
    !c.issueMatches(issue, key, row, index, true, allowClosed)
  )
    return null;
  const actual = c.validateReceipt(c.receiptFor(key, row, index));
  return !proof || c.digest(actual) === c.digest(proof) ? actual : null;
}

async function readyFeature(api, ledger, mode, registry) {
  if (!["pilot", "live"].includes(mode)) return null;
  const state = registry ?? (await storeFor(api).read({ allowMissing: true })).state;
  const available = Object.entries(state.records).flatMap(([key, row]) =>
    !row.weeklyRoot && row.producer.mode === mode
      ? row.stages
          .filter((entry) => entry?.phase === "ready" && !ledger.tickets[String(entry.issue)])
          .map((entry) => ({ key, issue: entry.issue }))
      : []
  );
  const candidates = [];
  for (const entry of available) {
    const issue = await api.request("GET", ROOT + "/issues/" + entry.issue);
    if (await verifyFeatureIssue(api, issue, { mode, state })) candidates.push(issue);
  }
  if (candidates.length > 1) throw Error("Multiple open weekly feature receipts; pickup held");
  return candidates[0] || null;
}
function weeklyFeatureCandidate(issue, activityIssue) {
  return (
    issue?.number !== activityIssue &&
    c.marked(issue) &&
    Object.entries(c.BOT).every(([key, value]) => issue?.user?.[key] === value) &&
    require("./automation.cjs").queueIssue(issue)
  );
}

async function readWeeklyFeature({ api, store, issue }) {
  if (!weeklyFeatureCandidate(issue)) return null;
  const marker = /<!-- factory-feature:([a-f0-9]{64}):([0-4]) -->$/.exec(issue.body);
  if (!marker) return null;
  const [, key, rawIndex] = marker;
  const index = Number(rawIndex);
  const { state } = await storeFor(api).read({ allowMissing: true });
  const row = state.records[key];
  if (
    !row?.weeklyRoot ||
    row.stages[index]?.phase !== "ready" ||
    !c.issueMatches(issue, key, row, index, true)
  )
    return null;
  const { plan } = await store.readWeeklyPlan(row.weeklyRoot.lifecycleId);
  if (!require("./weekly-feature-publication.cjs").sameReceipt(row, plan)) return null;
  return { key, index, ...row.weeklyRoot };
}

const weeklyAdmissionId = ({ key, index }) =>
  "feature-admit:" + require("./lifecycle-contract.cjs").hash({ key, index });

async function acceptedTicketIssue({
  api,
  store,
  lifecycle,
  issue,
  readyOwner = false,
  activityIssue,
}) {
  const { acceptedOwnerTicket } = require("./controller.cjs");
  if (!lifecycle.featureOrigin && !lifecycle.functionalOrigin && !lifecycle.observationOrigin)
    return readyOwner
      ? require("./automation.cjs").eligibleOwnerIssue(issue, activityIssue) &&
          acceptedOwnerTicket(lifecycle, issue)
      : acceptedOwnerTicket(lifecycle, issue);
  if (
    lifecycle.kind !== "ticket" ||
    issue?.number !== lifecycle.issue ||
    issue.number === activityIssue ||
    require("./controller.cjs").criteriaHash(issue) !== lifecycle.criteriaHash
  )
    return false;
  const origin = lifecycle.observationOrigin
    ? await require("./observation-repair.cjs").readOrigin(api, issue)
    : lifecycle.functionalOrigin
      ? await require("./functional-finding.cjs").readFunctionalOrigin({ api, store, issue })
      : await readWeeklyFeature({ api, store, issue });
  const expected =
    lifecycle.observationOrigin ?? lifecycle.functionalOrigin ?? lifecycle.featureOrigin;
  const { json } = require("./lifecycle-contract.cjs");
  return origin !== null && json(origin) === json(expected);
}

module.exports = {
  verifyFeatureIssue,
  readyFeature,
  weeklyFeatureCandidate,
  readWeeklyFeature,
  weeklyAdmissionId,
  acceptedTicketIssue,
};
