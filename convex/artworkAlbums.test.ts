import type { FunctionArgs } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";

import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { socialUser, socialVisit } from "./lib/socialTestFixtures";
import { seedDevice } from "./lib/testFactories";
import { harness } from "./test.helpers";

afterEach(() => vi.useRealTimers());

async function fixture() {
  const t = harness();
  const owner = await socialUser(t);
  const outsider = await socialUser(t);
  const first = await socialVisit(t, owner, 1);
  const second = await socialVisit(t, owner, 0);
  const savedLocalId = first.saves[0].localId;
  const photos = ["full", "detail", "label"].map((kind, i) => ({
    localId: crypto.randomUUID(),
    savedLocalId,
    kind: kind as "full" | "detail" | "label",
    capturedAt: i + 1,
    visitLocalId: first.visit.localId,
  }));
  const encounters = [first.visit, second.visit].map((visit) => ({
    savedLocalId,
    visitLocalId: visit.localId,
    // Builds from before artwork notes were removed still send one.
    note: "PRIVATE ENCOUNTER NOTE",
  }));
  const input = { scope: owner.scope, since: 0, photos, encounters };
  return { t, owner, outsider, first, second, photos, input };
}

/** Gives an artwork photos and visits another phone added. Each photo shares its ID with one of the returned visits. */
async function fillAlbum(
  t: ReturnType<typeof harness>,
  saveId: Id<"collections">,
  { _id, _creationTime, ...visit }: Doc<"visits">,
  count: { photos: number; visits: number },
) {
  return t.run(async (ctx) => {
    const { owner, localId: savedLocalId } = (await ctx.db.get("collections", saveId))!;
    const row = { owner, saveId, savedLocalId, updatedAt: 1, changeVersion: 1 };
    const localIds = Array.from({ length: Math.max(count.photos, count.visits) }, () => crypto.randomUUID());
    for (const [index, localId] of localIds.entries()) {
      if (index < count.photos) await ctx.db.insert("artworkPhotos", { ...row, localId, kind: "full", capturedAt: 1 });
      if (index >= count.visits) continue;
      const visitId = await ctx.db.insert("visits", { ...visit, localId });
      await ctx.db.insert("artworkEncounters", { ...row, visitId, visitLocalId: localId });
    }
    return localIds;
  });
}

it("syncs three private photos and two unique encounters on one artwork", async () => {
  const { owner, input } = await fixture();
  const first = await owner.as.mutation(api.artworkAlbums.sync, input);
  expect(first.photos).toHaveLength(3);
  expect(first.encounters).toHaveLength(2);
  for (const row of first.encounters) expect(row).not.toHaveProperty("note");
  expect(first.saves).toHaveLength(1);
  const repeated = await owner.as.mutation(api.artworkAlbums.sync, input);
  expect(repeated.photos).toHaveLength(3);
  expect(repeated.encounters).toHaveLength(2);
  expect(repeated.checkpoint).toBe(first.checkpoint);
});

it("rejects foreign parents and never returns another owner’s album", async () => {
  const { owner, outsider, input } = await fixture();
  await owner.as.mutation(api.artworkAlbums.sync, input);
  await expect(
    outsider.as.mutation(api.artworkAlbums.sync, {
      ...input,
      scope: outsider.scope,
    }),
  ).rejects.toThrow("not_found");
  expect(
    (
      await outsider.as.mutation(api.artworkAlbums.sync, {
        scope: outsider.scope,
        since: 0,
        photos: [],
        encounters: [],
      })
    ).photos,
  ).toEqual([]);
});

