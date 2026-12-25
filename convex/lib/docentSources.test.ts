import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionCtx } from "../_generated/server";
import { articDescription } from "./artic";
import { gatherSources, trimSources } from "./docentSources";
import { reportBackendError } from "./observability";
import { applyReferenceReview, referenceReviewInput } from "./referenceReview";
import { sourceScore } from "./sourceScores";
import { extractWithCredit, searchWithCredit } from "./tavilySpend";
import { fetchVenuePage } from "./venueFetch";
import { commonsFileHtml, findEntityByStatement, getEntity, wikipediaArticle, type WikidataEntity } from "./wikidata";

vi.mock("./artic", () => ({ articDescription: vi.fn<typeof articDescription>() }));
vi.mock("./observability", () => ({ reportBackendError: vi.fn<typeof reportBackendError>() }));
vi.mock("./tavilySpend", () => ({
  searchWithCredit: vi.fn<typeof searchWithCredit>(),
  extractWithCredit: vi.fn<typeof extractWithCredit>(),
}));
vi.mock("./venueFetch", async (original) => ({
  ...(await original<typeof import("./venueFetch")>()),
  fetchVenuePage: vi.fn<typeof fetchVenuePage>(),
}));
vi.mock("./wikidata", async (original) => ({
  ...(await original<typeof import("./wikidata")>()),
  commonsFileHtml: vi.fn<typeof commonsFileHtml>(),
  findEntityByStatement: vi.fn<typeof findEntityByStatement>(),
  getEntity: vi.fn<typeof getEntity>(),
  wikipediaArticle: vi.fn<typeof wikipediaArticle>(),
}));

const pageUrl = "https://www.metmuseum.org/art/collection/search/1";
const input = {
  artwork: { title: "Painting", artist: "Artist" },
  owner: { name: "Museum", website: "https://www.metmuseum.org" },
  pageUrl,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(findEntityByStatement).mockResolvedValue(null);
  vi.mocked(getEntity).mockResolvedValue(null);
  vi.mocked(wikipediaArticle).mockResolvedValue("");
  vi.mocked(articDescription).mockResolvedValue("");
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [{ url: pageUrl, title: "Painting", content: "Verified museum description", score: 1, images: [] }],
  });
});
afterEach(() => vi.restoreAllMocks());

it.each(["http_202", "http_403", "http_429", "empty_page"])(
  "reads an owner page the museum blocks (%s) through the extractor when search misses it",
  async (reason) => {
    vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason }));
    vi.mocked(searchWithCredit).mockResolvedValue({ results: [], images: [] });
    const text =
      "The painting shows the museum's garden pond in early summer light, painted outdoors over several weeks.";
    vi.mocked(extractWithCredit).mockResolvedValueOnce({
      results: [{ url: pageUrl, text: `**${text}**` }],
      failures: 0,
    });
    const result = await gatherSources({} as ActionCtx, input);
    expect(result.failures).toBe(0);
    expect(result.sources).toEqual([expect.objectContaining({ url: pageUrl, score: 1, firstParty: true, text })]);
    expect(reportBackendError).not.toHaveBeenCalled();
  },
);

it("drops footnote markers from search text so a copied sentence still matches", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      {
        url: pageUrl,
        title: "Painting",
        content:
          "It was painted in 1916.[[1]](https://en.wikipedia.org/wiki/X#cite_note-1) It hangs in Paris.[2][citation needed]",
        score: 1,
        images: [],
      },
    ],
  });
  const { sources } = await gatherSources({} as ActionCtx, input);
  expect(sources[0].text).toBe("Painting\nIt was painted in 1916. It hangs in Paris.");
});

it.each(["https://www.artic.edu/artworks/16568", "https://www.artic.edu/artworks/16568/water-lilies"])(
  "uses Chicago search evidence for the same artwork number when the owner URL is %s",
  async (ownerUrl) => {
    vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
    const matchingUrl = "https://www.artic.edu/artworks/16568/water-lilies?utm_source=search";
    const articleUrl = "https://www.artic.edu/articles/862/color-chemistry-and-creativity-in-monets-water-lilies";
    vi.mocked(searchWithCredit).mockResolvedValue({
      images: [],
      results: [
        { url: matchingUrl, title: "Water Lilies", content: "Description of this painting.", score: 1, images: [] },
        {
          url: "https://www.artic.edu/artworks/16569/water-lilies",
          title: "Water Lilies",
          content: "A different painting with the same title.",
          score: 1,
          images: [],
        },
        {
          url: articleUrl,
          title: "Conservation",
          content: "Research about [this painting](/artworks/16568/water-lilies).",
          score: 1,
          images: [],
        },
      ],
    });
    const result = await gatherSources({} as ActionCtx, {
      artwork: { title: "Water Lilies", artist: "Claude Monet" },
      owner: { name: "Art Institute of Chicago", website: "https://www.artic.edu" },
      pageUrl: ownerUrl,
    });
    expect(result.sources.map(({ url }) => url)).toEqual([matchingUrl, articleUrl]);
    expect(result.failures).toBe(0);
  },
);

