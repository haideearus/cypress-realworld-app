const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

function hold() {
  throw Error("BOOTSTRAP_REVIEW_EVIDENCE_HELD");
}

function collect(messages, review, head, validateReview) {
  if (!Array.isArray(messages)) hold();
  const starts = messages.filter((event) => event?.type === "system" && event.subtype === "init");
  const ends = messages.filter((event) => event?.type === "result");
  const start = starts[0];
  const result = ends[0];
  if (starts.length !== 1 || ends.length !== 1 || result !== messages.at(-1) ||
      typeof start.session_id !== "string" || !start.session_id || start.model !== "claude-sonnet-5" ||
      result.session_id !== start.session_id || result.subtype !== "success" || result.is_error !== false ||
      !isDeepStrictEqual(review, result.structured_output)) hold();
  validateReview(review, head);
  const usage = result.usage;
  const tokens = {input: usage?.input_tokens, output: usage?.output_tokens,
    cacheRead: usage?.cache_read_input_tokens, cacheWrite: usage?.cache_creation_input_tokens};
  if (Object.values(tokens).some((n) => !Number.isSafeInteger(n) || n < 0) ||
      tokens.output === 0 || ![tokens.input,tokens.cacheRead,tokens.cacheWrite].some((n) => n > 0)) hold();
  return {...review, tokens};
}

async function main(env) {
  const source = path.join(env.RUNNER_TEMP, "claude-execution-output.json");
  if (source !== env.REVIEW_EXECUTION_FILE || !path.isAbsolute(source)) hold();
  const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let messages;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 2 || stat.size > 32 * 1024 * 1024) hold();
    const bytes = Buffer.alloc(stat.size);
    let read = 0;
    while (read < bytes.length) {
      const count = fs.readSync(fd, bytes, read, bytes.length - read, null);
      if (!count) hold();
      read += count;
    }
    if (fs.fstatSync(fd).size !== bytes.length) hold();
    messages = JSON.parse(bytes.toString("utf8"));
  } finally {
    fs.closeSync(fd);
  }
  const review = env.REVIEW_RESULT ? JSON.parse(env.REVIEW_RESULT) : messages.at(-1)?.structured_output;
  const record = collect(messages, review, env.REVIEW_HEAD,
    require("./factory/artifacts.cjs").validateReview);
  const json = serializeReceipt(record);
  await require("./factory/secret-scan.cjs").scanFiles([{path:"review.json",content:json}]);
  process.stdout.write("FACTORY_BOOTSTRAP_REVIEW_V1 " + json + "\n");
}
// The record's validated schema is flat except for findings and token counters.
// The replacer orders the same allowed keys at each level, preserving array order.
function serializeReceipt(record) {
  const fields = ["head", "verdict", "summary", "findings", "severity", "message", "tokens",
    "input", "output", "cacheRead", "cacheWrite"];
  return JSON.stringify(record, fields.sort());
}

if (require.main === module) main(process.env).catch(() => {
  process.stderr.write("BOOTSTRAP_REVIEW_EVIDENCE_HELD\n");
  process.exitCode = 1;
});
module.exports = { collect, main, serializeReceipt };
