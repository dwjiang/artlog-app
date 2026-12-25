type StorageDiagnostics = { s3_code?: string; cf_ray?: string };

// Keep provider metadata off the thrown error and any serialized client response.
const diagnostics = new WeakMap<object, StorageDiagnostics>();
export function r2Diagnostics(error: unknown): StorageDiagnostics | undefined {
  return typeof error === "object" && error !== null ? diagnostics.get(error) : undefined;
}

// https://developers.cloudflare.com/r2/api/error-codes/
const codes = new Set([
  "Unauthorized",
  "AccessDenied",
  "ExpiredRequest",
  "SignatureDoesNotMatch",
  "NotEntitled",
  "InvalidBucketName",
  "NoSuchBucket",
  "BucketNotEmpty",
  "TooManyBuckets",
  "BucketConflict",
  "NoSuchKey",
  "InvalidObjectName",
  "EntityTooLarge",
  "MetadataTooLarge",
  "ObjectLockedByBucketPolicy",
  "MissingContentLength",
  "IncompleteBody",
  "InvalidDigest",
  "BadDigest",
  "InvalidRange",
  "PreconditionFailed",
  "EntityTooSmall",
  "NoSuchUpload",
  "InvalidPart",
  "InternalError",
  "ServiceUnavailable",
  "ClientDisconnect",
  "TooManyRequests",
]);

function errorCode(xml: string): string | undefined {
  const code = xml.match(/<Error>[\s\S]*?<Code>(\w+)<\/Code>/)?.[1];
  return code && codes.has(code) ? code : undefined;
}

async function boundedCode(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("diagnostic deadline")), 200);
  });
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > 4096) return undefined;
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return errorCode(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    // Cancellation must not hold up the original failure if the underlying stream stalls.
    void reader.cancel().catch(() => {});
  }
}

export async function captureR2Diagnostics(error: Error, response: Response): Promise<void> {
  const safe: StorageDiagnostics = {};
  // Cloudflare documents Cf-Ray as hex plus a three-letter data-center suffix.
  const ray = response.headers.get("cf-ray");
  if (ray && /^[a-fA-F0-9]{16}-[A-Z]{3}$/.test(ray)) safe.cf_ray = ray;
  const code = await boundedCode(response);
  if (code) safe.s3_code = code;
  if (Object.keys(safe).length > 0) diagnostics.set(error, Object.freeze(safe));
}
