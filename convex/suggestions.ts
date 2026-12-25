import { ConvexError, type Infer, v } from "convex/values";

import { inCommon, suggestion, type suggestionReason } from "../shared/social/contracts";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { mutation } from "./functions";
import { acceptedRelationships, relationshipSnapshot } from "./lib/friendships";
import { activeProfile, requireProfile } from "./lib/ownership";
import { projectProfile } from "./lib/projections";
import { readablePublication, requirePublicWallItem } from "./lib/publicationAccess";
import { activeWallItems, publicWallProjection } from "./lib/publicWall";
import { limitKey } from "./lib/rateLimits";
import { isReviewFriend } from "./lib/reviewFriend";
import { findDismissal } from "./lib/suggestionDismissals";

// Every signal reads a bounded sample, so one read stays near a few thousand documents however large the graph grows.
const SAMPLE = {
  friends: 25,
  friendEdges: 50,
  saves: 30,
  saversPerArtwork: 10,
  visits: 20,
  visitorsPerVenue: 10,
  posts: 10,
  likesPerPost: 20,
  candidates: 200,
};
const SHOWN = { suggestions: 20, mutualFriends: 2, commonArtworks: 6, commonMuseums: 3 };

type Evidence = {
  mutual: Id<"profiles">[];
  artworks: Doc<"wallItems">[];
  museums: Map<Id<"museums">, string>;
  liked?: string;
};
const otherSide = (edge: Doc<"friendships">, id: Id<"profiles">) =>
  edge.firstProfileId === id ? edge.secondProfileId : edge.firstProfileId;
// Mutual friends outrank shared artworks, then shared museums, then a like; within a kind, more evidence ranks higher.
function rank({ mutual, artworks, museums }: Evidence): [number, number] {
  if (mutual.length > 0) return [0, mutual.length];
  if (artworks.length > 0) return [1, artworks.length];
  if (museums.size > 0) return [2, museums.size];
  return [3, 1];
}

// Ties rank by who was found first, so each signal is read side by side and then added in one fixed order.
async function gatherEvidence(
  ctx: QueryCtx,
  viewer: Doc<"profiles">,
  accountId: Id<"accounts">,
  friends: Doc<"profiles">[],
) {
  const [mutuals, savers, visitors, likers] = await Promise.all([
    friendsOfFriends(ctx, friends),
    saversOfTheSame(ctx, accountId),
    visitorsToTheSame(ctx, viewer, accountId),
    likersOfPosts(ctx, viewer),
  ]);
  const evidence = new Map<Id<"profiles">, Evidence>();
  const about = (id: Id<"profiles">) => {
    let entry = evidence.get(id);
    if (!entry) {
      entry = { mutual: [], artworks: [], museums: new Map() };
      evidence.set(id, entry);
    }
    return entry;
  };
  for (const { id, friend } of mutuals) about(id).mutual.push(friend);
  for (const item of savers) about(item.profileId).artworks.push(item);
  for (const { id, venueId, venueName } of visitors) about(id).museums.set(venueId, venueName);
  for (const { id, venueName } of likers) about(id).liked ??= venueName;
  return evidence;
}

/**
 * The viewer's friendships, or at least `atMost` of them when there are that many. A friendship outlasts moderation
 * removing the friend, so only friends the viewer can still see count.
 */
async function friendsOf(ctx: QueryCtx, viewer: Doc<"profiles">, atMost?: number) {
  const accepted = await acceptedRelationships(ctx, viewer._id, atMost);
  const sampled = await Promise.all(
    accepted.slice(0, SAMPLE.friends).map((edge) => activeProfile(ctx, otherSide(edge, viewer._id))),
  );
  const friends = sampled.filter((friend) => friend !== null);
  return { accepted, friends, friendCount: accepted.length - (sampled.length - friends.length) };
}

