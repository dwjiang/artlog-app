import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { guideOpening, guideResearch } from "../shared/audio/guide";
import { guideBodyFixture, sectionedGuide } from "../shared/audio/guide-fixtures";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CLAIM_MS, docentStatusOf } from "./docent";
import { patchArtworkContent, readArtworkContent } from "./lib/artworkContent";
import { speechChunk, speechEvent, speechMp3, speechResponse } from "./lib/hls.fixtures";
import { completion, jsonResponse } from "./lib/labelFixtures";
import { labelField } from "./lib/labelVerify";
import { limiter } from "./lib/rateLimits";
import { readSpend, seedArtworkWithObject, seedDevice, seedMuseum, seedScan } from "./lib/testFactories";
import type { ConfirmedFields } from "./lib/validators";
import { harness, type Harness } from "./test.helpers";

const TOKEN_FACTORY = "https://api.tokenfactory.nebius.com/v1/chat/completions";
const AI_GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";
const TAVILY = "https://api.tavily.com/search";
const WIKIDATA = "https://www.wikidata.org/w/api.php";
const PAGE = "https://www.metmuseum.org/art/collection/search/436535";
const WIKIDATA_PAGE = "https://www.wikidata.org/wiki/Q18689458";
const SEARCH_HIT = "https://www.metmuseum.org/perspectives/wheat-field-cypresses-acquired";
const FACT_SHEET_MODEL = "nvidia/Nemotron-3.5-Super-VL";
const DOCENT_MODEL = "nvidia/Nemotron-3_5-Lightning";

const ownerPage = `<!doctype html><html><head><title>Wheat Field with Cypresses</title><script>var x = 1;</script></head>
<body><nav>Visit Exhibitions Shop</nav><main><h1>Wheat Field with Cypresses</h1>
<p>Vincent van Gogh (Dutch, 1853–1890). 1889. Oil on canvas. Purchase, The Annenberg Foundation Gift, 1993. Accession Number: 1993.132.</p>
<p>Vincent van Gogh painted Wheat Field with Cypresses in 1889.</p><p>Van Gogh painted this wheat field with cypresses in late June 1889 while at the asylum in Saint-Rémy.</p></main>
<footer>Copyright</footer></body></html>`;

const entity = {
  id: "Q18689458",
  type: "item",
  labels: { en: { language: "en", value: "Wheat Field with Cypresses" } },
  claims: {
    P571: [
      {
        mainsnak: {
          snaktype: "value",
          datavalue: { type: "time", value: { time: "+1889-06-00T00:00:00Z" } },
        },
      },
    ],
    P217: [
      {
        mainsnak: {
          snaktype: "value",
          datavalue: { type: "string", value: "1993.132" },
        },
      },
    ],
    P195: [
      {
        mainsnak: {
          snaktype: "value",
          datavalue: { type: "wikibase-entityid", value: { id: "Q160236" } },
        },
      },
    ],
    P2048: [
      {
        mainsnak: {
          snaktype: "value",
          datavalue: {
            type: "quantity",
            value: {
              amount: "+73",
              unit: "http://www.wikidata.org/entity/Q174728",
            },
          },
        },
      },
    ],
    P1476: [
      {
        mainsnak: {
          snaktype: "value",
          datavalue: {
            type: "monolingualtext",
            value: { text: "Wheat Field with Cypresses", language: "en" },
          },
        },
      },
    ],
  },
};
const museumEntity = {
  id: "Q160236",
  type: "item",
  labels: { en: { language: "en", value: "Metropolitan Museum of Art" } },
};

const searchResponse = {
  results: [
    {
      url: SEARCH_HIT,
      title: "Wheat Field with Cypresses",
      content: "Short snippet.",
      raw_content:
        "The painting was acquired in 1993. The lively brushwork conveys wind through the wheat field. See [the painting](/art/collection/search/436535).",
      score: 0.9,
    },
    {
      url: "https://www.metmuseum.org/art/collection/search/99999",
      title: "Wheat Field with Cypresses",
      content: "Another version was made in a different year.",
      score: 0.99,
    },
    {
      url: "https://www.metmuseum.org/art/collection/search/caf%E9",
      title: "Latin-1 escape",
      content: "Malformed percent escape must not abort the action.",
      score: 0.9,
    },
    {
      url: "https://www.pinterest.com/pin/1",
      title: "Wheat field",
      content: "Pinned image",
      score: 0.95,
    },
    {
      url: "https://randomblog.example/vangogh",
      title: "Blog",
      content: "My thoughts",
      score: 0.8,
    },
    {
      url: "https://store.metmuseum.org/van-gogh-wheat-field-tee",
      title: "Van Gogh tee",
      content: "Reproduced on this comfy tee.",
      score: 0.9,
    },
    {
      url: "https://www.metmuseum.org/shop/prints/489070",
      title: "Custom print",
      content: "Order a print.",
      score: 0.9,
    },
  ],
  usage: { credits: 1 },
};

// Mock sheets cite URLs for readability; `models` turns them into the ids the request numbered.
type MockFact = { text: string; sourceUrl: string };
const facts: MockFact[] = [
  { text: "Vincent van Gogh painted Wheat Field with Cypresses in 1889.", sourceUrl: PAGE },
  { text: "The painting was acquired in 1993.", sourceUrl: SEARCH_HIT },
  { text: "Inventory number: 1993.132", sourceUrl: WIKIDATA_PAGE },
  { text: "It hung in a Paris salon.", sourceUrl: "https://invented.example/salon" },
  { text: "The painting was acquired in 1993.", sourceUrl: PAGE },
];
const narratableFacts = [
  {
    text: "Van Gogh painted this wheat field with cypresses in late June 1889 while at the asylum in Saint-Rémy.",
    sourceUrl: PAGE,
  },
  { text: "The lively brushwork conveys wind through the wheat field.", sourceUrl: SEARCH_HIT },
  facts[2],
];
const prose = [
  {
    sentence: "Vincent van Gogh painted this wheat field in 1889.",
    fact_ids: ["f1"],
  },
  {
    sentence: "The museum acquired it in 1993 under inventory number 1993.132.",
    fact_ids: ["f2", "f3"],
  },
  { sentence: "It once hung in a Paris salon.", fact_ids: ["f9"] },
  { sentence: "Too short here.", fact_ids: ["f1"] },
];

type Route = (url: URL, init?: RequestInit) => Response | undefined;
const fetchMock = vi.fn<typeof fetch>();
let routes: Route[] = [];

