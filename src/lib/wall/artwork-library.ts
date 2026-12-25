import type { SavedWork } from "@/db/schema";
import { artworkYear } from "@/lib/collection/search";
import { matchesSearch } from "@/lib/journal/query";
import type { VisitSummary } from "@/lib/journal/visit-summaries";
import { artistKey } from "@/shared/catalog/text";
import { compareText } from "@/shared/compare-text";
import { normalizeSearch } from "@/shared/journal/limits";

export type ArtworkSort = "recent" | "title" | "artist";
export type LibraryVisit = Pick<VisitSummary, "localId" | "venueName" | "visitedOn" | "works">;
type ArtistWork = Pick<SavedWork, "localId" | "artist" | "title" | "date">;

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "elder", "younger", "the"]);

// Surname first, as museum indexes file artists: "Vincent van Gogh" as "gogh vincent van", "Kahlo, Frida" as
// "kahlo frida". Undefined for a missing or placeholder name.
function filingName(artist: string) {
  if (!artistKey(artist)) return undefined;
  const [lead, ...rest] = artist
    .replaceAll(/\([^)]*\)/g, " ")
    .split(/\s+(?:and|&)\s+|[;/]/)[0]
    .split(",");
  const words = (text = "") =>
    text
      .split(/\s+/)
      .map((word) => normalizeSearch(word).replaceAll(/[^\p{L}\p{N}'’-]/gu, ""))
      .filter(Boolean);
  const name = words(lead);
  while (name.length > 1 && NAME_SUFFIXES.has(name.at(-1)!)) name.pop();
  if (name.length === 0) return undefined;
  // A lone word before a comma is an inverted surname; several are a full name followed by a note such as nationality.
  const given =
    name.length === 1
      ? rest.flatMap((part) => words(part)).filter((word) => !NAME_SUFFIXES.has(word))
      : name.slice(0, -1);
  return [name.at(-1)!, ...given].join(" ");
}

function shelfOf(artist: string) {
  const filed = filingName(artist);
  const letter = filed?.charAt(0).toUpperCase();
  const title = letter && /^[A-Z]$/.test(letter) ? letter : "#";
  // "#" holds names outside A–Z, then unknown artists, after every letter.
  return { filed: filed ?? "", title, rank: filed === undefined ? 2 : title === "#" ? 1 : 0 };
}

// Filing a name is slow, so each artist is filed once here instead of on every comparison.
function shelveByArtist<T extends ArtistWork>(works: T[]) {
  const shelves = new Map<string, ReturnType<typeof shelfOf>>();
  return works
    .map((work) => {
      const shelf = shelves.get(work.artist) ?? shelfOf(work.artist);
      shelves.set(work.artist, shelf);
      return { work, shelf, year: artworkYear(work.date) ?? Infinity, title: normalizeSearch(work.title) };
    })
    .sort(
      (a, b) =>
        a.shelf.rank - b.shelf.rank
        || compareText(a.shelf.filed, b.shelf.filed)
        || a.year - b.year
        || compareText(a.title, b.title)
        || compareText(a.work.localId, b.work.localId),
    );
}

/**
 * Works by artist surname, under letter headings once the sections would fill a grid row of `columns` on average;
 * a smaller collection stays one untitled section, so lone tiles don't leave rows half empty.
 */
export function sectionWorksByArtist<T extends ArtistWork>(works: T[], columns: number) {
  const shelved = shelveByArtist(works);
  const sorted = shelved.map(({ work }) => work);
  const sections = new Map<string, T[]>();
  for (const { work, shelf } of shelved) {
    const section = sections.get(shelf.title);
    if (section) section.push(work);
    else sections.set(shelf.title, [work]);
  }
  if (sections.size < 2 || sorted.length < sections.size * columns) {
    return [{ key: "all", title: undefined, data: sorted }];
  }
  return [...sections].map(([title, data]) => ({ key: title, title, data }));
}

type LibraryFilter = {
  search: string;
  visit?: LibraryVisit;
  notOnWall: boolean;
  hungIds: Set<string>;
};

export function matchingLibraryArtworks(works: SavedWork[], { search, visit, notOnWall, hungIds }: LibraryFilter) {
  const term = normalizeSearch(search);
  const visitIds = visit && new Set(visit.works.map((work) => work.localId));
  return works.filter(
    (work) =>
      work.deletedAt === null
      && (!notOnWall || !hungIds.has(work.localId))
      && (!visit || visitIds!.has(work.localId) || work.visitLocalId === visit.localId)
      && (!term || matchesSearch([work.title, work.artist], term)),
  );
}

export function libraryArtworks(works: SavedWork[], { sort, ...filter }: LibraryFilter & { sort: ArtworkSort }) {
  const matches = matchingLibraryArtworks(works, filter);
  if (sort === "artist") return shelveByArtist(matches).map(({ work }) => work);
  return matches.sort(
    (a, b) =>
      (sort === "recent" ? b.savedAt - a.savedAt : a.title.localeCompare(b.title, undefined, { sensitivity: "base" }))
      || a.localId.localeCompare(b.localId),
  );
}

export function canHangArtwork(work: SavedWork, signedIn: boolean) {
  return work.deletedAt === null && (!signedIn || work.syncedBy !== null);
}
