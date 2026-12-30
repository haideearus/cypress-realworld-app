// The first turn cannot inspect the source or run a type checker. Its only
// contribution is a bounded table of examples. Keep the TypeScript adapter
// under review, outside the mutable checkout. Never execute submitted text.
const amounts = [0, 499, 500, 501, 1500, 1501];
const inputs = [
  [0, 500], [500, 500], [500, 1500], [1500, 500], ["0", "500"],
  ["500", "1500"], [null, 500], [0, null], [null, null],
];

const prompt = [
  "You have one turn. Immediately call submit_regression once. Its source string must contain only a JSON array, without markdown.",
  "The typed test harness calls transactionsWithinAmountRange(amountMin, amountMax, transactions).",
  "The transactions are in this exact order with amounts " + JSON.stringify(amounts) + ".",
  "Provide one [amountMin,amountMax,expectedAmounts] triple for each pair in " + JSON.stringify(inputs) + ".",
  "Use exactly nine triples. Preserve each pair's types, including numeric strings. Each expectedAmounts is an array of numbers in original order.",
  "Endpoints are inclusive even for zero, equal or reversed limits. Convert numeric strings when comparing. A JSON null denotes a missing bound, which returns all six amounts.",
  "The factory will compile these examples into one immutable Vitest test. Do not send code or edit files.",
].join(" ");

function typedTest(cases) {
  const pretty = row => JSON.stringify(row).replaceAll(",", ", ");
  return `import { expect, test } from "vitest";
import type { Transaction } from "../models";
import { transactionsWithinAmountRange } from "../../backend/database";

const amounts = [0, 499, 500, 501, 1500, 1501];
const cases = [
${cases.map(row => "  " + pretty(row) + ",").join("\n")}
] as const;

test.each(cases)("amount filter from %s to %s", (lower, upper, expected) => {
  const transactions = amounts.map((amount) => ({ amount }) as Transaction);
  const min = (lower ?? undefined) as unknown as number;
  const max = (upper ?? undefined) as unknown as number;
  const result = transactionsWithinAmountRange(min, max, transactions);
  expect(result.map((row: Transaction) => row.amount)).toEqual(expected);
  expect(transactions.map((row) => row.amount)).toEqual(amounts);
});
`;
}

// Use the original specification as the oracle, never the candidate implementation.
const rows = inputs.map(([a, b]) => [a, b, amounts.filter(amount =>
  a === null || b === null || (Math.min(+a, +b) <= amount && amount <= Math.max(+a, +b)))]);
const approved = typedTest(rows);

function compileCases(raw) {
  try {
    if (typeof raw !== "string" || Buffer.byteLength(raw) > 8192) return null;
    const cases = JSON.parse(raw);
    if (!Array.isArray(cases) || cases.length !== rows.length) return null;
    const submitted = new Map(cases.map(row => [JSON.stringify(row), row]));
    if (submitted.size !== rows.length) return null;
    const ordered = rows.map(row => submitted.get(JSON.stringify(row)));
    // JSON stringification collapses overflowed numbers to null. Compare typed values too.
    return require("node:util").isDeepStrictEqual(ordered, rows) ? typedTest(ordered) : null;
  } catch {
    return null;
  }
}

module.exports = { prompt, compileCases, approved };
