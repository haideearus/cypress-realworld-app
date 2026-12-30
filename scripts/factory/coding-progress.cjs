// A continuation is a fresh, isolated checkout of the exact accepted commit.
// Never use GitHub credentials, a remote fetch, a model transcript or an old output directory.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const c = require("./lifecycle-contract.cjs");
const { controllerVersion } = require("./runtime-authority.cjs");
const { editablePath } = require("./role-policy.cjs");
const { createCheckpointStore, withinAllocation } = require("./checkpoint.cjs");
const { collectCodeChanges } = require("./worker.cjs");

function localGit(cwd, args) {
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: "1",
    // Git for Windows accepts /dev/null and rejects the Win32 device name.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ALLOW_PROTOCOL: "",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ATTR_NOSYSTEM: "1",
  };
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env,
    timeout: 15000,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 4096,
    encoding: "utf8",
  }).trim();
}

function applyPatch(cwd, patch, policy) {
  for (const file of patch) {
    if (!editablePath(cwd, file.path, policy)) throw Error("CHECKPOINT_UNTRUSTED");
    const target = path.join(cwd, file.path);
    // Inspect even dangling links. Never traverse them or write through one.
    let parent = cwd;
    for (const part of file.path.split("/").slice(0, -1)) {
      parent = path.join(parent, part);
      const dir = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (dir ? !dir.isDirectory() || dir.isSymbolicLink() : file.deleted)
        throw Error("CHECKPOINT_UNTRUSTED");
      if (!dir) fs.mkdirSync(parent);
    }
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1))
      throw Error("CHECKPOINT_UNTRUSTED");
    if (file.deleted) fs.unlinkSync(target);
    else fs.writeFileSync(target, file.content, { encoding: "utf8", flag: stat ? "w" : "wx" });
  }
}

// Only the checkout returned by both scans can consume this one-use resume.
const restoredCheckouts = new WeakMap();
function takeExerciseCheckout(restored, original, cwd) {
  const binding = restoredCheckouts.get(restored);
  restoredCheckouts.delete(restored);
  return Boolean(binding && binding.grant === c.hash(original) && binding.cwd === cwd &&
    restored.cwd === cwd && c.hash(restored.ref) === binding.ref &&
    c.hash(collectCodeChanges({ cwd, head: original.head })) === binding.test);
}

