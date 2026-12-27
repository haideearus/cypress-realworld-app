const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { testFile, sourceFile } = require("../factory/qualification-exercise.cjs");
const clean = async () => ({ clean: true });
const before = "import { test, expect } from \"vitest\";\nimport {\n  padAmountWithZeros,\n  amountToSliderValue,\n  amountRangeValueText,\n} from \"../transactionUtils\";\n\ntest(\"padAmountWithZeros(amountToSliderValue(cents)) === cents for 0..100000\", () => {\n  for (let cents = 0; cents <= 100000; cents++) {\n    if (padAmountWithZeros(amountToSliderValue(cents)) !== cents) {\n      throw new Error(`Mismatch at cents=${cents}`);\n    }\n  }\n  expect(true).toBe(true);\n});\n\ntest(\"2007 stays 2007\", () => {\n  expect(padAmountWithZeros(amountToSliderValue(2007))).toBe(2007);\n});\n\ntest(\"amountRangeValueText for 2007\", () => {\n  expect(amountRangeValueText(amountToSliderValue(2007))).toBe(\"$20.07\");\n});\n\ntest(\"padAmountWithZeros(1) is 1000\", () => {\n  expect(padAmountWithZeros(1)).toBe(1000);\n});\n\ntest(\"padAmountWithZeros(1.0001) is 1001\", () => {\n  expect(padAmountWithZeros(1.0001)).toBe(1001);\n});\n";
const file = (content, path = testFile) => ({ mode: "100644", content, path });
const gitBlob = text => crypto.createHash("sha1")
  .update("blob " + Buffer.byteLength(text) + "\0" + text).digest("hex");
const format = (...args) => require("../factory/publication-format.cjs").formatFiles(...args);

test("the test rejected by #425 becomes the exact preflighted Prettier output before restoration", async () => {
  const submitted = Object.freeze(file(before));
  const scans = [];
  assert.equal(gitBlob(before), "073700f8ce88cb96fc901990d9921408c5d721f5");
  const [test] = await format([submitted], async files => { scans.push(files.map(x => x.content)); return { clean: true }; });
  assert.equal(test.path, testFile);
  assert.equal(test.mode, submitted.mode);
  assert.equal(gitBlob(test.content), "2b049819502e39e065071a842388bdbd973de326");
  assert.deepEqual(scans, [[before], [test.content]]);
  assert.equal(submitted.content, before);
  assert.deepEqual(await format([test], clean), [test]);
});

test("format the returned bundle without executing proposed code, modifying other files or un-deleting files", async () => {
  const js = file("throw Error('must never execute')", "src/a.js");
  const ts = file("const a:number=1", sourceFile);
  const tsx = file("export const Demo = () => <div/>", "src/a.tsx");
  const remove = { path: "src/removed.ts", deleted: true };
  const doc = file("manual formatting", "docs/note.md");
  const output = await format([js, ts, tsx, remove, doc], clean);
  assert.deepEqual(output, [
    file('throw Error("must never execute");\n', js.path), file("const a: number = 1;\n", sourceFile),
    file("export const Demo = () => <div />;\n", tsx.path), remove, doc,
  ]);
  assert.equal(ts.content, "const a:number=1");
});

test("reject malformed, rejected or aborted input without disclosing source", async () => {
  const rejected = err => err.message === "HOLD_PUBLICATION_FORMAT";
  await assert.rejects(format([file("const privateTest = {")], clean), rejected);
  for (const fail of [1, 2]) {
    let count = 0;
    await assert.rejects(format([file(before)], async () => ({ clean: ++count !== fail })), rejected);
    assert.equal(count, fail);
  }
  await assert.rejects(format([file(before)], async () => { throw Error("do not reveal source"); }), rejected);
  await assert.rejects(format([file(before)], clean, AbortSignal.abort()), rejected);
  await assert.rejects(format([file(" ".repeat(500001))], clean), rejected);
});

test("hosted qualification checks the precise runtime lock before installing the formatter", () => {
  const script = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../runtime-qualification/hosted.sh"), "utf8");
  const pin = require("../factory/runtime-authority.cjs").sdkLockDigest();
  const actual = script.match(/'([a-f0-9]{64})'\s*\\\s*"\$tools\/package-lock\.json" \| sha256sum --check --status/);
  assert.equal(actual?.[1], pin);
  assert.ok(actual.index < script.indexOf("npm ci --ignore-scripts"));
});

test("in a pristine runner the seven model-free suites get only the isolated pinned runtime install", () => {
  const script = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../runtime-qualification/hosted.sh"), "utf8");
  const start = script.indexOf("npm ci --ignore-scripts");
  const tests = script.indexOf('"$node_bin" --test');
  const tree = script.indexOf('git archive --format=tar HEAD | tar -xf - -C "$root/tests"');
  const copy = script.indexOf('cp -a -- "$tools/node_modules/prettier" scripts/factory/runtime-tools/node_modules/');
  assert.ok(start > 0 && start < tree && tree < copy && copy < tests);
  assert.ok(script.indexOf("scripts/tests/factory-ticket-code.test.cjs") > tests);
  assert.ok(script.indexOf('"$scripts/sdk-child.cjs"') > tests);
});
