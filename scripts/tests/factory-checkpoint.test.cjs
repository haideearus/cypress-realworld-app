const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const f = require("./helpers/runtime-fixture.cjs");
function setup(t, scan = async () => ({ clean: true })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-checkpoint-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    store: require("../factory/checkpoint.cjs").createCheckpointStore({
      directory: dir,
      scan,
      toolPolicy: f.toolPolicy("code"),
    }),
  };
}
function input() {
  return {
    grant: f.grant(),
    base: "a".repeat(40),
    head: "b".repeat(40),
    patch: [
      { path: "src/checkpoint-fixture.ts", mode: "100644", content: "export const value = 2;\n" },
    ],
    testEvidence: [
      { kind: "unit", red: "failed", green: "passed", sourceDigest: f.hash("test proof") },
    ],
    results: { status: "incomplete" },
  };
}
test("the current capped code role saves progress for the same grant without reissuing its allowance", async (t) => {
  const { store } = setup(t);
  const source = input();
  source.head = source.base;
  source.grant.claudeUsageMicroUsd = 1200000;
  const before = structuredClone(source);
  const proof = await store.saveCheckpointEvidence(source);
  const saved = require("../factory/checkpoint.cjs").readSavedCheckpoint(proof);
  assert.deepEqual(source, before);
  assert.equal(saved.claudeUsageMicroUsd, source.grant.claudeUsageMicroUsd);
  assert.equal(saved.ref.grantId, source.grant.id);
  assert.equal(saved.ref.lifecycleId, source.grant.lifecycleId);
  const payload = JSON.parse(fs.readFileSync(store.pathFor(saved.ref.digest), "utf8"));
  assert.equal(Object.hasOwn(payload, "claudeUsageMicroUsd"), false);
  let applied;
  const restored = await store.restoreCheckpoint({
    ref: saved.ref,
    expected: saved.ref,
    cleanCheckout: {
      base: source.base,
      clean: true,
      async apply(patch) {
        applied = patch;
      },
    },
  });
  assert.equal(restored.ok, true);
  assert.deepEqual(applied, source.patch);
});

test("checkpoint grants reject invalid caps, policy IDs and extra fields before storing any patch", async (t) => {
  const { dir, store } = setup(t);
  const source = input();
  const bad = [0, -1, 1500001, 0.1, true, "300000", Infinity, undefined, null];
  for (const change of [
    ...bad.map((claudeUsageMicroUsd) => ({ claudeUsageMicroUsd })),
    { policyId: "unbound" },
    { claudeUsageMicroUsd: 300000, resetAllowance: true },
    { claudeUsageMicroUsd: 300000, role: "review" },
  ]) {
    await assert.rejects(
      store.saveCheckpoint({ ...source, grant: { ...source.grant, ...change } }),
      /Invalid checkpoint grant authority/
    );
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("checkpoint_wrong_base_or_digest_rejected before any patch is applied", async (t) => {
  const { store } = setup(t);
  const source = input(),
    ref = await store.saveCheckpoint(source);
  let applied = 0;
  const cleanCheckout = {
    clean: true,
    base: source.base,
    apply: async () => {
      applied++;
    },
  };
  assert.equal(
    (
      await store.restoreCheckpoint({
        ref,
        expected: { ...ref, base: "c".repeat(40) },
        cleanCheckout,
      })
    ).ok,
    false
  );
  assert.equal(
    (
      await store.restoreCheckpoint({
        ref: { ...ref, digest: "c".repeat(64) },
        expected: ref,
        cleanCheckout,
      })
    ).ok,
    false
  );
  assert.equal(applied, 0);
});
test("scanned exact-base checkpoint restores on a clean fresh runner without a coder session", async (t) => {
  let scans = 0;
  const { store } = setup(t, async () => {
    scans++;
    return { clean: true };
  });
  const source = input(),
    ref = await store.saveCheckpoint(source);
  let restored;
  const second = require("../factory/checkpoint.cjs").createCheckpointStore({
    directory: path.dirname(store.pathFor(ref.digest)),
    toolPolicy: f.toolPolicy("code"),
    scan: async () => ({ clean: true }),
  });
  const result = await second.restoreCheckpoint({
    ref,
    expected: ref,
    cleanCheckout: {
      base: source.base,
      clean: true,
      apply: async (patch) => {
        restored = patch;
      },
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(restored, source.patch);
  assert.equal(result.resumeSessionId, undefined);
  assert.equal(scans, 1);
});
test("secret-bearing or raw prompt metadata and dirty checkout never become a trusted checkpoint", async (t) => {
  const { store } = setup(t);
  const source = input();
  await assert.rejects(
    store.saveCheckpoint({
      ...source,
      results: { status: "incomplete", prompt: "private prompt" },
    }),
    /checkpoint|result/
  );
  await assert.rejects(
    store.saveCheckpoint({
      ...source,
      patch: [{ ...source.patch[0], content: "const key='ghp_" + "x".repeat(30) + "';" }],
    }),
    /secret/i
  );
  const ref = await store.saveCheckpoint(source);
  let calls = 0;
  assert.equal(
    (
      await store.restoreCheckpoint({
        ref,
        expected: ref,
        cleanCheckout: {
          base: source.base,
          clean: false,
          apply: async () => {
            calls++;
          },
        },
      })
    ).ok,
    false
  );
  assert.equal(calls, 0);
});
test("failed scanner and tampered retained payload remain held", async (t) => {
  const { dir, store } = setup(t);
  const ref = await store.saveCheckpoint(input());
  const text = fs.readFileSync(store.pathFor(ref.digest), "utf8");
  fs.writeFileSync(store.pathFor(ref.digest), text.replace("value = 2", "value = 9"));
  assert.equal(
    (
      await store.restoreCheckpoint({
        ref,
        expected: ref,
        cleanCheckout: {
          base: ref.base,
          clean: true,
          apply: async () => {
            assert.fail("tampered checkpoint applied");
          },
        },
      })
    ).ok,
    false
  );
  const denied = require("../factory/checkpoint.cjs").createCheckpointStore({
    directory: dir,
    toolPolicy: f.toolPolicy("code"),
    scan: async () => ({ clean: false }),
  });
  await assert.rejects(denied.saveCheckpoint(input()), /scan/i);
});

test("the scanner cannot retarget a previously validated checkpoint base", async (t) => {
  let duringRestore;
  const { store } = setup(t, async () => {
    duringRestore?.();
    return { clean: true };
  });
  const ref = await store.saveCheckpoint(input());
  let applied = false;
  const cleanCheckout = {
    clean: true,
    base: ref.base,
    apply: () => {
      applied = true;
    },
  };
  duringRestore = () => {
    ref.base = "c".repeat(40);
    cleanCheckout.base = ref.base;
  };
  assert.equal(
    (await store.restoreCheckpoint({ ref, expected: { ...ref }, cleanCheckout })).ok,
    false
  );
  assert.equal(applied, false);
});
