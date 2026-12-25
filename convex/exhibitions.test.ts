import type { Infer } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import { discoverableMuseumIds, inRegion, regions } from "./exhibitions";
import type { exhibitionImport } from "./lib/exhibitionValidators";
import { seedMuseum } from "./lib/testFactories";
import { harness, type Harness } from "./test.helpers";

type Import = Infer<typeof exhibitionImport>;
const NOW = Date.parse("2026-10-09T19:00:00Z");
const VENUE_KEY = "wikidata:verified-museum";

function exhibition(overrides: Partial<Import> = {}): Import {
  return {
    venueKey: VENUE_KEY,
    title: "Between Worlds",
    sourceUrl: "https://museum.example/exhibitions/between-worlds",
    sourceSha256: "a".repeat(64),
    checkedAt: NOW - 1000,
    timeZone: "America/Los_Angeles",
    viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-31" }],
    ...overrides,
  };
}

async function fixture(overrides = {}, transactionLimits?: { documentsRead: number }) {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const t = harness({ transactionLimits });
  const museumId = await t.run((ctx) =>
    seedMuseum(ctx, {
      key: VENUE_KEY,
      name: "Verified Museum",
      website: "https://museum.example",
      lat: 37.785,
      lng: -122.401,
      city: "San Francisco",
      country: "US",
      ...overrides,
    }),
  );
  return { t, museumId };
}

async function exportedShows(t: Harness) {
  return (await t.query(internal.exhibitions.exportPage, { paginationOpts: { numItems: 10, cursor: null } })).page;
}

