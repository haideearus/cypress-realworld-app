const { createHmac, timingSafeEqual } = require("node:crypto");
const { exact, pickupWindowStart } = require("./wake-contract.cjs");

const maxNeonClockBytes = 1024;
const signatureHeader = /^sha256=([a-f0-9]{64})$/;
const invocationId = /^[A-Za-z0-9_-]{1,128}$/;
const mediaType = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const reply = (status, code) => ({ status, code });

function createNeonClockReceiver({ secret, runTick, now = Date.now }) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret) || typeof runTick !== "function")
    throw Error("Hosted Neon clock configuration unavailable");

  function authenticate({ headers, rawBody }) {
    if (typeof headers?.["content-type"] !== "string" || !mediaType.test(headers["content-type"]))
      return reply(415, "INVALID_MEDIA_TYPE");
    if (!Buffer.isBuffer(rawBody)) return reply(400, "INVALID_NEON_CLOCK_PAYLOAD");
    if (rawBody.length > maxNeonClockBytes) return reply(413, "NEON_CLOCK_PAYLOAD_TOO_LARGE");
    const header = headers["x-factory-neon-signature"];
    const match = typeof header === "string" && signatureHeader.exec(header);
    const digest = createHmac("sha256", secret).update(rawBody).digest();
    if (!match || !timingSafeEqual(digest, Buffer.from(match[1], "hex")))
      return reply(403, "UNTRUSTED_NEON_CLOCK_SIGNATURE");

    let delivery;
    try {
      delivery = JSON.parse(rawBody);
    } catch {
      return reply(400, "INVALID_NEON_CLOCK_PAYLOAD");
    }
    if (
      !exact(delivery, "version,scheduledAt,invocationId") ||
      delivery.version !== 1 ||
      typeof delivery.invocationId !== "string" ||
      !invocationId.test(delivery.invocationId) ||
      typeof delivery.scheduledAt !== "string"
    )
      return reply(400, "INVALID_NEON_CLOCK_PAYLOAD");

    const scheduled = Date.parse(delivery.scheduledAt);
    if (!Number.isFinite(scheduled) || new Date(scheduled).toISOString() !== delivery.scheduledAt)
      return reply(400, "INVALID_NEON_CLOCK_PAYLOAD");
    const tick = pickupWindowStart(scheduled);
    // Neon fires two minutes after the GitHub schedule, in the same funding window.
    if (scheduled !== tick + 120_000) return reply(400, "INVALID_NEON_CLOCK_SLOT");
    const current = now();
    if (scheduled > current || pickupWindowStart(current) !== tick) return reply(409, "STALE_TICK");
    return {
      ...reply(202, "CLOCK_ACCEPTED"),
      tick,
      receipt: `${delivery.invocationId} ${delivery.scheduledAt}`,
    };
  }

  async function receive(request) {
    const delivery = authenticate(request);
    if (delivery.status !== 202) return delivery;
    const { code } = await runTick({ tick: delivery.tick, signal: request.signal });
    return reply(code.startsWith("HOLD_") ? 503 : 200, code);
  }

  return Object.assign(receive, { authenticate });
}

function createHostedClockRunner(runTick, now = Date.now) {
  let busy = false;
  let attempted = -1;
  return async ({ tick, signal }) => {
    if (signal.aborted || pickupWindowStart(now()) !== tick)
      return { code: "HOLD_SUPERVISION_WINDOW" };
    if (tick <= attempted) return { code: "DUPLICATE_TICK" };
    if (busy) return { code: "HOLD_SUPERVISION_HOST" };

    // A thrown response can follow a funded side effect. Never retry that window here.
    attempted = tick;
    busy = true;
    try {
      return await runTick({ tick, signal });
    } finally {
      busy = false;
    }
  };
}

module.exports = { createHostedClockRunner, createNeonClockReceiver, maxNeonClockBytes };
