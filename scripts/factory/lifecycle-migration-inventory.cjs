const c = require("./lifecycle-contract.cjs");
const { GitHub, ROOT, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { activeEntries, reservedPlanners } = require("./active-tickets.cjs");
const { AGENT_WORKFLOWS } = require("./stop.cjs");
const { SWITCHES } = require("./stop-contract.cjs");
const { REPOSITORY, OWNER } = require("./policy.cjs");
const { inventoryGate } = require("./lifecycle-migrate.cjs");
const { readAttemptJobs } = require("./runner-terminal.cjs");
const { verifyApprovedDeploymentRun, verifyPr347BootstrapDeploymentRun } = require("./monitor-recovery.cjs");
const { readRenderCutover } = require("./render-cutover-proof.cjs");

const REPO_ID = 1453935262;
const OWNER_ID = 101267861;
const ACTIVE = ["requested", "queued", "pending", "waiting", "in_progress"];
const CONCLUSIONS = new Set([
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
]);
const DEPLOY = ".github/workflows/factory-deploy.yml";
const DEPLOY_WORKFLOW_ID = 417660213;
const DEPLOY_HOLD = "FACTORY_DEPLOYMENT_HOLD";
const DEPLOY_PREPARE = "prepare";
const DEPLOY_STEP = "Revalidate human approval, deploy once, and verify the live release";
const DEPLOY_BEFORE_NAMING = "Deploy tested commit ${{ needs.prepare.outputs.sha }}";
// Reviewed release workflow and side-effect implementation. An unknown historical
// revision is a hold until it has independently reconciled evidence.
const PINNED_DEPLOY = {
  [DEPLOY]: "ed3db9ec226143df80fc4dcba61980dc1c888c41",
  "scripts/factory/deploy.cjs": "270d82acc9d350cce0d54775a9f6bef2601b234e",
  "scripts/factory/deploy-render.cjs": "5a3197db3bfc773e89e12d3a946275a799cd10cd",
};
const FENCED_DEPLOY = {
  [DEPLOY]: "58bbaf4cb17ced028ae37bdf017769ac52419def",
  "scripts/factory/deploy.cjs": "cdfabd6e3a36f37a59db1757c26ccf94ac1e5099",
  "scripts/factory/deploy-render.cjs": PINNED_DEPLOY["scripts/factory/deploy-render.cjs"],
};
const BOOTSTRAP_DEPLOY = {
  [DEPLOY]: "27e51a42fa1dc4f099ae8b51098b4b504bed7914",
  "scripts/factory/deploy.cjs": FENCED_DEPLOY["scripts/factory/deploy.cjs"],
  "scripts/factory/deploy-render.cjs": FENCED_DEPLOY["scripts/factory/deploy-render.cjs"],
};
// Independently verified GitHub approval and digest-checked Render receipt.
// This scope deliberately holds if the owner deploys a different release.
const CHECKPOINT = Object.freeze({
  head: "7025a247cf8bf8e7fecf58612a18f5e7a3446726",
  ciBlob: "132f3b640302b5b964e1628f5061e883917e7ad0",
  ciRunId: "46962800515",
  runId: "46965333825",
  jobId: 143764762156,
  deploymentId: 8237667894,
  deploymentStatusId: 23774239512,
  approvalArtifactId: 15653256942,
  approvalArtifactDigest: "sha256:5ec35f9321b24a7e6ebcacfbd09aee64d77c6a5f24ddd0c45a9d4146ec1c2368",
  renderServiceId: "srv-dbq8uvrbc2fs739atj6g",
  renderDeployId: "dep-dc886je8bjmc73cokicg",
});
const SUPERSEDED_AT_CHECKPOINT = Object.freeze({
  deploymentId: 8201296238,
  head: "fcca996cafa06f5bc2876f348b7742877c98eb26",
  statusId: 23774243658,
  statusAt: "2026-12-02T20:48:01Z",
  previousStatusId: 23627265212,
  jobUrl: "https://github.com/" + REPOSITORY + "/actions/runs/46688305492/job/142788531806",
});
const MAX_PAGES = 10;
const PAGE_SIZE = 100;
const MAX_ATTEMPTS = 256;
const read = (api, path) => api.request("GET", ROOT + path);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const numeric = (id) => typeof id === "string" && /^[1-9]\d*$/.test(id) && positive(Number(id));
const sha = (s) => c.stringMatch(c.SHA, s);
const scope = (repo) =>
  repo?.id === REPO_ID && repo.full_name === REPOSITORY && repo.private === false;
const owner = (person) =>
  person?.id === OWNER_ID && person.login === OWNER && person.type === "User";
const time = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const pathOf = (value) => (typeof value === "string" ? value.split("@")[0] : null);
const timestamp = (value) => new Date(value).toISOString();
const fail = (code) => c.fail(code, code);

async function batch(items, visit) {
  const found = [];
  for (let offset = 0; offset < items.length; offset += 8)
    found.push(...(await Promise.all(items.slice(offset, offset + 8).map(visit))));
  return found;
}

function nextPage(link, path, page, code) {
  if (link === null) return false;
  if (typeof link !== "string" || !link || link.length > 4096) fail(code);
  const expected = new URL(ROOT + path, "https://api.github.com");
  const numericPath = "/repositories/" + REPO_ID + expected.pathname.slice(ROOT.length);
  const pages = new Map();
  for (const field of link.split(",")) {
    const match =
      /^\s*<(https:\/\/api\.github\.com\/[^<>\s]+)>\s*;\s*rel="(next|prev|first|last)"\s*$/i.exec(
        field
      );
    if (!match) fail(code);
    const target = new URL(match[1]);
    const relation = match[2].toLowerCase();
    const targetPage = target.searchParams.get("page");
    const number = Number(targetPage);
    if (
      target.origin !== expected.origin ||
      target.username ||
      target.password ||
      target.hash ||
      ![expected.pathname, numericPath].includes(target.pathname) ||
      !/^[1-9]\d*$/.test(targetPage ?? "") ||
      !positive(number) ||
      number > MAX_PAGES ||
      pages.has(relation)
    )
      fail(code);
    const query = new URLSearchParams(expected.search);
    query.set("per_page", String(PAGE_SIZE));
    query.set("page", String(number));
    query.sort();
    target.searchParams.sort();
    if (query.toString() !== target.searchParams.toString()) fail(code);
    pages.set(relation, number);
  }
  const next = pages.get("next");
  const last = pages.get("last");
  if (
    (next !== undefined && next !== page + 1) ||
    (last !== undefined && (last < page || last > page !== (next !== undefined))) ||
    (pages.has("prev") && pages.get("prev") !== page - 1) ||
    (pages.has("first") && pages.get("first") !== 1)
  )
    fail(code);
  return next !== undefined;
}

async function pages(api, path, key, code) {
  const all = [];
  const seen = new Set();
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const endpoint =
      ROOT + path + (path.includes("?") ? "&" : "?") + "per_page=" + PAGE_SIZE + "&page=" + page;
    const { value: raw, link } = await api.readPage(endpoint);
    const more = nextPage(link, path, page, code);
    const items = key ? raw?.[key] : raw;
    if (!Array.isArray(items) || items.length > PAGE_SIZE || (!items.length && (more || page > 1)))
      fail(code);
    if (key) {
      if (
        !Number.isSafeInteger(raw.total_count) ||
        raw.total_count < 0 ||
        raw.total_count >= MAX_PAGES * PAGE_SIZE ||
        (total !== null && total !== raw.total_count)
      )
        fail(code);
      total = raw.total_count;
    }
    for (const item of items) {
      if (!positive(item?.id) || seen.has(item.id)) fail(code);
      seen.add(item.id);
      all.push(item);
    }
    if (key && (more ? all.length >= total : all.length !== total)) fail(code);
    if (!more) return all;
  }
  fail(code);
}

