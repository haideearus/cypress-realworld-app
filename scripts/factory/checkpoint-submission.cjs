// A single in-process tool can submit UTF-8 test text. It has no filesystem,
// shell, credentials, URL or model access. The controller supplies the only
// permitted path. A submission cannot start a second session.
const c = require("./lifecycle-contract.cjs");
const profiles = require("./qualification-exercise.cjs");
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

function validSource(input) {
  const source = input?.source;
  return c.exact(input, ["source"]) && typeof source === "string" &&
    source.trim().length > 0 && !source.includes("\0") &&
    Buffer.byteLength(source) <= 8192 && source.isWellFormed();
}

async function createSubmission(grant, signal) {
  const q = profiles.forId(grant.lifecycleId);
  const table = q.amountBounds && grant.claudeUsageMicroUsd === q.firstAllocation({ exercise: q.correction });
  if (grant.role !== "code" || grant.lifecycleId !== q.lifecycleId ||
      grant.policyId !== q.policyId || grant.acceptanceDigest !== q.criteriaHash ||
      grant.toolPolicyDigest !== c.hash(q.role(false, q.singleCheckpoint ? q.codingLimit : q.submissionAllowance)) ||
      !(q.singleCheckpoint ? [table ? q.correction : q.exercise] : [q.submission, q.formatted]).some(exercise =>
        grant.claudeUsageMicroUsd === q.firstAllocation({ exercise })))
    throw Error("CHECKPOINT_UNTRUSTED");
  const sdk = await module.exports.loadSdk();
  let called = false, patch, closed = false, witnessed = false, original;
  const collect = async input => {
    if (closed || signal.aborted || called || !validSource(input)) {
      if (!closed) { called = true; patch = undefined; }
      return { isError: true, content: [{ type: "text", text: "Submission rejected." }] };
    }
    called = true;
    patch = [{ path: q.testFile, mode: "100644", content: input.source }];
    return { content: [{ type: "text", text: "Test received for screening." }] };
  };
  const submit = sdk.tool(action, table
    ? "Submit the requested JSON table as a string in source for the typed amount filter test."
    : "Submit a single Vitest regression file as source.",
    { source: sdk.source }, collect);
  const server = sdk.createSdkMcpServer({ name: "exercise", tools: [submit] });
  return {
    server,
    // Inspect the session's tool_use blocks as well as the SDK handler.
    // SDK schema parsing can hide an extra key or reject a second call
    // without invoking collect. Either order must produce the same result.
    observe(event) {
      if (closed) throw Error("CHECKPOINT_UNTRUSTED");
      if (event.type !== "assistant" || !Array.isArray(event.message?.content)) return;
      for (const block of event.message.content) {
        if (block?.type !== "tool_use") continue;
        original = !witnessed && block.name === name && validSource(block.input)
          ? block.input.source : undefined;
        witnessed = true;
      }
    },
    seal(outcome) {
      if (closed) throw Error("CHECKPOINT_UNTRUSTED");
      closed = true;
      if (!witnessed || !original || original !== patch?.[0]?.content) patch = undefined;
      if (table && patch) {
        const content = require("./bounds-checkpoint.cjs").compileCases(original);
        patch = content ? [{ path: q.testFile, mode: "100644", content }] : undefined;
      }
      submissions.set(outcome, { digest: c.hash(grant), called: called || witnessed, patch });
      original = undefined;
      patch = undefined;
    },
  };
}

function take(outcome, grant) {
  const entry = submissions.get(outcome);
  submissions.delete(outcome);
  if (!entry || entry.digest !== c.hash(grant) || !entry.called)
    throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "SUBMISSION_MISSING" });
  if (!profiles.forId(grant.lifecycleId).validTest(entry.patch))
    throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "SUBMISSION_INVALID" });
  return entry.patch;
}

module.exports = { createSubmission, loadSdk, take, name };
