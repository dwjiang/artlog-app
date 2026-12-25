import type { JournalOwner } from "../../shared/journal/contracts";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { findProfile } from "./ownership";
import { deleteCommentLike, deleteVisitComment, deleteVisitLike, engagement } from "./visitReactions";

const BATCH = 50;

async function drain<T>(
  query: { take: (count: number) => Promise<T[]> },
  remove: (row: T) => Promise<unknown>,
): Promise<boolean> {
  const rows = await query.take(BATCH);
  for (const row of rows) await remove(row);
  return rows.length > 0;
}

export async function purgeSocialBatch(ctx: MutationCtx, accountId: Id<"accounts">): Promise<boolean> {
  if (
    await drain(
      ctx.db.query("leaderboardScores").withIndex("by_account_metric", (q) => q.eq("accountId", accountId)),
      (row) => ctx.db.delete("leaderboardScores", row._id),
    )
  ) {
    return true;
  }
  if (await clearAttributionBatch(ctx, { kind: "account", accountId })) return true;
  const profile = await findProfile(ctx, accountId);
  if (!profile) return false;
  if (
    (await drain(
      ctx.db.query("visitLikes").withIndex("by_profile", (q) => q.eq("profileId", profile._id)),
      (row) => deleteVisitLike(ctx, row),
    ))
    || (await drain(
      ctx.db.query("commentLikes").withIndex("by_profile", (q) => q.eq("profileId", profile._id)),
      (row) => deleteCommentLike(ctx, row),
    ))
    || (await drain(
      ctx.db.query("visitComments").withIndex("by_profile_request", (q) => q.eq("profileId", profile._id)),
      (row) => deleteVisitComment(ctx, row),
    ))
  ) {
    return true;
  }
  const publication = await ctx.db
    .query("sharedVisits")
    .withIndex("by_profile_visit", (q) => q.eq("profileId", profile._id))
    .first();
  if (publication) {
    const reactions = await ctx.db
      .query("visitLikes")
      .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
      .take(BATCH);
    const discussion = await ctx.db
      .query("visitComments")
      .withIndex("by_publication", (q) => q.eq("publicationId", publication._id))
      .take(BATCH);
    for (const reaction of reactions) await ctx.db.delete("visitLikes", reaction._id);
    for (const comment of discussion) await ctx.db.delete("visitComments", comment._id);
    if (reactions.length === BATCH || discussion.length === BATCH) return true;
    const items = await ctx.db
      .query("sharedVisitItems")
      .withIndex("by_publication_position", (q) => q.eq("publicationId", publication._id))
      .take(BATCH);
    for (const item of items) await ctx.db.delete("sharedVisitItems", item._id);
    if (items.length < BATCH) {
      const counts = await engagement(ctx, publication._id);
      if (counts) await ctx.db.delete("visitEngagement", counts._id);
      await ctx.db.delete("sharedVisits", publication._id);
    }
    return true;
  }
  const wall = await ctx.db
    .query("walls")
    .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
    .first();
  if (wall) {
    const items = await ctx.db
      .query("wallItems")
      .withIndex("by_wall_active", (q) => q.eq("wallId", wall._id))
      .take(BATCH);
    for (const item of items) await ctx.db.delete("wallItems", item._id);
    if (items.length < BATCH) await ctx.db.delete("walls", wall._id);
    return true;
  }
  if (
    (await drain(
      ctx.db.query("friendships").withIndex("by_first_state", (q) => q.eq("firstProfileId", profile._id)),
      (row) => ctx.db.delete("friendships", row._id),
    ))
    || (await drain(
      ctx.db.query("friendships").withIndex("by_second_state", (q) => q.eq("secondProfileId", profile._id)),
      (row) => ctx.db.delete("friendships", row._id),
    ))
    || (await drain(
      ctx.db.query("blocks").withIndex("by_pair", (q) => q.eq("blockerId", profile._id)),
      (row) => ctx.db.delete("blocks", row._id),
    ))
    || (await drain(
      ctx.db.query("blocks").withIndex("by_blockedId", (q) => q.eq("blockedId", profile._id)),
      (row) => ctx.db.delete("blocks", row._id),
    ))
    || (await drain(
      ctx.db.query("notifications").withIndex("by_recipient", (q) => q.eq("recipientId", profile._id)),
      (row) => ctx.db.delete("notifications", row._id),
    ))
    || (await drain(
      ctx.db.query("notifications").withIndex("by_actor_recipient_event", (q) => q.eq("actorId", profile._id)),
      (row) => ctx.db.delete("notifications", row._id),
    ))
  ) {
    return true;
  }
  const read = await ctx.db
    .query("notificationReads")
    .withIndex("by_profileId", (q) => q.eq("profileId", profile._id))
    .unique();
  if (read) await ctx.db.delete("notificationReads", read._id);
  if (
    (await drain(
      ctx.db.query("suggestionDismissals").withIndex("by_profile_dismissed", (q) => q.eq("profileId", profile._id)),
      (row) => ctx.db.delete("suggestionDismissals", row._id),
    ))
    || (await drain(
      ctx.db.query("suggestionDismissals").withIndex("by_dismissedId", (q) => q.eq("dismissedId", profile._id)),
      (row) => ctx.db.delete("suggestionDismissals", row._id),
    ))
  ) {
    return true;
  }
  await ctx.db.delete("profiles", profile._id);
  return true;
}
// Reports and feedback stay for review without saying who sent them.
export async function clearAttributionBatch(ctx: MutationCtx, owner: JournalOwner): Promise<boolean> {
  const reports = await ctx.db
    .query("reports")
    .withIndex("by_reporter_target_status", (q) => q.eq("reporter", owner))
    .take(BATCH);
  if (reports.length > 0) {
    for (const report of reports) {
      await ctx.db.patch("reports", report._id, { reporter: undefined });
    }
    return true;
  }
  const feedback = await ctx.db
    .query("appFeedback")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(BATCH);
  for (const row of feedback) {
    await ctx.db.patch("appFeedback", row._id, { owner: undefined });
  }
  return feedback.length > 0;
}

// True when a full batch was removed and more rows may remain.
export async function purgeSaveMediaBatch(ctx: MutationCtx, saveId: Id<"collections">): Promise<boolean> {
  const photos = await ctx.db
    .query("artworkPhotos")
    .withIndex("by_save_deletedAt", (q) => q.eq("saveId", saveId))
    .take(BATCH);
  const encounters = await ctx.db
    .query("artworkEncounters")
    .withIndex("by_save_visit", (q) => q.eq("saveId", saveId))
    .take(BATCH);
  for (const photo of photos) await ctx.db.delete("artworkPhotos", photo._id);
  for (const encounter of encounters) await ctx.db.delete("artworkEncounters", encounter._id);
  if (photos.length === BATCH || encounters.length === BATCH) return true;
  const assets = await ctx.db
    .query("mediaAssets")
    .withIndex("by_save_kind", (q) => q.eq("saveId", saveId))
    .take(BATCH);
  for (const asset of assets) await ctx.db.delete("mediaAssets", asset._id);
  return assets.length === BATCH;
}
