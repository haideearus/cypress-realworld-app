const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { approveWaitingProtection, deploymentPages, findWaitingDeployment } = require("./pr-protection-poll.cjs");
const { claimAndApproveWaitingJob } = require("./protected-job-claim.cjs");
const { readWaitingSupervisionReservation } = require("./supervision-funding.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const environment = "factory-funded-supervision-pickup";
const role = "pickup";
const protectionApp = { id: 6021221, slug: "haide-factory-quota" };
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const empty = (value) => Array.isArray(value) && value.length === 0;
const hold = (code = "HOLD_SUPERVISION_PROTECTION") => ({ status: 503, code });
const bindingKeys = ["id", "ruleId", "branchPolicyId", "workflowBlob"];

const validBinding = (binding) => c.exact(binding, bindingKeys) &&
  [binding.id, binding.ruleId, binding.branchPolicyId].every(positive) &&
  c.stringMatch(c.SHA, binding.workflowBlob) && binding.workflowBlob !== "0".repeat(40);

function parseFundedSupervisionBinding(raw) {
  if (typeof raw !== "string" || raw.length > 1024) return null;
  try {
    const binding = JSON.parse(raw);
    const tokens = raw.match(/"(?:[^"\\]|\\.)*"|:/g) ?? [];
    return validBinding(binding) && tokens.filter((value) => value === ":").length === bindingKeys.length
      ? Object.freeze(binding) : null;
  } catch {
    return null;
  }
}

async function readProtectionPage(api, path, signal) {
  signal?.throwIfAborted();
  const page = await api.readPage(path);
  if (page.link !== null) throw Error("Incomplete supervision protection evidence");
  return page;
}

async function matchesEnvironment(read, binding) {
  const path = `${ROOT}/environments/${environment}`;
  const [current, rules, branches] = await Promise.all([
    read(path),
    read(path + "/deployment_protection_rules"),
    read(path + "/deployment-branch-policies?per_page=100"),
  ]);
  const rule = rules?.custom_deployment_protection_rules?.[0];
  const branch = branches?.branch_policies?.[0];
  return (
    current?.name === environment && current.id === binding.id && current.can_admins_bypass === false &&
    current.protection_rules?.length === 1 && current.protection_rules[0].type === "branch_policy" &&
    current.deployment_branch_policy?.custom_branch_policies === true &&
    current.deployment_branch_policy.protected_branches === false &&
    rules?.total_count === 1 && rules.custom_deployment_protection_rules.length === 1 &&
    rule?.id === binding.ruleId && rule.enabled === true &&
    rule.app?.id === protectionApp.id && rule.app.slug === protectionApp.slug &&
    branches?.total_count === 1 && branches.branch_policies.length === 1 &&
    branch?.id === binding.branchPolicyId && branch.type === "branch" && branch.name === "main"
  );
}

async function verifyFundedSupervisionEnvironment({ api, configApi = api, binding, signal }) {
  if (!validBinding(binding)) return false;
  try {
    const read = async (path) => (await readProtectionPage(api, path, signal)).value;
    const name = "FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID";
    const [verified, published] = await Promise.all([
      matchesEnvironment(read, binding), configApi.request("GET", `${ROOT}/actions/variables/${name}`),
    ]);
    return verified && published?.name === name && published.value === String(binding.id);
  } catch {
    return false;
  }
}

async function matchesVariables(read, authority, binding) {
  const expected = {
    FACTORY_SUPERVISION_SPONSOR_LOGIN: authority.actorLogin,
    FACTORY_SUPERVISION_SPONSOR_ACTOR_ID: authority.actorId,
    FACTORY_SUPERVISION_MODE: "reserved",
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_METERED_COMPLETION: "reserved",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
    FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID: String(binding.id),
  };
  return (await Promise.all(Object.entries(expected).map(async ([name, value]) => {
    const row = await read(`${ROOT}/actions/variables/${name}`);
    return row?.name === name && row.value === value;
  }))).every(Boolean);
}

function exactPickupJob(roster, runId, head) {
  if (roster?.total_count !== 1 || !Array.isArray(roster.jobs) || roster.jobs.length !== 1)
    return null;
  const [job] = roster.jobs;
  return (
    positive(job?.id) && job.name === role && job.head_sha === head && job.head_branch === "main" &&
    job.run_id === runId && job.run_attempt === 1 && job.status === "waiting" &&
    job.conclusion === null && job.completed_at === null &&
    [0, null].includes(job.runner_id) && [0, null].includes(job.runner_group_id) &&
    ["", null].includes(job.runner_name) && ["", null].includes(job.runner_group_name) &&
    empty(job.steps) && Array.isArray(job.labels) && job.labels.length === 1 &&
    job.labels[0] === "ubuntu-latest"
  ) ? job.id : null;
}

