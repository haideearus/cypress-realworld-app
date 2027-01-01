import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import UserListSearchForm from "../UserListSearchForm";

const getInput = () =>
  document.querySelector('[data-test="user-list-search-input"]') as HTMLInputElement;

const getForm = () => getInput().closest("form") as HTMLFormElement;

describe("UserListSearchForm", () => {
  test.each([
    ["", "an empty"],
    ["Jane", "a name"],
    ["synthetic.user+test@example.com", "a synthetic email"],
  ])(
    "pressing Enter with %j (%s) query cancels submission, keeps the value and focus, and does not call userListSearch again",
    (query: string) => {
      const userListSearch = vi.fn();
      render(<UserListSearchForm userListSearch={userListSearch} />);

      const input = getInput();
      input.focus();

      if (query) {
        fireEvent.change(input, { target: { value: query } });
      }

      // Submitting as the browser does when Enter is pressed in a text field.
      userListSearch.mockClear();
      const notCancelled = fireEvent.submit(getForm());

      // fireEvent.submit returns false when the event's default action
      // (navigation/reload) was prevented.
      expect(notCancelled).toBe(false);

      // The query value and focus must be preserved after the Enter keypress.
      expect(getInput().value).toBe(query);
      expect(document.activeElement).toBe(getInput());

      // Submitting must not trigger an additional search call.
      expect(userListSearch).not.toHaveBeenCalled();
    }
  );

  test("typing and clearing calls userListSearch exactly once per change with the original query", () => {
    const userListSearch = vi.fn();
    render(<UserListSearchForm userListSearch={userListSearch} />);

    const input = getInput();

    fireEvent.change(input, { target: { value: "Jane" } });
    expect(userListSearch).toHaveBeenCalledTimes(1);
    expect(userListSearch).toHaveBeenLastCalledWith({ q: "Jane" });

    fireEvent.change(input, { target: { value: "" } });
    expect(userListSearch).toHaveBeenCalledTimes(2);
    expect(userListSearch).toHaveBeenLastCalledWith({ q: "" });
  });
});
