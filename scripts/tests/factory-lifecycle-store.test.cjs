const test = require("node:test");
const assert = require("node:assert/strict");
const f = require("./helpers/lifecycle-fixture.cjs");
const { ROOT, Ledger } = require("../factory/github.cjs");
const policy = require("../factory/policy.cjs");
function modules() {
  return {
    ...require("../factory/lifecycle-contract.cjs"),
    ...require("../factory/lifecycle-store.cjs"),
  };
}
test("parent_tree_files_survive: index, unrelated payloads and mutation receipts share one commit", async () => {
  const { store, api } = await f.setup();
  const first = await f.admit(store);
  const oldTree = api.objects.get(api.objects.get(first.ref).tree).tree;
  const recordBlob = oldTree.find((x) => x.path === `lifecycles/${first.lifecycle.id}.json`).sha;
  const second = await f.admit(store, f.lifecycle("issue:11"), "admit-11");
  const tree = api.objects.get(api.objects.get(second.ref).tree).tree;
  assert.equal(
    tree.find((x) => x.path === `lifecycles/${first.lifecycle.id}.json`).sha,
    recordBlob
  );
  assert.ok(tree.some((x) => x.path.startsWith("mutations/")));
  assert.equal((await store.read()).state.sources["issue:10"], first.lifecycle.id);
  assert.deepEqual((await store.load(first.lifecycle.id)).lifecycle, first.lifecycle);
});
test("concurrent_grants_have_one_winner and conflict leaves no active orphan", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  const b = await f.admit(store, f.lifecycle("issue:11"), "admit-11");
  const expectedRef = b.ref;
  const outcomes = await Promise.allSettled(
    [a, b].map(({ lifecycle }, i) =>
      store.mutateLifecycle(
        { expectedRef, id: lifecycle.id, mutationId: `reserve-${i}` },
        ({ state, lifecycle }) => {
          assert.equal(Object.keys(state.activeTickets).length, 0);
          lifecycle.status = "running";
          lifecycle.reserved.inputTokens = 5;
          return {
            lifecycle,
            stopped: false,
            activeTickets: {
              [lifecycle.id]: {
                lifecycleId: lifecycle.id,
                grantId: `grant-${i}`,
                runId: String(100 + i),
                runAttempt: 1,
              },
            },
          };
        }
      )
    )
  );
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(outcomes.find((x) => x.status === "rejected").reason.code, /REF_CONFLICT/);
  const state = (await store.read()).state;
  assert.equal(Object.keys(state.activeTickets).length, 1);
  for (const id of Object.keys(state.lifecycleIndex))
    assert.equal(
      (await store.load(id)).lifecycle.status === "running",
      Object.hasOwn(state.activeTickets, id)
    );
});
test("same_mutation_is_idempotent, even with stale expected ref and after an unknown write acknowledgement", async () => {
  const { store, api } = await f.setup();
  const a = await f.admit(store);
  let calls = 0;
  const original = api.request.bind(api);
  let loseAck = true;
  api.request = async (...args) => {
    const result = await original(...args);
    if (loseAck && args[0] === "PATCH") {
      loseAck = false;
      throw Error("lost acknowledgement");
    }
    return result;
  };
  const fn = ({ lifecycle }) => {
    calls++;
    lifecycle.consumed.inputTokens = 7;
    return { lifecycle };
  };
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "consume-once" },
      fn
    ),
    /acknowledgement/
  );
  const replay = await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "consume-once" },
    fn
  );
  assert.equal(calls, 1);
  assert.equal(replay.replayed, true);
  assert.equal(replay.lifecycle.consumed.inputTokens, 7);
  await assert.rejects(
    store.mutateLifecycle({ id: f.lifecycle("issue:99").id, mutationId: "consume-once" }, fn),
    /identity/
  );
});
test("issue_edit_does_not_refill: edits, reopen and same-scope recreated reports retain one root", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  const changed = await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "usage" },
    ({ lifecycle }) => {
      lifecycle.consumed = f.resources(3);
      return { lifecycle };
    }
  );
  const edit = await f.admit(store, f.lifecycle("issue:10", f.hash("edited criteria")), "edit-10");
  assert.equal(edit.lifecycle.id, a.lifecycle.id);
  assert.equal(edit.amendmentRequired, true);
  assert.deepEqual(edit.lifecycle.consumed, changed.lifecycle.consumed);
  assert.equal(edit.lifecycle.criteriaHash, a.lifecycle.criteriaHash);
  assert.equal(edit.lifecycle.amendments.length, 1);
  const linked = await f.admit(store, f.lifecycle("issue:77"), "link-77", [a.lifecycle.id]);
  assert.equal(linked.lifecycle.id, a.lifecycle.id);
  assert.deepEqual(linked.lifecycle.consumed, changed.lifecycle.consumed);
  assert.equal((await store.read()).state.sources["issue:77"], a.lifecycle.id);
  const reopened = await f.admit(store, f.lifecycle("issue:77"), "reopen-77");
  assert.equal(reopened.lifecycle.id, a.lifecycle.id);
  await assert.rejects(
    f.admit(store, f.lifecycle("issue:78", f.hash("different scope")), "bad-link", [
      a.lifecycle.id,
    ]),
    /SCOPE/
  );
});
test("old_reader_rejects_v3 while the new reader dual-reads legacy", async () => {
  const { store, api } = await f.setup();
  const state = (await store.read()).state;
  assert.throws(() => policy.validateState(state), /ledger|version|schema/i);
  assert.throws(() => require("../factory/active-tickets.cjs").activeEntries(state), /version/i);
  await assert.rejects(new Ledger(api).read(), /ledger|version|schema/i);
  const legacy = await f.seed();
  const read = await new (modules().LifecycleStore)(legacy.api).read();
  assert.equal(read.legacy, true);
  assert.equal(read.state.version, 1);
});
test("schema 3 writes are disabled by default and mutation cannot replace identity or erase usage", async () => {
  const { store, api } = await f.setup();
  const a = await f.admit(store);
  await assert.rejects(
    new (modules().LifecycleStore)(api).admit({
      lifecycle: f.lifecycle("issue:20"),
      mutationId: "disabled",
    }),
    /DISABLED/
  );
  for (const [key, value] of [
    ["criteriaHash", f.hash("other")],
    ["approved", f.resources(1000)],
    ["sourceKey", "issue:999"],
  ]) {
    await assert.rejects(
      store.mutateLifecycle(
        { expectedRef: a.ref, id: a.lifecycle.id, mutationId: `bad-${key}` },
        ({ lifecycle }) => ({ lifecycle: { ...lifecycle, [key]: value } })
      ),
      /immutable|policy/i
    );
  }
  const used = await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "used" },
    ({ lifecycle }) => {
      lifecycle.consumed.inputTokens = 9;
      return { lifecycle };
    }
  );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: used.ref, id: a.lifecycle.id, mutationId: "erase" },
      ({ lifecycle }) => {
        lifecycle.consumed.inputTokens = 0;
        return { lifecycle };
      }
    ),
    /decrease/
  );
});
test("safe identifiers, integer resources, aggregate bounds and one slot fail closed", async () => {
  const { validateLifecycle, validateLedgerV3, resolveRoot } = modules();
  for (const value of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1, "2"]) {
    const r = f.lifecycle();
    r.consumed.runnerMs = value;
    assert.throws(() => validateLifecycle(r), /resource/);
  }
  const r = f.lifecycle();
  r.reserved = f.resources(99);
  assert.throws(() => validateLifecycle(r), /resource/);
  for (const sourceKey of [
    "../issue:1",
    "issue:01",
    "plan:2026-11-24",
    "release:abc",
    "discover:bad",
  ])
    assert.throws(
      () => resolveRoot({ sourceKey, criteriaHash: f.hash("c"), relatedRoots: [] }),
      /source/
    );
  const { store } = await f.setup();
  const a = await f.admit(store);
  const b = await f.admit(store, f.lifecycle("issue:11"), "b");
  const state = (await store.read()).state;
  state.stopped = false;
  state.activeTickets = Object.fromEntries(
    [a, b].map((x, i) => [
      x.lifecycle.id,
      { lifecycleId: x.lifecycle.id, grantId: `g-${i}`, runId: String(i + 1), runAttempt: 1 },
    ])
  );
  assert.throws(() => validateLedgerV3(state), /slot/);
});
test("corrupt referenced payload or mutation receipt is refused and callbacks cannot alter indices", async () => {
  const { store, api } = await f.setup();
  const a = await f.admit(store);
  const state = (await store.read()).state;
  const tree = api.objects.get(api.objects.get(a.ref).tree);
  const blob = api.objects.get(
    tree.tree.find((x) => x.path === state.lifecycleIndex[a.lifecycle.id].path).sha
  );
  const original = blob.content;
  blob.content = Buffer.from(JSON.stringify({ ...a.lifecycle, consumed: f.resources(4) })).toString(
    "base64"
  );
  await assert.rejects(store.load(a.lifecycle.id), /digest/);
  blob.content = original;
  await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "isolated" },
    ({ state, lifecycle }) => {
      state.sources["issue:999"] = lifecycle.id;
      return { lifecycle };
    }
  );
  assert.equal((await store.read()).state.sources["issue:999"], undefined);
});

