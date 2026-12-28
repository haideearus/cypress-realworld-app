const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ROOT } = require("../factory/github.cjs");
const { hash } = require("../factory/lifecycle-contract.cjs");
const { fixture, base, head, merge } = require("./helpers/owner-pr-evidence-fixture.cjs");

const bootstrapBase = "74439e05f533eca711f5188feeabd7ebc403bda8";
const bootstrapBranch = "codex/v3-regular-runtime-qualification";
const workflowPaths = {
  verify: ".github/workflows/factory-ci.yml",
  review: ".github/workflows/factory-review-status.yml",
};

function bootstrapFixture() {
  const { bootstrapWorkflowBlobs, specs } = require("../factory/owner-pr-evidence.cjs");
  const f = fixture();
  f.pull.base.sha = bootstrapBase;
  f.pull.head.ref = bootstrapBranch;
  f.reads.get("/branches/main").commit.sha = bootstrapBase;
  f.reads.get(`/git/commits/${merge}`).parents[0].sha = bootstrapBase;
  f.compare.merge_base_commit.sha = bootstrapBase;
  f.reads.set(`/compare/${bootstrapBase}...${head}`, f.compare);
  f.reads.set(`/contents/scripts/factory?ref=${bootstrapBase}`, []);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    f.reads.set(`/contents/${path}?ref=${bootstrapBase}`, {
      type: "file",
      path,
      sha: specs[kind].workflowBlob,
    });
    for (const ref of [head, merge]) {
      f.reads.set(`/contents/${path}?ref=${ref}`, {
        type: "file",
        path,
        sha: bootstrapWorkflowBlobs[kind],
      });
    }
  }
  const addWorkflow = (kind) => {
    const file = {
      filename: workflowPaths[kind],
      status: "modified",
      sha: bootstrapWorkflowBlobs[kind],
    };
    f.pages.get("/pulls/403/files?per_page=100").push(file);
    f.compare.files.push({ ...file });
    f.directory.tree.push({ path: file.filename, mode: "100644", type: "blob", sha: file.sha });
    f.pull.changed_files++;
  };
  addWorkflow("verify");
  addWorkflow("review");
  return f;
}

const appId = 6022589;
const checkId = 149852247809;
const checkName = "Factory bootstrap independent review";
const checkPath = `/check-runs/${checkId}`;
const checksPath = `/commits/${head}/check-runs?check_name=${encodeURIComponent(checkName)}&app_id=${appId}&filter=all&per_page=100`;

function appFixture() {
  const f = bootstrapFixture();
  const check = {
    id: checkId,
    url: `https://api.github.com${ROOT}${checkPath}`,
    app: { id: appId, slug: "haide-factory-bootstrap-review" },
    name: checkName,
    head_sha: head,
    external_id: `factory-recovery:${hash({ pull: 403, base: bootstrapBase, head, tree: f.target.tree })}`,
    check_suite: { id: 131777308313 },
    completed_at: "2026-01-01T10:00:00Z",
    status: "completed",
    conclusion: "success",
  };
  const list = { total_count: 1, check_runs: [structuredClone(check)] };
  f.reads.set(checkPath, check);
  f.pages.set(checksPath, list);
  return { ...f, check, list, syncCheck: () => (list.check_runs[0] = structuredClone(check)) };
}

function trialFixture() {
  const f = appFixture();
  const { TRIAL_BOOTSTRAP_BASE: base, TRIAL_BOOTSTRAP_BRANCH: branch, bootstrapWorkflowBlobs } =
    require("../factory/owner-pr-evidence.cjs");
  const pull = 404;
  Object.assign(f.pull, { number: pull });
  f.pull.base.sha = base;
  f.pull.head.ref = branch;
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/" + pull, f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  const files = f.pages.get("/pulls/403/files?per_page=100");
  f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path =
    "docs/factory/OPERATIONS.md";
  f.pages.set("/pulls/" + pull + "/files?per_page=100", files);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    f.reads.set("/contents/" + path + "?ref=" + base, { type: "file", path, sha: bootstrapWorkflowBlobs[kind] });
    const newBlob = (kind === "verify" ? "a" : "b").repeat(40);
    for (const ref of [head, merge]) f.reads.get("/contents/" + path + "?ref=" + ref).sha = newBlob;
    files.find(file => file.filename === path).sha = newBlob;
    f.compare.files.find(file => file.filename === path).sha = newBlob;
    f.directory.tree.find(file => file.path === path).sha = newBlob;
  }
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();
  return f;
}

test("the trial bootstrap binds its approved tree and workflow blobs to the separate scope", async () => {
  const { readBootstrapPR, validBootstrapTarget, TRIAL_BOOTSTRAP_KEY } =
    require("../factory/owner-pr-bootstrap-evidence.cjs");
  const f = trialFixture();
  const target = await readBootstrapPR(f.api, checkId, "codex-check", TRIAL_BOOTSTRAP_KEY, 404);
  assert.equal(validBootstrapTarget(target), true);
  assert.equal(target.pull, 404);
  assert.equal(target.workflowBlobs.verify, "a".repeat(40));
  assert.equal(await readBootstrapPR(f.api, checkId, "github-review", TRIAL_BOOTSTRAP_KEY, 404), null);
  f.reads.get("/contents/" + workflowPaths.verify + "?ref=" + head).sha = "f".repeat(40);
  f.reads.get("/contents/" + workflowPaths.verify + "?ref=" + merge).sha = "f".repeat(40);
  assert.equal(await readBootstrapPR(f.api, checkId, "codex-check", TRIAL_BOOTSTRAP_KEY, 404), null);
});

test("the verdict migration binds #437 to the measured predecessor, tree, App and two workflow pins", async t => {
  const owner = require("../factory/owner-pr-evidence.cjs");
  const ix = require("../factory/native-ci-index.cjs");
  const gate = require("../factory/initial-review-check.cjs");
  const base = "9f32d56ca0e62364b3e2a486a4bdf4f094f7160e";
  const pull = 437;
  const branch = "codex/436-held-verdict-retry";
  assert.equal(owner.bootstrapKeyFor({ pull, base, branch }), "verdict-upgrade-436");
  assert.equal(owner.bootstrapKeyFor({ pull: 438, base, branch }), null);
  assert.equal(owner.bootstrapKeyFor({ pull, base: head, branch }), null);
  const f = trialFixture();
  f.pull.number = pull;
  f.pull.base.sha = base;
  f.pull.head.ref = branch;
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/437", f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  const files = f.pages.get("/pulls/403/files?per_page=100");
  f.pages.set("/pulls/437/files?per_page=100", files);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    const [old, sha] = kind === "verify"
      ? [ix.PUBLICATION_CI_WORKFLOW_BLOB, ix.VERDICT_CI_WORKFLOW_BLOB]
      : [gate.PUBLICATION_REVIEW_WORKFLOW_BLOB, gate.VERDICT_REVIEW_WORKFLOW_BLOB];
    f.reads.set("/contents/" + path + "?ref=" + base, { type: "file", path, sha: old });
    for (const ref of [head, merge]) f.reads.get("/contents/" + path + "?ref=" + ref).sha = sha;
    files.find(file => file.filename === path).sha = sha;
    f.compare.files.find(file => file.filename === path).sha = sha;
    f.directory.tree.find(file => file.path === path).sha = sha;
  }
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();
  let authentic = false;
  const context = {};
  t.mock.method(require("../factory/verdict-upgrade.cjs"), "predecessor", async value =>
    value === context && authentic);
  const read = () => owner.readBootstrapPR(f.api, checkId, "codex-check", owner.VERDICT_LANE, pull, context);
  assert.equal(await read(), null);
  authentic = true;
  assert.equal(owner.validBootstrapTarget(await read()), true);
  f.check.conclusion = "failure";
  f.syncCheck();
  assert.equal(await read(), null);
  f.check.conclusion = "success";
  f.syncCheck();
  f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path =
    "scripts/factory/runtime-capabilities.json";
  assert.equal(await read(), null);
  f.file.filename = f.compare.files[0].filename = f.directory.tree[0].path =
    "docs/factory/OPERATIONS.md";
  f.reads.get("/contents/" + workflowPaths.verify + "?ref=" + merge).sha = ix.PUBLICATION_CI_WORKFLOW_BLOB;
  assert.equal(await read(), null);
});

