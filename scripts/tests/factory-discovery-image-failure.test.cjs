const { strict: assert } = require("node:assert");
const test = require("node:test");
const { isDiscoveryImageUnitFailure } = require("../factory/discovery-image-failure.cjs");

const { transcript, stamp } = require("./helpers/discovery-image-failure-fixture.cjs");

test("accepts the failing seed-data case inside the verified image build", () => {
  assert.equal(isDiscoveryImageUnitFailure(stamp(transcript)), true);
  const other = transcript.map((line) =>
    line
      .replaceAll("#10", "#27")
      .replaceAll("src/__tests__/generateSeedData.test.ts", "backend/core/payments.test.tsx")
  );
  assert.equal(isDiscoveryImageUnitFailure(stamp(other)), true);
});

test("requires the complete host and image proof in order", () => {
  for (const message of [
    "TAP version 13",
    "not ok 1 - actual isolated app image",
    "Discovery baseline build failed",
    "[6/6] RUN",
    "$ vitest --run",
    "RUN  v3.2.4 /source",
    "should contain a list of transactions",
    "TypeError: Cannot read properties",
    "Test Files  ",
    "Tests  1 failed",
    "110.6 error Command failed",
    "#10 ERROR: process",
    "ERROR: failed to build",
    "code: 'ERR_TEST_FAILURE'",
    "# fail 1",
    "##[error]Process completed with exit code 1.",
  ]) {
    assert.equal(
      isDiscoveryImageUnitFailure(stamp(transcript.filter((s) => !s.includes(message)))),
      false,
      message
    );
  }
  assert.equal(isDiscoveryImageUnitFailure(stamp(transcript.slice(0, 22))), false);
  assert.equal(isDiscoveryImageUnitFailure(stamp([...transcript, ...transcript])), false);
  assert.equal(isDiscoveryImageUnitFailure(""), false);
  assert.equal(isDiscoveryImageUnitFailure(null), false);
});

test("rejects unrelated command, other layer, suite startup and non-app failures", () => {
  for (const replacements of [
    [["yarn test:unit:ci &&", "yarn test:unknown &&"]],
    [["#10 110.5  \x1b[41mFAIL", "#11 110.5  \x1b[41mFAIL"]],
    [["/source", "/root"]],
    [
      [
        " > Seed Database > should contain a list of transactions",
        " [ src/__tests__/generateSeedData.test.ts ]",
      ],
    ],
    [["src/__tests__/generateSeedData.test.ts", "scripts/tests/factory-discovery-image.test.cjs"]],
    [["src/__tests__/generateSeedData.test.ts", "src/../setup.test.ts"]],
    [["src/__tests__/generateSeedData.test.ts", "srcUnrelated.test.ts"]],
    [["TypeError: Cannot read properties of undefined (reading 'id')", "TypeError: fetch failed"]],
    [["TypeError: Cannot read properties of undefined (reading 'id')", "TypeError: ETIMEDOUT"]],
    [["Tests  1 failed | 96 passed | 2 skipped (99)", "Tests  no tests"]],
    [
      [
        "Tests  1 failed | 96 passed | 2 skipped (99)",
        "Tests  1 failed | 97 passed | 2 skipped (99)",
      ],
    ],
    [["Discovery baseline build failed", "Docker daemon could not start"]],
    [["# cancelled 0", "# cancelled 1"]],
  ]) {
    const changed = transcript.map((s) =>
      replacements.reduce((v, [from, to]) => v.replaceAll(from, to), s)
    );
    assert.equal(isDiscoveryImageUnitFailure(stamp(changed)), false, JSON.stringify(replacements));
  }
});
