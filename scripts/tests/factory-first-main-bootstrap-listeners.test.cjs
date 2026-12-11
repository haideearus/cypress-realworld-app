const assert = require("node:assert/strict");
const { readdirSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { runInNewContext } = require("node:vm");
const { test } = require("node:test");
const yaml = require("js-yaml");

const workflowDirectory = resolve(__dirname, "../../.github/workflows");
const load = (name) => yaml.load(readFileSync(resolve(workflowDirectory, name), "utf8"));
const repo = "haideearus/cypress-realworld-app";
const priorMain = "fcca996cafa06f5bc2876f348b7742877c98eb26";
const landed = "c".repeat(40);
const owner = { id: 101267861, login: "haideearus", type: "User" };
const title = "Factory CI / first-main V3 bootstrap from fcca996";
const listeners = {
  "factory-activity.yml": "observe",
  "factory-ci-admission.yml": "reconcile",
  "factory-dependencies.yml": "refresh_after_main_ci",
  "factory-dependency-alerts.yml": "repair",
  "factory-deploy.yml": "prepare",
  "factory-discovery-intake.yml": "select",
  "factory-discovery.yml": "select",
  "factory-features.yml": "select",
  "factory-functional-discovery.yml": "browser",
  "factory-wake.yml": "wake",
};

function evaluate(expression, github, inputs = {}) {
  assert.match(expression, /^\$\{\{[\s\S]+\}\}$/);
  return runInNewContext(expression.slice(3, -2), {
    github,
    inputs,
    vars: {
      FACTORY_ACTIVITY_LOG_ENABLED: 'true', FACTORY_EVENT_PICKUP_ENABLED: 'true',
      FACTORY_ENABLED: 'true', FACTORY_AUTOMATION_ENABLED: 'true', FACTORY_FEATURE_MODE: 'live',
      FACTORY_DISCOVERY_ENABLED: 'true', FACTORY_FUNCTIONAL_DISCOVERY_ENABLED: 'true',
      FACTORY_DEPENDENCY_ALERT_REPAIR_ENABLED: 'true',
    },
    format: (label, value) => label.replace("{0}", value),
    contains: (label, needle) => String(label).toLowerCase().includes(needle.toLowerCase()),
    startsWith: (label, prefix) => String(label).toLowerCase().startsWith(prefix.toLowerCase()),
    toJSON: JSON.stringify,
  });
}

function sourceEvent(eventName = "push") {
  return {
    repository: repo, repository_id: "1453935262", event_name: eventName,
    ref: "refs/heads/main", ref_name: "main", sha: landed,
    actor: owner.login, actor_id: String(owner.id), triggering_actor: owner.login, run_attempt: 1,
    event: {
      before: priorMain,
      after: landed,
      repository: { id: 1453935262, private: false },
      pull_request: {},
      head_commit: { message: "Stage P12 disabled queue trial [factory-bootstrap-ci]" },
    },
  };
}

function listenerEvent() {
  const repository = { id: 1453935262, full_name: repo, private: false };
  return {
    repository: repo, repository_id: "1453935262", event_name: "workflow_run",
    ref: "refs/heads/main", run_attempt: 1,
    event: {
      repository,
      workflow_run: {
        workflow_id: 414781558, event: "push", head_branch: "main", repository,
        head_repository: structuredClone(repository), actor: { ...owner },
        display_title: title, run_attempt: 1, conclusion: "success",
      },
    },
  };
}

test("Factory CI emits the bootstrap title only for the pinned marked owner push", () => {
  const flow = load("factory-ci.yml");
  assert.equal(flow.name, "Factory CI");
  assert.equal(evaluate(flow["run-name"], sourceEvent()), title);
  const replay = sourceEvent();
  replay.run_attempt = 2;
  replay.triggering_actor = "different-user";
  assert.equal(evaluate(flow["run-name"], replay), title);
  for (const change of [
    (x) => { x.event.before = "1".repeat(40); },
    (x) => { x.event.after = "1".repeat(40); },
    (x) => { x.event.head_commit.message = "Ordinary release"; },
    (x) => { x.actor = "haideearus-software-factory[bot]"; },
    (x) => { x.actor_id = "356310548"; },
    (x) => { x.triggering_actor = "different-user"; },
    (x) => { x.repository_id = "3"; },
    (x) => { x.event.repository.private = true; },
    (x) => { x.event_name = "workflow_dispatch"; },
    (x) => { x.ref = "refs/heads/another"; },
    (x) => { x.run_attempt = 0; },
  ]) {
    const event = sourceEvent();
    change(event);
    assert.equal(evaluate(flow["run-name"], event), "Factory CI / main");
  }
});

test("each Factory CI subscriber guards its first runner before allocation", () => {
  const subscribing = readdirSync(workflowDirectory).filter((name) =>
    /\.ya?ml$/.test(name) && load(name).on?.workflow_run?.workflows?.includes("Factory CI")
  );
  assert.deepEqual(subscribing.sort(), Object.keys(listeners).sort());
  for (const [file, job] of Object.entries(listeners)) {
    const expression = load(file).jobs[job].if;
    const leadingGates = {
      "factory-deploy.yml": /^((?:\$\{\{)\s*)vars\.FACTORY_DEPLOYMENT_HOLD != 'true'\s*&&\s*/,
      "factory-functional-discovery.yml": /^((?:\$\{\{)\s*)vars\.FACTORY_LIFECYCLE_MODE != 'runner-time'\s*&&\s*/,
    };
    const gate = leadingGates[file];
    if (gate) assert.match(expression, gate);
    const scheduler = gate ? expression.replace(gate, "$1") : expression;
    const match = scheduler.match(/^\$\{\{\s*(!\(github\.event_name == 'workflow_run'[^()]+\))\s*&&/);
    assert.ok(match, file + " lacks its scheduler guard");
    const guard = "${{ " + match[1] + " }}";
    assert.equal(evaluate(guard, listenerEvent()), false, file);
    const replay = listenerEvent();
    replay.event.workflow_run.run_attempt = 2;
    replay.event.workflow_run.conclusion = "cancelled";
    assert.equal(evaluate(guard, replay), false, file + " must keep bootstrap reruns runnerless");
    for (const change of [
      (x) => { x.event_name = "workflow_dispatch"; },
      (x) => { x.event.workflow_run.workflow_id = 1; },
      (x) => { x.event.workflow_run.repository.id = 99; },
      (x) => { x.event.workflow_run.head_repository.id = 99; },
      (x) => { x.event.workflow_run.actor.id = 356310548; },
      (x) => { x.event.workflow_run.actor.login = "another"; },
      (x) => { x.event.workflow_run.actor.type = "Bot"; },
      (x) => { x.event.workflow_run.event = "pull_request"; },
      (x) => { x.event.workflow_run.head_branch = "another"; },
      (x) => { x.event.workflow_run.display_title = "Factory CI / main"; },
      (x) => { x.event.workflow_run.run_attempt = 0; },
    ]) {
      const event = listenerEvent();
      event.event.workflow_run.repository = structuredClone(event.event.workflow_run.repository);
      change(event);
      assert.equal(evaluate(guard, event), true, file + " must keep ordinary events");
    }
  }
});

test("bootstrap cannot start production prepare and the explicit deploy dispatch remains eligible", () => {
  const flow = load("factory-deploy.yml");
  assert.equal(evaluate(flow.jobs.prepare.if, listenerEvent()), false);
  const manual = listenerEvent();
  manual.event_name = "workflow_dispatch";
  manual.actor = owner.login;
  assert.equal(evaluate(flow.jobs.prepare.if, manual), true);
  const ordinary = listenerEvent();
  ordinary.event.workflow_run.display_title = "Factory CI / main";
  assert.equal(evaluate(flow.jobs.prepare.if, ordinary), true);
  assert.equal(flow.jobs.deploy.environment.name, "production");
  assert.equal(flow.jobs.deploy.needs, "prepare");
});

const relayPrefix = "Factory V3 bootstrap relay from fcca996 / ";
const deployTitle = "Factory V3 bootstrap deployment from fcca996 / CI 123";

test("marked first-main workflows propagate their ancestry and allocate no transitive receiver", () => {
  const first = listenerEvent();
  first.event.workflow_run.id = 123;
  const relays = {
    "factory-dependencies.yml": ["factory-activity.yml", "factory-wake.yml", "factory-dependency-alerts.yml", "factory-features.yml"],
    "factory-deploy.yml": ["factory-activity.yml", "factory-ticket-closure.yml"],
    "factory-discovery.yml": ["factory-activity.yml", "factory-wake.yml", "factory-discovery-intake.yml", "factory-functional-discovery.yml", "factory-features.yml", "factory-dependency-alerts.yml"],
    "factory-discovery-intake.yml": ["factory-activity.yml", "factory-wake.yml"],
    "factory-functional-discovery.yml": ["factory-wake.yml"],
    "factory-ticket-closure.yml": ["factory-features.yml"],
  };
  const eventFrom = (file, displayTitle) => {
    const workflowId = {
      'factory-dependencies.yml': 419081821,
      'factory-deploy.yml': 417660213,
      'factory-discovery.yml': 421725344,
      'factory-discovery-intake.yml': 421847701,
      'factory-functional-discovery.yml': 423770240,
      'factory-ticket-closure.yml': 426691982,
    }[file] || 1;
    const event = listenerEvent();
    Object.assign(event.event.workflow_run, {
      id: 456, path: ".github/workflows/" + file, workflow_id: workflowId,
      event: "workflow_run", display_title: displayTitle, conclusion: "skipped",
    });
    return event;
  };
  for (const [file, receivers] of Object.entries(relays)) {
    const flow = load(file);
    const parent = file === "factory-ticket-closure.yml"
      ? eventFrom("factory-deploy.yml", relayPrefix + "123") : first;
    const runTitle = evaluate(flow["run-name"], parent);
    assert.ok(runTitle.startsWith(relayPrefix), file + " did not mark the relay");
    const skipped = eventFrom(file, runTitle);
    for (const receiver of receivers) {
      const downstream = load(receiver);
      assert.ok(downstream.on.workflow_run.workflows.includes(flow.name), receiver);
      const job = receiver === "factory-ticket-closure.yml" ? "close" : listeners[receiver];
      assert.equal(evaluate(downstream.jobs[job].if, skipped), false, receiver + " allocated after " + file);
    }
  }
  const ordinary = eventFrom("factory-discovery.yml", "Proactive app discovery");
  assert.equal(evaluate(load("factory-activity.yml").jobs.observe.if, ordinary), false);
  ordinary.event.action = "completed";
  assert.equal(evaluate(load("factory-activity.yml").jobs.observe.if, ordinary), true);
  const malformed = eventFrom("unrelated.yml", relayPrefix + "123");
  malformed.event.action = "completed";
  assert.equal(evaluate(load("factory-activity.yml").jobs.observe.if, malformed), true);
});

test("owner-marked release stays human approved and fences its activity and closure chain", () => {
  const flow = load("factory-deploy.yml");
  const manual = listenerEvent();
  manual.event_name = "workflow_dispatch";
  manual.actor = manual.triggering_actor = owner.login;
  manual.actor_id = String(owner.id);
  const inputs = { ci_run_id: "123", bootstrap_release: true };
  assert.equal(evaluate(flow["run-name"], manual, inputs), deployTitle);
  assert.equal(evaluate(flow.jobs.prepare.if, manual, inputs), true);
  assert.equal(flow.jobs.deploy.environment.name, "production");
  assert.equal(evaluate(flow["run-name"], manual, { ci_run_id: "123" }), "Production deployment / CI 123");
  const event = listenerEvent();
  Object.assign(event.event.workflow_run, {
    id: 456, event: "workflow_dispatch", path: ".github/workflows/factory-deploy.yml",
    workflow_id: 417660213, display_title: deployTitle,
  });
  for (const action of ["in_progress", "completed"]) {
    event.event.action = action;
    assert.equal(evaluate(load("factory-activity.yml").jobs.observe.if, event), false);
  }
  const closure = load("factory-ticket-closure.yml");
  assert.equal(evaluate(closure.jobs.close.if, event), false);
  assert.equal(evaluate(closure["run-name"], event), relayPrefix + "456");
});
