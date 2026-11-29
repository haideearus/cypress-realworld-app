const c = require("./wake-contract.cjs");
const { ROOT, Ledger } = require("./github.cjs");
const { WakeStore } = require("./wake-store.cjs");
const { criteriaHash } = require("./controller.cjs");
const { eligibleIssue } = require("./automation.cjs");
const { verifyMonitorIssue } = require("./monitor-origin.cjs");
const { MonitorStore } = require("./monitor-state.cjs");
const slots = require("./active-tickets.cjs");
const dependency = require("./dependency-contract.cjs");
// Bound GitHub reads when a single completion encounters a backlog of receipts.
const MAX_DRAIN_SOURCE_CHECKS = 20;
const DRAIN_SOURCE_CHECK_WINDOW_MS = 60000;

const alertWakeConfig = (vars) => ({
  alertRepair: vars.FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED === "true",
  appSlug: vars.FACTORY_GITHUB_APP_SLUG,
});

async function verifyAlertCI(api, pr, run, config, bound = false) {
  // GitHub can remove the PR association after merge. A bound receipt already
  // pins the original association, head and CI run before allowing any work.
  const associationRemoved =
    bound &&
    pr.state === "closed" &&
    pr.merged === true &&
    dependency.SHA.test(pr.merge_commit_sha || "") &&
    Array.isArray(run.pull_requests) &&
    run.pull_requests.length === 0;
  if (
    !dependency.alertKey(pr.head.ref) ||
    run.event !== "pull_request" ||
    run.head_sha !== pr.head.sha ||
    run.head_branch !== pr.head.ref ||
    run.display_title !== `Factory CI / ${pr.number}` ||
    (!associationRemoved && !run.pull_requests?.some((p) => p.number === pr.number)) ||
    run.actor?.type !== "Bot" ||
    run.actor.login !== pr.user.login ||
    run.actor.id !== pr.user.id
  )
    throw Error("Dependency alert CI identity changed");

  const { verifyAlertPR, verifyAlertGitDiff } = require("./dependency-alert-repair.cjs");
  const receipt = await verifyAlertPR(api, pr, config, undefined, bound);
  if (!bound && receipt.phase !== "ready") throw Error("Dependency alert is not ready");

  if (receipt.base === pr.base.sha) {
    const files = await api.request("GET", `${ROOT}/pulls/${pr.number}/files?per_page=3`);
    dependency.alertFilesOK(files, receipt);
  } else if (bound) {
    await verifyAlertGitDiff(api, receipt);
  }
  const jobs = await api.pages(
    `${ROOT}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
    "jobs"
  );
  const verify = jobs.filter((job) => job.name === "verify");
  if (
    verify.length !== 1 ||
    verify[0].run_id !== run.id ||
    verify[0].head_sha !== run.head_sha ||
    verify[0].status !== "completed" ||
    verify[0].conclusion !== "success"
  )
    throw Error("Dependency alert CI verify job failed identity checks");

  if (!bound) {
    const compare = await api.request("GET", `${ROOT}/compare/${receipt.base}...${pr.head.sha}`);
    const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
    if (
      !c.SHA.test(main?.object?.sha || "") ||
      !c.SHA.test(compare?.merge_base_commit?.sha || "") ||
      !Number.isSafeInteger(compare.behind_by) ||
      compare.behind_by < 0
    )
      throw Error("Dependency alert CI base evidence unavailable");
    if (
      main.object.sha !== receipt.base ||
      compare.behind_by !== 0 ||
      compare.merge_base_commit.sha !== receipt.base
    )
      throw new c.StaleWakeSource("Dependency alert CI base is stale");
  }
  return receipt;
}

async function verifiedRun(
  api,
  id,
  attempt,
  file,
  { terminal = true, success = true, fetchedRun = null } = {}
) {
  const [run, workflow] = await Promise.all([
    fetchedRun || api.request("GET", `${ROOT}/actions/runs/${id}/attempts/${attempt}`),
    api.request("GET", `${ROOT}/actions/workflows/${file}`),
  ]);
  if (
    run.id !== Number(id) ||
    run.run_attempt !== attempt ||
    run.workflow_id !== workflow.id ||
    workflow.path !== `.github/workflows/${file}` ||
    run.path !== workflow.path ||
    run.repository?.full_name !== c.REPOSITORY ||
    run.head_repository?.full_name !== c.REPOSITORY ||
    !c.SHA.test(run.head_sha || "") ||
    (terminal && run.status !== "completed") ||
    (success && run.status === "completed" && run.conclusion !== "success")
  )
    throw Error("Untrusted source workflow run");
  return run;
}
async function mainQueueSignal(api, run) {
  if (
    run.event !== "push" ||
    run.head_branch !== "main" ||
    run.run_attempt !== 1 ||
    run.conclusion !== "success" ||
    !require("./discovery-contract.cjs").runActorOK(run, "workflow_run")
  )
    return null;
  const jobs = await api.pages(`${ROOT}/actions/runs/${run.id}/attempts/1/jobs`, "jobs");
  const verify = jobs.filter((job) => job.name === "verify");
  if (
    verify.length !== 1 ||
    verify[0].run_id !== run.id ||
    verify[0].head_sha !== run.head_sha ||
    verify[0].status !== "completed" ||
    verify[0].conclusion !== "success"
  )
    return null;
  return {
    kind: "drain",
    lane: "app",
    number: run.id,
    head: run.head_sha,
    criteriaHash: c.digest(["main-queue", run.head_sha]),
    revision: "main-queue",
    sourceRun: String(run.id),
    sourceAttempt: 1,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
// A later parent can confirm a protected merge without reserving another model.
// The terminal merge receipt identifies that parent, even when it has zero grants.
function appMergeOwners(state, runId, runAttempt) {
  return Object.entries(state.tickets).filter(
    ([, t]) =>
      t.origin === "factory" &&
      t.automatic &&
      t.merge?.runId === String(runId) &&
      t.merge.runAttempt === runAttempt
  );
}
async function appMergeSignal(
  api,
  state,
  run,
  rows = appMergeOwners(state, run.id, run.run_attempt)
) {
  if (run.path !== ".github/workflows/factory-automatic.yml" || run.head_branch !== "main")
    return null;
  if (rows.length !== 1) return null;
  const [id, ticket] = rows[0];
  const number = Number(id);
  const merge = ticket.merge;
  if (
    slots.activeFor(state, number) ||
    ticket.status !== "reviewed" ||
    merge.status !== "merged" ||
    merge.pr !== ticket.pr ||
    merge.head !== ticket.head ||
    !c.SHA.test(merge.mergeCommit || "")
  )
    return null;
  const pr = await api.request("GET", `${ROOT}/pulls/${ticket.pr}`);
  if (
    pr.number !== ticket.pr ||
    pr.state !== "closed" ||
    pr.merged !== true ||
    pr.merge_commit_sha !== merge.mergeCommit ||
    pr.head?.sha !== ticket.head ||
    pr.head?.ref !== `agent/factory-${id}` ||
    pr.head?.repo?.full_name !== c.REPOSITORY ||
    pr.base?.ref !== "main" ||
    pr.base?.repo?.full_name !== c.REPOSITORY ||
    pr.user?.login !== `${ticket.automatic.appSlug}[bot]`
  )
    return null;
  return {
    kind: "drain",
    lane: "app",
    number,
    head: merge.mergeCommit,
    criteriaHash: c.digest([pr.number, ticket.head, merge.mergeCommit]),
    revision: "app-merge",
    sourceRun: String(run.id),
    sourceAttempt: run.run_attempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
async function verifyProducer(api, context) {
  if (
    context.repository !== c.REPOSITORY ||
    context.ref !== "refs/heads/main" ||
    context.workflowRef !== `${c.REPOSITORY}/${c.WORKFLOW}@refs/heads/main` ||
    context.runAttempt !== 1
  )
    throw Error("Untrusted wake bridge context");
  const r = await verifiedRun(api, context.runId, 1, "factory-wake.yml", { terminal: false });
  if (
    r.head_branch !== "main" ||
    r.head_sha !== context.workflowSha ||
    r.actor?.login !== context.actor ||
    r.triggering_actor?.login !== context.triggeringActor ||
    r.event !== context.event ||
    !c.actor(r.actor) ||
    (r.event === "schedule" &&
      ![r.actor, r.triggering_actor].every(
        (actor) => actor?.login === c.OWNER && actor.id === c.OWNER_ID
      ))
  )
    throw Error("Wake bridge identity mismatch");
  return {
    runId: context.runId,
    runAttempt: 1,
    workflowSha: context.workflowSha,
    actor: { login: r.actor.login, id: r.actor.id },
    event: r.event,
    ...(r.event === "schedule" ? { createdAt: Date.parse(r.created_at) } : {}),
  };
}

async function activeWakeReadersAreCurrent(api, state, workflowSha) {
  const parents = [
    ...slots.activeEntries(state),
    ...slots.reservedPlanners(state).map(({ runId }) => ({ runId, runAttempt: 1 })),
  ];
  const revisions = await Promise.all(
    parents.map(async ({ runId, runAttempt }) => {
      try {
        const run = await api.request(
          "GET",
          `${ROOT}/actions/runs/${runId}/attempts/${runAttempt}`
        );
        return (
          run.id === Number(runId) &&
          run.run_attempt === runAttempt &&
          run.head_sha === workflowSha &&
          run.head_branch === "main" &&
          run.repository?.full_name === c.REPOSITORY &&
          run.head_repository?.full_name === c.REPOSITORY
        );
      } catch {
        return false;
      }
    })
  );
  return revisions.every(Boolean);
}

function interruptedAppSignal(state, run, boundTicket = null) {
  if (
    run.path !== ".github/workflows/factory-automatic.yml" ||
    run.head_branch !== "main" ||
    run.run_attempt !== 1 ||
    !["cancelled", "timed_out"].includes(run.conclusion)
  )
    return null;
  const owner = { runId: String(run.id), runAttempt: run.run_attempt };
  const entry = slots
    .activeEntries(state)
    .find((e) => e.runId === owner.runId && e.runAttempt === owner.runAttempt);
  const number = boundTicket ?? entry?.ticket;
  const ticket = state.tickets[number];
  if (
    !require("./published-review-recovery.cjs").functionalPublication(ticket) ||
    ticket.monitor.issue !== number ||
    ticket.branch !== `agent/factory-${number}`
  )
    return null;
  const recovery = ticket.publishedRecovery;
  const original = ticket.automatic.runId === owner.runId;
  const previous = boundTicket !== null ? (recovery?.interruptedParents ?? []) : [];
  const parent = original
    ? ticket.automatic
    : [recovery?.parent, ...previous].find((p) => p?.runId === owner.runId);
  if (!parent || parent.runAttempt !== run.run_attempt || parent.workflowSha !== run.head_sha)
    return null;
  const retained = boundTicket !== null && recovery?.interruptedHead;
  if (
    !retained &&
    (entry?.ticket !== number ||
      (original ? !!recovery : !recovery?.interruptedHead) ||
      ticket.approval ||
      ticket.merge ||
      !["awaiting_review", "reviewing"].includes(ticket.status))
  )
    return null;
  const head = original ? (recovery?.interruptedHead ?? ticket.head) : parent.head;
  return {
    kind: "drain",
    lane: "app",
    number,
    head,
    criteriaHash: c.digest([number, ticket.pr, head, run.head_sha]),
    revision: "app-interrupted",
    sourceRun: owner.runId,
    sourceAttempt: owner.runAttempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
function releasedAppSignal(state, run) {
  if (
    run.path !== ".github/workflows/factory-automatic.yml" ||
    run.head_branch !== "main" ||
    !require("./wake-queue.cjs").appWakeId(run) ||
    ![run.actor, run.triggering_actor].every(
      (actor) => actor?.login === c.BOT && actor.id === c.BOT_ID
    )
  )
    return null;
  const runId = String(run.id);
  const releases = state.audit.filter(
    (row) =>
      row.event === "published_review_terminal_run_released" &&
      row.receiverRunId === runId &&
      row.receiverAttempt === run.run_attempt &&
      row.receiverSha === run.head_sha
  );
  if (releases.length !== 1) return null;
  const previous = releases[0];
  if (!state.tickets[previous.ticket]?.publishedRecovery?.interruptedHead) return null;
  return {
    kind: "drain",
    lane: "app",
    number: previous.ticket,
    head: run.head_sha,
    criteriaHash: c.digest([
      previous.ticket,
      previous.runId,
      previous.runAttempt,
      run.display_title,
    ]),
    revision: "app-release",
    sourceRun: runId,
    sourceAttempt: run.run_attempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
async function preparationDrain(api, state, run, store) {
  const runId = String(run.id);
  const runAttempt = run.run_attempt;
  const tickets = Object.values(state.tickets).filter((ticket) => {
    const attempt = ticket.dependency?.attempts.at(-1);
    return attempt?.runId === runId && attempt.runAttempt === runAttempt;
  });
  if (tickets.length !== 1) return null;
  const [ticket] = tickets;
  const attempt = dependency.validateTicket(ticket);
  if (
    ticket.status !== "blocked" ||
    ticket.merge ||
    attempt.workflowSha !== run.head_sha ||
    !state.audit.some(
      (row) =>
        row.event === "dependency_preparation_blocked" &&
        row.runId === runId &&
        row.ticket === ticket.pr &&
        row.head === attempt.head
    ) ||
    !(await require("./trusted-wake.cjs").verifyPreparationOrigin(api, run, ticket, attempt, store))
  )
    return null;
  return {
    kind: "drain",
    lane: "dependency",
    number: ticket.pr,
    head: run.head_sha,
    criteriaHash: c.digest([attempt.head, attempt.base]),
    revision: c.preparationRevision(runAttempt),
    sourceRun: runId,
    sourceAttempt: runAttempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
function dependencyReleaseOwners(state, run) {
  return Object.values(state.tickets).filter(
    (ticket) =>
      ticket.origin === "dependency-pr" &&
      ticket.dependencyMergeRetry?.run?.runId === String(run.id) &&
      ticket.dependencyMergeRetry.run.runAttempt === run.run_attempt
  );
}

async function dependencyReleaseSignal(
  api,
  state,
  run,
  store,
  owners = dependencyReleaseOwners(state, run)
) {
  if (
    run.path !== `.github/workflows/${c.LANES.dependency}` ||
    run.status !== "completed" ||
    owners.length !== 1
  )
    return null;
  const [ticket] = owners;
  const retry = require("./dependency-merge-retry.cjs").current(ticket);
  const grant = retry && state.grants[retry.grant];
  const number = ticket.pr;
  if (
    !retry ||
    retry.run.workflowSha !== run.head_sha ||
    slots.activeFor(state, number) ||
    grant?.ticket !== number ||
    grant.phase !== "review" ||
    grant.head !== ticket.head ||
    grant.status !== "finished" ||
    grant.outcome !== "reviewed" ||
    ticket.approval.verdict !== "pass" ||
    ticket.approval.source !== "claude-subscription" ||
    ticket.approval.fixture !== false
  )
    return null;
  const rows = state.audit.filter(
    (a) => a.runId === String(run.id) && a.ticket === number && a.head === ticket.head
  );
  if (!rows.some((a) => a.event === "dependency_merge_retry_claimed")) return null;
  const merge = ticket.merge;
  if (merge) {
    if (
      !["merged", "closed"].includes(merge.status) ||
      merge.pr !== number ||
      merge.head !== ticket.head ||
      merge.runId !== String(run.id) ||
      merge.runAttempt !== run.run_attempt ||
      (merge.status === "merged" && !c.SHA.test(merge.mergeCommit || ""))
    )
      return null;
  } else if (
    retry.phase !== "held" ||
    !rows.some(
      (a) =>
        a.event === "dependency_merge_retry_ended_unsent" ||
        (["dependency_merge_preflight_held", "automatic_merge_not_sent"].includes(a.event) &&
          a.recovery === "held" &&
          a.failure?.stage === retry.failure.stage &&
          a.failure?.reason === retry.failure.reason)
    )
  )
    return null;
  if (!(await require("./trusted-wake.cjs").verifyDependencyReleaseOrigin(api, store, run)))
    return null;
  const pr = await api.request("GET", `${ROOT}/pulls/${number}`);
  dependency.prOK(pr, true, { alertRepair: true, appSlug: ticket.dependency.appSlug });
  if (
    pr.number !== number ||
    pr.head.sha !== ticket.head ||
    pr.head.ref !== ticket.branch ||
    (merge
      ? pr.state !== "closed" ||
        pr.merged !== (merge.status === "merged") ||
        (merge.status === "merged" && pr.merge_commit_sha !== merge.mergeCommit)
      : pr.state !== "open" || pr.merged === true)
  )
    return null;
  return {
    kind: "drain",
    lane: "dependency",
    number,
    head: run.head_sha,
    criteriaHash: c.digest([number, ticket.head, retry.grant, merge?.mergeCommit ?? retry.failure]),
    revision: "gate-recovery-release",
    sourceRun: String(run.id),
    sourceAttempt: run.run_attempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}
async function classifySignal({
  api,
  event,
  context,
  vars = {},
  ledger = new Ledger(api),
  store = new WakeStore(api),
}) {
  if (event.repository?.full_name !== c.REPOSITORY) return null;
  const { state } = await ledger.read();
  if (context.event === "issues") {
    if (
      !["opened", "labeled", "reopened", "edited"].includes(event.action) ||
      event.sender?.login !== c.OWNER ||
      event.sender?.id !== c.OWNER_ID ||
      context.actor !== c.OWNER ||
      !Number.isSafeInteger(event.issue?.number)
    )
      return null;
    const issue = await api.request("GET", `${ROOT}/issues/${event.issue.number}`);
    if (!eligibleIssue(issue) || state.tickets[String(issue.number)]) return null;
    return {
      kind: "issue",
      lane: "app",
      number: issue.number,
      head: "0".repeat(40),
      criteriaHash: criteriaHash(issue),
      revision: issue.updated_at,
      sourceRun: context.runId,
      sourceAttempt: context.runAttempt,
      actor: { login: event.sender.login, id: event.sender.id },
    };
  }
  if (context.event !== "workflow_run" || event.action !== "completed") return null;
  const source = event.workflow_run;
  if (!source || !c.ID.test(String(source.id)) || !Number.isSafeInteger(source.run_attempt))
    return null;
  if (source.path === ".github/workflows/factory-discovery-intake.yml") {
    const r = await verifiedRun(
      api,
      String(source.id),
      source.run_attempt,
      "factory-discovery-intake.yml"
    );
    let registry;
    try {
      registry = (await new (require("./discovery-finding-store.cjs").FindingStore)(api).read())
        .state;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
    for (const row of Object.values(registry.records)) {
      if (
        row.intake?.outcome !== "ready" ||
        row.intake.context.runId !== String(r.id) ||
        state.tickets[String(row.publication?.issue)]
      )
        continue;
      const issue = await api.request("GET", `${ROOT}/issues/${row.publication.issue}`);
      const proof = await require("./discovery-origin.cjs").verifyDiscoveryIssue(api, issue);
      if (!proof || issue.state !== "open") continue;
      return {
        kind: "finding",
        lane: "app",
        number: issue.number,
        head: row.intake.head,
        criteriaHash: proof.criteriaHash,
        revision: row.intake.id,
        sourceRun: String(r.id),
        sourceAttempt: r.run_attempt,
        actor: { login: r.actor.login, id: r.actor.id },
      };
    }
    return null;
  }
  const functional = require("./functional-discovery-contract.cjs");
  if (
    source.path === ".github/workflows/factory-monitor.yml" ||
    source.path === functional.WORKFLOW_PATH
  ) {
    const functionalRun = source.path === functional.WORKFLOW_PATH;
    const file = functionalRun ? functional.WORKFLOW_FILE : "factory-monitor.yml";
    const r = await verifiedRun(api, String(source.id), source.run_attempt, file);
    const { state: monitor } = await new MonitorStore(
      api,
      functionalRun ? "functional" : "production"
    ).read();
    const incident = monitor.incidents[monitor.active];
    if (
      !incident ||
      incident.recovered ||
      (functionalRun && incident.source.runId !== String(r.id))
    )
      return null;
    const issue = await api.request("GET", `${ROOT}/issues/${incident.issue}`);
    if (
      functionalRun &&
      (issue.state !== "open" || !issue.labels?.some((label) => label.name === "factory-ready"))
    )
      return null;
    const proof = await verifyMonitorIssue(api, issue);
    if (state.tickets[String(issue.number)] || !proof) return null;
    return {
      kind: "monitor",
      lane: "app",
      number: issue.number,
      head: proof.workflowSha,
      criteriaHash: criteriaHash(issue),
      revision: incident.id,
      sourceRun: proof.runId,
      sourceAttempt: proof.runAttempt,
      actor: { login: r.actor.login, id: r.actor.id },
    };
  }
  if (source.path === ".github/workflows/factory-ci.yml") {
    const r = await verifiedRun(api, String(source.id), source.run_attempt, "factory-ci.yml", {
      success: false,
    });
    if (r.event === "push") {
      if (r.head_sha !== context.workflowSha || r.conclusion !== "success") return null;
      const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
      if (main.object?.sha !== r.head_sha) return null;
      const app = await mainQueueSignal(api, r);
      if (!app) return null;
      const { findCompatibilityRefresh } = require("./dependency-refresh-wake.cjs");
      return (await findCompatibilityRefresh(api, state, r, vars)) ?? app;
    }
    if (r.event !== "pull_request" || !["success", "failure"].includes(r.conclusion)) return null;
    const config = alertWakeConfig(vars);
    for (const link of r.pull_requests || []) {
      let pr;
      try {
        pr = dependency.prOK(
          await api.request("GET", `${ROOT}/pulls/${link.number}`),
          false,
          config
        );
      } catch {
        return null;
      }
      if (pr.number !== link.number || pr.head.sha !== r.head_sha) return null;
      const generated = Boolean(dependency.alertKey(pr.head.ref));
      const failed = r.conclusion === "failure";
      let revision = pr.base.sha;
      if (generated) {
        if (failed) return null;
        try {
          revision = (await verifyAlertCI(api, pr, r, config)).base;
        } catch {
          return null;
        }
      } else {
        dependency.filesOK(await api.request("GET", `${ROOT}/pulls/${pr.number}/files?per_page=3`));
        if (failed) {
          const { verifyNativeFailureRun } = require("./dependency-native-recovery.cjs");
          if (!(await verifyNativeFailureRun(api, pr, r))) return null;
          const compare = await api.request(
            "GET",
            `${ROOT}/compare/${pr.base.sha}...${pr.head.sha}?per_page=1`
          );
          if (compare.behind_by !== 0 || compare.merge_base_commit?.sha !== pr.base.sha)
            return null;
        } else {
          const jobs = await api.pages(
            `${ROOT}/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`,
            "jobs"
          );
          if (
            jobs.filter(
              (j) => j.name === "verify" && j.conclusion === "success" && j.status === "completed"
            ).length !== 1
          )
            return null;
        }
        const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
        if (pr.base.sha !== main.object?.sha) return null;
      }
      return {
        kind: generated ? "dependency-alert-ci" : failed ? "dependency-failed-ci" : "dependency-ci",
        lane: "dependency",
        number: pr.number,
        head: pr.head.sha,
        criteriaHash: dependency.criteria(pr.number),
        revision,
        sourceRun: String(r.id),
        sourceAttempt: r.run_attempt,
        actor: { login: r.actor.login, id: r.actor.id },
      };
    }
    return null;
  }
  if (!Object.hasOwn(c.DRAIN_LANES, source.path)) return null;
  const r = await verifiedRun(
    api,
    String(source.id),
    source.run_attempt,
    source.path.split("/").at(-1),
    { success: false }
  );
  // Only the interrupted owner can wake a targeted reconciliation while its slot is held.
  const interrupted = interruptedAppSignal(state, r);
  if (interrupted) return interrupted;
  // Other completions advance the queue once their lease has been released.
  const grants = Object.values(state.grants).filter(
    (g) => g.runId === String(r.id) && g.runAttempt === r.run_attempt
  );
  if (
    grants.some((g) => g.status !== "finished") ||
    slots
      .activeEntries(state)
      .some((e) => e.runId === String(r.id) && e.runAttempt === r.run_attempt)
  )
    return null;
  if (r.path === `.github/workflows/${c.LANES.app}`) {
    const owners = appMergeOwners(state, r.id, r.run_attempt);
    if (owners.length) return appMergeSignal(api, state, r, owners);
  }
  if (r.path === `.github/workflows/${c.LANES.dependency}`) {
    const continuation = await require("./dependency-continuation.cjs").findContinuation(
      api,
      state,
      r,
      vars,
      store
    );
    if (continuation) return continuation;
    if (!grants.length) {
      const owners = dependencyReleaseOwners(state, r);
      if (owners.length)
        return slots.pendingIntent(state)
          ? null
          : dependencyReleaseSignal(api, state, r, store, owners);
    }
  }
  if (!grants.length)
    return r.path === `.github/workflows/${c.LANES.dependency}`
      ? preparationDrain(api, state, r, store)
      : releasedAppSignal(state, r);
  return {
    kind: "drain",
    lane: c.DRAIN_LANES[r.path],
    number: grants[0].ticket,
    head: r.head_sha,
    criteriaHash: c.digest(grants.map((g) => g.id).sort()),
    revision: String(r.run_attempt),
    sourceRun: String(r.id),
    sourceAttempt: r.run_attempt,
    actor: { login: r.actor.login, id: r.actor.id },
  };
}
async function handleWake({
  api,
  context,
  event,
  vars,
  preview = false,
  store = new WakeStore(api),
  ledger = new Ledger(api),
}) {
  if (typeof preview !== "boolean") throw Error("Invalid wake preview");
  if (!preview && vars.FACTORY_EVENT_PICKUP_ENABLED !== "true") return { outcome: "disabled" };
  const producer = await verifyProducer(api, context);
  if (context.event === "schedule") {
    if (preview) return { outcome: "ignored" };
    return require("./wake-queue.cjs").recoverScheduledWake({
      api,
      context,
      vars,
      store,
      ledger,
      producer,
      dispatchWake,
    });
  }
  if (
    context.event === "issues" &&
    event.issue?.number === Number(vars.FACTORY_ACTIVITY_ISSUE_NUMBER)
  )
    return { outcome: "ignored" };
  const source = event.workflow_run;
  const queue = require("./wake-queue.cjs");
  const idleHandoff =
    !preview &&
    event.repository?.full_name === c.REPOSITORY &&
    context.event === "workflow_run" &&
    event.action === "completed" &&
    source?.path === ".github/workflows/factory-automatic.yml" &&
    (source.event === "schedule" ||
      queue.manualPickup(source) ||
      queue.appWakeId(source) ||
      (vars.FACTORY_EXTERNAL_PICKUP_ENABLED === "true" &&
        require("./pickup-timer.cjs").timerRun(source))) &&
    source.conclusion === "success" &&
    c.ID.test(String(source.id))
      ? await queue.nextDependency({
          api,
          source,
          context,
          vars,
          ledger,
          store,
          state: (await ledger.read()).state,
        })
      : null;
  if (idleHandoff?.duplicate) return { outcome: "duplicate" };
  let signal =
    idleHandoff?.signal ?? (await classifySignal({ api, event, context, vars, ledger, store }));
  if (!signal)
    return {
      outcome: "ignored",
      ...(idleHandoff?.skipped?.length ? { skipped: idleHandoff.skipped } : {}),
    };
  c.validateSignal(signal);
  if (preview) return { outcome: "preview", lane: signal.lane, number: signal.number };
  const controls = (await ledger.read()).state;
  if (controls.stop) return { outcome: "stopped" };
  if (vars.FACTORY_ENABLED !== "true" || vars.FACTORY_AUTOMATION_ENABLED !== "true")
    return { outcome: "disabled" };
  if (
    c.isFailedDependencyCI(signal) ||
    c.isDependencyContinuation(signal) ||
    c.isDependencyRefresh(signal)
  ) {
    if (queue.dependencyWakeAttempted(controls, signal, vars)) return { outcome: "ignored" };
    // A parent running an older controller cannot read this receipt kind. The
    // existing dependency scan can reconsider eligible work after release.
    if (
      slots.usedCapacity(controls) &&
      !(await store.read()).state.receipts[c.sourceKey(signal)] &&
      !(await activeWakeReadersAreCurrent(api, controls, context.workflowSha))
    )
      return { outcome: "busy" };
  }
  const concurrent = Number(vars.FACTORY_MAX_CONCURRENT_TICKETS);
  if (![1, 2].includes(concurrent)) throw Error("Invalid wake capacity setting");
  const interruptedOwner =
    c.isInterruptedApp(signal) &&
    slots.owns(slots.activeFor(controls, signal.number), {
      ticket: signal.number,
      runId: signal.sourceRun,
      runAttempt: signal.sourceAttempt,
    });
  const continuationDeferred = (candidate) => queue.continuationDeferred(controls, candidate, vars);
  const busy =
    continuationDeferred(signal) ||
    (!interruptedOwner &&
      !slots.capacity(controls, concurrent) &&
      (!idleHandoff?.terminal ||
        (await queue.terminalDependency(
          api,
          controls,
          vars.FACTORY_AUTOMERGE_ENABLED === "true"
        )) !== idleHandoff.terminal));
  const drain =
    signal.kind === "drain" &&
    !c.isQueueCheckDrain(signal) &&
    !c.isMainQueueCheck(signal) &&
    !c.isInterruptedApp(signal)
      ? signal
      : null;
  const sourceDrain = idleHandoff?.queueCheck ?? drain;
  const preparation = c.isPreparationDrain(signal);
  const alreadyDrained = (state) =>
    sourceDrain &&
    Object.values(state.receipts).some(
      (r) =>
        r.signal.kind === "drain" &&
        r.signal.sourceRun === sourceDrain.sourceRun &&
        r.signal.sourceAttempt === sourceDrain.sourceAttempt &&
        r.status !== "pending"
    );
  const observed = [];
  const deferred = [];
  const skipped = idleHandoff?.skipped || [];
  let completedDrain =
    !busy && idleHandoff?.queueCheck && idleHandoff.queueCheck !== signal
      ? c.createWake({ signal: idleHandoff.queueCheck, producer })
      : undefined;
  if (drain && !busy) {
    const { state } = await store.read();
    if (alreadyDrained(state)) return { outcome: "duplicate" };
    const pending = queue
      .prioritizeContinuations(
        Object.values(state.receipts).filter(
          (r) =>
            r.status === "pending" &&
            !continuationDeferred(r.signal) &&
            (r.signal.kind !== "drain" || c.isAppQueueCheck(r.signal)) &&
            (preparation
              ? r.signal.lane === "dependency" && c.isDependencyCI(r.signal)
              : drain.lane === "app" || r.signal.kind !== "finding")
        )
      )
      .slice(0, MAX_DRAIN_SOURCE_CHECKS);
    const deadline = Date.now() + DRAIN_SOURCE_CHECK_WINDOW_MS;
    for (const queued of pending) {
      if (Date.now() >= deadline) break;
      try {
        if (
          queued.signal.lane === "app" &&
          queued.signal.kind !== "drain" &&
          controls.tickets[String(queued.signal.number)]
        )
          throw new c.StaleWakeSource("Wake issue already admitted");
        if (preparation && queue.dependencyWakeAttempted(controls, queued.signal, vars))
          throw new c.StaleWakeSource("Wake dependency head already attempted");
        await require("./trusted-wake.cjs").verifySource(api, queued.signal, false, vars);
      } catch (error) {
        const expired = error instanceof c.StaleWakeSource;
        (expired ? observed : deferred).push(queued.id);
        skipped.push({
          kind: queued.signal.kind,
          number: queued.signal.number,
          reason: expired ? error.message : "Wake evidence could not be verified",
        });
        continue;
      }
      // Ordinary app pickup selects its own priority work from the app queue.
      if (drain.lane === "app" && queued.signal.lane === "app") {
        observed.push(queued.id);
        break;
      }
      completedDrain = c.createWake({ signal: drain, producer });
      signal = queued.signal;
      break;
    }
  }
  // Preparation completions only hand off a verified, targeted CI receipt.
  const dispatch = !preparation || signal !== drain;
  const diagnostics = skipped.length ? { skipped } : {};
  const receipt = c.createWake({ signal, producer });
  const claim = await store.update((state) => {
    c.validateWakes(state);
    const old = state.receipts[receipt.id];
    const oldDrain = completedDrain && state.receipts[completedDrain.id];
    const previousMainWake =
      (c.isDependencyRefresh(signal) || c.isMainQueueCheck(signal)) &&
      Object.values(state.receipts).find(
        (r) =>
          r.id !== receipt.id &&
          (c.isDependencyRefresh(r.signal) || c.isMainQueueCheck(r.signal)) &&
          r.signal.sourceRun === signal.sourceRun
      );
    if (previousMainWake) return { state, duplicate: true, receiptId: previousMainWake.id };
    if ((old && old.status !== "pending") || alreadyDrained(state))
      return { state, duplicate: true };
    const newReceipts = Number(!old) + Number(Boolean(completedDrain && !oldDrain));
    if (Object.keys(state.receipts).length + newReceipts > c.MAX_RECEIPTS)
      throw Error("Wake registry full; retained receipts require owner maintenance");
    state.receipts[receipt.id] = old || receipt;
    if (!busy) {
      state.receipts[receipt.id].status = dispatch ? "intent" : "observed";
      state.receipts[receipt.id].producer = producer;
      if (dispatch) state.receipts[receipt.id].at = new Date().toISOString();
      if (completedDrain)
        state.receipts[completedDrain.id] = { ...completedDrain, status: "observed" };
      for (const id of observed) {
        if (state.receipts[id]?.status === "pending") state.receipts[id].status = "observed";
      }
      // Move temporarily unverifiable receipts behind unchecked work for the next completion.
      for (const id of deferred) {
        const pending = state.receipts[id];
        if (pending?.status !== "pending") continue;
        delete state.receipts[id];
        state.receipts[id] = pending;
      }
    }
    return { state, duplicate: false };
  });
  if (claim.duplicate) return { outcome: "duplicate", receiptId: claim.receiptId ?? receipt.id };
  if (busy) return { outcome: "busy", receiptId: receipt.id };
  if (!dispatch) return { outcome: "observed", receiptId: receipt.id, ...diagnostics };
  return dispatchWake(api, store, receipt, diagnostics);
}

async function dispatchWake(api, store, receipt, diagnostics = {}) {
  const { signal } = receipt;
  const inputs = {
    wake_id: receipt.id,
    ...(signal.lane === "app" ? { dry_run: false } : { preview: false }),
  };
  try {
    await api.request("POST", `${ROOT}/actions/workflows/${c.LANES[signal.lane]}/dispatches`, {
      ref: "main",
      inputs,
    });
  } catch {
    return { outcome: "uncertain", receiptId: receipt.id, ...diagnostics };
  }
  await store.update((state) => {
    const r = state.receipts[receipt.id];
    if (r.status === "intent") r.status = "sent";
    return { state };
  });
  return { outcome: "dispatched", lane: signal.lane, receiptId: receipt.id, ...diagnostics };
}
module.exports = {
  classifySignal,
  verifiedRun,
  verifyProducer,
  handleWake,
  alertWakeConfig,
  verifyAlertCI,
  mainQueueSignal,
  appMergeSignal,
  appMergeOwners,
  interruptedAppSignal,
  releasedAppSignal,
  dependencyReleaseSignal,
};