const found = (url: string, content: string) => ({ url, title: "", content, score: 1, images: [] });

it("accepts pages titled for the work that cite it, but not studies, other works or artist pages", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  const titled = (url: string, title: string, content: string) => ({ ...found(url, content), title });
  const caption = "Claude Monet. Water Lilies, 1906. The Art Institute of Chicago, 1933.1157.";
  const link = "[Water Lilies](/artworks/16568/water-lilies)";
  const catalogue = "https://www.artic.edu/digital-publications/48/monet/418/cat-44-water-lilies-1906";
  const video = "https://www.artic.edu/videos/21/claude-monets-water-lilies";
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      titled(catalogue, "Cat. 44 Water Lilies, 1906 | The Art Institute of Chicago", `${caption}\n\nAn obsession.`),
      titled(
        "https://www.artic.edu/digital-publications/48/monet/421/cat-47-water-lily-pond",
        "Cat. 47 Water Lily Pond, 1917/19 | The Art Institute of Chicago",
        caption,
      ),
      titled(
        "https://www.artic.edu/digital-publications/48/monet/417/cat-43-study",
        "Cat. 43 Study for “Water Lilies,” 1905 | The Art Institute of Chicago",
        caption,
      ),
      titled(
        "https://www.artic.edu/artworks/1/sketch",
        "Oil Sketch for “Water Lilies” | The Art Institute of Chicago",
        link,
      ),
      titled(
        "https://www.artic.edu/artworks/16569/water-lilies",
        "Water Lilies, 1907 | The Art Institute of Chicago",
        `A different painting.\n\nRelated work: ${caption} ${link}`,
      ),
      titled("https://www.artic.edu/artists/35809/claude-monet", "Claude Monet | The Art Institute of Chicago", link),
      titled(video, "Claude Monet's Water Lilies | Essentials Tour | The Art Institute of Chicago", link),
    ],
  });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Water Lilies", artist: "Claude Monet" },
    owner: { name: "Art Institute of Chicago", website: "https://www.artic.edu" },
    pageUrl: "https://www.artic.edu/artworks/16568",
    accession: "1933.1157",
  });
  expect(result.sources.map(({ url }) => url)).toEqual([catalogue, video]);
});

it("searches the verified owner's sites and accepts its artwork even outside the static domain list", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  const url = "https://collection.museum.example/work/1";
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [found(url, "Curatorial research. ".repeat(100))],
  });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Harbor", artist: "Jane Painter" },
    owner: {
      name: "Museum",
      website: "https://museum.example",
      collectionSiteUrl: "https://collection.museum.example",
    },
    pageUrl: url,
  });
  expect(result.sources).toEqual([expect.objectContaining({ url, score: 1 })]);
  expect(searchWithCredit).toHaveBeenCalledTimes(1);
  expect(searchWithCredit).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      includeDomains: expect.arrayContaining([
        "museum.example",
        "sfmoma.org",
        "famsf.org",
        "asianart.org",
        "bampfa.org",
      ]),
    }),
  );
  expect(sourceScore("https://shop.museum.example/work/1", ["museum.example"])).toBeNull();
  expect(sourceScore("https://museum.example.evil.test/work/1", ["museum.example"])).toBeNull();
});

