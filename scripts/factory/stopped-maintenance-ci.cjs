const { appendFileSync, readFileSync } = require("node:fs");
const { GitHub, ROOT } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { SHA, stringMatch } = require("./lifecycle-contract.cjs");
const { CI_WORKFLOW, numericId } = require("./native-ci-index.cjs");
const { REPOSITORY, OWNER } = require("./policy.cjs");

const repositoryId = 1453935262;
const ownerId = 101267861;
const workflowId = 414781558;
const pullNumber = 364;
const headBranch = "codex/factory-review-recovery";
const baseCommit = "b46b5b24c3e34fe94eccee11497b99aeebfd094a";
const holds = Object.freeze({
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "false",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
});
const owner = (actor) => actor?.id === ownerId && actor.login === OWNER && actor.type === "User";
const publicRepo = (repo) =>
  repo?.id === repositoryId && repo.full_name === REPOSITORY && repo.private === false;
const hold = (reason) => ({ ok: false, reason });
const stopped = (snapshot) =>
  snapshot?.legacy === false && snapshot.state?.stopped === true && stringMatch(SHA, snapshot.ref);

function matchesPull(pull, head) {
  return (
    pull?.number === pullNumber &&
    pull.state === "open" &&
    pull.draft === true &&
    owner(pull.user) &&
    pull.head?.ref === headBranch &&
    pull.head.sha === head &&
    publicRepo(pull.head.repo) &&
    pull.base?.ref === "main" &&
    pull.base.sha === baseCommit &&
    publicRepo(pull.base.repo)
  );
}

function matchesRun(run, runId, head) {
  const association = run?.pull_requests?.[0];
  return (
    run?.id === Number(runId) &&
    run.run_attempt === 1 &&
    run.status === "in_progress" &&
    run.conclusion === null &&
    run.workflow_id === workflowId &&
    run.path === CI_WORKFLOW &&
    run.event === "pull_request" &&
    run.head_branch === headBranch &&
    run.head_sha === head &&
    owner(run.actor) &&
    owner(run.triggering_actor) &&
    publicRepo(run.repository) &&
    publicRepo(run.head_repository) &&
    Array.isArray(run.pull_requests) &&
    run.pull_requests.length === 1 &&
    association?.number === pullNumber &&
    association.head?.ref === headBranch &&
    association.head.sha === head &&
    association.head.repo?.id === repositoryId &&
    association.base?.ref === "main" &&
    association.base.sha === baseCommit &&
    association.base.repo?.id === repositoryId
  );
}

// This runner-local check only corroborates the exact protected CI attempt.
// The separate quota App must reserve the work and approve each waiting job.
async function authorizeStoppedMaintenanceCI({ env, event, api, store }) {
  const runId = env.GITHUB_RUN_ID;
  const merge = env.GITHUB_SHA;
  const head = event?.pull_request?.head?.sha;
  if (
    !numericId(runId) ||
    !stringMatch(SHA, merge) ||
    !stringMatch(SHA, head) ||
    env.GITHUB_WORKFLOW_SHA !== merge ||
    env.GITHUB_REPOSITORY !== REPOSITORY ||
    env.GITHUB_REPOSITORY_ID !== String(repositoryId) ||
    env.GITHUB_EVENT_NAME !== "pull_request" ||
    env.GITHUB_REF !== "refs/pull/364/merge" ||
    env.GITHUB_HEAD_REF !== headBranch ||
    env.GITHUB_BASE_REF !== "main" ||
    env.GITHUB_JOB !== "admission" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.GITHUB_ACTOR !== OWNER ||
    env.GITHUB_ACTOR_ID !== String(ownerId) ||
    env.GITHUB_TRIGGERING_ACTOR !== OWNER ||
    !Object.entries(holds).every(([name, value]) => env[name] === value) ||
    event?.action !== "synchronize" ||
    event.number !== pullNumber ||
    !publicRepo(event.repository) ||
    !owner(event.sender) ||
    !matchesPull(event.pull_request, head)
  )
    return hold("HOLD_MAINTENANCE_CI_CONTEXT");

  try {
    const before = await store.read();
    if (!stopped(before)) return hold("HOLD_MAINTENANCE_CI_STOP");
    const get = (path) => api.request("GET", ROOT + path);
    const [main, pull, run] = await Promise.all([
      get("/branches/main"),
      get("/pulls/" + pullNumber),
      get("/actions/runs/" + runId + "/attempts/1"),
    ]);
    if (
      main?.name !== "main" ||
      main.protected !== true ||
      main.commit?.sha !== baseCommit ||
      !matchesPull(pull, head) ||
      pull.merge_commit_sha !== merge ||
      !matchesRun(run, runId, head)
    )
      return hold("HOLD_MAINTENANCE_CI_PROVIDER");
    const after = await store.read();
    if (!stopped(after) || after.ref !== before.ref) return hold("HOLD_MAINTENANCE_CI_STOP");
    return { ok: true, runId, runAttempt: 1 };
  } catch {
    return hold("HOLD_MAINTENANCE_CI_EVIDENCE");
  }
}

async function main(
  env = process.env,
  { api, store, readFile = readFileSync, appendFile = appendFileSync } = {}
) {
  if (!env.GITHUB_EVENT_PATH || !env.GITHUB_OUTPUT || (!api && !env.GITHUB_TOKEN))
    throw Error("HOLD_MAINTENANCE_CI_CONTEXT");
  let event;
  try {
    event = JSON.parse(readFile(env.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    throw Error("HOLD_MAINTENANCE_CI_CONTEXT");
  }
  api ??= new GitHub({ token: env.GITHUB_TOKEN });
  store ??= new LifecycleStore(api);
  const result = await authorizeStoppedMaintenanceCI({ env, event, api, store });
  if (!result.ok) throw Error(result.reason);
  appendFile(env.GITHUB_OUTPUT, "allowed=true\nrun_id=" + result.runId + "\nattempt=1\n");
}

if (require.main === module)
  main().catch(() => {
    process.stderr.write("Stopped maintenance CI held or unavailable.\n");
    process.exitCode = 1;
  });

module.exports = { authorizeStoppedMaintenanceCI, main };
