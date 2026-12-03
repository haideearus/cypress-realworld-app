const slots = require("./active-tickets.cjs");
const { terminalParent } = require("./active-runs.cjs");
const policy = require("./policy.cjs");
const { Controller, criteriaHash } = require("./controller.cjs");
const { Ledger, ROOT } = require("./github.cjs");
const { validPath } = require("./artifacts.cjs");
const { verifyMonitorIssue } = require("./monitor-origin.cjs");
const { ConfirmationUnavailable, readMergePR, mergeReceipt } = require("./merge-confirmation.cjs");
const { isFactoryPullForIssue } = require("./factory-pr-identity.cjs");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PENDING_CHECK_STATUSES = new Set([
  "queued",
  "requested",
  "waiting",
  "pending",
  "in_progress",
]);
const OLD_GATE_STEP = "Verify current-head independent proof without a model or state write";
const CURRENT_GATE_STEP = "Verify exact-head review with current trusted main";
const GATE_REFRESH_LABEL = "factory-gate-refresh";
const GATE_REFRESH_UNAVAILABLE = "Current trusted review gate unavailable after refresh";
const fingerprint = (ticket) => {
  const { merge, ...rest } = ticket;
  return JSON.stringify(rest);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
class IntentHeld extends Error {}

class AutomaticMerger {
  constructor(api, config, context, { sleep = delay, maxPolls = 30 } = {}) {
    if (!Number.isSafeInteger(maxPolls) || maxPolls < 1 || maxPolls > 180)
      throw new Error("Invalid merge polling limit");
    this.api = api;
    this.config = config;
    this.context = context;
    this.ledger = new Ledger(api);
    this.controller = new Controller(api, config, context);
    this.sleep = sleep;
    this.maxPolls = maxPolls;
  }
  authorize() {
    if (
      !policy.isAutomaticContext(this.context) ||
      !/^[1-9]\d*$/.test(this.context.runId || "") ||
      !Number.isSafeInteger(this.context.runAttempt) ||
      this.context.runAttempt < 1
    )
      throw new Error("Unauthorized automatic merge context");
  }
  enabled() {
    return this.config.enabled && this.config.automatic && this.config.autoMerge;
  }
  branchFor(ticket) {
    return `agent/factory-${ticket}`;
  }
  mergeLock(state, ticket, merge) {
    return (
      merge?.status === "intent" &&
      slots.owns(slots.activeFor(state, ticket), { ticket, ...merge }) &&
      !Object.values(state.grants).some(
        (grant) => grant.ticket === ticket && grant.status === "reserved"
      )
    );
  }
  automaticTicket(state, ticket) {
    const t = state.tickets[String(ticket)];
    if (t?.findingApiRecovery) throw new Error("Final finding recovery requires a manual merge");
    if (
      !t ||
      t.origin !== "factory" ||
      !t.automatic ||
      !this.config.appSlug ||
      t.automatic.appSlug !== this.config.appSlug ||
      t.automatic.workflowRef !== policy.AUTOMATIC_WORKFLOW_REF ||
      !policy.SHA.test(t.automatic.workflowSha || "") ||
      !/^[a-f0-9]{64}$/.test(t.criteriaHash || "") ||
      (t.pr !== null && t.pr !== undefined && (!Number.isSafeInteger(t.pr) || t.pr < 1)) ||
      (t.branch !== undefined && t.branch !== `agent/factory-${ticket}`)
    )
      throw new Error("Ticket lacks matching automatic factory provenance");
    return t;
  }
  stateTicket(state, ticket, expected) {
    policy.assertNotStopped(state);
    this.authorize();
    const t = this.automaticTicket(state, ticket);
    if (
      (state.version === 1
        ? slots.activeEntries(state).length > 0
        : slots.activeFor(state, ticket) && t.merge?.status === "intent") &&
      !this.mergeLock(state, ticket, t.merge) &&
      !this.ownsPremergeLease(state, ticket, t)
    )
      throw new Error("An active ticket holds the factory lock");
    if (
      Object.entries(state.tickets).some(
        ([id, other]) => Number(id) !== ticket && other.merge?.status === "intent"
      )
    )
      throw new Error("Another merge intent holds the global merge writer");
    if (!Number.isSafeInteger(t.pr) || t.pr < 1)
      throw new Error("Ticket lacks matching automatic factory provenance");
    const review = policy.reviewGate(state, { number: t.pr, head: t.head });
    if (!review.ok) throw new Error(review.reason);
    if (expected && fingerprint(t) !== fingerprint(expected))
      throw new Error("Automatic ticket identity, CI, or approval changed");
    return t;
  }
  async current(ticket, expected) {
    const { state } = await this.ledger.read();
    return this.stateTicket(state, ticket, expected);
  }
  ownsPremergeLease(_state, _ticket, _t) {
    return false;
  }
  async issue(ticket, t, { merged = false, confirmation = false } = {}) {
    const issue = await this.api.request("GET", `${ROOT}/issues/${ticket}`);
    const monitor = t.monitor
      ? await verifyMonitorIssue(this.api, issue, { proof: t.monitor, requireActive: false })
      : null;
    const finding =
      t.finding &&
      (await require("./discovery-origin.cjs").verifyRepairOrigin(this.api, issue, t.finding));
    if (t.feature && !confirmation && t.feature.mode !== this.config.featureMode)
      throw Error("Weekly feature mode changed before a new merge");
    const feature =
      t.feature &&
      (await require("./feature-origin.cjs").verifyFeatureIssue(this.api, issue, {
        proof: t.feature,
        allowClosed: merged,
        ...(confirmation ? {} : { mode: this.config.featureMode }),
      }));
    if (
      issue.number !== ticket ||
      issue.pull_request ||
      (t.monitor
        ? !monitor
        : t.finding
          ? !finding
          : t.feature
            ? !feature
            : issue.user?.login !== policy.OWNER) ||
      (issue.state !== "open" && !(merged && issue.state === "closed")) ||
      criteriaHash(issue) !== t.criteriaHash
    )
      throw new Error("Current issue criteria, owner, or state changed");
  }
  async pr(ticket, t, { confirmation = false } = {}) {
    const pr = await readMergePR(this.api, t.pr, confirmation);
    if (
      pr.number !== t.pr ||
      !["open", "closed"].includes(pr.state) ||
      pr.head?.sha !== t.head ||
      pr.head?.ref !== `agent/factory-${ticket}` ||
      pr.head?.repo?.full_name !== policy.REPOSITORY ||
      pr.base?.repo?.full_name !== policy.REPOSITORY ||
      pr.base?.ref !== "main" ||
      pr.user?.login !== `${this.config.appSlug}[bot]` ||
      pr.draft !== false
    )
      throw new Error("Automatic PR identity or head changed");
    if (pr.state === "open" && !confirmation) {
      const files = await this.api.pages(`${ROOT}/pulls/${t.pr}/files`);
      if (
        files.length < 1 ||
        files.length > 50 ||
        files.some(
          (file) =>
            !validPath(file.filename) ||
            (file.previous_filename !== undefined && !validPath(file.previous_filename))
        )
      )
        throw new Error("Automatic merge only permits factory application changes");
    }
    return pr;
  }
  associated(rows, ticket) {
    return (
      Array.isArray(rows) &&
      rows.some(
        (pr) =>
          pr.number === ticket.pr &&
          pr.head?.sha === ticket.head &&
          pr.head?.ref === this.branchFor(ticket.number, ticket) &&
          pr.url === `https://api.github.com${ROOT}/pulls/${ticket.pr}` &&
          pr.head?.repo?.url === `https://api.github.com${ROOT}` &&
          pr.base?.ref === "main" &&
          pr.base?.repo?.url === `https://api.github.com${ROOT}`
      )
    );
  }
  async nativeCheck(checks, name, file, ticket, t, refresh) {
    // Check names alone do not establish an issuer, workflow, or PR identity.
    const candidates = checks.filter((check) => check.name === name);
    if (
      candidates.length === 0 ||
      candidates.some((check) => !Number.isSafeInteger(check.id) || check.id < 1)
    )
      throw new Error(`Missing native required check: ${name}`);
    const association = { ...t, number: ticket };
    for (const check of candidates.sort((a, b) => b.id - a.id)) {
      if (
        check.app?.id !== 15368 ||
        check.head_sha !== t.head ||
        !Number.isSafeInteger(check.check_suite?.id)
      )
        throw new Error(`Untrusted or stale native required check: ${name}`);
      const prefix = `https://github.com/${policy.REPOSITORY}/actions/runs/`;
      const match =
        typeof check.details_url === "string" &&
        check.details_url.startsWith(prefix) &&
        /^([1-9]\d*)\/job\/([1-9]\d*)$/.exec(check.details_url.slice(prefix.length));
      if (
        !match ||
        !Number.isSafeInteger(Number(match[1])) ||
        !Number.isSafeInteger(Number(match[2]))
      )
        throw new Error(`Native check has no trusted Actions job: ${name}`);
      const runId = Number(match[1]);
      const run = await this.api.request("GET", `${ROOT}/actions/runs/${runId}`);
      // The durable dispatched CI creates another "verify" check on this head.
      // Its exact reservation is checked separately; it cannot replace native PR CI.
      if (
        name === "verify" &&
        runId === t.ci.runId &&
        run.id === runId &&
        run.event === "workflow_dispatch" &&
        run.path === ".github/workflows/factory-ci.yml" &&
        run.check_suite_id === check.check_suite.id
      )
        continue;
      if (
        run.id !== runId ||
        run.path !== `.github/workflows/${file}` ||
        run.event !== "pull_request" ||
        run.head_sha !== t.head ||
        run.head_branch !== this.branchFor(ticket, t) ||
        run.repository?.full_name !== policy.REPOSITORY ||
        run.head_repository?.full_name !== policy.REPOSITORY ||
        run.check_suite_id !== check.check_suite.id ||
        !this.associated(check.pull_requests, association) ||
        !this.associated(run.pull_requests, association)
      )
        throw new Error(`Native check does not belong to its trusted PR workflow: ${name}`);
      const pendingRefresh = { passed: false, failed: false, pending: true, runId };
      if (refresh?.afterRunId) {
        if (runId <= refresh.afterRunId) return pendingRefresh;
        if (refresh.runId && (refresh.runId !== runId || refresh.runAttempt !== run.run_attempt))
          throw new Error(GATE_REFRESH_UNAVAILABLE);
      } else if (refresh) {
        if (
          runId !== refresh.runId ||
          !Number.isSafeInteger(run.run_attempt) ||
          run.run_attempt < 1 ||
          run.run_attempt > refresh.runAttempt
        )
          throw new Error("Native review gate run or attempt changed during refresh");
        if (run.run_attempt < refresh.runAttempt) return pendingRefresh;
      }
      const jobsPath = refresh?.runId
        ? `${ROOT}/actions/runs/${runId}/attempts/${refresh.runAttempt}/jobs`
        : `${ROOT}/actions/runs/${runId}/jobs?filter=latest`;
      const jobs = await this.api.pages(jobsPath, "jobs").catch((error) => {
        if (refresh && error.status === 404) return [];
        throw error;
      });
      const advertised = jobs.filter((job) => job.id === Number(match[2]));
      // During a requested rerun the commit check and the attempt's job list
      // can arrive in either order. Never accept the earlier attempt's check.
      if (refresh && advertised.length === 0) return pendingRefresh;
      const matching = advertised.filter(
        (job) =>
          job.run_id === runId &&
          job.name === name &&
          (!refresh ||
            (job.head_sha === t.head &&
              (job.run_attempt === undefined || job.run_attempt === run.run_attempt))) &&
          job.check_run_url === `https://api.github.com${ROOT}/check-runs/${check.id}`
      );
      if (advertised.length !== 1 || matching.length !== 1)
        throw new Error(`Native check does not identify its current workflow job: ${name}`);
      const job = matching[0];
      const passed =
        check.status === "completed" &&
        check.conclusion === "success" &&
        job.status === "completed" &&
        job.conclusion === "success" &&
        run.status === "completed" &&
        run.conclusion === "success";
      const failed =
        check.status === "completed" &&
        check.conclusion === "failure" &&
        job.status === "completed" &&
        job.conclusion === "failure" &&
        run.status === "completed" &&
        run.conclusion === "failure";
      const pending =
        !passed &&
        [check, job, run].every((item) =>
          item.status === "completed"
            ? item.conclusion === "success"
            : PENDING_CHECK_STATUSES.has(item.status)
        );
      if (
        refresh?.afterRunId &&
        (!Number.isSafeInteger(run.run_attempt) ||
          run.run_attempt < 1 ||
          (passed &&
            !job.steps?.some(
              (step) => step.name === CURRENT_GATE_STEP && step.conclusion === "success"
            )))
      )
        throw new Error(GATE_REFRESH_UNAVAILABLE);
      const legacy =
        name === "Factory review gate" && job.steps?.some((step) => step.name === OLD_GATE_STEP);
      return { passed, failed, pending, runId, runAttempt: run.run_attempt, legacy: !!legacy };
    }
    throw new Error(`Missing native required check: ${name}`);
  }
  async checks(ticket, t, { waitForVerify = false, waitForGate = false, refresh } = {}) {
    let refreshedPR;
    for (let waits = 0; ; waits++) {
      if (waits > 0) {
        const current = await this.current(ticket, t);
        refreshedPR = await this.pr(ticket, current);
        if (refreshedPR.state !== "open")
          throw new Error("PR closed while waiting for native required verify");
      }
      const checks = await this.api.pages(
        `${ROOT}/commits/${t.head}/check-runs?filter=all`,
        "check_runs"
      );
      const verify = await this.nativeCheck(checks, "verify", "factory-ci.yml", ticket, t);
      let waitingFor = "native required verify";
      if (verify.passed) {
        const gate = await this.nativeCheck(
          checks,
          "Factory review gate",
          "factory-review-status.yml",
          ticket,
          t,
          refresh
        );
        if (waitForGate && gate.pending) {
          waitingFor = "native required review gate";
        } else {
          if (!refreshedPR || !gate.passed) return gate;
          if (refreshedPR.mergeable === true && refreshedPR.mergeable_state === "clean")
            return { ...gate, refreshedPR };
          if (
            refreshedPR.mergeable === false ||
            (refreshedPR.mergeable !== null && refreshedPR.mergeable_state !== "blocked")
          )
            throw new Error("PR mergeability is not clean");
          waitingFor = "PR mergeability after native required checks";
        }
      } else if (!verify.pending || !waitForVerify) {
        throw new Error("Native required verify check is not successful");
      }
      if (waits === this.maxPolls) {
        if (waitingFor === "native required review gate")
          throw Object.assign(Error("Native review gate is pending or unavailable"), {
            code: "FACTORY_VERIFIED_GATE_PENDING",
          });
        throw new Error(`Timed out waiting for ${waitingFor}`);
      }
      if (waits === 0) console.log(`Waiting for ${waitingFor} on the reviewed PR head`);
      await this.sleep(10000);
    }
  }
  async waitForRefreshedGate(ticket, expected, refresh, waitFirst = false) {
    let waitingFor = "the native review gate refresh";
    for (let wait = waitFirst; ; wait = true) {
      if (wait) {
        if (refresh.remainingPolls === 0) break;
        refresh.remainingPolls--;
        await this.sleep(5000);
      }
      const t = await this.current(ticket, expected);
      const gate = await this.checks(ticket, t, { refresh });
      if (gate.passed) {
        if (refresh.afterRunId) {
          refresh.runId = gate.runId;
          refresh.runAttempt = gate.runAttempt;
        }
        const pr = await this.pr(ticket, t);
        if (
          pr.state !== "open" ||
          pr.mergeable === false ||
          (pr.mergeable !== null && !["blocked", "clean"].includes(pr.mergeable_state))
        )
          throw new Error("PR mergeability is not clean");
        if (pr.mergeable === true && pr.mergeable_state === "clean") return;
        waitingFor = "clean PR mergeability after the native review gate refresh";
      } else {
        if (gate.failed || !gate.pending)
          throw new Error(
            refresh.afterRunId
              ? GATE_REFRESH_UNAVAILABLE
              : "Refreshed native review gate did not pass"
          );
        waitingFor = "the native review gate refresh";
      }
    }
    if (refresh.afterRunId) throw new Error(GATE_REFRESH_UNAVAILABLE);
    throw new Error(`Timed out waiting for ${waitingFor}`);
  }
  async requestCurrentGate(pr) {
    if (pr.labels?.some((label) => label.name === GATE_REFRESH_LABEL)) return;
    const route = `${ROOT}/labels/${GATE_REFRESH_LABEL}`;
    try {
      if ((await this.api.request("GET", route)).name !== GATE_REFRESH_LABEL)
        throw new Error(GATE_REFRESH_UNAVAILABLE);
    } catch (error) {
      if (error.status !== 404) throw error;
      try {
        await this.api.request("POST", `${ROOT}/labels`, {
          name: GATE_REFRESH_LABEL,
          color: "bfdadc",
          description: "Request the current trusted, model-free review check on this PR",
        });
      } catch (writeError) {
        const refused =
          Number.isInteger(writeError.status) &&
          writeError.status < 500 &&
          writeError.status !== 422;
        if (refused || (await this.api.request("GET", route)).name !== GATE_REFRESH_LABEL)
          throw writeError;
      }
    }
    // A labelled event creates native PR check provenance on the same head.
    // A second POST would not create a fresh event if GitHub applied the first.
    try {
      await this.api.request("POST", `${ROOT}/issues/${pr.number}/labels`, {
        labels: [GATE_REFRESH_LABEL],
      });
    } catch (error) {
      if (Number.isInteger(error.status) && error.status < 500) throw error;
      const observed = await this.api.request("GET", `${ROOT}/pulls/${pr.number}`);
      if (
        observed.number !== pr.number ||
        observed.state !== "open" ||
        observed.head?.sha !== pr.head.sha ||
        observed.head?.repo?.full_name !== policy.REPOSITORY ||
        !observed.labels?.some((label) => label.name === GATE_REFRESH_LABEL)
      )
        throw new Error(GATE_REFRESH_UNAVAILABLE);
    }
  }
  async ci(t) {
    const ci = await this.controller.validateCI(t.ci?.runId, t.head, t.ci);
    if (!ci.passed) throw new Error("Correlated exact-head factory CI failed");
  }
  record(status, t, mergeCommit) {
    return {
      status,
      head: t.head,
      pr: t.pr,
      at: new Date().toISOString(),
      runId: this.context.runId,
      runAttempt: this.context.runAttempt,
      ...(mergeCommit ? { mergeCommit } : {}),
    };
  }
  async persist(ticket, expected, record, previous) {
    if (!this.enabled()) throw new Error("Automatic merge disabled");
    return this.ledger.update(async (state) => {
      const t = this.stateTicket(state, ticket, expected);
      if (!same(t.merge, previous)) throw new IntentHeld("Merge intent changed concurrently");
      // Recheck within the CAS mutation: a receipt can arrive while a different
      // observer is waiting for GitHub's PR metadata.
      this.checkReceipt(state, ticket, t, record);
      const entry = slots.activeFor(state, ticket);
      if (record.status === "intent") {
        this.authorizeNewIntent(t);
        const nextOwner = { ticket, runId: record.runId, runAttempt: record.runAttempt };
        if (entry && !slots.owns(entry, nextOwner)) {
          const parent = await this.api.request(
            "GET",
            `${ROOT}/actions/runs/${entry.runId}/attempts/${entry.runAttempt}`
          );
          if (parent.status !== "completed" || parent.run_attempt !== entry.runAttempt)
            throw new IntentHeld("Existing ticket parent is not confirmed terminal");
          slots.releaseActive(state, entry);
        }
        slots.claimActive(state, nextOwner, this.config.concurrent);
      } else if (entry) {
        if (Object.values(state.grants).some((g) => g.ticket === ticket && g.status === "reserved"))
          throw new IntentHeld("Ticket still has a reserved model grant");
        slots.releaseActive(state, entry);
      }
      t.merge = record;
      return { state, merge: record };
    });
  }
  result(t, extra = {}) {
    return { ticket: Number(t.number), pr: t.pr, head: t.head, merged: false, ...extra };
  }
  async reconcile(ticket, t, pr, { dryRun = false } = {}) {
    if (pr.merged !== true && pr.state !== "closed") return null;
    const merged = pr.merged === true;
    if (merged && (pr.state !== "closed" || !policy.SHA.test(pr.merge_commit_sha || "")))
      throw new Error("Merged PR has no verifiable merge commit");
    await this.issue(ticket, t, { merged, confirmation: true, observed: pr });
    const status = merged ? "merged" : "closed";
    if (
      !dryRun &&
      (t.merge?.status !== status || (merged && t.merge.mergeCommit !== pr.merge_commit_sha))
    ) {
      const record = this.record(status, t, merged ? pr.merge_commit_sha : undefined);
      try {
        await this.persist(ticket, t, record, t.merge);
      } catch (error) {
        if (!(error instanceof IntentHeld)) throw error;
        const current = await this.current(ticket, t);
        if (current.merge?.status !== status) throw error;
      }
    }
    return this.result(
      { ...t, number: ticket },
      {
        merged: !dryRun && merged,
        closed: !merged,
        ...(dryRun ? { dryRun: true, wouldMerge: false } : {}),
        ...(merged ? { mergeCommit: pr.merge_commit_sha } : {}),
      }
    );
  }
  async beforeWrite(ticket, expected, intent) {
    if (!this.enabled()) throw new Error("Automatic merge disabled");
    const t = await this.recheck("ledger", async () => {
      const current = await this.current(ticket, expected);
      if (!same(current.merge, intent)) throw new IntentHeld("Merge intent changed concurrently");
      return current;
    });
    const pr = await this.recheck("pr-identity", async () => {
      const current = await this.pr(ticket, t);
      await this.issue(ticket, t, { merged: current.merged === true });
      return current;
    });
    await this.recheck("saved-ci", () => this.ci(t));
    return { t, pr };
  }
  async recheck(_stage, check) {
    return check();
  }
  authorizeNewIntent(_ticket) {}
  unsentFailure(_ticket, _intent, _error) {
    return {};
  }
  async release(ticket, expected, intent, error) {
    await this.ledger.update((state) => {
      const t = this.stateTicket(state, ticket, expected);
      if (!same(t.merge, intent) || !this.mergeLock(state, ticket, intent))
        throw new IntentHeld("Cannot release another merge lock");
      slots.releaseActive(state, { ticket, runId: intent.runId, runAttempt: intent.runAttempt });
      // This method is called only before the PUT can be issued. Preserve the
      // unsent intent in audit so the next run may try fresh preflight checks.
      policy.audit(state, "automatic_merge_not_sent", {
        ticket,
        head: t.head,
        runId: intent.runId,
        previousMergeIntent: t.merge,
        ...this.unsentFailure(t, intent, error),
      });
      delete t.merge;
      return { state };
    });
  }
  async receipt(ticket, expected, intent, receipt) {
    await this.ledger.update((state) => {
      const t = this.stateTicket(state, ticket, expected);
      if (!same(t.merge, intent) && !["merged", "closed"].includes(t.merge?.status))
        throw new IntentHeld("Merge intent changed before receipt");
      state.audit.push({
        at: new Date().toISOString(),
        event: "automatic_merge_api_result",
        ticket,
        pr: t.pr,
        head: t.head,
        runId: intent.runId,
        runAttempt: intent.runAttempt,
        ...receipt,
      });
      if (
        receipt.outcome === "accepted" &&
        t.merge?.status === "merged" &&
        receipt.mergeCommit !== t.merge.mergeCommit
      ) {
        state.audit.push({
          at: new Date().toISOString(),
          event: "automatic_merge_confirmation_conflict",
          ticket,
          previousMergeRecord: t.merge,
        });
        t.merge = intent;
        slots.claimActive(
          state,
          { ticket, runId: intent.runId, runAttempt: intent.runAttempt },
          this.config.concurrent
        );
      }
      return { state };
    });
  }
  latestReceipt(state, ticket, t) {
    return state.audit.findLast(
      (row) =>
        row.event === "automatic_merge_api_result" &&
        row.ticket === ticket &&
        row.head === t.head &&
        row.pr === t.pr
    );
  }
  checkReceipt(state, ticket, t, record) {
    const receipt = this.latestReceipt(state, ticket, t);
    if (
      record.status === "merged" &&
      receipt?.outcome === "accepted" &&
      receipt.mergeCommit !== record.mergeCommit
    )
      throw new Error("Merge confirmation disagrees with retained API receipt");
  }
  async confirm(ticket, expected, { dryRun = false } = {}) {
    let reason = "merge_confirmation_pending";
    for (let poll = 0; poll < (dryRun ? 1 : this.maxPolls); poll++) {
      if (poll) await this.sleep(5000);
      const { state } = await this.ledger.read();
      const t = this.stateTicket(state, ticket, expected);
      try {
        const receipt = this.latestReceipt(state, ticket, t);
        if (t.merge?.status === "intent" && !receipt) {
          // Another observer cannot race the in-flight writer's API response.
          let owner;
          try {
            owner = await this.api.request(
              "GET",
              `${ROOT}/actions/runs/${t.merge.runId}/attempts/${t.merge.runAttempt}`
            );
          } catch {
            throw new ConfirmationUnavailable();
          }
          if (owner.status !== "completed") continue;
        }
        const pr = await this.pr(ticket, t, { confirmation: true });
        reason = "merge_confirmation_pending";
        this.checkReceipt(state, ticket, t, {
          status: pr.merged === true ? "merged" : "pending",
          mergeCommit: pr.merge_commit_sha,
        });
        const terminal = await this.reconcile(ticket, t, pr, { dryRun });
        if (terminal) return terminal;
      } catch (error) {
        if (!(error instanceof ConfirmationUnavailable)) throw error;
        reason = "merge_confirmation_unavailable";
      }
    }
    return this.result(
      { ...expected, number: ticket },
      { pending: true, reason, ...(dryRun ? { dryRun: true, wouldMerge: false } : {}) }
    );
  }
  async permitWrite(ticket, t) {
    if (t.publishedRecovery?.parent)
      await require("./published-review-recovery.cjs").assertRecoveryBase(this.api, t);
  }
  async holdMovedBase(ticket, expected, dryRun) {
    const recovery = require("./published-review-recovery.cjs");
    if (!dryRun) {
      await this.ledger.update((state) => {
        const t = this.stateTicket(state, ticket, expected);
        if (t.merge || !t.publishedRecovery?.parent)
          throw new IntentHeld("Published recovery changed before recording the stale base");
        const entry = slots.activeFor(state, ticket);
        if (entry && !slots.owns(entry, { ...t.publishedRecovery.parent, ticket }))
          throw new IntentHeld("Another parent owns this published repair");
        if (entry) slots.releaseActive(state, entry);
        policy.audit(state, "published_review_base_changed", {
          ticket,
          head: t.head,
          previousApproval: t.approval,
        });
        t.status = "blocked";
        t.approval = null;
        t.feedback = recovery.STALE_REASON;
        recovery.recordStaleParent(t);
        return { state };
      });
    }
    return { ticket, merged: false, reason: recovery.STALE_REASON };
  }
  async restoreIntentOwnership(ticket, expected) {
    await this.ledger.update(async (state) => {
      const current = this.stateTicket(state, ticket, expected);
      if (current.merge?.status !== "intent" || !same(current.merge, expected.merge))
        throw new IntentHeld("Merge intent changed before ownership restoration");
      const owner = { ticket, runId: current.merge.runId, runAttempt: current.merge.runAttempt };
      const entry = slots.activeFor(state, ticket);
      if (entry && !slots.owns(entry, owner))
        throw new IntentHeld("Another parent owns this ticket");
      if (!entry) {
        if (!(await terminalParent(this.api, owner)))
          throw new IntentHeld("Original merge owner is not confirmed terminal");
        slots.claimActive(state, owner, this.config.concurrent);
        policy.audit(state, "automatic_merge_ownership_restored", { ticket, ...owner });
      }
      return { state };
    });
  }
  async verifyLifecycleReview(store, lifecycle, number, base) {
    if (lifecycle.dependencyOrigin) return true;
    if (lifecycle.runnerBudget?.profile.jobs["review-check"]) {
      const { lifecycle: current } = await store.load(lifecycle.id);
      if (
        current.head !== lifecycle.head ||
        !(await require("./review-check-refresh.cjs").meteredGatePassed({
          store,
          api: this.api,
          lifecycle: current,
        }))
      )
        return false;
    }
    const result = await require("./normal-review-gate.cjs").verifyNormalPRReview({
      api: this.api,
      store,
      context: { number, base, head: lifecycle.head },
    });
    return result.ok;
  }
  async mergeLifecycle({ store, lifecycleId, pullRequest, repositoryId, actorId, stage }) {
    if (!stage) this.authorize();
    if (!this.enabled()) return { ok: false, reason: "HOLD_CI_MERGE_OWNER" };
    const c = require("./lifecycle-contract.cjs");
    const sideEffects = require("./native-ci-effects.cjs");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return { ok: false, reason: "HOLD_CI_LEDGER" };
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const owner = snapshot.state.activeTickets[lifecycleId];
    if (
      lifecycle.kind !== "ticket" ||
      lifecycle.phase !== "merge" ||
      lifecycle.status !== "running" ||
      owner?.runId !== this.context.runId ||
      owner.runAttempt !== this.context.runAttempt ||
      (stage &&
        (owner.grantId !== stage.grantId ||
          owner.dispatch?.actorId !== actorId ||
          owner.dispatch?.repositoryId !== repositoryId ||
          !(await stage.reauthorize())))
    )
      return { ok: false, reason: "HOLD_CI_MERGE_OWNER" };
    if (!(await this.controller.matchesAcceptedLifecycleTicket(store, lifecycle)))
      return { ok: false, reason: "HOLD_CI_ISSUE_CHANGED" };
    const ci = stage
      ? await require("./ci-admission.cjs").currentPullCI({
          store,
          api: this.api,
          lifecycleId,
          pullRequest,
          head: lifecycle.head,
          branch: this.branchFor(lifecycle.issue),
        })
      : await this.controller.ciLifecycle({ store, lifecycleId, pullRequest });
    if (!ci.ok) return ci;
    const ticket = lifecycle.issue;
    const t = {
      number: ticket,
      pr: pullRequest,
      head: lifecycle.head,
      ci: { ...ci, runId: Number(ci.runId) },
    };
    const pr = await this.pr(ticket, t);
    if (
      pr.state !== "open" ||
      pr.mergeable !== true ||
      pr.mergeable_state !== "clean" ||
      (stage ? !isFactoryPullForIssue(pr, ticket) : !(await this.checks(ticket, t)).passed)
    )
      return { ok: false, reason: "HOLD_CI_REQUIRED_CHECKS" };
    if (!(await this.verifyLifecycleReview(store, lifecycle, pullRequest, pr.base?.sha)))
      return { ok: false, reason: "HOLD_V3_REVIEW_EVIDENCE" };
    const allocation = await sideEffects.claimSquashCI({
      store,
      api: this.api,
      lifecycleId,
      pullRequest,
      head: lifecycle.head,
      repositoryId,
      actorId,
      owner,
    });
    if (!allocation.ok) return allocation;
    const freshEffect = () =>
      sideEffects.freshEffect({ store, lifecycleId, owner, head: lifecycle.head, pullRequest });
    let submitted = false;
    try {
      const currentMain = await sideEffects.mainHead(this.api);
      if (
        currentMain !== allocation.base ||
        !(await this.controller.matchesAcceptedLifecycleTicket(store, lifecycle)) ||
        (!stage && !(await freshEffect())) ||
        !(await this.verifyLifecycleReview(store, lifecycle, pullRequest, currentMain)) ||
        (stage && (!(await stage.reauthorize()) || !(await freshEffect())))
      ) {
        await sideEffects.resolveSquash({
          store,
          lifecycleId,
          pullRequest,
          kind: "unsent",
          evidence: { currentMain },
        });
        return { ok: false, reason: "HOLD_CI_MERGE_UNSENT" };
      }
      submitted = true;
      const merged = await (stage?.api ?? this.api).request(
        "PUT",
        ROOT + "/pulls/" + pullRequest + "/merge",
        {
          sha: lifecycle.head,
          merge_method: "squash",
        }
      );
      if (merged?.merged === false) {
        await sideEffects.resolveSquash({
          store,
          lifecycleId,
          pullRequest,
          kind: "rejected",
          evidence: { merged: false },
        });
        return { ok: false, reason: "HOLD_CI_MERGE_REJECTED" };
      }
      if (merged?.merged !== true || !c.stringMatch(c.SHA, merged.sha))
        return { ok: false, reason: "HOLD_CI_MERGE_PENDING" };
      return await sideEffects.materializeSquashCI({
        store,
        api: this.api,
        head: merged.sha,
        actorId,
      });
    } catch (error) {
      if (!submitted) {
        try {
          if (
            await sideEffects.resolveSquash({
              store,
              lifecycleId,
              pullRequest,
              kind: "unsent",
              evidence: { readFailed: true },
            })
          )
            return { ok: false, reason: "HOLD_CI_MERGE_UNSENT" };
        } catch {
          // The existing escrow stays intact if its terminal write cannot be proved.
        }
      }
      // The protected controller reconciles an ambiguous PUT against the actual push.
      return { ok: false, reason: "HOLD_CI_MERGE_PENDING" };
    }
  }
  async merge(ticket, { dryRun = false } = {}) {
    this.authorize();
    if (!Number.isSafeInteger(ticket) || ticket < 1 || typeof dryRun !== "boolean")
      throw new Error("Invalid automatic merge request");
    if (!dryRun && !this.enabled())
      return { ticket, merged: false, reason: "Automatic merge disabled" };
    const { state } = await this.ledger.read();
    const candidate = this.automaticTicket(state, ticket);
    if (candidate.status !== "reviewed" && candidate.merge === undefined)
      return {
        ticket,
        merged: false,
        reason: "Ticket is not independently reviewed; nothing is ready to merge",
      };
    const t = this.stateTicket(state, ticket);
    // An existing intent may represent a completed write with a lost response.
    // Workflow terminality and still-open metadata never authorize a second PUT.
    if (t.merge?.status === "intent") {
      if (!dryRun && !slots.activeFor(state, ticket)) await this.restoreIntentOwnership(ticket, t);
      return this.confirm(ticket, t, { dryRun });
    }
    const pr = await this.recheck("pr-identity", () => this.pr(ticket, t));
    const terminal = await this.reconcile(ticket, t, pr, { dryRun });
    if (terminal) return terminal;
    if (["merged", "closed"].includes(t.merge?.status))
      throw new Error("Terminal merge record disagrees with current PR state");
    const recovery = require("./published-review-recovery.cjs");
    if (t.publishedRecovery?.parent) {
      try {
        await recovery.assertRecoveryBase(this.api, t);
      } catch (error) {
        if (error instanceof recovery.RecoveryStaleBase)
          return this.holdMovedBase(ticket, t, dryRun);
        throw error;
      }
    }
    const currentFeatureParent =
      recovery.recoveryParent(t, this.context) ||
      (t.automatic &&
        t.automatic.runId === this.context.runId &&
        t.automatic.runAttempt === this.context.runAttempt &&
        t.automatic.workflowSha === this.context.workflowSha);
    if (
      t.feature &&
      (t.feature.mode !== this.config.featureMode ||
        (!currentFeatureParent &&
          !slots.activeFor(state, ticket) &&
          (await require("./feature-priority.cjs").repairsWaiting(
            this.api,
            this.config,
            this.context,
            state
          ))))
    )
      return { ticket, merged: false, reason: "Feature merge paused by mode or ready repairs" };
    await this.recheck("pr-identity", () => this.issue(ticket, t));
    await this.recheck("saved-ci", () => this.ci(t));
    const gate = await this.recheck("required-checks", async () => {
      const proof = await this.checks(ticket, t, {
        waitForGate: !dryRun,
        waitForVerify:
          !dryRun &&
          (t.origin === "factory" || !!require("./dependency-contract.cjs").alertKey(t.branch)),
      });
      if (!proof.passed && !proof.failed)
        throw new Error("Native review gate is pending or unavailable");
      if (proof.passed) {
        const latest = proof.refreshedPR ?? pr;
        if (latest.mergeable !== true || latest.mergeable_state !== "clean")
          throw new Error("PR mergeability is not clean");
      }
      return proof;
    });
    if (dryRun)
      return this.result(
        { ...t, number: ticket },
        { dryRun: true, wouldMerge: gate.passed, needsRefresh: gate.failed }
      );
    const refresh = gate.passed
      ? undefined
      : await this.recheck("required-checks", async () => {
          const current = await this.current(ticket, t);
          const currentPR = await this.pr(ticket, current);
          await this.issue(ticket, current);
          await this.ci(current);
          const latestGate = await this.checks(ticket, current);
          if (latestGate.passed) return;
          if (
            !latestGate.failed ||
            latestGate.runId !== gate.runId ||
            latestGate.runAttempt !== gate.runAttempt ||
            !Number.isSafeInteger(gate.runAttempt) ||
            gate.runAttempt < 1 ||
            !Number.isSafeInteger(gate.runAttempt + 1)
          )
            throw new Error("Native metadata gate identity changed before refresh");
          if (latestGate.legacy) {
            const target = { afterRunId: gate.runId, remainingPolls: this.maxPolls };
            await this.requestCurrentGate(currentPR);
            await this.waitForRefreshedGate(ticket, t, target, true);
            return target;
          }
          const target = {
            runId: gate.runId,
            runAttempt: gate.runAttempt + 1,
            remainingPolls: this.maxPolls,
          };
          // Refresh only the metadata job. The CI and model runs remain unchanged.
          await this.api.request("POST", `${ROOT}/actions/runs/${gate.runId}/rerun-failed-jobs`);
          await this.waitForRefreshedGate(ticket, t, target, true);
          return target;
        });
    const intent = this.record("intent", t);
    try {
      await this.persist(ticket, t, intent, t.merge);
    } catch (error) {
      if (!(error instanceof IntentHeld)) throw error;
      const current = await this.current(ticket, t);
      return this.confirm(ticket, current);
    }
    try {
      const latest = await this.beforeWrite(ticket, t, intent);
      const completed = await this.reconcile(ticket, latest.t, latest.pr);
      if (completed) return completed;
      await this.recheck("required-checks", async () => {
        if (refresh) return this.waitForRefreshedGate(ticket, t, refresh);
        if (
          !(await this.checks(ticket, t)).passed ||
          latest.pr.state !== "open" ||
          latest.pr.mergeable !== true ||
          latest.pr.mergeable_state !== "clean"
        )
          throw new Error("Native checks or clean PR mergeability changed");
      });
      await this.recheck("dependency-evidence", () => this.permitWrite(ticket, t));
    } catch (error) {
      await this.release(ticket, t, intent, error);
      if (error instanceof recovery.RecoveryStaleBase) return this.holdMovedBase(ticket, t, false);
      throw error;
    }
    let receipt;
    try {
      const response = await this.api.request("PUT", `${ROOT}/pulls/${t.pr}/merge`, {
        sha: t.head,
        merge_method: "squash",
      });
      receipt = mergeReceipt(response);
    } catch (error) {
      receipt = mergeReceipt(null, error);
    }
    await this.receipt(ticket, t, intent, receipt);
    return this.confirm(ticket, t);
  }
}

module.exports = { AutomaticMerger };