const requalificationBase = "c1710e2e01196c15cbda475ecf43a2ea4c10848b";

function recoverySettlement() {
  const head = "e68118cb2744fa5f8a037ad8e42a19c50d713f9a";
  return {
    plan: { target: { pull: 409, base: "a4c372cf66571f16a788936c47702df185ddf026", head } },
    receipt: {
      version: 1, planDigest: "5ad75f0998866be22fc4fcb27b458d1b103e4a94580bc99dfa23f91ae45cf941",
      actualRunnerMs: 948998, overrun: false,
      checks: {
        review: { action: "ready_for_review", checkSuiteId: 139379328279, conclusion: "success",
          head, jobId: 159419215897, kind: "review", runId: "51579937436", runnerMs: 14999, status: "completed" },
        verify: { checkSuiteId: 139371054012, conclusion: "success", head, jobId: 159409370218,
          kind: "verify", runId: "51576997482", runnerMs: 933999, status: "completed" },
      },
    },
  };
}

function requalificationPair() {
  return {
    verify: require("../factory/native-ci-index.cjs").REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB,
    review: require("../factory/initial-review-check.cjs").REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB,
  };
}

function registryFixture(t, retry = false, requalified = false) {
  const f = trialFixture();
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const {
    REGISTRY_BOOTSTRAP_KEY, REGISTRY_BOOTSTRAP_BRANCH, REGISTRY_RETRY_BOOTSTRAP_KEY,
    REGISTRY_RECOVERY_BOOTSTRAP_KEY, TRIAL_BOOTSTRAP_KEY,
  } = require("../factory/owner-pr-evidence.cjs");
  const { MANUAL_TRIAL_CI_WORKFLOW_BLOB, REGISTRY_RECOVERY_CI_WORKFLOW_BLOB } = require("../factory/native-ci-index.cjs");
  const { MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB, REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB } = require("../factory/initial-review-check.cjs");
  const base = retry && !requalified ? requalificationBase : "7".repeat(40);
  const failedBase = "a4c372cf66571f16a788936c47702df185ddf026";
  const failedHead = "36c52c1a2bfb7aa1eba6256cfd6a062bb7a43f5e";
  const pull = retry ? 408 : 405;
  const key = retry ? REGISTRY_RETRY_BOOTSTRAP_KEY : REGISTRY_BOOTSTRAP_KEY;
  const pinnedBlobs = requalified ? requalificationPair() : retry
    ? { verify: REGISTRY_RECOVERY_CI_WORKFLOW_BLOB, review: REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB }
    : { verify: MANUAL_TRIAL_CI_WORKFLOW_BLOB, review: MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB };
  f.pull.number = pull;
  f.pull.base.sha = base;
  f.pull.head.ref = REGISTRY_BOOTSTRAP_BRANCH;
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/" + pull, f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    for (const ref of [base, head, merge])
      f.reads.set("/contents/" + path + "?ref=" + ref, { type: "file", path, sha: pinnedBlobs[kind] });
  }
  const file = { filename: "scripts/factory/runtime-capabilities.json", status: "modified", sha: "9".repeat(40) };
  f.pull.changed_files = 1;
  f.compare.files = [{ ...file }];
  f.pages.set("/pulls/" + pull + "/files?per_page=100", [file]);
  f.directory.tree = [{ path: file.filename, mode: "100644", type: "blob", sha: file.sha }];
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();

  const now = Date.parse(retry ? "2026-12-24T12:00:00Z" : "2026-12-24T00:00:00Z");
  const { selectProfile } = require("../factory/resource-policy.cjs");
  const profile = selectProfile("ticket");
  const lifecycle = { issue: 373, criteriaHash: "1".repeat(64), policyId: profile.digest };
  const cleanupReserveMs = Math.min(profile.profile.jobs.code[0].cleanupMs, profile.profile.jobs.review[0].cleanupMs);
  const receipt = {
    qualification: true, head: base, base: requalified ? requalificationBase : failedBase,
    pull: requalified ? 410 : retry ? 409 : 404,
    planDigest: "3".repeat(64), workflowBlob: pinnedBlobs.verify,
    runId: "123", jobId: 321, environmentId: 29289083488, protectionRuleId: 74884439, runAttempt: 1,
    terminalDigest: "4".repeat(64), completedAt: retry ? "2026-12-24T11:59:00Z" : "2026-12-23T23:59:00Z",
    costPolicyDigest: "8".repeat(64),
    costPolicyExpiresAt: retry ? "2026-12-24T14:00:00.000Z" : "2026-12-24T01:00:00.000Z",
  };
  const setup = {
    plan: { target: { pull: receipt.pull } },
    receipt: { planDigest: receipt.planDigest, overrun: false, checks: {
      verify: { conclusion: "success" }, review: { conclusion: "success" },
    } },
  };
  const failure = {
    plan: { target: { pull: 408, base: failedBase, head: failedHead } },
    receipt: {
      version: 1,
      planDigest: "fd82553e368f0c46991f7563f7854211e01156f92faf0a63d8033bac5a5467ae",
      checks: {
        verify: {
          runId: "51568213566", jobId: 159380118230, checkSuiteId: 139346554302, head: failedHead,
          kind: "verify", status: "completed", conclusion: "failure", runnerMs: 698999,
        },
        review: {
          runId: "51569737718", jobId: 159385204796, checkSuiteId: 139350782572, head: failedHead,
          kind: "review", status: "completed", conclusion: "cancelled", runnerMs: 0, action: "ready_for_review",
        },
      },
      actualRunnerMs: 698999,
      overrun: false,
    },
  };
  const history = new Map(retry
    ? [[REGISTRY_BOOTSTRAP_KEY, failure], [REGISTRY_RECOVERY_BOOTSTRAP_KEY, setup]]
    : [[TRIAL_BOOTSTRAP_KEY, setup]]);
  if (requalified) {
    history.set(REGISTRY_RECOVERY_BOOTSTRAP_KEY, recoverySettlement());
    history.set("registry-requalification-408", setup);
  }
  t.mock.method(require("../factory/owner-pr-bootstrap-state.cjs"), "readBootstrap", async (_store, _snapshot, key) =>
    history.get(key) ?? {});
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt", async (query) => {
    assert.equal(query.head, base);
    assert.equal(query.runId, receipt.runId);
    return receipt;
  });
  let available = true;
  t.mock.method(require("../factory/manual-v3-pilot.cjs"), "rebaseAvailable", () => available);
  const reportApi = require("../factory/manual-v3-pilot-proof.cjs");
  t.mock.method(reportApi, "readManualPilotJobLog", async (_api, id) => {
    assert.equal(id, 321);
    return "owned test report";
  });
  t.mock.method(reportApi, "verifyManualPilotReport", (log, source) => {
    assert.equal(log, "owned test report");
    assert.deepEqual(source, { commit: base, runId: "123", controllerDigest: "5".repeat(64), sdkLockDigest: "6".repeat(64) });
    return { sdk: { normalCloseMs: 12, abortProcessExitMs: 16 } };
  });
  const context = {
    snapshot: { state: { sources: { "issue:373": "ticket-373" } } },
    store: { now: () => now, load: async () => ({ lifecycle }) },
  };

  const old = [{ digest: 'unchanged', proof: {} }];
  const proof = {
    version: 3, kind: "ordinary-first-pass-pilot", runtime: "factory-supervisor-sdk@0.3.322",
    verified: true, helperCoverage: "unknown", cleanupReserveMs,
    controllerVersion: "5".repeat(64), sdkLockDigest: "6".repeat(64), roles: ["code", "review"],
    scope: { ...lifecycle, expiresAt: receipt.costPolicyExpiresAt },
    hostedEvidence: {
      repositoryId: "1453935262", workflowId: "414781558", runId: "123", jobId: "321",
      environmentId: "29289083488", protectionRuleId: "74884439", runAttempt: 1, checkout: base,
      workflowBlob: receipt.workflowBlob, observedAt: new Date(receipt.completedAt).toISOString(),
      terminalDigest: receipt.terminalDigest, costPolicyDigest: receipt.costPolicyDigest,
      normalCloseMs: 12, abortProcessExitMs: 16,
    },
  };
  function write(ref, records) {
    f.reads.set("/contents/" + file.filename + "?ref=" + ref, {
      type: "file", path: file.filename, encoding: "base64", sha: ref === base ? "6".repeat(40) : file.sha,
      content: Buffer.from(JSON.stringify({ version: 1, records })).toString("base64"),
    });
  }
  const inspect = (registryCost) => readBootstrapPR(f.api, checkId, "codex-check", key, pull, {
    ...context, registryCost,
  });
  const writeCandidate = (records = [...old, { digest: hash(proof), proof }]) => write(head, records);
  write(base, old);
  writeCandidate();
  const registryCost = {
    costPolicyDigest: receipt.costPolicyDigest, costPolicyExpiresAt: receipt.costPolicyExpiresAt,
  };
  return {
    f, base, pull, cleanupReserveMs, registryCost, inspect, receipt, proof, writeCandidate,
    setAvailable: (next) => (available = next),
    failure, setup, history,
  };
}

