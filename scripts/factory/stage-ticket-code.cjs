const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { assertZeroCostConfig } = require("./cost-guard.cjs");
const { secretLike, validateChanges } = require("./artifacts.cjs");
const { scanFiles } = require("./secret-scan.cjs");
const { acceptedTicketIssue } = require("./feature-origin.cjs");
const { allowsRelative } = require("./role-policy.cjs");
const { collectCode, runtimeRoleFor } = require("./worker.cjs");
const { runIncludedStage, readProviderWait } = require("./model-runtime.cjs");
const { installedRoleCapability, controllerVersion } = require("./runtime-authority.cjs");
const { createStageTransport } = require("./stage-transport.cjs");
const { boundStageFingerprint, numericId } = require("./stage-dispatch-contract.cjs");
const { identifyStageJobs } = require("./stage-read-job.cjs");
const { verifyReviewUsage, verifyReviewProviderWait } = require("./dependency-review-evidence.cjs");

const hold = (reason) => ({ ok: false, reason });
const marker = "Factory ordinary coding receipt ";
const maxPacketBytes = 96000;
const chunkBytes = 3000;
const maxChunks = Math.ceil((maxPacketBytes * 4) / (3 * chunkBytes));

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

function validatePacket(packet, identity, run, start, end, policyDigest) {
  const kind = Object.hasOwn(packet ?? {}, "providerWait")
    ? "providerWait"
    : Object.hasOwn(packet ?? {}, "runnerTimeout")
      ? "runnerTimeout"
      : "bundle";
  if (
    !c.exact(packet, [...Object.keys(identity), kind, "receipts"]) ||
    !Object.entries(identity).every(([key, value]) => packet[key] === value) ||
    Buffer.byteLength(JSON.stringify(packet)) > maxPacketBytes
  )
    return false;
  if (kind === "providerWait") {
    return (
      verifyReviewProviderWait(packet.providerWait, start, end) &&
      verifyReviewUsage(
        packet.receipts,
        identity,
        run,
        start,
        Date.parse(packet.providerWait.observedAt),
        {
          policyDigest,
          partial: true,
        }
      )
    );
  }
  if (kind === "runnerTimeout") {
    return (
      packet.runnerTimeout === true &&
      Array.isArray(packet.receipts) &&
      verifyReviewUsage(packet.receipts, identity, run, start, end, {
        policyDigest,
        partial: packet.receipts.at(-1)?.kind !== "final",
      })
    );
  }
  const { bundle } = packet;
  const { toolPolicy } = runtimeRoleFor({ phase: "code", head: identity.head });
  return (
    c.exact(bundle, ["kind", "grantId", "base", "files", "evidence"]) &&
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
    verifyReviewUsage(packet.receipts, identity, run, start, end, { policyDigest })
  );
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

function readCodeReceipt({ log, lifecycle, grant, evidence, witness }) {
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
    const { observerJobId, ...packet } = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    );
    const identity = codeIdentity(lifecycle, grant, model.jobId);
    const end = Date.parse(model.completedAt) + (model.completedAt.length === 20 ? 999 : 0);
    return observerJobId === observer.jobId &&
      validatePacket(packet, identity, grant.run, Date.parse(model.startedAt), end)
      ? packet
      : null;
  } catch {
    return null;
  }
}

