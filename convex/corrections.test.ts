import { afterEach, describe, expect, it, vi } from "vitest";

import model from "../shared/model/model-version.json";
import { api, internal } from "./_generated/api";
import { readArtworkContent } from "./lib/artworkContent";
import { completion } from "./lib/labelFixtures";
import { seedEmbedding, seedArtworkWithObject, seedDevice, testVector } from "./lib/testFactories";
import { harness, signIn } from "./test.helpers";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const factSheet = [
  {
    id: "f1",
    text: "Monet painted this view of the pond in his garden at Giverny in 1916.",
    sourceUrl: "https://www.metmuseum.org/art/1",
    sourceLabel: "The Met",
    sourceScore: 1,
  },
  {
    id: "f2",
    text: "The museum acquired the painting at auction in New York in 1959.",
    sourceUrl: "https://www.metmuseum.org/art/1",
    sourceLabel: "The Met",
    sourceScore: 1,
  },
];
const docent = {
  en: [{ sentence: "Monet painted these water lilies in 1916.", factIds: ["f1"] }],
};

async function fixture() {
  const t = harness();
  const user = await seedDevice(t);
  const visitor = await seedDevice(t);
  const { artworkId } = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      artwork: { factSheetUpdatedAt: 1, docentUpdatedAt: 2 },
      artworkContent: { factSheet, docent },
    }),
  );
  return {
    t,
    user,
    artworkId,
    visitorView: () => visitor.as.query(api.artworks.enrichment, { artworkId }),
    artwork: () =>
      t.run(async (ctx) => {
        const artwork = await ctx.db.get("artworks", artworkId);
        if (!artwork) return null;
        const { _id, _creationTime, ...content } = (await readArtworkContent(ctx, artwork)) ?? {};
        return { ...artwork, ...content };
      }),
  };
}

describe("corrections.correctFact", () => {
  it("records the correction for review and changes nothing for other visitors", async () => {
    const { t, user, artworkId, artwork, visitorView } = await fixture();
    const before = await artwork();
    const visitorBefore = await visitorView();
    expect(visitorBefore).toMatchObject({ docent: docent.en, docentStatus: "ready", narrationAvailable: true });
    await user.as.mutation(api.corrections.correctFact, {
      artworkId,
      factId: "f2",
      message: "  The work entered the collection in 1983, not 1959. ",
      contact: "registrar@museum.example",
    });
    expect(await artwork()).toEqual(before);
    expect(await visitorView()).toEqual(visitorBefore);
    const open = await t.query(internal.review.listCorrections, {});
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      artworkId,
      factId: "f2",
      message: "The work entered the collection in 1983, not 1959.",
      contact: "registrar@museum.example",
      deviceId: user.deviceId,
      status: "open",
    });
    expect(await t.query(internal.review.listCorrections, { status: "resolved" })).toEqual([]);
  });

  it("hides the story once an operator accepts the correction, until a rewritten sheet clears the hold", async () => {
    const { t, user, artworkId, artwork, visitorView } = await fixture();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no network expected");
      }),
    );
    vi.stubEnv("FACT_SHEET_MODEL", "super");
    vi.stubEnv("DOCENT_MODEL", "lightning");
    await user.as.mutation(api.corrections.correctFact, {
      artworkId,
      factId: "f1",
      message: "Wrong year.",
    });
    const [correction] = await t.query(internal.review.listCorrections, {});
    await t.mutation(internal.review.decideCorrection, { correctionId: correction._id, decision: "accept" });
    expect(await t.query(internal.review.listCorrections, {})).toEqual([]);
    expect(await t.query(internal.review.listCorrections, { status: "resolved" })).toHaveLength(1);
    await t.action(internal.docent.ensure, {
      artworkId,
      deviceId: user.deviceId,
    });
    expect(await artwork()).toMatchObject({
      factSheet,
      factSheetNeedsReview: true,
      factSheetHoldCauses: ["correction"],
    });
    expect(await artwork()).not.toHaveProperty("docent");
    expect(await artwork()).not.toHaveProperty("docentUpdatedAt");
    expect(await visitorView()).toMatchObject({ docentStatus: "unavailable", narrationAvailable: false });
    await t.mutation(internal.review.replaceFactSheet, { artworkId, factSheet: [factSheet[0]], correctionIds: [] });
    expect(await artwork()).toMatchObject({ factSheet: [factSheet[0]] });
    expect(await artwork()).not.toHaveProperty("docent");
    vi.stubEnv("NEBIUS_API_KEY", "test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        completion(
          docent.en.map(({ sentence, factIds }) => ({
            sentence,
            fact_ids: factIds,
          })),
        ),
      ),
    );
    await t.action(internal.docent.ensure, {
      artworkId,
      deviceId: user.deviceId,
    });
    expect(await artwork()).toMatchObject({ docent });
    expect(await artwork()).not.toHaveProperty("factSheetNeedsReview");
  });

  it("leaves the artwork as it was when an operator dismisses the correction, and decides it once", async () => {
    const { t, user, artworkId, artwork } = await fixture();
    const before = await artwork();
    await user.as.mutation(api.corrections.correctFact, { artworkId, factId: "f1", message: "Wrong year." });
    const [correction] = await t.query(internal.review.listCorrections, {});
    await t.mutation(internal.review.decideCorrection, { correctionId: correction._id, decision: "dismiss" });
    expect(await t.query(internal.review.listCorrections, {})).toEqual([]);
    await expect(
      t.mutation(internal.review.decideCorrection, { correctionId: correction._id, decision: "accept" }),
    ).rejects.toMatchObject({ data: { code: "conflict" } });
    expect(await artwork()).toEqual(before);
  });

  it.each([
    ["an unknown fact", { factId: "f9", message: "Wrong." }, "unknown_fact"],
    ["an empty message", { factId: "f1", message: "   " }, "invalid_correction"],
    ["an oversized message", { factId: "f1", message: "x".repeat(2001) }, "invalid_correction"],
    ["an oversized contact", { factId: "f1", message: "Wrong.", contact: "c".repeat(201) }, "invalid_correction"],
  ])("rejects %s without touching the artwork", async (_label, args, code) => {
    const { t, user, artworkId, artwork } = await fixture();
    await expect(user.as.mutation(api.corrections.correctFact, { artworkId, ...args })).rejects.toMatchObject({
      data: { code },
    });
    expect(await artwork()).toMatchObject({ docent });
    expect(await artwork()).not.toHaveProperty("factSheetNeedsReview");
    expect(await t.run((ctx) => ctx.db.query("factCorrections").collect())).toEqual([]);
  });

  it("requires a registered device and allows five corrections per device per day", async () => {
    const { t, user, artworkId } = await fixture();
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const unregistered = await signIn(t);
    await expect(
      unregistered.as.mutation(api.corrections.correctFact, {
        artworkId,
        factId: "f1",
        message: "Wrong.",
      }),
    ).rejects.toMatchObject({ data: { code: "device_not_registered" } });
    for (let i = 0; i < 5; i++) {
      await user.as.mutation(api.corrections.correctFact, {
        artworkId,
        factId: "f1",
        message: `Wrong ${i}.`,
      });
    }
    await expect(
      user.as.mutation(api.corrections.correctFact, {
        artworkId,
        factId: "f1",
        message: "Wrong again.",
      }),
    ).rejects.toMatchObject({
      data: { code: "rate_limited", name: "correctFact" },
    });
    expect(await t.run((ctx) => ctx.db.query("factCorrections").collect())).toHaveLength(5);
  });
});

