import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api, internal } from "./_generated/api";
import { fileStorage } from "./lib/fileStorage";
import { publicR2 } from "./lib/r2";
import { photoWallFixture } from "./lib/wallFixtures";
import { harness, type Harness } from "./test.helpers";

const bucket = publicR2 as typeof publicR2 & { objects: Map<string, Blob>; purged: string[] };
const CDN = "https://media.example";

function configure() {
  vi.stubEnv("PUBLIC_MEDIA_BUCKET", "artlog-public-test");
  vi.stubEnv("PUBLIC_MEDIA_URL", `${CDN}/`);
  vi.stubEnv("CLOUDFLARE_ZONE_ID", "zone");
  vi.stubEnv("CLOUDFLARE_CACHE_PURGE_TOKEN", "purge-token");
}

beforeEach(() => {
  vi.useFakeTimers();
  configure();
  bucket.objects.clear();
  bucket.purged.length = 0;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const runScheduled = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);
const cdnBytes = async (url: string | undefined) => {
  const object = url?.startsWith(`${CDN}/`) ? bucket.objects.get(url.slice(CDN.length + 1)) : undefined;
  return object ? object.text() : null;
};

async function fixture() {
  const f = await photoWallFixture(harness());
  const wallMedia = async () => {
    const wall = await f.viewer.as.query(api.walls.getPublic, { profileId: f.owner.profileId });
    return wall?.items[0]?.artwork.media;
  };
  const detailMedia = async () => (await f.viewer.as.query(api.walls.getArtwork, { itemId: f.itemId }))?.photos[0];
  const urlOf = (media: Awaited<ReturnType<typeof wallMedia>>) => (media?.kind === "photo" ? media.url : undefined);
  async function attachCrop(bytes: string) {
    const storageId = await f.t.run((ctx) => fileStorage.store(ctx, new Blob([bytes], { type: "image/jpeg" })));
    await f.owner.as.mutation(internal.collectionPhotos.attach, {
      scope: f.owner.scope,
      localId: f.save.localId,
      kind: "crop",
      photoId: f.photos[0].localId,
      storageId,
      width: 300,
      height: 200,
    });
  }
  return { ...f, wallMedia, detailMedia, urlOf, attachCrop };
}

it("copies a wall photo and its crop to the CDN under unguessable keys, and the wall loads them from there", async () => {
  const f = await fixture();
  await f.attachCrop("cropped painting");
  // Hanging the photo and cutting its crop both changed the item before any sync ran; one sync covers both.
  const syncs = await f.t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === "publicWallCopies:sync" && job.state.kind === "pending",
    ),
  );
  expect(syncs).toHaveLength(1);
  expect(f.urlOf(await f.wallMedia())).toBeUndefined();
  await runScheduled(f.t);
  const wall = await f.wallMedia();
  expect(wall).toMatchObject({ kind: "photo", width: 300, height: 200, reference: { variant: "crop" } });
  expect(await cdnBytes(f.urlOf(wall))).toBe("cropped painting");
  const detail = await f.detailMedia();
  expect(detail).toMatchObject({ kind: "photo", width: 400, height: 600, reference: { kind: "wallItem" } });
  expect(await cdnBytes(f.urlOf(detail))).toBe("full");
  expect(bucket.objects.size).toBe(2);
  for (const url of [f.urlOf(wall), f.urlOf(detail)]) {
    expect(url).toMatch(new RegExp(`^${CDN}/[0-9a-f-]{36}\\.jpg$`));
    for (const id of [f.itemId, f.photos[0].storageId, f.photos[0].localId]) expect(url).not.toContain(id);
  }
  // The rest of the album stays private.
  expect(await Promise.all([...bucket.objects.values()].map((blob) => blob.text()))).not.toContain("detail");
});

it.each([
  [
    "taken off the wall",
    (f: Awaited<ReturnType<typeof fixture>>) =>
      f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: f.wall.revision, items: [] }),
  ],
  [
    "deleted from the album",
    (f: Awaited<ReturnType<typeof fixture>>) =>
      f.owner.as.mutation(api.artworkAlbums.sync, {
        scope: f.owner.scope,
        since: 0,
        photos: [
          {
            localId: f.photos[0].localId,
            savedLocalId: f.save.localId,
            kind: "full",
            capturedAt: 1,
            visitLocalId: f.visit.visit.localId,
            deletedAt: Date.now(),
          },
        ],
        encounters: [],
      }),
  ],
  [
    "unsaved",
    (f: Awaited<ReturnType<typeof fixture>>) =>
      f.owner.as.mutation(api.collections.remove, { scope: f.owner.scope, localId: f.save.localId }),
  ],
  [
    "removed by moderation",
    async (f: Awaited<ReturnType<typeof fixture>>) => {
      const { reportId } = await f.viewer.as.mutation(api.reports.submit, {
        target: { kind: "wallItem", itemId: f.itemId },
        reason: "harassment",
      });
      await f.t.mutation(internal.review.decideReport, {
        reportId,
        operator: "op",
        decision: "remove",
        reason: "Confirmed",
      });
    },
  ],
  [
    "hidden with its owner's profile",
    async (f: Awaited<ReturnType<typeof fixture>>) => {
      const { reportId } = await f.viewer.as.mutation(api.reports.submit, {
        target: { kind: "profile", profileId: f.owner.profileId },
        reason: "harassment",
      });
      await f.t.mutation(internal.review.decideReport, {
        reportId,
        operator: "op",
        decision: "remove",
        reason: "Confirmed",
      });
    },
  ],
  [
    "deleted with its owner's account",
    (f: Awaited<ReturnType<typeof fixture>>) => f.owner.as.mutation(api.accounts.deleteAccount, {}),
  ],
])("deletes the copies and purges them from the CDN once the photo is %s", async (_, change) => {
  const f = await fixture();
  await f.attachCrop("cropped painting");
  await runScheduled(f.t);
  const urls = [f.urlOf(await f.wallMedia()), f.urlOf(await f.detailMedia())];
  expect(bucket.objects.size).toBe(2);
  await change(f);
  await runScheduled(f.t);
  expect(bucket.objects.size).toBe(0);
  expect(bucket.purged).toHaveLength(2);
  expect(bucket.purged).toEqual(expect.arrayContaining(urls));
  expect(await f.t.run((ctx) => ctx.db.query("publicWallCopies").collect())).toEqual([]);
  expect(await f.wallMedia()).toBeUndefined();
});

