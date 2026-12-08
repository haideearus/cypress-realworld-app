const { GitHub, ROOT } = require("../factory/github.cjs");
const { createHostedSponsorGitHub } = require("../factory/offrunner-github.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const { inspectRuntimeAuthorization } = require("./reader.cjs");

const branch = ROOT + "/branches/factory-runtime-authorization";
const record = ROOT + "/contents/runtime-authorization.json";
const sponsorMintRoute = "/app/installations/181647118/access_tokens";
const sponsorPermissions = {
  actions: "write",
  contents: "write",
  pull_requests: "read",
  actions_variables: "read",
  issues: "read",
};
const appAuthMs = 6000;
const hostedReadMs = 6000;
const publicReadMs = 2500;
const verdict = (code) => ({ code });
const sha = (value) => c.stringMatch(c.SHA, value);
const digest = (value) => c.stringMatch(c.DIGEST, value);
const bindingNames = ["controllerDigest", "sdkDigest", "policyDigest", "scopeDigest"];
const bindings = Object.fromEntries(
  bindingNames.map((name) => [
    name,
    c.hash(`synthetic-runtime-authorization-v1:never-admit:${name.slice(0, -"Digest".length)}`),
  ])
);

function readReceipt(raw) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 4096) return null;
  try {
    const receipt = JSON.parse(raw);
    if (
      !c.exact(receipt, [
        "version",
        "config",
        "expected",
        "revision",
        "commit",
        "digest",
        "expiresAt",
      ]) ||
      receipt.version !== 1 ||
      receipt.revision !== 2 ||
      !sha(receipt.commit) ||
      !digest(receipt.digest) ||
      typeof receipt.config !== "string" ||
      receipt.config.length > 1024 ||
      !c.isCanonicalDate(receipt.expiresAt) ||
      !c.exact(receipt.expected, [...bindingNames, "policyExpiresAt"]) ||
      receipt.expected.policyExpiresAt !== receipt.expiresAt ||
      !bindingNames.every((name) => receipt.expected[name] === bindings[name])
    )
      return null;
    const config = JSON.parse(receipt.config);
    if (
      !c.exact(config, ["issuerSpki", "checkpoint"]) ||
      !c.stringMatch(/^[a-zA-Z0-9_-]{59}$/, config.issuerSpki) ||
      !c.exact(config.checkpoint, ["commit", "revision", "digest"]) ||
      config.checkpoint.revision !== 1 ||
      !sha(config.checkpoint.commit) ||
      config.checkpoint.commit === receipt.commit ||
      !digest(config.checkpoint.digest)
    )
      return null;
    return receipt;
  } catch {
    return null;
  }
}

