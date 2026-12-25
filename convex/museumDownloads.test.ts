import { jsonToConvex } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import model from "../shared/model/model-version.json";
import { rankEntries, recognizeEntries } from "../shared/offline/recognition";
import type { MuseumEntry } from "../shared/offline/types";
import { encodeOrbFeatures } from "../shared/orb/features";
import { makeSyntheticPair } from "../shared/orb/test-fixtures";
import { api, internal } from "./_generated/api";
import { fileStorage } from "./lib/fileStorage";
import { patchObjectDetails } from "./lib/objectDetails";
import { r2 } from "./lib/r2";
import { recognitionPartition } from "./lib/recognitionEligibility";
import {
  readTestOrb,
  seedArtworkWithObject,
  seedDevice,
  seedMuseum,
  seedVector,
  testVector,
} from "./lib/testFactories";
import { packVector, replaceArchivedVector, vectorHash } from "./lib/vectorStore";
import { harness } from "./test.helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
const pair = makeSyntheticPair({ count: 120 });
async function fixture() {
  const t = harness();
  const user = await seedDevice(t);
  const venueId = await t.run((ctx) => seedMuseum(ctx));
  const work = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      descriptors: pair.ref,
      placement: { venueId, onView: true, source: "feed", confidence: 1 },
      artworkContent: {
        docent: {
          en: [{ sentence: "Painted as part of a series.", factIds: ["series"] }],
        },
        factSheet: [
          {
            id: "series",
            text: "Part of a series.",
            sourceUrl: "https://museum.example/work",
            sourceLabel: "Museum",
            sourceScore: 1,
          },
        ],
      },
    }),
  );
  return { t, user, venueId, work };
}

it("publishes an authenticated museum download only when all chunks are complete, with locally usable recognition and prose", async () => {
  const { t, user, venueId, work } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  const paginationOpts = { cursor: null, numItems: 64 };
  expect((await user.as.query(api.museumDownloads.catalog, { paginationOpts })).page).toEqual([]);
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const manifest = await user.as.query(api.museumDownloads.get, { venueId });
  expect(manifest).toMatchObject({
    count: 1,
    modelVersion: model.modelVersion,
  });
  const entries = await t.run(async (ctx) => {
    const row = (await ctx.db
      .query("museumDownloads")
      .withIndex("by_venue", (q) => q.eq("venueId", venueId))
      .unique())!;
    const file = await fileStorage.get(ctx, row.published!.chunks[0].storageId);
    expect(file!.size).toBe(manifest!.size);
    return jsonToConvex(JSON.parse(await file!.text())) as unknown as MuseumEntry[];
  });
  expect(entries[0].candidate.object).toEqual({
    _id: work.objectId,
    identityStatus: "established",
    ownerId: venueId,
    medium: "Oil on canvas",
    calibratorPenalty: 0,
    rejectionPenalty: 0,
  });
  expect(entries[0].candidate.artwork).toEqual({
    _id: work.artworkId,
    title: "Water Lilies",
    artist: "Claude Monet",
    date: "1916",
    rightsStatus: "public_domain",
    docent: [{ sentence: "Painted as part of a series.", factIds: ["series"] }],
    factSheet: [
      {
        id: "series",
        sourceUrl: "https://museum.example/work",
        sourceLabel: "Museum",
      },
    ],
  });
  const ranked = rankEntries([testVector()], entries);
  const result = await recognizeEntries(
    {
      modelVersion: model.modelVersion,
      venueId,
      ...encodeOrbFeatures(pair.query),
    },
    ranked,
  );
  expect(result).toMatchObject({
    outcome: "confident",
    best: { objectId: work.objectId, title: "Water Lilies" },
    docent: [{ sentence: "Painted as part of a series." }],
  });
  await t.run((ctx) => ctx.db.patch("devices", user.deviceId, { banned: true }));
  await expect(user.as.query(api.museumDownloads.get, { venueId })).rejects.toMatchObject({
    data: { code: "device_banned" },
  });
});

