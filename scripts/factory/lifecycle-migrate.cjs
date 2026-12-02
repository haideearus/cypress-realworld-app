const c = require("./lifecycle-contract.cjs");
const active = require("./active-tickets.cjs");
const { REPOSITORY, validateState } = require("./policy.cjs");
const pinnedUsage = require("./legacy-usage-receipts.json");
const held = (reason) => ({ ok: false, reason });
function inventoryGate(state, expectedRef, inventory) {
  if (!state.stop) return "ADMISSIONS_NOT_STOPPED";
  if (
    !c.exact(inventory, [
      "sourceRef",
      "mainRef",
      "admissionsStopped",
      "workersComplete",
      "deploymentsComplete",
      "workers",
      "deployments",
      "evidenceDigest",
    ]) ||
    inventory.sourceRef !== expectedRef ||
    !c.stringMatch(c.SHA, inventory.mainRef) ||
    inventory.admissionsStopped !== true ||
    inventory.workersComplete !== true ||
    inventory.deploymentsComplete !== true ||
    !Array.isArray(inventory.workers) ||
    !Array.isArray(inventory.deployments) ||
    !c.stringMatch(c.DIGEST, inventory.evidenceDigest)
  )
    return "LEGACY_INVENTORY_INCOMPLETE";
  const workerOK = (w) =>
    c.exact(w, ["runId", "runAttempt", "status", "evidenceDigest"]) &&
    typeof w.runId === "string" &&
    /^[1-9]\d*$/.test(w.runId) &&
    Number.isSafeInteger(w.runAttempt) &&
    w.runAttempt >= 1 &&
    w.status === "completed" &&
    c.stringMatch(c.DIGEST, w.evidenceDigest);
  if (inventory.workers.some((w) => !workerOK(w))) return "LEGACY_WORKER_UNSETTLED";
  const required = [
    ...active.activeEntries(state),
    ...Object.values(state.grants).filter((g) => g.status === "reserved"),
    ...Object.values(state.featurePlans || {})
      .filter((g) => g.status === "reserved")
      .map((g) => ({ ...g, runAttempt: 1 })),
  ];
  if (
    required.some(
      (entry) =>
        !inventory.workers.some((w) => w.runId === entry.runId && w.runAttempt === entry.runAttempt)
    )
  )
    return "LEGACY_WORKER_UNSETTLED";
  if (
    inventory.deployments.some(
      (d) =>
        !c.exact(d, ["runId", "runAttempt", "status", "sideEffect", "evidenceDigest"]) ||
        typeof d.runId !== "string" ||
        !/^[1-9]\d*$/.test(d.runId) ||
        !Number.isSafeInteger(d.runAttempt) ||
        d.runAttempt < 1 ||
        d.status !== "completed" ||
        !["not-started", "reconciled"].includes(d.sideEffect) ||
        !c.stringMatch(c.DIGEST, d.evidenceDigest)
    )
  )
    return "LEGACY_DEPLOY_UNSETTLED";
  if (Object.values(state.tickets).some((t) => t.merge?.status === "intent"))
    return "LEGACY_SIDE_EFFECT_UNSETTLED";
  return null;
}

async function includePinnedUsage(store, usage, sources) {
  const resolved = { ...usage };
  for (const [sourceKey, anchor] of Object.entries(pinnedUsage)) {
    if (!sources.has(sourceKey)) continue;
    const receipt = await store.readJson(anchor.path, anchor.commit, anchor.sha256);
    if (
      receipt?.version !== 1 ||
      receipt.repository !== REPOSITORY ||
      !Number.isSafeInteger(receipt.ticket) ||
      sourceKey !== `issue:${receipt.ticket}` ||
      !Number.isSafeInteger(receipt.accountedRunnerMs) ||
      receipt.accountedRunnerMs <= 0 ||
      receipt.historicalCoverage !== "partial" ||
      receipt.admission !== "held" ||
      receipt.approvedWholeTicketCapMs !== null ||
      receipt.remainingRunnerMs !== null ||
      receipt.modelTokens !== null
    )
      c.fail("Invalid anchored legacy usage receipt");
    const derived = {
      consumed: { ...c.zero(), runnerMs: receipt.accountedRunnerMs },
      // The schema requires numbers. Incomplete coverage holds the root without an allowance.
      unknownAllocation: c.zero(),
      complete: false,
      evidenceDigest: anchor.sha256,
    };
    if (Object.hasOwn(usage, sourceKey) && c.hash(usage[sourceKey]) !== c.hash(derived))
      c.fail("Conflicting anchored legacy usage receipt");
    resolved[sourceKey] = derived;
  }
  return resolved;
}

