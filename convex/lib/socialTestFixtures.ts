import type { VisitVisibility } from "../../shared/journal/contracts";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { Harness } from "../test.helpers";
import { fileStorage } from "./fileStorage";
import { canonicalPair } from "./friendships";
import { findPublication } from "./publicationAccess";
import { seedContribution, seedDevice, seedJournalVisit, seedMuseum, seedSave, seedScan } from "./testFactories";

export type SocialUser = Awaited<ReturnType<typeof seedDevice>> & {
  accountId: Id<"accounts">;
  profileId: Id<"profiles">;
};
let users = 0;
// Sequential default names keep random hex out of usernames, where the profanity filter reads it as leetspeak.
export async function socialUser(t: Harness, name = `user${++users}`): Promise<SocialUser> {
  const device = await seedDevice(t);
  const accountId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("accounts", {
      provider: "apple",
      providerUserId: name,
    });
    await ctx.db.patch("devices", device.deviceId, { accountId: id });
    return id;
  });
  const profile = await device.as.action(api.profiles.create, {
    username: `u_${name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]/g, "_")
      .slice(0, 20)}`,
    name,
  });
  return {
    ...device,
    accountId,
    profileId: profile.profileId,
    scope: `account:${accountId}:0`,
  };
}
/** Only the rows of a signed-in person, for tests that seed hundreds of them in one transaction. */
export async function seedProfile(
  ctx: MutationCtx,
  username: string,
  leaderboardVisibility: Doc<"profiles">["leaderboardVisibility"] = "global",
) {
  const accountId = await ctx.db.insert("accounts", { provider: "apple", providerUserId: username });
  const profileId = await ctx.db.insert("profiles", {
    accountId,
    username,
    name: "Reader",
    searchText: username,
    active: true,
    publishedWallCount: 0,
    leaderboardVisibility,
    updatedAt: 1,
  });
  return { accountId, profileId };
}
export function seedFriendship(ctx: MutationCtx, requesterId: Id<"profiles">, profileId: Id<"profiles">) {
  const [firstProfileId, secondProfileId] = canonicalPair(requesterId, profileId);
  return ctx.db.insert("friendships", {
    firstProfileId,
    secondProfileId,
    requesterId,
    state: "accepted",
    revision: 2,
    updatedAt: 1,
  });
}
/** A post's row, for tests that need many posts at once or one in a state publishing never leaves. */
export function seedPublication(
  ctx: MutationCtx,
  fields: Pick<Doc<"sharedVisits">, "profileId" | "visitId" | "visitLocalId">
    & Partial<Omit<Doc<"sharedVisits">, "_id" | "_creationTime">>,
) {
  return ctx.db.insert("sharedVisits", {
    postId: crypto.randomUUID(),
    audience: "public",
    status: "active",
    visitedOn: "2026-09-01",
    reflection: "",
    publishedAt: 1,
    updatedAt: 1,
    publicationRevision: 1,
    ...fields,
  });
}
type ClaimPhase = Doc<"journalClaims">["phase"];
/** Links a device to an account with its journal claim still at `phase`. */
export async function startClaim(t: Harness, deviceId: Id<"devices">, accountId: Id<"accounts">, phase: ClaimPhase) {
  await t.run(async (ctx) => {
    await ctx.db.patch("devices", deviceId, { accountId });
    await ctx.db.insert("journalClaims", { deviceId, accountId, phase });
  });
}
export async function socialVisit(
  t: Harness,
  user: Awaited<ReturnType<typeof socialUser>>,
  count = 2,
  visitedOn = "2026-09-01",
) {
  return t.run(async (ctx) => {
    const owner = { kind: "account" as const, accountId: user.accountId };
    const venueId = await seedMuseum(ctx);
    const visitId = await seedJournalVisit(ctx, user.deviceId, venueId, {
      owner,
      visitedOn,
      reflection: "",
    });
    const visit = (await ctx.db.get("visits", visitId))!;
    const saves = [];
    for (let i = 0; i < count; i++) {
      const localId = crypto.randomUUID();
      const id = await seedSave(ctx, user.deviceId, {
        owner,
        localId,
        visitId,
        visitLocalId: visit.localId,
        venueId,
        savedAt: i,
        snapshot: { title: `Work ${i}`, artist: "Artist", institution: "Test Museum" },
        changeVersion: i + 2,
      });
      saves.push({ id, localId });
    }
    return {
      visit,
      journalInput: { localId: visit.localId, venueId, visitedOn, timeZone: visit.timeZone },
      saves,
      selection: {
        audience: "public" as const,
        visitLocalId: visit.localId,
        saveLocalIds: saves.map((s) => s.localId),
        reflection: "",
        revision: 0,
        color: "#CDD0CA",
        pattern: "stripe" as const,
        companionIds: [] as Id<"profiles">[],
      },
    };
  });
}
/** Where the app reads and uploads an album photo's private bytes. */
export const albumPhotoPath = (scope: string, photo: { localId: string; savedLocalId: string }) =>
  `/collection-photo?scope=${encodeURIComponent(scope)}&localId=${photo.savedLocalId}&photoId=${photo.localId}&kind=photo`;
