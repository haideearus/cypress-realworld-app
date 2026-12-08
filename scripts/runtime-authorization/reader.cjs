const { createPublicKey, verify } = require("node:crypto");
const c = require("../factory/lifecycle-contract.cjs");
const { ROOT } = require("../factory/github.cjs");

const branch = "factory-runtime-authorization";
const ref = `refs/heads/${branch}`;
const branchPath = `${ROOT}/branches/${branch}`;
const filename = "runtime-authorization.json";
const repositoryId = "1453935262";
const domain = "cypress-factory-runtime-authorization/v1\0";
const recordBytes = 4096;
const readDeadlineMs = 2500;
const maxShadowRevisions = 8;
const bindings = ["controllerDigest", "sdkDigest", "policyDigest", "scopeDigest"];
const sha = (value) => c.stringMatch(c.SHA, value);
const digest = (value) => c.stringMatch(c.DIGEST, value);
const utc = (value) =>
  c.stringMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, value) && c.isCanonicalDate(value);
const revision = (value) => Number.isSafeInteger(value) && value > 0;
const result = (code) => ({ code });

function fixedBytes(value, length, encoding) {
  if (typeof value !== "string" || value.length > length * 2) return null;
  const bytes = Buffer.from(value, encoding);
  return bytes.length === length && bytes.toString(encoding) === value ? bytes : null;
}

function readConfig(raw) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 1024) return null;
  try {
    const config = JSON.parse(raw);
    if (!c.exact(config, ["issuerSpki", "checkpoint"])) return null;
    const { checkpoint } = config;
    const der = fixedBytes(config.issuerSpki, 44, "base64url");
    if (
      !der ||
      !c.exact(checkpoint, ["commit", "revision", "digest"]) ||
      !sha(checkpoint.commit) ||
      !revision(checkpoint.revision) ||
      !digest(checkpoint.digest)
    )
      return null;
    const issuer = createPublicKey({ key: der, format: "der", type: "spki" });
    return issuer.asymmetricKeyType === "ed25519" &&
      issuer.export({ format: "der", type: "spki" }).equals(der)
      ? { issuer, checkpoint }
      : null;
  } catch {
    return null;
  }
}

function readRecord(file, issuer) {
  if (
    file?.type !== "file" ||
    file.path !== filename ||
    file.name !== filename ||
    file.encoding !== "base64" ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > recordBytes ||
    typeof file.content !== "string" ||
    file.content.length > recordBytes * 2
  )
    return null;
  const bytes = fixedBytes(file.content.replace(/\n/g, ""), file.size, "base64");
  if (!bytes) return null;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const row = JSON.parse(raw);
    if (
      !c.exact(row, [
        "version",
        "repository",
        "repositoryId",
        "ref",
        "revision",
        "previousCommit",
        "previousDigest",
        "issuedAt",
        "expiresAt",
        "signature",
        ...bindings,
      ]) ||
      c.json(row) !== raw ||
      row.version !== 1 ||
      row.repository !== ROOT.slice(7) ||
      row.repositoryId !== repositoryId ||
      row.ref !== ref ||
      !revision(row.revision) ||
      !bindings.every((key) => digest(row[key])) ||
      !utc(row.issuedAt) ||
      !utc(row.expiresAt) ||
      Date.parse(row.issuedAt) >= Date.parse(row.expiresAt)
    )
      return null;
    if (
      row.revision === 1
        ? row.previousCommit !== null || row.previousDigest !== null
        : !sha(row.previousCommit) || !digest(row.previousDigest)
    )
      return null;
    const { signature, ...payload } = row;
    const signed = fixedBytes(signature, 64, "base64url");
    return signed && verify(null, Buffer.from(domain + c.json(payload)), issuer, signed)
      ? { row, digest: c.hash(raw) }
      : null;
  } catch {
    return null;
  }
}

const recordPath = (commit) => `${ROOT}/contents/${filename}?ref=${commit}`;
const protectedBranch = (value) =>
  value?.name === branch && value.protected === true && sha(value.commit?.sha);

