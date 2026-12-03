const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const c = require("../factory/lifecycle-contract.cjs");
const authority = require("../factory/runtime-authority.cjs");
const runtime = require("../factory/model-runtime.cjs");
const { assertZeroCostConfig } = require("../factory/cost-guard.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const f = require("./helpers/runtime-fixture.cjs");

const initialClock = Date.parse("2026-11-29T18:00:00.000Z");
const issue = 313;

function fixture(t, { installed = true, role = "code", event, patch = () => {} } = {}) {
  const cost = f.cost();
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "factory-pilot-fixture-"));
  t.after(() => fs.rmSync(runnerTemp, { recursive: true, force: true }));
  const toolPolicy = f.toolPolicy(role);
  const grant = f.grant(role, toolPolicy);
  grant.lifecycleId = "lc-" + c.hash("issue:" + issue);
  grant.identity.workflowPath = STAGE_WORKFLOW;
  if (role === "code") grant.head = grant.identity.head = grant.identity.workflowSha;
  const sha = grant.identity.workflowSha;
  Object.assign(cost.env, {
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_JOB: "stage",
    GITHUB_RUN_ID: grant.identity.runId,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "356310548",
    GITHUB_WORKFLOW_SHA: sha,
    GITHUB_REF: "refs/tags/factory-stage-" + sha,
    GITHUB_WORKFLOW_REF: `haideearus/cypress-realworld-app/${STAGE_WORKFLOW}@refs/tags/factory-stage-${sha}`,
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ORDINARY_PILOT_ISSUE: String(issue),
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    RUNNER_TEMP: runnerTemp,
  });
  const { policyDigest } = assertZeroCostConfig({
    ...cost,
    requiresModel: true,
    now: initialClock,
  });
  const capability = {
    version: 3,
    kind: "ordinary-first-pass-pilot",
    runtime: f.runtime,
    verified: true,
    helperCoverage: "unknown",
    cleanupReserveMs: 100,
    controllerVersion: authority.controllerVersion(),
    sdkLockDigest: authority.sdkLockDigest(),
    roles: ["code", "review"],
    scope: {
      issue,
      criteriaHash: grant.acceptanceDigest,
      policyId: grant.policyId,
      expiresAt: "2026-11-29T19:00:00.000Z",
    },
    hostedEvidence: {
      repositoryId: "1453935262",
      workflowId: "450",
      runId: "501",
      jobId: "502",
      environmentId: "503",
      protectionRuleId: "504",
      runAttempt: 1,
      checkout: "c".repeat(40),
      workflowBlob: "d".repeat(40),
      observedAt: "2026-11-29T17:55:00.000Z",
      terminalDigest: c.hash("host fixture, never a provider receipt"),
      costPolicyDigest: policyDigest,
      normalCloseMs: 25,
      abortProcessExitMs: 40,
    },
  };
  let clock = initialClock;
  let calls = 0;
  let authCalls = 0;
  const receipts = [];
  const launch = async () => {
    authCalls++;
    return { ok: true, policyDigest };
  };
  const options = {
    ...cost,
    capability,
    authorizeLaunch: launch,
    now: () => clock,
    elapsedNow: () => 0,
    sessionIdFactory: () => f.sessionId,
    onStructuredOutput: async () => {},
    scanOutput: async () => ({ clean: true }),
    query: async function* () {
      calls++;
      yield event || f.result(3, { structured_output: { verdict: "approve" } });
    },
  };
  const request = {
    role,
    grant,
    prompt: "synthetic first-pass fixture",
    toolPolicy,
    runnerDeadlineAt: initialClock + 1000,
    onReceipt: (receipt) => receipts.push(receipt),
  };
  patch({
    options,
    request,
    capability,
    env: cost.env,
    setClock: (value) => {
      clock = value;
    },
  });
  if (installed && typeof authority.installedPilotCapability === "function") {
    const sealed = structuredClone(capability);
    t.mock.method(authority, "installedPilotCapability", (name, scope) =>
      name === role &&
      scope.issue === issue &&
      scope.criteriaHash === sealed.scope.criteriaHash &&
      scope.policyId === sealed.scope.policyId
        ? structuredClone(sealed)
        : null
    );
  }
  return {
    run: () => runtime.createRuntime(options).runIncludedStage(request),
    receipts,
    calls: () => calls,
    authCalls: () => authCalls,
    capability,
  };
}

test("an installed exact first-pass pilot is an ordinary code grant with authenticated token observations", async (t) => {
  const s = fixture(t);
  const result = await s.run();
  assert.equal(result.status, "completed");
  assert.equal(s.calls(), 1);
  assert.equal(s.authCalls(), 1);
  assert.equal(result.usageComplete, false);
  assert.equal(s.receipts.at(-1).reportedComplete, true);
  assert.equal(runtime.capabilityStatus(() => s.capability).verified, false);
});

test("an inline pilot shape cannot authorize even the injected SDK transport", async (t) => {
  const s = fixture(t, { installed: false });
  assert.equal((await s.run()).reason, "HOLD_RUNTIME_CAPABILITY");
  assert.deepEqual([s.calls(), s.authCalls()], [0, 0]);
});

