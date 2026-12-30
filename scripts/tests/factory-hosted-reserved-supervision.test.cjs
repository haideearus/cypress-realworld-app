const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHostedSupervisor, readHostedCostPolicy, superviseHostedWindow, waitingForStamp,
  recoverableScopedTriage } = require("../factory/hosted-reserved-supervision.cjs");
const { STAGE_WORKFLOW } = require("../factory/stage-dispatch-contract.cjs");
const { receiverIdentity, TIMEOUT_MINUTES, CLEANUP_MS } = require("../factory/metered-completion-contract.cjs");

test("the hosted controller observes shared policy rotation on the next wake and holds if it is unavailable", async () => {
  const { services: legacyPolicy } = require("./helpers/runtime-fixture.cjs").cost();
  const rows = new Map();
  const api = { async request(method, path) {
    assert.equal(method, "GET");
    const name = path.split("/").at(-1);
    if (!rows.has(name)) throw Object.assign(Error("missing variable"), { status: 404 });
    return { name, value: rows.get(name) };
  } };
  const policy = { ...legacyPolicy, controls: { ...legacyPolicy.controls, cloudflare: { status: "not-used" } } };
  assert.deepEqual(await readHostedCostPolicy(api, legacyPolicy), legacyPolicy);
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY_ENABLED", "true");
  assert.equal(await readHostedCostPolicy(api, legacyPolicy), null);
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY", JSON.stringify(policy));
  assert.deepEqual(await readHostedCostPolicy(api, legacyPolicy), policy);
  const renewed = { ...policy, validUntil: new Date(Date.parse(policy.validUntil) + 60_000).toISOString() };
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY", JSON.stringify(renewed));
  assert.deepEqual(await readHostedCostPolicy(api, legacyPolicy), renewed);
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY", "malformed");
  assert.equal(await readHostedCostPolicy(api, legacyPolicy), null);
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY_ENABLED", "invalid");
  assert.equal(await readHostedCostPolicy(api, legacyPolicy), null);
  rows.set("FACTORY_SHARED_ZERO_COST_POLICY_ENABLED", "false");
  assert.deepEqual(await readHostedCostPolicy(api, legacyPolicy), legacyPolicy);
  assert.equal(await readHostedCostPolicy({ request: async () => { throw Error("unavailable"); } }, legacyPolicy), null);
});

function fixture({ stopped = false, busy = false, eligible = false, funded = null } = {}) {
  const calls = [];
  const state = { stopped, activeTickets: busy ? { ticket: {} } : {}, nativeCI: {} };
  const input = {
    tick: 1796391180000,
    snapshot: async () => ({ legacy: false, state }),
    reconcile: async () => { calls.push("reconcile"); },
    fundedRun: async () => funded,
    approveFunded: async id => { calls.push("approve " + id); return { status: 204 }; },
    eligible: async () => { calls.push("eligible"); return eligible; },
    sponsor: async () => { calls.push("sponsor"); return { ok: true }; },
    waitForFunded: async () => "123",
    current: () => true,
  };
  return { calls, input };
}

test("hosted pickup rereads the queue once after settling a gate before spending a window", async () => {
  for (const [result, code] of [[true, "SUPERVISION_APPROVED"], [false, "IDLE"],
    ["INITIAL_REVIEW_SETTLED", "WAITING_FOR_REVIEW_GATE"], ["WAITING_FOR_REVIEW_GATE", "WAITING_FOR_REVIEW_GATE"]]) {
    const f = fixture();
    const calls = [];
    let snapshot = 0;
    const original = f.input.snapshot;
    f.input.snapshot = async () => ({ ...await original(), ref: ++snapshot });
    f.input.eligible = async (view, allowSettlement) => {
      calls.push([view.ref, allowSettlement]);
      return view.ref === 1 ? "INITIAL_REVIEW_SETTLED" : result;
    };
    f.input.sponsor = async view => {
      assert.equal(view.ref, 2);
      f.calls.push("sponsor");
      return { ok: true };
    };
    assert.deepEqual(await superviseHostedWindow(f.input), { code });
    assert.deepEqual(calls, [[1, true], [2, false]]);
    assert.equal(f.calls.includes("sponsor"), result === true);
  }
});

