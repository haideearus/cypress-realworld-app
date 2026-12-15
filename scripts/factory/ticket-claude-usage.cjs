const { execFileSync } = require("node:child_process");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { KEYS } = require("./lifecycle-contract.cjs");

const tokenKeys = KEYS.filter(key => key !== "runnerMs");
function ticketUsage(lifecycle) {
  const tokens = Object.fromEntries(tokenKeys.map(key => [key, lifecycle.consumed?.[key] ?? null]));
  const values = Object.values(tokens);
  const sum = values.every(Number.isSafeInteger) ? values.reduce((total, value) => total + value, 0) : null;
  const totalRecordedTokens = Number.isSafeInteger(sum) ? sum : null;
  const budget = lifecycle.runnerBudget;
  const grants = Object.entries(budget?.grants ?? {});
  const modelGrants = grants.filter(([, grant]) => grant.terminalModelJobIds?.length ||
    ["reported", "incomplete", "none"].includes(grant.tokenCoverage));
  const inFlight = grants.some(([, grant]) => grant.run && grant.status === "reserved" &&
    budget.profile?.jobs?.[grant.phase]?.some(job => job.recordsTokens));
  const unmetered = modelGrants.some(([, grant]) => !grant.run || !grant.terminalModelJobIds?.length);
  const incomplete = inFlight || unmetered || modelGrants.some(([, grant]) => grant.tokenCoverage !== "reported");
  let tokenCoverage = "unavailable";
  if (budget) {
    if (inFlight) tokenCoverage = "in-progress";
    else if (!modelGrants.length && totalRecordedTokens === 0) tokenCoverage = "no-model-jobs";
    else if (modelGrants.length && !incomplete) tokenCoverage = "reported";
    else if (totalRecordedTokens > 0) tokenCoverage = "partial";
  }
  return {
    issue: lifecycle.issue,
    phase: lifecycle.phase,
    tokens,
    totalRecordedTokens,
    tokenCoverage,
  };
}

async function readTicketUsage(store, issues) {
  const snapshot = await store.read();
  if (snapshot.legacy) throw Error("The current factory ledger has no V3 ticket usage records.");
  const { sources } = snapshot.state;
  const requestedIssues = issues ?? Object.keys(sources)
    .filter(key => /^issue:[1-9]\d*$/.test(key))
    .map(key => Number(key.slice("issue:".length)))
    .filter(Number.isSafeInteger)
    .sort((left, right) => left - right);
  async function report(issue) {
    const id = sources["issue:" + issue];
    if (!id) return { issue, status: "No factory lifecycle recorded" };
    const { lifecycle } = await store.load(id, snapshot);
    return ticketUsage(lifecycle);
  }
  const results = [];
  const batchSize = 8;
  for (let index = 0; index < requestedIssues.length; index += batchSize) {
    results.push(...await Promise.all(requestedIssues.slice(index, index + batchSize).map(report)));
  }
  return results;
}

function publicLedgerStore() {
  return new LifecycleStore({
    async request(method, path) {
      if (method !== "GET" || !path.startsWith(ROOT + "/")) throw Error("Ticket usage requires a repository read.");
      const location = path.slice(ROOT.length);
      if (location === "/git/ref/heads/factory/state") {
        const [sha] = execFileSync("git", ["-c", "credential.helper=", "ls-remote", "--exit-code",
          `https://github.com/${REPOSITORY}.git`, "refs/heads/factory/state"], {
          encoding: "utf8", timeout: 10000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        }).split(/\s+/);
        return { object: { sha } };
      }
      const file = /^\/contents\/([a-zA-Z0-9/_-]+\.json)\?ref=([a-f0-9]{40})$/.exec(location);
      if (!file) throw Error("Ticket usage requires a commit-pinned ledger file.");
      const [, name, sha] = file;
      const response = await fetch(`https://raw.githubusercontent.com/${REPOSITORY}/${sha}/${name}`, {
        redirect: "error", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error(`GitHub ledger lookup failed (HTTP ${response.status}).`);
      const body = Buffer.from(await response.arrayBuffer());
      return { type: "file", encoding: "base64", content: body.toString("base64") };
    },
  });
}

async function main(args) {
  const all = args.length === 1 && args[0] === "--all";
  const issues = all ? null : [...new Set(args.map(Number))];
  if (!all && (!issues.length || args.some(arg => !/^[1-9]\d*$/.test(arg)) ||
      issues.some(issue => !Number.isSafeInteger(issue)))) {
    throw Error("Usage: node scripts/factory/ticket-claude-usage.cjs --all | ISSUE [ISSUE ...]");
  }
  console.log(JSON.stringify(await readTicketUsage(publicLedgerStore(), issues), null, 2));
}

module.exports = { ticketUsage, readTicketUsage };

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
