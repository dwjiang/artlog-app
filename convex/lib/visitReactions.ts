import type { Triggers } from "convex-helpers/server/triggers";
import type { Infer } from "convex/values";

import type { mention } from "../../shared/social/contracts";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { blockedEitherWay } from "./friendships";
import { activeProfile } from "./ownership";

export function engagement(ctx: QueryCtx, publicationId: Id<"sharedVisits">) {
  return ctx.db
    .query("visitEngagement")
    .withIndex("by_publication", (q) => q.eq("publicationId", publicationId))
    .unique();
}

async function changeEngagement(
  ctx: MutationCtx,
  publicationId: Id<"sharedVisits">,
  field: "likeCount" | "commentCount",
  delta: number,
) {
  const current = await engagement(ctx, publicationId);
  if (current) {
    await ctx.db.patch("visitEngagement", current._id, {
      [field]: Math.max(0, current[field] + delta),
    });
  } else if (delta > 0) {
    await ctx.db.insert("visitEngagement", {
      publicationId,
      likeCount: 0,
      commentCount: 0,
      [field]: delta,
    });
  }
}

export function findVisitLike(ctx: QueryCtx, publicationId: Id<"sharedVisits">, profileId: Id<"profiles">) {
  return ctx.db
    .query("visitLikes")
    .withIndex("by_publication_profile", (q) => q.eq("publicationId", publicationId).eq("profileId", profileId))
    .unique();
}

export async function insertVisitLike(ctx: MutationCtx, publicationId: Id<"sharedVisits">, profileId: Id<"profiles">) {
  await ctx.db.insert("visitLikes", { publicationId, profileId });
  await changeEngagement(ctx, publicationId, "likeCount", 1);
}

export async function deleteVisitLike(ctx: MutationCtx, like: Doc<"visitLikes">) {
  await ctx.db.delete("visitLikes", like._id);
  await changeEngagement(ctx, like.publicationId, "likeCount", -1);
}

export async function insertVisitComment(
  ctx: MutationCtx,
  {
    mentions,
    ...comment
  }: {
    publicationId: Id<"sharedVisits">;
    profileId: Id<"profiles">;
    body: string;
    requestId: string;
    mentions: Infer<typeof mention>[];
  },
) {
  const id = await ctx.db.insert("visitComments", { ...comment, ...(mentions.length > 0 ? { mentions } : {}) });
  await changeEngagement(ctx, comment.publicationId, "commentCount", 1);
  return id;
}

export async function deleteVisitComment(ctx: MutationCtx, comment: Doc<"visitComments">) {
  await ctx.db.delete("visitComments", comment._id);
  await changeEngagement(ctx, comment.publicationId, "commentCount", -1);
}

export function commentLikeCount(ctx: QueryCtx, commentId: Id<"visitComments">) {
  return ctx.db
    .query("commentLikeCounts")
    .withIndex("by_comment", (q) => q.eq("commentId", commentId))
    .unique();
}

async function changeCommentLikes(ctx: MutationCtx, commentId: Id<"visitComments">, delta: number) {
  const current = await commentLikeCount(ctx, commentId);
  if (current) {
    await ctx.db.patch("commentLikeCounts", current._id, { likeCount: Math.max(0, current.likeCount + delta) });
  } else if (delta > 0) {
    await ctx.db.insert("commentLikeCounts", { commentId, likeCount: delta });
  }
}

export async function insertCommentLike(ctx: MutationCtx, commentId: Id<"visitComments">, profileId: Id<"profiles">) {
  await ctx.db.insert("commentLikes", { commentId, profileId });
  await changeCommentLikes(ctx, commentId, 1);
}

export async function deleteCommentLike(ctx: MutationCtx, like: Doc<"commentLikes">) {
  await ctx.db.delete("commentLikes", like._id);
  await changeCommentLikes(ctx, like.commentId, -1);
}

// Keep comment deletion bounded even when an account purge deletes many heavily liked comments.
export function registerCommentLikeCleanup(triggers: Triggers<DataModel>) {
  triggers.register("visitComments", async (ctx, { id, operation }) => {
    if (operation !== "delete") return;
    const like = await ctx.db
      .query("commentLikes")
      .withIndex("by_comment_profile", (q) => q.eq("commentId", id))
      .first();
    if (like) await ctx.scheduler.runAfter(0, internal.visitReactions.purgeCommentLikes, { commentId: id });
    const count = await commentLikeCount(ctx, id);
    if (count) await ctx.db.delete("commentLikeCounts", count._id);
  });
}

// The visit's author is checked alongside the viewer so a block also hides the participant from everyone else reading that visit.
export async function visibleParticipant(
  ctx: QueryCtx,
  profileId: Id<"profiles">,
  others: (Id<"profiles"> | undefined)[],
) {
  const profile = await activeProfile(ctx, profileId);
  if (!profile) return null;
  for (const other of new Set(others)) {
    if (!other || other === profileId) continue;
    if (await blockedEitherWay(ctx, profileId, other)) return null;
  }
  return profile;
}