test("a pending gate blocks spending and settlement cannot race a stop, new worker or clock change", async () => {
  for (const [mode, code] of [["pending", "WAITING_FOR_REVIEW_GATE"], ["stopped", "STOPPED"],
    ["busy", "WORKER_BUSY"], ["late", "HOLD_SUPERVISION_WINDOW"], ["legacy", "HOLD_LEGACY_LEDGER"]]) {
    const f = fixture();
    const previous = f.input.snapshot;
    let checked = false;
    f.input.current = () => !(checked && mode === "late");
    f.input.snapshot = async () => {
      const row = await previous();
      if (checked && mode === "stopped") row.state.stopped = true;
      if (checked && mode === "busy") row.state.stageIntent = { phase: "review" };
      return { ...row, legacy: checked && mode === "legacy" };
    };
    f.input.eligible = async () => {
      checked = true;
      return mode === "pending" ? "WAITING_FOR_REVIEW_GATE" : "INITIAL_REVIEW_SETTLED";
    };
    assert.deepEqual(await superviseHostedWindow(f.input), { code });
    assert.deepEqual(f.calls, ["reconcile"]);
  }
});

test("idle, stopped and occupied windows reconcile without allocating a new runner", async () => {
  for (const [options, code, calls] of [
    [{}, "IDLE", ["reconcile", "eligible"]],
    [{ stopped: true, eligible: true }, "STOPPED", ["reconcile"]],
    [{ busy: true, eligible: true }, "WORKER_BUSY", ["reconcile"]],
  ]) {
    const f = fixture(options);
    assert.deepEqual(await superviseHostedWindow(f.input), { code });
    assert.deepEqual(f.calls, calls);
  }
});

test("an existing funded job and fresh eligible work both use one exact callback", async () => {
  for (const [options, calls] of [
    [{ funded: "456" }, ["reconcile", "approve 456"]],
    [{ eligible: true }, ["reconcile", "eligible", "sponsor", "approve 123"]],
  ]) {
    const f = fixture(options);
    assert.deepEqual(await superviseHostedWindow(f.input), { code: "SUPERVISION_APPROVED" });
    assert.deepEqual(f.calls, calls);
  }
});

test("a verified unarmed triage can use a funded wake without opening another ticket slot", async () => {
  const f = fixture({ eligible: true });
  const view = await f.input.snapshot();
  view.state.stageIntent = { phase: "triage", lifecycleId: "admitted-ticket", grantId: "original-grant" };
  f.input.recoverable = async snapshot => snapshot.state.stageIntent === view.state.stageIntent;
  assert.deepEqual(await superviseHostedWindow(f.input), { code: "SUPERVISION_APPROVED" });
  assert.deepEqual(f.calls, ["reconcile", "eligible", "sponsor", "approve 123"]);
  assert.equal(view.state.stageIntent.grantId, "original-grant");
});

test("an unverified unarmed or armed intent continues to hold ordinary admission", async () => {
  for (const dispatch of [undefined, { nonce: "already-armed" }]) {
    const f = fixture({ eligible: true });
    const view = await f.input.snapshot();
    view.state.stageIntent = { phase: "triage", lifecycleId: "admitted-ticket", grantId: "original-grant" };
    if (dispatch) view.state.stageIntent.dispatch = dispatch;
    f.input.recoverable = async () => false;
    assert.deepEqual(await superviseHostedWindow(f.input), { code: "WORKER_BUSY" });
    assert.deepEqual(f.calls, ["reconcile"]);
  }
});