function writeIssueInput(cwd, head, issue) {
  const git = (...args) =>
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 2000,
    });
  if (
    git("rev-parse", "HEAD").trim() !== head ||
    git("status", "--porcelain", "--untracked-files=normal").trim()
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
    const pilot = (state) =>
      require("./pilot-stage.cjs").firstPassStage({
        checkpoint: "bound",
        state,
        lifecycle,
        grant,
        env,
        controllerSha: run.workflowSha,
        now: now(),
      });
    const refresh = async ({ timeoutEvidence = false } = {}) => {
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
      const evidenceDeadline = timeoutEvidence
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
      if (
        typeof prior !== "string" ||
        Buffer.byteLength(prior) > maxPacketBytes ||
        secretLike(prior)
      )
        return hold("HOLD_ORDINARY_CODE_RESULT");
      const packet = JSON.parse(prior);
      if (
        !validatePacket(
          packet,
          identity,
          run,
          job.modelStartedAt,
          job.modelEndedAt,
          cost.policyDigest
        ) ||
        (packet.bundle && !(await screenedBundle(packet.bundle, scan)))
      )
        return hold("HOLD_ORDINARY_CODE_RESULT");
      const confirmed = await refresh();
      if (!confirmed.ok) return confirmed;
      const receipt = { ...packet, observerJobId: job.currentJobId };
      if (Buffer.byteLength(JSON.stringify(receipt)) > maxPacketBytes)
        return hold("HOLD_ORDINARY_CODE_RESULT");
      return { ok: true, receipt };
    }

    const capability =
      runtimeOptions?.capability ?? installedRoleCapability("code") ?? pilot(snapshot.state);
    if (!capability) return hold("HOLD_RUNTIME_CAPABILITY");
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
    const cwd = env.GITHUB_WORKSPACE;
    writeIssueInput(cwd, lifecycle.head, ready.issue);
    const { toolPolicy, prompt } = runtimeRoleFor({ phase: "code", head: lifecycle.head });
    const { workflowPath, workflowSha, runId, runAttempt, head } = run;
    const receipts = [];
    let receiptBytes = 0;
    const result = await runIncludedStage(
      {
        role: "code",
        prompt,
        toolPolicy,
        runnerDeadlineAt,
        signal,
        grant: {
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
        },
        onReceipt(receipt) {
          receiptBytes += Buffer.byteLength(c.json(receipt));
          if (receiptBytes <= maxPacketBytes) receipts.push(receipt);
        },
      },
      {
        ...runtimeOptions,
        capability,
        env,
        services,
        now,
        async authorizeLaunch() {
          const current = await refresh();
          if (!current.ok || capability.version !== 3) return current;
          const fresh = await store.read();
          return c.json(pilot(fresh.state)) === c.json(capability)
            ? current
            : hold("HOLD_RUNTIME_CAPABILITY");
        },
      }
    );
    const observed = readProviderWait(result);
    const runnerTimeout =
      result.status === "held-resources" &&
      result.reason === "RUNNER_RESOURCES_EXHAUSTED" &&
      result.usageComplete === false &&
      result.reservedRetained === true;
    if (result.status !== "completed" && !observed && !runnerTimeout)
      return hold(result.reason || "HOLD_ORDINARY_CODE_RESULT");
    const output = observed
      ? {
          providerWait: {
            scope: observed.scope,
            source: observed.source,
            observedAt: observed.observedAt,
            resetAt: observed.resetAt,
          },
        }
      : runnerTimeout
        ? { runnerTimeout: true }
        : { bundle: collectCode({ cwd, grantId: run.requestKey, head }) };
    const packet = { ...identity, ...output, receipts };
    if (
      receiptBytes > maxPacketBytes ||
      !validatePacket(packet, identity, run, job.modelStartedAt, now(), cost.policyDigest) ||
      (packet.bundle && !(await screenedBundle(packet.bundle, scan)))
    )
      return hold("HOLD_ORDINARY_CODE_RESULT");
    // The model has stopped. Use the existing cleanup window to authenticate its usage evidence.
    const confirmed = await refresh({ timeoutEvidence: runnerTimeout });
    return confirmed.ok ? { ok: true, packet } : confirmed;
  } catch (error) {
    return hold(
      ["HOLD_COST_CONFIGURATION", "PAID_PATH_FORBIDDEN"].includes(error?.code)
        ? error.code
        : "HOLD_ORDINARY_CODE_EVIDENCE"
    );
  }
}

module.exports = {
  ordinaryTicket,
  ordinaryWorker,
  runTicketCode,
  encodeCodeReceipt,
  readCodeReceipt,
};
