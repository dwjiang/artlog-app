import { ConvexError, type Infer, v } from "convex/values";

import type { JournalOwner } from "../../shared/journal/contracts";
import { isWallColor, validateWallItems, wallLayout, wallPattern } from "../../shared/social/contracts";
import { arrangeWall, type WallArrangement, type WallPiece } from "../../shared/wall/arrangement";
import { DEFAULT_WALL_COLOR } from "../../shared/wall/defaults";
import type { WallFrame } from "../../shared/wall/frames";
import { framesBySave, savedFrame } from "../../shared/wall/starting-frame";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ownedAlbumPhoto } from "./albumMedia";
import { contributionSource, resolveDisplayAsset } from "./displayMedia";
import { requireOwnedSave } from "./ownership";
import { activeWallItems, publicWallProjection } from "./publicWall";
import { readHeadroom, SAVE_READ_RESERVE } from "./sharedPublications";
import { advanceWallRevision, refreshPublishedWallCount } from "./wallItems";

export const wallSelection = v.object({
  placementId: v.string(),
  photoLocalId: v.optional(v.string()),
  saveLocalId: v.string(),
  layout: wallLayout,
});
export const wallEdit = v.object({
  revision: v.number(),
  color: v.string(),
  pattern: v.optional(wallPattern),
  items: v.array(wallSelection),
});

const sameLayout = (a: Infer<typeof wallLayout>, b: Infer<typeof wallLayout>) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.layer === b.layer && a.frame === b.frame;

export type FrameChoice = { save: Doc<"collections">; expectedFrame: WallFrame; frame: WallFrame };

/** Returns the effective changes, including choices for artworks that are not on the wall. */
export async function reframeWallItems(ctx: MutationCtx, profileId: Id<"profiles">, choices: FrameChoice[]) {
  if (choices.length === 0) return [];
  const wall = await ctx.db
    .query("walls")
    .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
    .unique();
  const items = await activeWallItems(ctx, wall);
  const current = framesBySave(items);
  const changes = choices.filter(({ save, expectedFrame, frame }) => {
    const actual = current.get(save.localId) ?? savedFrame(save);
    if (actual === frame) return false;
    if (actual !== expectedFrame) {
      throw new ConvexError({ code: "conflict", reason: "frame_changed", saveLocalId: save.localId });
    }
    return true;
  });
  if (!wall || !changes.some(({ save }) => current.has(save.localId))) return changes;

  // Changing the border also changes the framed height. Settle every changed placement together.
  const frames = new Map(changes.map(({ save, frame }) => [save._id, frame]));
  const placed: WallArrangement = {};
  const pieces: WallPiece[] = [];
  for (const item of items) {
    if (!(await readHeadroom(ctx, SAVE_READ_RESERVE))) throw new ConvexError({ code: "batch_too_large" });
    const shown = await publicWallProjection(ctx, item);
    if (!shown) continue;
    const frame = frames.get(item.saveId);
    if (frame) placed[item._id] = { ...item.layout, frame };
    pieces.push({ localId: item._id, layout: item.layout, artwork: shown.projection.artwork });
  }
  const layouts = arrangeWall(pieces, placed, "allWidths");
  const moved = items.filter((item) => layouts[item._id] && !sameLayout(item.layout, layouts[item._id]));
  // Each triggered patch reads its document before and after the write.
  if (!(await readHeadroom(ctx, SAVE_READ_RESERVE, 3 * moved.length))) {
    throw new ConvexError({ code: "batch_too_large" });
  }
  for (const item of moved) await ctx.db.patch("wallItems", item._id, { layout: layouts[item._id] });
  await advanceWallRevision(ctx, wall._id);
  return changes;
}

/** Both the owner editor and demo publishing use the same ownership, revision and layout rules. */
export async function setWallLayout(
  ctx: MutationCtx,
  { profile, owner }: { profile: Doc<"profiles">; owner: JournalOwner },
  input: Infer<typeof wallEdit>,
) {
  validateWallItems(input.items, input.revision);
  if (!isWallColor(input.color)) {
    throw new ConvexError({ code: "invalid_wall" });
  }
  const color = input.color.toUpperCase();
  const selected = await Promise.all(
    input.items.map(async (item) => {
      const save = await requireOwnedSave(ctx, owner, item.saveLocalId);
      if (item.photoLocalId) {
        await ownedAlbumPhoto(ctx, save, item.photoLocalId);
      }
      return { ...item, save };
    }),
  );
  const wall = await ctx.db
    .query("walls")
    .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
    .unique();
  const previous = await activeWallItems(ctx, wall);
  const placements = await Promise.all(
    selected.map(async (item) => ({
      ...item,
      existing:
        previous.find((old) => old.placementId === item.placementId)
        ?? (wall
          ? await ctx.db
              .query("wallItems")
              .withIndex("by_wall_placement", (q) => q.eq("wallId", wall._id).eq("placementId", item.placementId))
              .unique()
          : null),
    })),
  );
  // Moderation takes a placement down for good; a stale draft that still holds it publishes without it.
  const published = placements.filter((item) => !item.existing?.removal);
  const unchanged =
    color === (wall?.color ?? DEFAULT_WALL_COLOR)
    && input.pattern === wall?.pattern
    && previous.length === published.length
    && published.every((item) =>
      previous.some(
        (old) =>
          old.placementId === item.placementId
          && old.saveId === item.save._id
          && old.photoLocalId === item.photoLocalId
          && sameLayout(old.layout, item.layout),
      ),
    );
  if (!unchanged && input.revision !== (wall?.layoutRevision ?? 0)) {
    throw new ConvexError({ code: "conflict" });
  }
  const wallId =
    wall?._id
    ?? (await ctx.db.insert("walls", {
      profileId: profile._id,
      color,
      pattern: input.pattern,
      layoutRevision: 0,
    }));
  if (unchanged) return "unchanged" as const;
  const selectedIds = new Set(published.map((item) => item.placementId));
  for (const item of previous) {
    if (!selectedIds.has(item.placementId)) {
      await ctx.db.patch("wallItems", item._id, { active: false });
    }
  }
  for (const item of published) {
    const { existing } = item;
    if (existing && existing.saveId !== item.save._id) {
      throw new ConvexError({ code: "invalid_wall" });
    }
    if (existing) {
      await ctx.db.patch("wallItems", existing._id, {
        photoLocalId: item.photoLocalId,
        layout: item.layout,
        active: true,
      });
    } else {
      await ctx.db.insert("wallItems", {
        wallId,
        profileId: profile._id,
        saveId: item.save._id,
        saveLocalId: item.saveLocalId,
        placementId: item.placementId,
        photoLocalId: item.photoLocalId,
        layout: item.layout,
        active: true,
      });
    }
    if (!(await resolveDisplayAsset(ctx, item.save)) && (await contributionSource(ctx, item.save))) {
      await ctx.scheduler.runAfter(0, internal.displayMediaPrepare.prepare, {
        saveId: item.save._id,
      });
    }
  }
  await ctx.db.patch("walls", wallId, {
    color,
    pattern: input.pattern,
    layoutRevision: (wall?.layoutRevision ?? 0) + 1,
  });
  await refreshPublishedWallCount(ctx, { _id: wallId, profileId: profile._id });
  return "updated" as const;
}
