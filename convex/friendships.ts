import { ConvexError, v } from "convex/values";

import { pageArgs, pagination } from "../shared/journal/contracts";
import { isRevision, LIMITS } from "../shared/journal/limits";
import { publicProfile, relationship as state } from "../shared/social/contracts";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, query, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./functions";
import { acceptedRelationships, canonicalPair, checkRevision, relationshipSnapshot } from "./lib/friendships";
import { withErrorReporting } from "./lib/observability";
import { activeProfile, requireProfile } from "./lib/ownership";
import { projectProfile } from "./lib/projections";
import { limitKey } from "./lib/rateLimits";
import { findOpenReport, profileEvidence } from "./lib/reports";
import { isReviewFriend } from "./lib/reviewFriend";

const args = { profileId: v.id("profiles"), revision: v.number() };
const REQUESTED_STAYS_MS = 24 * 60 * 60 * 1000;
// Revocations stay available after the counterpart is removed so a stale edge cannot hold a friend slot.
async function participants(ctx: QueryCtx, profileId: Id<"profiles">, revocation = false, scope?: string) {
  const actor = await requireProfile(ctx);
  if (scope !== undefined && actor.scope !== scope) throw new ConvexError({ code: "sync_scope_changed" });
  if (actor.profile._id === profileId) {
    throw new ConvexError({ code: "invalid_relationship" });
  }
  const other = revocation ? await ctx.db.get("profiles", profileId) : await activeProfile(ctx, profileId);
  if (!other) throw new ConvexError({ code: "not_found" });
  return actor;
}
export const getState = query({
  args: { profileId: v.id("profiles") },
  returns: state,
  handler: async (ctx, { profileId }) => {
    const { profile } = await participants(ctx, profileId);
    return (await relationshipSnapshot(ctx, profile._id, profileId)).state;
  },
});

function transition(operation: "request" | "accept" | "decline" | "cancel" | "remove") {
  return mutation({
    args,
    returns: state,
    handler: async (ctx, { profileId, revision }) => {
      const { profile, accountId } = await participants(
        ctx,
        profileId,
        operation !== "request" && operation !== "accept",
      );
      const snapshot = await relationshipSnapshot(ctx, profile._id, profileId);
      const { edge, block, reverseBlock } = snapshot;
      if (!isRevision(revision)) {
        throw new ConvexError({ code: "invalid_relationship" });
      }
      // Repeating a completed revocation cannot restore access or consume a quota; a pair with no edge has none to undo.
      if (["decline", "cancel", "remove"].includes(operation) && (edge?.state ?? "none") === "none") {
        return snapshot.state;
      }
      checkRevision(revision, edge?.revision ?? 0);
      if (block?.active || reverseBlock?.active) {
        throw new ConvexError({ code: "not_found" });
      }
      let next: "pending" | "accepted" | "none";
      if (operation === "request") {
        if (edge?.state === "pending" && edge.requesterId === profile._id) {
          return snapshot.state;
        }
        if (edge && edge.state !== "none") {
          throw new ConvexError({ code: "invalid_relationship" });
        }
        const other = await ctx.db.get("profiles", profileId);
        next = other && (await isReviewFriend(ctx, other)) ? "accepted" : "pending";
      } else if (operation === "remove") {
        if (edge?.state !== "accepted") {
          throw new ConvexError({ code: "invalid_relationship" });
        }
        next = "none";
      } else {
        if (edge?.state !== "pending" || (operation === "cancel") !== (edge.requesterId === profile._id)) {
          throw new ConvexError({ code: "invalid_relationship" });
        }
        next = operation === "accept" ? "accepted" : "none";
      }
      if (next === "accepted") {
        for (const id of [profile._id, profileId]) {
          if ((await acceptedRelationships(ctx, id)).length >= LIMITS.friends) {
            throw new ConvexError({ code: "friend_limit" });
          }
        }
      }
      await limitKey(ctx, operation === "request" ? "friendRequest" : "relationshipChange", accountId);
      const [firstProfileId, secondProfileId] = canonicalPair(profile._id, profileId);
      const fields = {
        firstProfileId,
        secondProfileId,
        requesterId: operation === "request" ? profile._id : edge!.requesterId,
        state: next,
        suggestionExpiresAt: next === "pending" ? Date.now() + REQUESTED_STAYS_MS : undefined,
        revision: (edge?.revision ?? 0) + 1,
        updatedAt: Date.now(),
      };
      const friendshipId = edge?._id ?? (await ctx.db.insert("friendships", fields));
      if (edge) await ctx.db.patch("friendships", edge._id, fields);
      if (fields.suggestionExpiresAt !== undefined) {
        await ctx.scheduler.runAt(fields.suggestionExpiresAt, internal.friendships.expireSuggestion, {
          friendshipId,
          revision: fields.revision,
        });
      }
      return (await relationshipSnapshot(ctx, profile._id, profileId)).state;
    },
  });
}
export const request = transition("request");
export const accept = transition("accept");
export const decline = transition("decline");
export const cancel = transition("cancel");
export const remove = transition("remove");

