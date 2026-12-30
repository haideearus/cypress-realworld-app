import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import TransactionCreateStepTwo from "../TransactionCreateStepTwo";
import { User, DefaultPrivacyLevel } from "../../models";

const sender: User = {
  id: "sender-1",
  uuid: "1b1b1b1b-1b1b-1b1b-1b1b-1b1b1b1b1b1b",
  firstName: "Sam",
  lastName: "Sender",
  username: "sam",
  password: "secret",
  email: "sam@example.com",
  phoneNumber: "6155551212",
  avatar: "https://example.com/sam.svg",
  defaultPrivacyLevel: DefaultPrivacyLevel.public,
  balance: 0,
  createdAt: new Date(),
  modifiedAt: new Date(),
};

const receiver: User = {
  id: "receiver-1",
  uuid: "2b2b2b2b-2b2b-2b2b-2b2b-2b2b2b2b2b2b",
  firstName: "Rae",
  lastName: "Receiver",
  username: "rae",
  password: "secret",
  email: "rae@example.com",
  phoneNumber: "6155551213",
  avatar: "https://example.com/rae.svg",
  defaultPrivacyLevel: DefaultPrivacyLevel.public,
  balance: 0,
  createdAt: new Date(),
  modifiedAt: new Date(),
};

// Renders the component in a disposable harness with mock callbacks so no
// real app wiring, network calls or persisted data are involved.
function mount() {
  const createTransaction = vi.fn();
  const showSnackbar = vi.fn();
  render(
    <TransactionCreateStepTwo
      sender={sender}
      receiver={receiver}
      createTransaction={createTransaction}
      showSnackbar={showSnackbar}
    />
  );
  return { createTransaction, showSnackbar };
}

const getAmountInput = () => document.getElementById("amount") as HTMLInputElement;
const getDescriptionInput = () =>
  document.getElementById("transaction-create-description-input") as HTMLInputElement;
const getRequestButton = () =>
  document.querySelector('[data-test="transaction-create-submit-request"]') as HTMLButtonElement;
const getPayButton = () =>
  document.querySelector('[data-test="transaction-create-submit-payment"]') as HTMLButtonElement;

const setAmount = (value: string) => {
  fireEvent.change(getAmountInput(), { target: { value } });
};

const setDescription = (value: string) => {
  fireEvent.change(getDescriptionInput(), { target: { value } });
};

const expectBothButtonsDisabled = async () => {
  await waitFor(() => {
    expect(getRequestButton()).toBeDisabled();
    expect(getPayButton()).toBeDisabled();
  });
};

