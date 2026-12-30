const c = require("./lifecycle-contract.cjs");
const { ROOT } = require("./github.cjs");
const { readCIJobLog } = require("./ci-job-log.cjs");
const { createHostedSponsorGitHub, createHostedQuotaGitHub, expectedPublicRepository } =
  require("./offrunner-github.cjs");
const { roles } = require("./native-ci-protection.cjs");
const { trialRoles } = require("./trial-protection.cjs");
const { supervisionProtectionEnvironment } = require("./supervision-protection.cjs");
const { numericId, stageTag } = require("./stage-dispatch-contract.cjs");
const { matchesTrialTagRuleset, trialRulesetId } = require("./trial-tag-ruleset.cjs");
const { pickupWindowStart } = require("./wake-contract.cjs");

const deny = () => Error("Outside hosted factory GitHub scope");
const holdStageTag = () => Error("Held exact factory stage tag");
const sha = (value) => c.stringMatch(c.SHA, value);
const digest = (value) => c.stringMatch(c.DIGEST, value);
const ledger = "/git/refs/heads/factory/state";
const fundedRoute = "/actions/workflows/438552921/dispatches";
const completionRoute = "/actions/workflows/438552919/dispatches";
const environments = new Set([
  supervisionProtectionEnvironment,
  "factory-pr-quota-review-status",
  ...Object.values(roles).map(({ environment }) => environment),
  ...Object.values(trialRoles).map(({ environment }) => environment),
]);
const settings = new Set([
  "FACTORY_ACTIVITY_ISSUE_NUMBER",
  "FACTORY_AUTOMATION_ENABLED",
  "FACTORY_AUTOMERGE_ENABLED",
  "FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED",
  "FACTORY_DEPLOYMENT_HOLD",
  "FACTORY_ENABLED",
  "FACTORY_EVENT_PICKUP_ENABLED",
  "FACTORY_EXTERNAL_PICKUP_ENABLED",
  "FACTORY_FEATURE_MODE",
  "FACTORY_FUNCTIONAL_DISCOVERY_ENABLED",
  "FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION",
  "FACTORY_LIFECYCLE_MODE",
  "FACTORY_MAX_CONCURRENT_TICKETS",
  "FACTORY_METERED_COMPLETION",
  "FACTORY_METERED_COMPLETION_ACTOR_ID",
  "FACTORY_NATIVE_CI_RECEIVER",
  "FACTORY_NATIVE_CI_SETTLEMENT",
  "FACTORY_OBSERVATION_INTAKE_ENABLED",
  "FACTORY_OBSERVATION_TRIAL_POLICY",
  "FACTORY_ORDINARY_PICKUP_ENABLED",
  "FACTORY_ORDINARY_PILOT_ISSUE",
  "FACTORY_SHARED_ZERO_COST_POLICY",
  "FACTORY_SHARED_ZERO_COST_POLICY_ENABLED",
  "FACTORY_SUPERVISION_MODE",
  "FACTORY_SUPERVISION_QUOTA_ENVIRONMENT_ID",
  "FACTORY_SUPERVISION_SPONSOR_ACTOR_ID",
  "FACTORY_SUPERVISION_SPONSOR_LOGIN",
]);
const variable = "/actions/variables/";
const mainCIWorkflow = "/actions/workflows/factory-ci.yml";
const mainCIRuns = mainCIWorkflow + "/runs";
const reviewWorkflow = "/actions/workflows/factory-review-status.yml";
const reviewRuns = reviewWorkflow + "/runs";
const reviewQuery = /^event=pull_request&head_sha=[a-f0-9]{40}&per_page=100$/;
const attemptJobs = /^\/actions\/runs\/[1-9]\d*\/attempts\/[1-9]\d*\/jobs$/;
const mainCIQuery = /^branch=main&event=push&status=success&head_sha=[a-f0-9]{40}&per_page=100$/;
const reservedCIQuery = /^event=(?:pull_request|push)&head_sha=[a-f0-9]{40}&per_page=100$/;
const missingTag = Symbol("missing stage tag");
// New hosted windows mint new clients. Continue treating an unconfirmed POST
// as readback-only across those clients for the life of this process.
const unconfirmedTagCreates = new Set();
const nativeRead = [
  /^\/actions\/workflows(?:\/[1-9]\d*(?:\/runs)?)?$/,
  /^\/actions\/runs(?:\/[1-9]\d*(?:\/attempts\/[1-9]\d*(?:\/jobs)?|\/approvals|\/artifacts|\/jobs|\/pending_deployments)?)?$/,
  /^\/actions\/jobs\/[1-9]\d*$/,
  /^\/branches\/[A-Za-z0-9._/-]+$/,
  /^\/git\/(?:ref|refs)\/(?:heads|tags)\/[A-Za-z0-9._/-]+$/,
  /^\/git\/(?:blobs|commits|trees)\/[a-f0-9]{40}$/,
  /^\/contents\/[A-Za-z0-9._/-]+$/,
  /^\/commits\/[a-f0-9]{40}(?:\/(?:check-runs|check-suites|status))?$/,
  /^\/check-runs\/[1-9]\d*$/,
  /^\/check-suites\/[1-9]\d*(?:\/check-runs)?$/,
  /^\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}$/,
  /^\/pulls(?:\/[1-9]\d*(?:\/(?:files|reviews|commits))?)?$/,
  /^\/issues(?:\/[1-9]\d*(?:\/(?:comments|events|labels))?)?$/,
  /^\/rulesets(?:\/[1-9]\d*)?$/,
];
const deploymentRead = /^\/deployments(?:\/[1-9]\d*(?:\/statuses(?:\/[1-9]\d*)?)?)?$/;
const environmentRead = /^\/environments\/([a-z0-9-]+)(?:\/(?:deployment-branch-policies|deployment_protection_rules)(?:\/[1-9]\d*)?)?$/;

