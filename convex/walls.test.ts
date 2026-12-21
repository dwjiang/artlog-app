import { expect, it, vi } from "vitest";

import { LIMITS } from "../shared/journal/limits";
import { wallPieceBounds } from "../shared/wall/arrangement";
import { STARTER_WALLS } from "../shared/wall/defaults";
import { type WallFrame, WALL_FRAMES } from "../shared/wall/frames";
import { WALL_LABEL_GAP } from "../shared/wall/spacing";
import { startingFrame } from "../shared/wall/starting-frame";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { fileStorage } from "./lib/fileStorage";
import { upsertJournalSave } from "./lib/journal";
import { befriend, setVisitVisibility, socialUser, socialVisit } from "./lib/socialTestFixtures";
import { seedArtworkWithObject, seedDevice } from "./lib/testFactories";
import { wallFixture } from "./lib/wallFixtures";
import { type Harness, harness } from "./test.helpers";

async function syncNote(t: Harness, a: Awaited<ReturnType<typeof wallFixture>>, note: string) {
  await t.run(async (ctx) => {
    const save = (await ctx.db.get("collections", a.saveId))!;
    await upsertJournalSave(ctx, save.owner, a.deviceId, {
      localId: save.localId,
      savedAt: save.savedAt,
      snapshot: save.snapshot,
      note,
    });
  });
}

it("updates the starter wall, normalizes color and acknowledges unchanged retries", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const initial = await a.as.query(api.walls.getMine, {});
  expect(initial).toMatchObject({ revision: 0, items: [] });
  expect(STARTER_WALLS).toContainEqual({ color: initial.color, pattern: initial.pattern });
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    color: initial.color,
    pattern: initial.pattern,
    items: [],
  });
  expect(await t.run((ctx) => ctx.db.query("walls").collect())).toHaveLength(1);
  const results = await Promise.all(
    [1, 2].map(() => a.as.mutation(api.walls.setLayout, { ...a.input, color: "#abcdef" })),
  );
  expect(results[0]).toEqual(results[1]);
  expect(results[0]).toMatchObject({
    revision: 1,
    color: "#ABCDEF",
    items: [
      {
        placementId: a.input.items[0].placementId,
        saveLocalId: a.saveLocalId,
      },
    ],
  });
  expect(await t.run((ctx) => ctx.db.query("walls").collect())).toHaveLength(1);
  expect(await t.query(api.profiles.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    publishedWallCount: 1,
  });
  await expect(a.as.mutation(api.walls.setLayout, { ...a.input, color: "#123456" })).rejects.toMatchObject({
    data: { code: "conflict" },
  });
});

it("preserves an existing wall color, frame, photo choice and geometry on reads", async () => {
  const t = harness();
  const a = await wallFixture(t, "custom");
  const customized = await a.as.mutation(api.walls.setLayout, {
    ...a.input,
    color: "#45524B",
    items: [{ ...a.selection, layout: { ...a.layout, frame: "walnut" } }],
  });
  expect(await a.as.query(api.walls.getMine, {})).toEqual(customized);
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    color: "#45524B",
    items: [{ layout: { ...a.layout, frame: "walnut" } }],
  });
});

it("saves a wallpaper pattern with the color, shares it publicly and clears it back to plain", async () => {
  const t = harness();
  const a = await wallFixture(t, "pattern");
  const striped = await a.as.mutation(api.walls.setLayout, { ...a.input, pattern: "stripe" });
  expect(striped).toMatchObject({ revision: 1, color: "#45524B", pattern: "stripe" });
  expect(await a.as.mutation(api.walls.setLayout, { ...a.input, pattern: "stripe" })).toEqual(striped);
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    color: "#45524B",
    pattern: "stripe",
  });
  await expect(a.as.mutation(api.walls.setLayout, { ...a.input, pattern: "dots" })).rejects.toMatchObject({
    data: { code: "conflict" },
  });
  await expect(
    a.as.mutation(api.walls.setLayout, { ...a.input, revision: 1, pattern: "plaid" as "stripe" }),
  ).rejects.toThrow("Validator error");

  const plain = await a.as.mutation(api.walls.setLayout, { ...a.input, revision: 1 });
  expect(plain.revision).toBe(2);
  expect(plain).not.toHaveProperty("pattern");
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).not.toHaveProperty("pattern");
});

it("requires a linked profile, completed claim and current owner scope", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const b = await wallFixture(t, "b");
  const anonymous = await seedDevice(t);
  await expect(
    anonymous.as.mutation(api.walls.setLayout, {
      ...a.input,
      scope: anonymous.scope,
    }),
  ).rejects.toMatchObject({ data: { code: "sign_in_required" } });
  await expect(b.as.mutation(api.walls.setLayout, a.input)).rejects.toMatchObject({
    data: { code: "sync_scope_changed" },
  });
  await expect(b.as.mutation(api.walls.setLayout, { ...a.input, scope: b.scope })).rejects.toMatchObject({
    data: { code: "not_found" },
  });
  await t.run(async (ctx) => {
    const claim = await ctx.db
      .query("journalClaims")
      .withIndex("by_deviceId", (q) => q.eq("deviceId", a.deviceId))
      .unique();
    await ctx.db.patch("journalClaims", claim!._id, { phase: "saves" });
  });
  await expect(a.as.mutation(api.walls.setLayout, a.input)).rejects.toMatchObject({
    data: { code: "claim_required" },
  });
});

