// A single in-process tool can submit UTF-8 test text. It has no filesystem,
// shell, credentials, URL or model access. The controller supplies the only
// permitted path. A submission cannot start a second session.
const c = require("./lifecycle-contract.cjs");
const q = require("./qualification-exercise.cjs");
const submissions = new WeakMap();
const action = "submit_regression";
const name = "mcp__exercise__" + action;
async function loadSdk() {
  const { createSdkMcpServer, tool } = await import(
    "./runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"
  );
  const { z } = require("./runtime-tools/node_modules/zod");
  return { createSdkMcpServer, tool, source: z.string().min(1).max(8192) };
}

async function createSubmission(grant, signal) {
  if (grant.role !== "code" || grant.lifecycleId !== q.lifecycleId ||
      grant.policyId !== q.policyId || grant.acceptanceDigest !== q.criteriaHash ||
      grant.toolPolicyDigest !== c.hash(q.role(false, q.submissionAllowance)) ||
      grant.claudeUsageMicroUsd !== q.firstAllocation({ exercise: q.submission }))
    throw Error("CHECKPOINT_UNTRUSTED");
  const sdk = await module.exports.loadSdk();
  let called = false, patch, closed = false;
  const collect = async input => {
    const source = input?.source;
    if (closed || signal.aborted || called || !c.exact(input, ["source"]) ||
        typeof source !== "string" || !source.trim() || source.includes("\0") ||
        Buffer.byteLength(source) > 8192 || !source.isWellFormed()) {
      if (!closed) { called = true; patch = undefined; }
      return { isError: true, content: [{ type: "text", text: "Submission rejected." }] };
    }
    called = true;
    patch = [{ path: q.testFile, mode: "100644", content: source }];
    return { content: [{ type: "text", text: "Test received for screening." }] };
  };
  const submit = sdk.tool(action, "Submit a single Vitest regression file as source.",
    { source: sdk.source }, collect);
  const server = sdk.createSdkMcpServer({ name: "exercise", tools: [submit] });
  return {
    server,
    seal(outcome) {
      if (closed) throw Error("CHECKPOINT_UNTRUSTED");
      closed = true;
      submissions.set(outcome, { digest: c.hash(grant), called, patch });
      patch = undefined;
    },
  };
}

function take(outcome, grant) {
  const entry = submissions.get(outcome);
  submissions.delete(outcome);
  if (!entry || entry.digest !== c.hash(grant) || !entry.called)
    throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "SUBMISSION_MISSING" });
  if (!q.validTest(entry.patch))
    throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "SUBMISSION_INVALID" });
  return entry.patch;
}

module.exports = { createSubmission, loadSdk, take, name };
