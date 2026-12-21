/** Picks an item that looks random but stays the same for a given seed, so nothing has to be stored. */
export function pickBySeed<T>(seed: string, items: readonly T[]): T {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return items[hash % items.length];
}
