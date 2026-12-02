const test = require("node:test");
const assert = require("node:assert/strict");
const {
  functionalChecks,
  isObservationAssertion,
} = require("../factory/functional-discovery-contract.cjs");
const c = require("../factory/lifecycle-contract.cjs");

test("the protected fixed browser checks preserve old verdicts and restrict new assertions to their own screen", () => {
  const { fixedVerdict } = require("../factory/stage-functional-browser.cjs");
  assert.ok(!functionalChecks().includes("observation-notifications"));
  const roster = functionalChecks(false, true);
  assert.equal(roster.length, functionalChecks().length + 6);
  assert.equal(
    isObservationAssertion("observation-notifications", "render-error-notifications"),
    true
  );
  assert.equal(
    isObservationAssertion("observation-account-settings", "render-error-notifications"),
    false
  );
  assert.equal(isObservationAssertion("observation-other", "unhandled-error-other"), false);
  for (const verdict of [
    { status: "healthy", check: "", assertion: "", passedChecks: [] },
    {
      status: "confirmed_failure",
      check: "settings",
      assertion: "settings-form",
      passedChecks: functionalChecks().filter((check) => check !== "settings"),
    },
    {
      status: "confirmed_failure",
      check: "observation-notifications",
      assertion: "render-error-notifications",
      passedChecks: roster.filter((check) => check !== "observation-notifications"),
    },
  ])
    assert.deepEqual(fixedVerdict(verdict), verdict);
});

function probeFixture() {
  const { browserProbe } = require("./factory-observation-browser-checks.cjs");
  const callbacks = {};
  const heading = {
    textContent: "This screen could not load",
    nextElementSibling: { tagName: "A", textContent: "Return home", getAttribute: () => "/" },
  };
  const state = {
    matches: (name) => name === "authorized",
    context: { user: { id: "uBmeaz5pX" } },
  };
  const win = {
    location: { origin: "https://127.0.0.1:8443", pathname: "/notifications" },
    Error,
    document: { querySelector: () => null },
    authService: { state },
    addEventListener(name, fn) {
      callbacks[name] = fn;
    },
  };
  const probe = browserProbe("notifications", "/notifications");
  probe.observe(win);
  const hint = (category) => probe.hint({ category, routeKey: "notifications", version: 1 });
  return { probe, win, heading, callbacks, hint };
}

test("a sanitized hint requires an independent boundary or trusted native exception in the exact authenticated page", () => {
  const { probe, win, heading, callbacks, hint } = probeFixture();
  hint("render-error");
  assert.equal(probe.failure(), null);
  win.document.querySelector = () => heading;
  assert.equal(probe.failure(), "render-error");
  win.document.querySelector = () => null;
  hint("unhandled-error");
  for (const [isTrusted, error] of [
    [false, Error("private")],
    [true, Object.assign(Error(), { name: "ValidationError" })],
    [true, Object.assign(Error(), { isAxiosError: true })],
  ]) {
    callbacks.error({ type: "error", isTrusted, error });
    assert.equal(probe.failure(), null);
  }
  callbacks.unhandledrejection({
    type: "unhandledrejection",
    isTrusted: true,
    reason: Error("private"),
  });
  assert.equal(probe.failure(), "unhandled-error");
  win.location.pathname = "/user/settings";
  assert.equal(probe.failure(), null);
  win.location.pathname = "/notifications";
  win.authService.state.context.user.id = "other";
  assert.equal(probe.failure(), null);
  win.authService.state.context.user.id = "uBmeaz5pX";
  probe.block();
  assert.equal(probe.failure(), null);
});

test("verification refuses unsupported scopes, malformed references and obsolete discovery slots before reading an archive", async () => {
  const {
    readBrowserVerification,
    validBrowserVerification,
  } = require("../factory/observation-browser-evidence.cjs");
  const release = "a".repeat(40);
  const scope = {
    routeKey: "notifications",
    category: "render-error",
    firstObservedAt: "2026-11-29T04:30:00.000Z",
  };
  const key = "discover:" + release + ":functional-browser:2026-11-29T0212Z";
  const view = { state: { sources: { [key]: "lc-" + c.hash(key) } } };
  const store = { read: async () => view, now: () => Date.parse("2026-11-29T16:30:00.000Z") };
  assert.equal(await readBrowserVerification(store, scope, release), null);
  assert.equal(
    await readBrowserVerification(store, { ...scope, routeKey: "other" }, release),
    null
  );
  const proof = { release, lifecycleId: "lc-" + c.hash(key), resultDigest: c.hash("proof") };
  assert.ok(validBrowserVerification(proof, scope));
  assert.ok(!validBrowserVerification({ ...proof, arbitrary: true }, scope));
  assert.ok(!validBrowserVerification(proof, { ...scope, category: "server-error" }));
  assert.ok(!validBrowserVerification(proof, { ...scope, routeKey: "other" }));
});

test("the browser verifier waits for an incomplete second pair and preserves a complete category at expiry", async () => {
  for (const completeFirst of [true, false]) {
    for (const arrives of [true, false]) {
      const { probe, win, heading, callbacks, hint } = probeFixture();
      if (completeFirst) {
        win.document.querySelector = () => heading;
        hint("render-error");
      }
      callbacks.error({ type: "error", error: Error(), isTrusted: true });
      let timeout, frame;
      const clock = {
        setTimeout(fn, ms) {
          assert.equal(ms, 800);
          timeout = fn;
          return 90;
        },
        clearTimeout(id) {
          assert.equal(id, 90);
        },
        requestAnimationFrame(fn) {
          frame = fn;
          return 1;
        },
        cancelAnimationFrame(id) {
          assert.equal(id, 1);
        },
      };
      const result = probe.settle(clock, 800);
      assert.equal(typeof frame, "function");
      if (arrives) {
        hint("unhandled-error");
        frame();
      } else timeout();
      assert.deepEqual(await result, {
        category: completeFirst
          ? arrives
            ? "render-and-unhandled-error"
            : "render-error"
          : arrives
            ? "unhandled-error"
            : null,
        conclusive: completeFirst || arrives,
      });
    }
  }
});
