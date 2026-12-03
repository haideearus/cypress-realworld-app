const assert = require("node:assert/strict");
const { test } = require("node:test");
const { immutableStageTag } = require("../factory/stage-transport.cjs");
const { preflightCompletion } = require("../factory/metered-completion.cjs");
const { parseObservationTrialPolicy, serializeObservationTrialPolicy } = require("../factory/observation-trial-policy.cjs");
const { selectProfile } = require("../factory/resource-policy.cjs");
const { ROOT } = require("../factory/github.cjs");

const head = "b".repeat(40);
const rulesetId = "28581194";
const policy = parseObservationTrialPolicy(JSON.stringify({
  version: 1,
  repositoryId: "1453935262",
  controllerSha: head,
  releaseSha: "a".repeat(40),
  fingerprints: ["c".repeat(64), "d".repeat(64)],
  startsAt: "2026-12-03T13:55:00.000Z",
  expiresAt: "2026-12-03T14:43:00.000Z",
}));
const pinned = {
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
  node_id: "RRS_lACqUmVwb3NpdG9yec5WqUqezgG0HUo",
  created_at: "2026-12-02T16:01:52.828Z",
  updated_at: "2026-12-02T16:01:52.846Z",
};
const completionPath = ".github/workflows/factory-metered-completion.yml";
const tag = "refs/tags/factory-stage-" + head;
const workflowBlob = "f6dff6544a9aa23fa6e79ab21a6c0d3b2122f5d0";

function provider(ruleset, tagTarget = head) {
  return { async request(method, path) {
    assert.equal(method, "GET");
    switch (path) {
      case ROOT + "/rulesets/" + rulesetId:
        return structuredClone(ruleset);
      case ROOT + "/git/ref/tags/factory-stage-" + head:
        return { ref: tag, object: { type: "commit", sha: tagTarget } };
      case ROOT + "/actions/workflows/438552919":
        return { id: 438552919, path: completionPath, state: "active" };
      case ROOT + "/contents/" + completionPath + "?ref=" + head:
        return { type: "file", path: completionPath, sha: workflowBlob };
      default:
        throw Error("Unexpected request");
    }
  } };
}

test("the scoped GitHub response can verify the exact protected observation trial tag", async () => {
  assert.equal(await immutableStageTag(provider(pinned), head, rulesetId, { trialPolicy: policy }), true);
});

test("generic callers, mismatched rule revisions, and a moved tag cannot use the scoped record", async () => {
  assert.equal(await immutableStageTag(provider(pinned), head, rulesetId), false);
  const revision = { ...pinned, updated_at: "2026-12-02T16:01:52.847Z" };
  assert.equal(await immutableStageTag(provider(revision), head, rulesetId, { trialPolicy: policy }), false);
  assert.equal(await immutableStageTag(provider({ ...revision, bypass_actors: [] }), head, rulesetId, { trialPolicy: policy }), false);
  const bypass = { ...pinned, bypass_actors: [{ actor_id: 1 }] };
  assert.equal(await immutableStageTag(provider(bypass), head, rulesetId, { trialPolicy: policy }), false);
  assert.equal(await immutableStageTag(provider(pinned, "f".repeat(40)), head, rulesetId, { trialPolicy: policy }), false);
});

test("owner approval still requires the live explicit empty bypass list and exact reviewed revision", async () => {
  const options = { trialPolicy: policy, requireReviewedOwner: true };
  assert.equal(await immutableStageTag(provider(pinned), head, rulesetId, options), false);
  assert.equal(await immutableStageTag(provider({ ...pinned, bypass_actors: [] }), head, rulesetId, options), true);
  const revision = { ...pinned, bypass_actors: [], updated_at: "2026-12-02T16:01:52.847Z" };
  assert.equal(await immutableStageTag(provider(revision), head, rulesetId, options), false);
});

test("completion preflight supports the scoped runtime but still strictly verifies a quota approval", async () => {
  const profile = selectProfile("ticket", "observation-trial");
  assert.equal(profile.ok, true);
  const lifecycle = {
    kind: "ticket",
    head,
    policyId: profile.digest,
    observationTrial: serializeObservationTrialPolicy(policy),
    runnerBudget: { profile: profile.profile },
  };
  const input = {
    api: provider(pinned),
    lifecycle,
    identity: { workflowSha: head },
    env: { FACTORY_METERED_COMPLETION: "reserved", FACTORY_METERED_COMPLETION_ACTOR_ID: "356310548" },
  };
  assert.deepEqual(await preflightCompletion({ ...input, allowTrialRuleset: true }), { ok: true });
  assert.deepEqual(await preflightCompletion(input), { ok: false, reason: "HOLD_COMPLETION_WORKFLOW_AUTHORITY" });
});