async function exportedShow(t: Harness) {
  return (await exportedShows(t))[0];
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("verified exhibition import", () => {
  it("resolves the deployment's museum key and keeps one row on exact retries", async () => {
    const { t, museumId } = await fixture();
    const record = exhibition();
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [record] })).toEqual({
      inserted: 1,
      updated: 0,
      unchanged: 0,
    });
    const first = await t.query(internal.exhibitions.exportPage, {
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(first.page).toEqual([
      expect.objectContaining({ ...record, museumId, finalEndAt: Date.parse("2026-11-01T06:59:59.999Z") }),
    ]);
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [record] })).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
    });
    expect(await t.query(internal.exhibitions.exportPage, { paginationOpts: { numItems: 10, cursor: null } })).toEqual(
      first,
    );
  });

  it("replaces revised dates without duplicating a show and rejects older or simultaneous conflicting evidence", async () => {
    const { t } = await fixture();
    const original = exhibition();
    await t.action(internal.exhibitions.upsertBatch, { records: [original] });
    const updated = exhibition({
      checkedAt: NOW,
      sourceSha256: "b".repeat(64),
      viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-11-02" }],
    });
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [updated] })).toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
    });
    await expect(t.action(internal.exhibitions.upsertBatch, { records: [original] })).rejects.toThrow(
      "stale_exhibition",
    );
    await expect(
      t.action(internal.exhibitions.upsertBatch, { records: [{ ...updated, sourceSha256: "c".repeat(64) }] }),
    ).rejects.toThrow("timestamp_collision");
    const exported = await t.query(internal.exhibitions.exportPage, {
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(exported.page).toHaveLength(1);
    expect(exported.page[0]).toMatchObject(updated);
  });

  it("keeps a show's category through a read that names none and takes the next one named", async () => {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, { records: [exhibition({ category: "photography" })] });
    const reread = exhibition({ checkedAt: NOW, sourceSha256: "b".repeat(64) });
    await t.action(internal.exhibitions.upsertBatch, { records: [reread] });
    expect((await exportedShow(t)).category).toBe("photography");
    await t.action(internal.exhibitions.upsertBatch, {
      records: [{ ...reread, checkedAt: NOW + 1, category: "history_archives" }],
    });
    expect((await exportedShow(t)).category).toBe("history_archives");
  });

  it("fills in hand-judged categories only for shows the listing model has not given one", async () => {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition(), exhibition({ title: "Read Later", category: "painting" })],
    });
    const rows = (await t.run((ctx) => ctx.db.query("exhibitions").collect())).toSorted((a, b) =>
      a.title.localeCompare(b.title),
    );
    expect(
      await t.mutation(internal.exhibitions.fillCategories, {
        categories: rows.map((row) => ({ exhibitionId: row._id, category: "photography" as const })),
      }),
    ).toEqual({ filled: 1 });
    const after = await t.run((ctx) => ctx.db.query("exhibitions").collect());
    expect(Object.fromEntries(after.map((row) => [row.title, row.category]))).toEqual({
      "Between Worlds": "photography",
      "Read Later": "painting",
    });
  });

  it("keeps a show's description through a read that writes none and takes the next one written", async () => {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition({ description: "Photographs of coastal light." })],
    });
    const reread = exhibition({ checkedAt: NOW, sourceSha256: "b".repeat(64) });
    await t.action(internal.exhibitions.upsertBatch, { records: [reread] });
    expect((await exportedShow(t)).description).toBe("Photographs of coastal light.");
    await t.action(internal.exhibitions.upsertBatch, {
      records: [{ ...reread, checkedAt: NOW + 1, description: "Paintings of the sea." }],
    });
    expect((await exportedShow(t)).description).toBe("Paintings of the sea.");
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: [{ ...reread, checkedAt: NOW + 2, description: " Padded." }],
      }),
    ).rejects.toThrow("invalid_import_file");
  });

  it.each([
    ["2027-10-01", "https://museum.example/exhibitions/between-worlds"],
    [null, "https://museum.example/exhibitions/between-worlds-2027"],
  ])(
    "keeps a description and picture through an extension but drops them for a new edition with start %s at %s",
    async (startDate, sourceUrl) => {
      const { t } = await fixture();
      const carried = {
        description: "Prints by last year's winning artists.",
        imageUrl: "https://museum.example/2026.jpg",
        imageCheckedAt: NOW - 500,
      };
      await t.action(internal.exhibitions.upsertBatch, { records: [exhibition(carried)] });
      await t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition({ checkedAt: NOW, viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-11-30" }] })],
      });
      expect(await exportedShow(t)).toMatchObject(carried);

      // The page now lists just the closing date of the extended run.
      await t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition({ checkedAt: NOW + 1, viewingPeriods: [{ startDate: null, endDate: "2026-11-30" }] })],
      });
      expect(await exportedShow(t)).toMatchObject(carried);

      vi.setSystemTime(Date.parse("2027-10-09T19:00:00Z"));
      await t.action(internal.exhibitions.upsertBatch, {
        records: [
          exhibition({ checkedAt: Date.now(), sourceUrl, viewingPeriods: [{ startDate, endDate: "2027-10-31" }] }),
        ],
      });
      const edition = await exportedShow(t);
      for (const field of Object.keys(carried)) expect(edition).not.toHaveProperty(field);
    },
  );

  it.each([
    {
      change: "a later closing date in place of an earlier one",
      stored: [{ startDate: null, endDate: "2026-10-31" }],
      listed: [{ startDate: null, endDate: "2027-01-31" }],
      readAt: "2026-10-20",
    },
    {
      change: "just a later closing date",
      stored: [{ startDate: "2026-10-01", endDate: "2026-10-31" }],
      listed: [{ startDate: null, endDate: "2027-01-31" }],
      readAt: "2026-10-31",
    },
    {
      change: "just the run after a closure",
      stored: [
        { startDate: "2026-10-01", endDate: "2026-10-31" },
        { startDate: "2026-11-15", endDate: "2026-12-31" },
      ],
      listed: [{ startDate: "2026-11-15", endDate: "2026-12-31" }],
      readAt: "2026-11-05",
    },
  ])(
    "keeps an open show's picture and looks for a newer one when its page lists $change",
    async ({ stored, listed, readAt }) => {
      const { t } = await fixture();
      const imageUrl = "https://museum.example/2026.jpg";
      await t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition({ viewingPeriods: stored, imageUrl, imageCheckedAt: NOW - 500 })],
      });

      vi.setSystemTime(Date.parse(`${readAt}T19:00:00Z`));
      await t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition({ checkedAt: Date.now(), viewingPeriods: listed })],
      });
      const show = await exportedShow(t);
      expect(show).toMatchObject({ viewingPeriods: listed, imageUrl });
      expect(show).not.toHaveProperty("imageCheckedAt");
    },
  );

  it("fills in hand-written descriptions only for shows without one and rejects untrimmed or overlong text", async () => {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition(), exhibition({ title: "Read Later", description: "Paintings of the sea." })],
    });
    const rows = await t.run((ctx) => ctx.db.query("exhibitions").collect());
    const fill = (description: string) =>
      t.mutation(internal.exhibitions.fillDescriptions, {
        descriptions: rows.map(({ _id, checkedAt }) => ({ exhibitionId: _id, checkedAt, description })),
      });
    await expect(fill("Two\nlines.")).rejects.toThrow("invalid_import_file");
    await expect(fill("x".repeat(301))).rejects.toThrow("invalid_import_file");
    expect(await fill("Photographs of coastal light.")).toEqual({ filled: 1 });
    const after = await t.run((ctx) => ctx.db.query("exhibitions").collect());
    expect(Object.fromEntries(after.map((row) => [row.title, row.description]))).toEqual({
      "Between Worlds": "Photographs of coastal light.",
      "Read Later": "Paintings of the sea.",
    });
  });

  it("skips a hand-written description when the exported ID now belongs to another edition", async () => {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, { records: [exhibition()] });
    const { exhibitionId, checkedAt } = await exportedShow(t);
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition({ checkedAt: NOW, viewingPeriods: [{ startDate: "2027-10-01", endDate: "2027-10-31" }] })],
    });
    expect((await exportedShow(t)).exhibitionId).toBe(exhibitionId);
    const result = await t.mutation(internal.exhibitions.fillDescriptions, {
      descriptions: [{ exhibitionId, checkedAt, description: "Last year's winning prints." }],
    });
    expect(result.filled).toBe(0);
    expect((await exportedShow(t)).description).toBeUndefined();
  });

  it("rolls back all rows when any venue is missing", async () => {
    const { t } = await fixture();
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition(), exhibition({ venueKey: "missing", title: "Unknown" })],
      }),
    ).rejects.toThrow("not_found");
    expect(
      (await t.query(internal.exhibitions.exportPage, { paginationOpts: { numItems: 10, cursor: null } })).page,
    ).toEqual([]);
  });

  it("updates and removes images without revising source evidence, rejecting stale or conflicting image checks", async () => {
    const { t } = await fixture();
    const original = exhibition();
    await t.action(internal.exhibitions.upsertBatch, { records: [original] });
    const enriched = { ...original, imageUrl: "https://museum.example/show.jpg", imageCheckedAt: NOW };
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [enriched] })).toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
    });
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [enriched] })).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
    });
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [original] })).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: 1,
    });
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: [{ ...enriched, imageUrl: "https://museum.example/other.jpg" }],
      }),
    ).rejects.toThrow("image_timestamp_collision");
    await expect(
      t.action(internal.exhibitions.upsertBatch, { records: [{ ...enriched, imageCheckedAt: NOW - 1 }] }),
    ).rejects.toThrow("stale_image");
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: [{ ...enriched, imageCheckedAt: NOW + 1, sourceSha256: "b".repeat(64) }],
      }),
    ).rejects.toThrow("timestamp_collision");
    const cleared = { ...original, imageCheckedAt: NOW + 1 };
    await t.action(internal.exhibitions.upsertBatch, { records: [cleared] });
    const stored = await exportedShow(t);
    expect(stored).toMatchObject(cleared);
    expect(stored.imageUrl).toBeUndefined();
    await expect(t.action(internal.exhibitions.upsertBatch, { records: [enriched] })).rejects.toThrow("stale_image");
  });

  it("keeps a checked picture but looks the show up again once a later import cites another page", async () => {
    const { t, museumId } = await fixture();
    const picture = { imageUrl: "https://museum.example/show.jpg", imageCheckedAt: NOW - 500 };
    await t.action(internal.exhibitions.upsertBatch, { records: [exhibition(picture)] });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition({ checkedAt: NOW - 100, sourceSha256: "b".repeat(64) })],
    });
    expect(await exportedShow(t)).toMatchObject(picture);

    const moved = "https://museum.example/whats-on";
    await t.action(internal.exhibitions.upsertBatch, { records: [exhibition({ checkedAt: NOW, sourceUrl: moved })] });

    const stored = await exportedShow(t);
    expect(stored).toMatchObject({ sourceUrl: moved, imageUrl: picture.imageUrl });
    expect(stored).not.toHaveProperty("imageCheckedAt");
    expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toEqual([
      expect.objectContaining({ sourceUrl: moved, imageUrl: picture.imageUrl }),
    ]);
  });

  it.each(["flag", "registry"] as const)("refuses opted-out venues via %s", async (kind) => {
    const { t, museumId } = await fixture({ optOut: kind === "flag" });
    if (kind === "registry") {
      await t.run((ctx) =>
        ctx.db.insert("optOuts", {
          target: { kind: "venue", venueId: museumId },
          requester: "museum",
          receivedAt: NOW,
        }),
      );
    }
    await expect(t.action(internal.exhibitions.upsertBatch, { records: [exhibition()] })).rejects.toThrow(
      "venue_opted_out",
    );
  });

  it("accepts official subdomains and preserves closing-only dates and explicit closure gaps", async () => {
    const { t } = await fixture();
    const record = exhibition({
      sourceUrl: "https://exhibitions.museum.example/between-worlds",
      viewingPeriods: [
        { startDate: null, endDate: "2026-10-31" },
        { startDate: "2026-11-03", endDate: "2026-11-30" },
      ],
    });
    await t.action(internal.exhibitions.upsertBatch, { records: [record] });
    expect(await exportedShow(t)).toMatchObject(record);
  });

  it.each([
    { title: " " },
    { title: " Between Worlds" },
    { venueKey: "" },
    { sourceUrl: "http://museum.example/exhibitions" },
    { sourceUrl: "https://museum.example.evil/exhibitions" },
    { sourceUrl: "https://user:secret@museum.example/exhibitions" },
    { sourceSha256: "invented" },
    { imageUrl: "http://cdn.museum.example/show.jpg" },
    { imageUrl: "https://user:secret@cdn.museum.example/show.jpg" },
    { imageUrl: "default image here" },
    { checkedAt: -1 },
    { checkedAt: NOW + 60001 },
    { imageCheckedAt: -1 },
    { imageCheckedAt: NOW + 60001 },
    { timeZone: "America/New_York" },
    { viewingPeriods: [] },
    { viewingPeriods: [{ startDate: "2026-02-30", endDate: "2026-10-31" }] },
    { viewingPeriods: [{ startDate: "2026-11-01", endDate: "2026-10-31" }] },
    {
      viewingPeriods: [
        { startDate: "2026-10-01", endDate: "2026-10-31" },
        { startDate: "2026-10-31", endDate: "2026-11-30" },
      ],
    },
    {
      viewingPeriods: [
        { startDate: "2026-10-01", endDate: "2026-10-31" },
        { startDate: null, endDate: "2026-11-30" },
      ],
    },
  ])("refuses invalid or untrusted evidence %j", async (invalid) => {
    const { t } = await fixture();
    await expect(t.action(internal.exhibitions.upsertBatch, { records: [exhibition(invalid)] })).rejects.toThrow(
      "exhibition_metadata",
    );
  });

  it("refuses duplicate museums, or duplicate normalized titles, in the same batch", async () => {
    const { t } = await fixture();
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: [exhibition(), exhibition({ title: "BETWEEN WORLDS" })],
      }),
    ).rejects.toThrow("duplicate_entry");
    await expect(t.query(internal.exhibitions.venuesForImport, { venueKeys: [VENUE_KEY, VENUE_KEY] })).rejects.toThrow(
      "duplicate_entry",
    );
  });

  it("bounds the import batch", async () => {
    const { t } = await fixture();
    await expect(
      t.action(internal.exhibitions.upsertBatch, {
        records: Array.from({ length: 101 }, (_, index) => exhibition({ title: `Show ${index}` })),
      }),
    ).rejects.toThrow("batch_too_large");
  });

  it("preflights local venues and reads back exact provenance without merging shared museum listings", async () => {
    const { t, museumId } = await fixture();
    const secondId = await t.run((ctx) =>
      seedMuseum(ctx, {
        key: "wikidata:second-museum",
        name: "Second Museum",
        website: "https://museum.example",
        lat: 37.785,
        lng: -122.401,
      }),
    );
    const records = [exhibition(), exhibition({ venueKey: "wikidata:second-museum" })];
    const venueKeys = records.map((record) => record.venueKey);
    expect(await t.query(internal.exhibitions.venuesForImport, { venueKeys })).toEqual([
      { venueKey: VENUE_KEY, museumId, name: "Verified Museum", timeZone: "America/Los_Angeles", optOut: false },
      {
        venueKey: "wikidata:second-museum",
        museumId: secondId,
        name: "Second Museum",
        timeZone: "America/Los_Angeles",
        optOut: false,
      },
    ]);
    await t.action(internal.exhibitions.upsertBatch, { records });
    const shows = records.map(({ venueKey, title }) => ({ venueKey, title }));
    const exported = await t.query(internal.exhibitions.exportByTitles, { shows });
    expect(exported).toEqual([
      expect.objectContaining({ ...records[0], museumId }),
      expect.objectContaining({ ...records[1], museumId: secondId }),
    ]);
    expect(exported[0].exhibitionId).not.toEqual(exported[1].exhibitionId);
    await expect(t.query(internal.exhibitions.venuesForImport, { venueKeys: ["missing"] })).rejects.toThrow(
      "not_found",
    );
    await expect(
      t.query(internal.exhibitions.exportByTitles, { shows: Array.from({ length: 101 }, () => shows[0]) }),
    ).rejects.toThrow("batch_too_large");
  });

  it("reads back only the named shows, however many their museum has stored", async () => {
    const { t } = await fixture({}, { documentsRead: 10 });
    const titles = Array.from({ length: 12 }, (_, index) => `Show ${index}`);
    for (const title of titles) await t.action(internal.exhibitions.upsertBatch, { records: [exhibition({ title })] });
    const named = (title: string) => ({ venueKey: VENUE_KEY, title });
    const rows = await t.query(internal.exhibitions.exportByTitles, {
      shows: [named("Show 11"), named("Never imported"), named("Show 3")],
    });
    expect(rows.map((row) => row.title)).toEqual(["Show 11", "Show 3"]);
  });
});

