import { join } from "path";
import { RequestHandler, Request } from "express";

type SupervisionResult = { status: number; code: string };
export const githubClockPath = "/_factory/supervision/github-clock";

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
    const { makeHostedClients } = require(join(root, "hosted-supervision-github.cjs"));
    const sponsorPrivateKey = env.FACTORY_HOSTED_SPONSOR_PRIVATE_KEY;
    const quotaPrivateKey = env.FACTORY_HOSTED_QUOTA_PRIVATE_KEY;
    const runTick = createHostedSupervisor({
      policy: JSON.parse(env.FACTORY_HOSTED_ZERO_COST_POLICY ?? ""),
      binding: JSON.parse(env.FACTORY_HOSTED_PROTECTION_BINDING ?? ""),
      sponsorPrivateKey,
      quotaPrivateKey,
    });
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
    return createGitHubClockHandler(receive, maxClockWebhookBytes);
  } catch {
    console.error("Hosted factory supervision is held by its configuration");
    return undefined;
  }
}

type GitHubClockInput = { headers: Request["headers"]; rawBody: Buffer };
type GitHubClockReceiver = {
  (input: GitHubClockInput & { signal: AbortSignal }): Promise<SupervisionResult>;
  authenticate(input: GitHubClockInput): SupervisionResult;
};

function createGitHubClockHandler(receive: GitHubClockReceiver, maxBytes: number): RequestHandler {
  let busy = false;
  let reading = 0;
  return async (req, res) => {
    const send = (status: number, code: string) =>
      res.status(status).set("Cache-Control", "no-store").json({ code });
    if (req.method !== "POST" || req.originalUrl !== githubClockPath) {
      send(404, "NOT_FOUND");
      return;
    }
    if (req.get("content-type")?.split(";", 1)[0].toLowerCase() !== "application/json") {
      send(415, "UNSUPPORTED_CONTENT_TYPE");
      return;
    }
    if (
      !["workflow_run", "ping"].includes(req.get("x-github-event") ?? "") ||
      !/^sha256=[a-f0-9]{64}$/.test(req.get("x-hub-signature-256") ?? "")
    ) {
      send(403, "UNTRUSTED_WAKE");
      return;
    }
    if (reading === 4) {
      send(503, "CLOCK_INGRESS_BUSY");
      return;
    }
    const chunks: Buffer[] = [];
    let length = 0;
    let input: GitHubClockInput;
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
      void receive({ ...input, signal: AbortSignal.timeout(65_000) })
        .then(
          ({ code }) => console.info("Factory GitHub clock " + code),
          () => console.error("Factory GitHub clock held")
        )
        .finally(() => {
          busy = false;
        });
    });
    send(202, "CLOCK_QUEUED");
  };
}
