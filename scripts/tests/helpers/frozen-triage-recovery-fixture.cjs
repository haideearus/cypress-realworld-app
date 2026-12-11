const c = require("../../factory/lifecycle-contract.cjs");

function triageRecoveryState() {
  const id = "lc-7c26c53c5da3b847c05c6116bef6e347853570385f3fb6f0aa53a680b7b1a1e9";
  const grantId = "pickup:c4056c9c7407b87e20ae13df3f999e72ec3b0a044a96991e22bdd7fde02487e1";
  const companion = "completion:c3744ed3a95d9e8b28dad1caa48aa497bdd6f55ca2a7e8e07d73ca2becfd8f64";
  const settledCompanion = "completion:8898e75e9ad354f2463074d3030a6c70bb4ce2946deec9bbd8163de40de31c26";
  const receipt = (key, digest) => ({ lifecycleId: id, operation: "update",
    path: "mutations/" + c.hash(key) + ".json", digest });
  const digests = {
    ["stage-timing:" + c.hash(grantId)]: "669aa7622c991e20df02943061c270fcad2168a30b469827a44cb5adae87524a",
    ["completion-settle:" + c.hash(settledCompanion)]: "e5101cc1478910eb53ccbfe9967542b2b27294f244b0229c2306360e3ec15472",
    ["completion-retry:" + c.hash(settledCompanion)]: "9fe67d551a6c5e66391b07a6abb15746124c48e0fc772ce59d188a321d3ef229",
  };
  const names = Object.keys(digests);
  const state = { version: 3, stopped: false, stageIntent: null, sources: { "issue:373": id },
    lifecycleIndex: { [id]: { path: "lifecycles/" + id + ".json",
      digest: "d0b294c8b04b99cf9005d9eb33441b5dbc130e87c7ca8000c9ed4fdfe78670c1" } },
    activeTickets: { [id]: { lifecycleId: id, grantId, runId: "48599616214", runAttempt: 1, dispatch: {
      workflowId: "438552918", repositoryId: "1453935262", actorId: "356310548",
      workflowBlob: "f4422a624a9633b2e9dfcd930bdaab91e02f4565",
      nonce: "ab4be283fa10442a0e06d781c4b1dfd2c7c88840fd72457546675436baf42f8d",
      requestedAt: "2026-12-10T16:59:17.554Z",
    } } },
    meteredCompletion: { lifecycleId: id, stageGrantId: grantId, grantId: companion, dispatch: null, attempt: 2 },
    mutations: Object.fromEntries(names.map(key => [key, receipt(key, digests[key])])),
  };
  return state;
}

function durableApprovalState() {
  const id = "lc-7c26c53c5da3b847c05c6116bef6e347853570385f3fb6f0aa53a680b7b1a1e9";
  const release = "stage-release:4a281a6773df5a9f7f13d4859137d8616d2893c25a73844d8465fcfee2da7f3c";
  const transfer = "failed-triage-recovery:7e5a5dbbf793d6c890e2002e70a999da84f4d468086e88a9a641f50b31a6bf18";
  const pointer = (key, digest) => ({ lifecycleId: id, operation: "update",
    path: "mutations/" + c.hash(key) + ".json", digest });
  const state = { version: 3, stopped: false, stageIntent: null, activeTickets: {}, sources: { "issue:373": id },
    lifecycleIndex: { [id]: { path: "lifecycles/" + id + ".json",
      digest: "68f1e63f18fce1f3c7b1e149b5bc143a6d4061d76a37ab02dcda14837314ff4e" } },
    mutations: {
      [release]: pointer(release, "7f5af38dcf256acdd19bf008ae38de3e759791939aec8a97bd68ab8b32e670d8"),
      [transfer]: pointer(transfer, "499314febf0dfe1639900280a38f2316c88d7ed825d71e15072d16d30c9cc182"),
    },
  };
  return state;
}

function failedDurableApprovalPlan() {
  return {
    version: 9, pull: 400, base: "cad9a78e4a2f8fd3c47f6b073f7acd8759696f96",
    head: "ff43147a725ea5e9a159b2bf7fdbe943750cb928", merge: "760bd8a82d657c132a3202c46a2ccb9749df17cf",
    tree: "35158fd9b70f5daf490a618d5569e60ba15f31d3",
    workflows: { verify: "037372bda3b5b41865e1438601f1b493c7424480", review: "a018d6c97f22649c6f09c50c9cf99746f5d49db9" },
    runs: { verify: "48648458904", review: "48648459000" }, approvedRunnerMs: 2_701_998,
    reviewDigest: "2b621866577a447776d1bb1e4aef5cae5fed0fc242cac7229a46853761f31d70",
    expiresAt: "2026-12-10T22:16:21.172Z",
  };
}

module.exports = { triageRecoveryState, durableApprovalState, failedDurableApprovalPlan };
