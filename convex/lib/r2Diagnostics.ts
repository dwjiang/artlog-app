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
  // Accept only a flat S3 Error envelope; no DTD, nesting, duplicate fields or entity expansion.
  if (
    Array.from(xml).some(
      (char) => (char.charCodeAt(0) < 32 && ![9, 10, 13].includes(char.charCodeAt(0))) || char.charCodeAt(0) >= 0xfffe,
    )
  ) {
    return undefined;
  }
  const envelope = xml.match(/^\s*(?:<\?xml version="1\.0"(?: encoding="UTF-8")?\?>\s*)?<Error>([\s\S]*)<\/Error>\s*$/);
  if (!envelope) return undefined;
  let rest = envelope[1].trim();
  const fields = new Set<string>();
  let code: string | undefined;
  while (rest) {
    const field = rest.match(
      /^<(Code|Message|Resource|RequestId|HostId)>((?:[^<>&]|&(?:amp|lt|gt|quot|apos);)*)<\/\1>\s*/,
    );
    if (!field || fields.has(field[1])) return undefined;
    fields.add(field[1]);
    if (field[1] === "Code" && codes.has(field[2])) code = field[2];
    rest = rest.slice(field[0].length);
  }
  return code;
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
    const expires = Date.now() + 200;
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (Date.now() >= expires) return undefined;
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
  try {
    const safe: StorageDiagnostics = {};
    // Cloudflare documents Cf-Ray as hex plus a three-letter data-center suffix.
    const ray = response.headers.get("cf-ray");
    if (ray && /^[a-fA-F0-9]{16}-[A-Z]{3}$/.test(ray)) safe.cf_ray = ray;
    const code = await boundedCode(response);
    if (code) safe.s3_code = code;
    if (Object.keys(safe).length > 0) diagnostics.set(error, Object.freeze(safe));
  } catch {
    // Diagnostics are best-effort and cannot replace the storage error.
  }
}
