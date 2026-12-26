import { expect, it, vi } from "vitest";

import model from "../shared/model/model-version.json";
import { makeSyntheticPair } from "../shared/orb/test-fixtures";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { runPipeline } from "./lib/identifyPipeline";
import { patchObjectDetails } from "./lib/objectDetails";
import { loadOrb } from "./lib/orbStorage";
import { loadCurrentPlacement } from "./lib/placements";
import { r2 } from "./lib/r2";
import {
  proposalWithEvidence,
  readTestOrb,
  seedArtworkWithObject,
  seedDevice,
  seedFeedback,
  seedMuseum,
  seedSave,
  seedScan,
  testVector,
} from "./lib/testFactories";
import { readVector } from "./lib/vectorStore";
import { searchRecordId } from "./lib/vectorSyncQueue";
import { proposePlacementFromScan, reviewPlacement } from "./placements";
import { handlerOf, harness, stubSentry } from "./test.helpers";

const DAY = 86_400_000;
const NOW = Date.parse("2026-09-11T12:00:00Z");
const pair = makeSyntheticPair({ count: 120 });

async function fixture(
  multiplicity: Doc<"artworks">["multiplicity"] = "unique",
  transactionLimits: NonNullable<Parameters<typeof harness>[0]>["transactionLimits"] = true,
) {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const t = harness({ transactionLimits });
  const users = await Promise.all([seedDevice(t), seedDevice(t), seedDevice(t)]);
  const seeded = await t.run(async (ctx) => {
    const home = await seedMuseum(ctx);
    const venueId = await seedMuseum(ctx);
    const work = await seedArtworkWithObject(ctx, {
      descriptors: pair.ref,
      artwork: { multiplicity },
      placement: { venueId: home, source: "feed", onView: true, confidence: 1 },
    });
    const savedId = await seedSave(ctx, users[0].deviceId, {
      localId: "saved",
      savedAt: NOW,
      venueId: home,
      updatedAt: NOW,
      objectId: work.objectId,
      artworkId: work.artworkId,
      snapshot: { title: "My saved title", artist: "My saved artist", institution: "Original venue" },
    });
    return { home, venueId, savedId, ...work };
  });
  const { objectId, artworkId, venueId } = seeded;
  /** Seeds a confident scan of the work, at the proposed venue unless `overrides` names another. */
  const seedMatch = (
    ctx: MutationCtx,
    deviceId: Id<"devices">,
    overrides: Omit<Parameters<typeof seedScan>[1], "deviceId"> = {},
  ) =>
    seedScan(ctx, {
      deviceId,
      venueId,
      outcome: "confident",
      best: { identityStatus: "established", objectId, artworkId, probability: 0.98 },
      ...overrides,
    });
  const submit = async (ctx: MutationCtx, scanId: Id<"scans">) => {
    const scan = (await ctx.db.get("scans", scanId))!;
    await proposePlacementFromScan(ctx, { scan, objectId, deviceId: scan.deviceId });
  };
  const propose = async (deviceIndex: number, now = NOW) => {
    vi.mocked(Date.now).mockReturnValue(now);
    return t.run(async (ctx) => {
      const scanId = await seedMatch(ctx, users[deviceIndex].deviceId, { vector: testVector(1 - deviceIndex / 10) });
      await submit(ctx, scanId);
      return scanId;
    });
  };
  const proposal = () =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("placementProposals").unique();
      return row && (await proposalWithEvidence(ctx, row));
    });
  const ready = async () => {
    await propose(0);
    await propose(1, NOW + DAY);
    return (await proposal())!;
  };
  const review = (proposalId: Id<"placementProposals">, decision: "approve" | "reject" = "approve") =>
    t.action(internal.placements.reviewPlacement, { proposalId, decision, reviewer: "curator" });
  const revertDevice = async (deviceId: Id<"devices">) => {
    await t.mutation(internal.revert.revertDevice, { deviceId, reason: "fraudulent evidence" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  return { t, users, ...seeded, seedMatch, submit, propose, proposal, ready, review, revertDevice };
}

it("excludes a match supported only by another crop from a new copy's indexed evidence", async () => {
  const { t, users, objectId, proposal, seedMatch, submit } = await fixture("multiple");
  await t.run(async (ctx) => {
    await submit(ctx, await seedMatch(ctx, users[0].deviceId, { alternateOnlyObjectIds: [objectId] }));
  });
  expect(await proposal()).toBeNull();
});

it("approves a new copy using its scan archives without external IO", async () => {
  const { t, ready, review } = await fixture("multiple");
  const pending = await ready();
  const archiveIds = await t.run(async (ctx) =>
    Promise.all(
      pending.scanIds.map(async (id) => {
        const scan = (await ctx.db.get("scans", id))!;
        return (await ctx.db.get("scanEmbeddings", scan.embeddingId!))!.archiveId;
      }),
    ),
  );
  await vi.mocked(r2.put).withImplementation(
    async () => {
      throw new Error("Unexpected R2 upload");
    },
    async () => {
      await review(pending._id);
    },
  );
  const vectors = await t.run((ctx) => ctx.db.query("vectors").collect());
  expect(vectors.filter((row) => row.proposalId === pending._id).map((row) => row.archiveId)).toEqual(archiveIds);
});

it("reports unexpected review failures from the action without exposing review details", async () => {
  const { t, ready } = await fixture();
  const pending = await ready();
  const sentry = stubSentry();
  const failure = new Error("private review details");
  await expect(
    t.action(async (ctx) => {
      vi.spyOn(ctx, "runMutation").mockRejectedValueOnce(failure);
      return handlerOf<ActionCtx, typeof internal.placements.reviewPlacement>(reviewPlacement)(ctx, {
        proposalId: pending._id,
        decision: "approve",
        reviewer: "private reviewer",
      });
    }),
  ).rejects.toThrow("private review details");
  expect(sentry).toHaveBeenCalledTimes(1);
  const envelope = String(sentry.mock.calls[0][1]?.body);
  expect(envelope).toContain("placements.reviewPlacement");
  expect(envelope).not.toContain("private review");
  expect(await t.run((ctx) => ctx.db.get("placementProposals", pending._id))).toMatchObject({ status: "pending" });
});

it("needs two devices over at least a day or three distinct devices; elapsed time alone is insufficient", async () => {
  const { t, propose, proposal, users } = await fixture();
  await propose(0);
  await propose(0, NOW + 2 * DAY);
  expect(await proposal()).toMatchObject({
    readyForReview: false,
    deviceIds: [users[0].deviceId],
  });
  await propose(1, NOW + 2 * DAY);
  expect(await proposal()).toMatchObject({
    readyForReview: true,
    firstSeenAt: NOW,
    lastSeenAt: NOW + 2 * DAY,
  });
  expect(await t.run((ctx) => ctx.db.query("placements").collect())).toHaveLength(1);
});

it("does not make two immediate devices ready and accepts a third without a day’s delay", async () => {
  const { propose, proposal } = await fixture();
  await propose(0);
  await propose(1, NOW + DAY - 1);
  expect(await proposal()).toMatchObject({ readyForReview: false });
  await propose(2, NOW + DAY - 1);
  expect(await proposal()).toMatchObject({ readyForReview: true });
});

it("a human may reject evidence that is not ready for review", async () => {
  const { t, propose, proposal, review } = await fixture();
  await propose(0);
  const proposalId = (await proposal())!._id;
  await review(proposalId, "reject");
  expect(await proposal()).toMatchObject({
    status: "rejected",
    readyForReview: false,
    reviewer: "curator",
    reviewedAt: NOW,
  });
  expect(await t.run((ctx) => ctx.db.query("placements").collect())).toHaveLength(1);
});

it("approving a move closes active placements elsewhere and preserves ownership, future windows, and saved snapshots", async () => {
  const { t, ready, objectId, venueId, home, savedId, review } = await fixture();
  const before = await t.run((ctx) => ctx.db.get("collections", savedId));
  const futureId = await t.run((ctx) =>
    ctx.db.insert("placements", {
      identityStatus: "established",
      objectId,
      venueId: home,
      source: "checklist",
      confidence: 0.85,
      onView: true,
      from: NOW + 10 * DAY,
    }),
  );
  const p = await ready();
  await review(p._id);
  const rows = await t.run((ctx) => ctx.db.query("placements").collect());
  expect(rows).toHaveLength(3);
  expect(rows[0].closedAt).toBe(NOW + DAY);
  expect(rows[2]).toMatchObject({
    objectId,
    venueId,
    source: "proposal",
    confidence: 0.7,
    onView: true,
    from: NOW + DAY,
  });
  expect(await t.run((ctx) => ctx.db.get("placements", futureId))).not.toHaveProperty("closedAt");
  expect(await t.run((ctx) => ctx.db.get("objects", objectId))).toMatchObject({
    ownerId: home,
  });
  expect(await t.run((ctx) => ctx.db.get("collections", savedId))).toEqual(before);
  expect(
    await t.query(internal.identify.loadCandidates, {
      recordIds: [searchRecordId((await t.run((ctx) => ctx.db.query("vectors").first()))!)],
      scores: [1],
      now: NOW + DAY,
    }),
  ).toMatchObject([{ placement: { venueId } }]);
});

it("approving a multiple-copy work creates a physical object with its own scan vectors and leaves the original intact", async () => {
  const { t, ready, objectId, artworkId, home, venueId, users, savedId, review } = await fixture("multiple");
  const before = await t.run((ctx) => ctx.db.get("collections", savedId));
  const p = await ready();
  expect(p.kind).toBe("new_object");
  await review(p._id);
  const created = await t.run((ctx) =>
    ctx.db
      .query("objects")
      .withIndex("by_key", (q) => q.eq("key", `user:proposal:${p._id}`))
      .unique(),
  );
  expect(created).toMatchObject({
    artworkId,
    ownerId: venueId,
    source: "user",
    sourceId: p._id,
    reverted: false,
    confirmCount: 0,
    rejectCount: 0,
    calibratorPenalty: 0,
    provenance: {
      contributionIds: [],
      deviceIds: [users[0].deviceId, users[1].deviceId],
    },
  });
  const vectors = await t.run((ctx) =>
    ctx.db
      .query("vectors")
      .withIndex("by_objectId_modelVersion_source", (q) => q.eq("objectId", created!._id))
      .collect(),
  );
  expect(
    await t.run(async (ctx) =>
      Promise.all(
        vectors.map(async (row) => ({
          source: row.source,
          vector: await readVector(ctx, row),
          modelVersion: row.modelVersion,
        })),
      ),
    ),
  ).toEqual([
    {
      source: "user_scan",
      vector: testVector(),
      modelVersion: model.modelVersion,
    },
    {
      source: "user_scan",
      vector: testVector(0.9),
      modelVersion: model.modelVersion,
    },
  ]);
  const candidates = await t.query(internal.identify.loadCandidates, {
    recordIds: [searchRecordId(vectors[0])],
    scores: [0.99],
    now: NOW + DAY,
  });
  const reference = await t.run((ctx) => readTestOrb(ctx, objectId));
  expect(candidates[0].orbStorageId).toBe(reference!.storageId);
  const hydrated = await t.run(async (ctx) =>
    Promise.all(
      candidates.map(async (candidate) => ({
        ...candidate,
        ...(await loadOrb(ctx, candidate.orbStorageId!, candidate.keypointCount!)),
      })),
    ),
  );
  expect(
    runPipeline({
      candidates: hydrated,
      query: pair.query,
      venueId,
      capturedAt: NOW + DAY,
      inputSize: model.inputSize,
    }).decision.outcome,
  ).toBe("confident");
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("placements")
        .withIndex("by_objectId", (q) => q.eq("objectId", objectId))
        .unique(),
    ),
  ).toMatchObject({ venueId: home, source: "feed" });
  expect(await t.run((ctx) => ctx.db.get("collections", savedId))).toEqual(before);
  expect(await t.query(internal.ingest.counts, {})).toMatchObject({
    objects: 1,
    placements: 1,
    vectors: 2,
  });
});

