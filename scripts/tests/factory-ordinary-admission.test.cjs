const test = require("node:test");
const assert = require("node:assert/strict");
const { ordinaryScope, scopeAllows } = require("../factory/ordinary-admission.cjs");

test("ordinary admission defaults closed and an explicit pilot always narrows broad pickup", () => {
  const broad = { FACTORY_ORDINARY_PICKUP_ENABLED: "true" };
  assert.equal(scopeAllows(ordinaryScope({}), 12), false);
  assert.equal(scopeAllows(ordinaryScope(broad), 12), true);
  assert.equal(
    scopeAllows(ordinaryScope({ ...broad, FACTORY_ORDINARY_PILOT_ISSUE: "13" }), 12),
    false
  );
  assert.equal(scopeAllows(ordinaryScope({ FACTORY_ORDINARY_PILOT_ISSUE: "13" }), 13), true);
  for (const pin of ["0", "013", " 13", "1e2", "9007199254740992"]) {
    assert.equal(
      scopeAllows(ordinaryScope({ ...broad, FACTORY_ORDINARY_PILOT_ISSUE: pin }), 13),
      false
    );
  }
});