async function mainRef(api, expected) {
  const [ref, branch] = await Promise.all([
    read(api, "/git/ref/heads/main"),
    read(api, "/branches/main"),
  ]);
  if (ref?.object?.sha !== expected || branch?.commit?.sha !== expected) fail("MAIN_REF_CONFLICT");
  if (branch.name !== "main" || branch.protected !== true)
    fail("LEGACY_MAIN_PROTECTION_UNAVAILABLE");
}

async function freeze(api, expectedMainRef, startedAt) {
  const switches = await Promise.all(
    SWITCHES.map(async (name) => {
      const actual = await read(api, "/actions/variables/" + name);
      if (
        actual?.name !== name ||
        !["false", "true"].includes(actual.value) ||
        !time(actual.updated_at)
      )
        fail("LEGACY_SWITCH_STATE_UNAVAILABLE");
      if (actual.value !== "false") fail("LEGACY_SWITCHES_ENABLED");
      return { name, disabledAt: actual.updated_at };
    })
  );
  const [workflow, hold, file] = await Promise.all([
    read(api, "/actions/workflows/factory-deploy.yml"),
    read(api, "/actions/variables/" + DEPLOY_HOLD),
    read(api, "/contents/" + DEPLOY + "?ref=" + expectedMainRef),
  ]).catch(() => fail("LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE"));
  if (
    workflow?.path !== DEPLOY ||
    workflow.id !== DEPLOY_WORKFLOW_ID ||
    workflow.state !== "active" ||
    !time(workflow.updated_at) ||
    hold?.name !== DEPLOY_HOLD ||
    !time(hold.updated_at) ||
    Date.parse(hold.updated_at) > Date.parse(startedAt) ||
    file?.type !== "file" ||
    file.path !== DEPLOY ||
    file.sha !== FENCED_DEPLOY[DEPLOY]
  )
    fail("LEGACY_DEPLOYMENT_FENCE_UNAVAILABLE");
  if (hold.value !== "true") fail("LEGACY_DEPLOYMENT_UNFROZEN");
  return {
    switches,
    deploymentWorkflow: workflow.id,
    deploymentWorkflowUpdatedAt: workflow.updated_at,
    deploymentFrozenAt: hold.updated_at,
    deploymentHoldBlob: file.sha,
  };
}