it("assigns unvisited photos once and preserves that assignment through stale and competing syncs", async () => {
  const { t, owner, outsider, first, second, photos, input } = await fixture();
  const photo = { ...photos[0], visitLocalId: undefined };
  const sync = (next: typeof photo | (typeof photos)[number], since = 0) =>
    owner.as.mutation(api.artworkAlbums.sync, { ...input, since, photos: [next], encounters: [] });
  await sync(photo);
  const assigned = await sync({ ...photo, visitLocalId: second.visit.localId });
  expect(assigned.photos[0].visitLocalId).toBe(second.visit.localId);
  const stale = await sync(photo, assigned.checkpoint);
  expect(stale.photos[0].visitLocalId).toBe(second.visit.localId);
  const competing = await sync({ ...photo, visitLocalId: first.visit.localId }, stale.checkpoint);
  expect(competing.photos[0].visitLocalId).toBe(second.visit.localId);
  await expect(sync({ ...photo, capturedAt: photo.capturedAt + 1 })).rejects.toThrow("invalid_photo");
  const foreign = await socialVisit(t, outsider, 0);
  await expect(sync({ ...photo, visitLocalId: foreign.visit.localId })).rejects.toThrow("not_found");
});

it("makes a recovered photo available for explicit sharing in its assigned visit", async () => {
  const { owner, second, photos, input } = await fixture();
  const photo = { ...photos[0], visitLocalId: undefined };
  await owner.as.mutation(api.artworkAlbums.sync, { ...input, photos: [photo], encounters: [] });
  const upload = await owner.as.fetch(
    `/collection-photo?scope=${encodeURIComponent(owner.scope)}&localId=${photo.savedLocalId}&photoId=${photo.localId}&kind=photo`,
    { method: "POST", body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), headers: { "Content-Type": "image/jpeg" } },
  );
  expect(upload.status).toBe(200);
  const recovered = await owner.as.mutation(api.artworkAlbums.sync, {
    ...input,
    photos: [{ ...photo, visitLocalId: second.visit.localId }],
    encounters: [{ savedLocalId: photo.savedLocalId, visitLocalId: second.visit.localId }],
  });
  expect(recovered.visits).toContainEqual(expect.objectContaining({ localId: second.visit.localId }));
  const published = await owner.as.action(api.sharedVisits.publish, {
    ...second.selection,
    saveLocalIds: [photo.savedLocalId],
    photoSelections: [{ saveLocalId: photo.savedLocalId, photoLocalIds: [photo.localId] }],
  });
  const post = await owner.as.query(api.sharedVisits.get, { postId: published.postId! });
  expect(post.artworks.page[0].photos).toHaveLength(1);
});