export const uploadAlbumPhoto = (
  user: Pick<SocialUser, "as" | "scope">,
  photo: { localId: string; savedLocalId: string },
) =>
  user.as.fetch(albumPhotoPath(user.scope, photo), {
    method: "POST",
    body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    headers: { "Content-Type": "image/jpeg" },
  });
export async function publishedVisit(t: Harness, author: SocialUser) {
  const { selection } = await socialVisit(t, author);
  return (await author.as.action(api.sharedVisits.publish, selection)).postId!;
}
/** The stored post, whatever its visibility; reading it fails when there is none. */
export const publicationOf = (t: Harness, postId: string) =>
  t.run(async (ctx) => (await findPublication(ctx, postId))!);
/** Saves the visit again through the journal with a new visibility, as a device does, and returns the owner's publication state. */
export async function setVisitVisibility(
  t: Harness,
  user: Pick<SocialUser, "as" | "scope">,
  visitId: Id<"visits">,
  visibility: VisitVisibility,
) {
  const { localId, venueId, visitedOn, timeZone, reflection, startedAt, endedAt } = (await t.run((ctx) =>
    ctx.db.get("visits", visitId),
  ))!;
  await user.as.mutation(api.visits.upsertJournal, {
    scope: user.scope,
    visit: {
      visibility,
      localId,
      venueId,
      visitedOn,
      timeZone,
      reflection,
      startedAt,
      endedAt,
    },
  });
  return user.as.query(api.sharedVisits.getState, { visitLocalId: localId });
}
export async function befriend(a: SocialUser, b: SocialUser): Promise<void> {
  const state = await a.as.query(api.friendships.getState, {
    profileId: b.profileId,
  });
  const requested = await a.as.mutation(api.friendships.request, {
    profileId: b.profileId,
    revision: state.revision,
  });
  await b.as.mutation(api.friendships.accept, {
    profileId: a.profileId,
    revision: requested.revision,
  });
}
export async function socialDerivative(t: Harness, user: SocialUser, saveId: Id<"collections">) {
  return t.run(async (ctx) => {
    const save = (await ctx.db.get("collections", saveId))!;
    const scanId = await seedScan(ctx, {
      deviceId: user.deviceId,
      venueId: save.venueId,
    });
    const sourceStorageId = await fileStorage.store(ctx, new Blob(["source crop"], { type: "image/jpeg" }));
    const contributionId = await seedContribution(ctx, {
      deviceId: user.deviceId,
      scanId,
      venueId: save.venueId!,
      cropStorageId: sourceStorageId,
    });
    await ctx.db.patch("collections", saveId, { scanId });
    const storageId = await fileStorage.store(ctx, new Blob(["derivative bytes"], { type: "image/jpeg" }));
    const provenance = {
      kind: "contribution" as const,
      contributionId,
      sourceStorageId,
    };
    const id = await ctx.db.insert("mediaAssets", {
      saveId,
      storageId,
      provenance,
      source: {
        kind: "derivative",
        rights: "contributor_consent",
        width: 128,
        height: 256,
      },
    });
    return { id, storageId, provenance, contributionId, sourceStorageId };
  });
}
