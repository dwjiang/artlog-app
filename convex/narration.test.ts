import { afterEach, expect, it, vi } from "vitest";

import { guideBodyFixture, guideFixture, researchFixture, sectionedGuide } from "../shared/audio/guide-fixtures";
import { SPEECH_MODEL, SPEECH_VOICE } from "../shared/audio/speech";
import { api, internal } from "./_generated/api";
import * as docent from "./docent";
import { patchArtworkContent } from "./lib/artworkContent";
import { fileStorage } from "./lib/fileStorage";
import { FRAME_BYTES, speechChunk, speechEvent, speechMp3, speechResponse } from "./lib/hls.fixtures";
import { completion as chat, jsonResponse } from "./lib/labelFixtures";
import { r2 } from "./lib/r2";
import { readSpend, seedArtworkWithObject, seedDevice } from "./lib/testFactories";
import { harness, signIn } from "./test.helpers";

const AI_GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";
const DEEPSEEK = "deepseek/deepseek-v4.1-flash-1214";
const sentences = [{ sentence: "A short written docent.", factIds: ["f1"] }];
// Catalogue lines stay in the written docent research but never reach the guide.
const catalogueFact = {
  id: "f3",
  text: "Material: oil paint, canvas",
  sourceUrl: "https://www.wikidata.org/wiki/Q1",
  sourceLabel: "Wikidata",
  sourceScore: 0.8,
};
const supportFor: Record<string, string> = {
  f1: "water lilies and reflections of the garden",
  f2: "visible strokes of oil paint",
};
const script = guideBodyFixture.map(({ sentence, factIds }) => ({
  sentence,
  fact_ids: factIds,
  support: supportFor[factIds[0]],
}));
// Six seconds of speech: segments of 2.016, 2.016 and 1.968 seconds.
const spokenBytes = speechMp3(250);
const speech = () => speechResponse(speechChunk(spokenBytes) + speechEvent("speech.done"));
const encoder = new TextEncoder();
// Speech that pauses after its first segment until released, then finishes or drops the connection.
function heldSpeech(ending: "finish" | "fail" | "truncated" | "provider error" = "finish", firstFrames = 100) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let pulls = 0;
  const cancel = vi.fn<() => void>();
  const body = new ReadableStream<Uint8Array>({
    cancel,
    async pull(controller) {
      if (pulls++ === 0) {
        const first = encoder.encode(speechChunk(spokenBytes.subarray(0, firstFrames * FRAME_BYTES)));
        controller.enqueue(first.subarray(0, 100));
        controller.enqueue(first.subarray(100));
        return;
      }
      await held;
      if (ending === "fail") {
        controller.error(new Error("Connection reset"));
        return;
      }
      if (ending === "finish") {
        const audio = speechChunk(spokenBytes.subarray(firstFrames * FRAME_BYTES));
        const marks = speechEvent("speech.chunk", { speech_marks: [{ type: "word", value: "lilies" }] });
        controller.enqueue(encoder.encode(audio + marks + speechEvent("speech.done")));
      } else if (ending === "provider error") {
        controller.enqueue(encoder.encode(speechEvent("speech.error", { error: { code: "upstream_failure" } })));
      }
      controller.close();
    },
  });
  return { response: speechResponse(body), release, cancel };
}
const path = (uri: string) => new URL(uri).pathname + new URL(uri).search;
const completion = (value = script) =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(sectionedGuide(value)) } }],
    }),
    {
      headers: { "Content-Type": "application/json" },
    },
  );
type ModelRequest = {
  model: string;
  temperature: number;
  reasoning_effort: string;
  messages: { role: string; content: string }[];
  response_format: { json_schema: { name: string } };
};
const modelRequest = (init?: RequestInit): ModelRequest => JSON.parse(String(init?.body));
const asked = (request: ModelRequest) => JSON.parse(request.messages.at(-1)!.content);
// The fact check's answer: every sentence is supported except the one flagged.
const verdicts = (request: ModelRequest, flagged?: string) =>
  chat({
    sentences: asked(request).sentences.map(({ n, sentence }: { n: number; sentence: string }) => ({
      n,
      notes_say: "The notes describe the pond.",
      verdict: sentence === flagged ? "unsupported" : "ok",
    })),
  });
const DRAFTS = 6;
async function setup({ researched = true } = {}) {
  const t = harness();
  const device = await seedDevice(t);
  const { artworkId, vectorId } = await t.run((ctx) =>
    seedArtworkWithObject(
      ctx,
      researched
        ? {
            artwork: { factSheetUpdatedAt: 5 },
            artworkContent: {
              docent: { en: sentences },
              factSheet: [...researchFixture, catalogueFact],
            },
          }
        : {},
    ),
  );
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubEnv("SPEECHIFY_API_KEY", "test-only-secret");
  vi.stubEnv("NEBIUS_API_KEY", "");
  vi.stubEnv("AI_GATEWAY_API_KEY", "test-gateway-secret");
  // Drafts, their fact checks and the speech overlap, so each has its own answers.
  const write = vi.fn<(request: ModelRequest) => Promise<Response>>(async () => completion());
  const check = vi.fn<(request: ModelRequest) => Promise<Response>>(async (request) => verdicts(request));
  const say = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => speech());
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    if (url.includes("sentry.io")) return jsonResponse({});
    if (url !== AI_GATEWAY) return say(url, init);
    const request = modelRequest(init);
    return request.response_format.json_schema.name === "audioGuideCheck" ? check(request) : write(request);
  });
  vi.stubGlobal("fetch", fetcher);
  const rows = () => t.run((ctx) => ctx.db.query("narrationAudio").take(10));
  const { archiveId } = (await t.run((ctx) => ctx.db.get("vectors", vectorId)))!;
  const files = () =>
    t.run(async (ctx) =>
      (await ctx.db.query("files").collect()).filter((file) => file.state === "ready" && file._id !== archiveId),
    );
  // Plays through the live playlist, then waits for the whole file to be stored.
  const render = async (as: typeof device.as = device.as) => {
    const audio = await as.action(api.narration.render, { artworkId });
    await t.finishInProgressScheduledFunctions();
    return audio;
  };
  return { t, ...device, artworkId, fetcher, write, check, say, rows, files, render, args: { artworkId } };
}
// Module loads and hashing finish outside the fake clock, so time must keep advancing until a play settles.
async function settle<T>(playing: Promise<T>): Promise<T> {
  let settled = false;
  const finish = () => {
    settled = true;
  };
  playing.then(finish, finish);
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(250);
      expect(settled).toBe(true);
    },
    { timeout: 10_000 },
  );
  return playing;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ARTICLE = "https://en.wikipedia.org/wiki/Water_Lilies_(Monet_series)";
const modelTask = (url: string, init?: RequestInit): string | undefined =>
  url === AI_GATEWAY ? JSON.parse(String(init?.body)).response_format.json_schema.name : undefined;
