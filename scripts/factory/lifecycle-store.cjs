const { ROOT, writeGitFiles } = require("./github.cjs");
const legacy = require("./policy.cjs");
const c = require("./lifecycle-contract.cjs");
// Only trusted controllers may instantiate with writes enabled. No workflow uses
// this new store until compatible readers, accounting and cutover gates exist.
class LifecycleStore {
  constructor(api, { writeEnabled = false, selectRunnerProfile } = {}) {
    if (typeof writeEnabled !== "boolean") c.fail("Invalid lifecycle write mode");
    Object.assign(this, { api, writeEnabled, selectRunnerProfile });
  }
  assertWritable() {
    if (!this.writeEnabled) c.fail("LIFECYCLE_WRITES_DISABLED", "LIFECYCLE_WRITES_DISABLED");
  }
  async readJson(path, ref, digest) {
    if (
      !c.stringMatch(c.SHA, ref || "") ||
      !/^[a-zA-Z0-9/_-]+\.json$/.test(path) ||
      path.includes("..")
    )
      c.fail("Invalid state reference");
    const file = await this.api.request("GET", `${ROOT}/contents/${path}?ref=${ref}`);
    if (
      file.type !== "file" ||
      file.encoding !== "base64" ||
      typeof file.content !== "string" ||
      file.content.length > 1500000
    )
      c.fail("Invalid state file");
    const content = Buffer.from(file.content, "base64").toString("utf8");
    if (Buffer.byteLength(content) > 1000000 || (digest && c.hash(content) !== digest))
      c.fail("Referenced payload digest mismatch");
    try {
      return JSON.parse(content);
    } catch {
      c.fail("Invalid state JSON");
    }
  }
  async read() {
    const ref = (await this.api.request("GET", `${ROOT}/git/ref/heads/factory/state`)).object?.sha;
    if (!c.stringMatch(c.SHA, ref || "")) c.fail("Invalid ledger reference");
    const state = await this.readJson("state.json", ref);
    if ([1, 2].includes(state?.version))
      return { state: legacy.validateState(state), ref, legacy: true };
    return { state: c.validateLedgerV3(state), ref, legacy: false };
  }
  async load(id, snapshot) {
    if (!c.stringMatch(c.ID, id || "")) c.fail("Invalid lifecycle id");
    const current = snapshot || (await this.read());
    if (current.legacy) c.fail("Lifecycle schema migration is required");
    const pointer = current.state.lifecycleIndex[id];
    if (!pointer) c.fail("Unknown lifecycle root");
    const lifecycle = c.validateLifecycle(
      await this.readJson(pointer.path, current.ref, pointer.digest)
    );
    if (lifecycle.id !== id || current.state.sources[lifecycle.sourceKey] !== id)
      c.fail("Lifecycle root identity mismatch");
    return { ref: current.ref, lifecycle };
  }
  async save(state, records, parent) {
    this.assertWritable();
    c.validateLedgerV3(state);
    if (!c.stringMatch(c.SHA, parent || "")) c.fail("Expected state reference is required");
    const files = { ...records, "state.json": c.json(state) };
    const next = await writeGitFiles(this.api, {
      parent,
      files,
      message: "Record atomic factory lifecycle state",
    });
    const saved = await this.api.request("PATCH", `${ROOT}/git/refs/heads/factory/state`, {
      sha: next,
      force: false,
    });
    if (saved.object?.sha !== next) c.fail("Lifecycle state write was not acknowledged");
    return next;
  }
  async replay(snapshot, id, mutationId, operation, intentDigest) {
    const pointer = snapshot.state.mutations[mutationId];
    if (!pointer) return null;
    if (pointer.lifecycleId !== id || pointer.operation !== operation)
      c.fail("Mutation identity conflict");
    const receipt = await this.readJson(pointer.path, snapshot.ref, pointer.digest);
    if (
      receipt.mutationId !== mutationId ||
      receipt.lifecycle?.id !== id ||
      receipt.operation !== operation ||
      receipt.intentDigest !== intentDigest
    )
      c.fail("Mutation receipt identity mismatch");
    c.validateLifecycle(receipt.lifecycle);
    return {
      ref: snapshot.ref,
      lifecycle: receipt.lifecycle,
      replayed: true,
      amendmentRequired: receipt.amendmentRequired,
    };
  }
  checkRef(snapshot, expectedRef) {
    if (!c.stringMatch(c.SHA, expectedRef || "") || expectedRef !== snapshot.ref)
      c.fail("REF_CONFLICT: reload and re-evaluate the stage", "REF_CONFLICT");
  }
  async persist(snapshot, lifecycle, mutationId, operation, extras = {}) {
    const state = structuredClone(snapshot.state),
      files = {};
    c.validateLifecycle(lifecycle);
    const path = `lifecycles/${lifecycle.id}.json`,
      content = c.json(lifecycle);
    files[path] = content;
    state.lifecycleIndex[lifecycle.id] = { path, digest: c.hash(content) };
    if (extras.sourceKey) state.sources[extras.sourceKey] = lifecycle.id;
    if (extras.stopped !== undefined) state.stopped = extras.stopped;
    if (extras.nativeCI !== undefined) {
      const ci = require("./native-ci-index.cjs");
      ci.validateIndex(extras.nativeCI, state.lifecycleIndex);
      ci.assertIndexUpdate(state.nativeCI || {}, extras.nativeCI, lifecycle);
      if (state.stopped) c.fail("Stopped ledger cannot reserve or bind native CI");
      state.nativeCI = structuredClone(extras.nativeCI);
    }
    if (extras.nativeMerges !== undefined) {
      const ci = require("./native-ci-index.cjs");
      if (
        state.stopped &&
        Object.entries(extras.nativeMerges).some(
          ([key, item]) =>
            c.json(item) !== c.json(state.nativeMerges?.[key]) && item.resolution === null
        )
      )
        c.fail("Stopped ledger cannot reserve main CI");
      ci.assertMergeUpdate(state.nativeMerges || {}, extras.nativeMerges, lifecycle);
      state.nativeMerges = structuredClone(extras.nativeMerges);
      ci.validateMergeIndex(state);
    }
    if (extras.activeTickets !== undefined) {
      for (const [previousId, owner] of Object.entries(state.activeTickets)) {
        const nextOwner = extras.activeTickets[previousId];
        if (previousId !== lifecycle.id && c.json(nextOwner) !== c.json(owner))
          c.fail("Cannot release or replace another lifecycle worker slot");
        if (nextOwner !== undefined && c.json(nextOwner) !== c.json(owner))
          c.fail("Worker owner must release before changing run, attempt or grant");
      }
      state.activeTickets = structuredClone(extras.activeTickets);
    }
    if (
      state.stopped &&
      Object.entries(state.activeTickets).some(
        ([id, owner]) => c.json(owner) !== c.json(snapshot.state.activeTickets[id])
      )
    )
      c.fail("Stopped ledger cannot acquire worker slot");
    const receipt = {
      mutationId,
      operation,
      intentDigest: extras.intentDigest,
      lifecycle,
      amendmentRequired: extras.amendmentRequired || false,
    };
    const mutationPath = `mutations/${c.hash(mutationId)}.json`,
      mutationContent = c.json(receipt);
    files[mutationPath] = mutationContent;
    state.mutations[mutationId] = {
      lifecycleId: lifecycle.id,
      path: mutationPath,
      digest: c.hash(mutationContent),
      operation,
    };
    c.validateLedgerV3(state);
    // Cross-file ownership is checked at the exact parent snapshot, before CAS.
    for (const id of Object.keys(state.activeTickets)) {
      const owned = id === lifecycle.id ? lifecycle : (await this.load(id, snapshot)).lifecycle;
      if (owned.status !== "running") c.fail("Worker slot must own a running lifecycle");
    }
    if (lifecycle.status === "running" && !Object.hasOwn(state.activeTickets, lifecycle.id))
      c.fail("Running lifecycle needs one worker slot");
    try {
      return {
        ref: await this.save(state, files, snapshot.ref),
        lifecycle,
        amendmentRequired: receipt.amendmentRequired,
        replayed: false,
      };
    } catch (error) {
      if ([409, 422].includes(error.status)) {
        await this.read();
        c.fail("REF_CONFLICT: reload and re-evaluate the stage", "REF_CONFLICT");
      }
      throw error;
    }
  }
  async admit({ expectedRef, mutationId, lifecycle, relatedRoots = [] }) {
    this.assertWritable();
    c.validateLifecycle(lifecycle);
    if (
      !c.stringMatch(c.MUTATION, mutationId || "") ||
      !Array.isArray(relatedRoots) ||
      relatedRoots.some((id) => !c.stringMatch(c.ID, id))
    )
      c.fail("Invalid admission identity");
    const snapshot = await this.read();
    if (snapshot.legacy) c.fail("Lifecycle schema migration is required");
    const existingId = snapshot.state.sources[lifecycle.sourceKey];
    const ids = [...new Set([...(existingId ? [existingId] : []), ...relatedRoots])];
    const roots = await Promise.all(
      ids.map(async (id) => (await this.load(id, snapshot)).lifecycle)
    );
    const resolved = c.resolveRoot({
      sourceKey: existingId ? roots[0].sourceKey : lifecycle.sourceKey,
      criteriaHash: lifecycle.criteriaHash,
      relatedRoots: roots,
    });
    const intentDigest = c.hash({ lifecycle, relatedRoots: [...relatedRoots].sort() });
    const replay = await this.replay(snapshot, resolved.id, mutationId, "admit", intentDigest);
    if (replay) return replay;
    this.checkRef(snapshot, expectedRef);
    let accepted = roots[0] || lifecycle;
    if (!roots.length && accepted.runnerBudget) {
      const lookup = this.selectRunnerProfile || require("./resource-policy.cjs").selectProfile;
      const profile = lookup(accepted.kind);
      if (profile?.ok !== true || profile.digest !== accepted.policyId)
        c.fail("Runner profile is not installed", "HOLD_POLICY_NOT_SELECTED");
      if (
        Object.keys(accepted.runnerBudget.grants).length ||
        c.KEYS.some((k) => accepted.consumed[k] || accepted.reserved[k])
      )
        c.fail("A new runner lifecycle cannot admit existing grants");
    }
    if (resolved.amendmentRequired) {
      accepted = structuredClone(accepted);
      accepted.amendments.push({ criteriaHash: lifecycle.criteriaHash, mutationId });
    }
    return this.persist(snapshot, accepted, mutationId, "admit", {
      sourceKey: lifecycle.sourceKey,
      intentDigest,
      amendmentRequired: resolved.amendmentRequired,
    });
  }
  async mutateLifecycle({ expectedRef, id, mutationId }, fn) {
    this.assertWritable();
    if (
      !c.stringMatch(c.ID, id || "") ||
      !c.stringMatch(c.MUTATION, mutationId || "") ||
      typeof fn !== "function"
    )
      c.fail("Invalid mutation identity");
    const snapshot = await this.read();
    if (snapshot.legacy) c.fail("Lifecycle schema migration is required");
    const intentDigest = c.hash({ id, mutationId });
    const replay = await this.replay(snapshot, id, mutationId, "update", intentDigest);
    if (replay) return replay;
    this.checkRef(snapshot, expectedRef);
    const before = (await this.load(id, snapshot)).lifecycle;
    const change = await fn({
      state: structuredClone(snapshot.state),
      lifecycle: structuredClone(before),
    });
    if (
      !c.record(change) ||
      !c.record(change.lifecycle) ||
      Object.keys(change).some(
        (k) => !["lifecycle", "activeTickets", "stopped", "nativeCI", "nativeMerges"].includes(k)
      )
    )
      c.fail("Invalid lifecycle mutation result");
    const after = c.validateLifecycle(change.lifecycle);
    if (before.runnerBudget || after.runnerBudget)
      require("./resource-policy.cjs").assertBudgetTransition(before, after);
    for (const key of [
      "id",
      "kind",
      "sourceKey",
      "issue",
      "criteriaHash",
      "policyId",
      "approved",
      "legacy",
    ])
      if (c.json(before[key]) !== c.json(after[key]))
        c.fail("Lifecycle identity and policy are immutable");
    if (
      before.legacy?.usageComplete === false &&
      c.KEYS.some((k) => after.reserved[k] < before.reserved[k])
    )
      c.fail("Unknown legacy allocation requires evidence-bearing reconciliation");
    if (c.KEYS.some((k) => after.consumed[k] < before.consumed[k]))
      c.fail("Consumed resources cannot decrease");
    if (c.json(after.amendments) !== c.json(before.amendments))
      c.fail("Criteria amendment requires admission receipt");
    return this.persist(snapshot, after, mutationId, "update", { ...change, intentDigest });
  }
}
module.exports = { LifecycleStore };
