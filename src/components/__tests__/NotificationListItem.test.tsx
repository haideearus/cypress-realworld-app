import React from "react";
import { describe, expect, test, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import NotificationListItem from "../NotificationListItem";
import { NotificationResponseItem, PaymentNotificationStatus } from "../../models";

// Forces MUI's useMediaQuery(theme.breakpoints.only("xs")) to resolve to a
// fixed value for the lifetime of a test, regardless of the query string it
// is asked to evaluate, so both the narrow ("xs") and wide layouts can be
// exercised deterministically under jsdom.
const mockMatchMedia = (matches: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
};

afterEach(() => {
  vi.restoreAllMocks();
});

const baseNotification = {
  uuid: "uuid",
  userId: "user-1",
  transactionId: "transaction-1",
  isRead: false,
  createdAt: new Date("2020-01-01T00:00:00.000Z"),
  modifiedAt: new Date("2020-01-01T00:00:00.000Z"),
};

// Two notifications from the same person (a comment and a like), plus a
// like from someone else, a requested payment and a received payment -
// enough variety to prove every row's button has a distinct accessible name
// within a layout.
const notifications: NotificationResponseItem[] = [
  {
    ...baseNotification,
    id: "notification-comment",
    userFullName: "Aliya Hoeger",
    commentId: "comment-1",
  } as NotificationResponseItem,
  {
    ...baseNotification,
    id: "notification-like-same-person",
    userFullName: "Aliya Hoeger",
    likeId: "like-1",
  } as NotificationResponseItem,
  {
    ...baseNotification,
    id: "notification-like-other-person",
    userFullName: "Kenna Cassin",
    likeId: "like-2",
  } as NotificationResponseItem,
  {
    ...baseNotification,
    id: "notification-payment-requested",
    userFullName: "Christop Towne",
    status: PaymentNotificationStatus.requested,
  } as NotificationResponseItem,
  {
    ...baseNotification,
    id: "notification-payment-received",
    userFullName: "Dangelo Jacobs",
    status: PaymentNotificationStatus.received,
  } as NotificationResponseItem,
];

const renderNotifications = (updateNotification: (...args: unknown[]) => void) =>
  render(
    <>
      {notifications.map((notification) => (
        <NotificationListItem
          key={notification.id}
          notification={notification}
          updateNotification={updateNotification}
        />
      ))}
    </>
  );

describe("NotificationListItem accessible button names", () => {
  test("wide layout: each 'Dismiss' button's accessible name includes the sender and message", () => {
    mockMatchMedia(false);
    const updateNotification = vi.fn();
    renderNotifications(updateNotification);

    const names = [
      "Dismiss: Aliya Hoeger commented on a transaction.",
      "Dismiss: Aliya Hoeger liked a transaction.",
      "Dismiss: Kenna Cassin liked a transaction.",
      "Dismiss: Christop Towne requested payment.",
      "Dismiss: Dangelo Jacobs received payment.",
    ];

    const buttons = names.map((name) => screen.getByRole("button", { name }));
    // All five names must be distinct even though two come from the same
    // person, and each button still shows the plain "Dismiss" text.
    expect(new Set(names).size).toBe(names.length);
    buttons.forEach((button) => expect(button).toHaveTextContent("Dismiss"));

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss: Aliya Hoeger liked a transaction." })
    );

    expect(updateNotification).toHaveBeenCalledTimes(1);
    expect(updateNotification).toHaveBeenCalledWith({
      id: "notification-like-same-person",
      isRead: true,
    });
  });

  test("narrow layout: each 'mark as read' button's accessible name includes the sender and message", () => {
    mockMatchMedia(true);
    const updateNotification = vi.fn();
    renderNotifications(updateNotification);

    const names = [
      "mark as read: Aliya Hoeger commented on a transaction.",
      "mark as read: Aliya Hoeger liked a transaction.",
      "mark as read: Kenna Cassin liked a transaction.",
      "mark as read: Christop Towne requested payment.",
      "mark as read: Dangelo Jacobs received payment.",
    ];

    names.forEach((name) => expect(screen.getByRole("button", { name })).toBeInTheDocument());
    expect(new Set(names).size).toBe(names.length);

    fireEvent.click(
      screen.getByRole("button", { name: "mark as read: Kenna Cassin liked a transaction." })
    );

    expect(updateNotification).toHaveBeenCalledTimes(1);
    expect(updateNotification).toHaveBeenCalledWith({
      id: "notification-like-other-person",
      isRead: true,
    });
  });
});
