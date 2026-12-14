const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { ROOT } = require("./github.cjs");
const { REPOSITORY } = require("./policy.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { KEYS } = require("./lifecycle-contract.cjs");

const tokenKeys = KEYS.filter(key => key !== "runnerMs");
const jobKey = ({ grantId, runId, runAttempt, jobId }) => JSON.stringify([grantId, runId, runAttempt, jobId]);
const accountMeters = {
  fiveHour: { kind: "session", group: "session" },
  weekly: { kind: "weekly_all", group: "weekly" },
};

function sdkReading(reading, window) {
  const { message, at } = reading ?? {};
  const limits = message?.type === "assistant" ? message.usage_report?.rate_limits?.limits : null;
  if (!Array.isArray(limits) || limits.length > 100) return null;
  const meter = accountMeters[window];
  const rows = limits.filter(row => row?.kind === meter.kind && row.group === meter.group &&
    row.scope?.model == null && row.scope?.surface == null);
  if (rows.length !== 1) return null;
  return { at, resetsAt: rows[0].resets_at, percent: rows[0].percent };
}

function observedMeter(sample, window) {
  if (!Object.hasOwn(sample, "sdkUsage")) return sample[window];
  return {
    before: sdkReading(sample.sdkUsage?.before, window),
    after: sdkReading(sample.sdkUsage?.after, window),
  };
}

function measuredInterval(sample) {
  const { before, after } = sample ?? {};
  const valid = reading => reading && typeof reading.percent === "number" &&
    reading.percent >= 0 && reading.percent <= 100 && Number.isFinite(Date.parse(reading.at));
  if (!valid(before) || !valid(after) || after.percent < before.percent) return null;
  const start = Date.parse(before.at);
  const end = Date.parse(after.at);
  const reset = Date.parse(before.resetsAt);
  if (start >= end || !(end < reset) || reset !== Date.parse(after.resetsAt)) return null;
  return { start, end, reset, before: before.percent, after: after.percent };
}

function allowanceDelta(jobs, byJob, window) {
  if (!jobs.length) return null;
  const intervals = [];
  for (const job of jobs) {
    const observations = byJob.get(jobKey(job));
    if (observations?.length !== 1) return null;
    const interval = measuredInterval(observedMeter(observations[0], window));
    if (!interval) return null;
    intervals.push(interval);
  }
  intervals.sort((left, right) => left.start - right.start);
  if (intervals.some((interval, index) => interval.reset !== intervals[0].reset ||
      (index > 0 && (interval.start < intervals[index - 1].end || interval.before < intervals[index - 1].after)))) return null;
  const points = intervals.reduce((total, interval) => total + interval.after - interval.before, 0);
  return Math.round(points * 100) / 100;
}

function ticketUsage(lifecycle, observations = []) {
  const tokens = Object.fromEntries(tokenKeys.map(key => [key, lifecycle.consumed?.[key] ?? null]));
  const totalRecordedTokens = Object.values(tokens).every(Number.isSafeInteger) ?
    Object.values(tokens).reduce((total, value) => total + value, 0) : null;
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
  const jobs = inFlight || unmetered ? [] : modelGrants.flatMap(([grantId, grant]) =>
    grant.terminalModelJobIds.map(jobId => ({ grantId, jobId, runId: grant.run.runId, runAttempt: grant.run.runAttempt })));
  const byJob = new Map();
  for (const sample of observations) {
    if (sample?.lifecycleId !== lifecycle.id) continue;
    const key = jobKey(sample);
    if (!byJob.has(key)) byJob.set(key, []);
    byJob.get(key).push(sample);
  }
  return {
    issue: lifecycle.issue,
    phase: lifecycle.phase,
    tokens,
    totalRecordedTokens,
    tokenCoverage,
    proAllowance: {
      fiveHourPercentagePoints: allowanceDelta(jobs, byJob, "fiveHour"),
      weeklyPercentagePoints: allowanceDelta(jobs, byJob, "weekly"),
    },
  };
}

async function readTicketUsage(store, issues, observations) {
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
    return ticketUsage(lifecycle, observations);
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
  const file = process.env.FACTORY_PRIVATE_CLAUDE_OBSERVATIONS;
  let observations = [];
  if (file) {
    try {
      observations = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(observations)) throw Error();
    } catch {
      throw Error("Unable to read valid private Claude observations.");
    }
  }
  console.log(JSON.stringify(await readTicketUsage(publicLedgerStore(), issues, observations), null, 2));
}

module.exports = { ticketUsage, readTicketUsage };

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