it.each(["row", "file"])("refuses to index a new physical object without its reference %s", async (missing) => {
  const { t, ready, objectId, review } = await fixture("multiple");
  const p = await ready();
  await t.run(async (ctx) => {
    const reference = (await readTestOrb(ctx, objectId))!;
    if (missing === "row") await patchObjectDetails(ctx, { _id: objectId }, { orb: undefined });
    else await ctx.db.patch("files", reference.storageId, { state: "deleting" });
  });
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "reference_descriptors_required" },
  });
  expect(await t.run((ctx) => ctx.db.query("objects").collect())).toHaveLength(1);
});

it("uses recorded scan times for delayed and out-of-order proposal submissions", async () => {
  const { t, propose, proposal, users, seedMatch, submit, review } = await fixture();
  await propose(0);
  const delayed = await t.run((ctx) => seedMatch(ctx, users[1].deviceId, { capturedAt: NOW + 10 * DAY }));
  vi.mocked(Date.now).mockReturnValue(NOW + DAY);
  await t.run((ctx) => submit(ctx, delayed));
  const p = (await proposal())!;
  expect(p).toMatchObject({
    firstSeenAt: NOW,
    lastSeenAt: NOW,
    readyForReview: false,
  });
  // Review recomputes the interval even if the stored summary is wrong.
  await t.run((ctx) => ctx.db.patch("placementProposals", p._id, { firstSeenAt: NOW - DAY, readyForReview: true }));
  await expect(review(p._id)).rejects.toMatchObject({ data: { code: "proposal_not_ready" } });
});