test("the registry bootstrap accepts only one new #373 record bound to successful setup main CI", async (t) => {
  const { pull, cleanupReserveMs, registryCost, inspect, receipt, proof, writeCandidate, setAvailable } =
    registryFixture(t);
  assert.equal((await inspect()).pull, pull);
  assert.equal((await inspect(registryCost)).pull, pull);
  assert.equal(await inspect({ ...registryCost, costPolicyDigest: "9".repeat(64) }), null);
  assert.equal(await inspect({ ...registryCost, costPolicyExpiresAt: "2026-12-24T02:00:00.000Z" }), null);
  for (const [object, field, changed] of [
    [proof, "cleanupReserveMs", cleanupReserveMs + 1],
    [proof.scope, "expiresAt", "2026-12-24T02:00:00.000Z"],
    [proof.hostedEvidence, "costPolicyDigest", "9".repeat(64)],
  ]) {
    const original = object[field];
    object[field] = changed;
    writeCandidate();
    assert.equal(await inspect(), null, field);
    object[field] = original;
  }
  writeCandidate();
  delete receipt.costPolicyDigest;
  assert.equal(await inspect(), null);
  receipt.costPolicyDigest = proof.hostedEvidence.costPolicyDigest;
  setAvailable(false);
  assert.equal(await inspect(), null);
  setAvailable(true);
  proof.hostedEvidence.abortProcessExitMs = 17;
  writeCandidate();
  assert.equal(await inspect(), null);
  proof.hostedEvidence.abortProcessExitMs = 16;
  writeCandidate([{ digest: hash(proof), proof }]);
  assert.equal(await inspect(), null);
  writeCandidate();
  receipt.qualification = false;
  assert.equal(await inspect(), null);
  receipt.qualification = true;
  proof.hostedEvidence.terminalDigest = "0".repeat(64);
  writeCandidate();
  assert.equal(await inspect(), null);
});

