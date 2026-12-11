const { setTimeout: delay } = require("node:timers/promises");
const c = require("./lifecycle-contract.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { weeklyMainMatches } = require("./feature-contract.cjs");
const {
  functionalChecks,
  OBSERVATION_SCREENS,
  isObservationAssertion,
  validateFunctionalResult,
} = require("./functional-discovery-contract.cjs");
const { isFunctionalLifecycle, qualificationLifecycle, readQualification,
  qualificationMatches, qualificationSource } = require("./functional-stage.cjs");
const { boundStageFingerprint } = require("./stage-dispatch-contract.cjs");
const { identifyStageJobs } = require("./stage-read-job.cjs");
const { createStageTransport } = require("./stage-transport.cjs");

const marker = "Factory functional verdict ";
const hold = (reason) => ({ ok: false, reason });
const verdictFields = ["status", "check", "assertion", "passedChecks"];

function fixedVerdict(verdict) {
  const hasObservations = verdict != null && Object.hasOwn(verdict, "observationAssertions");
  if (
    !c.exact(
      verdict,
      hasObservations ? [...verdictFields, "observationAssertions"] : verdictFields
    ) ||
    !Array.isArray(verdict.passedChecks)
  )
    return null;
  try {
    const { status, check, assertion } = validateFunctionalResult(
      verdict.status,
      verdict.check,
      verdict.assertion
    );
    const allowed = functionalChecks(false, true);
    if (
      (check && !allowed.includes(check)) ||
      (status !== "confirmed_failure" && verdict.passedChecks.length) ||
      new Set(verdict.passedChecks).size !== verdict.passedChecks.length ||
      verdict.passedChecks.some((id) => id === check || !allowed.includes(id))
    )
      return null;
    const assertions = verdict.observationAssertions;
    if (
      hasObservations &&
      (status !== "confirmed_failure" ||
        !Array.isArray(assertions) ||
        !assertions.length ||
        assertions.length > OBSERVATION_SCREENS.length * 2 ||
        assertions.some(
          (pair, i) =>
            !c.exact(pair, ["check", "assertion"]) ||
            !isObservationAssertion(pair.check, pair.assertion) ||
            verdict.passedChecks.includes(pair.check) ||
            (i > 0 &&
              (pair.check < assertions[i - 1].check ||
                (pair.check === assertions[i - 1].check &&
                  pair.assertion <= assertions[i - 1].assertion)))
        ) ||
        (isObservationAssertion(check, assertion) &&
          !assertions.some((pair) => pair.check === check && pair.assertion === assertion)))
    )
      return null;
    return {
      status,
      check,
      assertion,
      passedChecks: [...verdict.passedChecks],
      ...(hasObservations
        ? {
            observationAssertions: assertions.map(({ check, assertion }) => ({ check, assertion })),
          }
        : {}),
    };
  } catch {
    return null;
  }
}

const stageIdentity = (lifecycle, run, jobId) => ({
  version: 1,
  lifecycleId: lifecycle.id,
  grantId: run.requestKey,
  head: run.head,
  runId: run.runId,
  runAttempt: run.runAttempt,
  jobId,
});
const outcomeFor = (verdict) => (verdict.status === "inconclusive" ? "failed" : "passed");
const sameFields = (value, expected) =>
  Object.entries(expected).every(([key, entry]) => value[key] === entry);

function readFunctionalOutcome({ log, lifecycle, evidence, witness }) {
  if (typeof log !== "string" || Buffer.byteLength(log) > 262144 || !witness) return null;
  const statements = log
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z[ \t]+/, ""))
    .filter((line) => line.startsWith(marker));
  if (statements.length !== 1 || statements[0].length > 4096) return null;
  try {
    const packet = JSON.parse(statements[0].slice(marker.length));
    const stage = evidence.jobs.find(({ key }) => key === "stage");
    const observer = evidence.jobs.find(({ key }) => key === "observe");
    if (stage?.conclusion !== "success" || observer?.conclusion !== "success") return null;
    const expected = {
      ...stageIdentity(lifecycle, evidence.run, stage.jobId),
      observerJobId: observer.jobId,
    };
    const verdict = fixedVerdict(packet?.verdict);
    if (
      !verdict ||
      !c.exact(packet, [...Object.keys(expected), "verdict"]) ||
      !sameFields(packet, expected) ||
      outcomeFor(verdict) !== witness.outcome
    )
      return null;
    return { ...expected, verdict };
  } catch {
    return null;
  }
}

