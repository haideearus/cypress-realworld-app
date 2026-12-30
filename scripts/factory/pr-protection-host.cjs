const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { numericId } = require("./native-ci-index.cjs");
const { roles } = require("./native-ci-protection.cjs");
const { approveWaitingNativeCI } = require("./ci-admission.cjs");
const { approveWaitingProtection } = require("./pr-protection-poll.cjs");
const { createQuotaApprovalGitHub } = require("./offrunner-github.cjs");
const { approveTrialJob, trialRoles } = require("./trial-protection.cjs");
const {
  approveFundedSupervisionProtection,
  inspectFundedSupervisionProtection,
  parseFundedSupervisionBinding,
  supervisionProtectionEnvironment,
} = require("./supervision-protection.cjs");
const {
  assertObservationTrialCost,
  readObservationTrialCostReceipt,
} = require("./observation-trial-cost.cjs");
const { readObservationTrialPolicy } = require("./observation-trial-policy.cjs");
const { readLiveRelease } = require("./deploy-render.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { immutableStageTag } = require("./stage-transport.cjs");
const { trialRulesetId } = require("./trial-tag-ruleset.cjs");
const { owner } = require("./protected-job-claim.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");

const hold = (code) => ({ status: 503, code });
const supervisionRole = "supervision-pickup";
const supported = (role) =>
  Object.hasOwn(roles, role) ||
  Object.hasOwn(trialRoles, role) ||
  role === "review-status" ||
  role === supervisionRole;

function observationTrialGate({ api, env, verifyRelease, verifyTag = false }) {
  const trial = readObservationTrialPolicy(env);
  if (!trial) return null;
  const receipt = readObservationTrialCostReceipt(env);
  function deadlineFor({ head, trialPolicyDigest }, now) {
    if (trialPolicyDigest !== undefined && trialPolicyDigest !== trial.digest) return null;
    try {
      assertObservationTrialCost({
        env: {
          ...env,
          GITHUB_REPOSITORY: REPOSITORY,
          GITHUB_WORKFLOW_SHA: head,
          FACTORY_REPOSITORY_PRIVATE: "false",
          FACTORY_LIFECYCLE_MODE: "runner-time",
          FACTORY_RUNNER_CLASS: "github-standard-public",
        },
        controllerSha: head,
        receipt,
        now,
      });
      return Math.min(Date.parse(trial.expiresAt), Date.parse(receipt.validUntil));
    } catch {
      return null;
    }
  }
  return {
    deadlineFor,
    current(funded, now) {
      return deadlineFor(funded, now) !== null;
    },
    async verify() {
      const readVariable = (name) => api.request("GET", `${ROOT}/actions/variables/${name}`);
      const trialName = "FACTORY_OBSERVATION_TRIAL_POLICY";
      const externalName = "FACTORY_EXTERNAL_PICKUP_ENABLED";
      const [configured, external, release, ownerTag] = await Promise.all([
        readVariable(trialName),
        readVariable(externalName).catch((error) => {
          if (error?.status !== 404) throw error;
        }),
        verifyRelease(),
        verifyTag
          ? immutableStageTag(api, trial.controllerSha, trialRulesetId, {
              trialPolicy: trial,
              requireReviewedOwner: true,
            })
          : true,
      ]);
      if (
        configured?.name !== trialName ||
        (external && (external.name !== externalName || !["", "false"].includes(external.value)))
      )
        return false;
      const actual = readObservationTrialPolicy({ [trialName]: configured.value });
      return ownerTag && actual?.digest === trial.digest && release === trial.releaseSha;
    },
  };
}

function ordinaryCostAuthorization(env, now) {
  try {
    const policy = env.FACTORY_ZERO_COST_POLICY;
    if (typeof policy !== "string" || policy.length > 24000 || env.CLAUDE_CODE_OAUTH_TOKEN)
      return null;
    const services = JSON.parse(policy);
    const { policyDigest } = assertZeroCostConfig({
      env: {
        ...env,
        GITHUB_REPOSITORY: REPOSITORY,
        FACTORY_CLAUDE_RUNTIME: "factory-supervisor-sdk@0.3.322",
        FACTORY_REPOSITORY_PRIVATE: "false",
        FACTORY_RUNNER_CLASS: "github-standard-public",
      },
      services,
      requiresModel: false,
      now,
    });
    return { costPolicyDigest: policyDigest, costPolicyExpiresAt: services.validUntil };
  } catch {
    return null;
  }
}

function ordinaryCostDeadline(env, now) {
  const cost = ordinaryCostAuthorization(env, now);
  return cost ? Date.parse(cost.costPolicyExpiresAt) : null;
}

function ordinarySupervisionGate({ api, env, store }) {
  if (readObservationTrialPolicy(env) !== undefined) return null;
  return {
    current: (_funded, now) => ordinaryCostDeadline(env, now) !== null,
    async verify(funded, now) {
      const readVariable = async (name) => {
        try {
          const value = await api.request("GET", `${ROOT}/actions/variables/${name}`);
          return value?.name === name ? value.value : null;
        } catch (error) {
          if (error?.status === 404) return "";
          throw error;
        }
      };
      const functional = require("./functional-stage.cjs");
      const variables = [
        "FACTORY_ORDINARY_PILOT_ISSUE", "FACTORY_ORDINARY_PICKUP_ENABLED", "FACTORY_ENABLED",
        "FACTORY_AUTOMATION_ENABLED", "FACTORY_OBSERVATION_TRIAL_POLICY", functional.qualificationVariable,
      ];
      const values = await Promise.all(variables.map(readVariable));
      const [pin, broad, enabled, automatic, scoped, qualification] = values;
      const { MANUAL_PILOT_ISSUE, readManualPilotMode } = require("./manual-v3-pilot.cjs");
      if (funded.manualPilotIssue === MANUAL_PILOT_ISSUE) {
        const [config, snapshot] = await Promise.all([readManualPilotMode(api), store.read()]);
        if (!config || !(await require("./supervision-funding.cjs").manualPilotWindowAvailable(
          store, snapshot, funded.head
        ))) return false;
        return require("./stage-pickup.cjs").manualPilotWitness(config, funded.tick, now);
      }
      if (qualification) {
        const controls = ["FACTORY_DEPLOYMENT_HOLD", "FACTORY_EXTERNAL_PICKUP_ENABLED",
          "FACTORY_FUNCTIONAL_DISCOVERY_ENABLED"];
        const controlValues = await Promise.all(controls.map(readVariable));
        const allValues = [...values, ...controlValues];
        const config = Object.fromEntries([...variables, ...controls].map((name, i) => [name, allValues[i]]));
        const plan = functional.readQualification(config);
        const snapshot = await store.read();
        const costDeadline = ordinaryCostDeadline(env, now);
        if (!functional.qualificationMatches(plan, funded.head, now) || snapshot.legacy ||
            snapshot.state.stopped || Object.keys(snapshot.state.activeTickets).length || costDeadline === null)
          return false;
        const profile = (store.selectRunnerProfile || require("./resource-policy.cjs").selectProfile)(
          "discovery", functional.qualificationProfileScope
        );
        if (!profile.ok || !functional.qualificationRunway(plan, profile.profile, now, costDeadline))
          return false;
        if ((snapshot.state.stageIntent || snapshot.state.meteredCompletion) &&
            !(await functional.recoverableQualification({
              store, view: snapshot, qualification: plan, head: funded.head, now, costDeadline,
            }))) return false;
        return functional.qualificationWitness(plan, config, funded.tick, now);
      }
      const exercise = require("./qualification-exercise.cjs").forIssue(Number(pin));
      if (pin === String(exercise.issue)) {
        const config = await exercise.readControls(readVariable);
        const snapshot = await store.read();
        if (snapshot.legacy || snapshot.state.stopped ||
            Object.keys(snapshot.state.activeTickets).some(id => id !== exercise.lifecycleId) ||
            [snapshot.state.stageIntent, snapshot.state.meteredCompletion]
              .some(item => item && item.lifecycleId !== exercise.lifecycleId) ||
            !exercise.permitAt(now, ordinaryCostAuthorization(env, now))) return false;
        return exercise.pickupWitness(config, funded.tick, now);
      }
      const selector = { FACTORY_ORDINARY_PILOT_ISSUE: pin, FACTORY_ORDINARY_PICKUP_ENABLED: broad };
      if (enabled !== "true" || automatic !== "true" || scoped !== "" ||
          require("./ordinary-admission.cjs").ordinaryScope(selector) === null) return false;
      const { readHandoff, scopeWitness } = require("./ordinary-handoff.cjs");
      const plan = readHandoff(selector);
      if (!plan) return true;
      if (await readVariable("FACTORY_DEPLOYMENT_HOLD") !== "true" ||
          !(await require("./ordinary-handoff.cjs").stagedPrimaryCurrent({ plan, store, snapshot: await store.read() }))) return false;
      return scopeWitness({ plan, selector: pin, tick: funded.tick, now });
    },
  };
}

// The operator identity can read provider evidence and CAS the factory/state ref.
// The separate App signs the decision. Neither client is exposed to PR code.
function ledgerApi(client, writeEnabled) {
  const gitObjects = ["/git/blobs", "/git/trees", "/git/commits"].map((suffix) => ROOT + suffix);
  return {
    readPage: (path) => client.readPage(path),
    pages: (path, key) => client.pages(path, key),
    readManualPilotJobLog: (jobId) => require("./ci-job-log.cjs").readCIJobLog(client, jobId, 2 * 1024 * 1024),
    request(method, path, body) {
      if (method === "GET" && body === undefined) return client.request(method, path);
      if (
        writeEnabled &&
        ((method === "POST" && gitObjects.includes(path)) ||
          (method === "PATCH" &&
            path === ROOT + "/git/refs/heads/factory/state" &&
            body?.force === false &&
            /^[a-f0-9]{40}$/.test(body.sha) &&
            Object.keys(body).length === 2))
      )
        return client.request(method, path, body);
      throw Error("Outside operator ledger authority");
    },
  };
}

async function decideProtection({
  store,
  api,
  runId,
  role,
  mode = "inspect",
  openApproval,
  confirmReviewApproval,
  signal,
  env = process.env,
  verifyRelease = readLiveRelease,
}) {
  if (!numericId(runId) || !supported(role) || !["inspect", "approve"].includes(mode))
    return hold("HOLD_PROTECTION_INPUT");
  signal?.throwIfAborted();
  const snapshot = await store.read();
  if (snapshot.legacy) return { ...hold("HOLD_LEGACY_LEDGER"), ledgerRef: snapshot.ref };
  if (snapshot.state.stopped) return { ...hold("FACTORY_STOPPED"), ledgerRef: snapshot.ref };
  const inspectOnly = mode === "inspect";
  if (role === supervisionRole) {
    const binding = parseFundedSupervisionBinding(env.FACTORY_SUPERVISION_PROTECTION_BINDING);
    if (!binding) return hold("HOLD_SUPERVISION_PROTECTION");
    const input = { api, store, runId, binding, signal };
    if (inspectOnly) return inspectFundedSupervisionProtection(input);
    try {
      const trialGate =
        observationTrialGate({ api, env, verifyRelease, verifyTag: true }) ??
        ordinarySupervisionGate({ api, env, store });
      if (!trialGate) return hold("HOLD_COST_CONFIGURATION");
      return approveFundedSupervisionProtection({ ...input, trialGate, openApproval });
    } catch (error) {
      return hold(error?.code ?? "HOLD_SUPERVISION_PROTECTION");
    }
  }
  const kind = { "ci-verify": "verify", "review-status": "review" }[role];
  const plan = kind ? await require("./owner-pr-maintenance.cjs").readOwnerPlan(store, snapshot) : null;
  const ownerJob = plan?.jobs[kind]?.runId === runId;
  const decide = ownerJob
    ? require("./owner-pr-protection.cjs").approveOwnerProtection
    : role === "review-status"
      ? require("./initial-review-check.cjs").approveWaitingInitialReview
      : Object.hasOwn(trialRoles, role)
        ? approveTrialJob
        : approveWaitingNativeCI;
  let trialGate;
  if (["trial-stage", "trial-observe"].includes(role)) {
    try {
      trialGate = observationTrialGate({ api, env, verifyRelease });
    } catch {
      return hold("HOLD_COST_CONFIGURATION");
    }
    if (!trialGate && !ordinaryCostDeadline(env, store.now()))
      return hold("HOLD_COST_CONFIGURATION");
  }
  let sendApproval;
  return decide({
    api,
    store,
    runId,
    role,
    ...(ownerJob ? { plan, kind } : {}),
    signal,
    inspectOnly,
    trialGate,
    ordinaryCostAuthorization: (now) => ordinaryCostAuthorization(env, now),
    ordinaryCostDeadline: (now) => ordinaryCostDeadline(env, now),
    checkMainCost: (now) => ordinaryCostDeadline(env, now) !== null,
    confirmReviewApproval: confirmReviewApproval ??
      (env.FACTORY_SUPERVISION_MODE === "reserved" ? async () => false : undefined),
    approveWaitingProtection(args) {
      return approveWaitingProtection({
        ...args,
        inspectOnly,
        async claim(proof) {
          if (inspectOnly || !(await args.claimAvailable(proof))) return false;
          // Verify usable installation credentials before consuming the one-shot claim.
          sendApproval = await openApproval();
          if (typeof sendApproval !== "function") return false;
          return args.claim(proof);
        },
      });
    },
    requestApproval(endpoint, body) {
      if (inspectOnly || !sendApproval) throw Error("App decision unavailable");
      return sendApproval(endpoint, body);
    },
  });
}

// The non-inference completion companion re-reads each observer receipt.
// Allow time for those reads. Start, approval and cost deadlines still apply.
const operatorTimeout = role => role === "trial-complete" ? 300000 : 120000;
async function main(argv, env = process.env) {
  const [mode, target, role] = argv;
  const scanning = ["scan-once", "watch"].includes(target) && argv.length === 2;
  const oneRole = numericId(target) && supported(role) && argv.length === 3;
  if (
    env.GITHUB_ACTIONS === "true" ||
    (!scanning && !oneRole) ||
    !["approve", "inspect"].includes(mode)
  )
    throw Error("Invalid operator invocation");
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const signal = target === "watch" ? lifetime.signal : AbortSignal.timeout(operatorTimeout(role));
  const transport = (url, options) =>
    fetch(url, {
      ...options,
      signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
    });
  const operator = new GitHub({ token: localGitHubToken(env), fetch: transport });
  const api = ledgerApi(operator, mode === "approve");
  const store = new LifecycleStore(api, { writeEnabled: mode === "approve" });
  const decide = ({ runId, role, signal }) =>
    decideProtection({
      store,
      api,
      mode,
      runId,
      role,
      signal,
      env,
      async openApproval() {
        if (
          (role === supervisionRole || Object.hasOwn(trialRoles, role)) &&
          !owner(await operator.authenticatedUser())
        )
          throw Error("Trial ruleset approval requires the repository owner");
        const environment =
          role === "review-status"
            ? "factory-pr-quota-review-status"
            : role === supervisionRole
              ? supervisionProtectionEnvironment
              : (trialRoles[role] ?? roles[role]).environment;
        const approval = await createQuotaApprovalGitHub({
          keyFile: env.FACTORY_QUOTA_APP_KEY_FILE,
          signal,
        });
        return (endpoint, body) => {
          if (
            endpoint !== ROOT + "/actions/runs/" + runId + "/deployment_protection_rule" ||
            body?.environment_name !== environment ||
            body.state !== "approved" ||
            Object.keys(body).length !== 2
          )
            throw Error("Unbound quota App decision");
          return approval.request("POST", endpoint, body);
        };
      },
    });
  const report = (result) => console.log(JSON.stringify({ mode, ...result }));
  if (target === "watch") {
    const { watchProtection } = require("./pr-protection-scan.cjs");
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      await watchProtection({ store, api, decide, signal, onScan: report });
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    return 0;
  }
  const decision = scanning
    ? await require("./pr-protection-scan.cjs").scanOnce({ store, api, decide, signal })
    : { runId: target, role, ...(await decide({ runId: target, role, signal })) };
  report(decision);
  return decision.status >= 400 ? 2 : 0;
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error("HOLD_OPERATOR_EVIDENCE");
      process.exitCode = 2;
    }
  );
module.exports = { operatorTimeout, decideProtection, ledgerApi, ordinaryCostAuthorization, ordinaryCostDeadline };
