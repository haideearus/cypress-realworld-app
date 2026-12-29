// Operator-only repair of #474. No workflow uses this entry point.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const c = require("../factory/lifecycle-contract.cjs");
const { GitHub, localGitHubToken } = require("../factory/github.cjs");
const { LifecycleStore } = require("../factory/lifecycle-store.cjs");
const { ledgerApi } = require("../factory/pr-protection-host.cjs");

function parse(args) {
  const [mode, pr, review, expectedRef, previewDigest] = args;
  const execute = mode === "--execute";
  const positive = (s) =>
    typeof s === "string" && /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));
  assert.ok(
    (execute || mode === "--preview") &&
      args.length === (execute ? 5 : 4) &&
      positive(pr) &&
      Number(pr) > 474 &&
      positive(review) &&
      c.stringMatch(c.SHA, expectedRef) &&
      (!execute || c.stringMatch(c.DIGEST, previewDigest))
  );
  return {
    execute,
    subject: { pull: Number(pr), reviewId: Number(review), expectedRef, previewDigest },
  };
}

function checkout() {
  const git = (...args) =>
    execFileSync("git", ["--no-replace-objects", "-c", "core.autocrlf=false", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 4 * 1024 * 1024,
    }).trim();
  const root = path.resolve(__dirname, "../..");
  assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(root));
  assert.equal(git("status", "--porcelain=v1", "--untracked-files=all"), "");
  const head = git("rev-parse", "HEAD"),
    tree = git("rev-parse", "HEAD^{tree}");
  assert.equal(git("write-tree"), tree);
  // Ignore neither local line ending changes nor paths marked assume-unchanged.
  const tracked = git("ls-tree", "-r", "--full-tree", head, "--", "scripts").split("\n");
  const allowed = new Map(
    tracked.map((line) => {
      const [id, file] = line.split("\t");
      return [file, id.split(" ")[2]];
    })
  );
  for (const file of Object.keys(require.cache)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (!rel.startsWith("scripts/") || rel.includes("/node_modules/")) continue;
    assert.ok(allowed.has(rel) && fs.lstatSync(file).isFile());
    const raw = fs.readFileSync(file);
    const digest = require("node:crypto")
      .createHash("sha1")
      .update("blob " + raw.length + "\0")
      .update(raw)
      .digest("hex");
    assert.equal(allowed.get(rel), digest);
  }
  return { head, tree };
}

async function main(args) {
  assert.equal(process.version, "v22.20.0");
  assert.ok(!process.env.GITHUB_ACTIONS && !process.env.CI);
  const { execute, subject } = parse(args);
  const pin = checkout();
  const gh = new GitHub({
    token: localGitHubToken(),
    fetch: (url, opts) => {
      const deadline = AbortSignal.timeout(15000);
      return fetch(url, {
        ...opts,
        signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
      });
    },
  });
  const api = {
    ...ledgerApi(gh, execute),
    authenticatedUser: async () => {
      assert.deepEqual(checkout(), pin);
      return gh.authenticatedUser();
    },
  };
  const store = new LifecycleStore(api, { writeEnabled: execute });
  const outcome = await store.quarantine471({ ...subject, ...pin }, { execute });
  console.log(JSON.stringify(outcome));
}
if (require.main === module)
  main(process.argv.slice(2)).catch((e) => {
    // Do not log request content, credentials, grant IDs or dispatch payloads.
    const status = Number.isSafeInteger(e?.status) ? e.status : "held";
    console.error(
      "Quarantine unconfirmed (" +
        status +
        "). Inspect the stopped ledger and receipt before taking any further action."
    );
    process.exitCode = 1;
  });
module.exports = { parse };
