// Parse text in a bounded worker. Never load a plugin or project configuration
// from a candidate tree. The parser and options match the frozen app install.
const { Worker, parentPort, workerData, isMainThread } = require("node:worker_threads");
const reason = "HOLD_PUBLICATION_FORMAT";
const fail = () => Object.assign(Error(reason), { code: reason });
const limit = 500000;

async function canonical(texts) {
  const prettier = require("./runtime-tools/node_modules/prettier/standalone.js");
  if (prettier.version !== "3.4.2") throw fail();
  const plugins = [
    require("./runtime-tools/node_modules/prettier/plugins/typescript.js"),
    require("./runtime-tools/node_modules/prettier/plugins/babel.js"),
    require("./runtime-tools/node_modules/prettier/plugins/estree.js"),
  ];
  const output = [];
  let total = 0;
  for (const { parser, content } of texts) {
    const options = { parser, plugins, trailingComma: "es5", printWidth: 100, endOfLine: "auto" };
    const source = await prettier.format(content, options);
    total += Buffer.byteLength(source);
    if (total > limit || source !== await prettier.format(source, options)) throw fail();
    output.push(source);
  }
  return output;
}
if (!isMainThread && require.main === module) {
  canonical(workerData).then(rows => parentPort.postMessage(rows), () => parentPort.postMessage(null));
}

async function parse(texts, signal) {
  if (signal?.aborted) throw fail();
  const worker = new Worker(__filename, {
    env: {}, execArgv: [], workerData: texts,
    resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
  });
  let timer, abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(fail());
      timer = setTimeout(abort, 15000);
      worker.once("error", abort);
      worker.once("exit", abort);
      worker.once("message", rows => Array.isArray(rows) && rows.length === texts.length ? resolve(rows) : abort());
      signal?.addEventListener("abort", abort, { once: true });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await worker.terminate();
  }
}

async function formatFiles(files, scan, signal) {
  try {
    const indexes = [], input = [];
    let total = 0;
    for (const [i, file] of files.entries()) {
      if (file.deleted) continue;
      total += Buffer.byteLength(file.content);
      if (total > limit || signal?.aborted) throw fail();
      if (!/\.(?:tsx?|js)$/.test(file.path)) continue;
      indexes.push(i);
      input.push({ content: file.content, parser: file.path.endsWith(".js") ? "babel" : "typescript" });
    }
    if (!input.length) return files;
    const clean = async rows => {
      if (signal?.aborted || (await scan(rows.filter(f => !f.deleted)))?.clean !== true) throw fail();
    };
    await clean(files);
    const text = await parse(input, signal);
    const output = files.slice();
    for (const [n, index] of indexes.entries()) {
      const file = files[index];
      total += Buffer.byteLength(text[n]) - Buffer.byteLength(file.content);
      output[index] = { ...file, content: text[n] };
    }
    if (total > limit) throw fail();
    await clean(output);
    if (signal?.aborted) throw fail();
    return output;
  } catch {
    // Parser diagnostics may contain proposed source.
    throw fail();
  }
}

module.exports = { formatFiles, reason };
