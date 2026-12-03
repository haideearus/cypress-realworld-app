import { createHash, timingSafeEqual } from "crypto";
import express, { Request, RequestHandler } from "express";
import {
  FACTORY_OBSERVATION_VERSION,
  factoryRequestRoute,
} from "../src/utils/factoryObservationContract";
import {
  FactoryFault,
  FactoryObservations,
  isFactoryFault,
  ObservationSource,
} from "./factory-observations";
import {
  isConfirmedTrialFeed,
  type ObservationTrialFault,
} from "./factory-observation-trial-fault";

type CaptureResult = Awaited<ReturnType<FactoryObservations["recordObservation"]>>;
type PendingCapture = {
  fault: FactoryFault;
  source: ObservationSource;
  count: number;
  response: Promise<CaptureResult>;
  finish: (result: CaptureResult) => void;
};

export type FactoryObservationRuntime = {
  store: FactoryObservations;
  capture: boolean;
  collectorSecret?: string;
  trialFault?: ObservationTrialFault;
  onActivity?: () => void;
};

function signedIn(req: Request) {
  // The Passport identity came from the signed server session. Do not mount
  // Passport's business-state deserializer on the observation router.
  const user = (req.session as typeof req.session & { passport?: { user?: unknown } })?.passport
    ?.user;
  return typeof user === "string" && user.length > 0;
}

function secretDigest(value: string) {
  return createHash("sha256").update(value).digest();
}

export function factoryObservationRoutes(
  runtime: FactoryObservationRuntime,
  origin: string,
  release: string,
  loadSession: RequestHandler
) {
  const { store, capture, collectorSecret, onActivity } = runtime;
  const collect = express.Router();
  const intake = express.Router();
  const expected = collectorSecret ? secretDigest(collectorSecret) : undefined;
  let browserWindow = 0;
  let browserAttempts = 0;
  let checkingSession = false;
  let draining = false;
  let captureLimited = false;
  let captureHold: string | null = null;
  const pending = new Map<string, PendingCapture>();

  async function drain() {
    // This metadata-only queue has at most one entry per fixed fault and route.
    // Only one write can contend for the app's pool at a time.
    while (pending.size) {
      const first = pending.entries().next().value as [string, PendingCapture];
      const [key, queued] = first;
      pending.delete(key);
      const result = await Promise.resolve()
        .then(() => store.recordObservation(queued.fault, release, queued.source, queued.count))
        .catch(() => ({ status: "held", reason: "store-unavailable" }) as const);
      const hold = result.status === "held" ? result.reason : null;
      if (hold && hold !== captureHold)
        console.warn("Factory observation capture held (" + hold + ")");
      captureHold = hold;
      queued.finish(result);
    }
    draining = false;
  }

  function record(fault: FactoryFault, source: ObservationSource) {
    const key = fault.category + "/" + fault.routeKey;
    const queued = pending.get(key);
    if (queued) {
      if (queued.count < 2147483647) queued.count++;
      else captureLimited = true;
      if (source === "server-confirmed") queued.source = source;
      return queued.response;
    }
    let finish!: PendingCapture["finish"];
    const response = new Promise<CaptureResult>((resolve) => {
      finish = resolve;
    });
    pending.set(key, { fault, source, count: 1, response, finish });
    if (!draining) {
      draining = true;
      void drain();
    }
    return response;
  }

  const requireCollector: RequestHandler = (req, res, next) => {
    res.set("cache-control", "no-store");
    if (!expected) {
      res.sendStatus(404);
      return;
    }
    const token = /^Bearer ([!-~]{32,256})$/.exec(req.get("authorization") || "")?.[1];
    if (!token || !timingSafeEqual(secretDigest(token), expected)) {
      res.sendStatus(401);
      return;
    }
    if (req.originalUrl.includes("?")) {
      res.sendStatus(400);
      return;
    }
    next();
  };
  collect.get("/status", requireCollector, async (_req, res) => {
    try {
      res.json({
        ...(await store.readStatus()),
        captureEnabled: capture,
        captureLimited,
        captureHold,
        pendingGroups: pending.size,
      });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  collect.get("/:id", requireCollector, async (req, res) => {
    try {
      const result = await store.readReceipt(req.params.id);
      if (result) res.json(result);
      else res.sendStatus(404);
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  intake.post(
    "/",
    (req, res, next) => {
      res.set("cache-control", "no-store");
      if (!capture) return void res.sendStatus(404);
      if (req.get("origin") !== origin) return void res.sendStatus(403);
      if (!/(^|; *)connect\.sid=/.test(req.get("cookie") || "")) return void res.sendStatus(401);
      if (req.originalUrl.includes("?") || !req.is("application/json"))
        return void res.sendStatus(400);

      next();
    },
    (req, res, next) => {
      // Only one browser intake may use the session store at a time.
      if (checkingSession) {
        captureLimited = true;
        return void res.sendStatus(503);
      }
      checkingSession = true;
      const releaseSession = () => {
        checkingSession = false;
      };
      // Keep the bound until the lookup completes even if its client disconnects.
      loadSession(req, res, (error?: unknown) => {
        releaseSession();
        if (error) return void res.sendStatus(503);
        if (!signedIn(req)) return void res.sendStatus(401);
        const window = Math.floor(Date.now() / 60000);
        if (window !== browserWindow) {
          browserWindow = window;
          browserAttempts = 0;
        }
        // A shared anonymous browser ceiling requires no session or user identifiers.
        if (++browserAttempts > 120) {
          captureLimited = true;
          return void res.sendStatus(429);
        }
        next();
      });
    },
    express.json({ limit: 256, strict: true, inflate: false }),
    async (req, res) => {
      if (!isFactoryFault(req.body)) return void res.sendStatus(400);
      const result = await record(req.body, "browser-hint");
      if (result.status === "recorded") res.sendStatus(204);
      else res.sendStatus(result.reason === "storage-limit" ? 507 : 503);
    }
  );
  intake.use(((error, _req, res, _next) => {
    res.sendStatus(error?.type === "entity.too.large" ? 413 : 400);
  }) as express.ErrorRequestHandler);

  const serverErrors: RequestHandler = (req, res, next) => {
    if ((capture || onActivity) && signedIn(req)) {
      const routeKey = req.path.startsWith("/api/")
        ? factoryRequestRoute(req.method, req.path)
        : undefined;
      if (routeKey) {
        res.once("finish", () => {
          if (onActivity)
            void Promise.resolve()
              .then(onActivity)
              .catch(() => {});
          if (
            capture &&
            res.statusCode >= 500 &&
            res.statusCode <= 599 &&
            !isConfirmedTrialFeed(res)
          )
            void record(
              { version: FACTORY_OBSERVATION_VERSION, category: "server-error", routeKey },
              "server-confirmed"
            );
        });
      }
    }
    next();
  };
  return { collect, intake, serverErrors };
}
