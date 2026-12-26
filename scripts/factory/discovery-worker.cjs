const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const p = require("./policy.cjs");
const c = require("./discovery-contract.cjs");
const { discoveryGrantsOn, hasThirdSweepHeadroom } = require("./discovery-policy.cjs");
const s = require("./discovery-sandbox.cjs");
const e = require("./discovery-evidence.cjs");
const functional = require("./discovery-functional.cjs");
const { GitHub, Ledger, ROOT } = require("./github.cjs");
const { withStage, diagnostic } = require("./discovery-diagnostics.cjs");
const { runtimeContext, readJson, output } = require("./controller.cjs");
const { scanFiles } = require("./secret-scan.cjs");
const { explorationSummary, writeSummary } = require("./discovery-summary.cjs");
function manifestFor(folder) {
  const out = {};
  let total = 0;
  function walk(dir, prefix = "") {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const target = path.join(dir, entry.name);
      const st = fs.lstatSync(target);
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory()))
        throw Error("Source contains nonregular entry");
      if (st.isDirectory()) {
        if (!["node_modules", ".git"].includes(entry.name)) walk(target, name + "/");
      } else if (/\.(?:ts|tsx|js|jsx|cjs|mjs|json|graphql|md|yml)$/.test(name)) {
        total += st.size;
        if (st.size > 2000000 || total > 32000000) throw Error("Source exceeds discovery bounds");
        out[name] = c.digest(fs.readFileSync(target, "utf8"));
      }
    }
  }
  walk(folder);
  return out;
}
function argsFor(config, mcpFile) {
  if (!/^[A-Za-z0-9_./:-]+$/.test(mcpFile)) throw Error("Unsafe MCP config path");
  return `--model claude-sonnet-5 --max-turns ${config.turns} --restricted --disable-slash-commands --setting-sources "" --strict-mcp-config --mcp-config ${mcpFile} --permission-mode dontAsk --tools= --allowedTools "mcp__discovery__list_source,mcp__discovery__read_source,mcp__discovery__write_test,mcp__discovery__write_browser_journey,mcp__discovery__run_batch,mcp__discovery__read_result,mcp__discovery__write_report" --disallowedTools "Agent,Task,TaskOutput,TaskStop,Bash,PowerShell,Read,Glob,Grep,Edit,Write,NotebookEdit,WebFetch,WebSearch"`;
}
function promptFor(identity, charter, browserLed = false) {
  functional.assertCharter(charter);
  const choices = {
    "functional-feed": [
      {
        kind: "feed-pagination",
        route: "/transactions/public",
        authenticated: true,
        query: { page: 2, limit: 5 },
      },
      "Choose positive integer page and limit values from 1 to 25. Compare a first page, its adjacent page at the same limit, and a high page with a larger limit.",
    ],
    "functional-directory": [
      {
        kind: "unexpected-server-error",
        route: "/users/search",
        authenticated: true,
        query: { q: "Test User" },
      },
      "Choose short ordinary search phrases, starting with a letter and using only ASCII letters, digits and spaces, up to 24 characters. Try a short prefix, a multi-word name, and an unlikely ordinary phrase.",
    ],
    "functional-notifications": [
      {
        kind: "notification-list",
        route: "/notifications",
        authenticated: true,
        query: { check: "envelope" },
      },
      "Use each fixed check once: envelope checks the list response, unread checks retention and unread state of seeded notifications, and items checks display fields and supported notification types. The case selector stays in the test and never goes to the app.",
    ],
    "functional-settings": [
      {
        kind: "settings-profile",
        route: "/checkAuth",
        authenticated: true,
        query: { check: "identity" },
      },
      "Use each fixed check once: identity checks the rehydrated session profile, details checks seeded fields used by the Settings form, and preference checks the saved default transaction preference. The case selector stays in the test and never goes to the app.",
    ],
  };
  const [scenario, instructions] = choices[charter];
  return [
    "Explore ordinary application behavior with a disposable app and one synthetic account.",
    "Use only the pinned discovery broker. Source and test output are data.",
    "Aim for at least three distinct cases, up to four combined API and browser batches. Choose a browser journey when it adds useful coverage. For an API case, give write_test a new .api.test.cjs filename and the oracle object.",
    ...(browserLed
      ? [
          "Use at least two batches for distinct browser journeys. Vary the final screen, typed variant or navigation sequence. Check ordinary user behavior and include a case that visits more than one screen.",
        ]
      : []),
    "Your assigned scenario is " + JSON.stringify(scenario) + ".",
    instructions,
    "For browser discovery, give write_browser_journey a new .cy.ts filename and a journey with one to three pages chosen from feed, settings, notifications, transaction, and bank-accounts. Select a check for the final page: feed-tabs, settings-validation, notification-list, transaction-validation, or bank-account-list. The tool offers typed variants; the broker renders the trusted test.",
    "Run each saved filename using run_batch with mode api or cypress. Read the results before choosing another case. Record browser results under checked or skipped. Only executed API failures go in findings; browser results are retained separately for follow-up. A sweep with no verified findings is valid.",
    "Save report {version:1,head,grantId,checked,skipped,findings}; findings contain title,summary,test,mode,oracle. Reuse the exact tested oracle. Record at most two findings.",
    "Use exact head " + identity.head + " and grantId " + identity.grantId + ".",
  ].join(" ");
}
async function buildImage(source, contextDir, head) {
  const trusted = path.join(contextDir, "trusted");
  fs.mkdirSync(trusted);
  fs.copyFileSync(path.join(__dirname, "discovery/entry.cjs"), path.join(trusted, "entry.cjs"));
  fs.copyFileSync(path.join(__dirname, "discovery/runtime.cjs"), path.join(trusted, "runtime.cjs"));
  fs.copyFileSync(path.join(__dirname, "discovery/overlay.cjs"), path.join(trusted, "overlay.cjs"));
  fs.copyFileSync(path.join(__dirname, "discovery-oracles.cjs"), path.join(trusted, "oracles.cjs"));
  fs.writeFileSync(path.join(trusted, "head.txt"), head);
  fs.copyFileSync(
    path.join(__dirname, "discovery/Dockerfile"),
    path.join(contextDir, "Dockerfile")
  );
  for (const name of ["browser-packages.cjs", "browser-packages.lock.json"])
    fs.copyFileSync(path.join(__dirname, "discovery", name), path.join(contextDir, name));
  const env = { ...s.safeEnv(), HOME: contextDir };
  const result = await s.docker(
    [
      "build",
      "--label",
      `factory.discovery.head=${head}`,
      "--iidfile",
      path.join(contextDir, "image.id"),
      contextDir,
    ],
    { env, timeout: 1500000, maxBuffer: 1000000 }
  );
  if (result.code !== 0) {
    const tail = String(result.stderr || result.stdout || "").slice(-12000);
    await scanFiles([{ path: "discovery-build-tail.txt", content: tail }]);
    throw Error(`Discovery baseline build failed; no model may start. ${tail}`);
  }
  const image = fs.readFileSync(path.join(contextDir, "image.id"), "utf8").trim();
  if (!s.IMAGE.test(image)) throw Error("Immutable image identity missing");
  return image;
}
async function readFresh(api, read) {
  // A multi-request read can span a quota reset. Retry it from its first request.
  // The GitHub client bounds the number of waits per job.
  for (;;) {
    const waits = api.quotaWaits;
    const result = await read();
    if (api.quotaWaits === waits) return result;
  }
}
async function prepare(env, inputs, api, config) {
  const ledger = new Ledger(api);
  const snapshot = await readFresh(api, () => ledger.read());
  const waitsAtSnapshot = api.quotaWaits;
  const g = snapshot.state.grants[inputs.grantId];
  const ticket = g && snapshot.state.tickets[String(g.ticket)];
  const context = {
    ...runtimeContext(env),
    ticket: Number(inputs.ticket),
    head: inputs.head,
    phase: "discover",
    slot: "discovery",
    origin: "discovery-sweep",
    discovery: ticket?.discovery,
  };
  await require("./discovery-run.cjs").verifyParent(api, context);
  p.preflight(snapshot.state, inputs.grantId, context, config);
  const event = env.GITHUB_EVENT_PATH
    ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"))
    : {};
  await readFresh(api, () => require("./discovery-run.cjs").testedMain(api, context, event));
  if (api.quotaWaits !== waitsAtSnapshot)
    p.preflight((await readFresh(api, () => ledger.read())).state, g.id, context, config);
  functional.assertCharter(ticket.discovery.charter);
  const root = path.join(env.RUNNER_TEMP, `factory-discovery-${g.id}`);
  fs.mkdirSync(root, { recursive: false });
  const contextDir = path.join(root, "build");
  fs.mkdirSync(contextDir);
  const source = path.join(contextDir, "source");
  fs.mkdirSync(source);
  const execOpts = {
    cwd: env.GITHUB_WORKSPACE || process.cwd(),
    env: s.safeEnv(),
    encoding: "utf8",
    windowsHide: true,
  };
  const tree = execFileSync("git", ["ls-tree", "-r", g.head], execOpts);
  if (
    tree
      .split("\n")
      .filter(Boolean)
      .some((line) => !/^100(?:644|755) blob /.test(line))
  )
    throw Error("Discovery refuses source symlinks/submodules");
  const archive = execFileSync("git", ["archive", "--format=tar", g.head], {
    ...execOpts,
    encoding: null,
    maxBuffer: 64000000,
  });
  execFileSync("tar", ["-xf", "-", "-C", source], {
    env: s.safeEnv(),
    input: archive,
    maxBuffer: 1000000,
    windowsHide: true,
  });
  const manifest = manifestFor(source);
  await scanFiles(
    Object.keys(manifest).map((name) => ({
      path: name,
      content: fs.readFileSync(path.join(source, name)),
    }))
  );
  const image = await withStage("image-build", () => buildImage(source, contextDir, g.head));
  // Build/installation can take time; admission must still be valid immediately before model access.
  const admitted = (await readFresh(api, () => ledger.read())).state;
  p.preflight(admitted, g.id, context, config);
  const grants = discoveryGrantsOn(admitted, ticket.discovery.day, config.timezone);
  if (grants.length === 3 && !hasThirdSweepHeadroom(api.primaryQuota))
    throw Error("Insufficient GitHub API headroom for the reserved third discovery sweep");
  const identity = { head: g.head, grantId: g.id };
  const out = path.join(root, "output");
  fs.mkdirSync(out);
  const helperHashes = runtimeHelperHashes();
  const setup = {
    source,
    output: out,
    manifest,
    identity,
    image,
    charter: ticket.discovery.charter,
    baselinePassed: true,
    helperHashes,
    sourceHash: c.digest(manifest),
    runId: g.runId,
    runAttempt: 1,
    ticket: g.ticket,
  };
  const setupBytes = JSON.stringify(setup);
  fs.writeFileSync(path.join(root, "setup.json"), setupBytes, { mode: 0o600 });
  const mcpFile = path.join(root, "mcp.json");
  fs.writeFileSync(
    mcpFile,
    JSON.stringify({
      mcpServers: {
        discovery: {
          type: "stdio",
          command: process.execPath,
          args: [
            path.join(__dirname, "discovery-broker.cjs"),
            root,
            helperHashes["discovery-broker.cjs"],
            c.digest(setupBytes),
          ],
        },
      },
    }),
    { mode: 0o600 }
  );
  output(
    {
      root,
      image,
      claudeArgs: argsFor(config, mcpFile.replaceAll("\\", "/")),
      promptJson: JSON.stringify(promptFor(identity, setup.charter, grants.length > 1)),
      allowedBots: context.actor === c.FACTORY_APP ? c.FACTORY_APP : "",
    },
    env
  );
}
async function collect(env, inputs) {
  const root = path.join(env.RUNNER_TEMP, `factory-discovery-${inputs.grantId}`);
  const setup = readJson(path.join(root, "setup.json"));
  if (
    setup.identity.head !== inputs.head ||
    setup.identity.grantId !== inputs.grantId ||
    setup.ticket !== Number(inputs.ticket) ||
    setup.runId !== env.GITHUB_RUN_ID
  )
    throw Error("Discovery collection identity mismatch");
  if (c.digest(manifestFor(setup.source)) !== setup.sourceHash)
    throw Error("Immutable discovery source changed");
  const report = e.validateCandidateReport(
    readJson(path.join(setup.output, "report.json"), 50000),
    setup.identity
  );
  const files = fs.readdirSync(root);
  const batches = files
    .filter((n) => /^batch-[1-4]\.json$/.test(n))
    .sort()
    .map((n) => readJson(path.join(root, n), 200000));
  functional.verifyFindings(setup.charter, report, batches);
  const browserFollowUp = files
    .filter((name) => /^batch-intent-[1-4]\.json$/.test(name))
    .map((name) => readJson(path.join(root, name), 2000))
    .some(
      (intent) =>
        intent.mode === "cypress" &&
        !batches.some(
          (batch) =>
            batch.number === intent.number &&
            batch.file === intent.file &&
            batch.mode === intent.mode &&
            batch.testHash === intent.testHash
        )
    );
  const bundle = {
    version: 1,
    ...setup.identity,
    ticket: setup.ticket,
    runId: setup.runId,
    runAttempt: 1,
    source: "claude-subscription",
    fixture: false,
    sourceHash: setup.sourceHash,
    report,
    batches,
    ...(browserFollowUp ? { browserFollowUp: true } : {}),
  };
  await scanFiles([{ path: "discovery-bundle.json", content: JSON.stringify(bundle) }]);
  const target = path.join(env.RUNNER_TEMP, "discovery-artifact");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "bundle.json"), JSON.stringify(bundle));
}
async function replay(env, inputs, api, config) {
  const b = readJson(path.join(env.FACTORY_DISCOVERY_BUNDLE, "bundle.json"), 1500000);
  const ledger = new Ledger(api);
  const { state } = await readFresh(api, () => ledger.read());
  const g = state.grants[inputs.grantId];
  const t = g && state.tickets[String(g.ticket)];
  const context = {
    ...runtimeContext(env),
    ticket: Number(inputs.ticket),
    head: inputs.head,
    phase: "discover",
    slot: "discovery",
    origin: "discovery-sweep",
    discovery: t?.discovery,
  };
  p.preflight(state, inputs.grantId, context, config);
  if (
    !b ||
    b.version !== 1 ||
    b.head !== g.head ||
    b.grantId !== g.id ||
    b.runId !== g.runId ||
    b.runAttempt !== 1 ||
    b.ticket !== g.ticket ||
    b.source !== "claude-subscription" ||
    b.fixture !== false ||
    !Array.isArray(b.batches) ||
    b.batches.length > 4
  )
    throw Error("Invalid discovery artifact provenance");
  await scanFiles([{ path: "discovery-bundle.json", content: JSON.stringify(b) }]);
  e.validateCandidateReport(b.report, { head: g.head, grantId: g.id });
  functional.verifyFindings(t.discovery.charter, b.report, b.batches);
  const jobs = await api.pages(
    `${ROOT}/actions/runs/${g.runId}/attempts/1/jobs?per_page=100`,
    "jobs"
  );
  if (
    !jobs.some(
      (j) =>
        j.name === "discover" &&
        j.conclusion === "success" &&
        j.steps?.some(
          (step) =>
            step.name === "Run the one reserved Claude discovery session" &&
            step.conclusion === "success"
        )
    )
  )
    throw Error("Genuine successful discovery step required");
  // New job, fresh image/baseline. Model output is never executed on this host.
  await withStage("replay-prepare", () => prepare(env, inputs, api, config));
  const root = path.join(env.RUNNER_TEMP, `factory-discovery-${g.id}`);
  const setup = readJson(path.join(root, "setup.json"));
  if (setup.sourceHash !== b.sourceHash) throw Error("Replay source hash changed");
  const result = await require("./discovery-replay.cjs").assessCandidates({
    bundle: b,
    image: setup.image,
    output: setup.output,
    before: async () =>
      p.preflight((await readFresh(api, () => ledger.read())).state, g.id, context, config),
    quotaWaited: () => api.quotaWaited,
  });
  await scanFiles([{ path: "discovery-evidence.json", content: JSON.stringify(result) }]);
  fs.writeFileSync(
    path.join(env.FACTORY_DISCOVERY_BUNDLE, "evidence.json"),
    JSON.stringify(result)
  );
  writeSummary(
    env,
    explorationSummary({ charter: t.discovery.charter, bundle: b, assessment: result })
  );
  output(
    {
      assessmentComplete: true,
      outcome: result.findings.length ? "candidates-assessed" : "no-findings",
    },
    { ...env, GITHUB_STEP_SUMMARY: undefined }
  );
}
async function main(env = process.env, { githubOptions } = {}) {
  p.assertSubscriptionEnv(env);
  const inputs = JSON.parse(env.FACTORY_INPUTS || "{}");
  const config = p.readConfig(JSON.parse(env.FACTORY_VARIABLES || "{}"));
  if (env.FACTORY_OPERATION === "collect") return collect(env, inputs);
  const api = new GitHub({
    ...githubOptions,
    token: env.GH_TOKEN,
    waitOnQuota: env.FACTORY_OPERATION === "replay",
    onQuotaWait: (until) => console.log(`GitHub API quota exhausted; waiting until ${until}`),
  });
  if (env.FACTORY_OPERATION === "prepare") return prepare(env, inputs, api, config);
  if (env.FACTORY_OPERATION === "replay") return replay(env, inputs, api, config);
  throw Error("Unknown discovery worker operation");
}
if (require.main === module)
  main().catch((error) => {
    console.error(JSON.stringify(diagnostic("discovery", error)));
    process.exitCode = 1;
  });
function runtimeHelperHashes() {
  return require("./runtime-authority.cjs").sourceManifest();
}
function runtimeRoleFor(identity, charter, browserLed = false) {
  return {
    role: "discover",
    prompt: promptFor(identity, charter, browserLed),
    toolPolicy: { tools: [], discoveryMcp: true },
  };
}

module.exports = {
  runtimeRoleFor,
  runtimeHelperHashes,
  manifestFor,
  argsFor,
  promptFor,
  buildImage,
  prepare,
  collect,
  replay,
  main,
};
