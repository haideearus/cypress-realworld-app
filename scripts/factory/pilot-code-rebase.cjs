const c = require("./lifecycle-contract.cjs");
const resource = require("./resource-policy.cjs");
const { ROOT } = require("./github.cjs");
const { ordinaryWorker } = require("./stage-ticket-code.cjs");
const { isAdmitted, ownerIssue } = require("./ordinary-admission.cjs");
const { criteriaHash } = require("./controller.cjs");
const { verifyWeeklyTestedMain } = require("./feature-run.cjs");
const { numericId, publicRepository } = require("./stage-dispatch-contract.cjs");
const { matchesCodeContinuation } = require("./pilot-stage.cjs");
const { CI_WORKFLOW, CI_WORKFLOW_BLOB } = require("./native-ci-index.cjs");

const { codeRebaseId } = require("./pilot-runtime-scope.cjs");
const hold = () => ({ ok: false, reason: "HOLD_PILOT_CODE_REBASE" });
const proofs = new WeakMap();
const same = (left, right) => c.json(left) === c.json(right);

function readPilotCodeRebase(proof, store) {
  const entry = proofs.get(proof);
  return entry?.store === store
    ? { ...entry.data, lifecycle: structuredClone(entry.data.lifecycle) }
    : null;
}

async function preparePilotCodeRebase({ api, store, issue }) {
  if (!Number.isSafeInteger(issue) || issue < 1) return hold();
  try {
    const snapshot = await store.read();
    const { state } = snapshot;
    if (
      snapshot.legacy ||
      !state.stopped ||
      Object.keys(state.activeTickets).length ||
      state.stageIntent ||
      state.meteredCompletion ||
      !isAdmitted(snapshot, issue) ||
      Object.values(state.nativeMerges ?? {}).some(
        ({ releaseSha, resolution }) => !releaseSha && !resolution
      )
    )
      return hold();
    const id = state.sources["issue:" + issue];
    if (id !== "lc-" + c.hash("issue:" + issue)) return hold();
    const { lifecycle } = await store.load(id, snapshot);
    if (
      !ordinaryWorker(lifecycle) ||
      lifecycle.issue !== issue ||
      lifecycle.status !== "queued" ||
      lifecycle.codeCheckpoint ||
      lifecycle.reserved.runnerMs !== 0 ||
      Object.values(lifecycle.runnerBudget.grants).some(({ status }) => status === "overrun")
    )
      return hold();
    const capability = () =>
      require("./runtime-authority.cjs").installedPilotCapability("code", {
        issue,
        criteriaHash: lifecycle.criteriaHash,
        policyId: lifecycle.policyId,
        now: store.now(),
      });
    const registered = capability();
    const permit = registered?.scope.codeContinuation;
    if (
      !permit ||
      lifecycle.head !== permit.priorHead ||
      !matchesCodeContinuation({ state, lifecycle, permit })
    )
      return hold();
    const priorMutation = "stage-stop:" + c.hash([id, permit.stageGrantId]);
    const pointer = state.mutations[priorMutation];
    const receipt = await store.readJson(pointer.path, snapshot.ref, pointer.digest);
    const interruption = receipt?.interruption;
    if (
      receipt?.mutationId !== priorMutation ||
      receipt.operation !== "update" ||
      !same(receipt.lifecycle, lifecycle) ||
      interruption?.reason !== "OWNER_STOP" ||
      interruption.grantId !== permit.stageGrantId ||
      interruption.runId !== permit.stageRunId ||
      interruption.runAttempt !== 1 ||
      interruption.conclusion !== "failure"
    )
      return hold();

    const get = (path) => api.request("GET", ROOT + path);
    const issueCurrent = async () => {
      const [ticket, activity] = await Promise.all([
        get("/issues/" + issue),
        get("/actions/variables/FACTORY_ACTIVITY_ISSUE_NUMBER"),
      ]);
      return (
        ticket?.number === issue &&
        activity?.name === "FACTORY_ACTIVITY_ISSUE_NUMBER" &&
        numericId(activity.value) &&
        ownerIssue(ticket, Number(activity.value)) &&
        criteriaHash(ticket) === lifecycle.criteriaHash
      );
    };
    const main = await get("/branches/main");
    const head = main?.commit?.sha;
    const mainMatches = (branch) =>
      branch?.name === "main" &&
      branch.protected === true &&
      branch.commit?.sha === head &&
      c.stringMatch(c.SHA, head) &&
      head !== permit.priorHead;
    if (!mainMatches(main)) return hold();
    const tested = {
      request(method, path) {
        if (method !== "GET") throw Error("Pilot rebase permits only provider reads");
        return api.request(method, path);
      },
      async pages(path, key) {
        const page = await api.readPage(path);
        if (
          page.link !== null ||
          !Array.isArray(page.value?.[key]) ||
          page.value.total_count !== page.value[key].length
        )
          throw Error("Incomplete protected first-main evidence");
        return page.value[key];
      },
    };
    const [ancestry, testedMain, currentIssue, workflow] = await Promise.all([
      get("/compare/" + permit.priorHead + "..." + head),
      verifyWeeklyTestedMain(tested, head),
      issueCurrent(),
      get("/contents/" + CI_WORKFLOW + "?ref=" + head),
    ]);
    if (
      !currentIssue ||
      workflow?.type !== "file" ||
      workflow.path !== CI_WORKFLOW ||
      workflow.sha !== CI_WORKFLOW_BLOB ||
      ancestry?.status !== "ahead" ||
      !Number.isSafeInteger(ancestry.ahead_by) ||
      ancestry.ahead_by < 1 ||
      ancestry.behind_by !== 0 ||
      ancestry.base_commit?.sha !== permit.priorHead ||
      ancestry.merge_base_commit?.sha !== permit.priorHead ||
      !testedMain.ok ||
      !numericId(testedMain.ciRunId)
    )
      return hold();
    const run = await get("/actions/runs/" + testedMain.ciRunId + "/attempts/1");
    if (
      run?.id !== Number(testedMain.ciRunId) ||
      run.run_attempt !== 1 ||
      run.head_sha !== head ||
      run.head_branch !== "main" ||
      run.path !== CI_WORKFLOW ||
      run.event !== "push" ||
      run.status !== "completed" ||
      run.conclusion !== "success" ||
      !publicRepository(run.repository, "1453935262") ||
      !publicRepository(run.head_repository, "1453935262")
    )
      return hold();
    const jobs = await tested.pages(
      ROOT + "/actions/runs/" + testedMain.ciRunId + "/attempts/1/jobs?per_page=100",
      "jobs"
    );
    const verify = jobs.filter(({ name }) => name === "verify");
    if (verify.length !== 1 || verify[0].head_sha !== head || verify[0].conclusion !== "success")
      return hold();
    const next = { ...lifecycle, head };
    const intent = {
      id,
      head,
      priorHead: permit.priorHead,
      ciRunId: testedMain.ciRunId,
      receipt: pointer.digest,
    };
    const proof = Object.freeze({});
    proofs.set(proof, {
      store,
      data: {
        expectedRef: snapshot.ref,
        lifecycle: next,
        mutationId: codeRebaseId(id, head, permit),
        intentDigest: c.hash(intent),
        async check() {
          const [fresh, branch, issueStillAuthorized] = await Promise.all([
            store.read(),
            get("/branches/main"),
            issueCurrent(),
          ]);
          if (
            fresh.ref !== snapshot.ref ||
            fresh.legacy ||
            !fresh.state.stopped ||
            !mainMatches(branch) ||
            !issueStillAuthorized ||
            !same(capability(), registered)
          )
            c.fail("The protected pilot rebase evidence changed", hold().reason);
          resource.assertBudgetTransition(lifecycle, next);
        },
      },
    });
    return {
      ok: true,
      proof,
      recordedAt: snapshot.ref,
      priorHead: permit.priorHead,
      head,
      ciRunId: testedMain.ciRunId,
    };
  } catch {
    return hold();
  }
}

module.exports = { preparePilotCodeRebase, readPilotCodeRebase };
