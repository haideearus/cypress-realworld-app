const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const ix = require("../factory/native-ci-index.cjs");
const { observeFirstMainCI } = require("../factory/main-ci-protection.cjs");

const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
const repository = { id: 1453935262, full_name: ROOT.slice(7), private: false };
const head = "1".repeat(40);
const candidate = "2".repeat(40);
const base = "3".repeat(40);
const runId = "666";
const mergeGrantId = "merge:one";
const grantId = "main:one";
const policyId = "a".repeat(64);
const release = "release-one";
const ciJobs = Object.entries(ix.CI_TIMEOUTS).map(([key, timeoutMinutes]) =>
  ({ key, timeoutMinutes, cleanupMs: 300999, recordsTokens: false }));
const spec = { job: "app", environment: "factory-pr-quota-ci-app", id: 29289038801 };

function fixture(workflowBlob = ix.CI_WORKFLOW_BLOB) {
  const jobs = workflowBlob === ix.CI_WORKFLOW_BLOB ? ciJobs :
    [{ key: "verify", timeoutMinutes: 57, cleanupMs: ix.CI_CLEANUP_MS, recordsTokens: false }];
  const worstCase = jobs.reduce((sum, job) => sum + job.timeoutMinutes * 60000 + job.cleanupMs, 0);
  const raw = { id: Number(runId), run_attempt: 1, check_suite_id: 723,
    workflow_id: 414781558, event: "push", path: ix.CI_WORKFLOW, head_branch: "main", head_sha: head,
    actor: bot, triggering_actor: bot, repository, head_repository: repository,
    conclusion: null, status: "waiting" };
  const grant = { phase: "ci", status: "reserved", runnerMs: worstCase,
    run: { runId, runAttempt: 1, head }, identity: { head } };
  const lifecycle = { kind: "release", id: release, sourceKey: "release:" + head,
    head, phase: "ci", status: "running", legacy: null, policyId,
    runnerBudget: { profile: { jobs: { ci: structuredClone(jobs) } }, grants: { [grantId]: grant } } };
  const ticket = { kind: "ticket", issue: 41, sourceKey: "issue:41", legacy: null,
    id: "ticket-one", head: candidate,
    policyId: "5".repeat(64), runnerBudget: { profile: { firstMainReserveMs: worstCase },
      grants: { [mergeGrantId]: { phase: "merge", status: "settled",
      identity: { head: candidate }, run: { head: candidate, requestKey: mergeGrantId } } } } };
  const item = { ticketId: ticket.id, head: candidate, base, actorId: String(bot.id),
    repositoryId: String(repository.id), releaseSha: head, resolution: null,
    mergeGrantId, ticketPolicyId: ticket.policyId, profileId: policyId, runnerMs: worstCase };
  const snapshot = { ref: "4".repeat(40), state: { stopped: false, sources: { [lifecycle.sourceKey]: release }, nativeMerges: { 51: item } } };
  const route = { target: { event: "push", headBranch: "main", head, workflowSha: head,
    pullRequest: null, repositoryId: String(repository.id), actorId: String(bot.id), workflowBlob } };
  const binding = { runId, workflowId: "414781558", triggeringActorId: String(bot.id), pullRequest: null };
  const reads = new Map([
    [ROOT + "/branches/main", { name: "main", protected: true, commit: { sha: head } }],
    [ROOT + "/actions/runs/" + runId, raw],
    [ROOT + "/actions/variables/FACTORY_LIFECYCLE_MODE", { name: "FACTORY_LIFECYCLE_MODE", value: "runner-time" }],
    [ROOT + "/actions/variables/FACTORY_NATIVE_CI_RECEIVER", { name: "FACTORY_NATIVE_CI_RECEIVER", value: "offrunner-reserved" }],
    [ROOT + "/actions/variables/FACTORY_NATIVE_CI_SETTLEMENT", { name: "FACTORY_NATIVE_CI_SETTLEMENT", value: "supervised" }],
    [ROOT + "/actions/variables/FACTORY_METERED_COMPLETION", { name: "FACTORY_METERED_COMPLETION", value: "reserved" }],
    [ROOT + "/actions/variables/FACTORY_DEPLOYMENT_HOLD", { name: "FACTORY_DEPLOYMENT_HOLD", value: "true" }],
    [ROOT + "/actions/variables/FACTORY_ENABLED", { name: "FACTORY_ENABLED", value: "true" }],
    [ROOT + "/actions/variables/FACTORY_AUTOMATION_ENABLED", { name: "FACTORY_AUTOMATION_ENABLED", value: "true" }],
    [ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE", { name: "FACTORY_ORDINARY_PILOT_ISSUE", value: "41" }],
    [ROOT + "/actions/variables/FACTORY_ORDINARY_PICKUP_ENABLED", { name: "FACTORY_ORDINARY_PICKUP_ENABLED", value: "false" }],
    [ROOT + "/pulls/51", { number: 51, state: "closed", merged: true, draft: false, merged_by: bot,
      merge_commit_sha: head, head: { sha: candidate, ref: "agent/factory-41", repo: repository },
      base: { sha: base, ref: "main", repo: repository } }],
    [ROOT + "/git/commits/" + head, { sha: head, parents: [{ sha: base }] }],
    [ROOT + "/contents/" + ix.CI_WORKFLOW + "?ref=" + head,
      { type: "file", path: ix.CI_WORKFLOW, sha: workflowBlob }],
  ]);
  const store = { load: async () => ({ lifecycle: ticket }),
    selectRunnerProfile: () => ({ ok: true, digest: policyId }), now: () => 1000 };
  return { inputs: { read: async (path) => { assert.ok(reads.has(path), path); return reads.get(path); },
    store, found: { snapshot, binding, lifecycle, grantId, raw, route }, runId, spec,
    checkCost: () => true }, reads, item, raw, snapshot, ticket };
}

test("only an exact funded App-origin squash obtains a first-main pre-runner proof", async () => {
  const f = fixture();
  const proof = await observeFirstMainCI(f.inputs);
  assert.equal(proof.identity.head, head);
  assert.equal(proof.identity.pull, 51);
  assert.equal(proof.identity.mergeGrantId, mergeGrantId);
  assert.equal(proof.identity.runnerMs, 2100999);
  assert.equal(proof.scope.isPr, false);
  assert.equal(proof.scope.creators.deployment(bot), true);
  assert.equal(proof.scope.creators.status({ ...bot, id: 1 }), false);
  assert.equal(proof.scope.matchesDeploymentApp(null), true);
});

test("first-main combined verify requires its own exact workflow and runner allowance", async () => {
  const f = fixture(ix.COMBINED_CI_WORKFLOW_BLOB);
  assert.equal(await observeFirstMainCI(f.inputs), null);
  f.inputs.spec = { job: "verify", environment: "factory-pr-quota-ci-verify", id: 29289083488 };
  const proof = await observeFirstMainCI(f.inputs);
  assert.equal(proof.identity.runnerMs, 3720999);
  assert.equal(proof.identity.workflowBlob, ix.COMBINED_CI_WORKFLOW_BLOB);
  const [job] = f.inputs.found.lifecycle.runnerBudget.profile.jobs.ci;
  job.timeoutMinutes = 2;
  assert.equal(await observeFirstMainCI(f.inputs), null);
  job.timeoutMinutes = 57;
  f.reads.get(ROOT + "/contents/" + ix.CI_WORKFLOW + "?ref=" + head).sha = ix.CI_WORKFLOW_BLOB;
  assert.equal(await observeFirstMainCI(f.inputs), null);
});

test("mismatched main, missing escrow, expired costs, stop and reruns stay runnerless", async () => {
  for (const change of [
    ({ reads }) => { reads.get(ROOT + "/branches/main").commit.sha = candidate; },
    ({ snapshot }) => { snapshot.state.nativeMerges = {}; },
    ({ item }) => { item.runnerMs--; },
    ({ item }) => { delete item.ticketPolicyId; },
    ({ item }) => { item.ticketPolicyId = "6".repeat(64); },
    ({ ticket }) => { ticket.runnerBudget.profile.firstMainReserveMs--; },
    ({ inputs }) => { inputs.checkCost = () => false; },
    ({ snapshot }) => { snapshot.state.stopped = true; },
    ({ raw }) => { raw.run_attempt = 2; },
    ({ raw }) => { raw.actor = { ...bot, id: 7 }; },
    ({ inputs }) => { inputs.found.binding.triggeringActorId = "7"; },
    ({ reads }) => { reads.get(ROOT + "/pulls/51").merged = false; },
    ({ reads }) => { reads.get(ROOT + "/actions/variables/FACTORY_DEPLOYMENT_HOLD").value = "false"; },
    ({ reads }) => { reads.get(ROOT + "/actions/variables/FACTORY_ORDINARY_PILOT_ISSUE").value = "42"; },
  ]) {
    const f = fixture();
    change(f);
    assert.equal(await observeFirstMainCI(f.inputs), null);
  }
});
