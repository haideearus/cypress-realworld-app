const assert = require("node:assert/strict");
const test = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { authorizeStoppedMaintenanceCI, main } = require("../factory/stopped-maintenance-ci.cjs");

const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false };
const owner = { id: 101267861, login: "haideearus", type: "User" };
const base = "b46b5b24c3e34fe94eccee11497b99aeebfd094a";
const head = "b".repeat(40);
const merge = "c".repeat(40);
const ref = "017d660f2fea079d0f0401b4073e271a64a9bb24";
const branch = "codex/factory-review-recovery";
const runId = "47265945048";
const workflow = ".github/workflows/factory-ci.yml";
const pr = {
  number: 364,
  state: "open",
  draft: true,
  user: owner,
  merge_commit_sha: merge,
  head: { ref: branch, sha: head, repo },
  base: { ref: "main", sha: base, repo },
};

function fixture() {
  const env = {
    GITHUB_REPOSITORY: repo.full_name,
    GITHUB_REPOSITORY_ID: String(repo.id),
    GITHUB_REF: "refs/pull/364/merge",
    GITHUB_HEAD_REF: branch,
    GITHUB_BASE_REF: "main",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: "test-event.json",
    GITHUB_ACTOR: owner.login,
    GITHUB_TRIGGERING_ACTOR: owner.login,
    GITHUB_ACTOR_ID: String(owner.id),
    GITHUB_JOB: "admission",
    GITHUB_OUTPUT: "test-output",
    GITHUB_SHA: merge,
    GITHUB_WORKFLOW_SHA: merge,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_ENABLED: "false",
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "false",
  };
  const event = structuredClone({
    action: "synchronize",
    number: 364,
    repository: repo,
    sender: owner,
    pull_request: pr,
  });
  const expectedPaths = {
    main: ROOT + "/branches/main",
    pull: ROOT + "/pulls/364",
    run: ROOT + "/actions/runs/" + runId + "/attempts/1",
  };
  const replies = new Map([
    [expectedPaths.main, { name: "main", protected: true, commit: { sha: base } }],
    [expectedPaths.pull, structuredClone(pr)],
    [
      expectedPaths.run,
      structuredClone({
        id: Number(runId),
        run_attempt: 1,
        workflow_id: 414781558,
        path: workflow,
        event: "pull_request",
        repository: repo,
        head_repository: repo,
        actor: owner,
        triggering_actor: owner,
        head_branch: branch,
        head_sha: head,
        pull_requests: [pr],
        status: "in_progress",
        conclusion: null,
      }),
    ],
  ]);
  const calls = [];
  const api = {
    async request(method, path) {
      assert.equal(method, "GET");
      assert.ok(replies.has(path), path);
      calls.push(path);
      return replies.get(path);
    },
  };
  const ledger = [{ ref, legacy: false, state: { stopped: true } }];
  let reads = 0;
  const store = { read: async () => ledger[Math.min(reads++, ledger.length - 1)] };
  return { env, event, api, store, calls, ledger, replies, expectedPaths };
}

test("the maintenance admission returns one exact native run while both Stop reads agree", async () => {
  const f = fixture();
  assert.deepEqual(await authorizeStoppedMaintenanceCI(f), { ok: true, runId, runAttempt: 1 });
  assert.deepEqual(f.calls.sort(), Object.values(f.expectedPaths).sort());
});

