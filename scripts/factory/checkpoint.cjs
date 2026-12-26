const fs = require("node:fs"),
  path = require("node:path");
const c = require("./lifecycle-contract.cjs"),
  authority = require("./runtime-authority.cjs"),
  roles = require("./role-policy.cjs"),
  { validateGrant: validateRuntimeGrant } = require("./model-runtime.cjs");
const { validateChanges, secretLike } = require("./artifacts.cjs"),
  { scanFiles } = require("./secret-scan.cjs");
const MAX_BYTES = 1000000;
const REF_FIELDS = c.CHECKPOINT_REF_FIELDS;
const saves = new WeakMap();
function readSavedCheckpoint(proof) {
  const saved = saves.get(proof);
  return saved ? structuredClone(saved) : null;
}
function validateGrant(grant, policy) {
  // Save only grants the coding runtime itself can accept. The patch grants no new allowance.
  try {
    validateRuntimeGrant(grant, "code", policy);
  } catch {
    c.fail("Invalid checkpoint grant authority");
  }
}
function validatePatch(patch, policy) {
  validateChanges(patch);
  for (const file of patch)
    if (
      !c.exact(file, file.deleted === true ? ["path", "deleted"] : ["path", "mode", "content"]) ||
      !roles.allowsRelative(policy, file.path)
    )
      c.fail("Invalid checkpoint file schema or originating role scope");
}
function evidence(value, results) {
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some(
      (e) =>
        !c.exact(e, ["kind", "red", "green", "sourceDigest"]) ||
        !["types", "lint", "unit", "production", "browser"].includes(e.kind) ||
        !["failed", "unknown"].includes(e.red) ||
        !["passed", "failed", "unknown"].includes(e.green) ||
        !c.stringMatch(c.DIGEST, e.sourceDigest)
    )
  )
    c.fail("Invalid checkpoint test evidence");
  if (!c.exact(results, ["status"]) || !["candidate", "incomplete"].includes(results.status))
    c.fail("Invalid checkpoint result");
}
function createCheckpointStore({ directory, scan = scanFiles, toolPolicy }) {
  if (typeof directory !== "string" || !path.isAbsolute(directory) || typeof scan !== "function")
    c.fail("Invalid checkpoint storage");
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) c.fail("Invalid checkpoint storage");
  const policy = structuredClone(roles.validateToolPolicy("code", toolPolicy));
  const pathFor = (digest) => {
    if (!c.stringMatch(c.DIGEST, digest)) c.fail("Invalid checkpoint digest");
    return path.join(directory, digest + ".json");
  };
  async function scanned(record) {
    const text = c.json(record);
    if (Buffer.byteLength(text) > MAX_BYTES)
      c.fail("Checkpoint serialized byte size exceeds limit");
    if (secretLike(text)) c.fail("Checkpoint contains secret-like data");
    // A JSON envelope escapes line breaks and quotes. Also check each original file
    // on both save and restore, without giving the scanner a mutable patch reference.
    const files = record.patch.filter(file => !file.deleted)
      .map(({ path, content }) => ({ path, content }));
    if ((await scan([{ path: "checkpoint.json", content: text }, ...files]))?.clean !== true)
      c.fail("Checkpoint scan failed");
    return text;
  }
  async function saveCheckpoint(input) {
    if (!c.exact(input, ["grant", "base", "head", "patch", "testEvidence", "results"]))
      c.fail("Invalid checkpoint fields");
    validateGrant(input.grant, policy);
    if (
      !c.stringMatch(c.SHA, input.base) ||
      !c.stringMatch(c.SHA, input.head) ||
      input.base !== input.grant.head
    )
      c.fail("Invalid checkpoint base");
    validatePatch(input.patch, policy);
    evidence(input.testEvidence, input.results);
    const record = {
      version: 1,
      grantId: input.grant.id,
      lifecycleId: input.grant.lifecycleId,
      base: input.base,
      head: input.head,
      controllerVersion: input.grant.controllerVersion,
      stage: input.grant.role,
      acceptanceDigest: input.grant.acceptanceDigest,
      toolPolicyDigest: input.grant.toolPolicyDigest,
      patch: structuredClone(input.patch),
      testEvidence: structuredClone(input.testEvidence),
      results: structuredClone(input.results),
    };
    const text = await scanned(record);
    if (record.controllerVersion !== authority.controllerVersion())
      c.fail("Checkpoint controller changed during scan");
    const digest = c.hash(text),
      destination = pathFor(digest);
    try {
      fs.writeFileSync(destination, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = fs.lstatSync(destination);
      if (
        !existing.isFile() ||
        existing.isSymbolicLink() ||
        existing.size > MAX_BYTES ||
        c.hash(fs.readFileSync(destination, "utf8")) !== digest
      )
        c.fail("Checkpoint existing payload mismatch");
    }
    return Object.fromEntries(
      REF_FIELDS.map((key) => [key, key === "digest" ? digest : record[key]])
    );
  }
  async function saveCheckpointEvidence(input) {
    const source = structuredClone(input);
    const ref = await saveCheckpoint(source);
    const proof = Object.freeze({});
    const { identity, policyId, claudeUsageMicroUsd } = source.grant;
    saves.set(proof, {
      ref,
      identity,
      policyId,
      ...(claudeUsageMicroUsd === undefined ? {} : { claudeUsageMicroUsd }),
    });
    return proof;
  }
  async function restoreCheckpoint({ ref, expected, cleanCheckout }) {
    try {
      ref = structuredClone(ref);
      if (
        !c.validCheckpointRef(ref) ||
        !c.validCheckpointRef(expected) ||
        c.json(ref) !== c.json(expected) ||
        ref.controllerVersion !== authority.controllerVersion() ||
        ref.toolPolicyDigest !== c.hash(policy)
      )
        c.fail("Checkpoint restore authority mismatch");
      const apply = cleanCheckout?.apply;
      const clean = () =>
        cleanCheckout?.clean === true &&
        cleanCheckout.base === ref.base &&
        cleanCheckout.apply === apply &&
        typeof apply === "function";
      if (!clean()) c.fail("Checkpoint needs clean exact-base checkout");
      const file = pathFor(ref.digest),
        stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES)
        c.fail("Invalid checkpoint payload file");
      const text = fs.readFileSync(file, "utf8");
      if (c.hash(text) !== ref.digest) c.fail("Checkpoint payload digest mismatch");
      const record = JSON.parse(text);
      if (
        !c.exact(record, [
          "version",
          ...REF_FIELDS.filter((k) => k !== "digest"),
          "patch",
          "testEvidence",
          "results",
        ]) ||
        record.version !== 1 ||
        REF_FIELDS.filter((k) => k !== "digest").some((k) => record[k] !== ref[k])
      )
        c.fail("Checkpoint payload identity mismatch");
      validatePatch(record.patch, policy);
      evidence(record.testEvidence, record.results);
      await scanned(record);
      if (!clean() || record.controllerVersion !== authority.controllerVersion())
        c.fail("Checkpoint restore authority changed");
      await apply(structuredClone(record.patch));
      return { ok: true, digest: ref.digest };
    } catch {
      return { ok: false, reason: "CHECKPOINT_UNTRUSTED" };
    }
  }
  return { pathFor, saveCheckpoint, saveCheckpointEvidence, restoreCheckpoint };
}
// The runtime may reserve only part of the current funded grant for a first query.
// A saved patch never transfers the previous grant's spending authority to the next one.
function withinAllocation(query, grant) {
  if (!Object.hasOwn(grant, "claudeUsageMicroUsd"))
    return !Object.hasOwn(query, "claudeUsageMicroUsd");
  return (
    Number.isSafeInteger(grant.claudeUsageMicroUsd) &&
    Number.isSafeInteger(query.claudeUsageMicroUsd) &&
    query.claudeUsageMicroUsd > 0 &&
    query.claudeUsageMicroUsd <= grant.claudeUsageMicroUsd
  );
}
module.exports = { createCheckpointStore, readSavedCheckpoint, withinAllocation };