describe("a museum's own audio guide", () => {
  const script = "Look at the lively brushwork, which conveys the rush of the wind and the heat of the afternoon.";
  const short = "Look at the luminous sky above the wheat field.";
  const label = "Cypresses gained ground in his work by late June, when he gave them a series of their own. ";
  const page = (overview: string) =>
    `## Overview\n\n${overview}\n\n## Audio\n\n# 133. Painting\n\n${short}\n\n${script}\n\n## More Artwork\n\n${"Other works in the collection. ".repeat(60)}`;
  const read = async (overview: string) => {
    vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_429" }));
    vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [found(pageUrl, page(overview))] });
    return (await gatherSources({} as ActionCtx, input)).sources[0].text;
  };

  it("is not retold when the rest of the research says enough", async () => {
    const text = await read(label.repeat(20));
    expect(text).not.toContain(script);
    expect(text).toContain("More Artwork");
  });

  it.each(["Audio", "\n  Audio <em>Guide</em>\n", "<div>Audio Guide</div>"])(
    "recognizes the audio heading %s in directly fetched HTML and preserves the following section",
    async (title) => {
      vi.mocked(fetchVenuePage).mockResolvedValue({
        url: pageUrl,
        html: `<main><h2>Overview</h2><p>${label.repeat(20)}</p><h2>${title}</h2><p>${short}</p><p>${script}</p><h2>Provenance</h2></main>`,
      });
      vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
      const { sources } = await gatherSources({} as ActionCtx, input);
      expect(sources[0].text).toBe(`Overview\n${label.repeat(20).trim()}\nProvenance`);
    },
  );

  it.each([script, script.replace("brushwork", "BRUSHWORK").replace("the rush", "the   rush")])(
    "removes only long copies on a different page: %s",
    async (copy) => {
      vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
      const essay = "https://www.metmuseum.org/essays/painting";
      vi.mocked(searchWithCredit).mockResolvedValue({
        images: [],
        results: [found(pageUrl, page(label.repeat(20))), found(essay, `[Painting](${pageUrl})\n${short}\n${copy}`)],
      });
      const { sources } = await gatherSources({} as ActionCtx, input);
      expect(sources.find(({ url }) => url === essay)?.text).toBe(`Painting\n${short}`);
    },
  );

  it.each([`[Painting](${pageUrl})`, "Painting by Artist. Accession 1987.1."])(
    "does not count a catalogue essay whose only identifying evidence is in the recording: %s",
    async (evidence) => {
      const essay = "https://www.metmuseum.org/essays/other";
      vi.mocked(fetchVenuePage).mockResolvedValue({ url: pageUrl, html: `<main>${label.repeat(20)}</main>` });
      vi.mocked(searchWithCredit).mockResolvedValue({
        images: [],
        results: [found(essay, `${"This essay describes a different painting. ".repeat(40)}\n\n## Audio\n${evidence}`)],
      });
      const { sources } = await gatherSources({} as ActionCtx, { ...input, accession: "1987.1" });
      expect(sources.map(({ url }) => url)).toEqual([pageUrl]);
    },
  );

  it("rechecks links in copied lines before counting an essay toward the cutoff", async () => {
    const essay = "https://www.metmuseum.org/essays/other";
    vi.mocked(fetchVenuePage).mockResolvedValue({
      url: pageUrl,
      html: `<main><p>Oil on canvas.</p><h2>Audio</h2><p>${script}</p></main>`,
    });
    vi.mocked(searchWithCredit).mockResolvedValue({
      images: [],
      results: [found(essay, `${label.repeat(20)}\n[${script}](${pageUrl})`)],
    });
    const { sources } = await gatherSources({} as ActionCtx, input);
    expect(sources.find(({ url }) => url === pageUrl)?.text).toContain(script);
  });

  it.each(["unrelated", "shorter copy"])("ignores a transcript on a discarded %s result", async (kind) => {
    const html = `<main><p>${label.repeat(20)}</p><p>${script}</p></main>`;
    vi.mocked(fetchVenuePage).mockResolvedValue({ url: pageUrl, html });
    const url = kind === "unrelated" ? "https://www.tate.org.uk/art/1" : pageUrl;
    vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [found(url, `## Audio\n${script}`)] });
    const { sources } = await gatherSources({} as ActionCtx, input);
    expect(sources).toHaveLength(1);
    expect(sources[0].text).toContain(script);
  });

  it("keeps the guide when only a pending reference has enough prose", async () => {
    const url = "https://auction.example/lot/1";
    vi.mocked(getEntity).mockResolvedValue({
      id: "Q1",
      claims: { P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: url } }] } }] }] },
    });
    vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
    vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [found(pageUrl, page("Oil on canvas."))] });
    vi.mocked(extractWithCredit).mockResolvedValueOnce({
      results: [{ url, text: "Another work sold at auction. ".repeat(50) }],
      failures: 0,
    });
    const artwork = { ...input.artwork, wikidataId: "Q1" };
    const { sources } = await gatherSources({} as ActionCtx, { ...input, artwork });
    expect(referenceReviewInput(sources, artwork).references).toHaveLength(1);
    expect(sources.find(({ url }) => url === pageUrl)?.text).toContain(script);
  });
});

it("makes one accession fallback for thin research and accepts an owner essay without a hyperlink", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  const url = "https://www.sfmoma.org/essay/harbor";
  vi.mocked(searchWithCredit)
    .mockResolvedValueOnce({ images: [], results: [] })
    .mockResolvedValueOnce({
      images: [],
      results: [found(url, "Harbor by Jane Painter. Accession 1987.1. The blue paint was applied in broad strokes.")],
    });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Harbor", artist: "Jane Painter" },
    owner: { name: "SFMOMA", website: "https://www.sfmoma.org" },
    pageUrl: "https://www.sfmoma.org/artwork/1987.1",
    accession: "1987.1",
  });
  expect(result.sources.map((source) => source.url)).toEqual([url]);
  expect(searchWithCredit).toHaveBeenCalledTimes(2);
  expect(vi.mocked(searchWithCredit).mock.calls[1][1].query).toContain('"1987.1"');
});