// Answers a first play's research with one article holding the shared research, so the guide fixture fits it.
function answerResearch(
  fetcher: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>,
  results = [
    {
      url: ARTICLE,
      title: "Water Lilies",
      content: "Monet's pond.",
      raw_content: researchFixture.map((fact) => fact.text).join(" "),
      score: 0.9,
    },
  ],
) {
  vi.stubEnv("TAVILY_API_KEY", "test-tavily");
  vi.stubEnv("FACT_SHEET_MODEL", DEEPSEEK);
  vi.stubEnv("DOCENT_MODEL", DEEPSEEK);
  const answer = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (url.includes("tavily")) return jsonResponse({ results, usage: { credits: 1 } });
    const task = modelTask(url, init);
    if (task === "guideSubject") return chat([]);
    if (task === "factSheet") {
      return chat(researchFixture.map(({ text }) => ({ text })));
    }
    if (task === "docent") {
      return chat([
        { sentence: "Monet painted the lilies and their reflections across the pond.", fact_ids: ["f1"] },
        { sentence: "He returned to the garden again and again to study its changing light.", fact_ids: ["f2"] },
      ]);
    }
    return answer(url, init);
  });
}
const searches = (fetcher: { mock: { calls: unknown[][] } }) =>
  fetcher.mock.calls.filter(([url]) => String(url).includes("tavily")).length;

it("researches a work on its first play and narrates from that research, then replays without researching", async () => {
  const { t, as, args, fetcher } = await setup({ researched: false });
  answerResearch(fetcher);
  expect(await as.query(api.artworks.enrichment, args)).toMatchObject({ narrationAvailable: true });
  expect((await as.query(api.artworks.enrichment, args))?.narrationFacts).toBeUndefined();

  const first = await as.action(api.narration.render, args);
  expect(first).toMatchObject({ sentences: guideFixture, researchUpdatedAt: expect.any(Number) });
  expect(first.facts).toEqual(researchFixture.map(({ id }) => expect.objectContaining({ id, sourceUrl: ARTICLE })));
  await t.finishInProgressScheduledFunctions();
  const researched = searches(fetcher);
  expect(researched).toBeGreaterThan(0);
  expect((await as.query(api.artworks.enrichment, args))?.narrationFacts?.map(({ id }) => id)).toEqual(["f1", "f2"]);

  await as.action(api.narration.render, args);
  expect(searches(fetcher)).toBe(researched);
});

it.each(["rejected", "provider failure"])(
  "uses completed research for the first audio guide when the written docent has a %s",
  async (failure) => {
    const { t, as, args, fetcher } = await setup({ researched: false });
    answerResearch(fetcher);
    const answer = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (modelTask(url, init) === "docent") {
        return failure === "provider failure"
          ? new Response("unavailable", { status: 400 })
          : chat([{ sentence: "This sentence cites an unknown fact.", fact_ids: ["missing"] }]);
      }
      return answer(url, init);
    });
    const first = await as.action(api.narration.render, args);
    await t.finishInProgressScheduledFunctions();
    expect(first.sentences).toEqual(guideFixture);
    expect(first.facts).toHaveLength(researchFixture.length);
    expect(await t.run((ctx) => ctx.db.get("artworks", args.artworkId))).toHaveProperty("docentFailedAt");
    const researched = searches(fetcher);
    expect((await as.action(api.narration.render, args)).renderId).toBe(first.renderId);
    expect(searches(fetcher)).toBe(researched);
  },
);

it.each(["invalidated", "held for review"])(
  "does not narrate research %s while the written docent fails",
  async (change) => {
    const { t, as, args, fetcher, rows } = await setup({ researched: false });
    answerResearch(fetcher);
    const answer = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (url, init) => {
      if (modelTask(url, init) === "docent") {
        if (change === "invalidated") {
          await t.mutation(internal.docent.invalidateDocent, { ...args, includeResearch: true });
        } else {
          await t.run((ctx) => ctx.db.patch("artworks", args.artworkId, { factSheetNeedsReview: true }));
        }
        return new Response("unavailable", { status: 400 });
      }
      return answer(url, init);
    });
    await expect(as.action(api.narration.render, args)).rejects.toMatchObject({ data: { code: "model_error" } });
    expect(await rows()).toEqual([]);
    expect(fetcher.mock.calls.some(([url]) => url.includes("audio/speech"))).toBe(false);
  },
);

it("starts writing the guide once the research is saved, while the written docent is still drafted", async () => {
  const { t, as, args, fetcher } = await setup({ researched: false });
  answerResearch(fetcher);
  const answer = fetcher.getMockImplementation()!;
  let releaseDocent!: () => void;
  const docentHeld = new Promise<void>((resolve) => (releaseDocent = resolve));
  let guideWhileDrafting = false;
  let drafting = false;
  fetcher.mockImplementation(async (url, init) => {
    const task = modelTask(url, init);
    if (task === "docent") {
      drafting = true;
      await docentHeld;
      drafting = false;
    }
    if (task === "audioGuide") {
      guideWhileDrafting ||= drafting;
      releaseDocent();
    }
    return answer(url, init);
  });
  expect((await as.action(api.narration.render, args)).sentences).toEqual(guideFixture);
  await t.finishInProgressScheduledFunctions();
  expect(guideWhileDrafting).toBe(true);
  expect(await t.run((ctx) => ctx.db.get("artworks", args.artworkId))).toHaveProperty("docentUpdatedAt");
});

it("waits for research already in flight, such as a scan's, instead of starting another", async () => {
  vi.useFakeTimers();
  const { t, as, args, artworkId, fetcher } = await setup({ researched: false });
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { enrichClaimedAt: Date.now() }));
  const waiting = as.action(api.narration.render, args);
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetcher).not.toHaveBeenCalled();
  await t.run(async (ctx) => {
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: researchFixture });
    await ctx.db.patch("artworks", artworkId, { enrichClaimedAt: undefined, factSheetUpdatedAt: 5 });
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect((await settle(waiting)).sentences).toEqual(guideFixture);
  expect(searches(fetcher)).toBe(0);
});

it("waits for another research run when it loses the claim after reading missing research", async () => {
  vi.useFakeTimers();
  const { t, as, args, artworkId, fetcher } = await setup({ researched: false });
  // Another listener claims between this request's read and its claim attempt.
  vi.spyOn(docent, "researchArtwork").mockImplementationOnce(async (ctx, id) => {
    await ctx.runMutation(internal.docent.claim, { artworkId: id });
  });
  let settled = false;
  const waiting = as.action(api.narration.render, args).then(
    (value) => {
      settled = true;
      return value;
    },
    (error: unknown) => {
      settled = true;
      return error;
    },
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(settled).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  await t.run(async (ctx) => {
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: researchFixture });
    await ctx.db.patch("artworks", artworkId, { enrichClaimedAt: undefined, factSheetUpdatedAt: 5 });
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(await settle(waiting)).toMatchObject({ sentences: guideFixture });
});

it("narrates from its own research that outlasts the research wait instead of refusing while it finishes", async () => {
  vi.useFakeTimers();
  const { t, as, args, artworkId } = await setup({ researched: false });
  let finishResearch!: () => void;
  const researching = new Promise<void>((resolve) => (finishResearch = resolve));
  const research = vi.spyOn(docent, "researchArtwork").mockImplementationOnce(async (ctx, id) => {
    await ctx.runMutation(internal.docent.claim, { artworkId: id });
    await researching;
  });
  const playing = as.action(api.narration.render, args);
  await vi.waitFor(() => expect(research).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(121_000);
  await t.run(async (ctx) => {
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: researchFixture });
    await ctx.db.patch("artworks", artworkId, { enrichClaimedAt: undefined, factSheetUpdatedAt: 5 });
  });
  finishResearch();
  expect(await settle(playing)).toMatchObject({ sentences: guideFixture });
});

