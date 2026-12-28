import { expect, it, vi } from "vitest";

import { internal } from "../_generated/api";
import { harness } from "../test.helpers";
import { seedMuseum } from "./testFactories";

it("reports private upstream identity through museumPhotos.lookUp without leaking request data", async () => {
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async (url) => new Response("{}", { status: String(url).includes("ingest.sentry.io") ? 200 : 429 }),
    );
  vi.stubGlobal("fetch", fetcher);
  const t = harness();
  const venueId = await t.run(async (ctx) => {
    const id = await seedMuseum(ctx, { wikidataId: "Q123456" });
    await ctx.db.insert("museumPhotos", { venueId: id, wikidataId: "Q123456", requestedAt: Date.now() });
    return id;
  });
  await expect(t.action(internal.museumPhotos.lookUp, { venueId, wikidataId: "Q123456", attempt: 3 })).rejects.toThrow(
    /wikidata_error/,
  );
  const call = fetcher.mock.calls.find(([url]) => String(url).includes("ingest.sentry.io"));
  const sent = JSON.parse(String(call?.[1]?.body).split("\n")[2]);
  expect(sent.contexts?.upstream).toEqual({ provider: "wikidata", stage: "entities" });
  expect(sent.tags).toMatchObject({ operation: "museumPhotos.lookUp", reason: "http_429" });
  expect(JSON.stringify(sent)).not.toContain("Q123456");
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ["commons", "imageinfo"],
  ["wikipedia", "extracts"],
] as const)("keeps %s diagnostics private through reporting", async (provider, stage) => {
  const { commonsImages, wikipediaArticle } = await import("./wikidata");
  const { reportBackendError } = await import("./observability");
  vi.stubEnv("SENTRY_DSN", `https://public@${provider}.ingest.sentry.io/123`);
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    async (url) =>
      new Response("private response", {
        status: String(url).includes("ingest.sentry.io") ? 200 : 429,
        headers: { "Retry-After": "private header" },
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const error = await (
    provider === "commons" ? commonsImages(["private filename"]) : wikipediaArticle("private title")
  ).catch((e: unknown) => e);
  expect(error).toMatchObject({ data: { code: "wikidata_error", reason: "http_429" } });
  expect(JSON.stringify(error)).not.toContain("provider");
  await reportBackendError(error, "museumPhotos.lookUp", { diagnostics: { step: "lookup" } });
  const sent = JSON.parse(String(fetcher.mock.calls[1][1]?.body).split("\n")[2]);
  expect(sent.contexts.upstream).toEqual({ provider, stage });
  expect(sent.contexts.operation).toEqual({ step: "lookup" });
  expect(JSON.stringify(sent)).not.toContain("private");
});

it("rejects unknown providers and stages without attaching arbitrary input", async () => {
  const { rememberWikidataFailure, wikidataDiagnostics } = await import("./wikidataDiagnostics");
  for (const [api, action] of [
    ["https://private.invalid", "query"],
    ["https://www.wikidata.org/w/api.php", "private-action"],
  ]) {
    const error = new Error();
    rememberWikidataFailure(error, api, { action });
    expect(wikidataDiagnostics(error)).toBeUndefined();
  }
});