async function restoreBudgetProgress({
  source, grant, reservation, policy, scan, authorize, prepare, signal, interruption,
}) {
  const base = grant.head;
  if (!withinAllocation(grant, reservation) || !c.stringMatch(c.SHA, base) ||
      !path.isAbsolute(source) || signal?.aborted || localGit(source, ["rev-parse", "HEAD"]) !== base)
    throw Error("CHECKPOINT_UNTRUSTED");
  const trial = require("./qualification-exercise.cjs").forId(grant.lifecycleId);
  let patch;
  if (policy.testSubmission) {
    patch = require("./checkpoint-submission.cjs").take(interruption, grant);
    // Compare the actual SDK tool invocation first. Scan the source and its
    // canonical form before freezing the exact test used during recovery.
    if (grant.claudeUsageMicroUsd === trial.formatLimit ||
        (trial.amountBounds && grant.claudeUsageMicroUsd === trial.firstAllocation({ exercise: trial.correction })))
      patch = await require("./publication-format.cjs").formatFiles(patch, scan, signal);
    // This turn received no editor. Refuse even a valid submission if
    // anything else wrote files, or if the test would replace a base file.
    if (fs.lstatSync(path.join(source, trial.testFile), { throwIfNoEntry: false }) ||
        localGit(source, ["status", "--porcelain", "--untracked-files=normal", "--", ".",
          ":(exclude).factory-input", ":(exclude).factory-output"]))
      throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "SOURCE_CHANGED" });
  } else {
    if (grant.lifecycleId === trial.lifecycleId &&
        !fs.lstatSync(path.join(source, trial.testFile), { throwIfNoEntry: false }))
      throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "INVALID_EXERCISE_TEST" });
    patch = collectCodeChanges({ cwd: source, head: base });
  }
  if (grant.lifecycleId === trial.lifecycleId && (!trial.validTest(patch) ||
      (trial.amountBounds && grant.claudeUsageMicroUsd === trial.firstAllocation({ exercise: trial.correction }) &&
        patch[0].content !== require("./bounds-checkpoint.cjs").approved)))
    throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: "INVALID_EXERCISE_TEST" });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "factory-restore-"));
  const cwd = path.join(root, "checkout");
  const dispose = () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 2 });
  let phase = "CHECKPOINT_SAVE";
  let rejected = false;
  try {
    const directory = path.join(root, "saved");
    fs.mkdirSync(directory, { mode: 0o700 });
    const options = { directory, toolPolicy: policy, scan: async files => {
      try {
        const result = await scan(files);
        if (result?.clean !== true) rejected = true;
        return result;
      } catch {
        rejected = true;
        throw Error("CHECKPOINT_UNTRUSTED");
      }
    } };
    const ref = await createCheckpointStore(options).saveCheckpoint({
      grant, base, head: base, patch, testEvidence: [], results: { status: "incomplete" },
    });
    phase = "CHECKPOINT_AUTHORITY";
    if (signal?.aborted || !(await authorize()).ok) throw Error("CHECKPOINT_UNTRUSTED");
    phase = "CHECKPOINT_CHECKOUT";
    fs.mkdirSync(cwd, { mode: 0o700 });
    localGit(cwd, ["init", "--quiet", "--template="]);
    localGit(cwd, ["config", "--local", "core.autocrlf", "false"]);
    // The stage checks out a shallow, blob-filtered tree and removes credentials.
    // Share only the local Git objects. Keep a separate index and no remote, and
    // materialize the same cone so Git never needs to retrieve unrelated blobs.
    const objects = localGit(source, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
    const expected = path.join(source, ".git", "objects");
    if (!path.isAbsolute(objects) || /[\r\n]/.test(objects) || path.resolve(objects) !== expected ||
        [path.dirname(expected), expected].some(p => !fs.lstatSync(p).isDirectory()))
      throw Error("CHECKPOINT_UNTRUSTED");
    fs.writeFileSync(path.join(cwd, ".git", "objects", "info", "alternates"),
      objects + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
    localGit(cwd, ["sparse-checkout", "set", "--cone", "--", "scripts/factory", "scripts/tests",
      "src", "backend", "cypress/tests", ".github/actions/factory-app-token"]);
    localGit(cwd, ["checkout", "--quiet", "--no-recurse-submodules", "--detach", base]);
    phase = "CHECKPOINT_RESTORE";
    const result = await createCheckpointStore(options).restoreCheckpoint({
      ref,
      expected: { ...ref },
      cleanCheckout: {
        get base() { return localGit(cwd, ["rev-parse", "HEAD"]); },
        get clean() {
          return !signal?.aborted && localGit(cwd, ["status", "--porcelain", "--untracked-files=all"]) === "";
        },
        async apply(files) {
          phase = "CHECKPOINT_AUTHORITY";
          if (signal?.aborted || !(await authorize()).ok) throw Error("CHECKPOINT_UNTRUSTED");
          phase = "CHECKPOINT_APPLY";
          prepare(cwd);
          applyPatch(cwd, files, policy);
        },
      },
    });
    if (result.ok) phase = "CHECKPOINT_COMPARE";
    if (!result.ok || result.digest !== ref.digest || signal?.aborted ||
        localGit(cwd, ["rev-parse", "HEAD"]) !== base ||
        c.json(collectCodeChanges({ cwd, head: base })) !== c.json(patch))
      throw Error("CHECKPOINT_UNTRUSTED");
    const restored = { cwd, ref, dispose };
    if (grant.lifecycleId === trial.lifecycleId && trial.validTest(patch)) {
      restored.testDigest = c.hash(patch);
      restoredCheckouts.set(restored, {
        grant: c.hash(grant), ref: c.hash(ref), cwd, test: restored.testDigest,
      });
    }
    return restored;
  } catch (error) {
    dispose();
    if (grant.lifecycleId === trial.lifecycleId)
      throw Object.assign(Error("CHECKPOINT_UNTRUSTED"), { code: rejected ? "CHECKPOINT_SCREENING" : phase });
    throw error;
  }
}

// Only evidence. Neither the saved patch nor this summary can reserve or resume a job.
function validBudgetProgress(progress, identity, finals, allowance, policy) {
  if (!c.exact(progress, ["ref", "firstLimitMicroUsd", "remainingMicroUsd"]) ||
      !Number.isSafeInteger(allowance) || allowance < 600000 || allowance > 1500000 ||
      finals.length !== 2 || finals[0].sessionId === finals[1].sessionId ||
      !finals.every(row => row.reportedComplete === true &&
        Number.isSafeInteger(row.estimatedUsageMicroUsd) && row.estimatedUsageMicroUsd > 0)) return false;
  const { ref, firstLimitMicroUsd, remainingMicroUsd } = progress;
  const reserve = Math.floor(allowance / 4);
  return c.validCheckpointRef(ref) && ref.base === identity.head && ref.head === identity.head &&
    ref.grantId === identity.grantId && ref.lifecycleId === identity.lifecycleId &&
    ref.acceptanceDigest === identity.criteriaHash && ref.controllerVersion === controllerVersion() &&
    ref.toolPolicyDigest === c.hash(policy) && firstLimitMicroUsd === allowance - reserve &&
    remainingMicroUsd === allowance - finals[0].estimatedUsageMicroUsd &&
    remainingMicroUsd >= reserve / 2 && finals[1].estimatedUsageMicroUsd <= remainingMicroUsd;
}

module.exports = { restoreBudgetProgress, validBudgetProgress, takeExerciseCheckout };
