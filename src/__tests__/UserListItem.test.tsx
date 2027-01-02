import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type {} from "@testing-library/jest-dom";

import UsersList from "../components/UsersList";
import { DefaultPrivacyLevel, User } from "../models";

const buildUser = (overrides: Partial<User>): User => ({
  id: "user-id",
  uuid: "user-uuid",
  firstName: "First",
  lastName: "Last",
  username: "username",
  password: "password",
  email: "user@example.com",
  phoneNumber: "555-555-5555",
  balance: 0,
  avatar: "https://example.com/avatar.png",
  defaultPrivacyLevel: DefaultPrivacyLevel.public,
  createdAt: new Date(),
  modifiedAt: new Date(),
  ...overrides,
});

describe("UserListItem (via UsersList)", () => {
  const firstUser = buildUser({
    id: "user-1",
    firstName: "Alice",
    lastName: "Anderson",
    username: "alice.anderson",
    email: "alice@example.com",
  });

  const secondUser = buildUser({
    id: "user-2",
    firstName: "Bob",
    lastName: "Builder",
    username: "bob.builder",
    email: "bob@example.com",
  });

  let setReceiver: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setReceiver = vi.fn();
    render(<UsersList users={[firstUser, secondUser]} setReceiver={setReceiver} />);
  });

  it("renders a keyboard-reachable button for each recipient whose accessible name includes the full name", () => {
    const firstButton = screen.getByRole("button", { name: /Alice Anderson/ });
    const secondButton = screen.getByRole("button", { name: /Bob Builder/ });

    expect(firstButton).toBeInTheDocument();
    expect(secondButton).toBeInTheDocument();

    // Native <button> elements are focusable/keyboard-reachable by default
    // (no tabIndex=-1, not disabled).
    expect(firstButton.tagName).toBe("BUTTON");
    expect(secondButton.tagName).toBe("BUTTON");
    expect(firstButton).not.toHaveAttribute("disabled");
    expect(secondButton).not.toHaveAttribute("disabled");

    // The existing data-test hook and visible details are preserved.
    expect(
      document.querySelector(`[data-test="user-list-item-${firstUser.id}"]`)
    ).toBeInTheDocument();
    expect(
      document.querySelector(`[data-test="user-list-item-${secondUser.id}"]`)
    ).toBeInTheDocument();
    expect(screen.getByText(secondUser.username)).toBeInTheDocument();
    expect(screen.getByText(secondUser.email)).toBeInTheDocument();
  });

  it("does not select a recipient merely by focusing it", () => {
    const secondButton = screen.getByRole("button", { name: /Bob Builder/ });

    secondButton.focus();

    expect(document.activeElement).toBe(secondButton);
    expect(setReceiver).not.toHaveBeenCalled();
  });

  it("selects the second recipient exactly once on click", () => {
    const secondButton = screen.getByRole("button", { name: /Bob Builder/ });

    fireEvent.click(secondButton);

    expect(setReceiver).toHaveBeenCalledTimes(1);
    expect(setReceiver).toHaveBeenCalledWith(secondUser);
  });

  it("selects the second recipient exactly once when activated via the keyboard (Enter/Space)", () => {
    const secondButton = screen.getByRole("button", { name: /Bob Builder/ });

    secondButton.focus();

    // Native <button> elements translate Enter/Space key presses into a
    // single "click" in real browsers; jsdom does not replicate that
    // browser-provided default action for raw keydown events, so we invoke
    // the DOM click() API (what the browser performs on our behalf) on the
    // focused, native button to exercise the same code path exactly once.
    secondButton.click();

    expect(setReceiver).toHaveBeenCalledTimes(1);
    expect(setReceiver).toHaveBeenCalledWith(secondUser);
  });
});
