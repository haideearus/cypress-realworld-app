const assert = require("node:assert/strict");
const test = require("node:test");
const c = require("../factory/lifecycle-contract.cjs");
const q = require("../factory/qualification-exercise.cjs");
const ix = require("../factory/native-ci-index.cjs");
const a = require("../factory/runtime-authority.cjs");
const pilot = require("../factory/pilot-runtime-scope.cjs");
const owner = require("../factory/owner-pr-evidence.cjs");
const evidence = require("../factory/qualification-evidence.cjs");
const base = "a".repeat(40);
const head = "b".repeat(40);
const now = Date.parse("2026-12-26T14:00:00Z");
const cost = { costPolicyDigest: "7".repeat(64), costPolicyExpiresAt: "2026-12-26T17:00:00.000Z" };
const verifiedAt = "2026-12-26T13:00:00.000Z";
const receipt = {
  head: base, base: owner.QUALIFICATION_BASE, qualification: true, pull: 419, runAttempt: 1,
  environmentId: owner.specs.verify.id, protectionRuleId: owner.specs.verify.ruleId,
  runId: "100024", jobId: 30001, terminalDigest: c.hash("ci"), workflowBlob: ix.QUALIFICATION_CI_WORKFLOW_BLOB,
  completedAt: "2026-12-26T12:55:00Z", costPolicyDigest: c.hash("first-cost"),
  costPolicyExpiresAt: "2026-12-26T15:00:00.000Z", planDigest: c.hash("plan"),
};
const report = { source: { commit: base, controllerDigest: a.controllerVersion(), sdkLockDigest: a.sdkLockDigest() },
  run: { id: receipt.runId, attempt: 1 }, sdk: { normalCloseMs: 21, abortProcessExitMs: 23 }, modelCalls: 0 };
const input = { receipt, report, cost, verifiedAt, now };

test("#487 binds both roles to a fresh measurement, preserving the original #483 scope", () => {
  const change = { ...input, receipt: { ...receipt, base: owner.BOUNDS_BASE, pull: 488,
    workflowBlob: ix.BOUNDS_CI_BLOB } };
  const proposal = evidence.corrective.permitRecord(change);
  assert.equal(proposal.proof.scope.issue, 483);
  assert.equal(proposal.proof.scope.exercise, "amount-bounds-correction");
  assert.equal(proposal.proof.scope.measurementHead, base);
  assert.equal(proposal.proof.scope.expiresAt, cost.costPolicyExpiresAt);
  for (const role of ["code", "review"]) {
    assert.equal(pilot.exactPilot(proposal.proof, role, { ...proposal.proof.scope, now }), true);
    const stale = structuredClone(proposal.proof);
    stale.scope.exercise = q.bounds.exercise;
    assert.equal(pilot.exactPilot(stale, role, { ...stale.scope, now }), false);
  }
  for (const patch of [{ pull: 484 }, { pull: 489 }, { workflowBlob: ix.WEEKLY_CI_BLOB },
    { base: owner.WEEKLY_BASE }, { qualification: false }, { runAttempt: 2 }])
    assert.equal(evidence.corrective.permitRecord({ ...change, receipt: { ...change.receipt, ...patch } }), null);
  assert.equal(evidence.weekly.permitRecord(change), null);
  assert.equal(evidence.corrective.permitRecord({ ...change, recovery: true }), null);
});

test("a fresh permit uses the tested controller, exact ticket, current cost and original cleanup allocation", () => {
  const { proof, digest } = evidence.permitRecord(input);
  assert.equal(digest, c.hash(proof));
  assert.equal(proof.version, 3);
  assert.equal(proof.cleanupReserveMs, 300999);
  assert.equal(q.selected(proof.scope), true);
  assert.equal(pilot.pilotCostDigest(proof), cost.costPolicyDigest);
  assert.equal(proof.scope.renewal.priorExpiresAt, receipt.costPolicyExpiresAt);
  for (const role of ["code", "review"]) {
    assert.equal(pilot.exactPilot(proof, role, { ...proof.scope, now }), true);
    assert.equal(pilot.exactPilot(proof, role, { ...proof.scope, issue: 373, now }), false);
  }
  assert.equal(pilot.exactPilot(proof, "plan", { ...proof.scope, now }), false);
  const same = evidence.permitRecord({ ...input, cost: { costPolicyDigest: receipt.costPolicyDigest,
    costPolicyExpiresAt: receipt.costPolicyExpiresAt } });
  assert.equal(same.proof.scope.renewal, undefined);
  for (const change of [
    x => x.receipt.qualification = false, x => x.receipt.base = base, x => x.receipt.pull = 416,
    x => x.receipt.workflowBlob = ix.CHECKPOINT_CI_WORKFLOW_BLOB, x => x.receipt.runAttempt++,
    x => x.report.source.commit = head, x => x.report.modelCalls++, x => x.report.run.id = "1",
    x => x.report.source.controllerDigest = c.hash("stale"), x => x.report.source.sdkLockDigest = c.hash("stale"),
    x => x.report.sdk.abortProcessExitMs = 0, x => x.report.sdk.normalCloseMs = 301000,
    x => x.cost.costPolicyDigest = receipt.costPolicyDigest, x => x.verifiedAt = "2026-12-26T11:00:00.000Z",
    x => x.now = Date.parse(cost.costPolicyExpiresAt),
  ]) {
    const changed = structuredClone(input);
    change(changed);
    assert.equal(evidence.permitRecord(changed), null, String(change));
  }
});

for (const action of ["opened", "synchronize"]) {
  test("rebuild roles from the protected squash, observers, checks and release / " + action,
    async t => replayActivation(t, action));
}

test("regular pickup on the renewed controller requires every authentic #443 handoff", t =>
  replayActivation(t, "opened", { renewed: true }));

test("regular pickup on the handoff controller requires every authentic #457 receipt", t =>
  replayActivation(t, "opened", { balance: true }));

test("regular pickup after the pagination fix still requires the complete #457 review and both CI receipts", t =>
  replayActivation(t, "opened", { balance: true, pagination: true }));

