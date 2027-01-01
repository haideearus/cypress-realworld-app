const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { crc32, gzipSync, inflateRawSync } = require("node:zlib");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { secretLike, validateChanges } = require("./artifacts.cjs");
const { scanFiles } = require("./secret-scan.cjs");
const { acceptedTicketIssue } = require("./feature-origin.cjs");
const { allowsRelative } = require("./role-policy.cjs");
const { collectCode, runtimeRoleFor } = require("./worker.cjs");
const { restoreBudgetProgress, validBudgetProgress } = require("./coding-progress.cjs");
const { runIncludedStage, readProviderWait, validIncludedWindow } = require("./model-runtime.cjs");
const { installedRoleCapability, controllerVersion } = require("./runtime-authority.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { boundStageFingerprint, numericId } = require("./stage-dispatch-contract.cjs");
const { identifyStageJobs } = require("./stage-read-job.cjs");
const { verifyReviewUsage, verifyReviewProviderWait } = require("./dependency-review-evidence.cjs");
const { heldCodeQueuedReason } = require("./pilot-runtime-scope.cjs");
const seed = require("./seeded-ticket-code.cjs");

const hold = (reason) => ({ ok: false, reason });
const profiles = require("./qualification-exercise.cjs");
const format = require("./publication-format.cjs");
const exerciseHold = "HOLD_QUALIFICATION_CHECKPOINT";
const checkpointErrors = Object.freeze({
  INVALID_EXERCISE_TEST: "test-not-accepted",
  SUBMISSION_MISSING: "submission-missing",
  SUBMISSION_INVALID: "submission-invalid",
  SOURCE_CHANGED: "source-changed",
  HOLD_PUBLICATION_FORMAT: "format-failed",
  CHECKPOINT_SCREENING: "checkpoint-screening",
  CHECKPOINT_SAVE: "checkpoint-save",
  CHECKPOINT_AUTHORITY: "authority-changed",
  CHECKPOINT_CHECKOUT: "checkout-failed",
  CHECKPOINT_RESTORE: "restore-failed",
  CHECKPOINT_APPLY: "apply-failed",
  CHECKPOINT_COMPARE: "comparison-failed",
});
const checkpointReasons = new Set([
  ...Object.values(checkpointErrors),
  "turn-not-observed", "exit-not-confirmed", "test-not-accepted",
  "restore-failed", "authority-changed", "incomplete-usage", "invalid-bundle",
]);
const marker = "Factory ordinary coding receipt ";
const maxPacketBytes = 96000;
// Repeated identities make usage snapshots much larger before compression. Only a
// metered grant can use the extra staging space. Do not grow the log or decoder.
const receiptLimit = allowance =>
  Number.isSafeInteger(allowance) && allowance > 0 ? 4 * maxPacketBytes : maxPacketBytes;
// JSON can expand each byte of bundle text and each path code unit to six bytes.
// The bundle and complete receipts share the original total decompression limit.
const maxDecodedCodeBytes = 6 * (500000 + 20000 + 50 * 240) + maxPacketBytes + 8192;
const gzipHeader = Buffer.from("1f8b08000000000000", "hex");
const packetLimit = "HOLD_ORDINARY_CODE_PACKET_LIMIT";
const claudeBudgetExhausted = "CLAUDE_RUN_BUDGET_EXHAUSTED";
const isCodePublicationHold = (reason) =>
  [packetLimit, seed.seedHold, claudeBudgetExhausted, exerciseHold, format.reason].includes(reason);
const chunkBytes = 3000;
const maxChunks = Math.ceil((maxPacketBytes * 4) / (3 * chunkBytes));
const maxObserverJobId = String(Number.MAX_SAFE_INTEGER);
const packetBytes = (packet) => Buffer.byteLength(JSON.stringify(packet));
const observedPacketBytes = (packet) => packetBytes({ ...packet, observerJobId: maxObserverJobId });

function ordinaryTicket(lifecycle) {
  return (
    lifecycle?.kind === "ticket" &&
    lifecycle.sourceKey === "issue:" + lifecycle.issue &&
    !lifecycle.legacy &&
    !lifecycle.featureOrigin &&
    !lifecycle.functionalOrigin &&
    !lifecycle.observationOrigin &&
    !lifecycle.observationTrial &&
    !lifecycle.dependencyOrigin
  );
}

const ordinaryWorker = (lifecycle) =>
  ordinaryTicket(lifecycle) &&
  Number.isSafeInteger(lifecycle.runnerBudget?.profile?.firstMainReserveMs) &&
  lifecycle.runnerBudget.profile.firstMainReserveMs > 0;

function codeIdentity(lifecycle, grant, jobId) {
  const { run } = grant;
  return {
    version: 1,
    lifecycleId: lifecycle.id,
    grantId: run.requestKey,
    head: grant.identity.head,
    criteriaHash: lifecycle.criteriaHash,
    runId: run.runId,
    runAttempt: run.runAttempt,
    jobId,
  };
}

function verifyCodeUsage(receipts, identity, run, start, end, options, capped) {
  const firstSession = receipts[0]?.sessionId;
  const secondIndex = receipts.findIndex(receipt => receipt?.sessionId !== firstSession);
  if (secondIndex < 0) return verifyReviewUsage(receipts, identity, run, start, end, options);
  if (!capped) return false;
  const first = receipts.slice(0, secondIndex);
  const last = first.at(-1);
  const next = receipts.slice(secondIndex);
  const boundary = Date.parse(last?.observedAt);
  const eventIds = new Set(receipts.map(receipt => receipt?.eventId));
  return eventIds.size === receipts.length && last?.reportedComplete === true &&
    Number.isSafeInteger(last.estimatedUsageMicroUsd) &&
    verifyReviewUsage(first, identity, run, start, boundary, { policyDigest: options.policyDigest }) &&
    verifyReviewUsage(next, identity, run, boundary, end, { ...options, policyDigest: last.policyDigest });
}

function validatePacket(packet, identity, run, start, end, policyDigest, maxBytes = maxPacketBytes, allowance) {
  const kind = Object.hasOwn(packet ?? {}, "providerWait")
    ? "providerWait"
    : Object.hasOwn(packet ?? {}, "runnerTimeout")
      ? "runnerTimeout"
      : Object.hasOwn(packet ?? {}, "publicationHold")
        ? "publicationHold"
        : "bundle";
  const truncated = kind === "runnerTimeout" && Object.hasOwn(packet, "receiptsTruncated");
  const unreported = kind === "providerWait" && Object.hasOwn(packet, "continuationUnreported");
  const fields = [...Object.keys(identity), kind, "receipts"];
  const progress = kind === "bundle" && Object.hasOwn(packet, "progress");
  if (progress) fields.push("progress");
  const exercise = profiles.forId(identity.lifecycleId);
  const qualifies = kind === "bundle" && identity.lifecycleId === exercise.lifecycleId &&
    identity.criteriaHash === exercise.criteriaHash;
  if (qualifies) fields.push("exercise");
  if (kind === "publicationHold" && packet.publicationHold === exerciseHold &&
      Object.hasOwn(packet, "checkpointReason")) {
    if (!checkpointReasons.has(packet.checkpointReason)) return false;
    fields.push("checkpointReason");
  }
  const window = kind === "bundle" && Object.hasOwn(packet, "includedWindow");
  if (window) fields.push("includedWindow");
  if (truncated) fields.push("receiptsTruncated");
  if (unreported) fields.push("continuationUnreported");
  if (
    !c.exact(packet, fields) ||
    !Object.entries(identity).every(([key, value]) => packet[key] === value) ||
    packetBytes(packet) > maxBytes ||
    !Array.isArray(packet.receipts) ||
    (maxBytes !== maxPacketBytes && packetBytes(packet.receipts) - 2 > receiptLimit(allowance))
  )
    return false;
  if (kind === "providerWait") {
    const last = packet.receipts.at(-1);
    return (
      verifyReviewProviderWait(packet.providerWait, start, end) &&
      (!unreported || (allowance && packet.continuationUnreported === true &&
        last?.kind === "final" && last.reportedComplete === false &&
        last.estimatedUsageMicroUsd < allowance &&
        packet.receipts.every(row => row?.sessionId === last.sessionId))) &&
      verifyCodeUsage(
        packet.receipts,
        identity,
        run,
        start,
        Date.parse(packet.providerWait.observedAt),
        {
          policyDigest,
          partial: !unreported,
        }, Boolean(allowance)
      )
    );
  }
  if (kind === "runnerTimeout") {
    return (
      packet.runnerTimeout === true &&
      (!truncated || packet.receiptsTruncated === true) &&
      verifyCodeUsage(packet.receipts, identity, run, start, end, {
        policyDigest,
        partial: truncated || packet.receipts.at(-1)?.kind !== "final",
      }, Boolean(allowance))
    );
  }
  if (kind === "publicationHold") {
    return maxBytes === maxDecodedCodeBytes && isCodePublicationHold(packet.publicationHold) &&
      (packet.publicationHold !== exerciseHold || (identity.lifecycleId === exercise.lifecycleId &&
        identity.criteriaHash === exercise.criteriaHash && exercise.validAllowance(allowance))) &&
      verifyCodeUsage(packet.receipts, identity, run, start, end, {
        policyDigest,
        partial: packet.publicationHold === claudeBudgetExhausted && packet.receipts.at(-1)?.kind !== "final",
      }, Boolean(allowance));
  }
  const { bundle } = packet;
  const { toolPolicy } = runtimeRoleFor({ phase: "code", head: identity.head });
  const finals = packet.receipts.filter(row => row?.kind === "final");
  return (
    c.exact(bundle, ["kind", "grantId", "base", "files", "evidence"]) &&
    (!qualifies || exercise.verifyExercise(packet, identity, allowance)) &&
    (!progress || validBudgetProgress(packet.progress, identity, finals, allowance,
      qualifies ? exercise.role(false, allowance) : toolPolicy)) &&
    (!window || (allowance && validIncludedWindow(packet.includedWindow, finals, start, end))) &&
    bundle.kind === "code" &&
    bundle.grantId === identity.grantId &&
    bundle.base === identity.head &&
    typeof bundle.evidence === "string" &&
    bundle.evidence.trim().length > 0 &&
    Buffer.byteLength(bundle.evidence) <= 20000 &&
    !secretLike(bundle.evidence) &&
    validateChanges(bundle.files).every(
      (file) =>
        allowsRelative(toolPolicy, file.path) &&
        c.exact(file, file.deleted === true ? ["path", "deleted"] : ["path", "mode", "content"])
    ) &&
    (!allowance || (finals.every(row => row.reportedComplete === true &&
      Number.isSafeInteger(row.estimatedUsageMicroUsd)) &&
      finals.reduce((total, row) => total + row.estimatedUsageMicroUsd, 0) <= allowance)) &&
    verifyCodeUsage(packet.receipts, identity, run, start, end, { policyDigest }, Boolean(allowance))
  );
}

function losslessCodePacket(packet) {
  return packet?.version === 1 &&
    (!Object.hasOwn(packet, "runnerTimeout") &&
      ["bundle", "providerWait", "publicationHold"].some(key => Object.hasOwn(packet, key)));
}

function compressCodePacket(packet, dispatchNonce) {
  if (!c.stringMatch(c.DIGEST, dispatchNonce)) return null;
  const raw = JSON.stringify(packet);
  const wire = {
    version: 2,
    codec: "gzip",
    nonce: dispatchNonce,
    decodedBytes: Buffer.byteLength(raw),
    decodedDigest: c.hash(raw),
    payload: gzipSync(raw).toString("base64"),
  };
  // The observer adds this field outside the compressed body, so its space is exact.
  return observedPacketBytes(wire) <= maxPacketBytes ? wire : null;
}

function decodeCodePacket(wire, dispatchNonce) {
  if (wire?.version !== 2) return wire;
  if (
    !c.exact(wire, ["version", "codec", "nonce", "decodedBytes", "decodedDigest", "payload"]) ||
    wire.codec !== "gzip" ||
    !c.stringMatch(c.DIGEST, dispatchNonce) || wire.nonce !== dispatchNonce ||
    !c.stringMatch(c.DIGEST, wire.decodedDigest) ||
    !Number.isSafeInteger(wire.decodedBytes) ||
    wire.decodedBytes <= 0 || wire.decodedBytes > maxDecodedCodeBytes ||
    typeof wire.payload !== "string" || wire.payload.length > maxPacketBytes
  ) return null;
  const compressed = Buffer.from(wire.payload, "base64");
  if (
    compressed.toString("base64") !== wire.payload ||
    compressed.length < 20 ||
    !compressed.subarray(0, gzipHeader.length).equals(gzipHeader) ||
    compressed.readUInt32LE(compressed.length - 4) !== wire.decodedBytes
  ) return null;
  try {
    // Reject gzip metadata, concatenated members and trailing opaque bytes. The OS byte may vary.
    const body = compressed.subarray(10, -8);
    const { buffer: bytes, engine } = inflateRawSync(body, { info: true, maxOutputLength: wire.decodedBytes });
    if (engine.bytesWritten !== body.length || bytes.length !== wire.decodedBytes ||
      crc32(bytes) !== compressed.readUInt32LE(compressed.length - 8)) return null;
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (c.hash(raw) !== wire.decodedDigest || secretLike(raw)) return null;
    const packet = JSON.parse(raw);
    return losslessCodePacket(packet) && JSON.stringify(packet) === raw ? packet : null;
  } catch {
    return null;
  }
}

function watchdogPacket(identity, receipts, droppedReceipts) {
  const packet = { ...identity, runnerTimeout: true, receipts };
  if (!droppedReceipts && observedPacketBytes(packet) <= maxPacketBytes) return packet;

  const bounded = { ...packet, receiptsTruncated: true, receipts: [] };
  let bytes = observedPacketBytes(bounded);
  // Keep the contiguous prefix. A final receipt cannot cover usage across an omitted event.
  for (const receipt of receipts) {
    bytes += packetBytes(receipt) + (bounded.receipts.length ? 1 : 0);
    if (bytes > maxPacketBytes || receipt.kind === "final") break;
    bounded.receipts.push(receipt);
  }
  return bounded;
}

async function screenedBundle(bundle, scan) {
  const files = bundle.files.filter((file) => !file.deleted);
  return (
    (await scan([...files, { path: "factory-coding-evidence.txt", content: bundle.evidence }]))
      ?.clean === true
  );
}

function encodeCodeReceipt(receipt) {
  const raw = JSON.stringify(receipt);
  if (Buffer.byteLength(raw) > maxPacketBytes || secretLike(raw))
    throw Error("Unsafe coding receipt");
  const encoded = Buffer.from(raw).toString("base64");
  const chunks = encoded.match(new RegExp(`.{1,${chunkBytes}}`, "g"));
  return chunks.map((part, i) => `${marker}${i + 1}/${chunks.length} ${part}`).join("\n");
}

function readCodeReceipt({ log, lifecycle, grant, evidence, witness, dispatchNonce, publication }) {
  const model = evidence.jobs.find(({ key }) => key === "stage");
  const observer = evidence.jobs.find(({ key }) => key === "observe");
  if (
    !ordinaryTicket(lifecycle) ||
    witness?.outcome !== "passed" ||
    model?.conclusion !== "success" ||
    observer?.conclusion !== "success" ||
    !numericId(model.jobId) ||
    !numericId(observer.jobId) ||
    model.jobId === observer.jobId ||
    typeof log !== "string" ||
    Buffer.byteLength(log) > 262144
  )
    return null;
  const lines = log
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z[ \t]+/, ""))
    .filter((line) => line.startsWith(marker));
  if (!lines.length || lines.length > maxChunks) return null;
  const pieces = lines.map((line, i) => {
    const m = /^(\d+)\/(\d+) ([A-Za-z0-9+/=]+)$/.exec(line.slice(marker.length));
    return m &&
      m[1] === String(i + 1) &&
      m[2] === String(lines.length) &&
      m[3].length <= chunkBytes &&
      (i === lines.length - 1 || m[3].length === chunkBytes)
      ? m[3]
      : null;
  });
  if (pieces.includes(null)) return null;
  try {
    const encoded = pieces.join("");
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length > maxPacketBytes || bytes.toString("base64") !== encoded) return null;
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const receipt = JSON.parse(raw);
    if (receipt?.version === 2 && JSON.stringify(receipt) !== raw) return null;
    const { observerJobId, ...wire } = receipt;
    const identity = codeIdentity(lifecycle, grant, model.jobId);
    const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
    if (observerJobId !== observer.jobId) return null;
    const packet = decodeCodePacket(wire, dispatchNonce);
    const maxBytes = wire.version === 2 ? maxDecodedCodeBytes : maxPacketBytes;
    return packet && validatePacket(packet, identity, grant.run, Date.parse(model.startedAt), end,
      undefined, maxBytes, grant.claudeUsageMicroUsd) &&
      (packet.publicationHold !== claudeBudgetExhausted || Boolean(grant.claudeUsageMicroUsd)) &&
      (packet.publicationHold !== seed.seedHold || seed.matchesSeedContext(lifecycle, grant)) &&
      ((packet.publicationHold !== seed.seedHold && !seed.usesSeedEvidence(packet.bundle)) ||
        seed.hasReportedSeedUsage(packet.receipts)) &&
      (!packet.bundle || !seed.usesSeedEvidence(packet.bundle) ||
        seed.verifySeedBundle(packet.bundle, seed.seedReceiptContext(lifecycle, grant, publication), grant))
      ? packet : null;
  } catch {
    return null;
  }
}

