const d = require("./dependency-contract.cjs");
const lifecycle = require("./dependency-policy.cjs");
const policy = require("./policy.cjs");
const slots = require("./active-tickets.cjs");
const { ROOT, Ledger } = require("./github.cjs");
const { WakeStore } = require("./wake-store.cjs");
const { StaleWakeSource } = require("./wake-contract.cjs");

const REVIEW = "dependency-review-continuation";
const APP_CI = "dependency-ci-continuation";
const RETRY_CI = "dependency-ci-retry";
const RELEASE_FILE = "factory-dependencies.yml";
const CI_FILE = "factory-ci.yml";
const owns = (attempt, run) =>
  attempt?.runId === run.runId &&
  attempt.runAttempt === run.runAttempt &&
  attempt.workflowSha === run.workflowSha;
const parent = (run) => ({
  runId: String(run.id),
  runAttempt: run.run_attempt,
  workflowSha: run.head_sha,
});

function released(state, run) {
  const owner = parent(run);
  const grants = Object.values(state.grants);
  return (
    run.path === `.github/workflows/${RELEASE_FILE}` &&
    run.status === "completed" &&
    run.repository?.full_name === d.REPOSITORY &&
    run.head_repository?.full_name === d.REPOSITORY &&
    !slots
      .activeEntries(state)
      .some((active) => active.runId === owner.runId && active.runAttempt === owner.runAttempt) &&
    !grants.some(
      (grant) =>
        grant.runId === owner.runId &&
        grant.runAttempt === owner.runAttempt &&
        grant.status !== "finished"
    )
  );
}

function ownsRelease(ticket, attempt, run) {
  return d.branch(ticket.branch) && owns(attempt, parent(run));
}

async function exactCI(api, ci, attempt, branch) {
  if (!d.validArchivedCI(ci, attempt.head)) return null;
  const latest = await api.request("GET", `${ROOT}/actions/runs/${ci.runId}`);
  if (
    latest.id !== ci.runId ||
    !Number.isSafeInteger(latest.run_attempt) ||
    latest.run_attempt < 1 ||
    (!ci.passed && latest.run_attempt !== 1) ||
    latest.head_sha !== attempt.head ||
    latest.head_branch !== branch ||
    latest.event !== "workflow_dispatch" ||
    latest.display_title !== `Factory CI / ${ci.requestId}` ||
    latest.status !== "completed"
  )
    return null;
  const { verifiedRun } = require("./wake-controller.cjs");
  return verifiedRun(api, String(ci.runId), latest.run_attempt, CI_FILE, {
    success: false,
    fetchedRun: latest,
  });
}

function reviewFor(ticket, attempt, grants, retained) {
  if (retained) return attempt.review;
  const grant = grants.find(
    (item) => item.ticket === ticket.pr && item.head === attempt.head && item.phase === "review"
  );
  if (!grant || typeof ticket.feedback !== "string") return null;
  try {
    return { grantId: grant.id, result: JSON.parse(ticket.feedback) };
  } catch {
    return null;
  }
}

async function evidenceKind(api, ticket, attempts, index, grants, retained) {
  const attempt = attempts[index];
  const ci = retained ? attempt.ci : ticket.ci;
  if (ci?.passed === true) {
    const review = reviewFor(ticket, attempt, grants, retained);
    const grant = grants.find((item) => item.id === review?.grantId);
    if (
      grant?.ticket !== ticket.pr ||
      !d.matchesBlockingGrant(attempt, grant) ||
      !d.validBlockingReview(review.result, attempt.head)
    )
      return null;
    return (await exactCI(api, ci, attempt, ticket.branch))?.conclusion === "success"
      ? REVIEW
      : null;
  }
  if (ci?.passed !== false) return null;
  const published = d.compatibilityForHead({
    head: attempt.head,
    dependency: { attempts: attempts.slice(0, index + 1) },
  });
  if (!published) return null;
  const run = await exactCI(api, ci, attempt, ticket.branch);
  if (!run) return null;
  if (["startup_failure", "timed_out"].includes(run.conclusion)) return RETRY_CI;
  return (await require("./dependency-native-recovery.cjs").appFailed(api, run)) ? APP_CI : null;
}

