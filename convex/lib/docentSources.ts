import { ConvexError } from "convex/values";

import { normalizePassage } from "../../shared/audio/guide";
import researchPolicy from "../../shared/sources/research-policy.json";
import type { Doc } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { articDescription } from "./artic";
import { boundedReferences, commonsReferences, wikidataReferences, type ArtworkReference } from "./artworkReferences";
import { wikidataScore, type SourceDoc } from "./docentPrompts";
import { reportBackendError } from "./observability";
import { pageText } from "./pageExtract";
import { admissibleDomains, sourceScore, webPageScore } from "./sourceScores";
import { extractWithCredit, searchWithCredit } from "./tavilySpend";
import {
  accessionPattern,
  beforeRelatedWorks,
  HEADING_MARKER,
  namesWork,
  plainMarkdown,
  splitAudioGuide,
  type WorkLabel,
} from "./textMatch";
import { fetchVenuePage, hostAllowed, isBlockedPage, venueHosts } from "./venueFetch";
import {
  acceptedClaims,
  commonsFileHtml,
  entityLabel,
  findEntityByStatement,
  getEntities,
  getEntity,
  itemValues,
  monolingualValues,
  MULTILINGUAL,
  quantityValues,
  stringValues,
  yearValues,
  wikipediaArticle,
  type WikidataEntity,
} from "./wikidata";

const MIN_PAGE_CHARS = 80;
const SEARCH_RESULTS = 8;
const MAX_SOURCE_CHARS = 24_000;
// One owner page plus eight full search results can run past fifty thousand tokens; the fact sheet
// caps at twenty facts, so the best-scored sources fill a fixed budget and the rest are cut.
const TOTAL_SOURCE_CHARS = 40_000;
// Search pages quote one another: an article repeats the museum's description, a press page its
// collection entry. Lines shorter than this stay everywhere; headings and label-value rows recur by nature.
const MIN_PASSAGE_CHARS = 80;

const SUMMARY_PROPERTIES: {
  property: string;
  name: string;
  kind: "item" | "time" | "string" | "monolingual" | "quantity";
}[] = [
  { property: "P1476", name: "Title", kind: "monolingual" },
  { property: "P170", name: "Creator", kind: "item" },
  { property: "P571", name: "Inception", kind: "time" },
  { property: "P186", name: "Material", kind: "item" },
  { property: "P2048", name: "Height", kind: "quantity" },
  { property: "P2049", name: "Width", kind: "quantity" },
  { property: "P135", name: "Movement", kind: "item" },
  { property: "P136", name: "Genre", kind: "item" },
  { property: "P180", name: "Depicts", kind: "item" },
  { property: "P276", name: "Location", kind: "item" },
  { property: "P195", name: "Collection", kind: "item" },
  { property: "P217", name: "Inventory number", kind: "string" },
  { property: "P6216", name: "Copyright status", kind: "item" },
];
const UNITS: Record<string, string> = {
  Q174728: "cm",
  Q11573: "m",
  Q174789: "mm",
  Q218593: "in",
};
const ARTIC_ID = "P4610";
// Museums whose collection pages search returns, by the Wikidata property that records their object ids.
const COLLECTIONS = [
  {
    property: "P3634",
    page: (id: string) => `https://www.metmuseum.org/art/collection/search/${id}`,
    identity: /^metmuseum\.org\/art\/collection\/search\/(\d+)$/,
  },
  {
    property: ARTIC_ID,
    page: (id: string) => `https://www.artic.edu/artworks/${id}`,
    identity: /^artic\.edu\/artworks\/(\d+)$/,
  },
];

export type SourceInput = {
  artwork: Pick<Doc<"artworks">, "title" | "artist" | "date" | "wikidataId">;
  owner: Pick<Doc<"museums">, "name" | "website" | "collectionSiteUrl"> | null;
  pageUrl?: string;
  /** A search hit from label verification, rechecked before use. */
  webUrl?: string;
  accession?: string;
};

export type GatheredSources = { sources: SourceDoc[]; failures: number };

function bareHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

