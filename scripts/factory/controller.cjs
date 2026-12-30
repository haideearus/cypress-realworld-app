const slots = require("./active-tickets.cjs");
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const policy = require("./policy.cjs");
const recovery = require("./recovery.cjs");
const { GitHub, Ledger, ROOT } = require("./github.cjs");
const { validateChanges, validateReview, secretLike } = require("./artifacts.cjs");
const { verifyMonitorIssue } = require("./monitor-origin.cjs");
const { MonitorStore } = require("./monitor-state.cjs");
const criteriaHash = (issue) =>
  createHash("sha256")
    .update(JSON.stringify([issue.title, issue.body || ""]))
    .digest("hex");
function acceptedOwnerTicket(lifecycle, issue) {
  return (
    lifecycle.kind === "ticket" &&
    issue?.number === lifecycle.issue &&
    issue.state === "open" &&
    !issue.pull_request &&
    issue.user?.login === policy.OWNER &&
    !require("./functional-finding.cjs").marked(issue) &&
    criteriaHash(issue) === lifecycle.criteriaHash
  );
}
function nextCycleSlot(slot) {
  const match = typeof slot === "string" && /^cycle([1-9]\d*)$/.exec(slot);
  const cycle = match ? Number(match[1]) : 0;
  if (!Number.isSafeInteger(cycle) || cycle < 1 || cycle > policy.MAX_CODING_ATTEMPTS)
    throw new Error("Invalid coding cycle slot");
  return cycle === policy.MAX_CODING_ATTEMPTS ? null : `cycle${cycle + 1}`;
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CI_DISCOVERY_POLL_MS = 30000;
const CI_STATUS_POLL_MS = 60000;
const CI_MAX_POLLS = 60;
const CI_POLL_BUDGET_MS = (CI_MAX_POLLS - 1) * CI_DISCOVERY_POLL_MS;
const QUOTA_WAIT_OPERATIONS = new Set(["ci", "review", "assess", "assess_pr", "preflight_pr"]);
const identity = (ctx, extra = {}) => ({ ...ctx, ...extra });
async function drillIssueReason(api, issue) {
  if (
    /\[DRILL\]/i.test(issue.title) ||
    issue.labels?.some(
      (label) => (typeof label === "string" ? label : label?.name) === "factory-drill"
    )
  )
    return "Drill issues cannot enter ordinary factory work";
  const { state } = await new MonitorStore(api, "drill").read();
  // The durable receipt remains authoritative after labels or ticket text are edited.
  return Object.values(state.incidents).some((incident) => incident.issue === issue.number)
    ? "Drill receipt cannot enter ordinary factory work"
    : null;
}
async function createCandidateCommit(api, head, files, ticket, previous) {
  const baseCommit = await api.request("GET", `${ROOT}/git/commits/${head}`);
  const tree = [];
  for (const f of files) {
    if (f.deleted) tree.push({ path: f.path, mode: "100644", type: "blob", sha: null });
    else {
      const blob = await api.request("POST", `${ROOT}/git/blobs`, {
        content: f.content,
        encoding: "utf-8",
      });
      tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
    }
  }
  const createdTree = await api.request("POST", `${ROOT}/git/trees`, {
    base_tree: typeof baseCommit.tree === "string" ? baseCommit.tree : baseCommit.tree.sha,
    tree,
  });
  return api.request("POST", `${ROOT}/git/commits`, {
    message: `Factory repair for ticket #${ticket}`,
    tree: createdTree.sha,
    parents: previous ? [head, previous] : [head],
  });
}
class Controller {
  constructor(api, config, context, { sleep = delay, maxPolls = CI_MAX_POLLS } = {}) {
    this.api = api;
    this.ledger = new Ledger(api);
    this.config = config;
    this.context = context;
    this.sleep = sleep;
    this.maxPolls = maxPolls;
  }
  authorize() {
    policy.authorize(this.context);
  }
  async initialize() {
    this.authorize();
    return this.ledger.initialize();
  }
  async issue(ticket) {
    if (!Number.isSafeInteger(ticket) || ticket < 1) throw new Error("Invalid ticket");
    const issue = await this.api.request("GET", `${ROOT}/issues/${ticket}`);
    if (
      issue.state !== "open" ||
      issue.pull_request ||
      typeof issue.title !== "string" ||
      issue.title.length > 300 ||
      (issue.body || "").length > 20000 ||
      secretLike(issue.title + "\n" + (issue.body || ""))
    )
      throw new Error("Ticket is not an eligible open issue");
    return issue;
  }
  async rejectDrillIssue(issue) {
    const reason = await drillIssueReason(this.api, issue);
    if (reason) throw Error(reason);
  }
  result(grant) {
    return {
      ready: true,
      grantId: grant.id,
      head: grant.head,
      ticket: grant.ticket,
      phase: grant.phase,
      slot: grant.slot,
    };
  }
  async admit(ticket, { recover = false } = {}) {
    this.authorize();
    if (ticket === this.config.activityIssue)
      throw Error("Activity journal cannot enter maintenance work");
    const automatic = policy.isAutomaticContext(this.context);
    if (!this.config.enabled)
      return { ready: false, reason: "Factory disabled; no model invocation" };
    if (automatic && !this.config.automatic)
      return { ready: false, reason: "Automatic factory disabled; no model invocation" };
    if (typeof recover !== "boolean") throw new Error("Invalid recovery operation");
    if (automatic && recover) throw new Error("Automatic admission cannot request recovery");
    const issue = await this.issue(ticket);
    await this.rejectDrillIssue(issue);
    if (require("./functional-finding.cjs").marked(issue))
      throw Error("Functional repair requires its runner-time origin");
    let monitor = null;
    let finding = null;
    let feature = null;
    if (
      automatic &&
      !issue.labels?.some(
        (label) => (typeof label === "string" ? label : label?.name) === "factory-ready"
      )
    )
      throw new Error("Automatic admission needs a trusted factory-ready issue");
    if (require("./feature-contract.cjs").marked(issue)) {
      if (!automatic || !["pilot", "live"].includes(this.config.featureMode))
        throw Error("Feature ticket requires the enabled automatic feature path");
      feature = await require("./feature-origin.cjs").verifyFeatureIssue(this.api, issue, {
        mode: this.config.featureMode,
      });
      if (!feature) throw Error("Feature ticket lacks a trusted publication receipt");
    }
    if (automatic && !feature && issue.user?.login !== policy.OWNER) {
      monitor = await verifyMonitorIssue(this.api, issue);
      if (!monitor && this.config.discovery)
        finding = await require("./discovery-origin.cjs").findingForAdmission(this.api, issue);
      if (!monitor && !finding)
        throw new Error("Automatic admission needs an owner or verified incident/finding issue");
    }
    const mainMoved = Error("Main advanced. A fresh automatic pickup on current main is required.");
    const snapshot = await this.ledger.read();
    const previous = snapshot.state.tickets[String(ticket)];
    if (automatic && previous) throw new Error("Automatic ticket already admitted");
    if (previous?.pr) await this.matchingPR(previous);
    try {
      const ref = await this.api.request("GET", `${ROOT}/git/ref/heads/agent/factory-${ticket}`);
      if (!previous?.pr || ref.object?.sha !== previous.head)
        throw new Error(
          "Orphaned publication branch or changed agent head; owner recovery required"
        );
    } catch (error) {
      if (error.status !== 404) throw error;
      if (previous?.pr) throw new Error("Published agent branch is missing");
    }
    const admitCurrent = async (state) => {
      const existing = state.tickets[String(ticket)];
      if (automatic && existing) throw new Error("Automatic ticket already admitted");
      const turns = require("./feature-turn.cjs");
      const turn = automatic ? turns.priority(state, this.config) : null;
      const priorityFeature = feature && turn?.ticket === ticket;
      const production =
        monitor && monitor.probeMode !== require("./functional-discovery-contract.cjs").PROBE_MODE;
      if (turn && !priorityFeature && !production) throw Error(turns.WAITING);
      if (feature) {
        const fresh = await this.issue(ticket);
        if (
          !(await require("./feature-origin.cjs").verifyFeatureIssue(this.api, fresh, {
            mode: this.config.featureMode,
            proof: feature,
          }))
        )
          throw Error("Feature origin changed before admission");
        const { repairsWaiting, productionIncident } = require("./feature-priority.cjs");
        if (
          priorityFeature
            ? slots.usedCapacity(state) ||
              slots.pendingIntent(state) ||
              (await productionIncident(this.api))
            : slots.activeEntries(state).some((entry) => state.tickets[entry.ticket]?.feature) ||
              (await repairsWaiting(this.api, this.config, this.context, state))
        )
          throw Error("Another active ticket or ready repair precedes this feature");
        if (priorityFeature) {
          try {
            const tested = await require("./discovery-run.cjs").testedMain(
              this.api,
              { workflowSha: this.context.workflowSha },
              {}
            );
            if (tested.head !== this.context.workflowSha) throw Error(turns.TESTED_MAIN);
          } catch (error) {
            throw new Error(turns.TESTED_MAIN, { cause: error });
          }
        }
      }
      const main = await this.api.request("GET", `${ROOT}/branches/main`);
      if (!policy.SHA.test(main.commit?.sha || "")) throw Error("Invalid current main revision");
      if (automatic && main.commit.sha !== this.context.workflowSha) throw mainMoved;
      if (finding && finding.intake.head !== main.commit.sha)
        throw Error("Discovery finding needs a new current-main replay");
      if (monitor) {
        const current = await verifyMonitorIssue(this.api, issue, { proof: monitor });
        if (!current || JSON.stringify(current) !== JSON.stringify(monitor))
          throw new Error("Monitor receipt changed before automatic admission");
      }
      if (
        finding &&
        !(await require("./discovery-origin.cjs").verifyRepairOrigin(this.api, issue, finding, {
          requireCurrent: true,
        }))
      )
        throw Error("Discovery intake changed before admission");
      if (
        automatic &&
        Object.entries(state.tickets).some(
          ([id, other]) =>
            id !== String(ticket) &&
            (other.automatic || other.dependency) &&
            (!other.feature || feature || slots.activeFor(state, Number(id))) &&
            !other.findingApiRecovery &&
            other.status === "reviewed" &&
            !["merged", "closed"].includes(other.merge?.status) &&
            (!other.dependency || require("./dependency-merge-retry.cjs").blocksQueue(other))
        )
      )
        throw new Error("Pending automatic merge must be reconciled");
      if (existing?.criteriaHash && existing.criteriaHash !== criteriaHash(issue))
        throw new Error("Ticket criteria changed; owner must review a new ticket");
      const request = identity(this.context, {
        ticket,
        phase: "code",
        slot: "cycle1",
        head:
          recover || (existing?.status === "blocked" && !existing.pr)
            ? main.commit.sha
            : existing?.head || main.commit.sha,
        ...(recover ? { recovery: recovery.ID } : {}),
      });
      const result = policy.reserve(state, request, this.config);
      result.state.tickets[String(ticket)].criteriaHash = criteriaHash(issue);
      if (automatic)
        result.state.tickets[String(ticket)].automatic = {
          workflowRef: this.context.workflowRef,
          workflowSha: this.context.workflowSha,
          runId: this.context.runId,
          runAttempt: this.context.runAttempt,
          appSlug: this.config.appSlug,
        };
      if (monitor) result.state.tickets[String(ticket)].monitor = monitor;
      if (finding) result.state.tickets[String(ticket)].finding = finding;
      if (feature) result.state.tickets[String(ticket)].feature = feature;
      if (priorityFeature) turns.update(result.state, turn.runId, { status: "finished" });
      return result;
    };
    try {
      const saved = await this.ledger.update(admitCurrent);
      return this.result(saved.grant);
    } catch (error) {
      if (error !== mainMoved) throw error;
      return { ready: false, reason: mainMoved.message };
    }
  }
  async currentTicket(ticket) {
    const loaded = await this.ledger.read();
    const t = loaded.state.tickets[String(ticket)];
    if (!t) throw new Error("Ticket has no usage reservation");
    if (t.origin === "drill") throw new Error("Drill tickets cannot enter ordinary factory work");
    return { ...loaded, ticket: t };
  }
  async ownerReviewTarget(ticket, prNumber) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error("Invalid owner PR");
    const issue = await this.issue(ticket);
    await this.rejectDrillIssue(issue);
    const pr = await this.api.request("GET", `${ROOT}/pulls/${prNumber}`);
    if (
      pr.state !== "open" ||
      pr.user?.login !== policy.OWNER ||
      pr.head?.repo?.full_name !== policy.REPOSITORY ||
      pr.base?.ref !== "main" ||
      !policy.SHA.test(pr.head?.sha || "") ||
      !pr.head?.ref
    )
      throw new Error("Review needs an open owner-authored PR in this repository targeting main");
    return { issue, pr };
  }
  async preflightOwnerReview(ticket, prNumber) {
    this.authorize();
    if (!this.config.enabled)
      return { ready: false, reason: "Factory disabled; no model invocation" };
    const { pr } = await this.ownerReviewTarget(ticket, prNumber);
    const { state } = await this.ledger.read();
    policy.assertNotStopped(state);
    return { ready: true, head: pr.head.sha };
  }
  async admitPR(ticket, prNumber, expectedHead) {
    this.authorize();
    if (!this.config.enabled)
      return { ready: false, reason: "Factory disabled; no model invocation" };
    const { issue, pr } = await this.ownerReviewTarget(ticket, prNumber);
    if (expectedHead !== undefined && pr.head.sha !== expectedHead)
      throw new Error("Owner PR head changed after review preflight");
    const saved = await this.ledger.update((state) => {
      const previous = state.tickets[String(ticket)];
      if (previous?.criteriaHash && previous.criteriaHash !== criteriaHash(issue))
        throw new Error("Ticket criteria changed; owner must review a new ticket");
      const result = policy.reserve(
        state,
        identity(this.context, {
          ticket,
          phase: "review",
          slot: "existing",
          origin: "owner-pr",
          pr: prNumber,
          head: pr.head.sha,
        }),
        this.config
      );
      const current = result.state.tickets[String(ticket)];
      current.criteriaHash = criteriaHash(issue);
      current.branch = pr.head.ref;
      current.ci = null;
      return result;
    });
    return this.result(saved.grant);
  }
  async matchingPR(t) {
    if (!t.pr) throw new Error("No published PR");
    const pr = await this.api.request("GET", `${ROOT}/pulls/${t.pr}`);
    if (t.origin === "dependency-pr") {
      const d = require("./dependency-contract.cjs");
      const attempt = d.matches(t, this.context, this.config);
      d.prOK(pr, false, this.config);
      const receipt = await require("./dependency-alert-repair.cjs").verifyAlertPR(
        this.api,
        pr,
        this.config
      );
      const compatibility = d.compatibilityForHead(t);
      const base = compatibility
        ? (await this.api.request("GET", `${ROOT}/git/ref/heads/main`)).object?.sha
        : (receipt?.base ?? pr.base.sha);
      if (
        pr.number !== t.pr ||
        pr.head.sha !== t.head ||
        pr.head.ref !== t.branch ||
        base !== attempt.base
      )
        throw new Error("Dependency PR identity changed");
      if (compatibility)
        require("./dependency-compatibility.cjs").repairFilesOK(
          await this.api.request("GET", `${ROOT}/pulls/${t.pr}/files?per_page=53`)
        );
      else if (!receipt || receipt.base === pr.base.sha)
        d.alertFilesOK(
          await this.api.request("GET", `${ROOT}/pulls/${t.pr}/files?per_page=3`),
          receipt
        );
      return pr;
    }
    if (
      pr.state !== "open" ||
      pr.head?.sha !== t.head ||
      pr.head?.repo?.full_name !== policy.REPOSITORY ||
      pr.base?.ref !== "main"
    )
      throw new Error("Published PR head or repository changed");
    if (
      policy.isAutomaticContext(this.context) &&
      (t.automatic?.appSlug !== this.config.appSlug ||
        pr.user?.login !== `${this.config.appSlug}[bot]`)
    )
      throw new Error("Automatic publisher must be the configured GitHub App");
    return pr;
  }
  async publish(grantId, bundle) {
    this.authorize();
    const loaded = await this.ledger.read();
    const grant = loaded.state.grants[grantId];
    if (!grant) throw new Error("Missing coding reservation");
    if (loaded.state.tickets[String(grant.ticket)]?.origin === "drill")
      throw new Error("Drill artifacts cannot be published");
    policy.preflight(
      loaded.state,
      grantId,
      identity(this.context, {
        ticket: grant.ticket,
        phase: "code",
        slot: grant.slot,
        head: grant.head,
      }),
      this.config
    );
    if (
      bundle?.kind !== "code" ||
      bundle.grantId !== grantId ||
      bundle.base !== grant.head ||
      typeof bundle.evidence !== "string" ||
      !bundle.evidence.trim() ||
      bundle.evidence.length > 20000 ||
      secretLike(bundle.evidence)
    )
      throw new Error("Invalid coding artifact");
    validateChanges(bundle.files);
    const t = loaded.state.tickets[String(grant.ticket)];
    if (t.finding)
      await require("./discovery-repair.cjs").verifyPublishedRepair(this.api, t, grant, bundle);
    const branch = `agent/factory-${grant.ticket}`;
    const previousPR = t.pr ? await this.matchingPR(t) : null;
    let branchExists = false;
    try {
      const ref = await this.api.request("GET", `${ROOT}/git/ref/heads/${branch}`);
      branchExists = true;
      if (!t.pr || ref.object?.sha !== grant.head)
        throw new Error("Agent branch collision or changed head");
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (t.pr && !branchExists) throw new Error("Published branch disappeared");
    const commit = await createCandidateCommit(this.api, grant.head, bundle.files, grant.ticket);
    if (branchExists)
      await this.api.request("PATCH", `${ROOT}/git/refs/heads/${branch}`, {
        sha: commit.sha,
        force: false,
      });
    else
      await this.api.request("POST", `${ROOT}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      });
    const pr = t.pr
      ? previousPR
      : await this.api.request("POST", `${ROOT}/pulls`, {
          head: branch,
          base: "main",
          draft: false,
          title: `Factory repair for #${grant.ticket}`,
          body: `Maintenance ticket: #${grant.ticket}\n\nAI coding evidence (untrusted until checked):\n\n${bundle.evidence}\n\nIndependent review and required CI are pending. This PR does not deploy production.`,
        });
    if (policy.isAutomaticContext(this.context) && pr.user?.login !== `${this.config.appSlug}[bot]`)
      throw new Error("Automatic publisher must be the configured GitHub App");
    await this.ledger.update((state) => {
      policy.preflight(
        state,
        grantId,
        identity(this.context, {
          ticket: grant.ticket,
          phase: "code",
          slot: grant.slot,
          head: grant.head,
        }),
        this.config
      );
      const next = policy.finish(state, grantId, {
        status: "awaiting_review",
        head: commit.sha,
        pr: pr.number,
      });
      next.tickets[String(grant.ticket)].branch = branch;
      if (t.finding)
        next.tickets[String(grant.ticket)].findingRedHash = bundle.findingVerification.redHash;
      return { state: next };
    });
    return { ready: true, pr: pr.number, head: commit.sha, ticket: grant.ticket };
  }
  async matchesAcceptedLifecycleTicket(store, lifecycle) {
    if (lifecycle.kind !== "ticket") return false;
    return require("./feature-origin.cjs").acceptedTicketIssue({
      api: this.api,
      store,
      lifecycle,
      issue: await this.issue(lifecycle.issue),
    });
  }
  async publishLifecycle({
    store,
    lifecycleId,
    codeGrantId,
    bundle,
    pullRequest = null,
    repositoryId,
    actorId,
    codeProof,
  }) {
    const { CI_WORKFLOW_BLOB, isManualTrialCI, ticketCI, numericId, positive } = require("./native-ci-index.cjs");
    const effects = require("./native-ci-effects.cjs");
    const v3 = codeProof && require("./stage-transport.cjs").readCodeProof(codeProof, store);
    const { FACTORY_APP, FACTORY_APP_ID } = require("./discovery-contract.cjs");
    const { json } = require("./lifecycle-contract.cjs");
    const { manualPilotMode, manualPilotRebased } = require("./manual-v3-pilot.cjs");
    const manual = Boolean(v3) && manualPilotMode(this.config.manualPilotEnv);
    if (!v3) this.authorize();
    if (
      !this.config.enabled ||
      (!this.config.automatic && !manual) ||
      (codeProof && !v3) ||
      (!v3 && !policy.isAutomaticContext(this.context)) ||
      (v3 &&
        (actorId !== String(FACTORY_APP_ID) ||
          this.config.appSlug + "[bot]" !== FACTORY_APP ||
          lifecycleId !== v3.owner.lifecycleId ||
          codeGrantId !== v3.owner.grantId ||
          repositoryId !== v3.owner.dispatch.repositoryId ||
          actorId !== v3.owner.dispatch.actorId ||
          pullRequest !== null ||
          json(bundle) !== json(v3.result.bundle))) ||
      !numericId(repositoryId) ||
      !numericId(actorId) ||
      (pullRequest !== null && !positive(pullRequest))
    )
      throw Error("Untrusted v3 publication context");
    const snapshot = await store.read();
    if (snapshot.legacy || snapshot.state.stopped) return { ok: false, reason: "HOLD_CI_LEDGER" };
    const { lifecycle } = await store.load(lifecycleId, snapshot);
    const owner = snapshot.state.activeTickets[lifecycleId];
    const grant = lifecycle.runnerBudget?.grants[codeGrantId];
    if (
      lifecycle.kind !== "ticket" ||
      lifecycle.phase !== "code" ||
      lifecycle.status !== "running" ||
      (manual && (!manualPilotRebased(snapshot.state, lifecycle) ||
        Object.values(lifecycle.runnerBudget.grants).filter(({ phase }) => phase === "code").length !== 1)) ||
      owner?.grantId !== codeGrantId ||
      (v3
        ? json(owner) !== json(v3.owner)
        : owner.runId !== this.context.runId || owner.runAttempt !== this.context.runAttempt) ||
      grant?.phase !== "code" ||
      grant.status !== "settled" ||
      (v3 &&
        (!require("./resource-policy.cjs").hasReportedModelUsage(grant) ||
          !require("./resource-policy.cjs").settleGrant({
            lifecycle,
            grantId: codeGrantId,
            terminalEvidence: v3.evidence,
          }).settled)) ||
      grant.identity.head !== lifecycle.head ||
      bundle?.kind !== "code" ||
      bundle.grantId !== codeGrantId ||
      bundle.base !== lifecycle.head ||
      typeof bundle.evidence !== "string" ||
      !bundle.evidence.trim() ||
      bundle.evidence.length > 20000 ||
      secretLike(bundle.evidence)
    )
      return { ok: false, reason: "HOLD_CI_PUBLICATION" };
    const accepted = async () => {
      if (!v3) return this.matchesAcceptedLifecycleTicket(store, lifecycle);
      const issue = await this.issue(lifecycle.issue);
      return (
        (await require("./feature-origin.cjs").acceptedTicketIssue({
          api: this.api,
          store,
          lifecycle,
          issue,
          readyOwner: true,
        })) &&
        !(await drillIssueReason(this.api, issue)) &&
        (await effects.mainHead(this.api)) === lifecycle.head
      );
    };
    if (!(await accepted())) return { ok: false, reason: "HOLD_CI_ISSUE_CHANGED" };
    validateChanges(bundle.files);
    const branch = "agent/factory-" + lifecycle.issue;
    const publisher = this.config.appSlug + "[bot]";
    const profiles = require("./qualification-exercise.cjs");
    const q = lifecycleId === profiles.bounds.lifecycleId ? profiles.bounds : profiles;
    const republishing = lifecycleId === q.lifecycleId &&
      Object.hasOwn(snapshot.state.mutations ?? {}, q.publicationRebaseId);
    if (republishing) {
      // Only a new metered submission may amend this exact failed publication.
      // No ticket, model, input or retry parameter gets to choose an existing PR.
      if (!v3 || manual || !q.publicationRecovery(snapshot.state, lifecycle) ||
          grant.claudeUsageMicroUsd !== q.publicationAllowance ||
          !q.verifyExercise(v3.result, { lifecycleId, criteriaHash: lifecycle.criteriaHash }, grant.claudeUsageMicroUsd) ||
          !await require("./publication-recovery.cjs").verifyFailedPublication(this.api, snapshot.state, lifecycle.head, q))
        return { ok: false, reason: "HOLD_CI_PUBLICATION_BRANCH" };
      pullRequest = q.failedPull;
    }
    const previous = republishing ? q.failedHead : lifecycle.head;
    let existing = false;
    try {
      const ref = await this.api.request("GET", ROOT + "/git/ref/heads/" + branch);
      if (pullRequest === null || ref.object?.sha !== previous)
        return { ok: false, reason: "HOLD_CI_PUBLICATION_BRANCH" };
      existing = true;
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (existing !== (pullRequest !== null))
      return { ok: false, reason: "HOLD_CI_PUBLICATION_BRANCH" };
    if (existing) {
      const pr = await this.api.request("GET", ROOT + "/pulls/" + pullRequest);
      if (
        pr.number !== pullRequest ||
        pr.state !== "open" ||
        pr.draft !== false ||
        pr.user?.login !== publisher ||
        String(pr.user?.id) !== actorId ||
        pr.head?.sha !== previous ||
        pr.head.ref !== branch ||
        pr.head.repo?.full_name !== policy.REPOSITORY ||
        String(pr.head.repo.id) !== repositoryId ||
        pr.base?.ref !== "main" ||
        pr.base.repo?.full_name !== policy.REPOSITORY ||
        String(pr.base.repo.id) !== repositoryId
      )
        return { ok: false, reason: "HOLD_CI_PUBLICATION_BRANCH" };
    }
    const base = await effects.mainHead(this.api);
    if (v3 && base !== lifecycle.head) return { ok: false, reason: "HOLD_ORDINARY_CODE_SOURCE" };
    const workflowBlob = v3
      ? await require("./ci-admission.cjs").workflowAt(this.api, base)
      : CI_WORKFLOW_BLOB;
    if (republishing && workflowBlob !== (q.amountBounds
      ? require("./native-ci-index.cjs").BOUNDS_CI_BLOB : require("./native-ci-index.cjs").PUBLICATION_CI_WORKFLOW_BLOB))
      return { ok: false, reason: "HOLD_CI_PROVENANCE" };
    if (manual ? !isManualTrialCI(workflowBlob) : !ticketCI(workflowBlob))
      return { ok: false, reason: "HOLD_CI_PROVENANCE" };
    if (workflowBlob !== CI_WORKFLOW_BLOB && !manual &&
        !require("./factory-pr-identity.cjs").admittedTicket(lifecycle, snapshot.state))
      return { ok: false, reason: "HOLD_CI_PUBLICATION" };
    const candidate = await createCandidateCommit(
      this.api,
      lifecycle.head,
      bundle.files,
      lifecycle.issue,
      // Always start the tree from tested main. The second parent preserves
      // the original PR by making the ref update a fast-forward.
      republishing ? q.failedHead : undefined
    );
    const reservation = await effects.claimPublicationCI({
      store,
      api: this.api,
      lifecycleId,
      expectedHead: lifecycle.head,
      owner,
      target: {
        event: "pull_request",
        head: candidate.sha,
        headBranch: branch,
        pullRequest,
        repositoryId,
        actorId,
        workflowSha: base,
        workflowBlob,
      },
    });
    if (!reservation.ok) return reservation;
    const stillOwned = () =>
      effects.freshEffect({
        store,
        lifecycleId,
        owner,
        head: candidate.sha,
        routeKey: require("./native-ci-index.cjs").routeKey({
          event: "pull_request",
          head: candidate.sha,
          headBranch: branch,
        }),
      });
    try {
      if ((republishing && !await require("./publication-recovery.cjs").verifyFailedPublication(
        this.api, snapshot.state, lifecycle.head, q)) || !(await accepted()) || !(await stillOwned()))
        return { ok: false, reason: "HOLD_CI_PUBLICATION_PENDING" };
      if (existing) {
        await this.api.request("PATCH", ROOT + "/git/refs/heads/" + branch, {
          sha: candidate.sha,
          force: false,
        });
        return { ok: true, pullRequest, head: candidate.sha, grantId: reservation.grantId };
      }
      await this.api.request("POST", ROOT + "/git/refs", {
        ref: "refs/heads/" + branch,
        sha: candidate.sha,
      });
      if ((v3 && !(await accepted())) || !(await stillOwned()))
        return { ok: false, reason: "HOLD_CI_PUBLICATION_PENDING" };
      const pr = await this.api.request("POST", ROOT + "/pulls", {
        head: branch,
        base: "main",
        draft: false,
        title: "Factory repair for #" + lifecycle.issue,
        body:
          "Maintenance ticket: #" +
          lifecycle.issue +
          "\n\nIndependent review and required CI are pending.",
      });
      if (
        !positive(pr?.number) ||
        pr.user?.login !== publisher ||
        String(pr.user.id) !== actorId ||
        pr.head?.sha !== candidate.sha
      )
        return { ok: false, reason: "HOLD_CI_PUBLICATION_PENDING" };
      return {
        ok: true,
        pullRequest: pr.number,
        head: candidate.sha,
        grantId: reservation.grantId,
      };
    } catch {
      // A ref or PR write may have happened. Keep the allocation for reconciliation.
      return { ok: false, reason: "HOLD_CI_PUBLICATION_PENDING" };
    }
  }
  async ciLifecycle({ store, lifecycleId, pullRequest }) {
    this.authorize();
    const { lifecycle } = await store.load(lifecycleId);
    if (
      lifecycle.kind !== "ticket" ||
      (lifecycle.dependencyOrigin && lifecycle.dependencyOrigin.pullRequest !== pullRequest)
    )
      return { ok: false, reason: "HOLD_CI_PROVENANCE" };
    return require("./ci-admission.cjs").currentPullCI({
      store,
      api: this.api,
      lifecycleId,
      pullRequest,
      head: lifecycle.head,
      branch: lifecycle.dependencyOrigin
        ? require("./dependency-contract.cjs").alertBranch(lifecycle.dependencyOrigin.key)
        : "agent/factory-" + lifecycle.issue,
    });
  }
  activeRun(state, ticket) {
    if (!slots.owns(slots.activeFor(state, ticket), { ...this.context, ticket }))
      throw new Error("Operation belongs to another active run");
  }
  async checkCurrentCI(ticket, t, expected) {
    await this.matchingPR(t);
    const loaded = await this.currentTicket(ticket);
    policy.assertNotStopped(loaded.state);
    this.activeRun(loaded.state, ticket);
    const current = loaded.ticket;
    if (
      current.head !== expected.head ||
      current.ci?.head !== expected.head ||
      current.ci?.requestId !== expected.requestId ||
      current.ci?.runId !== expected.runId ||
      current.ci?.passed !== expected.passed
    )
      throw new Error("CI reservation changed");
  }
  async validateCI(runId, head, reservation, expectedAttempt) {
    if (!Number.isSafeInteger(runId) || runId < 1) throw new Error("Invalid CI run ID");
    if (
      !reservation ||
      reservation.runId !== runId ||
      reservation.head !== head ||
      !/^[a-f0-9-]{36}$/.test(reservation.requestId || "")
    )
      throw new Error("CI run does not match its durable dispatch reservation");
    const run = await this.api.request("GET", `${ROOT}/actions/runs/${runId}`);
    if (
      run.head_sha !== head ||
      run.display_title !== `Factory CI / ${reservation.requestId}` ||
      run.event !== "workflow_dispatch" ||
      run.path !== ".github/workflows/factory-ci.yml" ||
      run.status !== "completed" ||
      (expectedAttempt !== undefined && run.run_attempt !== expectedAttempt)
    )
      throw new Error("CI does not cover the expected head or run attempt");
    const jobs = await this.api.pages(`${ROOT}/actions/runs/${runId}/jobs`, "jobs");
    const verified = jobs.filter((job) => job.name === "verify");
    return {
      passed:
        run.conclusion === "success" &&
        verified.length === 1 &&
        verified[0].status === "completed" &&
        verified[0].conclusion === "success",
      runId,
      head,
    };
  }
  async ci(ticket) {
    this.authorize();
    if (!this.config.enabled) throw new Error("Factory disabled");
    const { ticket: t, state } = await this.currentTicket(ticket);
    policy.assertNotStopped(state);
    this.activeRun(state, ticket);
    await this.matchingPR(t);
    const recovery = require("./published-review-recovery.cjs");
    if (recovery.recoveryParent(t, this.context)) await recovery.assertRecoveryBase(this.api, t);
    const existing = t.ci?.head === t.head ? t.ci : null;
    const requestId = existing?.requestId ?? randomUUID();
    const branch = t.branch || `agent/factory-${ticket}`;
    if (existing) {
      if (!/^[a-f0-9-]{36}$/.test(existing.requestId || ""))
        throw new Error("Invalid saved CI request");
      if (existing.runId !== null) {
        const verified = await this.validateCI(existing.runId, t.head, existing);
        if (verified.passed !== existing.passed) throw new Error("Saved CI outcome changed");
        await this.checkCurrentCI(ticket, t, existing);
        return { ...verified, requestId };
      }
    } else {
      const pending = { requestId, head: t.head, runId: null };
      await this.ledger.update((state) => {
        policy.assertNotStopped(state);
        this.activeRun(state, ticket);
        const current = state.tickets[String(ticket)];
        if (current.head !== t.head || current.ci?.head === t.head)
          throw new Error("CI dispatch already reserved or head changed");
        current.ci = pending;
        return { state };
      });
      const path = `${ROOT}/actions/workflows/factory-ci.yml/dispatches`;
      const payload = { ref: branch, inputs: { factory_request_id: requestId } };
      try {
        await this.api.request("POST", path, payload);
      } catch (error) {
        // Only a definite quota rejection says GitHub did not accept this dispatch.
        if (!(await this.api.waitForQuota?.(error))) throw error;
        await this.checkCurrentCI(ticket, t, pending);
        await this.api.request("POST", path, payload);
      }
    }
    const matches = (run) =>
      run.head_sha === t.head &&
      run.event === "workflow_dispatch" &&
      run.display_title === `Factory CI / ${requestId}`;
    const query = `event=workflow_dispatch&branch=${encodeURIComponent(branch)}&head_sha=${t.head}`;
    const findRun = async () => {
      const runs = await this.api.pages(
        `${ROOT}/actions/workflows/factory-ci.yml/runs?${query}`,
        "workflow_runs"
      );
      const matching = runs.filter(matches);
      if (matching.length > 1) throw new Error("Ambiguous CI dispatch identity");
      return matching[0];
    };
    let knownRunId = null;
    let remainingPollTime = CI_POLL_BUDGET_MS;
    const pollCache = {};
    for (let count = 0; count < this.maxPolls; count++) {
      const run =
        knownRunId === null
          ? await findRun()
          : await this.api.request("GET", `${ROOT}/actions/runs/${knownRunId}`, undefined, {
              pollCache,
            });
      if (knownRunId !== null && (run.id !== knownRunId || !matches(run)))
        throw new Error("CI dispatch identity changed");
      if (run?.status === "completed") {
        if (knownRunId !== null && (await findRun())?.id !== knownRunId)
          throw new Error("CI dispatch identity changed before verification");
        const reservation = { requestId, head: t.head, runId: run.id };
        const verified = await this.validateCI(run.id, t.head, reservation);
        await this.checkCurrentCI(ticket, t, { ...reservation, runId: null });
        const waitsBeforeSaving = this.api.quotaWaits;
        const saved = await this.ledger.update((state) => {
          policy.assertNotStopped(state);
          this.activeRun(state, ticket);
          const current = state.tickets[String(ticket)];
          if (
            current.head !== t.head ||
            current.ci?.head !== t.head ||
            current.ci?.requestId !== requestId ||
            current.ci?.runId !== null
          )
            throw new Error("CI reservation changed during verification");
          current.ci = { ...reservation, passed: verified.passed };
          return { state, ci: current.ci };
        });
        if (this.api.quotaWaits !== waitsBeforeSaving) {
          const refreshed = await this.validateCI(run.id, t.head, saved.ci);
          if (refreshed.passed !== saved.ci.passed) throw new Error("Saved CI outcome changed");
          await this.checkCurrentCI(ticket, t, saved.ci);
        }
        return { ...verified, requestId: saved.ci.requestId };
      }
      if (run && knownRunId === null) {
        if (!Number.isSafeInteger(run.id) || run.id < 1) throw new Error("Invalid CI run ID");
        knownRunId = run.id;
      }
      if (count + 1 >= this.maxPolls || remainingPollTime === 0) break;
      const interval = knownRunId === null ? CI_DISCOVERY_POLL_MS : CI_STATUS_POLL_MS;
      const pause = Math.min(remainingPollTime, interval);
      await this.sleep(pause);
      remainingPollTime -= pause;
    }
    throw new Error("Timed out waiting for the exact-head CI run");
  }
  async reserveReview(ticket, ciId, slot) {
    this.authorize();
    const { ticket: t } = await this.currentTicket(ticket);
    await this.matchingPR(t);
    const recovery = require("./published-review-recovery.cjs");
    const ci = await this.validateCI(ciId, t.head, t.ci);
    if (!ci.passed) throw new Error("CI failed; independent review not admitted");
    const result = await this.ledger.update(async (state) => {
      const current = state.tickets[String(ticket)];
      if (
        current.head !== t.head ||
        current.ci?.head !== t.head ||
        current.ci?.runId !== ciId ||
        current.ci?.requestId !== t.ci.requestId ||
        current.ci?.passed !== true
      )
        throw new Error("Ledger head or saved CI changed");
      if (recovery.recoveryParent(current, this.context)) {
        policy.assertNotStopped(state);
        await recovery.assertRecoveryBase(this.api, current);
      }
      return policy.reserve(
        state,
        identity(this.context, { ticket, phase: "review", slot, head: t.head }),
        this.config
      );
    });
    return this.result(result.grant);
  }
  async block(ticket, reason, gatewayJob) {
    await this.ledger.update((original) => {
      const state = structuredClone(original);
      const active = slots.activeFor(state, ticket);
      if (
        !active ||
        active.ticket !== ticket ||
        active.runId !== this.context.runId ||
        active.runAttempt !== this.context.runAttempt
      )
        throw new Error("Cannot finish another active run");
      const t = state.tickets[String(ticket)];
      for (const g of Object.values(state.grants))
        if (g.ticket === ticket && g.status === "reserved") {
          g.status = "finished";
          g.outcome = "blocked";
          if (
            gatewayJob &&
            g.phase === "code" &&
            g.slot === "cycle1" &&
            g.runId === active.runId &&
            g.runAttempt === active.runAttempt &&
            require("./delayed-retry.cjs").retryableTicket(t) &&
            !t.delayedRetry &&
            t.coding === 1 &&
            t.reviews === 0 &&
            !t.pr &&
            !t.branch &&
            !t.ci &&
            !t.approval
          ) {
            t.delayedRetry = require("./delayed-retry.cjs").receipt(g.id, gatewayJob);
            policy.audit(state, "delayed_retry_queued", {
              ticket,
              sourceRun: g.runId,
              grant: g.id,
              ...t.delayedRetry,
            });
          }
        }
      const keepFeedback = t.delayedRetry?.parent && t.status === "retry" && t.feedback;
      const recovery = require("./published-review-recovery.cjs");
      if (reason === recovery.STALE_REASON) recovery.recordStaleParent(t);
      t.status = "blocked";
      t.approval = null;
      if (!keepFeedback) t.feedback = reason;
      slots.releaseActive(state, active);
      policy.audit(state, "blocked", { ticket, reason });
      return { state };
    });
    return { retry: false, reason };
  }
  async assess(ticket, results, ciId, reviewGrantId, bundle, slot) {
    this.authorize();
    const recovery = require("./published-review-recovery.cjs");
    const recoveryTicket =
      results.coding === "skipped" &&
      results.publication === "skipped" &&
      slot === "cycle1" &&
      (await this.currentTicket(ticket)).ticket;
    const resuming = recovery.recoveryParent(recoveryTicket, this.context);
    if (resuming && results.review !== "success") {
      try {
        await recovery.assertRecoveryBase(this.api, recoveryTicket);
      } catch (error) {
        if (error instanceof recovery.RecoveryStaleBase)
          return this.block(ticket, recovery.STALE_REASON);
        throw error;
      }
    }
    if (
      (!resuming && (results.coding !== "success" || results.publication !== "success")) ||
      results.ci !== "success"
    ) {
      if (resuming) return this.block(ticket, recovery.INTERRUPTED_REASON);
      let gatewayJob;
      if (
        this.config.priorityRetry &&
        slot === "cycle1" &&
        results.coding === "failure" &&
        results.publication === "skipped" &&
        results.ci === "skipped" &&
        policy.isAutomaticContext(this.context)
      ) {
        gatewayJob = await require("./delayed-retry.cjs")
          .failedJob(this.api, this.context)
          .catch(() => null);
      }
      return this.block(
        ticket,
        gatewayJob
          ? "Temporary GitHub gateway error before Claude; check delayed retry eligibility"
          : "Agent, publication, or CI infrastructure failed; no automatic model retry",
        gatewayJob
      );
    }
    const { ticket: t } = await this.currentTicket(ticket);
    await this.matchingPR(t);
    const ci = await this.validateCI(ciId, t.head, t.ci);
    if (ci.passed) {
      if (results.review !== "success")
        return this.block(
          ticket,
          resuming
            ? recovery.INTERRUPTED_REASON
            : "Review unavailable, interrupted, or subscription quota exhausted"
        );
      if (bundle?.kind !== "review" || bundle.grantId !== reviewGrantId || bundle.base !== t.head)
        throw new Error("Invalid review artifact identity");
      const review = validateReview(bundle.result, t.head);
      await this.ledger.update((state) => {
        policy.preflight(
          state,
          reviewGrantId,
          identity(this.context, { ticket, phase: "review", slot, head: t.head }),
          this.config
        );
        const status = review.verdict === "pass" ? "reviewed" : resuming ? "blocked" : "retry";
        const next = policy.finish(state, reviewGrantId, {
          status,
          head: t.head,
          pr: t.pr,
          verdict: review.verdict,
          evidence: `https://github.com/${policy.REPOSITORY}/actions/runs/${this.context.runId}`,
        });
        next.tickets[String(ticket)].feedback = JSON.stringify(review);
        return { state: next };
      });
      if (review.verdict === "pass") {
        await this.gate(t.pr);
        return { retry: false, reviewed: true, pr: t.pr, head: t.head };
      }
      if (resuming)
        return { retry: false, reason: "Independent review requested changes during recovery" };
    } else if (resuming) {
      return this.block(ticket, "Fresh CI failed during published repair recovery");
    } else {
      await this.ledger.update((original) => {
        const state = structuredClone(original);
        const active = slots.activeFor(state, ticket);
        if (
          !active ||
          active.ticket !== ticket ||
          active.runId !== this.context.runId ||
          active.runAttempt !== this.context.runAttempt
        )
          throw new Error("CI belongs to another active run");
        state.tickets[String(ticket)].feedback =
          `Required verify failed: https://github.com/${policy.REPOSITORY}/actions/runs/${ciId}`;
        state.tickets[String(ticket)].status = "retry";
        return { state };
      });
    }
    if (t.delayedRetry?.parent)
      return this.block(ticket, "Delayed retry used; owner inspection required");
    const nextSlot = nextCycleSlot(slot);
    if (nextSlot === null) return this.block(ticket, "Automatic retry pipeline limit reached");
    try {
      const reserved = await this.ledger.update((state) =>
        policy.reserve(
          state,
          identity(this.context, { ticket, phase: "code", slot: nextSlot, head: t.head }),
          this.config
        )
      );
      return { ...this.result(reserved.grant), retry: true };
    } catch (error) {
      if (/limit reached|disabled/i.test(error.message))
        return this.block(ticket, "Ticket allowance exhausted or factory disabled");
      throw error;
    }
  }
  async cancel(ticket) {
    this.authorize();
    const { state } = await this.ledger.read();
    const entries = slots.activeEntries(state);
    if (ticket === undefined && entries.length > 1)
      throw new Error("Choose an explicit ticket to cancel");
    if (ticket !== undefined && (!Number.isSafeInteger(ticket) || ticket < 1))
      throw new Error("Invalid cancellation ticket");
    const active = ticket === undefined ? entries[0] : slots.activeFor(state, ticket);
    if (!active) return { canceled: false, reason: "No active ticket" };
    if (active.runId === this.context.runId)
      throw new Error("Cancellation must run separately from the active factory run");
    const path = `${ROOT}/actions/runs/${active.runId}`;
    let run = await this.api.request("GET", `${path}/attempts/${active.runAttempt}`);
    if (run.status !== "completed") {
      await this.api.request("POST", `${path}/cancel`);
      for (let n = 0; n < 12; n++) {
        run = await this.api.request("GET", `${path}/attempts/${active.runAttempt}`);
        if (run.status === "completed") break;
        await this.sleep(5000);
      }
    }
    if (run.status !== "completed")
      throw new Error("Run is still active; retaining the ticket lock");
    await this.ledger.update((original) => {
      const next = structuredClone(original);
      if (JSON.stringify(slots.activeFor(next, active.ticket)) !== JSON.stringify(active))
        throw new Error("Active ticket changed during cancellation");
      for (const grant of Object.values(next.grants))
        if (grant.ticket === active.ticket && grant.status === "reserved") {
          grant.status = "finished";
          grant.outcome = "blocked";
        }
      next.tickets[String(active.ticket)].status = "blocked";
      next.tickets[String(active.ticket)].approval = null;
      slots.releaseActive(next, active);
      policy.audit(next, "owner-canceled", {
        ticket: active.ticket,
        actor: this.context.actor,
        runId: active.runId,
      });
      return { state: next };
    });
    return { canceled: true, ticket: active.ticket };
  }
  async assessPR(ticket, results, ciId, grantId, bundle) {
    this.authorize();
    const { ticket: t } = await this.currentTicket(ticket);
    if (t.origin !== "owner-pr") throw new Error("Not an owner PR review ticket");
    await this.matchingPR(t);
    if (results.ci !== "success" || results.review !== "success")
      return this.block(
        ticket,
        "Owner PR CI or subscription review unavailable; no automatic retry"
      );
    const ci = await this.validateCI(ciId, t.head, t.ci);
    if (!ci.passed) return this.block(ticket, "Owner PR CI failed; review cannot approve");
    if (bundle?.kind !== "review" || bundle.grantId !== grantId || bundle.base !== t.head)
      throw new Error("Invalid owner review artifact identity");
    const review = validateReview(bundle.result, t.head);
    await this.ledger.update((state) => {
      policy.preflight(
        state,
        grantId,
        identity(this.context, {
          ticket,
          phase: "review",
          slot: "existing",
          head: t.head,
        }),
        this.config
      );
      const next = policy.finish(state, grantId, {
        status: review.verdict === "pass" ? "reviewed" : "blocked",
        head: t.head,
        pr: t.pr,
        verdict: review.verdict,
        evidence: `https://github.com/${policy.REPOSITORY}/actions/runs/${this.context.runId}`,
      });
      next.tickets[String(ticket)].feedback = JSON.stringify(review);
      return { state: next };
    });
    await this.gate(t.pr);
    return { retry: false, reviewed: review.verdict === "pass", pr: t.pr, head: t.head };
  }
  async gate(prNumber) {
    if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error("Invalid PR number");
    const pr = await this.api.request("GET", `${ROOT}/pulls/${prNumber}`);
    if (!policy.SHA.test(pr.head?.sha || "")) throw new Error("Invalid PR head");
    let result = { ok: false, reason: "Independent review ledger unavailable" };
    try {
      result = policy.reviewGate((await this.ledger.read()).state, {
        number: prNumber,
        head: pr.head.sha,
      });
    } catch {}
    if (pr.base?.ref !== "main" || pr.head.repo?.full_name !== policy.REPOSITORY)
      result = { ok: false, reason: "PR has no admitted factory review" };
    await this.api.request("POST", `${ROOT}/check-runs`, {
      name: "Factory review evidence",
      head_sha: pr.head.sha,
      status: "completed",
      conclusion: result.ok ? "success" : "failure",
      output: {
        title: result.ok ? "Fresh independent review verified" : "Independent review required",
        summary: result.reason,
      },
    });
    return result;
  }
}
function runtimeContext(env = process.env) {
  return {
    repository: env.GITHUB_REPOSITORY,
    actor: env.GITHUB_ACTOR,
    triggeringActor: env.GITHUB_TRIGGERING_ACTOR || env.GITHUB_ACTOR,
    ref: env.GITHUB_REF,
    event: env.GITHUB_EVENT_NAME,
    workflowRef: env.GITHUB_WORKFLOW_REF,
    workflowSha: env.GITHUB_WORKFLOW_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    ticket: 1,
    phase: "code",
    slot: "cycle1",
    head: "0".repeat(40),
  };
}
function readJson(path, max = 600000) {
  const stat = fs.lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > max)
    throw new Error("Invalid factory artifact file");
  return JSON.parse(fs.readFileSync(path, "utf8"));
}
function output(values, env = process.env) {
  for (const [key, value] of Object.entries(values)) {
    if (!["string", "number", "boolean"].includes(typeof value)) continue;
    const text = String(value);
    if (/[\r\n]/.test(text)) throw new Error("Invalid workflow output");
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `${key}=${text}\n`);
  }
  if (env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `Factory operation finished. ${values.reason || ""}\n`
    );
}
async function main(env = process.env) {
  const inputs = JSON.parse(env.FACTORY_INPUTS || "{}");
  const operation = env.FACTORY_OPERATION || inputs.operation;
  const config = policy.readConfig(JSON.parse(env.FACTORY_VARIABLES || "{}"));
  policy.assertSubscriptionEnv(env);
  if (operation === "validate") {
    const result = {
      validated: true,
      enabled: config.enabled,
      ready: false,
      reason: "Configuration validated; no ledger access or model invocation",
    };
    output(result, env);
    return result;
  }
  const api = new GitHub({
    token: env.GH_TOKEN,
    retryReads: [
      "publish",
      "review",
      "saved_ci_review",
      "assess_saved_ci_review",
      "preflight_pr",
    ].includes(operation),
    retryInternalReads: operation === "review",
    waitOnQuota: QUOTA_WAIT_OPERATIONS.has(operation),
    onQuotaWait: (until) => console.log(`GitHub API quota exhausted; waiting until ${until}`),
  });
  const context = await require("./trusted-wake.cjs").loadWakeContext(
    api,
    runtimeContext(env),
    env
  );
  const controller = new Controller(api, config, context);
  const ticket = Number(inputs.ticket);
  let result;
  switch (operation) {
    case "initialize":
      await controller.initialize();
      result = { initialized: true };
      break;
    case "admit":
      result = await controller.admit(ticket, { recover: inputs.operation === "recover" });
      break;
    case "preflight_pr":
      result = await controller.preflightOwnerReview(ticket, Number(inputs.pr));
      break;
    case "admit_pr":
      if (!policy.SHA.test(inputs.expectedHead || ""))
        throw new Error("Owner review admission requires its preflight head");
      result = await controller.admitPR(ticket, Number(inputs.pr), inputs.expectedHead);
      break;
    case "publish":
      result = await controller.publish(inputs.grantId, readJson(env.FACTORY_BUNDLE_PATH));
      break;
    case "ci":
      result = await controller.ci(ticket);
      break;
    case "review":
      result = await controller.reserveReview(ticket, Number(inputs.ciId), inputs.slot);
      break;
    case "saved_ci_review":
      result = await require("./review-recovery.cjs").prepare(controller, inputs);
      break;
    case "assess_saved_ci_review":
      result = await require("./review-recovery.cjs").assess(
        controller,
        inputs,
        env.FACTORY_BUNDLE_PATH && fs.existsSync(env.FACTORY_BUNDLE_PATH)
          ? readJson(env.FACTORY_BUNDLE_PATH)
          : null
      );
      break;
    case "assess":
      result = await controller.assess(
        ticket,
        inputs.results,
        Number(inputs.ciId),
        inputs.reviewGrantId,
        env.FACTORY_BUNDLE_PATH && fs.existsSync(env.FACTORY_BUNDLE_PATH)
          ? readJson(env.FACTORY_BUNDLE_PATH)
          : null,
        inputs.slot
      );
      break;
    case "cancel":
      result = await controller.cancel(inputs.ticket ? Number(inputs.ticket) : undefined);
      break;
    case "assess_pr":
      result = await controller.assessPR(
        ticket,
        inputs.results,
        Number(inputs.ciId),
        inputs.grantId,
        env.FACTORY_BUNDLE_PATH && fs.existsSync(env.FACTORY_BUNDLE_PATH)
          ? readJson(env.FACTORY_BUNDLE_PATH)
          : null
      );
      break;
    case "gate":
      result = await controller.gate(Number(inputs.pr));
      break;
    default:
      throw new Error("Unknown factory operation");
  }
  const activityApi = QUOTA_WAIT_OPERATIONS.has(operation)
    ? new GitHub({ token: env.GH_TOKEN })
    : api;
  await require("./activity.cjs").recordResult(activityApi, context, result, env);
  output(result, env);
  return result;
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      secretLike(error.message) ? "Factory operation refused" : error.message.slice(0, 240)
    );
    process.exitCode = 1;
  });
module.exports = {
  Controller,
  acceptedOwnerTicket,
  criteriaHash,
  drillIssueReason,
  nextCycleSlot,
  runtimeContext,
  readJson,
  output,
  main,
};