async function friendsOfFriends(ctx: QueryCtx, friends: Doc<"profiles">[]) {
  const found = await Promise.all(
    friends.map(async (profile) => {
      if (await isReviewFriend(ctx, profile)) return [];
      const friend = profile._id;
      const [first, second] = await Promise.all([
        ctx.db
          .query("friendships")
          .withIndex("by_first_state", (q) => q.eq("firstProfileId", friend).eq("state", "accepted"))
          .take(SAMPLE.friendEdges),
        ctx.db
          .query("friendships")
          .withIndex("by_second_state", (q) => q.eq("secondProfileId", friend).eq("state", "accepted"))
          .take(SAMPLE.friendEdges),
      ]);
      return [...first, ...second].map((theirs) => ({ id: otherSide(theirs, friend), friend }));
    }),
  );
  return found.flat();
}

async function saversOfTheSame(ctx: QueryCtx, accountId: Id<"accounts">) {
  const saves = await ctx.db
    .query("collections")
    .withIndex("by_owner_savedAt", (q) => q.eq("owner", { kind: "account", accountId }).eq("deletedAt", undefined))
    .order("desc")
    .take(SAMPLE.saves);
  const artworkIds = new Set(saves.flatMap((save) => (save.artworkId ? [save.artworkId] : [])));
  const found = await Promise.all(
    [...artworkIds].map(async (artworkId) => {
      const theirs = await ctx.db
        .query("collections")
        .withIndex("by_artwork_deletedAt", (q) => q.eq("artworkId", artworkId).eq("deletedAt", undefined))
        .take(SAMPLE.saversPerArtwork);
      return Promise.all(
        theirs.map(async (save) => {
          if (save.owner.kind !== "account" || save.owner.accountId === accountId) return [];
          const item = await ctx.db
            .query("wallItems")
            .withIndex("by_save_active", (q) => q.eq("saveId", save._id).eq("active", true))
            .first();
          return item && (await publicItem(ctx, item)) ? [item] : [];
        }),
      );
    }),
  );
  return found.flat(2);
}

async function visitorsToTheSame(ctx: QueryCtx, viewer: Doc<"profiles">, accountId: Id<"accounts">) {
  const visits = await ctx.db
    .query("visits")
    .withIndex("by_owner_history", (q) => q.eq("owner", { kind: "account", accountId }))
    .order("desc")
    .take(SAMPLE.visits);
  const venues = new Map(
    visits.filter((visit) => visit.deletedAt === undefined).map((visit) => [visit.venueId, visit.venueName]),
  );
  const found = await Promise.all(
    [...venues].map(async ([venueId, venueName]) => {
      const others = await ctx.db
        .query("visits")
        .withIndex("by_venue_history", (q) => q.eq("venueId", venueId))
        .order("desc")
        .take(SAMPLE.visitorsPerVenue);
      return Promise.all(
        others.map(async (visit) => {
          if (visit.owner.kind !== "account" || visit.owner.accountId === accountId) return [];
          const publication = await ctx.db
            .query("sharedVisits")
            .withIndex("by_visitId", (q) => q.eq("visitId", visit._id))
            .first();
          const access = publication && (await readablePublication(ctx, publication, viewer._id));
          return access ? [{ id: access.profile._id, venueId, venueName }] : [];
        }),
      );
    }),
  );
  return found.flat(2);
}

async function likersOfPosts(ctx: QueryCtx, viewer: Doc<"profiles">) {
  const posts = await ctx.db
    .query("sharedVisits")
    .withIndex("by_profile_status_history", (q) => q.eq("profileId", viewer._id).eq("status", "active"))
    .order("desc")
    .take(SAMPLE.posts);
  const found = await Promise.all(
    posts.map(async (post) => {
      const likes = await ctx.db
        .query("visitLikes")
        .withIndex("by_publication", (q) => q.eq("publicationId", post._id))
        .take(SAMPLE.likesPerPost);
      const visit = likes.length > 0 ? await ctx.db.get("visits", post.visitId) : null;
      return visit ? likes.map((like) => ({ id: like.profileId, venueName: visit.venueName })) : [];
    }),
  );
  return found.flat();
}