it("tells a first play there is no guide when its research finds nothing to cite, then stops offering one", async () => {
  const { as, args, fetcher } = await setup({ researched: false });
  answerResearch(fetcher, []);
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  expect(fetcher.mock.calls.some(([url]) => url === AI_GATEWAY)).toBe(false);
  expect((await as.query(api.artworks.enrichment, args))?.narrationAvailable).toBe(false);
});

it("streams Harper with the name pronunciations as a live playlist, then shares the stored file across devices", async () => {
  const { t, as, args, artworkId, fetcher, write, say, rows, files } = await setup();
  const held = heldSpeech();
  say.mockResolvedValueOnce(held.response);
  const first = await as.action(api.narration.render, args);
  expect(first).toEqual({
    uri: `https://test.convex.site/narration-playlist?artworkId=${artworkId}&render=${first.renderId}`,
    sentences: guideFixture,
    renderId: expect.any(String),
    live: true,
    // Catalogue lines never reach the guide, so the listener learns only the facts it cites.
    facts: researchFixture.map(({ id, sourceUrl, sourceLabel }) => ({ id, sourceUrl, sourceLabel })),
    researchUpdatedAt: 5,
  });
  held.release();
  await t.finishInProgressScheduledFunctions();
  const playlist = await t.fetch(path(first.uri));
  expect(playlist.headers.get("Content-Type")).toBe("application/vnd.apple.mpegurl");
  const lines = (await playlist.text()).split("\n");
  expect(lines.filter((line) => line.startsWith("#EXTINF"))).toEqual([
    "#EXTINF:2.016,",
    "#EXTINF:2.016,",
    "#EXTINF:1.968,",
  ]);
  expect(lines.at(-2)).toBe("#EXT-X-ENDLIST");
  const other = await seedDevice(t);
  const stored = await other.as.action(api.narration.render, args);
  expect(stored).toEqual({ ...first, uri: expect.not.stringContaining("narration-playlist"), live: false });
  const { storageId } = (await rows())[0];
  const whole = await t.run(async (ctx) => (await fileStorage.get(ctx, storageId!))!.arrayBuffer());
  expect(new Uint8Array(whole)).toEqual(spokenBytes);
  expect(await files()).toHaveLength(4);
  expect(say).toHaveBeenCalledOnce();
  const [url, options] = say.mock.calls[0];
  expect(url).toBe("https://api.speechify.ai/v1/audio/stream/with-timestamps");
  const spoken = JSON.parse(String(options?.body));
  expect(spoken).toMatchObject({
    voice_id: "harper_32",
    model: "simba-3.5",
    input: guideFixture.map((line) => line.sentence).join(" "),
    output_format: "mp3_24000_128",
  });
  expect(spoken.pronunciations).toContainEqual({ text: "Gauguin", ipa: "ɡ oʊ ɡ ˈæ n" });
  const [authoring] = write.mock.calls[0];
  expect(authoring.model).toBe(DEEPSEEK);
  expect(fetcher.mock.calls[0][0]).toBe(AI_GATEWAY);
  // Source names and URLs never reach the writer.
  expect(asked(authoring).research).toEqual(researchFixture.map(({ id, text }) => ({ id, text })));
  expect(JSON.stringify(first)).not.toContain("test-only-secret");
});

it("lets a second device join the playlist while the first is still being spoken", async () => {
  const { t, as, args, write, say } = await setup();
  const held = heldSpeech();
  say.mockResolvedValueOnce(held.response);
  const first = await as.action(api.narration.render, args);
  const other = await seedDevice(t);
  expect(await other.as.action(api.narration.render, args)).toEqual(first);
  const open = await (await t.fetch(path(first.uri))).text();
  expect(open).not.toContain("#EXT-X-ENDLIST");
  expect(open.match(/#EXTINF/g)).toHaveLength(1);
  held.release();
  await t.finishInProgressScheduledFunctions();
  expect(write).toHaveBeenCalledTimes(DRAFTS);
  expect(say).toHaveBeenCalledOnce();
});

it("drops the live segments an hour after the whole file is stored", async () => {
  const { t, artworkId, rows, files, render } = await setup();
  const first = await render();
  const [drop] = await t.run((ctx) =>
    ctx.db.system
      .query("_scheduled_functions")
      .filter((q) => q.eq(q.field("name"), "narration:dropSegments"))
      .collect(),
  );
  expect(drop.args).toEqual([{ artworkId, claim: first.renderId }]);
  expect(drop.scheduledTime).toBeGreaterThan(Date.now() + 59 * 60_000);
  expect((await rows())[0].segments).toHaveLength(3);
  await t.mutation(internal.narration.dropSegments, drop.args[0]);
  expect((await rows())[0].segments).toBeUndefined();
  expect(await files()).toHaveLength(1);
  expect((await t.fetch(`/narration-playlist?artworkId=${artworkId}&render=${first.renderId}`)).status).toBe(404);
});

it("does not serve a playlist for a malformed artwork or another render", async () => {
  const { t, artworkId, render } = await setup();
  const first = await render();
  const url = new URL(`https://test.convex.site/narration-playlist?artworkId=${artworkId}&render=${first.renderId}`);
  expect((await t.fetch(`${url.pathname}?artworkId=not-an-id&render=${first.renderId}`)).status).toBe(404);
  url.searchParams.set("render", "another-render");
  expect((await t.fetch(url.pathname + url.search)).status).toBe(404);
});

it("rejects unauthenticated, unregistered and banned callers before spending", async () => {
  const { t, as, args, deviceId, fetcher } = await setup();
  await expect(t.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "unauthenticated" },
  });
  const unknown = await signIn(t);
  await expect(unknown.as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "device_not_registered" },
  });
  await t.run((ctx) => ctx.db.patch("devices", deviceId, { banned: true }));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "device_banned" },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects facts under review, catalogue-only research and retired artworks before spending", async () => {
  const { t, as, args, artworkId, fetcher } = await setup();
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { factSheetNeedsReview: true }));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  await t.run(async (ctx) => {
    await ctx.db.patch("artworks", artworkId, { factSheetNeedsReview: undefined });
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: [catalogueFact] });
  });
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  await t.run(async (ctx) => {
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: researchFixture });
    await ctx.db.patch("artworks", artworkId, { retiredAt: Date.now() });
  });
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("is independent of the written docent and re-renders only when the research is rewritten", async () => {
  const { t, artworkId, fetcher, write, say, rows, files, render } = await setup();
  await t.run((ctx) => patchArtworkContent(ctx, { _id: artworkId }, { docent: undefined }));
  const first = await render();
  await t.run((ctx) =>
    patchArtworkContent(
      ctx,
      { _id: artworkId },
      {
        docent: {
          en: [{ sentence: "Changed written docent.", factIds: ["f1"] }],
        },
      },
    ),
  );
  expect((await render()).renderId).toBe(first.renderId);
  const previous = await files();
  const updatedFacts = researchFixture.map((fact) => ({
    ...fact,
    text: `${fact.text} Corrected evidence.`,
  }));
  await t.run(async (ctx) => {
    await patchArtworkContent(ctx, { _id: artworkId }, { factSheet: updatedFacts });
    await ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: 6 });
  });
  const updated = await render();
  expect(updated.renderId).not.toBe(first.renderId);
  expect(JSON.stringify(asked(write.mock.lastCall![0]).research)).toContain("Corrected evidence.");
  expect(write).toHaveBeenCalledTimes(2 * DRAFTS);
  expect(say).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.every(([url]) => !url.includes("tavily"))).toBe(true);
  expect(await rows()).toHaveLength(1);
  const remaining = new Set((await files()).map((file) => file._id));
  expect(previous.filter((file) => remaining.has(file._id))).toEqual([]);
});

