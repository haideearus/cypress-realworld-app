const repository = "https://api.github.com/repos/haideearus/cypress-realworld-app";

/**
 * @param {{ id: string, fingerprint: string, category: string, routeKey: string,
 *           firstRelease: string, firstObservedAt: string }} observation
 */
function observationIssueText(observation) {
  const { id, fingerprint, category, routeKey, firstRelease, firstObservedAt } = observation;
  return {
    title: "App error: " + routeKey + " (" + category + ")",
    body: [
      "<!-- factory-observation:v1:" + id + ":" + fingerprint + " -->",
      "",
      "Observed during normal use of the app.",
      "",
      "- Affected screen or operation: `" + routeKey + "`",
      "- Fault category: `" + category + "`",
      "- First deployed version: `" + firstRelease + "`",
      "- First observed (UTC): `" + firstObservedAt + "`",
      "- Initial status: awaiting automated verification",
    ].join("\n"),
  };
}

/**
 * @param {unknown} issue
 * @param {{ title: string, body: string }} text
 * @param {string} botLogin
 * @param {number} botId
 * @returns {number | null}
 */
function observationIssueNumber(issue, text, botLogin, botId) {
  if (!issue || typeof issue !== "object" || Array.isArray(issue)) return null;
  const candidate = /** @type {Record<string, any>} */ (issue);
  const number = candidate.number;
  return Number.isSafeInteger(number) &&
    number > 0 &&
    !Object.hasOwn(candidate, "pull_request") &&
    candidate.repository_url === repository &&
    candidate.url === repository + "/issues/" + number &&
    candidate.user?.login === botLogin &&
    candidate.user.id === botId &&
    candidate.user.type === "Bot" &&
    candidate.title === text.title &&
    candidate.body === text.body
    ? number
    : null;
}

module.exports = { observationIssueText, observationIssueNumber };
