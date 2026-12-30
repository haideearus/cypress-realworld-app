import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { interpret } from "xstate";
import NavBar from "../NavBar";
import { dataMachine } from "../../machines/dataMachine";

function renderNavBar() {
  const notificationsService = interpret(dataMachine("notifications")).start();

  render(
    <MemoryRouter>
      <NavBar
        drawerOpen={false}
        toggleDrawer={() => {}}
        notificationsService={notificationsService as any}
      />
    </MemoryRouter>
  );
}

function renderNavBarWithDrawer(drawerOpen: boolean, toggleDrawer: () => void) {
  const notificationsService = interpret(dataMachine("notifications")).start();

  return render(
    <MemoryRouter>
      <NavBar
        drawerOpen={drawerOpen}
        toggleDrawer={toggleDrawer}
        notificationsService={notificationsService as any}
      />
    </MemoryRouter>
  );
}

describe("NavBar notifications link", () => {
  test("has an accessible name of 'Notifications'", () => {
    renderNavBar();

    const link = screen.getByRole("link", { name: "Notifications" });
    expect(link).toHaveAttribute("href", "/notifications");
  });
});

describe("NavBar side drawer toggle accessibility", () => {
  test("announces 'open drawer' and aria-expanded false while closed", () => {
    renderNavBarWithDrawer(false, () => {});

    const toggle = screen.getByRole("button", { name: "open drawer" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("announces 'close drawer' and aria-expanded true while open", () => {
    renderNavBarWithDrawer(true, () => {});

    const toggle = screen.getByRole("button", { name: "close drawer" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  test("updates its name and aria-expanded state when the parent changes drawerOpen", () => {
    const { rerender } = renderNavBarWithDrawer(false, () => {});

    expect(screen.getByRole("button", { name: "open drawer" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );

    const notificationsService = interpret(dataMachine("notifications")).start();
    rerender(
      <MemoryRouter>
        <NavBar
          drawerOpen={true}
          toggleDrawer={() => {}}
          notificationsService={notificationsService as any}
        />
      </MemoryRouter>
    );

    const toggle = screen.getByRole("button", { name: "close drawer" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  test("invokes the toggleDrawer callback exactly once per activation", () => {
    const toggleDrawer = vi.fn();
    renderNavBarWithDrawer(false, toggleDrawer);

    const toggle = screen.getByRole("button", { name: "open drawer" });
    toggle.click();

    expect(toggleDrawer).toHaveBeenCalledTimes(1);
  });

  test("keeps the notification link working alongside the drawer toggle", () => {
    renderNavBarWithDrawer(false, () => {});

    const link = screen.getByRole("link", { name: "Notifications" });
    expect(link).toHaveAttribute("href", "/notifications");
  });
});