async function assertNoActive(api) {
  const counts = await Promise.all(
    ACTIVE.map(async (status) => {
      const rows = await pages(
        api,
        "/actions/runs?status=" + status,
        "workflow_runs",
        "LEGACY_ACTIVE_INVENTORY_UNAVAILABLE"
      );
      if (rows.some((run) => run.status !== status || !scope(run.repository)))
        fail("LEGACY_ACTIVE_INVENTORY_UNAVAILABLE");
      return rows.length;
    })
  );
  // Repository-wide coverage includes archived or unclassified workflow paths.
  if (counts.some(Boolean)) fail("LEGACY_WORKER_UNSETTLED");
}

function checkedAttempt(run, id, attempt) {
  return (
    Number(run?.id) === Number(id) &&
    positive(run.id) &&
    run.run_attempt === attempt &&
    scope(run.repository) &&
    scope(run.head_repository) &&
    positive(run.workflow_id) &&
    sha(run.head_sha) &&
    run.status === "completed" &&
    CONCLUSIONS.has(run.conclusion) &&
    time(run.created_at) &&
    time(run.updated_at) &&
    Date.parse(run.created_at) <= Date.parse(run.updated_at)
  );
}

async function attemptEvidence(api, id, attempt, code) {
  const endpoint = "/actions/runs/" + id + "/attempts/" + attempt;
  const jobsPath = endpoint + "/jobs";
  const [run, { value: roster, link }] = await Promise.all([
    read(api, endpoint),
    api.readPage(ROOT + jobsPath + "?per_page=" + PAGE_SIZE),
  ]);
  if (
    nextPage(link, jobsPath, 1, code) ||
    !checkedAttempt(run, id, attempt) ||
    !Array.isArray(roster?.jobs) ||
    !roster.jobs.length ||
    roster.jobs.length > PAGE_SIZE ||
    roster.jobs.some(
      (job) =>
        typeof job?.name !== "string" ||
        !job.name ||
        !Array.isArray(job.steps) ||
        (!positive(job.runner_id) && job.runner_id !== null && job.runner_id !== 0)
    )
  )
    fail(code);
  const jobs = readAttemptJobs({
    roster,
    run: { runId: id, runAttempt: attempt, head: run.head_sha },
    keys: new Set(roster.jobs.map(({ name }) => name)),
  });
  if (!jobs) fail(code);
  return { run, roster: roster.jobs, normalized: jobs };
}

function runDigest(run) {
  return {
    id: run.id,
    workflowId: run.workflow_id,
    attempt: run.run_attempt,
    head: run.head_sha,
    conclusion: run.conclusion,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  };
}

async function workerEvidence(api, state) {
  const required = new Map();
  const owners = [
    ...activeEntries(state),
    ...Object.values(state.grants).filter(({ status }) => status === "reserved"),
    ...reservedPlanners(state).map(({ runId }) => ({ runId, runAttempt: 1 })),
  ];
  for (const { runId, runAttempt } of owners) {
    if (!numeric(runId) || !positive(runAttempt) || runAttempt > 51)
      fail("LEGACY_WORKER_UNSETTLED");
    required.set(runId + ":" + runAttempt, { runId, runAttempt });
  }
  if (required.size > MAX_ATTEMPTS) fail("LEGACY_WORKER_UNSETTLED");
  return batch(
    [...required.values()].sort(
      (a, b) => Number(a.runId) - Number(b.runId) || a.runAttempt - b.runAttempt
    ),
    async ({ runId, runAttempt }) => {
      const { run, normalized } = await attemptEvidence(
        api,
        runId,
        runAttempt,
        "LEGACY_WORKER_UNSETTLED"
      );
      if (!AGENT_WORKFLOWS.includes(pathOf(run.path))) fail("LEGACY_WORKER_UNSETTLED");
      return {
        runId,
        runAttempt,
        status: "completed",
        evidenceDigest: c.hash({ run: runDigest(run), jobs: normalized }),
      };
    }
  );
}

