const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdirSync, writeFileSync } = require("node:fs");
const { isAbsolute, join } = require("node:path");

const DIFF = [
  "--binary",
  "--full-index",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--diff-algorithm=myers",
  "--no-indent-heuristic",
  "--unified=3",
  "--inter-hunk-context=0",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];
const SHA = /^(?!0{40})[a-f0-9]{40}$/;
const pathPattern = /^[A-Za-z0-9._/-]{1,240}$/;
const maxPatchBytes = 32_000_000;
const maxLineBytes = 1500;
const maxPartBytes = 24_000;
const maxPartLines = 350;
const filesPerIndex = 24;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = () => Error("Factory review packet held");
const utf8 = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

function gitReader(repository) {
  return (...args) =>
    execFileSync("git", ["--git-dir", repository, "--no-pager", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: maxPatchBytes,
      env: {
        ...process.env,
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
}

function statsFor(git, base, head, expectedFileCount) {
  const raw = utf8(
    git(
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      base,
      head,
      "--",
    ),
  );
  const rows = raw.split("\0");
  if (rows.pop() !== "" || rows.length !== expectedFileCount) throw fail();
  const seen = new Set();
  return rows.map((row) => {
    const [add, del, file, ...remaining] = row.split("\t");
    if (
      remaining.length ||
      !pathPattern.test(file ?? "") ||
      seen.has(file) ||
      file.split("/").some((part) => !part || part === "." || part === "..") ||
      !/^(?:-|\d+)$/.test(add) ||
      !/^(?:-|\d+)$/.test(del) ||
      (add === "-") !== (del === "-")
    )
      throw fail();
    seen.add(file);
    return {
      path: file,
      additions: add === "-" ? null : Number(add),
      deletions: del === "-" ? null : Number(del),
    };
  });
}

function splitPatch(patch, records) {
  let start = 0;
  return records.map((record, index) => {
    const header = Buffer.from(
      `diff --git a/${record.path} b/${record.path}\n`,
    );
    if (!patch.subarray(start, start + header.length).equals(header))
      throw fail();
    const next = patch.indexOf("\ndiff --git ", start + header.length - 1);
    if ((next === -1) !== (index === records.length - 1)) throw fail();
    const end = next < 0 ? patch.length : next + 1;
    const content = patch.subarray(start, end);
    start = end;
    utf8(content);
    return { ...record, content };
  });
}

function splitForRead(content) {
  const parts = [];
  let begin = 0;
  let lines = 0;
  const flush = (end) => {
    if (end > begin) parts.push(content.subarray(begin, end));
    begin = end;
    lines = 0;
  };
  for (let offset = 0; offset < content.length; ) {
    const newline = content.indexOf(10, offset);
    const lineEnd = newline < 0 ? content.length : newline + 1;
    if (lineEnd - offset > maxLineBytes) {
      flush(offset);
      while (lineEnd - begin > maxLineBytes) {
        let boundary = begin + maxLineBytes;
        while ((content[boundary] & 0xc0) === 0x80) boundary--;
        flush(boundary);
      }
      flush(lineEnd);
    } else {
      if (lines >= maxPartLines || lineEnd - begin > maxPartBytes)
        flush(offset);
      lines++;
    }
    offset = lineEnd;
  }
  flush(content.length);
  return parts;
}

async function writePacket({
  repository,
  output,
  base,
  head,
  tree,
  expectedFileCount,
  scan,
}) {
  if (
    ![repository, output].every(
      (value) => typeof value === "string" && isAbsolute(value),
    ) ||
    ![base, head, tree].every(
      (value) => typeof value === "string" && SHA.test(value),
    ) ||
    base === head ||
    typeof scan !== "function" ||
    !Number.isSafeInteger(expectedFileCount) ||
    expectedFileCount < 1
  )
    throw fail();
  const git = gitReader(repository);
  if (
    utf8(git("rev-parse", "--verify", `${base}^{commit}`)).trim() !== base ||
    utf8(git("rev-parse", "--verify", `${head}^{commit}`)).trim() !== head ||
    utf8(git("rev-parse", "--verify", `${head}^{tree}`)).trim() !== tree
  )
    throw fail();
  git("merge-base", "--is-ancestor", base, head);
  const records = statsFor(git, base, head, expectedFileCount);
  const patch = git("diff", ...DIFF, base, head, "--");
  const files = splitPatch(patch, records);
  await scan(
    files.map(({ content }, index) => ({
      path: `patch-${index + 1}.diff`,
      content,
    })),
  );
  mkdirSync(output, { mode: 0o700 });
  const write = (name, value) =>
    writeFileSync(join(output, name), value, { flag: "wx", mode: 0o400 });
  const json = (name, value) =>
    write(name, JSON.stringify(value, null, 2) + "\n");
  const listing = files.map(({ content, ...info }, index) => ({
    ...info,
    bytes: content.length,
    sha256: hash(content),
    parts: splitForRead(content).map((part, partIndex) => {
      const file = `patch-${index + 1}-${partIndex + 1}.diff.txt`;
      write(file, part);
      return { file, bytes: part.length, sha256: hash(part) };
    }),
  }));
  const indexes = [];
  for (let offset = 0; offset < listing.length; offset += filesPerIndex) {
    const index = `index-${indexes.length + 1}.json`;
    json(index, listing.slice(offset, offset + filesPerIndex));
    indexes.push(index);
  }
  const manifest = {
    version: 1,
    base,
    head,
    tree,
    files: listing.length,
    bytes: patch.length,
    patchSha256: hash(patch),
    additions: listing.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    deletions: listing.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    parts: listing.reduce((sum, file) => sum + file.parts.length, 0),
    indexes,
  };
  json("manifest.json", manifest);
  return manifest;
}

async function main(arg, env = process.env) {
  if (arg === "verify-oauth") {
    require("./factory/policy.cjs").assertSubscriptionEnv(env, true);
    if (!/^sk-ant-oat\d{2}-[A-Za-z0-9_-]+$/.test(env.CLAUDE_CODE_OAUTH_TOKEN))
      throw fail();
    return;
  }
  if (arg !== "prepare") throw fail();
  const { scanFiles } = require("./factory/secret-scan.cjs");
  const manifest = await writePacket({
    repository: join(env.RUNNER_TEMP, "bootstrap", "candidate.git"),
    output: join(env.GITHUB_WORKSPACE, ".factory-bootstrap-input"),
    base: env.REVIEW_BASE,
    head: env.REVIEW_HEAD,
    tree: env.REVIEW_TREE,
    expectedFileCount: Number(env.REVIEW_FILE_COUNT),
    scan: scanFiles,
  });
  process.stdout.write(JSON.stringify(manifest) + "\n");
}

if (require.main === module)
  main(process.argv[2]).catch(() => {
    process.stderr.write("Factory review packet held.\n");
    process.exitCode = 1;
  });

module.exports = { writePacket };