for (const renewal of [false, true, "pilot", "handoff", "checkpoint", "qualification", "resume", "submission", "formatted", "liveBase", "order"]) {
const order = renewal === "order";
const liveBase = order || renewal === "liveBase";
const formatted = liveBase || renewal === "formatted";
const submission = formatted || renewal === "submission";
const resume = renewal === "resume" || submission;
const qualification = renewal === "qualification";
const checkpoint = renewal === "checkpoint";
const pilot = renewal === "pilot";
const handoff = renewal === "handoff";
test((order ? "ticket order setup" : liveBase ? "live base setup" : formatted ? "publication setup" : submission ? "submission setup" : resume ? "recovery setup" : qualification ? "funded qualification" : checkpoint ? "capped checkpoint" : handoff ? "handoff" : pilot ? "pilot setup" : renewal ? "requalification" : "recovery") + " requires its history, scoped files and both pinned workflows", async (t) => {
  const { readBootstrapPR, validBootstrapTarget, REGISTRY_RECOVERY_BOOTSTRAP_KEY,
    ORDER_LANE, LIVE_BASE_LANE, PUBLICATION_SETUP_LANE, DURABLE_PERMIT_LANE, DURABLE_SETUP_LANE, RECOVERY_PERMIT_LANE, RECOVERY_SETUP_LANE, EXERCISE_PERMIT_LANE, QUALIFICATION_LANE, CHECKPOINT_LANE, HANDOFF_LANE, PILOT_RENEWAL_LANE, REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY, REGISTRY_RETRY_BOOTSTRAP_KEY } =
    require("../factory/owner-pr-evidence.cjs");
  const { failure, history } = registryFixture(t, true, renewal);
  history.delete("registry-requalification-408");
  if (pilot) {
    // Successful, already-settled #408 receipt. No new retry may be allocated for it.
    const tip = "62db4de4febcbcda1160a070ef556687d67faccf";
    history.set(REGISTRY_RETRY_BOOTSTRAP_KEY, {
      plan: { target: { pull: 408, head: tip, tree: "b8b276cd327596d3443cb70a48c969cf20b2fa03" } },
      receipt: {
        actualRunnerMs: 1156998, overrun: false, version: 1,
        planDigest: "57c49fd01999efe1649d51a399a5800519ea80a3a4da8a9690909fb52386e252",
        checks: {
          review: { action: "synchronize", checkSuiteId: 139477294301, conclusion: "success",
            head: tip, jobId: 159535030132, kind: "review", runId: "51614591468", runnerMs: 14999, status: "completed" },
          verify: { checkSuiteId: 139477294298, conclusion: "success", head: tip, jobId: 159535019014,
            kind: "verify", runId: "51614591463", runnerMs: 1141999, status: "completed" },
        },
      },
    });
  }
  if (handoff) {
    const priorHead = "d6f2b7a90cb0be431fbf01bdc16a4ca77d5e5244";
    history.set(PILOT_RENEWAL_LANE, {
      plan: { target: { pull: 413, base: "54a079eb7be5326ee87337727a147629d70ee0d2", head: priorHead } },
      receipt: {
        actualRunnerMs: 1167998, overrun: false, version: 1,
        planDigest: "0b6b56882cda2af1b69d981f162262a54b133888b56af0f3bdeaa1018ca3e786",
        checks: {
          review: { action: "ready_for_review", checkSuiteId: 140066475717, conclusion: "success",
            head: priorHead, jobId: 160211546123, kind: "review", runId: "51822203205", runnerMs: 14999, status: "completed" },
          verify: { checkSuiteId: 140054106788, conclusion: "success", head: priorHead, jobId: 160197655369,
            kind: "verify", runId: "51817855977", runnerMs: 1152999, status: "completed" },
        },
      },
    });
  }
  if (checkpoint) {
    const priorHead = "45a8a4595dce50f997d5297b76d212c451352e85";
    history.set(HANDOFF_LANE, {
      plan: { target: { pull: 415, base: "5a3babd90bf82323a4e35178f631838762829d68", head: priorHead } },
      receipt: {
        actualRunnerMs: 1051998, overrun: false, version: 1,
        planDigest: "cd4a540f32cfae79eb650db40d70cc61374ebba2dde5f7998e9f6164987e9d2c",
        checks: {
          review: { action: "ready_for_review", checkSuiteId: 140389420500, conclusion: "success",
            head: priorHead, jobId: 160573239824, kind: "review", runId: "51935263815", runnerMs: 17999, status: "completed" },
          verify: { checkSuiteId: 140388180919, conclusion: "success", head: priorHead, jobId: 160571896435,
            kind: "verify", runId: "51934822434", runnerMs: 1033999, status: "completed" },
        },
      },
    });
  }
  if (qualification) {
    history.set(CHECKPOINT_LANE, {
      plan: { target: { pull: 416, base: "731e679d82712374b9bb9a22f13f9eca073681ce", head: "f5460f3d43461ed2b55ab1c842c182c1ea713d63" } },
      receipt: {
        "actualRunnerMs": 1108998,
        "checks": {
          "review": {
            "action": "ready_for_review",
            "checkSuiteId": 140412785821,
            "conclusion": "success",
            "head": "f5460f3d43461ed2b55ab1c842c182c1ea713d63",
            "jobId": 160598851846,
            "kind": "review",
            "runId": "51943392261",
            "runnerMs": 14999,
            "status": "completed"
          },
          "verify": {
            "checkSuiteId": 140409754798,
            "conclusion": "success",
            "head": "f5460f3d43461ed2b55ab1c842c182c1ea713d63",
            "jobId": 160595510315,
            "kind": "verify",
            "runId": "51942343741",
            "runnerMs": 1093999,
            "status": "completed"
          }
        },
        "overrun": false,
        "planDigest": "9b0e84b0225bd9a17a104619d068ed6803efc11beb8f593a63cc15792adb70db",
        "version": 1
      },
    });
  }
  if (resume) {
    history.set(EXERCISE_PERMIT_LANE, { plan: { target: {
      pull: 420, head: "8191abce98f80d5a09ee78f1086b05ee2df54312",
    } }, receipt: {
      "actualRunnerMs": 867998,
      "checks": {
        "review": {
          "action": "ready_for_review",
          "checkSuiteId": 140472930315,
          "conclusion": "success",
          "head": "8191abce98f80d5a09ee78f1086b05ee2df54312",
          "jobId": 160663974660,
          "kind": "review",
          "runId": "51964163003",
          "runnerMs": 20999,
          "status": "completed"
        },
        "verify": {
          "checkSuiteId": 140471898926,
          "conclusion": "success",
          "head": "8191abce98f80d5a09ee78f1086b05ee2df54312",
          "jobId": 160662874745,
          "kind": "verify",
          "runId": "51963809422",
          "runnerMs": 846999,
          "status": "completed"
        }
      },
      "overrun": false,
      "planDigest": "dacda12a5140d92f1b582d25663b6e672c2826bb74b751734ac9523e4936632f",
      "version": 1
    } });
  }
  if (submission) {
    history.set(RECOVERY_PERMIT_LANE, { plan: { target: {
      pull: 422, head: "ce641256d2c06d1094d79f89ede460b7dd169724",
    } }, receipt: {
      "actualRunnerMs": 1027998,
      "checks": {
        "review": {
          "action": "ready_for_review",
          "checkSuiteId": 140534794152,
          "conclusion": "success",
          "head": "ce641256d2c06d1094d79f89ede460b7dd169724",
          "jobId": 160731878943,
          "kind": "review",
          "runId": "51985616674",
          "runnerMs": 20999,
          "status": "completed"
        },
        "verify": {
          "checkSuiteId": 140533338402,
          "conclusion": "success",
          "head": "ce641256d2c06d1094d79f89ede460b7dd169724",
          "jobId": 160730269941,
          "kind": "verify",
          "runId": "51985108920",
          "runnerMs": 1006999,
          "status": "completed"
        }
      },
      "overrun": false,
      "planDigest": "ef49f80bac37e054877024ac3fc5147c82a167b8556cdb3fda567e9131dffb75",
      "version": 1
    } });
  }
  if (formatted) history.set(DURABLE_PERMIT_LANE, {
    plan: { target: { pull: 424, head: "15d8dd5428c28baed4f376f8a1705da16efc2aaf" } },
    receipt: {
      "actualRunnerMs": 1167998,
      "checks": {
        "review": {
          "action": "ready_for_review",
          "checkSuiteId": 140613993823,
          "conclusion": "success",
          "head": "15d8dd5428c28baed4f376f8a1705da16efc2aaf",
          "jobId": 160820480994,
          "kind": "review",
          "runId": "52013307718",
          "runnerMs": 18999,
          "status": "completed"
        },
        "verify": {
          "checkSuiteId": 140613177846,
          "conclusion": "success",
          "head": "15d8dd5428c28baed4f376f8a1705da16efc2aaf",
          "jobId": 160819583145,
          "kind": "verify",
          "runId": "52013024053",
          "runnerMs": 1148999,
          "status": "completed"
        }
      },
      "overrun": false,
      "planDigest": "5c414bf4797d19864350cafe9f4fa7434d41340c2a9dbb61729ce78b8edc577f",
      "version": 1
    },
  });
  if (formatted) history.set("publication-recovery-417", require("./helpers/qualification-publication.cjs").failedSetup());
  if (liveBase) history.set(PUBLICATION_SETUP_LANE, {
    plan: { target: { pull: 426, head: "efec6b99b360d43983e0415bafac28c45f5a8c5d" } },
    receipt: {
      "actualRunnerMs": 1141998,
      "checks": {
        "review": {
          "action": "ready_for_review",
          "checkSuiteId": 140673241476,
          "conclusion": "success",
          "head": "efec6b99b360d43983e0415bafac28c45f5a8c5d",
          "jobId": 160887201401,
          "kind": "review",
          "runId": "52034077601",
          "runnerMs": 16999,
          "status": "completed"
        },
        "verify": {
          "checkSuiteId": 140671560316,
          "conclusion": "success",
          "head": "efec6b99b360d43983e0415bafac28c45f5a8c5d",
          "jobId": 160885231904,
          "kind": "verify",
          "runId": "52033477172",
          "runnerMs": 1124999,
          "status": "completed"
        }
      },
      "overrun": false,
      "planDigest": "f129f8d8508c8f43d14bb638b6a62d6a48090985bb4ecbb3259a3c3865cd10b8",
      "version": 1
    },
  });
  if (order) history.set(LIVE_BASE_LANE, {
    plan: { target: { pull: 427, head: "23f56037a12ae05103db54eeac8a7a165f02d889" } },
    receipt: {
      "actualRunnerMs": 838998,
      "checks": {
        "review": {
          "action": "ready_for_review",
          "checkSuiteId": 140688975320,
          "conclusion": "success",
          "head": "23f56037a12ae05103db54eeac8a7a165f02d889",
          "jobId": 160905012690,
          "kind": "review",
          "runId": "52039614377",
          "runnerMs": 14999,
          "status": "completed"
        },
        "verify": {
          "checkSuiteId": 140687945948,
          "conclusion": "success",
          "head": "23f56037a12ae05103db54eeac8a7a165f02d889",
          "jobId": 160903848545,
          "kind": "verify",
          "runId": "52039242489",
          "runnerMs": 823999,
          "status": "completed"
        }
      },
      "overrun": false,
      "planDigest": "3d07a80ed017a1eb389fdeed02db97ca9c27508ea37ed9d73911eb673dd8aedc",
      "version": 1
    },
  });
  const key = order ? ORDER_LANE : liveBase ? LIVE_BASE_LANE : formatted ? PUBLICATION_SETUP_LANE : submission ? DURABLE_SETUP_LANE : resume ? RECOVERY_SETUP_LANE : qualification ? QUALIFICATION_LANE : checkpoint ? CHECKPOINT_LANE : handoff ? HANDOFF_LANE : pilot ? PILOT_RENEWAL_LANE : renewal ? REGISTRY_REQUALIFICATION_BOOTSTRAP_KEY : REGISTRY_RECOVERY_BOOTSTRAP_KEY;
  const f = trialFixture();
  const pull = order ? 428 : liveBase ? 427 : formatted ? 426 : submission ? 423 : resume ? 421 : qualification ? 419 : checkpoint ? 416 : handoff ? 415 : pilot ? 411 : renewal ? 410 : 409;
  const base = order ? "2c8ceebf864025c3b499c19006d3b91483a49f0b" : liveBase ? "822f68210f3e99df5395f8f4886d4ae1f9698ab6" : formatted ? "7eeaf60bea3c70fddeb3d514a66d071f825a24df" : submission ? "b7109d44e4369f7ea7b036af89667c714fcba428" : resume ? "a460dbf29ca56b45b6a8225b161781431041a36d" : qualification ? "4fa4f99badfbbe4a9d7af4d8cfb406167043a1a5" : checkpoint ? "731e679d82712374b9bb9a22f13f9eca073681ce" : handoff ? "5a3babd90bf82323a4e35178f631838762829d68" : pilot ? "54a079eb7be5326ee87337727a147629d70ee0d2" : renewal ? requalificationBase : failure.plan.target.base;
  const ci = require("../factory/native-ci-index.cjs");
  const gate = require("../factory/initial-review-check.cjs");
  const blobs = order ? {
    verify: ["fe9fb62f1c616749ba61addc6f06f0b5db50f102", ci.PUBLICATION_CI_WORKFLOW_BLOB],
    review: ["9a0bb8311229f95d1bc8a20106b5a15dc5da9f8c", gate.PUBLICATION_REVIEW_WORKFLOW_BLOB],
  } : liveBase ? {
    verify: ["d12acdeae11349c30a139bbc1e53d2291f9c640e", ci.LIVE_BASE_CI_WORKFLOW_BLOB],
    review: ["43cefc1c16d21bd62a9daae9ff4bf55dd4c40908", gate.LIVE_BASE_REVIEW_WORKFLOW_BLOB],
  } : formatted ? {
    verify: [ci.DURABLE_CI_WORKFLOW_BLOB, "d12acdeae11349c30a139bbc1e53d2291f9c640e"],
    review: [gate.DURABLE_REVIEW_WORKFLOW_BLOB, "43cefc1c16d21bd62a9daae9ff4bf55dd4c40908"],
  } : submission ? {
    verify: [ci.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB, ci.DURABLE_CI_WORKFLOW_BLOB],
    review: [gate.RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB, gate.DURABLE_REVIEW_WORKFLOW_BLOB],
  } : resume ? {
    verify: [ci.QUALIFICATION_CI_WORKFLOW_BLOB, ci.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB],
    review: [gate.QUALIFICATION_REVIEW_WORKFLOW_BLOB, gate.RECOVERY_QUALIFICATION_REVIEW_WORKFLOW_BLOB],
  } : qualification ? {
    verify: [ci.CHECKPOINT_CI_WORKFLOW_BLOB, ci.QUALIFICATION_CI_WORKFLOW_BLOB],
    review: [gate.CHECKPOINT_REVIEW_WORKFLOW_BLOB, gate.QUALIFICATION_REVIEW_WORKFLOW_BLOB],
  } : checkpoint ? {
    verify: [ci.HANDOFF_CI_WORKFLOW_BLOB, ci.CHECKPOINT_CI_WORKFLOW_BLOB],
    review: [gate.HANDOFF_REVIEW_WORKFLOW_BLOB, gate.CHECKPOINT_REVIEW_WORKFLOW_BLOB],
  } : handoff ? {
    verify: [ci.PILOT_RENEWAL_CI_WORKFLOW_BLOB, ci.HANDOFF_CI_WORKFLOW_BLOB],
    review: [gate.PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB, gate.HANDOFF_REVIEW_WORKFLOW_BLOB],
  } : pilot ? {
    verify: [ci.REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB, ci.PILOT_RENEWAL_CI_WORKFLOW_BLOB],
    review: [gate.REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB, gate.PILOT_RENEWAL_REVIEW_WORKFLOW_BLOB],
  } : renewal ? {
    verify: [ci.REGISTRY_RECOVERY_CI_WORKFLOW_BLOB, ci.REGISTRY_REQUALIFICATION_CI_WORKFLOW_BLOB],
    review: [gate.REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB, gate.REGISTRY_REQUALIFICATION_REVIEW_WORKFLOW_BLOB],
  } : {
    verify: [ci.MANUAL_TRIAL_CI_WORKFLOW_BLOB, ci.REGISTRY_RECOVERY_CI_WORKFLOW_BLOB],
    review: [gate.MANUAL_TRIAL_REVIEW_WORKFLOW_BLOB, gate.REGISTRY_RECOVERY_REVIEW_WORKFLOW_BLOB],
  };
  f.pull.number = pull;
  f.pull.base.sha = base;
  f.pull.head.ref = order ? "codex/v3-417-ticket-order" : liveBase ? "codex/v3-417-live-base" : formatted ? "codex/v3-417-publication-recovery" : submission ? "codex/v3-417-durable-checkpoint" : resume ? "codex/v3-417-checkpoint-recovery" : qualification ? "codex/v3-417-funded-qualification" : checkpoint ? "codex/v3-339-capped-checkpoint-recovery" : handoff ? "codex/v3-342-consistent-handoffs" : pilot ? "codex/v3-pilot-renewal" : renewal ? "codex/v3-408-protected-requalification" : "codex/v3-408-registry-recovery";
  f.reads.get("/branches/main").commit.sha = base;
  f.reads.get("/git/commits/" + merge).parents[0].sha = base;
  f.compare.merge_base_commit.sha = base;
  f.reads.set("/pulls/" + pull, f.pull);
  f.reads.set("/compare/" + base + "..." + head, f.compare);
  const files = f.pages.get("/pulls/404/files?per_page=100");
  if (formatted && !liveBase) {
    const sha = "711aa1963e62e1af5f8546f0682596607284f5f4", path = "vite.config.ts";
    for (const list of [files, f.compare.files]) list.push({ filename: path, status: "modified", sha });
    f.directory.tree.push({ path, type: "blob", mode: "100644", sha });
    f.pull.changed_files = files.length;
  }
  if (qualification || resume) {
    files[0].filename = f.compare.files[0].filename = f.directory.tree[0].path =
      "docs/factory/V3-QUALIFICATION.md";
  }
  f.pages.set("/pulls/" + pull + "/files?per_page=100", files);
  for (const [kind, path] of Object.entries(workflowPaths)) {
    const [prior, next] = blobs[kind];
    f.reads.set("/contents/" + path + "?ref=" + base, { type: "file", path, sha: prior });
    for (const ref of [head, merge]) f.reads.get("/contents/" + path + "?ref=" + ref).sha = next;
    for (const rows of [files, f.compare.files]) rows.find(file => file.filename === path).sha = next;
    f.directory.tree.find(file => file.path === path).sha = next;
  }
  f.check.external_id = "factory-recovery:" + hash({ pull, base, head, tree: f.target.tree });
  f.syncCheck();
  const ledger = formatted ? require("./helpers/qualification-publication.cjs")()
    : submission ? require("./helpers/qualification-retry.cjs")()
    : require("./helpers/qualification-hold.cjs").metadata();
  const context = submission ? ledger : resume ? {
    snapshot: ledger.snapshot,
    store: { load: async () => ({ lifecycle: require("./helpers/qualification-hold.cjs")() }),
      readJson: async () => ledger.receipt },
  } : { store: {}, snapshot: {} };
  const inspect = () => readBootstrapPR(f.api, checkId, "codex-check", key, pull, context);
  assert.equal(validBootstrapTarget(await inspect()), true);
  for (const path of Object.values(workflowPaths)) {
    const prior = f.reads.get("/contents/" + path + "?ref=" + base);
    const original = prior.sha;
    prior.sha = "0".repeat(40);
    assert.equal(await inspect(), null);
    prior.sha = original;
  }
  const changePath = (path) => {
    files[0].filename = f.compare.files[0].filename = f.directory.tree[0].path = path;
  };
  changePath("scripts/factory/runtime-capabilities.json");
  assert.equal(await inspect(), null);
  changePath("scripts/tests/factory-discovery-action.test.cjs");
  if (liveBase) {
    assert.equal(await inspect(), null, "unrelated test");
    for (const path of ["vite.config.ts", "scripts/factory/resource-profiles.json", "docs/factory/README.md",
      "scripts/factory/role-policy.cjs", "scripts/factory/publication-format.cjs", "scripts/factory/controller.cjs"]) {
      changePath(path);
      assert.equal(await inspect(), null, path);
    }
    changePath("scripts/factory/publication-recovery.cjs");
    assert.equal(validBootstrapTarget(await inspect()), true);
    ledger.snapshot.state.stopped = true;
    assert.equal(await inspect(), null);
    ledger.snapshot.state.stopped = false;
    if (order) {
      changePath("scripts/factory/stage-pickup.cjs");
      assert.equal(validBootstrapTarget(await inspect()), true);
      const success = history.get(LIVE_BASE_LANE);
      history.delete(LIVE_BASE_LANE);
      assert.equal(await inspect(), null, "missing #427 settlement");
      history.set(LIVE_BASE_LANE, success);
      success.receipt.actualRunnerMs++;
      assert.equal(await inspect(), null, "changed #427 settlement");
      success.receipt.actualRunnerMs--;
    }
    const prior = history.get(PUBLICATION_SETUP_LANE);
    history.delete(PUBLICATION_SETUP_LANE);
    assert.equal(await inspect(), null, "missing #426 success");
    history.set(PUBLICATION_SETUP_LANE, prior);
    prior.receipt.checks.review.runnerMs++;
    assert.equal(await inspect(), null, "changed #426 settlement");
    prior.receipt.checks.review.runnerMs--;
    history.delete("publication-recovery-417");
    assert.equal(await inspect(), null, "lost #426 failure");
    return;
  }
  if (resume) {
    assert.equal(await inspect(), null, "unrelated test");
    for (const path of ["scripts/factory/resource-profiles.json",
      ...(submission ? [] : ["scripts/factory/role-policy.cjs", "scripts/factory/stop.cjs"]),
      ".github/workflows/factory-lifecycle-stage.yml", "src/utils/transactionUtils.ts"]) {
      changePath(path);
      assert.equal(await inspect(), null);
    }
    for (const path of ["scripts/factory/qualification-recovery.cjs", "scripts/factory/sdk-checkpoint-exit.cjs",
      ...(submission ? ["scripts/factory/role-policy.cjs", "scripts/factory/trial-protection.cjs",
        "scripts/factory/checkpoint-submission.cjs"] : [])]) {
      changePath(path);
      assert.equal(validBootstrapTarget(await inspect()), true);
    }
    ledger.snapshot.state.stopped = true;
    assert.equal(await inspect(), null);
    ledger.snapshot.state.stopped = false;
    if (formatted) {
      for (const path of ["scripts/factory/publication-format.cjs", "scripts/factory/publication-recovery.cjs",
        "scripts/factory/runtime-tools/package.json", "scripts/factory/runtime-tools/package-lock.json"]) {
        changePath(path);
        assert.equal(validBootstrapTarget(await inspect()), true);
      }
      const fixedConfig = files.at(-1), expected = fixedConfig.sha;
      const rewrite = value => {
        fixedConfig.sha = f.compare.files.at(-1).sha = f.directory.tree.at(-1).sha = value;
      };
      rewrite("f".repeat(40));
      assert.equal(await inspect(), null, "unrelated test configuration cannot ride this repair");
      rewrite(expected);
      const old = "publication-recovery-417", original = history.get(old);
      history.delete(old);
      assert.equal(await inspect(), null, "missing #426 failure");
      history.set(old, structuredClone(original));
      history.get(old).receipt.checks.review.runnerMs++;
      assert.equal(await inspect(), null, "changed #426 settlement");
      history.set(old, original);
      assert.equal(validBootstrapTarget(await inspect()), true);
      history.get(DURABLE_PERMIT_LANE).receipt.actualRunnerMs++;
      assert.equal(await inspect(), null, "changed #424 settlement");
      history.delete(DURABLE_PERMIT_LANE);
      assert.equal(await inspect(), null, "missing #424 settlement");
      return;
    }
    if (submission) {
      history.get(RECOVERY_PERMIT_LANE).receipt.actualRunnerMs++;
      assert.equal(await inspect(), null, "changed #422 settlement");
      history.delete(RECOVERY_PERMIT_LANE);
      assert.equal(await inspect(), null, "missing #422 settlement");
      return;
    }
    history.get(EXERCISE_PERMIT_LANE).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed #420 settlement");
    history.delete(EXERCISE_PERMIT_LANE);
    assert.equal(await inspect(), null, "missing #420 settlement");
    return;
  }
  if (qualification) {
    assert.equal(await inspect(), null, "unrelated test");
    for (const path of ["scripts/factory/resource-profiles.json", "scripts/factory/role-policy.cjs",
      "scripts/factory/stop.cjs", ".github/workflows/factory-lifecycle-stage.yml", "src/utils/transactionUtils.ts"]) {
      changePath(path);
      assert.equal(await inspect(), null, "admit no unrelated changes");
    }
    for (const path of ["scripts/factory/qualification-exercise.cjs", "scripts/factory/qualification-evidence.cjs"]) {
      changePath(path);
      assert.equal(validBootstrapTarget(await inspect()), true);
    }
    history.get(CHECKPOINT_LANE).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed #416 settlement");
    history.delete(CHECKPOINT_LANE);
    assert.equal(await inspect(), null, "missing #416 settlement");
    return;
  }
  if (checkpoint) {
    assert.equal(await inspect(), null, "unrelated test");
    for (const path of ["scripts/factory/coding-progress.cjs", "scripts/factory/stage-ticket-code.cjs"]) {
      changePath(path);
      assert.equal(validBootstrapTarget(await inspect()), true);
    }
    for (const path of ["scripts/factory/resource-policy.cjs", "scripts/factory/manual-v3-pilot.cjs",
      "scripts/factory/pilot-runtime-scope.cjs", ".github/workflows/factory-lifecycle-stage.yml"]) {
      changePath(path);
      assert.equal(await inspect(), null, "scope must remain narrow");
    }
    changePath("scripts/factory/checkpoint.cjs");
    history.get(HANDOFF_LANE).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed #415 settlement");
    history.delete(HANDOFF_LANE);
    assert.equal(await inspect(), null, "missing #415 settlement");
    return;
  }
  if (handoff) {
    assert.equal(await inspect(), null, "unrelated test");
    changePath("scripts/factory/stage-transport.cjs");
    assert.equal(validBootstrapTarget(await inspect()), true);
    changePath("scripts/factory/read-after-write.cjs");
    assert.equal(validBootstrapTarget(await inspect()), true);
    changePath("scripts/factory/resource-policy.cjs");
    assert.equal(await inspect(), null, "budgets are outside the handoff patch");
    changePath("scripts/factory/ci-admission.cjs");
    history.get(PILOT_RENEWAL_LANE).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed #413 settlement");
    history.delete(PILOT_RENEWAL_LANE);
    assert.equal(await inspect(), null, "missing #413 settlement");
    return;
  }
  if (pilot) {
    assert.equal(await inspect(), null, "unrelated test");
    changePath("scripts/factory/manual-pilot-renewal.cjs");
    assert.equal(validBootstrapTarget(await inspect()), true);
    history.get(REGISTRY_RETRY_BOOTSTRAP_KEY).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed #408 settlement");
    history.delete(REGISTRY_RETRY_BOOTSTRAP_KEY);
    assert.equal(await inspect(), null, "missing #408 settlement");
    return;
  }
  if (renewal) {
    assert.equal(await inspect(), null, "unrelated test");
    changePath("scripts/factory/manual-v3-pilot-proof.cjs");
    history.set(REGISTRY_RETRY_BOOTSTRAP_KEY, { plan: {} });
    assert.equal(await inspect(), null, "retry already claimed");
    history.delete(REGISTRY_RETRY_BOOTSTRAP_KEY);
    history.get(REGISTRY_RECOVERY_BOOTSTRAP_KEY).receipt.actualRunnerMs++;
    assert.equal(await inspect(), null, "changed recovery settlement");
    history.set(REGISTRY_RECOVERY_BOOTSTRAP_KEY, recoverySettlement());
  }
  assert.equal(validBootstrapTarget(await inspect()), true);
  failure.receipt.actualRunnerMs++;
  assert.equal(await inspect(), null);
});
}

