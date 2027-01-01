import { test, expect } from "vitest";
import { receiverIsCurrentUser } from "../transactionUtils";
import type { User, Transaction } from "../../models";

test("matches when ids are identical nonblank strings", () => {
  const user = { id: "abc123" } as User;
  const transaction = { id: "t1", receiverId: "abc123" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(true);
  expect(user).toEqual({ id: "abc123" });
  expect(transaction).toEqual({ id: "t1", receiverId: "abc123" });
});

test("does not match when ids differ", () => {
  const user = { id: "abc123" } as User;
  const transaction = { id: "t1", receiverId: "xyz789" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({ id: "abc123" });
  expect(transaction).toEqual({ id: "t1", receiverId: "xyz789" });
});

test("does not match when receiverId is missing", () => {
  const user = { id: "abc123" } as User;
  const transaction = { id: "t1" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({ id: "abc123" });
  expect(transaction).toEqual({ id: "t1" });
});

test("does not match when id is missing", () => {
  const user = {} as User;
  const transaction = { id: "t1", receiverId: "abc123" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({});
  expect(transaction).toEqual({ id: "t1", receiverId: "abc123" });
});

test("does not match when both id and receiverId are missing", () => {
  const user = {} as User;
  const transaction = { id: "t1" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({});
  expect(transaction).toEqual({ id: "t1" });
});

test("does not match when both ids are empty strings", () => {
  const user = { id: "" } as User;
  const transaction = { id: "t1", receiverId: "" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({ id: "" });
  expect(transaction).toEqual({ id: "t1", receiverId: "" });
});

test("does not match when both ids are whitespace-only strings", () => {
  const user = { id: "   " } as User;
  const transaction = { id: "t1", receiverId: "   " } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({ id: "   " });
  expect(transaction).toEqual({ id: "t1", receiverId: "   " });
});

test("does not match and does not normalize 'ada' versus ' ada'", () => {
  const user = { id: "ada" } as User;
  const transaction = { id: "t1", receiverId: " ada" } as Transaction;

  const result = receiverIsCurrentUser(user, transaction);

  expect(result).toBe(false);
  expect(user).toEqual({ id: "ada" });
  expect(transaction).toEqual({ id: "t1", receiverId: " ada" });
});