it("re-renders from corrected artwork metadata even when the research is unchanged", async () => {
  const { t, as, artworkId, say, render } = await setup();
  const first = await render();
  await t.run((ctx) =>
    ctx.db.patch("artworks", artworkId, {
      title: "Nymphéas",
      artist: "Attributed to Claude Monet",
      date: "1917",
    }),
  );
  const opening = "Attributed to Claude Monet. Nymphéas. Dated 1917.";
  expect((await as.query(api.artworks.enrichment, { artworkId }))?.narrationOpening).toBe(opening);
  const updated = await render();
  expect(updated.renderId).not.toBe(first.renderId);
  expect(updated.sentences).toEqual([{ sentence: opening, factIds: [], section: "hook" }, ...guideBodyFixture]);
  expect(say).toHaveBeenCalledTimes(2);
  expect(
    JSON.parse(String(say.mock.calls[1][1]?.body)).input.startsWith(`${opening} ${guideBodyFixture[0].sentence}`),
  ).toBe(true);
});

it("speaks the kept script again for a new voice and rewrites it only for a new guide model", async () => {
  const { t, write, say, rows, render } = await setup();
  const first = await render();
  const entry = (await rows())[0];
  await t.run((ctx) => ctx.db.patch("narrationAudio", entry._id, { voice: "previous-voice" }));
  const respoken = await render();
  expect(respoken.renderId).not.toBe(first.renderId);
  expect(respoken.sentences).toEqual(first.sentences);
  // Speech only: the voice change costs no model call.
  expect(say).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("narrationAudio").take(1))[0];
    await ctx.db.patch("narrationAudio", row._id, { guideModel: "previous-model" });
  });
  await render();
  expect(write).toHaveBeenCalledTimes(2 * DRAFTS);
  expect(say).toHaveBeenCalledTimes(3);
});

it("tells the client which render is current only once its file is stored and while it is fresh", async () => {
  const { t, as, args, artworkId, say } = await setup();
  const held = heldSpeech();
  say.mockResolvedValueOnce(held.response);
  const current = async () => (await as.query(api.artworks.enrichment, { artworkId }))?.narrationRenderId;
  expect(await current()).toBeUndefined();
  const first = await as.action(api.narration.render, args);
  expect(await current()).toBeUndefined();
  held.release();
  await t.finishInProgressScheduledFunctions();
  expect(await current()).toBe(first.renderId);
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: 6 }));
  expect(await current()).toBeUndefined();
});

it("clears every rendering and its audio so the next play renders again", async () => {
  const { t, write, say, rows, files, render } = await setup();
  const first = await render();
  expect(await t.mutation(internal.narration.clear, {})).toBe(1);
  expect(await rows()).toHaveLength(0);
  expect(await files()).toEqual([]);
  expect((await render()).renderId).not.toBe(first.renderId);
  expect(write).toHaveBeenCalledTimes(2 * DRAFTS);
  expect(say).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "keeps the script and retries speech with the author provider configured=%s",
  async (configured) => {
    const { as, args, write, say, rows, render, t } = await setup();
    say.mockResolvedValueOnce(new Response("Sensitive provider error", { status: 429 }));
    const failure = await as.action(api.narration.render, args).catch((error: unknown) => error);
    expect(failure).toMatchObject({ data: { code: "narration_provider_failed" } });
    expect(JSON.stringify(failure)).not.toContain("Sensitive");
    await t.finishInProgressScheduledFunctions();
    const [kept] = await rows();
    expect(kept).toMatchObject({ sentences: guideFixture });
    expect(kept).not.toHaveProperty("claim");
    expect(kept).not.toHaveProperty("segments");
    vi.stubEnv("AI_GATEWAY_API_KEY", configured ? "test-gateway-secret" : "");
    expect((await render()).uri).toBeTruthy();
    // The retry paid for speech only.
    expect(say).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(DRAFTS);
  },
);

it("cancels speech after a segment upload fails and keeps its script for retry", async () => {
  const { t, as, args, write, say, rows, render } = await setup();
  const held = heldSpeech();
  say.mockResolvedValueOnce(held.response);
  vi.mocked(r2.put).mockRejectedValueOnce(new Error("Storage unavailable"));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_provider_failed" },
  });
  held.release();
  await t.finishInProgressScheduledFunctions();
  expect(held.cancel).toHaveBeenCalledOnce();
  expect((await rows())[0].sentences).toEqual(guideFixture);
  expect((await render()).sentences).toEqual(guideFixture);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
});

it.each(["first byte", "stream idle"])("reports a speech %s timeout and releases its claim", async (stage) => {
  vi.useFakeTimers();
  const { t, as, args, fetcher, rows } = await setup();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  await as.mutation(internal.narration.claim, { ...args, claim: "timed-out" });
  await t.run(async (ctx) => {
    const entry = (await ctx.db.query("narrationAudio").take(1))[0];
    await ctx.db.patch("narrationAudio", entry._id, { sentences: guideFixture });
  });
  fetcher.mockImplementation(async (url, init) => {
    if (url.includes("ingest.sentry.io")) return new Response("{}", { status: 200 });
    const aborted = () => Object.assign(new Error("Aborted"), { name: "AbortError" });
    if (stage === "first byte") {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(aborted()));
      });
    }
    return speechResponse(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(speechChunk(spokenBytes.subarray(0, 100 * FRAME_BYTES))));
          init?.signal?.addEventListener("abort", () => controller.error(aborted()));
        },
      }),
    );
  });
  const speaking = t.action(internal.narration.speak, { ...args, claim: "timed-out", input: "Private test script." });
  await vi.advanceTimersByTimeAsync(21_000);
  await speaking;
  expect((await rows())[0]).toMatchObject({ sentences: guideFixture });
  expect((await rows())[0].claim).toBeUndefined();
  expect((await rows())[0].segments).toBeUndefined();
  const reports = fetcher.mock.calls.filter(([url]) => url.includes("ingest.sentry.io"));
  expect(reports).toHaveLength(1);
  const event = JSON.parse(String(reports[0][1]?.body).split("\n")[2]);
  expect(event.tags).toMatchObject({
    operation: "narration.speak",
    error_code: "narration_provider_failed",
    reason: "timeout",
  });
  expect(JSON.stringify(event)).not.toContain("Private test script");
});