it("serves each private photo only to its owner and revokes bytes when the artwork is deleted", async () => {
  vi.useFakeTimers();
  const { t, owner, outsider, first, photos, input } = await fixture();
  await owner.as.mutation(api.artworkAlbums.sync, input);
  const path = (scope: string) =>
    `/collection-photo?scope=${encodeURIComponent(scope)}&localId=${first.saves[0].localId}&photoId=${photos[0].localId}&kind=photo`;
  const uploaded = await owner.as.fetch(path(owner.scope), {
    method: "POST",
    body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    headers: { "Content-Type": "image/jpeg" },
  });
  expect(uploaded.status).toBe(200);
  expect((await owner.as.fetch(path(owner.scope))).status).toBe(200);
  expect((await outsider.as.fetch(path(outsider.scope))).status).toBe(404);
  await owner.as.mutation(api.collections.remove, {
    scope: owner.scope,
    localId: first.saves[0].localId,
  });
  expect((await owner.as.fetch(path(owner.scope))).status).toBe(404);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("files")
        .collect()
        .then((files) => files.filter((file) => file.state === "ready")),
    ),
  ).toEqual([]);
  const deleted = await owner.as.mutation(api.artworkAlbums.sync, {
    ...input,
    photos: [],
    encounters: [],
  });
  expect(deleted.photos.every((row) => row.deletedAt !== undefined)).toBe(true);
  expect(deleted.encounters.every((row) => row.deletedAt !== undefined)).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it("publishes only explicitly selected photos, permits repeated wall placements, and revokes deleted photos", async () => {
  const { t, owner, first, photos, input } = await fixture();
  await owner.as.mutation(api.artworkAlbums.sync, input);
  for (const photo of photos) {
    const response = await owner.as.fetch(
      `/collection-photo?scope=${encodeURIComponent(owner.scope)}&localId=${photo.savedLocalId}&photoId=${photo.localId}&kind=photo`,
      {
        method: "POST",
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
        headers: { "Content-Type": "image/jpeg" },
      },
    );
    expect(response.status).toBe(200);
  }
  const items = photos.slice(0, 2).map((photo, i) => ({
    placementId: crypto.randomUUID(),
    saveLocalId: photo.savedLocalId,
    photoLocalId: photo.localId,
    layout: { x: i * 0.4, y: 0, width: 0.3, layer: i, frame: "oak" as const },
  }));
  const wall = await owner.as.mutation(api.walls.setLayout, {
    scope: owner.scope,
    revision: 0,
    color: "#45524B",
    items,
  });
  expect(wall.items).toHaveLength(2);
  const url = (photoId: string) =>
    `/display-media?kind=wallItem&itemId=${wall.items[0].itemId}&photoLocalId=${photoId}`;
  expect((await t.fetch(url(photos[0].localId))).status).toBe(200);
  expect((await t.fetch(url(photos[2].localId))).status).toBe(404);
  const published = await owner.as.action(api.sharedVisits.publish, {
    ...first.selection,
    photoSelections: [
      {
        saveLocalId: photos[0].savedLocalId,
        photoLocalIds: [photos[0].localId],
      },
    ],
  });
  const post = await owner.as.query(api.sharedVisits.get, {
    postId: published.postId!,
  });
  expect(post.artworks.page[0].photos).toHaveLength(1);
  expect(JSON.stringify(post)).not.toMatch(/PRIVATE|caption|capturedAt|storageId/);
  await owner.as.mutation(api.artworkAlbums.sync, {
    ...input,
    photos: [{ ...photos[0], deletedAt: Date.now() }],
    encounters: [],
  });
  expect((await t.fetch(url(photos[0].localId))).status).toBe(404);
  const remainingWall = await owner.as.query(api.walls.getMine, {});
  expect(remainingWall.items).toHaveLength(1);
  expect(remainingWall.revision).toBe(2);
  expect(await owner.as.query(api.profiles.getPublic, { profileId: owner.profileId })).toMatchObject({
    publishedWallCount: 1,
  });
  expect((await owner.as.query(api.sharedVisits.get, { postId: published.postId! })).artworks.page).toEqual([]);
});

it("merges only on explicit owner request and preserves photos and encounters", async () => {
  const { t, owner, outsider, first, second, input } = await fixture();
  await owner.as.mutation(api.artworkAlbums.sync, input);
  const target = await socialVisit(t, owner, 1);
  await owner.as.mutation(api.walls.setLayout, {
    scope: owner.scope,
    revision: 0,
    color: "#45524B",
    items: [
      {
        placementId: crypto.randomUUID(),
        saveLocalId: target.saves[0].localId,
        layout: { x: 0, y: 0, width: 0.3, layer: 0, frame: "oak" },
      },
    ],
  });
  const args = {
    scope: owner.scope,
    sourceLocalId: first.saves[0].localId,
    targetLocalId: target.saves[0].localId,
  };
  await expect(
    outsider.as.mutation(api.artworkAlbums.merge, {
      ...args,
      scope: outsider.scope,
    }),
  ).rejects.toThrow("not_found");
  const source = await t.run((ctx) => ctx.db.get("collections", first.saves[0].id));
  const result = await owner.as.mutation(api.artworkAlbums.merge, args);
  // The merged-away save is tombstoned like any removal: after its last edit, by the merging device.
  expect(result.saves[0].updatedAt).toBeGreaterThan(source!.updatedAt);
  expect(result.saves[0].updatedBy).toBe(owner.deviceId);
  expect(result.photos.filter((row) => row.savedLocalId === target.saves[0].localId)).toHaveLength(3);
  expect(
    result.encounters.filter((row) => row.savedLocalId === target.saves[0].localId && row.deletedAt === undefined),
  ).toHaveLength(2);
  expect(result.saves[0].deletedAt).toBeDefined();
  expect(await t.run((ctx) => ctx.db.get("visits", second.visit._id))).not.toBeNull();
});

