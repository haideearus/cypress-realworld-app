const { createHash } = require("node:crypto");
const { OWNER, OWNER_ID } = require("./wake-contract.cjs");
const correctOwner = (person) =>
  person?.id === OWNER_ID && person.login === OWNER && person.type === "User";

const { ROOT } = require("./github.cjs");
const API = "https://api.github.com";
const GITHUB = "https://github.com" + ROOT.slice("/repos".length);
const JOB_PATH = GITHUB + "/actions/runs/";
const MAX_DEPLOYMENT_STATUS_READS = 12;
const positive = (id) => Number.isSafeInteger(id) && id > 0;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const result = (status, code) => ({ status, code });
const displayPath = (scope, jobId) => JOB_PATH + scope.runId + "/job/" + jobId;

function isProviderTimestamp(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z")
  );
}

function isJobPath(value) {
  if (typeof value !== "string" || !value.startsWith(JOB_PATH)) return false;
  const ids = /^([1-9]\d*)\/job\/([1-9]\d*)$/.exec(value.slice(JOB_PATH.length));
  return Boolean(ids && positive(Number(ids[1])) && positive(Number(ids[2])));
}

function deploymentPages(scope, environment) {
  const hashes = [...new Set([scope.runHead, ...(scope.isPr ? [scope.refSha] : [])])];
  return hashes.map((sha) => [
    sha,
    ROOT +
      "/deployments?sha=" +
      sha +
      "&environment=" +
      encodeURIComponent(environment) +
      "&per_page=100",
  ]);
}

const actionsDeploymentApp = (app) =>
  app?.id === 15368 &&
  app.slug === "github-actions" &&
  app.owner?.id === 9919 &&
  app.owner.login === "github";

function matchedDeployment(row, sha, environment, matchesCreator, matchesApp) {
  return (
    positive(row?.id) &&
    row.sha === sha &&
    row.environment === environment &&
    row.url === API + ROOT + "/deployments/" + row.id &&
    row.task === "deploy" &&
    matchesCreator(row.creator) &&
    matchesApp(row.performed_via_github_app) &&
    Number.isFinite(Date.parse(row.created_at))
  );
}

async function findWaitingDeployment(read, scope, role, jobId) {
  const environment = scope.roles[role]?.environment;
  if (!scope.roles[role]?.runnerMs || !positive(jobId)) return null;
  const pending = await read(scope.runPath + "/pending_deployments");
  if (!Array.isArray(pending) || pending.length > Object.keys(scope.roles).length) return null;
  const matching = pending.filter((row) => row.environment?.name === environment);
  if (
    matching.length !== 1 ||
    matching[0].environment.id !== scope.environments[environment] ||
    matching[0].environment.url !== API + ROOT + "/environments/" + environment
  )
    return null;

  const pages = await Promise.all(
    deploymentPages(scope, environment).map(async ([sha, endpoint]) => {
      const rows = await read(endpoint);
      return Array.isArray(rows) &&
        rows.length <= 100 &&
        rows.every((row) =>
          matchedDeployment(
            row,
            sha,
            environment,
            scope.creators?.deployment ?? correctOwner,
            scope.matchesDeploymentApp ?? actionsDeploymentApp
          )
        )
        ? rows
        : null;
    })
  );
  if (pages.includes(null)) return null;
  const rows = pages.flat();
  if (new Set(rows.map(({ id }) => id)).size !== rows.length) return null;
  // Several protected jobs can share a controller SHA and environment. Only
  // callers with a verified run time may exclude older deployments. Include
  // ties, check the entire page first, and never truncate possible matches.
  let candidates = rows;
  if (Object.hasOwn(scope, "runCreatedAt")) {
    if (
      !isProviderTimestamp(scope.runCreatedAt) ||
      !rows.every((row) => isProviderTimestamp(row.created_at))
    )
      return null;
    const earliest = Date.parse(scope.runCreatedAt);
    candidates = rows.filter((row) => Date.parse(row.created_at) >= earliest);
  }
  if (candidates.length > MAX_DEPLOYMENT_STATUS_READS) return null;
  const histories = await Promise.all(
    candidates.map((deployment) =>
      readDeploymentJob(read, deployment, scope.creators?.status ?? correctOwner)
    )
  );
  if (histories.includes(null)) return null;
  const exact = histories.filter(({ jobPath }) => jobPath === displayPath(scope, jobId));
  if (exact.length !== 1 || exact[0].status.state !== "waiting") return null;
  const [{ deployment, status }] = exact;
  return { deployment, statusId: status.id };
}

async function readDeploymentJob(read, deployment, matchesCreator) {
  const statuses = await read(ROOT + "/deployments/" + deployment.id + "/statuses?per_page=100");
  if (!Array.isArray(statuses) || statuses.length === 0 || statuses.length > 100) return null;
  // GitHub emits waiting itself. A caller can create terminal statuses but
  // cannot use the Deployments API to create a waiting status.
  if (!statuses.some((status) => status?.state === "waiting")) return null;
  const jobPath = statuses[0]?.log_url;
  if (!isJobPath(jobPath)) return null;
  const ids = new Set();
  for (const status of statuses) {
    if (
      !positive(status?.id) ||
      ids.has(status.id) ||
      status.deployment_url !== deployment.url ||
      status.environment !== deployment.environment ||
      !matchesCreator(status.creator) ||
      status.performed_via_github_app !== null ||
      status.log_url !== jobPath ||
      status.target_url !== jobPath ||
      status.updated_at !== status.created_at ||
      !(Date.parse(status.created_at) >= Date.parse(deployment.created_at))
    )
      return null;
    ids.add(status.id);
  }
  const history = [...statuses].sort(
    (left, right) =>
      Date.parse(right.created_at) - Date.parse(left.created_at) || right.id - left.id
  );
  return { deployment, status: history[0], jobPath, history };
}

async function approveWaitingProtection({
  scope,
  role,
  read,
  readWaitingJob,
  verify,
  claimAvailable,
  claim,
  approve,
  signal,
  inspectOnly = false,
}) {
  const observe = async () => {
    const job = await readWaitingJob();
    if (!job) return null;
    const observation = await findWaitingDeployment(read, scope, role, job.jobId);
    if (!observation) return null;
    const provider = await verify(observation);
    if (!provider || provider.jobId !== job.jobId) return null;
    return {
      ...provider,
      authorizationSource: "github-rest",
      deploymentStatusId: observation.statusId,
    };
  };
  signal?.throwIfAborted();
  const before = await observe();
  if (!before) return result(503, "HOLD_PROVIDER_PROOF");
  if (inspectOnly) {
    if (!(await claimAvailable(before))) return result(503, "HOLD_RESERVATION");
    const { jobId, deploymentId, deploymentStatusId } = before;
    return { ...result(200, "READY"), runId: scope.runId, jobId, deploymentId, deploymentStatusId };
  }
  if (!(await claim(before))) return result(503, "HOLD_RESERVATION");
  const latest = await observe();
  if (!latest || digest(before) !== digest(latest)) return result(503, "HOLD_PROVIDER_PROOF");
  signal?.throwIfAborted();
  await approve(scope.runPath + "/deployment_protection_rule", {
    environment_name: scope.roles[role].environment,
    state: "approved",
  }, observe);
  return result(204, "APPROVED");
}

module.exports = {
  approveWaitingProtection,
  deploymentPages,
  findWaitingDeployment,
  isProviderTimestamp,
  matchedDeployment,
  readDeploymentJob,
};
