const { OBSERVATION_SCREENS } = require("../factory/functional-discovery-contract.cjs");

const origin = "https://127.0.0.1:8443";
const fixture = { username: "Heath93", password: "s3cret" };
const routeFixtures = {
  "transaction-feed": ["/", "transaction-list"],
  "transaction-create": ["/transaction/new", "user-list-search-input"],
  "transaction-detail": ["/transaction/J5Fd3dlBEBu", "transaction-detail-header"],
  "account-settings": ["/user/settings", "user-settings-form"],
  notifications: ["/notifications", "notifications-list"],
  "bank-accounts": ["/bankaccounts", "bankaccount-list"],
};

function browserProbe(routeKey, path) {
  let page;
  let exception = false;
  let blocked = false;
  const hints = new Set();
  const current = () =>
    page?.location.origin === origin &&
    page.location.pathname === path &&
    page.authService?.state?.matches("authorized") &&
    page.authService.state.context.user?.id === "uBmeaz5pX";
  function observe(win) {
    page = win;
    const handle = (event) => {
      const error = event.type === "error" ? event.error : event.reason;
      if (
        current() &&
        event.isTrusted &&
        error instanceof win.Error &&
        !error.isAxiosError &&
        !["AbortError", "ValidationError", "CanceledError"].includes(error.name)
      )
        exception = true;
    };
    win.addEventListener("error", handle, true);
    win.addEventListener("unhandledrejection", handle, true);
  }
  function hint(body) {
    if (
      current() &&
      body &&
      Object.keys(body).sort().join() === "category,routeKey,version" &&
      body.version === 1 &&
      body.routeKey === routeKey &&
      ["unhandled-error", "render-error"].includes(body.category)
    )
      hints.add(body.category);
  }
  function showsBoundary() {
    if (!current()) return false;
    const heading = page.document.querySelector("main > h1");
    const home = heading?.nextElementSibling;
    return (
      heading?.textContent === "This screen could not load" &&
      home?.tagName === "A" &&
      home.getAttribute("href") === "/" &&
      home.textContent === "Return home"
    );
  }
  function failure() {
    if (blocked || !current()) return null;
    const render = hints.has("render-error") && showsBoundary();
    const unhandled = exception && hints.has("unhandled-error");
    if (render && unhandled) return "render-and-unhandled-error";
    if (render) return "render-error";
    return unhandled ? "unhandled-error" : null;
  }
  function partial() {
    return (
      hints.has("render-error") !== showsBoundary() || hints.has("unhandled-error") !== exception
    );
  }
  // The two HTTP hints can arrive in either order. Wait for any missing
  // counterpart up to the test's own command timeout and keep complete pairs.
  function settle(clock, timeout) {
    return new Promise((resolve) => {
      let frame;
      function finish() {
        clock.clearTimeout(timer);
        if (frame !== undefined) clock.cancelAnimationFrame(frame);
        const category = failure();
        resolve({
          category,
          conclusive: Boolean(!blocked && current() && (category || !partial())),
        });
      }
      const timer = clock.setTimeout(finish, timeout);
      function sample() {
        if (!blocked && current() && partial()) frame = clock.requestAnimationFrame(sample);
        else finish();
      }
      sample();
    });
  }
  return {
    observe,
    hint,
    failure,
    settle,
    block() {
      blocked = true;
    },
    get blocked() {
      return blocked;
    },
  };
}

function registerObservationChecks(bankAccountRequest) {
  for (const routeKey of OBSERVATION_SCREENS) {
    it("observation-" + routeKey, () => {
      expect(Cypress.config("baseUrl")).to.equal(origin);
      const [path, ready] = routeFixtures[routeKey];
      const probe = browserProbe(routeKey, path);
      // Suppress Cypress's own uncaught-exception failure only in this isolated
      // probe. A successful reproduction requires both the app and browser signals.
      cy.on("uncaught:exception", () => false);
      cy.intercept({ url: "**", middleware: true }, (req) => {
        const url = new URL(req.url);
        if (url.origin !== origin) return req.reply({ statusCode: 204 });
        if (req.method === "GET" || req.method === "HEAD") return;
        if (req.method === "POST" && !url.search) {
          if (url.pathname === "/api/factory/observations") {
            probe.hint(req.body);
            return req.reply({ statusCode: 204 });
          }
          if (
            url.pathname === "/api/login" &&
            Cypress._.isEqual(req.body, { type: "LOGIN", ...fixture })
          ) {
            req.alias = "probeLogin";
            return;
          }
          if (
            url.pathname === "/api/graphql" &&
            bankAccountRequest(req) === "list" &&
            Cypress._.isEqual(req.body.variables ?? {}, {})
          )
            return;
        }
        probe.block();
        return req.reply({ statusCode: 405 });
      });
      cy.visit("/signin", { log: false });
      cy.window({ log: false }).then((win) => win.authService.send("LOGIN", fixture));
      cy.wait("@probeLogin", { log: false }).then(({ response }) => {
        expect(response?.statusCode).to.equal(200);
        expect(response?.body?.user?.id).to.equal("uBmeaz5pX");
      });
      cy.window().should((win) =>
        expect(win.authService.state.matches("authorized")).to.equal(true)
      );
      cy.visit(path, { log: false, onBeforeLoad: probe.observe });
      cy.window().should((win) => {
        expect(win.location.pathname).to.equal(path);
        expect(probe.blocked).to.equal(false);
        expect(
          Boolean(probe.failure() || win.document.querySelector('[data-test="' + ready + '"]'))
        ).to.equal(true);
      });
      cy.window({ log: false }).then(
        (win) =>
          new Cypress.Promise((resolve) =>
            win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()))
          )
      );
      const timeout = Cypress.config("defaultCommandTimeout");
      cy.window({ log: false })
        .then({ timeout: timeout * 2 }, (win) => probe.settle(win, timeout))
        .then(({ category, conclusive }) => {
          expect(conclusive).to.equal(true);
          if (category)
            expect(false, "Functional discovery [" + category + "-" + routeKey + "]").to.equal(
              true
            );
        });
    });
  }
}

module.exports = { registerObservationChecks, browserProbe };
