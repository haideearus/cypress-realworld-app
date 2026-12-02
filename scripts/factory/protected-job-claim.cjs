const c = require("./lifecycle-contract.cjs");
const { randomUUID } = require("node:crypto");
const ix = require("./native-ci-index.cjs");
const { ROOT } = require("./github.cjs");
const { OWNER_ID } = require("./wake-contract.cjs");

const APP_ID = 6021221;
const same = (left, right) => c.json(left) === c.json(right);
const owner = (person) =>
  person?.id === OWNER_ID && person.login === "haideearus" && person.type === "User";
const notFound = (error) => error?.status === 404;

// This bridge accepts only the provider witness it just observed. Losing the
// ledger write or callback acknowledgment leaves the allocation claimed.
async function claimAndApproveWaitingJob({
  scope,
  role,
  spec,
  identity,
  runPath,
  claimPath,
  observeBound,
  store,
  read,
  signal,
  readWaitingJob,
  approveWaitingProtection,
  requestApproval,
  inspectOnly = false,
  matchesDeploymentCreator = owner,
}) {
  let verified;
  let committed;
  const claimId = randomUUID();
  let approvalSent = false;
  async function availableSnapshot(proof) {
    const latest = await observeBound();
    if (!latest || !same(latest.identity, identity) || !verified || !same(proof, verified))
      return null;
    try {
      await store.readJson(claimPath, latest.snapshot.ref);
      return null;
    } catch (error) {
      if (!notFound(error)) throw error;
    }
    return (await store.read()).ref === latest.snapshot.ref ? latest.snapshot : null;
  }
  return await approveWaitingProtection({
    scope,
    role,
    read,
    signal,
    readWaitingJob,
    inspectOnly,
    async verify({ deployment, statusId }) {
      verified = null;
      const current = await observeBound();
      const job = await readWaitingJob();
      if (
        !current ||
        !same(current.identity, identity) ||
        !job ||
        !ix.positive(statusId) ||
        !ix.positive(deployment?.id) ||
        ![identity.head, identity.merge].includes(deployment.sha) ||
        deployment.environment !== spec.environment ||
        !matchesDeploymentCreator(deployment.creator)
      )
        return null;
      const environmentPath = `${ROOT}/environments/${spec.environment}`;
      const [environment, rules] = await Promise.all([
        read(environmentPath),
        read(`${environmentPath}/deployment_protection_rules`),
      ]);
      const app = rules?.custom_deployment_protection_rules;
      if (
        environment?.id !== spec.id ||
        environment.name !== spec.environment ||
        environment.can_admins_bypass !== false ||
        rules?.total_count !== 1 ||
        !Array.isArray(app) ||
        app.length !== 1 ||
        app[0].id !== spec.ruleId ||
        app[0].enabled !== true ||
        app[0].app?.id !== APP_ID ||
        app[0].app?.slug !== "haide-factory-quota"
      )
        return null;
      const provider = { ...identity, jobId: job.jobId, deploymentId: deployment.id };
      verified = { ...provider, authorizationSource: "github-rest", deploymentStatusId: statusId };
      return provider;
    },
    async claimAvailable(proof) {
      return Boolean(await availableSnapshot(proof));
    },
    async claim(proof) {
      if (inspectOnly) return false;
      const snapshot = await availableSnapshot(proof);
      if (!snapshot) return false;
      // Competing callers must produce different Git commits even in the same second.
      const record = { version: 1, claimId, ...proof };
      signal?.throwIfAborted();
      const content = c.json(record);
      await store.save(snapshot.state, { [claimPath]: content }, snapshot.ref);
      committed = c.hash(content);
      verified = null;
      return true;
    },
    async approve(endpoint, body) {
      if (inspectOnly) throw Error("Inspection cannot issue a protection decision");
      const latest = await observeBound();
      if (
        approvalSent ||
        !committed ||
        !verified ||
        !latest ||
        !same(latest.identity, identity) ||
        c.hash(c.json({ version: 1, claimId, ...verified })) !== committed ||
        endpoint !== `${runPath}/deployment_protection_rule` ||
        !same(body, { environment_name: spec.environment, state: "approved" })
      )
        throw Error("Native protection authorization changed");
      await store.readJson(claimPath, latest.snapshot.ref, committed);
      if ((await store.read()).ref !== latest.snapshot.ref)
        throw Error("Native protection ledger changed");
      signal?.throwIfAborted();
      if (approvalSent) throw Error("Native protection approval already sent");
      approvalSent = true;
      return requestApproval(endpoint, body);
    },
  });
}

module.exports = { claimAndApproveWaitingJob, owner };
