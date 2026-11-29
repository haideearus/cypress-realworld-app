const LOG_LIMIT = 256 * 1024;
const SMOKE_STEP = "##[group]Run node --test scripts/tests/factory-discovery-image.test.cjs";
const SMOKE_CASE =
  "actual isolated app image starts offline and browser can log in through the unchanged API origin";
const BUILD_COMMAND =
  "corepack enable && corepack prepare yarn@1.22.22 --activate && yarn install --frozen-lockfile --production=false && yarn predev:cognito:ci && yarn test:unit:ci && yarn build:ci && yarn cypress verify && chmod -R a+rX /source /trusted /opt/cypress /opt/corepack";
const BUILD_ERROR =
  'process "/bin/sh -c ' + BUILD_COMMAND + '" did not complete successfully: exit code: 1';
const APP_CASE =
  /^FAIL\s+(?:(?:src|backend)\/|scripts\/(?!factory\/|tests\/))(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx) > \S/;
const TEST_ERROR = /^(?:AssertionError|TypeError|ReferenceError|RangeError|SyntaxError): \S/;
const INFRA_ERROR =
  /\b(?:ECONN\w*|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|fetch failed|timed? ?out)\b/i;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:[.]\d{1,9})?Z /;
const ANSI = /\x1b\[[0-9;]*m/g;

function ordered(lines, predicates) {
  let next = 0;
  for (const line of lines) {
    const expectation = predicates[next];
    if (typeof expectation === "string" ? line === expectation : expectation(line)) {
      if (++next === predicates.length) return true;
    }
  }
  return false;
}

function failedCounts(line, label) {
  const match =
    /^(Test Files|Tests)\s+([1-9]\d{0,5}) failed(?: \| (\d{1,6}) passed)?(?: \| (\d{1,6}) skipped)? \(([1-9]\d{0,5})\)$/.exec(
      line
    );
  return (
    match?.[1] === label &&
    Number(match[2]) + Number(match[3] ?? 0) + Number(match[4] ?? 0) === Number(match[5])
  );
}

function hasAppTestFailure(lines) {
  let appCase = false;
  for (const line of lines) {
    if (/^FAIL\s/.test(line)) {
      appCase = APP_CASE.test(line);
    } else if (line && appCase) {
      if (TEST_ERROR.test(line) && !INFRA_ERROR.test(line)) return true;
      appCase = false;
    }
  }
  return false;
}

// Only recognize the existing Node TAP smoke test's Docker/Vitest failure chain.
// A failing GitHub step title or text emitted elsewhere in the job is insufficient.
// Return no excerpts, since the build and application logs are untrusted data.
function isDiscoveryImageUnitFailure(log) {
  if (typeof log !== "string" || !log || Buffer.byteLength(log) > LOG_LIMIT) return false;
  const lines = log.split(/\r?\n/).map((line) => line.replace(TIMESTAMP, "").replace(ANSI, ""));
  const step = lines.indexOf(SMOKE_STEP);
  const failedCase = "not ok 1 - " + SMOKE_CASE;
  const failed = lines.indexOf(failedCase, step + 1);
  const exit = lines.indexOf("##[error]Process completed with exit code 1.", failed + 1);
  if (
    step < 0 ||
    failed < 0 ||
    exit < 0 ||
    lines.lastIndexOf(SMOKE_STEP) !== step ||
    lines.lastIndexOf(failedCase) !== failed ||
    !lines.slice(step + 1, failed).includes("TAP version 13")
  )
    return false;

  const body = lines.slice(failed + 1, exit);
  const errorStart = body.indexOf("  error: |-");
  const errorEnd = body.indexOf("  code: 'ERR_TEST_FAILURE'");
  if (
    errorStart < 0 ||
    errorEnd <= errorStart ||
    !body[errorStart + 1]?.startsWith("    Discovery baseline build failed; no model may start.") ||
    !ordered(body.slice(errorEnd + 1), [
      "1..1",
      "# tests 1",
      "# pass 0",
      "# fail 1",
      "# cancelled 0",
    ])
  )
    return false;

  const build = body.slice(errorStart + 2, errorEnd);
  const header = /^(    #[1-9]\d{0,2}) \[\d{1,3}\/\d{1,3}\] RUN (.+)$/;
  const stage = build.findIndex((line) => header.exec(line)?.[2] === BUILD_COMMAND);
  if (stage === -1) return false;
  const vertex = header.exec(build[stage])[1] + " ";
  const layerExit = build.indexOf(vertex + "ERROR: " + BUILD_ERROR, stage + 1);
  const dockerExit = "    ERROR: failed to build: failed to solve: " + BUILD_ERROR;
  if (layerExit === -1 || !build.slice(layerExit + 1).includes(dockerExit)) return false;

  const output = build
    .slice(stage + 1, layerExit)
    .filter((line) => line.startsWith(vertex))
    .map((line) => line.slice(vertex.length))
    .map((line) => /^\d+(?:\.\d+)? (.*)$/.exec(line)?.[1].trim())
    .filter((line) => line !== undefined);
  const command = output.indexOf("$ vitest --run");
  const vitest = output.findIndex(
    (line, i) => i > command && /^RUN\s+v\d+\.\d+\.\d+ \/source$/.test(line)
  );
  const summary = output.findIndex((line, i) => i > vitest && failedCounts(line, "Test Files"));
  return (
    command >= 0 &&
    vitest > command &&
    summary > vitest &&
    hasAppTestFailure(output.slice(vitest + 1, summary)) &&
    ordered(output.slice(summary + 1), [
      (line) => failedCounts(line, "Tests"),
      "error Command failed with exit code 1.",
    ])
  );
}

module.exports = { isDiscoveryImageUnitFailure };