it("shares wall state across devices on the same account", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const other = await seedDevice(t);
  await t.run((ctx) => ctx.db.patch("devices", other.deviceId, { accountId: a.accountId }));
  const mine = await a.as.mutation(api.walls.setLayout, a.input);
  expect(await other.as.query(api.walls.getMine, {})).toMatchObject({
    items: mine.items,
    revision: mine.revision,
  });
});

it.each([
  { color: "#fff" },
  { color: "45524B" },
  { color: "#gggggg" },
  { revision: -1 },
  { layout: { width: 0 } },
  { layout: { x: -0.1 } },
  { layout: { x: 0.6, width: 0.5 } },
  { layout: { y: 100.01 } },
  { layout: { layer: 100 } },
  { layout: { layer: 0.5 } },
])("rejects invalid wall input %j", async (invalid) => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const { layout, ...fields } = invalid;
  await expect(
    a.as.mutation(api.walls.setLayout, {
      ...a.input,
      ...fields,
      items: [{ ...a.selection, layout: { ...a.layout, ...layout } }],
    }),
  ).rejects.toThrow("invalid_wall");
});

it("enforces unique selections and layers, item limits, frame IDs and geometry boundaries", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  await expect(
    a.as.mutation(api.walls.setLayout, {
      ...a.input,
      items: [a.selection, a.selection],
    }),
  ).rejects.toThrow("invalid_wall");
  await expect(
    a.as.mutation(api.walls.setLayout, {
      ...a.input,
      items: [a.selection, { ...a.selection, saveLocalId: crypto.randomUUID() }],
    }),
  ).rejects.toThrow("invalid_wall");
  await expect(
    a.as.mutation(api.walls.setLayout, {
      ...a.input,
      items: Array(101).fill(a.selection),
    }),
  ).rejects.toThrow("invalid_wall");
  await expect(
    a.as.mutation(api.walls.setLayout, {
      ...a.input,
      items: [{ ...a.selection, layout: { ...a.layout, frame: "fake" as never } }],
    }),
  ).rejects.toThrow(/Validator error: Expected one of .*, got `"fake"`/);
  let revision = 0;
  for (const frame of ["none", "baroque", "acanthus"]) {
    await expect(
      a.as.mutation(api.walls.setLayout, {
        ...a.input,
        items: [{ ...a.selection, layout: { ...a.layout, frame: frame as never } }],
      }),
    ).rejects.toThrow(/Validator error/);
  }
  for (const { value: frame } of WALL_FRAMES) {
    const result = await a.as.mutation(api.walls.setLayout, {
      ...a.input,
      revision,
      items: [
        {
          ...a.selection,
          layout: { x: 0, y: 100, width: 1, layer: 99, frame },
        },
      ],
    });
    revision = result.revision;
    expect(result.items[0].layout.frame).toBe(frame);
  }
});

it("keeps flagged words in typed artwork details off public walls and shortens long details", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  await t.run((ctx) =>
    ctx.db.patch("collections", a.saveId, {
      snapshot: { title: "Fuck on canvas", artist: "Some cunt", date: "1900", medium: "Fucking oil" },
    }),
  );
  await a.as.mutation(api.walls.setLayout, a.input);
  const publicWall = await t.query(api.walls.getPublic, { profileId: a.profile.profileId });
  expect(publicWall!.items[0].artwork).toEqual({
    title: "Untitled",
    artist: "",
    date: "1900",
    media: { kind: "placeholder", width: 1, height: 1 },
  });
  expect((await a.as.query(api.walls.getMine, {})).items[0].artwork.title).toBe("Untitled");
  const crude = { title: "Piss Flowers", artist: "Helen Chadwick", medium: "Shitty bronze" };
  await t.run((ctx) => ctx.db.patch("collections", a.saveId, { snapshot: crude }));
  expect((await t.query(api.walls.getPublic, { profileId: a.profile.profileId }))!.items[0].artwork).toEqual({
    title: "Untitled",
    artist: "Helen Chadwick",
    media: { kind: "placeholder", width: 1, height: 1 },
  });
  const long = "Nocturne in blue and gold ".repeat(20);
  await t.run((ctx) => ctx.db.patch("collections", a.saveId, { snapshot: { title: long, artist: "Whistler" } }));
  expect((await t.query(api.walls.getPublic, { profileId: a.profile.profileId }))!.items[0].artwork.title).toBe(
    long.slice(0, LIMITS.typedDetail),
  );
});

