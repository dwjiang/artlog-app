import model from "../../shared/model/model-version.json";
import { encodeOrbFeatures, type OrbFeatures } from "../../shared/orb/features";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { insertEmbedding, requireEmbedding } from "../scanEmbeddings";
import type { Harness, SignedIn } from "../test.helpers";
import { patchArtworkContent, readArtworkContent, type ArtworkContentFields } from "./artworkContent";
import { fileStorage } from "./fileStorage";
import { registerMuseumObject } from "./museumWorkIdentity";
import { patchContributionState } from "./objectContributionState";
import { newObjectCounters } from "./objectCounters";
import { readObjectDetails, patchObjectDetails, type ObjectDetailsFields } from "./objectDetails";
import { storeOrb } from "./orbStorage";
import { evidenceDeviceIds, loadProposalEvidence } from "./proposalEvidence";
import { insertArchivedVector, packVector, readVector, vectorHash } from "./vectorStore";
import { searchRecordId } from "./vectorSyncQueue";

type TestCtx = MutationCtx & Pick<ActionCtx, "storage">;

export function testVector(similarity = 1): number[] {
  const vector = Array<number>(model.embeddingDim).fill(0);
  vector[0] = similarity;
  vector[1] = Math.sqrt(1 - similarity * similarity);
  return vector;
}

export async function seedVector(
  ctx: MutationCtx,
  {
    vector,
    archiveId,
    ...fields
  }: Omit<Doc<"vectors">, "_id" | "_creationTime" | "contentHash" | "archiveId"> & {
    vector: number[];
    archiveId?: Id<"files">;
  },
) {
  return insertArchivedVector(ctx, {
    ...fields,
    archiveId: archiveId ?? (await fileStorage.store(ctx, packVector(vector))),
    contentHash: await vectorHash(vector),
  });
}

export async function seedEmbedding(ctx: MutationCtx, { vector, expiresAt }: { vector: number[]; expiresAt?: number }) {
  const archiveId = await fileStorage.store(ctx, packVector(vector));
  return insertEmbedding(ctx, { archiveId, contentHash: await vectorHash(vector) }, expiresAt);
}

export async function readTestEmbedding(ctx: MutationCtx, id: Id<"scanEmbeddings"> | undefined) {
  return readVector(ctx, await requireEmbedding(ctx, id));
}

/** A phone's rejection of `rejectedObjectId` for a stored scan, on a copy of the scan's vector unless one is given. */
export async function seedFeedback(
  ctx: MutationCtx,
  overrides: Partial<Omit<Doc<"feedback">, "_id" | "_creationTime">> & {
    scanId: Id<"scans">;
    rejectedObjectId: Id<"objects">;
    vector?: number[];
  },
): Promise<Id<"feedback">> {
  const { vector, embeddingId, ...fields } = overrides;
  const scan = (await ctx.db.get("scans", fields.scanId))!;
  return ctx.db.insert("feedback", {
    deviceId: scan.deviceId,
    venueId: scan.venueId,
    modelVersion: scan.modelVersion,
    embeddingId:
      embeddingId ?? (await seedEmbedding(ctx, { vector: vector ?? (await readTestEmbedding(ctx, scan.embeddingId)) })),
    score: 0.8,
    margin: 0.1,
    orbInliers: 20,
    probability: 0.9,
    calibratorVersion: "lr-v1",
    venueMismatch: false,
    penaltyAdded: 0,
    resolution: { kind: "unresolved" },
    ...fields,
  });
}

export async function seedDevice(t: Harness): Promise<SignedIn & { deviceId: Id<"devices">; scope: string }> {
  const userId = await t.run((ctx) => ctx.db.insert("users", { isAnonymous: true }));
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    }),
  );
  const user = {
    userId,
    as: t.withIdentity({ subject: `${userId}|${sessionId}` }),
  };
  const deviceId = await t.run((ctx) =>
    ctx.db.insert("devices", {
      authUserId: user.userId,
      firstSeenAt: Date.now(),
      trustWeight: 0.5,
      banned: false,
      platform: "simulator",
      attestCounter: 0,
      scopeRevision: 0,
    }),
  );
  return { ...user, deviceId, scope: `device:${deviceId}:0` };
}

/** Links a device to the Apple account whose sign-in it has just proved, leaving its journal unclaimed. */
export async function linkAppleAccount(t: Harness, device: Awaited<ReturnType<typeof seedDevice>>, sub: string) {
  await t.run((ctx) =>
    ctx.db.patch("devices", device.deviceId, {
      accountLinkProof: { provider: "apple", sub, expiresAt: Date.now() + 10000 },
    }),
  );
  const { nonce } = await device.as.mutation(api.devices.createChallenge, { purpose: "assert" });
  return device.as.mutation(api.accounts.linkAccount, {
    provider: "apple",
    providerUserId: sub,
    nonce,
    assertionBase64: "",
  });
}