function protectionEvidence({ api, store, runId, binding, signal }) {
  if (!numericId(runId) || !validBinding(binding)) return null;

  const runPath = `${ROOT}/actions/runs/${runId}`;
  const readPage = (path) => readProtectionPage(api, path, signal);
  const read = async (path) => (await readPage(path)).value;
  const reader = {
    readPage,
    request(method, path) {
      if (method !== "GET") throw Error("Expected read-only supervision protection evidence");
      return read(path);
    },
  };

  async function readWaitingJob(funded) {
    const [roster, artifacts, pending] = await Promise.all([
      read(runPath + "/attempts/1/jobs?per_page=100"), read(runPath + "/artifacts?per_page=100"),
      read(runPath + "/pending_deployments"),
    ]);
    const jobId = exactPickupJob(roster, Number(runId), funded.head);
    const approval = pending?.[0];
    if (!jobId || artifacts?.total_count !== 0 ||
        !empty(artifacts.artifacts) || !Array.isArray(pending) || pending.length !== 1 ||
        approval?.current_user_can_approve !== false || !empty(approval.reviewers) ||
        approval.wait_timer !== 0 || approval.wait_timer_started_at !== null)
      return null;
    return { jobId, pending };
  }

  function scopeFor(funded) {
    const matchesSponsor = (person) => person?.id === Number(funded.authority.actorId) &&
      person.login === funded.authority.actorLogin && person.type === "Bot";
    return {
      runId: Number(runId), runPath, runHead: funded.head, isPr: false,
      environments: { [environment]: binding.id },
      roles: { [role]: { environment, runnerMs: funded.runnerMs } },
      creators: { deployment: matchesSponsor, status: matchesSponsor },
      matchesDeploymentApp: (app) => app === null,
    };
  }

  function readDeploymentEvidence(funded, scope, pending) {
    const [[, deploymentsPath]] = deploymentPages(scope, environment);
    const runCreatedAt = Date.parse(funded.runCreatedAt);
    return async (path) => {
      if (pending && path === runPath + "/pending_deployments") return pending;
      const rows = await read(path);
      if (path !== deploymentsPath) return rows;
      // GitHub timestamps deployment creation. Only a deployment created at or
      // after this exact run can correspond to its waiting job.
      if (
        !Array.isArray(rows) || rows.length > 100 ||
        rows.some((row) => !positive(row?.id) || row.sha !== funded.head ||
          row.environment !== environment || !Number.isFinite(Date.parse(row.created_at))) ||
        new Set(rows.map(({ id }) => id)).size !== rows.length
      )
        return null;
      return rows.filter((row) => Date.parse(row.created_at) >= runCreatedAt);
    };
  }

  async function observe() {
    signal?.throwIfAborted();
    const funded = await readWaitingSupervisionReservation({ store, api: reader, runId });
    if (!funded || funded.authority.workflowBlob !== binding.workflowBlob) return null;
    const [approvedEnvironment, variables, waiting] = await Promise.all([
      matchesEnvironment(read, binding),
      matchesVariables(read, funded.authority, binding),
      readWaitingJob(funded),
    ]);
    if (!approvedEnvironment || !variables || !waiting) return null;
    const { jobId, pending } = waiting;
    const scope = scopeFor(funded);
    const provider = await findWaitingDeployment(
      readDeploymentEvidence(funded, scope, pending), scope, role, jobId
    );
    if (!provider || provider.deployment.production_environment !== false) return null;
    return { funded, runId: Number(runId), jobId, deploymentId: provider.deployment.id,
      deploymentStatusId: provider.statusId };
  }
  return { runPath, observe, scopeFor, readWaitingJob, readDeploymentEvidence };
}

const claimPathFor = (tick) => `supervision-protection/${tick}.json`;
const currentWindow = (snapshot, ref, tick, store) =>
  snapshot.ref === ref && snapshot.state.stopped === false && pickupWindowStart(store.now()) === tick;

