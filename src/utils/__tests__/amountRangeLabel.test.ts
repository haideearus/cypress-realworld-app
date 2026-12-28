import { test, expect } from "vitest";
import {
  amountToSliderValue,
  amountRangeValueTextLabel,
  amountRangeValueText,
  formatAmountRangeValues,
} from "../transactionUtils";

test("amountRangeValueTextLabel formats 2007 as $20.07", () => {
  expect(amountRangeValueTextLabel(amountToSliderValue(2007))).toBe("$20.07");
});

test("amountRangeValueText formats 2007 as $20.07", () => {
  expect(amountRangeValueText(amountToSliderValue(2007))).toBe("$20.07");
});

test("formatAmountRangeValues formats [2007, 2010] as $20.07 - $20.10", () => {
  expect(formatAmountRangeValues([2007, 2010].map(amountToSliderValue))).toBe("$20.07 - $20.10");
});

test("formatAmountRangeValues formats [1, 50] as $0.01 - $0.50", () => {
  expect(formatAmountRangeValues([1, 50].map(amountToSliderValue))).toBe("$0.01 - $0.50");
});

test("formatAmountRangeValues remains $0 - $1,000 for [0, 100]", () => {
  expect(formatAmountRangeValues([0, 100])).toBe("$0 - $1,000");
});
