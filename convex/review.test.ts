import type { FunctionReturnType } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { withdrawContributionCrop } from "./contributionRemoval";
import { readArtworkContent } from "./lib/artworkContent";
import { fileStorage } from "./lib/fileStorage";
import { patchContributionState } from "./lib/objectContributionState";
import { seedArtworkWithObject, seedContribution, seedDevice, seedMuseum } from "./lib/testFactories";
import { harness } from "./test.helpers";

const factSheet = [
  {
    id: "f1",
    text: "Painted in 1916.",
    sourceUrl: "https://museum.example/work",
    sourceLabel: "Museum",
    sourceScore: 1,
  },
];

it("paginates research conflicts past an empty page of unrelated review holds", async () => {
  const t = harness({ transactionLimits: true });
  const conflict = {
    field: "artist" as const,
    text: "Follower of Jane Painter",
    sourceUrl: "https://museum.example/work",
    sourceLabel: "Museum",
    referenceUrl: "https://www.wikidata.org/wiki/Q1",
  };
  const artworkId = await t.run(async (ctx) => {
    const fields = {
      title: "Harbor",
      artist: "Jane Painter",
      identityStatus: "established" as const,
      rightsStatus: "unknown" as const,
      multiplicity: "unique" as const,
      enrichGeneration: 0,
      factSheetNeedsReview: true,
    };
    for (let index = 0; index < 100; index++) {
      await ctx.db.insert("artworks", { ...fields, key: `hold:${index}` });
    }
    const contentId = await ctx.db.insert("artworkContent", { researchConflicts: [conflict] });
    return ctx.db.insert("artworks", { ...fields, key: "conflict", contentId });
  });
  const first = await t.query(internal.review.listResearchConflicts, {});
  expect(first.rows).toEqual([]);
  expect(first.cursor).toEqual(expect.any(String));
  const next = await t.query(internal.review.listResearchConflicts, { cursor: first.cursor });
  expect(next).toEqual({
    rows: [{ artworkId, title: "Harbor", artist: "Jane Painter", conflicts: [conflict] }],
    cursor: null,
  });
});

async function fixture() {
  const t = harness({ transactionLimits: true });
  const user = await seedDevice(t);
  const { artworkId } = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      artworkContent: { factSheet },
      artwork: { factSheetUpdatedAt: 1 },
    }),
  );
  await user.as.mutation(api.corrections.correctFact, {
    artworkId,
    factId: "f1",
    message: "The year is wrong.",
  });
  const [correction] = await t.query(internal.review.listCorrections, {});
  return { t, user, artworkId, correction };
}

describe("review.replaceFactSheet", () => {
  it("resolves only addressed reports and keeps the hold until every report is reviewed", async () => {
    const { t, user, artworkId, correction } = await fixture();
    await user.as.mutation(api.corrections.correctFact, {
      artworkId,
      factId: "f1",
      message: "The source is also wrong.",
    });
    await t.mutation(internal.review.replaceFactSheet, {
      artworkId,
      factSheet,
      correctionIds: [correction._id],
    });
    const open = await t.query(internal.review.listCorrections, {});
    expect(open).toHaveLength(1);
    expect(open[0].message).toBe("The source is also wrong.");
    expect(await t.query(internal.review.listCorrections, { status: "resolved" })).toMatchObject([
      { _id: correction._id },
    ]);
    expect((await t.run((ctx) => ctx.db.get("artworks", artworkId)))?.factSheetNeedsReview).toBe(true);
    await t.mutation(internal.review.replaceFactSheet, {
      artworkId,
      factSheet,
      correctionIds: [open[0]._id],
    });
    expect(await t.query(internal.review.listCorrections, {})).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get("artworks", artworkId)))?.factSheetNeedsReview).toBeUndefined();
  });

  it("rejects a correction from another artwork without changing either report or sheet", async () => {
    const { t, artworkId, correction } = await fixture();
    const other = await t.run((ctx) => seedArtworkWithObject(ctx, { artworkContent: { factSheet } }));
    await expect(
      t.mutation(internal.review.replaceFactSheet, {
        artworkId: other.artworkId,
        factSheet: [],
        correctionIds: [correction._id],
      }),
    ).rejects.toMatchObject({ data: { code: "invalid_correction" } });
    expect(
      (await t.run(async (ctx) => readArtworkContent(ctx, (await ctx.db.get("artworks", other.artworkId))!)))
        ?.factSheet,
    ).toEqual(factSheet);
    expect((await t.run((ctx) => ctx.db.get("artworks", artworkId)))?.factSheetNeedsReview).toBe(true);
    expect(await t.query(internal.review.listCorrections, {})).toHaveLength(1);
  });

  it("rejects an oversized review before changing reports or lifting the hold", async () => {
    const { t, artworkId, correction } = await fixture();
    await expect(
      t.mutation(internal.review.replaceFactSheet, {
        artworkId,
        factSheet: [],
        correctionIds: Array(101).fill(correction._id),
      }),
    ).rejects.toMatchObject({ data: { code: "too_many_corrections" } });
    expect(
      (await t.run(async (ctx) => readArtworkContent(ctx, (await ctx.db.get("artworks", artworkId))!)))?.factSheet,
    ).toEqual(factSheet);
    expect(await t.query(internal.review.listCorrections, {})).toHaveLength(1);
  });

  it("allows a sheet edit without resolving unaddressed reports", async () => {
    const { t, artworkId } = await fixture();
    await t.mutation(internal.review.replaceFactSheet, {
      artworkId,
      factSheet,
      correctionIds: [],
    });
    expect((await t.run((ctx) => ctx.db.get("artworks", artworkId)))?.factSheetNeedsReview).toBe(true);
    expect(await t.query(internal.review.listCorrections, {})).toHaveLength(1);
  });

  it("drains a backlog through bounded reviews without hiding the remaining reports", async () => {
    const { t, user, artworkId } = await fixture();
    await t.run(async (ctx) => {
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert("factCorrections", {
          artworkId,
          factId: "f1",
          message: `Report ${i}`,
          deviceId: user.deviceId,
          status: "open",
        });
      }
    });
    const first = await t.query(internal.review.listCorrections, {});
    expect(first).toHaveLength(100);
    await t.mutation(internal.review.replaceFactSheet, {
      artworkId,
      factSheet,
      correctionIds: first.map((row) => row._id),
    });
    const remaining = await t.query(internal.review.listCorrections, {});
    expect(remaining).toHaveLength(1);
    await t.mutation(internal.review.replaceFactSheet, {
      artworkId,
      factSheet,
      correctionIds: [remaining[0]._id],
    });
    expect(await t.query(internal.review.listCorrections, {})).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get("artworks", artworkId)))?.factSheetNeedsReview).toBeUndefined();
  });
});

