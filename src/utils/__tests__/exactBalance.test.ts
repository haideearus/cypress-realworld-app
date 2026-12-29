import { test, expect } from "vitest";
import { hasSufficientFunds, getChargeAmount, getTransferAmount } from "../transactionUtils";
import type { User, Transaction } from "../../models";

const createUser = (balance: number): User => ({ balance }) as User;
const createTransaction = (amount: number): Transaction => ({ amount }) as Transaction;

test("balance of 2500 covers a payment of exactly 2500 cents, leaving zero", () => {
  const user = createUser(2500);
  const transaction = createTransaction(2500);

  expect(hasSufficientFunds(user, transaction)).toBe(true);
  expect(getChargeAmount(user, transaction)).toBe(0);
});

test("balance of 1 covers a payment of exactly 1 cent, leaving zero", () => {
  const user = createUser(1);
  const transaction = createTransaction(1);

  expect(hasSufficientFunds(user, transaction)).toBe(true);
  expect(getChargeAmount(user, transaction)).toBe(0);
});

test("balance of 2499 is insufficient for a payment of 2500, requiring a transfer of 1", () => {
  const user = createUser(2499);
  const transaction = createTransaction(2500);

  expect(hasSufficientFunds(user, transaction)).toBe(false);
  expect(getTransferAmount(user, transaction)).toBe(1);
});

test("balance of 2501 is sufficient for a payment of 2500, leaving 1", () => {
  const user = createUser(2501);
  const transaction = createTransaction(2500);

  expect(hasSufficientFunds(user, transaction)).toBe(true);
  expect(getChargeAmount(user, transaction)).toBe(1);
});