async function boundedResponse(response) {
  const maximum = 65_536;
  if (Number(response.headers.get("content-length")) > maximum) {
    await response.body?.cancel();
    throw Error("Oversized qualification response");
  }
  if (!response.body) return response;
  const stream = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await stream.cancel();
        throw Error("Oversized qualification response");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    stream.releaseLock();
  }
  return new Response(Buffer.concat(chunks, length), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function qualificationTransport(receipt, authentication, hosted = false, fetch = globalThis.fetch) {
  const { checkpoint } = JSON.parse(receipt.config);
  const allowed = new Set([
    ROOT,
    branch,
    `${record}?ref=${checkpoint.commit}`,
    `${record}?ref=${receipt.commit}`,
    `${ROOT}/compare/${checkpoint.commit}...${receipt.commit}?per_page=8`,
  ]);
  let minted = false;
  let readSignal;
  return async (url, request) => {
    if (
      !(url instanceof URL) ||
      url.origin !== "https://api.github.com" ||
      url.username ||
      url.password ||
      url.hash
    )
      throw Error("Invalid qualification endpoint");
    const path = url.pathname + url.search;
    if (request.method === "GET" && request.body === undefined && allowed.has(path)) {
      readSignal ??= AbortSignal.timeout(hosted ? hostedReadMs : publicReadMs);
    } else if (
      hosted &&
      request.method === "POST" &&
      path === sponsorMintRoute &&
      !minted &&
      !readSignal
    ) {
      const body = JSON.parse(request.body);
      if (
        !c.exact(body, ["permissions", "repository_ids"]) ||
        c.json(body.repository_ids) !== "[1453935262]\n" ||
        c.json(body.permissions) !== c.json(sponsorPermissions)
      )
        throw Error("Invalid qualification App mint");
      minted = true;
    } else throw Error("Qualification uses only exact reads and scoped authentication");
    const deadline = readSignal ?? authentication;
    deadline.throwIfAborted();
    const headers = new Headers(request.headers);
    if (!hosted) headers.delete("Authorization");
    return boundedResponse(
      await fetch(url, { ...request, headers, redirect: "error", signal: deadline })
    );
  };
}

async function checkQualification({
  raw,
  makeReader,
  inspect = inspectRuntimeAuthorization,
  hosted = false,
  now = Date.now,
}) {
  const receipt = readReceipt(raw);
  if (!receipt) return verdict("INVALID_CONFIGURATION");
  if (now() >= Date.parse(receipt.expiresAt)) return verdict("EXPIRED");
  const authentication = AbortSignal.timeout(appAuthMs);
  let api;
  try {
    api = await makeReader(receipt, authentication);
    authentication.throwIfAborted();
  } catch {
    return verdict(hosted && authentication.aborted ? "APP_AUTH_TIMEOUT" : "UNAVAILABLE");
  }
  const read = AbortSignal.timeout(hosted ? hostedReadMs : publicReadMs);
  try {
    const result = await inspect({
      config: receipt.config,
      expected: receipt.expected,
      api,
      now,
      signal: read,
    });
    if (result.code !== "MATCH") return result;
    return result.commit === receipt.commit &&
      result.digest === receipt.digest &&
      result.revision === receipt.revision
      ? result
      : verdict("PIN_MISMATCH");
  } catch {
    return verdict(read.aborted ? "READ_TIMEOUT" : "UNAVAILABLE");
  }
}

function report(result) {
  const suffix =
    result.code === "MATCH"
      ? ` revision=${result.revision} commit=${result.commit} digest=${result.digest}`
      : "";
  console.log(`Factory authorization qualification ${result.code}${suffix}`);
}

function createWakeQualification(qualify) {
  let previousTick = -1;
  let inProgress = false;
  let complete = false;
  return async (tick) => {
    if (!Number.isSafeInteger(tick) || tick <= previousTick || inProgress || complete) return;
    previousTick = tick;
    inProgress = true;
    try {
      const { code } = await qualify(tick);
      complete = code !== "READ_TIMEOUT" && code !== "APP_AUTH_TIMEOUT";
    } catch (error) {
      complete = true;
      throw error;
    } finally {
      inProgress = false;
    }
  };
}

async function qualifyHosted(raw, { sponsorPrivateKey }) {
  const result = await checkQualification({
    raw,
    hosted: true,
    makeReader(receipt, authentication) {
      return createHostedSponsorGitHub({
        privateKey: sponsorPrivateKey,
        fetch: qualificationTransport(receipt, authentication, true),
      });
    },
  });
  report(result);
  return result;
}

function isQualificationRun(env, event) {
  return (
    env.GITHUB_ACTIONS === "true" &&
    env.GITHUB_REPOSITORY === ROOT.slice(7) &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_EVENT_NAME === "push" &&
    env.GITHUB_RUN_ATTEMPT === "1" &&
    event?.repository?.id === 1453935262 &&
    event.repository.private === false &&
    event.ref === env.GITHUB_REF &&
    event.after === env.GITHUB_SHA &&
    sha(event.after) &&
    event.forced === false &&
    event.before === "767c9efd698c0c307a72ec94ecb62df08d6a8faf"
  );
}

async function qualifyPublic(raw) {
  return checkQualification({
    raw,
    makeReader(receipt, signal) {
      return new GitHub({
        token: "public-authorization-qualification",
        fetch: qualificationTransport(receipt, signal),
      });
    },
  });
}

module.exports = {
  checkQualification,
  createWakeQualification,
  qualificationTransport,
  qualifyPublic,
  qualifyHosted,
  isQualificationRun,
};
