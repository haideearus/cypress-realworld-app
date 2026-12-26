// Public ledger metadata after the held #418 attempt was fully accounted.
// No prompts, raw model output, user data or access credentials.
module.exports = () => {
  const snapshot = {
    "amendments": [],
    "approved": {
      "cacheReadTokens": 0,
      "cacheWriteTokens": 0,
      "inputTokens": 0,
      "outputTokens": 0,
      "runnerMs": 19700979
    },
    "consumed": {
      "cacheReadTokens": 0,
      "cacheWriteTokens": 4909,
      "inputTokens": 2,
      "outputTokens": 214,
      "runnerMs": 144994
    },
    "criteriaHash": "35ccd8b0fdddb2279d2350cdf6a86e400d4401c823cd5807aeb777f36c779500",
    "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
    "id": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
    "issue": 418,
    "kind": "ticket",
    "legacy": null,
    "nextEligibleAt": null,
    "phase": "code",
    "policyId": "bf323cd2965fe13b72ebb3060c2c1f82a78f1b24e092f5f9b0b26627181f7721",
    "reason": "HOLD_ORDINARY_CODE_OUTCOME",
    "reserved": {
      "cacheReadTokens": 0,
      "cacheWriteTokens": 0,
      "inputTokens": 0,
      "outputTokens": 0,
      "runnerMs": 0
    },
    "reviewReserve": {
      "cacheReadTokens": 0,
      "cacheWriteTokens": 0,
      "inputTokens": 0,
      "outputTokens": 0,
      "runnerMs": 1981998
    },
    "runnerBudget": {
      "claudeUsageCapMicroUsd": 1500000,
      "grants": {
        "completion:ce39a51f8dbaf604b43aee255c176785e9945e706056653bce111df711cc9149": {
          "actualRunnerMs": 28999,
          "drawnReviewMs": 0,
          "identity": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "completion:ce39a51f8dbaf604b43aee255c176785e9945e706056653bce111df711cc9149",
            "workflowPath": ".github/workflows/factory-metered-completion.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "phase": "completion",
          "run": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "completion:ce39a51f8dbaf604b43aee255c176785e9945e706056653bce111df711cc9149",
            "runAttempt": 1,
            "runId": "51970726106",
            "workflowPath": ".github/workflows/factory-metered-completion.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "runnerMs": 420999,
          "status": "settled",
          "terminalDigest": "2c4d42492552eae5831bf241e9b19b3c3215ca4b5d8574e390c5fcdb0d3616de",
          "terminalModelJobIds": [],
          "tokenCoverage": "not-applicable",
          "tokenEvents": {}
        },
        "completion:df91acce71c4144d49aacc37a918bf744494d96760f569b59fba87f15e308040": {
          "actualRunnerMs": 23999,
          "drawnReviewMs": 0,
          "identity": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "completion:df91acce71c4144d49aacc37a918bf744494d96760f569b59fba87f15e308040",
            "workflowPath": ".github/workflows/factory-metered-completion.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "phase": "completion",
          "run": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "completion:df91acce71c4144d49aacc37a918bf744494d96760f569b59fba87f15e308040",
            "runAttempt": 1,
            "runId": "51972626370",
            "workflowPath": ".github/workflows/factory-metered-completion.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "runnerMs": 420999,
          "status": "settled",
          "terminalDigest": "9cff8ec5ab477740549e90cb3ce41c854359bd4308b17d4f4264e512f9708856",
          "terminalModelJobIds": [],
          "tokenCoverage": "not-applicable",
          "tokenEvents": {}
        },
        "pickup:2f55771783e0ced6dfc71ecf694630da78be335ec0159d92ad5be0040995880b": {
          "actualRunnerMs": 35998,
          "drawnReviewMs": 0,
          "identity": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "pickup:2f55771783e0ced6dfc71ecf694630da78be335ec0159d92ad5be0040995880b",
            "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "phase": "triage",
          "run": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "pickup:2f55771783e0ced6dfc71ecf694630da78be335ec0159d92ad5be0040995880b",
            "runAttempt": 1,
            "runId": "51969918201",
            "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "runnerMs": 1981998,
          "status": "settled",
          "terminalDigest": "c84bcc1feeefb54f529aebf2ffea77ff2d7c35f6b797d77921a6a65dace920ae",
          "terminalModelJobIds": [],
          "tokenCoverage": "not-applicable",
          "tokenEvents": {}
        },
        "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5": {
          "actualRunnerMs": 55998,
          "claudeUsageMicroUsd": 1200000,
          "drawnReviewMs": 0,
          "identity": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5",
            "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "phase": "code",
          "run": {
            "head": "a460dbf29ca56b45b6a8225b161781431041a36d",
            "requestKey": "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5",
            "runAttempt": 1,
            "runId": "51971443582",
            "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
            "workflowSha": "a460dbf29ca56b45b6a8225b161781431041a36d"
          },
          "runnerMs": 1981998,
          "status": "settled",
          "terminalDigest": "031e35ff8242f58b81e1cde911fa630f997ad6bfaf58d168785c681a3d91eeb2",
          "terminalModelJobIds": [
            "160687055419"
          ],
          "tokenCoverage": "incomplete",
          "tokenEvents": {
            "2f4e4846dda593744f3426a20322676e5804b84b744af71fa15066902f8e6852": {
              "complete": false,
              "digest": "11f6551801f861d56dc4afb9273dd2368d9c776b22340b86f1db1c87fefa7303",
              "jobId": "160687055419",
              "kind": "snapshot",
              "sessionId": "0d0154d2b40a3b35d7f6833e74bfdb222af257c1f0e18ec0ca5f6bd657d81168",
              "values": {
                "cacheReadTokens": 0,
                "cacheWriteTokens": 0,
                "inputTokens": 0,
                "outputTokens": 0
              }
            },
            "6645912c4a3ccada82d8179bfa7529ee999ead6cc778d3457fb465306ad5261e": {
              "complete": false,
              "digest": "095645d4a28afe71561cf7a675b2a07031fbfd573bc6a14c2a0758bd37974787",
              "jobId": "160687055419",
              "kind": "snapshot",
              "sessionId": "0d0154d2b40a3b35d7f6833e74bfdb222af257c1f0e18ec0ca5f6bd657d81168",
              "values": {
                "cacheReadTokens": 0,
                "cacheWriteTokens": 4909,
                "inputTokens": 2,
                "outputTokens": 8
              }
            },
            "66ce756ab8e04b3f571d806119562eb309682011dc0a218936ba3e3721af9e28": {
              "complete": false,
              "digest": "b9365b70a21b63353651d6d2b270b0f82da0ddfb515b9d93b46ee41bf3ca3436",
              "estimatedUsageMicroUsd": 21780,
              "jobId": "160687055419",
              "kind": "final",
              "reportedComplete": true,
              "sessionId": "0d0154d2b40a3b35d7f6833e74bfdb222af257c1f0e18ec0ca5f6bd657d81168",
              "values": {
                "cacheReadTokens": 0,
                "cacheWriteTokens": 0,
                "inputTokens": 0,
                "outputTokens": 206
              }
            }
          }
        }
      }
    },
    "sourceKey": "issue:418",
    "status": "held-evidence"
  };
  snapshot.runnerBudget.profile = require("../../factory/resource-policy.cjs").selectProfile("ticket").profile;
  return snapshot;
};