it("cancels speech immediately when a later upload fails before an earlier upload finishes", async () => {
  const { t, as, args, say, rows, files } = await setup();
  const held = heldSpeech("finish", 200);
  say.mockResolvedValueOnce(held.response);
  let release!: () => void;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(r2.put)
    .mockImplementationOnce(() => first)
    .mockRejectedValueOnce(new Error("Second segment failed"));
  const playing = as.action(api.narration.render, args).catch((error: unknown) => error);
  try {
    await vi.waitFor(() => expect(held.cancel).toHaveBeenCalledOnce());
  } finally {
    release();
    held.release();
    await playing;
    await t.finishInProgressScheduledFunctions();
  }
  expect(await playing).toMatchObject({ data: { code: "narration_provider_failed" } });
  expect((await rows())[0]).toMatchObject({ sentences: guideFixture });
  expect((await rows())[0].claim).toBeUndefined();
  expect(await files()).toEqual([]);
});

it("settles pending uploads before releasing a failed speech stream's claim", async () => {
  const { t, as, args, say, rows } = await setup();
  const held = heldSpeech("fail");
  say.mockResolvedValueOnce(held.response);
  let release!: () => void;
  let uploading!: () => void;
  const started = new Promise<void>((resolve) => {
    uploading = resolve;
  });
  const stored = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(r2.put).mockImplementationOnce(() => {
    uploading();
    return stored;
  });
  const playing = as.action(api.narration.render, args).catch((error: unknown) => error);
  await started;
  held.release();
  let finished = false;
  const speaking = t.finishInProgressScheduledFunctions().then(() => {
    finished = true;
  });
  try {
    await vi.waitFor(() => expect(say).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(false);
  } finally {
    release();
    await speaking;
    await playing;
  }
  expect((await rows())[0].claim).toBeUndefined();
  expect((await rows())[0].segments).toBeUndefined();
});

it.each([
  ["truncated", "truncated"],
  ["provider error", "bad_response"],
] as const)("discards a %s stream and retries only speech", async (ending, reason) => {
  const { t, as, args, fetcher, write, say, rows, render } = await setup();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const held = heldSpeech(ending);
  say.mockResolvedValueOnce(held.response);
  const live = await as.action(api.narration.render, args);
  held.release();
  await t.finishInProgressScheduledFunctions();
  const [entry] = await rows();
  expect(entry.storageId).toBeUndefined();
  expect(entry.claim).toBeUndefined();
  expect((await t.fetch(path(live.uri))).status).toBe(404);
  const report = fetcher.mock.calls.find(([url]) => url.includes("ingest.sentry.io"));
  expect(JSON.parse(String(report?.[1]?.body).split("\n")[2]).tags).toMatchObject({
    operation: "narration.speak",
    error_code: "narration_provider_failed",
    reason,
  });
  expect((await render()).renderId).not.toBe(live.renderId);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
});

it("keeps cut-off speech private for a day, then deletes unreported segments", async () => {
  const { t, as, args, say, rows, files } = await setup();
  const held = heldSpeech("fail");
  say.mockResolvedValueOnce(held.response);
  const live = await as.action(api.narration.render, args);
  expect(await files()).toHaveLength(1);
  held.release();
  await t.finishInProgressScheduledFunctions();
  expect((await rows()).map((row) => [row.claim, row.segments, row.sentences?.length])).toEqual([
    [undefined, undefined, guideFixture.length],
  ]);
  const retained = await files();
  expect(retained).toHaveLength(1);
  expect(retained[0].publicDownload).toBe(false);
  const [failure] = await t.run((ctx) => ctx.db.query("narrationFailures").collect());
  expect(failure.renderId).toBe(live.renderId);
  expect(failure.expiresAt).toBeGreaterThan(Date.now() + 23 * 60 * 60_000);
  expect((await t.fetch(path(live.uri))).status).toBe(404);
  await t.run((ctx) => ctx.db.patch("narrationFailures", failure._id, { expiresAt: Date.now() - 1 }));
  await t.mutation(internal.retention.expireBatch, {});
  expect(await t.run((ctx) => fileStorage.getMetadata(ctx, retained[0]._id))).toBeNull();
});

it("allows only one generation claim and rejects a late completion after a stale claim is replaced", async () => {
  const { t, as, args, rows } = await setup();
  const first = await as.mutation(internal.narration.claim, {
    ...args,
    claim: "first",
  });
  const second = await as.mutation(internal.narration.claim, {
    ...args,
    claim: "second",
  });
  expect(first.owned).toBe(true);
  expect(second.owned).toBe(false);
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("narrationAudio").take(1))[0];
    await ctx.db.patch("narrationAudio", row._id, { claimedAt: Date.now() - 181_000 });
  });
  expect(
    (
      await as.mutation(internal.narration.claim, {
        ...args,
        claim: "replacement",
      })
    ).owned,
  ).toBe(true);
  const storageId = await t.run((ctx) => fileStorage.store(ctx, new Blob(["obsolete"])));
  await t.mutation(internal.narration.finish, { ...args, claim: "first", storageId });
  expect(await t.run((ctx) => fileStorage.get(ctx, storageId))).toBeNull();
  const entries = await rows();
  expect(entries).toHaveLength(1);
  expect(entries[0].claim).toBe("replacement");
  expect(entries[0].storageId).toBeUndefined();
});

it("takes over a shared generation once its owner releases it instead of waiting out the poll", async () => {
  vi.useFakeTimers();
  const { t, as, args, fetcher, say } = await setup();
  expect((await as.mutation(internal.narration.claim, { ...args, claim: "failing" })).owned).toBe(true);
  const waiting = as.action(api.narration.render, args);
  await vi.advanceTimersByTimeAsync(3000);
  expect(fetcher).not.toHaveBeenCalled();
  await t.mutation(internal.narration.finish, { ...args, claim: "failing" });
  await vi.advanceTimersByTimeAsync(2000);
  expect((await settle(waiting)).sentences).toEqual(guideFixture);
  expect(say).toHaveBeenCalledOnce();
});

it("stops showing a crashed render's transcript as being written once its lease ends, unless renewed", async () => {
  vi.useFakeTimers();
  const { t, as, args } = await setup();
  await as.mutation(internal.narration.claim, { ...args, claim: "crashed" });
  const writing = async () => (await as.query(api.artworks.enrichment, args))?.narrationWriting;
  expect(await writing()).toBe(true);
  await vi.advanceTimersByTimeAsync(100_000);
  await as.mutation(internal.narration.renewClaim, { ...args, claim: "crashed" });
  await vi.advanceTimersByTimeAsync(81_000);
  await t.finishInProgressScheduledFunctions();
  expect(await writing()).toBe(true);
  await vi.advanceTimersByTimeAsync(100_000);
  await t.finishInProgressScheduledFunctions();
  expect(await writing()).toBe(false);
});