test("edited linked issue remains an amendment of its original accepted scope", async () => {
  const { store } = await f.setup();
  const first = await f.admit(store);
  await f.admit(store, f.lifecycle("issue:77"), "link-alias", [first.lifecycle.id]);
  const edit = await f.admit(
    store,
    f.lifecycle("issue:77", f.hash("edited linked report")),
    "edit-alias"
  );
  assert.equal(edit.lifecycle.id, first.lifecycle.id);
  assert.equal(edit.amendmentRequired, true);
  assert.equal(edit.lifecycle.amendments.length, 1);
});
test("reusing admission mutation with changed intent is rejected rather than masking a new request", async () => {
  const { store } = await f.setup();
  await f.admit(store);
  await assert.rejects(
    f.admit(store, f.lifecycle("issue:10", f.hash("different intent")), "admit-10"),
    /identity/
  );
});
test("a mutation cannot release another running lifecycle while claiming its slot", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  const b = await f.admit(store, f.lifecycle("issue:11"), "admit-b");
  const active = await store.mutateLifecycle(
    { expectedRef: b.ref, id: a.lifecycle.id, mutationId: "claim-a" },
    ({ lifecycle }) => {
      lifecycle.status = "running";
      return {
        lifecycle,
        stopped: false,
        activeTickets: {
          [lifecycle.id]: { lifecycleId: lifecycle.id, grantId: "ga", runId: "100", runAttempt: 1 },
        },
      };
    }
  );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: active.ref, id: b.lifecycle.id, mutationId: "steal" },
      ({ lifecycle }) => {
        lifecycle.status = "running";
        return {
          lifecycle,
          activeTickets: {
            [lifecycle.id]: {
              lifecycleId: lifecycle.id,
              grantId: "gb",
              runId: "101",
              runAttempt: 1,
            },
          },
        };
      }
    ),
    /another lifecycle/
  );
});