test("only #408 can reuse requalified evidence under a current independently checked policy", async (t) => {
  const { REGISTRY_RECOVERY_BOOTSTRAP_KEY, validBootstrapTarget } = require("../factory/owner-pr-evidence.cjs");
  const { inspect, receipt, proof, history, setup, writeCandidate, failure, registryCost } =
    registryFixture(t, true, true);
  assert.equal(validBootstrapTarget(await inspect(registryCost)), true);
  const fresh = { costPolicyDigest: "c".repeat(64), costPolicyExpiresAt: "2026-12-24T16:30:00.000Z" };
  assert.equal(await inspect(fresh), null, "changed policy without renewal");
  receipt.costPolicyExpiresAt = "2026-12-24T11:59:30.000Z";
  proof.scope.expiresAt = fresh.costPolicyExpiresAt;
  proof.scope.renewal = {
    priorExpiresAt: receipt.costPolicyExpiresAt, verifiedAt: "2026-12-24T11:59:55.000Z",
    costPolicyDigest: fresh.costPolicyDigest,
  };
  writeCandidate();
  assert.equal(validBootstrapTarget(await inspect(fresh)), true);
  assert.equal(validBootstrapTarget(await inspect()), true, "runner revalidates the public proof");
  assert.equal(await inspect(registryCost), null, "stale policy");
  assert.equal(await inspect({ ...fresh, costPolicyDigest: "f".repeat(64) }), null);
  assert.equal(await inspect({ ...fresh, costPolicyExpiresAt: registryCost.costPolicyExpiresAt }), null);
  const prior = history.get(REGISTRY_RECOVERY_BOOTSTRAP_KEY);
  for (const [object, field, changed] of [
    [failure, "receipt", undefined], [prior, "receipt", undefined],
    [prior.receipt.checks.verify, "runnerMs", 934000],
    [proof.scope.renewal, "priorExpiresAt", "2026-12-24T11:59:31.000Z"],
    [proof.scope.renewal, "verifiedAt", "2026-12-24T11:58:00.000Z"],
    [proof.hostedEvidence, "costPolicyDigest", "a".repeat(64)],
    [setup.receipt.checks.verify, "conclusion", "failure"],
    [receipt, "base", failure.plan.target.base], [receipt, "pull", 409],
    [receipt, "qualification", false], [receipt, "planDigest", "a".repeat(64)],
    [receipt, "terminalDigest", "a".repeat(64)], [receipt, "costPolicyDigest", "b".repeat(64)],
  ]) {
    const original = object[field];
    object[field] = changed;
    writeCandidate();
    assert.equal(await inspect(fresh), null, field);
    object[field] = original;
  }
  writeCandidate();
  assert.equal(validBootstrapTarget(await inspect(fresh)), true);
});

