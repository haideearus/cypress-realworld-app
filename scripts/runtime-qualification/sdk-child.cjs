const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { performance } = require("node:perf_hooks");
const os = require("node:os");

function assertNetworkIsolation({
  platform = process.platform,
  caller = platform === "linux" ? fs.readlinkSync("/proc/self/ns/net") : "",
  parent,
  interfaces = Object.keys(os.networkInterfaces()),
} = {}) {
  if (
    platform !== "linux" ||
    ![caller, parent].every((namespace) => /^net:\[\d+\]$/.test(namespace)) ||
    caller === parent ||
    interfaces.some((name) => name !== "lo")
  )
    throw Error("SDK_NETWORK_UNISOLATED");
}

function probeEnvironment(directory, source = process.env) {
  return {
    PATH: source.PATH,
    HOME: directory,
    USERPROFILE: directory,
    TMPDIR: directory,
    XDG_CONFIG_HOME: directory,
    XDG_DATA_HOME: directory,
    XDG_CACHE_HOME: directory,
    CLAUDE_CONFIG_DIR: path.join(directory, ".claude"),
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
  };
}

const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const measureMs = (start) => Math.ceil(performance.now() - start);

function observedStop(exit) {
  return (
    exit &&
    Object.keys(exit).length === 2 &&
    ((exit.code === 0 && exit.signal === null) ||
      (exit.code === null && ["SIGTERM", "SIGKILL"].includes(exit.signal)))
  );
}

async function beforeTimeout(promise, seconds) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Error("SDK_DEADLINE_UNVERIFIED")), seconds * 1000);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function measure(startup, nativeDirectory, privateRoot, stopByAbort) {
  const directory = fs.mkdtempSync(path.join(privateRoot, "claude-runtime-probe-"));
  const configuration = path.join(directory, ".claude");
  fs.mkdirSync(configuration, { mode: 0o700 });
  const env = probeEnvironment(directory);
  const abortController = new AbortController();
  let handle, child, exited, binary, watchdog;
  try {
    const started = performance.now();
    handle = await beforeTimeout(
      startup({
        initializeTimeoutMs: 12000,
        options: {
          // startup sends no prompt. Never call WarmQuery.query().
          abortController,
          cwd: directory,
          env,
          persistSession: false,
          settingSources: [],
          settings: {
            disableAllHooks: true,
            enableAllProjectMcpServers: false,
          },
          tools: [],
          allowedTools: [],
          mcpServers: {},
          strictMcpConfig: true,
          permissionMode: "dontAsk",
          spawnClaudeCodeProcess({ command, args, cwd, signal }) {
            if (child || path.resolve(cwd) !== directory || !Array.isArray(args))
              throw Error("SDK_PROCESS_UNVERIFIED");
            const executable = fs.realpathSync.native(command);
            const relative = path.relative(nativeDirectory, executable);
            if (
              path.isAbsolute(relative) ||
              relative === ".." ||
              relative.startsWith(`..${path.sep}`) ||
              path.basename(executable) !== (process.platform === "win32" ? "claude.exe" : "claude")
            )
              throw Error("SDK_BINARY_UNVERIFIED");
            binary = executable;
            // Use the sanitized parent-controlled environment, never ambient SDK credentials.
            child = spawn(executable, args, {
              cwd,
              env,
              signal,
              stdio: ["pipe", "pipe", "pipe"],
            });
            child.stderr.resume();
            exited = new Promise((resolve, reject) => {
              child.once("exit", (code, signal) => resolve({ code, signal }));
              child.on("error", (error) => {
                if (error?.name !== "AbortError") reject(Error("SDK_CHILD_UNVERIFIED"));
              });
            });
            exited.catch(() => {});
            return child;
          },
        },
      }),
      14
    );
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null || !binary)
      throw Error("SDK_PROCESS_UNVERIFIED");
    const initializedMs = measureMs(started);
    let stopping;
    if (stopByAbort) {
      watchdog = setTimeout(() => {
        stopping = performance.now();
        abortController.abort();
      }, 50);
    } else {
      stopping = performance.now();
      handle.close();
    }
    const exit = await beforeTimeout(exited, 10);
    if (stopping === undefined) throw Error("SDK_EXIT_PRECEDED_WATCHDOG");
    if (!observedStop(exit)) throw Error("SDK_EXIT_UNVERIFIED");
    return {
      initializedMs,
      processExitMs: measureMs(stopping),
      binarySha256: hash(binary),
      exit,
    };
  } finally {
    clearTimeout(watchdog);
    try {
      handle?.close();
    } catch {
      /* Force cleanup around SDK failure. */
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await beforeTimeout(exited, 2).catch(() => {});
    }
    const resolved = fs.realpathSync(directory);
    if (
      path.dirname(resolved) !== fs.realpathSync(privateRoot) ||
      !path.basename(resolved).startsWith("claude-runtime-probe-")
    )
      throw Error("SDK_CONFIG_NOT_REMOVED");
    fs.rmSync(resolved, { recursive: true, force: true });
    if (fs.existsSync(directory)) throw Error("SDK_CONFIG_NOT_REMOVED");
  }
}