/** One account on two phones: `late` last synced before `owner` combined the first artwork into the target. */
async function lateMergeFixture() {
  vi.useFakeTimers();
  const { t, owner, first, second, photos, input } = await fixture();
  const late = await seedDevice(t);
  await t.run((ctx) => ctx.db.patch("devices", late.deviceId, { accountId: owner.accountId }));
  const target = (await socialVisit(t, owner, 1)).saves[0];
  const [photo] = photos;
  const encounters = input.encounters.slice(0, 1);
  const { checkpoint } = await late.as.mutation(api.artworkAlbums.sync, { ...input, photos: [photo], encounters });
  const photoFile = (savedLocalId: string) =>
    `/collection-photo?scope=${encodeURIComponent(owner.scope)}&localId=${savedLocalId}&photoId=${photo.localId}&kind=photo`;
  const uploaded = await late.as.fetch(photoFile(photo.savedLocalId), {
    method: "POST",
    body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    headers: { "Content-Type": "image/jpeg" },
  });
  expect(uploaded.status).toBe(200);
  const merge = (sourceLocalId: string, targetLocalId: string) =>
    owner.as.mutation(api.artworkAlbums.merge, { scope: owner.scope, sourceLocalId, targetLocalId });
  const pushLate = (changes: Partial<FunctionArgs<typeof api.artworkAlbums.sync>>, since = checkpoint) =>
    late.as.mutation(api.artworkAlbums.sync, { scope: owner.scope, photos: [], encounters: [], ...changes, since });
  return { t, owner, first, second, target, photo, merge, pushLate, photoFile };
}

it.each([
  ["was edited there", { kind: "detail" as const }],
  ["was sent before without hearing back", {}],
])("keeps a merged photo when a phone that missed the merge sends it late because it %s", async (_reason, edit) => {
  const { t, owner, target, photo, merge, pushLate, photoFile } = await lateMergeFixture();
  const merged = await merge(photo.savedLocalId, target.localId);
  const seen = Math.max(...[...merged.saves, ...merged.photos, ...merged.encounters].map((row) => row.changeVersion));
  const reply = await pushLate({ photos: [{ ...photo, ...edit }] }, seen);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  // The late phone still files the photo under the merged-away artwork, so the reply must move it.
  expect(reply.photos).toEqual([
    expect.objectContaining({ ...photo, ...edit, savedLocalId: target.localId, saveId: target.id }),
  ]);
  expect(reply.photos[0].deletedAt).toBeUndefined();
  expect(reply.saves.map((save) => save.localId)).toEqual([target.localId]);
  expect((await owner.as.fetch(photoFile(target.localId))).status).toBe(200);
});

it("files a photo and visit added on a phone that missed two merges under the artwork that remains", async () => {
  const { t, owner, second, target, photo, merge, pushLate } = await lateMergeFixture();
  const survivor = (await socialVisit(t, owner, 1)).saves[0];
  const merged = await merge(photo.savedLocalId, target.localId);
  await merge(target.localId, survivor.localId);
  const added = { ...photo, localId: crypto.randomUUID(), capturedAt: 9, visitLocalId: second.visit.localId };
  const reply = await pushLate({
    photos: [added],
    // Hearing about the merge first makes the phone delete its own unsent visit link along with the artwork.
    encounters: [
      {
        savedLocalId: photo.savedLocalId,
        visitLocalId: second.visit.localId,
        deletedAt: merged.saves[0].deletedAt,
      },
    ],
  });
  const photoRow = reply.photos.find((row) => row.localId === added.localId);
  expect(photoRow).toMatchObject({ savedLocalId: survivor.localId, saveId: survivor.id });
  expect(photoRow?.deletedAt).toBeUndefined();
  const linked = reply.encounters.filter((row) => row.visitId === second.visit._id && row.deletedAt === undefined);
  expect(linked).toEqual([expect.objectContaining({ savedLocalId: survivor.localId, saveId: survivor.id })]);
});