it("rejects same-title essays with a different accession, artist, or museum", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      found("https://www.sfmoma.org/essay/other-number", "Harbor by Jane Painter. Accession 1987.10."),
      found("https://www.sfmoma.org/essay/other-part", "Harbor by Jane Painter. Accession 1987.1.2."),
      found("https://www.sfmoma.org/artwork/other-work", "Related work: Harbor by Jane Painter. Accession 1987.1."),
      found("https://www.sfmoma.org/essay/other-artist", "Harbor by John Painter. Accession 1987.1."),
      found("https://www.metmuseum.org/essays/other-museum", "Harbor by Jane Painter. Accession 1987.1."),
    ],
  });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Harbor", artist: "Jane Painter" },
    owner: { name: "SFMOMA", website: "https://www.sfmoma.org" },
    pageUrl: "https://www.sfmoma.org/artwork/1987.1",
    accession: "1987.1",
  });
  expect(result.sources).toEqual([]);
});

const webUrl = "https://art.example/reviews/harbor";
const webInput = { artwork: { title: "Harbor", artist: "Jane Painter", date: "1994" }, owner: null, webUrl };

it.each([false, true])(
  "rechecks a label page whose only matching caption is in the guide (other evidence=%s)",
  async (other) => {
    const caption = "Jane Painter, Harbor, 1994.";
    const url = "https://www.moma.org/collection/works/1";
    const otherUrl = "https://www.tate.org.uk/art/1";
    const unrelated = "The other painting depicts the hills in southern France. ".repeat(30);
    const matching = `${caption}\n${"Fishing boats are tied to the pier. ".repeat(40)}`;
    vi.mocked(searchWithCredit).mockResolvedValue({
      images: [],
      results: [found(url, `${unrelated}\n## Audio\n${caption}`), ...(other ? [found(otherUrl, matching)] : [])],
    });
    const { sources } = await gatherSources({} as ActionCtx, { ...webInput, webUrl: url });
    expect(sources).toHaveLength(1);
    expect(sources[0].text).toContain(caption);
    expect(sources[0].url).toBe(other ? otherUrl : url);
  },
);

it("keeps the actual collection record when the label URL lists the work only as related", async () => {
  const other = "https://www.artic.edu/artworks/123";
  const actual = "https://www.artic.edu/artworks/124";
  const caption = "Jane Painter, Harbor, 1994.";
  const text = "Sunset shows the boats sailing out across the bay in the evening. Related works: " + caption;
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [found(other, text), found(actual, caption)],
  });
  vi.mocked(extractWithCredit).mockResolvedValue({ results: [{ url: other, text }], failures: 0 });
  const result = await gatherSources({} as ActionCtx, { ...webInput, webUrl: other });
  expect(result.sources.map((source) => source.url)).toEqual([actual]);
});

it("discards a related-work snippet even when the fallback repeats it after extraction", async () => {
  const url = "https://www.moma.org/collection/works/1";
  const actual = "https://www.moma.org/collection/works/2";
  const caption = "Jane Painter, Harbor, 1994.";
  const text = "Sunset shows the boats sailing out across the bay in the evening. Related works: " + caption;
  vi.mocked(searchWithCredit)
    .mockResolvedValueOnce({ images: [], results: [found(url, caption)] })
    .mockResolvedValue({ images: [], results: [found(url + "?utm_source=search", caption), found(actual, caption)] });
  vi.mocked(extractWithCredit).mockResolvedValue({ results: [{ url, text }], failures: 0 });
  const result = await gatherSources({} as ActionCtx, { ...webInput, webUrl: url });
  expect(result.sources.map((source) => source.url)).toEqual([actual]);
  expect(result.failures).toBe(0);
});

it("does not spend another credit extracting full page content already returned by search", async () => {
  const url = "https://www.moma.org/collection/works/1";
  const rawContent = "Jane Painter, Harbor, 1994. A ship sails across the water as the evening light fades.";
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [{ ...found(url, "Harbor"), rawContent }] });
  const result = await gatherSources({} as ActionCtx, { ...webInput, webUrl: url });
  expect(result.sources).toEqual([expect.objectContaining({ url, text: rawContent })]);
  expect(extractWithCredit).not.toHaveBeenCalled();
});

it("reads the label's web page instead of approved pages about other works", async () => {
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      found("https://www.moma.org/collection/works/2", "John Marin painted the harbor at Stonington. ".repeat(60)),
    ],
  });
  const text = "Jane Painter finished Harbor in 1994 after a winter spent drawing the fishing boats at night.";
  vi.mocked(extractWithCredit).mockResolvedValue({ results: [{ url: webUrl, text }], failures: 0 });
  const result = await gatherSources({} as ActionCtx, webInput);
  expect(result).toEqual({
    failures: 0,
    sources: [{ url: webUrl, label: "art.example", score: expect.any(Number), text }],
  });
  expect(result.sources[0].score).toBeLessThan(sourceScore("https://en.wikipedia.org/wiki/Harbor")!);
  expect(extractWithCredit).toHaveBeenCalledWith(expect.anything(), [webUrl], "basic");
  expect(fetchVenuePage).not.toHaveBeenCalled();
});

