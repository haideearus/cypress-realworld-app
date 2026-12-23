const test = require("node:test");
const assert = require("node:assert/strict");
const { qualificationReport } = require("../runtime-qualification/report.cjs");
const {
  assertNetworkIsolation,
  probeEnvironment,
} = require("../runtime-qualification/sdk-child.cjs");

const observation = {
  commit: "a".repeat(40),
  runId: "12345",
  runAttempt: "1",
  controllerDigest: "b".repeat(64),
  sdkLockDigest: "c".repeat(64),
  sdk: {
    state: "measured",
    sdkSha256: "d".repeat(64),
    binarySha256: "e".repeat(64),
    initializedMs: 384,
    normalCloseMs: 34,
    abortProcessExitMs: 13,
    normalExit: { code: 0, signal: null },
    abortExit: { code: null, signal: "SIGTERM" },
    configRemoved: true,
  },
};

test("a model-free observation is reproducible and never grants runtime authority", () => {
  const report = qualificationReport(observation);

  assert.equal(report.source.commit, observation.commit);
  assert.equal(report.run.id, observation.runId);
  assert.equal(report.sdk.abortProcessExitMs, 13);
  assert.deepEqual(report.sdk.abortExit, { code: null, signal: "SIGTERM" });
  assert.equal(report.qualification, "HOLD_RUNTIME_CAPABILITY");
  assert.equal(report.modelCalls, 0);
  assert.deepEqual(report.missingLiveEvidence, [
    "included-code",
    "independent-review",
    "interruption-within-reservation",
    "checkpoint-recovery",
    "provider-reset-signal",
  ]);
  assert.equal(Object.hasOwn(report, "verified"), false);
  assert.equal(report.evidenceDigest, qualificationReport(observation).evidenceDigest);
  assert.notEqual(
    report.evidenceDigest,
    qualificationReport({ ...observation, runId: "12346" }).evidenceDigest
  );
});

test("the report rejects reruns, missing measurements and injected authority fields", () => {
  for (const change of [
    { runAttempt: "2" },
    { commit: "main" },
    { sdk: { ...observation.sdk, configRemoved: false } },
    { sdk: { ...observation.sdk, abortProcessExitMs: 0 } },
    { sdk: { ...observation.sdk, normalExit: { code: 1, signal: null } } },
    { sdk: { ...observation.sdk, abortExit: { code: null, signal: "SIGSEGV" } } },
    { sdk: { ...observation.sdk, verified: true } },
  ]) {
    assert.throws(() => qualificationReport({ ...observation, ...change }));
  }
});

test("the native probe requires a fresh Linux network namespace with only loopback", () => {
  const offline = {
    platform: "linux",
    caller: "net:[123]",
    parent: "net:[456]",
    interfaces: ["lo"],
  };
  assert.doesNotThrow(() => assertNetworkIsolation(offline));

  for (const changed of [
    { platform: "win32" },
    { parent: offline.caller },
    { caller: "" },
    { interfaces: ["lo", "eth0"] },
  ]) {
    assert.throws(
      () => assertNetworkIsolation({ ...offline, ...changed }),
      /SDK_NETWORK_UNISOLATED/
    );
  }
});

test("the SDK child receives a clean profile and no ambient credentials or proxy settings", () => {
  const env = probeEnvironment("/private/probe", {
    PATH: "/usr/bin",
    CLAUDE_CODE_OAUTH_TOKEN: "synthetic",
    ANTHROPIC_API_KEY: "synthetic",
    GH_TOKEN: "synthetic",
    HTTPS_PROXY: "synthetic",
    NODE_OPTIONS: "synthetic",
    HOME: "/user/home",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/private/probe");
  assert.match(env.CLAUDE_CONFIG_DIR, /\.claude$/);
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
  assert.equal(env.CLAUDE_CODE_ENTRYPOINT, "sdk-ts");
  for (const name of [
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "GH_TOKEN",
    "HTTPS_PROXY",
    "NODE_OPTIONS",
  ]) {
    assert.equal(Object.hasOwn(env, name), false);
  }
});
