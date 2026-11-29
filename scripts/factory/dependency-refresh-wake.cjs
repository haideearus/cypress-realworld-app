const d = require("./dependency-contract.cjs");
const lifecycle = require("./dependency-policy.cjs");
const { ROOT, Ledger } = require("./github.cjs");
const policy = require("./policy.cjs");
const slots = require("./active-tickets.cjs");
const budget = require("./ticket-ai-budget.cjs");
const { StaleWakeSource } = require("./wake-contract.cjs");

const KIND = "dependency-compatibility-refresh";
const MAX_CANDIDATES = 4;
const enabled = (vars) =>
  vars.FACTORY_ENABLED === "true" &&
  vars.FACTORY_AUTOMATION_ENABLED === "true" &&
  vars.FACTORY_EVENT_PICKUP_ENABLED === "true";

function eligible(ticket, base, config) {
  const attempt = ticket?.dependency?.attempts?.at(-1);
  return Boolean(
    attempt &&
      ["blocked", "awaiting_review"].includes(ticket.status) &&
      ticket.origin === "dependency-pr" &&
      ticket.dependency.appSlug === config.appSlug &&
      d.branch(ticket.branch) &&
      ticket.head === attempt.head &&
      ticket.head !== base &&
      attempt.base !== base &&
      d.compatibilityForHead(ticket) &&
      !lifecycle.unresolvedCompatibilityPublish(ticket) &&
      !ticket.merge &&
      ticket.dependency.attempts.length < 10 &&
      (attempt.compatibilityRefreshes?.length ?? 0) < 10 &&
      config.minutes &&
      config.turns &&
      budget.canReserve(ticket, "review", config)
  );
}

function confirmedRefresh(ticket, target, receiver) {
  const attempts = ticket?.dependency?.attempts;
  const attempt = attempts?.at(-1);
  const previous = attempts?.at(-2);
  return Boolean(
    target &&
      receiver &&
      attempt &&
      previous &&
      d.branch(ticket.branch) &&
      ticket.pr === target.number &&
      ticket.head !== target.head &&
      attempt.head === ticket.head &&
      attempt.base === target.base &&
      attempt.compatibilityRefreshFrom === target.head &&
      previous.head === target.head &&
      previous.compatibilityRefreshes?.some((row) => row.base === target.base) &&
      d.compatibilityForHead(ticket) &&
      ["runId", "runAttempt", "workflowSha"].every((key) => attempt[key] === receiver[key])
  );
}