it("retains both ends of the observation window when the older scan arrives last", async () => {
  const { t, propose, proposal, users, seedMatch, submit } = await fixture();
  const older = await t.run((ctx) => seedMatch(ctx, users[0].deviceId));
  await propose(1, NOW + DAY);
  await t.run((ctx) => submit(ctx, older));
  expect(await proposal()).toMatchObject({
    firstSeenAt: NOW,
    lastSeenAt: NOW + DAY,
    readyForReview: true,
  });
});

it("keeps approval within transaction limits however many repeat scans agree", async () => {
  // A tenth of production's limits and of the 2,100 scans that would exceed them if approval read each one.
  const { t, propose, proposal, users, seedMatch, submit, review } = await fixture("multiple", {
    databaseQueries: 410,
    documentsRead: 3_200,
  });
  for (let start = 0; start < 210; start += 10) {
    await t.run(async (ctx) => {
      for (let i = start; i < start + 10; i++) await submit(ctx, await seedMatch(ctx, users[0].deviceId));
    });
  }
  expect((await proposal())!.scanIds.length).toBeLessThanOrEqual(6);
  await propose(1, NOW + DAY);
  const ready = (await proposal())!;
  await propose(2, NOW + 2 * DAY);
  expect(await proposal()).toEqual(ready);
  await review(ready._id);
  expect((await proposal())!.status).toBe("promoted");
});