module.exports.metadata = () => {
  const snapshot = {
    "ref": "37f4a25d34ec1bd3edc3c5861a5b9cabc6464d9e",
    "legacy": false,
    "state": {
      "sources": {
        "issue:418": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9"
      },
      "mutations": {
        "ordinary-admit:744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9": {
          "digest": "a8c7a89221a17f5e3064b0654126f6597fc7fde2f33a45cae9cd3e571b1b6dd6",
          "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
          "operation": "admit",
          "path": "mutations/b9b2a641716652ebf02ac01e333249b9e5a3c3aad9b805382bb57aee2ae02456.json"
        },
        "stage-release:df91acce71c4144d49aacc37a918bf744494d96760f569b59fba87f15e308040": {
          "digest": "507c4871436b77345d7f2936d22f8390f8cc0b36832bf69e00f85e2175ad18e8",
          "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
          "operation": "update",
          "path": "mutations/7452e5394bb644d374d5f7e83a97c34a048882556a41e788fb8d4863d187c505.json"
        }
      },
      "activeTickets": {},
      "stopped": false
    }
  };
  const lifecycle = module.exports();
  // The protected publication decision came before the final companion charge.
  lifecycle.consumed.runnerMs = 120995;
  lifecycle.reserved.runnerMs = 420999;
  Object.assign(lifecycle.runnerBudget.grants["completion:" + require("../../factory/lifecycle-contract.cjs")
    .hash(require("../../factory/qualification-exercise.cjs").priorGrant)], {
    actualRunnerMs: null, status: "reserved", terminalDigest: null, terminalModelJobIds: null, tokenCoverage: null,
  });
  const receipt = {
    "amendmentRequired": false,
    "completion": {
      "effectDigest": "992a7e799e4c50880a86de573f78abe3e6464e5eb721b60151a083bd6f2ae158",
      "grantId": "pickup:560b3bce47ff245e7851f99582284473beb173784516dbf20d3632027dfe7ec5",
      "outcome": "failed",
      "outcomeDigest": "a51066c7ce50ace3045b7f556dc85a071fb58610e72a17e4d44a40ee941c2cf0",
      "runAttempt": 1,
      "runId": "51971443582"
    },
    "intentDigest": "0b841ca551fda7be3158d504941e026378144b68cedc56e36e16ad867d95ed8a",
    "mutationId": "stage-release:df91acce71c4144d49aacc37a918bf744494d96760f569b59fba87f15e308040",
    "operation": "update"
  };
  return { snapshot, receipt: { ...receipt, lifecycle } };
};