describe("TransactionCreateStepTwo amount/note validation", () => {
  test.each(["0", "0.00"])(
    "keeps both buttons disabled and submits nothing for a %s amount with a valid note",
    async (amount) => {
      const { createTransaction, showSnackbar } = mount();

      setAmount(amount);
      setDescription("Lunch money");

      await expectBothButtonsDisabled();

      // Clicking a disabled submit button must not trigger the action or
      // any success feedback.
      fireEvent.click(getRequestButton());
      fireEvent.click(getPayButton());

      expect(createTransaction).not.toHaveBeenCalled();
      expect(showSnackbar).not.toHaveBeenCalled();
    }
  );

  test("keeps both buttons disabled and submits nothing for a whitespace-only note with a valid amount", async () => {
    const { createTransaction, showSnackbar } = mount();

    setAmount("25");
    setDescription("   ");

    await expectBothButtonsDisabled();

    fireEvent.click(getRequestButton());
    fireEvent.click(getPayButton());

    expect(createTransaction).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  test("keeps the existing protection against a completely empty note", async () => {
    const { createTransaction, showSnackbar } = mount();

    setAmount("25");
    setDescription("");

    await expectBothButtonsDisabled();

    expect(createTransaction).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  test.each(["12.50", "9.99", "0.50"])(
    "keeps both buttons disabled and submits nothing for a %s amount that would lose cents",
    async (amount) => {
      const { createTransaction, showSnackbar } = mount();

      setAmount(amount);
      setDescription("Lunch money");

      await expectBothButtonsDisabled();

      // Clicking a disabled submit button must not trigger the action or
      // any success feedback.
      fireEvent.click(getRequestButton());
      fireEvent.click(getPayButton());

      expect(createTransaction).not.toHaveBeenCalled();
      expect(showSnackbar).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["request", "transaction-create-submit-request"],
    ["payment", "transaction-create-submit-payment"],
  ])(
    "calls the %s action exactly once for a positive amount and a real note",
    async (transactionType, buttonTestId) => {
      const { createTransaction, showSnackbar } = mount();

      setAmount("25");
      setDescription("Dinner last night");

      const button = document.querySelector(`[data-test="${buttonTestId}"]`) as HTMLButtonElement;
      await waitFor(() => expect(button).not.toBeDisabled());

      fireEvent.click(button);

      await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
      expect(createTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType,
          description: "Dinner last night",
          senderId: sender.id,
          receiverId: receiver.id,
        })
      );
      expect(showSnackbar).toHaveBeenCalledTimes(1);
      expect(showSnackbar).toHaveBeenCalledWith(expect.objectContaining({ severity: "success" }));
    }
  );
});

describe("Transaction note and amount boundary checks", () => {
  test.each(["request", "payment"])(
    "allows a note with surrounding spaces on %s",
    async (transactionType) => {
      const { createTransaction, showSnackbar } = mount();
      const description = "  Rent payment ";
      setAmount("25");
      setDescription(description);
      const submit = transactionType === "request" ? getRequestButton() : getPayButton();
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
      expect(createTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ transactionType, description })
      );
      expect(showSnackbar).toHaveBeenCalledTimes(1);
    }
  );

  test.each(["", "abc", "0.00", "12.50", "9.99", "0.50"])(
    "blocks an invalid amount after a valid one (%s)",
    async (amount) => {
      const { createTransaction, showSnackbar } = mount();
      setAmount("25");
      setDescription("Rent payment");
      await waitFor(() => expect(getPayButton()).toBeEnabled());
      setAmount(amount);
      fireEvent.blur(getAmountInput());
      await expectBothButtonsDisabled();
      fireEvent.click(getRequestButton());
      fireEvent.click(getPayButton());
      expect(createTransaction).not.toHaveBeenCalled();
      expect(showSnackbar).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["request", "transaction-create-submit-request"],
    ["payment", "transaction-create-submit-payment"],
  ])(
    "blocks %s for a cents amount, then allows it exactly once after correcting to a whole dollar",
    async (transactionType, buttonTestId) => {
      const { createTransaction, showSnackbar } = mount();
      const button = document.querySelector(`[data-test="${buttonTestId}"]`) as HTMLButtonElement;

      setAmount("12.50");
      setDescription("Dinner last night");
      await expectBothButtonsDisabled();

      // A disabled button must not submit, even while the cents amount is
      // still present in the (editable, unrounded) field.
      fireEvent.click(button);
      expect(createTransaction).not.toHaveBeenCalled();
      expect(showSnackbar).not.toHaveBeenCalled();

      setAmount("12");
      await waitFor(() => expect(button).not.toBeDisabled());

      fireEvent.click(button);

      await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
      expect(createTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType,
          description: "Dinner last night",
          senderId: sender.id,
          receiverId: receiver.id,
        })
      );
      // The amount may be carried as a numeric string or a number depending
      // on the form field plumbing; assert the intended value either way.
      expect(Number(createTransaction.mock.calls[0][0].amount)).toBe(12);
      expect(showSnackbar).toHaveBeenCalledTimes(1);
      expect(showSnackbar).toHaveBeenCalledWith(expect.objectContaining({ severity: "success" }));
    }
  );

  test("treats 25.00 as a valid whole-dollar amount and submits it exactly once", async () => {
    const { createTransaction, showSnackbar } = mount();
    setAmount("25.00");
    setDescription("Dinner last night");

    await waitFor(() => expect(getPayButton()).toBeEnabled());
    fireEvent.click(getPayButton());

    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ transactionType: "payment" })
    );
    expect(Number(createTransaction.mock.calls[0][0].amount)).toBe(25);
    expect(showSnackbar).toHaveBeenCalledTimes(1);
  });

  test("invalidates a previously valid note when replaced with spaces", async () => {
    const { createTransaction, showSnackbar } = mount();
    setAmount("25");
    setDescription("test");
    await waitFor(() => expect(getPayButton()).toBeEnabled());
    setDescription("    ");
    fireEvent.blur(getDescriptionInput());
    await expectBothButtonsDisabled();
    fireEvent.click(getRequestButton());
    fireEvent.click(getPayButton());
    expect(createTransaction).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalled();
  });
});