it.each([false, true])(
  "does not restore disputed prose after a correction is accepted during generation (reviewed meanwhile: %s)",
  async (reviewed) => {
    const t = harness();
    const user = await seedDevice(t);
    const work = await t.run((ctx) =>
      seedArtworkWithObject(ctx, {
        artwork: { factSheetUpdatedAt: 1 },
        artworkContent: {
          factSheet: [
            {
              id: "f1",
              text: "Monet painted this view of the pond in 1916.",
              sourceUrl: "https://museum.example/1",
              sourceLabel: "Museum",
              sourceScore: 1,
            },
          ],
        },
      }),
    );
    const scanId = await t.run(async (ctx) =>
      ctx.db.insert("scans", {
        deviceId: user.deviceId,
        localId: "race",
        generation: 0,
        modelVersion: model.modelVersion,
        embeddingId: await seedEmbedding(ctx, { vector: testVector() }),
        capturedAt: Date.now(),
        updatedAt: Date.now(),
        status: "identified",
        outcome: "confident",
        best: {
          identityStatus: "established" as const,
          artworkId: work.artworkId,
          objectId: work.objectId,
          probability: 1,
        },
      }),
    );
    vi.stubEnv("NEBIUS_API_KEY", "test");
    vi.stubEnv("FACT_SHEET_MODEL", "super");
    vi.stubEnv("DOCENT_MODEL", "lightning");
    let fetched!: () => void;
    const started = new Promise<void>((resolve) => {
      fetched = resolve;
    });
    let finish!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        fetched();
        await responseGate;
        return completion([{ sentence: "Monet painted this work in 1916.", fact_ids: ["f1"] }]);
      }),
    );
    const generating = t.action(internal.docent.ensure, {
      artworkId: work.artworkId,
      deviceId: user.deviceId,
    });
    await started;
    await user.as.mutation(api.corrections.correctFact, {
      artworkId: work.artworkId,
      factId: "f1",
      message: "The year is wrong.",
    });
    const [correction] = await t.query(internal.review.listCorrections, {});
    await t.mutation(internal.review.decideCorrection, { correctionId: correction._id, decision: "accept" });
    if (reviewed) {
      await t.mutation(internal.review.replaceFactSheet, {
        artworkId: work.artworkId,
        factSheet: [],
        correctionIds: [],
      });
    }
    finish();
    await generating;
    expect((await t.run((ctx) => ctx.db.get("artworks", work.artworkId)))?.factSheetNeedsReview).toBe(
      reviewed ? undefined : true,
    );
    expect((await user.as.query(api.scans.get, { scanId }))?.docent).toBeUndefined();
  },
);
