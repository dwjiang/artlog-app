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
// Updates and searches on a connection take turns, so no search runs on a half-built index and no two searches index the
// same museum.
const indexes = new WeakMap<SQLiteDatabase, { builtFor?: number; lastRow: number; turn: Promise<unknown> }>();

/**
 * Indexes the museums written since row `after`, or all of them from 0, and returns the last row covered. Venue writes
 * replace a museum's row, and SQLite numbers the new one past the highest in the table, so rows up to `after` are either
 * unchanged or gone.
 */
async function updateIndex(db: SQLiteDatabase, after: number): Promise<number> {
  if (after === 0) {
    await db.execAsync(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.venueSearch USING fts5(name, city, country, tokenize='unicode61 remove_diacritics 2');
      DELETE FROM temp.venueSearch;`);
  } else {
    // The search skips replaced rows anyway, but they would still count toward its ranking.
    await db.execAsync("DELETE FROM temp.venueSearch WHERE rowid NOT IN (SELECT rowid FROM main.venues)");
  }
  const [{ last }] = await db.getAllAsync<{ last: number }>("SELECT coalesce(max(rowid), 0) AS last FROM main.venues");
  const regions = regionSearchNames();
  await db.runAsync(
    `INSERT INTO temp.venueSearch(rowid, name, city, country)
    SELECT rowid, name, coalesce(city, CASE region ${regions.map(() => "WHEN ? THEN ?").join(" ")} ELSE replace(region, '-', ' ') END), country FROM main.venues WHERE excludedFromDiscovery = 0 AND rowid > ? AND rowid <= ?`,
    ...regions.flat(),
    after,
    last,
  );
  return last;
}

/** Runs `search` in its turn on `db`, first updating an index that is missing, stale, or whose last update failed. */
function withIndex<T>(db: SQLiteDatabase, search: () => Promise<T>): Promise<T> {
  const index = indexes.get(db) ?? { lastRow: 0, turn: Promise.resolve() };
  indexes.set(db, index);
  const result = index.turn.then(async () => {
    const wanted = version;
    if (index.builtFor !== wanted) {
      const after = index.lastRow;
      // A failed update can leave rows behind, so the next one starts over.
      index.lastRow = 0;
      index.lastRow = await updateIndex(db, after);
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
