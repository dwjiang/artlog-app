import { AwsV4Signer } from "aws4fetch";

import { env } from "../_generated/server";
import { captureR2Diagnostics } from "./r2Diagnostics";

export const UPLOAD_LIFETIME_SECONDS = 15 * 60;
// Enough for the largest file, a 10 MB photo, and short enough for a person who waits for a scan.
const REQUEST_TIMEOUT_MS = 15_000;
const DELETE_TIMEOUT_MS = 30_000;

// Error messages never reach Sentry, so the status rides on an allowlisted code and reason instead.
function storageError(message: string, reason: string): Error {
  return Object.assign(new Error(message), { code: "storage_failed", reason });
}

/** `run` must also read the body it needs, so that a body that stalls counts too. */
async function withTimeLimit<T>(limitMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(limitMs);
  try {
    return await run(signal);
  } catch (error) {
    // Convex ends a timed-out request with an AbortError, which reporting leaves out as a deliberate cancellation.
    throw signal.aborted ? storageError("R2 request timed out", "timeout") : error;
  }
}

async function presign(
  method: "PUT" | "GET" | "HEAD" | "DELETE",
  key: string,
  expiresIn: number,
  query: Record<string, string> = {},
  headers: Record<string, string> = {},
): Promise<string> {
  const { R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
  if (!R2_BUCKET || !R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw storageError("R2 storage is not configured", "unconfigured");
  }
  const url = new URL(R2_ENDPOINT);
  url.hostname = `${R2_BUCKET}.${url.hostname}`;
  url.pathname = `/${key}`;
  url.search = new URLSearchParams({
    ...query,
    "X-Amz-Content-Sha256": "UNSIGNED-PAYLOAD",
    "X-Amz-Expires": String(expiresIn),
  }).toString();
  const signed = await new AwsV4Signer({
    method,
    url: url.href,
    headers,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
    signQuery: true,
    // By default the content type and length stay unsigned, so an upload could change either.
    allHeaders: true,
  }).sign();
  return signed.url.href;
}

export const r2 = {
  async uploadUrl(
    key: string,
    contentType: string,
    size: number,
    checksum?: { md5: string; sha256: string },
  ): Promise<string> {
    return presign(
      "PUT",
      key,
      UPLOAD_LIFETIME_SECONDS,
      { "x-id": "PutObject" },
      {
        "Content-Type": contentType,
        "Content-Length": String(size),
        "If-None-Match": "*",
        // R2 stores custom metadata only when it arrives as a header, not a signed query parameter.
        ...(checksum ? { "Content-MD5": checksum.md5, "x-amz-meta-sha256": checksum.sha256 } : {}),
      },
    );
  },
  async head(key: string) {
    const url = await presign("HEAD", key, 60);
    const response = await withTimeLimit(REQUEST_TIMEOUT_MS, (signal) => fetch(url, { method: "HEAD", signal }));
    if (response.status === 404) return null;
    if (!response.ok) throw storageError(`R2 metadata read failed (${response.status})`, `http_${response.status}`);
    return {
      size: Number(response.headers.get("content-length") ?? NaN),
      contentType: response.headers.get("content-type"),
      etag: response.headers.get("etag")?.replaceAll('"', ""),
      sha256: response.headers.get("x-amz-meta-sha256"),
    };
  },
  async downloadUrl(key: string): Promise<string> {
    return presign("GET", key, 3600, { "x-id": "GetObject", "x-amz-checksum-mode": "ENABLED" });
  },
  async put(key: string, blob: Blob): Promise<void> {
    const url = await r2.uploadUrl(key, blob.type, blob.size);
    const response = await withTimeLimit(REQUEST_TIMEOUT_MS, (signal) =>
      fetch(url, {
        method: "PUT",
        headers: { "Content-Type": blob.type, "Content-Length": String(blob.size), "If-None-Match": "*" },
        body: blob,
        signal,
      }),
    );
    if (!response.ok) throw storageError(`R2 upload failed (${response.status})`, `http_${response.status}`);
  },
  async get(key: string): Promise<Blob | null> {
    const url = await r2.downloadUrl(key);
    return withTimeLimit(REQUEST_TIMEOUT_MS, async (signal) => {
      let response = await fetch(url, { signal });
      // The app shows a photo that failed as unavailable and does not ask again, so a 5xx gets one more request.
      if (response.status >= 500) {
        void response.body?.cancel().catch(() => {});
        response = await fetch(url, { signal });
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        const error = storageError(`R2 download failed (${response.status})`, `http_${response.status}`);
        await captureR2Diagnostics(error, response);
        throw error;
      }
      // Convex's `response.blob()` returns before the body has arrived, which would leave a stall to whoever reads it.
      return new Blob([await response.arrayBuffer()], { type: response.headers.get("content-type") ?? "" });
    });
  },
  async remove(key: string): Promise<void> {
    const url = await presign("DELETE", key, 60, { "x-id": "DeleteObject" });
    // A sweep waits for its whole batch, so one stalled request must not hold up the rest.
    const response = await withTimeLimit(DELETE_TIMEOUT_MS, (signal) => fetch(url, { method: "DELETE", signal }));
    if (!response.ok && response.status !== 404) {
      throw storageError(`R2 deletion failed (${response.status})`, `http_${response.status}`);
    }
  },
};
