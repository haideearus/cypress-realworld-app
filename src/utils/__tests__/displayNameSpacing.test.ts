import { test, expect } from "vitest";
import { formatFullName } from "../transactionUtils";
import type { User } from "../../models";

test("formatFullName trims and joins names, preserving internal spaces", () => {
  const cases: Array<[string, string, string]> = [
    ["  Jo  ", "  Harper ", "Jo Harper"],
    ["  Ana  Maria ", "    ", "Ana  Maria"],
    ["", " Doe ", "Doe"],
    ["", "", ""],
    ["Pat", "Jones", "Pat Jones"],
  ];

  cases.forEach(([firstName, lastName, expected]) => {
    const user = { firstName, lastName } as User;

    expect(formatFullName(user)).toBe(expected);

    expect(user.firstName).toBe(firstName);
    expect(user.lastName).toBe(lastName);
  });
});
