const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const digest = (data) => createHash("sha256").update(data).digest("hex");
const sha = (value, size) =>
  typeof value === "string" &&
  value.length === size &&
  /^[a-f0-9]+$/.test(value);
const calibrationDigest =
  "03f7b2b830e9b5fb95d81d8f050ac2e62a473135d1ba1003710d9183c9e2b490";
const runtime = "factory-supervisor-sdk@0.3.322";
const sourcePin = Object.freeze({
  commit: "18f95a47fcb72dc5de804976fb1df30aec3ca8a3",
  controllerDigest:
    "8dc0c0dcd7c6a1d42583b806a3e85236cb9e6a01951c9db4f3d109348570932b",
  sdkLockDigest:
    "adcb4a8512f74eef2066e1cd036dde112e36057af8126392ada6a9f3556ccf29",
});
const standardPlatform = {
  runId: 46829102213,
  jobId: 143281546767,
  commit: "d866a04ef33bf0ea294b0d6f8a88f904e3f0a475",
};

function isolatedEnvironment(directory, source = process.env) {
  const inherited = Object.fromEntries(
    ["PATH", "SYSTEMROOT", "SystemRoot", "WINDIR", "LANG", "LC_ALL"]
      .filter((name) => typeof source[name] === "string")
      .map((name) => [name, source[name]]),
  );
  return {
    ...inherited,
    HOME: directory,
    USERPROFILE: directory,
    APPDATA: directory,
    LOCALAPPDATA: directory,
    TMPDIR: directory,
    TMP: directory,
    TEMP: directory,
    XDG_CONFIG_HOME: directory,
    XDG_DATA_HOME: directory,
    XDG_CACHE_HOME: directory,
    TEMP: directory,
    TMP: directory,
    TMPDIR: directory,
    CLAUDE_CONFIG_DIR: path.join(directory, ".claude"),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
  };
}

function checkCalibration(bytes) {
  if (!Buffer.isBuffer(bytes) || digest(bytes) !== calibrationDigest)
    throw Error("CALIBRATION_DIGEST_MISMATCH");
  const record = JSON.parse(bytes);
  const job = record.jobs.find((item) => item.jobId === standardPlatform.jobId);
  if (
    record.repository !== "haideearus/cypress-realworld-app" ||
    record.repositoryId !== 1453935262 ||
    record.runId !== standardPlatform.runId ||
    record.headSha !== standardPlatform.commit ||
    record.attempt !== 1 ||
    record.artifacts !== 0 ||
    job?.runnerAssigned !== true ||
    job.runnerGroup !== "GitHub Actions" ||
    job.labels.length !== 1 ||
    job.labels[0] !== "ubuntu-latest" ||
    job.conclusion !== "cancelled" ||
    job.declaredTimeoutMs !== 60000 ||
    Date.parse(job.completedAt) - Date.parse(job.startedAt) !==
      job.allocatedElapsedMs ||
    job.allocatedElapsedMs - job.declaredTimeoutMs !==
      job.elapsedBeyondDeclaredMs
  )
    throw Error("CALIBRATION_SCOPE_MISMATCH");
  return {
    kind: "historical-platform-timeout",
    runId: record.runId,
    jobId: job.jobId,
    attempt: 1,
    commit: record.headSha,
    timeoutObservedTailMs: job.elapsedBeyondDeclaredMs,
    sha256: calibrationDigest,
  };
}

const fixtureNames = [
  "roleFilePolicy",
  "checkpoint",
  "resetRejection",
  "modelWatchdog",
  "timeoutEvidence",
  "heldRecovery",
  "packetTransport",
  "packetSettlement",
  "stagedHandoff",
  "watchdogContinuation",
  "seededValidation",
  "pickupTimestamps",
  "seedDeadline",
  "expiredReviewObserver",
];
const closedMs = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 60000;

