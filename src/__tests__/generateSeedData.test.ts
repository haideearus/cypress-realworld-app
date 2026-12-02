import { describe, expect, it, beforeEach } from "vitest";
import {
  buildDatabase,
  createFakeComment,
  createFakeLike,
  createFakeUser,
  createSeedNotifications,
  randomContactsForUser,
  userbaseSize,
  contactsPerUser,
  totalTransactions,
  bankAccountsPerUser,
  totalLikes,
  totalComments,
  totalNotifications,
  totalBankTransfers,
} from "../../scripts/seedDataUtils";
import { TDatabase } from "../../backend/database";
import {
  DefaultPrivacyLevel,
  PaymentNotificationStatus,
  Transaction,
  TransactionStatus,
} from "../models";

describe("Seed Database", () => {
  let database: TDatabase;
  beforeEach(() => {
    database = buildDatabase();
  });

  it("should contain a list of users", () => {
    expect(database).toHaveProperty("users");
    expect(database.users.length).toBe(userbaseSize);
  });

  it("should contain a list of contacts", () => {
    expect(database).toHaveProperty("contacts");
    expect(database.contacts.length).toBe(contactsPerUser * userbaseSize);
  });

  it("should contain a list of bankaccounts", () => {
    expect(database).toHaveProperty("bankaccounts");
    expect(database.bankaccounts.length).toBe(bankAccountsPerUser * userbaseSize);
  });

  it("should contain a list of transactions", () => {
    expect(database).toHaveProperty("transactions");
    expect(database.transactions.length).toBe(totalTransactions);
  });

  it("should contain a list of likes", () => {
    expect(database).toHaveProperty("likes");
    expect(database.likes.length).toBe(totalLikes);
  });

  it("should contain a list of comments", () => {
    expect(database).toHaveProperty("comments");
    expect(database.comments.length).toBe(totalComments);
  });

  it("should contain a list of notifications", () => {
    expect(database).toHaveProperty("notifications");
    expect(database.notifications.length).toBeGreaterThanOrEqual(totalNotifications);
  });

  it("should contain a list of bank transfers", () => {
    expect(database).toHaveProperty("banktransfers");
    expect(database.banktransfers.length).toBeLessThanOrEqual(totalBankTransfers);
  });
});

describe("Seed contacts", () => {
  const owner = createFakeUser();

  it("returns no contacts when the owner is the only user", () => {
    expect(randomContactsForUser([owner], owner)).toEqual([]);
  });

  it("counts each eligible user once and caps the result at the available peers", () => {
    const peers = Array.from({ length: contactsPerUser + 1 }, () => createFakeUser());
    for (const available of [peers.slice(0, 1), peers]) {
      const roster = [owner, ...available, ...available, owner];
      const selected = randomContactsForUser(roster, owner).map((user) => user.id);
      expect(selected).toHaveLength(Math.min(contactsPerUser, available.length));
      expect(new Set(selected).size).toBe(selected.length);
      expect(available.map((user) => user.id)).toEqual(expect.arrayContaining(selected));
    }
  });
});

describe("Seed notifications", () => {
  const date = new Date("2026-01-01T00:00:00Z");
  const transaction: Transaction = {
    id: "public-payment",
    uuid: "00000000-0000-4000-8000-000000000001",
    senderId: "sender",
    receiverId: "receiver",
    source: "",
    description: "Payment",
    amount: 100,
    privacyLevel: DefaultPrivacyLevel.public,
    status: TransactionStatus.complete,
    createdAt: date,
    modifiedAt: date,
  };

  it.each(["like", "comment"])("skips a missing %s and keeps valid notifications", (missing) => {
    const user = createFakeUser();
    const like = createFakeLike("sender", transaction.id);
    const comment = createFakeComment("receiver", transaction.id);
    const notifications = createSeedNotifications(
      [user],
      [transaction],
      missing === "like" ? [] : [like],
      missing === "comment" ? [] : [comment]
    );
    const reference = { userId: user.id, transactionId: transaction.id };

    expect(notifications).toMatchObject([
      { ...reference, ...(missing === "like" ? { commentId: comment.id } : { likeId: like.id }) },
      { ...reference, status: PaymentNotificationStatus.requested },
      { ...reference, status: PaymentNotificationStatus.received },
    ]);
  });

  it("returns no notifications without an eligible transaction", () => {
    const user = createFakeUser();
    const privateTransaction = { ...transaction, privacyLevel: DefaultPrivacyLevel.private };

    expect(createSeedNotifications([user], [privateTransaction], [], [])).toEqual([]);
  });
});