test("calendar recovery activation requires a complete new checkpoint, review, protected merge and landing", t =>
  replayActivation(t, "opened", { terminal: true }));

test("weekly pickup roles require fresh bounded coding, independent review, merge and landing CI", t =>
  replayActivation(t, "opened", { weekly: true }));

test("display worker requires new protected review, checkpoint and main CI on this exact permit", t =>
  replayActivation(t, "opened", { display: true }));

test("receiver role installation requires the same measured controller, fresh review and protected landing", t =>
  replayActivation(t, "opened", { receiver: true }));

async function replayActivation(t, action, { renewed, balance, pagination, terminal, weekly, display, receiver } = {}) {
  const profiles = require("../factory/qualification-exercise.cjs");
  const q = receiver ? profiles.receiver ?? profiles.receiverFor(512) : display ? profiles.display : weekly ? profiles.bounds : terminal ? profiles.calendar : balance ? profiles.balance : renewed ? profiles.renewal : profiles;
  const receipts = require("../factory/qualification-evidence.cjs");
  const evidence = receiver ? receipts.correction.forIssue(q.issue) : display ? receipts.display : weekly ? receipts.weekly : terminal ? receipts.terminal : pagination ? receipts.pagination : balance ? receipts.balance : renewed ? receipts.renewal : receipts;
  const updating = action === "synchronize";
  const prior = updating ? require("./helpers/qualification-publication.cjs")() : null;
  const { companionId } = require("../factory/metered-completion-contract.cjs");
  const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
  const effects = require("../factory/native-ci-effects.cjs");
  const ci = require("../factory/ci-admission.cjs");
  const initial = require("../factory/initial-review-check.cjs");
  const transport = require("../factory/stage-transport.cjs");
  const resource = require("../factory/resource-policy.cjs");
  const workflowBlob = receiver ? ix.CORRECTION_CI_BLOB : display ? ix.RECEIPT_CI_BLOB : weekly ? ix.WEEKLY_CI_BLOB : terminal ? ix.MEASURED_CI_BLOB : pagination ? ix.PAGINATION_CI_BLOB : balance ? ix.HANDOFF_CI_455_BLOB : renewed ? ix.RENEW_CI_WORKFLOW_BLOB : updating ? ix.PUBLICATION_CI_WORKFLOW_BLOB : ix.QUALIFICATION_CI_WORKFLOW_BLOB;
  const permit = evidence.permitRecord(receiver || display || weekly || terminal || balance ? {
    ...input, report: { ...report, source: { ...report.source, commit: receiver || display || weekly || terminal || pagination ? base : "3f912500a776b49cd771f10b17111f958c96a357" } },
    receipt: { ...receipt, head: receiver || display || weekly || terminal || pagination ? base : "3f912500a776b49cd771f10b17111f958c96a357",
      base: receiver ? owner.CORRECTION_BASE : display ? owner.RECEIPT_BASE : weekly ? owner.WEEKLY_BASE : terminal ? owner.MEASUREMENT_BASE : pagination ? owner.PAGINATION_BASE : owner.CONTINUOUS_BASE, pull: receiver ? 511 : display ? 501 : weekly ? 484 : terminal ? 466 : pagination ? 460 : 456, workflowBlob },
  } : renewed ? {
    ...input, receipt: { ...receipt, base: owner.RENEW_BASE, pull: 444, workflowBlob },
  } : updating ? {
    ...input, recovery: true, submission: true, formatted: true,
    receipt: { ...receipt, base: owner.ORDER_START, pull: 428, workflowBlob },
  } : input);
  const tested = "c".repeat(40);
  const merged = "d".repeat(40);
  const app = "356310548", repositoryId = "1453935262";
  const ticket = completeExercise(q);
  ticket.legacy = null;
  ticket.phase = "deployment";
  ticket.status = "awaiting-production-approval";
  ticket.reserved = c.zero();
  ticket.consumed = { ...c.zero(), runnerMs: 480000 };
  ticket.approved = { ...c.zero(), runnerMs: 21000000 };
  ticket.runnerBudget.profile = resource.selectProfile("ticket").profile;
  const grants = ticket.runnerBudget.grants;
  if (updating) {
    Object.assign(grants, prior.ticket.runnerBudget.grants);
    grants.code.claudeUsageMicroUsd = q.formattedAllowance;
    grants.review.claudeUsageMicroUsd -= q.debit(ticket);
  }
  const number = updating ? q.failedPull : receiver ? q.issue + 2 : display ? 506 : weekly ? 486 : terminal ? 468 : pagination ? 462 : balance ? 459 : renewed ? 446 : 421, request = { event: "pull_request", head, headBranch: "agent/factory-" + q.issue };
  const key = ix.routeKey(request), mainKey = ix.routeKey({ event: "push", head: merged, headBranch: "main" });
  const work = (id, phase, runId, source) => {
    const identity = { head: source, workflowSha: tested, requestKey: id, workflowPath: STAGE_WORKFLOW };
    return { ...grants[id], phase, status: "settled", identity, terminalDigest: c.hash(id),
      run: { ...identity, runAttempt: 1, runId } };
  };
  grants.code = work("code", "code", "100", tested);
  grants.review = work("review", "review", "101", head);
  grants.verify = work("verify", "ci", "202", head);
  grants.gate = work("gate", "review-check", "203", head);
  grants.merge = work("merge", "merge", "102", head);
  const pair = companionId("merge");
  grants[pair] = work(pair, "completion", "103", head);
  const item = { ticketId: q.lifecycleId, head, base: tested, actorId: app, repositoryId, profileId: c.hash("release"),
    runnerMs: ticket.runnerBudget.profile.firstMainReserveMs, mergeGrantId: "merge", ticketPolicyId: q.policyId,
    releaseSha: merged, resolution: null };
  const release = {
    id: "release", kind: "release", head: merged, policyId: item.profileId,
    reserved: c.zero(), consumed: { ...c.zero(), runnerMs: 60000 },
    runnerBudget: { grants: { [ix.runnerGrantId(mainKey, 1)]: { runnerMs: item.runnerMs, status: "settled" } } },
  };
  const route = {
    target: { ...request, actorId: app, repositoryId, workflowSha: tested, workflowBlob, pullRequest: updating ? number : null },
    lifecycleId: q.lifecycleId, publication: { grantId: "code", base: tested },
    initialReview: { workflowBlob: receiver ? initial.CORRECTION_REVIEW_BLOB : display ? initial.RECEIPT_REVIEW_BLOB : weekly ? initial.WEEKLY_REVIEW_BLOB : terminal ? initial.MEASURED_REVIEW_BLOB : pagination ? initial.PAGINATION_REVIEW_BLOB : balance ? initial.HANDOFF_REVIEW_455_BLOB : renewed ? initial.RENEW_REVIEW_WORKFLOW_BLOB : updating ? initial.PUBLICATION_REVIEW_WORKFLOW_BLOB : initial.QUALIFICATION_REVIEW_WORKFLOW_BLOB, grantId: "gate" },
    attempts: { 1: { pullRequest: number, runId: "202" } },
  };
  const main = { lifecycleId: release.id, attempts: { 1: { runId: "204" } },
    target: { actorId: app, workflowSha: merged, workflowBlob } };
  const docs = {}, mutations = { ["ordinary-admit:" + c.hash(ticket.sourceKey)]: { lifecycleId: ticket.id } };
  const snapshot = { legacy: false, ref: head, state: { stopped: false, activeTickets: {}, mutations,
    nativeMerges: { [number]: item }, nativeCI: { [key]: route, [mainKey]: main },
    sources: { ["release:" + merged]: "release", ["issue:" + q.issue]: q.lifecycleId } } };
  const store = { read: async () => snapshot, readJson: async path => docs[path],
    load: async id => ({ lifecycle: id === ticket.id ? ticket : id === release.id ? release : null }) };
  const record = (id, extra) => {
    const obj = { mutationId: id, operation: "update", lifecycle: structuredClone(ticket), ...extra };
    const path = "mutations/" + c.hash(id) + ".json";
    docs[path] = obj;
    mutations[id] = { path, operation: "update", lifecycleId: ticket.id, digest: c.hash(obj) };
    return obj;
  };
  if (updating) {
    Object.assign(snapshot.state.nativeCI, prior.snapshot.state.nativeCI);
    Object.assign(mutations, prior.snapshot.state.mutations);
    for (const entry of prior.journal) docs[mutations[entry.mutationId].path] = entry;
    record(q.publicationRebaseId, {
      lifecycle: q.requeue(prior.ticket, tested),
      intentDigest: c.hash({ mutation: q.publicationRebaseId, held: q.thirdHeldDigest,
        release: "84d317807b149aab4e2d4e9896932b6fb0d018623ffff6f723ef9c9665c62bf3",
        previous: q.verifiedSubmissionRebase, source: q.failedHead, head: tested, permit: permit.digest }),
    });
  }
  const observation = (sessionId, amount) => ({ kind: "final", sessionId: c.hash(sessionId),
    observedAt: "2026-12-26T14:00:00.000Z", reportedComplete: true, estimatedUsageMicroUsd: amount,
    policyDigest: cost.costPolicyDigest });
  const review = { version: 1, grantId: "review", lifecycleId: ticket.id, pullRequest: number,
    head, base: tested, criteriaHash: q.criteriaHash, ciRunId: "202", ciRunAttempt: 1, ciTerminalDigest: grants.verify.terminalDigest,
    outcome: "passed", jobId: "61", observerJobId: "62", runId: "101", runAttempt: 1,
    reviewDigest: c.hash("verdict"), receipts: [observation("review", 300000)] };
  const code = { exercise: { interruption: q.interruption }, progress: { firstLimitMicroUsd: q.firstLimit,
    remainingMicroUsd: 1100000 }, includedWindow: { sessionId: c.hash("first") },
    receipts: [observation("first", 100000), observation("second", 100000)],
    bundle: { files: [q.testFile, q.sourceFile].map(path => ({ path, mode: "100644", content: "checked" })) } };
  if (updating) code.progress = { firstLimitMicroUsd: 784005, remainingMicroUsd: 945339 };
  grants.code.tokenEvents.second = { ...grants.code.tokenEvents.end, sessionId: c.hash("second") };
  for (const [phase, grant] of [["code", grants.code], ["review", grants.review]]) {
    const worker = transport.installedWorker({ lifecycle: { ...ticket, phase }, grant });
    assert.ok(worker, phase);
    const { workflowId, workflowBlob, actorId, repositoryId } = worker;
    record("stage-dispatch:" + c.hash(phase), {
      lifecycle: { ...structuredClone(ticket), phase, head: grant.run.head },
      exerciseDispatch: { workflowId, workflowBlob, actorId, repositoryId, nonce: c.hash(phase),
        requestedAt: "2026-12-26T13:45:00.000Z" },
    });
  }
  const done = (id, effectDigest) => ({ outcome: "passed", grantId: id, runId: grants[id].run.runId, runAttempt: 1,
    effectDigest, outcomeDigest: c.hash(id) });
  const normalReview = require("../factory/normal-review-evidence.cjs").normalReviewSummary(review);
  record("stage-release:" + c.hash("review"), { normalReview, completion: done("review", c.hash(normalReview)) });
  record("stage-release:" + c.hash("merge"), { completion: done("merge",
    c.hash({ kind: "merged", pullRequest: number, head, release: merged })) });
  const pairedId = "completion-settle:" + c.hash(pair);
  record(pairedId, {});
  const setup = { pull: updating ? 429 : receiver ? q.issue + 1 : display ? 505 : weekly ? 485 : terminal ? 467 : pagination ? 461 : balance ? 458 : renewed ? 445 : 420,
    branch: receiver ? owner.CORRECTION_PERMIT_BRANCH : display ? owner.RECEIPT_PERMIT_BRANCH : weekly ? "codex/482-bind-pickup-measurement" : terminal ? "codex/463-bind-calendar-measurement" : pagination ? "codex/459-bind-balance-measurement" : balance ? "codex/455-bind-balance-exercise" : renewed ? "codex/442-bind-label-exercise" : updating ? owner.PUBLICATION_PERMIT_BRANCH : owner.EXERCISE_PERMIT_BRANCH,
    base: permit.proof.hostedEvidence.checkout, head: "e".repeat(40), tree: "f".repeat(40) };
  const repo = { id: Number(repositoryId), private: false, full_name: "haideearus/cypress-realworld-app",
    url: "https://api.github.com/repos/haideearus/cypress-realworld-app" };
  const closed = {
    number, state: "closed", draft: false, merged: true, merge_commit_sha: merged,
    url: repo.url + "/pulls/" + number, user: { id: Number(app) }, merged_by: { id: Number(app) },
    head: { sha: head, ref: request.headBranch, repo }, base: { ref: "main", sha: tested, repo },
  };
  const api = { request: async (method, url) => {
    assert.equal(method, "GET");
    if (url.endsWith("/branches/main")) return { protected: true, name: "main", commit: { sha: merged } };
    if (url.endsWith("/pulls/" + number)) return closed;
    if (url.endsWith("/pulls/" + setup.pull)) return { number: setup.pull, state: "closed", draft: false, merged: true,
      merge_commit_sha: tested, user: { id: 101267861 }, merged_by: { id: 101267861 },
      head: { ref: setup.branch, sha: setup.head, repo }, base: { ref: "main", sha: setup.base, repo } };
    if (url.endsWith("/git/commits/" + tested)) return { sha: tested, parents: [{ sha: setup.base }], tree: { sha: "f".repeat(40) } };
    for (const path of [q.sourceFile, q.testFile]) if (url.includes("/contents/" + path + "?ref="))
      return { type: "file", path, sha: require("node:crypto").createHash("sha1").update("blob 7\0checked").digest("hex") };
    throw Error("Unexpected read");
  } };
  const stub = (module, fn, impl) => t.mock.method(require("../factory/" + module + ".cjs"), fn, impl);
  stub("owner-pr-bootstrap-state", "readBootstrap", async () => ({ plan: { target: setup },
    receipt: { overrun: false, checks: { verify: { conclusion: "success" }, review: { conclusion: "success" } } } }));
  t.mock.method(effects, "verifiedSquash", async () => true);
  let history;
  let latest = { ok: true, run: { runId: "204", runAttempt: 1 }, terminalDigest: c.hash("after") };
  t.mock.method(ci, "readLatestSettledCI", async args =>
    args.key === mainKey && args.lifecycle === release && args.requireSuccess && args.route === main ? latest : null);
  t.mock.method(ci, "readHistoricalSettledCI", async ({ key: id, runId, mergedProof }) => {
    if (id === key) history = mergedProof;
    return ({
    ok: true, run: { runId }, terminalDigest: id === key ? grants.verify.terminalDigest : c.hash("after"),
    });
  });
  t.mock.method(initial, "readPassedCheck", async ({ mergedProof }) =>
    mergedProof === history ? { runId: "203" } : null);
  t.mock.method(transport, "readWorkerBlob", async () => true);
  t.mock.method(transport, "readTerminalAttempt", async ({ grant }) => ({ ok: true, raw: { conclusion: "success" },
    roster: { jobs: [{ name: "observe" }] }, evidence: { jobs: [
      { key: "observe", jobId: grant.phase === "code" ? "52" : "62" },
    ] } }));
  t.mock.method(resource, "settleGrant", () => ({ settled: true, replayed: true }));
  t.mock.method(resource, "recordTokenReceipts", ({ lifecycle }) => lifecycle);
  stub("stage-outcome-evidence", "readOutcomeWitness", () => ({ outcome: "passed" }));
  stub("manual-v3-pilot-proof", "readManualPilotJobLog", async (api, id) => String(id));
  stub("stage-ticket-code", "readCodeReceipt", ({ log }) => log === "52" ? code : null);
  stub("normal-review-evidence", "readNormalReview", ({ log }) => log === "62" ? review : null);
  const candidate = () => evidence.activationRecord({ api, store, snapshot, head: merged, permit });
  const sealed = await candidate();
  assert.ok(sealed);
  if (receiver) {
    const file = "scripts/factory/runtime-capabilities.json";
    const records = [...require("../factory/runtime-capabilities.json").records.slice(0, 30), permit];
    const proposed = [...records, sealed];
    const registration = { request: async (method, url) => {
      if (!url.includes("/contents/" + file + "?ref=")) return api.request(method, url);
      assert.equal(method, "GET");
      const prior = url.endsWith("?ref=" + merged);
      return { type: "file", path: file, sha: prior ? merged : head, encoding: "base64",
        content: Buffer.from(JSON.stringify({version: 1, records: prior ? records : proposed})).toString("base64") };
    } };
    const register = () => receipts.correction.verifyCandidate({
      api: registration, subject: { base: merged, head, pull: number + 1 }, activation: true,
      files: [{ filename: file, sha: head, status: "modified" }], context: { snapshot, store },
    });
    assert.equal(await register(), true);
    const changed = structuredClone(sealed);
    changed.proof.roles = ["review"];
    changed.digest = c.hash(changed.proof);
    proposed[31] = changed;
    assert.equal(await register(), false);
    proposed[31] = sealed;
    review.outcome = "rework";
    assert.equal(await register(), false);
    review.outcome = "passed";
  }
  const originalLatest = latest;
  for (const invalid of [{ ok: false }, { ...latest, run: { runId: "205", runAttempt: 1 } },
    { ...latest, run: { runId: "204", runAttempt: 2 } }]) {
    latest = invalid;
    assert.equal(await candidate(), null, "superseded release must fail closed");
  }
  latest = originalLatest;
  assert.ok(history, "archived linkage is available only after the actual protected merge");
  const gateRun = {
    id: 203, event: "pull_request", run_attempt: 1, head_sha: head, head_branch: request.headBranch,
    actor: closed.user, triggering_actor: closed.user, repository: repo, head_repository: repo,
    status: "completed", conclusion: "success", pull_requests: [], check_suite_id: 304, workflow_id: 105,
    display_title: "Factory review PR #" + number + " " + head + " " + action,
    path: ".github/workflows/factory-review-status.yml",
  };
  const ciRun = { ...gateRun, id: 202, path: ".github/workflows/factory-ci.yml",
    display_title: "Factory CI / " + number };
  const gateCheck = { id: 501, app: { id: 15368 }, name: "Factory review gate", head_sha: head, pull_requests: [],
    details_url: "https://github.com/" + repo.full_name + "/actions/runs/203/job/501",
    status: "completed", conclusion: "success" };
  const refresh = require("../factory/review-check-refresh.cjs");
  const scope = { pullRequest: number, head, branch: request.headBranch, base: tested, repositoryId, publisherId: app };
  const identity = { runId: "203", runAttempt: 1, checkSuiteId: "304", workflowId: "105" };
  assert.equal(refresh.matchesRun(gateRun, scope, identity), false, "live review must have the GitHub link");
  assert.equal(refresh.matchesRun(gateRun, scope, identity, history), true);
  const opposite = updating ? "opened" : "synchronize";
  assert.equal(evidence.mergedAssociation({ ...gateRun,
    display_title: gateRun.display_title.replace(action, opposite) }, history, "gate"), null);
  const originalTarget = route.target.pullRequest;
  for (const bad of [undefined, number + 1, updating ? null : number]) {
    route.target.pullRequest = bad;
    assert.equal(await candidate(), null, "wrong or missing publication event binding");
  }
  route.target.pullRequest = originalTarget;
  for (const [raw, kind] of [[ciRun, "ci"], [gateRun, "gate"], [gateCheck, "check"]]) {
    const link = (row, proof = history) => evidence.mergedAssociation(row, proof, kind)?.number;
    assert.equal(link(raw), number);
    assert.equal(link(raw, {}), undefined);
    const wrong = { id: 999, head_sha: tested, conclusion: "failure", pull_requests: [{ number: 400 }] };
    if (kind === "check") Object.assign(wrong, { details_url: "wrong", app: { id: 1 } });
    else Object.assign(wrong, { run_attempt: 2, display_title: "wrong", head_branch: "other",
      actor: { id: 1 }, path: "wrong" });
    for (const [field, value] of Object.entries(wrong))
      assert.equal(link({ ...raw, [field]: value }), undefined, kind + " " + field);
  }
  assert.equal(sealed.proof.version, 2);
  assert.deepEqual(sealed.proof.roles, ["code", "review"]);
  assert.equal(sealed.proof.helperCoverage, "unknown");
  assert.equal(sealed.digest, c.hash(sealed.proof));
  assert.deepEqual(await candidate(), sealed);
  for (const [row, name, wrong] of [
    [snapshot.state, "stopped", true], [snapshot.state, "activeTickets", { other: {} }], [ticket, "status", "waiting-ci"],
    [closed, "merge_commit_sha", tested], [closed.user, "id", 1], [closed.base, "sha", head],
    [closed.head, "ref", "other"], [closed, "merged", false],
    [item, "releaseSha", base], [route.target, "actorId", "7"], [route, "publication", {}],
    [grants.verify, "terminalDigest", c.hash("false")], [grants.gate.run, "runId", "104"], [code, "includedWindow", null],
    [review, "outcome", "rework"], [code.bundle.files[0], "content", "altered"], [setup, "tree", head],
    [mutations, pairedId, undefined], [ticket.reserved, "runnerMs", 1], [ticket.consumed, "runnerMs", 21000000],
    [grants[pair], "status", "overrun"], [release.reserved, "runnerMs", 1],
  ]) {
    const old = row[name];
    row[name] = wrong;
    assert.equal(await candidate(), null, name);
    row[name] = old;
  }
}