it("holds a late phone's photo and visit while the artwork that remains is full, then files them there", async () => {
  const { t, second, target, photo, merge, pushLate } = await lateMergeFixture();
  const merged = await merge(photo.savedLocalId, target.localId);
  // The merge brought it one photo and one visit.
  const [removed] = await fillAlbum(t, target.id, second.visit, { photos: 99, visits: 99 });
  const added = { ...photo, localId: crypto.randomUUID(), capturedAt: 9 };
  const link = { savedLocalId: photo.savedLocalId, visitLocalId: second.visit.localId };
  const lateLink = { ...link, deletedAt: merged.saves[0].deletedAt };
  await expect(pushLate({ photos: [added], encounters: [lateLink] })).rejects.toMatchObject({
    data: { code: "album_full", photos: [added.localId], encounters: [link] },
  });
  const removal = { savedLocalId: target.localId, deletedAt: 2 };
  await pushLate({
    photos: [added, { ...removal, localId: removed, kind: "full", capturedAt: 1 }],
    encounters: [lateLink, { ...removal, visitLocalId: removed }],
  });
  const [livePhotos, liveLinks] = await t.run(async (ctx) => [
    (await ctx.db.query("artworkPhotos").collect()).filter((row) => row.deletedAt === undefined),
    (await ctx.db.query("artworkEncounters").collect()).filter(
      (row) => row.saveId === target.id && row.deletedAt === undefined,
    ),
  ]);
  expect(livePhotos).toHaveLength(100);
  expect(livePhotos).toContainEqual(expect.objectContaining({ localId: added.localId, saveId: target.id }));
  expect(liveLinks).toHaveLength(100);
  expect(liveLinks).toContainEqual(expect.objectContaining({ visitId: second.visit._id }));
});