async function pinnedDeployment(api, ref, files, pins = PINNED_DEPLOY) {
  await Promise.all(
    files.map(async (path) => {
      const file = await read(api, "/contents/" + path + "?ref=" + ref);
      if (file?.type !== "file" || file.path !== path || file.sha !== pins[path])
        fail("LEGACY_DEPLOY_UNSETTLED");
    })
  );
}

function deploymentJobs(rows, head) {
  const prep = rows.filter(({ name }) => name === DEPLOY_PREPARE);
  const deploy = rows.filter(
    (job) =>
      [
        "deploy",
        "Deploy tested commit",
        "Deploy tested commit ",
        "Deploy tested commit " + head,
      ].includes(job.name) ||
      (job.name === DEPLOY_BEFORE_NAMING &&
        job.conclusion === "skipped" &&
        (job.runner_id === null || job.runner_id === 0) &&
        job.steps.length === 0)
  );
  if (prep.length > 1 || deploy.length > 1 || prep.length + deploy.length !== rows.length)
    fail("LEGACY_DEPLOY_UNSETTLED");
  return { prep: prep[0], deploy: deploy[0] };
}

async function deploymentAttempt(api, listed, attempt, expectedMainRef, checkpoint) {
  const runId = String(listed.id);
  const { run, roster, normalized } = await attemptEvidence(
    api,
    runId,
    attempt,
    "LEGACY_DEPLOY_UNSETTLED"
  );
  if (
    run.workflow_id !== listed.workflow_id ||
    pathOf(run.path) !== DEPLOY ||
    run.head_sha !== listed.head_sha ||
    run.head_branch !== "main" ||
    !["workflow_run", "workflow_dispatch"].includes(run.event)
  )
    fail("LEGACY_DEPLOY_UNSETTLED");
  const { prep, deploy } = deploymentJobs(roster, run.head_sha);
  const hookSteps = deploy?.steps.filter(({ name }) => name === DEPLOY_STEP) ?? [];
  const notStarted =
    (!deploy && prep && prep.conclusion !== "success") ||
    (deploy && (deploy.runner_id === null || deploy.runner_id === 0)) ||
    (hookSteps.length === 1 &&
      hookSteps[0].status === "completed" &&
      hookSteps[0].conclusion === "skipped");
  // The exact workflow gates the only credential-bearing step. Its terminal
  // no-start evidence does not depend on transport code that never ran.
  const pins = run.head_sha === CHECKPOINT.head ? BOOTSTRAP_DEPLOY
    : run.head_sha === expectedMainRef ? FENCED_DEPLOY : PINNED_DEPLOY;
  const pinnedFiles = notStarted ? [DEPLOY] : Object.keys(pins);
  await pinnedDeployment(api, run.head_sha, pinnedFiles, pins);
  let releaseProof = null;
  if (!notStarted) {
    if (run.conclusion !== "success" || attempt !== 1) fail("LEGACY_DEPLOY_UNSETTLED");
    // The pinned deployed step succeeds only after the exact Render release was
    // verified. Reuse the repository’s CI, job and owner-approval proof.
    const verify = checkpoint
      ? () => verifyPr347BootstrapDeploymentRun(api, run, CHECKPOINT.head)
      : () => verifyApprovedDeploymentRun(api, run, run.head_sha, { workflowSha: expectedMainRef });
    releaseProof = await verify().catch(() => fail("LEGACY_DEPLOY_UNSETTLED"));
  }
  if (
    checkpoint &&
    (notStarted ||
      run.head_sha !== CHECKPOINT.head ||
      deploy?.id !== CHECKPOINT.jobId ||
      releaseProof?.ciRunId !== CHECKPOINT.ciRunId ||
      Date.parse(deploy.started_at) > checkpoint.since ||
      Date.parse(deploy.completed_at) + 999 < Date.parse(checkpoint.live.finishedAt))
  )
    fail("LEGACY_RENDER_CHECKPOINT_UNVERIFIED");
  const sideEffect = notStarted ? "not-started" : "reconciled";
  return {
    point: {
      runId,
      runAttempt: attempt,
      status: "completed",
      sideEffect,
      evidenceDigest: c.hash({
        sideEffect,
        run: runDigest(run),
        jobs: normalized,
        pins: Object.fromEntries(pinnedFiles.map((path) => [path, pins[path]])),
        releaseProof,
      }),
    },
    effect: { runId, attempt, head: run.head_sha, jobId: deploy?.id ?? null, sideEffect },
  };
}