function completeExercise(q = require("../factory/qualification-exercise.cjs")) {
  const grant = (phase, amount) => ({ phase, status: "settled", claudeUsageMicroUsd: amount,
    terminalModelJobIds: ["61"], tokenEvents: { end: { jobId: "61", kind: "final", sessionId: c.hash(phase),
      reportedComplete: true, estimatedUsageMicroUsd: 200000 } } });
  const lifecycle = {
    id: q.lifecycleId, sourceKey: "issue:" + q.issue, issue: q.issue, kind: "ticket", criteriaHash: q.criteriaHash,
    policyId: q.policyId, phase: "merge", status: "queued", normalReviewGrantId: "review", head,
    runnerBudget: { claudeUsageCapMicroUsd: 1500000, grants: {
      code: grant("code", q.codingLimit), review: grant("review", 1300000),
      verify: { phase: "ci", status: "settled" }, gate: { phase: "review-check", status: "settled" },
    } },
  };
  return lifecycle;
}

test("the separate protected merge window can only consume a completed #418 review and never launch a model", () => {
  const lc = completeExercise();
  const env = {
    FACTORY_ORDINARY_PILOT_ISSUE: "418", FACTORY_LIFECYCLE_MODE: "runner-time", FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true", FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "true", FACTORY_DEPLOYMENT_HOLD: "true", FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_EVENT_PICKUP_ENABLED: "false", FACTORY_DISCOVERY_ENABLED: "false",
  };
  assert.equal(q.controls(env), false, "model authority stays off throughout merge");
  assert.equal(q.mergeMode(env), true);
  assert.equal(q.claimInMode(env, lc), true);
  assert.equal(q.claimInMode({ ...env, FACTORY_AUTOMERGE_ENABLED: "false" }, lc), false);
  assert.equal(q.claimInMode({ ...env, FACTORY_ORDINARY_PICKUP_ENABLED: "true" }, lc), false);
  for (const change of [
    x => x.issue++, x => x.id += "0", x => x.phase = "code", x => x.phase = "review",
    x => x.runnerBudget.grants.code.status = "overrun", x => x.runnerBudget.grants.review.tokenEvents = {},
    x => x.runnerBudget.grants.gate.status = "reserved", x => x.runnerBudget.grants.second = x.runnerBudget.grants.review,
    x => x.normalReviewGrantId = "other", x => x.runnerBudget.grants.merge = { phase: "merge", status: "settled" },
  ]) {
    const changed = structuredClone(lc);
    change(changed);
    assert.equal(q.claimInMode(env, changed), false, String(change));
  }
  lc.runnerBudget.grants.merge = { phase: "merge", status: "reserved" };
  assert.equal(q.claimInMode(env, lc), false);
  assert.equal(q.claimInMode(env, lc, "merge"), true);
  assert.equal(q.claimInMode(env, lc, "other"), false);
});

