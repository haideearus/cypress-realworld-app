const build =
  "corepack enable && corepack prepare yarn@1.22.22 --activate && yarn install --frozen-lockfile --production=false && yarn predev:cognito:ci && yarn test:unit:ci && yarn build:ci && yarn cypress verify && chmod -R a+rX /source /trusted /opt/cypress /opt/corepack";
const exit = `process "/bin/sh -c ${build}" did not complete successfully: exit code: 1`;
const stamp = (lines) => lines.map((line) => `2026-11-29T13:10:51.4228150Z ${line}`).join("\r\n");

// Minimal reproduction of the #232 discovery-image job on CI run 46265855255.
const transcript = [
  "##[group]Run node --test scripts/tests/factory-discovery-image.test.cjs",
  "TAP version 13",
  "# Subtest: actual isolated app image starts offline and browser can log in through the unchanged API origin",
  "not ok 1 - actual isolated app image starts offline and browser can log in through the unchanged API origin",
  "  ---",
  "  duration_ms: 141569.347262",
  "  type: 'test'",
  "  location: '/home/runner/work/cypress-realworld-app/cypress-realworld-app/scripts/tests/factory-discovery-image.test.cjs:9:1'",
  "  failureType: 'testCodeFailure'",
  "  error: |-",
  "    Discovery baseline build failed; no model may start. bconf: (This frontend requires a controlling tty.)",
  `    #10 [6/6] RUN ${build}`,
  "    #10 69.07 yarn run v1.22.22",
  "    #10 69.10 $ vitest --run",
  "    #10 69.78  RUN  v3.2.4 /source",
  "    #10 89.85  ❯ src/__tests__/generateSeedData.test.ts (8 tests | 1 failed) 160ms",
  "    #10 110.5  \x1b[41mFAIL\x1b[0m  src/__tests__/generateSeedData.test.ts > Seed Database > should contain a list of transactions",
  "    #10 110.5 TypeError: Cannot read properties of undefined (reading 'id')",
  "    #10 110.5  ❯ scripts/seedDataUtils.ts:484:60",
  "    #10 110.5  Test Files  1 failed | 16 passed (17)",
  "    #10 110.5       Tests  1 failed | 96 passed | 2 skipped (99)",
  "    #10 110.6 error Command failed with exit code 1.",
  `    #10 ERROR: ${exit}`,
  `    ERROR: failed to build: failed to solve: ${exit}`,
  "  code: 'ERR_TEST_FAILURE'",
  "  stack: |-",
  "    buildImage (/home/runner/work/cypress-realworld-app/cypress-realworld-app/scripts/factory/discovery-worker.cjs:127:11)",
  "  ...",
  "1..1",
  "# tests 1",
  "# suites 0",
  "# pass 0",
  "# fail 1",
  "# cancelled 0",
  "# skipped 0",
  "##[error]Process completed with exit code 1.",
];

module.exports = { transcript, stamp };