async function deploymentRuns(api, frozen) {
  const runs = await pages(
    api,
    "/actions/workflows/" + frozen.deploymentWorkflow + "/runs",
    "workflow_runs",
    "LEGACY_DEPLOY_UNSETTLED"
  );
  if (
    runs.some(
      (run) =>
        run.workflow_id !== frozen.deploymentWorkflow ||
        !checkedAttempt(run, run.id, run.run_attempt) ||
        !positive(run.run_attempt) ||
        run.run_attempt > 51 ||
        pathOf(run.path) !== DEPLOY
    )
  )
    fail("LEGACY_DEPLOY_UNSETTLED");
  return runs.sort((a, b) => a.id - b.id);
}

async function productionEvidence(api, effects, checkpoint) {
  const rows = await pages(
    api,
    "/deployments?environment=production",
    null,
    "LEGACY_DEPLOY_UNSETTLED"
  );
  if (rows.length > MAX_ATTEMPTS) fail("LEGACY_DEPLOY_UNSETTLED");
  const verified = await batch(
    rows.sort((a, b) => a.id - b.id),
    async (row) => {
      const statuses = await pages(
        api,
        "/deployments/" + row.id + "/statuses",
        null,
        "LEGACY_DEPLOY_UNSETTLED"
      );
      const latest = statuses[0];
      if (
        row.environment !== "production" ||
        !sha(row.sha) ||
        latest?.environment !== "production" ||
        !["inactive", "error", "failure", "success"].includes(latest.state) ||
        !statuses.every(
          ({ created_at }, i) =>
            time(created_at) &&
            (i === 0 || Date.parse(statuses[i - 1].created_at) >= Date.parse(created_at))
        )
      )
        fail("LEGACY_DEPLOY_UNSETTLED");
      // Earlier terminal GitHub records are part of the census, while
      // their individual external outcomes remain outside this checkpoint.
      if (checkpoint && row.id !== CHECKPOINT.deploymentId) {
        if (!time(row.created_at)) fail("LEGACY_DEPLOY_UNSETTLED");
        if (Date.parse(row.created_at) < checkpoint.since) {
          if (Date.parse(latest.created_at) >= checkpoint.since) {
            const previous = statuses[1];
            if (
              row.id !== SUPERSEDED_AT_CHECKPOINT.deploymentId ||
              row.sha !== SUPERSEDED_AT_CHECKPOINT.head ||
              latest.id !== SUPERSEDED_AT_CHECKPOINT.statusId ||
              latest.state !== "inactive" ||
              latest.created_at !== SUPERSEDED_AT_CHECKPOINT.statusAt ||
              latest.log_url !== SUPERSEDED_AT_CHECKPOINT.jobUrl ||
              !owner(latest.creator) ||
              previous?.id !== SUPERSEDED_AT_CHECKPOINT.previousStatusId ||
              previous.state !== "success" ||
              previous.log_url !== latest.log_url ||
              !owner(previous.creator) ||
              Date.parse(previous.created_at) >= checkpoint.since
            )
              fail("LEGACY_DEPLOY_UNSETTLED");
          }
          return {
            deploymentId: row.id,
            statusId: latest.id,
            state: latest.state,
            at: latest.created_at,
            preCheckpoint: true,
          };
        }
      }
      if (
        statuses.some(
          (status) =>
            Date.parse(status.created_at) === Date.parse(latest.created_at) &&
            !["inactive", "error", "failure", "success"].includes(status.state)
        )
      )
        fail("LEGACY_DEPLOY_UNSETTLED");
      const linked = effects.filter(({ runId, head, jobId }) => {
        const link = "https://github.com/" + REPOSITORY + "/actions/runs/" + runId;
        return (
          head === row.sha &&
          (latest.log_url === link || (jobId && latest.log_url === link + "/job/" + jobId))
        );
      });
      if (linked.length !== 1) fail("LEGACY_DEPLOY_UNSETTLED");
      const effect = linked[0];
      if (
        (latest.state === "success" && effect.sideEffect !== "reconciled") ||
        (effect.sideEffect === "reconciled" && !["success", "inactive"].includes(latest.state)) ||
        (checkpoint &&
          row.id === CHECKPOINT.deploymentId &&
          (effect.runId !== CHECKPOINT.runId ||
            latest.state !== "success" ||
            latest.id !== CHECKPOINT.deploymentStatusId ||
            !owner(latest.creator) ||
            latest.log_url !==
              "https://github.com/" +
                REPOSITORY +
                "/actions/runs/" +
                CHECKPOINT.runId +
                "/job/" +
                CHECKPOINT.jobId ||
            Date.parse(latest.created_at) + 999 < Date.parse(checkpoint.live.finishedAt)))
      )
        fail("LEGACY_DEPLOY_UNSETTLED");
      return {
        deploymentId: row.id,
        statusId: latest.id,
        state: latest.state,
        at: latest.created_at,
        runId: effect.runId,
        runAttempt: effect.attempt,
      };
    }
  );
  if (
    effects.some(
      (effect) =>
        effect.sideEffect === "reconciled" &&
        !verified.some(
          ({ runId, runAttempt }) => runId === effect.runId && runAttempt === effect.attempt
        )
    )
  )
    fail("LEGACY_DEPLOY_UNSETTLED");
  return verified;
}

