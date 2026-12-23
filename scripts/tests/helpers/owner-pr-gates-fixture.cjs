const assert = require("node:assert/strict");
const { ROOT } = require("../../factory/github.cjs");
const { emptyV3, hash } = require("../../factory/lifecycle-contract.cjs");
const { specs } = require("../../factory/owner-pr-evidence.cjs");
const { fixture, head, merge, owner } = require("./owner-pr-evidence-fixture.cjs");

const controls = {
  FACTORY_LIFECYCLE_MODE: "runner-time",
  FACTORY_ENABLED: "true",
  FACTORY_AUTOMATION_ENABLED: "false",
  FACTORY_AUTOMERGE_ENABLED: "false",
  FACTORY_EVENT_PICKUP_ENABLED: "false",
  FACTORY_DISCOVERY_ENABLED: "false",
  FACTORY_DEPLOYMENT_HOLD: "true",
};
const reviewRunId = 124;
const verifyRunId = 123;
const pull = 403;
const reviewId = 502;
const eventTime = "2026-01-01T10:00:00Z";
function provider(f = fixture(), reviewAction = "opened") {
  for (const [name, value] of Object.entries(controls))
    f.reads.set("/actions/variables/" + name, { name, value });
  f.reads.set("/branches/main/protection/required_status_checks", {
    strict: true,
    checks: [
      { context: "verify", app_id: 15368 },
      { context: "Factory review gate", app_id: 15368 },
    ],
  });
  f.reads.set("/actions/cache/usage", {
    full_name: ROOT.slice(7),
    active_caches_count: 0,
    active_caches_size_in_bytes: 0,
  });
  const review = {
    run: {
      ...f.run,
      id: reviewRunId,
      workflow_id: specs.review.workflowId,
      path: specs.review.workflow,
      check_suite_id: 457,
      display_title: `Factory review PR #${pull} ${head} ${reviewAction}`,
    },
    job: { ...f.job, id: 988, name: specs.review.job, run_id: reviewRunId },
  };
  review.latest = { ...review.run };
  f.reads.set(`/actions/runs/${reviewRunId}/attempts/1`, review.run);
  f.reads.set(`/actions/runs/${reviewRunId}`, review.latest);
  f.pages.set(`/actions/runs/${reviewRunId}/attempts/1/jobs?per_page=100`, {
    total_count: 1,
    jobs: [review.job],
  });

  for (const [kind, { run, job }] of Object.entries({ verify: f, review })) {
    const spec = specs[kind];
    const environment = {
      id: spec.id,
      name: spec.environment,
      can_admins_bypass: false,
      url: "https://api.github.com" + ROOT + "/environments/" + spec.environment,
    };
    const deployment = {
      id: job.id + 100,
      sha: head,
      environment: spec.environment,
      task: "deploy",
      creator: owner,
      performed_via_github_app: {
        id: 15368,
        slug: "github-actions",
        owner: { id: 9919, login: "github" },
      },
      created_at: eventTime,
      url: `https://api.github.com${ROOT}/deployments/${job.id + 100}`,
    };
    const jobUrl = `https://github.com/${ROOT.slice(7)}/actions/runs/${run.id}/job/${job.id}`;
    f.reads.set(`/actions/runs/${run.id}/pending_deployments`, [{ environment }]);
    f.reads.set(`/environments/${spec.environment}`, environment);
    f.reads.set(`/environments/${spec.environment}/deployment_protection_rules`, {
      total_count: 1,
      custom_deployment_protection_rules: [
        { id: spec.ruleId, enabled: true, app: { id: 6021221, slug: "haide-factory-quota" } },
      ],
    });
    f.pages.set(`/deployments?sha=${head}&environment=${spec.environment}&per_page=100`, [
      deployment,
    ]);
    f.pages.set(`/deployments?sha=${merge}&environment=${spec.environment}&per_page=100`, []);
    f.pages.set(`/deployments/${deployment.id}/statuses?per_page=100`, [
      {
        id: job.id + 200,
        state: "waiting",
        deployment_url: deployment.url,
        environment: spec.environment,
        creator: owner,
        performed_via_github_app: null,
        log_url: jobUrl,
        target_url: jobUrl,
        created_at: eventTime,
        updated_at: eventTime,
      },
    ]);
  }

  const state = { ...emptyV3(), stopped: false };
  const files = new Map([["state.json", JSON.stringify(state)]]);
  let refNumber = 1;
  const ref = () => String(refNumber).padStart(40, "0");
  const notFound = () => Object.assign(Error("Missing fixture evidence"), { status: 404 });
  const store = {
    now: Date.now,
    async read() {
      return { state, ref: ref(), legacy: false };
    },
    async readJson(file, expected, digest) {
      assert.equal(expected, ref());
      const content = files.get(file);
      if (content === undefined) throw notFound();
      if (digest) assert.equal(hash(content), digest);
      return JSON.parse(content);
    },
    async save(unchanged, updates, expected, { beforeRef } = {}) {
      assert.equal(unchanged, state);
      assert.equal(expected, ref());
      await beforeRef?.();
      for (const [file, content] of Object.entries(updates)) files.set(file, content);
      refNumber++;
      return ref();
    },
  };
  const api = {
    readPage: f.api.readPage,
    async request(method, endpoint) {
      assert.equal(method, "GET");
      if (endpoint === ROOT + "/git/ref/heads/factory/state") return { object: { sha: ref() } };
      const location = endpoint.slice(ROOT.length);
      const ledgerFile = /^\/contents\/(.+)\?ref=([0-9]{40})$/.exec(location);
      if (ledgerFile) {
        assert.equal(ledgerFile[2], ref());
        const content = files.get(ledgerFile[1]);
        if (content === undefined) throw notFound();
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(content).toString("base64"),
        };
      }
      if (!f.reads.has(location)) throw notFound();
      return f.api.request(method, endpoint);
    },
  };
  return { f, review, files, api, store };
}

module.exports = { provider, controls, reviewRunId, verifyRunId, pull, reviewId };