it("does not pay for research again on a play within an hour of a failed run", async () => {
  const { t, as, args, artworkId, fetcher } = await setup({ researched: false });
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { docentFailedAt: Date.now() }));
  expect(await as.query(api.artworks.enrichment, args)).toMatchObject({ narrationAvailable: false });
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("takes over a generation whose owner stopped renewing its claim", async () => {
  vi.useFakeTimers();
  const { as, args, fetcher } = await setup();
  expect((await as.mutation(internal.narration.claim, { ...args, claim: "stuck" })).owned).toBe(true);
  const waiting = as.action(api.narration.render, args);
  await vi.advanceTimersByTimeAsync(179_000);
  expect(fetcher).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect((await settle(waiting)).sentences).toEqual(guideFixture);
});

// A claim whose script is written; the returned function appends a segment as `speak` would.
async function scriptedClaim({ t, as, args }: Awaited<ReturnType<typeof setup>>, claim: string) {
  await as.mutation(internal.narration.claim, { ...args, claim });
  await t.run(async (ctx) => {
    const entry = (await ctx.db.query("narrationAudio").take(1))[0];
    await ctx.db.patch("narrationAudio", entry._id, { sentences: guideFixture });
  });
  return async () => {
    const segment = new Blob([spokenBytes.subarray(0, FRAME_BYTES)], { type: "audio/mpeg" });
    const storageId = await t.run((ctx) => fileStorage.store(ctx, segment));
    return t.mutation(internal.narration.appendSegment, { ...args, claim, segment: { storageId, duration: 2.016 } });
  };
}

it("lets another listener join a stream that keeps speaking past the lease it was claimed with", async () => {
  vi.useFakeTimers();
  const setUp = await setup();
  const append = await scriptedClaim(setUp, "speaking");
  await vi.advanceTimersByTimeAsync(170_000);
  expect(await append()).toBe(true);
  await vi.advanceTimersByTimeAsync(20_000);
  await setUp.t.finishInProgressScheduledFunctions();
  const other = await seedDevice(setUp.t);
  expect(await other.as.mutation(internal.narration.claim, { ...setUp.args, claim: "joining" })).toMatchObject({
    owned: false,
    audio: { renderId: "speaking", live: true },
  });
  expect(await append()).toBe(true);
});

it("releases a stream that stopped speaking once its lease ends, keeping the script and the cut-off audio", async () => {
  vi.useFakeTimers();
  const setUp = await setup();
  const { t, artworkId, rows } = setUp;
  const append = await scriptedClaim(setUp, "stalled");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await append()).toBe(true);
  await vi.advanceTimersByTimeAsync(175_000);
  await t.finishInProgressScheduledFunctions();
  expect((await rows())[0].claim).toBe("stalled");
  await vi.advanceTimersByTimeAsync(10_000);
  await t.finishInProgressScheduledFunctions();
  expect((await rows()).map((row) => [row.claim, row.segments, row.sentences])).toEqual([
    [undefined, undefined, guideFixture],
  ]);
  const [failure] = await t.run((ctx) => ctx.db.query("narrationFailures").collect());
  expect(failure.renderId).toBe("stalled");
  expect((await t.fetch(`/narration-playlist?artworkId=${artworkId}&render=stalled`)).status).toBe(404);
});

it("keeps a finished render when its claim's lease check comes due", async () => {
  const { t, args, rows, render } = await setup();
  const first = await render();
  const [entry] = await rows();
  await t.run((ctx) => ctx.db.patch("narrationAudio", entry._id, { claimedAt: Date.now() - 181_000 }));
  await t.mutation(internal.narration.expireClaim, { ...args, claim: first.renderId });
  expect(await rows()).toEqual([{ ...entry, claimedAt: expect.any(Number) }]);
});

it("reports a listener left waiting behind a generation that keeps its claim without speaking, naming the artwork", async () => {
  vi.useFakeTimers();
  const { as, args, artworkId, fetcher } = await setup();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  expect((await as.mutation(internal.narration.claim, { ...args, claim: "stuck" })).owned).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  const timers = vi.getTimerCount();
  const waiting = as.action(api.narration.render, args).catch((error: unknown) => error);
  // The listener must start polling before time advances, or the claim lapses before it gives up.
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(timers));
  await vi.advanceTimersByTimeAsync(100_000);
  await as.mutation(internal.narration.renewClaim, { ...args, claim: "stuck" });
  await vi.advanceTimersByTimeAsync(100_000);
  expect(await settle(waiting)).toMatchObject({ data: { code: "narration_busy" } });
  const [url, init] = fetcher.mock.calls.at(-1) as unknown as [string, RequestInit];
  expect(url).toContain("ingest.sentry.io");
  const event = JSON.parse(String(init.body).split("\n")[2]);
  expect(event.tags).toMatchObject({
    operation: "narration.render",
    error_code: "narration_busy",
    artwork_id: artworkId,
  });
});

it("deletes its speech when the research changes while it is being spoken", async () => {
  const { t, as, args, artworkId, say, rows, files } = await setup();
  const held = heldSpeech();
  say.mockResolvedValueOnce(held.response);
  const live = await as.action(api.narration.render, args);
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: 6 }));
  held.release();
  await t.finishInProgressScheduledFunctions();
  expect(await rows()).toHaveLength(0);
  expect(await files()).toEqual([]);
  expect((await t.fetch(path(live.uri))).status).toBe(404);
});

// Each draft as the writer's answer; a request past the last one gets the last again.
const drafts = (...scripts: (typeof script)[]) => {
  let next = 0;
  return async () => completion(scripts[Math.min(next++, scripts.length - 1)]);
};
const announced = (line: string) => [
  ...script.slice(0, 9),
  { sentence: line, fact_ids: ["f1"], support: supportFor.f1 },
];
const inventedCitation = [{ sentence: "An unsupported story.", fact_ids: ["invented"], support: "unsupported" }];
const tiny = script.slice(0, 1);

it("writes several different drafts from the same request and speaks the one that sounds most like a person", async () => {
  const { t, write, check, say, render } = await setup();
  const stiff = announced("That's the surprise: it isn't just a pond, it is a testament to the garden around it.");
  write.mockImplementation(drafts(stiff, stiff, script, stiff));
  expect((await render()).sentences).toEqual(guideFixture);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
  expect(check).toHaveBeenCalledTimes(DRAFTS);
  expect(say).toHaveBeenCalledOnce();
  const [draft] = write.mock.calls[0];
  // Without some temperature every draft would be the same one.
  expect(draft.reasoning_effort).toBe("none");
  expect(check.mock.calls[0][0].reasoning_effort).toBe("none");
  expect(draft.temperature).toBeGreaterThan(0);
  expect(draft.messages.map(({ role }) => role)).toEqual([
    "system",
    ...Array.from({ length: 3 }, () => ["user", "assistant"]).flat(),
    "user",
  ]);
  expect(check.mock.calls[0][0].temperature).toBe(0);
  expect((await readSpend(t))?.tokenFactoryCalls).toBe(2 * DRAFTS);
});

