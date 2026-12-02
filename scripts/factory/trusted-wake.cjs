const fs = require("node:fs");
const c = require("./wake-contract.cjs");
const { ROOT } = require("./github.cjs");
const { WakeStore } = require("./wake-store.cjs");
const dependency = require("./dependency-contract.cjs");
// A JSON field is not authorization. Only this API-verifying module can mint a proof.
const proofs = new WeakMap();
class PendingWakeBinding extends Error {}
function isTrustedWakeContext(context, lane) {
  const proof = context?.wake,
    binding = proof && proofs.get(proof);
  return Boolean(
    binding &&
      (!lane || binding.lane === lane) &&
      c.receiverIdentity(context, binding.lane) &&
      binding.runId === context.runId &&
      binding.workflowSha === context.workflowSha &&
      binding.runAttempt === context.runAttempt
  );
}
function dependencyWakeTarget(context) {
  if (!isTrustedWakeContext(context, "dependency")) return null;
  return proofs.get(context.wake).dependencyTarget;
}
function interruptedWakeTarget(context) {
  return isTrustedWakeContext(context, "app") ? proofs.get(context.wake).interruptedTicket : null;
}
function ownedDependencyAttempt(attempt, receiver) {
  return Boolean(
    attempt &&
      receiver &&
      ["runId", "runAttempt", "workflowSha"].every((key) => attempt[key] === receiver[key])
  );
}
const failedTarget = (signal) => ({
  number: signal.number,
  head: signal.head,
  base: signal.revision,
  compatibility: true,
  ...(c.isDependencyContinuation(signal) && { continuation: true }),
  ...(signal.kind === "dependency-ci-retry" && { retryCi: true }),
  ...(signal.kind === "dependency-ci-continuation" && { ciFailure: true }),
});
const refreshTarget = (signal) => ({
  number: signal.number,
  head: signal.head,
  base: signal.revision,
  refresh: true,
});
function matchingFailureReason(target, reason) {
  if (target.retryCi) return false;
  if (target.continuation)
    return reason === (target.ciFailure ? "native_ci_failure" : "review_blocked");
  return ["native_ci_failure", "review_blocked"].includes(reason);
}
function confirmedFailurePublication(ticket, receiver, target) {
  const attempt = ticket?.dependency?.attempts?.at(-1);
  if (
    !dependency.branch(ticket?.branch) ||
    !ownedDependencyAttempt(attempt, receiver) ||
    attempt.base !== target.base ||
    attempt.head !== ticket.head
  )
    return false;
  const source = dependency.compatibilityForHead(ticket);
  return Boolean(
    ownedDependencyAttempt(source, receiver) &&
      source.head === target.head &&
      source.base === target.base &&
      matchingFailureReason(target, source.compatibility?.reason) &&
      source.compatibility.publish?.confirmedAt &&
      source.compatibility.publish.head === ticket.head
  );
}
function verifiedCIRetry(ticket, attempt, target) {
  const previousCI = ticket.dependency.attempts.at(-2)?.ci;
  return Boolean(
    dependency.branch(ticket.branch) &&
      attempt.compatibilityContinuation === true &&
      attempt.base === target.base &&
      ticket.head === target.head &&
      attempt.evidence?.at(-1)?.status === "ready" &&
      dependency.validArchivedCI(previousCI, target.head) &&
      previousCI.passed === false &&
      dependency.validArchivedCI(ticket.ci, target.head) &&
      ticket.ci.passed === true &&
      ticket.ci.requestId !== previousCI.requestId &&
      ticket.ci.runId !== previousCI.runId
  );
}
function allowedModelBots(context, ticket) {
  if (ticket?.origin === "dependency-pr") {
    const target = dependencyWakeTarget(context);
    const attempt = ticket.dependency?.attempts?.at(-1);
    if (
      !target ||
      context.ticket !== target.number ||
      ticket.pr !== target.number ||
      ticket.dependency?.pr !== target.number ||
      context.head !== ticket.head ||
      !ownedDependencyAttempt(attempt, context) ||
      attempt.head !== ticket.head
    )
      return "";
    const reviewing = context.phase === "review" && context.slot === "dependency";
    if (target.refresh)
      return reviewing &&
        require("./dependency-refresh-wake.cjs").confirmedRefresh(ticket, target, context) &&
        attempt.evidence?.at(-1)?.status === "ready" &&
        dependency.validArchivedCI(ticket.ci, ticket.head) &&
        ticket.ci.passed === true
        ? c.BOT
        : "";
    if (!target.compatibility) return reviewing && ticket.head === target.head ? c.BOT : "";
    if (target.retryCi) return reviewing && verifiedCIRetry(ticket, attempt, target) ? c.BOT : "";
    const coding = context.phase === "code" && context.slot === dependency.COMPATIBILITY_SLOT;
    const original =
      ticket.head === target.head &&
      dependency.branch(ticket.branch) &&
      attempt.base === target.base &&
      matchingFailureReason(target, attempt.compatibility?.reason) &&
      !attempt.compatibility.publish;
    return (coding && original) ||
      (reviewing && confirmedFailurePublication(ticket, context, target))
      ? c.BOT
      : "";
  }
  if (
    ticket?.origin !== "factory" ||
    !ticket.automatic ||
    ticket.finding ||
    !isTrustedWakeContext(context, "app")
  )
    return "";
  const { signalKind } = proofs.get(context.wake);
  const interrupted = interruptedWakeTarget(context);
  if (interrupted !== null)
    return ticket.monitor?.issue === interrupted &&
      (context.phase === undefined ||
        (context.phase === "review" && context.ticket === interrupted))
      ? c.BOT
      : "";
  return ["issue", "monitor", "drain"].includes(signalKind) ? c.BOT : "";
}
async function verifyPreparationOrigin(api, run, ticket, attempt, store) {
  if (run.head_branch !== "main") return false;
  if (run.event === "schedule")
    return [run.actor, run.triggering_actor].every(
      (actor) => actor?.login === c.OWNER && actor.id === c.OWNER_ID
    );

  const id = /^Dependency maintenance \/ wake ([a-f0-9]{64})$/.exec(run.display_title)?.[1];
  if (run.event !== "workflow_dispatch" || !id) return false;
  const context = {
    repository: c.REPOSITORY,
    actor: run.actor?.login,
    triggeringActor: run.triggering_actor?.login,
    ref: "refs/heads/main",
    event: run.event,
    workflowRef: dependency.WORKFLOW,
    workflowSha: run.head_sha,
    runId: String(run.id),
    runAttempt: run.run_attempt,
  };
  if (!c.receiverIdentity(context, "dependency")) return false;
  const receipt = (await store.read()).state.receipts[id];
  if (
    receipt?.status !== "bound" ||
    receipt.receiver?.runId !== context.runId ||
    receipt.receiver.runAttempt !== context.runAttempt ||
    receipt.receiver.workflowSha !== context.workflowSha ||
    !c.isDependencyCI(receipt.signal) ||
    receipt.signal.lane !== "dependency" ||
    receipt.signal.number !== ticket.pr ||
    receipt.signal.criteriaHash !== ticket.criteriaHash ||
    !ownedDependencyAttempt(attempt, context) ||
    !(c.isDependencyRefresh(receipt.signal)
      ? require("./dependency-refresh-wake.cjs").confirmedRefresh(
          ticket,
          refreshTarget(receipt.signal),
          context
        )
      : (receipt.signal.head === attempt.head && receipt.signal.revision === attempt.base) ||
        ((c.isFailedDependencyCI(receipt.signal) || c.isDependencyContinuation(receipt.signal)) &&
          confirmedFailurePublication(ticket, context, failedTarget(receipt.signal))))
  )
    return false;
  // Binding already proved this CI source. The PR can change after release.
  c.validateReceipt(receipt);
  await verifyDispatchIdentity(api, context, receipt, "dependency", run);
  return true;
}
async function verifyDependencyReleaseOrigin(api, store, run) {
  if (run.head_branch !== "main" || !["schedule", "workflow_dispatch"].includes(run.event))
    return false;
  if (
    [run.actor, run.triggering_actor].every(
      (actor) => actor?.login === c.OWNER && actor.id === c.OWNER_ID
    )
  )
    return true;
  const id = /^Dependency maintenance \/ wake ([a-f0-9]{64})$/.exec(run.display_title)?.[1];
  if (!id || run.event !== "workflow_dispatch") return false;
  const receipt = (await store.read()).state.receipts[id];
  if (
    receipt?.status !== "bound" ||
    receipt.signal.lane !== "dependency" ||
    receipt.receiver?.runId !== String(run.id) ||
    receipt.receiver.runAttempt !== run.run_attempt ||
    receipt.receiver.workflowSha !== run.head_sha
  )
    return false;
  c.validateReceipt(receipt);
  await verifyDispatchIdentity(
    api,
    { runId: String(run.id), workflowSha: run.head_sha },
    receipt,
    "dependency",
    run
  );
  return true;
}
async function verifyFailedDependencySource(api, signal, receiver) {
  const pr = await api.request("GET", `${ROOT}/pulls/${signal.number}`);
  if (pr?.number !== signal.number) throw Error("Wake dependency PR identity unavailable");
  if (!receiver && pr.state === "closed") throw new c.StaleWakeSource("Wake dependency PR closed");
  dependency.prOK(pr, Boolean(receiver));
  if (!dependency.branch(pr.head.ref) || dependency.criteria(pr.number) !== signal.criteriaHash)
    throw Error("Wake failed dependency PR identity changed");
  let mergedPublication = false;
  if (pr.head.sha !== signal.head) {
    if (!receiver) throw new c.StaleWakeSource("Wake dependency head changed");
    const { state } = await new (require("./github.cjs").Ledger)(api).read();
    const ticket = state.tickets[String(pr.number)];
    if (
      ticket?.pr !== pr.number ||
      ticket.branch !== pr.head.ref ||
      ticket.head !== pr.head.sha ||
      !confirmedFailurePublication(ticket, receiver, failedTarget(signal))
    )
      throw new c.StaleWakeSource(
        "Wake dependency head changed without a confirmed same-run repair"
      );
    mergedPublication =
      pr.state === "closed" &&
      pr.merged === true &&
      ticket.merge?.status === "merged" &&
      ticket.merge.pr === pr.number &&
      ticket.merge.head === pr.head.sha &&
      ticket.merge.runId === receiver.runId &&
      ticket.merge.runAttempt === receiver.runAttempt &&
      dependency.SHA.test(pr.merge_commit_sha || "") &&
      ticket.merge.mergeCommit === pr.merge_commit_sha;
  } else {
    if (!receiver) {
      const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
      if (!c.SHA.test(main?.object?.sha || "")) throw Error("Wake main head unavailable");
      if (main.object.sha !== signal.revision || pr.base.sha !== signal.revision)
        throw new c.StaleWakeSource("Wake dependency base stale");
    }
    dependency.filesOK(await api.request("GET", `${ROOT}/pulls/${pr.number}/files?per_page=3`));
  }
  const { verifiedRun } = require("./wake-controller.cjs");
  const run = await verifiedRun(api, signal.sourceRun, signal.sourceAttempt, "factory-ci.yml", {
    success: false,
  });
  if (run.actor?.login !== signal.actor.login || run.actor.id !== signal.actor.id)
    throw Error("Wake failed dependency CI actor changed");
  const source = {
    ...pr,
    head: { ...pr.head, sha: signal.head },
    base: { ...pr.base, sha: signal.revision },
  };
  if (
    !(await require("./dependency-native-recovery.cjs").verifyNativeFailureRun(api, source, run, {
      allowMissingAssociation: mergedPublication,
    }))
  )
    throw Error("Wake source failed CI proof changed");
}
async function verifySource(api, signal, bound, vars = {}, receiver) {
  if (c.isDependencyRefresh(signal))
    return require("./dependency-refresh-wake.cjs").verifyCompatibilityRefresh(
      api,
      signal,
      vars,
      bound ? receiver : null
    );
  if (c.isDependencyContinuation(signal))
    return require("./dependency-continuation.cjs").verifyContinuation(
      api,
      signal,
      vars,
      bound ? receiver : null
    );
  if (c.isFailedDependencyCI(signal))
    return verifyFailedDependencySource(api, signal, bound ? receiver : null);
  const { criteriaHash } = require("./controller.cjs");
  const { eligibleIssue } = require("./automation.cjs");
  if (signal.kind === "issue" || signal.kind === "monitor" || signal.kind === "finding") {
    const issue = await api.request("GET", `${ROOT}/issues/${signal.number}`);
    if (issue?.number !== signal.number) throw Error("Wake issue identity unavailable");
    if (!bound && issue.state === "closed") throw new c.StaleWakeSource("Wake issue closed");
    if (
      (!bound && issue.state !== "open") ||
      issue.pull_request ||
      criteriaHash(issue) !== signal.criteriaHash
    )
      throw Error("Wake issue criteria changed");
    if (
      signal.kind === "issue" &&
      ((!bound && !eligibleIssue(issue)) ||
        issue.user?.login !== c.OWNER ||
        issue.user?.id !== c.OWNER_ID ||
        (!bound && issue.updated_at !== signal.revision))
    )
      throw Error("Wake issue source changed");
    if (signal.kind === "monitor") {
      const proof = await require("./monitor-origin.cjs").verifyMonitorIssue(api, issue, {
        requireActive: !bound,
      });
      if (!proof || proof.runId !== signal.sourceRun || proof.incidentId !== signal.revision)
        throw Error("Wake monitor receipt changed");
      if (
        !bound &&
        proof.probeMode === require("./functional-discovery-contract.cjs").PROBE_MODE &&
        !issue.labels?.some((label) => label.name === "factory-ready")
      )
        throw Error("Functional wake issue is no longer ready");
    }
    if (signal.kind === "finding") {
      const proof = await require("./discovery-origin.cjs").verifyDiscoveryIssue(api, issue, {
        requireCurrent: !bound,
      });
      const record =
        proof &&
        (await new (require("./discovery-finding-store.cjs").FindingStore)(api).read()).state
          .records[proof.key];
      if (
        !proof ||
        record.intake.id !== signal.revision ||
        record.intake.context.runId !== signal.sourceRun ||
        record.intake.context.runAttempt !== signal.sourceAttempt ||
        record.intake.head !== signal.head
      )
        throw Error("Wake discovery intake changed");
    }
    return;
  }
  const {
    verifiedRun,
    alertWakeConfig,
    verifyAlertCI,
    mainQueueSignal,
    appMergeSignal,
    appMergeOwners,
    interruptedAppSignal,
    releasedAppSignal,
    dependencyReleaseSignal,
  } = require("./wake-controller.cjs");
  if (c.isAppMergeDrain(signal) || c.isInterruptedApp(signal) || c.isAppRelease(signal)) {
    const [run, { state }] = await Promise.all([
      verifiedRun(api, signal.sourceRun, signal.sourceAttempt, c.LANES.app, { success: false }),
      new (require("./github.cjs").Ledger)(api).read(),
    ]);
    let source;
    if (c.isInterruptedApp(signal))
      source = interruptedAppSignal(state, run, bound ? signal.number : null);
    else if (c.isAppRelease(signal)) source = releasedAppSignal(state, run);
    else source = await appMergeSignal(api, state, run);
    if (
      !source ||
      c.sourceKey(source) !== c.sourceKey(signal) ||
      source.actor.login !== signal.actor.login ||
      source.actor.id !== signal.actor.id
    )
      throw Error("App completion wake evidence changed");
    return;
  }
  if (c.isMainQueueCheck(signal)) {
    const run = await verifiedRun(api, signal.sourceRun, signal.sourceAttempt, "factory-ci.yml");
    const source = await mainQueueSignal(api, run);
    if (
      !source ||
      c.sourceKey(source) !== c.sourceKey(signal) ||
      source.actor.login !== signal.actor.login ||
      source.actor.id !== signal.actor.id
    )
      throw Error("Main queue CI proof changed");
    if (!bound) {
      const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
      if (main.object?.sha !== signal.head)
        throw new c.StaleWakeSource("Main changed since queue CI passed");
    }
    return;
  }
  if (signal.kind === "dependency-alert-ci") {
    const d = require("./dependency-contract.cjs");
    const run = await verifiedRun(api, signal.sourceRun, signal.sourceAttempt, "factory-ci.yml");
    if (run.actor?.login !== signal.actor.login || run.actor.id !== signal.actor.id)
      throw Error("Wake dependency alert actor changed");
    // A bound receipt preserves provenance even if repair is subsequently disabled.
    const config = bound
      ? { alertRepair: true, appSlug: signal.actor.login.slice(0, -"[bot]".length) }
      : alertWakeConfig(vars);
    const pr = await api.request("GET", `${ROOT}/pulls/${signal.number}`);
    if (pr?.number !== signal.number) throw Error("Wake dependency PR identity unavailable");
    if (!bound && pr.state === "closed") throw new c.StaleWakeSource("Wake dependency PR closed");
    d.prOK(pr, bound, config);
    if (pr.head.sha !== signal.head || d.criteria(pr.number) !== signal.criteriaHash)
      throw new c.StaleWakeSource("Wake dependency alert head changed");
    const receipt = await verifyAlertCI(api, pr, run, config, bound);
    if (receipt.base !== signal.revision) throw Error("Wake dependency alert receipt changed");
    return;
  }
  if (signal.kind === "dependency-ci") {
    const d = require("./dependency-contract.cjs");
    const pr = await api.request("GET", `${ROOT}/pulls/${signal.number}`);
    if (pr?.number !== signal.number) throw Error("Wake dependency PR identity unavailable");
    if (!bound && pr.state === "closed") throw new c.StaleWakeSource("Wake dependency PR closed");
    d.prOK(pr, bound);
    if (pr.head.sha !== signal.head || d.criteria(pr.number) !== signal.criteriaHash)
      throw new c.StaleWakeSource("Wake dependency head changed");
    if (!bound) {
      const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
      if (!c.SHA.test(main?.object?.sha || "")) throw Error("Wake main head unavailable");
      if (main.object.sha !== signal.revision || pr.base.sha !== signal.revision)
        throw new c.StaleWakeSource("Wake dependency base stale");
    }
    d.filesOK(await api.request("GET", `${ROOT}/pulls/${pr.number}/files?per_page=3`));
    const run = await verifiedRun(api, signal.sourceRun, signal.sourceAttempt, "factory-ci.yml");
    // GitHub can drop CI's PR association after merge. A bound receipt already
    // proves the original association and can only be used by its receiver.
    const associationRemoved =
      bound &&
      pr.state === "closed" &&
      pr.merged === true &&
      d.SHA.test(pr.merge_commit_sha || "") &&
      Array.isArray(run.pull_requests) &&
      run.pull_requests.length === 0 &&
      run.head_branch === pr.head.ref;
    if (
      run.event !== "pull_request" ||
      run.actor?.login !== signal.actor.login ||
      run.actor.id !== signal.actor.id ||
      run.head_sha !== signal.head ||
      (!associationRemoved && !run.pull_requests?.some((p) => p.number === pr.number))
    )
      throw Error("Wake CI source changed");
    const jobs = await api.pages(
      `${ROOT}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
      "jobs"
    );
    if (
      jobs.filter(
        (j) => j.name === "verify" && j.status === "completed" && j.conclusion === "success"
      ).length !== 1
    )
      throw Error("Wake native CI failed");
    return;
  }
  if (c.isQueueCheckDrain(signal))
    return require("./wake-queue.cjs").verifyQueueCheck(api, signal, bound);
  if (c.isDependencyRelease(signal)) {
    const [run, { state }] = await Promise.all([
      verifiedRun(api, signal.sourceRun, signal.sourceAttempt, c.LANES.dependency, {
        success: false,
      }),
      new (require("./github.cjs").Ledger)(api).read(),
    ]);
    const source = await dependencyReleaseSignal(api, state, run, new WakeStore(api));
    if (
      !source ||
      c.sourceKey(source) !== c.sourceKey(signal) ||
      source.actor.login !== signal.actor.login ||
      source.actor.id !== signal.actor.id
    )
      throw Error("Dependency release evidence changed");
    return;
  }
  if (signal.kind !== "drain" || c.isPreparationDrain(signal)) throw Error("Unknown wake source");
  const { Ledger } = require("./github.cjs");
  const { state } = await new Ledger(api).read();
  if (
    !bound &&
    signal.lane === "app" &&
    appMergeOwners(state, signal.sourceRun, signal.sourceAttempt).length
  )
    throw new c.StaleWakeSource("An app merge owner requires a confirmed merge receipt");
  const grants = Object.values(state.grants).filter(
    (g) => g.runId === signal.sourceRun && g.runAttempt === signal.sourceAttempt
  );
  if (
    !grants.length ||
    grants[0].ticket !== signal.number ||
    grants.some((g) => g.status !== "finished") ||
    c.digest(grants.map((g) => g.id).sort()) !== signal.criteriaHash ||
    require("./active-tickets.cjs")
      .activeEntries(state)
      .some((e) => e.runId === signal.sourceRun)
  )
    throw Error("Wake drain reservation changed");
  const run = await api.request(
    "GET",
    `${ROOT}/actions/runs/${signal.sourceRun}/attempts/${signal.sourceAttempt}`
  );
  if (
    !Object.hasOwn(c.DRAIN_LANES, run.path) ||
    c.DRAIN_LANES[run.path] !== signal.lane ||
    run.head_branch !== "main" ||
    run.head_sha !== signal.head ||
    run.actor?.login !== signal.actor.login ||
    run.actor?.id !== signal.actor.id
  )
    throw Error("Wake drain source changed");
  const file = run.path.split("/").at(-1);
  await verifiedRun(api, signal.sourceRun, signal.sourceAttempt, file, {
    success: false,
    fetchedRun: run,
  });
  const discovery = file === "factory-discovery.yml";
  if (
    discovery !== grants.some((g) => g.phase === "discover") ||
    (discovery &&
      (run.run_attempt !== 1 ||
        grants.length !== 1 ||
        grants[0].head !== signal.head ||
        !require("./discovery-contract.cjs").runActorOK(run)))
  )
    throw Error("Wake drain source changed");
}
async function verifyRetainedProducer(api, receipt) {
  const { verifiedRun } = require("./wake-controller.cjs");
  const producer = await verifiedRun(api, receipt.producer.runId, 1, "factory-wake.yml", {
    terminal: false,
  });
  if (
    producer.head_branch !== "main" ||
    producer.head_sha !== receipt.producer.workflowSha ||
    producer.actor?.login !== receipt.producer.actor.login ||
    producer.actor?.id !== receipt.producer.actor.id ||
    producer.event !== receipt.producer.event
  )
    throw Error("Wake producer identity changed");
}

async function verifyDispatchIdentity(api, context, receipt, lane, fetchedRun = null) {
  await verifyRetainedProducer(api, receipt);
  const { verifiedRun } = require("./wake-controller.cjs");
  const receiver = await verifiedRun(api, context.runId, 1, c.LANES[lane], {
    terminal: false,
    success: false,
    fetchedRun,
  });
  if (
    receiver.event !== "workflow_dispatch" ||
    receiver.head_branch !== "main" ||
    receiver.head_sha !== context.workflowSha ||
    receiver.actor?.login !== c.BOT ||
    receiver.actor?.id !== c.BOT_ID ||
    receiver.triggering_actor?.login !== c.BOT ||
    receiver.triggering_actor?.id !== c.BOT_ID ||
    receiver.display_title !==
      `${lane === "app" ? "Automatic factory" : "Dependency maintenance"} / wake ${receipt.id}`
  )
    throw Error("Wake receiver identity changed");
}
async function verifyWake({
  api,
  context,
  receiptId,
  lane,
  bind = false,
  store = new WakeStore(api),
  vars = {},
}) {
  if (!c.HASH.test(receiptId || "") || !c.receiverIdentity(context, lane))
    throw Error("Untrusted wake receiver context");
  const { state } = await store.read();
  const receipt = state.receipts[receiptId];
  c.validateReceipt(receipt);
  if (receipt.signal.lane !== lane || !["intent", "sent", "bound"].includes(receipt.status))
    throw Error("Wake dispatch intent missing");
  if (c.isMainQueueCheck(receipt.signal) && receipt.signal.head !== context.workflowSha)
    throw new c.StaleWakeSource("Main changed before the queue check ran");
  if (c.isDependencyRefresh(receipt.signal) && receipt.signal.revision !== context.workflowSha)
    throw new c.StaleWakeSource("Main changed before the repair refresh ran");
  const expected = { runId: context.runId, runAttempt: 1, workflowSha: context.workflowSha };
  if (receipt.receiver && JSON.stringify(receipt.receiver) !== JSON.stringify(expected))
    throw Error("Wake already bound to another receiver");
  await verifyDispatchIdentity(api, context, receipt, lane);
  await verifySource(api, receipt.signal, receipt.receiver !== null, vars, receipt.receiver);
  if (!receipt.receiver) {
    if (!bind) throw new PendingWakeBinding("Wake receiver has not been bound");
    await store.update(
      (s) => {
        const r = c.validateReceipt(s.receipts[receiptId]);
        if (r.receiver && JSON.stringify(r.receiver) !== JSON.stringify(expected))
          throw Error("Wake already bound to another receiver");
        r.receiver = expected;
        r.status = "bound";
        return { state: s };
      },
      lane === "dependency"
        ? { beforeRef: () => dependency.assertLegacyDependencyLedger(api) }
        : undefined
    );
  }
  const proof = Object.freeze({
    receiptId,
    lane,
    actor: c.BOT,
    sourceActor: receipt.signal.actor.login,
    producerRun: receipt.producer.runId,
  });
  const { kind: signalKind, number, head } = receipt.signal;
  const dependencyTarget = c.isDependencyCI(receipt.signal)
    ? Object.freeze(
        c.isDependencyRefresh(receipt.signal)
          ? refreshTarget(receipt.signal)
          : c.isFailedDependencyCI(receipt.signal) || c.isDependencyContinuation(receipt.signal)
            ? failedTarget(receipt.signal)
            : { number, head }
      )
    : null;
  const interruptedTicket = c.isInterruptedApp(receipt.signal) ? number : null;
  proofs.set(proof, { ...expected, lane, signalKind, dependencyTarget, interruptedTicket });
  return proof;
}
async function loadWakeContext(api, context, env = process.env, { bind = false } = {}) {
  if (context.actor !== c.BOT) return context;
  let receiptId;
  if (env.GITHUB_EVENT_PATH) {
    const stat = fs.lstatSync(env.GITHUB_EVENT_PATH);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2000000)
      throw Error("Invalid GitHub event file");
    receiptId = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")).inputs?.wake_id;
  }
  if (!receiptId) {
    const { state } = await new WakeStore(api).read();
    const rows = Object.values(state.receipts).filter(
      (r) => r.receiver?.runId === context.runId && r.receiver?.runAttempt === context.runAttempt
    );
    if (rows.length === 0) throw new PendingWakeBinding("Missing bound wake receipt");
    if (rows.length !== 1) throw Error("Ambiguous bound wake receipt");
    receiptId = rows[0].id;
  }
  const lane = Object.keys(c.LANES).find(
    (k) => context.workflowRef === `${c.REPOSITORY}/.github/workflows/${c.LANES[k]}@refs/heads/main`
  );
  const vars = JSON.parse(env.FACTORY_VARIABLES || "{}");
  return { ...context, wake: await verifyWake({ api, context, receiptId, lane, bind, vars }) };
}
module.exports = {
  PendingWakeBinding,
  isTrustedWakeContext,
  dependencyWakeTarget,
  interruptedWakeTarget,
  verifyPreparationOrigin,
  verifyDependencyReleaseOrigin,
  verifyDispatchIdentity,
  verifyRetainedProducer,
  allowedModelBots,
  verifySource,
  verifyWake,
  loadWakeContext,
};