test("the actual registry selector isolates a unique sealed first-pass record from full readiness", (t) => {
  const { capability } = fixture(t, { installed: false });
  const file = path.resolve(__dirname, "../factory/runtime-capabilities.json");
  const record = { digest: c.hash(capability), proof: capability };
  const registry = { version: 1, records: [record] };
  const originalRead = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (target, ...args) =>
    target === file ? JSON.stringify(registry) : originalRead(target, ...args)
  );
  const { issue, criteriaHash, policyId, expiresAt } = capability.scope;
  const scope = { issue, criteriaHash, policyId, now: initialClock };
  assert.deepEqual(authority.installedPilotCapability("code", scope), capability);
  assert.deepEqual(authority.installedPilotCapability("review", scope), capability);
  assert.equal(authority.installedPilotCapability("discover", scope), null);
  assert.equal(
    authority.installedPilotCapability("code", { ...scope, now: Date.parse(expiresAt) }),
    null
  );
  assert.equal(authority.installedRoleCapability("code"), null);
  registry.records.push(record);
  assert.equal(authority.installedPilotCapability("code", scope), null);
});

test("the scoped pilot rejects a different issue, acceptance, profile, broad pickup, or rerun", async (t) => {
  for (const patch of [
    ({ env }) => {
      env.FACTORY_ORDINARY_PILOT_ISSUE = "314";
    },
    ({ request }) => {
      request.grant.acceptanceDigest = c.hash("different criteria");
    },
    ({ request }) => {
      request.grant.policyId = c.hash("different profile");
    },
    ({ env }) => {
      env.FACTORY_ORDINARY_PICKUP_ENABLED = "true";
    },
    ({ request, env }) => {
      request.grant.identity.runAttempt = 2;
      env.GITHUB_RUN_ATTEMPT = "2";
    },
  ]) {
    const s = fixture(t, { patch });
    assert.equal((await s.run()).reason, "HOLD_RUNTIME_CAPABILITY");
    assert.equal(s.calls(), 0);
    t.mock.restoreAll();
  }
});

test("the final boundary rejects an absent protected launch check and expiry after revalidation", async (t) => {
  const missing = fixture(t, {
    patch: ({ options }) => {
      delete options.authorizeLaunch;
    },
  });
  assert.equal((await missing.run()).reason, "HOLD_STAGE_LAUNCH");
  assert.equal(missing.calls(), 0);
  t.mock.restoreAll();
  const expired = fixture(t, {
    patch({ options, capability, setClock }) {
      capability.scope.expiresAt = new Date(initialClock + 100).toISOString();
      const authorize = options.authorizeLaunch;
      options.authorizeLaunch = async () => {
        setClock(initialClock + 200);
        return authorize();
      };
    },
  });
  assert.equal((await expired.run()).reason, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(expired.calls(), 0);
});

test("the exact pilot grant cannot invoke the SDK twice in the same runner job", async (t) => {
  const s = fixture(t);
  assert.equal((await s.run()).status, "completed");
  assert.equal((await s.run()).reason, "HOLD_FIRST_PASS_LAUNCH_ALREADY_USED");
  assert.equal(s.calls(), 1);
});

test("the first-pass launch witness cannot carry SDK launch past expiry or runner deadline", async (t) => {
  for (const { time, reason } of [
    { time: initialClock + 200, reason: "HOLD_RUNTIME_CAPABILITY" },
    { time: initialClock + 1000, reason: "RUNNER_RESOURCES_EXHAUSTED" },
  ]) {
    const s = fixture(t, {
      patch({ capability, setClock }) {
        capability.scope.expiresAt = new Date(initialClock + 100).toISOString();
        const write = fs.writeFileSync;
        t.mock.method(fs, "writeFileSync", (file, ...args) => {
          write(file, ...args);
          if (path.basename(file).startsWith("factory-first-pass-launch-")) setClock(time);
        });
      },
    });
    assert.equal((await s.run()).reason, reason);
    assert.equal(s.calls(), 0);
    t.mock.restoreAll();
  }
});

test("the pilot cannot invoke checkpoint restoration", async (t) => {
  const s = fixture(t, {
    patch({ options }) {
      options.codeRecovery = () => assert.fail("a first pass has no recovery hook");
    },
  });
  assert.equal((await s.run()).reason, "CHECKPOINT_UNTRUSTED");
  assert.equal(s.calls(), 0);
});

test("a genuine-shaped quota event holds a pilot attempt with no automatic resume receipt", async (t) => {
  const s = fixture(t, {
    role: "review",
    event: {
      type: "rate_limit_event",
      session_id: f.sessionId,
      rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: 1796068800 },
    },
  });
  const result = await s.run();
  assert.equal(s.calls(), 1);
  assert.equal(result.reason, "HOLD_FIRST_PASS_PROVIDER_WAIT");
  assert.equal(result.reservedRetained, true);
  assert.equal(result.nextEligibleAt, undefined);
  assert.equal(runtime.readProviderWait(result), null);
});