async function publicItem(ctx: QueryCtx, item: Doc<"wallItems">) {
  try {
    await requirePublicWallItem(ctx, item._id);
    return true;
  } catch (error) {
    if (error instanceof ConvexError && error.data.code === "not_found") return false;
    throw error;
  }
}

async function describe(ctx: QueryCtx, evidence: Evidence): Promise<Infer<typeof suggestionReason> | null> {
  if (evidence.mutual.length > 0) {
    const friends = [];
    for (const id of evidence.mutual) {
      if (friends.length === SHOWN.mutualFriends) break;
      const friend = await activeProfile(ctx, id);
      if (friend) friends.push(await projectProfile(ctx, friend));
    }
    if (friends.length > 0) return { kind: "mutual", count: evidence.mutual.length, friends };
  }
  for (const item of evidence.artworks) {
    const current = await publicWallProjection(ctx, item);
    if (current) return { kind: "artwork", artwork: { itemId: item._id, artwork: current.projection.artwork } };
  }
  const [venueName] = evidence.museums.values();
  if (venueName) return { kind: "museum", venueName };
  if (evidence.liked) return { kind: "liked", venueName: evidence.liked };
  return null;
}

/**
 * People the viewer may know, best evidence first. A viewer with `fewerThan` friends or more gets only a count of at
 * least that many, so the answer neither reads their journal nor changes with it.
 */
export const list = query({
  args: { fewerThan: v.optional(v.number()) },
  returns: v.object({ friendCount: v.number(), people: v.array(suggestion) }),
  handler: async (ctx, { fewerThan }) => {
    const { profile: viewer, accountId } = await requireProfile(ctx);
    let known = await friendsOf(ctx, viewer, fewerThan);
    if (fewerThan !== undefined && known.accepted.length >= fewerThan) {
      // Removed friends can fill a short read, so only a full one shows that few friends are left.
      if (known.friendCount < fewerThan) known = await friendsOf(ctx, viewer);
      if (known.friendCount >= fewerThan) return { friendCount: known.friendCount, people: [] };
    }
    const { accepted, friends, friendCount } = known;
    const excluded = new Set([viewer._id, ...accepted.map((edge) => otherSide(edge, viewer._id))]);
    const evidence = await gatherEvidence(ctx, viewer, accountId, friends);
    const ranked = [...evidence]
      .filter(([id]) => !excluded.has(id))
      .map(([id, entry]) => ({ id, entry, rank: rank(entry) }))
      .sort((a, b) => a.rank[0] - b.rank[0] || b.rank[1] - a.rank[1])
      .slice(0, SAMPLE.candidates);
    const people: Infer<typeof suggestion>[] = [];
    // Each round reads only as many people as are still missing, so no one is read whom the list could not use.
    while (ranked.length > 0 && people.length < SHOWN.suggestions) {
      const next = ranked.splice(0, SHOWN.suggestions - people.length);
      people.push(...(await Promise.all(next.map(({ id, entry }) => suggest(ctx, viewer, id, entry)))).flat());
    }
    return { friendCount, people };
  },
});

/** The person as a suggestion, or none when they are dismissed, blocked, gone, or already a friend or asked. */
async function suggest(
  ctx: QueryCtx,
  viewer: Doc<"profiles">,
  id: Id<"profiles">,
  evidence: Evidence,
): Promise<Infer<typeof suggestion>[]> {
  if (await findDismissal(ctx, viewer._id, id)) return [];
  const [person, snapshot] = await Promise.all([activeProfile(ctx, id), relationshipSnapshot(ctx, viewer._id, id)]);
  const { edge, block, reverseBlock, state } = snapshot;
  if (
    !person
    || (await isReviewFriend(ctx, person))
    || block?.active
    || reverseBlock?.active
    || edge?.state === "accepted"
    || (edge?.state === "pending" && (edge.requesterId !== viewer._id || edge.suggestionExpiresAt === undefined))
  ) {
    return [];
  }
  const reason = await describe(ctx, evidence);
  return reason ? [{ profile: { ...(await projectProfile(ctx, person)), relationship: state }, reason }] : [];
}

