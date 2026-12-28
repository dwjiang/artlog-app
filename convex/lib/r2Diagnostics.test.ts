import { beforeEach, expect, it, vi } from "vitest";

import type { Id } from "../_generated/dataModel";
import { fileStorage } from "./fileStorage";
import { reportBackendError } from "./observability";
import { r2 } from "./r2";

vi.unmock("./r2");
const ray = "230b030023ae2822-SJC";
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  vi.spyOn(r2, "downloadUrl").mockResolvedValue("https://storage.invalid/private-key?secret=token");
  fetcher.mockReset().mockImplementation(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
});
function storageReturns(response: Response) {
  if (response.status >= 500) fetcher.mockResolvedValueOnce(new Response(null, { status: response.status }));
  fetcher.mockResolvedValueOnce(response);
}
async function download() {
  const ctx = {
    runQuery: vi.fn<() => Promise<unknown>>().mockResolvedValue({ _id: "private-key", state: "ready", refCount: 1 }),
  };
  return fileStorage.get(ctx, "private-key" as Id<"files">);
}
function event() {
  const call = fetcher.mock.calls.find(([url]) => String(url).includes("ingest.sentry.io"));
  return JSON.parse(String(call?.[1]?.body).split("\n")[2]);
}

it("reports bounded provider diagnostics through files.get without exposing them on the error", async () => {
  storageReturns(
    new Response(
      "<Error><Code>InternalError</Code><Message>private message token</Message><Resource>private-key</Resource></Error>",
      { status: 500, headers: { "cf-ray": ray, "x-private": "secret" } },
    ),
  );
  const error = await download().catch((e: unknown) => e);
  expect(error).toMatchObject({ message: "R2 download failed (500)", code: "storage_failed", reason: "http_500" });
  expect(Object.keys(error as object).sort()).toEqual(["code", "reason"]);
  expect(JSON.stringify(error)).not.toContain(ray);
  const sent = event();
  expect(sent.tags).toMatchObject({ operation: "files.get", error_code: "storage_failed", reason: "http_500" });
  expect(sent.contexts.storage).toEqual({ s3_code: "InternalError", cf_ray: ray });
  for (const secret of ["private message", "private-key", "secret", "Resource", "<Error>"]) {
    expect(JSON.stringify(sent)).not.toContain(secret);
  }
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([
  "",
  "<Error><Code>UnknownPrivateCode</Code></Error>",
  "<Error><Code>InternalError</Code><Message>" + "x".repeat(4096) + "</Message></Error>",
])("omits unknown error codes and oversized XML", async (body) => {
  storageReturns(new Response(body, { status: 500, headers: { "cf-ray": "private-value" } }));
  await expect(download()).rejects.toMatchObject({ reason: "http_500" });
  expect(event().contexts?.storage).toBeUndefined();
});

it("retains a valid correlation header when the body is absent", async () => {
  storageReturns(new Response(null, { status: 500, headers: { "cf-ray": ray } }));
  await expect(download()).rejects.toThrow("R2 download failed (500)");
  expect(event().contexts.storage).toEqual({ cf_ray: ray });
});

it("stops waiting for a stalled body", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn<() => void>();
  storageReturns(new Response(new ReadableStream({ cancel }), { status: 500 }));
  const pending = download().catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(300);
  expect(await pending).toMatchObject({ message: "R2 download failed (500)" });
  expect(cancel).toHaveBeenCalled();
  expect(event().contexts?.storage).toBeUndefined();
});

it("reports a download that runs out of time", async () => {
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  // Convex ends a timed-out request with the error of a cancelled one.
  fetcher.mockRejectedValueOnce(new DOMException("The signal has been aborted", "AbortError"));
  await expect(download()).rejects.toMatchObject({ reason: "timeout" });
  expect(event().tags).toMatchObject({ operation: "files.get", error_code: "storage_failed", reason: "timeout" });
});

it("preserves successful downloads and missing objects without reporting", async () => {
  storageReturns(new Response("mock bytes"));
  expect(await (await download())?.text()).toBe("mock bytes");
  storageReturns(new Response(null, { status: 404 }));
  expect(await download()).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ["body failure", 0],
  ["oversized chunks", 1],
] as const)("keeps the original failure on %s", async (kind, cancellations) => {
  let reads = 0;
  const cancel = vi.fn<() => void>();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads++;
      if (kind === "body failure") {
        controller.error(new Error("private transport detail"));
      } else {
        controller.enqueue(new Uint8Array(2048).fill(120));
      }
    },
    cancel,
  });
  storageReturns(new Response(body, { status: 500, headers: { "cf-ray": ray } }));
  await expect(download()).rejects.toMatchObject({ message: "R2 download failed (500)", reason: "http_500" });
  expect(event().contexts.storage).toEqual({ cf_ray: ray });
  expect(JSON.stringify(event())).not.toContain("private transport detail");
  expect(reads).toBeLessThanOrEqual(4);
  expect(cancel).toHaveBeenCalledTimes(cancellations);
});

it.each(["230b030023ae2822-SJC-private", "230b030023ae2822", "230b030023ae2822-SJC,other", "https://private.invalid"])(
  "rejects malformed correlation headers",
  async (header) => {
    storageReturns(
      new Response("<Error><Code>ServiceUnavailable</Code></Error>", {
        status: 503,
        headers: { "cf-ray": header },
      }),
    );
    await expect(download()).rejects.toMatchObject({ reason: "http_503" });
    expect(event().contexts.storage).toEqual({ s3_code: "ServiceUnavailable" });
  },
);

it("does not pass arbitrary error properties into storage telemetry", async () => {
  const error = Object.assign(new Error("private"), {
    code: "storage_failed",
    reason: "http_500",
    diagnostics: { s3_code: "InternalError", cf_ray: ray, body: "private" },
    s3_code: "InternalError",
    cf_ray: ray,
  });
  await reportBackendError(error, "files.get");
  expect(event().contexts?.storage).toBeUndefined();
  expect(JSON.stringify(event())).not.toContain(ray);
});