/** A device signed in to its own Apple account, which has no profile yet. */
export async function linkedAccount(t: Harness, sub: string) {
  const device = await seedDevice(t);
  const accountId = await linkAppleAccount(t, device, sub);
  const { scope } = await device.as.query(api.accounts.me, {});
  while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {
    /* Finish the fixture's claim. */
  }
  return { ...device, accountId, scope };
}

export async function seedMuseum(
  ctx: MutationCtx,
  overrides: Partial<Omit<Doc<"museums">, "_id" | "_creationTime">> = {},
): Promise<Id<"museums">> {
  return ctx.db.insert("museums", {
    key: crypto.randomUUID(),
    name: "Test Museum",
    lat: 0,
    lng: 0,
    seedSource: "manual",
    region: "US",
    optOut: false,
    contributionRevision: 0,
    ...overrides,
  });
}

/** Only the registry row of an opt-out; the museum's own `optOut` flag stays off. */
export function seedOptOut(ctx: MutationCtx, venueId: Id<"museums">) {
  return ctx.db.insert("optOuts", {
    target: { kind: "venue", venueId },
    requester: "museum",
    receivedAt: Date.now(),
  });
}

export async function seedArtworkWithObject(
  ctx: TestCtx,
  options: {
    vector?: number[];
    modelVersion?: string;
    descriptors?: OrbFeatures;
    placement?: Omit<Doc<"placements">, "_id" | "_creationTime" | "objectId" | "identityStatus">;
    artworkContent?: ArtworkContentFields;
    objectDetails?: ObjectDetailsFields;
    artwork?: Partial<Omit<Doc<"artworks">, "_id" | "_creationTime">>;
    object?: Partial<Omit<Doc<"objects">, "_id" | "_creationTime" | "artworkId">>;
  } = {},
) {
  const key = crypto.randomUUID();
  const artworkId = await ctx.db.insert("artworks", {
    identityStatus: "established" as const,
    key,
    title: "Water Lilies",
    artist: "Claude Monet",
    date: "1916",
    rightsStatus: "public_domain",
    multiplicity: "unique",
    enrichGeneration: 0,
    ...options.artwork,
  });
  const objectId = await ctx.db.insert("objects", {
    identityStatus: "established" as const,
    key,
    artworkId,
    ownerId: options.placement?.venueId,
    source: "corpus",
    sourceId: key,
    ...newObjectCounters,
    reverted: false,
    ...options.object,
  });
  if (options.object?.source === "user") await patchContributionState(ctx, objectId, {});
  if (options.artworkContent) await patchArtworkContent(ctx, { _id: artworkId }, options.artworkContent);
  await patchObjectDetails(
    ctx,
    { _id: objectId },
    {
      medium: "Oil on canvas",
      thumbnailUrl: "https://museum.example/work.jpg",
      ...options.objectDetails,
    },
  );
  await registerMuseumObject(ctx, {
    artworkId,
    ownerId: options.placement?.venueId,
    ...options.object,
    pageUrl: options.objectDetails?.pageUrl,
  });
  const vectorId = await seedVector(ctx, {
    partition: JSON.stringify([options.modelVersion ?? model.modelVersion, "established"]),
    objectId,
    modelVersion: options.modelVersion ?? model.modelVersion,
    source: "corpus",
    vector: options.vector ?? testVector(),
  });
  if (options.descriptors) {
    const encoded = encodeOrbFeatures(options.descriptors);
    await patchObjectDetails(
      ctx,
      { _id: objectId },
      {
        orb: {
          ...(await storeOrb(ctx, encoded.descriptors, encoded.keypoints)),
          inputSize: model.inputSize,
          extractedFrom: options.objectDetails?.imageRef ?? "synthetic fixture",
        },
      },
    );
  }
  if (options.placement) {
    await ctx.db.insert("placements", {
      identityStatus: options.object?.identityStatus ?? "established",
      objectId,
      ...options.placement,
    });
  }
  const row = (await ctx.db.get("vectors", vectorId))!;
  return { artworkId, objectId, vectorId, recordId: searchRecordId(row) };
}

/** An artwork row merged with its research and prose. */
export async function readArtwork(t: Harness, artworkId: Id<"artworks">) {
  return t.run(async (ctx) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork) return null;
    const { _id, _creationTime, ...content } = (await readArtworkContent(ctx, artwork)) ?? {};
    return { ...artwork, ...content };
  });
}

/** The stored segments of one spoken guide; ninety seconds of speech stream as about 45 of them. */
export async function seedSpeechSegments(ctx: MutationCtx): Promise<Id<"files">[]> {
  const ids: Id<"files">[] = [];
  for (let i = 0; i < 45; i++) {
    ids.push(
      await ctx.db.insert("files", {
        contentType: "audio/mpeg",
        size: 1,
        state: "ready",
        refCount: 0,
        ownerPhoto: false,
        contributionCrop: false,
        publicDownload: true,
        deleteAttempts: 0,
      }),
    );
  }
  return ids;
}