it.each(["device", "venue"] as const)(
  "reverting an earlier move via $0 preserves a later move and its rollback restores home",
  async (cause) => {
    vi.useFakeTimers();
    const { t, ready, users, objectId, home, seedMatch, submit, review, revertDevice } = await fixture();
    const first = await ready();
    await review(first._id);
    const clean = await Promise.all([seedDevice(t), seedDevice(t), seedDevice(t)]);
    const nextVenue = await t.run((ctx) => seedMuseum(ctx));
    for (const { deviceId } of clean) {
      await t.run(async (ctx) => submit(ctx, await seedMatch(ctx, deviceId, { venueId: nextVenue })));
    }
    const second = (await t.run((ctx) =>
      ctx.db
        .query("placementProposals")
        .withIndex("by_object_venue", (q) => q.eq("objectId", objectId).eq("proposedVenueId", nextVenue))
        .unique(),
    ))!;
    await review(second._id);
    if (cause === "device") {
      await t.mutation(internal.revert.revertDevice, {
        deviceId: users[0].deviceId,
        reason: "fraudulent evidence",
      });
    } else {
      await t.mutation(internal.revert.applyOptOut, {
        venueId: first.proposedVenueId,
        requester: "museum",
      });
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
      venueId: nextVenue,
    });
    await revertDevice(clean[0].deviceId);
    expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
      venueId: home,
    });
  },
);

it.each([{ expiredHome: false }, { expiredHome: true }])(
  "rollback preserves a temporary checklist and the home window (expired: $expiredHome)",
  async ({ expiredHome }) => {
    vi.useFakeTimers();
    const { t, ready, users, objectId, home, savedId, review, revertDevice } = await fixture();
    const saved = await t.run((ctx) => ctx.db.get("collections", savedId));
    const temporaryVenue = await t.run(async (ctx) => {
      const homePlacement = (await ctx.db
        .query("placements")
        .withIndex("by_objectId", (q) => q.eq("objectId", objectId))
        .unique())!;
      await ctx.db.patch("placements", homePlacement._id, {
        to: expiredHome ? NOW + 2 * DAY : undefined,
      });
      return seedMuseum(ctx, {
        key: "temporary-exhibition",
        lat: 37.78,
        lng: -122.4,
      });
    });
    const p = await ready();
    await review(p._id);
    const object = (await t.run((ctx) => ctx.db.get("objects", objectId)))!;
    await t.mutation(internal.checklists.ingestChecklist, {
      venueKey: "temporary-exhibition",
      works: [{ objectKey: object.key }],
      exhibition: {
        title: "Loan",
        from: "2026-09-12",
        to: "2026-09-14",
        sourceUrl: "https://museum.example/checklist",
      },
    });
    await revertDevice(users[0].deviceId);
    const end = Date.parse("2026-09-15T06:59:59.999Z");
    for (const now of [NOW + DAY, end]) {
      expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, now))).toMatchObject({
        venueId: temporaryVenue,
      });
    }
    const after = await t.run((ctx) => loadCurrentPlacement(ctx, objectId, end + 1));
    expect(after?.venueId ?? null).toBe(expiredHome ? null : home);
    expect(await t.run((ctx) => ctx.db.get("collections", savedId))).toEqual(saved);
  },
);

