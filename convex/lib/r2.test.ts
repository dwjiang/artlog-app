import { expect, it, vi } from "vitest";

import { r2 } from "./r2";

vi.unmock("./r2");

const FILE_ID = "kh7abcdefghjkmnpqrstvwxyz0123456";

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
  expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "HEAD" });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(r2.head("file-id")).rejects.toThrow("R2 metadata read failed (503)");
});

/** Sends a request on fake timers and returns a function that lets time pass and tells how the request has ended. */
async function outcomeOf(call: () => Promise<unknown>, storage: typeof fetch) {
  vi.useFakeTimers();
  configure();
  const fetcher = vi.fn<typeof fetch>(storage);
  vi.stubGlobal("fetch", fetcher);
  // Fake timers do not reach the clock behind AbortSignal.timeout.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  let outcome: unknown = "waiting";
  void call().then(
    (value) => (outcome = value),
    (error: unknown) => (outcome = error),
  );
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  return async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    return outcome;
  };
}

/** Convex ends an aborted request with this error, whatever the reason of the signal. */
function onAbort(init: RequestInit | undefined, fail: (error: DOMException) => void) {
  init?.signal?.addEventListener("abort", () => fail(new DOMException("The signal has been aborted", "AbortError")));
}

const timedOut = { code: "storage_failed", reason: "timeout" };

it.each([
  ["an upload", 15_000, () => r2.put("file-id", new Blob(["photo"], { type: "image/jpeg" }))],
  ["a download", 15_000, () => r2.get("file-id")],
  ["a metadata read", 15_000, () => r2.head("file-id")],
  ["a deletion", 30_000, () => r2.remove("file-id")],
])("gives up on %s that storage does not answer", async (_operation, limit, call) => {
  const after = await outcomeOf(call, (_url, init) => new Promise((_, reject) => onAbort(init, reject)));
  expect(await after(limit - 1000)).toBe("waiting");
  expect(await after(1000)).toMatchObject(timedOut);
});

it("gives up on a download whose body stops half way", async () => {
  const after = await outcomeOf(
    () => r2.get("file-id"),
    async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(4));
          onAbort(init, (error) => controller.error(error));
        },
      });
      // Convex hands out the blob as soon as the headers arrive and reads the body when the blob is read.
      return Object.assign(new Response(body), { blob: async () => new Blob([new Uint8Array(8)]) });
    },
  );
  expect(await after(14_000)).toBe("waiting");
  expect(await after(1000)).toMatchObject(timedOut);
});

it("downloads a file with its content type", async () => {
  configure();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(new Response("photo", { headers: { "content-type": "image/jpeg" } })),
  );
  const file = await r2.get("file-id");
  expect(file).toMatchObject({ size: 5, type: "image/jpeg" });
  expect(await file!.text()).toBe("photo");
});

it("asks once more for a download storage answers with a server error", async () => {
  configure();
  const cancel = vi.fn<() => Promise<void>>(() => new Promise(() => {}));
  const fetcher = vi.fn<typeof fetch>(async () => new Response("down", { status: 500 }));
  fetcher
    .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 503 }))
    .mockResolvedValueOnce(new Response("photo"));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await r2.get("file-id"))!.text()).toBe("photo");
  expect(cancel).toHaveBeenCalledTimes(1);

  await expect(r2.get("file-id")).rejects.toMatchObject({ code: "storage_failed", reason: "http_500" });
  expect(fetcher).toHaveBeenCalledTimes(4);
});
