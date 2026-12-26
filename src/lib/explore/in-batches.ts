/** `ids` in slices of at most `size`, one per backend read. */
export function inBatches<T>(ids: readonly T[], size: number): T[][] {
  const batches = [];
  for (let index = 0; index < ids.length; index += size) batches.push(ids.slice(index, index + size));
  return batches;
}
