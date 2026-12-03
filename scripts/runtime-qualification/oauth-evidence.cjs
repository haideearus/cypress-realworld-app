const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { createPublicKey } = require("node:crypto");
const { keyFingerprint, sealFingerprint } = require("./fingerprint-exchange.cjs");

const source = "020a241be76713ad9f7d12f63e6402c8132e6df4";
const step = "Bind existing OAuth credential without inference";
const branch = "refs/heads/factory-calibration/v3-runtime-020a241b-lf";

function checkProviderScope(
  { repoId, actorId, runId, attempt, ref, event, job },
  checkout,
  workflowBlob
) {
  if (
    repoId !== "1453935262" ||
    actorId !== "101267861" ||
    typeof runId !== "string" ||
    !/^[1-9]\d{0,19}$/.test(runId) ||
    attempt !== "1" ||
    ref !== branch ||
    event !== "push" ||
    job !== "qualification" ||
    checkout !== source ||
    typeof workflowBlob !== "string" ||
    !/^[a-f0-9]{40}$/.test(workflowBlob)
  )
    throw Error("AUTH_SCOPE_MISMATCH");
  return { repositoryId: repoId, ownerId: actorId, runId, attempt: 1, checkout, workflowBlob };
}

function authEvidence(secret, scope, operatorKey, selectRoute) {
  if (!Buffer.isBuffer(secret) || secret.length < 32 || secret.length > 4096)
    return { status: "AUTH_SECRET_MISSING" };
  try {
    if (selectRoute(secret) !== true) return { status: "AUTH_ROUTE_UNCONFIRMED" };
    return {
      status: "AUTH_OAUTH_ROUTE_SELECTED_OFFLINE",
      envelope: sealFingerprint(secret, scope, operatorKey),
    };
  } catch {
    return { status: "AUTH_PROBE_INTERNAL_HOLD" };
  }
}

function networkIsolated() {
  const v4 = fs.readFileSync("/proc/net/route", "utf8").trim();
  const v6 = fs.readFileSync("/proc/net/ipv6_route", "utf8").trim();
  return (
    v4.split("\n").length === 1 &&
    v6
      .split("\n")
      .filter(Boolean)
      .every((line) => line.endsWith(" lo"))
  );
}

function selectOAuthRoute(binary, home, secret) {
  const result = spawnSync(binary, ["auth", "status"], {
    env: {
      PATH: "/usr/bin:/bin",
      HOME: home,
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_OAUTH_TOKEN: secret.toString("utf8"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_AUTOUPDATER: "1",
    },
    cwd: home,
    encoding: "utf8",
    killSignal: "SIGKILL",
    timeout: 8000,
    maxBuffer: 16384,
  });
  try {
    const status = JSON.parse(result.stdout);
    return result.status === 0 && status.loggedIn === true && status.authMethod === "oauth_token";
  } catch {
    return false;
  }
}

if (require.main === module) {
  const [repoId, actorId, runId, attempt, ref, event, job, checkout, workflowBlob, binary, home] =
    process.argv.slice(2);
  let secret;
  let result = { status: "AUTH_PROBE_INTERNAL_HOLD" };
  try {
    const scope = checkProviderScope(
      { repoId, actorId, runId, attempt, ref, event, job },
      checkout,
      workflowBlob
    );
    const pin = require("./operator-public.json");
    const key = createPublicKey(pin.operatorPublicKey);
    if (
      pin.version !== 1 ||
      pin.operatorKey !== keyFingerprint(key) ||
      !/^[a-f0-9]{64}$/.test(pin.nonce)
    )
      throw Error("AUTH_SCOPE_MISMATCH");
    if (!networkIsolated()) {
      result = { status: "AUTH_NETWORK_ISOLATION_UNAVAILABLE" };
    } else {
      secret = fs.readFileSync(0);
      result = authEvidence(
        secret,
        { ...scope, nonce: pin.nonce, operatorKey: pin.operatorKey },
        key,
        (value) => selectOAuthRoute(binary, home, value)
      );
    }
  } catch {
    // Keep subprocess output, credentials and account fields private.
  } finally {
    secret?.fill(0);
  }
  console.log(result.status);
  if (result.envelope) console.log(result.envelope);
  else process.exitCode = 1;
}

module.exports = { authEvidence, checkProviderScope, source, step };