it.each(["extract", "search"])(
  "continues to the fallback when %s returns unrelated text at the label URL",
  async (via) => {
    const url = "https://www.moma.org/collection/works/1";
    const fallback = "https://www.moma.org/collection/works/2";
    const other = "Mary Smith painted her garden at night. ".repeat(60);
    vi.mocked(searchWithCredit)
      .mockResolvedValueOnce({ images: [], results: via === "search" ? [found(url, other)] : [] })
      .mockResolvedValue({ images: [], results: [found(fallback, "Jane Painter, Harbor, 1994. Painted at dusk.")] });
    vi.mocked(extractWithCredit).mockResolvedValue({ results: [{ url, text: other }], failures: 0 });
    const result = await gatherSources({} as ActionCtx, { ...webInput, webUrl: url });
    expect(result.sources.map((source) => source.url)).toEqual([fallback]);
    expect(searchWithCredit).toHaveBeenCalledTimes(2);
  },
);

it("leaves the label's web page alone when approved sources already say enough", async () => {
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      found(
        "https://www.moma.org/collection/works/1",
        "Jane Painter, Harbor, 1994. Painted from the pier. ".repeat(60),
      ),
    ],
  });
  const result = await gatherSources({} as ActionCtx, webInput);
  expect(result.sources.map((source) => source.url)).toEqual(["https://www.moma.org/collection/works/1"]);
  expect(extractWithCredit).not.toHaveBeenCalled();
});

it("keeps the sheet retryable when the label's web page can't be read", async () => {
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  vi.mocked(extractWithCredit).mockResolvedValue(null);
  expect(await gatherSources({} as ActionCtx, webInput)).toEqual({ sources: [], failures: 1 });
});

it("does not retry a failed first search or accept unbound results from the fallback", async () => {
  vi.mocked(searchWithCredit).mockResolvedValue(null);
  const bare = { artwork: { title: "Harbor", artist: "Jane Painter" }, owner: null };
  expect((await gatherSources({} as ActionCtx, bare)).sources).toEqual([]);
  expect(searchWithCredit).toHaveBeenCalledTimes(1);
  vi.mocked(searchWithCredit)
    .mockClear()
    .mockResolvedValueOnce({ images: [], results: [] })
    .mockResolvedValueOnce({
      images: [],
      results: [found("https://www.metmuseum.org/essays/harbor", "An unrelated harbor painting.")],
    });
  expect((await gatherSources({} as ActionCtx, bare)).sources).toEqual([]);
});

it.each<Partial<WikidataEntity>>([
  { labels: { en: { value: "Harbor" }, fr: { value: "Le Port" } } },
  { labels: { mul: { value: "Le Port" } } },
  { labels: { en: { value: "Harbor" } }, aliases: { mul: [{ value: "Le Port" }] } },
])("uses a linked local-language article and alternate title when English research is missing: %j", async (names) => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q1",
    ...names,
    sitelinks: { frwiki: { title: "Le Port (tableau)" } },
  });
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  vi.mocked(wikipediaArticle).mockResolvedValue("Le tableau représente un port.");
  const result = await gatherSources({} as ActionCtx, {
    ...wikidataWork("Q1"),
    artwork: { title: "Harbor", artist: "Jane Painter", wikidataId: "Q1" },
  });
  expect(wikipediaArticle).toHaveBeenCalledWith("Le Port (tableau)", "fr");
  expect(result.sources).toContainEqual(
    expect.objectContaining({
      url: "https://fr.wikipedia.org/wiki/Le_Port_(tableau)",
      text: "Le tableau représente un port.",
    }),
  );
  expect(searchWithCredit).toHaveBeenCalledTimes(2);
  expect(vi.mocked(searchWithCredit).mock.calls[1][1].query).toContain('"Le Port"');
});
// Wikidata-sourced objects link their Wikidata item, which the owner-page fetch refuses.
const wikidataWork = (wikidataId: string) => ({
  artwork: { title: "Painting", artist: "Artist", wikidataId },
  owner: { name: "Museum", website: "https://museum.example" },
  pageUrl: `https://www.wikidata.org/wiki/${wikidataId}`,
});

it("matches a museum page by any title Wikidata accepts for the work, not only the preferred one", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  const title = (text: string, rank: string) => ({
    rank,
    mainsnak: { snaktype: "value", datavalue: { value: { text } } },
  });
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q3745698",
    labels: { en: { value: "The Open Window" } },
    claims: {
      P1476: [
        title("Open Window, Collioure", "normal"),
        title("Fenêtre ouverte, Collioure", "preferred"),
        title("The Balcony", "deprecated"),
      ],
    },
  });
  const page = (id: number, name: string) => ({
    ...found(`https://www.nga.gov/artworks/${id}`, `Henri Matisse, ${name}, 1905. Accession number 1998.74.7.`),
    title: `${name} | National Gallery of Art`,
  });
  const accepted = [page(1, "Open Window, Collioure"), page(2, "Fenêtre ouverte, Collioure")];
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [...accepted, page(3, "The Balcony")] });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "The Open Window", artist: "Henri Matisse", wikidataId: "Q3745698" },
    owner: { name: "National Gallery of Art", website: "https://www.nga.gov" },
    pageUrl: "https://www.wikidata.org/wiki/Q3745698",
    accession: "1998.74.7",
  });
  const museumPages = result.sources.map(({ url }) => url).filter((url) => url.includes("nga.gov"));
  expect(museumPages).toEqual(accepted.map(({ url }) => url));
});