function canContinue(ticket, pr, config, grants, kind) {
  if (!config.enabled || !config.automatic || !config.eventPickup) return false;
  return kind === RETRY_CI
    ? lifecycle.canResumeCompatibility(ticket, pr, config, grants, { retryCi: true })
    : lifecycle.canClaimCompatibility(ticket, pr, config, grants, {
        verifiedAppFailure: kind === APP_CI,
      });
}

async function verifyRepairCI(api, ticket) {
  if (ticket.ci?.passed !== false) return undefined;
  const { attempts } = ticket.dependency;
  const kind = await evidenceKind(api, ticket, attempts, attempts.length - 1, [], false);
  if (kind) return { kind, ci: ticket.ci };
}

async function currentBase(api, pr, revision) {
  if (pr.base.sha !== revision) return false;
  const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
  if (!d.SHA.test(main.object?.sha || "")) throw Error("Dependency continuation main unavailable");
  if (main.object.sha !== revision) return false;
  const comparison = await api.request(
    "GET",
    `${ROOT}/compare/${revision}...${pr.head.sha}?per_page=1`
  );
  return comparison.behind_by === 0 && comparison.merge_base_commit?.sha === revision;
}

function sameRunPublication(ticket, attempts, index, kind, receiver) {
  const claim = attempts[index + 1];
  const published = attempts[index + 2];
  const reason = kind === REVIEW ? "review_blocked" : "native_ci_failure";
  return Boolean(
    kind !== RETRY_CI &&
      attempts.length === index + 3 &&
      owns(published, receiver) &&
      published.base === claim.base &&
      ticket.head === published.head &&
      claim.compatibility?.reason === reason &&
      claim.compatibility.publish?.head === published.head &&
      claim.compatibility.publish.confirmedAt === published.at
  );
}

function sameRunMerge(ticket, pr, receiver) {
  return (
    pr.merged === true &&
    ticket.merge?.status === "merged" &&
    ticket.merge.pr === pr.number &&
    ticket.merge.head === pr.head.sha &&
    ticket.merge.runId === receiver.runId &&
    ticket.merge.runAttempt === receiver.runAttempt &&
    d.SHA.test(pr.merge_commit_sha || "") &&
    ticket.merge.mergeCommit === pr.merge_commit_sha
  );
}

async function exactPR(api, ticket, retained) {
  const pr = await api.request("GET", `${ROOT}/pulls/${ticket.pr}`);
  if (pr.number !== ticket.pr || pr.head.ref !== ticket.branch)
    throw Error("Dependency continuation PR identity changed");
  if ((!retained && pr.state === "closed") || pr.head.sha !== ticket.head || pr.draft === true)
    throw new StaleWakeSource("Dependency continuation PR changed");
  d.prOK(pr, true);
  return pr;
}