it("excludes withdrawn works and museums from newly published downloads", async () => {
  const { t, user, venueId, work } = await fixture();
  await t.run((ctx) => ctx.db.patch("objects", work.objectId, { reverted: true }));
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect(await user.as.query(api.museumDownloads.get, { venueId })).toBeNull();
  await t.run((ctx) => ctx.db.patch("museums", venueId, { optOut: true }));
  await expect(t.mutation(internal.museumDownloads.build, { venueId })).rejects.toThrow("Museum unavailable");
});

it("hides audited exclusions from discovery while keeping their published offline packages usable", async () => {
  const { t, user, venueId } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const paginationOpts = { cursor: null, numItems: 64 };
  expect((await user.as.query(api.museumDownloads.catalog, { paginationOpts })).page).toHaveLength(1);
  const museum = (await t.run((ctx) => ctx.db.get("museums", venueId)))!;
  await t.action(internal.museumAudit.applyBatch, { records: [{ key: museum.key, excludedFromDiscovery: true }] });
  expect((await user.as.query(api.museumDownloads.catalog, { paginationOpts })).page).toEqual([]);
  expect(await user.as.query(api.museumDownloads.get, { venueId })).toMatchObject({ id: venueId, count: 1 });
});

it("can restart an interrupted build without publishing stale batches", async () => {
  const { t, user, venueId } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const manifest = await user.as.query(api.museumDownloads.get, { venueId });
  expect(manifest?.count).toBe(1);
  expect(manifest?.chunks).toHaveLength(1);
});

const buildingRow = (t: Awaited<ReturnType<typeof fixture>>["t"]) =>
  t.run(async (ctx) => (await ctx.db.query("museumDownloads").unique())!);

it("ends a build and frees its committed chunks when the museum opts out before the next page", async () => {
  const { t, venueId } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  const { _id: id, building } = await buildingRow(t);
  const storageId = await t.action((ctx) => fileStorage.store(ctx, new Blob(["[]"], { type: "application/json" })));
  await t.mutation(internal.museumDownloads.commitPage, {
    id,
    version: building!.version,
    part: { storageId, size: 2, sha256: "" },
    previews: [],
    count: 1,
    cursor: "",
    isDone: false,
  });
  await t.run((ctx) => ctx.db.patch("museums", venueId, { optOut: true }));
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  expect((await buildingRow(t)).building).toBeUndefined();
  expect(await t.run((ctx) => fileStorage.getMetadata(ctx, storageId))).toBeNull();
});

it("ends a failed rebuild without touching the published package", async () => {
  const { t, user, venueId } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const published = await user.as.query(api.museumDownloads.get, { venueId });
  const store = vi.spyOn(fileStorage, "store").mockRejectedValueOnce(new Error("Storage unavailable"));
  try {
    await t.mutation(internal.museumDownloads.build, { venueId });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  } finally {
    store.mockRestore();
  }
  expect((await buildingRow(t)).building).toBeUndefined();
  expect(await user.as.query(api.museumDownloads.get, { venueId })).toEqual(published);
});

it("finishes a package when an imported vector is replaced after the page is selected", async () => {
  const { t, user, venueId, work } = await fixture();
  const archiveId = await t.action((ctx) => fileStorage.store(ctx, packVector(testVector(0.8))));
  const { get } = fileStorage;
  const read = vi.spyOn(fileStorage, "get").mockImplementationOnce(async (ctx, id) => {
    await t.run(async (ctx) => {
      const row = (await ctx.db.get("vectors", work.vectorId))!;
      const { _id, _creationTime: _time, ...fields } = row;
      await replaceArchivedVector(ctx, row, { ...fields, archiveId, contentHash: await vectorHash(testVector(0.8)) });
    });
    return get(ctx, id);
  });
  try {
    await t.mutation(internal.museumDownloads.build, { venueId });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  } finally {
    read.mockRestore();
  }
  const manifest = await user.as.query(api.museumDownloads.get, { venueId });
  expect(manifest?.count).toBe(1);
  const pack = (await t.run((ctx) => ctx.db.query("museumDownloads").unique()))!;
  expect(pack.building).toBeUndefined();
  const contents = await t.action(async (ctx) => {
    const file = await fileStorage.get(ctx, pack.published!.chunks[0].storageId);
    return file!.text();
  });
  const entries = jsonToConvex(JSON.parse(contents)) as unknown as MuseumEntry[];
  expect(entries[0].vectors).toEqual([testVector()]);
});

