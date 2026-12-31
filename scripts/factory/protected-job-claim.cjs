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

async function quotaRuleMatches(read, spec) {
  const environmentPath = `${ROOT}/environments/${spec.environment}`;
  const [environment, rules] = await Promise.all([
    read(environmentPath),
    read(`${environmentPath}/deployment_protection_rules`),
  ]);
  const app = rules?.custom_deployment_protection_rules;
  return (
    environment?.id === spec.id &&
    environment.name === spec.environment &&
    environment.can_admins_bypass === false &&
    rules?.total_count === 1 &&
    Array.isArray(app) &&
    app.length === 1 &&
    app[0].id === spec.ruleId &&
    app[0].enabled === true &&
    app[0].app?.id === APP_ID &&
    app[0].app?.slug === "haide-factory-quota"
  );
}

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
  durableSend = false,
  approvalWindowOpen = () => true,
  checkApprovalSend,
  approvalRecoveryStore = store,
  matchesDeploymentCreator = owner,
}) {
  let verified;
  let committed;
  const claimId = randomUUID();
  const deliveryPath = claimPath.replace(/\.json$/, "-delivery.json");
  let approvalSent = false;
  async function optionalRecord(path, snapshot) {
    try { return await store.readJson(path, snapshot.ref); }
    catch (error) { if (!notFound(error)) throw error; return undefined; }
  }
  const pendingDelivery = (claimDigest) => ({ version: 1, claimDigest, status: "pending" });
  async function restorePendingDelivery(sendingContent, pending) {
    const sendingDigest = c.hash(sendingContent);
    let current = await approvalRecoveryStore.read();
    for (let attempt = 0; attempt < 2; attempt++) {
      await approvalRecoveryStore.readJson(deliveryPath, current.ref, sendingDigest);
      await approvalRecoveryStore.readJson(claimPath, current.ref, committed.claimDigest);
      try {
        await approvalRecoveryStore.save(current.state, { [deliveryPath]: c.json(pending) }, current.ref);
        return;
      } catch (error) {
        if (attempt === 1 || error?.method !== "PATCH" || ![409, 422].includes(error.status))
          throw error;
        const latest = await approvalRecoveryStore.read();
        if (latest.ref === current.ref) throw error;
        current = latest;
      }
    }
  }
  async function availableSnapshot(proof) {
    const latest = await observeBound();
    if (!latest || !same(latest.identity, identity) || !verified || !same(proof, verified))
      return null;
    const snapshot = latest.snapshot;
    const existing = await optionalRecord(claimPath, snapshot);
    if (existing !== undefined) {
      if (!durableSend || !c.stringMatch(/^[a-f0-9-]{36}$/, existing?.claimId) ||
          !same(existing, { version: 1, claimId: existing.claimId, ...proof }) ||
          !same(await optionalRecord(deliveryPath, snapshot), pendingDelivery(c.hash(c.json(existing)))))
        return null;
    } else if (durableSend && (await optionalRecord(deliveryPath, snapshot)) !== undefined) {
      return null;
    }
    return (await store.read()).ref === snapshot.ref ? { snapshot, existing } : null;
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
      if (!(await quotaRuleMatches(read, spec))) return null;
      const provider = { ...identity, jobId: job.jobId, deploymentId: deployment.id };
      verified = { ...provider, authorizationSource: "github-rest", deploymentStatusId: statusId };
      return provider;
    },
    async claimAvailable(proof) {
      return Boolean(await availableSnapshot(proof));
    },
    async claim(proof) {
      if (inspectOnly) return false;
      const current = await availableSnapshot(proof);
      if (!current) return false;
      const { snapshot, existing } = current;
      // Competing callers must produce different Git commits even in the same second.
      const record = existing ?? { version: 1, claimId, ...proof };
      signal?.throwIfAborted();
      const content = c.json(record);
      const claimDigest = c.hash(content);
      if (existing === undefined) {
        const files = { [claimPath]: content };
        if (durableSend) files[deliveryPath] = c.json(pendingDelivery(claimDigest));
        await store.save(snapshot.state, files, snapshot.ref);
      }
      committed = { claimDigest, claimId: record.claimId };
      verified = null;
      return true;
    },
    async approve(endpoint, body, readCurrentProof) {
      if (inspectOnly) throw Error("Inspection cannot issue a protection decision");
      const latest = await observeBound();
      if (
        approvalSent ||
        !committed ||
        !verified ||
        !latest ||
        !same(latest.identity, identity) ||
        c.hash(c.json({ version: 1, claimId: committed.claimId, ...verified })) !== committed.claimDigest ||
        endpoint !== `${runPath}/deployment_protection_rule` ||
        !same(body, { environment_name: spec.environment, state: "approved" })
      )
        throw Error("Native protection authorization changed");
      const { snapshot } = latest;
      await store.readJson(claimPath, snapshot.ref, committed.claimDigest);
      if ((await store.read()).ref !== latest.snapshot.ref)
        throw Error("Native protection ledger changed");
      signal?.throwIfAborted();
      if (approvalSent) throw Error("Native protection approval already sent");
      approvalSent = true;
      if (durableSend) {
        if (typeof readCurrentProof !== "function")
          throw Error("Native protection verification unavailable");
        if (!approvalWindowOpen()) throw Error("Native protection approval window changed");
        const pending = pendingDelivery(committed.claimDigest);
        if (!same(await optionalRecord(deliveryPath, snapshot), pending))
          throw Error("Native protection approval delivery already started");
        async function verifyFinalProof() {
          const currentProof = await readCurrentProof();
          if (!currentProof ||
              c.hash(c.json({ version: 1, claimId: committed.claimId, ...currentProof })) !== committed.claimDigest)
            throw Error("Native protection authorization changed while preparing delivery");
        }
        // A callback may be retried after a saved claim only while delivery has
        // not started. A unique send ID makes simultaneous CAS writes compete.
        const sendingContent = c.json({ ...pending, status: "sending", sendId: claimId });
        try {
          const sendingRef = await store.save(snapshot.state, { [deliveryPath]: sendingContent }, snapshot.ref, {
            async beforeRef() {
              signal?.throwIfAborted();
              if ((await store.read()).ref !== snapshot.ref || !approvalWindowOpen())
                throw Error("Native protection approval window changed");
              signal?.throwIfAborted();
            },
          });
          await verifyFinalProof();
          if ((await store.read()).ref !== sendingRef)
            throw Error("Native protection authorization changed while recording delivery");
          if (checkApprovalSend) {
            await checkApprovalSend(endpoint, body);
            // Stop can advance the ledger while local checkout verification runs.
            if ((await store.read()).ref !== sendingRef)
              throw Error("Native protection authorization changed during send preflight");
            if (!approvalWindowOpen()) throw Error("Native protection approval window changed");
          }
          signal?.throwIfAborted();
        } catch (error) {
          // The callback has yet to start. Recheck the exact records before each restore.
          if (checkApprovalSend) await restorePendingDelivery(sendingContent, pending);
          throw error;
        }
      }
      return requestApproval(endpoint, body);
    },
  });
}

module.exports = { claimAndApproveWaitingJob, owner, quotaRuleMatches };
