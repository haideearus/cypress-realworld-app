const { isDeepStrictEqual } = require("node:util");

// The repository owner read this exact revision with an explicit empty bypass list.
// The Factory App reads the same public fields with the bypass list omitted.
const trialRulesetRevision = Object.freeze({
  id: 28581194,
  name: "Factory immutable controller tags",
  target: "tag",
  source_type: "Repository",
  source: "haideearus/cypress-realworld-app",
  enforcement: "active",
  conditions: Object.freeze({
    ref_name: Object.freeze({
      exclude: Object.freeze([]),
      include: Object.freeze(["refs/tags/factory-stage-*"]),
    }),
  }),
  rules: Object.freeze([
    Object.freeze({
      type: "update",
      parameters: Object.freeze({ update_allows_fetch_and_merge: false }),
    }),
    Object.freeze({ type: "deletion" }),
  ]),
  created_at: "2026-12-02T16:01:52.828Z",
  updated_at: "2026-12-02T16:01:52.846Z",
});
const trialRulesetId = String(trialRulesetRevision.id);
const revisionFields = Object.keys(trialRulesetRevision);
const timestamp =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

function utc(value) {
  if (typeof value !== "string" || !timestamp.test(value)) return null;
  const civilTime = value.slice(0, 23) + "Z";
  const civilDate = new Date(civilTime);
  if (!Number.isFinite(civilDate.getTime()) || civilDate.toISOString() !== civilTime) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function matchesTrialTagRuleset(ruleset) {
  if (
    !ruleset ||
    Object.getPrototypeOf(ruleset) !== Object.prototype ||
    !revisionFields.every((field) => Object.hasOwn(ruleset, field))
  )
    return false;
  if (
    Object.hasOwn(ruleset, "bypass_actors") &&
    (!Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length !== 0)
  )
    return false;

  const revision = Object.fromEntries(revisionFields.map((field) => [field, ruleset[field]]));
  revision.created_at = utc(revision.created_at);
  revision.updated_at = utc(revision.updated_at);
  return isDeepStrictEqual(revision, trialRulesetRevision);
}

module.exports = { matchesTrialTagRuleset, trialRulesetId, trialRulesetRevision };
