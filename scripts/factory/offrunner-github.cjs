const { createPrivateKey, sign } = require("node:crypto");
const { open } = require("node:fs/promises");
const { isAbsolute } = require("node:path");
const { GitHub } = require("./github.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { REPOSITORY } = require("./policy.cjs");

const REPOSITORY_ID = 1453935262;
const MAX_KEY_BYTES = 16384;
const HOSTED_SPONSOR = { appId: 5746792, installationId: 181647118 };
const QUOTA_APP = { appId: 6021221, installationId: 188163703 };
const denied = () => Error("Scoped GitHub App authentication unavailable");

const expectedPublicRepository = (repo) =>
  repo?.id === REPOSITORY_ID && repo.full_name === REPOSITORY && repo.private === false;

function signAppJwt(bytes, appId, clock) {
  const key = createPrivateKey(bytes);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 2048)
    throw denied();
  const encode = (part) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const now = Math.floor(clock / 1000);
  const input =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 540, iss: String(appId) });
  return input + "." + sign("RSA-SHA256", Buffer.from(input), key).toString("base64url");
}

function appJwtFromEnvironment(privateKey, appId, clock) {
  if (typeof privateKey !== "string" || privateKey.length === 0 ||
      Buffer.byteLength(privateKey) > MAX_KEY_BYTES) throw denied();
  const bytes = Buffer.from(privateKey);
  try {
    return signAppJwt(bytes, appId, clock);
  } finally {
    bytes.fill(0);
  }
}

async function appJwtFromFile(keyFile, appId, clock) {
  const file = await open(keyFile, "r");
  const bytes = Buffer.alloc(MAX_KEY_BYTES + 1);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > MAX_KEY_BYTES) throw denied();
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) throw denied();
    return signAppJwt(bytes.subarray(0, length), appId, clock);
  } finally {
    bytes.fill(0);
    await file.close();
  }
}

function validPermissions(permissions) {
  return (
    ["read", "write"].includes(permissions?.actions) &&
    permissions.contents === "write" &&
    Object.entries(permissions).every(
      ([scope, value]) =>
        ["actions", "contents"].includes(scope) || (scope === "pull_requests" && value === "read")
    )
  );
}

function createOffRunnerGitHub(options) {
  if (!validPermissions(options.permissions) || Object.hasOwn(options, "privateKey"))
    return Promise.reject(denied());
  return mintRepositoryClient(options);
}

// The quota App cannot mutate the ledger. Only the callback uses its token.
function createQuotaApprovalGitHub({ keyFile, fetch, now, signal }) {
  return mintRepositoryClient({
    ...QUOTA_APP, permissions: { deployments: "write" },
    keyFile, fetch, now, signal,
  });
}

function createHostedSponsorGitHub({ privateKey, fetch, now, signal }) {
  return mintRepositoryClient({
    ...HOSTED_SPONSOR, privateKey, fetch, now, signal,
    permissions: {
      actions: "write", contents: "write", pull_requests: "read", actions_variables: "read", issues: "read",
    },
  });
}

function createHostedQuotaGitHub({ privateKey, fetch, now, signal }) {
  return mintRepositoryClient({
    ...QUOTA_APP, privateKey, fetch, now, signal, permissions: { deployments: "write" },
  });
}

async function mintRepositoryClient({
  appId,
  installationId,
  keyFile,
  privateKey,
  permissions,
  fetch = globalThis.fetch,
  now = Date.now,
  signal,
}) {
  try {
    signal?.throwIfAborted();
    const fromFile = keyFile !== undefined;
    if (
      ![appId, installationId].every((id) => numericId(String(id))) ||
      fromFile === (privateKey !== undefined) ||
      (fromFile && (typeof keyFile !== "string" || !isAbsolute(keyFile) ||
        keyFile.length > 4096 || /^[\\/]{2}|[\x00-\x1f]/.test(keyFile)))
    )
      throw denied();
    const scope = { ...permissions };
    const transport = (url, options) => {
      signal?.throwIfAborted();
      return fetch(url, {
        ...options,
        signal:
          signal && options.signal
            ? AbortSignal.any([signal, options.signal])
            : (signal ?? options.signal),
      });
    };
    const jwt = fromFile
      ? await appJwtFromFile(keyFile, appId, now())
      : appJwtFromEnvironment(privateKey, appId, now());
    const response = await transport(
      new URL("https://api.github.com/app/installations/" + installationId + "/access_tokens"),
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + jwt,
          "Content-Type": "application/json",
          "User-Agent": "factory-offrunner-supervision",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ repository_ids: [REPOSITORY_ID], permissions: scope }),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!response.ok) throw denied();
    const minted = await response.json();
    const expiration = Date.parse(minted.expires_at);
    const clock = now();
    if (
      typeof minted.token !== "string" ||
      !/^[!-~]{1,2048}$/.test(minted.token) ||
      !(expiration > clock && expiration <= clock + 3900000) ||
      !Array.isArray(minted.repositories) ||
      minted.repositories.length !== 1 ||
      !expectedPublicRepository(minted.repositories[0]) ||
      !Object.entries(scope).every(([key, value]) => minted.permissions?.[key] === value) ||
      !Object.entries(minted.permissions).every(
        ([key, value]) => scope[key] === value || (key === "metadata" && value === "read")
      )
    )
      throw denied();
    return new GitHub({ token: minted.token, fetch: transport });
  } catch {
    throw denied();
  }
}

module.exports = {
  createOffRunnerGitHub, createQuotaApprovalGitHub, createHostedSponsorGitHub, createHostedQuotaGitHub,
  expectedPublicRepository, REPOSITORY_ID,
};