async function nativePR(api, ticket, allowClosed = false) {
  let pr;
  try {
    pr = await api.request("GET", `${ROOT}/pulls/${ticket.pr}`);
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  try {
    d.prOK(pr, allowClosed);
  } catch {
    throw new StaleWakeSource("Repair refresh dependency PR no longer eligible");
  }
  if (pr.number !== ticket.pr || pr.head.ref !== ticket.branch)
    throw new StaleWakeSource("Repair refresh dependency PR identity changed");
  return pr;
}

async function isBehind(api, ticket, base) {
  const compare = await api.request("GET", `${ROOT}/compare/${base}...${ticket.head}?per_page=1`);
  return (
    Number.isSafeInteger(compare.behind_by) &&
    compare.behind_by > 0 &&
    compare.merge_base_commit?.sha === ticket.dependency.attempts.at(-1).base
  );
}

// The caller has already verified the current-main workflow and its required CI job.
async function findCompatibilityRefresh(api, state, run, vars) {
  if (state.stop || !enabled(vars)) return null;
  const base = run.head_sha;
  const candidates = Object.values(state.tickets).filter(
    (ticket) =>
      ticket.dependency &&
      ticket.dependency.attempts?.at(-1)?.base !== base &&
      d.compatibilityForHead(ticket)
  );
  if (!candidates.length) return null;
  const config = policy.readConfig(vars);
  const ready = candidates
    .filter(
      (ticket) =>
        eligible(ticket, base, config) &&
        !slots.activeFor(state, ticket.pr) &&
        !lifecycle.compatibilityRefreshRequested(ticket, ticket.head, base)
    )
    .sort((a, b) => a.dependency.attempts.at(-1).at.localeCompare(b.dependency.attempts.at(-1).at))
    .slice(0, MAX_CANDIDATES);
  for (const ticket of ready) {
    try {
      const pr = await nativePR(api, ticket);
      if (pr.head.sha !== ticket.head || !(await isBehind(api, ticket, base))) continue;
    } catch (error) {
      if (error instanceof StaleWakeSource) continue;
      throw error;
    }
    return {
      kind: KIND,
      lane: "dependency",
      number: ticket.pr,
      head: ticket.head,
      revision: base,
      criteriaHash: ticket.criteriaHash,
      sourceRun: String(run.id),
      sourceAttempt: run.run_attempt,
      actor: { login: run.actor.login, id: run.actor.id },
    };
  }
  return null;
}

function sameRunMerge(ticket, pr, receiver) {
  const merge = ticket.merge;
  return (
    pr.merged === true &&
    merge?.status === "merged" &&
    merge.pr === pr.number &&
    merge.head === pr.head.sha &&
    merge.runId === receiver.runId &&
    merge.runAttempt === receiver.runAttempt &&
    d.SHA.test(pr.merge_commit_sha || "") &&
    merge.mergeCommit === pr.merge_commit_sha
  );
}

async function verifyCompatibilityRefresh(api, signal, vars, receiver) {
  const { verifiedRun, mainQueueSignal } = require("./wake-controller.cjs");
  const [run, { state }] = await Promise.all([
    verifiedRun(api, signal.sourceRun, signal.sourceAttempt, "factory-ci.yml"),
    new Ledger(api).read(),
  ]);
  const source = await mainQueueSignal(api, run);
  if (
    !source ||
    source.head !== signal.revision ||
    source.actor.login !== signal.actor.login ||
    source.actor.id !== signal.actor.id
  )
    throw Error("Repair refresh main CI proof changed");
  const ticket = state.tickets[String(signal.number)];
  if (ticket?.pr !== signal.number || ticket.criteriaHash !== signal.criteriaHash)
    throw new StaleWakeSource("Repair refresh dependency ticket changed");
  const target = { number: signal.number, head: signal.head, base: signal.revision };
  const adopted = confirmedRefresh(ticket, target, receiver);
  const pr = await nativePR(api, ticket, adopted);
  if (adopted) {
    // The active worker's ordinary admission and stage checks govern the refreshed
    // head. Preserve its ability to finalize or recover after main advances.
    if (pr.head.sha === ticket.head && (pr.state === "open" || sameRunMerge(ticket, pr, receiver)))
      return;
    throw new StaleWakeSource("Repair refresh successor head or merge changed");
  }
  if (
    state.stop ||
    !enabled(vars) ||
    !eligible(ticket, target.base, policy.readConfig(vars)) ||
    ticket.head !== target.head ||
    slots.activeFor(state, ticket.pr)
  )
    throw new StaleWakeSource("Repair refresh dependency ticket is no longer eligible");
  const main = await api.request("GET", `${ROOT}/git/ref/heads/main`);
  if (main.object?.sha !== target.base) throw new StaleWakeSource("Repair refresh main changed");
  const requested = lifecycle.compatibilityRefreshRequested(ticket, target.head, target.base);
  if (
    pr.head.sha === target.head &&
    (!requested || receiver) &&
    (await isBehind(api, ticket, target.base))
  )
    return;
  if (
    receiver &&
    requested &&
    pr.head.sha !== target.head &&
    (await require("./dependency-compatibility.cjs").validCompatibilityRefresh({
      api,
      pr,
      originalHead: target.head,
      base: target.base,
      originalBase: ticket.dependency.attempts.at(-1).base,
    }))
  )
    return;
  throw new StaleWakeSource("Repair refresh dependency head changed or was already requested");
}

module.exports = { findCompatibilityRefresh, verifyCompatibilityRefresh, confirmedRefresh };
