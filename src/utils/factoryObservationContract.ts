export const FACTORY_OBSERVATION_VERSION = 1 as const;
export const FACTORY_OBSERVATION_CATEGORIES = [
  "render-error",
  "unhandled-error",
  "server-error",
] as const;
export const FACTORY_OBSERVATION_ROUTES = [
  "transaction-feed",
  "transaction-create",
  "transaction-detail",
  "account-settings",
  "notifications",
  "bank-accounts",
  "other",
] as const;

export type FactoryObservationCategory = (typeof FACTORY_OBSERVATION_CATEGORIES)[number];
export type FactoryObservationRoute = (typeof FACTORY_OBSERVATION_ROUTES)[number];

export function factoryRequestRoute(
  method: string,
  requestPath: string
): FactoryObservationRoute | undefined {
  const path = requestPath.startsWith("/api/") ? requestPath.slice(4) : requestPath;
  if (
    method === "GET" &&
    ["/transactions", "/transactions/public", "/transactions/contacts"].includes(path)
  )
    return "transaction-feed";
  if (method === "POST" && path === "/transactions") return "transaction-create";
  if (
    (["GET", "PATCH"].includes(method) && /^\/transactions\/[A-Za-z0-9_-]{1,48}$/.test(path)) ||
    (method === "POST" && /^\/(likes|comments)\/[A-Za-z0-9_-]{1,48}$/.test(path))
  )
    return "transaction-detail";
  if (["GET", "PATCH"].includes(method) && /^\/users\/[A-Za-z0-9_-]{1,48}$/.test(path))
    return "account-settings";
  if (["GET", "PATCH"].includes(method) && /^\/notifications(?:\/[A-Za-z0-9_-]{1,48})?$/.test(path))
    return "notifications";
  if (
    (["GET", "POST"].includes(method) && path === "/bankAccounts") ||
    (["GET", "DELETE"].includes(method) && /^\/bankAccounts\/[A-Za-z0-9_-]{1,48}$/.test(path))
  )
    return "bank-accounts";
  return undefined;
}