const expiryArgs = { friendshipId: v.id("friendships"), revision: v.number() };
export const expireSuggestion = internalAction({
  args: expiryArgs,
  returns: v.null(),
  handler: (ctx, args): Promise<null> =>
    withErrorReporting("friendships.expireSuggestion", () =>
      ctx.runMutation(internal.friendships.clearSuggestionExpiry, args),
    ),
});

export const clearSuggestionExpiry = internalMutation({
  args: expiryArgs,
  returns: v.null(),
  handler: async (ctx, { friendshipId, revision }) => {
    const edge = await ctx.db.get("friendships", friendshipId);
    if (edge?.state === "pending" && edge.revision === revision && edge.suggestionExpiresAt !== undefined) {
      await ctx.db.patch("friendships", friendshipId, { suggestionExpiresAt: undefined });
    }
    return null;
  },
});

export const block = mutation({
  args: { profileId: v.id("profiles"), scope: v.string() },
  returns: state,
  handler: async (ctx, { profileId, scope }) => {
    const { profile, accountId } = await participants(ctx, profileId, true, scope);
    const snapshot = await relationshipSnapshot(ctx, profile._id, profileId);
    if (snapshot.block?.active) return snapshot.state;
    await limitKey(ctx, "relationshipChange", accountId);
    const fields = {
      blockerId: profile._id,
      blockedId: profileId,
      active: true,
      revision: (snapshot.block?.revision ?? 0) + 1,
    };
    if (snapshot.block) await ctx.db.patch("blocks", snapshot.block._id, fields);
    else await ctx.db.insert("blocks", fields);
    const [firstProfileId, secondProfileId] = canonicalPair(profile._id, profileId);
    const edge = {
      firstProfileId,
      secondProfileId,
      requesterId: snapshot.edge?.requesterId ?? profile._id,
      state: "none" as const,
      suggestionExpiresAt: undefined,
      revision: (snapshot.edge?.revision ?? 0) + 1,
      updatedAt: Date.now(),
    };
    if (snapshot.edge) await ctx.db.patch("friendships", snapshot.edge._id, edge);
    else await ctx.db.insert("friendships", edge);
    // App Review expects a block to notify the developer, so it joins the report queue unless one is already open.
    const blocked = await activeProfile(ctx, profileId);
    const reporter = { kind: "account" as const, accountId };
    const target = { kind: "profile" as const, profileId };
    if (blocked && !(await findOpenReport(ctx, reporter, target))) {
      await ctx.db.insert("reports", {
        reporter,
        target,
        reason: "blocked",
        evidence: profileEvidence(blocked),
        status: "open",
      });
    }
    return (await relationshipSnapshot(ctx, profile._id, profileId)).state;
  },
});
export const listBlocked = query({
  args: pageArgs,
  returns: v.object({
    page: v.array(v.object({ ...publicProfile.fields, blockRevision: v.number() })),
    cursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, input) => {
    const { profile } = await requireProfile(ctx);
    const result = await ctx.db
      .query("blocks")
      .withIndex("by_blocker_active", (q) => q.eq("blockerId", profile._id).eq("active", true))
      .order("desc")
      .paginate(pagination(input));
    const page = [];
    for (const block of result.page) {
      const person = await activeProfile(ctx, block.blockedId);
      if (person) page.push({ ...(await projectProfile(ctx, person)), blockRevision: block.revision });
    }
    return { page, cursor: result.isDone ? null : result.continueCursor, isDone: result.isDone };
  },
});
export const unblock = mutation({
  args: { profileId: v.id("profiles"), scope: v.string(), blockRevision: v.number() },
  returns: state,
  handler: async (ctx, { profileId, scope, blockRevision }) => {
    const { profile, accountId } = await participants(ctx, profileId, true, scope);
    const snapshot = await relationshipSnapshot(ctx, profile._id, profileId);
    if (!isRevision(blockRevision)) throw new ConvexError({ code: "invalid_relationship" });
    if (!snapshot.block?.active) return snapshot.state;
    checkRevision(blockRevision, snapshot.block.revision);
    await limitKey(ctx, "relationshipChange", accountId);
    await ctx.db.patch("blocks", snapshot.block._id, {
      active: false,
      revision: snapshot.block.revision + 1,
    });
    return (await relationshipSnapshot(ctx, profile._id, profileId)).state;
  },
});
