const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { BOT, BOT_ID, REPOSITORY } = require("./wake-contract.cjs");
const { numericId } = require("./stage-dispatch-contract.cjs");
const { ticketUsage } = require("./ticket-claude-usage.cjs");

const marker = "<!-- factory-claude-usage:v1 -->";
const botComment = row => row?.user?.id === BOT_ID && row.user.login === BOT &&
  row.user.type === "Bot" && row.body?.startsWith(marker + "\n");
const counts = new Intl.NumberFormat("en-US");
const format = value => value === null ? "Unavailable" : counts.format(value);
const coverage = {
  reported: "Reported for all model jobs",
  partial: "Partial. Some usage records are missing.",
  "no-model-jobs": "No model jobs",
  "in-progress": "In progress. Totals include received records.",
  unavailable: "Unavailable",
};

async function publishTicketUsage({ api, store, id, issue, runId }) {
  if (!Number.isSafeInteger(issue) || issue < 1 || !c.stringMatch(c.ID, id) || !numericId(runId))
    return false;
  const snapshot = await store.read();
  const source = "issue:" + issue;
  if (snapshot.legacy || snapshot.state.stopped || snapshot.state.sources[source] !== id) return false;
  const { lifecycle } = await store.load(id, snapshot);
  if (lifecycle.id !== id || lifecycle.sourceKey !== source ||
      lifecycle.kind !== "ticket" || lifecycle.issue !== issue) return false;

  const route = `${ROOT}/issues/${issue}/comments`;
  let existing = null;
  for (let page = 1; page <= 3; page++) {
    const { value, link } = await api.readPage(`${route}?per_page=100&page=${page}`);
    if (!Array.isArray(value) || value.length > 100) return false;
    for (const comment of value.filter(botComment)) {
      if (existing || !Number.isSafeInteger(comment.id) || comment.id < 1) return false;
      existing = comment;
    }
    if (!link) break;
    if (page === 3) return false;
  }
  if (existing) {
    const previous = /\/actions\/runs\/([1-9]\d*)$/.exec(existing.body)?.[1];
    if (!numericId(previous)) return false;
    if (BigInt(previous) >= BigInt(runId)) return true;
  }
  const { tokens, totalRecordedTokens, tokenCoverage } = ticketUsage(lifecycle);
  const body = [
    marker, "### Claude usage", "", "| Recorded usage | Value |", "| --- | --- |",
    `| Recorded tokens | ${format(totalRecordedTokens)} |`,
    `| Input | ${format(tokens.inputTokens)} |`,
    `| Output | ${format(tokens.outputTokens)} |`,
    `| Cache reads | ${format(tokens.cacheReadTokens)} |`,
    `| Cache writes | ${format(tokens.cacheWriteTokens)} |`,
    `| Coverage | ${coverage[tokenCoverage]} |`, "",
    `GitHub Actions accounting: https://github.com/${REPOSITORY}/actions/runs/${runId}`,
  ].join("\n");
  const latest = await store.read();
  if (latest.legacy || latest.state.stopped || latest.ref !== snapshot.ref ||
      latest.state.sources[source] !== id) return false;
  const saved = existing
    ? await api.request("PATCH", `${ROOT}/issues/comments/${existing.id}`, { body })
    : await api.request("POST", route, { body });
  return botComment(saved) && saved.body === body;
}

module.exports = { publishTicketUsage };