it("venue opt-out undoes a corpus-object move while preserving the corpus and saved snapshot", async () => {
  vi.useFakeTimers();
  const { t, ready, objectId, home, venueId, savedId, review } = await fixture();
  const saved = await t.run((ctx) => ctx.db.get("collections", savedId));
  const p = await ready();
  await review(p._id);
  for (let attempt = 0; attempt < 2; attempt++) {
    const optOutId = await t.mutation(internal.revert.applyOptOut, {
      venueId,
      requester: "museum",
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.get("optOuts", optOutId))).toHaveProperty("appliedAt");
    expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
      venueId: home,
    });
  }
  expect(await t.run((ctx) => ctx.db.get("placementProposals", p._id))).toMatchObject({
    status: "promoted",
    revertedAt: expect.any(Number),
  });
  expect(await t.run((ctx) => ctx.db.get("objects", objectId))).toMatchObject({
    source: "corpus",
    reverted: false,
  });
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("vectors")
        .withIndex("by_objectId_modelVersion_source", (q) => q.eq("objectId", objectId))
        .collect(),
    ),
  ).toHaveLength(1);
  expect(await t.run((ctx) => ctx.db.get("collections", savedId))).toEqual(saved);
});

it("venue opt-out rolls back every move across placement pages", async () => {
  vi.useFakeTimers();
  const { t, ready, home, venueId } = await fixture();
  const evidence = await ready();
  const moved = await t.run(async (ctx) => {
    const rows = [];
    for (let i = 0; i < 26; i++) {
      const { objectId } = await seedArtworkWithObject(ctx, {
        placement: {
          venueId: home,
          source: "feed",
          onView: true,
          confidence: 1,
        },
      });
      const previous = (await ctx.db
        .query("placements")
        .withIndex("by_objectId", (q) => q.eq("objectId", objectId))
        .unique())!;
      const { _id, _creationTime, scanIds: _scanIds, deviceIds: _deviceIds, ...fields } = evidence;
      const proposalId = await ctx.db.insert("placementProposals", {
        ...fields,
        objectId,
        status: "promoted",
        readyForReview: false,
      });
      const placementId = await ctx.db.insert("placements", {
        identityStatus: "established",
        objectId,
        venueId,
        source: "proposal",
        onView: true,
        confidence: 0.7,
        from: NOW + DAY,
        proposalId,
      });
      await ctx.db.patch("placements", previous._id, {
        closedAt: NOW + DAY,
        closedByProposalId: proposalId,
      });
      await ctx.db.patch("placementProposals", proposalId, {
        promotion: { placementId, closedPlacementIds: [previous._id] },
      });
      rows.push({ objectId, proposalId });
    }
    return rows;
  });
  const optOutId = await t.mutation(internal.revert.applyOptOut, {
    venueId,
    requester: "museum",
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((ctx) => ctx.db.get("optOuts", optOutId))).toHaveProperty("appliedAt");
  for (const { objectId, proposalId } of moved) {
    expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
      venueId: home,
    });
    expect(await t.run((ctx) => ctx.db.get("placementProposals", proposalId))).toHaveProperty("revertedAt");
  }
});

