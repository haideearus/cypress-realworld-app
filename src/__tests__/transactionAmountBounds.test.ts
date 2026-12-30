import { test, expect } from "vitest";
import { transactionsWithinAmountRange } from "../../backend/database";
import type { Transaction } from "../models";

const amounts = [0, 499, 500, 501, 1500, 1501];
const transactions: Transaction[] = amounts.map((amount) => ({ amount }) as Transaction);

const toAmounts = (rows: Transaction[]): number[] =>
  rows.map((t: Transaction) => t.amount as number);

test("returns transactions within 0 to 500", () => {
  const result = transactionsWithinAmountRange(transactions, 0, 500);
  expect(toAmounts(result)).toEqual([0, 499, 500]);
});

test("returns transactions within 500 to 500", () => {
  const result = transactionsWithinAmountRange(transactions, 500, 500);
  expect(toAmounts(result)).toEqual([500]);
});

test("returns transactions within 500 to 1500", () => {
  const result = transactionsWithinAmountRange(transactions, 500, 1500);
  expect(toAmounts(result)).toEqual([500, 501, 1500]);
});

test("reversed bounds 1500 to 500 yield the same result as 500 to 1500", () => {
  const forward = transactionsWithinAmountRange(transactions, 500, 1500);
  const reversed = transactionsWithinAmountRange(transactions, 1500, 500);
  expect(toAmounts(reversed)).toEqual(toAmounts(forward));
});

test("string bounds cast through unknown to number work the same as numeric bounds", () => {
  const minString = "500" as unknown as number;
  const maxString = "1500" as unknown as number;
  const result = transactionsWithinAmountRange(transactions, minString, maxString);
  expect(toAmounts(result)).toEqual([500, 501, 1500]);
});

test("missing min bound returns every row", () => {
  const result = transactionsWithinAmountRange(transactions, undefined as unknown as number, 1500);
  expect(toAmounts(result)).toEqual(toAmounts(transactions));
});

test("missing max bound returns every row", () => {
  const result = transactionsWithinAmountRange(transactions, 0, undefined as unknown as number);
  expect(toAmounts(result)).toEqual(toAmounts(transactions));
});

test("both bounds missing returns every row", () => {
  const result = transactionsWithinAmountRange(
    transactions,
    undefined as unknown as number,
    undefined as unknown as number
  );
  expect(toAmounts(result)).toEqual(toAmounts(transactions));
});
