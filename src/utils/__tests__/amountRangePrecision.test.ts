import { test, expect } from "vitest";
import {
  padAmountWithZeros,
  amountToSliderValue,
  amountRangeValueText,
} from "../transactionUtils";

test("padAmountWithZeros(amountToSliderValue(cents)) === cents for 0..100000", () => {
  for (let cents = 0; cents <= 100000; cents++) {
    if (padAmountWithZeros(amountToSliderValue(cents)) !== cents) {
      throw new Error(`Mismatch at cents=${cents}`);
    }
  }
  expect(true).toBe(true);
});

test("2007 stays 2007", () => {
  expect(padAmountWithZeros(amountToSliderValue(2007))).toBe(2007);
});

test("amountRangeValueText for 2007", () => {
  expect(amountRangeValueText(amountToSliderValue(2007))).toBe("$20.07");
});

test("padAmountWithZeros(1) is 1000", () => {
  expect(padAmountWithZeros(1)).toBe(1000);
});

test("padAmountWithZeros(1.0001) is 1001", () => {
  expect(padAmountWithZeros(1.0001)).toBe(1001);
});