async function verifyCheckpointSource(api, expectedMainRef, provider, openedAt) {
  if (Date.parse(provider.live.finishedAt) > Date.parse(openedAt))
    fail("LEGACY_RENDER_CHECKPOINT_UNVERIFIED");
  const [ci, ancestry, artifact] = await Promise.all([
    read(api, "/contents/.github/workflows/factory-ci.yml?ref=" + CHECKPOINT.head),
    read(api, "/compare/" + CHECKPOINT.head + "..." + expectedMainRef + "?per_page=1"),
    read(api, "/actions/artifacts/" + CHECKPOINT.approvalArtifactId),
  ]);
  if (
    ci?.type !== "file" ||
    ci.path !== ".github/workflows/factory-ci.yml" ||
    ci.sha !== CHECKPOINT.ciBlob ||
    ancestry?.base_commit?.sha !== CHECKPOINT.head ||
    ancestry.merge_base_commit?.sha !== CHECKPOINT.head ||
    !["identical", "ahead"].includes(ancestry.status) ||
    ancestry.behind_by !== 0 ||
    (expectedMainRef === CHECKPOINT.head ? ancestry.ahead_by !== 0 : !positive(ancestry.ahead_by)) ||
    artifact?.id !== CHECKPOINT.approvalArtifactId ||
    artifact.name !== "deployment-evidence-" + CHECKPOINT.runId + "-1" ||
    artifact.digest !== CHECKPOINT.approvalArtifactDigest || artifact.expired !== false ||
    !positive(artifact.size_in_bytes) ||
    String(artifact.workflow_run?.id) !== CHECKPOINT.runId ||
    artifact.workflow_run.repository_id !== REPO_ID ||
    artifact.workflow_run.head_repository_id !== REPO_ID ||
    artifact.workflow_run.head_branch !== "main" ||
    artifact.workflow_run.head_sha !== CHECKPOINT.head
  )
    fail("LEGACY_RENDER_CHECKPOINT_UNVERIFIED");
  return {
    live: provider.live,
    since: Math.floor(Date.parse(provider.live.createdAt) / 1000) * 1000,
  };
}

