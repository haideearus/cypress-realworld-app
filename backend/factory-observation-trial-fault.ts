import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const fields = ["version", "release", "accountId", "startsAt", "expiresAt", "optInSha256"];
const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const maxWindowMs = 30 * 60_000;

export type ObservationTrialFaultRoute = "transaction-feed" | "notifications";
export type ObservationTrialFault = Readonly<{
  scopeDigest: string;
  accountId: string;
  startsAt: string;
  expiresAt: string;
  optInSha256: string;
}>;

const time = (value: unknown) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function readObservationTrialFault(
  env: NodeJS.ProcessEnv,
  deployedRelease: string,
  now = Date.now()
): ObservationTrialFault | undefined {
  const raw = env.FACTORY_OBSERVATION_TRIAL_FAULT;
  if (!raw || Buffer.byteLength(raw) > 1024) return undefined;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(value, field))
  )
    return undefined;
  const tokens = raw.match(/"(?:[^"\\]|\\.)*"|:/g) ?? [];
  if (tokens.filter((token) => token === ":").length !== fields.length) return undefined;
  const { version, release, accountId, startsAt, expiresAt, optInSha256 } = value;
  if (
    version !== 1 ||
    typeof release !== "string" ||
    !sha.test(release) ||
    release !== deployedRelease ||
    release === "0".repeat(40) ||
    typeof accountId !== "string" ||
    !/^[A-Za-z0-9_-]{1,48}$/.test(accountId) ||
    typeof optInSha256 !== "string" ||
    !digest.test(optInSha256) ||
    !time(startsAt) ||
    !time(expiresAt) ||
    !Number.isFinite(now)
  )
    return undefined;
  const duration = Date.parse(expiresAt) - Date.parse(startsAt);
  if (duration <= 0 || duration > maxWindowMs || Date.parse(expiresAt) <= now) return undefined;
  const scopeDigest = createHash("sha256")
    .update(JSON.stringify([version, release, accountId, startsAt, expiresAt, optInSha256]))
    .digest("hex");
  return Object.freeze({ scopeDigest, accountId, startsAt, expiresAt, optInSha256 });
}

const routes = new Map<string, ObservationTrialFaultRoute>([
  ["/transactions", "transaction-feed"],
  ["/notifications", "notifications"],
]);

export function createObservationTrialFault(
  config: ObservationTrialFault,
  consume: (scope: ObservationTrialFault, route: ObservationTrialFaultRoute) => Promise<boolean>,
  now = Date.now
): RequestHandler {
  const start = Date.parse(config.startsAt);
  const end = Date.parse(config.expiresAt);
  const expected = Buffer.from(config.optInSha256, "hex");
  const open = () => {
    const at = now();
    return start <= at && at < end;
  };
  return (req, res, next) => {
    if (
      req.baseUrl !== "/api" ||
      req.method !== "GET" ||
      req.user?.id !== config.accountId ||
      req.isAuthenticated?.() !== true ||
      !open()
    )
      return next();
    const route = routes.get(req.path);
    const optIn = req.get("X-Factory-Observation-Trial");
    if (
      !route ||
      !optIn ||
      !digest.test(optIn) ||
      !timingSafeEqual(createHash("sha256").update(optIn).digest(), expected)
    )
      return next();
    void Promise.resolve()
      .then(() => consume(config, route))
      .catch(() => false)
      .then((accepted) => {
        if (res.destroyed) return;
        if (accepted !== true || !open()) return next();
        res.set("cache-control", "no-store").status(503).json({ error: "Request failed" });
      });
  };
}
