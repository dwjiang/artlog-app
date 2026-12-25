import { afterEach, expect, it, vi } from "vitest";

import { r2 } from "./r2";

vi.unmock("./r2");

const FILE_ID = "kh7abcdefghjkmnpqrstvwxyz0123456";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function configure() {
  vi.stubEnv("R2_BUCKET", "artlog-test");
  vi.stubEnv("R2_ENDPOINT", "https://account.r2.cloudflarestorage.com");
  vi.stubEnv("R2_ACCESS_KEY_ID", "test-access-key");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "test-secret-key");
}

async function requestedUrl(call: () => Promise<unknown>) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", fetcher);
  await call();
  return String(fetcher.mock.calls[0][0]);
}

it("signs immutable uploads with an exact size, MIME type, and a fifteen-minute lifetime", async () => {
  configure();
  const url = new URL(await r2.uploadUrl("file-id", "image/jpeg", 123));
  expect(url.hostname).toBe("artlog-test.account.r2.cloudflarestorage.com");
  expect(url.pathname).toBe("/file-id");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  const signed = url.searchParams.get("X-Amz-SignedHeaders")?.split(";");
  expect(signed).toEqual(expect.arrayContaining(["content-type", "content-length", "if-none-match"]));
  expect(url.href).not.toContain("test-secret-key");
});

// Expected values come from the AWS SDK, so installed apps keep getting the URLs they already use.
it.each([
  {
    operation: "upload",
    sign: () => r2.uploadUrl(FILE_ID, "image/jpeg", 1234),
    query: {
      "x-id": "PutObject",
      "X-Amz-Expires": "900",
      "X-Amz-SignedHeaders": "content-length;content-type;host;if-none-match",
      "X-Amz-Signature": "a8d1c83d2d6143b0c24a688302b050ad5cdb4f94c6db367e6d9c3b7ccf3f33ed",
    },
  },
  {
    operation: "checksummed upload",
    sign: () =>
      r2.uploadUrl(FILE_ID, "application/octet-stream", 48, {
        md5: "+/v7+/v7+/v7+/v7+/v7+w==",
        sha256: "a".repeat(64),
      }),
    query: {
      "x-id": "PutObject",
      "X-Amz-Expires": "900",
      "X-Amz-SignedHeaders": "content-length;content-md5;content-type;host;if-none-match;x-amz-meta-sha256",
      "X-Amz-Signature": "0f5154ca7ad53bd82f2b3c036936526389dae2b22c78b70547c1a76ab8fe869c",
    },
  },
  {
    operation: "download",
    sign: () => r2.downloadUrl(FILE_ID),
    query: {
      "x-id": "GetObject",
      "x-amz-checksum-mode": "ENABLED",
      "X-Amz-Expires": "3600",
      "X-Amz-SignedHeaders": "host",
      "X-Amz-Signature": "c2a4fc5b0f66cadc9721ebded79fc75efbc5ecaaf1de92eec205ed995ba30833",
    },
  },
  {
    operation: "metadata read",
    sign: () => requestedUrl(() => r2.head(FILE_ID)),
    query: {
      "X-Amz-Expires": "60",
      "X-Amz-SignedHeaders": "host",
      "X-Amz-Signature": "616a96e2877a1a0e438add9064162d3ce2b186b5d7e794acb8f5a581fb904f91",
    },
  },
  {
    operation: "deletion",
    sign: () => requestedUrl(() => r2.remove(FILE_ID)),
    query: {
      "x-id": "DeleteObject",
      "X-Amz-Expires": "60",
      "X-Amz-SignedHeaders": "host",
      "X-Amz-Signature": "7244a4eeff081b60bac1b05efcf2e8ce277c4b29a1ddf6509ff4a2e2f68ff7b7",
    },
  },
])("signs the same $operation URL as the AWS SDK", async ({ sign, query }) => {
  configure();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-02T03:04:05Z") });
  const url = new URL(await sign());
  expect(url.origin).toBe("https://artlog-test.account.r2.cloudflarestorage.com");
  expect(url.pathname).toBe(`/${FILE_ID}`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Content-Sha256": "UNSIGNED-PAYLOAD",
    "X-Amz-Credential": "test-access-key/20260102/auto/s3/aws4_request",
    "X-Amz-Date": "20260102T030405Z",
    ...query,
  });
});

it("reports failed transfers without putting signed URLs or credentials in the error", async () => {
  configure();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(r2.put("file-id", new Blob(["photo"], { type: "image/jpeg" }))).rejects.toThrow(
    "R2 upload failed (503)",
  );
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: "PUT",
    headers: { "If-None-Match": "*", "Content-Length": "5" },
  });
  await expect(r2.remove("file-id")).rejects.toThrow("R2 deletion failed (503)");
  fetcher.mockResolvedValue(new Response(null, { status: 404 }));
  expect(await r2.get("missing")).toBeNull();
  await expect(r2.remove("missing")).resolves.toBeUndefined();
});

it("binds direct corpus uploads to their checksum and archive hash", async () => {
  configure();
  const sha256 = "a".repeat(64);
  const url = new URL(
    await r2.uploadUrl("file-id", "application/octet-stream", 48, {
      md5: "AAAAAAAAAAAAAAAAAAAAAA==",
      sha256,
    }),
  );
  expect(url.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toEqual(
    expect.arrayContaining(["content-md5", "x-amz-meta-sha256"]),
  );
  expect(url.searchParams.has("x-amz-meta-sha256")).toBe(false);
});

it("verifies uploaded metadata with HEAD without fetching the file body", async () => {
  configure();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(null, {
      headers: {
        "content-length": "48",
        "content-type": "application/octet-stream",
        etag: '"abc"',
        "x-amz-meta-sha256": "hash",
      },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  expect(await r2.head("file-id")).toEqual({
    size: 48,
    contentType: "application/octet-stream",
    etag: "abc",
    sha256: "hash",
  });
  expect(fetcher.mock.calls[0][1]).toEqual({ method: "HEAD" });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(r2.head("file-id")).rejects.toThrow("R2 metadata read failed (503)");
});

it("gives up on a deletion that storage does not answer", async () => {
  vi.useFakeTimers();
  configure();
  // Fake timers do not reach the clock behind AbortSignal.timeout.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  const fetcher = vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const outcome = vi.fn<(error?: Error) => void>();
  void r2.remove("file-id").then(() => outcome(), outcome);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(29_000);
  expect(outcome).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
});
