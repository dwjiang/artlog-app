import type { Infer } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { capturePages, listingHash, listingText } from "./lib/exhibitionListings";
import type { exhibitionSource } from "./lib/exhibitionSourceValidators";
import { jsonResponse } from "./lib/labelFixtures";
import { readSpend, seedDevice, seedMuseum } from "./lib/testFactories";
import { harness, runScheduled, type Harness } from "./test.helpers";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-09T19:00:00Z");
const MODEL = "https://api.tokenfactory.nebius.com/v1/chat/completions";
const TAVILY = "https://api.tavily.com/extract";
const WIKIDATA = "https://www.wikidata.org/w/api.php";
const BAY_AREA = "San Francisco Bay Area";
// Readable listings carry more text than a JavaScript shell, so pad the fixture past that threshold.
const VISIT_TEXT = "Plan your visit with timed tickets, accessibility services and member previews. ".repeat(25);
const TIDES = {
  html: "<article><header><h2>Tides of Light</h2></header><p>Verified Museum presents Tides of Light, October 1 – October 31, 2026.</p></article>",
  candidate: (url: string) => ({
    title: "Tides of Light",
    url,
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    dateText: "October 1 – October 31, 2026",
    titleEvidence: "Tides of Light",
    venueEvidence: "Verified Museum presents Tides of Light",
    dateEvidence: "Tides of Light, October 1 – October 31, 2026",
    kind: "temporary_exhibition",
    venueMatch: true,
    datePrecision: "day",
  }),
};
const paperWorlds = (url: string) => ({
  ...TIDES.candidate(url),
  title: "Paper Worlds",
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  dateText: "November 1 – November 30, 2026",
  titleEvidence: "Paper Worlds",
  venueEvidence: "Exhibitions | Verified Museum",
  dateEvidence: "Paper Worlds, November 1 – November 30, 2026",
});

// Tides of Light closes at the end of October 31 in San Francisco.
const TIDES_CLOSES = Date.parse("2026-11-01T06:59:59.999Z");

type Reply = { status?: number; type?: string; body?: string };
let web: Record<string, Reply>;
let tavilyPages: Record<string, string>;
let wikidataNames: Record<string, { labels?: Record<string, string>; aliases?: Record<string, string[]> }> | null;
type ModelRequest = { messages: { content: string }[] };
let answer: (request: ModelRequest) => Response;
let describeReply: (request: ModelRequest) => Response | Promise<Response>;
const fetchMock = vi.fn<typeof fetch>();

const listing = (shows: string) =>
  `<html><head><title>Exhibitions | Verified Museum</title></head><body><nav>Visit</nav><main><h1>Exhibitions</h1>${shows}<p>${VISIT_TEXT}</p></main></body></html>`;

const undatedShow = (url: string, title = "Tides of Light") => ({
  ...TIDES.candidate(url),
  title,
  startDate: null,
  endDate: null,
  dateText: "",
  titleEvidence: title,
  venueEvidence: "Exhibitions | Verified Museum",
  dateEvidence: title,
  datePrecision: "unknown",
});

const showDetail = ({ title, dateText }: { title: string; dateText: string }) =>
  `<html><head><title>${title} | Verified Museum</title></head><body><main><h1>${title}</h1><p>Verified Museum presents ${title}, ${dateText}.</p><p>${VISIT_TEXT}</p></main></body></html>`;

function descriptionData(request: ModelRequest): { titles: string[]; pages: { url: string; text: string }[] } {
  return JSON.parse(request.messages[1].content.replace(/^DATA:\n/, ""));
}