function checkoutGit(cwd, ...args) {
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 2000,
  }).trim();
}

function writeIssueInput(cwd, head, issue) {
  if (
    checkoutGit(cwd, "rev-parse", "HEAD") !== head ||
    checkoutGit(cwd, "status", "--porcelain", "--untracked-files=normal")
  )
    throw Error("Coding workspace does not match the clean protected head");
  fs.mkdirSync(path.join(cwd, ".factory-input"), { mode: 0o700 });
  fs.mkdirSync(path.join(cwd, ".factory-output"), { mode: 0o700 });
  fs.writeFileSync(
    path.join(cwd, ".factory-input", "context.json"),
    c.json({
      ticket: { number: issue.number, title: issue.title, body: issue.body || "" },
      head,
    }),
    { flag: "wx", mode: 0o600 }
  );
}

async function runTicketCode({
  store,
  api,
  inputs,
  env,
  services,
  mode,
  prior,
  now = Date.now,
  transport = createStageTransport({ now }),
  scan = scanFiles,
  sleep = delay,
  runtimeOptions,
  signal,
}) {
  const observe = mode === "observe-code";
  const usesModel = mode === "code";
  const jobKey = observe ? "observe" : "stage";
  if (
    !["code-evidence", "code", "observe-code"].includes(mode) ||
    env.GITHUB_JOB !== jobKey ||
    (!usesModel && env.CLAUDE_CODE_OAUTH_TOKEN)
  )
    return hold("HOLD_ORDINARY_CODE_PROVENANCE");
  let restored;
  try {
    const authorize = () => transport.authorize({ store, api, inputs, env, services });
    let permission = await authorize();
    for (
      let tries = 0;
      !observe && tries < 4 && permission.reason === "HOLD_STAGE_BIND_PENDING";
      tries++
    ) {
      await sleep(2000);
      permission = await authorize();
    }
    if (!permission.ok) return permission;
    if (permission.phase !== "code") return hold("HOLD_ORDINARY_CODE_PROVENANCE");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return hold("FACTORY_STOPPED");
    const { lifecycle } = await store.load(permission.lifecycleId, snapshot);
    const dispatchNonce = snapshot.state.activeTickets[lifecycle.id]?.dispatch?.nonce;
    const grant = lifecycle.runnerBudget?.grants?.[permission.grantId];
    const run = grant?.run;
    if (
      !ordinaryTicket(lifecycle) ||
      grant?.phase !== "code" ||
      grant.status !== "reserved" ||
      run?.head !== lifecycle.head ||
      run.workflowSha !== lifecycle.head ||
      permission.ownership !== boundStageFingerprint(snapshot, lifecycle.id)
    )
      return hold("HOLD_ORDINARY_CODE_PROVENANCE");
    const jobFor = (current) => identifyStageJobs(api, run, current, jobKey, now());
    const job = await jobFor(permission);
    if (!job) return hold("HOLD_STAGE_JOB_PROVENANCE");
    const identity = codeIdentity(lifecycle, grant, job.jobId);
    const cost = assertZeroCostConfig({ env, services, requiresModel: usesModel, now: now() });
    const pilot = (view, at = now()) =>
      require("./pilot-stage.cjs").authorizedFirstPassStage({
        checkpoint: "bound",
        store, snapshot: view, services, state: view.state, jobId: job.jobId, evidenceOnly: observe,
        lifecycle,
        grant,
        env,
        controllerSha: run.workflowSha,
        now: at,
      });
    const refresh = async ({ useCleanupWindow = false } = {}) => {
      const current = await authorize();
      if (!current.ok) return current;
      const [issue, main, active] = await Promise.all([
        api.request("GET", ROOT + "/issues/" + lifecycle.issue),
        api.request("GET", ROOT + "/git/ref/heads/main"),
        jobFor(current),
      ]);
      if (
        current.ownership !== permission.ownership ||
        active?.currentJobId !== job.currentJobId ||
        active.jobId !== job.jobId ||
        active.jobStartedAt !== job.jobStartedAt ||
        (observe && active.modelEndedAt !== job.modelEndedAt)
      )
        return hold("HOLD_STAGE_CHANGED");
      if (
        main?.object?.sha !== lifecycle.head ||
        !(await acceptedTicketIssue({
          api,
          store,
          lifecycle,
          issue,
          readyOwner: true,
          activityIssue: Number(env.FACTORY_ACTIVITY_ISSUE_NUMBER),
        }))
      )
        return hold("HOLD_ORDINARY_CODE_SOURCE");
      const fresh = await store.read();
      if (fresh.legacy || fresh.state.stopped) return hold("FACTORY_STOPPED");
      if (boundStageFingerprint(fresh, lifecycle.id) !== permission.ownership)
        return hold("HOLD_STAGE_CHANGED");
      const evidenceDeadline = useCleanupWindow
        ? job.jobDeadline
        : job.jobDeadline - job.jobCleanupMs;
      if (now() >= evidenceDeadline) return hold("RUNNER_RESOURCES_EXHAUSTED");
      const currentCost = assertZeroCostConfig({
        env,
        services,
        requiresModel: usesModel,
        now: now(),
      });
      return currentCost.policyDigest === cost.policyDigest
        ? { ok: true, issue, policyDigest: currentCost.policyDigest }
        : hold("HOLD_COST_CONFIGURATION");
    };
    const ready = await refresh();
    if (!ready.ok) return ready;
    if (observe) {
      if (typeof prior !== "string") return hold("HOLD_ORDINARY_CODE_RESULT");
      if (Buffer.byteLength(prior) > maxPacketBytes)
        return hold("HOLD_ORDINARY_CODE_OBSERVER_PACKET_LIMIT");
      if (secretLike(prior)) return hold("HOLD_ORDINARY_CODE_RESULT");
      const wire = JSON.parse(prior);
      if (wire?.version === 2 && JSON.stringify(wire) !== prior) return hold("HOLD_ORDINARY_CODE_RESULT");
      const packet = decodeCodePacket(wire, dispatchNonce);
      const historicalCapability = seed.matchesSeedContext(lifecycle, grant)
        ? await pilot(snapshot, job.modelStartedAt) : null;
      const seeded = seed.seedFor(lifecycle, grant, historicalCapability);
      if (
        !packet || !validatePacket(
          packet,
          identity,
          run,
          job.modelStartedAt,
          job.modelEndedAt,
          cost.policyDigest,
          wire.version === 2 ? maxDecodedCodeBytes : maxPacketBytes,
          grant.claudeUsageMicroUsd
        ) ||
        (packet.publicationHold === claudeBudgetExhausted && !grant.claudeUsageMicroUsd) ||
        (packet.publicationHold === seed.seedHold && !seeded) ||
        ((packet.publicationHold === seed.seedHold || seed.usesSeedEvidence(packet.bundle)) &&
          !seed.hasReportedSeedUsage(packet.receipts)) ||
        (packet.bundle &&
          ((seed.matchesSeedContext(lifecycle, grant) && !historicalCapability) ||
            !seed.verifySeedBundle(packet.bundle, lifecycle, grant, seeded) ||
            !(await screenedBundle(packet.bundle, scan))))
      )
        return hold("HOLD_ORDINARY_CODE_RESULT");
      const confirmed = await refresh();
      if (!confirmed.ok) return confirmed;
      const receipt = { ...wire, observerJobId: job.currentJobId };
      if (packetBytes(receipt) > maxPacketBytes)
        return hold("HOLD_ORDINARY_CODE_OBSERVER_PACKET_LIMIT");
      return { ok: true, receipt };
    }

    const manualPilot = require("./manual-v3-pilot.cjs").manualPilotMode(env);
    const capability = manualPilot || lifecycle.reason === heldCodeQueuedReason
      ? await pilot(snapshot)
      : runtimeOptions?.capability ?? installedRoleCapability("code") ?? await pilot(snapshot);
    if (!capability) return hold("HOLD_RUNTIME_CAPABILITY");
    const seeded = seed.seedFor(lifecycle, grant, capability);
    const seedRunway = () => {
      const handoff = require("./ordinary-handoff.cjs").readHandoff(env);
      return seed.hasSeedRunway(lifecycle, capability, services, now(),
        handoff ? Date.parse(handoff.expiresAt) : Infinity);
    };
    if (seeded && !seedRunway()) return hold("HOLD_ORDINARY_CODE_SEED_RUNWAY");
    if (!usesModel) return { ok: true };
    const runnerDeadlineAt =
      job.jobDeadline - 999 - Math.max(0, job.jobCleanupMs - capability.cleanupReserveMs);
    const remaining = runnerDeadlineAt - now();
    if (remaining <= capability.cleanupReserveMs) return hold("RUNNER_RESOURCES_EXHAUSTED");
    const input = c.json({ title: ready.issue.title, body: ready.issue.body || "" });
    if (
      Buffer.byteLength(input) > 16000 ||
      secretLike(input) ||
      (await scan([{ path: "coding-input.json", content: input }]))?.clean !== true
    )
      return hold("HOLD_ORDINARY_CODE_SOURCE");
    let cwd = env.GITHUB_WORKSPACE;
    writeIssueInput(cwd, lifecycle.head, ready.issue);
    const { toolPolicy: ordinaryPolicy, prompt } = seeded
      ? seed.seedRole(lifecycle.head, seed.applySeed(cwd, lifecycle.head))
      : runtimeRoleFor({ phase: "code", head: lifecycle.head });
    const { workflowPath, workflowSha, runId, runAttempt, head } = run;
    const receipts = [];
    let receiptBytes = 0;
    let droppedReceipts = false;
    let seedVerdict;
    const allowance = grant.claudeUsageMicroUsd;
    const exercise = profiles.forId(lifecycle.id);
    const qualifies = capability.version === 3 && exercise.selected(capability.scope);
    if (qualifies && (seeded || !exercise.controls(env) || allowance !== exercise.allowance(capability.scope) ||
        lifecycle.id !== exercise.lifecycleId || lifecycle.criteriaHash !== exercise.criteriaHash))
      return hold("HOLD_RUNTIME_CAPABILITY");
    let toolPolicy = qualifies ? exercise.role(false, allowance) : ordinaryPolicy;
    const recoveryReserve = !seeded && (capability.version === 2 || qualifies) && allowance >= 600000
      ? Math.floor(allowance / 4) : 0;
    const grantFor = estimate => ({
      id: run.requestKey,
      lifecycleId: lifecycle.id,
      role: "code",
      head,
      policyId: lifecycle.policyId,
      reserved: { ...c.zero(), runnerMs: remaining },
      identity: { workflowPath, workflowSha, runId, runAttempt, jobId: job.jobId, head },
      controllerVersion: controllerVersion(),
      acceptanceDigest: lifecycle.criteriaHash,
      toolPolicyDigest: c.hash(toolPolicy),
      ...(estimate === undefined ? {} : { claudeUsageMicroUsd: estimate }),
    });
    const runCode = (codePrompt, estimate, confirmBudgetCleanup = false, resume) => runIncludedStage(
      {
        role: "code",
        prompt: codePrompt,
        toolPolicy,
        confirmBudgetCleanup,
        ...(resume ? { exerciseResume: resume } : {}),
        runnerDeadlineAt,
        signal,
        grant: grantFor(estimate),
        onReceipt(receipt) {
          if (droppedReceipts) return;
          receiptBytes += packetBytes(receipt) + (receipts.length ? 1 : 0);
          if (receiptBytes > receiptLimit(allowance)) droppedReceipts = true;
          else receipts.push(receipt);
        },
      },
      {
        ...runtimeOptions,
        capability,
        env: restored ? { ...env, GITHUB_WORKSPACE: cwd } : env,
        services,
        now,
        ...(seeded ? { onStructuredOutput(output) { seedVerdict = seed.validateSeedVerdict(output); } } : {}),
        async authorizeLaunch() {
          const current = await refresh();
          if (!current.ok || capability.version !== 3) return current;
          const fresh = await store.read();
          if (c.json(await pilot(fresh)) !== c.json(capability)) return hold("HOLD_RUNTIME_CAPABILITY");
          return seeded && !seedRunway() ? hold("HOLD_ORDINARY_CODE_SEED_RUNWAY") : current;
        },
      }
    );
    let result = await runCode(qualifies ? exercise.openingPrompt(cwd, allowance) : prompt,
      recoveryReserve ? allowance - recoveryReserve : allowance,
      recoveryReserve > 0);
    const firstFinal = receipts.at(-1);
    const firstWindow = result.includedWindow;
    let continuationUnreported = false;
    let checkpointReason = result.reason !== "QUALIFICATION_TURN_LIMIT" ? "turn-not-observed"
      : !result.continuationReady ? "exit-not-confirmed" : "incomplete-usage";
    if (recoveryReserve && (!qualifies || result.reason === "QUALIFICATION_TURN_LIMIT") &&
        result.continuationReady && !droppedReceipts &&
        firstFinal?.reportedComplete && firstFinal.estimatedUsageMicroUsd > 0) {
      const remainder = allowance - firstFinal.estimatedUsageMicroUsd;
      if (remainder >= recoveryReserve / 2 && !signal?.aborted) {
        try {
          checkpointReason = "restore-failed";
          restored = await restoreBudgetProgress({
            source: cwd, interruption: result,
            grant: grantFor(allowance - recoveryReserve),
            reservation: grant,
            policy: toolPolicy,
            scan,
            authorize: refresh,
            prepare: (clean) => writeIssueInput(clean, head, ready.issue),
            signal,
          });
          checkpointReason = restored?.testDigest ? "authority-changed" : "test-not-accepted";
        } catch (error) {
          if (Object.hasOwn(checkpointErrors, error?.code)) checkpointReason = checkpointErrors[error.code];
          // Settle the interrupted query without publishing or retrying unscreened progress.
        }
      }
      if (restored && (!qualifies || restored.testDigest) && (await refresh()).ok) {
        cwd = restored.cwd;
        if (qualifies) toolPolicy = exercise.role(true);
        const instruction = qualifies
          ? "The accepted regression test at " + exercise.testFile + " was restored and is read-only. " +
            (exercise.receiverIdentity
              ? "Read it and fix just receiverIsCurrentUser in " + exercise.sourceFile +
                ". Only identical nonblank string IDs may match. Do not trim IDs for comparison or mutate the inputs."
              : exercise.displayName
              ? "Read it and fix just formatFullName in " + exercise.sourceFile +
                ". Trim the ends of each name, omit blank parts and join with one space. Preserve internal spaces, order, punctuation, and the fallback for missing fields. Do not mutate the input or edit other helpers. Remove any imports made unused by this change."
              : exercise.amountBounds
              ? "Read it and fix just transactionsWithinAmountRange in " + exercise.sourceFile +
                ". Respect zero, inclusive endpoints, numeric strings and reversed bounds. Leave absent filters and other helpers unchanged. Remove the unused inRange import if necessary."
              : exercise.calendarDate
              ? "Read it and fix just the calendar year in getDateParts in " + exercise.sourceFile +
                ". Preserve the existing timezone and local clock fields."
              : exercise.exactFunds
              ? "Read it and fix only hasSufficientFunds in " + exercise.sourceFile +
                ". An exact balance covers a positive payment. Preserve cents precision and all other helpers."
              : (exercise.label ? "Implement only the visible label formatting fix in " :
                "Read it and implement only the conversion fix in ") + exercise.sourceFile +
                ". Keep real upward rounding.") + " Write the required evidence file."
          : "Inspect the existing uncommitted changes first. Keep valid progress and finish the smallest remaining part of the same ticket.";
        result = await runCode(prompt + "\n" + instruction, remainder, false,
          qualifies ? { outcome: result, restored } : undefined);
        if (signal?.aborted || ["STOPPED", "FACTORY_STOPPED"].includes(result.reason))
          return hold(result.reason || "STOPPED");
        // If the second session never reports, the first receipt cannot settle the whole grant.
        if (receipts.at(-1) === firstFinal) {
          firstFinal.complete = false;
          firstFinal.reportedComplete = false;
          continuationUnreported = Boolean(readProviderWait(result));
          if (!continuationUnreported) result = { reason: claudeBudgetExhausted };
        } else if (result.status !== "completed" && !readProviderWait(result) &&
          result.reason !== "RUNNER_RESOURCES_EXHAUSTED") {
          result = { reason: claudeBudgetExhausted };
        }
      }
    }
    const observed = readProviderWait(result);
    const runnerTimeout =
      result.status === "held-resources" &&
      result.reason === "RUNNER_RESOURCES_EXHAUSTED" &&
      result.usageComplete === false &&
      result.reservedRetained === true;
    const incompleteExercise = qualifies && !observed && !runnerTimeout &&
      (result.reason === "QUALIFICATION_TURN_LIMIT" ||
        (result.status === "completed" && !restored?.testDigest));
    const claudeBudgetHold = result.reason === claudeBudgetExhausted || incompleteExercise;
    const seedResult = seeded && !observed && !runnerTimeout && !claudeBudgetHold;
    const invalidSeedOutput = seedResult && result.reason === "HOLD_OUTPUT_EVIDENCE";
    if (result.status !== "completed" && !observed && !runnerTimeout && !invalidSeedOutput && !claudeBudgetHold)
      return hold(result.reason || "HOLD_ORDINARY_CODE_RESULT");
    if (!runnerTimeout && droppedReceipts) return hold("HOLD_ORDINARY_CODE_RECEIPT_LIMIT");
    if (seedResult && !seed.hasReportedSeedUsage(receipts)) return hold("HOLD_ORDINARY_CODE_USAGE");
    let seedBundle;
    if (seedResult && result.status === "completed" && seedVerdict) {
      try {
        fs.writeFileSync(path.join(cwd, ".factory-output", "evidence.md"), seed.seedEvidence(seedVerdict),
          { flag: "wx", mode: 0o600 });
        const bundle = collectCode({ cwd, grantId: run.requestKey, head });
        if (seed.verifySeedBundle(bundle, lifecycle, grant, true) && await screenedBundle(bundle, scan))
          seedBundle = bundle;
      } catch {
        // Keep the genuine complete usage receipt even when the candidate cannot be published.
      }
    }
    const formatPublication = !seeded &&
      (capability.version === 2 || (qualifies && exercise.formats(capability.scope.exercise)));
    let packet;
    if (runnerTimeout) {
      packet = watchdogPacket(identity, receipts, droppedReceipts);
    } else if (observed) {
      const { scope, source, observedAt, resetAt } = observed;
      packet = { ...identity, providerWait: { scope, source, observedAt, resetAt }, receipts,
        ...(continuationUnreported ? { continuationUnreported: true } : {}) };
    } else if (claudeBudgetHold) {
      packet = { ...identity, publicationHold: incompleteExercise ? exerciseHold : claudeBudgetExhausted,
        ...(incompleteExercise ? { checkpointReason } : {}), receipts };
    } else if (seedResult && !seedBundle) {
      packet = { ...identity, publicationHold: seed.seedHold, receipts };
    } else {
      // Keep old pilots and the seeded path on their original exact-file contracts.
      const collect = () => collectCode({ cwd, grantId: run.requestKey, head });
      let bundle, rejected = false;
      if (!formatPublication) {
        bundle = seedBundle ?? collect();
      } else {
        try {
          bundle = collect();
          if (qualifies && restored?.testDigest !== c.hash(bundle.files.filter(file => file.path === exercise.testFile)))
            throw Error("CHECKPOINT_UNTRUSTED");
          bundle.files = await format.formatFiles(bundle.files, scan, signal);
          // Whitespace can push a single file over its limit. Screen the
          // final evidence with those exact files before releasing the bundle.
          validateChanges(bundle.files);
          if (!await screenedBundle(bundle, scan)) throw Error("PUBLICATION_WITHHELD");
        } catch {
          if (signal?.aborted) return hold("STOPPED");
          rejected = true;
        }
      }
      packet = rejected ? { ...identity, publicationHold: format.reason, receipts } : { ...identity, bundle, receipts };
      const window = result.includedWindow ?? (restored ? firstWindow : undefined);
      if (window && !rejected) packet.includedWindow = window;
      if (restored && !rejected) packet.progress = {
        ref: restored.ref,
        firstLimitMicroUsd: allowance - recoveryReserve,
        remainingMicroUsd: allowance - firstFinal.estimatedUsageMicroUsd,
      };
      if (qualifies && !rejected) {
        packet.exercise = {
          interruption: exercise.interruption,
          testDigest: restored.testDigest,
          filesDigest: c.hash(bundle.files),
        };
        if (!exercise.verifyExercise(packet, identity, allowance))
          packet = { ...identity, publicationHold: exerciseHold, checkpointReason: "invalid-bundle", receipts };
      }
    }
    const pack = isCodePublicationHold(packet.publicationHold) ||
      (losslessCodePacket(packet) && observedPacketBytes(packet) > maxPacketBytes);
    const maxBytes = pack ? maxDecodedCodeBytes : maxPacketBytes;
    if (packetBytes(packet) > maxBytes) {
      if (!pack || !packet.bundle || receiptLimit(allowance) === maxPacketBytes) return hold(packetLimit);
      // The decoded repair and its usage can overflow together even if each fits.
      // Drop the repair before transport and validate the usage-only hold below.
      packet = { ...identity, publicationHold: packetLimit, receipts };
    }
    if (
      !validatePacket(packet, identity, run, job.modelStartedAt, now(), cost.policyDigest, maxBytes,
        grant.claudeUsageMicroUsd) ||
      (packet.bundle && !seeded && !formatPublication && !(await screenedBundle(packet.bundle, scan)))
    )
      return hold(runnerTimeout ? "HOLD_ORDINARY_CODE_TIMEOUT_EVIDENCE" : "HOLD_ORDINARY_CODE_RESULT");
    let wire = pack ? compressCodePacket(packet, dispatchNonce) : packet;
    if (!wire && packet.bundle) {
      // A screened repair that cannot travel losslessly may authenticate usage, never publication.
      wire = compressCodePacket({ ...identity, publicationHold: packetLimit, receipts }, dispatchNonce);
    }
    if (!wire) return hold(packetLimit);
    // The model has stopped. Use the existing cleanup window to authenticate its usage evidence.
    const confirmed = await refresh({ useCleanupWindow: seeded || runnerTimeout || claudeBudgetHold || packet.publicationHold === format.reason });
    return confirmed.ok ? { ok: true, packet: wire } : confirmed;
  } catch (error) {
    return hold(
      ["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code)
        ? error.code
        : "HOLD_ORDINARY_CODE_EVIDENCE"
    );
  } finally {
    restored?.dispose();
  }
}

module.exports = {
  ordinaryTicket,
  ordinaryWorker,
  isCodePublicationHold,
  runTicketCode,
  encodeCodeReceipt,
  readCodeReceipt,
};