it("keeps the museum's own title on public walls even when it contains flagged words", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const record = { title: "Pay Attention Motherfuckers", artist: "Bruce Nauman" };
  await t.run(async (ctx) => {
    const { artworkId } = await seedArtworkWithObject(ctx, { artwork: record });
    await ctx.db.patch("collections", a.saveId, { artworkId, snapshot: { ...record, date: "1973" } });
  });
  await a.as.mutation(api.walls.setLayout, a.input);
  const publicWall = await t.query(api.walls.getPublic, { profileId: a.profile.profileId });
  expect(publicWall!.items[0].artwork).toMatchObject({ ...record, date: "1973" });
  await t.run((ctx) =>
    ctx.db.patch("collections", a.saveId, { snapshot: { ...record, title: "Pay attention, you motherfuckers" } }),
  );
  expect((await t.query(api.walls.getPublic, { profileId: a.profile.profileId }))!.items[0].artwork.title).toBe(
    "Untitled",
  );
});

it("allowlists public data and keeps snapshot metadata without catalog enrichment", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const {
    items: [item],
  } = await a.as.mutation(api.walls.setLayout, a.input);
  const publicWall = await t.query(api.walls.getPublic, {
    profileId: a.profile.profileId,
  });
  expect(Object.keys(publicWall!).sort()).toEqual(["artworkCount", "color", "items", "profileId"]);
  expect(Object.keys(publicWall!.items[0]).sort()).toEqual(["artwork", "itemId", "layout"]);
  expect(publicWall!.items[0].artwork).toEqual({
    title: "Saved title",
    artist: "Saved artist",
    date: "1900",
    medium: "Oil",
    media: { kind: "placeholder", width: 1, height: 1 },
  });
  expect(JSON.stringify(publicWall)).not.toContain(a.saveLocalId);
  expect(await t.query(api.walls.getArtwork, { itemId: item.itemId })).toEqual({
    ...publicWall!.items[0],
    profileId: a.profile.profileId,
    photos: [publicWall!.items[0].artwork.media],
  });
});

it("counts artworks by save so a second placement of the same work adds a piece, not an artwork", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const second = {
    ...a.selection,
    placementId: crypto.randomUUID(),
    layout: { ...a.layout, x: 0.5, layer: 1 },
  };
  await a.as.mutation(api.walls.setLayout, {
    ...a.input,
    items: [a.selection, second],
  });
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    artworkCount: 1,
    items: [{ layout: a.layout }, { layout: second.layout }],
  });
  expect(await t.query(api.profiles.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    publishedWallCount: 1,
  });
});

it("keeps a moderated placement down when a stale draft publishes it again", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const reporter = await seedDevice(t);
  const second = {
    ...a.selection,
    placementId: crypto.randomUUID(),
    layout: { ...a.layout, x: 0.5, layer: 1 },
  };
  const draft = [a.selection, second];
  const wall = await a.as.mutation(api.walls.setLayout, { ...a.input, items: draft });
  const removed = wall.items.find((item) => item.placementId === second.placementId)!;
  const { reportId } = await reporter.as.mutation(api.reports.submit, {
    target: { kind: "wallItem", itemId: removed.itemId },
    reason: "harassment",
  });
  await t.mutation(internal.review.decideReport, { reportId, operator: "op", decision: "remove", reason: "Confirmed" });
  // The editor's retry after a conflict sends its old draft at the refetched revision.
  const { revision } = await a.as.query(api.walls.getMine, {});
  const retried = await a.as.mutation(api.walls.setLayout, { ...a.input, revision, color: "#123456", items: draft });
  expect(retried.items.map((item) => item.placementId)).toEqual([a.selection.placementId]);
  expect(await t.run((ctx) => ctx.db.get("wallItems", removed.itemId))).toMatchObject({
    active: false,
    removal: { reportId },
  });
  expect(await t.query(api.profiles.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    publishedWallCount: 1,
  });
});

it.each(["deleted", "missing", "inactive", "wrong-owner", "wrong-parent"] as const)(
  "checks current parents before direct and wall reads: %s",
  async (change) => {
    const t = harness();
    const a = await wallFixture(t, "a");
    const b = await wallFixture(t, "b");
    const {
      items: [item],
    } = await a.as.mutation(api.walls.setLayout, a.input);
    await t.run(async (ctx) => {
      if (change === "deleted") await ctx.db.patch("collections", a.saveId, { deletedAt: 1 });
      if (change === "missing") await ctx.db.delete("collections", a.saveId);
      if (change === "inactive") {
        await ctx.db.patch("profiles", a.profile.profileId, { active: false });
      }
      if (change === "wrong-owner") {
        await ctx.db.patch("collections", a.saveId, {
          owner: { kind: "account", accountId: b.accountId },
        });
      }
      if (change === "wrong-parent") {
        await ctx.db.patch("wallItems", item.itemId, { profileId: b.profile.profileId });
      }
    });
    expect(await t.query(api.walls.getArtwork, { itemId: item.itemId })).toBeNull();
    expect((await t.query(api.walls.getPublic, { profileId: a.profile.profileId }))?.items ?? []).toEqual([]);
  },
);

