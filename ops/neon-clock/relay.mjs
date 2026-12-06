import { createHmac } from "node:crypto";

const renderClockUrl =
  "https://haide-software-factory.onrender.com/_factory/supervision/neon-clock";
const triggerPath = "/schedule";
const invocationPattern = /^[A-Za-z0-9_-]{1,128}$/;
const triggerPattern = /^trigger-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const secretPattern = /^[a-f0-9]{64}$/;
const mediaType = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const maxBodyBytes = 48_000;
const maxPostMs = 120_000;
const windowMs = 10 * 60_000;
// Match the existing Render supervisor windows, which start at minute 03.
const windowOffsetMs = 3 * 60_000;
const windowStart = (time) =>
  Math.floor((time - windowOffsetMs) / windowMs) * windowMs + windowOffsetMs;
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const reply = (status, code) => Response.json({ code }, { status });

function parseOccurrenceTime(value) {
  if (!matches(/^\d{4}-\d{2}-\d{2}T\d{2}:[0-5]5:00(?:\.000)?Z$/, value)) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return NaN;
  const canonical = new Date(parsed).toISOString();
  return value === canonical || value === canonical.replace(/\.000Z$/, "Z") ? parsed : NaN;
}

async function readEnvelope(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.body ?? []) {
    length += chunk.byteLength;
    if (length > maxBodyBytes) throw Error("Trigger envelope too large");
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length))
  );
}

export function createNeonClockRelay({
  env = process.env,
  fetch = globalThis.fetch,
  now = Date.now,
  report = (code, receipt) => console.info(`Factory Neon relay ${code} ${receipt}`),
} = {}) {
  const triggerId = env.FACTORY_NEON_TRIGGER_ID;
  const secret = env.FACTORY_HOSTED_NEON_CLOCK_SECRET;
  const configured = matches(triggerPattern, triggerId) && matches(secretPattern, secret);
  let lastAttempted = -1;

  return {
    async fetch(request) {
      const { origin } = new URL(request.url);
      if (request.method !== "POST" || request.url !== origin + triggerPath)
        return reply(404, "NOT_FOUND");
      if (!matches(mediaType, request.headers.get("content-type")))
        return reply(415, "INVALID_MEDIA_TYPE");
      // Neon strips client-supplied x-neon-* headers at the Function's HTTPS ingress.
      const invocationId = request.headers.get("x-neon-trigger-invocation-id");
      if (!matches(invocationPattern, invocationId)) return reply(403, "UNTRUSTED_TRIGGER");
      if (!configured) return reply(503, "HOLD_RELAY_CONFIGURATION");

      let payload;
      try {
        payload = await readEnvelope(request);
      } catch {
        return reply(400, "INVALID_TRIGGER");
      }
      if (
        payload?.version !== 1 ||
        payload.invocation_id !== invocationId ||
        payload.trigger?.type !== "schedule" ||
        payload.trigger.id !== triggerId
      )
        return reply(403, "UNTRUSTED_TRIGGER");
      if (
        !Array.isArray(payload.previous_attempts) ||
        !Number.isSafeInteger(payload.previous_attempts_omitted) ||
        payload.previous_attempts_omitted < 0
      )
        return reply(400, "INVALID_TRIGGER");
      if (payload.previous_attempts.length || payload.previous_attempts_omitted)
        return reply(200, "RELAY_RETRY_IGNORED");

      const time = parseOccurrenceTime(payload.data?.scheduled_at);
      if (!Number.isFinite(time)) return reply(400, "INVALID_TRIGGER");
      const current = now();
      const slot = windowStart(time);
      if (!Number.isSafeInteger(current) || time > current || slot !== windowStart(current))
        return reply(409, "STALE_RELAY_TICK");
      if (slot <= lastAttempted) return reply(200, "RELAY_ALREADY_ATTEMPTED");
      lastAttempted = slot;

      const scheduledAt = new Date(time).toISOString();
      const body = JSON.stringify({ version: 1, scheduledAt, invocationId });
      const signature = createHmac("sha256", secret).update(body, "utf8").digest("hex");
      const timeout = Math.min(maxPostMs, slot + windowMs - current);
      let code = "RENDER_WAKE_UNCONFIRMED";
      try {
        const upstream = await fetch(renderClockUrl, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeout),
          headers: {
            "content-type": "application/json",
            "x-factory-neon-signature": "sha256=" + signature,
          },
          body,
        });
        if (upstream.status === 202) code = "RELAY_DELIVERED";
        // Ignore the receiver's body, which may be an error page during boot.
        void upstream.body?.cancel().catch(() => {});
      } catch {
        // An ambiguous result can have reached Render. Leave its current window authoritative.
      }
      report(code, `${invocationId} ${scheduledAt}`);
      return reply(200, code);
    },
  };
}

export default createNeonClockRelay();
