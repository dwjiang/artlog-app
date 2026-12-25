import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { VisitVisibility } from "../shared/journal/contracts";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { befriend, type SocialUser, socialUser } from "./lib/socialTestFixtures";
import { seedArtworkWithObject, seedDevice, seedMuseum } from "./lib/testFactories";
import { harness, type Harness } from "./test.helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function artwork(t: Harness, title: string) {
  return t.run(async (ctx) => (await seedArtworkWithObject(ctx, { artwork: { title } })).artworkId);
}
async function save(t: Harness, user: SocialUser, artworkId: Id<"artworks">, title: string, visit?: VisitRef) {
  const localId = crypto.randomUUID();
  await t.run((ctx) =>
    ctx.db.insert("collections", {
      owner: { kind: "account", accountId: user.accountId },
      localId,
      artworkId,
      ...(visit ? { visitId: visit.id, visitLocalId: visit.localId, venueId: visit.venueId } : {}),
      savedAt: Date.now(),
      snapshot: { title, artist: "Claude Monet" },
      updatedAt: 1,
      updatedBy: user.deviceId,
      changeVersion: 1,
    }),
  );
  return localId;
}
async function hang(user: SocialUser, saveLocalIds: string[]) {
  const wall = await user.as.query(api.walls.getMine, {});
  return user.as.mutation(api.walls.setLayout, {
    scope: user.scope,
    revision: wall.revision,
    color: "#45524B",
    items: saveLocalIds.map((saveLocalId, layer) => ({
      placementId: crypto.randomUUID(),
      saveLocalId,
      layout: { x: 0, y: 0, width: 0.3, layer, frame: "oak" as const },
    })),
  });
}
type VisitRef = { id: Id<"visits">; localId: string; venueId: Id<"museums">; visibility: VisitVisibility };
async function visitAt(
  t: Harness,
  user: SocialUser,
  venueId: Id<"museums">,
  visibility: VisitVisibility = "public",
  visitedOn = "2026-09-20",
) {
  const localId = crypto.randomUUID();
  const id = await t.run(async (ctx) =>
    ctx.db.insert("visits", {
      owner: { kind: "account", accountId: user.accountId },
      localId,
      visibility,
      venueId,
      venueName: (await ctx.db.get("museums", venueId))!.name,
      visitedOn,
      timeZone: "UTC",
      updatedAt: 1,
      updatedBy: user.deviceId,
      changeVersion: 1,
    }),
  );
  return { id, localId, venueId, visibility };
}
async function share(t: Harness, user: SocialUser, visit: VisitRef) {
  const saveLocalId = await save(t, user, await artwork(t, "Nighthawks"), "Nighthawks", visit);
  const state = await user.as.action(api.sharedVisits.publish, {
    audience: visit.visibility,
    visitLocalId: visit.localId,
    saveLocalIds: [saveLocalId],
    reflection: "",
    revision: 0,
    color: "#CDD0CA",
    companionIds: [],
  });
  return state.postId!;
}
const suggested = async (user: SocialUser) => (await user.as.query(api.suggestions.list, {})).people;
const names = async (user: SocialUser) => (await suggested(user)).map((person) => person.profile.name);

it("ranks friends of friends first, names up to two of the mutual friends and leaves removed ones out", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const [theo, sam, hana] = [await socialUser(t, "Theo"), await socialUser(t, "Sam"), await socialUser(t, "Hana")];
  const ida = await socialUser(t, "Ida");
  const maya = await socialUser(t, "Maya");
  const omar = await socialUser(t, "Omar");
  for (const friend of [theo, sam, hana, ida]) await befriend(viewer, friend);
  for (const friend of [theo, sam, hana]) await befriend(maya, friend);
  for (const friend of [hana, ida]) await befriend(omar, friend);

  const result = await viewer.as.query(api.suggestions.list, {});
  expect(result.friendCount).toBe(4);
  expect(result.people.map((person) => person.profile.name)).toEqual(["Maya", "Omar"]);
  expect(result.people[0]).toMatchObject({
    profile: { profileId: maya.profileId, relationship: { state: "none" } },
    reason: { kind: "mutual", count: 3 },
  });
  const [first] = result.people;
  expect(first.reason.kind === "mutual" && first.reason.friends).toHaveLength(2);
  const omarsReason = { kind: "mutual", count: 2, friends: [{ name: "Hana" }, { name: "Ida" }] };
  expect(result.people[1].reason).toMatchObject(omarsReason);

  expect(await viewer.as.query(api.suggestions.list, { fewerThan: 5 })).toEqual(result);
  expect(await viewer.as.query(api.suggestions.list, { fewerThan: 4 })).toEqual({ friendCount: 4, people: [] });

  for (const { profileId } of [theo, sam]) {
    const { reportId } = await hana.as.mutation(api.reports.submit, {
      target: { kind: "profile", profileId },
      reason: "harassment",
    });
    await t.mutation(internal.review.decideReport, {
      reportId,
      operator: "op",
      decision: "remove",
      reason: "Confirmed",
    });
  }
  const remaining = await viewer.as.query(api.suggestions.list, {});
  expect(remaining).toMatchObject({
    friendCount: 2,
    people: [
      { profile: { name: "Omar" }, reason: omarsReason },
      { profile: { name: "Maya" }, reason: { kind: "mutual", count: 1, friends: [{ name: "Hana" }] } },
    ],
  });
  expect(await viewer.as.query(api.suggestions.list, { fewerThan: 3 })).toEqual(remaining);
  expect(await viewer.as.query(api.suggestions.list, { fewerThan: 2 })).toEqual({ friendCount: 2, people: [] });
});

