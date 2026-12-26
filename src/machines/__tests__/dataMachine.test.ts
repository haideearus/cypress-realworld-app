import { interpret } from "xstate";
import { afterEach, describe, expect, test, vi } from "vitest";

import { notificationsMachine } from "../notificationsMachine";
import { httpClient } from "../../utils/asyncUtils";

vi.mock("../../utils/asyncUtils", () => ({
  httpClient: { patch: vi.fn(), get: vi.fn() },
}));

afterEach(() => {
  vi.resetAllMocks();
});

// Regression coverage for ticket #373:
// "Preserve notification dismissals while a previous dismissal is saving."
//
// Two accepted Dismiss clicks on distinct, visible notifications must both be
// saved exactly once, even when the first PATCH request is still in flight
// when the second Dismiss is clicked.

describe("dataMachine UPDATE queueing (notifications dismissals)", () => {
  test("a second dismissal accepted while the first is still saving is queued, not dropped", async () => {
    const patchCalls: Array<{ url: string; data: unknown }> = [];
    let resolveFirstPatch: (() => void) | undefined;

    (httpClient.patch as any).mockImplementation((url: string, data: unknown) => {
      patchCalls.push({ url, data });
      if (patchCalls.length === 1) {
        // Defer the first response so the second Dismiss is accepted while
        // the first save is still pending, as described in the ticket repro.
        return new Promise((resolve) => {
          resolveFirstPatch = () => resolve({ data: { success: true } });
        });
      }
      return Promise.resolve({ data: { success: true } });
    });
    (httpClient.get as any).mockResolvedValue({ data: { results: [], pageData: {} } });

    const service = interpret(notificationsMachine).start();

    // Click Dismiss on the first unread notification.
    service.send({ type: "UPDATE", id: "notif-a", isRead: true } as any);
    // Immediately click Dismiss on the second, distinct unread notification,
    // while the first save is still in flight.
    service.send({ type: "UPDATE", id: "notif-b", isRead: true } as any);

    // The second dismissal must not have been dropped: it is queued rather
    // than sent (the first save is still pending).
    expect(patchCalls).toHaveLength(1);
    expect(service.state.value).toEqual("updating");
    expect(service.state.context.updateQueue).toEqual([{ id: "notif-b", isRead: true }]);

    // Let the first save finish.
    resolveFirstPatch!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The queued second dismissal is now saved too, exactly once.
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[0]).toEqual({
      url: "/notifications/notif-a",
      data: { id: "notif-a", isRead: true },
    });
    expect(patchCalls[1]).toEqual({
      url: "/notifications/notif-b",
      data: { id: "notif-b", isRead: true },
    });
    expect(service.state.context.updateQueue).toEqual([]);

    service.stop();
  });

  test("a single dismissal still saves once and the list is refreshed (no regression)", async () => {
    (httpClient.patch as any).mockResolvedValue({ data: { success: true } });
    (httpClient.get as any).mockResolvedValue({ data: { results: [], pageData: {} } });

    const service = interpret(notificationsMachine).start();
    service.send({ type: "UPDATE", id: "notif-a", isRead: true } as any);

    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(httpClient.patch).toHaveBeenCalledTimes(1);
    expect(httpClient.patch).toHaveBeenCalledWith("/notifications/notif-a", {
      id: "notif-a",
      isRead: true,
    });
    // After a successful save, the machine refreshes the notifications list.
    expect(httpClient.get).toHaveBeenCalled();

    service.stop();
  });

  test("a failed dismissal leaves the entry available for retry with feedback", async () => {
    (httpClient.patch as any).mockRejectedValue(new Error("Could not save notification"));

    const service = interpret(notificationsMachine).start();
    service.send({ type: "UPDATE", id: "notif-a", isRead: true } as any);

    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(service.state.value).toEqual("failure");
    expect(service.state.context.message).toBeTruthy();

    // Retrying (clicking Dismiss again) must be accepted from the failure state.
    (httpClient.patch as any).mockResolvedValue({ data: { success: true } });
    (httpClient.get as any).mockResolvedValue({ data: { results: [], pageData: {} } });
    service.send({ type: "UPDATE", id: "notif-a", isRead: true } as any);
    expect(service.state.value).toEqual("updating");

    service.stop();
  });
});