test("wrong action, actor, ref, attempt, active switches, deployment hold or repository fail before any provider read", async () => {
  for (const change of [
    ({ event }) => {
      event.action = "opened";
    },
    ({ event }) => {
      event.pull_request.draft = false;
    },
    ({ event }) => {
      event.sender.id++;
    },
    ({ event }) => {
      event.pull_request.base.repo.id++;
    },
    ({ event }) => {
      event.pull_request.head.ref = "other-branch";
    },
    ({ event }) => {
      event.pull_request.head.sha = "not-a-sha";
    },
    ({ env }) => {
      env.GITHUB_RUN_ATTEMPT = "2";
    },
    ({ env }) => {
      env.GITHUB_EVENT_NAME = "workflow_dispatch";
    },
    ({ env }) => {
      env.GITHUB_JOB = "app";
    },
    ({ env }) => {
      env.GITHUB_REF = "refs/pull/363/merge";
    },
    ({ env }) => {
      env.GITHUB_TRIGGERING_ACTOR = "another-user";
    },
    ({ env }) => {
      env.GITHUB_ACTOR_ID = "7";
    },
    ({ env }) => {
      env.GITHUB_REPOSITORY_ID = "7";
    },
    ({ env }) => {
      env.GITHUB_WORKFLOW_SHA = "1".repeat(40);
    },
    ({ env }) => {
      env.FACTORY_AUTOMATION_ENABLED = "true";
    },
    ({ env }) => {
      delete env.FACTORY_DEPLOYMENT_HOLD;
    },
  ]) {
    const f = fixture();
    change(f);
    assert.deepEqual(await authorizeStoppedMaintenanceCI(f), {
      ok: false,
      reason: "HOLD_MAINTENANCE_CI_CONTEXT",
    });
    assert.deepEqual(f.calls, []);
  }
});

test("the exact current PR, protected main and provider attempt must all agree", async () => {
  for (const [source, change] of [
    [
      "main",
      (record) => {
        record.protected = false;
      },
    ],
    [
      "main",
      (record) => {
        record.commit.sha = head;
      },
    ],
    [
      "pull",
      (record) => {
        record.head.sha = base;
      },
    ],
    [
      "pull",
      (record) => {
        record.merge_commit_sha = head;
      },
    ],
    [
      "pull",
      (record) => {
        record.user.id++;
      },
    ],
    [
      "run",
      (record) => {
        record.status = "waiting";
      },
    ],
    [
      "run",
      (record) => {
        record.actor.id++;
      },
    ],
    [
      "run",
      (record) => {
        record.triggering_actor.login = "another-user";
      },
    ],
    [
      "run",
      (record) => {
        record.workflow_id++;
      },
    ],
    [
      "run",
      (record) => {
        record.path = ".github/workflows/similar.yml";
      },
    ],
    [
      "run",
      (record) => {
        record.pull_requests.push(pr);
      },
    ],
    [
      "run",
      (record) => {
        record.head_repository.private = true;
      },
    ],
  ]) {
    const f = fixture();
    change(f.replies.get(f.expectedPaths[source]));
    assert.deepEqual(await authorizeStoppedMaintenanceCI(f), {
      ok: false,
      reason: "HOLD_MAINTENANCE_CI_PROVIDER",
    });
  }
});

test("active, moving or unavailable ledger evidence fails closed", async () => {
  for (const mutate of [
    ({ ledger }) => {
      ledger[0].state.stopped = false;
    },
    ({ ledger }) => {
      ledger[0].legacy = true;
    },
    ({ ledger }) => {
      ledger.push({ ref: "a".repeat(40), legacy: false, state: { stopped: true } });
    },
    ({ ledger }) => {
      ledger.push({ ref, legacy: false, state: { stopped: false } });
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.deepEqual(await authorizeStoppedMaintenanceCI(f), {
      ok: false,
      reason: "HOLD_MAINTENANCE_CI_STOP",
    });
  }
  const f = fixture();
  f.api.request = async () => {
    throw Error("nonpublic failure details");
  };
  assert.deepEqual(await authorizeStoppedMaintenanceCI(f), {
    ok: false,
    reason: "HOLD_MAINTENANCE_CI_EVIDENCE",
  });
});

test("CLI writes only the canonical GitHub outputs after a successful admission", async () => {
  const f = fixture();
  const writes = [];
  const options = {
    ...f,
    readFile(path, encoding) {
      assert.equal(path, "test-event.json");
      assert.equal(encoding, "utf8");
      return JSON.stringify(f.event);
    },
    appendFile(...args) {
      writes.push(args);
    },
  };
  await main(f.env, options);
  assert.deepEqual(writes, [["test-output", "allowed=true\nrun_id=" + runId + "\nattempt=1\n"]]);
  f.event.action = "reopened";
  await assert.rejects(() => main(f.env, options), /HOLD_MAINTENANCE_CI_CONTEXT/);
  assert.equal(writes.length, 1);
});