it("matches a saved artwork only once the other person hangs it on their public wall", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const priya = await socialUser(t, "Priya");
  const lilies = await artwork(t, "Water Lilies");
  await save(t, viewer, lilies, "Water Lilies");
  const theirs = await save(t, priya, lilies, "Water Lilies");
  await save(t, priya, await artwork(t, "Sunflowers"), "Sunflowers");
  expect(await suggested(viewer)).toEqual([]);

  const wall = await hang(priya, [theirs]);
  expect(await suggested(viewer)).toMatchObject([
    {
      profile: { profileId: priya.profileId },
      reason: { kind: "artwork", artwork: { itemId: wall.items[0].itemId, artwork: { title: "Water Lilies" } } },
    },
  ]);

  const jonah = await socialUser(t, "Jonah");
  await hang(jonah, [await save(t, jonah, lilies, "Water Lilies")]);
  const venueId = await t.run((ctx) => seedMuseum(ctx));
  await visitAt(t, viewer, venueId);
  await share(t, jonah, await visitAt(t, jonah, venueId));
  // Both share one artwork: the person found first through it leads, even if the other shares a museum too.
  expect(await names(viewer)).toEqual(["Priya", "Jonah"]);
});

it("matches a museum only through a visit the viewer may read", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const jonah = await socialUser(t, "Jonah");
  const venueId = await t.run((ctx) => seedMuseum(ctx, { name: "Art Institute of Chicago" }));
  await visitAt(t, viewer, venueId);
  await share(t, jonah, await visitAt(t, jonah, venueId, "friends"));
  await visitAt(t, jonah, venueId);
  expect(await suggested(viewer)).toEqual([]);

  await share(t, jonah, await visitAt(t, jonah, venueId));
  expect(await suggested(viewer)).toMatchObject([
    { profile: { profileId: jonah.profileId }, reason: { kind: "museum", venueName: "Art Institute of Chicago" } },
  ]);
});

it("keeps dismissed likers within a 250-query budget and rechecks access when restored", async () => {
  const t = harness({ transactionLimits: { databaseQueries: 250 } });
  const viewer = await socialUser(t, "viewer");
  const elena = await socialUser(t, "Elena");
  const publications: Doc<"sharedVisits">[] = [];
  for (const [index, name] of ["The Frick", "MoMA", "The Met"].entries()) {
    const venueId = await t.run((ctx) => seedMuseum(ctx, { name }));
    const postId = await share(t, viewer, await visitAt(t, viewer, venueId, "public", `2026-09-${18 + index}`));
    const publication = await t.run((ctx) =>
      ctx.db
        .query("sharedVisits")
        .withIndex("by_postId", (q) => q.eq("postId", postId))
        .unique(),
    );
    publications.push(publication!);
  }
  for (const { postId } of publications) {
    await elena.as.mutation(api.visitReactions.setLike, { postId, liked: true });
  }
  const expected = await suggested(viewer);
  expect(expected).toMatchObject([
    { profile: { profileId: elena.profileId }, reason: { kind: "liked", venueName: "The Met" } },
  ]);

  for (let index = 1; index < 60; index++) {
    await t.run(async (ctx) => {
      const accountId = await ctx.db.insert("accounts", { provider: "apple", providerUserId: `liker-${index}` });
      const profileId = await ctx.db.insert("profiles", {
        accountId,
        name: `Liker ${index}`,
        username: `liker_${index}`,
        searchText: `liker ${index}`,
        active: true,
        publishedWallCount: 0,
        leaderboardVisibility: "off",
        updatedAt: 1,
      });
      await ctx.db.insert("visitLikes", { publicationId: publications[Math.floor(index / 20)]._id, profileId });
      await ctx.db.insert("suggestionDismissals", { profileId: viewer.profileId, dismissedId: profileId });
    });
  }
  await viewer.as.mutation(api.suggestions.dismiss, { profileId: elena.profileId });
  expect(await suggested(viewer)).toEqual([]);
  await viewer.as.mutation(api.suggestions.restore, { profileId: elena.profileId });
  expect(await suggested(viewer)).toEqual(expected);

  for (const [blocker, blocked] of [
    [viewer, elena],
    [elena, viewer],
  ]) {
    await viewer.as.mutation(api.suggestions.dismiss, { profileId: elena.profileId });
    const block = await blocker.as.mutation(api.friendships.block, {
      scope: blocker.scope,
      profileId: blocked.profileId,
    });
    await viewer.as.mutation(api.suggestions.restore, { profileId: elena.profileId });
    expect(await suggested(viewer)).toEqual([]);
    await blocker.as.mutation(api.friendships.unblock, {
      scope: blocker.scope,
      profileId: blocked.profileId,
      blockRevision: block.blockRevision,
    });
    expect(await names(viewer)).toEqual(["Elena"]);
  }

  await t.run(async (ctx) => {
    for (const { _id } of await ctx.db.query("suggestionDismissals").collect()) {
      await ctx.db.delete("suggestionDismissals", _id);
    }
  });
  const twenty = await suggested(viewer);
  expect(twenty).toHaveLength(20);
  await viewer.as.mutation(api.suggestions.dismiss, { profileId: twenty[0].profile.profileId });
  const next = await suggested(viewer);
  expect(next).toHaveLength(20);
  expect(next.slice(0, 19)).toEqual(twenty.slice(1));
});

