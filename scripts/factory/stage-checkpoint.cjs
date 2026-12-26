const c = require("./lifecycle-contract.cjs");
const {
  boundStageFingerprint,
  validDispatch,
  numericId,
} = require("./stage-dispatch-contract.cjs");
const { validCompletion } = require("./stage-outcome-evidence.cjs");

const hold = () => ({ ok: false, reason: "CHECKPOINT_UNTRUSTED" });

function createCodeRecovery({ store, checkpointStore, cleanCheckout }) {
  return async (grant, signal) => {
    if (grant?.role !== "code" || !c.stringMatch(c.ID, grant.lifecycleId)) return hold();
    grant = structuredClone(grant);
    const id = grant.lifecycleId;
    const apply = cleanCheckout?.apply;
    const clean = () =>
      cleanCheckout?.clean === true &&
      cleanCheckout.base === grant.head &&
      typeof apply === "function" &&
      cleanCheckout.apply === apply;
    const allowed = (snapshot) =>
      !signal?.aborted &&
      !snapshot.legacy &&
      !snapshot.state.stopped &&
      !c.providerPauseReason(snapshot.state, "code", store.now());
    try {
      const snapshot = await store.read();
      if (!allowed(snapshot) || !clean()) return hold();
      const owner = snapshot.state.activeTickets[id];
      if (!validDispatch(owner?.dispatch) || owner.grantId !== grant.id) return hold();
      const ownership = boundStageFingerprint(snapshot, id);
      const { lifecycle } = await store.load(id, snapshot);
      const current = lifecycle.runnerBudget?.grants[grant.id];
      const run = current?.run;
      if (
        lifecycle.phase !== "code" ||
        lifecycle.status !== "running" ||
        lifecycle.head !== grant.head ||
        lifecycle.criteriaHash !== grant.acceptanceDigest ||
        lifecycle.policyId !== grant.policyId ||
        current?.status !== "reserved" ||
        current.phase !== "code" ||
        run?.runId !== owner.runId ||
        run.runAttempt !== owner.runAttempt ||
        !numericId(grant.identity?.jobId) ||
        !["workflowPath", "workflowSha", "head", "runId", "runAttempt"].every(
          (key) => run[key] === grant.identity[key]
        ) ||
        !Number.isSafeInteger(grant.reserved?.runnerMs) ||
        grant.reserved.runnerMs < 1 ||
        grant.reserved.runnerMs > current.runnerMs ||
        !require("./checkpoint.cjs").withinAllocation(grant, current)
      )
        return hold();

      const currentOwner = async () => {
        const fresh = await store.read();
        return allowed(fresh) && boundStageFingerprint(fresh, id) === ownership;
      };
      const replay = async () =>
        (await currentOwner()) && clean() ? { ok: true, mode: "replay" } : hold();
      const evidence = lifecycle.codeCheckpoint;
      if (!evidence) return await replay();
      const { ref, continuation } = evidence;
      if (continuation !== grant.id || ref.base !== grant.head) return hold();
      const previous = lifecycle.runnerBudget.grants[ref.grantId];
      const releaseId = "stage-release:" + c.hash(ref.grantId);
      const pointer = snapshot.state.mutations[releaseId];
      if (
        !previous.run ||
        previous.run.runId === run.runId ||
        pointer?.lifecycleId !== id ||
        pointer.operation !== "update"
      )
        return hold();
      const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
      c.validateLifecycle(receipt.lifecycle);
      if (
        receipt.mutationId !== releaseId ||
        receipt.operation !== "update" ||
        receipt.lifecycle?.id !== id ||
        receipt.lifecycle.providerWait?.grantId !== ref.grantId ||
        receipt.lifecycle.policyId !== lifecycle.policyId ||
        c.json(receipt.lifecycle.codeCheckpoint) !== c.json({ ref, continuation: null }) ||
        receipt.completion?.outcome !== "failed" ||
        !validCompletion(receipt.completion, {
          grantId: ref.grantId,
          runId: previous.run.runId,
          runAttempt: previous.run.runAttempt,
        })
      )
        return hold();
      if (
        ref.controllerVersion !== grant.controllerVersion ||
        ref.toolPolicyDigest !== grant.toolPolicyDigest ||
        !checkpointStore
      )
        return await replay();

      let applying = false;
      const restored = await checkpointStore.restoreCheckpoint({
        ref,
        expected: receipt.lifecycle.codeCheckpoint.ref,
        cleanCheckout: {
          get clean() {
            return clean();
          },
          get base() {
            return cleanCheckout.base;
          },
          async apply(patch) {
            if (!(await currentOwner()) || !clean()) throw Error("Checkpoint authority changed");
            applying = true;
            await apply.call(cleanCheckout, patch, signal);
          },
        },
      });
      if (restored?.ok === true && applying)
        return (await currentOwner()) ? { ok: true, mode: "restored" } : hold();
      return applying ? hold() : await replay();
    } catch {
      return hold();
    }
  };
}

module.exports = { createCodeRecovery };
