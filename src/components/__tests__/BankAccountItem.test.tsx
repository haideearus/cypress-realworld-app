import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import BankAccountListItem from "../BankAccountItem";
import { BankAccount } from "../../models";

const makeBankAccount = (overrides: Partial<BankAccount> = {}): BankAccount => ({
  id: "1",
  uuid: "uuid-1",
  userId: "user-1",
  bankName: "First Demo",
  accountNumber: "123456789",
  routingNumber: "987654321",
  isDeleted: false,
  createdAt: new Date(),
  modifiedAt: new Date(),
  ...overrides,
});

describe("BankAccountListItem delete button accessible name", () => {
  test("names each Delete button after its own bank account, without routing or account numbers", () => {
    const firstAccount = makeBankAccount({ id: "1", bankName: "First Demo" });
    const secondAccount = makeBankAccount({ id: "2", bankName: "Second Demo" });

    render(
      <>
        <BankAccountListItem bankAccount={firstAccount} deleteBankAccount={vi.fn()} />
        <BankAccountListItem bankAccount={secondAccount} deleteBankAccount={vi.fn()} />
      </>
    );

    const firstButton = screen.getByRole("button", { name: "Delete First Demo" });
    const secondButton = screen.getByRole("button", { name: "Delete Second Demo" });

    expect(firstButton).toBeInTheDocument();
    expect(secondButton).toBeInTheDocument();

    // Visible text remains "Delete" and the data-test attribute is preserved.
    expect(firstButton).toHaveTextContent("Delete");
    expect(firstButton).toHaveAttribute("data-test", "bankaccount-delete");
    expect(secondButton).toHaveTextContent("Delete");
    expect(secondButton).toHaveAttribute("data-test", "bankaccount-delete");

    // The accessible name must never leak routing or account numbers.
    const firstAccessibleName = firstButton.getAttribute("aria-label") ?? "";
    expect(firstAccessibleName).not.toContain(firstAccount.routingNumber);
    expect(firstAccessibleName).not.toContain(firstAccount.accountNumber);
    expect(firstAccessibleName).toBe("Delete First Demo");
  });

  test("a deleted account renders no Delete button", () => {
    const deletedAccount = makeBankAccount({
      id: "3",
      bankName: "Third Demo",
      isDeleted: true,
    });

    render(<BankAccountListItem bankAccount={deletedAccount} deleteBankAccount={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Delete Third Demo" })).not.toBeInTheDocument();
  });

  test("clicking the second account's Delete button calls deleteBankAccount once with the second id", () => {
    const firstAccount = makeBankAccount({ id: "1", bankName: "First Demo" });
    const secondAccount = makeBankAccount({ id: "2", bankName: "Second Demo" });
    const deleteBankAccount = vi.fn();

    render(
      <>
        <BankAccountListItem bankAccount={firstAccount} deleteBankAccount={deleteBankAccount} />
        <BankAccountListItem bankAccount={secondAccount} deleteBankAccount={deleteBankAccount} />
      </>
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete Second Demo" }));

    expect(deleteBankAccount).toHaveBeenCalledTimes(1);
    expect(deleteBankAccount).toHaveBeenCalledWith({ id: secondAccount.id });
  });
});