beforeEach(() => {
  routes = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    for (const route of routes) {
      const response = route(url, init);
      if (response) return response;
    }
    throw new Error(`Unexpected fetch ${url.href}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEBIUS_API_KEY", "nebius-test");
  vi.stubEnv("TAVILY_API_KEY", "tvly-test");
  vi.stubEnv("FACT_SHEET_MODEL", FACT_SHEET_MODEL);
  vi.stubEnv("DOCENT_MODEL", DOCENT_MODEL);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function page(href: string, html: string, init?: ResponseInit) {
  routes.push((url) => (url.href === href ? new Response(html, init) : undefined));
}
function wikidata(status = 200) {
  routes.push((url) => {
    if (`${url.origin}${url.pathname}` !== WIKIDATA) return undefined;
    if (status !== 200) return new Response("down", { status });
    const ids = (url.searchParams.get("ids") ?? "").split("|");
    const entities: Record<string, unknown> = {};
    for (const id of ids) {
      entities[id] = id === "Q18689458" ? entity : id === "Q160236" ? museumEntity : { id, missing: "" };
    }
    return jsonResponse({ entities });
  });
}
function tavily(response: unknown = searchResponse, status = 200) {
  routes.push((url) =>
    url.href === TAVILY ? (status === 200 ? jsonResponse(response) : new Response("down", { status })) : undefined,
  );
}
// Each fact-sheet call reads one source; facts claimed for another page must fail the verbatim check.
function models(sheet: MockFact[] = facts, sentences: unknown = prose) {
  routes.push((url, init) => {
    if (url.href !== TOKEN_FACTORY) return undefined;
    const body = JSON.parse(String(init?.body));
    if (body.model !== FACT_SHEET_MODEL) return completion(sentences);
    // Nothing specific is shown, so the research borrows no background.
    if (body.response_format.json_schema.name === "guideSubject") return completion([]);
    const { source } = JSON.parse(body.messages[1].content).input as { source: { url: string } };
    return completion(sheet.filter(({ sourceUrl }) => sourceUrl === source.url).map(({ text }) => ({ text })));
  });
}
function everything(sheet = facts) {
  page(PAGE, ownerPage);
  wikidata();
  tavily();
  models(sheet);
}
const calls = (prefix: string) => fetchMock.mock.calls.filter(([url]) => String(url).startsWith(prefix));
const bodies = (prefix: string) => calls(prefix).map(([, init]) => JSON.parse(String(init?.body)));
const modelCalls = (schemaName: string) =>
  bodies(TOKEN_FACTORY).filter((body) => body.response_format.json_schema.name === schemaName);
const factSheetSources = (): { url: string; label: string; score: number; text: string }[] =>
  modelCalls("factSheet").map((body) => JSON.parse(body.messages[1].content).input.source);

async function readArtwork(t: Harness, artworkId: Id<"artworks">) {
  return t.run(async (ctx) => {
    const artwork = await ctx.db.get("artworks", artworkId);
    if (!artwork) return null;
    const { _id, _creationTime, ...content } = (await readArtworkContent(ctx, artwork)) ?? {};
    return { ...artwork, ...content };
  });
}

async function fixture(
  options: {
    pageUrl?: string | null;
    wikidataId?: string | null;
    optOut?: boolean;
  } = {},
) {
  const t = harness();
  const { deviceId } = await seedDevice(t);
  const museumId = await t.run((ctx) =>
    seedMuseum(ctx, {
      name: "The Metropolitan Museum of Art",
      website: "https://www.metmuseum.org/",
      optOut: options.optOut ?? false,
    }),
  );
  const work = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      artwork: {
        title: "Wheat Field with Cypresses",
        artist: "Vincent van Gogh",
        date: "1889",
        wikidataId: options.wikidataId === null ? undefined : (options.wikidataId ?? "Q18689458"),
      },
      object: { ownerId: museumId },
      objectDetails: {
        pageUrl: options.pageUrl === null ? undefined : (options.pageUrl ?? PAGE),
      },
    }),
  );
  const artwork = () => readArtwork(t, work.artworkId);
  const spend = () => readSpend(t);
  const ensure = () => t.action(internal.docent.ensure, { artworkId: work.artworkId, deviceId });
  return { t, deviceId, museumId, work, artwork, spend, ensure };
}

describe("docent.ensure", () => {
  it.each(["rejected", "provider failure"])(
    "keeps completed research when prose has a %s and retries only prose",
    async (failure) => {
      const { artwork, ensure } = await fixture();
      page(PAGE, ownerPage);
      wikidata();
      tavily();
      if (failure === "provider failure") {
        routes.push((url, init) =>
          url.href === TOKEN_FACTORY && JSON.parse(String(init?.body)).model === DOCENT_MODEL
            ? new Response("unavailable", { status: 400 })
            : undefined,
        );
      }
      models(facts, [{ sentence: "This sentence cites an unknown fact.", fact_ids: ["missing"] }]);
      const result = await ensure().catch((error: { data?: { code?: string } }) => error.data?.code);
      expect(result).toBe(failure === "provider failure" ? "model_error" : null);
      const stored = await artwork();
      expect(stored?.factSheet?.length).toBeGreaterThan(0);
      expect(stored?.factSheetUpdatedAt).toEqual(expect.any(Number));
      expect(stored?.docent?.en?.length ?? 0).toBe(0);
      expect(stored).toHaveProperty("docentFailedAt");
      const searches = calls(TAVILY).length;
      const reads = calls(PAGE).length;
      const extractions = modelCalls("factSheet").length;
      routes = [];
      everything();
      await ensure();
      expect((await artwork())?.docent?.en).toHaveLength(2);
      expect((await artwork())?.factSheetUpdatedAt).toBe(stored?.factSheetUpdatedAt);
      expect(calls(TAVILY)).toHaveLength(searches);
      expect(calls(PAGE)).toHaveLength(reads);
      expect(modelCalls("factSheet")).toHaveLength(extractions);
    },
  );

  it.each(["facts", "prose"])("keeps a run retryable when all generated %s are rejected", async (stage) => {
    const { artwork, ensure } = await fixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    models(stage === "facts" ? [{ text: "An unsupported statement.", sourceUrl: PAGE }] : facts, [
      { sentence: "This sentence cites an unknown fact.", fact_ids: ["missing"] },
    ]);
    await ensure();
    expect((await artwork())?.docent?.en?.length ?? 0).toBe(0);
    expect(await artwork()).toHaveProperty("docentFailedAt");
    expect(await artwork()).not.toHaveProperty("enrichClaimedAt");
    routes = [];
    everything();
    await ensure();
    expect((await artwork())?.docent?.en).toHaveLength(2);
  });

  it("rebuilds empty cached research and prose on the next identification", async () => {
    const { t, work, artwork, ensure } = await fixture();
    await t.run(async (ctx) => {
      await patchArtworkContent(ctx, { _id: work.artworkId }, { factSheet: [], docent: { en: [] } });
      await ctx.db.patch("artworks", work.artworkId, { factSheetUpdatedAt: 1, docentUpdatedAt: 1 });
    });
    everything();
    await ensure();
    expect((await artwork())?.factSheet?.length).toBeGreaterThan(0);
    expect((await artwork())?.docent?.en).toHaveLength(2);
  });

  it("generates a sourced fact sheet and validated sentences on a cache miss and settles spend", async () => {
    const { artwork, spend, ensure } = await fixture();
    everything();
    await ensure();
    const stored = await artwork();
    expect(stored?.factSheet).toEqual([
      {
        id: "f1",
        text: "Vincent van Gogh painted Wheat Field with Cypresses in 1889.",
        sourceUrl: PAGE,
        sourceLabel: "The Metropolitan Museum of Art",
        sourceScore: 1,
      },
      {
        id: "f2",
        text: "The painting was acquired in 1993.",
        sourceUrl: SEARCH_HIT,
        sourceLabel: "metmuseum.org",
        sourceScore: 1,
      },
      {
        id: "f3",
        text: "Inventory number: 1993.132",
        sourceUrl: WIKIDATA_PAGE,
        sourceLabel: "Wikidata",
        sourceScore: 0.8,
      },
    ]);
    expect(stored?.docent).toEqual({
      en: [
        {
          sentence: "Vincent van Gogh painted this wheat field in 1889.",
          factIds: ["f1"],
        },
        {
          sentence: "The museum acquired it in 1993 under inventory number 1993.132.",
          factIds: ["f2", "f3"],
        },
      ],
    });
    expect(stored?.factSheetUpdatedAt).toEqual(expect.any(Number));
    expect(stored?.docentUpdatedAt).toEqual(expect.any(Number));
    expect(stored?.enrichClaimedAt).toBeUndefined();
    expect(modelCalls("guideSubject")).toHaveLength(0);
    expect(await spend()).toMatchObject({
      tokenFactoryCalls: 4,
      tavilyCredits: 2,
    });

    const [search] = bodies(TAVILY);
    expect(search).toMatchObject({
      query: '"Wheat Field with Cypresses" Vincent van Gogh The Metropolitan Museum of Art',
      include_raw_content: "markdown",
      topic: "general",
      search_depth: "basic",
      max_results: 8,
      include_domains_mode: "filter",
    });
    expect(search.include_domains).toContain("metmuseum.org");
    expect(search.include_domains).not.toContain("pinterest.com");
    const sheets = modelCalls("factSheet");
    const [docent] = modelCalls("docent");
    for (const sheet of sheets) {
      expect(sheet).toMatchObject({
        temperature: 0,
        max_tokens: 4000,
        chat_template_kwargs: { enable_thinking: false },
      });
      // Two prose sources share the sheet, so each may give ten facts.
      expect(sheet.response_format.json_schema.schema).toMatchObject({ minItems: 1, maxItems: 10 });
      expect(JSON.parse(sheet.messages[1].content).input.target).toEqual({
        title: "Wheat Field with Cypresses",
        artist: "Vincent van Gogh",
        date: "1889",
        wikidataId: "Q18689458",
      });
    }
    const input = factSheetSources();
    expect(input.map(({ url, label, score }) => ({ url, label, score }))).toEqual([
      { url: PAGE, label: "The Metropolitan Museum of Art", score: 1 },
      { url: SEARCH_HIT, label: "metmuseum.org", score: 1 },
      { url: WIKIDATA_PAGE, label: "Wikidata", score: 0.8 },
    ]);
    expect(input[0].text).toContain("Saint-Rémy");
    expect(input[1].text).toContain("lively brushwork");
    expect(calls(TAVILY)).toHaveLength(2);
    expect(input[0].text).not.toContain("Visit Exhibitions Shop");
    expect(input[2].text).toContain("Inception: 1889");
    expect(input[2].text).toContain("Collection: Metropolitan Museum of Art");
    expect(input[2].text).toContain("Height: 73 cm");
    expect(input[2].text).toContain("Inventory number: 1993.132");
    expect(docent).toMatchObject({
      model: DOCENT_MODEL,
      temperature: 0,
      max_tokens: 1024,
    });
    expect(JSON.parse(docent.messages[1].content).input).toEqual(stored?.factSheet);
  });

  it("makes no calls when sentences are cached, under review, or claimed by a concurrent run", async () => {
    const { t, work, artwork, ensure, spend } = await fixture();
    everything();
    await t.run(async (ctx) => {
      await patchArtworkContent(
        ctx,
        { _id: work.artworkId },
        { docent: { en: [{ sentence: "A cached paragraph about the painting.", factIds: ["f1"] }] } },
      );
      await ctx.db.patch("artworks", work.artworkId, { docentUpdatedAt: 1 });
    });
    await ensure();
    await t.run(async (ctx) => {
      await patchArtworkContent(ctx, { _id: work.artworkId }, { docent: undefined });
      await ctx.db.patch("artworks", work.artworkId, {
        docentUpdatedAt: undefined,
        factSheetNeedsReview: true,
      });
    });
    await ensure();
    await t.run((ctx) =>
      ctx.db.patch("artworks", work.artworkId, {
        factSheetNeedsReview: undefined,
        enrichClaimedAt: Date.now() - 5 * 60 * 1000,
      }),
    );
    await ensure();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await spend()).toBeUndefined();
    await t.run((ctx) =>
      ctx.db.patch("artworks", work.artworkId, {
        enrichClaimedAt: Date.now() - 11 * 60 * 1000,
      }),
    );
    await ensure();
    expect((await artwork())?.docent?.en).toHaveLength(2);
  });

  it("skips generation without spending when the models are unconfigured or the daily cap is reached", async () => {
    const { artwork, ensure, spend } = await fixture();
    everything();
    vi.stubEnv("DOCENT_MODEL", "");
    await ensure();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await artwork()).not.toHaveProperty("enrichClaimedAt");
    expect(await artwork()).toHaveProperty("docentFailedAt");
    vi.stubEnv("DOCENT_MODEL", DOCENT_MODEL);
    vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "0");
    await ensure();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await spend()).toBeUndefined();
    expect(await artwork()).not.toHaveProperty("enrichClaimedAt");
    expect(await artwork()).toHaveProperty("docentFailedAt");
  });

  it("fetches the owner page only on the venue host and never for an opted-out venue", async () => {
    const offHost = await fixture({ pageUrl: "https://mirror.example/436535" });
    everything();
    await offHost.ensure();
    expect(calls("https://mirror.example")).toEqual([]);
    expect((await offHost.artwork())?.factSheet?.map((fact) => fact.sourceUrl)).toEqual([WIKIDATA_PAGE]);

    fetchMock.mockClear();
    const optedOut = await fixture({ optOut: true });
    await optedOut.ensure();
    expect(calls(PAGE)).toEqual([]);
    expect((await optedOut.artwork())?.factSheet?.map((fact) => fact.sourceUrl)).toEqual([WIKIDATA_PAGE]);
  });

  it("keeps missing evidence and fetch failures retryable without caching empty success", async () => {
    const bare = await fixture({ pageUrl: null, wikidataId: null });
    tavily({
      results: [
        {
          url: "https://randomblog.example/x",
          title: "x",
          content: "y",
          score: 0.9,
        },
      ],
      usage: { credits: 1 },
    });
    models();
    await bare.ensure();
    expect((await bare.artwork())?.factSheet).toBeUndefined();
    expect((await bare.artwork())?.docent).toBeUndefined();
    expect(await bare.artwork()).not.toHaveProperty("enrichClaimedAt");
    expect(await bare.artwork()).toHaveProperty("docentFailedAt");
    expect(calls(TOKEN_FACTORY)).toEqual([]);
    expect(await bare.spend()).toMatchObject({
      tokenFactoryCalls: 0,
      tavilyCredits: 2,
    });

    fetchMock.mockClear();
    routes = [];
    const failing = await fixture();
    page(PAGE, "down", { status: 503 });
    wikidata(500);
    tavily(undefined, 500);
    models();
    await failing.ensure();
    const stored = await failing.artwork();
    expect(stored?.factSheet).toBeUndefined();
    expect(stored?.docent).toBeUndefined();
    expect(stored?.enrichClaimedAt).toBeUndefined();
    expect(stored?.docentFailedAt).toEqual(expect.any(Number));
    expect(calls(TOKEN_FACTORY)).toEqual([]);

    routes = [];
    everything();
    await failing.ensure();
    expect(await failing.artwork()).not.toHaveProperty("docentFailedAt");
    expect((await failing.artwork())?.docent?.en).toHaveLength(2);
  });

  it("releases the claim, settles spend, and writes nothing when the model fails", async () => {
    const { artwork, ensure, spend } = await fixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    routes.push((url) =>
      url.href === TOKEN_FACTORY ? new Response("busy", { status: 503, headers: { "retry-after": "0" } }) : undefined,
    );
    await expect(ensure()).rejects.toMatchObject({
      data: { code: "model_error", reason: "http_503", calls: 2 },
    });
    const stored = await artwork();
    expect(stored?.factSheet).toBeUndefined();
    expect(stored?.enrichClaimedAt).toBeUndefined();
    expect(stored?.docentFailedAt).toEqual(expect.any(Number));
    // Each source's fact-sheet call was sent and retried once.
    expect(calls(TOKEN_FACTORY)).toHaveLength(6);
    expect(await spend()).toMatchObject({
      tokenFactoryCalls: 6,
      tavilyCredits: 2,
    });
  });

  const factSheetSource = (init?: RequestInit) =>
    JSON.parse(JSON.parse(String(init?.body)).messages[1].content).input.source?.url;

  it("keeps the other sources when one source's fact-sheet call stalls out of tokens", async () => {
    const { artwork, ensure } = await fixture();
    routes.push((url, init) =>
      url.href === TOKEN_FACTORY && factSheetSource(init) === SEARCH_HIT ? completion([], "length") : undefined,
    );
    everything();
    await ensure();
    expect((await artwork())?.factSheet?.map(({ sourceUrl }) => sourceUrl)).toEqual([PAGE, WIKIDATA_PAGE]);
  });

  it("writes the research without a lesser source whose fact-sheet call fails, and reports it", async () => {
    const { artwork, ensure } = await fixture();
    routes.push((url, init) =>
      url.href === TOKEN_FACTORY && factSheetSource(init) === SEARCH_HIT
        ? new Response("refused", { status: 400 })
        : undefined,
    );
    everything();
    await ensure();
    expect((await artwork())?.factSheet?.map(({ sourceUrl }) => sourceUrl)).not.toContain(SEARCH_HIT);
    expect((await artwork())?.docent?.en?.length).toBeGreaterThan(0);
  });

  it("keeps the run retryable when the museum's own page cannot be read into facts", async () => {
    const { artwork, ensure } = await fixture();
    routes.push((url, init) =>
      url.href === TOKEN_FACTORY && factSheetSource(init) === PAGE
        ? new Response("refused", { status: 400 })
        : undefined,
    );
    everything();
    await expect(ensure()).rejects.toMatchObject({ data: { code: "model_error", reason: "http_400" } });
    expect(await artwork()).not.toHaveProperty("factSheet");
    expect(await artwork()).toHaveProperty("docentFailedAt");
  });

  it("rewrites only the sentences when a current fact sheet exists", async () => {
    const { t, work, artwork, ensure, spend } = await fixture();
    everything();
    const factSheet = [
      {
        id: "f1",
        text: "Vincent van Gogh painted Wheat Field with Cypresses in 1889.",
        sourceUrl: PAGE,
        sourceLabel: "The Met",
        sourceScore: 1,
      },
    ];
    await t.run(async (ctx) => {
      await patchArtworkContent(ctx, { _id: work.artworkId }, { factSheet });
      await ctx.db.patch("artworks", work.artworkId, { factSheetUpdatedAt: 5 });
    });
    await ensure();
    expect(calls(TAVILY)).toEqual([]);
    expect(calls(PAGE)).toEqual([]);
    expect(bodies(TOKEN_FACTORY).map((body) => body.model)).toEqual([DOCENT_MODEL]);
    const stored = await artwork();
    expect(stored).toMatchObject({ factSheet, factSheetUpdatedAt: 5 });
    expect(stored?.docent?.en).toEqual([
      {
        sentence: "Vincent van Gogh painted this wheat field in 1889.",
        factIds: ["f1"],
      },
    ]);
    expect(await spend()).toMatchObject({ tokenFactoryCalls: 1 });
  });

  it("limits a device to sixty generations per hour", async () => {
    const { t, deviceId } = await fixture({ pageUrl: null, wikidataId: null });
    vi.stubEnv("DAILY_TAVILY_CREDIT_CAP", "1000");
    tavily();
    models();
    const artworkIds: Id<"artworks">[] = [];
    await t.run(async (ctx) => {
      for (let i = 0; i < 61; i++) {
        artworkIds.push((await seedArtworkWithObject(ctx)).artworkId);
      }
    });
    for (const artworkId of artworkIds) {
      await t.action(internal.docent.ensure, { artworkId, deviceId });
    }
    const last = await readArtwork(t, artworkIds[60]);
    expect(last?.factSheet).toBeUndefined();
    expect(last?.enrichClaimedAt).toBeUndefined();
    expect(calls(TAVILY)).toHaveLength(120);
    expect((await readArtwork(t, artworkIds[59]))?.docent?.en).toHaveLength(1);
  });
});

describe("research failure reports", () => {
  const SENTRY = "https://example.ingest.sentry.io/";
  const reports = () =>
    calls(SENTRY)
      .map(([, init]) => JSON.parse(String(init?.body).split("\n")[2]))
      .filter((event) => event.tags.operation === "docent.ensure");
  beforeEach(() => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
    routes.push((url) => (url.href.startsWith(SENTRY) ? new Response("{}") : undefined));
  });

  it.each([
    ["facts", "research_failed", "no_facts", () => models([{ text: "An unsupported statement.", sourceUrl: PAGE }])],
    [
      "prose",
      "research_failed",
      "prose_rejected",
      () => models(facts, [{ sentence: "This sentence cites an unknown fact.", fact_ids: ["missing"] }]),
    ],
  ])("names the artwork whose %s left it without an audio guide", async (_case, code, reason, respond) => {
    const { work, ensure } = await fixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    respond();
    await ensure();
    expect(reports()).toEqual([
      expect.objectContaining({
        tags: expect.objectContaining({ error_code: code, reason, artwork_id: work.artworkId }),
      }),
    ]);
  });

  it("settles catalogue-only research without a filler story or a report", async () => {
    const { ensure, artwork } = await fixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    models([facts[2]]);
    await ensure();
    expect(reports()).toEqual([]);
    expect(await artwork()).toMatchObject({
      docentNoSources: true,
      factSheet: [expect.objectContaining({ text: facts[2].text })],
    });
    expect((await artwork())?.docent).toBeUndefined();
    expect(modelCalls("docent")).toEqual([]);
  });

  it("names the artwork whose every source failed with bounded source diagnostics", async () => {
    const { work, ensure } = await fixture();
    page(PAGE, "down", { status: 503 });
    wikidata(500);
    tavily(undefined, 500);
    await ensure();
    expect(reports()).toEqual([
      expect.objectContaining({
        tags: expect.objectContaining({
          error_code: "research_failed",
          reason: "sources_unavailable",
          artwork_id: work.artworkId,
        }),
        contexts: { operation: { stage: "gather", sourceCount: 0, gatherFailures: 3 } },
      }),
    ]);
  });

  it("stays quiet when a working search finds nothing to cite", async () => {
    const { artwork, ensure } = await fixture({ pageUrl: null, wikidataId: null });
    tavily({ results: [], usage: { credits: 1 } });
    await ensure();
    expect(await artwork()).toHaveProperty("docentNoSources", true);
    expect(reports()).toEqual([]);
  });
});

describe("catalog research", () => {
  it.each(["rate limit", "spend cap", "source failure"])("recovers on a later open after a %s", async (failure) => {
    vi.useFakeTimers();
    try {
      const { t, work, artwork } = await fixture();
      const { as, deviceId } = await seedDevice(t);
      if (failure === "rate limit") {
        await t.run((ctx) => limiter.limit(ctx, "docent", { key: deviceId, count: 60 }));
      } else if (failure === "spend cap") {
        vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "0");
      } else {
        page(PAGE, "down", { status: 503 });
        wikidata(500);
        tavily(undefined, 500);
      }
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await artwork()).toHaveProperty("docentFailedAt");

      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
      vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "1000");
      routes = [];
      everything();
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await artwork())?.docent?.en).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves successful empty research alone until it is explicitly invalidated", async () => {
    vi.useFakeTimers();
    try {
      const { t, work, artwork } = await fixture({ pageUrl: null, wikidataId: null });
      const { as } = await seedDevice(t);
      tavily({ results: [], usage: { credits: 1 } });
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await artwork())?.docent).toBeUndefined();
      const searches = calls(TAVILY).length;
      expect(searches).toBeGreaterThan(0);
      const other = await seedDevice(t);
      expect(await other.as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(false);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(calls(TAVILY)).toHaveLength(searches);

      await t.mutation(internal.docent.invalidateDocent, { artworkId: work.artworkId });
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(calls(TAVILY).length).toBeGreaterThan(searches);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("docent.retry", () => {
  async function confidentScan() {
    const setup = await fixture();
    const user = await seedDevice(setup.t);
    const scanId = await setup.t.run((ctx) =>
      seedScan(ctx, {
        deviceId: user.deviceId,
        outcome: "confident",
        best: {
          identityStatus: "established",
          objectId: setup.work.objectId,
          artworkId: setup.work.artworkId,
          probability: 0.99,
        },
      }),
    );
    await setup.t.run((ctx) => ctx.db.patch("artworks", setup.work.artworkId, { docentFailedAt: 1 }));
    return { ...setup, user, scanId };
  }

  it("clears the failure and runs generation again for the scan's own device", async () => {
    vi.useFakeTimers();
    const { t, user, scanId, artwork } = await confidentScan();
    everything();
    await user.as.mutation(api.docent.retry, { scanId });
    expect(await artwork()).not.toHaveProperty("docentFailedAt");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect((await artwork())?.docent?.en).toHaveLength(2);
  });

  it("retries the catalogue work a missed scan was linked to", async () => {
    const { t, user, artwork, work } = await confidentScan();
    const linked = await t.run((ctx) =>
      seedScan(ctx, {
        deviceId: user.deviceId,
        linked: { source: "label", objectId: work.objectId, artworkId: work.artworkId, linkedAt: 1 },
      }),
    );
    await user.as.mutation(api.docent.retry, { scanId: linked });
    expect(await artwork()).not.toHaveProperty("docentFailedAt");
  });

  it("rejects another device and a scan without a confident work", async () => {
    const { t, user, scanId, artwork } = await confidentScan();
    const other = await seedDevice(t);
    await expect(other.as.mutation(api.docent.retry, { scanId })).rejects.toMatchObject({
      data: { code: "invalid_scan" },
    });
    const soft = await t.run((ctx) => seedScan(ctx, { deviceId: user.deviceId, outcome: "soft" }));
    await expect(user.as.mutation(api.docent.retry, { scanId: soft })).rejects.toMatchObject({
      data: { code: "invalid_scan" },
    });
    expect((await artwork())?.docentFailedAt).toBe(1);
  });

  it("leaves the failure to a run that already holds the claim, so the card never reads as writing without one", async () => {
    const { t, user, scanId, artwork, work } = await confidentScan();
    const status = async () => (await user.as.query(api.scans.get, { scanId }))?.docentStatus;
    // A batch claim keeps the previous outcome for its release to restore.
    const generation = await t.run(async (ctx) => {
      const claimed = (await ctx.db.get("artworks", work.artworkId))!.enrichGeneration + 1;
      await ctx.db.patch("artworks", work.artworkId, { enrichClaimedAt: Date.now(), enrichGeneration: claimed });
      return claimed;
    });
    expect(await status()).toBe("writing");
    await user.as.mutation(api.docent.retry, { scanId });
    expect((await artwork())?.docentFailedAt).toBe(1);
    await t.mutation(internal.enrich.releaseClaim, { artworkId: work.artworkId, generation });
    expect(await status()).toBe("failed");
  });
});

describe("docent write mutations", () => {
  async function seeded(t: Harness) {
    return t.run((ctx) => seedArtworkWithObject(ctx));
  }

  it("writeEnrichment stores the sheet and sentences for the owning claim", async () => {
    const t = harness();
    const { artworkId } = await seeded(t);
    const generation = (await t.mutation(internal.docent.claim, {
      artworkId,
    }))!;
    const factSheet = [
      {
        id: "f1",
        text: "A fact.",
        sourceUrl: PAGE,
        sourceLabel: "The Met",
        sourceScore: 1,
      },
    ];
    const docentEn = [{ sentence: "A sentence with four words.", factIds: ["f1"] }];
    await t.mutation(internal.docent.writeEnrichment, {
      artworkId,
      generation,
      factSheet,
      docentEn,
    });
    const written = await t.run((ctx) => ctx.db.get("artworks", artworkId));
    expect(written).not.toHaveProperty("factSheet");
    expect(written).not.toHaveProperty("docent");
    expect(await t.run((ctx) => ctx.db.get("artworkContent", written!.contentId!))).toMatchObject({
      factSheet,
      docent: { en: docentEn },
    });
    expect(written).toMatchObject({
      factSheetUpdatedAt: expect.any(Number),
      docentUpdatedAt: expect.any(Number),
    });
    expect(written).not.toHaveProperty("enrichClaimedAt");
    expect(written).not.toHaveProperty("factSheetNeedsReview");
    await t.mutation(internal.docent.invalidateDocent, { artworkId });
    const invalidated = await t.run((ctx) => ctx.db.get("artworks", artworkId));
    const content = await t.run((ctx) => ctx.db.get("artworkContent", invalidated!.contentId!));
    expect(content).toMatchObject({ factSheet });
    expect(content).not.toHaveProperty("docent");
    expect(invalidated).not.toHaveProperty("docentUpdatedAt");
  });
});

it("rejects late writes and releases after a claim is reclaimed or invalidated", async () => {
  const t = harness();
  const { artworkId } = await t.run((ctx) => seedArtworkWithObject(ctx));
  const generation = (await t.mutation(internal.docent.claim, { artworkId }))!;
  await t.run((ctx) => ctx.db.patch("artworks", artworkId, { enrichClaimedAt: Date.now() - 11 * 60 * 1000 }));
  const next = (await t.mutation(internal.docent.claim, { artworkId }))!;
  const result = { artworkId, factSheet: [], docentEn: [] };
  expect(
    await t.mutation(internal.docent.writeEnrichment, {
      ...result,
      generation,
    }),
  ).toBe(false);
  await t.mutation(internal.enrich.releaseClaim, { artworkId, generation });
  expect(await t.run((ctx) => ctx.db.get("artworks", artworkId))).toMatchObject({
    enrichGeneration: next,
    enrichClaimedAt: expect.any(Number),
  });
  await t.mutation(internal.docent.invalidateDocent, { artworkId });
  expect(
    await t.mutation(internal.docent.writeEnrichment, {
      ...result,
      generation: next,
    }),
  ).toBe(false);
  expect((await readArtwork(t, artworkId))?.docent).toBeUndefined();
});

it.each(["reclaimed", "invalidated", "review", "retired", "identity"])(
  "does not cache research from a %s artwork generation",
  async (change) => {
    const { t, work, artwork } = await fixture();
    const { artworkId } = work;
    const generation = (await t.mutation(internal.docent.claim, { artworkId }))!;
    if (change === "invalidated") {
      await t.mutation(internal.docent.invalidateDocent, { artworkId, includeResearch: true });
    } else if (change === "reclaimed") {
      await t.run((ctx) => ctx.db.patch("artworks", artworkId, { enrichClaimedAt: Date.now() - 11 * 60_000 }));
      await t.mutation(internal.docent.claim, { artworkId });
    } else {
      await t.run((ctx) =>
        ctx.db.patch("artworks", artworkId, {
          ...(change === "review" ? { factSheetNeedsReview: true } : {}),
          ...(change === "retired" ? { retiredAt: Date.now() } : {}),
          ...(change === "identity" ? { identityStatus: "tentative" as const } : {}),
        }),
      );
    }
    expect(
      await t.mutation(internal.docent.saveResearch, {
        artworkId,
        generation,
        factSheet: [{ id: "f1", text: facts[0].text, sourceUrl: PAGE, sourceLabel: "The Met", sourceScore: 1 }],
      }),
    ).toBe(false);
    expect((await artwork())?.factSheet).toBeUndefined();
  },
);

it("shares a single research pass between independent docent and audio scripts", async () => {
  const { t, work, ensure, artwork } = await fixture();
  page(PAGE, ownerPage);
  wikidata();
  tavily();
  models(narratableFacts);
  await ensure();
  const researched = await artwork();
  vi.stubEnv("SPEECHIFY_API_KEY", "speech-test");
  vi.stubEnv("AI_GATEWAY_API_KEY", "gateway-test");
  routes.unshift((url, init) => {
    if (url.href !== AI_GATEWAY) return undefined;
    const { messages, response_format } = JSON.parse(String(init?.body));
    if (response_format.json_schema.name === "audioGuideCheck") {
      const { sentences } = JSON.parse(messages.at(-1).content);
      return completion({ sentences: sentences.map(({ n }: { n: number }) => ({ n, notes_say: "", verdict: "ok" })) });
    }
    return completion(
      sectionedGuide(
        guideBodyFixture.map(({ sentence, factIds }) => ({
          sentence,
          fact_ids: factIds,
          support: researched!
            .factSheet!.find((fact) => fact.id === factIds[0])!
            .text.split(" ")
            .slice(0, 5)
            .join(" "),
        })),
      ),
    );
  });
  routes.push((url) =>
    url.href.includes("api.speechify.ai")
      ? speechResponse(speechChunk(speechMp3(100)) + speechEvent("speech.done"))
      : undefined,
  );
  const { as } = await seedDevice(t);
  const spoken = await as.action(api.narration.render, {
    artworkId: work.artworkId,
  });
  expect(spoken.sentences).toEqual([
    { sentence: guideOpening(researched!), factIds: [], section: "hook" },
    ...guideBodyFixture,
  ]);
  expect((await artwork())?.docent).toEqual(researched?.docent);
  expect(calls(TAVILY)).toHaveLength(2);
  expect(JSON.parse(bodies(AI_GATEWAY)[0].messages.at(-1).content).research).toEqual(
    guideResearch(researched!.factSheet!).map(({ id, text }) => ({ id, text })),
  );
});

describe("background for the audio guide", () => {
  const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
  const story =
    "Saint George was a soldier. He killed a dragon that was terrorising a town. He refused to give up his faith and was beheaded.";
  const told = ["He killed a dragon that was terrorising a town.", "He refused to give up his faith and was beheaded."];
  const island = "Saint George is an island in the Azores with a population of about nine thousand people.";
  // Answers the naming of what the work shows, then each article by its title.
  function subjects(titles: string[], articles: Record<string, string>, copied = told) {
    routes.unshift((url, init) => {
      if (`${url.origin}${url.pathname}` === WIKIPEDIA) {
        const title = url.searchParams.get("titles") ?? "";
        return jsonResponse({ query: { pages: [{ title, extract: articles[title] ?? "" }] } });
      }
      if (url.href !== TOKEN_FACTORY) return undefined;
      const { name } = JSON.parse(String(init?.body)).response_format.json_schema;
      if (name === "guideSubject") return completion(titles);
      if (name === "guideBackground") {
        const { source } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).input;
        if (source.text === island) {
          return completion({
            matches_subject: false,
            story: "This article describes an island.",
            facts: [{ text: island }],
          });
        }
        return completion({
          matches_subject: true,
          story: "A soldier kills a dragon.",
          facts: copied.map((text) => ({ text })),
        });
      }
      return undefined;
    });
  }
  const background = (sheet: { text: string; background?: boolean }[] | undefined) =>
    sheet?.filter((fact) => fact.background).map(({ text }) => text);

  it("adds what a thinly researched work shows, from that subject's own article, for the guide alone", async () => {
    const { artwork, spend, ensure } = await fixture();
    everything(narratableFacts);
    subjects(["Saint George"], { "Saint George": story });
    await ensure();
    const stored = await artwork();
    expect(background(stored?.factSheet)).toEqual(told);
    expect(stored?.factSheet?.map(({ id }) => id)).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(stored?.factSheet?.at(-1)).toMatchObject({
      sourceUrl: "https://en.wikipedia.org/wiki/Saint_George",
      sourceLabel: "Wikipedia",
    });
    // The written docent is about the work, so it never sees them.
    expect(stored?.docent?.en).toHaveLength(2);
    expect(JSON.stringify(modelCalls("docent"))).not.toContain("dragon");
    expect((await spend())?.tokenFactoryCalls).toBe(6);
  });

  it("tries the next subject when an article is missing or is about something else of the same name", async () => {
    const { t, work, artwork, ensure } = await fixture({ wikidataId: null });
    await t.run((ctx) => ctx.db.patch("artworks", work.artworkId, { title: "A Soldier" }));
    const details = [
      "The soldier in the painting is Saint George, a Christian martyr and the patron saint of England.",
      "The artist showed him on a horse with a dragon at his feet.",
    ];
    page(PAGE, `<main>${details.join(" ")}</main>`);
    wikidata();
    tavily({ results: [], usage: { credits: 1 } });
    models(details.map((text) => ({ text, sourceUrl: PAGE })));
    subjects(["Missing", "Saint George (island)", "Saint George"], {
      "Saint George (island)": island,
      "Saint George": story,
    });
    await ensure();
    expect(background((await artwork())?.factSheet)).toEqual(told);
    expect(modelCalls("guideBackground")).toHaveLength(2);
    for (const call of modelCalls("guideBackground")) {
      expect(JSON.parse(call.messages[1].content).input.target.facts).toEqual(details);
    }
  });

  it("skips an article that adds only an existing fact", async () => {
    const { artwork, ensure } = await fixture();
    everything(narratableFacts);
    const duplicate = narratableFacts[0].text;
    subjects(["First", "Second"], { First: duplicate, Second: story }, [duplicate, ...told]);
    await ensure();
    expect(background((await artwork())?.factSheet)).toEqual(told);
    expect(modelCalls("guideBackground")).toHaveLength(2);
  });

  it("keeps a narratable sheet and its story when only the core calls fit the budget", async () => {
    const { artwork, ensure, spend } = await fixture();
    vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "10");
    everything(narratableFacts);
    await ensure();
    const stored = await artwork();
    expect(stored?.docent?.en).toHaveLength(2);
    expect(stored?.factSheet).toHaveLength(3);
    expect(modelCalls("guideSubject")).toHaveLength(0);
    expect((await spend())?.tokenFactoryCalls).toBe(4);
  });

  it.each(["model", "article"])("stops slow background %s calls in time for the scan card", async (slow) => {
    const { artwork, ensure, spend } = await fixture();
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
    everything(narratableFacts);
    subjects(["First", "Second", "Third"], { First: story, Second: story, Third: story }, []);
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      const name = String(url) === TOKEN_FACTORY && JSON.parse(String(init?.body)).response_format.json_schema.name;
      const delay =
        name === "guideSubject"
          ? 12_000
          : name === "guideBackground" && slow === "model"
            ? 16_000
            : String(url).startsWith(WIKIPEDIA) && slow === "article"
              ? 7_000
              : 0;
      if (delay) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delay);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Cancelled", "AbortError"));
          });
        });
      }
      return respond(url, init);
    });
    vi.useFakeTimers();
    try {
      const writing = ensure();
      await vi.waitFor(() => expect(modelCalls("guideSubject")).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(20_000);
      const stored = await artwork();
      await vi.advanceTimersByTimeAsync(45_000);
      await writing;
      expect(stored?.factSheet).toHaveLength(3);
      expect(stored?.docent?.en).toHaveLength(2);
      expect(calls(WIKIPEDIA)).toHaveLength(1);
      expect((await spend())?.tokenFactoryCalls).toBe(slow === "model" ? 6 : 5);
      expect(calls("https://example.ingest.sentry.io")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips optional research if the claim has already used most of the scan card's wait", async () => {
    const {
      t,
      deviceId,
      work: { artworkId },
      artwork,
    } = await fixture();
    everything(narratableFacts);
    vi.useFakeTimers();
    try {
      const generation = await t.mutation(internal.docent.claim, { artworkId });
      await vi.advanceTimersByTimeAsync(40_000);
      await t.action(internal.docent.ensure, { artworkId, deviceId, generation: generation! });
      expect(modelCalls("guideSubject")).toHaveLength(0);
      expect((await artwork())?.docent?.en).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only sentences copied from the article", async () => {
    const { artwork, ensure } = await fixture();
    everything(narratableFacts);
    subjects(["Saint George"], { "Saint George": story }, [told[0], "He is shown here on a white horse."]);
    await ensure();
    expect(background((await artwork())?.factSheet)).toEqual([told[0]]);
  });

  it("looks for none when the research already has enough to tell", async () => {
    const { artwork, ensure } = await fixture();
    vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", "10");
    const sentences = Array.from(
      { length: 8 },
      (_, index) => `Van Gogh painted the cypresses ${index + 2} times that summer.`,
    );
    page(PAGE, ownerPage.replace("</main>", `<p>${sentences.join(" ")}</p></main>`));
    wikidata();
    tavily();
    models([...facts, ...sentences.map((text) => ({ text, sourceUrl: PAGE }))]);
    await ensure();
    expect((await artwork())?.factSheet?.length).toBeGreaterThan(8);
    expect(modelCalls("guideSubject")).toHaveLength(0);
  });

  it.each(["naming the subject", "reading its article"])(
    "keeps the work's own research when %s fails",
    async (step) => {
      const { artwork, ensure } = await fixture();
      vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
      everything(narratableFacts);
      subjects(["Saint George"], { "Saint George": story });
      routes.unshift((url, init) => {
        if (url.href.includes("sentry.io")) return jsonResponse({});
        if (step === "reading its article") {
          return `${url.origin}${url.pathname}` === WIKIPEDIA ? new Response("no", { status: 404 }) : undefined;
        }
        const naming = url.href === TOKEN_FACTORY && String(init?.body).includes("guideSubject");
        return naming ? new Response("no", { status: 400 }) : undefined;
      });
      await ensure();
      const stored = await artwork();
      expect(stored?.factSheet).toHaveLength(3);
      expect(stored?.docent?.en).toHaveLength(2);
      expect(stored).not.toHaveProperty("docentFailedAt");
      const [report] = calls("https://example.ingest.sentry.io");
      expect(String(report[1]?.body)).toContain('"operation":"docent.background"');
      expect(String(report[1]?.body)).not.toContain("Saint George");
    },
  );
});

it("refreshes the shared research when explicitly invalidated", async () => {
  const { t, work, ensure, artwork } = await fixture();
  everything();
  await ensure();
  await t.mutation(internal.docent.invalidateDocent, {
    artworkId: work.artworkId,
    includeResearch: true,
  });
  expect((await artwork())?.factSheet).toBeUndefined();
  expect((await artwork())?.docent).toBeUndefined();
  await ensure();
  expect(calls(TAVILY)).toHaveLength(4);
  expect((await artwork())?.factSheet?.length).toBeGreaterThan(0);
});

it("includes museum essays linked to the exact artwork while excluding another version", async () => {
  const { ensure } = await fixture({
    pageUrl: PAGE.replace("https:", "http:"),
  });
  page(PAGE, ownerPage);
  wikidata();
  models();
  tavily({
    results: [
      {
        url: "https://www.metmuseum.org/exhibitions/listings/2015/van-gogh",
        raw_content: "Historical context for [this painting](/exhibitions/view?oid=436535&exhibitionId=one).",
      },
      {
        url: "https://www.metmuseum.org/perspectives/another-version",
        raw_content: "Another version: [painting](/exhibitions/view?oid=99999).",
      },
      {
        url: "https://www.metmuseum.org/art/collection/search/99999",
        raw_content: "Another painting. Related work: [target](/art/collection/search/436535).",
      },
    ],
    usage: { credits: 1 },
  });
  await ensure();
  const sources = factSheetSources();
  expect(sources.map((source: { url: string }) => source.url)).toEqual([
    PAGE,
    "https://www.metmuseum.org/exhibitions/listings/2015/van-gogh",
    WIKIDATA_PAGE,
  ]);
  expect(calls(PAGE)).toHaveLength(1);
  expect(calls(TAVILY)).toHaveLength(2);
});

it("sends markdown search pages as plain prose, so a fact copied from an essay survives the verbatim check", async () => {
  const { ensure, artwork } = await fixture();
  const essay = "https://www.metmuseum.org/perspectives/van-gogh-cypresses";
  const quoted = {
    text: "He described the cypresses in Wheat Field with Cypresses as a splash of black.",
    sourceUrl: essay,
  };
  page(PAGE, ownerPage);
  wikidata();
  models([quoted]);
  tavily({
    results: [
      {
        url: essay,
        title: "Cypresses",
        content: "Snippet",
        raw_content:
          "## Letters\n\n![Detail](https://images.example/detail_(crop).jpg)\n\nHe described the cypresses in *Wheat Field with Cypresses* as a **splash of black**. See [the painting](/art/collection/search/436535).",
      },
    ],
    usage: { credits: 1 },
  });
  await ensure();
  const sources = factSheetSources();
  expect(sources.find((source) => source.url === essay)?.text).toBe(
    "Cypresses\nLetters\n\nHe described the cypresses in Wheat Field with Cypresses as a splash of black. See the painting.",
  );
  expect((await artwork())?.factSheet?.map((fact) => fact.text)).toEqual([quoted.text]);
});

it.each([
  ["a shorter", PAGE, "Wheat Field with Cypresses, a painting.", "Saint-Rémy"],
  [
    "a fuller",
    PAGE,
    `Vincent van Gogh (Dutch, 1853–1890). ${"The lively brushwork conveys wind through the wheat field. ".repeat(20)}`,
    "lively brushwork",
  ],
  [
    "a translated",
    `${PAGE}?lang=it`,
    "Vincent van Gogh (Dutch, 1853–1890). Campo di grano con cipressi.",
    "Saint-Rémy",
  ],
])(
  "sends the owner page once when search returns %s copy of it, and keeps facts quoted from the text sent",
  async (_, url, rawContent, kept) => {
    const { ensure, artwork } = await fixture();
    const quoted = { text: "Vincent van Gogh (Dutch, 1853–1890).", sourceUrl: PAGE };
    page(PAGE, ownerPage);
    wikidata();
    models([quoted]);
    tavily({
      results: [
        {
          url,
          title: "Wheat Field with Cypresses",
          content: "Snippet",
          raw_content: rawContent,
        },
      ],
      usage: { credits: 1 },
    });
    await ensure();
    const sources = factSheetSources();
    const owner = sources.filter((source) => source.url === PAGE);
    expect(owner).toEqual([
      expect.objectContaining({
        label: "The Metropolitan Museum of Art",
        score: 1,
      }),
    ]);
    expect(owner[0].text).toContain(kept);
    expect((await artwork())?.factSheet?.map((fact) => fact.text)).toEqual([quoted.text]);
  },
);

describe("reference attribution review", () => {
  it.each(
    ["none", "catalogue", "prose"].flatMap((remaining) =>
      ["outage", "unquoted evidence", "missing row"].map((failure) => ({ remaining, failure })),
    ),
  )("recovers from a review $failure with $remaining remaining research", async ({ remaining, failure }) => {
    vi.useFakeTimers();
    try {
      vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
      const sentry = "https://example.ingest.sentry.io/";
      routes.push((url) => (url.href.startsWith(sentry) ? new Response("{}") : undefined));
      const t = harness();
      const { deviceId, as } = await seedDevice(t);
      const { artworkId } = await t.run((ctx) =>
        seedArtworkWithObject(ctx, { artwork: { title: "Harbor", artist: "Artist", wikidataId: "Q1" } }),
      );
      const citation = "https://auction.example/lot/1";
      const referenceFact = "The artist painted the harbor outdoors during a summer spent along the northern coast.";
      const catalogueFact =
        remaining === "prose" ? "The painting was first shown in a village exhibition." : "Label: Harbor";
      let reviewAvailable = false;
      routes.push((url, init) => {
        if (url.href.startsWith(WIKIDATA)) {
          return jsonResponse({
            entities: {
              Q1: {
                id: "Q1",
                ...(remaining === "catalogue" ? { labels: { en: { value: "Harbor" } } } : {}),
                ...(remaining === "prose" ? { sitelinks: { enwiki: { title: "Harbor" } } } : {}),
                claims: { P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: citation } }] } }] }] },
              },
            },
          });
        }
        if (url.hostname === "en.wikipedia.org") {
          return jsonResponse({ query: { pages: [{ extract: catalogueFact }] } });
        }
        if (url.href === "https://api.tavily.com/extract") {
          return jsonResponse({ results: [{ url: citation, raw_content: referenceFact }], usage: { credits: 1 } });
        }
        if (url.href !== TOKEN_FACTORY) return undefined;
        const body = JSON.parse(String(init?.body));
        const { input } = JSON.parse(body.messages[1].content);
        if (body.response_format.json_schema.name === "referenceReview") {
          if (!reviewAvailable && failure === "outage") return new Response("Review unavailable", { status: 400 });
          return completion({
            reviews:
              !reviewAvailable && failure === "missing row"
                ? []
                : input.references.map((source: { source: string }) => ({
                    source: source.source,
                    relation: "same_artwork",
                    evidence: !reviewAvailable ? "Invented evidence not found on this page." : referenceFact,
                    comparison: "The object details agree.",
                    conflicts: [],
                  })),
          });
        }
        if (body.response_format.json_schema.name === "factSheet") {
          return completion([{ text: input.source.url === citation ? referenceFact : catalogueFact }]);
        }
        return completion([{ sentence: reviewAvailable ? referenceFact : catalogueFact, fact_ids: ["f1"] }]);
      });
      tavily({ results: [], usage: { credits: 1 } });
      await t.action(internal.docent.ensure, { artworkId, deviceId });
      const work = await readArtwork(t, artworkId);
      expect(work?.docentNoSources).toBeUndefined();
      expect(work?.docent?.en).toEqual(
        remaining === "prose" ? [{ sentence: catalogueFact, factIds: ["f1"] }] : undefined,
      );
      const reports = calls(sentry)
        .map(([, init]) => JSON.parse(String(init?.body).split("\n")[2]))
        .filter((event) => event.tags.operation === "docent.ensure");
      expect(reports.map((event) => event.contexts.operation)).toEqual(
        remaining === "prose"
          ? []
          : [
              {
                stage: remaining === "none" ? "selection" : "catalogue",
                sourceCount: remaining === "none" ? 1 : 2,
                gatherFailures: 0,
              },
            ],
      );
      if (remaining === "prose") return;
      expect(work?.docentFailedAt).toBeDefined();
      expect(work?.factSheet).toBeUndefined();
      reviewAvailable = true;
      expect(await as.mutation(api.artworks.research, { artworkId, retry: true })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await readArtwork(t, artworkId))?.docent?.en).toEqual([{ sentence: referenceFact, factIds: ["f1"] }]);
      expect(modelCalls("referenceReview")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds conflicting research and narration until an operator replaces the sheet", async () => {
    const t = harness();
    const { artworkId } = await t.run((ctx) => seedArtworkWithObject(ctx, { artwork: { artist: "Marten van Cleve" } }));
    const generation = (await t.mutation(internal.docent.claim, { artworkId }))!;
    const conflict = {
      field: "artist" as const,
      text: "Follower of Pieter Brueghel II",
      sourceUrl: "https://auction.example/1",
      sourceLabel: "Auction",
      referenceUrl: "https://commons.wikimedia.org/wiki/File:A.jpg",
    };
    expect(
      await t.mutation(internal.docent.writeEnrichment, {
        artworkId,
        generation,
        docentEn: [{ sentence: "Must not be published.", factIds: [] }],
        researchConflicts: [conflict],
      }),
    ).toBe(true);
    expect(await readArtwork(t, artworkId)).toMatchObject({
      artist: "Marten van Cleve",
      factSheetNeedsReview: true,
      researchConflicts: [conflict],
    });
    expect((await readArtwork(t, artworkId))?.docent).toBeUndefined();
    expect(await t.mutation(internal.docent.claim, { artworkId })).toBeNull();
    expect(await t.query(internal.review.listResearchConflicts, {})).toEqual({
      rows: [{ artworkId, title: "Water Lilies", artist: "Marten van Cleve", conflicts: [conflict] }],
      cursor: null,
    });
    expect(await t.mutation(internal.docent.writeEnrichment, { artworkId, generation, docentEn: [] })).toBe(false);
    await t.mutation(internal.review.replaceFactSheet, { artworkId, factSheet: [], correctionIds: [] });
    expect((await readArtwork(t, artworkId))?.researchConflicts).toBeUndefined();
    expect((await readArtwork(t, artworkId))?.factSheetNeedsReview).toBeUndefined();
  });

  it("runs reference verification before extracting facts and reconciles the extra model call", async () => {
    const t = harness();
    const { deviceId } = await seedDevice(t);
    const { artworkId } = await t.run((ctx) =>
      seedArtworkWithObject(ctx, {
        artwork: { title: "Carnival and Lent", artist: "Marten van Cleve", wikidataId: "Q1" },
      }),
    );
    const citation = "https://auction.example/lot/1";
    const text = "Carnival and Lent. Follower of Pieter Brueghel II. Oil on circular panel, diameter 26.8 cm.";
    routes.push((url) => {
      if (url.href.startsWith(WIKIDATA)) {
        return jsonResponse({
          entities: {
            Q1: {
              id: "Q1",
              claims: { P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: citation } }] } }] }] },
            },
          },
        });
      }
      if (url.href === "https://api.tavily.com/extract") {
        return jsonResponse({ results: [{ url: citation, raw_content: text }], usage: { credits: 1 } });
      }
      if (url.href === TOKEN_FACTORY) {
        return completion({
          reviews: [
            {
              source: "s1",
              comparison: "The citation and object details match the target.",
              relation: "same_artwork",
              evidence: text,
              conflicts: [{ field: "artist", text: "Follower of Pieter Brueghel II." }],
            },
          ],
        });
      }
    });
    tavily({ results: [], images: [], usage: { credits: 1 } });
    await t.action(internal.docent.ensure, { artworkId, deviceId });
    expect((await readArtwork(t, artworkId))?.factSheetNeedsReview).toBe(true);
    expect((await readArtwork(t, artworkId))?.factSheet).toBeUndefined();
    expect(bodies(TOKEN_FACTORY).map((body) => body.response_format.json_schema.name)).toEqual(["referenceReview"]);
    expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 1, tavilyCredits: 3 });
  });
});

it("turns an accepted direct reference into grounded narration research with its citation trail", async () => {
  const t = harness();
  const { deviceId } = await seedDevice(t);
  const { artworkId } = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      artwork: { title: "Carnival and Lent", artist: "Marten van Cleve", wikidataId: "Q1" },
    }),
  );
  const citation = "https://auction.example/lot/1";
  const text =
    "Carnival and Lent by Marten van Cleve. The plump figure represents Carnival and the gaunt woman represents Lent.";
  routes.push((url, init) => {
    if (url.href.startsWith(WIKIDATA)) {
      return jsonResponse({
        entities: {
          Q1: {
            id: "Q1",
            claims: { P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: citation } }] } }] }] },
          },
        },
      });
    }
    if (url.href === "https://api.tavily.com/extract") {
      return jsonResponse({ results: [{ url: citation, raw_content: text }], usage: { credits: 1 } });
    }
    if (url.href !== TOKEN_FACTORY) return undefined;
    const { name } = JSON.parse(String(init?.body)).response_format.json_schema;
    if (name === "referenceReview") {
      return completion({
        reviews: [
          {
            source: "s1",
            comparison: "The citation and object details match the target.",
            relation: "same_artwork",
            evidence: text,
            conflicts: [],
          },
        ],
      });
    }
    if (name === "factSheet") {
      return completion([{ text: "The plump figure represents Carnival and the gaunt woman represents Lent." }]);
    }
    return completion([
      { sentence: "The plump figure represents Carnival, while the gaunt woman represents Lent.", fact_ids: ["f1"] },
    ]);
  });
  tavily({ results: [], images: [], usage: { credits: 1 } });
  await t.action(internal.docent.ensure, { artworkId, deviceId });
  const artwork = await readArtwork(t, artworkId);
  expect(artwork?.factSheetNeedsReview).toBeUndefined();
  expect(guideResearch(artwork?.factSheet ?? [])).toHaveLength(1);
  expect(artwork?.factSheet?.[0]).toMatchObject({
    sourceUrl: citation,
    referenceUrl: "https://www.wikidata.org/wiki/Q1",
  });
  expect(modelCalls("guideSubject")).toHaveLength(0);
  expect(await readSpend(t)).toEqual({ tokenFactoryCalls: 3, tavilyCredits: 3 });
});

it.each(["other", "same_artwork"])(
  "applies the fact-sheet budget after reviewing long references as %s",
  async (relation) => {
    const t = harness();
    const { deviceId } = await seedDevice(t);
    const { artworkId } = await t.run((ctx) =>
      seedArtworkWithObject(ctx, {
        artwork: { title: "Harbor", artist: "Artist", wikidataId: "Q1" },
      }),
    );
    const article = "The artist painted the harbor outdoors during the summer.";
    const referenceFact = "The painting was first shown in a village exhibition.";
    const references = [0, 1].map((index) => ({
      url: `https://auction.example/${index}`,
      raw_content: `${index}. ${referenceFact} `.repeat(500),
    }));
    routes.push((url, init) => {
      if (url.href.startsWith(WIKIDATA)) {
        return jsonResponse({
          entities: {
            Q1: {
              id: "Q1",
              sitelinks: { enwiki: { title: "Harbor" } },
              claims: {
                P170: [
                  { references: [{ snaks: { P854: references.map(({ url }) => ({ datavalue: { value: url } })) } }] },
                ],
              },
            },
          },
        });
      }
      if (url.hostname === "en.wikipedia.org") return jsonResponse({ query: { pages: [{ extract: article }] } });
      if (url.href === "https://api.tavily.com/extract") {
        return jsonResponse({ results: references, usage: { credits: 2 } });
      }
      if (url.href !== TOKEN_FACTORY) return undefined;
      const body = JSON.parse(String(init?.body));
      const { name } = body.response_format.json_schema;
      const { input } = JSON.parse(body.messages[1].content);
      if (name === "referenceReview") {
        return completion({
          reviews: input.references.map((source: { source: string }) => ({
            source: source.source,
            relation,
            evidence: referenceFact,
            comparison: "Compared the object details.",
            conflicts: [],
          })),
        });
      }
      if (name === "factSheet") return completion([{ text: relation === "other" ? article : referenceFact }]);
      return completion([{ sentence: relation === "other" ? article : referenceFact, fact_ids: ["f1"] }]);
    });
    tavily({ results: [], images: [], usage: { credits: 1 } });
    await t.action(internal.docent.ensure, { artworkId, deviceId });
    const sources = factSheetSources();
    expect(sources.reduce((sum, source) => sum + source.text.length, 0)).toBe(
      relation === "other" ? article.length : 40_000,
    );
    // Accepted references share what is left of the budget after the catalogue prose, never displacing it.
    expect(sources.map(({ url }) => url)).toEqual(
      relation === "other"
        ? ["https://en.wikipedia.org/wiki/Harbor"]
        : ["https://en.wikipedia.org/wiki/Harbor", ...references.map(({ url }) => url)],
    );
    expect((await readArtwork(t, artworkId))?.docent?.en).toHaveLength(1);
  },
);

