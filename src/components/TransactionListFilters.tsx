import React from "react";
import { styled } from "@mui/material/styles";
import { Paper, Grid } from "@mui/material";
import { TransactionDateRangePayload, TransactionAmountRangePayload } from "../models";
import TransactionListDateRangeFilter from "./TransactionDateRangeFilter";
import TransactionListAmountRangeFilter from "./TransactionListAmountRangeFilter";

const PREFIX = "TransactionListFilters";

const classes = {
  paper: `${PREFIX}-paper`,
};

const StyledPaper = styled(Paper)(({ theme }) => ({
  [`&.${classes.paper}`]: {
    padding: theme.spacing(2),
    display: "flex",
    overflow: "auto",
    flexDirection: "column",
  },
}));

export type TransactionListFiltersProps = {
  filterDateRange: (payload: TransactionDateRangePayload) => void;
  resetDateRange: () => void;
  filterAmountRange: (payload: TransactionAmountRangePayload) => void;
  resetAmountRange: () => void;
  dateRangeFilters: TransactionDateRangePayload;
  amountRangeFilters: TransactionAmountRangePayload;
};

const TransactionListFilters: React.FC<TransactionListFiltersProps> = ({
  filterDateRange,
  resetDateRange,
  filterAmountRange,
  resetAmountRange,
  dateRangeFilters,
  amountRangeFilters,
}) => {
  return (
    <StyledPaper className={classes.paper} elevation={0}>
      <Grid
        container
        direction="row"
        justifyContent="flex-start"
        alignItems="flex-start"
        spacing={1}
      >
        <Grid item>
          <TransactionListDateRangeFilter
            filterDateRange={filterDateRange}
            dateRangeFilters={dateRangeFilters}
            resetDateRange={resetDateRange}
          />
        </Grid>
        <Grid item>
          <TransactionListAmountRangeFilter
            filterAmountRange={filterAmountRange}
            amountRangeFilters={amountRangeFilters}
            resetAmountRange={resetAmountRange}
          />
        </Grid>
      </Grid>
    </StyledPaper>
  );
};

export default TransactionListFilters;
