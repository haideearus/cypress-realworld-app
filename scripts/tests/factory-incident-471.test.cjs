const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, admit } = require("./helpers/lifecycle-fixture.cjs");
const c = require("../factory/lifecycle-contract.cjs");
const incident = require("../factory/incident-471.cjs");

test("an owner cannot use the #471 fence on another source or a running store", async () => {
  const { store } = await setup();
  const ticket = await admit(store);
  const ref = ticket.ref;
  await assert.rejects(store.quarantine471({ expectedRef: ref }), /quarantine/i);
  assert.equal((await store.read()).ref, ref);
  await assert.rejects(
    store.mutateLifecycle(
      {
        id: ticket.lifecycle.id,
        expectedRef: ref,
        mutationId: incident.mutation,
      },
      ({ lifecycle }) => ({ lifecycle })
    ),
    /quarantine/i
  );
  assert.equal((await store.read()).ref, ref);
});

test("incomplete or nonempty inventories cannot support an owner quarantine", () => {
  const empty = { link: null, value: { total_count: 0, workflow_runs: [] } };
  assert.doesNotThrow(() => incident.assertEmpty(empty));
  for (const data of [
    null,
    {},
    { ...empty, link: "next" },
    { link: null, value: { total_count: 1, workflow_runs: [] } },
    { link: null, value: { total_count: 1, workflow_runs: [{ id: 1 }] } },
    { link: null, value: { total_count: 0, workflow_runs: [{ id: 1 }] } },
  ])
    assert.throws(() => incident.assertEmpty(data));
});

test("an idle Stop is mandatory, including the original unexplained dispatch", () => {
  const idle = {
    preview: true,
    mode: "v3",
    stopped: true,
    unresolvedSquash: 0,
    pendingDispatch: true,
    runIds: [],
    pendingCompletionRecovery: "HOLD_COMPLETION_STOP_RECONCILIATION",
  };
  assert.doesNotThrow(() => incident.assertIdle(idle));
  for (const change of [
    { preview: false },
    { stopped: false },
    { mode: "v2" },
    { unresolvedSquash: 1 },
    { pendingDispatch: false },
    { runIds: [9] },
    { errorCount: 1 },
    { pendingCompletionRecovery: "OTHER" },
  ])
    assert.throws(() => incident.assertIdle({ ...idle, ...change }));
});

test("fence blocks any return of the original role, actor grant, or companion", () => {
  const id = "lc-" + "0".repeat(64),
    source = "issue:471";
  const entry = {
    lifecycleId: id,
    operation: "update",
    path: "mutations/" + c.hash(incident.mutation) + ".json",
    digest: "5".repeat(64),
  };
  const prior = {
    activeTickets: {},
    sources: { [source]: id },
    lifecycleIndex: { [id]: { path: "lifecycles/" + id + ".json", digest: incident.sealed } },
    mutations: { [incident.mutation]: entry },
  };
  const next = structuredClone(prior);
  next.stopped = false;
  assert.doesNotThrow(() => incident.protect(prior, next, {}));
  for (const k of [
    (v) => {
      delete v.mutations[incident.mutation];
    },
    (v) => {
      v.mutations[incident.mutation].digest = "8".repeat(64);
    },
    (v) => {
      v.activeTickets[id] = { lifecycleId: id };
    },
    (v) => {
      v.stageIntent = { lifecycleId: id };
    },
    (v) => {
      v.meteredCompletion = { lifecycleId: id };
    },
    (v) => {
      v.sources[source] = "other";
    },
    (v) => {
      v.lifecycleIndex[id].digest = "7".repeat(64);
    },
  ]) {
    const dirty = structuredClone(next);
    k(dirty);
    assert.throws(() => incident.protect(prior, dirty, {}));
  }
  for (const name of [entry.path, next.lifecycleIndex[id].path])
    assert.throws(() => incident.protect(prior, next, { [name]: "tampered" }));
});

test("control checks cover every page, detect changes, and reject partial inventories", async () => {
  const { ROOT } = require("../factory/github.cjs");
  const rows = Array.from({ length: 44 }, (_, i) => ({ name: "FLAG_" + i, value: "false" }));
  const read = (adjust) =>
    incident.readFlags({
      async readPage(path) {
        const first = path === ROOT + "/actions/variables?per_page=30&page=1";
        if (!first) assert.equal(path, ROOT + "/actions/variables?per_page=30&page=2");
        const data = {
          link: first ? '<next>; rel="next"' : '<prior>; rel="prev"',
          value: {
            total_count: rows.length,
            variables: first ? rows.slice(0, 30) : rows.slice(30),
          },
        };
        adjust(data, first);
        return data;
      },
    });
  assert.equal((await read(() => {})).FLAG_43, "false");
  await assert.rejects(
    read((x, first) => {
      if (!first) x.value.total_count++;
    })
  );
  await assert.rejects(
    read((x, first) => {
      if (first) x.link = null;
    })
  );
  await assert.rejects(
    read((x, first) => {
      if (!first) x.value.variables[0] = rows[0];
    })
  );
  await assert.rejects(
    read((x, first) => {
      if (!first) x.link = '<extra>; rel="next"';
    })
  );
});

test("operator command requires a cleanly specified stopped ref, review, and explicit proof", () => {
  const { parse } = require("../maintenance/quarantine-471.cjs");
  const tail = ["475", "500", "d".repeat(40)];
  const p = parse(["--preview", ...tail]);
  assert.equal(p.execute, false);
  const x = parse(["--execute", ...tail, "1".repeat(64)]);
  assert.equal(x.execute, true);
  for (const args of [
    [],
    tail,
    ["--preview", ...tail, "1".repeat(64)],
    ["--execute", ...tail],
    ["--preview", "474", ...tail.slice(1)],
    ["--execute", ...tail, "Z".repeat(64)],
    ["--preview", "475", "09", tail[2]],
    ["--preview", "475", "4", "d".repeat(39)],
  ])
    assert.throws(() => parse(args));
});
