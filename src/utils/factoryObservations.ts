import axios from "axios";
import { httpClient } from "./asyncUtils";
import {
  FACTORY_OBSERVATION_VERSION,
  FactoryObservationCategory,
  FactoryObservationRoute,
  factoryRequestRoute,
} from "./factoryObservationContract";

function captureEnabled() {
  return (
    document.head.querySelector('meta[name="factory-observation-capture"][content="enabled"]') !==
    null
  );
}

function currentScreen(): FactoryObservationRoute {
  const path = window.location.pathname.replace(/\/$/, "") || "/";
  switch (path) {
    case "/":
    case "/public":
    case "/contacts":
    case "/personal":
      return "transaction-feed";
    case "/transaction/new":
      return "transaction-create";
    case "/user/settings":
      return "account-settings";
    case "/notifications":
      return "notifications";
  }
  if (/^\/transaction\/[^/]+$/.test(path)) return "transaction-detail";
  if (/^\/bankaccounts(?:\/|$)/.test(path)) return "bank-accounts";
  return "other";
}

export async function recordBrowserObservation(
  category: FactoryObservationCategory,
  routeKey = currentScreen()
): Promise<void> {
  if (!captureEnabled()) return;
  try {
    await window.fetch("/api/factory/observations", {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: FACTORY_OBSERVATION_VERSION, category, routeKey }),
    });
  } catch {
    // Reporting is independent of the operation the user was performing.
  }
}

function unexpectedError(error: unknown) {
  return (
    error instanceof Error &&
    !axios.isAxiosError(error) &&
    !axios.isCancel(error) &&
    error.name !== "AbortError" &&
    error.name !== "ValidationError"
  );
}

export function observeAuthenticatedBrowser(): (() => void) | undefined {
  if (!captureEnabled()) return;
  let active = true;
  const screens = new WeakMap<object, FactoryObservationRoute>();
  const onError = (event: ErrorEvent) => {
    if (unexpectedError(event.error)) void recordBrowserObservation("unhandled-error");
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    if (unexpectedError(event.reason)) void recordBrowserObservation("unhandled-error");
  };

  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const request = httpClient.interceptors.request.use((config) => {
    const path = config.url?.split(/[?#]/, 1)[0] || "";
    if (
      active &&
      config.baseURL === httpClient.defaults.baseURL &&
      /^\/(?:transactions|contacts|users|bankAccounts|bankTransfers|notifications|comments|likes|graphql|avatars)(?:\/|$)/.test(
        path
      ) &&
      !(path === "/users" && config.method === "post")
    ) {
      screens.set(
        config,
        factoryRequestRoute((config.method || "GET").toUpperCase(), path) ?? currentScreen()
      );
    }
    return config;
  });
  const response = httpClient.interceptors.response.use(undefined, (error: unknown) => {
    if (active && axios.isAxiosError(error) && !axios.isCancel(error)) {
      const status = error.response?.status;
      const screen = error.config && screens.get(error.config);
      if (screen && status !== undefined && status >= 500 && status < 600) {
        void recordBrowserObservation("server-error", screen);
      }
    }
    return Promise.reject(error);
  });

  return () => {
    active = false;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    httpClient.interceptors.request.eject(request);
    httpClient.interceptors.response.eject(response);
  };
}