test("live receipt totals require one interruption, a clean independent session and the same funded policy", () => {
  const permit = evidence.permitRecord(input);
  const event = (id, amount) => ({ kind: "final", reportedComplete: true, observedAt: "2026-12-26T14:00:00.000Z",
    sessionId: c.hash(id), estimatedUsageMicroUsd: amount, policyDigest: cost.costPolicyDigest });
  const code = { exercise: { interruption: q.interruption }, includedWindow: {
    sessionId: c.hash("first"), scope: "five_hour", resetAt: "2026-12-26T18:00:00.000Z" },
    progress: { firstLimitMicroUsd: 900000, remainingMicroUsd: 1100000 },
    receipts: [event("first", 100000), event("second", 100000)] };
  const review = { outcome: "passed", receipts: [event("third", 300000)] };
  const observed = { code, review, permit, lifecycle: completeExercise() };
  assert.equal(evidence.exerciseUsage(observed), 500000);
  const resumed = structuredClone(observed);
  const retried = { ...input, recovery: true, receipt: { ...receipt, pull: 421, base: owner.RECOVERY_SETUP_BASE,
    workflowBlob: ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB } };
  resumed.permit = evidence.permitRecord(retried);
  assert.equal(resumed.permit?.proof?.scope.exercise, "one-turn-checkpoint-recovery");
  assert.equal(evidence.permitRecord({ ...retried, recovery: false }), null);
  assert.equal(evidence.permitRecord({ ...input, recovery: true }), null);
  assert.equal(evidence.exerciseUsage(resumed), null);
  const grants = resumed.lifecycle.runnerBudget.grants;
  Object.assign(grants, require("./helpers/qualification-hold.cjs")().runnerBudget.grants);
  grants.code.claudeUsageMicroUsd = 1178220;
  grants.review.claudeUsageMicroUsd = 1278220;
  resumed.code.progress = { firstLimitMicroUsd: 883665, remainingMicroUsd: 1078220 };
  assert.equal(evidence.exerciseUsage(resumed), 521780);
  const submitted = structuredClone(resumed);
  submitted.permit = evidence.permitRecord({ ...input, recovery: true, submission: true, receipt: {
    ...receipt, base: q.secondHead, pull: 423, workflowBlob: ix.DURABLE_CI_WORKFLOW_BLOB,
  } });
  assert.equal(submitted.permit?.proof?.scope.exercise, "test-submission-checkpoint");
  const latest = submitted.lifecycle.runnerBudget.grants;
  Object.assign(latest, require("./helpers/qualification-retry.cjs")().ticket.runnerBudget.grants);
  latest.code.claudeUsageMicroUsd = 1156474;
  latest.review.claudeUsageMicroUsd = 1256474;
  submitted.code.progress = { firstLimitMicroUsd: 867356, remainingMicroUsd: 1056474 };
  assert.equal(evidence.exerciseUsage(submitted), 543526);
  const restored = structuredClone(submitted);
  const retry = { ...input, recovery: true, submission: true, formatted: true, receipt: {
    ...receipt, base: owner.ORDER_START, pull: 428, workflowBlob: ix.PUBLICATION_CI_WORKFLOW_BLOB,
  } };
  assert.equal(evidence.permitRecord({ ...retry, receipt: { ...retry.receipt, base: q.thirdHead } }), null);
  assert.equal(evidence.permitRecord({ ...retry, receipt: { ...retry.receipt, pull: 427 } }), null);
  assert.equal(evidence.permitRecord({ ...retry, receipt: { ...retry.receipt, base: owner.LIVE_BASE_START } }), null);
  restored.permit = evidence.permitRecord(retry);
  assert.equal(restored.permit?.proof?.scope.exercise, "format-verified-checkpoint");
  assert.equal(evidence.permitRecord({ ...retry, submission: false }), null);
  assert.equal(evidence.permitRecord({ ...retry, recovery: false }), null);
  assert.equal(evidence.permitRecord({ ...retry, formatted: false }), null);
  const history = restored.lifecycle.runnerBudget.grants;
  Object.assign(history, require("./helpers/qualification-publication.cjs")().ticket.runnerBudget.grants);
  history.code.claudeUsageMicroUsd = 1045339;
  history.review.claudeUsageMicroUsd = 1145339;
  restored.code.progress = { firstLimitMicroUsd: 784005, remainingMicroUsd: 945339 };
  assert.equal(evidence.exerciseUsage(restored), 654661);
  history.review.claudeUsageMicroUsd++;
  assert.equal(evidence.exerciseUsage(restored), null);
  latest.review.claudeUsageMicroUsd++;
  assert.equal(evidence.exerciseUsage(submitted), null);
  for (const change of [
    x => x.permit = permit, x => x.lifecycle.runnerBudget.grants.review.claudeUsageMicroUsd++,
    x => delete x.lifecycle.runnerBudget.grants[q.priorGrant],
    x => x.lifecycle.runnerBudget.grants[q.priorGrant].terminalDigest = c.hash("other"),
    x => x.lifecycle.runnerBudget.grants.another = grants.code, x => x.code.progress.firstLimitMicroUsd++,
  ]) {
    const changed = structuredClone(resumed);
    change(changed);
    assert.equal(evidence.exerciseUsage(changed), null, String(change));
  }
  for (const change of [
    x => delete x.code.includedWindow, x => delete x.code.exercise, x => delete x.code.progress,
    x => x.code.includedWindow.sessionId = c.hash("third"), x => x.code.progress.remainingMicroUsd++,
    x => x.code.receipts[0].estimatedUsageMicroUsd = 1000000, x => x.code.receipts.pop(),
    x => x.review.outcome = "rework", x => x.review.receipts[0].estimatedUsageMicroUsd = 1300001,
    x => x.review.receipts[0].reportedComplete = false, x => x.review.receipts[0].sessionId = c.hash("second"),
    x => x.review.receipts[0].policyDigest = c.hash("stale"),
    x => x.review.receipts[0].observedAt = cost.costPolicyExpiresAt,
    x => x.lifecycle.runnerBudget.grants.review.claudeUsageMicroUsd++,
  ]) {
    const changed = structuredClone(observed);
    change(changed);
    assert.equal(evidence.exerciseUsage(changed), null, String(change));
  }
});

