import React from "react";
import axios from "axios";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { interpret } from "xstate";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import MainLayout from "../MainLayout";
import { dataMachine } from "../../machines/dataMachine";
import { httpClient } from "../../utils/asyncUtils";

function mount(children: React.ReactNode = <p>Transactions</p>) {
  const service = interpret(dataMachine("notifications")).start();
  const ui = render(
    <MemoryRouter>
      <MainLayout notificationsService={service as any} authService={service as any}>
        {children}
      </MainLayout>
    </MemoryRouter>
  );
  return ui;
}

let capability: HTMLMetaElement;
beforeEach(() => {
  capability = document.createElement("meta");
  capability.name = "factory-observation-capture";
  capability.content = "enabled";
  document.head.appendChild(capability);
});

test.each(["missing", "false"])(
  "with a %s server capture capability, faults make no requests and preserve the fallback",
  async (value) => {
    if (value === "missing") capability.remove();
    else capability.content = value;
    const post = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", post);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bindResponse = vi.spyOn(httpClient.interceptors.response, "use");
    const { unmount } = mount();
    window.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), { reason: new Error("failed") })
    );
    await expect(
      httpClient.get("/notifications", {
        adapter: async (config) => {
          throw Object.assign(new Error("unavailable"), {
            isAxiosError: true,
            config,
            response: { status: 503 },
          });
        },
      })
    ).rejects.toThrow("unavailable");
    unmount();
    function Broken(): never {
      throw new Error("failed screen");
    }
    mount(<Broken />);
    expect(screen.getByRole("link", { name: /home/i })).toHaveAttribute("href", "/");
    expect(post).not.toHaveBeenCalled();
    expect(bindResponse).not.toHaveBeenCalled();
  }
);

afterEach(() => {
  capability.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

test("a render crash retains a usable fallback and sends only the fault and screen", () => {
  history.replaceState(null, "", "/transaction/private-id?token=sample");
  const post = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", post);
  vi.spyOn(console, "error").mockImplementation(() => {});
  function Broken(): never {
    throw new Error("session=private-value; payment=12345678");
  }
  expect(() => mount(<Broken />)).not.toThrow();
  expect(screen.getByRole("link", { name: /home/i })).toHaveAttribute("href", "/");
  expect(post).toHaveBeenCalledWith(
    "/api/factory/observations",
    expect.objectContaining({
      body: JSON.stringify({
        version: 1,
        category: "render-error",
        routeKey: "transaction-detail",
      }),
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      redirect: "error",
      method: "POST",
    })
  );
});

test("uses the shared API category for a first-party 5xx and preserves the original rejection", async () => {
  history.replaceState(null, "", "/transaction/new?secret=private");
  const post = vi.fn().mockRejectedValue(new Error("observer offline"));
  vi.stubGlobal("fetch", post);
  mount();
  const failure = new Error("synthetic financial details");
  await expect(
    httpClient.get("/transactions", {
      adapter: async (config) => {
        history.replaceState(null, "", "/user/settings");
        throw Object.assign(failure, {
          isAxiosError: true,
          config,
          response: { status: 503, data: "private" },
        });
      },
    })
  ).rejects.toBe(failure);
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
    version: 1,
    category: "server-error",
    routeKey: "transaction-feed",
  });
});

test("a background notifications failure shares the server fingerprint away from its screen", async () => {
  history.replaceState(null, "", "/");
  const post = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", post);
  mount();
  await expect(
    httpClient.get("/notifications?session=synthetic-secret", {
      adapter: async (config) => {
        throw Object.assign(new Error("synthetic private data"), {
          isAxiosError: true,
          config,
          response: { status: 500 },
        });
      },
    })
  ).rejects.toThrow("synthetic private data");
  expect(post).toHaveBeenCalledTimes(1);
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
    version: 1,
    category: "server-error",
    routeKey: "notifications",
  });
});

test("expected login and validation rejections, cancellation and faults after logout send nothing", async () => {
  const post = vi.fn();
  vi.stubGlobal("fetch", post);
  const { unmount } = mount();
  for (const [url, status] of [
    ["/login", 401],
    ["/checkAuth", 503],
    ["/users", 422],
    ["/api/factory/observations", 500],
    ["https://external.invalid/transactions", 503],
  ] as const) {
    await expect(
      httpClient.post(
        url,
        {},
        {
          adapter: async (config) => {
            throw Object.assign(new Error("private"), {
              isAxiosError: true,
              config,
              response: { status },
            });
          },
        }
      )
    ).rejects.toThrow("private");
  }
  const rejected = (reason: unknown) =>
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));
  rejected(new axios.Cancel("cancelled"));
  rejected(new DOMException("cancelled", "AbortError"));
  rejected(Object.assign(new Error("invalid field"), { name: "ValidationError" }));
  rejected(Object.assign(new Error("401"), { isAxiosError: true, response: { status: 401 } }));
  unmount();
  rejected(new Error("logged out"));
  expect(post).not.toHaveBeenCalled();
});

test("an unhandled application rejection omits its payload, suppresses the referrer and stops on unmount", () => {
  history.replaceState(null, "", "/bankaccounts/new?account=synthetic-secret");
  const post = vi.fn().mockImplementation(() => {
    throw new Error("transport unavailable");
  });
  vi.stubGlobal("fetch", post);
  const { unmount } = mount();
  const rejection = Object.assign(new Event("unhandledrejection"), {
    reason: new Error("session=private"),
  });
  window.dispatchEvent(rejection);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1]).toEqual({
    body: JSON.stringify({ version: 1, category: "unhandled-error", routeKey: "bank-accounts" }),
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    mode: "same-origin",
    referrerPolicy: "no-referrer",
    redirect: "error",
    method: "POST",
  });
  unmount();
  window.dispatchEvent(rejection);
  expect(post).toHaveBeenCalledTimes(1);
});