describe("fact-sheet holds", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const holds = async (t: Awaited<ReturnType<typeof fixture>>["t"]) => {
    const { rows, cursor } = await t.query(internal.review.listFactSheetHolds, {});
    expect(cursor).toBeNull();
    return Object.fromEntries(rows.map((row) => [row.title, row.causes]));
  };

  it("lists every held artwork with the cause that holds it, including report removals and takedowns", async () => {
    // Leaves the takedown's scheduled object cleanup unrun.
    vi.useFakeTimers();
    const { t, user } = await fixture();
    const seeded = await t.run(async (ctx) => ({
      reported: await seedArtworkWithObject(ctx, {
        artwork: { title: "Reported" },
        artworkContent: { factSheet, docent: { en: [{ sentence: "Painted in 1916.", factIds: ["f1"] }] } },
      }),
      takenDown: await seedArtworkWithObject(ctx, { artwork: { title: "Taken down" }, artworkContent: { factSheet } }),
      conflicted: await seedArtworkWithObject(ctx, { artwork: { title: "Conflicted" } }),
    }));
    const { reportId } = await user.as.mutation(api.reports.submit, {
      target: { kind: "docent", artworkId: seeded.reported.artworkId },
      reason: "offensive",
    });
    await t.mutation(internal.review.decideReport, {
      reportId,
      operator: "operator@example.test",
      decision: "remove",
      reason: "Confirmed",
    });
    await t.mutation(internal.revert.applyTakedown, {
      target: { kind: "artwork", artworkId: seeded.takenDown.artworkId },
      requester: "estate@example.org",
    });
    await t.mutation(internal.docent.writeEnrichment, {
      artworkId: seeded.conflicted.artworkId,
      generation: 0,
      docentEn: [],
      researchConflicts: [
        {
          field: "artist",
          text: "Follower of Claude Monet",
          sourceUrl: "https://museum.example/work",
          sourceLabel: "Museum",
          referenceUrl: "https://www.wikidata.org/wiki/Q1",
        },
      ],
    });
    expect(await holds(t)).toEqual({
      "Water Lilies": ["correction"],
      Reported: ["report"],
      "Taken down": ["takedown"],
      Conflicted: ["conflicts"],
    });
  });

  it("keeps each cause of a combined hold, and a review lifts every cause but corrections still open", async () => {
    const t = harness({ transactionLimits: true });
    const user = await seedDevice(t);
    const { artworkId } = await t.run((ctx) =>
      seedArtworkWithObject(ctx, {
        artworkContent: { factSheet, docent: { en: [{ sentence: "Painted in 1916.", factIds: ["f1"] }] } },
      }),
    );
    const { reportId } = await user.as.mutation(api.reports.submit, {
      target: { kind: "docent", artworkId },
      reason: "offensive",
    });
    for (const message of ["The year is wrong.", "The source is also wrong."]) {
      await user.as.mutation(api.corrections.correctFact, { artworkId, factId: "f1", message });
    }
    await t.mutation(internal.review.decideReport, {
      reportId,
      operator: "operator@example.test",
      decision: "remove",
      reason: "Confirmed",
    });
    expect(await holds(t)).toEqual({ "Water Lilies": ["correction", "report"] });
    const [first, second] = await t.query(internal.review.listCorrections, {});
    await t.mutation(internal.review.replaceFactSheet, { artworkId, factSheet, correctionIds: [first._id] });
    expect(await holds(t)).toEqual({ "Water Lilies": ["correction"] });
    await t.mutation(internal.review.replaceFactSheet, { artworkId, factSheet, correctionIds: [second._id] });
    expect(await holds(t)).toEqual({});
    expect(await t.run((ctx) => ctx.db.get("artworks", artworkId))).not.toHaveProperty("factSheetHoldCauses");
  });
});

