describe("the production website", () => {
  it("logs in through the API on the same HTTPS origin", () => {
    cy.intercept("POST", "**/api/login").as("login");
    cy.visit("/signin");
    cy.get("#username").type("Heath93");
    cy.get("#password").type("s3cret", { log: false });
    cy.get('[data-test="signin-submit"]').click();
    cy.wait("@login").then(({ request, response }) => {
      expect(new URL(request.url).origin).to.equal(new URL(Cypress.config("baseUrl")).origin);
      expect(response.statusCode).to.equal(200);
      expect(response.body.user).not.to.have.property("password");
    });
    cy.location("pathname").should("equal", "/");
    cy.get('[data-test="sidenav-user-full-name"]').should("be.visible");
    cy.reload();
    cy.get('[data-test="sidenav-user-full-name"]').should("be.visible");
  });

  const fixture = Cypress.expose("p11CaptureFixture");
  if (fixture === "true" || fixture === "false") {
    const enabled = fixture === "true";
    it("serves the configured capture capability on every HTML entry point", () => {
      for (const path of ["/", "/index.html", "/signin"]) {
        cy.request(path).then(({ headers, body }) => {
          expect(headers["content-type"]).to.include("text/html");
          expect(headers["cache-control"]).to.include("max-age=0");
          expect(headers.etag).to.be.a("string");
          const doc = new DOMParser().parseFromString(body, "text/html");
          const meta = doc.head.querySelector('meta[name="factory-observation-capture"]');
          expect(meta?.content).to.equal(enabled ? "enabled" : undefined);
        });
      }
      cy.request("/manifest.json")
        .its("headers.content-type")
        .should("include", "application/json");
    });

    it(
      enabled
        ? "delivers a sanitized fault over authenticated HTTPS"
        : "makes no observation request after an authenticated fault",
      () => {
        cy.visit("/signin");
        cy.get("#username").type("Heath93");
        cy.get("#password").type("s3cret", { log: false });
        cy.get('[data-test="signin-submit"]').click();
        cy.get('[data-test="sidenav-user-full-name"]').should("be.visible");
        cy.intercept("GET", "**/api/transactions/contacts*", {
          statusCode: 503,
          body: { message: "private account details" },
        }).as("failedContacts");
        cy.intercept("POST", "**/api/factory/observations").as("observation");
        cy.get('[data-test="nav-contacts-tab"]').click();
        cy.wait("@failedContacts");
        cy.window().its("contactTransactionService.state.value").should("equal", "failure");
        if (!enabled) {
          cy.get("@observation.all").should("have.length", 0);
          return;
        }
        cy.wait("@observation").then(({ request, response }) => {
          expect(request.body).to.deep.equal({
            version: 1,
            category: "server-error",
            routeKey: "transaction-feed",
          });
          expect(request.headers).not.to.have.property("referer");
          expect(response.statusCode).to.equal(204);
        });
      }
    );
  }
});
