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
