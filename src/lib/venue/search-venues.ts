import type { SQLiteDatabase } from "expo-sqlite";

import { searchTerm } from "@/lib/journal/query";
import { normalizeSearch } from "@/shared/journal/limits";

import type { VenueRow } from "./resolve";
import { onVenueMetadataChange, openVenueDb } from "./venue-db";
import { regionSearchNames } from "./venue-location";

export const MUSEUM_SEARCH_LIMIT = 30;
let version = 0;
onVenueMetadataChange(() => {
  version++;
});
// Builds and searches on a connection take turns: a rebuild empties and refills the index, and expo-sqlite runs a
// read's prepare and step as separate native calls that a rebuild could otherwise land between.
const indexes = new WeakMap<SQLiteDatabase, { builtFor?: number; turn: Promise<unknown> }>();

async function buildIndex(db: SQLiteDatabase): Promise<void> {
  const regions = regionSearchNames();
  await db.execAsync(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.venueSearch USING fts5(name, city, country, tokenize='unicode61 remove_diacritics 2');
    DELETE FROM temp.venueSearch;`);
  await db.runAsync(
    `INSERT INTO temp.venueSearch(rowid, name, city, country)
    SELECT rowid, name, coalesce(city, CASE region ${regions.map(() => "WHEN ? THEN ?").join(" ")} ELSE replace(region, '-', ' ') END), country FROM main.venues WHERE excludedFromDiscovery = 0`,
    ...regions.flat(),
  );
}

/** Runs `search` in its turn on `db`, first rebuilding an index that is missing, stale, or whose last build failed. */
function withIndex<T>(db: SQLiteDatabase, search: () => Promise<T>): Promise<T> {
  const index = indexes.get(db) ?? { turn: Promise.resolve() };
  indexes.set(db, index);
  const result = index.turn.then(async () => {
    const wanted = version;
    if (index.builtFor !== wanted) {
      await buildIndex(db);
      index.builtFor = wanted;
    }
    return search();
  });
  index.turn = result.catch(() => undefined);
  return result;
}

export async function searchVenues(query: string, database?: SQLiteDatabase): Promise<VenueRow[]> {
  const term = searchTerm(query);
  if (!term) return [];
  const words = normalizeSearch(term).match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return [];
  const db = database ?? (await openVenueDb());
  return withIndex(db, () =>
    db.getAllAsync<VenueRow>(
      `SELECT v.* FROM main.venues v JOIN temp.venueSearch s ON v.rowid = s.rowid
      WHERE v.excludedFromDiscovery = 0 AND venueSearch MATCH ? ORDER BY s.rank, v.name COLLATE NOCASE, v.id LIMIT ?`,
      words.map((word) => `"${word}"*`).join(" AND "),
      MUSEUM_SEARCH_LIMIT,
    ),
  );
}
