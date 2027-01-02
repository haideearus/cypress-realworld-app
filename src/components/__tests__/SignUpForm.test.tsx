import React from "react";
import { describe, expect, test, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SignUpForm from "../SignUpForm";

afterEach(() => {
  cleanup();
});

// A minimal mocked auth actor satisfying the subset of the xstate Interpreter
// interface that `useActor` relies on (`send` + `subscribe`). No real auth
// machine is interpreted and no network requests are made.
function createMockAuthService() {
  const send = vi.fn();
  const snapshot = { value: "unauthorized", context: {}, matches: () => false } as any;
  const authService = {
    send,
    state: snapshot,
    subscribe(observerOrListener: any) {
      const listener =
        typeof observerOrListener === "function" ? observerOrListener : observerOrListener?.next;
      listener?.(snapshot);
      return { unsubscribe: () => {} };
    },
  };
  return { authService: authService as any, send };
}

const validFields = {
  "First Name": "Mary Jane",
  "Last Name": "O'Brien",
  Username: "mary-jane_99",
  Password: "p@ssword1",
  "Confirm Password": "p@ssword1",
};

function renderSignUpForm() {
  const { authService, send } = createMockAuthService();
  render(
    <MemoryRouter>
      <SignUpForm authService={authService} />
    </MemoryRouter>
  );
  return { send };
}

function setField(label: string, value: string) {
  const input = screen.getByLabelText(new RegExp("^" + label + "\\s*\\*?$")) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

function fillValidForm(overrides: Partial<typeof validFields> = {}) {
  const values = { ...validFields, ...overrides };
  for (const [label, value] of Object.entries(values)) {
    setField(label, value);
  }
}

function getSubmitButton() {
  return document.querySelector('[data-test="signup-submit"]') as HTMLButtonElement;
}

describe("SignUpForm whitespace-only name/username validation", () => {
  test.each([
    { field: "First Name", message: "First Name is required" },
    { field: "Last Name", message: "Last Name is required" },
    { field: "Username", message: "Username is required" },
  ])(
    "treats an all-whitespace $field as missing, shows '$message', keeps Sign Up disabled, and never dispatches SIGNUP",
    async ({ field, message }) => {
      const { send } = renderSignUpForm();

      fillValidForm({ [field]: "    " } as Partial<typeof validFields>);

      await waitFor(() => {
        expect(screen.getByText(message)).toBeInTheDocument();
      });
      expect(getSubmitButton()).toBeDisabled();
      expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "SIGNUP" }));
    }
  );

  test("accepts valid names/username with internal spaces and punctuation and dispatches SIGNUP exactly once", async () => {
    const { send } = renderSignUpForm();

    fillValidForm();

    const submitButton = getSubmitButton();
    await waitFor(() => expect(submitButton).not.toBeDisabled());

    fireEvent.click(submitButton);

    await waitFor(() => expect(send).toHaveBeenCalled());

    const signupCalls = send.mock.calls.filter(([event]) => event?.type === "SIGNUP");
    expect(signupCalls).toHaveLength(1);
    expect(signupCalls[0][0]).toEqual(
      expect.objectContaining({
        type: "SIGNUP",
        firstName: validFields["First Name"],
        lastName: validFields["Last Name"],
        username: validFields["Username"],
        password: validFields["Password"],
      })
    );
  });
});