function observationReport({
  commit,
  controllerDigest,
  sdkLockDigest,
  calibration,
  fixtures,
  localSdk,
}) {
  if (
    !sha(commit, 40) ||
    !sha(controllerDigest, 64) ||
    !sha(sdkLockDigest, 64) ||
    calibration?.sha256 !== calibrationDigest ||
    calibration.timeoutObservedTailMs !== 2000
  )
    throw Error("QUALIFICATION_SOURCE_UNVERIFIED");
  const measured =
    localSdk?.state === "measured" &&
    sha(localSdk.sdkSha256, 64) &&
    sha(localSdk.binarySha256, 64) &&
    localSdk.configRemoved === true &&
    [
      localSdk.initializedMs,
      localSdk.normalCloseMs,
      localSdk.abortProcessExitMs,
    ].every(closedMs);
  const record = {
    version: 1,
    kind: "model-free-runtime-observation",
    verdict: "HOLD_RUNTIME_CAPABILITY",
    runtime,
    modelCalls: 0,
    source: { commit, controllerDigest, sdkLockDigest },
    platform: {
      name: process.platform,
      arch: process.arch,
      node: process.version,
    },
    calibration: {
      kind: "historical-platform-timeout",
      runId: standardPlatform.runId,
      jobId: standardPlatform.jobId,
      attempt: 1,
      commit: standardPlatform.commit,
      timeoutObservedTailMs: calibration.timeoutObservedTailMs,
      sha256: calibrationDigest,
    },
    localFixtures: Object.fromEntries(
      fixtureNames.map((name) => [
        name,
        fixtures?.[name] === "passed" ? "passed" : "held",
      ]),
    ),
    localSdk: measured
      ? {
          state: "measured",
          sdkSha256: localSdk.sdkSha256,
          binarySha256: localSdk.binarySha256,
          initializedMs: localSdk.initializedMs,
          normalCloseMs: localSdk.normalCloseMs,
          abortProcessExitMs: localSdk.abortProcessExitMs,
          configRemoved: true,
        }
      : {
          state: "held",
          reason: [
            "SDK_NOT_REQUESTED",
            "SDK_INSTALL_UNAVAILABLE",
            "SDK_OFFLINE_CACHE_UNAVAILABLE",
            "SDK_PROCESS_UNVERIFIED",
            "SDK_BINARY_UNVERIFIED",
            "SDK_DEADLINE_UNVERIFIED",
            "SDK_LOCK_MISMATCH",
            "SDK_STARTUP_UNAVAILABLE",
            "SDK_CHILD_UNVERIFIED",
            "SDK_EXIT_PRECEDED_WATCHDOG",
            "SDK_CONFIG_NOT_REMOVED",
            "SDK_BINARY_CHANGED",
            "SDK_PACKAGE_FILES_UNVERIFIED",
          ].includes(localSdk?.reason)
            ? localSdk.reason
            : "SDK_PROCESS_UNVERIFIED",
        },
    hostedProvider: {
      provenance: "unverified",
      subscriptionRoute: "unverified",
      runtimeWatchdog: "unverified",
      modelFilePermissions: "unverified",
      checkpointRecovery: "unverified",
      resetSignal: "unverified",
      helperCoverage: "unknown",
    },
  };
  return { ...record, evidenceDigest: digest(JSON.stringify(record)) };
}