it("device reversion preserves a subsequent feed update and closes the revoked move", async () => {
  vi.useFakeTimers();
  const { t, ready, users, objectId, savedId, review, revertDevice } = await fixture();
  const saved = await t.run((ctx) => ctx.db.get("collections", savedId));
  const p = await ready();
  await review(p._id);
  const later = await t.run(async (ctx) => ({
    venueId: await seedMuseum(ctx, { key: "later-feed-venue" }),
    object: (await ctx.db.get("objects", objectId))!,
  }));
  await t.mutation(internal.ingest.upsertPlacements, {
    rows: [
      {
        objectKey: later.object.key,
        venueKey: "later-feed-venue",
        source: "feed",
        confidence: 0.9,
        onView: true,
      },
    ],
  });
  expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
    venueId: later.venueId,
  });
  await revertDevice(users[0].deviceId);
  expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
    venueId: later.venueId,
  });
  const revoked = (await t.run((ctx) => ctx.db.get("placementProposals", p._id)))!;
  expect(revoked.revertedAt).toEqual(expect.any(Number));
  expect(await t.run((ctx) => ctx.db.get("placements", revoked.promotion!.placementId))).toHaveProperty("closedAt");
  expect(await t.run((ctx) => ctx.db.get("collections", savedId))).toEqual(saved);
});

it("a corpus re-import updates a placement a move closed without reopening it, so the rollback still restores it", async () => {
  vi.useFakeTimers();
  const { t, ready, users, objectId, venueId, home, review, revertDevice } = await fixture();
  const p = await ready();
  await review(p._id);
  const keys = await t.run(async (ctx) => ({
    objectKey: (await ctx.db.get("objects", objectId))!.key,
    venueKey: (await ctx.db.get("museums", home))!.key,
  }));
  const row = { ...keys, source: "feed" as const, confidence: 1, onView: true };
  await t.mutation(internal.ingest.upsertPlacements, { rows: [row] });
  await t.mutation(internal.ingest.upsertPlacements, { rows: [{ ...row, gallery: "822" }] });
  const homeRow = (await t.run((ctx) =>
    ctx.db
      .query("placements")
      .withIndex("by_venueId", (q) => q.eq("venueId", home))
      .unique(),
  ))!;
  expect(homeRow).toMatchObject({ gallery: "822", closedAt: NOW + DAY, closedByProposalId: p._id });
  expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({ venueId });
  await revertDevice(users[0].deviceId);
  expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + DAY))).toMatchObject({
    _id: homeRow._id,
    gallery: "822",
  });
});

it("replaces a rejected scan with fresh independent evidence in a ready pending proposal", async () => {
  const { t, users, propose, proposal, objectId, review } = await fixture();
  for (let i = 0; i < 3; i++) await propose(i);
  const p = (await proposal())!;
  await t.run(async (ctx) => {
    await seedFeedback(ctx, { scanId: p.scanIds[0], rejectedObjectId: objectId });
  });
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "invalid_proposal_evidence" },
  });
  users.push(await seedDevice(t));
  const fresh = await propose(3);
  expect(await proposal()).toMatchObject({
    status: "pending",
    readyForReview: true,
    scanIds: [...p.scanIds.slice(1), fresh],
    deviceIds: users.slice(1).map((user) => user.deviceId),
  });
  await review(p._id);
  expect(await proposal()).toMatchObject({ status: "promoted" });
});

it("replaces copy evidence whose stored vector expired with a fresh scan", async () => {
  const { t, users, propose, proposal, review } = await fixture("multiple");
  for (let i = 0; i < 3; i++) await propose(i);
  const p = (await proposal())!;
  await t.run(async (ctx) => ctx.db.delete("scanEmbeddings", (await ctx.db.get("scans", p.scanIds[0]))!.embeddingId!));
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "invalid_proposal_evidence" },
  });
  users.push(await seedDevice(t));
  const fresh = await propose(3);
  expect(await proposal()).toMatchObject({
    readyForReview: true,
    scanIds: [...p.scanIds.slice(1), fresh],
  });
  await review(p._id);
  expect(await proposal()).toMatchObject({ status: "promoted" });
});

it("drops a copy proposal from the review queue once the expiry sweep deletes its evidence vector", async () => {
  const { t, propose, proposal } = await fixture("multiple");
  for (let i = 0; i < 3; i++) await propose(i);
  const p = (await proposal())!;
  expect(await t.query(internal.review.listProposalsReady, {})).toMatchObject([{ _id: p._id }]);
  await t.run(async (ctx) =>
    ctx.db.patch("scanEmbeddings", (await ctx.db.get("scans", p.scanIds[0]))!.embeddingId!, { expiresAt: NOW }),
  );
  await t.action(internal.scanEmbeddings.expire, {});
  expect(await t.query(internal.review.listProposalsReady, {})).toEqual([]);
  expect(await proposal()).toMatchObject({ status: "pending", readyForReview: false, scanIds: p.scanIds.slice(1) });
});

