import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler, Response } from "express";

// Public commitments from the original bounded trial. Its opt-in is never reusable.
export const originalTrial = Object.freeze({
  release: "3b8852aa0fae772a786eff752e5e9284afa1750a",
  scope: "15dbbd55c4e80fff1b6f806f8abdf0e83d96e7bc2418fce0d4784d0a4f05cfe2",
  accountIdSha256: "47c7871689b7d1d0e21698c81d383fd92daea9907d85e885311c6792427349c1",
  optInCommitment: "f1e2b22e9daa1f53fab38a13114ca7e058da837f06ee51e7d15313bc0a5613bd",
});
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const maxWindowMs = 30 * 60_000;

export type ObservationTrialFaultRoute = "transaction-feed" | "notifications";
export type ObservationTrialFault = Readonly<
  {
    scopeDigest: string;
    startsAt: string;
    expiresAt: string;
    optInSha256: string;
  } & ({ accountId: string } | { accountIdSha256: string; release: string })
>;

const confirmedFeedResponses = new WeakSet<Response>();
export function isConfirmedTrialFeed(res: Response) {
  return confirmedFeedResponses.has(res);
}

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
  const accountField = value?.version === 2 ? "accountIdSha256" : "accountId";
  const fields = ["version", "release", accountField, "startsAt", "expiresAt", "optInSha256"];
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
  const { version, release, startsAt, expiresAt, optInSha256 } = value;
  const account = value[accountField];
  if (
    (version !== 1 && version !== 2) ||
    typeof release !== "string" ||
    !sha.test(release) ||
    release !== deployedRelease ||
    release === "0".repeat(40) ||
    typeof account !== "string" ||
    typeof optInSha256 !== "string" ||
    !digest.test(optInSha256) ||
    !time(startsAt) ||
    !time(expiresAt) ||
    !Number.isFinite(now)
  )
    return undefined;
  if (version === 1 && !/^[A-Za-z0-9_-]{1,48}$/.test(account)) return undefined;
  if (
    version === 2 &&
    (account !== originalTrial.accountIdSha256 ||
      release === originalTrial.release ||
      hash(optInSha256) === originalTrial.optInCommitment)
  )
    return undefined;
  const duration = Date.parse(expiresAt) - Date.parse(startsAt);
  if (duration <= 0 || duration > maxWindowMs || Date.parse(expiresAt) <= now) return undefined;
  const scopeDigest = hash(
    JSON.stringify([version, release, account, startsAt, expiresAt, optInSha256])
  );
  const identity = version === 1 ? { accountId: account } : { accountIdSha256: account, release };
  return Object.freeze({ scopeDigest, ...identity, startsAt, expiresAt, optInSha256 });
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
      req.isAuthenticated?.() !== true ||
      typeof req.user?.id !== "string" ||
      !open()
    )
      return next();
    const accountMatches =
      "accountIdSha256" in config
        ? hash(req.user.id) === config.accountIdSha256
        : req.user.id === config.accountId;
    if (!accountMatches) return next();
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
      .then(() => !res.destroyed && open() && consume(config, route))
      .catch(() => false)
      .then((accepted) => {
        if (res.destroyed) return;
        if (accepted !== true) return next();
        if ("accountIdSha256" in config && route === "transaction-feed") {
          // PostgreSQL selected this fault and confirmed its release inside the window.
          confirmedFeedResponses.add(res);
        } else if (!open()) return next();
        res.set("cache-control", "no-store").status(503).json({ error: "Request failed" });
      });
  };
}
