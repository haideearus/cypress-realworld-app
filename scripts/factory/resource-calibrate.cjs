const c = require("./lifecycle-contract.cjs");
const KINDS = ["ticket", "plan", "discovery", "release", "supervision"];
const FIELDS = [
  "id",
  "kind",
  "outcome",
  "closed",
  "unresolvedJobs",
  "tokenCoverage",
  "grantCount",
  "runnerMs",
  "evidenceDigest",
];
const count = (value) => Number.isSafeInteger(value) && value >= 0;
function calibrate({ lifecycles, runtimeCapability, serviceAllowances }) {
  if (!Array.isArray(lifecycles)) c.fail("Invalid lifecycle samples");
  const seen = new Set();
  const grouped = new Map(KINDS.map((kind) => [kind, []]));
  for (const row of lifecycles) {
    if (
      !c.exact(row, FIELDS) ||
      !c.stringMatch(c.ID, row.id) ||
      !KINDS.includes(row.kind) ||
      typeof row.closed !== "boolean" ||
      !count(row.unresolvedJobs) ||
      !count(row.grantCount) ||
      (row.runnerMs !== null && !count(row.runnerMs)) ||
      !["reported", "incomplete", "none", "not-applicable"].includes(row.tokenCoverage) ||
      typeof row.outcome !== "string" ||
      !/^[a-z-]+$/.test(row.outcome) ||
      !c.stringMatch(c.DIGEST, row.evidenceDigest)
    )
      c.fail("Invalid lifecycle calibration sample");
    if (seen.has(row.id)) c.fail("Duplicate lifecycle calibration sample");
    seen.add(row.id);
    grouped.get(row.kind).push(row);
  }
  const byKind = {};
  for (const [kind, rows] of grouped) {
    const covered = rows.filter(
      (row) => row.closed && row.unresolvedJobs === 0 && row.runnerMs !== null && row.grantCount > 0
    );
    const successful = covered.filter((row) =>
      ["completed", "observed-recovered"].includes(row.outcome)
    );
    byKind[kind] = {
      samples: rows.length,
      unfinished: rows.filter((row) => !row.closed).length,
      unknownRunnerUsage: rows.filter(
        (row) => row.runnerMs === null || row.unresolvedJobs > 0 || row.grantCount === 0
      ).length,
      tokenCoverageGaps: covered.filter(
        (row) => !["reported", "not-applicable"].includes(row.tokenCoverage)
      ).length,
      completeSuccessful: successful.length,
      completeOther: covered.length - successful.length,
      coveredRoots: covered.map((row) => row.id).sort(),
      observedMaxRunnerMs: covered.reduce(
        (maximum, row) => Math.max(maximum ?? 0, row.runnerMs),
        null
      ),
    };
  }
  const hasEvidence = Object.values(byKind).some((report) => report.completeSuccessful > 0);
  const evidenceDigest = c.hash([...lifecycles].sort((a, b) => a.id.localeCompare(b.id)));
  let reason = "HOLD_POLICY_NOT_SELECTED";
  if (runtimeCapability?.verified !== true || runtimeCapability.enforcement !== "runner-time")
    reason = "HOLD_RUNTIME_CAPABILITY";
  else if (serviceAllowances?.verified !== true || serviceAllowances.additionalSpendUsd !== 0)
    reason = "HOLD_COST_CONFIGURATION";
  else if (!hasEvidence) reason = "HOLD_CALIBRATION_EVIDENCE";
  return { byKind, evidenceDigest, selectedProfile: null, reason };
}
module.exports = { calibrate };