export async function wikidataSummary(entity: WikidataEntity): Promise<string> {
  const itemIds = SUMMARY_PROPERTIES.filter(({ kind }) => kind === "item").flatMap(({ property }) =>
    itemValues(entity, property),
  );
  const labels = itemIds.length > 0 ? await getEntities(itemIds, "labels") : {};
  const lines: string[] = [];
  const label = entityLabel(entity);
  if (label) lines.push(`Label: ${label}`);
  for (const { property, name, kind } of SUMMARY_PROPERTIES) {
    let values: string[] = [];
    if (kind === "item") {
      values = itemValues(entity, property).flatMap((id) => (labels[id] ? [entityLabel(labels[id]) ?? id] : []));
    } else if (kind === "time") {
      values = yearValues(entity, property).map((year) => (year < 0 ? `${-year} BCE` : String(year)));
    } else if (kind === "string") {
      values = stringValues(entity, property);
    } else if (kind === "monolingual") {
      values = monolingualValues(entity, property);
    } else {
      values = quantityValues(entity, property).map(
        ({ amount, unit }) => `${amount}${UNITS[unit] ? ` ${UNITS[unit]}` : ""}`,
      );
    }
    if (values.length > 0) {
      lines.push(`${name}: ${[...new Set(values)].join(", ")}`);
    }
  }
  return lines.join("\n");
}

function collectionPages(entity: WikidataEntity): string[] {
  return COLLECTIONS.flatMap(({ property, page }) => stringValues(entity, property).map(page));
}

function collectionObject(url: string): { property: string; id: string } | null {
  for (const { property, identity } of COLLECTIONS) {
    const id = identity.exec(sourceIdentity(url))?.[1];
    if (id) return { property, id };
  }
  return null;
}

const wikipediaUrl = (title: string, language: string) =>
  `https://${language}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(" ", "_"))}`;

/** The English article about what a work shows, or null when there is none by that title. */
export async function subjectArticle(title: string, signal?: AbortSignal): Promise<SourceDoc | null> {
  const text = await wikipediaArticle(title, "en", signal);
  if (text.length < MIN_PAGE_CHARS) return null;
  const url = wikipediaUrl(title, "en");
  return { url, label: "Wikipedia", score: sourceScore(url) ?? 0, text: text.slice(0, MAX_SOURCE_CHARS) };
}

function sourceIdentity(value: string): string {
  const url = new URL(value);
  if (bareHost(value) === "artic.edu") {
    // Chicago's numeric collection URLs and title-suffixed URLs identify the same object.
    const objectId = url.pathname.match(/^\/artworks\/(\d+)(?:\/[^/]+)?\/?$/)?.[1];
    if (objectId) return `artic.edu/artworks/${objectId}`;
  }
  if (bareHost(value) === "metmuseum.org") {
    const objectId =
      url.pathname.match(/^\/(?:[a-z]{2}\/)?art\/collection\/search\/(\d+)\/?$/)?.[1]
      ?? (url.pathname === "/exhibitions/view" ? url.searchParams.get("oid") : null);
    if (objectId && /^\d+$/.test(objectId)) {
      return `metmuseum.org/art/collection/search/${objectId}`;
    }
  }
  const query = [...url.searchParams.entries()]
    .filter(([key]) => !key.startsWith("utm_") && !["lang", "fbclid", "gclid"].includes(key))
    .sort((a, b) => {
      const [left, right] = [a.join(","), b.join(",")];
      return left < right ? -1 : left > right ? 1 : 0;
    });
  const suffix = new URLSearchParams(query).toString();
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Legacy museum links carry non-UTF-8 escapes; the raw path still identifies the page.
  }
  return `${bareHost(value)}${path.replaceAll(" ", "_").replace(/\/$/, "")}${suffix ? `?${suffix}` : ""}`;
}

const EDITORIAL_PATH = /\/(?:essays?|perspectives|exhibitions|press|press-releases|stories|articles?|blogs?|read)\//;

// A link to the work or its accession only shows that a page mentions it: artist pages, collection
// lists and other works' catalogue entries do too. An editorial path, or a page title that is the
// work's own title, shows the page is about it. Catalogue entries, collection pages and videos frame
// that title with at most a catalogue number, the artist's name, a date and the site's name; a study
// or sketch for the work only contains it.
function aboutWork(pageUrl: string, pageTitle: string, titles: string[], artist: string): boolean {
  if (EDITORIAL_PATH.test(new URL(pageUrl).pathname)) return true;
  const name = identityText(artist);
  const core = (value: string) => {
    let text = identityText(value).replace(/^cats? \d+(?: \d+)? /, "");
    if (name) text = text.replace(new RegExp(`^${name}(?: s)? | by ${name}$`), "");
    return text.replace(/ \d{4}(?: \d{2,4})?$/, "");
  };
  const named = new Set(titles.map(core).filter(Boolean));
  return pageTitle.split(/\s+[|–—-]\s+/).some((segment) => named.has(core(segment)));
}

