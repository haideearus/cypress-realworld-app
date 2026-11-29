const fs = require("node:fs"),
  path = require("node:path");
const c = require("./lifecycle-contract.cjs");
const { validateChanges, secretLike } = require("./artifacts.cjs");
const { scanFiles } = require("./secret-scan.cjs");
function validateGrant(grant) {
  if (
    !c.record(grant) ||
    !c.stringMatch(c.MUTATION, grant.id) ||
    !c.stringMatch(c.ID, grant.lifecycleId) ||
    !c.stringMatch(c.SHA, grant.head) ||
    !["code", "review", "plan", "discover"].includes(grant.role)
  )
    c.fail("Invalid checkpoint grant");
}
function payload(input) {
  if (!c.exact(input, ["grant", "base", "head", "patch", "testEvidence", "results"]))
    c.fail("Invalid checkpoint fields");
  validateGrant(input.grant);
  if (
    input.grant.role !== "code" ||
    !c.stringMatch(c.SHA, input.base) ||
    !c.stringMatch(c.SHA, input.head) ||
    input.base !== input.grant.head
  )
    c.fail("Invalid checkpoint base or role");
  validateChanges(input.patch);
  if (
    !Array.isArray(input.testEvidence) ||
    input.testEvidence.length > 100 ||
    input.testEvidence.some(
      (e) =>
        !c.exact(e, ["kind", "red", "green", "sourceDigest"]) ||
        !["types", "lint", "unit", "production", "browser"].includes(e.kind) ||
        !["failed", "unknown"].includes(e.red) ||
        !["passed", "failed", "unknown"].includes(e.green) ||
        !c.stringMatch(c.DIGEST, e.sourceDigest)
    )
  )
    c.fail("Invalid checkpoint test evidence");
  if (
    !c.exact(input.results, ["status"]) ||
    !["candidate", "incomplete"].includes(input.results.status)
  )
    c.fail("Invalid checkpoint result");
  return {
    version: 1,
    grantId: input.grant.id,
    lifecycleId: input.grant.lifecycleId,
    base: input.base,
    head: input.head,
    patch: input.patch,
    testEvidence: input.testEvidence,
    results: input.results,
  };
}
function createCheckpointStore({ directory, scan = scanFiles }) {
  if (typeof directory !== "string" || !path.isAbsolute(directory) || typeof scan !== "function")
    c.fail("Invalid checkpoint storage");
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())
    c.fail("Invalid checkpoint storage");
  const pathFor = (digest) => {
    if (!c.stringMatch(c.DIGEST, digest)) c.fail("Invalid checkpoint digest");
    return path.join(directory, digest + ".json");
  };
  async function scanned(record) {
    const text = c.json(record);
    if (secretLike(text)) c.fail("Checkpoint contains secret-like data");
    const result = await scan([{ path: "checkpoint.json", content: text }]);
    if (result?.clean !== true) c.fail("Checkpoint scan failed");
    return text;
  }
  async function saveCheckpoint(input) {
    const record = payload(input),
      text = await scanned(record),
      digest = c.hash(text),
      destination = pathFor(digest);
    try {
      fs.writeFileSync(destination, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const stat = fs.lstatSync(destination);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size > 1000000 ||
        c.hash(fs.readFileSync(destination, "utf8")) !== digest
      )
        c.fail("Checkpoint existing payload mismatch");
    }
    return {
      digest,
      grantId: record.grantId,
      lifecycleId: record.lifecycleId,
      base: record.base,
      head: record.head,
    };
  }
  async function restoreCheckpoint({ ref, expected, cleanCheckout }) {
    try {
      if (
        !c.exact(ref, ["digest", "grantId", "lifecycleId", "base", "head"]) ||
        !c.exact(expected, Object.keys(ref)) ||
        c.json(ref) !== c.json(expected) ||
        !c.stringMatch(c.DIGEST, ref.digest) ||
        !c.stringMatch(c.MUTATION, ref.grantId) ||
        !c.stringMatch(c.ID, ref.lifecycleId) ||
        !c.stringMatch(c.SHA, ref.base) ||
        !c.stringMatch(c.SHA, ref.head)
      )
        c.fail("Checkpoint reference mismatch");
      if (
        !cleanCheckout ||
        cleanCheckout.clean !== true ||
        cleanCheckout.base !== ref.base ||
        typeof cleanCheckout.apply !== "function"
      )
        c.fail("Checkpoint needs clean exact-base checkout");
      const file = pathFor(ref.digest),
        stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1000000)
        c.fail("Invalid checkpoint payload file");
      const text = fs.readFileSync(file, "utf8");
      if (c.hash(text) !== ref.digest) c.fail("Checkpoint payload digest mismatch");
      const record = JSON.parse(text);
      if (
        !c.exact(record, [
          "version",
          "grantId",
          "lifecycleId",
          "base",
          "head",
          "patch",
          "testEvidence",
          "results",
        ]) ||
        record.version !== 1 ||
        ["grantId", "lifecycleId", "base", "head"].some((k) => record[k] !== ref[k])
      )
        c.fail("Checkpoint payload identity mismatch");
      payload({
        grant: {
          id: record.grantId,
          lifecycleId: record.lifecycleId,
          head: record.base,
          role: "code",
        },
        base: record.base,
        head: record.head,
        patch: record.patch,
        testEvidence: record.testEvidence,
        results: record.results,
      });
      await scanned(record);
      await cleanCheckout.apply(structuredClone(record.patch));
      return { ok: true, digest: ref.digest };
    } catch {
      return { ok: false, reason: "CHECKPOINT_UNTRUSTED" };
    }
  }
  return { pathFor, saveCheckpoint, restoreCheckpoint };
}
module.exports = { createCheckpointStore };
