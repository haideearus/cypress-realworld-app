// Public #418 run identities, counters, receipt hashes and native CI route.
// No model text, private policy, credentials, or GitHub write permissions.
const previous = require("./qualification-retry.cjs");
const q = require("../../factory/qualification-exercise.cjs");
const c = require("../../factory/lifecycle-contract.cjs");
const data = {
  "extra": {
    "completion:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad": {
      "actualRunnerMs": 59999,
      "drawnReviewMs": 0,
      "identity": {
        "head": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
        "requestKey": "completion:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "phase": "completion",
      "run": {
        "head": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
        "requestKey": "completion:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad",
        "runAttempt": 1,
        "runId": "52020143264",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "runnerMs": 420999,
      "status": "settled",
      "terminalDigest": "c4b9e03274146c9949b2f5d7e887ada2fff9e3e3b3b321b679b16fb7ff7e123a",
      "terminalModelJobIds": [],
      "tokenCoverage": "not-applicable",
      "tokenEvents": {}
    },
    "native-ci:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd:1": {
      "actualRunnerMs": 572999,
      "drawnReviewMs": 0,
      "identity": {
        "head": "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56",
        "requestKey": "native-ci:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd:1",
        "workflowPath": ".github/workflows/factory-ci.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "phase": "ci",
      "run": {
        "head": "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56",
        "requestKey": "native-ci:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd:1",
        "runAttempt": 1,
        "runId": "52020444139",
        "workflowPath": ".github/workflows/factory-ci.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "runnerMs": 4743996,
      "status": "settled",
      "terminalDigest": "763a9e5bb0974d0f7c3a6f1ef51129f2b4038d2a1cd461a902fc77d44b476803",
      "terminalModelJobIds": [],
      "tokenCoverage": "not-applicable",
      "tokenEvents": {}
    },
    "native-review-initial:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd": {
      "actualRunnerMs": 0,
      "drawnReviewMs": 0,
      "identity": {
        "head": "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56",
        "requestKey": "native-review-initial:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd",
        "workflowPath": ".github/workflows/factory-review-status.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "phase": "review-check",
      "run": {
        "head": "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56",
        "requestKey": "native-review-initial:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd",
        "runAttempt": 1,
        "runId": "52020444179",
        "workflowPath": ".github/workflows/factory-review-status.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "runnerMs": 600999,
      "status": "settled",
      "terminalDigest": "1984ac614926b02f69a7398d3c4ae2fc8ced73c5f107b3718502eaf8a9d29977",
      "terminalModelJobIds": [],
      "tokenCoverage": "not-applicable",
      "tokenEvents": {}
    },
    "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287": {
      "actualRunnerMs": 99998,
      "claudeUsageMicroUsd": 1156474,
      "drawnReviewMs": 0,
      "identity": {
        "head": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
        "requestKey": "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287",
        "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "phase": "code",
      "run": {
        "head": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
        "requestKey": "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287",
        "runAttempt": 1,
        "runId": "52019293500",
        "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
        "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
      },
      "runnerMs": 1981998,
      "status": "settled",
      "terminalDigest": "bce44a56239f5eece8068b798b1940682c958f516bdc6f6c9ed6efdbf83e39bd",
      "terminalModelJobIds": [
        "160839631221"
      ],
      "tokenCoverage": "incomplete",
      "tokenEvents": {
        "0acceeb83760268470dacd2e94f56278f18f4f5320badb913eae5345ca52c6f0": {
          "complete": false,
          "digest": "17110db171a6901dfdac34ce4170e6238663ef97a9a4d15755cb0d4c0e344ec1",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        },
        "393830a7b1c2adfaa7f93327fe4df4e9c87536d2f5d6dde6e824f7c99e490904": {
          "complete": false,
          "digest": "f708896f22e7a2be8acc84bdf403999f38861dbe235d311111fba28479e3394a",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        },
        "6936d38e0a8d61154070514b061086f6b47578e71c341fba2863aefae16affc4": {
          "complete": false,
          "digest": "781e88869edfc3b92d3eae464feaeb318fee02b61c5920f58a39f2410686daa4",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 11095,
            "cacheWriteTokens": 1704,
            "inputTokens": 2,
            "outputTokens": 9
          }
        },
        "8367a193028395b6ba7c498e0bb585a2b6701830ebdd24da8bffb7c3344fd0b9": {
          "complete": false,
          "digest": "9caf2252b8780ff5b0cf02e95e8041a5a683d3c869f6e7aa8cd9e76cf8e3505e",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        },
        "98fd188a1b70657b8eb83e8f1d6d3c9d71852c58a877d9aabb2ba82c171d8ba9": {
          "complete": false,
          "digest": "8d0feb1386fb748b9577e0dee21885ca0681d34cd217fcf7b1ac3d03a19ff243",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "d557c9eb73e5a9190c8b4ecb3044397378da64d2146c61aa9d1c39d05bc2c7f0",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 1230,
            "inputTokens": 2,
            "outputTokens": 32
          }
        },
        "9b4257ec626ad03b6e3b3cdd1536415996890d31b44e5d7c9fba1b66be4cd9ce": {
          "complete": false,
          "digest": "9e792fa0b14a05916d92d9353a757a7912b54b508151fede79634c17690f20e7",
          "estimatedUsageMicroUsd": 9674,
          "jobId": "160839631221",
          "kind": "final",
          "reportedComplete": true,
          "sessionId": "d557c9eb73e5a9190c8b4ecb3044397378da64d2146c61aa9d1c39d05bc2c7f0",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 443
          }
        },
        "d15db10e40a35d657bc832a193ce1a2cdaadc208d5faafa37312d9ff45312ae6": {
          "complete": false,
          "digest": "8d09d44c1691fe3ea270407cd56e6464de5ee50849cae000555bd9972a3559a0",
          "estimatedUsageMicroUsd": 101461,
          "jobId": "160839631221",
          "kind": "final",
          "reportedComplete": true,
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 3750
          }
        },
        "d579d46abe6ea12bab383c077913915cd78c10f3a20586cb9d83604975c1eee3": {
          "complete": false,
          "digest": "2dbf17558c25bb838f4425ea269e69be8234602b74f792aec909338a1bc7adbb",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 4899,
            "inputTokens": 2,
            "outputTokens": 6
          }
        },
        "d851006902561558021e1f14e467a7ab6793d8b1f9f3d50c7916ee1596ebbd3f": {
          "complete": false,
          "digest": "626338257b93057c2a1edece925cfa236b8058c6263b4c18d5438d7a6dd54014",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        },
        "e2bd8bfbafcb6d1fc497fff48dba93a59a151c79b4b1f7467bf5baf950817188": {
          "complete": false,
          "digest": "2fd57dcc920202df9b7efa344080ad5caf8ab2a23b96ff954bb20e11e84a2747",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        },
        "eea11cf688f22914ee18face9f8cd51f69680028f49b1671ee77dd0de1641938": {
          "complete": false,
          "digest": "33c6f1054a66582dc336e93fe80f752f93d12fdd09e096fa4b685b79a0126719",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 4899,
            "cacheWriteTokens": 6196,
            "inputTokens": 2,
            "outputTokens": 8
          }
        },
        "eee662b74d09097696ba9ba290c6bb811245e18c53373bf851a972b1743519c7": {
          "complete": false,
          "digest": "500959bfc71a24fac6bc0e95ca428540faba31f93d39022592dc86f193c38dd1",
          "jobId": "160839631221",
          "kind": "snapshot",
          "sessionId": "b0f721b9fdbdf3da0db10b2be59390a4b63d18ada04843b6cb8416bbf11dcf76",
          "values": {
            "cacheReadTokens": 12799,
            "cacheWriteTokens": 1670,
            "inputTokens": 2,
            "outputTokens": 8
          }
        }
      }
    }
  },
  "consumed": {
    "cacheReadTokens": 28793,
    "cacheWriteTokens": 25521,
    "inputTokens": 14,
    "outputTokens": 4679,
    "runnerMs": 932988
  },
  "route": {
    "attempts": {
      "1": {
        "pullRequest": 425,
        "runId": "52020444139",
        "triggeringActorId": "356310548",
        "workflowId": "414781558"
      }
    },
    "initialReview": {
      "grantId": "native-review-initial:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd",
      "workflowBlob": "b24c3ba8862803056aa98c19aa9f347d7c56a599"
    },
    "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
    "publication": {
      "base": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
      "grantId": "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287"
    },
    "target": {
      "actorId": "356310548",
      "event": "pull_request",
      "head": "d6403337ab4b3d15d8ea7e7aeedce1cde114bf56",
      "headBranch": "agent/factory-418",
      "pullRequest": null,
      "repositoryId": "1453935262",
      "workflowBlob": "0ce04313ec097957b1eed0ce1b7290290d30205d",
      "workflowSha": "7eeaf60bea3c70fddeb3d514a66d071f825a24df"
    }
  },
  "journal": {
    "qualification-recovery:418:4e01b83bab89ea8ea1570de486e11c0947c1fd0bbe3cea1f0c82495da7c23ada": {
      "metadata": {
        "amendmentRequired": false,
        "intentDigest": "6c1fe826a4133ebf69b1a0f280fc47ef5a3d332e16b7021581f127a770b4309f",
        "mutationId": "qualification-recovery:418:4e01b83bab89ea8ea1570de486e11c0947c1fd0bbe3cea1f0c82495da7c23ada",
        "operation": "update"
      },
      "record": {
        "digest": "7f1ef5fb83330472cf4f38117dbf49b498472b66d1d2ed8b4b28fcdd709bdfb0",
        "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
        "operation": "update",
        "path": "mutations/9cd96b78e03a2a5c94422852f2cc1ee111c0dacc115035a6e124a7ad3ecc3393.json"
      }
    },
    "stage-release:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad": {
      "metadata": {
        "amendmentRequired": false,
        "completion": {
          "effectDigest": "dd82f5c219dfd1fcea5c2934ef2e1a1ff49badfde7750a633eb9f4ff68f92e43",
          "grantId": "pickup:e043cde32af7a2ff0adb616cc6d131da2e10cf8649b0ccd3b3c63204599df287",
          "outcome": "passed",
          "outcomeDigest": "415f203ec8a9a61f4feeb634e97e96292ee2e95899338be2212350acb1668431",
          "runAttempt": 1,
          "runId": "52019293500"
        },
        "intentDigest": "cf6cd209ff226de04bdd11b63a2fc934420d9c240cfbfbb9f179937f3b998328",
        "mutationId": "stage-release:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad",
        "operation": "update"
      },
      "record": {
        "digest": "84d317807b149aab4e2d4e9896932b6fb0d018623ffff6f723ef9c9665c62bf3",
        "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
        "operation": "update",
        "path": "mutations/c0acf6f18061d6ceca3bd9e98a4264893a8f52d2153056683e9e4bed2210d1d6.json"
      }
    }
  },
  "beforeSettlement": {
    "reserved": {
      "cacheReadTokens": 0,
      "cacheWriteTokens": 0,
      "inputTokens": 0,
      "outputTokens": 0,
      "runnerMs": 5765994
    },
    "consumed": {
      "cacheReadTokens": 28793,
      "cacheWriteTokens": 25521,
      "inputTokens": 14,
      "outputTokens": 4679,
      "runnerMs": 299990
    },
    "differs": {
      "completion:a9f04f44669c32955f2f8cb5b965035b02390512472852c44039769bc68537ad": {
        "actualRunnerMs": null,
        "status": "reserved",
        "terminalDigest": null,
        "terminalModelJobIds": null,
        "tokenCoverage": null
      },
      "native-ci:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd:1": {
        "actualRunnerMs": null,
        "run": null,
        "status": "reserved",
        "terminalDigest": null,
        "terminalModelJobIds": null,
        "tokenCoverage": null
      },
      "native-review-initial:985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd": {
        "actualRunnerMs": null,
        "run": null,
        "status": "reserved",
        "terminalDigest": null,
        "terminalModelJobIds": null,
        "tokenCoverage": null
      }
    }
  }
};

module.exports = () => {
  const { snapshot, ticket: prior, journal } = previous();
  const { extra, consumed, route, journal: receipts, beforeSettlement } = structuredClone(data);
  const ticket = structuredClone(prior);
  Object.assign(ticket, { consumed, head: route.target.head, phase: "ci", status: "waiting-ci", reason: null });
  Object.assign(ticket.runnerBudget.grants, extra);
  const submitted = structuredClone(ticket);
  for (const [key, values] of Object.entries(beforeSettlement.differs))
    Object.assign(submitted.runnerBudget.grants[key], values);
  submitted.consumed = beforeSettlement.consumed;
  submitted.reserved = beforeSettlement.reserved;
  for (const [id, { metadata, record }] of Object.entries(receipts)) {
    const lifecycle = id === q.submissionRebaseId ? q.requeue(prior, route.publication.base) : submitted;
    const entry = { ...metadata, lifecycle };
    if (c.hash(entry) !== record.digest) throw Error("Unexpected historical receipt");
    snapshot.state.mutations[id] = record;
    journal.push(entry);
  }
  snapshot.state.nativeCI = { "985d4b509661be13c9572c1bc7374565269229270839ada60c9d9ca5a91910fd": route };
  const store = {
    read: async () => snapshot,
    load: async id => id === ticket.id ? { lifecycle: ticket } : null,
    now: () => Date.parse("2026-12-26T23:15:00Z"),
    readJson: async (path, ref, digest) => journal.find(entry => ref === snapshot.ref &&
      "mutations/" + c.hash(entry.mutationId) + ".json" === path && c.hash(entry) === digest),
  };
  return { snapshot, ticket, store, journal, route };
};

module.exports.failedChecks = main => {
  const branch = "agent/factory-418";
  const repo = { id: 1453935262, full_name: "haideearus/cypress-realworld-app", private: false, fork: true };
  const bot = { id: 356310548, login: "haideearus-software-factory[bot]", type: "Bot" };
  const pr = { number: 425, draft: false, state: "open", merged: false, user: bot,
    head: { ref: branch, sha: q.failedHead, repo }, base: { ref: "main", sha: main, repo } };
  const ref = { ref: "refs/heads/" + branch, object: { sha: q.failedHead, type: "commit" } };
  const attempt = { status: "completed", run_attempt: 1, head_sha: q.failedHead };
  const run = { ...attempt, event: "pull_request", head_branch: branch, actor: bot, triggering_actor: bot,
    repository: repo, head_repository: repo };
  const ci = { ...run, id: 52020444139, conclusion: "failure", workflow_id: 414781558, path: ".github/workflows/factory-ci.yml" };
  const gate = { ...run, id: 52020444179, conclusion: "cancelled", workflow_id: 417149120, path: ".github/workflows/factory-review-status.yml" };
  const failed = { ...attempt, id: 160843321759, run_id: ci.id, conclusion: ci.conclusion, name: "verify",
    runner_id: 1000010157, steps: [{ name: "Run yarn types && yarn lint && yarn test:unit:ci", conclusion: "failure" }] };
  const cancelled = { ...attempt, id: 160843321936, run_id: gate.id, conclusion: gate.conclusion,
    name: "Factory review gate", runner_id: 0, steps: [] };
  const open = [pr];
  const live = { ref: "refs/heads/main", object: { sha: main, type: "commit" } };
  const chain = [q.thirdHead, "822f68210f3e99df5395f8f4886d4ae1f9698ab6", "2c8ceebf864025c3b499c19006d3b91483a49f0b", main];
  const comparison = { status: "ahead", behind_by: 0, ahead_by: 3, total_commits: 3,
    base_commit: { sha: q.thirdHead }, merge_base_commit: { sha: q.thirdHead },
    commits: chain.slice(1).map((sha, i) => ({ sha, parents: [{ sha: chain[i] }] })) };
  const routes = {
    "/git/ref/heads/main": live,
    ["/compare/" + q.thirdHead + "..." + main + "?per_page=4"]: comparison,
    ["/git/ref/heads/" + branch]: ref, "/pulls/425": pr,
    "/pulls?state=open&head=haideearus%3Aagent%2Ffactory-418&base=main&per_page=2": open,
    ["/actions/runs/" + ci.id]: ci, ["/actions/runs/" + gate.id]: gate,
    ["/actions/jobs/" + failed.id]: failed, ["/actions/jobs/" + cancelled.id]: cancelled,
  };
  const get = path => routes[path.replace(/^\/repos\/haideearus\/cypress-realworld-app/, "")];
  return { pr, ref, ci, gate, failed, cancelled, open, get, live, comparison };
};

// The failed CI reservation and cancelled, runnerless gate for the first #426 head.
module.exports.failedSetup = () => ({
  "plan": {
    "expiresAt": "2026-12-27T01:37:10.000Z",
    "issuedAt": "2026-12-27T00:14:59.601Z",
    "jobs": {
      "review": {
        "action": "ready_for_review",
        "checkSuiteId": 140661786900,
        "conclusion": null,
        "head": "ae619153d7b2597931df014f4b6bc60c97ab70ae",
        "jobId": 160874089085,
        "kind": "review",
        "runId": "52030055137",
        "status": "waiting"
      },
      "verify": {
        "checkSuiteId": 140660742772,
        "conclusion": null,
        "head": "ae619153d7b2597931df014f4b6bc60c97ab70ae",
        "jobId": 160872916727,
        "kind": "verify",
        "runId": "52029698073",
        "status": "waiting"
      }
    },
    "target": {
      "base": "7eeaf60bea3c70fddeb3d514a66d071f825a24df",
      "branch": "codex/v3-417-publication-recovery",
      "head": "ae619153d7b2597931df014f4b6bc60c97ab70ae",
      "merge": "75bcd9b7aa3432eff98accc734f9f6fed2295997",
      "pull": 426,
      "reviewDigest": "9b5495b0bb1bf6cf87aeae7ceb8cd7b0f46d68bf887926098069ba91d25768e5",
      "reviewId": 160873976014,
      "reviewSource": "codex-check",
      "reviewerId": 6022589,
      "tree": "311e3550239577897a50eb29a31126266c3a3247",
      "workflowBlobs": {
        "review": "43cefc1c16d21bd62a9daae9ff4bf55dd4c40908",
        "verify": "d12acdeae11349c30a139bbc1e53d2291f9c640e"
      }
    },
    "version": 1
  },
  "receipt": {
    "actualRunnerMs": 682999,
    "checks": {
      "review": {
        "action": "ready_for_review",
        "checkSuiteId": 140661786900,
        "conclusion": "cancelled",
        "head": "ae619153d7b2597931df014f4b6bc60c97ab70ae",
        "jobId": 160874089085,
        "kind": "review",
        "runId": "52030055137",
        "runnerMs": 0,
        "status": "completed"
      },
      "verify": {
        "checkSuiteId": 140660742772,
        "conclusion": "failure",
        "head": "ae619153d7b2597931df014f4b6bc60c97ab70ae",
        "jobId": 160872916727,
        "kind": "verify",
        "runId": "52029698073",
        "runnerMs": 682999,
        "status": "completed"
      }
    },
    "overrun": false,
    "planDigest": "1c6011fcf2a21a54c56b6403c8770987ebc7a77f2f68ec8e6899714648a42284",
    "version": 1
  }
});