function linksToArtwork(text: string, pageUrl: string, anchors: Set<string>): boolean {
  return [...text.matchAll(/\]\(([^\s)]+)\)/g)].some((match) => {
    try {
      return anchors.has(sourceIdentity(new URL(match[1], pageUrl).href));
    } catch {
      return false;
    }
  });
}

function identityText(value: string): string {
  return value
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// An accession is scoped to its museum. Require all three identifiers near one another so a
// collection index cannot combine a title from one work with an accession from another.
function identifiesOwnerWork(
  text: string,
  url: string,
  input: SourceInput,
  titles: string[],
  hosts: string[],
): boolean {
  if (!input.accession || hosts.length === 0 || !hostAllowed(new URL(url), hosts)) {
    return false;
  }
  const accession = accessionPattern(input.accession);
  const artist = identityText(input.artwork.artist);
  if (!input.accession.trim() || !artist) return false;
  return text.split(/\n\s*\n/).some((paragraph) => {
    if (paragraph.length > 1000) return false;
    const normalized = ` ${identityText(paragraph)} `;
    return (
      accession.test(paragraph)
      && normalized.includes(` ${artist} `)
      && titles.some((title) => identityText(title) && normalized.includes(` ${identityText(title)} `))
    );
  });
}

function thinResearch(sources: SourceDoc[]): boolean {
  return (
    trimSources([...sources].sort((a, b) => b.score - a.score))
      .filter((source) => bareHost(source.url) !== "wikidata.org")
      .reduce((total, source) => total + source.text.length, 0) < researchPolicy.minimumTextChars
  );
}

type Page = {
  text: string;
  audio?: { script: string; rest: string };
  recheck?: (text: string) => boolean;
};

function readPage(
  raw: string,
  { title = "", html = false, web }: { title?: string; html?: boolean; web?: WorkLabel } = {},
) {
  const content = html ? pageText(raw, MAX_SOURCE_CHARS, true) : raw;
  const clean = (text: string) => (html ? text.replaceAll(HEADING_MARKER, "") : plainMarkdown(text));
  const prepare = (body: string) => {
    const text = `${title}\n${body}`.trim().slice(0, MAX_SOURCE_CHARS);
    return web ? beforeRelatedWorks(text) : text;
  };
  const plain = clean(content);
  const { script, rest } = splitAudioGuide(content);
  const audio = script ? { script: clean(script), rest: prepare(clean(rest)) } : undefined;
  const page: Page = { text: prepare(plain), audio, recheck: web ? (text) => namesWork(text, web) : undefined };
  return { plain, rest, page };
}

// Only retained pages can identify copies elsewhere. A pending reference may describe a different work.
function dropMuseumScript(sources: (SourceDoc & Page)[]): SourceDoc[] {
  const originals = () => sources.map(({ audio, recheck, ...source }) => source);
  if (!sources.some((source) => source.audio)) return originals();
  const retained = sources.filter(({ audio, recheck }) => !audio || !recheck || recheck(audio.rest));
  const copies = new Set<string>();
  for (const source of retained) {
    if (!source.audio || (source.referenceUrl && !source.firstParty)) continue;
    for (const line of source.audio.script.split("\n")) {
      const key = normalizePassage(line);
      if (key.length >= MIN_PASSAGE_CHARS) copies.add(key);
    }
  }
  const without: SourceDoc[] = [];
  for (const { audio, recheck, ...source } of retained) {
    const body = audio?.rest ?? source.text;
    const text = body
      .split("\n")
      .filter((line) => !copies.has(normalizePassage(line)))
      .join("\n");
    if (text !== body && recheck && !recheck(text)) continue;
    without.push({ ...source, text });
  }
  // Keep the original evidence if too little remains above the related works.
  const catalogue = without
    .filter((source) => !source.referenceUrl || source.firstParty)
    .map((source) => ({ ...source, text: beforeRelatedWorks(source.text) }));
  return thinResearch(catalogue) ? originals() : without;
}

// Sources arrive best first. A passage stays only in the first source that carries it, and the text
// sent stops at the budget; a fact is checked against the text the model saw, so cuts are safe.
export function trimSources(sources: SourceDoc[]): SourceDoc[] {
  const seen = new Set<string>();
  const trimmed: SourceDoc[] = [];
  let remaining = TOTAL_SOURCE_CHARS;
  for (const source of sources) {
    const lines = source.text.split("\n").filter((line) => {
      const key = normalizePassage(line);
      if (key.length < MIN_PASSAGE_CHARS) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const text = lines.join("\n").trim().slice(0, Math.max(0, remaining));
    if (!text) continue;
    remaining -= text.length;
    trimmed.push({ ...source, text });
  }
  return trimmed;
}

// The owner's collection page, Chicago's API text, Wikidata, linked Wikipedia articles, and
// score-filtered search results. Fetch errors are counted so the caller can retry later instead of caching an empty sheet.
export async function gatherSources(ctx: ActionCtx, input: SourceInput): Promise<GatheredSources> {
  const sources: (SourceDoc & Page)[] = [];
  const references: ArtworkReference[] = [];
  let commonsFile: string | undefined;
  let failures = 0;
  const ownerHosts = input.owner ? venueHosts(input.owner) : [];
  const work = { ...input.artwork, accession: input.accession };
  const titles = new Set([input.artwork.title]);
  let blockedOwnerPage: string | undefined;
  const readOwnerPage = (url: string, page: Page) => {
    if (!input.owner || page.text.length < MIN_PAGE_CHARS) return;
    sources.push({ url, label: input.owner.name, score: 1, ...page, firstParty: true });
  };
  if (input.pageUrl && input.owner) {
    let pageUrl: URL | undefined;
    try {
      pageUrl = new URL(input.pageUrl);
      if (pageUrl.protocol === "http:") pageUrl.protocol = "https:";
      const page = await fetchVenuePage(pageUrl.href, ownerHosts);
      readOwnerPage(page.url, readPage(page.html, { html: true }).page);
    } catch (error) {
      // The extractor is asked for a blocked page once the search has had its chance to return it.
      const blocked = isBlockedPage(error);
      if (blocked && pageUrl) blockedOwnerPage = pageUrl.href;
      else if (!(error instanceof ConvexError && error.data.code === "qr_host_not_allowed")) failures++;
      if (!blocked) await reportBackendError(error, "docent.ownerPage");
      console.warn("Owner page unavailable for the fact sheet", error);
    }
  }
  const ownerObject = input.pageUrl ? collectionObject(input.pageUrl) : null;
  let { wikidataId } = input.artwork;
  // Works imported from the Met or Chicago carry no Wikidata id; their object id finds the item.
  if (!wikidataId && ownerObject) {
    try {
      wikidataId = (await findEntityByStatement(ownerObject.property, ownerObject.id)) ?? undefined;
    } catch (error) {
      failures++;
      await reportBackendError(error, "docent.wikidata");
      console.warn("Wikidata unavailable for the fact sheet", error);
    }
  }
  const wikidataPage = wikidataId ? sourceIdentity(`https://www.wikidata.org/wiki/${wikidataId}`) : undefined;
  const anchors = new Set([
    ...(input.pageUrl ? [sourceIdentity(input.pageUrl)] : []),
    ...(wikidataPage ? [wikidataPage] : []),
  ]);
  let articles: { title: string; language: string }[] = [];
  let articId = ownerObject?.property === ARTIC_ID ? ownerObject.id : undefined;
  if (wikidataId) {
    try {
      const entity = await getEntity(wikidataId, "labels|aliases|claims|sitelinks", researchPolicy.languages);
      if (entity) {
        references.push(...wikidataReferences(entity));
        commonsFile = stringValues(entity, "P18")[0];
        for (const language of [...researchPolicy.languages, MULTILINGUAL]) {
          const label = entity.labels?.[language]?.value;
          if (label) titles.add(label);
          for (const alias of entity.aliases?.[language] ?? []) titles.add(alias.value);
        }
        // A museum may title its page with an accepted title other than the preferred one, such as a translation.
        for (const title of monolingualValues(entity, "P1476", acceptedClaims)) titles.add(title);
      }
      articles = researchPolicy.languages.flatMap((language) => {
        const title = entity?.sitelinks?.[`${language}wiki`]?.title;
        return title ? [{ title, language }] : [];
      });
      articId ??= entity ? stringValues(entity, ARTIC_ID).find((id) => /^\d+$/.test(id)) : undefined;
      for (const page of entity ? collectionPages(entity) : []) anchors.add(sourceIdentity(page));
      const text = entity ? await wikidataSummary(entity) : "";
      if (entity && text) {
        sources.push({
          url: `https://www.wikidata.org/wiki/${entity.id}`,
          label: "Wikidata",
          score: wikidataScore(),
          text,
        });
      }
    } catch (error) {
      failures++;
      await reportBackendError(error, "docent.wikidata");
      console.warn("Wikidata unavailable for the fact sheet", error);
    }
  }
  const readArticles = new Set<string>();
  for (const article of articles) anchors.add(sourceIdentity(wikipediaUrl(article.title, article.language)));
  async function readArticle(article: { title: string; language: string }) {
    const url = wikipediaUrl(article.title, article.language);
    try {
      const text = await wikipediaArticle(article.title, article.language);
      if (text) {
        readArticles.add(sourceIdentity(url));
        sources.push({ url, label: "Wikipedia", score: sourceScore(url) ?? 0, text: text.slice(0, MAX_SOURCE_CHARS) });
      }
    } catch (error) {
      failures++;
      await reportBackendError(error, "docent.wikipedia");
      console.warn("Wikipedia unavailable for the fact sheet", error);
    }
  }
  const englishArticle = articles.find((article) => article.language === "en");
  if (englishArticle) await readArticle(englishArticle);
  if (articId) {
    const url = `https://www.artic.edu/artworks/${articId}`;
    try {
      const text = await articDescription(articId);
      if (text) {
        sources.push({
          url,
          label: "Art Institute of Chicago",
          score: sourceScore(url) ?? 0,
          text: text.slice(0, MAX_SOURCE_CHARS),
          firstParty: true,
        });
      }
    } catch (error) {
      failures++;
      await reportBackendError(error, "docent.artic");
      console.warn("Art Institute API unavailable for the fact sheet", error);
    }
  }
  const webIdentity = input.webUrl && sourceIdentity(input.webUrl);
  let webPageRead = false;
  // Full text supersedes a provisional snippet even when it rules out the page.
  function replaceWebSnippet() {
    webPageRead = true;
    const index = sources.findIndex((source) => sourceIdentity(source.url) === webIdentity);
    if (index !== -1) sources.splice(index, 1);
  }
  function keepSource(url: string, score: number, page: Page) {
    const identity = sourceIdentity(url);
    const existing = sources.find((source) => sourceIdentity(source.url) === identity);
    if (!existing) {
      sources.push({ url, label: bareHost(url), score, ...page });
    } else if (page.text.length > existing.text.length) {
      Object.assign(existing, page);
    }
  }
  async function searchSources(query: string, fallback = false): Promise<boolean> {
    const response = await searchWithCredit(ctx, {
      query,
      includeDomains: admissibleDomains(ownerHosts),
      maxResults: SEARCH_RESULTS,
      includeRawContent: true,
    });
    if (!response) {
      failures++;
      return false;
    }
    for (const result of response.results) {
      const score = sourceScore(result.url, ownerHosts);
      const raw = result.rawContent?.trim();
      const content = raw || result.content.trim();
      if (score === null || !content) continue;
      const identity = sourceIdentity(result.url);
      if (identity === wikidataPage || readArticles.has(identity)) continue;
      const collection = COLLECTIONS.find(({ identity: pattern }) => pattern.test(identity));
      // Related-work links and captions cannot override a different object ID in the same collection.
      if (collection && !anchors.has(identity) && [...anchors].some((anchor) => collection.identity.test(anchor))) {
        continue;
      }
      const { plain, rest, page } = readPage(content, { title: result.title, web: input.webUrl ? work : undefined });
      // A search hit is not a stable catalogue record. Check the passage even if the URL is unchanged.
      if (input.webUrl) {
        if (identity === webIdentity) {
          if (webPageRead) continue;
          if (raw) replaceWebSnippet();
        }
        if (!namesWork(page.text, work)) continue;
      } else if ((anchors.size > 0 || fallback) && !anchors.has(identity)) {
        if (!aboutWork(result.url, result.title, [...titles], input.artwork.artist)) continue;
        const identified = (text: string) => identifiesOwnerWork(text, result.url, input, [...titles], ownerHosts);
        if (!linksToArtwork(content, result.url, anchors) && !identified(plain)) continue;
        // Markdown cleanup removes the URLs. Keep the lines carrying links outside the recording
        // so removing a copied passage cannot leave an unrelated essay in the research.
        const linked = new Set(
          rest
            .split("\n")
            .filter((line) => linksToArtwork(line, result.url, anchors))
            .map((line) => plainMarkdown(line).trim())
            .filter(Boolean),
        );
        page.recheck = (text) => text.split("\n").some((line) => linked.has(line.trim())) || identified(text);
      }
      keepSource(result.url, score, page);
    }
    return true;
  }
  // Tavily reads the page, so our servers never fetch an address the open web supplied.
  async function readWebPage(url: string) {
    const score = webPageScore(url, ownerHosts);
    if (score === null || webPageRead) return;
    const extracted = await extractWithCredit(ctx, [url], "basic");
    const { plain, page } = readPage(extracted?.results[0]?.text ?? "", { web: work });
    const { length } = plain.trim();
    if (length) replaceWebSnippet();
    if (length < MIN_PAGE_CHARS) {
      failures++;
    } else if (namesWork(page.text, work)) {
      keepSource(url, score, page);
    }
  }
  const quote = (value: string) => `"${value.replaceAll('"', "")}"`;
  const searched = await searchSources(
    `${quote(input.artwork.title)} ${input.artwork.artist} ${input.owner?.name ?? "painting"}`,
  );
  if (thinResearch(sources)) {
    // Read at most one other linked article; its Wikidata sitelink establishes the work's identity.
    const otherArticle = articles.find((article) => article.language !== "en");
    if (otherArticle) await readArticle(otherArticle);
    if (input.webUrl && thinResearch(sources)) await readWebPage(input.webUrl);
    // A failed/capped first call is not retried. Each successful search pass has its own credit reservation.
    if (searched && thinResearch(sources)) {
      const alternate = [...titles].find((title) => identityText(title) !== identityText(input.artwork.title));
      const term = input.accession ?? alternate;
      await searchSources(
        term
          ? `${quote(term)} ${input.artwork.artist} ${input.owner?.name ?? "artwork"}`
          : `${input.artwork.title.replaceAll('"', "")} ${input.artwork.artist} history technique`,
        true,
      );
    }
  }
  const ownerPageFound = sources.some(
    (source) => blockedOwnerPage && sourceIdentity(source.url) === sourceIdentity(blockedOwnerPage),
  );
  if (blockedOwnerPage && !ownerPageFound) {
    const extracted = await extractWithCredit(ctx, [blockedOwnerPage]);
    const text = extracted?.results[0]?.text;
    if (text) readOwnerPage(blockedOwnerPage, readPage(text).page);
    else failures++;
  }
  if (commonsFile) {
    const referenceUrl = `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(commonsFile.replaceAll(" ", "_"))}`;
    try {
      references.push(...commonsReferences(await commonsFileHtml(commonsFile), referenceUrl));
    } catch (error) {
      failures++;
      await reportBackendError(error, "docent.commonsReferences");
    }
  }
  // Drop sites that never count as evidence before the page cap, so they cannot take a usable citation's place.
  const citable = references.filter((reference) => webPageScore(reference.url) !== null);
  const selected = boundedReferences(citable).filter((reference) => {
    const existing = sources.filter((source) => sourceIdentity(source.url) === sourceIdentity(reference.url));
    for (const source of existing) source.referenceUrl = reference.referenceUrl;
    return existing.length === 0;
  });
  if (selected.length > 0) {
    const extracted = await extractWithCredit(
      ctx,
      selected.map((reference) => reference.url),
    );
    failures += extracted?.failures ?? selected.length;
    for (const result of extracted?.results ?? []) {
      const reference = selected.find((reference) => reference.url === result.url);
      const { page } = readPage(result.text);
      if (!reference || page.text.length < MIN_PAGE_CHARS) continue;
      sources.push({
        ...reference,
        label: bareHost(result.url),
        // A page below the admission threshold keeps the citation's score; a scored page never rises above its own.
        score: Math.min(wikidataScore(), sourceScore(result.url, ownerHosts) ?? wikidataScore()),
        ...page,
      });
    }
  }
  sources.sort((a, b) => b.score - a.score);
  const ordered = dropMuseumScript(sources);
  // References keep their per-page limit until review; rejected pages must not consume catalogue space.
  const catalogue = trimSources(ordered.filter((source) => !source.referenceUrl));
  return {
    sources: [...catalogue, ...ordered.filter((source) => source.referenceUrl)].sort((a, b) => b.score - a.score),
    failures,
  };
}
