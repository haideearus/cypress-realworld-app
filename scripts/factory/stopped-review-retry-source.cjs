const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { validPath } = require("./artifacts.cjs");
const { isFactoryPullForIssue } = require("./factory-pr-identity.cjs");
const { publicRepository } = require("./stage-dispatch-contract.cjs");

const repositoryId = "1453935262";
const maximumTreeEntries = 10000;
const maximumFiles = 50;
const maximumPatchBytes = 500000;
const hold = () => ({ ok: false, reason: "HOLD_STOPPED_REVIEW_RETRY_SOURCE" });
const sha = (value) => c.stringMatch(c.SHA, value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const same = (left, right) => c.json(left) === c.json(right);

async function commit(read, expected) {
  const value = await read("/git/commits/" + expected);
  if (
    value?.sha !== expected ||
    !sha(value.tree?.sha) ||
    !Array.isArray(value.parents) ||
    !value.parents.every((parent) => sha(parent?.sha))
  )
    throw Error("Inexact repair continuation commit");
  return { tree: value.tree.sha, parents: value.parents.map((parent) => parent.sha) };
}

async function tree(read, expected) {
  const value = await read("/git/trees/" + expected + "?recursive=1");
  if (
    value?.sha !== expected ||
    value.truncated !== false ||
    !Array.isArray(value.tree) ||
    value.tree.length > maximumTreeEntries
  )
    throw Error("Incomplete repair continuation tree");
  const names = new Set();
  const leaves = new Map();
  for (const { path, sha: object, mode, type } of value.tree) {
    if (
      typeof path !== "string" ||
      !path ||
      names.has(path.toLowerCase()) ||
      !sha(object) ||
      !["tree", "blob", "commit"].includes(type) ||
      typeof mode !== "string"
    )
      throw Error("Ambiguous repair continuation tree");
    names.add(path.toLowerCase());
    if (type !== "tree") leaves.set(path, { object, mode, type });
  }
  return leaves;
}

function treeDelta(before, after) {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const files = [];
  for (const path of paths) {
    const old = before.get(path);
    const next = after.get(path);
    if (same(old, next)) continue;
    if (
      !validPath(path) ||
      [old, next].filter(Boolean).some(({ type, mode }) => type !== "blob" || mode !== "100644")
    )
      throw Error("Repair continuation modifies an unsupported path or file type");
    files.push({
      path,
      status: old ? (next ? "modified" : "removed") : "added",
      oldBlob: old?.object ?? null,
      newBlob: next?.object ?? null,
    });
  }
  if (!files.length || files.length > maximumFiles)
    throw Error("Repair continuation must contain a bounded patch");
  return files;
}

function completePatch({ patch, additions, deletions, changes }) {
  if (
    typeof patch !== "string" ||
    !patch.startsWith("@@ ") ||
    patch.includes("\0") ||
    !Number.isSafeInteger(additions) ||
    additions < 0 ||
    !Number.isSafeInteger(deletions) ||
    deletions < 0 ||
    !positive(changes) ||
    changes !== additions + deletions
  )
    return false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let oldLeft = 0,
    newLeft = 0,
    added = 0,
    removed = 0,
    canMarkNewline = false;
  for (const line of lines) {
    if (line.startsWith("@@ ")) {
      if (oldLeft || newLeft) return false;
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/.exec(line);
      if (!hunk) return false;
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      if (!Number.isSafeInteger(oldLeft) || !Number.isSafeInteger(newLeft) || !(oldLeft || newLeft))
        return false;
      canMarkNewline = false;
    } else if (line === "\\ No newline at end of file") {
      if (!canMarkNewline) return false;
      canMarkNewline = false;
    } else {
      const prefix = line[0];
      if (![" ", "+", "-"].includes(prefix)) return false;
      if (prefix !== "+") oldLeft--;
      if (prefix !== "-") newLeft--;
      if (prefix === "+") added++;
      if (prefix === "-") removed++;
      if (oldLeft < 0 || newLeft < 0) return false;
      canMarkNewline = true;
    }
  }
  return !oldLeft && !newLeft && added === additions && removed === deletions;
}

async function comparison(api, base, head, delta) {
  const page = await api.readPage(ROOT + "/compare/" + base + "..." + head + "?per_page=100");
  const value = page?.value;
  // The compare endpoint can name page one even when it is the only page.
  // Never follow a link, and never admit a next page or an unrelated range.
  const first = "<https://api.github.com/repositories/" + repositoryId + "/compare/" +
    base + "..." + head + '?per_page=100&page=1>; rel="first"';
  if (
    (page?.link !== null && page?.link !== first) ||
    value?.status !== "ahead" ||
    value.behind_by !== 0 ||
    value.base_commit?.sha !== base ||
    value.merge_base_commit?.sha !== base ||
    !positive(value.ahead_by) ||
    value.ahead_by > 100 ||
    value.ahead_by !== value.total_commits ||
    !Array.isArray(value.commits) ||
    value.commits.length !== value.total_commits ||
    !value.commits.every((item) => sha(item?.sha)) ||
    new Set(value.commits.map(({ sha }) => sha)).size !== value.commits.length ||
    value.commits.at(-1)?.sha !== head ||
    !Array.isArray(value.files) ||
    value.files.length !== delta.length
  )
    throw Error("Incomplete repair continuation comparison");
  const byPath = new Map(value.files.map((file) => [file?.filename, file]));
  let bytes = 0;
  return delta.map(({ path, status, oldBlob, newBlob }) => {
    const file = byPath.get(path);
    if (
      file?.status !== status ||
      file.previous_filename !== undefined ||
      file.sha !== (newBlob ?? oldBlob) ||
      typeof file.patch !== "string"
    )
      throw Error("Unverified repair continuation patch");
    bytes += Buffer.byteLength(file.patch);
    if (bytes > maximumPatchBytes || !completePatch(file))
      throw Error("Incomplete or oversized repair continuation patch");
    return { path, status, oldBlob, newBlob, patch: file.patch };
  });
}

// Read-only source evidence. The caller still owns the durable retry authorization,
// PR synchronization, current native CI reservation, and worker dispatch.
async function readStoppedReviewRetrySource(options) {
  return readSource(options, null);
}

async function readPublishedReworkSource({ api, newBase, newHead, checkpoint }) {
  const plan = require("./published-rework.cjs");
  return readSource({
    api, issue: 433, pullRequest: 435, oldBase: plan.base, oldHead: plan.head,
    newBase, newHead, checkpoint,
    previousContinuation: { previousHead: plan.previousHead, patchDigest: plan.previousDigest },
  }, plan);
}

async function readSource({
  api,
  issue,
  pullRequest,
  oldBase,
  oldHead,
  newBase,
  newHead,
  checkpoint = "before-update",
  previousContinuation,
}, rework) {
  if (
    !positive(issue) ||
    !positive(pullRequest) ||
    ![oldBase, oldHead, newBase, newHead].every(sha) ||
    new Set([oldBase, oldHead, newBase, newHead]).size !== 4 ||
    !["before-update", "after-update"].includes(checkpoint) ||
    (previousContinuation !== undefined &&
      (!c.exact(previousContinuation, ["previousHead", "patchDigest"]) ||
        !sha(previousContinuation.previousHead) ||
        [oldBase, oldHead, newBase, newHead].includes(previousContinuation.previousHead) ||
        !c.stringMatch(c.DIGEST, previousContinuation.patchDigest))) ||
    typeof api?.request !== "function" ||
    typeof api.readPage !== "function"
  )
    return hold();
  const branch = "agent/factory-" + issue;
  const currentHead = checkpoint === "after-update" ? newHead : oldHead;
  const read = (path) => api.request("GET", ROOT + path);
  async function current() {
    const [main, pull] = await Promise.all([read("/branches/main"), read("/pulls/" + pullRequest)]);
    return (
      main?.name === "main" &&
      main.protected === true &&
      main.commit?.sha === newBase &&
      pull?.number === pullRequest &&
      pull.state === "open" &&
      pull.draft === false &&
      isFactoryPullForIssue(pull, issue) &&
      pull.head?.sha === currentHead &&
      pull.base?.ref === "main" &&
      (rework
        ? (checkpoint === "before-update"
          ? await require("./verdict-upgrade.cjs").comparisonBase(api, pull.base.sha, newBase, true, true)
          : pull.base.sha === newBase)
        : pull.base.sha === newBase ||
          (checkpoint === "before-update" && issue === 433 && pullRequest === 435 &&
            oldBase === "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e" &&
            oldHead === "0dd4ac58b0d0f28c17b7365f73dec2f031beff1f" &&
            await require("./verdict-upgrade.cjs").comparisonBase(api, pull.base.sha, newBase, true))) &&
      publicRepository(pull.base.repo, repositoryId) &&
      publicRepository(pull.head.repo, repositoryId)
    );
  }
  try {
    if (!(await current())) return hold();
    const commits = await Promise.all(
      [oldBase, oldHead, newBase, newHead].map((id) => commit(read, id))
    );
    const oldParents = previousContinuation ? [previousContinuation.previousHead, oldBase] : [oldBase];
    if (!same(commits[1].parents, oldParents) || !same(commits[3].parents, [oldHead, newBase]))
      return hold();
    const [before, repaired, nextBase, nextRepair] = await Promise.all(
      commits.map(({ tree: id }) => tree(read, id))
    );
    const original = treeDelta(before, repaired);
    const updated = treeDelta(nextBase, nextRepair);
    if (rework ? !rework.approvedDelta(original, updated) : !same(original, updated)) return hold();
    const [oldPatch, newPatch] = await Promise.all([
      comparison(api, oldBase, oldHead, original),
      comparison(api, newBase, newHead, updated),
    ]);
    const patchDigest = c.hash(newPatch);
    if ((!rework && !same(oldPatch, newPatch)) ||
        (previousContinuation && previousContinuation.patchDigest !== c.hash(oldPatch)) ||
        !(await current())) return hold();
    return {
      ok: true,
      source: {
        version: 1,
        repositoryId,
        issue,
        pullRequest,
        branch,
        oldBase,
        oldHead,
        newBase,
        newHead,
        patchDigest,
      },
    };
  } catch {
    return hold();
  }
}

module.exports = { readStoppedReviewRetrySource, readPublishedReworkSource };