it("invalidates deleted selections atomically and removal retries do not advance revisions", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  await a.as.mutation(api.walls.setLayout, a.input);
  await a.as.mutation(api.collections.remove, {
    scope: a.scope,
    localId: a.saveLocalId,
  });
  const before = await a.as.query(api.walls.getMine, {});
  expect(before).toMatchObject({ revision: 2, items: [] });
  await a.as.mutation(api.collections.remove, {
    scope: a.scope,
    localId: a.saveLocalId,
  });
  expect(await a.as.query(api.walls.getMine, {})).toEqual(before);
  expect(await t.query(api.profiles.getPublic, { profileId: a.profile.profileId })).toMatchObject({
    publishedWallCount: 0,
  });
});

it("removes the wall and its selections when the account is purged", async () => {
  vi.useFakeTimers();
  const t = harness();
  const a = await wallFixture(t, "a");
  const {
    items: [item],
  } = await a.as.mutation(api.walls.setLayout, a.input);
  await a.as.mutation(api.accounts.deleteAccount, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.get("collections", a.saveId))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get("wallItems", item.itemId))).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("walls").collect())).toEqual([]);
  expect(await t.query(api.walls.getPublic, { profileId: a.profile.profileId })).toBeNull();
  vi.useRealTimers();
});

it("sorts layers and rejects simultaneous replacements based on the same revision", async () => {
  const t = harness();
  const a = await wallFixture(t, "a");
  const another = await t.run(async (ctx) => {
    const save = (await ctx.db.get("collections", a.saveId))!;
    const { _id, _creationTime, ...fields } = save;
    const localId = crypto.randomUUID();
    await ctx.db.insert("collections", { ...fields, localId });
    return localId;
  });
  const items = [
    { ...a.selection, layout: { ...a.layout, layer: 2 } },
    {
      placementId: another,
      saveLocalId: another,
      layout: { ...a.layout, layer: 1 },
    },
  ];
  const first = await a.as.mutation(api.walls.setLayout, { ...a.input, items });
  expect(first.items.map((item) => item.layout.layer)).toEqual([1, 2]);
  const results = await Promise.allSettled(
    ["#123456", "#654321"].map((color) =>
      a.as.mutation(api.walls.setLayout, {
        ...a.input,
        items,
        revision: 1,
        color,
      }),
    ),
  );
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({
    reason: { data: { code: "conflict" } },
  });
  await expect(a.as.mutation(api.walls.setLayout, { ...a.input, note: "secret" } as never)).rejects.toThrow(
    "Validator error: Unexpected field `note` in object",
  );
  expect(await t.run((ctx) => ctx.db.query("sharedVisits").collect())).toEqual([]);
});

async function galleryFixture() {
  const t = harness();
  const owner = await socialUser(t);
  const viewer = await socialUser(t);
  const visit = await socialVisit(t, owner, 1);
  const save = visit.saves[0];
  const photos = await t.run(async (ctx) => {
    const rows: { id: Id<"artworkPhotos">; localId: string; storageId: Id<"files"> }[] = [];
    for (const kind of ["full", "detail", "label"] as const) {
      const localId = crypto.randomUUID();
      const storageId = await fileStorage.store(ctx, new Blob([kind], { type: "image/jpeg" }));
      const id = await ctx.db.insert("artworkPhotos", {
        owner: { kind: "account", accountId: owner.accountId },
        saveId: save.id,
        savedLocalId: save.localId,
        localId,
        kind,
        visitLocalId: visit.visit.localId,
        capturedAt: rows.length + 1,
        storageId,
        width: 400,
        height: 600,
        updatedAt: 1,
        changeVersion: 1,
      });
      rows.push({ id, localId, storageId });
    }
    return rows;
  });
  const input = {
    scope: owner.scope,
    revision: 0,
    color: "#FCFCF9",
    items: [
      {
        placementId: crypto.randomUUID(),
        saveLocalId: save.localId,
        photoLocalId: photos[0].localId,
        layout: { x: 0, y: 0, width: 0.4, layer: 0, frame: "black" as const },
      },
    ],
  };
  const wall = await owner.as.mutation(api.walls.setLayout, input);
  return { t, owner, viewer, visit, save, photos, wall, input, itemId: wall.items[0].itemId };
}