export async function seedScan(
  ctx: MutationCtx,
  overrides: Partial<Omit<Doc<"scans">, "_id" | "_creationTime">> & {
    deviceId: Id<"devices">;
    vector?: number[];
  },
): Promise<Id<"scans">> {
  const now = Date.now();
  const { vector = testVector(), embeddingId, ...fields } = overrides;
  return ctx.db.insert("scans", {
    localId: crypto.randomUUID(),
    generation: 0,
    modelVersion: model.modelVersion,
    embeddingId: embeddingId ?? (await seedEmbedding(ctx, { vector })),
    capturedAt: now,
    status: "identified",
    outcome: "miss",
    calibratorVersion: "lr-v1",
    updatedAt: now,
    ...fields,
  });
}

export async function seedContribution(
  ctx: TestCtx,
  overrides: Partial<Omit<Doc<"contributions">, "_id" | "_creationTime">> & {
    deviceId: Id<"devices">;
    venueId: Id<"museums">;
    vector?: number[];
    descriptors?: ArrayBuffer;
    keypoints?: ArrayBuffer;
  },
): Promise<Id<"contributions">> {
  const {
    descriptors = new ArrayBuffer((overrides.keypointCount ?? 0) * 32),
    keypoints = new ArrayBuffer((overrides.keypointCount ?? 0) * 16),
    vector = testVector(),
    embeddingId,
    ...fields
  } = overrides;
  const orb = await storeOrb(ctx, descriptors, keypoints);
  return ctx.db.insert("contributions", {
    embeddingId: embeddingId ?? (await seedEmbedding(ctx, { vector })),
    modelVersion: model.modelVersion,
    orbStorageId: orb.storageId,
    orbSha256: orb.sha256,
    keypointCount: 0,
    evidence: ["wikidata"],
    status: "tentative",
    fields: {
      title: { value: "Water Lilies", edited: false, evidence: "wikidata" },
      artist: { value: "Claude Monet", edited: false, evidence: "wikidata" },
    },
    ...fields,
  });
}

export async function seedJournalVisit(
  ctx: MutationCtx,
  deviceId: Id<"devices">,
  venueId: Id<"museums">,
  overrides: Partial<Omit<Doc<"visits">, "_id" | "_creationTime">> = {},
) {
  return ctx.db.insert("visits", {
    owner: { kind: "device", deviceId },
    localId: crypto.randomUUID(),
    visibility: "public",
    venueId,
    venueName: "Test Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
    updatedAt: 1,
    updatedBy: deviceId,
    changeVersion: 1,
    ...overrides,
  });
}

export function seedSave(
  ctx: MutationCtx,
  deviceId: Id<"devices">,
  overrides: Partial<Omit<Doc<"collections">, "_id" | "_creationTime">> = {},
) {
  return ctx.db.insert("collections", {
    owner: { kind: "device", deviceId },
    localId: crypto.randomUUID(),
    snapshot: { title: "Work", artist: "" },
    savedAt: 1,
    updatedAt: 1,
    updatedBy: deviceId,
    changeVersion: 1,
    ...overrides,
  });
}

export function seedAlbumPhoto(
  ctx: MutationCtx,
  save: Pick<Doc<"collections">, "_id" | "owner" | "localId">,
  overrides: Partial<Omit<Doc<"artworkPhotos">, "_id" | "_creationTime">> = {},
) {
  return ctx.db.insert("artworkPhotos", {
    owner: save.owner,
    saveId: save._id,
    savedLocalId: save.localId,
    localId: crypto.randomUUID(),
    kind: "full",
    capturedAt: 1,
    updatedAt: 1,
    changeVersion: 1,
    ...overrides,
  });
}

// A proposal with the scans and devices its evidence links currently name, in link order.
export async function proposalWithEvidence(ctx: MutationCtx, proposal: Doc<"placementProposals">) {
  const links = await loadProposalEvidence(ctx, proposal._id);
  return { ...proposal, scanIds: links.map((link) => link.scanId), deviceIds: evidenceDeviceIds(links) };
}

export async function readyFiles(t: Harness) {
  const files = await t.run((ctx) => ctx.db.query("files").collect());
  return files.filter((file) => file.state === "ready");
}

export async function readSpend(t: Harness) {
  const rows = await t.run((ctx) => ctx.db.query("dailySpend").collect());
  if (rows.length === 0) return undefined;
  return rows.reduce(
    (sum, row) => ({
      tokenFactoryCalls: sum.tokenFactoryCalls + row.tokenFactoryCalls,
      tavilyCredits: sum.tavilyCredits + row.tavilyCredits,
    }),
    { tokenFactoryCalls: 0, tavilyCredits: 0 },
  );
}

export async function readTestOrb(ctx: MutationCtx, objectId: Id<"objects">) {
  const object = await ctx.db.get("objects", objectId);
  return object ? ((await readObjectDetails(ctx, object))?.orb ?? null) : null;
}