it("keeps a promoted copy when its evidence vectors expire", async () => {
  vi.useFakeTimers();
  const { t, users, propose, proposal, review, revertDevice } = await fixture("multiple");
  await propose(0);
  await propose(1);
  await propose(2, NOW + DAY);
  const p = (await proposal())!;
  await review(p._id);
  await t.run(async (ctx) => {
    for (const scanId of p.scanIds) {
      await ctx.db.delete("scanEmbeddings", (await ctx.db.get("scans", scanId))!.embeddingId!);
    }
  });
  await revertDevice(users[1].deviceId);
  const promoted = (await proposal())!;
  expect(promoted).not.toHaveProperty("revertedAt");
  const placement = (await t.run((ctx) => ctx.db.get("placements", promoted.promotion!.placementId)))!;
  expect(await t.run((ctx) => ctx.db.get("objects", placement.objectId))).toMatchObject({ reverted: false });
});

it("recomputes the agreement window after removing missing evidence and can become ready again", async () => {
  const { t, ready, propose, proposal, review } = await fixture();
  const p = await ready();
  await t.run((ctx) => ctx.db.delete("scans", p.scanIds[0]));
  await propose(2, NOW + DAY);
  expect(await proposal()).toMatchObject({
    readyForReview: false,
    firstSeenAt: NOW + DAY,
    lastSeenAt: NOW + DAY,
  });
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "proposal_not_ready" },
  });
  await propose(2, NOW + 2 * DAY);
  expect(await proposal()).toMatchObject({
    readyForReview: true,
    firstSeenAt: NOW + DAY,
    lastSeenAt: NOW + 2 * DAY,
  });
  await review(p._id);
  expect(await proposal()).toMatchObject({ status: "promoted" });
});

it.each(["approve", "reject"] as const)(
  "review retries are idempotent and later evidence cannot reopen a %s decision",
  async (decision) => {
    const { t, ready, propose, proposal, review } = await fixture("multiple");
    const p = await ready();
    await review(p._id, decision);
    const before = await proposal();
    await review(p._id, decision);
    await propose(2, NOW + 2 * DAY);
    expect(await proposal()).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("objects").collect())).toHaveLength(decision === "approve" ? 2 : 1);
    await expect(review(p._id, decision === "approve" ? "reject" : "approve")).rejects.toMatchObject({
      data: { code: "proposal_already_reviewed" },
    });
  },
);

it.each(["unique", "multiple"] as const)(
  "review retries and later evidence cannot reopen an approval reverted with its evidence device (%s work)",
  async (multiplicity) => {
    vi.useFakeTimers();
    const { t, users, ready, propose, proposal, objectId, home, review, revertDevice } = await fixture(multiplicity);
    const p = await ready();
    await review(p._id);
    await revertDevice(users[0].deviceId);
    const reverted = await proposal();
    expect(reverted).toMatchObject({ status: "promoted", revertedAt: expect.any(Number) });

    await review(p._id);
    await propose(1, NOW + 2 * DAY);
    await propose(2, NOW + 3 * DAY);
    expect(await proposal()).toEqual(reverted);
    expect(await t.run((ctx) => loadCurrentPlacement(ctx, objectId, NOW + 3 * DAY))).toMatchObject({ venueId: home });
    await expect(review(p._id, "reject")).rejects.toMatchObject({
      data: { code: "proposal_already_reviewed" },
    });
  },
);

it("refuses approval when an evidence device is banned or the object has been reverted", async () => {
  const { t, ready, users, objectId, review } = await fixture();
  const p = await ready();
  await t.run((ctx) => ctx.db.patch("devices", users[0].deviceId, { banned: true }));
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "invalid_proposal_evidence" },
  });
  await t.run(async (ctx) => {
    await ctx.db.patch("devices", users[0].deviceId, { banned: false });
    await ctx.db.patch("objects", objectId, { reverted: true });
  });
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "object_not_found" },
  });
});

it("lists proposals by status with pagination and supports the existing ready queue", async () => {
  const { t, ready, review } = await fixture();
  const p = await ready();
  const first = await t.query(internal.placements.listProposals, {
    status: "pending",
  });
  expect(first).toMatchObject({ rows: [{ _id: p._id }], cursor: null });
  expect(await t.query(internal.review.listProposalsReady, {})).toMatchObject([{ _id: p._id }]);
  await review(p._id, "reject");
  expect(await t.query(internal.placements.listProposals, { status: "pending" })).toEqual({
    rows: [],
    cursor: null,
  });
  expect(await t.query(internal.placements.listProposals, { status: "rejected" })).toMatchObject({
    rows: [{ _id: p._id }],
  });
});

