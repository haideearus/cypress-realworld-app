const cp = require("node:child_process");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

// The pinned SDK's iterator may finish before the process (its internal wait is
// bounded). The SDK's spawn hook supplies a forwarded signal after stdin EOF.
// Only the pinned Linux x64 CLI on the hosted coding runner is in scope.
function trackCheckpointExit(root) {
  let exited;
  const executable = path.join(__dirname,
    "runtime-tools/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude");
  function spawn({ command, args, cwd, signal, env }) {
    if (exited || command !== executable || cwd !== root || !Array.isArray(args) ||
        !env || typeof env !== "object" || !(signal instanceof AbortSignal) || signal.aborted)
      throw Error("CHECKPOINT_UNTRUSTED");
    const child = cp.spawn(executable, args, {
      cwd: root, env, signal, windowsHide: true, stdio: ["pipe", "pipe", "ignore"], shell: false,
    });
    exited = new Promise(resolve => {
      child.once("error", () => resolve(false));
      // Do not accept the kill request, a PID, or the earlier exit event as proof.
      // CLI status 1 is expected for a reported turn/budget limit.
      child.once("close", (code, cause) => resolve(cause === null && (code === 0 || code === 1)));
    });
    return child;
  }
  return { spawn, confirmed: () => exited ?? false };
}

async function joined({ closed, returning, tracked, signal, ms }) {
  if (!returning || !(ms > 0) || signal?.aborted) return false;
  const timer = new AbortController();
  try {
    const joinSignal = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;
    return await Promise.race([
      Promise.all([closed, returning, tracked ? tracked.confirmed() : true])
        .then(([, returned, exited]) => returned?.done === true && exited === true && !signal?.aborted,
          () => false),
      delay(Math.ceil(ms), false, { signal: joinSignal }).catch(() => false),
    ]);
  } finally {
    timer.abort();
  }
}

module.exports = { trackCheckpointExit, joined };