it("never speaks a sentence the fact check could not find in the research", async () => {
  const { check, render } = await setup();
  const [flagged] = guideFixture.slice(-2);
  check.mockImplementation(async (request) => verdicts(request, flagged.sentence));
  expect((await render()).sentences).toEqual(guideFixture.filter((line) => line !== flagged));
});

it("prefers a draft the fact check left whole over one it cut", async () => {
  const { write, check, render } = await setup();
  const invented = "He painted it in the evening, and the light of Giverny was fading on the pond by then.";
  const changed = script.with(4, { ...script[4], sentence: invented });
  write.mockImplementation(drafts(changed, script));
  check.mockImplementation(async (request) => verdicts(request, invented));
  expect((await render()).sentences).toEqual(guideFixture);
});

it("discards a draft whose evidence is not copied from the research without checking it", async () => {
  const { t, write, check, render } = await setup();
  const invented = script.map((line) => ({ ...line, support: "lilies float serenely" }));
  write.mockImplementation(drafts(invented, invented, script));
  expect((await render()).sentences).toEqual(guideFixture);
  expect(check).toHaveBeenCalledTimes(DRAFTS - 2);
  expect((await readSpend(t))?.tokenFactoryCalls).toBe(2 * DRAFTS - 2);
});

it("counts in-flight retries and stops late checks and retries when speech starts", async () => {
  vi.useFakeTimers();
  const { t, as, args, write, check, fetcher } = await setup();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const late = async () => {
    await held;
    return completion();
  };
  const busy = (seconds: string) => new Response("busy", { status: 429, headers: { "retry-after": seconds } });
  write
    .mockImplementationOnce(late)
    .mockResolvedValueOnce(busy("0"))
    .mockResolvedValueOnce(busy("5"))
    .mockResolvedValueOnce(completion())
    .mockResolvedValueOnce(completion())
    .mockResolvedValueOnce(completion())
    .mockImplementationOnce(late);
  const started = Date.now();
  expect((await settle(as.action(api.narration.render, args))).sentences).toEqual(guideFixture);
  expect(Date.now() - started).toBeLessThan(5000);
  expect(fetcher.mock.calls.filter(([url, init]) => url === AI_GATEWAY && init?.signal?.aborted)).toHaveLength(2);
  release();
  await vi.advanceTimersByTimeAsync(6000);
  expect(write).toHaveBeenCalledTimes(DRAFTS + 1);
  expect(check).toHaveBeenCalledTimes(3);
  expect((await readSpend(t))?.tokenFactoryCalls).toBe(write.mock.calls.length + check.mock.calls.length);
  expect(fetcher.mock.calls.some(([url]) => url.includes("sentry.io"))).toBe(false);
});

it("reports one unexpected failure while still speaking a good draft", async () => {
  const { fetcher, write, render } = await setup();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  write
    .mockResolvedValueOnce(completion(tiny))
    .mockRejectedValueOnce(new Error("private upstream details"))
    .mockRejectedValueOnce(new Error("disconnected"));
  expect((await render()).sentences).toEqual(guideFixture);
  const reports = fetcher.mock.calls.filter(([url]) => url.includes("sentry.io"));
  expect(reports).toHaveLength(1);
  expect(reports[0][1]?.body).toContain('"reason":"fetch_failed"');
  expect(reports[0][1]?.body).not.toContain("private upstream details");
});

it("writes a second round when no draft of the first is usable", async () => {
  const { t, write, render } = await setup();
  write.mockImplementation(drafts(...Array.from({ length: DRAFTS }, () => tiny), script));
  expect((await render()).sentences).toEqual(guideFixture);
  expect(write).toHaveBeenCalledTimes(2 * DRAFTS);
  // Too short to speak only shows once a draft has been checked.
  expect((await readSpend(t))?.tokenFactoryCalls).toBe(4 * DRAFTS);
});

it("writes again when every draft stalled at the token cap", async () => {
  const { t, write, render } = await setup();
  for (let draft = 0; draft < DRAFTS; draft++) write.mockResolvedValueOnce(chat({ story: [] }, "length"));
  expect((await render()).sentences).toEqual(guideFixture);
  expect((await readSpend(t))?.tokenFactoryCalls).toBe(3 * DRAFTS);
});

it("rejects invented citations before generating speech and lets one more play try again", async () => {
  const { as, args, write, say, rows } = await setup();
  write.mockImplementation(drafts(inventedCitation));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "model_error" },
  });
  expect(write).toHaveBeenCalledTimes(2 * DRAFTS);
  expect(say).not.toHaveBeenCalled();
  expect((await rows()).map((row) => [row.claim, row.scriptFailures])).toEqual([[undefined, 1]]);
  write.mockImplementation(drafts(script));
  expect((await as.action(api.narration.render, args)).sentences).toEqual(guideFixture);
});

it("stops paying for a script that failed on two plays of the same research until the research changes", async () => {
  const { t, as, args, artworkId, write, rows } = await setup();
  write.mockImplementation(drafts(tiny));
  for (let play = 0; play < 2; play++) {
    await expect(as.action(api.narration.render, args)).rejects.toMatchObject({ data: { code: "model_error" } });
  }
  expect(write).toHaveBeenCalledTimes(4 * DRAFTS);
  expect((await rows())[0].scriptFailures).toBe(2);
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  expect(write).toHaveBeenCalledTimes(4 * DRAFTS);
  expect(await as.query(api.artworks.enrichment, args)).toMatchObject({ narrationAvailable: false });
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: 6 }));
  expect(await as.query(api.artworks.enrichment, args)).toMatchObject({ narrationAvailable: true });
  write.mockImplementation(drafts(script));
  expect((await as.action(api.narration.render, args)).sentences).toEqual(guideFixture);
});

it("keeps counting failed scripts for the same research across a play whose writer failed another way", async () => {
  const { as, args, write, rows } = await setup();
  write.mockImplementation(drafts(tiny));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({ data: { code: "model_error" } });
  write.mockImplementation(async () => new Response("unavailable", { status: 400 }));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({ data: { code: "model_error" } });
  // A provider that refuses every request would refuse a second round too.
  expect(write).toHaveBeenCalledTimes(3 * DRAFTS);
  expect((await rows()).map((row) => [row.claim, row.scriptFailures])).toEqual([[undefined, 1]]);
  write.mockImplementation(drafts(tiny));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({ data: { code: "model_error" } });
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "narration_unavailable" },
  });
  expect(write).toHaveBeenCalledTimes(5 * DRAFTS);
});

it("speaks a good draft even when the provider refused the others", async () => {
  const { write, render } = await setup();
  for (let draft = 1; draft < DRAFTS; draft++) {
    write.mockResolvedValueOnce(new Response("unavailable", { status: 400 }));
  }
  expect((await render()).sentences).toEqual(guideFixture);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
});

it.each(["SPEECHIFY_API_KEY", "AI_GATEWAY_API_KEY"])(
  "reports missing %s to Sentry and releases the claim before spending",
  async (key) => {
    const { as, args, fetcher, rows } = await setup();
    vi.stubEnv("NEBIUS_API_KEY", "test-nebius-secret");
    vi.stubEnv(key, "");
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
    await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
      data: { code: "narration_not_configured" },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("ingest.sentry.io");
    expect(String(init.body)).toContain('"operation":"narration.render"');
    expect(String(init.body)).toContain('"value":"narration_not_configured"');
    expect(await rows()).toHaveLength(0);
  },
);

