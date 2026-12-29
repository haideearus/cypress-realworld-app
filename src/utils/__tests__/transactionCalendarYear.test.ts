import { test, expect } from "vitest";
import {
  isoStringToLocalMidnightStart,
  isoStringToLocalMidnightEnd,
  isoStringToLocalDateFull,
} from "../transactionUtils";

test("isoStringToLocalMidnightStart preserves UTC calendar date with local midnight start time", () => {
  const result = isoStringToLocalMidnightStart("2026-12-29T16:47:32.123Z");

  expect(result.getFullYear()).toBe(2026);
  expect(result.getMonth()).toBe(11);
  expect(result.getDate()).toBe(29);
  expect(result.getHours()).toBe(0);
  expect(result.getMinutes()).toBe(0);
  expect(result.getSeconds()).toBe(0);
  expect(result.getMilliseconds()).toBe(0);
});

test("isoStringToLocalMidnightEnd preserves UTC calendar date with local end-of-day time", () => {
  const result = isoStringToLocalMidnightEnd("2026-12-31T12:15:40.750Z");

  expect(result.getFullYear()).toBe(2026);
  expect(result.getMonth()).toBe(11);
  expect(result.getDate()).toBe(31);
  expect(result.getHours()).toBe(23);
  expect(result.getMinutes()).toBe(59);
  expect(result.getSeconds()).toBe(59);
  expect(result.getMilliseconds()).toBe(999);
});

test("isoStringToLocalDateFull preserves UTC calendar date and exact local time", () => {
  const result = isoStringToLocalDateFull("2023-12-31T23:59:59.568Z");

  expect(result.getFullYear()).toBe(2023);
  expect(result.getMonth()).toBe(11);
  expect(result.getDate()).toBe(31);
  expect(result.getHours()).toBe(23);
  expect(result.getMinutes()).toBe(59);
  expect(result.getSeconds()).toBe(59);
  expect(result.getMilliseconds()).toBe(568);
});

test("control: isoStringToLocalDateFull preserves UTC calendar date and exact local time across year/month rollover", () => {
  const result = isoStringToLocalDateFull("2027-01-01T04:05:06.876Z");

  expect(result.getFullYear()).toBe(2027);
  expect(result.getMonth()).toBe(0);
  expect(result.getDate()).toBe(1);
  expect(result.getHours()).toBe(4);
  expect(result.getMinutes()).toBe(5);
  expect(result.getSeconds()).toBe(6);
  expect(result.getMilliseconds()).toBe(876);
});

test("control: isoStringToLocalMidnightStart preserves UTC calendar date on a leap day", () => {
  const result = isoStringToLocalMidnightStart("2024-02-29T11:22:33.099Z");

  expect(result.getFullYear()).toBe(2024);
  expect(result.getMonth()).toBe(1);
  expect(result.getDate()).toBe(29);
  expect(result.getHours()).toBe(0);
  expect(result.getMinutes()).toBe(0);
  expect(result.getSeconds()).toBe(0);
  expect(result.getMilliseconds()).toBe(0);
});