test("#408's successor record requires the exact failed settlement and fresh protected recovery CI", async (t) => {
  const { bootstrapKeyFor, validBootstrapTarget, REGISTRY_BOOTSTRAP_KEY, REGISTRY_RETRY_BOOTSTRAP_KEY } =
    require("../factory/owner-pr-evidence.cjs");
  const { f, base, registryCost, inspect, receipt, proof, writeCandidate, failure, setup } =
    registryFixture(t, true);
  const target = await inspect(registryCost);
  assert.equal(validBootstrapTarget(target), true);
  assert.deepEqual([target.pull, target.base, target.head, target.reviewId], [408, base, head, checkId]);
  assert.equal(bootstrapKeyFor(target), REGISTRY_RETRY_BOOTSTRAP_KEY);
  assert.equal(bootstrapKeyFor({ ...target, pull: 409 }), REGISTRY_BOOTSTRAP_KEY);
  assert.equal(validBootstrapTarget({ ...target, head: failure.plan.target.head }), false);

  for (const [object, field, changed] of [
    [failure, "receipt", undefined],
    [failure.plan.target, "head", "9".repeat(40)],
    [failure.receipt.checks.verify, "runnerMs", 699000],
    [failure.receipt.checks.review, "conclusion", "success"],
    [setup.receipt.checks.review, "conclusion", "failure"],
    [receipt, "head", failure.plan.target.base],
    [receipt, "base", head],
    [receipt, "qualification", false],
    [receipt, "planDigest", "9".repeat(64)],
    [f.check, "external_id", "factory-recovery:" + hash({
      pull: 408, base: failure.plan.target.base, head: failure.plan.target.head, tree: f.target.tree,
    })],
  ]) {
    const original = object[field];
    object[field] = changed;
    f.syncCheck();
    assert.equal(await inspect(registryCost), null, field);
    object[field] = original;
  }
  f.syncCheck();
  proof.scope.issue = 374;
  writeCandidate();
  assert.equal(await inspect(registryCost), null);
  proof.scope.issue = 373;
  writeCandidate();
  assert.equal(await inspect({ ...registryCost, costPolicyDigest: "9".repeat(64) }), null);
  assert.equal(validBootstrapTarget(await inspect(registryCost)), true);
});