it("reads the English Wikipedia article Wikidata links to the work and keeps its own summary", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q185372",
    labels: { en: { value: "Girl with a Pearl Earring" } },
    sitelinks: { enwiki: { title: "Girl with a Pearl Earring" } },
  });
  vi.mocked(wikipediaArticle).mockResolvedValue("It is signed IVMeer but not dated.");
  const article = "https://en.wikipedia.org/wiki/Girl_with_a_Pearl_Earring";
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      found(
        article,
        `It is signed IVMeer[[1]](${article}#cite_note-1) but not dated.\n${"Jump to content. ".repeat(20)}`,
      ),
      found("https://www.wikidata.org/wiki/Q185372", "| depicts | girl |\n".repeat(50)),
      found("https://en.wikipedia.org/wiki/Girl_with_a_Pearl_Earring_(film)", "A 2003 film."),
      found("https://www.metmuseum.org/art/collection/search/437879", "Study of a Young Woman, another tronie."),
    ],
  });
  expect(await gatherSources({} as ActionCtx, wikidataWork("Q185372"))).toEqual({
    failures: 0,
    sources: [
      {
        url: "https://www.wikidata.org/wiki/Q185372",
        label: "Wikidata",
        score: 0.8,
        text: "Label: Girl with a Pearl Earring",
      },
      { url: article, label: "Wikipedia", score: 0.7, text: "It is signed IVMeer but not dated." },
    ],
  });
  expect(wikipediaArticle).toHaveBeenCalledWith("Girl with a Pearl Earring", "en");
});

it.each([
  ["a year", "+1853-00-00T00:00:00Z", 9, "Label: Painting\nInception: 1853"],
  ["a year before our era", "-0450-00-00T00:00:00Z", 9, "Label: Painting\nInception: 450 BCE"],
  ["only a century", "+1900-00-00T00:00:00Z", 7, "Label: Painting"],
])("gives research a creation year only when Wikidata knows it: %s", async (_, time, precision, text) => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q1",
    labels: { en: { value: "Painting" } },
    claims: { P571: [{ mainsnak: { snaktype: "value", datavalue: { type: "time", value: { time, precision } } } }] },
  });
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  const result = await gatherSources({} as ActionCtx, wikidataWork("Q1"));
  expect(result.sources.map((source) => source.text)).toEqual([text]);
});

it("keeps the sheet retryable when the linked Wikipedia article can't be read", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({ id: "Q1", sitelinks: { enwiki: { title: "Painting" } } });
  const error = new ConvexError({ code: "wikidata_error", reason: "http_503" });
  vi.mocked(wikipediaArticle).mockRejectedValue(error);
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  expect(await gatherSources({} as ActionCtx, wikidataWork("Q1"))).toEqual({ sources: [], failures: 1 });
  expect(reportBackendError).toHaveBeenCalledWith(error, "docent.wikipedia");
});

it("keeps search's copy of the linked Wikipedia article when the direct read has no text", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({ id: "Q1", sitelinks: { enwiki: { title: "Painting" } } });
  const article = "https://en.wikipedia.org/wiki/Painting";
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [found(article, "Painted in oil.")] });
  const result = await gatherSources({} as ActionCtx, wikidataWork("Q1"));
  expect(result.sources.map(({ url, text }) => [url, text])).toEqual([[article, "Painted in oil."]]);
});

it.each([
  ["P4610", "28560", "https://www.artic.edu/artworks/28560/the-bedroom", "/artworks/28561/the-bedroom"],
  ["P3634", "437881", "https://www.metmuseum.org/art/collection/search/437881", "/exhibitions/view?oid=437880"],
])("uses the collection page for the work's %s object id", async (property, objectId, page, otherPath) => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "qr_host_not_allowed" }));
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q1",
    claims: { [property]: [{ mainsnak: { snaktype: "value", datavalue: { value: objectId } } }] },
  });
  vi.mocked(searchWithCredit).mockResolvedValue({
    images: [],
    results: [
      found(page, "This painting."),
      {
        ...found(new URL(otherPath, page).href, `Another painting. Related work: [Painting](${page}).`),
        title: "Painting, 1907",
      },
    ],
  });
  const result = await gatherSources({} as ActionCtx, wikidataWork("Q1"));
  expect(result.sources.map(({ url }) => url)).toEqual([page]);
});