it("approves valid runner-up resolutions and refuses them after the resolution is withdrawn", async () => {
  const { t, ready, objectId, review } = await fixture("multiple");
  const p = await ready();
  const feedbackIds = await t.run(async (ctx) => {
    const rejected = await seedArtworkWithObject(ctx);
    const ids = [];
    for (const scanId of p.scanIds) {
      await ctx.db.patch("scans", scanId, {
        best: {
          identityStatus: "established" as const,
          objectId: rejected.objectId,
          artworkId: rejected.artworkId,
          probability: 0.9,
        },
      });
      ids.push(
        await seedFeedback(ctx, {
          scanId,
          rejectedObjectId: rejected.objectId,
          resolution: { kind: "runner_up", objectId },
        }),
      );
    }
    return ids;
  });
  await t.run((ctx) => ctx.db.patch("feedback", feedbackIds[0], { resolution: { kind: "unresolved" } }));
  await expect(review(p._id)).rejects.toMatchObject({
    data: { code: "invalid_proposal_evidence" },
  });
  await t.run((ctx) =>
    ctx.db.patch("feedback", feedbackIds[0], {
      resolution: { kind: "runner_up", objectId },
    }),
  );
  await review(p._id);
  expect(await t.run((ctx) => ctx.db.get("placementProposals", p._id))).toMatchObject({
    status: "promoted",
  });
});

it("pages through a full review queue without skipping rows", async () => {
  const { t, ready } = await fixture();
  const p = await ready();
  await t.run(async (ctx) => {
    for (let i = 0; i < 100; i++) {
      await ctx.db.insert("placementProposals", {
        objectId: p.objectId,
        proposedVenueId: p.proposedVenueId,
        kind: p.kind,
        firstSeenAt: p.firstSeenAt,
        lastSeenAt: p.lastSeenAt,
        status: "pending",
        readyForReview: true,
      });
    }
  });
  const first = await t.query(internal.placements.listProposals, {
    status: "pending",
  });
  expect(first.rows).toHaveLength(100);
  expect(first.cursor).not.toBeNull();
  const last = await t.query(internal.placements.listProposals, {
    status: "pending",
    cursor: first.cursor,
  });
  expect(last.rows).toHaveLength(1);
  expect(last.cursor).toBeNull();
  expect(new Set([...first.rows, ...last.rows].map((row) => row._id)).size).toBe(101);
});

it("retains a reviewed unique decision when the surviving evidence still qualifies", async () => {
  vi.useFakeTimers();
  const { t, users, propose, proposal, venueId, review, revertDevice } = await fixture("unique");
  await propose(0);
  await propose(1);
  await propose(2, NOW + DAY);
  const row = (await proposal())!;
  await review(row._id);
  const approved = (await proposal())!;
  await revertDevice(users[0].deviceId);
  const surviving = (await proposal())!;
  expect(surviving).toMatchObject({
    status: "promoted",
    deviceIds: [users[1].deviceId, users[2].deviceId],
  });
  expect(surviving.revertedAt).toBeUndefined();
  const placement = (await t.run((ctx) => ctx.db.get("placements", approved.promotion!.placementId)))!;
  expect(placement.closedAt).toBeUndefined();
  expect(placement.identityStatus).toBe("established");
  expect(await t.run((ctx) => loadCurrentPlacement(ctx, placement.objectId, NOW + DAY))).toMatchObject({ venueId });
});

it("reverses a reviewed new object when surviving evidence no longer qualifies", async () => {
  vi.useFakeTimers();
  const { t, ready, users, review, revertDevice } = await fixture("multiple");
  const row = await ready();
  await review(row._id);
  const approved = (await t.run((ctx) => ctx.db.get("placementProposals", row._id)))!;
  const placement = (await t.run((ctx) => ctx.db.get("placements", approved.promotion!.placementId)))!;
  await revertDevice(users[0].deviceId);
  expect(await t.run((ctx) => ctx.db.get("placementProposals", row._id))).toHaveProperty("revertedAt");
  expect(await t.run((ctx) => ctx.db.get("objects", placement.objectId))).toMatchObject({
    reverted: true,
  });
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("vectors")
        .withIndex("by_objectId_modelVersion_source", (q) => q.eq("objectId", placement.objectId))
        .collect(),
    ),
  ).toEqual([]);
});