test("a registry-only role append fails shut without the real ticket and terminal observations", async () => {
  const permit = evidence.permitRecord(input);
  const snapshot = { ref: base, legacy: false, state: { stopped: false, activeTickets: {}, sources: {}, nativeCI: {} } };
  const store = { read: async () => snapshot, now: () => now, load: async () => ({ lifecycle: completeExercise() }) };
  assert.equal(await evidence.activationRecord({ api: {}, store, snapshot, head, permit }), null);
});

test("protected registry verifies one exact append against fresh hosted evidence before a ticket can start", async t => {
  const file = "scripts/factory/runtime-capabilities.json";
  const record = evidence.permitRecord(input);
  const original = { version: 1, records: [{ digest: c.hash("prior"), proof: { version: 3 } }] };
  const registry = structuredClone(original);
  registry.records.push(record);
  const initial = { ...require("./helpers/qualification-exercise.cjs"),
    state: "open", labels: [], user: { id: 101267861, login: "haideearus", type: "User" } };
  let issue = initial;
  let issueReads = 0;
  let tested = { ok: true, ciRunId: receipt.runId };
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain",
    async (_api, sha) => sha === base ? tested : { ok: false });
  const snapshot = { ref: base, legacy: false, state: { sources: {}, mutations: {}, activeTickets: {}, stopped: false } };
  const store = { read: async () => snapshot, now: () => now };
  const api = { request: async (method, path) => {
    assert.equal(method, "GET");
    if (path.endsWith("/issues/418")) { issueReads++; return issue; }
    if (path.includes("/contents/" + q.sourceFile + "?ref=" + base))
      return { type: "file", path: q.sourceFile, sha: "3a4e727376db25a94cfedf2a303b8491bfcc4d72" };
    const source = path.endsWith("?ref=" + base);
    if (!path.includes("/contents/" + file + "?ref=")) throw Error("unexpected request");
    return { type: "file", path: file, sha: source ? base : head, encoding: "base64",
      content: Buffer.from(JSON.stringify(source ? original : registry)).toString("base64") };
  }};
  const setup = { plan: { target: { pull: 419, base: owner.QUALIFICATION_BASE } },
    receipt: { planDigest: receipt.planDigest, overrun: false,
      checks: { verify: { conclusion: "success" }, review: { conclusion: "success" } } } };
  t.mock.method(require("../factory/owner-pr-bootstrap-state.cjs"), "readBootstrap", async (_store, _s, key) =>
    key === owner.QUALIFICATION_LANE ? setup : {});
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt",
    async args => args.head === base && args.runId === receipt.runId ? receipt : null);
  const hosted = require("../factory/manual-v3-pilot-proof.cjs");
  t.mock.method(hosted, "readManualPilotJobLog", async (_api, id) => id === receipt.jobId ? "probe" : "");
  t.mock.method(hosted, "verifyManualPilotReport", log => log === "probe" ? report : null);
  const verify = (options = {}) => evidence.verifyCandidate({ api, subject: { base, head, pull: 420 },
    files: [{ filename: file, status: "modified", sha: head }], context: { snapshot, store, registryCost: cost },
    activation: false, ...options });
  assert.equal(await verify(), true);
  assert.equal(await verify({ activation: true }), false);
  assert.equal(await verify({ context: { snapshot, store } }), true);
  assert.equal(await verify({ context: { snapshot, store, registryCost: { ...cost, costPolicyDigest: c.hash("stale") } } }), false);
  assert.equal(await verify({ files: [{ filename: file, status: "modified", sha: base }] }), false);
  const inJob = kind => verify({ context: { snapshot, store, hostedCheck: kind } });
  for (const diff of [{ state: "closed" }, { labels: ["factory-ready"] }, { labels: "" }, { body: "edited" },
    { user: { ...initial.user, id: 19 } }, { user: { ...initial.user, login: "other" } }, { pull_request: {} }]) {
    issue = { ...initial, ...diff };
    assert.equal(await verify(), false, "owner rechecks the approved issue");
    assert.equal(await inJob("review"), false);
    assert.equal(await verify({ context: { snapshot, store, registryCost: cost, hostedCheck: "verify" } }), false);
  }
  issue = initial;
  const before = issueReads;
  assert.equal(await inJob("verify"), true);
  assert.equal(issueReads, before, "the restricted verify token has no issue access");
  const good = tested;
  for (const bad of [{ ok: false }, { ok: true, ciRunId: "999" }]) {
    tested = bad;
    assert.equal(await verify(), false);
    assert.equal(await inJob("review"), false);
    assert.equal(await inJob("verify"), false);
  }
  tested = good;
  const frozen = structuredClone(registry.records);
  for (const change of [
    rows => rows[0].digest = c.hash("changed"), rows => rows.push(record),
    rows => rows.at(-1).proof.scope.criteriaHash = c.hash("new"),
    rows => rows.at(-1).proof.scope.issue = 373, rows => delete rows.at(-1).proof.scope.exercise,
    rows => rows.at(-1).proof.hostedEvidence.jobId = "5", rows => rows.at(-1).proof.roles.push("plan"),
    rows => rows.at(-1).proof.controllerVersion = c.hash("wrong"),
  ]) {
    registry.records = structuredClone(frozen);
    change(registry.records);
    registry.records.at(-1).digest = c.hash(registry.records.at(-1).proof);
    assert.equal(await verify(), false, String(change));
  }
  registry.records = frozen;
  setup.receipt.checks.review.conclusion = "failure";
  assert.equal(await verify(), false);
  setup.receipt.checks.review.conclusion = "success";
  snapshot.state.sources["issue:418"] = q.lifecycleId;
  assert.equal(await verify(), false);
  delete snapshot.state.sources["issue:418"];
  snapshot.state.stopped = true;
  assert.equal(await verify(), false);
});