describe("Explore region catalog", () => {
  const REGION = "sf-bay-area";
  // Explore lists a new show once its picture lookup has run.
  const lookedUp = (overrides: Partial<Import> = {}) => exhibition({ imageCheckedAt: NOW - 1000, ...overrides });

  it("holds a new show back until its picture lookup has run, or for two hours", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition(), exhibition({ title: "Paper Worlds" })],
    });
    const [waiting, checked] = await exportedShows(t);
    const titles = async () => ({
      inRegion: (await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).exhibitions.map(
        (row) => row.title,
      ),
      atMuseum: (await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions.map((row) => row.title),
      regions: (await t.query(api.exhibitions.regions, { asOf: NOW })).map((row) => row.region),
    });
    expect(await titles()).toEqual({ inRegion: [], atMuseum: [], regions: [] });
    expect(
      (await t.query(api.exhibitions.byIds, { exhibitionIds: [waiting.exhibitionId], asOf: NOW })).exhibitions,
    ).toHaveLength(1);

    await t.mutation(internal.exhibitionImages.recordImages, {
      checkedAt: NOW,
      results: [{ exhibitionId: checked.exhibitionId, sourceUrl: checked.sourceUrl }],
    });
    expect(await titles()).toEqual({ inRegion: [checked.title], atMuseum: [checked.title], regions: [REGION] });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await t.action(internal.exhibitions.upsertBatch, {
      records: [exhibition({ checkedAt: NOW, title: waiting.title })],
    });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 - 1);
    await t.finishInProgressScheduledFunctions();
    expect((await titles()).inRegion).toEqual([checked.title]);
    const before = await t.run((ctx) => ctx.db.get("exhibitions", waiting.exhibitionId));

    await vi.advanceTimersByTimeAsync(1);
    await t.finishInProgressScheduledFunctions();
    const after = await t.run((ctx) => ctx.db.get("exhibitions", waiting.exhibitionId));
    // The cutoff must change a query dependency, not just return a new result when called again.
    expect(after).not.toEqual(before);
    expect(after).not.toHaveProperty("imageCheckedAt");
    const visible = await titles();
    expect(visible.inRegion.toSorted()).toEqual([waiting.title, checked.title].toSorted());
    expect(visible.atMuseum.toSorted()).toEqual([waiting.title, checked.title].toSorted());
    expect(visible.regions).toEqual([REGION]);
  });

  it("hides audited museums and shows from discovery while retaining their records and imported evidence", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, { records: [lookedUp()] });
    const stored = await exportedShow(t);
    expect((await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).museums).toHaveLength(1);
    await t.action(internal.museumAudit.applyBatch, {
      records: [{ key: VENUE_KEY, excludedFromDiscovery: true }],
    });
    expect(await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).toEqual({
      museums: [],
      exhibitions: [],
    });
    expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([]);
    expect(await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).toEqual({ museums: [], exhibitions: [] });
    expect(await t.run((ctx) => ctx.db.get("museums", museumId))).toMatchObject({ excludedFromDiscovery: true });
    expect(await exportedShow(t)).toEqual(stored);
  });

  it("lists a museum's shows and refresh schedule under its new region after a reseed moves it", async () => {
    const { t, museumId } = await fixture({ region: "country:US" });
    await t.action(internal.exhibitions.upsertBatch, { records: [lookedUp()] });
    await t.run((ctx) =>
      ctx.db.insert("exhibitionRefreshes", { museumId, region: "country:US", dueAt: NOW, failures: 0 }),
    );
    const { _id, _creationTime, optOut, contributionRevision, ...row } = (await t.run((ctx) =>
      ctx.db.get("museums", museumId),
    ))!;
    await t.mutation(internal.ingest.upsertMuseums, { rows: [{ ...row, region: REGION }] });
    expect((await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).exhibitions).toHaveLength(1);
    expect((await t.query(api.exhibitions.inRegion, { region: "country:US", asOf: NOW })).exhibitions).toEqual([]);
    expect((await t.query(api.exhibitions.regions, { asOf: NOW })).map(({ region }) => region)).toEqual([REGION]);
    const schedule = await t.run((ctx) =>
      ctx.db
        .query("exhibitionRefreshes")
        .withIndex("by_museumId", (q) => q.eq("museumId", museumId))
        .unique(),
    );
    expect(schedule).toMatchObject({ region: REGION });
  });

  it.each([false, true])("keeps saved shows readable after discovery exclusion (alias: %s)", async (alias) => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, { records: [lookedUp()] });
    const stored = await exportedShow(t);
    const args = { exhibitionIds: [stored.exhibitionId], asOf: NOW };
    const before = await t.query(api.exhibitions.byIds, args);
    if (alias) await t.run((ctx) => seedMuseum(ctx, { key: "survivor" }));
    await t.action(internal.museumAudit.applyBatch, {
      records: [{ key: VENUE_KEY, excludedFromDiscovery: true, ...(alias ? { duplicateOf: "survivor" } : {}) }],
    });

    expect(await t.query(api.exhibitions.byIds, args)).toEqual(before);
    expect(await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).toEqual({
      museums: [],
      exhibitions: [],
    });
    expect(await t.query(api.exhibitions.byIds, { ...args, asOf: stored.finalEndAt + 1 })).toEqual({
      museums: [],
      exhibitions: [],
    });
    await t.run((ctx) =>
      ctx.db.insert("optOuts", { target: { kind: "venue", venueId: museumId }, requester: "museum", receivedAt: NOW }),
    );
    expect(await t.query(api.exhibitions.byIds, args)).toEqual({ museums: [], exhibitions: [] });
  });

  it("looks up saved exhibitions and museum details independently of a browsing region", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    const otherMuseumId = await t.run((ctx) =>
      seedMuseum(ctx, {
        key: "london-museum",
        region: "london",
        name: "London Museum",
        lat: 51.5,
        lng: -0.13,
        website: "https://museum.example",
      }),
    );
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp(), lookedUp({ venueKey: "london-museum", timeZone: "Europe/London" })],
    });
    const rows = await exportedShows(t);
    const catalog = await t.query(api.exhibitions.byIds, {
      exhibitionIds: rows.map((row) => row.exhibitionId),
      asOf: NOW,
    });
    expect(new Set(catalog.museums.map((row) => row.museumId))).toEqual(new Set([museumId, otherMuseumId]));
    expect(catalog.exhibitions).toHaveLength(2);
    const museum = await t.query(api.exhibitions.atMuseum, { museumId: otherMuseumId, asOf: NOW });
    expect(museum.museums.map((row) => row.museumId)).toEqual([otherMuseumId]);
    expect(museum.exhibitions.map((row) => row.museumId)).toEqual([otherMuseumId]);
    await t.run((ctx) => ctx.db.delete("exhibitions", rows[0].exhibitionId));
    expect(
      (await t.query(api.exhibitions.byIds, { exhibitionIds: [rows[0].exhibitionId], asOf: NOW })).exhibitions,
    ).toEqual([]);
  });

  it("reads a region's shows with live museum names and inclusive local closing dates", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp({ viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-09" }] })],
    });
    await t.run((ctx) => ctx.db.patch("museums", museumId, { name: "Current Museum Name" }));
    const beforeLocalMidnight = Date.parse("2026-10-10T06:59:59.999Z");
    expect(await t.query(api.exhibitions.inRegion, { region: REGION, asOf: beforeLocalMidnight })).toEqual({
      museums: [{ museumId, name: "Current Museum Name", city: "San Francisco", lat: 37.785, lng: -122.401 }],
      exhibitions: [
        {
          exhibitionId: expect.any(String),
          museumId,
          title: "Between Worlds",
          sourceUrl: lookedUp().sourceUrl,
          viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-09" }],
        },
      ],
    });
    expect(
      (await t.query(api.exhibitions.inRegion, { region: REGION, asOf: beforeLocalMidnight + 1 })).exhibitions,
    ).toEqual([]);
  });

  it("lists every current show in a region with more than a thousand", async () => {
    const { t } = await fixture({ region: REGION });
    const records = Array.from({ length: 1200 }, (_, index) => lookedUp({ title: `Show ${index}` }));
    for (let start = 0; start < records.length; start += 100) {
      await t.action(internal.exhibitions.upsertBatch, { records: records.slice(start, start + 100) });
    }
    const { exhibitions } = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
    expect(exhibitions).toHaveLength(records.length);
  });

  it("returns a show's preview image when the import found one", async () => {
    const { t } = await fixture({ region: REGION });
    const imageUrl = "https://images.ctfassets.example/tides.jpg";
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp({ imageUrl })],
    });
    const { exhibitions } = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
    expect(exhibitions.map((row) => [row.title, row.imageUrl])).toEqual([["Between Worlds", imageUrl]]);
  });

  it("returns a show's category when the listing read named one", async () => {
    const { t } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp({ category: "ceramics_craft" }), lookedUp({ title: "Unread" })],
    });
    const { exhibitions } = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
    expect(exhibitions.map((row) => [row.title, row.category])).toEqual([
      ["Between Worlds", "ceramics_craft"],
      ["Unread", undefined],
    ]);
  });

  it("returns a show's description when looked up by ID but leaves it out of region and museum lists", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp({ description: "Photographs of coastal light." }), lookedUp({ title: "Unread" })],
    });
    const { exhibitions } = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
    expect(exhibitions.some((row) => "description" in row)).toBe(false);
    const atMuseum = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(atMuseum.exhibitions.some((row) => "description" in row)).toBe(false);
    const byIds = await t.query(api.exhibitions.byIds, {
      exhibitionIds: exhibitions.map((row) => row.exhibitionId),
      asOf: NOW,
    });
    expect(byIds.exhibitions.map((row) => [row.title, row.description])).toEqual([
      ["Between Worlds", "Photographs of coastal light."],
      ["Unread", undefined],
    ]);
  });

  it("keeps upcoming and temporarily closed shows while excluding fully ended ones", async () => {
    const { t } = await fixture({ region: REGION });
    const records = [
      lookedUp({ title: "Ended", viewingPeriods: [{ startDate: "2026-09-01", endDate: "2026-10-08" }] }),
      lookedUp({ title: "Upcoming", viewingPeriods: [{ startDate: "2026-10-10", endDate: "2026-10-31" }] }),
      lookedUp({
        title: "Returns after closure",
        viewingPeriods: [
          { startDate: "2026-09-01", endDate: "2026-10-08" },
          { startDate: "2026-10-11", endDate: "2026-11-30" },
        ],
      }),
    ];
    await t.action(internal.exhibitions.upsertBatch, { records });
    const { exhibitions } = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
    expect(exhibitions.map((row) => row.title)).toEqual(["Upcoming", "Returns after closure"]);
    expect(exhibitions[1].viewingPeriods).toEqual(records[2].viewingPeriods);
  });

  it("ends a viewing period at local midnight after daylight saving time changes", async () => {
    const { t } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, {
      records: [lookedUp({ viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-11-01" }] })],
    });
    const lastMillisecond = Date.parse("2026-11-02T07:59:59.999Z");
    const shows = async (asOf: number) =>
      (await t.query(api.exhibitions.inRegion, { region: REGION, asOf })).exhibitions;
    expect(await shows(lastMillisecond)).toHaveLength(1);
    expect(await shows(lastMillisecond + 1)).toEqual([]);
  });

  it("lists each region with a show still on once, at one of its museums", async () => {
    const { t } = await fixture({ region: REGION });
    const places = [
      { key: "wikidata:second-sf", region: REGION, lat: 37.8, lng: -122.27 },
      { key: "wikidata:london", region: "london", lat: 51.5, lng: -0.13 },
      { key: "wikidata:paris", region: "paris", lat: 48.86, lng: 2.34 },
    ];
    for (const place of places) {
      await t.run((ctx) => seedMuseum(ctx, { ...place, name: place.key, website: "https://museum.example" }));
    }
    await t.action(internal.exhibitions.upsertBatch, {
      records: [
        lookedUp(),
        lookedUp({ venueKey: "wikidata:second-sf", timeZone: "America/Los_Angeles" }),
        lookedUp({ venueKey: "wikidata:london", timeZone: "Europe/London" }),
        lookedUp({
          venueKey: "wikidata:paris",
          timeZone: "Europe/Paris",
          viewingPeriods: [{ startDate: "2026-09-01", endDate: "2026-10-08" }],
        }),
      ],
    });
    expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([
      { region: "london", lat: 51.5, lng: -0.13 },
      { region: REGION, lat: expect.any(Number), lng: expect.any(Number) },
    ]);
    expect((await t.query(api.exhibitions.inRegion, { region: "london", asOf: NOW })).museums).toEqual([
      expect.objectContaining({ name: "wikidata:london" }),
    ]);
  });

  describe("across several museums", () => {
    // The Bay Area's shows close in an order unlike the museums' own: twice at a hidden one, then Third, First, Third.
    async function severalMuseums() {
      const { t, museumId: first } = await fixture({ region: REGION, name: "First" });
      const add = (key: string, overrides: Parameters<typeof seedMuseum>[1]) =>
        t.run((ctx) => seedMuseum(ctx, { key, name: key, website: "https://museum.example", ...overrides }));
      const sf = { region: REGION, lat: 37.8, lng: -122.27 };
      const hidden = await add("Hidden", { ...sf, excludedFromDiscovery: true });
      const third = await add("Third", { ...sf, lat: 37.9 });
      const london = await add("London", { region: "london", lat: 51.5, lng: -0.13 });
      await t.action(internal.exhibitions.upsertBatch, {
        records: ["Hidden", "Hidden", "Third", VENUE_KEY, "Third", "London"].map((venueKey, index) =>
          lookedUp({
            venueKey,
            title: `Show ${index}`,
            timeZone: venueKey === "London" ? "Europe/London" : "America/Los_Angeles",
            viewingPeriods: [{ startDate: null, endDate: `2026-10-2${index}` }],
          }),
        ),
      });
      return { t, first, hidden, third, london };
    }

    it("lists museums in the order of their first show and places a region at the first one visible", async () => {
      const { t, first, hidden, third, london } = await severalMuseums();
      const catalog = await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW });
      expect(catalog.museums.map((row) => row.museumId)).toEqual([third, first]);
      expect(catalog.exhibitions.map((row) => [row.title, row.museumId])).toEqual([
        ["Show 2", third],
        ["Show 3", first],
        ["Show 4", third],
      ]);
      expect(
        await t.query(api.exhibitions.discoverableMuseumIds, { museumIds: [london, third, hidden, first, third] }),
      ).toEqual([london, third, first]);
      expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([
        { region: "london", lat: 51.5, lng: -0.13 },
        { region: REGION, lat: 37.9, lng: -122.27 },
      ]);
    });

    it("reads museums together and each only once", async () => {
      const { t, first, hidden, third, london } = await severalMuseums();
      vi.useRealTimers();
      async function museumReads(query: unknown, args: object) {
        const { _handler: handler } = query as { _handler: (ctx: QueryCtx, args: object) => Promise<unknown> };
        const ids: unknown[] = [];
        let active = 0;
        let together = 0;
        await t.run(async (ctx) => {
          const get = ctx.db.get.bind(ctx.db) as (...read: unknown[]) => Promise<never>;
          vi.spyOn(ctx.db, "get").mockImplementation(async (...read: unknown[]) => {
            ids.push(read[1]);
            together = Math.max(together, ++active);
            // Held for a turn, so every read that does not wait for this one starts first.
            await new Promise((resolve) => setTimeout(resolve, 0));
            active--;
            return get(...read);
          });
          await handler(ctx, args);
        });
        return { ids, together };
      }
      expect(await museumReads(inRegion, { region: REGION, asOf: NOW })).toEqual({
        ids: [hidden, third, first],
        together: 3,
      });
      expect(await museumReads(discoverableMuseumIds, { museumIds: [london, third, hidden, first, third] })).toEqual({
        ids: [london, third, hidden, first],
        together: 4,
      });
      expect(await museumReads(regions, { asOf: NOW })).toEqual({
        ids: [london, hidden, third],
        together: 2,
      });
    });
  });

  it.each(["flag", "registry", "deleted"] as const)("hides imported venues later %s", async (kind) => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.action(internal.exhibitions.upsertBatch, { records: [lookedUp()] });
    await t.run(async (ctx) => {
      if (kind === "deleted") {
        await ctx.db.delete("museums", museumId);
      } else if (kind === "flag") {
        await ctx.db.patch("museums", museumId, { optOut: true });
      } else {
        await ctx.db.insert("optOuts", {
          target: { kind: "venue", venueId: museumId },
          requester: "museum",
          receivedAt: NOW,
        });
      }
    });
    expect(await t.query(api.exhibitions.inRegion, { region: REGION, asOf: NOW })).toEqual({
      museums: [],
      exhibitions: [],
    });
    expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([]);
  });

  it("validates local museum candidates against current region and discovery visibility", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    const ids = await t.run(async (ctx) => {
      const flagged = await seedMuseum(ctx, { key: "flagged", region: REGION, optOut: true });
      const registered = await seedMuseum(ctx, { key: "registered", region: REGION });
      await ctx.db.insert("optOuts", {
        target: { kind: "venue", venueId: registered },
        requester: "museum",
        receivedAt: NOW,
      });
      const excluded = await seedMuseum(ctx, { key: "excluded", region: REGION, excludedFromDiscovery: true });
      const moved = await seedMuseum(ctx, { key: "moved", region: "london" });
      const deleted = await seedMuseum(ctx, { key: "deleted", region: REGION });
      await ctx.db.delete("museums", deleted);
      // The audit always hides merged aliases, but the schema allows a merge without the flag.
      const merged = await seedMuseum(ctx, { key: "merged", region: REGION, mergedInto: museumId });
      return [museumId, flagged, registered, excluded, moved, deleted, merged, museumId];
    });
    expect(await t.query(api.exhibitions.discoverableMuseumIds, { region: REGION, museumIds: ids })).toEqual([
      museumId,
    ]);
    expect(await t.query(api.exhibitions.discoverableMuseumIds, { museumIds: ids })).toEqual([museumId, ids[4]]);
    await t.run((ctx) => ctx.db.patch("museums", museumId, { optOut: true }));
    expect(await t.query(api.exhibitions.discoverableMuseumIds, { region: REGION, museumIds: ids })).toEqual([]);
  });

  it("names the museums a phone's older table wrongly lists, as asking about each one would", async () => {
    const t = harness();
    const row = (key: string, region = REGION) =>
      ({ key, name: key, lat: 41.9, lng: 12.5, region, seedSource: "wikidata" }) as const;
    const keys = ["kept", "hidden", "merged", "moved", "arrived", "restored", "opted out", "flagged", "deleted"];
    const { ids } = await t.mutation(internal.ingest.upsertMuseums, { rows: keys.map((key) => row(key)) });
    const audit = (key: string, excludedFromDiscovery: boolean, duplicateOf?: string) =>
      t.mutation(internal.museumAudit.commitBatch, { records: [{ key, excludedFromDiscovery, duplicateOf }] });
    await t.mutation(internal.ingest.upsertMuseums, { rows: [row("arrived", "london")] });
    await audit("restored", true);
    const table = await t.query(api.venueChanges.list, { since: 0 });

    await audit("hidden", true);
    await audit("merged", true, "kept");
    await audit("restored", false);
    await t.mutation(internal.ingest.upsertMuseums, { rows: [row("moved", "london"), row("arrived")] });
    await t.mutation(internal.revert.applyOptOut, { venueId: ids["opted out"], requester: "museum" });
    const renamed = ["flagged", "deleted"].map((key) => ({ ...row(key), name: "Renamed" }));
    await t.mutation(internal.ingest.upsertMuseums, { rows: renamed });
    await t.run(async (ctx) => {
      await ctx.db.patch("museums", ids.flagged, { optOut: true });
      await ctx.db.delete("museums", ids.deleted);
    });

    const unlisted = (region: string, since: number) => t.query(api.exhibitions.unlistedMuseumIds, { region, since });
    const wrong = await unlisted(REGION, table.checkpoint);
    const listed = table.venues.filter((venue) => venue.region === REGION && !venue.excludedFromDiscovery);
    expect(listed.flatMap(({ id, key }) => (wrong!.includes(id) ? [] : [key]))).toEqual(["kept"]);
    expect(
      await t.query(api.exhibitions.discoverableMuseumIds, { region: REGION, museumIds: listed.map(({ id }) => id) }),
    ).toEqual([ids.kept]);

    // A table that has caught up still never learns of the opt-out.
    const { checkpoint } = await t.query(api.venueChanges.list, { since: table.checkpoint });
    expect(await unlisted(REGION, checkpoint)).toEqual([ids["opted out"]]);
    expect(await unlisted("london", checkpoint)).toEqual([]);
    expect(await unlisted(REGION, checkpoint + 1)).toBeNull();
    await expect(unlisted("", 0)).rejects.toThrow("exhibition_metadata");
  });

  it("leaves a table too far behind, or more opt-outs than one read takes, to the phone's own check", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await t.run(async (ctx) => {
      for (let changeVersion = 1; changeVersion <= 501; changeVersion++) {
        await ctx.db.insert("venueChanges", { venueId: museumId, changeVersion });
      }
    });
    const unlisted = (since: number) => t.query(api.exhibitions.unlistedMuseumIds, { region: REGION, since });
    expect(await unlisted(0)).toBeNull();
    expect(await unlisted(1)).toEqual([]);

    const optOut = (count: number) =>
      t.run(async (ctx) => {
        const target = { kind: "venue", venueId: museumId } as const;
        for (let i = 0; i < count; i++) {
          await ctx.db.insert("optOuts", { target, requester: "museum", receivedAt: NOW });
        }
      });
    await optOut(500);
    expect(await unlisted(1)).toEqual([museumId]);
    await optOut(1);
    expect(await unlisted(1)).toBeNull();
  });

  it("reads saved museums in the order asked, with their current shows, leaving out hidden ones", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    const [london, hidden] = await t.run(async (ctx) => [
      await seedMuseum(ctx, { key: "london-museum", region: "london", name: "London Museum", lat: 51.5, lng: -0.13 }),
      await seedMuseum(ctx, { region: REGION, name: "Hidden Museum", excludedFromDiscovery: true }),
    ]);
    await t.action(internal.exhibitions.upsertBatch, { records: [lookedUp()] });

    const catalog = await t.query(api.exhibitions.atMuseums, {
      museumIds: [london, hidden, museumId, london],
      asOf: NOW,
    });

    expect(catalog.museums.map((row) => row.name)).toEqual(["London Museum", "Verified Museum"]);
    expect(catalog.exhibitions.map((row) => [row.museumId, row.title])).toEqual([[museumId, "Between Worlds"]]);
    expect(await t.query(api.exhibitions.atMuseums, { museumIds: [museumId], asOf: Date.UTC(2026, 11, 1) })).toEqual({
      museums: [expect.objectContaining({ museumId })],
      exhibitions: [],
    });
  });

  it("bounds museum visibility reads", async () => {
    const { t, museumId } = await fixture({ region: REGION });
    await expect(
      t.query(api.exhibitions.discoverableMuseumIds, {
        region: REGION,
        museumIds: Array.from({ length: 101 }, () => museumId),
      }),
    ).rejects.toThrow("batch_too_large");
    await expect(
      t.query(api.exhibitions.atMuseums, { museumIds: Array.from({ length: 21 }, () => museumId), asOf: NOW }),
    ).rejects.toThrow("batch_too_large");
  });
});

