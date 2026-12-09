import React from "react";
import { styled } from "@mui/material/styles";
import { format as formatDate } from "date-fns";
import { Popover, Chip, useTheme, Drawer, Button, useMediaQuery, colors } from "@mui/material";
import { ArrowDropDown as ArrowDropDownIcon, Cancel as CancelIcon } from "@mui/icons-material";
import Calendar from "react-calendar";

import "react-calendar/dist/Calendar.css";
import { TransactionDateRangePayload, Value, ValuePiece } from "../models";
import { localDateToUTCISOString } from "../utils/transactionUtils";

const PREFIX = "TransactionListDateRangeFilter";

const classes = {
  popover: `${PREFIX}-popover`,
};

const Root = styled("div")(({ theme }) => ({
  [`& .${classes.popover}`]: {
    [theme.breakpoints.down("md")]: {
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    },
  },
}));

const { indigo } = colors;

function calendarDate(isoDate?: string) {
  if (!isoDate) return null;
  const utc = new Date(isoDate);
  if (Number.isNaN(utc.getTime())) return null;

  // The query encodes the calendar day in UTC, independent of the browser time zone.
  const date = new Date(0);
  date.setFullYear(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  date.setHours(0, 0, 0, 0);
  return date;
}

export type TransactionListDateRangeFilterProps = {
  filterDateRange: Function;
  dateRangeFilters: TransactionDateRangePayload;
  resetDateRange: Function;
};

const TransactionListDateRangeFilter: React.FC<TransactionListDateRangeFilterProps> = ({
  filterDateRange,
  dateRangeFilters,
  resetDateRange,
}) => {
  const theme = useTheme();
  const xsBreakpoint = useMediaQuery(theme.breakpoints.only("xs"));
  const start = calendarDate(dateRangeFilters?.dateRangeStart);
  const end = calendarDate(dateRangeFilters?.dateRangeEnd);
  const calendarValue: [Date, Date] | null = start && end ? [start, end] : null;

  const [dateRangeAnchorEl, setDateRangeAnchorEl] = React.useState<HTMLDivElement | null>(null);

  const onCalendarSelect = (val: Value) => {
    if (val && !(val instanceof Date)) {
      const [rangeStart, rangeEnd] = val;
      const calValue = {
        dateRangeStart: localDateToUTCISOString(rangeStart),
        dateRangeEnd: localDateToUTCISOString(rangeEnd),
      };
      filterDateRange(calValue);
      setDateRangeAnchorEl(null);
    }
  };

  const handleDateRangeClick = (event: React.MouseEvent<HTMLDivElement>) => {
    setDateRangeAnchorEl(event.currentTarget);
  };

  const handleDateRangeClose = () => {
    setDateRangeAnchorEl(null);
  };

  const dateRangeOpen = Boolean(dateRangeAnchorEl);
  const dateRangeId = dateRangeOpen ? "date-range-popover" : undefined;

  const formatButtonDate = (date: Date) => formatDate(date, "MMM, d yyyy");

  return (
    <Root>
      {!calendarValue && (
        <Chip
          color="primary"
          variant="outlined"
          onClick={handleDateRangeClick}
          data-test="transaction-list-filter-date-range-button"
          label={"Date: ALL"}
          deleteIcon={<ArrowDropDownIcon />}
          onDelete={handleDateRangeClick}
        />
      )}
      {calendarValue && (
        <Chip
          color="primary"
          variant="outlined"
          onClick={handleDateRangeClick}
          data-test="transaction-list-filter-date-range-button"
          label={`Date: ${calendarValue.map(formatButtonDate).join(" - ")}`}
          deleteIcon={<CancelIcon data-test="transaction-list-filter-date-clear-button" />}
          onDelete={() => resetDateRange()}
        />
      )}
      {!xsBreakpoint && (
        <Popover
          id={dateRangeId}
          open={dateRangeOpen}
          anchorEl={dateRangeAnchorEl}
          onClose={handleDateRangeClose}
          anchorOrigin={{
            vertical: "bottom",
            horizontal: "left",
          }}
          transformOrigin={{
            vertical: "top",
            horizontal: "left",
          }}
          className={classes.popover}
        >
          <RangeCalendar
            onCalendarSelect={onCalendarSelect}
            xsBreakpoint={xsBreakpoint}
            color={indigo}
            dataTest="transaction-list-filter-date-range"
            value={calendarValue}
          />
        </Popover>
      )}
      {xsBreakpoint && (
        <Drawer
          id={dateRangeId}
          open={dateRangeOpen}
          ModalProps={{ onClose: handleDateRangeClose }}
          anchor="bottom"
          data-test="date-range-filter-drawer"
        >
          <Button data-test="date-range-filter-drawer-close" onClick={() => handleDateRangeClose()}>
            Close
          </Button>
          <RangeCalendar
            onCalendarSelect={onCalendarSelect}
            xsBreakpoint={xsBreakpoint}
            color={indigo}
            dataTest="transaction-list-filter-date-range"
            value={calendarValue}
          />
        </Drawer>
      )}
    </Root>
  );
};

export function RangeCalendar({
  onCalendarSelect,
  xsBreakpoint,
  color,
  dataTest,
  value,
}: {
  onCalendarSelect: (value: Value) => void;
  xsBreakpoint: boolean;
  color: Record<string, string>;
  dataTest: string;
  value: Value;
}) {
  const width = xsBreakpoint ? window.innerWidth : 350;
  const height = xsBreakpoint ? window.innerHeight : 300;

  return (
    <div
      data-test={dataTest}
      style={{
        width,
        maxWidth: "100%",
        background: color["400"],
        padding: 8,
        borderRadius: 8,
      }}
    >
      <Calendar onChange={onCalendarSelect} value={value} selectRange={true} />
    </div>
  );
}

export default TransactionListDateRangeFilter;