it("shows the linked crop on the public wall and opens the full photo without publishing the rest of the album", async () => {
  const f = await galleryFixture();
  const cropStorageId = await f.t.run((ctx) =>
    fileStorage.store(ctx, new Blob(["cropped painting"], { type: "image/jpeg" })),
  );
  const { photoUpdatedAt } = await f.owner.as.mutation(internal.collectionPhotos.attach, {
    scope: f.owner.scope,
    localId: f.save.localId,
    kind: "crop",
    photoId: f.photos[0].localId,
    storageId: cropStorageId,
    width: 300,
    height: 200,
  });
  const wall = await f.t.query(api.walls.getPublic, { profileId: f.owner.profileId });
  expect(wall?.items[0].artwork.media).toMatchObject({
    kind: "photo",
    width: 300,
    height: 200,
    reference: { photoLocalId: f.photos[0].localId, variant: "crop" },
  });
  const detail = await f.t.query(api.walls.getArtwork, { itemId: f.itemId });
  expect(detail?.photos).toEqual([
    {
      kind: "photo",
      width: 400,
      height: 600,
      reference: { kind: "wallItem", itemId: f.itemId, photoLocalId: f.photos[0].localId },
    },
  ]);
  const path = `/display-media?kind=wallItem&itemId=${f.itemId}&photoLocalId=${f.photos[0].localId}`;
  const cropPath = `${path}&variant=crop&cropRevision=${photoUpdatedAt}`;
  expect(await (await f.t.fetch(cropPath)).text()).toBe("cropped painting");
  expect(await (await f.t.fetch(path)).text()).toBe("full");
  expect((await f.t.fetch(cropPath.replace(f.photos[0].localId, f.photos[1].localId))).status).toBe(404);
  await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: 1, items: [] });
  expect((await f.t.fetch(cropPath)).status).toBe(404);
});

it("includes only photos already shared with this viewer and revokes them when visit access changes", async () => {
  const f = await galleryFixture();
  await f.owner.as.action(api.sharedVisits.publish, {
    ...f.visit.selection,
    photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds: [f.photos[0].localId, f.photos[1].localId] }],
  });
  const read = () => f.t.query(api.walls.getArtwork, { itemId: f.itemId });
  const shared = await read();
  expect(shared?.photos).toHaveLength(2);
  expect(shared?.photos[1]).toMatchObject({ reference: { kind: "sharedVisit", photoLocalId: f.photos[1].localId } });
  expect(JSON.stringify(shared)).not.toContain(f.photos[2].localId);
  const media = shared!.photos[1];
  if (media.kind !== "photo" || media.reference.kind !== "sharedVisit") throw new Error("Expected shared visit photo");
  const ref = media.reference;
  const path = `/display-media?kind=sharedVisit&postId=${ref.postId}&itemId=${ref.itemId}&photoLocalId=${ref.photoLocalId}`;
  expect((await f.t.fetch(path)).status).toBe(200);
  await setVisitVisibility(f.t, f.owner, f.visit.visit._id, "friends");
  expect((await read())?.photos).toHaveLength(1);
  expect((await f.t.fetch(path)).status).toBe(404);
  await befriend(f.owner, f.viewer);
  expect((await f.viewer.as.query(api.walls.getArtwork, { itemId: f.itemId }))?.photos).toHaveLength(2);
  expect((await f.viewer.as.fetch(path)).status).toBe(200);
  await setVisitVisibility(f.t, f.owner, f.visit.visit._id, "private");
  expect((await f.viewer.as.query(api.walls.getArtwork, { itemId: f.itemId }))?.photos).toHaveLength(1);
  expect((await f.viewer.as.fetch(path)).status).toBe(404);
});

it("includes other live wall placements of the artwork once and drops removed photos", async () => {
  const f = await galleryFixture();
  const items = [
    ...f.input.items,
    ...[1, 1].map((photoIndex, index) => ({
      ...f.input.items[0],
      placementId: crypto.randomUUID(),
      photoLocalId: f.photos[photoIndex].localId,
      layout: { ...f.input.items[0].layout, layer: index + 1 },
    })),
  ];
  const wall = await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: 1, items });
  expect((await f.t.query(api.walls.getArtwork, { itemId: f.itemId }))?.photos).toHaveLength(2);
  await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: wall.revision });
  expect((await f.t.query(api.walls.getArtwork, { itemId: f.itemId }))?.photos).toHaveLength(1);
});

it("versions replacement crops and refuses stale or malformed crop references", async () => {
  const f = await galleryFixture();
  async function uploadCrop(bytes: string) {
    const storageId = await f.t.run((ctx) => fileStorage.store(ctx, new Blob([bytes], { type: "image/jpeg" })));
    const { photoUpdatedAt } = await f.owner.as.mutation(internal.collectionPhotos.attach, {
      scope: f.owner.scope,
      localId: f.save.localId,
      kind: "crop",
      photoId: f.photos[0].localId,
      storageId,
      width: 300,
      height: 200,
    });
    const { media } = (await f.t.query(api.walls.getPublic, { profileId: f.owner.profileId }))!.items[0].artwork;
    expect(media).toMatchObject({ reference: { variant: "crop", cropRevision: photoUpdatedAt } });
    return { media, revision: photoUpdatedAt };
  }
  const previous = await uploadCrop("old crop");
  const current = await uploadCrop("new crop");
  expect(current.revision).toBeGreaterThan(previous.revision);
  expect(current.media).not.toEqual(previous.media);
  const path = `/display-media?kind=wallItem&itemId=${f.itemId}&photoLocalId=${f.photos[0].localId}`;
  const cropPath = `${path}&variant=crop`;
  expect(await (await f.t.fetch(`${cropPath}&cropRevision=${current.revision}`)).text()).toBe("new crop");
  for (const suffix of [
    "",
    `&cropRevision=${previous.revision}`,
    "&cropRevision=NaN",
    "&cropRevision=0",
    "&cropRevision=1.5",
  ]) {
    expect((await f.t.fetch(cropPath + suffix)).status).toBe(404);
  }
  expect((await f.t.fetch(`${path}&cropRevision=${current.revision}`)).status).toBe(404);
  expect(await (await f.t.fetch(path)).text()).toBe("full");
});