export const inCommonWith = query({
  args: { profileId: v.id("profiles") },
  returns: inCommon,
  handler: async (ctx, { profileId }) => {
    const { profile: viewer, accountId } = await requireProfile(ctx);
    const none = { artworks: [], museums: [] };
    if (profileId === viewer._id || !(await activeProfile(ctx, profileId))) return none;
    const { block, reverseBlock } = await relationshipSnapshot(ctx, viewer._id, profileId);
    if (block?.active || reverseBlock?.active) return none;
    const owner = { kind: "account" as const, accountId };

    const wall = await ctx.db
      .query("walls")
      .withIndex("by_profileId", (q) => q.eq("profileId", profileId))
      .unique();
    const artworks = [];
    const seenArtworks = new Set<Id<"artworks">>();
    for (const item of await activeWallItems(ctx, wall)) {
      if (artworks.length === SHOWN.commonArtworks) break;
      const artworkId = (await ctx.db.get("collections", item.saveId))?.artworkId;
      if (!artworkId || seenArtworks.has(artworkId)) continue;
      seenArtworks.add(artworkId);
      const mine = await ctx.db
        .query("collections")
        .withIndex("by_owner_artwork_savedAt", (q) =>
          q.eq("owner", owner).eq("artworkId", artworkId).eq("deletedAt", undefined),
        )
        .first();
      const current = mine && (await publicWallProjection(ctx, item));
      if (current) artworks.push({ itemId: item._id, artwork: current.projection.artwork });
    }

    const posts = await ctx.db
      .query("sharedVisits")
      .withIndex("by_profile_status_history", (q) => q.eq("profileId", profileId).eq("status", "active"))
      .order("desc")
      .take(SAMPLE.visits);
    const museums = [];
    const seenVenues = new Set<Id<"museums">>();
    for (const post of posts) {
      if (museums.length === SHOWN.commonMuseums) break;
      const access = await readablePublication(ctx, post, viewer._id);
      const venueId = access?.visit.venueId;
      if (!access || !venueId || seenVenues.has(venueId)) continue;
      seenVenues.add(venueId);
      let mine = false;
      for await (const visit of ctx.db
        .query("visits")
        .withIndex("by_owner_venue_history", (q) => q.eq("owner", owner).eq("venueId", venueId))) {
        if (visit.deletedAt === undefined) {
          mine = true;
          break;
        }
      }
      if (!mine) continue;
      const city = (await ctx.db.get("museums", venueId))?.city;
      museums.push({ venueId, name: access.visit.venueName, ...(city ? { city } : {}) });
    }
    return { artworks, museums };
  },
});

export const dismiss = mutation({
  args: { profileId: v.id("profiles"), scope: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { profileId, scope }) => {
    const { profile, accountId } = await requireProfile(ctx, scope);
    if (profileId === profile._id) throw new ConvexError({ code: "invalid_relationship" });
    if (await findDismissal(ctx, profile._id, profileId)) return null;
    await limitKey(ctx, "relationshipChange", accountId);
    await ctx.db.insert("suggestionDismissals", { profileId: profile._id, dismissedId: profileId });
    return null;
  },
});

export const restore = mutation({
  args: { profileId: v.id("profiles"), scope: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { profileId, scope }) => {
    const { profile } = await requireProfile(ctx, scope);
    const row = await findDismissal(ctx, profile._id, profileId);
    if (row) await ctx.db.delete("suggestionDismissals", row._id);
    return null;
  },
});