const chicagoWork = {
  artwork: { title: "The Bedroom", artist: "Vincent van Gogh" },
  owner: { name: "Art Institute of Chicago", website: "https://www.artic.edu" },
  pageUrl: "https://www.artic.edu/artworks/28560",
};

it("finds the Wikidata item of a Chicago work by its object id and reads the museum's API text", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  vi.mocked(findEntityByStatement).mockResolvedValue("Q18713076");
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q18713076",
    labels: { en: { value: "The Bedroom" } },
    sitelinks: { enwiki: { title: "Bedroom in Arles" } },
  });
  vi.mocked(wikipediaArticle).mockResolvedValue("Van Gogh painted three versions.");
  vi.mocked(articDescription).mockResolvedValue("Perhaps the most famous depiction of a bedroom.");
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  const result = await gatherSources({} as ActionCtx, chicagoWork);
  expect(result.sources.map(({ url, label, text }) => [url, label, text])).toEqual([
    [
      "https://www.artic.edu/artworks/28560",
      "Art Institute of Chicago",
      "Perhaps the most famous depiction of a bedroom.",
    ],
    ["https://www.wikidata.org/wiki/Q18713076", "Wikidata", "Label: The Bedroom"],
    ["https://en.wikipedia.org/wiki/Bedroom_in_Arles", "Wikipedia", "Van Gogh painted three versions."],
  ]);
  expect(findEntityByStatement).toHaveBeenCalledWith("P4610", "28560");
  expect(articDescription).toHaveBeenCalledWith("28560");
});

it("finds the Wikidata item of a Met work by its object id", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_429" }));
  vi.mocked(findEntityByStatement).mockResolvedValue("Q18689458");
  vi.mocked(getEntity).mockResolvedValue({ id: "Q18689458", labels: { en: { value: "Wheat Field with Cypresses" } } });
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Wheat Field with Cypresses", artist: "Vincent van Gogh" },
    owner: { name: "The Met", website: "https://www.metmuseum.org" },
    pageUrl: "https://www.metmuseum.org/art/collection/search/436535",
  });
  expect(result.sources.map(({ url }) => url)).toEqual(["https://www.wikidata.org/wiki/Q18689458"]);
  expect(findEntityByStatement).toHaveBeenCalledWith("P3634", "436535");
  expect(articDescription).not.toHaveBeenCalled();
});

it("keeps the sheet retryable when Chicago's API can't be read", async () => {
  vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
  vi.mocked(findEntityByStatement).mockResolvedValue(null);
  const error = new ConvexError({ code: "artic_error", reason: "http_503" });
  vi.mocked(articDescription).mockRejectedValue(error);
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  expect(await gatherSources({} as ActionCtx, chicagoWork)).toEqual({ sources: [], failures: 2 });
  expect(reportBackendError).toHaveBeenCalledWith(error, "docent.artic");
});

it.each([new ConvexError({ code: "page_unavailable", reason: "http_503" }), new TypeError("unexpected failure")])(
  "reports unexpected owner-page failures while still using search evidence: %s",
  async (error) => {
    vi.mocked(fetchVenuePage).mockRejectedValue(error);
    expect((await gatherSources({} as ActionCtx, input)).sources).toHaveLength(1);
    expect(reportBackendError).toHaveBeenCalledWith(error, "docent.ownerPage");
  },
);

const source = (url: string, score: number, text: string) => ({ url, label: url, score, text });
const quoted = "Van Gogh painted this wheat field with cypresses in late June 1889 while at the asylum in Saint-Rémy.";
const remark = "Critics admired it when it was first shown in Paris, and the museum bought it a century later.";

it("keeps a repeated passage only in the best-scored source and leaves short lines everywhere", () => {
  const owner = source("https://museum.example/work", 1, `Title\n${quoted}\nBought in 1993 with a gift.`);
  const article = source("https://en.wikipedia.org/wiki/Work", 0.7, `Title\n“${quoted}”\n${remark}`);
  expect(trimSources([owner, article])).toEqual([owner, { ...article, text: `Title\n${remark}` }]);
});

it("drops a source left with nothing of its own", () => {
  const owner = source("https://museum.example/work", 1, quoted);
  expect(trimSources([owner, source("https://mirror.example/work", 0.7, quoted)])).toEqual([owner]);
});

it("stops the text sent at the budget, best sources first", () => {
  const long = (letter: string) => letter.repeat(30_000);
  const trimmed = trimSources([source("a", 1, long("a")), source("b", 0.9, long("b")), source("c", 0.8, long("c"))]);
  expect(trimmed.map(({ url, text }) => [url, text.length])).toEqual([
    ["a", 30_000],
    ["b", 10_000],
  ]);
});