async function findContinuation(api, state, run, vars, store = new WakeStore(api)) {
  if (
    state.stop ||
    vars.FACTORY_ENABLED !== "true" ||
    vars.FACTORY_AUTOMATION_ENABLED !== "true" ||
    vars.FACTORY_EVENT_PICKUP_ENABLED !== "true" ||
    !released(state, run)
  )
    return null;
  const matches = Object.values(state.tickets).filter(
    (ticket) =>
      ticket.status === "blocked" &&
      !ticket.merge &&
      typeof ticket.ci?.passed === "boolean" &&
      !slots.activeFor(state, ticket.pr) &&
      ownsRelease(ticket, ticket.dependency?.attempts.at(-1), run)
  );
  if (matches.length !== 1) return null;
  const [ticket] = matches;
  const grants = Object.values(state.grants);
  const attempts = ticket.dependency.attempts;
  const attempt = attempts.at(-1);
  const config = policy.readConfig(vars);
  let pr;
  try {
    pr = await exactPR(api, ticket, false);
  } catch (error) {
    if (error instanceof StaleWakeSource) return null;
    throw error;
  }
  if (!(await currentBase(api, pr, attempt.base))) return null;
  const kind = await evidenceKind(api, ticket, attempts, attempts.length - 1, grants, false);
  if (!kind || !canContinue(ticket, pr, config, grants, kind)) return null;
  const { verifyDependencyReleaseOrigin } = require("./trusted-wake.cjs");
  if (!(await verifyDependencyReleaseOrigin(api, store, run))) return null;
  return {
    kind,
    lane: "dependency",
    number: ticket.pr,
    head: attempt.head,
    revision: attempt.base,
    criteriaHash: ticket.criteriaHash,
    sourceRun: String(run.id),
    sourceAttempt: run.run_attempt,
    actor: { login: run.actor.login, id: run.actor.id },
  };
}

async function verifyContinuation(api, signal, vars, receiver = null) {
  const { verifiedRun } = require("./wake-controller.cjs");
  const [run, { state }] = await Promise.all([
    verifiedRun(api, signal.sourceRun, signal.sourceAttempt, RELEASE_FILE, { success: false }),
    new Ledger(api).read(),
  ]);
  if (
    !released(state, run) ||
    run.actor?.login !== signal.actor.login ||
    run.actor.id !== signal.actor.id
  )
    throw Error("Dependency continuation source run identity changed");
  const ticket = state.tickets[String(signal.number)];
  const attempts = ticket?.dependency?.attempts ?? [];
  const index = attempts.findLastIndex(
    (attempt) =>
      attempt.head === signal.head &&
      attempt.base === signal.revision &&
      ownsRelease(ticket, attempt, run)
  );
  if (index < 0 || ticket.criteriaHash !== signal.criteriaHash)
    throw new StaleWakeSource("Dependency continuation attempt no longer matches");

  const retained = index < attempts.length - 1;
  if (retained) {
    const claim = attempts[index + 1];
    if (
      !receiver ||
      !owns(claim, receiver) ||
      claim.head !== signal.head ||
      claim.base !== signal.revision ||
      (signal.kind === RETRY_CI ? !claim.compatibilityContinuation : !claim.compatibilityReclaim) ||
      (index + 2 !== attempts.length &&
        !sameRunPublication(ticket, attempts, index, signal.kind, receiver))
    )
      throw new StaleWakeSource("Dependency continuation was consumed by another attempt");
  } else if (
    state.stop ||
    ticket.merge ||
    ticket.status !== "blocked" ||
    slots.activeFor(state, ticket.pr)
  ) {
    throw new StaleWakeSource("Dependency continuation is no longer eligible");
  }

  const pr = await exactPR(api, ticket, retained);
  if (
    pr.state === "closed"
      ? !sameRunMerge(ticket, pr, receiver)
      : !(await currentBase(api, pr, signal.revision))
  )
    throw new StaleWakeSource("Dependency continuation base or merge changed");
  const grants = Object.values(state.grants);
  if ((await evidenceKind(api, ticket, attempts, index, grants, retained)) !== signal.kind)
    throw new StaleWakeSource("Dependency continuation evidence changed");
  if (!retained && !canContinue(ticket, pr, policy.readConfig(vars), grants, signal.kind))
    throw new StaleWakeSource("Dependency continuation budget or eligibility changed");
  const { verifyDependencyReleaseOrigin } = require("./trusted-wake.cjs");
  if (!(await verifyDependencyReleaseOrigin(api, new WakeStore(api), run)))
    throw Error("Dependency continuation source origin is untrusted");
}

module.exports = { findContinuation, verifyContinuation, verifyRepairCI };