async function inspectFundedSupervisionProtection(input) {
  const { store, binding, signal } = input;
  const reader = protectionEvidence(input);
  if (!reader) return hold();
  try {
    const before = await reader.observe();
    if (!before) return hold();
    const claimPath = claimPathFor(before.funded.tick);
    try {
      await store.readJson(claimPath, before.funded.ref);
      return hold();
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
    const after = await reader.observe();
    if (!after || c.hash(before) !== c.hash(after)) return hold();
    const latest = await store.read();
    signal?.throwIfAborted();
    const { ref, tick, runnerMs, ...reservation } = after.funded;
    if (!currentWindow(latest, ref, tick, store)) return hold();
    return { status: 200, code: "READY", ledgerRef: ref, claimPath, tick, environment,
      environmentId: binding.id, runnerMs, reservation, runId: after.runId, jobId: after.jobId,
      deploymentId: after.deploymentId, deploymentStatusId: after.deploymentStatusId };
  } catch {
    return hold();
  }
}

function decisionIdentity(observed, binding) {
  const { ref: _ref, ...funded } = observed.funded;
  return { ...funded, runId: observed.runId, runAttempt: 1, jobId: observed.jobId,
    deploymentId: observed.deploymentId, deploymentStatusId: observed.deploymentStatusId,
    environment, environmentId: binding.id, ruleId: binding.ruleId, branchPolicyId: binding.branchPolicyId,
    ...(observed.stagedScope ? { stagedScope: observed.stagedScope } : {}) };
}

async function approveFundedSupervisionProtection(input) {
  const { store, openApproval, signal, trialGate } = input;
  if (typeof openApproval !== "function") return hold();
  if (trialGate !== undefined &&
    (typeof trialGate?.verify !== "function" || typeof trialGate.current !== "function")) return hold();
  const binding = { ...input.binding };
  const evidence = protectionEvidence({ ...input, binding });
  if (!evidence) return hold();
  const currentTrial = (funded) => !trialGate || trialGate.current(funded, store.now()) === true;
  const observe = async () => {
    const observed = await evidence.observe();
    if (!observed || !currentTrial(observed.funded)) return null;
    const scope = trialGate ? await trialGate.verify(observed.funded, store.now()) : true;
    const staged = c.exact(scope, ["selectorDigest", "expiresAt"]) &&
      c.stringMatch(c.DIGEST, scope.selectorDigest) && c.isCanonicalDate(scope.expiresAt) &&
      store.now() < Date.parse(scope.expiresAt);
    if (!currentTrial(observed.funded) || (scope !== true && !staged)) return null;
    return staged ? { ...observed, stagedScope: scope } : observed;
  };
  let approvalAttempted = false;
  try {
    const first = await observe();
    if (!first) return hold();
    const { funded } = first;
    const { runPath } = evidence;
    const identity = decisionIdentity(first, binding);
    const sameStagedScope = async () => !first.stagedScope ||
      (c.json(await trialGate.verify(funded, store.now())) === c.json(first.stagedScope) &&
        store.now() < Date.parse(first.stagedScope.expiresAt));
    const scope = evidence.scopeFor(funded);
    const claimPath = claimPathFor(funded.tick);
    let claimedRef;
    let sendApproval;
    const claimStore = {
      read: () => store.read(),
      readJson: (...args) => store.readJson(...args),
      async save(state, records, parent) {
        if (claimedRef || parent !== funded.ref || !c.exact(records, [claimPath]))
          throw Error("Unexpected supervision claim");
        claimedRef = await store.save(state, records, parent, {
          async beforeRef() {
            signal?.throwIfAborted();
            if (!(await sameStagedScope()) || !currentWindow(await store.read(), parent, funded.tick, store) ||
                !currentTrial(funded)) throw Error("Supervision claim window changed");
            signal?.throwIfAborted();
          },
        });
        if (!c.stringMatch(c.SHA, claimedRef) || claimedRef === parent)
          throw Error("Supervision claim receipt unavailable");
        return claimedRef;
      },
    };
    return await claimAndApproveWaitingJob({
      scope, role, spec: { ...binding, environment }, identity, runPath, claimPath,
      store: claimStore, signal,
      read: evidence.readDeploymentEvidence(funded, scope),
      readWaitingJob: () => evidence.readWaitingJob(funded),
      matchesDeploymentCreator: scope.creators.deployment,
      async observeBound() {
        const observed = await observe();
        if (!observed || observed.funded.ref !== (claimedRef ?? funded.ref)) return null;
        const snapshot = await store.read();
        if (!currentWindow(snapshot, observed.funded.ref, funded.tick, store)) return null;
        return { identity: decisionIdentity(observed, binding), snapshot };
      },
      approveWaitingProtection(args) {
        return approveWaitingProtection({
          ...args,
          async claim(proof) {
            if (!(await args.claimAvailable(proof))) return false;
            signal?.throwIfAborted();
            if (pickupWindowStart(store.now()) !== funded.tick || !currentTrial(funded)) return false;
            sendApproval = await openApproval();
            return typeof sendApproval === "function" && args.claim(proof);
          },
        });
      },
      async requestApproval(endpoint, body) {
        if (typeof sendApproval !== "function") throw Error("Quota App approval unavailable");
        signal?.throwIfAborted();
        if (!(await sameStagedScope()) || pickupWindowStart(store.now()) !== funded.tick || !currentTrial(funded) ||
            (first.stagedScope && !currentWindow(await store.read(), claimedRef, funded.tick, store)))
          throw Error("Supervision window closed before approval");
        signal?.throwIfAborted();
        approvalAttempted = true;
        // The scoped GitHub client returns null for an authenticated HTTP 204.
        if ((await sendApproval(endpoint, body)) !== null) throw Error("Approval acknowledgment unavailable");
      },
    });
  } catch {
    return approvalAttempted ? hold("HOLD_SUPERVISION_APPROVAL_UNCONFIRMED") : hold();
  }
}

module.exports = {
  approveFundedSupervisionProtection,
  inspectFundedSupervisionProtection,
  parseFundedSupervisionBinding,
  verifyFundedSupervisionEnvironment,
  supervisionProtectionEnvironment: environment,
};