it("rejects incomplete, unverified, and nonmatching references during offline recognition", async () => {
  const { t, venueId } = await fixture();
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const entries = await t.run(async (ctx) => {
    const row = (await ctx.db
      .query("museumDownloads")
      .withIndex("by_venue", (q) => q.eq("venueId", venueId))
      .unique())!;
    return jsonToConvex(
      JSON.parse(await (await fileStorage.get(ctx, row.published!.chunks[0].storageId))!.text()),
    ) as unknown as MuseumEntry[];
  });
  const ranked = rankEntries([testVector(-1)], entries);
  expect(
    await recognizeEntries(
      {
        modelVersion: model.modelVersion,
        ...encodeOrbFeatures(makeSyntheticPair({ seed: 123456, count: 120 }).query),
      },
      ranked,
    ),
  ).toBeUndefined();
});

it("publishes the rest of a museum when one reference has an unreadable ORB file and no vector archive", async () => {
  const { t, user, venueId, work } = await fixture();
  const damaged = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      descriptors: pair.ref,
      placement: { venueId, onView: true, source: "feed", confidence: 1 },
      artwork: { title: "Haystacks" },
    }),
  );
  await t.run(async (ctx) => {
    const reference = (await readTestOrb(ctx, damaged.objectId))!;
    await patchObjectDetails(
      ctx,
      { _id: damaged.objectId },
      { orb: { ...reference, keypointCount: reference.keypointCount + 1 } },
    );
    await r2.remove((await ctx.db.get("vectors", damaged.vectorId))!.archiveId);
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  warn.mockRestore();
  const manifest = await user.as.query(api.museumDownloads.get, { venueId });
  expect(manifest?.count).toBe(1);
  const entries = await t.run(async (ctx) => {
    const row = (await ctx.db
      .query("museumDownloads")
      .withIndex("by_venue", (q) => q.eq("venueId", venueId))
      .unique())!;
    return jsonToConvex(
      JSON.parse(await (await fileStorage.get(ctx, row.published!.chunks[0].storageId))!.text()),
    ) as unknown as MuseumEntry[];
  });
  expect(entries.map((entry) => entry.candidate.object._id)).toEqual([work.objectId]);
});

it("keeps every work of a page with its own features and vectors", async () => {
  const { t, venueId, work } = await fixture();
  const vectors = new Map([[work.objectId, [testVector()]]]);
  for (let i = 1; i < 11; i++) {
    const views = [testVector(i / 20), testVector(i / 40)];
    const { objectId } = await t.run(async (ctx) => {
      const seeded = await seedArtworkWithObject(ctx, {
        descriptors: makeSyntheticPair({ count: 100 + i }).ref,
        placement: { venueId, onView: true, source: "feed", confidence: 1 },
        artwork: { title: `Work ${i}` },
        vector: views[0],
      });
      await seedVector(ctx, {
        objectId: seeded.objectId,
        modelVersion: model.modelVersion,
        source: "corpus",
        partition: recognitionPartition(model.modelVersion),
        vector: views[1],
      });
      return seeded;
    });
    vectors.set(objectId, views);
  }
  await t.mutation(internal.museumDownloads.build, { venueId });
  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const entries = await t.run(async (ctx) => {
    const row = (await ctx.db.query("museumDownloads").unique())!;
    return jsonToConvex(
      JSON.parse(await (await fileStorage.get(ctx, row.published!.chunks[0].storageId))!.text()),
    ) as unknown as MuseumEntry[];
  });
  expect(entries.map((entry) => [entry.candidate.object._id, entry.vectors])).toEqual([...vectors]);
  expect(entries.map((entry) => entry.candidate.descriptors!.byteLength / 32)).toEqual(
    entries.map((entry) => entry.candidate.keypointCount),
  );
  expect(new Set(entries.map((entry) => entry.candidate.keypointCount)).size).toBe(11);
});
