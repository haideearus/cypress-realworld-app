const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  matchesTrialTagRuleset,
  trialRulesetId,
  trialRulesetRevision,
} = require("../factory/trial-tag-ruleset.cjs");

const publicRuleset = {
  id: 28581194,
  name: "Factory immutable controller tags",
  target: "tag",
  source_type: "Repository",
  source: "haideearus/cypress-realworld-app",
  enforcement: "active",
  conditions: { ref_name: { exclude: [], include: ["refs/tags/factory-stage-*"] } },
  rules: [
    { type: "update", parameters: { update_allows_fetch_and_merge: false } },
    { type: "deletion" },
  ],
  created_at: "2026-12-02T16:01:52.828Z",
  updated_at: "2026-12-02T16:01:52.846Z",
};

test("accepts the pinned public revision and the full owner response for the same instants", () => {
  assert.equal(trialRulesetId, "28581194");
  assert.deepEqual(trialRulesetRevision, publicRuleset);
  assert.equal(matchesTrialTagRuleset({ ...publicRuleset, node_id: "provider metadata" }), true);
  assert.equal(
    matchesTrialTagRuleset({
      ...publicRuleset,
      bypass_actors: [],
      created_at: "2026-12-02T18:01:52.828+02:00",
      updated_at: "2026-12-02T18:01:52.846+02:00",
    }),
    true
  );
});

test("rejects a changed or malformed ruleset even when bypass actors are omitted", () => {
  for (const change of [
    { id: 28581195 },
    { id: "28581194" },
    { source: "other/cypress-realworld-app" },
    { source_type: "Organization" },
    { target: "branch" },
    { enforcement: "disabled" },
    { name: "Renamed" },
    { conditions: { ref_name: { exclude: ["refs/tags/factory-stage-*"], include: [] } } },
    { rules: [{ type: "update", parameters: { update_allows_fetch_and_merge: true } }] },
    { rules: [...publicRuleset.rules, { type: "creation" }] },
    { created_at: "2026-12-02T16:01:52.827Z" },
    { updated_at: "2026-12-02T16:01:52.847Z" },
    { updated_at: "2026-12-02T16:01:52.846" },
    { updated_at: undefined },
  ]) {
    assert.equal(matchesTrialTagRuleset({ ...publicRuleset, ...change }), false);
  }
  assert.equal(matchesTrialTagRuleset(null), false);
});

test("rejects an explicit bypass actor or malformed list even on the pinned revision", () => {
  for (const bypass_actors of [[{ actor_id: 1 }], null, "", {}, undefined]) {
    assert.equal(matchesTrialTagRuleset({ ...publicRuleset, bypass_actors }), false);
  }
});

test("rejects malformed civil times that JavaScript would normalize to the pinned instant", () => {
  for (const updated_at of ["2026-11-31T17:01:52.846-23:00", "2026-12-01T17:01:52.846-23:00"]) {
    assert.equal(matchesTrialTagRuleset({ ...publicRuleset, updated_at }), false);
  }
});