describe("review queues", () => {
  it("lists flagged objects, tentative contributions without their vectors, and proposals ready for review", async () => {
    const t = harness();
    const user = await seedDevice(t);
    const other = await seedDevice(t);
    const seeded = await t.run(async (ctx) => {
      const venueId = await seedMuseum(ctx);
      const flagged = await seedArtworkWithObject(ctx, {
        object: { rejectCount: 20 },
      });
      await patchContributionState(ctx, flagged.objectId, { flaggedForReview: true });
      const clean = await seedArtworkWithObject(ctx);
      const pending = await seedContribution(ctx, {
        deviceId: user.deviceId,
        venueId,
        status: "tentative",
      });
      await seedContribution(ctx, {
        deviceId: user.deviceId,
        venueId,
        status: "rejected",
        rejectedReason: "duplicate",
      });
      const proposal = (deviceIds: Id<"devices">[]) =>
        ctx.db.insert("placementProposals", {
          objectId: clean.objectId,
          proposedVenueId: venueId,
          kind: "move",
          firstSeenAt: 1,
          lastSeenAt: 2,
          status: "pending",
          readyForReview: deviceIds.length >= 2,
        });
      const ready = await proposal([user.deviceId, other.deviceId]);
      await proposal([user.deviceId]);
      return { venueId, flagged, pending, ready };
    });
    expect(await t.query(internal.review.listFlaggedObjects, {})).toMatchObject([{ _id: seeded.flagged.objectId }]);
    const { rows: pending } = await t.query(internal.review.listContributions, {});
    expect(pending).toMatchObject([
      {
        _id: seeded.pending,
        status: "tentative",
        venueId: seeded.venueId,
        fields: { title: { value: "Water Lilies" } },
      },
    ]);
    expect(pending[0]).not.toHaveProperty("vector");
    expect(pending[0]).not.toHaveProperty("descriptors");
    expect(
      (
        await t.query(internal.review.listContributions, {
          status: "tentative",
        })
      ).rows,
    ).toHaveLength(1);
    expect(await t.query(internal.review.listProposalsReady, {})).toMatchObject([
      { _id: seeded.ready, readyForReview: true },
    ]);
  });
});

it("marks a tentative contribution whose crop data deletion withdrew", async () => {
  const t = harness();
  const user = await seedDevice(t);
  const ids = await t.run(async (ctx) => {
    const venueId = await seedMuseum(ctx);
    const crop = () => fileStorage.store(ctx, new Blob([new Uint8Array([0xff, 0xd8, 0xff])]));
    const live = await seedContribution(ctx, { deviceId: user.deviceId, venueId, cropStorageId: await crop() });
    const withdrawn = await seedContribution(ctx, { deviceId: user.deviceId, venueId, cropStorageId: await crop() });
    await withdrawContributionCrop(ctx, (await ctx.db.get("contributions", withdrawn))!);
    return { live, withdrawn };
  });
  const { rows } = await t.query(internal.review.listContributions, {});
  expect(rows.map(({ _id, status, cropWithdrawn }) => ({ _id, status, cropWithdrawn }))).toEqual([
    { _id: ids.withdrawn, status: "tentative", cropWithdrawn: true },
    { _id: ids.live, status: "tentative", cropWithdrawn: false },
  ]);
});

it("can list pending contributions that were accepted within document limits", async () => {
  const t = harness({ transactionLimits: true });
  const alice = await seedDevice(t);
  const venueId = await t.run(seedMuseum);
  for (let i = 0; i < 40; i++) {
    await t.run((ctx) =>
      seedContribution(ctx, {
        deviceId: alice.deviceId,
        venueId,
        status: "tentative",
        fields: {
          title: { value: "Water Lilies", edited: false, evidence: "ocr" },
          artist: { value: "Claude Monet", edited: false, evidence: "ocr" },
          creditLine: {
            value: "x".repeat(450_000),
            edited: true,
            evidence: "user_edited",
          },
        },
      }),
    );
  }
  const ids: Id<"contributions">[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const result: FunctionReturnType<typeof internal.review.listContributions> = await t.query(
      internal.review.listContributions,
      { cursor },
    );
    ids.push(...result.rows.map((row) => row._id));
    cursor = result.cursor;
    pages++;
  } while (cursor !== null);
  expect(pages).toBeGreaterThan(1);
  expect(ids).toHaveLength(40);
  expect(new Set(ids).size).toBe(40);
});