it("observes the existing model spend cap before authoring or speaking", async () => {
  const { as, args, fetcher } = await setup();
  vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "0");
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "spend_cap" },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("refuses a tiny script instead of synthesizing another ten-second guide", async () => {
  const { as, args, write, say, rows } = await setup();
  write.mockImplementation(drafts(tiny));
  await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
    data: { code: "model_error" },
  });
  expect(say).not.toHaveBeenCalled();
  expect((await rows()).map((row) => [row.sentences, row.segments, row.storageId])).toEqual([
    [undefined, undefined, undefined],
  ]);
});

it.each([
  ["transcript", "wrongFacts"],
  ["transcript", "offensive"],
  ["audio", "glitches"],
  ["audio", "mispronounced"],
  ["audio", "mismatch"],
] as const)("saves a %s report for %s while preserving the script and playable audio", async (kind, reason) => {
  const { t, as, artworkId, write, say, rows, files, render } = await setup();
  const first = await render();
  const beforeRows = await rows();
  const beforeFiles = await files();
  const scheduled = () => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const beforeScheduled = await scheduled();
  const { reportId } = await as.mutation(api.reports.submit, {
    target: kind === "audio" ? { kind, artworkId, renderId: first.renderId } : { kind, artworkId },
    reason,
    details: "Please review this guide.",
  });
  expect(await t.query(internal.review.getReport, { reportId })).toMatchObject({
    reason,
    details: "Please review this guide.",
    status: "open",
    evidence:
      kind === "transcript"
        ? { kind, artworkId, sentences: guideFixture.map(({ sentence }) => sentence) }
        : { kind, artworkId, renderId: first.renderId, speechModel: SPEECH_MODEL, voice: SPEECH_VOICE },
  });
  expect(await rows()).toEqual(beforeRows);
  expect(await files()).toEqual(
    beforeFiles.map((file) => ({
      ...file,
      refCount: file.refCount + (kind === "audio" && file._id === beforeRows[0].storageId ? 1 : 0),
    })),
  );
  expect(await scheduled()).toEqual(beforeScheduled);
  const next = await render();
  expect(next.renderId).toBe(first.renderId);
  expect(next.sentences).toEqual(first.sentences);
  expect(write).toHaveBeenCalledTimes(DRAFTS);
  expect(say).toHaveBeenCalledOnce();
});

it.each(["docent", "transcript", "audio"] as const)(
  "revokes playing audio and cancels its generation when a %s report is removed",
  async (kind) => {
    const { t, as, artworkId, args, say, rows } = await setup();
    const held = heldSpeech();
    say.mockResolvedValueOnce(held.response);
    const live = await as.action(api.narration.render, args);
    const [entry] = await rows();
    const segmentId = entry.segments![0].storageId;
    const { reportId } = await as.mutation(api.reports.submit, {
      target: kind === "audio" ? { kind, artworkId, renderId: live.renderId } : { kind, artworkId },
      reason: kind === "audio" ? "glitches" : "offensive",
    });
    await t.mutation(internal.review.decideReport, {
      reportId,
      operator: "reviewer",
      decision: "remove",
      reason: "Confirmed",
    });
    expect((await t.fetch(path(live.uri))).status).toBe(404);
    expect(await t.query(internal.files.downloadable, { id: segmentId })).toBeNull();
    expect(await t.query(internal.narration.progress, { artworkId, claim: live.renderId })).toBeNull();
    held.release();
    await t.finishInProgressScheduledFunctions();
    expect(await rows()).toHaveLength(0);
    await expect(as.action(api.narration.render, args)).rejects.toMatchObject({
      data: { code: "narration_unavailable" },
    });
    expect(await t.run(async (ctx) => !!(await fileStorage.get(ctx, segmentId)))).toBe(kind === "audio");
  },
);

it("retains reported audio and transcript through cache replacement and clearing", async () => {
  const { t, as, artworkId, rows, render } = await setup();
  const first = await render();
  const [{ storageId }] = await rows();
  const target = { kind: "audio" as const, artworkId, renderId: first.renderId };
  const { reportId } = await as.mutation(api.reports.submit, { target, reason: "mismatch" });
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { factSheetUpdatedAt: 6 }));
  const replacement = await render();
  expect(replacement.renderId).not.toBe(first.renderId);
  await t.mutation(internal.narration.clear, {});
  const retained = await t.run(async (ctx) => (await fileStorage.get(ctx, storageId!))!.arrayBuffer());
  expect(new Uint8Array(retained)).toEqual(spokenBytes);
  expect(await t.query(internal.files.downloadable, { id: storageId! })).toBeNull();
  expect(await t.query(internal.review.getReport, { reportId })).toMatchObject({
    status: "open",
    evidence: {
      renderId: first.renderId,
      fileIds: [storageId],
      sentences: first.sentences.map(({ sentence }) => sentence),
    },
  });
  expect(await t.action(internal.review.reportAudio, { reportId })).toEqual([`https://r2.test/download/${storageId}`]);
});

it("reports the failed render after another listener retries and retains its evidence past expiry", async () => {
  const { t, as, artworkId, args, say, render } = await setup();
  const held = heldSpeech("fail");
  say.mockResolvedValueOnce(held.response);
  const live = await as.action(api.narration.render, args);
  held.release();
  await t.finishInProgressScheduledFunctions();
  const replacement = await render();
  expect(replacement.renderId).not.toBe(live.renderId);
  const input = { target: { kind: "audio" as const, artworkId, renderId: live.renderId }, reason: "glitches" as const };
  const { reportId } = await as.mutation(api.reports.submit, input);
  expect(await as.mutation(api.reports.submit, input)).toEqual({ reportId });
  const [failure] = await t.run((ctx) => ctx.db.query("narrationFailures").collect());
  await t.run((ctx) => ctx.db.patch("narrationFailures", failure._id, { expiresAt: Date.now() - 1 }));
  await t.mutation(internal.retention.expireBatch, {});
  expect(await t.run(async (ctx) => (await fileStorage.get(ctx, failure.fileIds[0]))?.size ?? 0)).toBeGreaterThan(0);
  expect(await t.query(internal.review.getReport, { reportId })).toMatchObject({
    evidence: { renderId: live.renderId, fileIds: failure.fileIds },
  });
  expect(await t.query(internal.files.downloadable, { id: failure.fileIds[0] })).toBeNull();
  const other = await seedDevice(t);
  await expect(other.as.mutation(api.reports.submit, input)).rejects.toMatchObject({ data: { code: "not_found" } });
});

it("rejects an audio report for another artwork's render", async () => {
  const { t, as, render } = await setup();
  const first = await render();
  const { artworkId } = await t.run((ctx) => seedArtworkWithObject(ctx));
  await expect(
    as.mutation(api.reports.submit, {
      target: { kind: "audio", artworkId, renderId: first.renderId },
      reason: "glitches",
    }),
  ).rejects.toMatchObject({ data: { code: "not_found" } });
});