it("hangs a post's artwork, cut out of the photo it shares, in the frame it has on its owner's wall", async () => {
  const f = await galleryFixture();
  const share = async (photoLocalIds: string[]) => {
    const { revision } = await f.owner.as.query(api.sharedVisits.getState, { visitLocalId: f.visit.visit.localId });
    const { postId } = await f.owner.as.action(api.sharedVisits.publish, {
      ...f.visit.selection,
      revision,
      photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds }],
    });
    return postId!;
  };
  const [full, detail] = f.photos.map((photo) => photo.localId);
  const postId = await share([full, detail]);
  const card = async () => (await f.t.query(api.sharedVisits.get, { postId })).artworks.page[0];
  expect(await card()).not.toHaveProperty("framed");
  const storageId = await f.t.run((ctx) =>
    fileStorage.store(ctx, new Blob(["cropped painting"], { type: "image/jpeg" })),
  );
  const { photoUpdatedAt } = await f.owner.as.mutation(internal.collectionPhotos.attach, {
    scope: f.owner.scope,
    localId: f.save.localId,
    kind: "crop",
    photoId: full,
    storageId,
    width: 300,
    height: 200,
  });
  const { itemId, framed, photos } = await card();
  const reference = { kind: "sharedVisit", postId, itemId, photoLocalId: full };
  expect(framed).toEqual({
    frame: "black",
    media: {
      kind: "photo",
      width: 300,
      height: 200,
      reference: { ...reference, variant: "crop", cropRevision: photoUpdatedAt },
    },
  });
  // The photos stay whole, for builds that know no frames and for the artwork's own page.
  expect(photos?.[0]).toMatchObject({ width: 400, height: 600, reference });
  const path = `/display-media?kind=sharedVisit&postId=${postId}&itemId=${itemId}&photoLocalId=${full}&variant=crop`;
  const crop = `${path}&cropRevision=${photoUpdatedAt}`;
  expect(await (await f.t.fetch(crop)).text()).toBe("cropped painting");
  for (const url of [path, `${path}&cropRevision=1`, `${crop}&size=feed`, crop.replace(full, detail)]) {
    expect((await f.t.fetch(url)).status).toBe(404);
  }

  const [original] = f.input.items;
  await f.owner.as.mutation(api.walls.setLayout, {
    ...f.input,
    revision: 1,
    items: [
      { ...original, layout: { ...original.layout, layer: 1 } },
      { ...original, placementId: crypto.randomUUID(), layout: { ...original.layout, frame: "oak" } },
    ],
  });
  expect((await card()).framed?.frame).toBe("oak");

  await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: 2, items: [] });
  expect((await card()).framed?.frame).toBe(startingFrame(0));

  await setVisitVisibility(f.t, f.owner, f.visit.visit._id, "friends");
  expect((await f.t.fetch(crop)).status).toBe(404);
  await setVisitVisibility(f.t, f.owner, f.visit.visit._id, "public");

  // A post led by a close-up shows it as it was taken, and never the crop of a photo it doesn't share.
  await share([detail]);
  expect(await card()).not.toHaveProperty("framed");
  expect((await f.t.fetch(crop.replace(itemId, (await card()).itemId))).status).toBe(404);
});

it("requires a completed claim to change frames even when the audience is unchanged", async () => {
  const f = await galleryFixture();
  await f.t.run((ctx) =>
    ctx.db.insert("journalClaims", {
      accountId: f.owner.accountId,
      deviceId: f.owner.deviceId,
      phase: "saves",
    }),
  );
  const input = {
    ...f.visit.selection,
    frames: [{ saveLocalId: f.save.localId, expectedFrame: "black" as const, frame: "mat" as const }],
  };
  await expect(f.owner.as.action(api.sharedVisits.publish, input)).rejects.toMatchObject({
    data: { code: "claim_required" },
  });
  await expect(f.owner.as.mutation(internal.sharedVisits.savePublication, input)).rejects.toMatchObject({
    data: { code: "claim_required" },
  });
  expect(await f.t.run((ctx) => ctx.db.get("wallItems", f.itemId))).toMatchObject({ layout: { frame: "black" } });
});