async function deploymentEvidence(api, frozen, expectedMainRef, checkpoint) {
  const listed = await deploymentRuns(api, frozen);
  const selected = checkpoint
    ? listed.filter(
        (run) =>
          String(run.id) === CHECKPOINT.runId || Date.parse(run.updated_at) >= checkpoint.since
      )
    : listed;
  if (
    checkpoint &&
    !selected.some((run) => String(run.id) === CHECKPOINT.runId && run.run_attempt === 1)
  )
    fail("LEGACY_RENDER_CHECKPOINT_UNVERIFIED");
  const count = selected.reduce((total, run) => total + run.run_attempt, 0);
  if (count > MAX_ATTEMPTS) fail("LEGACY_DEPLOY_UNSETTLED");
  const exact = await batch(selected, async (run) => {
    const pending = await read(api, "/actions/runs/" + run.id + "/pending_deployments");
    if (!Array.isArray(pending) || pending.length) fail("LEGACY_DEPLOY_UNSETTLED");
    const attempts = [];
    const anchor = checkpoint && String(run.id) === CHECKPOINT.runId ? checkpoint : null;
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      // The unfiltered run census includes reruns of old runs. Read the older
      // attempt itself before excluding it from the post-checkpoint roster.
      if (checkpoint && !anchor && attempt < run.run_attempt) {
        const earlier = await read(api, "/actions/runs/" + run.id + "/attempts/" + attempt);
        if (
          !checkedAttempt(earlier, run.id, attempt) ||
          earlier.head_sha !== run.head_sha ||
          earlier.workflow_id !== run.workflow_id ||
          pathOf(earlier.path) !== DEPLOY
        )
          fail("LEGACY_DEPLOY_UNSETTLED");
        if (Date.parse(earlier.updated_at) < checkpoint.since) continue;
      }
      attempts.push(await deploymentAttempt(api, run, attempt, expectedMainRef, anchor));
    }
    return attempts;
  });
  const deployments = exact.flat().map(({ point }) => point);
  const effects = exact.flat().map(({ effect }) => effect);
  const production = await productionEvidence(api, effects, checkpoint);
  if (checkpoint && !production.some((row) => row.deploymentId === CHECKPOINT.deploymentId))
    fail("LEGACY_RENDER_CHECKPOINT_UNVERIFIED");
  const [again, afterProduction] = await Promise.all([
    deploymentRuns(api, frozen),
    productionEvidence(api, effects, checkpoint),
  ]);
  if (
    c.hash(listed.map(runDigest)) !== c.hash(again.map(runDigest)) ||
    c.hash(production) !== c.hash(afterProduction)
  )
    fail("LEGACY_DEPLOY_UNSETTLED");
  return { deployments, production };
}

