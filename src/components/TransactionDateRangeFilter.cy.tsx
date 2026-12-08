import * as React from "react";
import { addDays, startOfDay } from "date-fns";
import TransactionDateRangeFilter from "./TransactionDateRangeFilter";
import { endOfDayUTC } from "../utils/transactionUtils";

describe("Transaction Date Range Filter", () => {
  it("should default to ALL", () => {
    const filterDateRangeSpy = cy.spy();
    const resetDateRangeSpy = cy.spy();

    cy.mount(
      <TransactionDateRangeFilter
        filterDateRange={filterDateRangeSpy}
        dateRangeFilters={{}}
        resetDateRange={resetDateRangeSpy}
      />
    );
    cy.get("[data-test='transaction-list-filter-date-range-button']").should("contain", "ALL");
  });

  it("should render a defined date range filter", () => {
    const filterDateRangeSpy = cy.spy();
    const resetDateRangeSpy = cy.spy();
    const dateRangeFilters = {
      dateRangeStart: "2018-01-01T00:00:00.000Z",
      dateRangeEnd: "2030-12-05T23:59:59.999Z",
    };

    cy.mount(
      <TransactionDateRangeFilter
        filterDateRange={filterDateRangeSpy}
        dateRangeFilters={dateRangeFilters}
        resetDateRange={resetDateRangeSpy}
      />
    );
    cy.get("[data-test='transaction-list-filter-date-range-button']").should(
      "have.text",
      "Date: Jan, 1 2018 - Dec, 5 2030"
    );
  });

  it("should set a date range filter", () => {
    const filterDateRangeSpy = cy.spy();
    const resetDateRangeSpy = cy.spy();
    const dateRangeStart = startOfDay(new Date(2014, 1, 1));
    const dateRangeEnd = endOfDayUTC(addDays(dateRangeStart, 1));

    cy.mount(
      <TransactionDateRangeFilter
        filterDateRange={filterDateRangeSpy}
        dateRangeFilters={{}}
        resetDateRange={resetDateRangeSpy}
      />
    );

    // @ts-ignore
    cy.pickDateRange(dateRangeStart, dateRangeEnd);
  });
});
