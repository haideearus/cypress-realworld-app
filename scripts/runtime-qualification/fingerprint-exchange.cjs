const {
  constants,
  createHash,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  timingSafeEqual,
} = require("node:crypto");

const prefix = "FACTORY_COST_BINDING_V1:";
const label = Buffer.from("haideearus/cypress-realworld-app/zero-cost-policy/fingerprint/v1");
const cryptoOptions = {
  padding: constants.RSA_PKCS1_OAEP_PADDING,
  oaepHash: "sha256",
  oaepLabel: label,
};
const keys = [
  "repositoryId",
  "ownerId",
  "runId",
  "attempt",
  "checkout",
  "workflowBlob",
  "nonce",
  "operatorKey",
];
const hold = () => Error("HOLD_COST_FINGERPRINT_EXCHANGE");

function keyFingerprint(key) {
  try {
    const publicKey = key.type === "public" ? key : createPublicKey(key);
    if (
      publicKey.asymmetricKeyType !== "rsa" ||
      publicKey.asymmetricKeyDetails.modulusLength !== 3072 ||
      publicKey.asymmetricKeyDetails.publicExponent !== 65537n
    )
      throw hold();
    return createHash("sha256")
      .update(publicKey.export({ format: "der", type: "spki" }))
      .digest("hex");
  } catch {
    throw hold();
  }
}

function field(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw hold();
  return value;
}

function encodeId(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(field(value, /^[1-9]\d{0,19}$/)));
  return buffer;
}

function binding(scope, key) {
  if (
    !scope ||
    Object.keys(scope).length !== keys.length ||
    !keys.every((name) => Object.hasOwn(scope, name)) ||
    scope.repositoryId !== "1453935262" ||
    scope.ownerId !== "101267861" ||
    scope.attempt !== 1 ||
    scope.operatorKey !== keyFingerprint(key)
  )
    throw hold();
  return Buffer.concat([
    Buffer.from([1]),
    encodeId(scope.repositoryId),
    encodeId(scope.ownerId),
    encodeId(scope.runId),
    Buffer.from([scope.attempt]),
    Buffer.from(field(scope.checkout, /^[a-f0-9]{40}$/), "hex"),
    Buffer.from(field(scope.workflowBlob, /^[a-f0-9]{40}$/), "hex"),
    Buffer.from(field(scope.nonce, /^[a-f0-9]{64}$/), "hex"),
    Buffer.from(scope.operatorKey, "hex"),
  ]);
}

function sealFingerprint(oauth, scope, operatorPublicKey) {
  let fingerprint, payload;
  try {
    if (
      operatorPublicKey.type !== "public" ||
      !Buffer.isBuffer(oauth) ||
      oauth.length < 32 ||
      oauth.length > 4096
    )
      throw hold();
    const exact = binding(scope, operatorPublicKey);
    fingerprint = createHash("sha256").update(oauth).digest();
    payload = Buffer.concat([exact, fingerprint]);
    return (
      prefix +
      publicEncrypt({ key: operatorPublicKey, ...cryptoOptions }, payload).toString("base64url")
    );
  } catch {
    throw hold();
  } finally {
    fingerprint?.fill(0);
    payload?.fill(0);
  }
}

// Retrieve the envelope from the independently authenticated exact hosted job log.
// Public-key encryption authenticates the binding we expect, not the sender.
function openFingerprint(envelope, scope, operatorPrivateKey) {
  let payload;
  try {
    if (
      operatorPrivateKey.type !== "private" ||
      typeof envelope !== "string" ||
      !envelope.startsWith(prefix) ||
      envelope.length !== prefix.length + 512
    )
      throw hold();
    const ciphertext = Buffer.from(
      field(envelope.slice(prefix.length), /^[A-Za-z0-9_-]{512}$/),
      "base64url"
    );
    const exact = binding(scope, operatorPrivateKey);
    payload = privateDecrypt({ key: operatorPrivateKey, ...cryptoOptions }, ciphertext);
    if (
      payload.length !== exact.length + 32 ||
      !timingSafeEqual(payload.subarray(0, exact.length), exact)
    )
      throw hold();
    return payload.subarray(exact.length).toString("hex");
  } catch {
    throw hold();
  } finally {
    payload?.fill(0);
  }
}

module.exports = { keyFingerprint, sealFingerprint, openFingerprint };