async function attachCrop(f: Awaited<ReturnType<typeof galleryFixture>>, photoId: string, height = 400) {
  return f.owner.as.mutation(internal.collectionPhotos.attach, {
    scope: f.owner.scope,
    localId: f.save.localId,
    kind: "crop",
    photoId,
    storageId: await f.t.run((ctx) => fileStorage.store(ctx, new Blob(["crop"], { type: "image/jpeg" }))),
    width: 200,
    height,
  });
}

it("protects a frame changed on the wall after preparing a post and accepts a matching retry", async () => {
  const f = await galleryFixture();
  const photoId = f.photos[0].localId;
  await attachCrop(f, photoId);
  const choice = { saveLocalId: f.save.localId, expectedFrame: "black", frame: "mat" } as const;
  const input = {
    ...f.visit.selection,
    photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds: [photoId] }],
    frames: [choice],
  };
  await f.owner.as.mutation(internal.sharedVisits.preparePublication, input);
  const [item] = f.input.items;
  const newer = await f.owner.as.mutation(api.walls.setLayout, {
    ...f.input,
    revision: f.wall.revision,
    items: [{ ...item, layout: { ...item.layout, frame: "gilt" } }],
  });
  await expect(f.owner.as.mutation(internal.sharedVisits.savePublication, input)).rejects.toMatchObject({
    data: { code: "conflict", reason: "frame_changed", saveLocalId: f.save.localId },
  });
  expect(await f.t.run((ctx) => ctx.db.query("sharedVisits").first())).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.get("collections", f.save.id))).not.toHaveProperty("frame");
  const result = await f.owner.as.action(api.sharedVisits.publish, {
    ...input,
    frames: [{ ...choice, frame: "gilt" }],
  });
  expect(result.updatedSaves).toBeUndefined();
  expect(await f.owner.as.query(api.walls.getMine, {})).toEqual(newer);
});

it("refuses a frame if a different photo supplies the crop after the post was prepared", async () => {
  const f = await galleryFixture();
  const [first, second] = f.photos;
  await f.t.run((ctx) => ctx.db.patch("artworkPhotos", second.id, { kind: "full" }));
  const input = {
    ...f.visit.selection,
    photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds: [first.localId, second.localId] }],
    frames: [{ saveLocalId: f.save.localId, expectedFrame: "black" as const, frame: "mat" as const }],
  };
  await attachCrop(f, first.localId);
  await f.owner.as.mutation(internal.sharedVisits.preparePublication, input);
  await attachCrop(f, second.localId);
  await expect(f.owner.as.mutation(internal.sharedVisits.savePublication, input)).rejects.toMatchObject({
    data: { code: "conflict", reason: "crop_changed", saveLocalId: f.save.localId },
  });
  expect(await f.owner.as.query(api.walls.getMine, {})).toMatchObject({ revision: 1 });
  expect(await f.t.run((ctx) => ctx.db.get("collections", f.save.id))).not.toHaveProperty("frame");
  expect(await f.t.run((ctx) => ctx.db.query("sharedVisits").first())).toBeNull();
});

it.each([
  { height: 600, before: "carved-leaf", after: "black", wallWidth: 390 },
  { height: 1000, before: "carved-leaf", after: "walnut", wallWidth: 740 },
  { height: 80, before: "black", after: "carved-leaf", wallWidth: 740 },
] as const)(
  "keeps a $wallWidth-point wall clear across orientations after changing $before to $after",
  async ({ height, before, after, wallWidth }) => {
    const f = await galleryFixture();
    const [photo] = f.photos;
    await attachCrop(f, photo.localId, height);
    const other = await socialVisit(f.t, f.owner, 1);
    const top = { x: 0.05, y: 0.06, width: 0.52, layer: 0, frame: before };
    const piece = { localId: "top", layout: top, artwork: f.wall.items[0].artwork, cropAspectRatio: 200 / height };
    const y = top.y + wallPieceBounds(piece, wallWidth).height + WALL_LABEL_GAP;
    const below = { x: 0.05, y, width: 0.6, layer: 1, frame: "oak" as const };
    await f.owner.as.mutation(api.walls.setLayout, {
      ...f.input,
      revision: 1,
      items: [
        { ...f.input.items[0], layout: top },
        { placementId: crypto.randomUUID(), saveLocalId: other.saves[0].localId, layout: below },
      ],
    });
    await f.owner.as.action(api.sharedVisits.publish, {
      ...f.visit.selection,
      photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds: [photo.localId] }],
      frames: [{ saveLocalId: f.save.localId, expectedFrame: before, frame: after }],
    });
    const wall = await f.owner.as.query(api.walls.getMine, {});
    expect(wall.revision).toBe(3);
    expect(wall.items[0].layout).toEqual({ ...top, frame: after });
    for (const width of [320, 390, 740]) {
      const bounds = wallPieceBounds({ localId: "top", ...wall.items[0] }, width);
      expect(wall.items[1].layout.y).toBeGreaterThanOrEqual(top.y + bounds.height + WALL_LABEL_GAP - 1e-6);
    }
  },
);