describe("exhibition search", () => {
  const today = "2026-10-09";
  const lookedUp = (overrides: Partial<Import> = {}) => exhibition({ imageCheckedAt: NOW - 1000, ...overrides });
  const titles = async (t: Awaited<ReturnType<typeof fixture>>["t"], query: string) =>
    (await t.query(api.exhibitions.search, { query, today })).exhibitions.map((row) => row.title);

  it("finds listed shows not yet closed by title words, ignoring case and accents, with their museums", async () => {
    const { t, museumId } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, {
      records: [
        lookedUp({ title: "Cézanne and the Sea" }),
        lookedUp({ title: "Late Cézanne", viewingPeriods: [{ startDate: "2026-09-01", endDate: "2026-10-08" }] }),
        exhibition({ title: "Cézanne Drawings" }),
        lookedUp({ title: "Paper Worlds" }),
      ],
    });
    expect(await t.query(api.exhibitions.search, { query: "CEZANNE", today })).toEqual({
      museums: [expect.objectContaining({ museumId, name: "Verified Museum" })],
      exhibitions: [expect.objectContaining({ museumId, title: "Cézanne and the Sea" })],
    });
    expect(await titles(t, "  ")).toEqual([]);

    await t.run((ctx) => ctx.db.patch("museums", museumId, { excludedFromDiscovery: true }));
    expect(await t.query(api.exhibitions.search, { query: "cezanne", today })).toEqual({
      museums: [],
      exhibitions: [],
    });
  });

  it("skips yesterday's and hidden museums' shows before choosing five matches and keeps shows closing today", async () => {
    const { t } = await fixture();
    const hidden = { key: "hidden", website: "https://museum.example", lat: 37.785, lng: -122.401 };
    await t.run((ctx) => seedMuseum(ctx, { ...hidden, excludedFromDiscovery: true }));
    await t.action(internal.exhibitions.upsertBatch, {
      records: Array.from({ length: 10 }, (_, index) => {
        const show = lookedUp({ title: `Prints ${index + 1}`, viewingPeriods: [{ startDate: null, endDate: today }] });
        return [{ ...show, venueKey: "hidden" }, show];
      }).flat(),
    });
    const first = await t.query(api.exhibitions.search, { query: "prints", today });
    expect(first.exhibitions).toHaveLength(5);
    await t.run(async (ctx) => {
      for (const show of first.exhibitions) {
        await ctx.db.patch("exhibitions", show.exhibitionId, {
          viewingPeriods: [{ startDate: null, endDate: "2026-10-08" }],
          finalEndAt: Date.parse("2026-10-09T06:59:59.999Z"),
        });
      }
    });
    const remaining = await t.query(api.exhibitions.search, { query: "prints", today });
    expect(remaining.exhibitions).toHaveLength(5);
    expect(
      remaining.exhibitions.every((show) => !first.exhibitions.some((old) => old.exhibitionId === show.exhibitionId)),
    ).toBe(true);
    expect((await t.query(api.exhibitions.search, { query: "prints", today: "2026-10-10" })).exhibitions).toEqual([]);
  });

  it.each([
    { stop: "at the fifth show it lists", matches: 40, endDate: "2026-10-31", documentsRead: 20 },
    { stop: "after a hundred matches when all have closed", matches: 120, endDate: "2026-10-08", documentsRead: 110 },
  ])("stops reading $stop", async ({ matches, endDate, documentsRead }) => {
    const { t } = await fixture({}, { documentsRead });
    const records = Array.from({ length: matches }, (_, index) =>
      lookedUp({ title: `Prints ${index + 1}`, viewingPeriods: [{ startDate: null, endDate }] }),
    );
    while (records.length > 0) await t.action(internal.exhibitions.upsertBatch, { records: records.splice(0, 4) });
    expect(await titles(t, "prints")).toHaveLength(endDate < today ? 0 : 5);
  });

  it("rejects invalid device calendar dates", async () => {
    const { t } = await fixture();
    await expect(t.query(api.exhibitions.search, { query: "prints", today: "2026-02-30" })).rejects.toThrow(
      "exhibition_metadata",
    );
  });

  // convex-test fails a search over rows without the field, so each case searches only after every row has one.
  async function storedWithoutSearchText(records: Import[]) {
    const { t } = await fixture();
    await t.action(internal.exhibitions.upsertBatch, { records });
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("exhibitions").collect()) {
        await ctx.db.patch("exhibitions", row._id, { searchText: undefined });
      }
    });
    return t;
  }

  it("indexes a show stored without search text when the same listing is imported again", async () => {
    const record = lookedUp({ title: "Cézanne and the Sea" });
    const t = await storedWithoutSearchText([record]);
    expect(await t.action(internal.exhibitions.upsertBatch, { records: [record] })).toEqual({
      inserted: 0,
      updated: 1,
      unchanged: 0,
    });
    expect(await titles(t, "cezanne")).toEqual(["Cézanne and the Sea"]);
  });

  it("indexes every show stored without search text in the backfill, leaving exports unchanged", async () => {
    const t = await storedWithoutSearchText([
      lookedUp({ title: "Cézanne and the Sea" }),
      lookedUp({ title: "Paper Worlds" }),
    ]);
    const before = await t.query(internal.exhibitions.exportPage, { paginationOpts: { numItems: 10, cursor: null } });
    await t.mutation(internal.exhibitions.backfillSearchText, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([...(await titles(t, "cezanne")), ...(await titles(t, "paper"))]).toEqual([
      "Cézanne and the Sea",
      "Paper Worlds",
    ]);
    expect(await t.query(internal.exhibitions.exportPage, { paginationOpts: { numItems: 10, cursor: null } })).toEqual(
      before,
    );
  });
});
