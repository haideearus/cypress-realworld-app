import { join } from "path";
import { RequestHandler, Request } from "express";

type SupervisionResult = { status: number; code: string };
export const githubClockPath = "/_factory/supervision/github-clock";
export const neonClockPath = "/_factory/supervision/neon-clock";

type ClockInput = { headers: Request["headers"]; rawBody: Buffer };
type WakeWindow = { start: (time: number) => number; size: number };
type ClockReceiver = {
  (input: ClockInput & { signal: AbortSignal }): Promise<SupervisionResult>;
  authenticate(input: ClockInput): SupervisionResult & {
    receipt?: string;
    tick?: number;
    wake?: { tick: number };
  };
};

export function createHostedSupervisionRoute(env: NodeJS.ProcessEnv): RequestHandler | undefined {
  if (env.FACTORY_HOSTED_SUPERVISION_ENABLED !== "true") return undefined;
  try {
    const root = join(process.cwd(), "scripts", "factory");
    const { assertSubscriptionEnv } = require(join(root, "cost-guard.cjs"));
    assertSubscriptionEnv(env, false);
    if (env.CLAUDE_CODE_OAUTH_TOKEN) throw new Error("Hosted supervisor must be model-free");
    const { createHostedSupervisor } = require(join(root, "hosted-reserved-supervision.cjs"));
    const { createGitHubClockReceiver, maxClockWebhookBytes } = require(
      join(root, "hosted-github-clock.cjs")
    );
    const { createHostedClockRunner, createNeonClockReceiver, maxNeonClockBytes } = require(
      join(root, "hosted-neon-clock.cjs")
    );
    const { makeHostedClients } = require(join(root, "hosted-supervision-github.cjs"));
    const { pickupWindowStart, PICKUP_WINDOW_MS } = require(join(root, "wake-contract.cjs"));
    const wakeWindow = { start: pickupWindowStart, size: PICKUP_WINDOW_MS };
    const sponsorPrivateKey = env.FACTORY_HOSTED_SPONSOR_PRIVATE_KEY;
    const quotaPrivateKey = env.FACTORY_HOSTED_QUOTA_PRIVATE_KEY;
    let legacyPolicy;
    try {
      const policy = JSON.parse(env.FACTORY_HOSTED_ZERO_COST_POLICY ?? "null");
      if (policy?.controls?.cloudflare?.status === "not-used") legacyPolicy = policy;
    } catch {
      // The wake can still use the shared source or reconcile an existing run.
    }
    const runTick = createHostedClockRunner(
      createHostedSupervisor({
        policy: legacyPolicy,
        binding: JSON.parse(env.FACTORY_HOSTED_PROTECTION_BINDING ?? ""),
        sponsorPrivateKey,
        quotaPrivateKey,
      })
    );
    const handlers = new Map<string, RequestHandler>();
    try {
      const receive = createGitHubClockReceiver({
        secret: env.FACTORY_GITHUB_CLOCK_WEBHOOK_SECRET,
        installationId: 181647118,
        workflowId: Number(env.FACTORY_GITHUB_CLOCK_WORKFLOW_ID),
        async makeReader({ signal }: { signal: AbortSignal }) {
          const { reader } = await makeHostedClients(
            { sponsorPrivateKey, quotaPrivateKey },
            { signal }
          );
          return reader;
        },
        runTick,
      });
      handlers.set(
        githubClockPath,
        createClockHandler(
          githubClockPath,
          "GitHub",
          maxClockWebhookBytes,
          receive,
          (req) =>
            ["workflow_run", "ping"].includes(req.get("x-github-event") ?? "") &&
            /^sha256=[a-f0-9]{64}$/.test(req.get("x-hub-signature-256") ?? ""),
          wakeWindow
        )
      );
    } catch {
      console.error("Hosted GitHub clock is held by its configuration");
    }
    if (env.FACTORY_HOSTED_NEON_CLOCK_ENABLED === "true") {
      try {
        const secret = env.FACTORY_HOSTED_NEON_CLOCK_SECRET;
        let runQualification: ((tick: number) => Promise<void>) | undefined;
        const qualify =
          env.FACTORY_RUNTIME_AUTHORIZATION_QUALIFICATION === "true"
            ? async (tick: number) => {
                if (!runQualification) {
                  const qualificationRoot = join(process.cwd(), "scripts", "runtime-authorization");
                  const { createWakeQualification, qualifyHosted } = require(
                    join(qualificationRoot, "qualification.cjs")
                  );
                  const receipt = JSON.stringify(
                    require(join(qualificationRoot, "qualification-receipt.json"))
                  );
                  runQualification = createWakeQualification(() =>
                    qualifyHosted(receipt, { sponsorPrivateKey })
                  );
                }
                await runQualification?.(tick);
              }
            : undefined;
        if (secret === env.FACTORY_GITHUB_CLOCK_WEBHOOK_SECRET)
          throw Error("Neon clock requires a dedicated key");
        handlers.set(
          neonClockPath,
          createClockHandler(
            neonClockPath,
            "Neon",
            maxNeonClockBytes,
            createNeonClockReceiver({ secret, runTick }),
            (req) => /^sha256=[a-f0-9]{64}$/.test(req.get("x-factory-neon-signature") ?? ""),
            wakeWindow,
            qualify
          )
        );
      } catch {
        console.error("Hosted Neon clock is held by its configuration");
      }
    }
    if (handlers.size === 0) return undefined;
    return (req, res, next) => {
      const handle = handlers.get(req.path);
      if (handle) return handle(req, res, next);
      res.sendStatus(404);
    };
  } catch {
    console.error("Hosted factory supervision is held by its configuration");
    return undefined;
  }
}