function describeAnswer(descriptions: { title: string; description: string }[]): Response {
  return jsonResponse({
    choices: [{ message: { content: JSON.stringify({ descriptions }) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 2000, completion_tokens: 100 },
  });
}

function modelAnswer(candidates: unknown[]): Response {
  return jsonResponse({
    choices: [
      { message: { content: JSON.stringify({ candidates, outcomeReason: "Listed shows" }) }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 2000, completion_tokens: 500 },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("FLAG_EXHIBITION_REFRESH", "on");
  vi.stubEnv("NEBIUS_API_KEY", "nebius-test");
  vi.stubEnv("TAVILY_API_KEY", "tvly-test");
  web = {};
  tavilyPages = {};
  wikidataNames = {};
  answer = () => modelAnswer([]);
  describeReply = (request) =>
    describeAnswer(descriptionData(request).titles.map((title) => ({ title, description: "" })));
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === MODEL) {
      const request = JSON.parse(String(init?.body));
      return request.response_format.json_schema.name === "exhibitionDescriptions"
        ? describeReply(request)
        : answer(request);
    }
    if (url.startsWith(`${WIKIDATA}?`)) {
      if (!wikidataNames) return new Response("", { status: 503 });
      const names = wikidataNames;
      const ids = new URL(url).searchParams.get("ids")!.split("|");
      const entities = Object.fromEntries(
        ids.map((id) => {
          const entity = names[id];
          if (!entity) return [id, { id, missing: "" }];
          const labels = Object.entries(entity.labels ?? {}).map(([language, value]) => [
            language,
            { language, value },
          ]);
          const aliases = Object.entries(entity.aliases ?? {}).map(([language, values]) => [
            language,
            values.map((value) => ({ language, value })),
          ]);
          return [id, { id, labels: Object.fromEntries(labels), aliases: Object.fromEntries(aliases) }];
        }),
      );
      return jsonResponse({ entities });
    }
    if (url === TAVILY) {
      const { urls } = JSON.parse(String(init?.body)) as { urls: string[] };
      const results = urls.flatMap((page) =>
        tavilyPages[page] ? [{ url: page, raw_content: tavilyPages[page] }] : [],
      );
      return jsonResponse({ results, usage: { credits: Math.ceil(results.length / 5) } });
    }
    const { status = 200, type = "text/html", body = "" } = web[url] ?? { status: 404 };
    return new Response(body, { status, headers: { "content-type": type } });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function source(museumId: Id<"museums">, url: string, overrides: Partial<Infer<typeof exhibitionSource>> = {}) {
  return {
    museumId,
    websiteSnapshot: new URL(url).origin,
    status: "validated" as const,
    urls: [
      {
        url,
        purpose: "combined" as const,
        discoverySource: "navigation" as const,
        validatedAt: NOW - DAY,
        evidence: "Exhibitions heading with current show cards.",
        venueAssociation: "venue_specific" as const,
      },
    ],
    outcomeReason: "Verified the listing.",
    checkedAt: NOW - DAY,
    ...overrides,
  };
}

/** A San Francisco museum whose validated listing is its site's /exhibitions page. */
async function listedMuseum(t: Harness, host: string, region = BAY_AREA) {
  const museumId = await t.run((ctx) =>
    seedMuseum(ctx, { name: "Verified Museum", website: `https://${host}`, lat: 37.785, lng: -122.401, region }),
  );
  const url = `https://${host}/exhibitions`;
  await t.action(internal.exhibitionSources.upsertBatch, { records: [source(museumId, url)] });
  return { museumId, url };
}

async function readDue(t: Harness) {
  await t.mutation(internal.exhibitionRefresh.readDueListings, {});
  await runScheduled(t);
  // Listing tests settle the separate picture lookup without adding image fetches to their request assertions.
  await t.run(async (ctx) => {
    const shows = await ctx.db
      .query("exhibitions")
      .withIndex("by_imageCheckedAt_finalEndAt", (q) => q.eq("imageCheckedAt", undefined))
      .collect();
    for (const show of shows) await ctx.db.patch("exhibitions", show._id, { imageCheckedAt: Date.now() });
  });
}

async function refreshRow(t: Harness, museumId: Id<"museums">): Promise<Doc<"exhibitionRefreshes"> | null> {
  return t.run((ctx) =>
    ctx.db
      .query("exhibitionRefreshes")
      .withIndex("by_museumId", (q) => q.eq("museumId", museumId))
      .unique(),
  );
}

const requested = (url: string) => fetchMock.mock.calls.filter(([input]) => String(input) === url);
const modelReads = (schema = "exhibitions") =>
  requested(MODEL).filter(([, init]) => JSON.parse(String(init?.body)).response_format.json_schema.name === schema);

describe("exhibition listing refresh", () => {
  it("reads a new listing, keeps only quoted shows and reads it again after its next show closes", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web["https://museum.example/robots.txt"] = { type: "text/plain", body: "User-agent: *\nAllow: /" };
    web[url] = { body: listing(TIDES.html) };
    answer = () =>
      modelAnswer([
        TIDES.candidate(url),
        { ...TIDES.candidate(url), title: "Ghost Show", titleEvidence: "Ghost Show" },
      ]);

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions).toEqual([
      expect.objectContaining({
        title: "Tides of Light",
        sourceUrl: url,
        viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-31" }],
      }),
    ]);
    const row = await refreshRow(t, museumId);
    expect(row).toMatchObject({
      checkedAt: expect.any(Number),
      pageHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      failures: 0,
      dueAt: TIDES_CLOSES + 3 * DAY,
    });
    expect(row?.leasedUntil).toBeUndefined();
    const pageRequests = fetchMock.mock.calls.filter(([input]) => String(input).startsWith("https://museum.example/"));
    expect(pageRequests.map(([input]) => String(input))).toEqual(["https://museum.example/robots.txt", url]);
    expect(
      pageRequests.every(([, init]) => new Headers(init?.headers).get("User-Agent")?.startsWith("artlog-bot/")),
    ).toBe(true);
    // One read of the listing and one request describing its show.
    expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 2, tavilyCredits: 0 });
  });

  it("saves the category the model reads for a show, and leaves the show generic when it cannot tell", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(`${TIDES.html}<p>Paper Worlds, November 1 – November 30, 2026.</p>`) };
    const paper = paperWorlds(url);
    answer = (request) => {
      expect(request.messages[0].content).toContain("Choose the medium over the subject");
      return modelAnswer([
        { ...TIDES.candidate(url), category: "photography" },
        { ...paper, category: "unknown" },
      ]);
    };

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions.map((row) => [row.title, row.category])).toEqual([
      ["Tides of Light", "photography"],
      ["Paper Worlds", undefined],
    ]);
  });

  it("describes new shows from the pages they were read on, once, and saves them without when that fails", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(`${TIDES.html}<p>Paper Worlds, November 1 – November 30, 2026.</p>`) };
    const paper = paperWorlds(url);
    answer = () => modelAnswer([TIDES.candidate(url), paper]);
    const asked: string[][] = [];
    describeReply = (request) => {
      expect(request.messages[0].content).toContain("do not repeat the title, museum or dates");
      const data = descriptionData(request);
      expect(data.pages).toEqual([{ url, text: expect.stringContaining("Paper Worlds, November 1") }]);
      asked.push(data.titles);
      return describeAnswer([
        { title: "Tides of Light", description: "  Photographs of\n coastal light. " },
        { title: "Paper Worlds", description: "" },
        { title: "Ghost Show", description: "Not on the listing." },
      ]);
    };
    const described = async () => {
      const { exhibitions } = await t.query(api.exhibitions.atMuseum, { museumId, asOf: Date.now() });
      const catalog = await t.query(api.exhibitions.byIds, {
        exhibitionIds: exhibitions.map((row) => row.exhibitionId),
        asOf: Date.now(),
      });
      return Object.fromEntries(catalog.exhibitions.map((row) => [row.title, row.description]));
    };

    await readDue(t);

    expect(asked).toEqual([["Tides of Light", "Paper Worlds"]]);
    expect(await described()).toEqual({ "Tides of Light": "Photographs of coastal light.", "Paper Worlds": undefined });

    // The listing changes before Paper Worlds closes: only shows still without a description are asked about.
    vi.setSystemTime(NOW + 26 * DAY);
    web[url] = {
      body: listing(
        `${TIDES.html}<p>Paper Worlds, November 1 – November 30, 2026.</p><p>Paper Worlds is folded paper.</p>`,
      ),
    };
    describeReply = (request) => {
      asked.push(descriptionData(request).titles);
      return new Response("unavailable", { status: 503 });
    };
    answer = () => modelAnswer([paper]);
    await readDue(t);

    expect(asked.at(-1)).toEqual(["Paper Worlds"]);
    expect(modelReads("exhibitionDescriptions")).toHaveLength(3);
    expect(await described()).toEqual({ "Paper Worlds": undefined });
    expect(await refreshRow(t, museumId)).toMatchObject({ failures: 0 });
  });

  it.each(["replaced immediately", "removed after closing", "still listed after closing"])(
    "describes a new edition separately when the old one is %s",
    async (oldEdition) => {
      const listedTogether = oldEdition !== "replaced immediately";
      const t = harness();
      const { museumId, url: original } = await listedMuseum(t, "museum.example");
      web[original] = { body: listing(TIDES.html) };
      answer = () => modelAnswer([TIDES.candidate(original)]);
      describeReply = () => describeAnswer([{ title: "Tides of Light", description: "Photographs." }]);
      await readDue(t);

      const url = `${original}/current`;
      const next = {
        ...TIDES.candidate(url),
        startDate: "2027-10-01",
        endDate: "2027-10-31",
        dateText: "October 1 – October 31, 2027",
        dateEvidence: "Tides of Light, October 1 – October 31, 2027",
      };
      const nextHtml = TIDES.html.replaceAll("2026", "2027");
      vi.setSystemTime(NOW + DAY);
      web[url] = { body: listing(listedTogether ? TIDES.html + nextHtml : nextHtml) };
      answer = () => modelAnswer(listedTogether ? [TIDES.candidate(url), next] : [next]);
      describeReply = () => describeAnswer([{ title: next.title, description: "Sculptures." }]);
      await t.action(internal.exhibitionSources.upsertBatch, {
        records: [source(museumId, url, { checkedAt: Date.now() })],
      });
      await readDue(t);
      const announcement = await t.run((ctx) => ctx.db.query("exhibitions").unique());
      expect(announcement?.viewingPeriods).toHaveLength(listedTogether ? 2 : 1);
      expect(announcement?.description).toBe(listedTogether ? "Photographs." : "Sculptures.");

      vi.setSystemTime((await refreshRow(t, museumId))!.dueAt);
      if (oldEdition === "removed after closing") {
        web[url] = { body: listing(nextHtml) };
        answer = () => modelAnswer([next]);
      }
      await readDue(t);
      const show = await t.run((ctx) => ctx.db.query("exhibitions").unique());
      expect(show?.viewingPeriods).toEqual([{ startDate: next.startDate, endDate: next.endDate }]);
      expect(show?.description).toBe("Sculptures.");
    },
  );

  it("keeps a hand-written description filled while the model is answering", async () => {
    const t = harness();
    const { url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([TIDES.candidate(url)]);
    await readDue(t);
    const show = (await t.run((ctx) => ctx.db.query("exhibitions").unique()))!;
    const description = "Photographs of coastal light.";
    describeReply = async () => {
      await t.mutation(internal.exhibitions.fillDescriptions, {
        descriptions: [{ exhibitionId: show._id, checkedAt: show.checkedAt, description }],
      });
      return describeAnswer([{ title: show.title, description: "A model description." }]);
    };
    vi.setSystemTime(NOW + DAY);
    const moved = `${url}/current`;
    web[moved] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([TIDES.candidate(moved)]);
    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [source(show.museumId, moved, { checkedAt: Date.now() })],
    });
    await readDue(t);
    const updated = await t.run((ctx) => ctx.db.get("exhibitions", show._id));
    expect(updated?.checkedAt).toBeGreaterThan(show.checkedAt);
    expect(updated?.description).toBe(description);
  });

  it("retries only omitted titles, keeping valid text and explicit empty answers", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const paper = paperWorlds(url);
    const third = { ...paper, title: "Folded", titleEvidence: "Folded", dateEvidence: "Folded, " + paper.dateText };
    web[url] = { body: listing(TIDES.html + `<p>${paper.dateEvidence}</p><p>${third.dateEvidence}</p>`) };
    answer = () => modelAnswer([TIDES.candidate(url), paper, third]);
    describeReply = () =>
      describeAnswer([
        { title: "Tides of Light", description: "Photographs." },
        { title: paper.title, description: "" },
        { title: "Wrong title", description: "Prints." },
      ]);
    await readDue(t);

    const retry = (await refreshRow(t, museumId))!;
    expect(retry.dueAt).toBe(retry.checkedAt! + DAY);
    vi.setSystemTime(retry.dueAt);
    const asked: string[][] = [];
    describeReply = (request) => {
      asked.push(descriptionData(request).titles);
      return describeAnswer([{ title: third.title, description: "Paper sculptures." }]);
    };
    await readDue(t);
    expect(modelReads()).toHaveLength(1);
    expect(asked).toEqual([[third.title]]);
    const shows = await t.run((ctx) => ctx.db.query("exhibitions").collect());
    expect(Object.fromEntries(shows.map((show) => [show.title, show.description]))).toStrictEqual({
      "Tides of Light": "Photographs.",
      "Paper Worlds": undefined,
      Folded: "Paper sculptures.",
    });
    expect((await refreshRow(t, museumId))?.dueAt).toBe(TIDES_CLOSES + 3 * DAY);
  });

  it("preserves a category correction imported during a description retry", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([{ ...TIDES.candidate(url), category: "painting" }]);
    describeReply = () => new Response("unavailable", { status: 503 });
    await readDue(t);

    vi.setSystemTime((await refreshRow(t, museumId))!.dueAt);
    describeReply = async () => {
      const { page } = await t.query(internal.exhibitions.exportPage, {
        paginationOpts: { numItems: 1, cursor: null },
      });
      const { exhibitionId, museumId, region, finalEndAt, ...record } = page[0];
      await t.action(internal.exhibitions.upsertBatch, { records: [{ ...record, category: "photography" }] });
      return describeAnswer([{ title: record.title, description: "Photographs." }]);
    };
    await readDue(t);
    const show = await t.run((ctx) => ctx.db.query("exhibitions").unique());
    expect(show).toMatchObject({ category: "photography", description: "Photographs." });
  });

  it.each(["outage", "budget limit"])(
    "retries only descriptions on unchanged pages after a provider %s",
    async (cause) => {
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "museum.example");
      web[url] = { body: listing(TIDES.html + "<p>Photographs of coastal light.</p>") };
      answer = () => modelAnswer([TIDES.candidate(url)]);
      if (cause === "budget limit") vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "2");
      describeReply = () => new Response("unavailable", { status: 503 });
      await readDue(t);

      const [show] = (await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions;
      const read = async () =>
        (await t.query(api.exhibitions.byIds, { exhibitionIds: [show.exhibitionId], asOf: Date.now() })).exhibitions[0];
      expect((await read()).description).toBeUndefined();
      expect(modelReads("exhibitionDescriptions")).toHaveLength(cause === "budget limit" ? 0 : 2);
      const retry = (await refreshRow(t, museumId))!;
      expect(retry.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
      expect(retry.dueAt).toBeLessThanOrEqual(Date.now() + DAY);

      vi.setSystemTime(retry.dueAt);
      await readDue(t);
      const second = (await refreshRow(t, museumId))!;
      expect(second.dueAt).toBe(second.checkedAt! + 2 * DAY);

      vi.setSystemTime(second.dueAt);
      describeReply = () => describeAnswer([{ title: show.title, description: "Photographs of coastal light." }]);
      await readDue(t);
      expect((await read()).description).toBe("Photographs of coastal light.");
      expect(modelReads()).toHaveLength(1);
      expect((await refreshRow(t, museumId))?.dueAt).toBe(TIDES_CLOSES + 3 * DAY);
    },
  );

  it("re-reads listings on the daily run once they are due, skipping the model for unchanged pages", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([TIDES.candidate(url)]);
    await readDue(t);
    expect(modelReads()).toHaveLength(1);

    const later = NOW + 26 * DAY;
    vi.setSystemTime(later);
    await readDue(t);
    expect(requested(url)).toHaveLength(2);
    expect(modelReads()).toHaveLength(1);
    const checked = (await refreshRow(t, museumId))!;
    expect(checked.checkedAt).toBeGreaterThanOrEqual(later);
    expect(checked.dueAt).toBe(checked.checkedAt! + 30 * DAY);

    vi.setSystemTime(later + 29 * DAY);
    await readDue(t);
    expect(requested(url)).toHaveLength(2);
    vi.setSystemTime(later + 31 * DAY);
    web[url] = { body: listing(`${TIDES.html}<p>Paper Worlds opens soon.</p>`) };
    await readDue(t);
    expect(requested(url)).toHaveLength(3);
    expect(modelReads()).toHaveLength(2);
  });

  it("reads numeric dates in the order of the museum's country", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "musee.example", "paris");
    const show = "Verified Museum présente Beauté(s), du 01.07.2026 au 10.01.2027.";
    web[url] = { body: listing(`<p>${show}</p>`) };
    answer = () =>
      modelAnswer([
        {
          ...TIDES.candidate(url),
          title: "Beauté(s)",
          startDate: "2026-07-01",
          endDate: "2027-01-10",
          dateText: "du 01.07.2026 au 10.01.2027",
          titleEvidence: "Beauté(s)",
          venueEvidence: "Verified Museum présente",
          dateEvidence: "Beauté(s), du 01.07.2026 au 10.01.2027",
        },
      ]);

    await readDue(t);

    const [stored] = (await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions;
    expect(stored?.viewingPeriods).toEqual([{ startDate: "2026-07-01", endDate: "2027-01-10" }]);
  });

  it("accepts a venue quote that uses one of the museum's Wikidata names in another language", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "rusmuseum.example", "country:RU");
    await t.run((ctx) => ctx.db.patch("museums", museumId, { wikidataId: "Q211043" }));
    wikidataNames = {
      Q211043: { labels: { ru: "Государственный Русский музей" }, aliases: { ru: ["Русский музей"] } },
    };
    const show = "Русский музей представляет выставку «Стекло и камень», 30 апреля 2026 – 26 октября 2026.";
    web[url] = { body: listing(`<p>${show}</p>`) };
    answer = ({ messages }) => {
      const prompt = JSON.parse(messages[1].content.split("DATA:\n")[1]);
      if (!prompt.museum.venueNames.includes("Русский музей")) return modelAnswer([]);
      return modelAnswer([
        {
          ...TIDES.candidate(url),
          title: "Стекло и камень",
          startDate: "2026-04-30",
          endDate: "2026-10-26",
          dateText: "30 апреля 2026 – 26 октября 2026",
          titleEvidence: "Стекло и камень",
          venueEvidence: "Русский музей представляет",
          dateEvidence: "«Стекло и камень», 30 апреля 2026 – 26 октября 2026",
        },
      ]);
    };

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions).toEqual([
      expect.objectContaining({
        title: "Стекло и камень",
        viewingPeriods: [{ startDate: "2026-04-30", endDate: "2026-10-26" }],
      }),
    ]);
  });

  it("still reads a listing when Wikidata is unavailable, judging the venue by the museum's own name", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    await t.run((ctx) => ctx.db.patch("museums", museumId, { wikidataId: "Q1" }));
    wikidataNames = null;
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([TIDES.candidate(url)]);

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions.map((show) => show.title)).toEqual(["Tides of Light"]);
  });

  it("retries localized venue evidence when Wikidata recovers without a listing change", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const other = await listedMuseum(t, "other.example");
    await t.run((ctx) => ctx.db.patch("museums", museumId, { wikidataId: "Q1" }));
    web[url] = {
      body: listing("<p>Русский музей presents Tides of Light, October 1 – October 31, 2026.</p>"),
    };
    web[other.url] = { body: listing(TIDES.html) };
    answer = ({ messages }) =>
      modelAnswer([
        messages[1].content.includes(other.url)
          ? TIDES.candidate(other.url)
          : { ...TIDES.candidate(url), venueEvidence: "Русский музей" },
      ]);
    wikidataNames = null;

    await readDue(t);

    expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toHaveLength(0);
    const row = (await refreshRow(t, museumId))!;
    expect(row.failures).toBe(1);
    expect(row.pageHash).toBeUndefined();
    expect(row.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
    expect(row.dueAt).toBeLessThan(NOW + 2 * DAY);
    expect((await refreshRow(t, other.museumId))?.failures).toBe(0);

    wikidataNames = { Q1: { aliases: { ru: ["Русский музей"] } } };
    vi.setSystemTime(row.dueAt);
    await readDue(t);

    const recovered = await t.query(api.exhibitions.atMuseum, { museumId, asOf: row.dueAt });
    expect(recovered.exhibitions.map((show) => show.title)).toEqual(["Tides of Light"]);
    expect((await refreshRow(t, museumId))?.failures).toBe(0);
    expect(requested(url)).toHaveLength(2);
  });

  it.each(["dates", "ellipsis", "whole quote"])("rejects nearby related-show dates quoted as %s", async (quote) => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const showUrl = "https://museum.example/exhibitions/tides";
    const body = "Tides of Light Dates to be announced. Related exhibitions Paper Worlds Until January 3, 2027";
    web[url] = { body: listing('<a href="/exhibitions/tides">Tides of Light</a>') };
    web[showUrl] = {
      body: `<html><head><title>Tides of Light | Verified Museum</title></head><body><main>
        <h1>Tides of Light</h1><p>Dates to be announced.</p>
        <h2>Related exhibitions</h2><h3>Paper Worlds</h3><p>Until January 3, 2027</p>
        <p>${VISIT_TEXT}</p></main></body></html>`,
    };
    const own = {
      ...TIDES.candidate(showUrl),
      startDate: null,
      endDate: "2027-01-03",
      dateText: "Until January 3, 2027",
      dateEvidence:
        quote === "dates"
          ? "Until January 3, 2027"
          : quote === "ellipsis"
            ? "Tides of Light ... Until January 3, 2027"
            : body,
      venueEvidence: "Verified Museum",
    };
    answer = ({ messages }) => modelAnswer([messages[1].content.includes(showUrl) ? own : undatedShow(url)]);

    await readDue(t);

    expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toHaveLength(0);
  });

  it("reads the dates of a show the listing names without them from the show's own page", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const showUrl = "https://museum.example/exhibitions/tides";
    web[url] = {
      body: listing(
        '<article><a href="/exhibitions/tides">Tides of Light</a><p>Photographs of coastal light.</p></article>',
      ),
    };
    let pages: { url: string; text: string }[] = [];
    describeReply = (request) => {
      pages = descriptionData(request).pages;
      return describeAnswer([{ title: "Tides of Light", description: "Photographs." }]);
    };
    web[showUrl] = { body: showDetail(TIDES.candidate(showUrl)) };
    const undated = undatedShow(url);
    const ownDates = { ...TIDES.candidate(showUrl), dateEvidence: "October 1 – October 31, 2026" };
    answer = (request) => modelAnswer([request.messages[1].content.includes(showUrl) ? ownDates : undated]);

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions).toEqual([
      expect.objectContaining({
        title: "Tides of Light",
        sourceUrl: showUrl,
        viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-31" }],
      }),
    ]);
    expect(requested(showUrl)).toHaveLength(1);
    expect(pages).toEqual([
      { url, text: expect.stringContaining("Photographs of coastal light.") },
      { url: showUrl, text: expect.stringContaining(ownDates.dateText) },
    ]);
    expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 3, tavilyCredits: 0 });
  });

  it("refreshes an extended exhibition when only its linked detail page changes", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const showUrl = "https://museum.example/exhibitions/tides";
    web[url] = { body: listing('<a href="/exhibitions/tides">Tides of Light</a>') };
    const cached = (await refreshRow(t, museumId))!;
    const priorHash = await listingHash(await capturePages([{ url, text: listingText(web[url].body!) }], NOW));
    await t.run((ctx) => ctx.db.patch("exhibitionRefreshes", cached._id, { pageHash: priorHash }));
    let dated = { ...TIDES.candidate(showUrl), dateEvidence: "October 1 – October 31, 2026" };
    web[showUrl] = { body: showDetail(dated) };
    answer = ({ messages }) => modelAnswer([messages[1].content.includes(showUrl) ? dated : undatedShow(url)]);
    describeReply = () => describeAnswer([{ title: dated.title, description: "Photographs of coastal light." }]);
    await readDue(t);
    const initial = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(initial.exhibitions).toHaveLength(1);

    dated = {
      ...dated,
      endDate: "2026-11-30",
      dateText: "October 1 – November 30, 2026",
      dateEvidence: "October 1 – November 30, 2026",
    };
    web[showUrl] = { body: showDetail(dated) };
    const later = (await refreshRow(t, museumId))!.dueAt;
    expect(later).toBeGreaterThan(TIDES_CLOSES);
    vi.setSystemTime(later);
    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: later });
    expect(catalog.exhibitions).toEqual([
      expect.objectContaining({ viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-11-30" }] }),
    ]);
    expect(modelReads("exhibitionDescriptions")).toHaveLength(1);
    const extended = await t.query(api.exhibitions.byIds, {
      exhibitionIds: [initial.exhibitions[0].exhibitionId],
      asOf: later,
    });
    expect(extended.exhibitions[0].description).toBe("Photographs of coastal light.");
    expect(requested(showUrl)).toHaveLength(2);
    expect((await refreshRow(t, museumId))?.failures).toBe(0);
  });

  it("retries a cached typography miss and imports dates from the detail page's own heading", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const showUrl = `${url}/artist`;
    const title = "An Artist's World";
    web[url] = { body: listing('<a href="/exhibitions/artist">An Artist’s World</a>') };
    web[showUrl] = {
      body: `<title>An Artist’s World | Verified Museum</title><main><h1>An Artist’s World</h1>
        <p>A temporary exhibition at Verified Museum.</p><h2><button>October 1 – October 31, 2026</button></h2>
        <h2>Related exhibitions</h2><h3>Paper Worlds</h3><p>Until January 3, 2027</p></main>`,
    };
    const row = (await refreshRow(t, museumId))!;
    // The unversioned parser cached this listing without following its curly-apostrophe link.
    await t.run((ctx) =>
      ctx.db.patch("exhibitionRefreshes", row._id, {
        pageHash: "9296533e9f9963c9723eee51187a613a1f5a1850bffb14c26cb5c514c7fe814d",
      }),
    );
    answer = ({ messages }) =>
      modelAnswer([
        messages[1].content.includes(showUrl)
          ? {
              ...TIDES.candidate(showUrl),
              title,
              titleEvidence: title,
              venueEvidence: "Verified Museum",
              dateEvidence: "October 1 – October 31, 2026",
            }
          : undatedShow(url, title),
      ]);

    await readDue(t);

    const catalog = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
    expect(catalog.exhibitions).toEqual([
      expect.objectContaining({
        title,
        sourceUrl: showUrl,
        viewingPeriods: [{ startDate: "2026-10-01", endDate: "2026-10-31" }],
      }),
    ]);
    expect(requested(showUrl)).toHaveLength(1);
    expect((await refreshRow(t, museumId))?.pageHash).toBeUndefined();
    expect((await refreshRow(t, museumId))?.failures).toBe(0);
  });

  it.each([
    { redirected: false, type: "text/html; private_type=secret", body: "private_response_body", kind: "html" },
    { redirected: true, type: "application/json; private_type=secret", body: "private_response_body", kind: "other" },
    { redirected: false, type: null, body: "", kind: "missing" },
    { redirected: false, type: " TEXT/HTML ; private_type=secret", body: "private_response_body", kind: "html" },
  ])(
    "reports bounded detail-page diagnostics: $kind, redirected=$redirected",
    async ({ redirected, type, body, kind }) => {
      vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "private-host.example");
      const showUrl = "https://private-host.example/exhibitions/private_path?token=private_query";
      const finalUrl = "https://private-host.example/exhibitions/private_redirect";
      web[url] = { body: listing(`<a href="${showUrl}">Tides of Light</a>`) };
      answer = () => modelAnswer([undatedShow(url)]);
      const envelopes: string[] = [];
      const fetchPage = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((input, init) => {
        const target = String(input);
        if (target.startsWith("https://example.ingest.sentry.io/")) {
          envelopes.push(String(init?.body));
          return Promise.resolve(new Response("{}", { status: 200 }));
        }
        if (target === showUrl && redirected) {
          return Promise.resolve(new Response(null, { status: 302, headers: { location: finalUrl } }));
        }
        if (target === showUrl || target === finalUrl) {
          const response = new Response(body, { status: 500 });
          if (type === null) response.headers.delete("content-type");
          else response.headers.set("content-type", type);
          response.headers.set("set-cookie", "private_cookie");
          return Promise.resolve(response);
        }
        return fetchPage(input, init);
      });
      await readDue(t);
      expect(envelopes).toHaveLength(1);
      const event = JSON.parse(envelopes[0].split("\n")[2]);
      expect(event.tags).toMatchObject({ operation: "exhibitionRefresh.showPage", reason: "http_500" });
      expect(event.contexts.operation).toEqual({
        step: "response",
        responseBytes: new TextEncoder().encode(body).byteLength,
        responseKind: kind,
        finalUrlChanged: redirected,
      });
      for (const marker of [
        "private-host",
        "private_path",
        "private_query",
        "private_redirect",
        "private_response_body",
        "private_type",
        "private_cookie",
      ]) {
        expect(envelopes[0]).not.toContain(marker);
      }
      const row = (await refreshRow(t, museumId))!;
      expect(row.failures).toBe(1);
      expect(row.pageHash).toBeUndefined();
      expect(row.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
      expect(requested(showUrl)).toHaveLength(1);
    },
  );

  it.each(["declared_size", "actual_size", "other", "untyped_size", "abort"])(
    "reports only bounded detail-page exception diagnostics for %s",
    async (failure) => {
      vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "private-host.example");
      const showUrl = "https://private-host.example/exhibitions/private_path?token=private_query";
      web[url] = { body: listing(`<a href="${showUrl}">Tides of Light</a>`) };
      answer = () => modelAnswer([undatedShow(url)]);
      const envelopes: string[] = [];
      const fetchPage = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((input, init) => {
        if (String(input).startsWith("https://example.ingest.sentry.io/")) {
          envelopes.push(String(init?.body));
          return Promise.resolve(new Response("{}"));
        }
        if (String(input) !== showUrl) return fetchPage(input, init);
        if (failure === "declared_size") {
          return Promise.resolve(new Response("private_body", { headers: { "content-length": "3145729" } }));
        }
        if (failure === "actual_size") return Promise.resolve(new Response(new Uint8Array(3145729)));
        if (failure === "abort") return Promise.reject(new DOMException("private_error", "AbortError"));
        return Promise.reject(new Error(failure === "untyped_size" ? "Response too large" : "private_error"));
      });
      await readDue(t);
      const events = envelopes.map((envelope) => JSON.parse(envelope.split("\n")[2]));
      expect(
        events.map((event) => ({
          operation: event.tags.operation,
          fingerprint: event.fingerprint,
          value: event.exception.values[0].value,
          diagnostics: event.contexts.operation,
        })),
      ).toEqual(
        failure === "abort"
          ? []
          : [
              {
                operation: "exhibitionRefresh.showPage",
                fingerprint: ["convex", "exhibitionRefresh.showPage", "{{ default }}"],
                value: "Backend operation failed",
                diagnostics: {
                  step: "fetch",
                  failureKind: failure === "declared_size" || failure === "actual_size" ? "size" : "other",
                },
              },
            ],
      );
      for (const marker of [
        "private-host",
        "private_path",
        "private_query",
        "private_body",
        "private_error",
        "Response too large",
      ]) {
        expect(envelopes.join("\n")).not.toContain(marker);
      }
      const row = (await refreshRow(t, museumId))!;
      expect(row.failures).toBe(1);
      expect(row.pageHash).toBeUndefined();
      expect(row.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
      expect(requested(showUrl)).toHaveLength(1);
    },
  );

  describe.each([false, true])("when another detail page succeeds: %s", (anotherSucceeds) => {
    it.each([500, 503, 429, "network"] as const)("retries a detail page after %s", async (failure) => {
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "museum.example");
      const showUrl = "https://museum.example/exhibitions/tides";
      const paperUrl = "https://museum.example/exhibitions/paper";
      const tides = { ...TIDES.candidate(showUrl), dateEvidence: "October 1 – October 31, 2026" };
      const paper = {
        ...TIDES.candidate(paperUrl),
        title: "Paper Worlds",
        titleEvidence: "Paper Worlds",
        venueEvidence: "Verified Museum",
        dateEvidence: "October 1 – October 31, 2026",
      };
      web[url] = {
        body: listing(
          '<a href="/exhibitions/tides">Tides of Light</a>'
            + (anotherSucceeds ? '<a href="/exhibitions/paper">Paper Worlds</a>' : ""),
        ),
      };
      web[paperUrl] = { body: showDetail(paper) };
      web[showUrl] = { status: typeof failure === "number" ? failure : 503 };
      const fetchPage = fetchMock.getMockImplementation()!;
      let unavailable = true;
      fetchMock.mockImplementation((input, init) => {
        if (unavailable && failure === "network" && String(input) === showUrl) {
          return Promise.reject(new TypeError("fetch failed"));
        }
        return fetchPage(input, init);
      });
      answer = ({ messages }) => {
        const { pages } = JSON.parse(messages[1].content.split("DATA:\n")[1]) as { pages: { url: string }[] };
        return modelAnswer(
          pages[0].url === url
            ? [undatedShow(url), ...(anotherSucceeds ? [undatedShow(url, "Paper Worlds")] : [])]
            : [tides, paper].filter((show) => pages.some((page) => page.url === show.url)),
        );
      };
      await readDue(t);

      const row = (await refreshRow(t, museumId))!;
      expect(row.failures).toBe(1);
      expect(row.pageHash).toBeUndefined();
      expect(row.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
      expect(row.dueAt).toBeLessThan(NOW + 2 * DAY);
      const partial = await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW });
      expect(partial.exhibitions.map((show) => show.title)).toEqual(anotherSucceeds ? ["Paper Worlds"] : []);

      unavailable = false;
      web[showUrl] = { body: showDetail(tides) };
      vi.setSystemTime(row.dueAt);
      await readDue(t);

      const recovered = await t.query(api.exhibitions.atMuseum, { museumId, asOf: row.dueAt });
      expect(recovered.exhibitions.map((show) => show.title).sort()).toEqual(
        anotherSucceeds ? ["Paper Worlds", "Tides of Light"] : ["Tides of Light"],
      );
      expect((await refreshRow(t, museumId))?.failures).toBe(0);
      expect(requested(showUrl)).toHaveLength(2);
    });
  });

  it.each(["robots", 401, 403, 451] as const)("treats a detail page's %s refusal as final", async (refusal) => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    const showUrl = "https://museum.example/exhibitions/tides";
    web[url] = { body: listing('<a href="/exhibitions/tides">Tides of Light</a>') };
    if (refusal === "robots") {
      web["https://museum.example/robots.txt"] = {
        type: "text/plain",
        body: "User-agent: artlog-bot\nDisallow: /exhibitions/tides",
      };
    } else {
      web[showUrl] = { status: refusal };
    }
    answer = () => modelAnswer([undatedShow(url)]);
    await readDue(t);

    const row = (await refreshRow(t, museumId))!;
    expect(row.failures).toBe(0);
    expect(row.dueAt).toBe(row.checkedAt! + 30 * DAY);
    expect(requested(showUrl)).toHaveLength(refusal === "robots" ? 0 : 1);
    expect(requested(TAVILY)).toHaveLength(0);
    expect(modelReads()).toHaveLength(1);
  });

  it("honours robots.txt and refusals without asking Tavily to read the page", async () => {
    const t = harness();
    const disallowed = await listedMuseum(t, "private.example");
    const refusing = await listedMuseum(t, "refusing.example");
    web["https://private.example/robots.txt"] = {
      type: "text/plain",
      body: "User-agent: artlog-bot\nDisallow: /exhibitions",
    };
    web[disallowed.url] = { body: listing(TIDES.html) };
    web[refusing.url] = { status: 403 };

    await readDue(t);

    expect(requested(disallowed.url)).toHaveLength(0);
    expect(requested(TAVILY)).toHaveLength(0);
    expect(modelReads()).toHaveLength(0);
    for (const { museumId } of [disallowed, refusing]) {
      const row = (await refreshRow(t, museumId))!;
      expect(row).toMatchObject({ checkedAt: expect.any(Number), failures: 0 });
      expect(row.dueAt).toBe(row.checkedAt! + 30 * DAY);
    }
  });

  it("reads listings drawn by JavaScript through one basic Tavily extract for the whole batch", async () => {
    const t = harness();
    const first = await listedMuseum(t, "first.example");
    const second = await listedMuseum(t, "second.example");
    // A short listing is not necessarily drawn by JavaScript: its own text stands when Tavily reads less.
    const short = await listedMuseum(t, "short.example");
    web[short.url] = { body: listing(TIDES.html).replace(`<p>${VISIT_TEXT}</p>`, "") };
    tavilyPages[short.url] = "Tides of Light";
    for (const { url } of [first, second]) {
      web[url] = {
        body: "<html><title>Exhibitions</title><body><div id=root></div><script>render()</script></body></html>",
      };
      tavilyPages[url] = `Exhibitions | Verified Museum\n${TIDES.html.replaceAll(/<[^>]+>/g, " ")}\n${VISIT_TEXT}`;
    }
    answer = (request) => {
      const [url] = [first, second, short]
        .map((museum) => museum.url)
        .filter((candidate) => request.messages[1].content.includes(candidate));
      return modelAnswer([TIDES.candidate(url)]);
    };

    await readDue(t);

    expect(requested(TAVILY)).toHaveLength(1);
    expect(JSON.parse(String(requested(TAVILY)[0][1]?.body))).toMatchObject({
      urls: expect.arrayContaining([first.url, second.url, short.url]),
      extract_depth: "basic",
    });
    for (const { museumId } of [first, second, short]) {
      expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toHaveLength(1);
    }
    expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 6, tavilyCredits: 1 });
  });

  it("backs off a failed read and runs the model on the next read", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => new Response("unavailable", { status: 503 });

    await readDue(t);

    expect(modelReads()).toHaveLength(2);
    const row = await refreshRow(t, museumId);
    expect(row).toMatchObject({ failures: 1 });
    expect(row?.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
    expect(row?.dueAt).toBeLessThanOrEqual(Date.now() + DAY);
    expect(row?.checkedAt).toBeUndefined();
    expect(row?.pageHash).toBeUndefined();
    expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 2, tavilyCredits: 0 });
  });

  it("works through a backlog of new listings one spaced batch at a time until none is left", async () => {
    const t = harness();
    for (let index = 0; index < 21; index++) {
      const { url } = await listedMuseum(t, `museum-${index}.example`);
      web[url] = { body: listing(TIDES.html) };
    }
    const rows = () => t.run((ctx) => ctx.db.query("exhibitionRefreshes").collect());

    await t.mutation(internal.exhibitionRefresh.readDueListings, {});
    expect((await rows()).filter((row) => row.leasedUntil !== undefined)).toHaveLength(20);
    await runScheduled(t);

    const checkedAt = (await rows()).map((row) => row.checkedAt);
    expect(checkedAt.every((at) => at !== undefined)).toBe(true);
    expect(Math.max(...(checkedAt as number[]))).toBeGreaterThanOrEqual(NOW + 24_000);
    expect(modelReads()).toHaveLength(21);
  });

  it("retries a failed read on the first daily run after its backoff, without a job of its own", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "retry.example");
    web[url] = { status: 429 };
    await readDue(t);
    const failed = (await refreshRow(t, museumId))!;
    expect(failed.failures).toBe(1);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.filter((job) => job.state.kind === "pending")).toEqual([]);
    web[url] = { body: listing(TIDES.html) };

    await readDue(t);
    expect(requested(url)).toHaveLength(1);
    vi.setSystemTime(failed.dueAt);
    await readDue(t);

    expect(await refreshRow(t, museumId)).toMatchObject({ failures: 0 });
    expect((await refreshRow(t, museumId))!.checkedAt).toBeGreaterThanOrEqual(failed.dueAt);
    expect(requested(url)).toHaveLength(2);
  });

  it("continues the backlog while slow workers still hold earlier rows", async () => {
    const t = harness();
    for (let index = 0; index < 41; index++) {
      const { url } = await listedMuseum(t, `slow-${index}.example`);
      web[url] = { body: listing(TIDES.html) };
    }
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === MODEL) await new Promise((resolve) => setTimeout(resolve, 30_000));
      return normalFetch(input, init);
    });

    await readDue(t);

    const rows = await t.run((ctx) => ctx.db.query("exhibitionRefreshes").collect());
    expect(rows.filter((row) => row.checkedAt !== undefined)).toHaveLength(41);
    expect(Date.now()).toBeLessThan(NOW + 10 * 60_000);
    expect(modelReads()).toHaveLength(41);
  });

  it("stops when the day's background budget is spent and resumes on the next day's run", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "budget.example");
    web[url] = { body: listing(TIDES.html) };
    await t.mutation(internal.spend.record, { tavilyCredits: 1000 });

    await readDue(t);
    expect(requested(url)).toHaveLength(0);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.filter((job) => job.state.kind === "pending")).toEqual([]);

    vi.setSystemTime(Date.parse("2026-10-10T10:23:00Z"));
    await readDue(t);

    expect((await refreshRow(t, museumId))!.checkedAt).toBeGreaterThanOrEqual(Date.parse("2026-10-10T10:23:00Z"));
    expect(requested(url)).toHaveLength(1);
  });

  it("recovers a listing whose worker died with a lease on a later run", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "leased.example");
    const row = (await refreshRow(t, museumId))!;
    const leasedUntil = NOW + 15 * 60_000;
    await t.run((ctx) => ctx.db.patch("exhibitionRefreshes", row._id, { leasedUntil }));
    web[url] = { body: listing(TIDES.html) };
    await readDue(t);
    expect(requested(url)).toHaveLength(0);

    vi.setSystemTime(NOW + DAY);
    await readDue(t);

    expect((await refreshRow(t, museumId))!.checkedAt).toBeGreaterThanOrEqual(NOW + DAY);
    expect(requested(url)).toHaveLength(1);
  });

  it("stops background reads at half of either daily cap", async () => {
    const t = harness();
    await listedMuseum(t, "museum.example");
    await t.mutation(internal.spend.record, { tavilyCredits: 1000 });

    await readDue(t);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads nothing until the deployment turns it on", async () => {
    vi.stubEnv("FLAG_EXHIBITION_REFRESH", undefined);
    const t = harness();
    await listedMuseum(t, "museum.example");

    await readDue(t);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts Explore's region requests from older app builds without reading anything", async () => {
    const t = harness();
    const { as } = await seedDevice(t);
    await listedMuseum(t, "museum.example");

    await as.mutation(api.exhibitionRefresh.requestRegion, { region: BAY_AREA });
    await runScheduled(t);

    expect(fetchMock).not.toHaveBeenCalled();
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs).toEqual([]);
  });

  it("follows listing discovery: schedules imported listings and drops museums that lost theirs", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    expect(await refreshRow(t, museumId)).toMatchObject({ dueAt: NOW, region: BAY_AREA, failures: 0 });

    web[url] = { body: listing(TIDES.html) };
    await readDue(t);
    expect(await refreshRow(t, museumId)).toMatchObject({ checkedAt: expect.any(Number) });
    const moved = `${url}/current`;
    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [{ ...source(museumId, moved), checkedAt: NOW - 1000 }],
    });
    const rediscovered = await refreshRow(t, museumId);
    expect(rediscovered).toMatchObject({ dueAt: Date.now() });
    expect(rediscovered?.checkedAt).toBeUndefined();
    expect(rediscovered?.pageHash).toBeUndefined();

    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [{ ...source(museumId, url), status: "no_listing_found", urls: [], checkedAt: NOW }],
    });
    expect(await refreshRow(t, museumId)).toBeNull();

    const imported = await t.run(async (ctx) => {
      const id = await seedMuseum(ctx, { website: "https://older.example", region: BAY_AREA });
      await ctx.db.insert("exhibitionSources", source(id, "https://older.example/exhibitions"));
      return id;
    });
    await t.mutation(internal.exhibitionRefresh.backfill, { cursor: null });
    await runScheduled(t);
    expect(await refreshRow(t, imported)).toMatchObject({ dueAt: Date.now(), failures: 0 });
  });

  it("never schedules or fetches listings of museums Explore hides or merged away", async () => {
    const t = harness();
    const { museumId: kept, url } = await listedMuseum(t, "museum.example");
    const hidden = await t.run((ctx) =>
      seedMuseum(ctx, { website: "https://hidden.example", region: BAY_AREA, excludedFromDiscovery: true }),
    );
    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [source(hidden, "https://hidden.example/exhibitions")],
    });
    const merged = await t.run(async (ctx) => {
      const id = await seedMuseum(ctx, { website: "https://merged.example", region: BAY_AREA, mergedInto: kept });
      await ctx.db.insert("exhibitionSources", source(id, "https://merged.example/exhibitions"));
      return id;
    });
    await t.mutation(internal.exhibitionRefresh.backfill, { cursor: null });
    await runScheduled(t);
    expect(await refreshRow(t, hidden)).toBeNull();
    expect(await refreshRow(t, merged)).toBeNull();

    await t.run((ctx) => ctx.db.patch("museums", kept, { excludedFromDiscovery: true }));
    web[url] = { body: listing(TIDES.html) };
    await readDue(t);
    expect(requested(url)).toHaveLength(0);
  });

  it.each([
    { importedBeforeAudit: false, merged: false },
    { importedBeforeAudit: false, merged: true },
    { importedBeforeAudit: true, merged: false },
    { importedBeforeAudit: true, merged: true },
  ])(
    "resumes listing reads after an audit restores a museum (imported before audit: $importedBeforeAudit, merged: $merged)",
    async ({ importedBeforeAudit, merged }) => {
      const t = harness();
      const museumId = await t.run((ctx) =>
        seedMuseum(ctx, {
          key: "restored",
          name: "Verified Museum",
          website: "https://museum.example",
          lat: 37.785,
          lng: -122.401,
          region: BAY_AREA,
        }),
      );
      if (merged) await t.run((ctx) => seedMuseum(ctx, { key: "survivor" }));
      const url = "https://museum.example/exhibitions";
      const records = [source(museumId, url)];
      if (importedBeforeAudit) await t.action(internal.exhibitionSources.upsertBatch, { records });
      await t.action(internal.museumAudit.applyBatch, {
        records: [{ key: "restored", excludedFromDiscovery: true, ...(merged ? { duplicateOf: "survivor" } : {}) }],
      });
      if (!importedBeforeAudit) await t.action(internal.exhibitionSources.upsertBatch, { records });
      expect(await refreshRow(t, museumId)).toBeNull();
      web[url] = { body: listing(TIDES.html) };
      answer = () => modelAnswer([TIDES.candidate(url)]);
      await readDue(t);
      expect(requested(url)).toHaveLength(0);
      expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([]);

      const restored = { records: [{ key: "restored", excludedFromDiscovery: false }] };
      await t.action(internal.museumAudit.applyBatch, restored);
      const row = await refreshRow(t, museumId);
      expect(row).toMatchObject({ dueAt: Date.now(), region: BAY_AREA, failures: 0 });
      expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([]);
      await readDue(t);
      expect(requested(url)).toHaveLength(1);
      expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toHaveLength(1);
      expect(await t.query(api.exhibitions.regions, { asOf: NOW })).toEqual([
        { region: BAY_AREA, lat: 37.785, lng: -122.401 },
      ]);

      const checked = await refreshRow(t, museumId);
      await t.action(internal.museumAudit.applyBatch, restored);
      expect(await refreshRow(t, museumId)).toEqual(checked);
    },
  );

  it("keeps re-reading a dormant museum while its empty region stays off Explore", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([]);
    await readDue(t);

    vi.setSystemTime(NOW + 40 * DAY);
    await readDue(t);
    expect(requested(url)).toHaveLength(2);
    expect((await refreshRow(t, museumId))!.checkedAt).toBeGreaterThanOrEqual(NOW + 40 * DAY);
    expect(await t.query(api.exhibitions.regions, { asOf: NOW + 40 * DAY })).toEqual([]);
  });

  it("keeps the schedule, its backoff and page hash when discovery finds the same listings again, even mid-read", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    const rediscover = (checkedAt: number) => {
      const record = source(museumId, url, { checkedAt, outcomeReason: "Checked the listing again." });
      const urls = record.urls.map((listed) => ({ ...listed, evidence: `Listing seen again at ${checkedAt}.` }));
      return t.action(internal.exhibitionSources.upsertBatch, { records: [{ ...record, urls }] });
    };

    await t.mutation(internal.exhibitionRefresh.readDueListings, {});
    await rediscover(NOW);
    await runScheduled(t);
    const checked = (await refreshRow(t, museumId))!;
    expect(checked).toMatchObject({ checkedAt: expect.any(Number), pageHash: expect.any(String), failures: 0 });

    vi.setSystemTime(NOW + DAY);
    await rediscover(NOW + DAY);
    expect(await refreshRow(t, museumId)).toEqual(checked);
    await readDue(t);
    expect(requested(url)).toHaveLength(1);
  });

  it("keeps the schedule and reading the validated listing when discovery reports a temporary failure", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    web[url] = { body: listing(TIDES.html) };
    answer = () => modelAnswer([TIDES.candidate(url)]);
    await readDue(t);
    const checked = (await refreshRow(t, museumId))!;
    expect(checked).toMatchObject({ checkedAt: expect.any(Number), pageHash: expect.any(String), failures: 0 });

    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [
        source(museumId, url, { status: "temporary_failure", urls: [], outcomeReason: "Timed out.", checkedAt: NOW }),
      ],
    });
    expect(await refreshRow(t, museumId)).toEqual(checked);

    vi.setSystemTime(checked.dueAt);
    await readDue(t);
    expect(requested(url)).toHaveLength(2);
  });

  it.each(["flag", "registry", "deleted"] as const)(
    "drops the schedule of a museum later opted out or deleted (%s) without reading it",
    async (change) => {
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "museum.example");
      web[url] = { body: listing(TIDES.html) };
      await t.run(async (ctx) => {
        if (change === "deleted") {
          await ctx.db.delete("museums", museumId);
        } else if (change === "flag") {
          await ctx.db.patch("museums", museumId, { optOut: true });
        } else {
          await ctx.db.insert("optOuts", {
            target: { kind: "venue", venueId: museumId },
            requester: "museum",
            receivedAt: NOW,
          });
        }
      });

      await readDue(t);

      expect(await refreshRow(t, museumId)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("ignores an old worker after listing discovery replaces its source", async () => {
    const t = harness();
    const { museumId, url } = await listedMuseum(t, "museum.example");
    await t.mutation(internal.exhibitionRefresh.readDueListings, {});
    const old = (await refreshRow(t, museumId))!;
    await t.action(internal.exhibitionSources.upsertBatch, {
      records: [source(museumId, `${url}/new`, { checkedAt: NOW })],
    });
    await t.mutation(internal.exhibitionRefresh.readDueListings, {});
    await t.mutation(internal.exhibitionRefresh.recordCheck, {
      refreshId: old._id,
      leasedUntil: old.leasedUntil!,
      outcome: { kind: "changed", checkedAt: NOW, pageHash: "a".repeat(64), shows: [] },
    });
    const row = (await refreshRow(t, museumId))!;
    expect(row.checkedAt).toBeUndefined();
    expect(row.pageHash).toBeUndefined();
    expect(row.dueAt).toBe(NOW);
    expect(row.leasedUntil).toBe(old.leasedUntil);
    await runScheduled(t);
    expect(requested(url)).toHaveLength(0);
    expect(requested(`${url}/new`)).toHaveLength(1);
  });

  it("shares host spacing and crawl delays across batches", async () => {
    const t = harness();
    const times: number[] = [];
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://museum.example/")) times.push(Date.now());
      return respond(input, init);
    });
    web["https://museum.example/robots.txt"] = {
      type: "text/plain",
      body: "User-agent: artlog-bot\nAllow: /\nCrawl-delay: 2",
    };
    for (let index = 0; index < 21; index++) {
      const { url } = await listedMuseum(t, "museum.example");
      web[url] = { body: listing(TIDES.html) };
    }
    await t.mutation(internal.exhibitionRefresh.readDueListings, {});
    await listedMuseum(t, "museum.example", "Elsewhere");
    await runScheduled(t);

    expect(requested("https://museum.example/exhibitions")).toHaveLength(22);
    const calls = fetchMock.mock.calls.filter(([input]) => String(input).startsWith("https://museum.example/"));
    for (let index = 0; index < times.length - 1; index++) {
      const minimumGap = String(calls[index][0]).endsWith("exhibitions") ? 2000 : 1000;
      expect(times[index + 1] - times[index]).toBeGreaterThanOrEqual(minimumGap);
    }
  });

  it.each(["rate limit", "unreadable fallback"])(
    "retries a partial read with %s while keeping verified shows",
    async (failure) => {
      const t = harness();
      const { museumId, url } = await listedMuseum(t, "museum.example");
      const upcoming = `${url}/upcoming`;
      const current = source(museumId, url, { checkedAt: NOW });
      await t.action(internal.exhibitionSources.upsertBatch, {
        records: [{ ...current, urls: [...current.urls, ...source(museumId, upcoming).urls] }],
      });
      web[url] = { body: listing(TIDES.html) };
      web[upcoming] = failure === "rate limit" ? { status: 429 } : { body: "<main>Loading</main>" };
      answer = () => modelAnswer([TIDES.candidate(url)]);
      await readDue(t);

      const row = (await refreshRow(t, museumId))!;
      expect(row.failures).toBe(1);
      expect(row.dueAt).toBeGreaterThanOrEqual(NOW + DAY);
      expect(row.dueAt).toBeLessThanOrEqual(Date.now() + DAY);
      expect(row.checkedAt).toBeUndefined();
      expect(row.pageHash).toBeUndefined();
      expect((await t.query(api.exhibitions.atMuseum, { museumId, asOf: NOW })).exhibitions).toHaveLength(1);

      vi.setSystemTime(row.dueAt);
      web[upcoming] = { body: listing("No upcoming shows.") };
      await readDue(t);
      expect(await refreshRow(t, museumId)).toMatchObject({ checkedAt: expect.any(Number), failures: 0 });
      expect(requested(upcoming)).toHaveLength(2);
    },
  );
});