// Inventory and usage must be supplied by a pinned trusted control-plane collector,
// never issue text, candidate artifacts or a model. This module is not wired live.
async function migrateV3({ store, expectedRef, inventory, legacyUsage, dryRun = true }) {
  if (typeof dryRun !== "boolean" || !c.stringMatch(c.SHA, expectedRef || ""))
    c.fail("Invalid migration request");
  const snapshot = await store.read();
  if (!snapshot.legacy) {
    if (snapshot.state.migration?.sourceRef !== expectedRef)
      c.fail("REF_CONFLICT: different migration parent", "REF_CONFLICT");
    const m = snapshot.state.migration;
    if (c.hash(inventory) !== m.inventoryDigest || !c.record(legacyUsage))
      c.fail("Migration replay identity changed");
    const report = await store.readJson(m.reportPath, snapshot.ref, m.reportDigest);
    if (c.hash(legacyUsage) !== m.usageDigest) {
      const sources = new Set(report.roots.map(({ sourceKey }) => sourceKey));
      const resolved = await includePinnedUsage(store, legacyUsage, sources);
      if (c.hash(resolved) !== m.usageDigest) c.fail("Migration replay identity changed");
    }
    return {
      ok: true,
      alreadyMigrated: true,
      ref: snapshot.ref,
      reportDigest: m.reportDigest,
      report,
    };
  }
  if (snapshot.ref !== expectedRef)
    c.fail("REF_CONFLICT: migration parent changed", "REF_CONFLICT");
  const legacy = validateState(snapshot.state),
    reason = inventoryGate(legacy, expectedRef, inventory);
  if (reason) return held(reason);
  if (!c.record(legacyUsage)) c.fail("Invalid legacy usage receipts");
  const imported = [
    ...Object.entries(legacy.tickets).map(([id, t]) => ({
      sourceKey:
        t.origin === "discovery-sweep"
          ? `discover:${t.discovery.head}:${t.discovery.charter}:${t.discovery.day}`
          : `issue:${id}`,
      kind: t.origin === "discovery-sweep" ? "discovery" : "ticket",
      issue: t.origin === "discovery-sweep" ? null : Number(id),
      head: t.head,
      criteriaHash: c.stringMatch(c.DIGEST, t.criteriaHash || "")
        ? t.criteriaHash
        : c.hash({ sourceRef: expectedRef, ticket: id }),
      status: t.status || "unknown",
      alias:
        t.origin === "dependency-pr"
          ? require("./dependency-contract.cjs").alertKey(t.branch)
          : null,
    })),
    ...Object.entries(legacy.featurePlans || {}).map(([week, g]) => ({
      sourceKey: `plan:${week}`,
      kind: "plan",
      issue: null,
      head: g.head,
      criteriaHash: c.hash({ sourceRef: expectedRef, week }),
      status: g.status,
    })),
  ];
  const sourceSet = new Set(imported.map((r) => r.sourceKey));
  if (Object.keys(legacyUsage).some((key) => !sourceSet.has(key)))
    c.fail("Invalid extraneous legacy usage receipt");
  const resolvedUsage = await includePinnedUsage(store, legacyUsage, sourceSet);
  const state = c.emptyV3(),
    files = {},
    records = [];
  for (const { alias, ...source } of imported) {
    if (Object.hasOwn(state.sources, source.sourceKey))
      c.fail("MIGRATION_SOURCE_COLLISION: reconcile duplicate historical scope");
    const usage = resolvedUsage[source.sourceKey];
    if (
      usage !== undefined &&
      (!c.exact(usage, ["consumed", "unknownAllocation", "complete", "evidenceDigest"]) ||
        typeof usage.complete !== "boolean" ||
        !c.stringMatch(c.DIGEST, usage.evidenceDigest))
    )
      c.fail("Invalid legacy usage receipt");
    const consumed = usage ? c.validateResources(usage.consumed) : c.zero(),
      reserved = usage ? c.validateResources(usage.unknownAllocation) : c.zero();
    if (usage?.complete && c.KEYS.some((k) => reserved[k] !== 0))
      c.fail("Complete legacy usage cannot have unknown allocation");
    const record = {
      ...source,
      id: c.resolveRoot({ sourceKey: source.sourceKey, criteriaHash: source.criteriaHash }).id,
      phase: source.kind === "plan" ? "plan" : source.kind === "discovery" ? "discover" : "triage",
      policyId: "legacy-unselected",
      approved: c.sum(consumed, reserved),
      consumed,
      reserved,
      reviewReserve: c.zero(),
      nextEligibleAt: null,
      reason: usage?.complete ? "HOLD_POLICY_NOT_SELECTED" : "LEGACY_USAGE_UNKNOWN",
      amendments: [],
      legacy: {
        sourceRef: expectedRef,
        stateDigest: c.hash(legacy),
        usageComplete: usage?.complete === true,
        evidenceDigest: usage?.evidenceDigest || null,
        status: source.status,
      },
      status: usage?.complete ? "held-resources" : "held-evidence",
    };
    c.validateLifecycle(record);
    const path = `lifecycles/${record.id}.json`,
      content = c.json(record);
    files[path] = content;
    state.sources[record.sourceKey] = record.id;
    if (alias) {
      const key = "dependency-alert:" + alias;
      if (Object.hasOwn(state.sources, key))
        c.fail("MIGRATION_SOURCE_COLLISION: reconcile duplicate historical dependency scope");
      state.sources[key] = record.id;
    }
    state.lifecycleIndex[record.id] = { path, digest: c.hash(content) };
    records.push(record);
  }
  const report = {
    version: 1,
    sourceRef: expectedRef,
    stateDigest: c.hash(legacy),
    inventoryDigest: c.hash(inventory),
    usageDigest: c.hash(resolvedUsage),
    roots: records.map((r) => ({
      id: r.id,
      sourceKey: r.sourceKey,
      digest: state.lifecycleIndex[r.id].digest,
      usageComplete: r.legacy.usageComplete,
    })),
    consumed: c.sum(c.zero(), ...records.map((r) => r.consumed)),
    unknownAllocation: c.sum(c.zero(), ...records.map((r) => r.reserved)),
  };
  const reportContent = c.json(report),
    reportDigest = c.hash(reportContent),
    reportPath = `migrations/${expectedRef}.json`;
  state.migration = {
    sourceRef: expectedRef,
    stateDigest: report.stateDigest,
    inventoryDigest: report.inventoryDigest,
    usageDigest: report.usageDigest,
    reportDigest,
    reportPath,
  };
  files[reportPath] = reportContent;
  c.validateLedgerV3(state);
  if (dryRun) return { ok: true, dryRun: true, ref: expectedRef, reportDigest, report };
  return {
    ok: true,
    dryRun: false,
    ref: await store.save(state, files, expectedRef),
    reportDigest,
    report,
  };
}
module.exports = { migrateV3, inventoryGate };
