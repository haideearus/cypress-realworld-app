const fs = require("node:fs"),
  path = require("node:path"),
  { createHash } = require("node:crypto");
const CAPABILITY_FILE = "runtime-capabilities.json";
const { exactPilot } = require("./pilot-runtime-scope.cjs");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonical(value[k])])
        )
      : value;
const json = (value) => JSON.stringify(canonical(value)) + "\n";
const hash = (value) =>
  createHash("sha256")
    .update(typeof value === "string" || Buffer.isBuffer(value) ? value : json(value))
    .digest("hex");
function sourceManifest(root = __dirname) {
  const result = {};
  function visit(folder, prefix = "") {
    for (const entry of fs
      .readdirSync(folder, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (["node_modules", ".git", CAPABILITY_FILE].includes(entry.name)) continue;
      const relative = prefix + entry.name,
        file = path.join(folder, entry.name),
        stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
        throw Error("Invalid trusted runtime source");
      if (stat.isDirectory()) visit(file, relative + "/");
      else {
        if (stat.size > 2000000) throw Error("Trusted runtime source too large");
        result[relative] = hash(fs.readFileSync(file));
      }
    }
  }
  visit(root);
  return result;
}
const controllerVersion = () => hash(sourceManifest());
const sdkLockDigest = () =>
  hash(fs.readFileSync(path.join(__dirname, "runtime-tools/package-lock.json")));
function verifyInstalledCapability(proof) {
  try {
    const file = path.join(__dirname, CAPABILITY_FILE),
      stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1000000) return false;
    const registry = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      registry.version !== 1 ||
      !Array.isArray(registry.records) ||
      !proof ||
      proof.controllerVersion !== controllerVersion() ||
      proof.sdkLockDigest !== sdkLockDigest() ||
      proof.verified !== true
    )
      return false;
    const digest = hash(proof);
    return registry.records.some(
      (record) =>
        record.digest === digest &&
        hash(record.proof) === digest &&
        json(record.proof) === json(proof)
    );
  } catch {
    return false;
  }
}
function installedRoleCapability(role) {
  const registry = require("./runtime-capabilities.json");
  if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
  const installed = registry.records.filter(
    ({ proof, digest }) =>
      proof?.version === 2 &&
      Array.isArray(proof.roles) &&
      proof.roles.includes(role) &&
      hash(proof) === digest &&
      verifyInstalledCapability(proof)
  );
  return installed.length === 1 ? structuredClone(installed[0].proof) : null;
}

function installedPilotCapability(role, scope) {
  if (!scope) return null;
  try {
    const file = path.join(__dirname, CAPABILITY_FILE);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1000000) return null;
    const registry = JSON.parse(fs.readFileSync(file, "utf8"));
    if (registry.version !== 1 || !Array.isArray(registry.records)) return null;
    const matches = registry.records.filter(
      ({ proof, digest }) =>
        exactPilot(proof, role, scope) && hash(proof) === digest && verifyInstalledCapability(proof)
    );
    return matches.length === 1 ? structuredClone(matches[0].proof) : null;
  } catch {
    return null;
  }
}

module.exports = {
  sourceManifest,
  controllerVersion,
  sdkLockDigest,
  verifyInstalledCapability,
  installedRoleCapability,
  installedPilotCapability,
};
