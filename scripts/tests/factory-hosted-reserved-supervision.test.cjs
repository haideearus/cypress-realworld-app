const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHostedSupervisor, superviseHostedWindow, waitingForStamp } = require("../factory/hosted-reserved-supervision.cjs");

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
