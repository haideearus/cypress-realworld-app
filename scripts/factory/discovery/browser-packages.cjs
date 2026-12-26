// Run in the pinned linux/amd64 base, before copying any application code.
// Rows hold name, version (including epoch), architecture, bytes, SHA-256 and
// Debian pool path. The lock was resolved from signed Bookworm indexes.
const { createHash } = require("node:crypto");
const { execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const run = require("node:util").promisify(execFile);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const expected = "3db338a9c4ebe9e3fe0083cd60fe3a597741b61c77ed3f29a76d69ae90d59843";

function readManifest(input = fs.readFileSync(path.join(__dirname, "browser-packages.lock.json"))) {
  const raw = input.toString("utf8").replace(/\r\n/g, "\n");
  if (digest(raw) !== expected) throw Error("Browser package lock does not match the reviewed manifest");
  const lock = JSON.parse(raw);
  const versions = new Map(lock.packages.map(([name, version]) => [name, version]));
  if (versions.size !== lock.packages.length ||
      lock.direct.some(id => { const [name, version] = id.split("="); return versions.get(name) !== version; }))
    throw Error("Incomplete browser dependency lock");
  return lock;
}

function checkBase(lock, architecture, status) {
  if (architecture !== "amd64" || status !== lock.status) throw Error("Browser base package inventory changed");
}
function checkBytes([name, , , bytes, hash], content) {
  if (content.length !== bytes || digest(content) !== hash) throw Error("Browser archive mismatch for " + name);
}
function checkInstalled(lock, output) {
  const rows = new Set(output.trim().split("\n"));
  if (rows.size !== lock.packages.length ||
      !lock.packages.every(([name, version, arch]) => rows.has([name, version, arch, "installed"].join("\t"))))
    throw Error("Browser dependency installation differs from the lock");
}

async function download(lock, pkg, target) {
  const [, , , bytes, , relative] = pkg;
  const [archive, ...parts] = relative.split("/");
  const file = parts.join("/").replaceAll("+", "%2b").replaceAll("~", "%7e");
  const mirrors = [
    "https://deb.debian.org/" + relative,
    "https://snapshot.debian.org/archive/" + archive + "/" + lock.snapshot + "/" + file,
  ];
  for (const url of mirrors) {
    try {
      await run("curl", ["-q", "--fail", "--silent", "--location", "--proto", "=https",
        "--connect-timeout", "10", "--max-time", bytes > 8000000 ? "270" : "90", "--retry", "1",
        "--speed-limit", "16384", "--speed-time", "40",
        "--max-filesize", String(bytes), "--output", target, url]);
    } catch {
      fs.rmSync(target, { force: true });
      continue;
    }
    checkBytes(pkg, fs.readFileSync(target));
    return;
  }
  throw Error("Pinned Debian archive unavailable for " + pkg[0]);
}

async function install() {
  const lock = readManifest();
  checkBase(lock, execFileSync("dpkg", ["--print-architecture"], { encoding: "utf8" }).trim(),
    digest(fs.readFileSync("/var/lib/dpkg/status")));
  const folder = fs.mkdtempSync("/tmp/browser-pins-");
  const files = lock.packages.map(([name]) => path.join(folder, name + ".deb"));
  try {
    let next = 0;
    async function worker() {
      while (next < files.length) {
        const i = next++;
        await download(lock, lock.packages[i], files[i]);
      }
    }
    const results = await Promise.allSettled(Array.from({ length: 5 }, worker));
    for (const result of results) if (result.status !== "fulfilled") throw result.reason;
    // APT only sees verified local archives. Do not refresh or consult a mutable package index.
    fs.chmodSync(folder, 0o755);
    execFileSync("apt-get", ["-o", "Dir::Etc::sourcelist=/dev/null", "-o", "Dir::Etc::sourceparts=-",
      "--no-install-recommends", "--yes", "install", ...files],
    { stdio: "inherit", env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" } });
    checkInstalled(lock, execFileSync("dpkg-query", ["-W",
      "-f=${Package}\\t${Version}\\t${Architecture}\\t${db:Status-Status}\\n",
      ...lock.packages.map(([name]) => name)], { encoding: "utf8" }));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (require.main === module) install().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { readManifest, checkBase, checkBytes, checkInstalled };