it("still deletes a merged photo its owner deleted late, but leaves the remaining artwork in its visits", async () => {
  const { t, first, target, photo, merge, pushLate } = await lateMergeFixture();
  await merge(photo.savedLocalId, target.localId);
  const deletedAt = Date.now() - 1;
  const reply = await pushLate({
    photos: [{ ...photo, deletedAt }],
    encounters: [{ savedLocalId: photo.savedLocalId, visitLocalId: first.visit.localId, deletedAt }],
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(reply.photos).toEqual([expect.objectContaining({ savedLocalId: target.localId, deletedAt })]);
  const remaining = reply.encounters.filter((row) => row.saveId === target.id);
  expect(remaining).toHaveLength(1);
  expect(remaining[0].deletedAt).toBeUndefined();
});

it("keeps a photo that left an artwork before it was deleted when an older edit arrives late", async () => {
  const { t, owner, target, photo, pushLate, photoFile } = await lateMergeFixture();
  await owner.as.mutation(api.artworkAlbums.sync, {
    scope: owner.scope,
    since: 0,
    photos: [{ ...photo, savedLocalId: target.localId }],
    encounters: [],
  });
  await owner.as.mutation(api.collections.remove, { scope: owner.scope, localId: photo.savedLocalId });
  const reply = await pushLate({ photos: [{ ...photo, kind: "detail" }] });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const [row] = reply.photos.filter(({ localId }) => localId === photo.localId);
  expect(row).toMatchObject({ kind: "detail", savedLocalId: target.localId, saveId: target.id });
  expect(row.deletedAt).toBeUndefined();
  expect((await owner.as.fetch(photoFile(target.localId))).status).toBe(200);
});

it("reuses capacity after deletion and refuses moving a photo into a full album", async () => {
  const { t, owner, first, photos, input } = await fixture();
  await owner.as.mutation(api.artworkAlbums.sync, input);
  const target = await socialVisit(t, owner, 1);
  const targetPhotos = Array.from({ length: 100 }, () => crypto.randomUUID());
  await t.run(async (ctx) => {
    const save = (await ctx.db.get("collections", target.saves[0].id))!;
    for (const localId of targetPhotos) {
      await ctx.db.insert("artworkPhotos", {
        owner: save.owner,
        saveId: save._id,
        savedLocalId: save.localId,
        localId,
        kind: "full",
        capturedAt: 1,
        updatedAt: 1,
        changeVersion: 1,
      });
    }
  });
  const moved = { ...photos[0], savedLocalId: target.saves[0].localId };
  await expect(
    owner.as.mutation(api.artworkAlbums.sync, {
      ...input,
      photos: [moved],
      encounters: [],
    }),
  ).rejects.toThrow("album_full");
  // A phone can list the older photo it moved in ahead of the deletion that made room for it.
  await owner.as.mutation(api.artworkAlbums.sync, {
    ...input,
    photos: [
      moved,
      {
        localId: targetPhotos[0],
        savedLocalId: target.saves[0].localId,
        kind: "full",
        capturedAt: 1,
        deletedAt: 2,
      },
    ],
    encounters: [],
  });
  const rows = await t.run((ctx) => ctx.db.query("artworkPhotos").collect());
  expect(rows.filter((row) => row.saveId === target.saves[0].id && row.deletedAt === undefined)).toHaveLength(100);
  expect(rows.filter((row) => row.saveId === first.saves[0].id && row.deletedAt === undefined)).toHaveLength(2);
});

it("names the photos and visit links over an artwork's limit, so a phone can send the rest", async () => {
  const { t, owner, first, second, photos, input } = await fixture();
  const other = (await socialVisit(t, owner, 1)).saves[0].localId;
  const [linked] = await fillAlbum(t, first.saves[0].id, second.visit, { photos: 99, visits: 100 });
  const [fits, ...refused] = photos;
  const otherPhoto = { ...photos[0], localId: crypto.randomUUID(), savedLocalId: other };
  const link = { savedLocalId: fits.savedLocalId, visitLocalId: second.visit.localId };
  const otherLink = { ...link, savedLocalId: other };
  const sync = (photos: (typeof input)["photos"], encounters: (typeof link & { deletedAt?: number })[]) =>
    owner.as.mutation(api.artworkAlbums.sync, { ...input, photos, encounters });
  await expect(sync([fits, ...refused, otherPhoto], [link, otherLink])).rejects.toMatchObject({
    data: { code: "album_full", photos: refused.map((photo) => photo.localId), encounters: [link] },
  });
  await sync([fits, otherPhoto], [otherLink]);
  await sync([], [link, { ...link, visitLocalId: linked, deletedAt: 2 }]);
  const [storedPhotos, storedLinks] = await t.run(async (ctx) => [
    (await ctx.db.query("artworkPhotos").collect()).map((row) => row.localId),
    (await ctx.db.query("artworkEncounters").collect()).filter((row) => row.visitId === second.visit._id),
  ]);
  expect(storedPhotos).toEqual(expect.arrayContaining([fits.localId, otherPhoto.localId]));
  expect(storedPhotos).toHaveLength(101);
  expect(storedLinks).toEqual([expect.objectContaining(otherLink), expect.objectContaining(link)]);
});

it("merges and deletes live photos even after more than 100 older photos were deleted", async () => {
  const { t, owner, first, input } = await fixture();
  await t.run(async (ctx) => {
    const save = (await ctx.db.get("collections", first.saves[0].id))!;
    for (let i = 0; i < 110; i++) {
      await ctx.db.insert("artworkPhotos", {
        owner: save.owner,
        saveId: save._id,
        savedLocalId: save.localId,
        localId: crypto.randomUUID(),
        kind: "full",
        capturedAt: 1,
        deletedAt: 2,
        updatedAt: 2,
        changeVersion: 1,
      });
    }
  });
  await owner.as.mutation(api.artworkAlbums.sync, input);
  const target = await socialVisit(t, owner, 1);
  const result = await owner.as.mutation(api.artworkAlbums.merge, {
    scope: owner.scope,
    sourceLocalId: first.saves[0].localId,
    targetLocalId: target.saves[0].localId,
  });
  expect(result.photos.filter((row) => row.saveId === target.saves[0].id && row.deletedAt === undefined)).toHaveLength(
    3,
  );
  await owner.as.mutation(api.collections.remove, {
    scope: owner.scope,
    localId: target.saves[0].localId,
  });
  expect(
    (await t.run((ctx) => ctx.db.query("artworkPhotos").collect())).every((row) => row.deletedAt !== undefined),
  ).toBe(true);
});
