import { User } from "../../../src/models";

describe("Factory browser observations", () => {
  it("makes no observation request after an authenticated feed failure in development", () => {
    cy.task("db:seed");
    cy.intercept("POST", "/api/factory/observations", { statusCode: 204 }).as("observation");
    cy.database("find", "users").then((user: User) => cy.loginByXstate(user.username));
    cy.getBySel("nav-top-new-transaction").should("be.visible");
    cy.intercept("GET", "**/transactions/contacts*", {
      statusCode: 503,
      body: { message: "private account details" },
    }).as("failedContacts");
    cy.getBySel("nav-contacts-tab").click();
    cy.wait("@failedContacts");
    cy.window().its("contactTransactionService.state.value").should("equal", "failure");
    cy.get("@observation.all").should("have.length", 0);
  });
});