for (const attempt of [2, 3, 4])
test("recovery requires the exact preceding permits and labeled ticket, attempt " + attempt, async t => {
  const formatted = attempt === 4, submission = attempt >= 3;
  const prior = require("../factory/runtime-capabilities.json").records.find(row => row.digest === q.previousPermit);
  assert.equal(c.hash(prior.proof), q.previousPermit);
  const resumed = formatted ? { ...receipt, base: owner.ORDER_START, pull: 428, workflowBlob: ix.PUBLICATION_CI_WORKFLOW_BLOB }
    : submission ? { ...receipt, base: q.secondHead, pull: 423, workflowBlob: ix.DURABLE_CI_WORKFLOW_BLOB }
    : { ...receipt, base: owner.RECOVERY_SETUP_BASE, pull: 421,
    workflowBlob: ix.RECOVERY_QUALIFICATION_CI_WORKFLOW_BLOB };
  const expected = evidence.permitRecord({ ...input, recovery: true, submission, formatted, receipt: resumed });
  const held = require("./helpers/qualification-hold.cjs");
  const fresh = formatted ? require("./helpers/qualification-publication.cjs")() : require("./helpers/qualification-retry.cjs")();
  const { snapshot, receipt: released } = submission ? fresh : held.metadata();
  const ticket = submission ? fresh.ticket : held();
  const store = submission ? { ...fresh.store, now: () => now } : {
    read: async () => snapshot, now: () => now, load: async () => ({ lifecycle: ticket }),
    readJson: async () => released,
  };
  const file = "scripts/factory/runtime-capabilities.json";
  const issue = { ...require("./helpers/qualification-exercise.cjs"),
    state: "open", labels: [{ name: "factory-ready" }], user: { id: 101267861, login: "haideearus", type: "User" } };
  const prior2 = require("../factory/runtime-capabilities.json").records.find(row => row.digest === q.secondPermit);
  const prior3 = require("../factory/runtime-capabilities.json").records.find(row => row.digest === q.thirdPermit);
  const initial = formatted ? [prior, prior2, prior3] : submission ? [prior, prior2] : [prior];
  const next = [...initial, expected];
  const api = { request: async (method, url) => {
    assert.equal(method, "GET");
    if (url.endsWith("/issues/418")) return issue;
    if (url.includes("/contents/" + q.sourceFile + "?ref=" + base))
      return { type: "file", path: q.sourceFile, sha: "3a4e727376db25a94cfedf2a303b8491bfcc4d72" };
    const source = url.endsWith("?ref=" + base);
    if (!url.includes("/contents/" + file + "?ref=")) throw Error("unexpected request");
    return { type: "file", path: file, sha: source ? base : head, encoding: "base64",
      content: Buffer.from(JSON.stringify({ version: 1, records: source ? initial : next })).toString("base64") };
  }};
  t.mock.method(require("../factory/feature-run.cjs"), "verifyWeeklyTestedMain",
    async (_api, sha) => ({ ok: sha === base, ciRunId: receipt.runId }));
  const setup = { plan: { target: { pull: resumed.pull, base: resumed.base } },
    receipt: { planDigest: receipt.planDigest, overrun: false,
      checks: { verify: { conclusion: "success" }, review: { conclusion: "success" } } } };
  t.mock.method(require("../factory/owner-pr-bootstrap-state.cjs"), "readBootstrap",
    async (_store, _s, key) => key === (formatted ? owner.ORDER_LANE : submission ? owner.DURABLE_SETUP_LANE : owner.RECOVERY_SETUP_LANE) ? setup : {});
  t.mock.method(require("../factory/owner-main-ci.cjs"), "readOwnerMainCIReceipt",
    async args => args.head === base && args.runId === receipt.runId ? resumed : null);
  const hosted = require("../factory/manual-v3-pilot-proof.cjs");
  t.mock.method(hosted, "readManualPilotJobLog", async (_api, id) => id === receipt.jobId ? "probe" : "");
  t.mock.method(hosted, "verifyManualPilotReport", log => log === "probe" ? report : null);
  const verify = (options = {}) => evidence.verifyCandidate({ api, subject: { base, head, pull: resumed.pull + 1 },
    files: [{ filename: file, status: "modified", sha: head }], context: { snapshot, store, registryCost: cost },
    recovery: true, submission, formatted, activation: false, ...options });
  assert.equal(await verify(), true);
  assert.equal(await verify({ recovery: false }), false);
  assert.equal(await verify({ activation: true }), false);
  if (formatted) assert.equal(await verify({ formatted: false }), false);
  if (submission) {
    assert.equal(await verify({ submission: false }), false);
    initial.reverse();
    next.splice(0, initial.length, ...initial);
    assert.equal(await verify(), false);
    initial.reverse();
    next.splice(0, initial.length, ...initial);
  }
  next.unshift(prior);
  initial.unshift(prior);
  assert.equal(await verify(), false, "more than one prior permit");
  next.shift();
  initial.shift();
  issue.labels = [];
  assert.equal(await verify(), false);
  assert.equal(await verify({ context: { snapshot, store, hostedCheck: "verify" } }), true);
  issue.labels = [{ name: "factory-ready" }];
  assert.equal(await verify(), true);
  ticket.consumed.runnerMs--;
  assert.equal(await verify(), false);
  assert.equal(await verify({ context: { snapshot, store, hostedCheck: "verify" } }), false);
});
