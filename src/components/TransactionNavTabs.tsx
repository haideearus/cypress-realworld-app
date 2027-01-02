import React from "react";
import { Tabs, Tab } from "@mui/material";
import { Link, useLocation } from "react-router-dom";

export default function TransactionNavTabs() {
  const location = useLocation();

  // Route Lookup for tabs. Keyed on the pathname only so that query
  // strings and hashes do not affect which tab is selected.
  const navUrls: Record<string, number> = {
    "/": 0,
    "/public": 0,
    "/contacts": 1,
    "/personal": 2,
  };

  // Derive the selected tab directly from the current location on every
  // render (including the initial one, browser Back/Forward and direct
  // links) instead of caching it in local state, which previously relied
  // on a nearest-ancestor route match that is always "/" in this app's
  // layout and therefore never updated the selection.
  const value = navUrls[location.pathname] ?? 0;

  return (
    <Tabs
      value={value}
      indicatorColor="secondary"
      textColor="inherit"
      centered
      data-test="nav-transaction-tabs"
    >
      <Tab label="Everyone" component={Link} to="/" data-test="nav-public-tab" />
      <Tab label="Friends" component={Link} to="/contacts" data-test="nav-contacts-tab" />
      <Tab label="Mine" component={Link} to="/personal" data-test="nav-personal-tab" />
    </Tabs>
  );
}