function route(path) {
  if (typeof path !== "string" || path.length > 4096 || /[\\\s#]/.test(path)) throw deny();
  const [pathname] = path.split("?", 1);
  if (pathname !== ROOT && !pathname.startsWith(ROOT + "/")) throw deny();
  const suffix = pathname.slice(ROOT.length);
  if (suffix.includes("%") || suffix.split("/").some(part => part === "." || part === "..")) throw deny();
  return suffix;
}

function validRead(suffix) {
  const environment = environmentRead.exec(suffix)?.[1];
  return suffix === "" || deploymentRead.test(suffix) || nativeRead.some(pattern => pattern.test(suffix)) ||
    (environment !== undefined && environments.has(environment)) ||
    (suffix.startsWith(variable) && settings.has(suffix.slice(variable.length)));
}

function validDispatch(suffix, body, now) {
  if (suffix === fundedRoute)
    return c.exact(body, ["ref", "inputs"]) && body.ref === "main" &&
      c.exact(body.inputs, ["timer_tick", "supervision_nonce", "supervision_sha"]) &&
      body.inputs.timer_tick === String(pickupWindowStart(now())) &&
      digest(body.inputs.supervision_nonce) && sha(body.inputs.supervision_sha);
  if (suffix === completionRoute)
    return c.exact(body, ["ref", "return_run_details", "inputs"]) && body.return_run_details === true &&
      c.exact(body.inputs, ["controller_sha", "grant_id", "nonce"]) &&
      sha(body.inputs.controller_sha) && body.ref === "refs/tags/" + stageTag(body.inputs.controller_sha) &&
      c.stringMatch(/^completion:[a-f0-9]{64}$/, body.inputs.grant_id) && digest(body.inputs.nonce);
  return false;
}

function validGitObject(suffix, body) {
  if (suffix === "/git/blobs")
    return c.exact(body, ["content", "encoding"]) && body.encoding === "base64" &&
      c.stringMatch(/^[a-zA-Z0-9+/]+={0,2}$/, body.content) && body.content.length <= 1_333_336;
  if (suffix === "/git/trees")
    return c.exact(body, ["base_tree", "tree"]) && sha(body.base_tree) && Array.isArray(body.tree) &&
      body.tree.length > 0 && body.tree.length <= 100 && body.tree.every(item =>
        c.exact(item, ["path", "mode", "type", "sha"]) && item.mode === "100644" && item.type === "blob" &&
        c.stringMatch(/^[a-zA-Z0-9/_-]+\.json$/, item.path) && sha(item.sha));
  if (suffix === "/git/commits")
    return c.exact(body, ["message", "tree", "parents"]) && sha(body.tree) &&
      typeof body.message === "string" && body.message.length > 0 && body.message.length <= 512 &&
      Array.isArray(body.parents) && body.parents.length === 1 && sha(body.parents[0]);
  return false;
}

async function ensureStageTag(sponsor, head) {
  if (!sha(head)) throw holdStageTag();
  const tag = stageTag(head);
  const ref = "refs/tags/" + tag;
  const exact = (pointer) =>
    pointer?.ref === ref && pointer.object?.type === "commit" && pointer.object.sha === head;
  const readPointer = async () => {
    try {
      return await sponsor.request("GET", ROOT + "/git/ref/tags/" + tag);
    } catch (error) {
      if (error?.status === 404) return missingTag;
      throw error;
    }
  };
  const readSource = async () => {
    const [repository, ruleset] = await Promise.all([
      sponsor.request("GET", ROOT),
      sponsor.request("GET", ROOT + "/rulesets/" + trialRulesetId),
    ]);
    if (!expectedPublicRepository(repository) || repository.default_branch !== "main" ||
      !matchesTrialTagRuleset(ruleset)) throw holdStageTag();
    const main = await sponsor.request("GET", ROOT + "/branches/main");
    if (main?.name !== "main" || main.protected !== true || main.commit?.sha !== head)
      throw holdStageTag();
  };
  try {
    const existing = await readPointer();
    await readSource();
    if (!exact(existing)) {
      if (existing !== missingTag || unconfirmedTagCreates.has(head) || unconfirmedTagCreates.size >= 64)
        throw holdStageTag();
      unconfirmedTagCreates.add(head);
      // The provider decides concurrent creates. In all cases move directly
      // to an exact readback, including conflict or transport failure.
      await sponsor.request("POST", ROOT + "/git/refs", { ref, sha: head }, { retryQuota: false })
        .catch(() => undefined);
      if (!exact(await readPointer())) throw holdStageTag();
      await readSource();
    }
    unconfirmedTagCreates.delete(head);
    return true;
  } catch {
    throw holdStageTag();
  }
}

async function makeHostedClients({ sponsorPrivateKey, quotaPrivateKey }, { signal, now = Date.now, fetch } = {}) {
  const [sponsor, quota] = await Promise.all([
    createHostedSponsorGitHub({ privateKey: sponsorPrivateKey, signal, now, fetch }),
    createHostedQuotaGitHub({ privateKey: quotaPrivateKey, signal, now, fetch }),
  ]);
  const recordedCallbacks = new Set();
  const cancelledReviews = new Set();
  const cancelledCompletions = new Set();
  const clientFor = (path) => {
    const suffix = route(path);
    const query = path.slice(ROOT.length + suffix.length + 1);
    if (path === ROOT + mainCIWorkflow || path === ROOT + reviewWorkflow ||
      (suffix === mainCIRuns && reservedCIQuery.test(query)) ||
      (suffix === reviewRuns && reviewQuery.test(query)))
      return sponsor;
    if (!validRead(suffix)) throw deny();
    return deploymentRead.test(suffix) ? quota : sponsor;
  };
  const reader = Object.freeze({
    async request(method, path, body, options) {
      if (method !== "GET" || body !== undefined) throw deny();
      return clientFor(path).request(method, path, undefined, options);
    },
    async readPage(path) {
      return clientFor(path).readPage(path);
    },
    async pages(path, key) {
      const suffix = route(path);
      const query = path.slice(ROOT.length + suffix.length + 1);
      const runs = suffix === mainCIRuns && key === "workflow_runs" && mainCIQuery.test(query);
      const jobs = attemptJobs.test(suffix) && key === "jobs" && query === "per_page=100";
      if (!runs && !jobs) throw deny();
      const endpoint = ROOT + suffix + (runs ? "?" + query.slice(0, -"&per_page=100".length) : "");
      return sponsor.pages(endpoint, key);
    },
    async readJobLog(jobId) {
      if (!numericId(jobId)) throw deny();
      return readCIJobLog(sponsor, Number(jobId));
    },
  });
  const guardedConfig = (path) => {
    const suffix = route(path);
    if (path.includes("?") || !suffix.startsWith(variable) || !settings.has(suffix.slice(variable.length)))
      throw deny();
  };
  const configApi = Object.freeze({
    async request(method, path, body) {
      guardedConfig(path);
      return reader.request(method, path, body);
    },
    async readPage(path) {
      guardedConfig(path);
      return reader.readPage(path);
    },
  });
  const api = Object.freeze({
    ...reader,
    async request(method, path, body, options) {
      if (method === "GET") return reader.request(method, path, body, options);
      const suffix = route(path);
      if (path.includes("?")) throw deny();
      const validRef = method === "PATCH" && suffix === ledger &&
        c.exact(body, ["sha", "force"]) && sha(body.sha) && body.force === false;
      const validPost = method === "POST" && (validGitObject(suffix, body) || validDispatch(suffix, body, now));
      if (!validRef && !validPost) throw deny();
      return sponsor.request(method, path, body, { retryQuota: false });
    },
  });
  async function openApproval({ runId, environment }) {
    if (!numericId(runId) || !environments.has(environment)) throw deny();
    const endpoint = ROOT + "/actions/runs/" + runId + "/deployment_protection_rule";
    const key = runId + "/" + environment;
    return async (path, body) => {
      if (path !== endpoint || !c.exact(body, ["environment_name", "state"]) ||
          body.environment_name !== environment || body.state !== "approved" || recordedCallbacks.has(key))
        throw deny();
      recordedCallbacks.add(key);
      return quota.request("POST", path, body, { retryQuota: false });
    };
  }
  async function cancelExpiredReview(proof) {
    const runId = await require("./expired-review-observer.cjs").authorizeExpiredReviewCancellation(proof, reader);
    if (!runId || cancelledReviews.has(runId)) throw deny();
    signal?.throwIfAborted();
    cancelledReviews.add(runId);
    return sponsor.request("POST", ROOT + "/actions/runs/" + runId + "/cancel", undefined, { retryQuota: false });
  }

  async function cancelStalledCompletion(proof) {
    const { authorizeStalledCancellation } = require("./stalled-completion.cjs");
    const runId = await authorizeStalledCancellation(proof, reader);
    if (!numericId(runId) || cancelledCompletions.has(runId)) throw deny();
    signal?.throwIfAborted();
    cancelledCompletions.add(runId);
    return sponsor.request("POST", ROOT + "/actions/runs/" + runId + "/cancel", undefined, { retryQuota: false });
  }

  return Object.freeze({
    api, reader, configApi, openApproval, cancelExpiredReview, cancelStalledCompletion,
    ensureStageTag: (head) => ensureStageTag(sponsor, head),
  });
}

module.exports = { makeHostedClients, ensureStageTag };