test("bootstrap independently verifies the exact pull, base, merge tree, candidate workflow bytes and approval", async () => {
  const {
    readBootstrapPR,
    validBootstrapTarget,
  } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const { readOwnerPR } = require("../factory/owner-pr-evidence.cjs");
  const f = bootstrapFixture();
  const target = await readBootstrapPR(f.api, 502);
  assert.equal(validBootstrapTarget(target), true);
  assert.deepEqual(
    [target.pull, target.base, target.head, target.merge, target.tree],
    [403, bootstrapBase, head, merge, f.target.tree]
  );
  assert.equal(await readOwnerPR(f.api, 403, 502), null);
  f.currentReview.state = "DISMISSED";
  assert.equal(await readBootstrapPR(f.api, 502), null);
});

test("the bootstrap cannot move to another branch or base or authorize changed verifier workflow bytes", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  for (const mutate of [
    (f) => {
      f.pull.head.ref = "codex/other";
    },
    (f) => {
      f.pull.base.sha = f.reads.get("/branches/main").commit.sha = base;
    },
    (f) => {
      f.reads.get(`/contents/${workflowPaths.review}?ref=${merge}`).sha = "f".repeat(40);
    },
    (f) => {
      f.file.filename =
        f.compare.files[0].filename =
        f.directory.tree[0].path =
          "scripts/other.cjs";
    },
  ]) {
    const f = bootstrapFixture();
    mutate(f);
    assert.equal(await readBootstrapPR(f.api, 502), null);
  }
});

