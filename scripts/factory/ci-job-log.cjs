const { ROOT } = require("./github.cjs");

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;
const STORAGE_SUFFIXES = [".blob.core.windows.net", ".actions.githubusercontent.com"];

class JobLogError extends Error {}

function storageURL(location) {
  let target;
  try {
    target = new URL(location);
  } catch {
    throw new JobLogError("Invalid GitHub job log redirect");
  }
  if (
    target.protocol !== "https:" ||
    target.port ||
    target.username ||
    target.password ||
    !STORAGE_SUFFIXES.some((suffix) => target.hostname.endsWith(suffix))
  )
    throw new JobLogError("Unsafe GitHub job log redirect");
  return target;
}

function discard(stream) {
  try {
    Promise.resolve(stream?.cancel()).catch(() => {});
  } catch {
    // Cancellation is best effort and must not extend the deadline.
  }
}

function beforeAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    const settle = (callback) => (value) => {
      signal.removeEventListener("abort", aborted);
      callback(value);
    };
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve(promise).then(settle(resolve), settle(reject));
  });
}

async function readCIJobLog(api, jobId, maxBytes = MAX_BYTES) {
  if (!Number.isSafeInteger(jobId) || jobId < 1) throw new JobLogError("Invalid GitHub job ID");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024)
    throw new JobLogError("Invalid GitHub job log bound");
  if (typeof api?.fetch !== "function" || typeof api.token !== "string" || !api.token.trim())
    throw new JobLogError("GitHub job log credentials are unavailable");

  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(
    () => controller.abort(new JobLogError("GitHub job log read timed out")),
    TIMEOUT_MS
  );
  const read = (url, headers) =>
    beforeAbort(api.fetch(url, { method: "GET", headers, redirect: "manual", signal }), signal);
  let response;
  let reader;
  let complete = false;
  try {
    response = await read(`https://api.github.com${ROOT}/actions/jobs/${jobId}/logs`, {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${api.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "haide-software-factory",
    });
    if (response.status === 302) {
      discard(response.body);
      // Only the GitHub-selected signed URL reaches storage, without API credentials.
      response = await read(storageURL(response.headers.get("location")), {});
    }
    if (response.status !== 200)
      throw Object.assign(new JobLogError("GitHub job log response is unavailable"), {
        status: response.status,
      });
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType && !["text/plain", "application/octet-stream"].includes(contentType))
      throw new JobLogError("GitHub job log response is not plain text");
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d{1,9}$/.test(length) || Number(length) > maxBytes))
      throw new JobLogError("GitHub job log size exceeds its limit");
    if (!response.body || typeof response.body.getReader !== "function")
      throw new JobLogError("GitHub job log body is unavailable");

    const bytes = Buffer.allocUnsafe(maxBytes);
    let received = 0;
    reader = response.body.getReader();
    for (;;) {
      const { done, value } = await beforeAbort(reader.read(), signal);
      if (done) break;
      if (!(value instanceof Uint8Array) || received + value.byteLength > maxBytes)
        throw new JobLogError("GitHub job log size exceeds its limit");
      bytes.set(value, received);
      received += value.byteLength;
    }
    complete = true;
    // Native fetch decodes HTTP compression while Content-Length describes wire bytes.
    const encoding = response.headers.get("content-encoding");
    if (
      !received ||
      ((!encoding || encoding === "identity") && length !== null && received !== Number(length))
    )
      throw new JobLogError("GitHub job log is empty or its length does not match");
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, received));
    } catch {
      throw new JobLogError("GitHub job log is not valid UTF-8");
    }
  } catch (error) {
    // Transport failures can contain signed URLs or response details.
    if (error instanceof JobLogError) throw error;
    throw new JobLogError("Could not read the complete GitHub job log");
  } finally {
    clearTimeout(timer);
    if (!complete) {
      controller.abort();
      discard(reader ?? response?.body);
    }
  }
}

module.exports = { readCIJobLog };