describe("docent for confirmed scan details", () => {
  async function confirmedFixture(options: { verifiedTitle?: string } = {}) {
    const setup = await fixture();
    const user = await seedDevice(setup.t);
    const scanId = await setup.t.run((ctx) =>
      seedScan(ctx, {
        deviceId: user.deviceId,
        venueId: setup.museumId,
        labelFlow: {
          stage: "verified",
          fields: {
            title: labelField(options.verifiedTitle ?? "Wheat Field with Cypresses", "wikidata"),
            artist: labelField("Vincent van Gogh", "wikidata"),
          },
          evidence: ["wikidata"],
          warnings: [],
          moderation: "clear",
          sourceUrl: PAGE,
          wikidataId: "Q18689458",
          updatedAt: Date.now(),
        },
      }),
    );
    const confirm = (source: "label" | "manual", fields: ConfirmedFields) =>
      user.as.mutation(api.scans.confirm, { scanId, source, fields });
    const view = () => user.as.query(api.scans.get, { scanId });
    const settle = async () => {
      // Let the scheduled action finish before advancing to its claim expiry.
      await vi.advanceTimersByTimeAsync(0);
      await setup.t.finishInProgressScheduledFunctions();
      await setup.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    return { ...setup, user, scanId, confirm, view, settle };
  }

  it("writes private prose for confirmed label details from the label's museum page and Wikidata item", async () => {
    vi.useFakeTimers();
    const { confirm, view, settle, artwork } = await confirmedFixture();
    everything();
    await confirm("label", { title: " Wheat Field with Cypresses ", artist: "Vincent van Gogh", date: "1889" });
    expect(await view()).toMatchObject({
      docentStatus: "writing",
      confirmed: {
        source: "label",
        fields: { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh", date: "1889" },
      },
    });
    await settle();
    vi.useRealTimers();
    const shown = await view();
    expect(shown?.docentStatus).toBe("ready");
    expect(shown?.docent).toHaveLength(2);
    expect(shown?.factSheet?.[0]).toEqual({ id: "f1", sourceUrl: PAGE, sourceLabel: "The Metropolitan Museum of Art" });
    expect(calls(PAGE)).toHaveLength(1);
    expect(calls(WIKIDATA).length).toBeGreaterThan(0);
    // The catalogue artwork with the same name is untouched.
    expect(await artwork()).not.toHaveProperty("docentUpdatedAt");
  });

  it("drops the label's museum page and Wikidata item once the work's name was edited", async () => {
    vi.useFakeTimers();
    const { confirm, view, settle } = await confirmedFixture({ verifiedTitle: "Cypresses" });
    everything();
    await confirm("label", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    await settle();
    vi.useRealTimers();
    expect(calls(PAGE)).toEqual([]);
    expect(calls(WIKIDATA)).toEqual([]);
    expect(bodies(TAVILY)[0].query).toContain('"Wheat Field with Cypresses" Vincent van Gogh');
    expect((await view())?.docentStatus).toBe("ready");
  });

  it("settles as unavailable when research finds nothing to cite, and retry leaves it alone", async () => {
    vi.useFakeTimers();
    const { user, scanId, confirm, view, settle } = await confirmedFixture();
    tavily({ results: [], usage: { credits: 1 } });
    models();
    await confirm("manual", { title: "Ellington, East Yorkshire", artist: "Benjamin Haughton" });
    await settle();
    expect((await view())?.docentStatus).toBe("unavailable");
    const searches = calls(TAVILY).length;
    await user.as.mutation(api.docent.retry, { scanId });
    await settle();
    vi.useRealTimers();
    expect(calls(TAVILY)).toHaveLength(searches);
    expect(calls(TOKEN_FACTORY)).toEqual([]);
  });

  it("reports only bounded source diagnostics for a failed private scan search", async () => {
    vi.useFakeTimers();
    vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
    const sentry = "https://example.ingest.sentry.io/";
    routes.push((url) => (url.href.startsWith(sentry) ? new Response("{}") : undefined));
    const { confirm, view, settle } = await confirmedFixture();
    tavily({}, 503);
    await confirm("manual", { title: "PrivateArtworkMarker", artist: "PrivateArtistMarker" });
    await settle();
    vi.useRealTimers();
    const events = calls(sentry).map(([, init]) => JSON.parse(String(init?.body).split("\n")[2]));
    const reports = events.filter((event) => event.tags.operation === "docent.ensureForScan");
    expect(reports).toHaveLength(1);
    expect(reports[0].contexts).toEqual({ operation: { stage: "gather", sourceCount: 0, gatherFailures: 1 } });
    expect(reports[0].fingerprint).toEqual(["convex", "docent.ensureForScan", "research_failed"]);
    expect(JSON.stringify(reports)).not.toMatch(/PrivateArtworkMarker|PrivateArtistMarker|https?:|scan_id|device_id/);
    expect((await view())?.docentStatus).toBe("failed");
    expect(calls(TOKEN_FACTORY)).toEqual([]);
  });

  it("retries research after a temporary source failure", async () => {
    vi.useFakeTimers();
    const { user, scanId, confirm, view, settle } = await confirmedFixture();
    tavily({}, 503);
    await confirm("manual", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    await settle();
    expect((await view())?.docentStatus).toBe("failed");
    const searches = calls(TAVILY).length;
    routes = [];
    everything();
    await user.as.mutation(api.docent.retry, { scanId });
    expect((await view())?.docentStatus).toBe("writing");
    await settle();
    vi.useRealTimers();
    expect(calls(TAVILY).length).toBeGreaterThan(searches);
    expect((await view())?.docentStatus).toBe("ready");
  });

  it("keeps a run whose prose was rejected retryable", async () => {
    vi.useFakeTimers();
    const { user, scanId, confirm, view, settle } = await confirmedFixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    models(facts, [{ sentence: "This sentence cites an unknown fact.", fact_ids: ["missing"] }]);
    await confirm("label", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    await settle();
    expect((await view())?.docentStatus).toBe("failed");
    expect((await view())?.factSheet?.length).toBeGreaterThan(0);
    const searches = calls(TAVILY).length;
    const extractions = modelCalls("factSheet").length;
    routes = [];
    everything();
    await user.as.mutation(api.docent.retry, { scanId });
    expect((await view())?.docentStatus).toBe("writing");
    await settle();
    vi.useRealTimers();
    expect((await view())?.docentStatus).toBe("ready");
    expect(calls(TAVILY)).toHaveLength(searches);
    expect(modelCalls("factSheet")).toHaveLength(extractions);
    expect(bodies(TOKEN_FACTORY).at(-1)?.model).toBe(DOCENT_MODEL);
  });

  it("skips research for details without an artist and keeps prose when the same details are confirmed again", async () => {
    vi.useFakeTimers();
    const { t, scanId, confirm, view, settle } = await confirmedFixture();
    everything();
    await confirm("manual", { title: "Harbour at dusk" });
    await settle();
    expect((await view())?.docentStatus).toBe("unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
    await confirm("label", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    await settle();
    const generation = (await t.run((ctx) => ctx.db.get("scans", scanId)))?.confirmed?.generation;
    await confirm("label", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    await settle();
    vi.useRealTimers();
    expect((await t.run((ctx) => ctx.db.get("scans", scanId)))?.confirmed?.generation).toBe(generation);
    expect((await view())?.docent).toHaveLength(2);
  });

  it("researches from the page found online only while the confirmed work is the one it names", async () => {
    const { t, scanId, confirm } = await confirmedFixture();
    const webUrl = "https://art.example/reviews/wheat-field";
    const work = {
      title: "Wheat Field with Cypresses",
      artist: "Vincent van Gogh",
      date: "1889",
      accession: "1993.132",
    };
    await t.run(async (ctx) => {
      const flow = (await ctx.db.get("scans", scanId))!.labelFlow!;
      await ctx.db.patch("scans", scanId, {
        labelFlow: {
          ...flow,
          sourceUrl: undefined,
          wikidataId: undefined,
          evidence: [],
          webUrl,
          fields: {
            title: labelField(work.title, "ocr"),
            artist: labelField(work.artist, "ocr"),
            date: labelField(work.date, "ocr"),
            accession: labelField(work.accession, "ocr"),
          },
        },
      });
    });
    const claimed = async (edits: Partial<typeof work>) => {
      await confirm("label", { ...work, ...edits });
      const { generation, docentClaimedAt: claimedAt } = (await t.run((ctx) => ctx.db.get("scans", scanId)))!
        .confirmed!;
      return t.mutation(internal.docent.claimScan, { scanId, generation, claimedAt });
    };
    expect(await claimed({})).toMatchObject({ webUrl });
    expect(await claimed({ title: "Cypresses" })).not.toHaveProperty("webUrl");
    expect(await claimed({ date: "1890" })).not.toHaveProperty("webUrl");
    expect(await claimed({ accession: undefined })).not.toHaveProperty("webUrl");
  });

  it("ignores a run's late write once newer details were confirmed", async () => {
    const { t, scanId, confirm } = await confirmedFixture();
    await confirm("manual", { title: "First", artist: "Someone" });
    const claimedAt = (await t.run((ctx) => ctx.db.get("scans", scanId)))?.confirmed?.docentClaimedAt;
    const context = await t.mutation(internal.docent.claimScan, { scanId, generation: 1, claimedAt });
    expect(context?.target).toEqual({ title: "First", artist: "Someone" });
    await confirm("manual", { title: "Second", artist: "Someone" });
    expect(
      await t.mutation(internal.docent.writeScan, {
        scanId,
        generation: 1,
        claimedAt: context!.claimedAt,
        docentEn: [{ sentence: "A stale sentence about the first work.", factIds: ["f1"] }],
      }),
    ).toBe(false);
    expect((await t.run((ctx) => ctx.db.get("scans", scanId)))?.confirmed).toMatchObject({
      generation: 2,
      fields: { title: "Second" },
    });
  });

  it("protects a retry of the same details from the expired run's research, prose and failure", async () => {
    vi.useFakeTimers();
    const { t, scanId, user, confirm, view, settle } = await confirmedFixture();
    everything();
    await confirm("manual", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    const claimedAt = (await t.run((ctx) => ctx.db.get("scans", scanId)))!.confirmed!.docentClaimedAt!;
    const first = { scanId, generation: 1, claimedAt };
    vi.setSystemTime(claimedAt + CLAIM_MS - 1000);
    expect(await t.mutation(internal.docent.claimScan, first)).toBeTruthy();
    vi.setSystemTime(claimedAt + CLAIM_MS);
    await t.mutation(internal.docent.expireScanClaim, first);
    expect(await t.mutation(internal.docent.claimScan, first)).toBeNull();
    await user.as.mutation(api.docent.retry, { scanId });
    const factSheet = [{ id: "f1", text: facts[0].text, sourceUrl: PAGE, sourceLabel: "The Met", sourceScore: 1 }];
    expect(await t.mutation(internal.docent.saveScanResearch, { ...first, factSheet })).toBe(false);
    expect(await t.mutation(internal.docent.writeScan, { ...first, docentEn: [] })).toBe(false);
    await t.mutation(internal.docent.failScan, { ...first, unavailable: true });
    expect((await view())?.docentStatus).toBe("writing");
    await settle();
    vi.useRealTimers();
    expect((await view())?.docentStatus).toBe("ready");
  });

  it.each(["unsupported_version", "failed"] as const)("confirms details after recognition is %s", async (status) => {
    const { t, scanId, confirm, view } = await confirmedFixture();
    await t.run((ctx) => ctx.db.patch("scans", scanId, { status }));
    await confirm("label", { title: "A work read from the label" });
    expect(await view()).toMatchObject({
      status,
      confirmed: { source: "label", fields: { title: "A work read from the label" } },
      docentStatus: "unavailable",
    });
    await confirm("manual", { title: "My corrected title" });
    expect(await view()).toMatchObject({
      confirmed: { source: "manual", fields: { title: "My corrected title" } },
    });
  });

  it("claims the run as the details are confirmed, so one that never starts ends as a failure to retry", async () => {
    vi.useFakeTimers();
    const { t, user, scanId, confirm, view, settle } = await confirmedFixture();
    await confirm("manual", { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" });
    expect((await t.run((ctx) => ctx.db.get("scans", scanId)))?.confirmed?.docentClaimedAt).toEqual(expect.any(Number));
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.name === "docent:ensureForScan") await ctx.scheduler.cancel(job._id);
      }
    });
    expect((await view())?.docentStatus).toBe("writing");
    await vi.advanceTimersByTimeAsync(CLAIM_MS);
    await t.finishInProgressScheduledFunctions();
    expect((await view())?.docentStatus).toBe("failed");
    everything();
    await user.as.mutation(api.docent.retry, { scanId });
    expect((await view())?.docentStatus).toBe("writing");
    await settle();
    vi.useRealTimers();
    expect((await view())?.docentStatus).toBe("ready");
  });

  it("shows unwritten details with no run behind them as failed", async () => {
    const { t, scanId, view } = await confirmedFixture();
    await t.run((ctx) =>
      ctx.db.patch("scans", scanId, {
        confirmed: {
          source: "manual",
          fields: { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" },
          confirmedAt: 1,
          generation: 1,
        },
      }),
    );
    expect((await view())?.docentStatus).toBe("failed");
  });

  it("rejects another device, an unverified label, a blank title, and a scan still identifying", async () => {
    const { t, user, scanId, confirm } = await confirmedFixture();
    const other = await seedDevice(t);
    await expect(
      other.as.mutation(api.scans.confirm, { scanId, source: "manual", fields: { title: "Mine" } }),
    ).rejects.toMatchObject({ data: { code: "invalid_scan" } });
    await expect(confirm("manual", { title: "   " })).rejects.toMatchObject({ data: { code: "invalid_fields" } });
    const unread = await t.run((ctx) => seedScan(ctx, { deviceId: user.deviceId }));
    await expect(
      user.as.mutation(api.scans.confirm, { scanId: unread, source: "label", fields: { title: "Read" } }),
    ).rejects.toMatchObject({ data: { code: "label_not_verified" } });
    const pending = await t.run((ctx) => seedScan(ctx, { deviceId: user.deviceId, status: "pending" }));
    await expect(
      user.as.mutation(api.scans.confirm, { scanId: pending, source: "manual", fields: { title: "Too soon" } }),
    ).rejects.toMatchObject({ data: { code: "invalid_scan" } });
  });
});

describe("story states", () => {
  it.each([2, 4])("respects a cap of %i calls when a non-English draft needs rewriting", async (cap) => {
    const { t, work, artwork, spend, ensure } = await fixture();
    await t.run(async (ctx) => {
      await patchArtworkContent(
        ctx,
        { _id: work.artworkId },
        {
          factSheet: [{ id: "f1", text: facts[0].text, sourceUrl: PAGE, sourceLabel: "Museum", sourceScore: 1 }],
        },
      );
      await ctx.db.patch("artworks", work.artworkId, { factSheetUpdatedAt: 1 });
    });
    vi.stubEnv("DAILY_TOKEN_FACTORY_CALL_CAP", String(cap));
    let requests = 0;
    routes.push((url) => {
      if (url.href !== TOKEN_FACTORY) return undefined;
      if (++requests === 1) return new Response("Busy", { status: 429, headers: { "retry-after": "0" } });
      return completion([
        {
          sentence:
            requests === 2
              ? "Vincent van Gogh dipinse questo campo di grano nel 1889 con il cielo."
              : "Vincent van Gogh painted this wheat field in 1889.",
          fact_ids: ["f1"],
        },
      ]);
    });
    await ensure();
    expect(requests).toBe(cap === 2 ? 2 : 3);
    expect(await spend()).toMatchObject({ tokenFactoryCalls: requests });
    const stored = await artwork();
    expect(stored?.factSheet).toHaveLength(1);
    expect(Boolean(stored?.docentFailedAt)).toBe(cap === 2);
    expect(stored?.docent?.en).toEqual(
      cap === 2 ? undefined : [{ sentence: "Vincent van Gogh painted this wheat field in 1889.", factIds: ["f1"] }],
    );
  });

  it("translates unspaced research instead of settling it as catalogue-only", async () => {
    const { t, work, artwork, ensure } = await fixture();
    const text = "この作品は、画家が庭の池に映る光を長年観察して描いた連作の一つです。";
    await t.run(async (ctx) => {
      await patchArtworkContent(
        ctx,
        { _id: work.artworkId },
        {
          factSheet: [{ id: "f1", text, sourceUrl: PAGE, sourceLabel: "Museum", sourceScore: 1 }],
        },
      );
      await ctx.db.patch("artworks", work.artworkId, { factSheetUpdatedAt: 1 });
    });
    models([], [{ sentence: "The artist studied reflections in the garden pond for this series.", fact_ids: ["f1"] }]);
    await ensure();
    expect((await artwork())?.docent?.en).toHaveLength(1);
    expect((await artwork())?.docentNoSources).toBeUndefined();
  });

  it("writes the story in English when the first draft copies a foreign-language source", async () => {
    const { artwork, ensure } = await fixture();
    page(PAGE, ownerPage);
    wikidata();
    tavily();
    let drafts = 0;
    routes.push((url, init) => {
      if (url.href !== TOKEN_FACTORY || JSON.parse(String(init?.body)).model !== DOCENT_MODEL) return undefined;
      drafts++;
      return completion(
        drafts === 1
          ? [{ sentence: "Vincent van Gogh dipinse questo campo di grano nel 1889 con il cielo.", fact_ids: ["f1"] }]
          : [{ sentence: "Vincent van Gogh painted this wheat field in 1889.", fact_ids: ["f1"] }],
      );
    });
    models();
    await ensure();
    expect(drafts).toBe(2);
    expect((await artwork())?.docent?.en).toEqual([
      { sentence: "Vincent van Gogh painted this wheat field in 1889.", factIds: ["f1"] },
    ]);
    const retry = JSON.parse(modelCalls("docent")[1].messages[1].content);
    expect(retry.previousAttemptProblems).toContain("not in English");
  });

  it("stops showing a crashed run as writing once its claim expires", async () => {
    vi.useFakeTimers();
    try {
      const { t, work, artwork } = await fixture();
      const { as } = await seedDevice(t);
      expect(await t.mutation(internal.docent.claim, { artworkId: work.artworkId })).toEqual(expect.any(Number));
      expect(await as.query(api.artworks.enrichment, { artworkId: work.artworkId })).toMatchObject({
        docentWriting: true,
      });
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      await t.finishInProgressScheduledFunctions();
      expect(await artwork()).not.toHaveProperty("enrichClaimedAt");
      expect(await artwork()).toHaveProperty("docentFailedAt");
      expect(await as.query(api.artworks.enrichment, { artworkId: work.artworkId })).toMatchObject({
        docentWriting: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("claims an opened work's run in the same call, so one that never starts ends as a failure", async () => {
    vi.useFakeTimers();
    try {
      const { t, work } = await fixture();
      const { as } = await seedDevice(t);
      const story = () => as.query(api.artworks.enrichment, { artworkId: work.artworkId });
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
      expect(await story()).toMatchObject({ docentWriting: true, docentStatus: "writing", docentGeneration: 1 });
      await t.run(async (ctx) => {
        for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
          if (job.name === "docent:ensure") await ctx.scheduler.cancel(job._id);
        }
      });
      await vi.advanceTimersByTimeAsync(CLAIM_MS);
      await t.finishInProgressScheduledFunctions();
      expect(await story()).toMatchObject({ docentWriting: false, docentStatus: "failed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("neither researches nor waits on a retired work", async () => {
    const { t, work } = await fixture();
    await t.run((ctx) => ctx.db.patch("artworks", work.artworkId, { retiredAt: 1 }));
    expect(await t.mutation(internal.docent.claim, { artworkId: work.artworkId })).toBeNull();
    const stored = await t.run((ctx) => ctx.db.get("artworks", work.artworkId));
    expect(docentStatusOf(stored!, null)).toBe("unavailable");
  });

  it("waits an hour before an open retries a failed run, but Try again asks at once", async () => {
    vi.useFakeTimers();
    try {
      const { t, work } = await fixture();
      const { as } = await seedDevice(t);
      await t.run((ctx) => ctx.db.patch("artworks", work.artworkId, { docentFailedAt: Date.now() }));
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(false);
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId, retry: true })).toBe(true);
      await t.run((ctx) => ctx.db.patch("artworks", work.artworkId, { enrichClaimedAt: undefined }));
      await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
      expect(await as.mutation(api.artworks.research, { artworkId: work.artworkId })).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows research that found nothing as unavailable and does not search again on every scan", async () => {
    const { t, work } = await fixture();
    await t.run((ctx) =>
      ctx.db.patch("artworks", work.artworkId, { docentNoSources: true, docentFailedAt: Date.now() }),
    );
    const stored = await t.run((ctx) => ctx.db.get("artworks", work.artworkId));
    expect(docentStatusOf(stored!, null)).toBe("unavailable");
    expect(await t.mutation(internal.docent.claim, { artworkId: work.artworkId })).toBeNull();
    // An explicit retry clears the failure time, and with it the wait.
    await t.run((ctx) => ctx.db.patch("artworks", work.artworkId, { docentFailedAt: undefined }));
    expect(await t.mutation(internal.docent.claim, { artworkId: work.artworkId })).toEqual(expect.any(Number));
  });
});

it("reports only reference rejection counts when research stays retryable", async () => {
  const t = harness();
  const { deviceId } = await seedDevice(t);
  const { artworkId } = await t.run((ctx) =>
    seedArtworkWithObject(ctx, {
      artwork: { title: "Private target title", artist: "Private artist", wikidataId: "Q1" },
    }),
  );
  const citation = "https://auction.example/private-source?secret=private-token";
  const text =
    "Private source passage describing a painting in sufficient detail to be included in the reference review.";
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  routes.push((url) => {
    if (url.href.startsWith("https://example.ingest.sentry.io/")) return new Response("{}");
    if (url.href.startsWith(WIKIDATA)) {
      return jsonResponse({
        entities: {
          Q1: {
            id: "Q1",
            claims: {
              P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: citation } }] } }] }],
            },
          },
        },
      });
    }
    if (url.href === "https://api.tavily.com/extract") {
      return jsonResponse({ results: [{ url: citation, raw_content: text }], usage: { credits: 1 } });
    }
    if (url.href === TOKEN_FACTORY) {
      return completion({
        reviews: [
          {
            source: "s1",
            relation: "same_artwork",
            evidence: "Private fabricated quotation",
            comparison: "Private comparison",
            conflicts: [],
          },
        ],
      });
    }
  });
  tavily({ results: [], images: [], usage: { credits: 1 } });
  await t.action(internal.docent.ensure, { artworkId, deviceId });
  const envelopes = calls("https://example.ingest.sentry.io/").map(([, init]) =>
    JSON.parse(String(init?.body).split("\n")[2]),
  );
  const review = envelopes.find((event) => event.tags.operation === "docent.referenceReview");
  expect(review.contexts.operation).toEqual({
    referenceCount: 1,
    reviewCount: 1,
    missingReviewCount: 0,
    invalidReviewCount: 0,
    ungroundedEvidenceCount: 1,
    invalidConflictCount: 0,
  });
  expect(
    envelopes.some((event) => event.tags.operation === "docent.ensure" && event.tags.reason === "sources_unavailable"),
  ).toBe(true);
  const serialized = JSON.stringify(envelopes);
  for (const sensitive of [
    citation,
    text,
    "Private target",
    "Private artist",
    "Private fabricated",
    "Private comparison",
    "private-token",
  ]) {
    expect(serialized).not.toContain(sensitive);
  }
  const artwork = await readArtwork(t, artworkId);
  expect(artwork?.docentFailedAt).toBeTypeOf("number");
  expect(artwork?.docentNoSources).toBeUndefined();
  expect(artwork?.factSheet).toBeUndefined();
  expect(artwork?.docent).toBeUndefined();
});