async function main(runtimeTools, privateRoot, parentNamespace) {
  assertNetworkIsolation({ parent: parentNamespace });
  if (!path.isAbsolute(runtimeTools ?? "") || !path.isAbsolute(privateRoot ?? ""))
    throw Error("SDK_PROBE_DIRECTORY_UNVERIFIED");
  privateRoot = fs.realpathSync(privateRoot);
  runtimeTools = fs.realpathSync(runtimeTools);
  if (path.dirname(runtimeTools) !== privateRoot) throw Error("SDK_PROBE_DIRECTORY_UNVERIFIED");
  const location = path.join(runtimeTools, "node_modules/@anthropic-ai");
  const packageRoot = path.join(location, "claude-agent-sdk");
  const nativeName = `claude-agent-sdk-${process.platform}-${process.arch}`;
  const nativeRoot = fs.realpathSync.native(path.join(location, nativeName));
  for (const [directory, name] of [
    [packageRoot, "claude-agent-sdk"],
    [nativeRoot, nativeName],
  ]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
    if (pkg.name !== `@anthropic-ai/${name}` || pkg.version !== "0.3.322")
      throw Error("SDK_LOCK_MISMATCH");
  }
  const modulePath = path.join(packageRoot, "sdk.mjs");
  const { startup } = await import(pathToFileURL(modulePath).href);
  if (typeof startup !== "function") throw Error("SDK_STARTUP_UNAVAILABLE");
  const normal = await measure(startup, nativeRoot, privateRoot, false);
  const aborted = await measure(startup, nativeRoot, privateRoot, true);
  if (normal.binarySha256 !== aborted.binarySha256) throw Error("SDK_BINARY_CHANGED");
  console.log(
    JSON.stringify({
      state: "measured",
      sdkSha256: hash(modulePath),
      binarySha256: normal.binarySha256,
      initializedMs: Math.max(normal.initializedMs, aborted.initializedMs),
      normalCloseMs: normal.processExitMs,
      abortProcessExitMs: aborted.processExitMs,
      normalExit: normal.exit,
      abortExit: aborted.exit,
      configRemoved: true,
    })
  );
}

if (require.main === module)
  main(...process.argv.slice(2)).catch((error) => {
    const known = [
      "SDK_NETWORK_UNISOLATED",
      "SDK_PROBE_DIRECTORY_UNVERIFIED",
      "SDK_BINARY_UNVERIFIED",
      "SDK_DEADLINE_UNVERIFIED",
      "SDK_LOCK_MISMATCH",
      "SDK_STARTUP_UNAVAILABLE",
      "SDK_CHILD_UNVERIFIED",
      "SDK_EXIT_PRECEDED_WATCHDOG",
      "SDK_EXIT_UNVERIFIED",
      "SDK_CONFIG_NOT_REMOVED",
      "SDK_BINARY_CHANGED",
    ];
    const reason = known.includes(error?.message)
      ? error.message
      : ["ENOENT", "EISDIR", "ERR_MODULE_NOT_FOUND"].includes(error?.code)
        ? "SDK_PACKAGE_FILES_UNVERIFIED"
        : "SDK_PROCESS_UNVERIFIED";
    console.log(JSON.stringify({ state: "held", reason }));
    process.exitCode = 1;
  });

module.exports = { assertNetworkIsolation, observedStop, probeEnvironment };