it("rejects a delayed dismissal or Undo from a different account scope", async () => {
  const t = harness();
  const previous = await socialUser(t, "previous");
  const viewer = await socialUser(t, "viewer");
  const { profileId } = await socialUser(t, "other");
  const stale = { profileId, scope: previous.scope };
  const changed = { data: { code: "sync_scope_changed" } };
  await expect(viewer.as.mutation(api.suggestions.dismiss, stale)).rejects.toMatchObject(changed);
  await viewer.as.mutation(api.suggestions.dismiss, { profileId, scope: viewer.scope });
  await expect(viewer.as.mutation(api.suggestions.restore, stale)).rejects.toMatchObject(changed);
  await viewer.as.mutation(api.suggestions.restore, { profileId, scope: viewer.scope });
});

it("leaves out friends, incoming and day-old requests, blocks and dismissals, and restores a dismissal", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const theo = await socialUser(t, "Theo");
  const people = [];
  for (const name of ["Ana", "Ben", "Cy", "Di", "Ed"]) {
    const person = await socialUser(t, name);
    await befriend(theo, person);
    people.push(person);
  }
  await befriend(viewer, theo);
  const [ana, ben, cy, di, ed] = people;
  await befriend(viewer, ana);
  await viewer.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
  await cy.as.mutation(api.friendships.request, { profileId: viewer.profileId, revision: 0 });
  await di.as.mutation(api.friendships.block, { scope: di.scope, profileId: viewer.profileId });
  expect(await suggested(viewer)).toMatchObject([
    { profile: { name: "Ben", relationship: { state: "pending", requesterId: viewer.profileId } } },
    { profile: { name: "Ed", relationship: { state: "none" } } },
  ]);
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  await t.finishInProgressScheduledFunctions();
  expect(await names(viewer)).toEqual(["Ed"]);

  await viewer.as.mutation(api.suggestions.dismiss, { profileId: ed.profileId });
  await viewer.as.mutation(api.suggestions.dismiss, { profileId: ed.profileId });
  expect(await names(viewer)).toEqual([]);
  await viewer.as.mutation(api.suggestions.restore, { profileId: ed.profileId });
  expect(await names(viewer)).toEqual(["Ed"]);
  await expect(viewer.as.mutation(api.suggestions.dismiss, { profileId: viewer.profileId })).rejects.toMatchObject({
    data: { code: "invalid_relationship" },
  });
});