export function createClockHandler(
  path: string,
  source: "GitHub" | "Neon",
  maxBytes: number,
  receive: ClockReceiver,
  hasSignature: (req: Request) => boolean,
  window: WakeWindow,
  qualify?: (tick: number) => Promise<void>
): RequestHandler {
  let busy = false;
  let reading = 0;
  return async (req, res) => {
    const send = (status: number, code: string) =>
      res.status(status).set("Cache-Control", "no-store").json({ code });
    if (req.method !== "POST" || req.originalUrl !== path) {
      send(404, "NOT_FOUND");
      return;
    }
    if (req.get("content-type")?.split(";", 1)[0].toLowerCase() !== "application/json") {
      send(415, "UNSUPPORTED_CONTENT_TYPE");
      return;
    }
    if (!hasSignature(req)) {
      send(403, "UNTRUSTED_WAKE");
      return;
    }
    if (reading === 4) {
      send(503, "CLOCK_INGRESS_BUSY");
      return;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    let input: ClockInput;
    let receipt: string | undefined;
    let tick: number;
    reading++;
    const deadline = setTimeout(() => {
      if (!res.headersSent) send(408, "WAKE_READ_TIMEOUT");
      req.destroy();
    }, 5000);
    deadline.unref();
    try {
      for await (const chunk of req) {
        length += chunk.length;
        if (length > maxBytes) {
          send(413, "WAKE_TOO_LARGE");
          return;
        }
        chunks.push(chunk);
      }
      input = { headers: req.headers, rawBody: Buffer.concat(chunks, length) };
      const authenticated = receive.authenticate(input);
      if (authenticated.status !== 202) {
        send(authenticated.status, authenticated.code);
        return;
      }
      const signedTick = authenticated.tick ?? authenticated.wake?.tick;
      if (
        typeof signedTick !== "number" ||
        !Number.isSafeInteger(signedTick) ||
        window.start(Date.now()) !== signedTick
      ) {
        send(409, "STALE_TICK");
        return;
      }
      receipt = authenticated.receipt;
      tick = signedTick;
    } catch {
      if (!res.headersSent) send(400, "INVALID_WAKE");
      return;
    } finally {
      clearTimeout(deadline);
      reading--;
    }
    if (busy) {
      send(202, "CLOCK_IN_PROGRESS");
      return;
    }
    busy = true;
    setImmediate(() => {
      const now = Date.now();
      const remaining = tick + window.size - now;
      if (window.start(now) !== tick || remaining <= 0) {
        busy = false;
        return;
      }
      if (qualify) {
        void qualify(tick).catch(() => {
          console.error("Factory authorization qualification unavailable");
        });
      }
      void receive({ ...input, signal: AbortSignal.timeout(remaining) })
        .then(
          ({ code }) =>
            console.info(`Factory ${source} clock ${code}${receipt ? " " + receipt : ""}`),
          () => console.error(`Factory ${source} clock held`)
        )
        .finally(() => {
          busy = false;
        });
    });
    send(202, "CLOCK_QUEUED");
  };
}