function runFixtures(source, env) {
  const model = "scripts/tests/factory-model-runtime.test.cjs";
  const checkpoint = "scripts/tests/factory-checkpoint.test.cjs";
  const tasks = {
    roleFilePolicy: [model, "role builders|write permissions"],
    checkpoint: [checkpoint, "checkpoint|scanner"],
    resetRejection: [model, "provider rejection|rate wait"],
    modelWatchdog: [model, "watchdog|interruption_retains"],
    timeoutEvidence: ["scripts/tests/factory-code-timeout-receipt.test.cjs",
      "oversized watchdog|protected observer ID|held coding recovery"],
    heldRecovery: ["scripts/tests/factory-pilot-code-rebase.test.cjs",
      "exact companion settlement|carries the complete 1316993ms|real bound scoped-code owner"],
    packetTransport: ["scripts/tests/factory-code-timeout-receipt.test.cjs",
      "valid completed bundle|compressed coding packets hold|valid provider wait|small completed coding packets|irreducible coding packet", 5],
    watchdogContinuation: ["scripts/tests/factory-pilot-code-rebase.test.cjs", "authenticated queued watchdog|watchdog continuation rejects|stock stopped ledger CAS", 16],
    seededValidation: ["scripts/tests/factory-seeded-ticket-code.test.cjs", "explicit watchdog permit|validation denies edits|observer holds an exact seed workflow|modified seed patch|seed launch requires|seed receipts replay", 6],
    expiredReviewObserver: ["scripts/tests/factory-stopped-review-retry-evidence.test.cjs", "expired observer", 2],
    seedDeadline: ["scripts/tests/factory-ticket-code.test.cjs", "seed validation gives Claude the reserved job time before cleanup", 1],
    pickupTimestamps: ["scripts/tests/factory-supervision-protection.test.cjs", "the first attempt may be created after the run|the attempt must still be from the armed", 2],
    stagedHandoff: ["scripts/tests/factory-ordinary-handoff.test.cjs",
      "the staged successor|the unspent successor|successor admission replays|incomplete product protection|existing #372 first-main gates|hosted triage and settlement|the funded pickup witness|the successor only starts", 20],
    packetSettlement: ["scripts/tests/factory-stage-transport.test.cjs",
      "receipt-only ordinary coding|Stop retains the authenticated receipt-only usage|receipt-only accounting conflicts|receipt-only overflow preserves", 4],
  };
  return Object.fromEntries(
    Object.entries(tasks).map(([name, [file, pattern, expectedCount]]) => {
      try {
        const output = execFileSync(
          process.execPath,
          [
            "--preserve-symlinks",
            "--preserve-symlinks-main",
            "--test",
            "--test-name-pattern",
            pattern,
            file,
          ],
          {
            cwd: source,
            env,
            encoding: "utf8",
            timeout: 30000,
            maxBuffer: 1024 * 1024,
            stdio: "pipe",
          },
        );
        const count = Number(/^# pass (\d+)$/m.exec(output)?.[1]);
        // Node can report a passing file wrapper when the name filter selects no tests.
        const passed = !/^1\.\.0(?:\s|$)/m.test(output) &&
          (expectedCount === undefined ? count > 0 : count === expectedCount);
        return [name, passed ? "passed" : "held"];
      } catch {
        return [name, "held"];
      }
    }),
  );
}

function measuredSdk(source, scratch, env) {
  const runtimeTools = path.join(source, "scripts/factory/runtime-tools");
  const cachedObjects = path.resolve(__dirname, "../runtime-npm-cache/_cacache");
  const privateCache = path.join(scratch, "npm-cache");
  const npm = [
    path.join(
      path.dirname(process.execPath),
      "node_modules/npm/bin/npm-cli.js",
    ),
    path.join(
      path.dirname(process.execPath),
      "../lib/node_modules/npm/bin/npm-cli.js",
    ),
  ].find(fs.existsSync);
  try {
    fs.mkdirSync(privateCache, { mode: 0o700 });
    fs.cpSync(cachedObjects, path.join(privateCache, "_cacache"), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  } catch {
    return { state: "held", reason: "SDK_OFFLINE_CACHE_UNAVAILABLE" };
  }
  try {
    if (!npm) throw Error("npm unavailable");
    const userConfig = path.join(scratch, "npm-user.conf");
    const globalConfig = path.join(scratch, "npm-global.conf");
    fs.writeFileSync(userConfig, "", { flag: "wx", mode: 0o600 });
    fs.writeFileSync(globalConfig, "", { flag: "wx", mode: 0o600 });
    execFileSync(
      process.execPath,
      [
        npm,
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--fund=false",
        "--offline",
        `--cache=${privateCache}`,
        "--registry=https://registry.npmjs.org",
        "--fetch-retries=0",
        "--fetch-timeout=20000",
        `--userconfig=${userConfig}`,
        `--globalconfig=${globalConfig}`,
      ],
      {
        cwd: runtimeTools,
        env,
        timeout: 180000,
        maxBuffer: 1024 * 1024,
        stdio: "pipe",
      },
    );
  } catch {
    return { state: "held", reason: "SDK_INSTALL_UNAVAILABLE" };
  }
  try {
    const output = execFileSync(
      process.execPath,
      [path.join(__dirname, "sdk-child.cjs"), runtimeTools, scratch],
      {
        cwd: scratch,
        env,
        timeout: 65000,
        encoding: "utf8",
        maxBuffer: 32000,
        stdio: "pipe",
      },
    );
    return JSON.parse(output);
  } catch {
    return { state: "held", reason: "SDK_PROCESS_UNVERIFIED" };
  }
}

function qualify({ repository, commit, calibrationFile, withSdk = false }) {
  if (
    commit !== sourcePin.commit ||
    typeof repository !== "string" ||
    typeof calibrationFile !== "string"
  )
    throw Error("QUALIFICATION_SOURCE_UNVERIFIED");
  const calibration = checkCalibration(fs.readFileSync(calibrationFile));
  const root = fs.realpathSync(repository);
  const scratch = fs.mkdtempSync(path.join(__dirname, ".qualification-"));
  const opts = {
    env: isolatedEnvironment(scratch),
    timeout: 45000,
    maxBuffer: 1024 * 1024,
  };
  try {
    const archive = path.join(scratch, "source.tar");
    const source = fs.mkdirSync(path.join(scratch, "source"), {
      recursive: true,
    });
    execFileSync(
      "git",
      [
        "-c",
        `safe.directory=${root.replace(/\\/g, "/")}`,
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.eol=lf",
        "-C",
        root,
        "archive",
        "--format=tar",
        `--output=${archive}`,
        commit,
        "scripts/factory",
        "scripts/tests",
      ],
      opts,
    );
    execFileSync("tar", ["-xf", archive, "-C", source], opts);
    const result = execFileSync(
      process.execPath,
      [
        "--preserve-symlinks",
        "-e",
        "const a = require(process.argv[1]); process.stdout.write(JSON.stringify([a.controllerVersion(), a.sdkLockDigest()]));",
        path.join(source, "scripts/factory/runtime-authority.cjs"),
      ],
      { ...opts, cwd: source, encoding: "utf8" },
    );
    const [controllerDigest, sdkLockDigest] = JSON.parse(result);
    if (
      controllerDigest !== sourcePin.controllerDigest ||
      sdkLockDigest !== sourcePin.sdkLockDigest
    )
      throw Error("QUALIFICATION_SOURCE_UNVERIFIED");
    const fixtures = runFixtures(source, opts.env);
    const localSdk = withSdk
      ? measuredSdk(source, scratch, opts.env)
      : { reason: "SDK_NOT_REQUESTED" };
    return observationReport({
      commit,
      controllerDigest,
      sdkLockDigest,
      calibration,
      fixtures,
      localSdk,
    });
  } finally {
    const resolved = fs.realpathSync(scratch);
    if (path.dirname(resolved) !== fs.realpathSync(__dirname) ||
        !path.basename(resolved).startsWith(".qualification-"))
      throw Error("QUALIFICATION_SCRATCH_OUTSIDE_OPERATOR");
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const [repository, commit, calibrationFile, mode, ...extra] =
      process.argv.slice(2);
    if (extra.length || ![undefined, "--with-sdk"].includes(mode))
      throw Error("Invalid usage");
    console.log(
      JSON.stringify(
        qualify({
          repository,
          commit,
          calibrationFile,
          withSdk: mode === "--with-sdk",
        }),
        null,
        2,
      ),
    );
  } catch {
    console.error("HOLD_QUALIFICATION_INPUT");
    process.exitCode = 1;
  }
}

module.exports = {
  isolatedEnvironment,
  checkCalibration,
  observationReport,
  qualify,
};
