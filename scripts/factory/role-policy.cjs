const fs = require("node:fs"),
  path = require("node:path");
const c = require("./lifecycle-contract.cjs");
const FILE_TOOLS = Object.freeze(["Read", "Glob", "Grep", "Edit", "Write"]);
function validateToolPolicy(role, value) {
  if (role === "code" && value?.testSubmission === true) {
    const exercise = require("./qualification-exercise.cjs");
    if (c.json(value) !== c.json(exercise.role(false, exercise.submissionAllowance)) &&
        c.json(value) !== c.json(exercise.renewal.role(false, exercise.renewal.codingLimit)) &&
        c.json(value) !== c.json(exercise.balance.role(false, exercise.balance.codingLimit)) &&
        c.json(value) !== c.json(exercise.calendar.role(false, exercise.calendar.codingLimit)) &&
        c.json(value) !== c.json(exercise.bounds.role(false, exercise.bounds.codingLimit)) &&
        c.json(value) !== c.json(exercise.display.role(false, exercise.display.codingLimit)) &&
        (!exercise.receiver || c.json(value) !== c.json(exercise.receiver.role(false, exercise.receiver.codingLimit))))
      c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
    return value;
  }
  if (
    !c.record(value) ||
    Object.keys(value).some(
      (k) => !["tools", "editablePaths", "outputSchema", "discoveryMcp", "terminalReview"].includes(k)
    ) ||
    !Array.isArray(value.tools) ||
    new Set(value.tools).size !== value.tools.length ||
    value.tools.some((t) => !FILE_TOOLS.includes(t))
  )
    c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
  const expected =
    role === "code"
      ? FILE_TOOLS
      : role === "review" && value.tools.length
        ? FILE_TOOLS.slice(0, 3)
        : [];
  if (
    (Object.hasOwn(value, "terminalReview") &&
      (value.terminalReview !== true || role !== "review" || value.tools.length !== 0 ||
        !c.record(value.outputSchema))) ||
    value.tools.length !== expected.length ||
    expected.some((t) => !value.tools.includes(t)) ||
    (role === "discover" && value.discoveryMcp !== true) ||
    (role !== "discover" && value.discoveryMcp !== undefined)
  )
    c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
  if (
    value.editablePaths !== undefined &&
    (!Array.isArray(value.editablePaths) ||
      value.editablePaths.length > 100 ||
      value.editablePaths.some(
        (p) =>
          typeof p !== "string" ||
          !/^[a-zA-Z0-9_./*-]{1,240}$/.test(p) ||
          p.startsWith("/") ||
          p.split("/").some((part) => !part || part === ".." || part === ".") ||
          (p.includes("*") && (!p.endsWith("/**") || p.slice(0, -3).includes("*")))
      ))
  )
    c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
  if (role !== "code" && value.editablePaths?.length)
    c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
  if (
    value.outputSchema !== undefined &&
    (!c.record(value.outputSchema) || Buffer.byteLength(c.json(value.outputSchema)) > 24000)
  )
    c.fail("HOLD_TOOL_POLICY", "HOLD_TOOL_POLICY");
  return value;
}
function allowsRelative(policy, relative) {
  if (
    typeof relative !== "string" ||
    !relative ||
    relative.startsWith("/") ||
    /[\\\0\r\n]/.test(relative) ||
    relative.split("/").some((p) => !p || p === ".." || p === ".")
  )
    return false;
  return (policy.editablePaths || []).some((p) =>
    p.endsWith("/**") ? relative.startsWith(p.slice(0, -2)) : relative === p
  );
}
function editablePath(root, target, policy) {
  if (typeof target !== "string" || !target || /^[~$]/.test(target) || /[\0\r\n]/.test(target))
    return false;
  const resolved = path.resolve(root, target),
    relative = path.relative(root, resolved);
  if (path.isAbsolute(relative) || !allowsRelative(policy, relative.split(path.sep).join("/")))
    return false;
  for (let cursor = resolved; cursor !== root; cursor = path.dirname(cursor)) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) return false;
  }
  return true;
}
function readableCodingPath(root, target) {
  if (typeof target !== "string" || !target || /^[~$]/.test(target) || /[\0\r\n]/.test(target))
    return false;
  const resolved = path.resolve(root, target);
  const relative = path.relative(root, resolved);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep))
    return false;
  if (
    relative
      .split(path.sep)
      .some(
        (part, index) =>
          part.startsWith(".") &&
          !(index === 0 && [".factory-input", ".factory-output"].includes(part))
      )
  )
    return false;
  for (let cursor = resolved; cursor !== root; cursor = path.dirname(cursor)) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) return false;
  }
  return true;
}
function allowedRules(policy) {
  return policy.tools.flatMap((tool) =>
    ["Edit", "Write"].includes(tool)
      ? (policy.editablePaths || []).map((p) => `${tool}(/${p})`)
      : [tool]
  );
}
module.exports = {
  FILE_TOOLS,
  validateToolPolicy,
  allowsRelative,
  editablePath,
  readableCodingPath,
  allowedRules,
};