test("scoped recovery authorizes only the original model-free pair on the current protected head", async () => {
  const head = "a".repeat(40);
  const now = Date.parse("2026-12-10T14:55:00.000Z");
  const deadline = now + 60 * 60 * 1000;
  const staged = { successor: 373, successorCriteriaHash: "b".repeat(64), expiresAt: new Date(deadline).toISOString() };
  const intent = { phase: "triage", lifecycleId: "admitted-ticket", grantId: "original-grant" };
  const stage = { phase: "triage", status: "reserved", run: null, identity: {
    requestKey: intent.grantId, head, workflowSha: head, workflowPath: STAGE_WORKFLOW,
  } };
  const receive = receiverIdentity(stage.identity);
  const completion = { phase: "completion", status: "reserved", run: null, identity: receive };
  const entry = { lifecycleId: intent.lifecycleId, stageGrantId: intent.grantId, grantId: receive.requestKey,
    dispatch: null };
  const lifecycle = { id: intent.lifecycleId, kind: "ticket", issue: 373, sourceKey: "issue:373", head, phase: "triage",
    status: "queued", criteriaHash: staged.successorCriteriaHash, nextEligibleAt: null, runnerBudget: {
      grants: { [intent.grantId]: stage, [receive.requestKey]: completion },
      profile: { jobs: {
        triage: [{ key: "triage", timeoutMinutes: 24, cleanupMs: CLEANUP_MS, recordsTokens: false }],
        completion: [{ key: "complete", timeoutMinutes: TIMEOUT_MINUTES, cleanupMs: CLEANUP_MS, recordsTokens: false }],
      } },
    } };
  const input = { head, now, costDeadline: deadline, staged, view: { legacy: false, state: {
    stopped: false, stageIntent: intent, activeTickets: {}, meteredCompletion: entry,
    sources: { [lifecycle.sourceKey]: lifecycle.id },
  } } };
  const check = ({ settings = input, ticket = lifecycle } = {}) => recoverableScopedTriage({
    ...settings, store: { load: async () => ({ lifecycle: ticket }) },
  });
  assert.equal(await check(), true);
  for (const change of [
    { stopped: true },
    { stageIntent: { ...intent, dispatch: { nonce: "already-armed" } } },
    { activeTickets: { other: {} } },
    { meteredCompletion: null },
    { meteredCompletion: { ...entry, dispatch: { nonce: "already-armed" } } },
    { meteredCompletion: { ...entry, grantId: "another-grant" } },
    { meteredCompletion: { ...entry, attempt: 2 } },
    { sources: { "issue:373": "other" } },
  ]) assert.equal(await check({ settings: { ...input, view: { state: { ...input.view.state, ...change } } } }), false);
  for (const change of [
    { head: "c".repeat(40) }, { costDeadline: now + CLEANUP_MS }, { staged: null },
    { staged: { ...staged, expiresAt: new Date(now).toISOString() } },
  ]) assert.equal(await check({ settings: { ...input, ...change } }), false);
  for (const change of [
    { criteriaHash: "d".repeat(64) }, { status: "running" }, { nextEligibleAt: new Date(now + 1000).toISOString() },
  ]) assert.equal(await check({ ticket: { ...lifecycle, ...change } }), false);
  for (const grant of [undefined, { ...completion, run: { runId: "123" } },
    { ...completion, identity: { ...receive, workflowSha: "c".repeat(40) } }]) {
    const grants = { [intent.grantId]: stage, ...(grant ? { [receive.requestKey]: grant } : {}) };
    assert.equal(await check({ ticket: { ...lifecycle, runnerBudget: { ...lifecycle.runnerBudget, grants } } }), false);
  }
});

test("an uncertain dispatch is looked up once without a second send", async () => {
  const f = fixture({ eligible: true });
  f.input.sponsor = async () => { f.calls.push("sponsor"); return { ok: false, reason: "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED" }; };
  f.input.waitForFunded = async () => { f.calls.push("provider lookup"); return null; };
  assert.deepEqual(await superviseHostedWindow(f.input), { code: "HOLD_SUPERVISION_DISPATCH_UNCONFIRMED" });
  assert.deepEqual(f.calls, ["reconcile", "eligible", "sponsor", "provider lookup"]);
});

test("a closing funding window bars new work", async () => {
  const f = fixture({ eligible: true });
  f.input.current = () => false;
  assert.deepEqual(await superviseHostedWindow(f.input), { code: "HOLD_SUPERVISION_WINDOW" });
  assert.deepEqual(f.calls, ["reconcile"]);
});

test("queue lookup cannot allocate a runner after the funding window closes", async () => {
  const f = fixture({ eligible: true });
  let open = true;
  f.input.current = () => open;
  f.input.eligible = async () => { f.calls.push("eligible"); open = false; return true; };
  assert.deepEqual(await superviseHostedWindow(f.input), { code: "HOLD_SUPERVISION_WINDOW" });
  assert.deepEqual(f.calls, ["reconcile", "eligible"]);
});

test("the funded listener matches GitHub's displayed timer and nonce, not the static workflow name", () => {
  const stamp = { tick: 1796391180000, nonce: "a".repeat(64) };
  const title = "Funded supervision / " + stamp.tick + " " + stamp.nonce;
  assert.deepEqual(waitingForStamp([
    { id: 11, name: "Factory funded supervision", display_title: title, status: "waiting" },
    { id: 12, name: title, display_title: "Different nonce", status: "waiting" },
    { id: 13, name: "Factory funded supervision", display_title: title, status: "completed" },
  ], stamp).map(item => item.id), [11]);
});

test("the GitHub clock uses an explicit no-Cloudflare cost policy", () => {
  const host = {
    binding: { id: 29420937835, ruleId: 75069188, branchPolicyId: 69337816,
      workflowBlob: "4b3e163eacc60162251a066acf58b1dbcd7d1c41" },
    sponsorPrivateKey: "fixture",
    quotaPrivateKey: "fixture",
    policy: { controls: { cloudflare: { status: "not-used" } } },
  };
  assert.equal(typeof createHostedSupervisor(host), "function");
  assert.throws(() => createHostedSupervisor({ ...host, policy: {} }));
  assert.throws(() => createHostedSupervisor({ ...host, policy: { controls: { cloudflare: { status: "verified" } } } }));
});