async function runFunctionalStage({
  store,
  api,
  inputs,
  env,
  services,
  mode,
  prior,
  now = Date.now,
  transport = createStageTransport({ now }),
  sleep = delay,
  runBrowser,
}) {
  const observer = mode === "observe-discover";
  const jobKey = observer ? "observe" : "stage";
  if (
    !["discover-evidence", "discover", "observe-discover"].includes(mode) ||
    env?.GITHUB_JOB !== jobKey ||
    env.FACTORY_FUNCTIONAL_DISCOVERY_ENABLED !== "true"
  )
    return hold("HOLD_STAGE_JOB_PROVENANCE");
  if (env.CLAUDE_CODE_OAUTH_TOKEN) return hold("PAID_PATH_FORBIDDEN");
  try {
    const authorize = () => transport.authorize({ store, api, inputs, env, services });
    let permission = await authorize();
    for (
      let tries = 0;
      !observer && tries < 4 && permission.reason === "HOLD_STAGE_BIND_PENDING";
      tries++
    ) {
      await sleep(2000);
      permission = await authorize();
    }
    if (!permission.ok) return permission;
    if (permission.phase !== "discover") return hold("HOLD_STAGE_PHASE_UNAVAILABLE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    if (boundStageFingerprint(snapshot, permission.lifecycleId) !== permission.ownership)
      return hold("HOLD_STAGE_CHANGED");
    const { lifecycle } = await store.load(permission.lifecycleId, snapshot);
    const run = lifecycle.runnerBudget?.grants[permission.grantId]?.run;
    if (!run || !isFunctionalLifecycle(lifecycle)) return hold("HOLD_FUNCTIONAL_SOURCE");
    const qualification = qualificationLifecycle(lifecycle);
    const qualificationCurrent = () => {
      if (!qualification) return mode !== "discover-evidence";
      const plan = readQualification(env);
      return qualificationMatches(plan, lifecycle.head, now(), false) &&
        qualificationSource(plan).sourceKey === lifecycle.sourceKey;
    };
    const job = await identifyStageJobs(api, run, permission, jobKey, now(), false);
    if (!job) return hold("HOLD_STAGE_JOB_PROVENANCE");
    const identity = stageIdentity(lifecycle, run, job.jobId);

    const eligible = async () => {
      if (!qualificationCurrent()) return false;
      if ((await weeklyMainMatches(api, lifecycle.head)) !== true) return false;
      const fresh = await store.read();
      if (
        fresh.legacy ||
        fresh.state.stopped ||
        boundStageFingerprint(fresh, lifecycle.id) !== permission.ownership
      )
        return false;
      assertZeroCostConfig({ env, services, requiresModel: false, now: now() });
      return now() + job.jobCleanupMs < job.jobDeadline;
    };
    if (!(await eligible())) return hold("HOLD_FUNCTIONAL_SOURCE");
    if (mode === "discover-evidence") return { ok: true };
    if (observer) {
      if (typeof prior !== "string" || Buffer.byteLength(prior) > 4096)
        return hold("HOLD_FUNCTIONAL_RESULT");
      const parsed = JSON.parse(prior);
      const verdict = fixedVerdict(parsed?.verdict);
      if (
        !verdict ||
        !c.exact(parsed, [...Object.keys(identity), "verdict"]) ||
        !sameFields(parsed, identity) ||
        !(await eligible())
      )
        return hold("HOLD_FUNCTIONAL_RESULT");
      return {
        ok: true,
        packet: { ...identity, observerJobId: job.currentJobId, verdict },
        outcome: outcomeFor(verdict),
      };
    }

    const {
      runDisposableChecks,
      STANDARD_ATTEMPT_TIMEOUT_MS,
      isDisposableDatabase,
    } = require("./functional-browser.cjs");
    if (!isDisposableDatabase(env.TEST_DATABASE_URL)) return hold("HOLD_FUNCTIONAL_DATABASE");
    let fenced = false;
    const beforeAttempt = async () => {
      const active =
        (await eligible()) &&
        now() + STANDARD_ATTEMPT_TIMEOUT_MS + job.jobCleanupMs <= job.jobDeadline;
      if (!active) fenced = true;
      return active;
    };
    if (!(await beforeAttempt())) return hold("HOLD_FUNCTIONAL_SOURCE");
    const verdict = fixedVerdict(
      await (runBrowser || runDisposableChecks)({
        env,
        beforeAttempt,
        observations: !qualification && env.FACTORY_OBSERVATION_INTAKE_ENABLED === "true",
      })
    );
    if (fenced || !(await eligible())) return hold("HOLD_FUNCTIONAL_SOURCE");
    return verdict
      ? { ok: true, packet: { ...identity, verdict } }
      : hold("HOLD_FUNCTIONAL_RESULT");
  } catch (error) {
    return hold(
      ["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code)
        ? error.code
        : "HOLD_FUNCTIONAL_EVIDENCE"
    );
  }
}

module.exports = { runFunctionalStage, readFunctionalOutcome, fixedVerdict, marker };