it("keeps a frame picked while posting with the artwork, on its wall, its posts and the owner's devices", async () => {
  const f = await galleryFixture();
  const [full] = f.photos.map((photo) => photo.localId);
  await attachCrop(f, full);
  const publish = async (frame?: WallFrame) => {
    const { revision } = await f.owner.as.query(api.sharedVisits.getState, { visitLocalId: f.visit.visit.localId });
    return f.owner.as.action(api.sharedVisits.publish, {
      ...f.visit.selection,
      revision,
      photoSelections: [{ saveLocalId: f.save.localId, photoLocalIds: [full] }],
      ...(frame && { frames: [{ saveLocalId: f.save.localId, expectedFrame: "black" as const, frame }] }),
    });
  };
  const { postId } = await publish();
  const posted = async () =>
    (await f.t.query(api.sharedVisits.get, { postId: postId! })).artworks.page[0].framed?.frame;
  const wall = () => f.owner.as.query(api.walls.getMine, {});
  expect(await posted()).toBe("black");
  // The frame it already has changes nothing, so nothing syncs and an open wall editor stays current.
  expect((await publish("black")).updatedSaves).toBeUndefined();
  expect((await wall()).revision).toBe(1);

  const before = (await f.t.run((ctx) => ctx.db.get("collections", f.save.id)))!;
  const { updatedSaves } = await publish("carved-leaf");
  expect(await posted()).toBe("carved-leaf");
  expect(await wall()).toMatchObject({
    revision: 2,
    items: [{ layout: { ...f.input.items[0].layout, frame: "carved-leaf" } }],
  });
  const changes = await f.owner.as.mutation(api.sync.syncJournal, {
    scope: f.owner.scope,
    visits: [],
    saves: [],
    since: before.changeVersion,
  });
  expect(changes.saves).toEqual(updatedSaves);
  expect(changes.saves).toMatchObject([{ localId: f.save.localId, frame: "carved-leaf", updatedBy: f.owner.deviceId }]);
  expect(changes.saves[0].updatedAt).toBeGreaterThan(before.updatedAt);

  // Taking the artwork off the wall, or posting again without choosing, keeps the frame.
  await f.owner.as.mutation(api.walls.setLayout, { ...f.input, revision: 2, items: [] });
  await publish();
  expect(await posted()).toBe("carved-leaf");
  // So does an edit from an app that sends no frame.
  const { localId, visitLocalId, venueId, savedAt } = before;
  const edited = { localId, visitLocalId, venueId, savedAt, snapshot: { title: "Renamed", artist: "Artist" } };
  const synced = await f.owner.as.mutation(api.sync.syncJournal, {
    scope: f.owner.scope,
    visits: [],
    saves: [edited],
    since: changes.checkpoint,
  });
  expect(synced.saves).toMatchObject([{ snapshot: { title: "Renamed" }, frame: "carved-leaf" }]);
});

it("names the museum on a wall artwork's page only, without flagged words", async () => {
  const t = harness();
  const owner = await wallFixture(t, "owner");
  const setInstitution = (institution: string) =>
    t.run(async (ctx) => {
      const save = (await ctx.db.get("collections", owner.saveId))!;
      await ctx.db.patch("collections", owner.saveId, { snapshot: { ...save.snapshot, institution } });
    });
  await setInstitution("Art Institute of Chicago");
  const {
    items: [item],
  } = await owner.as.mutation(api.walls.setLayout, owner.input);
  expect((await t.query(api.walls.getArtwork, { itemId: item.itemId }))?.artwork.institution).toBe(
    "Art Institute of Chicago",
  );
  expect(
    (await t.query(api.walls.getPublic, { profileId: owner.profile.profileId }))?.items[0].artwork,
  ).not.toHaveProperty("institution");
  await setInstitution("Motherfucker Museum");
  expect((await t.query(api.walls.getArtwork, { itemId: item.itemId }))?.artwork).not.toHaveProperty("institution");
});

it("shows a note an older build sends to no one, its owner included", async () => {
  const t = harness();
  const owner = await wallFixture(t, "owner");
  const reader = await wallFixture(t, "reader");
  await syncNote(t, owner, "Bluer in person.");
  const {
    items: [item],
  } = await owner.as.mutation(api.walls.setLayout, owner.input);
  for (const shown of [
    await owner.as.query(api.walls.getArtwork, { itemId: item.itemId }),
    await reader.as.query(api.walls.getArtwork, { itemId: item.itemId }),
    await t.query(api.walls.getArtwork, { itemId: item.itemId }),
    await t.query(api.walls.getPublic, { profileId: owner.profile.profileId }),
  ]) {
    expect(JSON.stringify(shown)).not.toContain("Bluer in person.");
  }
});