async function collectLegacyInventory({
  api,
  expectedRef,
  expectedMainRef,
  render,
  now = Date.now,
}) {
  if (typeof api?.request !== "function" || !sha(expectedRef) || !sha(expectedMainRef))
    fail("LEGACY_INVENTORY_INPUT_INVALID");
  const startedAt = timestamp(now());
  const holds = new Set();
  const observed = {
    sourceRef: expectedRef,
    mainRef: expectedMainRef,
    startedAt,
    mode: render ? "render-cutover" : "full-history",
  };
  let workers = [];
  let deployments = [];
  let production = [];
  let provider;
  const renderSnapshot = () =>
    readRenderCutover({
      ...render,
      serviceId: CHECKPOINT.renderServiceId,
      expectedHead: CHECKPOINT.head,
      expectedDeployId: CHECKPOINT.renderDeployId,
    });
  const check = async (operation, fallback) => {
    try {
      return await operation();
    } catch (error) {
      holds.add(
        typeof error?.code === "string" &&
          /^(?:LEGACY_[A-Z_]+|ADMISSIONS_NOT_STOPPED|REF_CONFLICT|MAIN_REF_CONFLICT)$/.test(
            error.code
          )
          ? error.code
          : fallback
      );
      return null;
    }
  };
  const authority = await check(async () => {
    if (!owner(await api.authenticatedUser()) || !scope(await api.request("GET", ROOT)))
      fail("LEGACY_OWNER_AUTHORITY_UNAVAILABLE");
    return true;
  }, "LEGACY_OWNER_AUTHORITY_UNAVAILABLE");
  if (authority) {
    const opening = await check(async () => {
      const snapshot = await new LifecycleStore(api).read();
      if (snapshot.ref !== expectedRef) fail("REF_CONFLICT");
      if (!snapshot.legacy) fail("LEGACY_LEDGER_VERSION_CHANGED");
      if (!snapshot.state.stop) fail("ADMISSIONS_NOT_STOPPED");
      if (Date.parse(snapshot.state.stop.at) > Date.parse(startedAt))
        fail("LEGACY_STOP_TIMESTAMP_INVALID");
      await mainRef(api, expectedMainRef);
      if (Object.values(snapshot.state.tickets).some((ticket) => ticket.merge?.status === "intent"))
        fail("LEGACY_SIDE_EFFECT_UNSETTLED");
      return { state: snapshot.state, frozen: await freeze(api, expectedMainRef, startedAt) };
    }, "LEGACY_FREEZE_UNAVAILABLE");
    if (opening) {
      const { state, frozen } = opening;
      const checked = await check(async () => {
        await assertNoActive(api);
        return true;
      }, "LEGACY_ACTIVE_INVENTORY_UNAVAILABLE");
      if (checked) {
        workers = (await check(() => workerEvidence(api, state), "LEGACY_WORKER_UNSETTLED")) ?? [];
        await check(async () => {
          provider = render ? await renderSnapshot() : null;
          const checkpoint = provider
            ? await verifyCheckpointSource(api, expectedMainRef, provider, startedAt)
            : null;
          await pinnedDeployment(api, expectedMainRef, Object.keys(FENCED_DEPLOY), FENCED_DEPLOY);
          ({ deployments, production } = await deploymentEvidence(
            api,
            frozen,
            expectedMainRef,
            checkpoint
          ));
          return true;
        }, "LEGACY_DEPLOY_UNSETTLED");
      }
      if (provider && !holds.size) {
        await check(async () => {
          if (c.hash(await renderSnapshot()) !== c.hash(provider))
            fail("LEGACY_RENDER_WATERMARK_CHANGED");
        }, "LEGACY_RENDER_CENSUS_INCOMPLETE");
      }
      await check(async () => {
        const [control, stateRef] = await Promise.all([
          freeze(api, expectedMainRef, startedAt),
          read(api, "/git/ref/heads/factory/state"),
          mainRef(api, expectedMainRef),
          assertNoActive(api),
        ]);
        if (stateRef?.object?.sha !== expectedRef) fail("REF_CONFLICT");
        if (c.hash(control) !== c.hash(frozen)) fail("LEGACY_FREEZE_CHANGED");
        return true;
      }, "LEGACY_FREEZE_CHANGED");
      observed.stopAt = state.stop.at;
      observed.frozen = frozen;
      if (!holds.size) {
        if (provider) {
          observed.checkpoint = {
            githubDeploymentId: CHECKPOINT.deploymentId,
            githubReleaseReceipt: {
              id: CHECKPOINT.approvalArtifactId,
              digest: CHECKPOINT.approvalArtifactDigest,
            },
            earlierDeploymentsObserved: production.filter((row) => row.preCheckpoint).length,
            render: provider,
          };
        }
        const observedAt = timestamp(now());
        const inventory = {
          sourceRef: expectedRef,
          mainRef: expectedMainRef,
          admissionsStopped: true,
          workersComplete: true,
          deploymentsComplete: true,
          workers,
          deployments,
          evidenceDigest: c.hash({ ...observed, observedAt, workers, deployments, production }),
        };
        const reason = inventoryGate(state, expectedRef, inventory);
        if (!reason) return { ok: true, ...observed, observedAt, holds: [], inventory };
        holds.add(reason);
      }
    }
  }
  return {
    ok: false,
    ...observed,
    observedAt: timestamp(now()),
    holds: [...holds],
    settledWorkers: workers.length,
    settledDeployments: deployments.length,
    inventory: null,
  };
}

async function main(args = process.argv.slice(2), env = process.env) {
  const [expectedRef, expectedMainRef, mode] = args;
  if (
    !sha(expectedRef) ||
    !sha(expectedMainRef) ||
    args.length > 3 ||
    (mode !== undefined && mode !== "--full-history")
  )
    fail("LEGACY_INVENTORY_INPUT_INVALID");
  const signal = AbortSignal.timeout(90000);
  const github = new GitHub({
    token: localGitHubToken(env),
    fetch: (url, options) =>
      fetch(url, { ...options, signal: AbortSignal.any([signal, options.signal]) }),
  });
  const api = {
    authenticatedUser: () => github.authenticatedUser(),
    readPage: (path) => github.readPage(path),
    request(method, path, body) {
      if (method !== "GET" || body !== undefined) fail("LEGACY_INVENTORY_IS_READ_ONLY");
      return github.request(method, path);
    },
  };
  const render =
    mode === "--full-history" ? undefined : { token: env.RENDER_FACTORY_READ_TOKEN, signal };
  const result = await collectLegacyInventory({ api, expectedRef, expectedMainRef, render });
  const operationalResult =
    mode === "--full-history"
      ? {
          ...result,
          diagnosticOnly: true,
          inventory: null,
          diagnosticEvidenceDigest: result.inventory?.evidenceDigest ?? null,
        }
      : result;
  process.stdout.write(JSON.stringify(operationalResult, null, 2) + "\n");
  return result.ok ? 0 : 1;
}

if (require.main === module)
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stderr.write(
        "Legacy migration inventory held. Supply the exact stopped ledger and main commit IDs.\n"
      );
      process.exitCode = 1;
    });

module.exports = { collectLegacyInventory };
