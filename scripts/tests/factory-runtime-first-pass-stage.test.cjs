const test = require("node:test");
const assert = require("node:assert/strict");
const from = (name) => require("../factory/" + name + ".cjs");
const c = from("lifecycle-contract"),
  meter = from("metered-completion-contract");
const r = from("resource-policy"),
  ordinary = from("ordinary-admission");
const stage = from("stage-dispatch-contract").STAGE_WORKFLOW;
const proof = Object.freeze({ testFixture: true });
const controller = "a".repeat(40),
  candidate = "b".repeat(40);
const make = (lookup) =>
  from("pilot-stage").createPilotStageScope({
    contract: c,
    resources: r,
    meter,
    ordinary,
    stageWorkflow: stage,
    ordinaryWorker: from("stage-ticket-code").ordinaryWorker,
    installedPilotCapability: lookup ?? ((role, scope) =>
      ["code", "review"].includes(role) && [123, 373].includes(scope.issue) ? proof : null),
  });
function fixture(phase, checkpoint, issue = 123) {
  const profile = r.selectProfile("ticket").profile;
  const sourceKey = "issue:" + issue,
    id = "lc-" + c.hash(sourceKey);
  const lifecycle = {
    kind: "ticket",
    id,
    issue,
    sourceKey,
    phase,
    status: "queued",
    criteriaHash: "c".repeat(64),
    policyId: c.hash(profile),
    head: phase === "code" ? controller : candidate,
    runnerBudget: { profile, grants: {} },
  };
  const state = {
    stopped: false,
    activeTickets: {},
    sources: { [sourceKey]: id },
    stageIntent: null,
    meteredCompletion: null,
    mutations: { ["ordinary-admit:" + c.hash(sourceKey)]: {} },
  };
  const grantId = "pickup:" + "d".repeat(64);
  const identity = {
    workflowPath: stage,
    workflowSha: controller,
    head: lifecycle.head,
    requestKey: grantId,
  };
  const grant = {
    identity,
    phase,
    status: "reserved",
    run: null,
    runnerMs: r.stageRunnerMs(lifecycle, phase),
  };
  const env = {
    FACTORY_ORDINARY_PILOT_ISSUE: String(issue),
    FACTORY_ORDINARY_PICKUP_ENABLED: "false",
    FACTORY_LIFECYCLE_MODE: "runner-time",
    FACTORY_ENABLED: "true",
    FACTORY_AUTOMATION_ENABLED: "true",
  };
  if (checkpoint !== "preview") {
    lifecycle.runnerBudget.grants[grantId] = grant;
    const companion = meter.companionId(grantId);
    state.meteredCompletion = {
      lifecycleId: id,
      stageGrantId: grantId,
      grantId: companion,
    };
    lifecycle.runnerBudget.grants[companion] = {
      phase: "completion",
      status: "reserved",
      identity: meter.receiverIdentity(identity),
      runnerMs: r.stageRunnerMs(lifecycle, "completion"),
    };
    state.stageIntent = { lifecycleId: id, grantId, phase };
    if (checkpoint === "bound") {
      state.stageIntent = null;
      lifecycle.status = "running";
      grant.run = { ...identity, runId: "12345", runAttempt: 1 };
      state.activeTickets[id] = {
        lifecycleId: id,
        grantId,
        runId: "12345",
        runAttempt: 1,
      };
    }
  }
  return {
    env,
    state,
    lifecycle,
    grant,
    checkpoint,
    controllerSha: controller,
    now: 1,
  };
}
test("first pass selects the unique scoped authority at preview, reservation and bound attempt for each phase", () => {
  const select = make();
  for (const phase of ["code", "review"])
    for (const point of ["preview", "armed", "bound"])
      assert.equal(select(fixture(phase, point)), proof);
});
test("wide activation, changed owner, quota, earlier same-phase grant, altered binding or companion each hold", () => {
  const select = make();
  for (const change of [
    (x) => (x.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true"),
    (x) => (x.env.FACTORY_ORDINARY_PILOT_ISSUE = "124"),
    (x) => (x.state.stopped = true),
    (x) => (x.state.providerBlocks = { owner: { resetAt: null } }),
    (x) => (x.state.activeTickets.extra = {}),
    (x) => (x.state.mutations = {}),
    (x) =>
      (x.lifecycle.runnerBudget.grants.predecessor = {
        phase: "code",
        status: "unsent",
      }),
    (x) => (x.grant.run.runAttempt = 2),
    (x) => (x.state.meteredCompletion = null),
    (x) => (x.controllerSha = candidate),
    (x) => (x.lifecycle.criteriaHash = "bad"),
    (x) => (x.state.activeTickets[x.lifecycle.id].grantId = "other"),
  ]) {
    const input = fixture("code", "bound");
    change(input);
    assert.equal(select(input), null);
  }
});
test("the store deletes a released companion index before the next stage preview", () => {
  const input = fixture("review", "preview");
  delete input.state.meteredCompletion;
  assert.equal(make()(input), proof);
});

function exerciseInput(phase, point, number = 418) {
  const x = fixture(phase, point, number);
  x.env = {
    "FACTORY_ORDINARY_PILOT_ISSUE": String(number),
    "FACTORY_ORDINARY_PICKUP_ENABLED": "false",
    "FACTORY_LIFECYCLE_MODE": "runner-time",
    "FACTORY_ENABLED": "true",
    "FACTORY_AUTOMATION_ENABLED": "true",
    "FACTORY_AUTOMERGE_ENABLED": "false",
    "FACTORY_EVENT_PICKUP_ENABLED": "false",
    "FACTORY_DISCOVERY_ENABLED": "false",
    "FACTORY_DEPLOYMENT_HOLD": "true",
    "FACTORY_MAX_CONCURRENT_TICKETS": "1"
  };
  x.lifecycle.criteriaHash = from("qualification-exercise").forIssue(number).criteriaHash;
  x.lifecycle.runnerBudget.claudeUsageCapMicroUsd = 1500000;
  x.grant.claudeUsageMicroUsd = phase === "code" ? 1200000 : 610000;
  if (phase === "review")
    x.lifecycle.runnerBudget.grants.prior = { phase: "code", status: "settled", claudeUsageMicroUsd: 1200000 };
  return x;
}

for (const n of [418, 443]) test("the single checkpoint exercise selects only its bounded stage for #" + n, () => {
  const q = from("qualification-exercise").forIssue(n);
  const cap = { scope: { issue: q.issue, exercise: q.exercise, criteriaHash: q.criteriaHash, policyId: q.policyId } };
  const lookup = make(() => cap);
  for (const phase of ["code", "review"]) {
    for (const point of ["preview", "armed", "bound"]) {
      const exercise = exerciseInput(phase, point, n);
      assert.equal(lookup(exercise), cap, phase + " " + point);
      assert.equal(lookup(exerciseInput(phase, point, n === 443 ? 418 : 443)), null);
      for (const change of [
        x => x.env.FACTORY_AUTOMERGE_ENABLED = "true",
        x => x.env.FACTORY_DISCOVERY_ENABLED = "true",
        x => x.env.FACTORY_MAX_CONCURRENT_TICKETS = "2",
        x => x.env.FACTORY_DEPLOYMENT_HOLD = "false",
        x => x.lifecycle.runnerBudget.claudeUsageCapMicroUsd++,
        x => x.lifecycle.criteriaHash = "2".repeat(64),
        x => x.grant.claudeUsageMicroUsd = phase === "code" ? 1199999 : 299999,
        x => x.lifecycle.runnerBudget.grants.reused = { phase, status: "settled" },
      ]) {
        const input = structuredClone(exercise);
        change(input);
        assert.equal(lookup(input), null, String(change));
      }
      assert.equal(make(() => proof)(exercise), null);
    }
  }
  assert.equal(lookup(fixture("code", "bound")), null);
});

for (const attempt of [2, 3, 4])
test("#418 recovery checks charged predecessors and cap at every boundary, attempt " + attempt, () => {
  const formatted = attempt === 4, submission = attempt >= 3;
  const q = from("qualification-exercise");
  const cap = { scope: { issue: q.issue, exercise: formatted ? q.formatted : submission ? q.submission : q.recovery, criteriaHash: q.criteriaHash, policyId: q.policyId } };
  const lookup = make(() => cap);
  for (const phase of ["code", "review"]) {
    for (const point of ["preview", "armed", "bound"]) {
      const exercise = exerciseInput(phase, point);
      const grants = exercise.lifecycle.runnerBudget.grants;
      exercise.state.mutations[q.rebaseId] = {
        operation: "update", lifecycleId: q.lifecycleId, path: "mutations/" + c.hash(q.rebaseId) + ".json",
        digest: c.hash("original replay"),
      };
      if (formatted) {
        const { ticket, snapshot } = require("./helpers/qualification-publication.cjs")();
        Object.assign(exercise.state.mutations, snapshot.state.mutations);
        exercise.state.mutations[q.publicationRebaseId] = {
          operation: "update", lifecycleId: q.lifecycleId, path: "mutations/" + c.hash(q.publicationRebaseId) + ".json",
          digest: c.hash("publication replay"),
        };
        exercise.state.nativeCI = snapshot.state.nativeCI;
        Object.assign(grants, ticket.runnerBudget.grants);
      } else if (submission) {
        const { ticket, snapshot } = require("./helpers/qualification-retry.cjs")();
        Object.assign(exercise.state.mutations, snapshot.state.mutations);
        exercise.state.mutations[q.submissionRebaseId] = {
          operation: "update", lifecycleId: q.lifecycleId, path: "mutations/" + c.hash(q.submissionRebaseId) + ".json",
          digest: c.hash("latest replay"),
        };
        Object.assign(grants, ticket.runnerBudget.grants);
      } else Object.assign(grants, require("./helpers/qualification-hold.cjs")().runnerBudget.grants);
      (phase === "code" ? exercise.grant : grants.prior).claudeUsageMicroUsd = formatted ? 1045339 : submission ? 1156474 : 1178220;
      assert.equal(lookup(exercise), cap, phase + " " + point);
      for (const change of [
        ...(formatted ? [
          x => delete x.state.mutations[q.publicationRebaseId],
          x => x.state.mutations[q.submissionRebaseId].path += ".old",
          x => delete x.lifecycle.runnerBudget.grants[q.thirdGrant],
          x => x.state.nativeCI = {},
        ] : []),
        ...(submission ? [
          x => delete x.state.mutations[q.submissionRebaseId],
          x => delete x.lifecycle.runnerBudget.grants[q.secondGrant],
          x => x.state.mutations[q.rebaseId].digest = c.hash("wrong"),
        ] : []),
        x => delete x.state.mutations[q.rebaseId],
        x => x.state.mutations[q.rebaseId].lifecycleId = "other",
        x => x.state.mutations[q.rebaseId].path += ".old",
        x => x.env.FACTORY_ORDINARY_PICKUP_ENABLED = "true",
        x => x.state.stopped = true,
        x => delete x.lifecycle.runnerBudget.grants[q.priorGrant],
        x => x.lifecycle.runnerBudget.grants[q.priorGrant].status = "overrun",
        x => x.lifecycle.runnerBudget.grants.duplicate = { phase: "code", status: "settled" },
        x => x.grant.claudeUsageMicroUsd = phase === "code" ? 1200000 : 299999,
      ]) {
        const input = structuredClone(exercise);
        change(input);
        assert.equal(lookup(input), null, String(change));
      }
      assert.equal(make(() => ({ scope: { ...cap.scope, exercise: q.exercise } }))(exercise), null);
    }
  }
});

test("checkpoint pickup is bound to the exact protected selector, tick and ticket", async () => {
  const q = from("qualification-exercise");
  const { env, lifecycle } = exerciseInput("code", "preview");
  const tick = Date.parse("2026-01-03T00:00:00.000Z");
  const witness = q.witness(env, tick, tick + 10);
  assert.match(witness.selectorDigest, c.DIGEST);
  assert.equal(q.witness(env, tick, Date.parse(witness.expiresAt)), null);
  const read = async key => env[key] ?? "";
  assert.ok(q.controls(await q.readControls(read)));
  for (const [k,v] of Object.entries(env)) {
    const changed = { ...env, [k]: v === "true" ? "false" : "true" };
    assert.equal(q.witness(changed, tick, tick + 10), null);
    assert.equal(q.controls(await q.readControls(async key => changed[key] ?? "")), false);
  }
  for (const key of ["FACTORY_FUNCTIONAL_DISCOVERY_QUALIFICATION", "FACTORY_FUNCTIONAL_DISCOVERY_ENABLED",
    "FACTORY_OBSERVATION_TRIAL_POLICY", "FACTORY_EXTERNAL_PICKUP_ENABLED"]) {
    assert.equal(q.controls({ ...env, [key]: "true" }), false);
  }
  assert.equal(q.canClaim(lifecycle), true);
  assert.equal(q.canClaim({ ...lifecycle, phase: "merge" }), false);
  assert.equal(q.canClaim({ ...lifecycle, issue: 373 }), false);
  assert.equal(q.canClaim({ ...lifecycle, policyId: "c".repeat(64) }), false);
  assert.equal(q.canClaim({ ...lifecycle, phase: "review" }), false);
  const armed = exerciseInput("code", "armed");
  assert.equal(q.canClaim(armed.lifecycle), false);
  assert.equal(q.canClaim(armed.lifecycle, armed.grant.identity.requestKey), true);
});

function manualFixture(phase, point) {
  const x = fixture(phase, point, 373);
  Object.assign(x.env, {
    FACTORY_AUTOMATION_ENABLED: "false",
    FACTORY_AUTOMERGE_ENABLED: "false",
    FACTORY_EVENT_PICKUP_ENABLED: "false",
    FACTORY_DISCOVERY_ENABLED: "false",
    FACTORY_DEPLOYMENT_HOLD: "true",
    FACTORY_MAX_CONCURRENT_TICKETS: "1",
  });
  const { REBASE_ID } = from("manual-v3-pilot");
  x.state.mutations[REBASE_ID] = {
    lifecycleId: x.lifecycle.id, operation: "update", digest: "d".repeat(64),
    path: "mutations/" + c.hash(REBASE_ID) + ".json",
  };
  return x;
}

test("the paused manual pilot accepts one bound code or review stage of #373", () => {
  for (const phase of ["code", "review"])
    for (const point of ["preview", "armed", "bound"])
      assert.equal(make()(manualFixture(phase, point)), proof);
});

test("the manual pilot holds replay, other work, changes in flags and a missing protected rebind", () => {
  for (const phase of ["code", "review"])
    for (const change of [
      (x) => { x.lifecycle.runnerBudget.grants.prior = { phase, status: "settled" }; },
      (x) => { x.env.FACTORY_ORDINARY_PILOT_ISSUE = "374"; },
      (x) => { x.env.FACTORY_EVENT_PICKUP_ENABLED = "true"; },
      (x) => { x.env.FACTORY_AUTOMERGE_ENABLED = "true"; },
      (x) => { x.env.FACTORY_MAX_CONCURRENT_TICKETS = "2"; },
      (x) => { delete x.state.mutations[from("manual-v3-pilot").REBASE_ID]; },
    ]) {
      const fixture = manualFixture(phase, "bound");
      change(fixture);
      assert.equal(make()(fixture), null);
    }
});

test("the paused manual scope has a single restricted supervision window", () => {
  const { PICKUP_WINDOW_MS } = from("wake-contract");
  const { manualPilotWitness } = from("stage-pickup");
  const tick = PICKUP_WINDOW_MS * 10;
  const { env } = manualFixture("code", "preview");
  assert.deepEqual(manualPilotWitness(env, tick, tick), {
    selectorDigest: c.hash("manual-v3-pilot:373"),
    expiresAt: new Date(tick + PICKUP_WINDOW_MS).toISOString(),
  });
  assert.equal(manualPilotWitness(env, tick, tick + PICKUP_WINDOW_MS), null);
  assert.equal(manualPilotWitness({ ...env, FACTORY_AUTOMATION_ENABLED: "true" }, tick, tick), null);
});

function stoppedRetry(point) {
  const x = fixture("review", point);
  x.lifecycle.reason = "STOPPED_REVIEW_RETRY";
  const old = "pickup:" + "1".repeat(64);
  const receiptDigest = "2".repeat(64);
  const request =
    "review-retry:" +
    c.hash([
      x.lifecycle.id,
      x.lifecycle.criteriaHash,
      x.lifecycle.policyId,
      x.lifecycle.head,
      controller,
      old,
    ]);
  const nextId = "pickup:" + c.hash([request, receiptDigest]);
  x.state.mutations[request] = {
    lifecycleId: x.lifecycle.id,
    operation: "update",
    digest: receiptDigest,
    path: "mutations/" + c.hash(request) + ".json",
  };
  x.lifecycle.runnerBudget.grants[old] = {
    phase: "review",
    status: "settled",
    tokenCoverage: "none",
    terminalDigest: "3".repeat(64),
    identity: { workflowSha: controller, head: x.lifecycle.head },
    run: { runId: "1234", runAttempt: 1 },
  };
  const existing = x.grant.identity.requestKey;
  x.grant.identity.requestKey = nextId;
  x.lifecycle.normalReviewGrantId = point === "preview" ? old : nextId;
  if (point !== "preview") {
    const grants = x.lifecycle.runnerBudget.grants;
    delete grants[existing];
    delete grants[meter.companionId(existing)];
    grants[nextId] = x.grant;
    const grantId = meter.companionId(nextId);
    grants[grantId] = {
      phase: "completion",
      status: "reserved",
      identity: meter.receiverIdentity(x.grant.identity),
      runnerMs: r.stageRunnerMs(x.lifecycle, "completion"),
    };
    x.state.meteredCompletion = { grantId, lifecycleId: x.lifecycle.id, stageGrantId: nextId };
    if (point === "armed") x.state.stageIntent.grantId = nextId;
    if (point === "bound") {
      x.grant.run.requestKey = nextId;
      x.state.activeTickets[x.lifecycle.id].grantId = nextId;
    }
  }
  return { x, old, request, nextId };
}

test("an exact durable stopped-review authorization permits one bound successor", () => {
  for (const point of ["preview", "armed", "bound"])
    assert.equal(make()(stoppedRetry(point).x), proof, point);
});

test("stopped-review authorization cannot be reused or borrowed for a different source or grant", () => {
  for (const change of [
    ({ x, request }) => delete x.state.mutations[request],
    ({ x, request }) => {
      x.state.mutations[request].digest = "4".repeat(64);
    },
    ({ x, request }) => {
      x.state.mutations[request].lifecycleId = "lc-" + "0".repeat(64);
    },
    ({ x }) => {
      x.lifecycle.head = "5".repeat(40);
      x.grant.identity.head = x.lifecycle.head;
    },
    ({ x, old }) => {
      x.lifecycle.runnerBudget.grants[old].tokenCoverage = "complete";
    },
    ({ x }) => {
      x.grant.identity.requestKey = "pickup:" + "6".repeat(64);
    },
    ({ x, nextId }) => {
      x.lifecycle.normalReviewGrantId = nextId;
      x.lifecycle.runnerBudget.grants[nextId] = { phase: "review", status: "settled" };
    },
  ]) {
    const input = stoppedRetry("preview");
    change(input);
    assert.equal(make()(input.x), null);
  }
});

test("a protected stop before dispatch carries the same retry forward without reusing its grant", () => {
  const { x, nextId } = stoppedRetry("preview");
  x.lifecycle.normalReviewGrantId = nextId;
  x.lifecycle.runnerBudget.grants[nextId] = {
    ...x.grant,
    identity: { ...x.grant.identity },
    status: "unsent",
    unsentReason: "OWNER_STOP",
  };
  const mutation = "stage-unsent:" + c.hash([x.lifecycle.id, nextId]);
  const digest = "f".repeat(64);
  x.state.mutations[mutation] = {
    lifecycleId: x.lifecycle.id,
    operation: "update",
    digest,
    path: "mutations/" + c.hash(mutation) + ".json",
  };
  x.grant.identity.requestKey = "pickup:" + c.hash([nextId, digest]);
  assert.equal(make()(x), proof);
  x.lifecycle.runnerBudget.grants[nextId].unsentReason = "SOURCE_EVIDENCE_CHANGED";
  assert.equal(make()(x), null);
  x.lifecycle.runnerBudget.grants[nextId].unsentReason = "OWNER_STOP";
  delete x.state.mutations[mutation];
  assert.equal(make()(x), null);
});

function stoppedCodeContinuation(checkpoint) {
  const input = fixture("code", checkpoint);
  const { lifecycle, state } = input;
  const priorHead = "3".repeat(40);
  const stageGrantId = "pickup:" + "4".repeat(64);
  const priorIdentity = {
    workflowPath: stage,
    workflowSha: priorHead,
    head: priorHead,
    requestKey: stageGrantId,
  };
  const completionIdentity = meter.receiverIdentity(priorIdentity);
  function settled(phase, identity, runId, terminalDigest, actualRunnerMs) {
    return {
      phase,
      identity,
      status: "settled",
      run: { ...identity, runId, runAttempt: 1 },
      terminalDigest,
      actualRunnerMs,
    };
  }
  const permit = {
    priorHead,
    stageGrantId,
    stageRunId: "1501",
    stageActualMs: 602999,
    stageTerminalDigest: "5".repeat(64),
    completionRunId: "1502",
    completionActualMs: 25999,
    completionTerminalDigest: "6".repeat(64),
    stopReceiptDigest: "7".repeat(64),
  };
  lifecycle.reason = "OWNER_STOP";
  lifecycle.runnerBudget.grants[stageGrantId] = settled(
    "code",
    priorIdentity,
    permit.stageRunId,
    permit.stageTerminalDigest,
    602999
  );
  lifecycle.runnerBudget.grants[completionIdentity.requestKey] = settled(
    "completion",
    completionIdentity,
    permit.completionRunId,
    permit.completionTerminalDigest,
    25999
  );
  const stop = "stage-stop:" + c.hash([lifecycle.id, stageGrantId]);
  state.mutations[stop] = {
    lifecycleId: lifecycle.id,
    operation: "update",
    path: "mutations/" + c.hash(stop) + ".json",
    digest: permit.stopReceiptDigest,
  };
  const rebase =
    "pilot-code-rebase:" +
    c.hash([lifecycle.id, permit.priorHead, lifecycle.head, permit.stopReceiptDigest]);
  state.mutations[rebase] = {
    lifecycleId: lifecycle.id,
    operation: "update",
    path: "mutations/" + c.hash(rebase) + ".json",
    digest: "9".repeat(64),
  };
  const capability = { scope: { codeContinuation: permit } };
  const select = from("pilot-stage").createPilotStageScope({
    contract: c,
    resources: r,
    meter,
    ordinary,
    stageWorkflow: stage,
    ordinaryWorker: from("stage-ticket-code").ordinaryWorker,
    installedPilotCapability: () => capability,
  });
  return { input, select, capability, permit, stop, rebase };
}

test("a registered historical code failure permits a new first-attempt runner pair", () => {
  for (const point of ["preview", "armed", "bound"]) {
    const { input, select, capability } = stoppedCodeContinuation(point);
    assert.equal(select(input), capability, point);
  }
});

test("a code continuation holds on altered terminal charges, an altered Stop receipt, publication, or another code grant", () => {
  for (const change of [
    ({ input, permit }) => {
      input.lifecycle.runnerBudget.grants[permit.stageGrantId].actualRunnerMs--;
    },
    ({ input, permit }) => {
      input.lifecycle.runnerBudget.grants[permit.stageGrantId].run.runAttempt = 2;
    },
    ({ input, permit }) => {
      input.lifecycle.runnerBudget.grants[meter.companionId(permit.stageGrantId)].terminalDigest =
        "8".repeat(64);
    },
    ({ input, stop }) => {
      input.state.mutations[stop].digest = "9".repeat(64);
    },
    ({ input, permit }) => {
      input.state.nativeCI = {
        old: { lifecycleId: input.lifecycle.id, publication: { grantId: permit.stageGrantId } },
      };
    },
    ({ input }) => {
      input.lifecycle.runnerBudget.grants.extra = { phase: "code", status: "unsent" };
    },
    ({ input, rebase }) => {
      delete input.state.mutations[rebase];
    },
    ({ capability }) => {
      delete capability.scope.codeContinuation;
    },
  ]) {
    const setup = stoppedCodeContinuation("preview");
    change(setup);
    assert.equal(setup.select(setup.input), null);
  }
});

test("held code authorizes precisely the reserved continuation at preview, armed and bound", () => {
  const { codeRebaseId, heldCodeQueuedReason } = from("pilot-runtime-scope");
  const { heldCodeReceiptIds } = from("pilot-stage");
  for (const point of ["preview", "armed", "bound"]) {
    const { input, select, capability, permit, stop, rebase } = stoppedCodeContinuation(point);
    const { lifecycle, state, grant } = input;
    const grants = lifecycle.runnerBudget.grants;
    const prior = "pickup:" + "1".repeat(64);
    const priorIdentity = { workflowPath: stage, workflowSha: "2".repeat(40), head: "2".repeat(40), requestKey: prior };
    grants[prior] = { phase: "code", status: "settled", identity: priorIdentity,
      run: { ...priorIdentity, runId: "21", runAttempt: 1 }, actualRunnerMs: 16, terminalDigest: "3".repeat(64) };
    const originalSuccessor = grant.identity.requestKey;
    const originalCompanion = meter.companionId(originalSuccessor);
    const { [originalSuccessor]: current, [originalCompanion]: receiver, ...history } = grants;
    lifecycle.reason = heldCodeQueuedReason;
    lifecycle.consumed = { runnerMs: 1316993 };
    delete permit.stopReceiptDigest;
    Object.assign(permit, { kind: "held-outcome", historyDigest: c.hash(history), consumedRunnerMs: 1316993,
      stageReleaseDigest: "4".repeat(64), completionSettleDigest: "5".repeat(64) });
    const receipts = heldCodeReceiptIds(permit.stageGrantId);
    const newRebase = codeRebaseId(lifecycle.id, controller, permit);
    delete state.mutations[stop];
    delete state.mutations[rebase];
    for (const [id, digest] of [[receipts.release, permit.stageReleaseDigest],
      [receipts.completion, permit.completionSettleDigest], [newRebase, "6".repeat(64)]]) {
      state.mutations[id] = { lifecycleId: lifecycle.id, operation: "update",
        path: "mutations/" + c.hash(id) + ".json", digest };
    }
    const successor = "pickup:" + c.hash([newRebase, state.mutations[newRebase].digest]);
    grant.identity.requestKey = successor;
    if (grant.run) grant.run.requestKey = successor;
    if (current) {
      delete grants[originalSuccessor];
      delete grants[originalCompanion];
      grants[successor] = current;
      const identity = meter.receiverIdentity(grant.identity);
      grants[identity.requestKey] = { ...receiver, identity };
      state.meteredCompletion.stageGrantId = successor;
      state.meteredCompletion.grantId = identity.requestKey;
      if (state.stageIntent) state.stageIntent.grantId = successor;
      if (state.activeTickets[lifecycle.id]) state.activeTickets[lifecycle.id].grantId = successor;
    }
    assert.equal(select(input), capability, point);
    grants.additional = { status: "settled", phase: "code" };
    assert.equal(select(input), null, point + " rejects an extra runner");
  }
});

test("the verified #483 correction re-enters coding once through all three stage checks", (t) => {
  const profiles = from("qualification-exercise"), q = profiles.bounds;
  const cap = { scope: { issue: q.issue, exercise: q.correction, criteriaHash: q.criteriaHash, policyId: q.policyId } };
  const lookup = make(() => cap);
  // Isolate phase dispatch from the private receipts for the six archived grants.
  const original = profiles.forIssue;
  t.mock.method(profiles, "forIssue", issue => issue === q.issue ? {
    ...q,
    recoveryMatches: (state, lifecycle, scope) => state.validArchive && scope.exercise === q.correction,
    canClaim: (lifecycle, key) => Object.entries(lifecycle.runnerBudget.grants)
      .every(([id, grant]) => id === key || grant.phase !== "code" || id === "archived"),
  } : original(issue));
  for (const point of ["preview", "armed", "bound"]) {
    const input = exerciseInput("code", point, q.issue);
    input.state.validArchive = true;
    input.lifecycle.runnerBudget.grants.archived = { phase: "code", status: "settled" };
    input.grant.claudeUsageMicroUsd = 935104;
    assert.equal(lookup(input), cap, point);
    for (const change of [
      x => delete x.lifecycle.runnerBudget.grants.archived,
      x => x.lifecycle.runnerBudget.grants.extra = { phase: "code", status: "settled" },
      x => x.state.validArchive = false,
      x => x.grant.claudeUsageMicroUsd++,
      x => x.env.FACTORY_MAX_CONCURRENT_TICKETS = "2",
      x => x.state.stopped = true,
    ]) {
      const bad = structuredClone(input);
      change(bad);
      assert.equal(lookup(bad), null, point);
    }
  }
});
