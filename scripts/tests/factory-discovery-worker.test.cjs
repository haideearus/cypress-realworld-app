const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const yaml = require("js-yaml");
const { argsFor, promptFor } = require("../factory/discovery-worker.cjs");
test("later sweeps ask for distinct browser journeys within the shared four batches", () => {
  const identity = { head: "a".repeat(40), grantId: "fixture-grant" };
  assert.doesNotMatch(promptFor(identity, "functional-feed"), /two batches for distinct browser/);
  const later = promptFor(identity, "functional-feed", true);
  assert.match(later, /two batches for distinct browser journeys/);
  assert.match(later, /up to four combined API and browser batches/);
});
test("discovery model has no builtin shell/filesystem/network tool and only its pinned broker", () => {
  const args = argsFor({ turns: 200 }, "/tmp/discovery/mcp.json");
  assert.ok(args.includes("--tools="));
  assert.ok(args.includes("--strict-mcp-config"));
  assert.ok(args.includes('--setting-sources ""'));
  assert.ok(args.includes("mcp__discovery__run_batch"));
  assert.ok(!args.includes("mcp__*"));
  assert.throws(() => argsFor({ turns: 200 }, "/tmp/evil;curl"), /Unsafe/);
});
test("workflow previews by default and confines OAuth to one reserved step; replay cannot get it", () => {
  const flow = yaml.load(fs.readFileSync(".github/workflows/factory-discovery.yml", "utf8"));
  assert.equal(flow.on.workflow_dispatch.inputs.dry_run.default, true);
  assert.equal(flow.on.workflow_dispatch.inputs.operation.default, "preview");
  assert.ok(flow.on.schedule.some((schedule) => schedule.cron === "12 21 * * *"));
  assert.match(flow.jobs.select.if, /FACTORY_MAX_DISCOVERY_SWEEPS_PER_DAY == '3'/);
  assert.ok(flow.jobs.discover.if.includes("outputs.ready == 'true'"));
  const oauthSteps = Object.values(flow.jobs)
    .flatMap((j) => j.steps || [])
    .filter((s) => JSON.stringify(s).includes("secrets.CLAUDE_CODE_OAUTH_TOKEN"));
  assert.equal(oauthSteps.length, 1);
  assert.equal(oauthSteps[0].name, "Run the one reserved Claude discovery session");
  assert.equal(flow.jobs.discover.permissions.contents, "read");
  assert.equal(flow.jobs.replay.permissions.contents, "read");
  assert.equal(flow.jobs.select.concurrency.group, "factory-ledger");
  assert.equal(flow.jobs.finalize.concurrency.group, "factory-ledger");
  assert.equal(
    flow.jobs.discover.steps.find((s) => s.id === "model")["timeout-minutes"],
    "${{ fromJSON(vars.FACTORY_RUN_TIMEOUT_MINUTES || '15') }}"
  );
});

test("browser image installs the reviewed amd64 transaction before it sees the app", () => {
  const { readManifest } = require("../factory/discovery/browser-packages.cjs");
  const file = fs.readFileSync("scripts/factory/discovery/Dockerfile", "utf8");
  const lock = readManifest();
  assert.equal(lock.base, "node:22.20.0-bookworm@sha256:915acd9e9b885ead0c620e27e37c81b74c226e0e1c8177f37a60217b6eabb0d7");
  assert.equal(lock.packages.length, 109);
  assert.equal(lock.packages.reduce((sum, pkg) => sum + pkg[3], 0), 71084912);
  assert.deepEqual(lock.direct, ["libgtk-3-0=3.24.38-2~deb12u3","libgbm1=22.3.6-1+deb12u2","libnss3=2:3.87.1-1+deb12u4","libasound2=1.2.8-1+b1","libxss1=1:1.2.3-1","libxtst6=2:1.2.3-1.1","xauth=1:1.1.2-1","xvfb=2:21.1.7-3+deb12u13"]);
  assert.equal(file.split(/\r?\n/).find(line => line.startsWith("FROM ")), "FROM " + lock.base);
  assert.doesNotMatch(file, /apt-get update/);
  const position = file.indexOf("RUN node /pins/browser-packages.cjs");
  const copy = file.indexOf("COPY browser-packages.cjs browser-packages.lock.json /pins/");
  assert.ok(copy > 0 && position > copy);
  assert.ok(position > 0 && position < file.indexOf("COPY source/"));
});

test("incomplete or altered package locks, changed base, corrupt bytes and unexpected installed versions fail closed", () => {
  const pins = require("../factory/discovery/browser-packages.cjs");
  const lock = pins.readManifest();
  pins.checkBase(lock, "amd64", lock.status);
  assert.throws(() => pins.checkBase(lock, "arm64", lock.status));
  assert.throws(() => pins.checkBase(lock, "amd64", "0".repeat(64)));
  for (const change of [
    p => p.packages.pop(), p => p.packages.push(p.packages[0]),
    p => p.direct[0] += "9", p => p.packages[0][5] = "../other.deb",
    p => p.packages[0][4] = "0".repeat(64), p => p.snapshot = "latest",
  ]) {
    const edited = structuredClone(lock);
    change(edited);
    assert.throws(() => pins.readManifest(Buffer.from(JSON.stringify(edited))));
  }
  const bytes = Buffer.from("abc");
  const pkg = ["abc", "1.0", "amd64", 3, require("node:crypto").createHash("sha256").update(bytes).digest("hex")];
  pins.checkBytes(pkg, bytes);
  assert.throws(() => pins.checkBytes(pkg, Buffer.from("bad")));
  assert.throws(() => pins.checkBytes(pkg, Buffer.from("abcd")));
  const installed = lock.packages.map(([name, version, arch]) => [name, version, arch, "installed"].join("\t"));
  pins.checkInstalled(lock, installed.join("\n"));
  assert.throws(() => pins.checkInstalled(lock, installed.slice(1).join("\n")));
  assert.throws(() => pins.checkInstalled(lock, installed.join("\n").replace("installed", "unpacked")));
  assert.throws(() => pins.checkInstalled(lock, installed.join("\n").replace(lock.packages[0][1], "0.0")));
});
