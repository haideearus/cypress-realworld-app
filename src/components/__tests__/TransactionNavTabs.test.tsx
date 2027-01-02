import React from "react";
import { describe, expect, test } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Router } from "react-router-dom";
import { createMemoryHistory } from "history";
import TransactionNavTabs from "../TransactionNavTabs";

// Mount the tabs directly inside a real in-memory-history Router, exactly
// as they are mounted inside the app's main layout (NavBar renders
// <TransactionNavTabs /> directly under the top-level "/*" route, with no
// intervening Route whose path narrows to "/public", "/contacts" or
// "/personal"). This is the arrangement that exposed the bug: selection
// used to be derived once from `useRouteMatch()`, whose nearest-ancestor
// match is always "/" in this layout.
function renderTabs(initialPath: string) {
  const history = createMemoryHistory({ initialEntries: [initialPath] });
  render(
    <Router history={history}>
      <TransactionNavTabs />
    </Router>
  );
  return history;
}

function selectedTabNames() {
  return screen.getAllByRole("tab").filter((tab) => tab.getAttribute("aria-selected") === "true");
}

describe("TransactionNavTabs selection follows the current location", () => {
  test.each([
    ["/", "Everyone"],
    ["/public", "Everyone"],
    ["/contacts", "Friends"],
    ["/personal", "Mine"],
  ])("direct navigation to %s selects exactly the %s tab", (path, expectedName) => {
    renderTabs(path);

    const selected = selectedTabNames();
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveAccessibleName(expectedName);
  });

  test.each([
    ["/personal?token=secret", "Mine"],
    ["/personal#section", "Mine"],
    ["/contacts?filter=x#y", "Friends"],
  ])("query strings and hashes are ignored when resolving %s", (path, expectedName) => {
    renderTabs(path);

    const selected = selectedTabNames();
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveAccessibleName(expectedName);
  });

  test("clicking a tab still uses the existing links and updates the selection", () => {
    const history = renderTabs("/");

    expect(screen.getByRole("tab", { name: "Everyone" })).toHaveAttribute("aria-selected", "true");

    const friendsTab = screen.getByRole("tab", { name: "Friends" });
    expect(friendsTab.closest("a")).toHaveAttribute("href", "/contacts");
    fireEvent.click(friendsTab);

    expect(history.location.pathname).toBe("/contacts");
    expect(screen.getByRole("tab", { name: "Friends" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);

    const mineTab = screen.getByRole("tab", { name: "Mine" });
    expect(mineTab.closest("a")).toHaveAttribute("href", "/personal");
    fireEvent.click(mineTab);

    expect(history.location.pathname).toBe("/personal");
    expect(screen.getByRole("tab", { name: "Mine" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);
  });

  test("browser Back and Forward keep exactly one tab selected and in sync", () => {
    const history = renderTabs("/");

    act(() => history.push("/contacts"));
    act(() => history.push("/personal"));
    expect(screen.getByRole("tab", { name: "Mine" })).toHaveAttribute("aria-selected", "true");

    act(() => history.goBack());
    expect(history.location.pathname).toBe("/contacts");
    expect(screen.getByRole("tab", { name: "Friends" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);

    act(() => history.goBack());
    expect(history.location.pathname).toBe("/");
    expect(screen.getByRole("tab", { name: "Everyone" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);

    act(() => history.goForward());
    expect(history.location.pathname).toBe("/contacts");
    expect(screen.getByRole("tab", { name: "Friends" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);

    act(() => history.goForward());
    expect(history.location.pathname).toBe("/personal");
    expect(screen.getByRole("tab", { name: "Mine" })).toHaveAttribute("aria-selected", "true");
    expect(selectedTabNames()).toHaveLength(1);
  });
});
