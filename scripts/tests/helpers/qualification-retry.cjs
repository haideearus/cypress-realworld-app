// Public, settled #418 history only. No private cost attestations or test contents.
const old = require("./qualification-hold.cjs");
const q = require("../../factory/qualification-exercise.cjs");
const c = require("../../factory/lifecycle-contract.cjs");
const data = {
  "extra": {
    "completion:b679f36960c890aff860b2b43f4e764055da0fca1965ad617daa52f0880f376e": {
      "actualRunnerMs": 0,
      "drawnReviewMs": 0,
      "identity": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "completion:b679f36960c890aff860b2b43f4e764055da0fca1965ad617daa52f0880f376e",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "phase": "completion",
      "run": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "completion:b679f36960c890aff860b2b43f4e764055da0fca1965ad617daa52f0880f376e",
        "runAttempt": 1,
        "runId": "51994694474",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "runnerMs": 420999,
      "status": "settled",
      "terminalDigest": "9c174182b609eb94246b5f9d1b552892340c3833841f1e76d8db0a28267c6ea5",
      "terminalModelJobIds": [],
      "tokenCoverage": "not-applicable",
      "tokenEvents": {}
    },
    "completion:f1b144ca69a8fe215ee7494901e7a551e56b5c1650328631c4435b2ddced9490": {
      "actualRunnerMs": 0,
      "drawnReviewMs": 0,
      "identity": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "completion:f1b144ca69a8fe215ee7494901e7a551e56b5c1650328631c4435b2ddced9490",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "phase": "completion",
      "run": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "completion:f1b144ca69a8fe215ee7494901e7a551e56b5c1650328631c4435b2ddced9490",
        "runAttempt": 1,
        "runId": "51996888157",
        "workflowPath": ".github/workflows/factory-metered-completion.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "runnerMs": 420999,
      "status": "settled",
      "terminalDigest": "4c9a55b113da9e30fe68afb4271fd9ceaccc76acc67df0f7326be06959623a2c",
      "terminalModelJobIds": [],
      "tokenCoverage": "not-applicable",
      "tokenEvents": {}
    },
    "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e": {
      "actualRunnerMs": 54998,
      "claudeUsageMicroUsd": 1178220,
      "drawnReviewMs": 0,
      "identity": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e",
        "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "phase": "code",
      "run": {
        "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
        "requestKey": "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e",
        "runAttempt": 1,
        "runId": "51993481046",
        "workflowPath": ".github/workflows/factory-lifecycle-stage.yml",
        "workflowSha": "b7109d44e4369f7ea7b036af89667c714fcba428"
      },
      "runnerMs": 1981998,
      "status": "settled",
      "terminalDigest": "af19d1918ff761b541e94354fe85b7959eaa20b267f77d9e716dcddb2dd09970",
      "terminalModelJobIds": [
        "160756914512"
      ],
      "tokenCoverage": "incomplete",
      "tokenEvents": {
        "74eea9c9926798b46ae5f2fc051709a9a1ff2ba486c407012711b6aade99cb53": {
          "complete": false,
          "digest": "095575f8fa87375dba94909aa8bbb28001401c509622076df81189c09f8c3653",
          "estimatedUsageMicroUsd": 21746,
          "jobId": "160756914512",
          "kind": "final",
          "reportedComplete": true,
          "sessionId": "e7b1f4a6b11da5a886072b95ff3e569a8cf2d5210b7265752bb5d9e2474eedfa",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 201
          }
        },
        "c71fcfe7ad0034cfdd5684fd84025228d77aaedabacc06a9cc5df90c528d006d": {
          "complete": false,
          "digest": "333e4baebb605d23fcb1b29d2f0fd48234ff0ef29779695fdd9784019098dcbe",
          "jobId": "160756914512",
          "kind": "snapshot",
          "sessionId": "e7b1f4a6b11da5a886072b95ff3e569a8cf2d5210b7265752bb5d9e2474eedfa",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 4913,
            "inputTokens": 2,
            "outputTokens": 8
          }
        },
        "fc494de8747e3f19a473fa7f71e7def1eafeab3d6d88f162ad56348eff5f67d6": {
          "complete": false,
          "digest": "330f42d8e7bb960cb30f5190f828d22d152363584006c303c7ad589b0ba094b7",
          "jobId": "160756914512",
          "kind": "snapshot",
          "sessionId": "e7b1f4a6b11da5a886072b95ff3e569a8cf2d5210b7265752bb5d9e2474eedfa",
          "values": {
            "cacheReadTokens": 0,
            "cacheWriteTokens": 0,
            "inputTokens": 0,
            "outputTokens": 0
          }
        }
      }
    }
  },
  "reserved": {
    "cacheReadTokens": 0,
    "cacheWriteTokens": 0,
    "inputTokens": 0,
    "outputTokens": 0,
    "runnerMs": 0
  },
  "consumed": {
    "cacheReadTokens": 0,
    "cacheWriteTokens": 9822,
    "inputTokens": 4,
    "outputTokens": 423,
    "runnerMs": 199992
  },
  "head": "b7109d44e4369f7ea7b036af89667c714fcba428",
  "release": {
    "amendmentRequired": false,
    "completion": {
      "effectDigest": "0b90bf2fd3facd4da57d1c4fe0f69a17e9bdf755d933082696da030ebd1dc624",
      "grantId": "pickup:1657d7d4f3a3bbc298655d333d6fce6ae35903484ba8f86b7b5df108688a111e",
      "outcome": "failed",
      "outcomeDigest": "03de4ce95e866185d3b75998b51cf3139d24e863eba4f7a4ff41c64495058c5b",
      "runAttempt": 1,
      "runId": "51993481046"
    },
    "intentDigest": "75d257966abdbfea147cfd5b62c1d4f8c9d17be222af62491b1a877d01604072",
    "mutationId": "stage-release:b679f36960c890aff860b2b43f4e764055da0fca1965ad617daa52f0880f376e",
    "operation": "update"
  },
  "rebase": {
    "amendmentRequired": false,
    "intentDigest": "9f05769ae2e33aff7d1b35a9fa7b0ae68cb2b9307443af27b3142f3f9b1a23df",
    "mutationId": "qualification-recovery:418:63864238124b22ecfad337f09a68be8057fa56b98f26a11ad27d2f6ce302a4c3",
    "operation": "update"
  },
  "mutations": {
    "stage-release:b679f36960c890aff860b2b43f4e764055da0fca1965ad617daa52f0880f376e": {
      "digest": "686e2612930153889a2d8e93bc01b5c64e7d13e7c6e01a1a0009b1f08943d261",
      "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
      "operation": "update",
      "path": "mutations/4426069ff444043273d76666e6a287a59dfb7a3093ac7323578002f78b9373a2.json"
    },
    "qualification-recovery:418:63864238124b22ecfad337f09a68be8057fa56b98f26a11ad27d2f6ce302a4c3": {
      "digest": "b8f1edb40ac25a738429f76cd9d0aeaa0e0b2742bd275a37c99b943264227b72",
      "lifecycleId": "lc-744720300173ff46c1704246e2e26a85d6bee0cb59209503746baeadc6b54ce9",
      "operation": "update",
      "path": "mutations/64c81b17873612c304704a523b456b4ef90e8d8bf2ed5402d32e9978958274c0.json"
    }
  }
};

module.exports = () => {
  const { snapshot, receipt } = old.metadata();
  const { head, mutations, extra, consumed, reserved, rebase, release } = structuredClone(data);
  const lifecycle = old();
  lifecycle.head = head;
  Object.assign(lifecycle.runnerBudget.grants, extra);
  Object.assign(lifecycle, { consumed, reserved });
  Object.assign(snapshot.state.mutations, mutations);
  const journal = [receipt, { ...rebase, lifecycle: q.requeue(old(), head) }, { ...release, lifecycle }];
  const store = {
    read: async () => snapshot,
    load: async id => id === lifecycle.id ? { lifecycle } : null,
    now: () => Date.parse("2026-12-26T19:30:00Z"),
    readJson: async (path, ref, digest) => journal.find(entry => ref === snapshot.ref &&
      "mutations/" + c.hash(entry.mutationId) + ".json" === path && c.hash(entry) === digest),
  };
  return { snapshot, store, ticket: lifecycle, journal };
};
