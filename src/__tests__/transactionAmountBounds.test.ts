import { expect, test } from "vitest";
import type { Transaction } from "../models";
import { transactionsWithinAmountRange } from "../../backend/database";

const amounts = [0, 499, 500, 501, 1500, 1501];
const cases = [
  [0, 500, [0, 499, 500]],
  [500, 500, [500]],
  [500, 1500, [500, 501, 1500]],
  [1500, 500, [500, 501, 1500]],
  ["0", "500", [0, 499, 500]],
  ["500", "1500", [500, 501, 1500]],
  [null, 500, [0, 499, 500, 501, 1500, 1501]],
  [0, null, [0, 499, 500, 501, 1500, 1501]],
  [null, null, [0, 499, 500, 501, 1500, 1501]],
] as const;

test.each(cases)("amount filter from %s to %s", (lower, upper, expected) => {
  const transactions = amounts.map((amount) => ({ amount }) as Transaction);
  const min = (lower ?? undefined) as unknown as number;
  const max = (upper ?? undefined) as unknown as number;
  const result = transactionsWithinAmountRange(min, max, transactions);
  expect(result.map((row: Transaction) => row.amount)).toEqual(expected);
  expect(transactions.map((row) => row.amount)).toEqual(amounts);
});