it("replaces the crop's copy when the crop is cut again, keeping the full photo's", async () => {
  const f = await fixture();
  await f.attachCrop("old crop");
  await runScheduled(f.t);
  const [oldCrop, full] = [f.urlOf(await f.wallMedia()), f.urlOf(await f.detailMedia())];
  await f.attachCrop("new crop");
  // Until its copy exists, the new crop loads through Convex rather than from the old crop's copy.
  expect(f.urlOf(await f.wallMedia())).toBeUndefined();
  await runScheduled(f.t);
  const newCrop = f.urlOf(await f.wallMedia());
  expect(await cdnBytes(newCrop)).toBe("new crop");
  expect(newCrop).not.toBe(oldCrop);
  expect(f.urlOf(await f.detailMedia())).toBe(full);
  expect(bucket.purged).toEqual([oldCrop]);
  expect(bucket.objects.size).toBe(2);
});

it("copies a photo hung before its upload finished once the upload lands", async () => {
  const f = await fixture();
  await f.t.run((ctx) => ctx.db.patch("artworkPhotos", f.photos[0].id, { storageId: undefined }));
  await runScheduled(f.t);
  expect(bucket.objects.size).toBe(0);
  const storageId = await f.t.run((ctx) => fileStorage.store(ctx, new Blob(["uploaded"], { type: "image/jpeg" })));
  await f.owner.as.mutation(internal.collectionPhotos.attach, {
    scope: f.owner.scope,
    localId: f.save.localId,
    kind: "photo",
    photoId: f.photos[0].localId,
    storageId,
    width: 400,
    height: 600,
  });
  await runScheduled(f.t);
  expect(await cdnBytes(f.urlOf(await f.wallMedia()))).toBe("uploaded");
});

it("discards a copy whose photo left the wall while it uploaded", async () => {
  const f = await fixture();
  vi.mocked(publicR2.put).mockImplementationOnce(async (key, blob) => {
    bucket.objects.set(key, blob);
    await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: f.wall.revision, items: [] });
  });
  await runScheduled(f.t);
  expect(publicR2.put).toHaveBeenCalledOnce();
  expect(bucket.objects.size).toBe(0);
  expect(await f.t.run((ctx) => ctx.db.query("publicWallCopies").collect())).toEqual([]);
});

it("retries a failed removal until the CDN purge succeeds", async () => {
  const f = await fixture();
  await runScheduled(f.t);
  const url = f.urlOf(await f.wallMedia());
  vi.mocked(publicR2.purge).mockRejectedValueOnce(new Error("CDN cache purge failed (503)"));
  await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: f.wall.revision, items: [] });
  await runScheduled(f.t);
  expect(publicR2.purge).toHaveBeenCalledTimes(2);
  expect(bucket.purged).toEqual([url]);
  expect(await f.t.run((ctx) => ctx.db.query("publicWallCopies").collect())).toEqual([]);
});

it("schedules a new sync when a queued one never started", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.name === "publicWallCopies:sync") await ctx.scheduler.cancel(job._id);
    }
  });
  await f.attachCrop("cropped painting");
  await runScheduled(f.t);
  expect(bucket.objects.size).toBe(0);
  vi.advanceTimersByTime(11 * 60_000);
  await f.attachCrop("recut painting");
  await runScheduled(f.t);
  expect(await cdnBytes(f.urlOf(await f.wallMedia()))).toBe("recut painting");
});

it("serves wall photos only through Convex until the CDN is configured, then backfills existing walls", async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  const f = await fixture();
  await runScheduled(f.t);
  expect(publicR2.put).not.toHaveBeenCalled();
  expect(await f.t.run((ctx) => ctx.db.query("publicWallCopyJobs").collect())).toEqual([]);
  expect(await f.wallMedia()).not.toHaveProperty("url");
  configure();
  await f.t.mutation(internal.publicWallCopies.backfill, {});
  await runScheduled(f.t);
  expect(await cdnBytes(f.urlOf(await f.wallMedia()))).toBe("full");
  expect(await f.t.run((ctx) => ctx.db.query("publicWallCopyJobs").collect())).toEqual([]);
});