it.each(["forward", "reverse"] as const)(
  "honors %s blocks behind more historical records than one read allows",
  async (direction) => {
    const t = harness({ transactionLimits: { documentsRead: 200 } });
    const viewer = await socialUser(t, "viewer");
    const mutual = await socialUser(t, "mutual");
    await befriend(viewer, mutual);
    for (let start = 0; start < 210; start += 10) {
      await t.run(async (ctx) => {
        for (let i = start; i < start + 10; i++) {
          const accountId = await ctx.db.insert("accounts", { provider: "apple", providerUserId: `history-${i}` });
          const profileId = await ctx.db.insert("profiles", {
            accountId,
            name: "Historical profile",
            username: `history_${i}`,
            searchText: "historical profile",
            active: true,
            publishedWallCount: 0,
            leaderboardVisibility: "global",
            updatedAt: 1,
          });
          await ctx.db.insert("blocks", {
            blockerId: direction === "forward" ? viewer.profileId : profileId,
            blockedId: direction === "forward" ? profileId : viewer.profileId,
            active: false,
            revision: 2,
          });
        }
      });
    }
    const other = await socialUser(t, "other");
    await befriend(other, mutual);
    const [blocker, blocked] = direction === "forward" ? [viewer, other] : [other, viewer];
    await blocker.as.mutation(api.friendships.block, { scope: blocker.scope, profileId: blocked.profileId });
    expect(await names(viewer)).toEqual([]);
  },
);

it("does not let an old expiry hide a newer outgoing request", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const mutual = await socialUser(t, "mutual");
  const other = await socialUser(t, "other");
  await befriend(viewer, mutual);
  await befriend(other, mutual);
  await viewer.as.mutation(api.friendships.request, { profileId: other.profileId, revision: 0 });
  await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
  await viewer.as.mutation(api.friendships.cancel, { profileId: other.profileId, revision: 1 });
  await viewer.as.mutation(api.friendships.request, { profileId: other.profileId, revision: 2 });
  await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
  await t.finishInProgressScheduledFunctions();
  expect(await names(viewer)).toEqual(["other"]);
  await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
  await t.finishInProgressScheduledFunctions();
  expect(await names(viewer)).toEqual([]);
  expect(await viewer.as.query(api.friendships.getState, { profileId: other.profileId })).toMatchObject({
    state: "pending",
    revision: 3,
  });
});

it("requires a profile", async () => {
  const t = harness();
  const guest = await seedDevice(t);
  const other = await socialUser(t);
  await expect(t.query(api.suggestions.list, {})).rejects.toMatchObject({ data: { code: "unauthenticated" } });
  await expect(guest.as.query(api.suggestions.list, {})).rejects.toMatchObject({
    data: { code: "sign_in_required" },
  });
  await expect(guest.as.query(api.suggestions.inCommonWith, { profileId: other.profileId })).rejects.toMatchObject({
    data: { code: "sign_in_required" },
  });
  for (const operation of [api.suggestions.dismiss, api.suggestions.restore]) {
    await expect(t.mutation(operation, { profileId: other.profileId })).rejects.toMatchObject({
      data: { code: "unauthenticated" },
    });
    await expect(guest.as.mutation(operation, { profileId: other.profileId })).rejects.toMatchObject({
      data: { code: "sign_in_required" },
    });
  }
});

it("lists public-wall artworks and readable museums in common, and nothing across a block", async () => {
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const priya = await socialUser(t, "Priya");
  const lilies = await artwork(t, "Water Lilies");
  const stars = await artwork(t, "The Starry Night");
  await save(t, viewer, lilies, "Water Lilies");
  await save(t, viewer, stars, "The Starry Night");
  const wall = await hang(priya, [
    await save(t, priya, lilies, "Water Lilies"),
    await save(t, priya, await artwork(t, "Sunflowers"), "Sunflowers"),
  ]);
  await save(t, priya, stars, "The Starry Night");
  const shared = await t.run((ctx) => seedMuseum(ctx, { name: "MoMA", city: "New York" }));
  const elsewhere = await t.run((ctx) => seedMuseum(ctx, { name: "Tate" }));
  await visitAt(t, viewer, shared);
  await share(t, priya, await visitAt(t, priya, shared));
  await share(t, priya, await visitAt(t, priya, elsewhere));

  expect(await viewer.as.query(api.suggestions.inCommonWith, { profileId: priya.profileId })).toMatchObject({
    artworks: [{ itemId: wall.items[0].itemId, artwork: { title: "Water Lilies" } }],
    museums: [{ venueId: shared, name: "MoMA", city: "New York" }],
  });
  await priya.as.mutation(api.friendships.block, { scope: priya.scope, profileId: viewer.profileId });
  expect(await viewer.as.query(api.suggestions.inCommonWith, { profileId: priya.profileId })).toEqual({
    artworks: [],
    museums: [],
  });
});

it("purges dismissals in both directions when an account is deleted", async () => {
  vi.useFakeTimers();
  const t = harness();
  const viewer = await socialUser(t, "viewer");
  const other = await socialUser(t, "other");
  await viewer.as.mutation(api.suggestions.dismiss, { profileId: other.profileId });
  await other.as.mutation(api.suggestions.dismiss, { profileId: viewer.profileId });
  await viewer.as.mutation(api.accounts.deleteAccount, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.query("suggestionDismissals").collect())).toEqual([]);
  vi.useRealTimers();
});