test("the bootstrap accepts the current trusted app attestation for the exact review subject", async () => {
  const {
    readBootstrapPR,
    validBootstrapTarget,
  } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const { validOwnerTarget } = require("../factory/owner-pr-evidence.cjs");
  const f = appFixture();
  const target = await readBootstrapPR(f.api, checkId, "codex-check");
  assert.equal(validBootstrapTarget(target), true);
  assert.equal(validOwnerTarget(target), false);
  assert.equal(target.reviewSource, "codex-check");
  assert.equal(target.reviewId, checkId);
  assert.equal(target.reviewerId, appId);
  assert.match(target.reviewDigest, /^[a-f0-9]{64}$/);
  assert.equal(validBootstrapTarget({ ...target, reviewerId: 15368 }), false);
  assert.equal(await readBootstrapPR(f.api, 502, "unknown"), null);
});

test("app attestations must come from the right app on the exact subject with a current successful verdict", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  for (const change of [
    { app: { id: 15368, slug: "haide-factory-bootstrap-review" } },
    { app: { id: appId, slug: "github-actions" } },
    { name: "Factory review gate" },
    { head_sha: merge },
    {
      external_id: `factory-recovery:${hash({ pull: 400, base: bootstrapBase, head, tree: "d".repeat(40) })}`,
    },
    { url: `https://api.github.com/repos/example/elsewhere${checkPath}` },
    { status: "in_progress" },
    { conclusion: "neutral" },
    { completed_at: "9999-01-01T10:00:00Z" },
  ]) {
    const f = appFixture();
    Object.assign(f.check, change);
    f.syncCheck();
    assert.equal(
      await readBootstrapPR(f.api, checkId, "codex-check"),
      null,
      JSON.stringify(change)
    );
  }
});

test("app attestations fail closed if the provider view is incomplete, superseded or changes during qualification", async () => {
  const { readBootstrapPR } = require("../factory/owner-pr-bootstrap-evidence.cjs");
  const partial = appFixture();
  partial.links.set(checksPath, "<https://api.github.com/page=2>; rel=next");
  assert.equal(await readBootstrapPR(partial.api, checkId, "codex-check"), null);

  const superseded = appFixture();
  superseded.list.check_runs.push({ ...superseded.check, id: checkId + 1, conclusion: "failure" });
  superseded.list.total_count++;
  assert.equal(await readBootstrapPR(superseded.api, checkId, "codex-check"), null);

  const edited = appFixture();
  const fetch = edited.api.request;
  let exactReads = 0;
  edited.api.request = (...args) => {
    if (args[1] === ROOT + checkPath && ++exactReads === 2) {
      edited.check.completed_at = "2026-01-01T10:00:01Z";
      edited.syncCheck();
    }
    return fetch(...args);
  };
  assert.equal(await readBootstrapPR(edited.api, checkId, "codex-check"), null);
  assert.equal(exactReads, 2);
});