async function inspectRuntimeAuthorization({
  config,
  api,
  expected,
  now = Date.now,
  signal = AbortSignal.timeout(readDeadlineMs),
}) {
  if (config === undefined || config === "") return result("DISABLED");
  const settings = readConfig(config);
  if (
    !settings ||
    !bindings.every((key) => digest(expected?.[key])) ||
    !utc(expected?.policyExpiresAt)
  )
    return result("INVALID_CONFIGURATION");
  const get = (path) => {
    signal.throwIfAborted();
    return api.request("GET", path, undefined, {
      signal,
      maxResponseBytes: 65536,
      retryQuota: false,
    });
  };
  try {
    const [repository, initial] = await Promise.all([get(ROOT), get(branchPath)]);
    if (
      String(repository?.id) !== repositoryId ||
      repository.full_name !== ROOT.slice(7) ||
      repository.private !== false
    )
      return result("UNAVAILABLE");
    if (!protectedBranch(initial)) return result("UNPROTECTED_REF");
    const commit = initial.commit.sha;
    const { issuer, checkpoint } = settings;
    const current = readRecord(await get(recordPath(commit)), issuer);
    if (!current) return result("INVALID_RECORD");
    const { row } = current;
    const difference = row.revision - checkpoint.revision;
    if (
      difference < 0 ||
      (difference === 0 && (commit !== checkpoint.commit || current.digest !== checkpoint.digest))
    )
      return result("INVALID_HISTORY");
    if (difference > maxShadowRevisions) return result("HISTORY_LIMIT");
    if (difference > 0) {
      const [range, checkpointFile] = await Promise.all([
        get(`${ROOT}/compare/${checkpoint.commit}...${commit}?per_page=${maxShadowRevisions}`),
        get(recordPath(checkpoint.commit)),
      ]);
      if (
        range?.status !== "ahead" ||
        range.base_commit?.sha !== checkpoint.commit ||
        range.merge_base_commit?.sha !== checkpoint.commit ||
        range.ahead_by !== difference ||
        range.behind_by !== 0 ||
        !Array.isArray(range.commits) ||
        range.commits.length !== difference ||
        range.commits.at(-1)?.sha !== commit
      )
        return result("INVALID_HISTORY");
      const commits = [checkpoint.commit, ...range.commits.map((entry) => entry?.sha)];
      if (
        !commits.every(sha) ||
        new Set(commits).size !== commits.length ||
        range.commits.some(
          (entry, index) =>
            !Array.isArray(entry.parents) ||
            entry.parents.length !== 1 ||
            entry.parents[0]?.sha !== commits[index]
        )
      )
        return result("INVALID_HISTORY");
      const earlier = await Promise.all(
        commits
          .slice(1, -1)
          .map(async (shaValue) => readRecord(await get(recordPath(shaValue)), issuer))
      );
      const records = [readRecord(checkpointFile, issuer), ...earlier, current];
      if (
        records[0]?.digest !== checkpoint.digest ||
        records[0].row.revision !== checkpoint.revision ||
        records.slice(1).some((entry, index) => {
          const previous = records[index];
          return (
            !entry ||
            !previous ||
            entry.row.revision !== previous.row.revision + 1 ||
            entry.row.previousCommit !== commits[index] ||
            entry.row.previousDigest !== previous.digest ||
            Date.parse(previous.row.issuedAt) >= Date.parse(entry.row.issuedAt)
          );
        })
      )
        return result("INVALID_HISTORY");
    }
    const latest = await get(branchPath);
    if (!protectedBranch(latest) || latest.commit.sha !== commit) return result("REF_CHANGED");
    signal.throwIfAborted();
    const time = now();
    if (!Number.isSafeInteger(time) || time < Date.parse(row.issuedAt))
      return result("NOT_CURRENT");
    if (time >= Date.parse(row.expiresAt)) return result("EXPIRED");
    if (
      bindings.some((key) => row[key] !== expected[key]) ||
      Date.parse(row.expiresAt) > Date.parse(expected.policyExpiresAt)
    )
      return result("MISMATCH");
    return { code: "MATCH", revision: row.revision, commit, digest: current.digest };
  } catch {
    return result(signal.aborted ? "READ_TIMEOUT" : "UNAVAILABLE");
  }
}

module.exports = { inspectRuntimeAuthorization };
