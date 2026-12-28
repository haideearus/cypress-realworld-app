const assert = require("node:assert/strict");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { readStoppedReviewRetrySource } = require("../factory/stopped-review-retry-source.cjs");

const sha = (n) => n.toString(16).padStart(40, "0");
const oldBase = sha(1),
  oldHead = sha(2),
  newBase = sha(3),
  newHead = sha(4);
const path = "src/components/UserListSearchForm.tsx";
const regression = "cypress/tests/ui/new-transaction.spec.ts";
const branch = "agent/factory-361";
const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };

function fixture(checkpoint = "before-update") {
  const blob = (path, n, mode = "100644") => ({ path, mode, type: "blob", sha: sha(n) });
  const unrelated = blob(".github/workflows/factory-ci.yml", 14);
  const oldFiles = [blob(path, 10), blob(regression, 11)];
  const repairedFiles = [blob(path, 12), blob(regression, 13)];
  const revisions = new Map([
    [oldBase, { parents: [], tree: oldFiles }],
    [oldHead, { parents: [oldBase], tree: repairedFiles }],
    [newBase, { parents: [oldBase], tree: [...oldFiles, unrelated] }],
    [newHead, { parents: [oldHead, newBase], tree: [...repairedFiles, unrelated] }],
  ]);
  const refs = [oldBase, oldHead, newBase, newHead];
  const commits = new Map(
    refs.map((ref, i) => [
      ref,
      {
        sha: ref,
        tree: { sha: sha(20 + i) },
        parents: revisions.get(ref).parents.map((sha) => ({ sha })),
      },
    ])
  );
  const trees = new Map(
    refs.map((ref, i) => [
      sha(20 + i),
      {
        sha: sha(20 + i),
        truncated: false,
        tree: structuredClone(revisions.get(ref).tree),
      },
    ])
  );
  const file = (filename, n) => ({
    filename,
    sha: sha(n),
    status: "modified",
    changes: 2,
    additions: 1,
    deletions: 1,
    patch: "@@ -1,2 +1,2 @@\n-old\n+new\n context",
  });
  const files = [file(path, 12), file(regression, 13)];
  const comparison = (base, ...commits) => ({
    status: "ahead",
    ahead_by: commits.length,
    behind_by: 0,
    total_commits: commits.length,
    base_commit: { sha: base },
    merge_base_commit: { sha: base },
    commits: commits.map((sha) => ({ sha })),
    files: structuredClone(files),
  });
  const comparisons = new Map([
    [oldBase + "..." + oldHead, { link: null, value: comparison(oldBase, oldHead) }],
    [newBase + "..." + newHead, { link: null, value: comparison(newBase, oldHead, newHead) }],
  ]);
  const main = { name: "main", protected: true, commit: { sha: newBase } };
  const pull = {
    number: 363,
    state: "open",
    draft: false,
    user: { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" },
    head: {
      ref: branch,
      sha: checkpoint === "after-update" ? newHead : oldHead,
      repo: { ...repo },
    },
    base: { ref: "main", sha: newBase, repo: { ...repo } },
  };
  let mainReads = 0,
    pullReads = 0;
  const changes = {};
  const api = {
    async request(method, url) {
      assert.equal(method, "GET");
      if (url === ROOT + "/branches/main")
        return structuredClone(++mainReads > 1 && changes.main ? changes.main : main);
      if (url === ROOT + "/pulls/363")
        return structuredClone(++pullReads > 1 && changes.pull ? changes.pull : pull);
      if (url.startsWith(ROOT + "/git/commits/"))
        return structuredClone(commits.get(url.slice(-40)));
      if (url.startsWith(ROOT + "/git/trees/"))
        return structuredClone(trees.get(url.split("/").at(-1).split("?")[0]));
      assert.fail(url);
    },
    async readPage(url) {
      assert.ok(url.startsWith(ROOT + "/compare/"));
      return structuredClone(comparisons.get(url.split("/").at(-1).split("?")[0]));
    },
  };
  const read = (previousContinuation) =>
    readStoppedReviewRetrySource({
      api,
      issue: 361,
      pullRequest: 363,
      oldBase,
      oldHead,
      newBase,
      newHead,
      checkpoint,
      previousContinuation,
    });
  return { read, commits, trees, comparisons, main, pull, changes };
}

test("a same-product merge child is proved before and after the bot PR updates", async () => {
  const before = await fixture().read();
  assert.equal(before.ok, true, before.reason);
  assert.deepEqual(before.source, {
    version: 1,
    repositoryId: "1453935262",
    issue: 361,
    pullRequest: 363,
    branch,
    oldBase,
    oldHead,
    newBase,
    newHead,
    patchDigest: before.source.patchDigest,
  });
  assert.match(before.source.patchDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(await fixture("after-update").read(), before);
});

test("second retry authenticates the previous continuation's exact parents and patch", async () => {
  const previousHead = sha(8);
  const patchDigest = (await fixture().read()).source.patchDigest;
  for (const [continuation, allowed] of [
    [undefined, false],
    [{ previousHead, patchDigest }, true],
    [{ previousHead: sha(9), patchDigest }, false],
    [{ previousHead, patchDigest: "1".repeat(64) }, false],
  ]) {
    const f = fixture();
    f.commits.get(oldHead).parents = [{ sha: previousHead }, { sha: oldBase }];
    assert.equal((await f.read(continuation)).ok, allowed);
  }
});

test("a changed merge parent, actor, repository, draft, or base holds", async () => {
  for (const change of [
    (f) => {
      f.commits.get(newHead).parents.reverse();
    },
    (f) => {
      f.commits.get(oldHead).parents = [{ sha: newBase }];
    },
    (f) => {
      f.pull.user.id = 101267861;
    },
    (f) => {
      f.pull.head.repo.id++;
    },
    (f) => {
      f.pull.draft = true;
    },
    (f) => {
      f.pull.base.sha = oldBase;
    },
    (f) => {
      f.main.protected = false;
    },
    (f) => {
      f.pull.head.sha = newHead;
    },
  ]) {
    const f = fixture();
    change(f);
    assert.deepEqual(await f.read(), { ok: false, reason: "HOLD_STOPPED_REVIEW_RETRY_SOURCE" });
  }
});

test("a complete GitHub comparison may point only to its own first page", async () => {
  const { read, comparisons } = fixture();
  for (const [range, page] of comparisons) {
    page.link = "<https://api.github.com/repositories/1453935262/compare/" +
      range + '?per_page=100&page=1>; rel="first"';
  }
  assert.equal((await read()).ok, true);
  const updated = comparisons.get(newBase + "..." + newHead);
  const first = updated.link;
  for (const other of [first + ', <https://api.github.com/next>; rel="next"',
    first.replace("first", "next"), first.replace("&page=1", "&page=2"),
    first.replace("1453935262", "100"), first.replace(newBase, oldBase),
    first.replace("api.github.com", "other.invalid"), undefined]) {
    updated.link = other;
    assert.equal((await read()).ok, false);
  }
  updated.link = first;
  updated.value.commits.pop();
  assert.equal((await read()).ok, false);
});

test("partial, binary, renamed, and changed comparisons fail closed", async () => {
  const key = newBase + "..." + newHead;
  for (const change of [
    (page) => {
      page.link = '<https://api.github.com/next>; rel="next"';
    },
    (page) => {
      page.value.behind_by = 1;
    },
    (page) => {
      page.value.commits.pop();
    },
    (page) => {
      page.value.files.pop();
    },
    (page) => {
      delete page.value.files[0].patch;
    },
    (page) => {
      page.value.files[0].patch = "@@ -1,2 +1,2 @@\n-old\n+new";
    },
    (page) => {
      page.value.files[0].patch = "@@ -1,2 +1,2 @@\n-old\n+different\n context";
    },
    (page) => {
      page.value.files[0].status = "renamed";
    },
  ]) {
    const f = fixture();
    change(f.comparisons.get(key));
    assert.equal((await f.read()).ok, false);
  }
});

test("complete trees prevent a compare response from hiding content, mode, or extra files", async () => {
  for (const change of [
    (tree) => {
      tree.truncated = true;
    },
    (tree) => {
      tree.tree[0].sha = sha(61);
    },
    (tree) => {
      tree.tree[0].mode = "100755";
    },
    (tree) => {
      tree.tree[2].sha = sha(62);
    },
    (tree) => {
      tree.tree[2].path = path.toUpperCase();
    },
    (tree) => {
      tree.tree.push({ path: "src/added.ts", mode: "100644", type: "blob", sha: sha(63) });
    },
  ]) {
    const f = fixture();
    change(f.trees.get(sha(23)));
    assert.equal((await f.read()).ok, false);
  }
});

test("protected main or the PR changing during the read invalidates the proof", async () => {
  for (const change of [
    (f) => {
      f.changes.main = { ...f.main, commit: { sha: sha(49) } };
    },
    (f) => {
      f.changes.pull = { ...f.pull, head: { ...f.pull.head, sha: newHead } };
    },
  ]) {
    const f = fixture();
    change(f);
    assert.equal((await f.read()).ok, false);
  }
});