it("reads known-item citations as plain prose without expanding search domains or crawling their links", async () => {
  const cited = "https://auction.example/lot/1";
  // Sites that never count as evidence must not take the places of citations that do.
  const excluded = Array.from({ length: 5 }, (_, index) => `https://www.flickr.com/photos/museum/${index}`);
  const text = "A catalogue essay for the target painting. ".repeat(5);
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q1",
    claims: {
      P18: [{ mainsnak: { datavalue: { value: "Painting.jpg" } } }],
      P170: [{ references: [{ snaks: { P854: [...excluded, cited].map((value) => ({ datavalue: { value } })) } }] }],
    },
  });
  vi.mocked(commonsFileHtml).mockResolvedValue(
    `<table><tr><td id="fileinfotpl_art_references">References</td><td><a href="${cited}">Lot</a></td></tr></table><a href="https://unrelated.example/2">Artist</a>`,
  );
  vi.mocked(searchWithCredit).mockResolvedValue({ images: [], results: [] });
  vi.mocked(extractWithCredit).mockResolvedValue({
    results: [
      { url: cited, text: text.replaceAll("target painting", "_target painting_") },
      { url: "https://unrequested.example/3", text },
    ],
    failures: 0,
  });
  const result = await gatherSources({} as ActionCtx, {
    artwork: { title: "Painting", artist: "Artist", wikidataId: "Q1" },
    owner: null,
  });
  expect(extractWithCredit).toHaveBeenCalledExactlyOnceWith({}, [cited]);
  expect(result.sources).toEqual([
    {
      url: cited,
      referenceUrl: "https://www.wikidata.org/wiki/Q1",
      label: "auction.example",
      score: 0.8,
      text: text.trim(),
    },
  ]);
  expect(
    vi.mocked(searchWithCredit).mock.calls.every(([, request]) => !request.includeDomains!.includes("auction.example")),
  ).toBe(true);
});

it.each(["owner", "search"])(
  "reviews a citation already fetched through %s without extracting it again",
  async (via) => {
    const text =
      "Painting. Follower of Artist. Oil on panel, 26 cm. Provenance includes the original gallery collection.";
    vi.mocked(getEntity).mockResolvedValue({
      id: "Q1",
      claims: {
        P170: [{ references: [{ snaks: { P854: [{ datavalue: { value: `${pageUrl}?utm_source=wiki` } }] } }] }],
      },
    });
    if (via === "owner") {
      vi.mocked(fetchVenuePage).mockResolvedValue({ url: pageUrl, html: `<main>${text}</main>` });
      vi.mocked(searchWithCredit).mockResolvedValue({ results: [], images: [] });
    } else {
      vi.mocked(fetchVenuePage).mockRejectedValue(new ConvexError({ code: "page_unavailable", reason: "http_403" }));
      vi.mocked(searchWithCredit).mockResolvedValue({
        results: [{ url: pageUrl, title: "Painting", content: text, score: 1, images: [] }],
        images: [],
      });
    }
    const artwork = { ...input.artwork, wikidataId: "Q1" };
    const { sources } = await gatherSources({} as ActionCtx, { ...input, artwork });
    expect(referenceReviewInput(sources, artwork).references).toEqual([
      expect.objectContaining({ url: pageUrl, referenceUrl: "https://www.wikidata.org/wiki/Q1" }),
    ]);
    expect(extractWithCredit).not.toHaveBeenCalled();
  },
);

it("keeps every reference for review without displacing catalogue research", async () => {
  const citations = Array.from({ length: 5 }, (_, index) => `https://auction.example/lot/${index}`);
  const article = "The painting depicts the harbor where the artist spent the summer working outdoors.";
  vi.mocked(getEntity).mockResolvedValue({
    id: "Q1",
    sitelinks: { enwiki: { title: "Painting" } },
    claims: { P170: [{ references: [{ snaks: { P854: citations.map((value) => ({ datavalue: { value } })) } }] }] },
  });
  vi.mocked(wikipediaArticle).mockResolvedValue(article);
  vi.mocked(searchWithCredit).mockResolvedValue({ results: [], images: [] });
  vi.mocked(extractWithCredit).mockResolvedValue({
    results: citations.map((url, index) => ({ url, text: String(index).repeat(24_000) })),
    failures: 0,
  });
  const artwork = { title: "Painting", artist: "Artist", wikidataId: "Q1" };
  const { sources } = await gatherSources({} as ActionCtx, { artwork, owner: null });
  const input = referenceReviewInput(sources, artwork);
  expect(input.references).toHaveLength(5);
  expect(input.catalogue).toEqual([{ url: "https://en.wikipedia.org/wiki/Painting", text: article }]);
  const reviews = input.references.map(({ source }) => ({
    source,
    relation: "other",
    evidence: "",
    comparison: "The page describes a different painting.",
    conflicts: [],
  }));
  expect(trimSources(applyReferenceReview({ reviews }, sources).sources)).toEqual([
    expect.objectContaining({ text: article }),
  ]);
});
