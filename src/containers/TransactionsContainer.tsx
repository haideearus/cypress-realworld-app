import React from "react";
import { useMachine } from "@xstate/react";
import { Switch, Route } from "react-router";
import debounce from "lodash/debounce";
import { TransactionDateRangePayload, TransactionAmountRangePayload } from "../models";
import TransactionListFilters from "../components/TransactionListFilters";
import TransactionContactsList from "../components/TransactionContactsList";
import { transactionFiltersMachine } from "../machines/transactionFiltersMachine";
import { getDateQueryFields, getAmountQueryFields } from "../utils/transactionUtils";
import TransactionPersonalList from "../components/TransactionPersonalList";
import TransactionPublicList from "../components/TransactionPublicList";

const TransactionsContainer: React.FC = () => {
  const [currentFilters, sendFilterEvent] = useMachine(transactionFiltersMachine);
  const filterAmountRange = React.useMemo(
    () =>
      debounce(
        (payload: TransactionAmountRangePayload) => sendFilterEvent("AMOUNT_FILTER", payload),
        200
      ),
    [sendFilterEvent]
  );
  React.useEffect(() => () => filterAmountRange.cancel(), [filterAmountRange]);

  const resetAmountRange = () => {
    filterAmountRange.cancel();
    sendFilterEvent("AMOUNT_RESET");
  };

  const hasDateRangeFilter = currentFilters.matches({ dateRange: "filter" });
  const hasAmountRangeFilter = currentFilters.matches({
    amountRange: "filter",
  });

  const dateRangeFilters = hasDateRangeFilter && getDateQueryFields(currentFilters.context);
  const amountRangeFilters = hasAmountRangeFilter && getAmountQueryFields(currentFilters.context);

  const Filters = (
    <TransactionListFilters
      dateRangeFilters={dateRangeFilters as TransactionDateRangePayload}
      amountRangeFilters={amountRangeFilters as TransactionAmountRangePayload}
      filterDateRange={(payload) => sendFilterEvent("DATE_FILTER", payload)}
      resetDateRange={() => sendFilterEvent("DATE_RESET")}
      filterAmountRange={filterAmountRange}
      resetAmountRange={resetAmountRange}
    />
  );

  return (
    <Switch>
      <Route exact path="/contacts">
        <TransactionContactsList
          filterComponent={Filters}
          dateRangeFilters={dateRangeFilters as TransactionDateRangePayload}
          amountRangeFilters={amountRangeFilters as TransactionAmountRangePayload}
        />
      </Route>
      <Route exact path="/personal">
        <TransactionPersonalList
          filterComponent={Filters}
          dateRangeFilters={dateRangeFilters as TransactionDateRangePayload}
          amountRangeFilters={amountRangeFilters as TransactionAmountRangePayload}
        />
      </Route>
      <Route exact path="/(public)?">
        <TransactionPublicList
          filterComponent={Filters}
          dateRangeFilters={dateRangeFilters as TransactionDateRangePayload}
          amountRangeFilters={amountRangeFilters as TransactionAmountRangePayload}
        />
      </Route>
    </Switch>
  );
};

export default TransactionsContainer;