test("review: same-root worker ownership cannot change run, attempt or grant before release", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  const owner = { lifecycleId: a.lifecycle.id, grantId: "ga", runId: "10", runAttempt: 1 };
  const claimed = await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "owner-a" },
    ({ lifecycle }) => {
      lifecycle.status = "running";
      return { lifecycle, stopped: false, activeTickets: { [lifecycle.id]: owner } };
    }
  );
  for (const changed of [{ runId: "11" }, { runAttempt: 2 }, { grantId: "gb" }]) {
    await assert.rejects(
      store.mutateLifecycle(
        {
          expectedRef: claimed.ref,
          id: a.lifecycle.id,
          mutationId: `replace-${Object.keys(changed)[0]}`,
        },
        ({ lifecycle }) => ({
          lifecycle,
          activeTickets: { [lifecycle.id]: { ...owner, ...changed } },
        })
      ),
      /owner|release/
    );
    assert.equal((await store.read()).ref, claimed.ref);
  }
});
test("review: durable stop retains the running owner, then refuses new acquisition while stopped", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  const owner = { lifecycleId: a.lifecycle.id, grantId: "ga", runId: "10", runAttempt: 1 };
  const claimed = await store.mutateLifecycle(
    { expectedRef: a.ref, id: a.lifecycle.id, mutationId: "claim-before-stop" },
    ({ lifecycle }) => {
      lifecycle.status = "running";
      return { lifecycle, stopped: false, activeTickets: { [lifecycle.id]: owner } };
    }
  );
  const stopped = await store.mutateLifecycle(
    { expectedRef: claimed.ref, id: a.lifecycle.id, mutationId: "durable-stop" },
    ({ lifecycle }) => ({ lifecycle, stopped: true })
  );
  assert.equal((await store.read()).state.stopped, true);
  assert.deepEqual((await store.read()).state.activeTickets[a.lifecycle.id], owner);
  const released = await store.mutateLifecycle(
    { expectedRef: stopped.ref, id: a.lifecycle.id, mutationId: "terminal-release" },
    ({ lifecycle }) => {
      lifecycle.status = "stopped";
      return { lifecycle, activeTickets: {} };
    }
  );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: released.ref, id: a.lifecycle.id, mutationId: "acquire-after-stop" },
      ({ lifecycle }) => {
        lifecycle.status = "running";
        return { lifecycle, activeTickets: { [lifecycle.id]: owner } };
      }
    ),
    /Stopped/
  );
  assert.equal((await store.read()).ref, released.ref);
});
test("review: public writer refuses array identifiers and malformed receipts before committing", async () => {
  const { store } = await f.setup();
  const a = await f.admit(store);
  for (const [key, value] of [
    ["head", ["b".repeat(40)]],
    ["criteriaHash", [f.hash("criteria")]],
    ["policyId", [f.hash("policy")]],
  ]) {
    await assert.rejects(
      f.admit(store, { ...f.lifecycle("issue:30"), [key]: value }, `malformed-${key}`),
      /Invalid/
    );
  }
  for (const changed of [{ runId: ["12"] }, { grantId: ["gc"] }])
    await assert.rejects(
      store.mutateLifecycle(
        { expectedRef: a.ref, id: a.lifecycle.id, mutationId: `array-${Object.keys(changed)[0]}` },
        ({ lifecycle }) => {
          lifecycle.status = "running";
          return {
            lifecycle,
            stopped: false,
            activeTickets: {
              [lifecycle.id]: {
                lifecycleId: lifecycle.id,
                grantId: "g",
                runId: "12",
                runAttempt: 1,
                ...changed,
              },
            },
          };
        }
      ),
      /identity/
    );
  await assert.rejects(
    store.mutateLifecycle(
      { expectedRef: a.ref, id: a.lifecycle.id, mutationId: ["array-mutation"] },
      ({ lifecycle }) => ({ lifecycle })
    ),
    /identity/
  );
  assert.equal((await store.read()).ref, a.ref);
});

test("generic mutations cannot create a review-retry receipt or release a stopped review", async () => {
  const { store } = await f.setup();
  const stopped = { ...f.lifecycle(), phase: "review", status: "held-evidence", reason: "OWNER_STOP" };
  const { ref, lifecycle } = await f.admit(store, stopped);
  const scope = { expectedRef: ref, id: lifecycle.id };
  await assert.rejects(() => store.mutateLifecycle({
    ...scope, mutationId: "review-retry:" + "0".repeat(64),
  }, ({ lifecycle }) => ({ lifecycle })), /protected retry evidence/);
  await assert.rejects(() => store.mutateLifecycle({
    ...scope, mutationId: "queue-stopped-review",
  }, ({ lifecycle }) => ({ lifecycle: { ...lifecycle, status: "queued", reason: null } })), /protected retry evidence/);
  assert.equal((await store.read()).ref, ref);
});
