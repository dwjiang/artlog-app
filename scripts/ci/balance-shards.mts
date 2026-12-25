// Vitest splits shards by file count and Jest by a hash of the path, which can put most of the slow files in one.
// `slowFiles` holds the seconds each slow file takes on a CI runner, and `otherSeconds` is the average of the rest.
// A stale number only unbalances the shards; every file still runs in exactly one.
export function balanceShards<File>(
  slowFiles: Record<string, number>,
  otherSeconds: number,
  relativePath: (file: File) => string,
) {
  const seconds = (file: File) => slowFiles[relativePath(file)] ?? otherSeconds;
  const comparePaths = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  // Shards split the suite separately, so ties need an order they all agree on.
  const slowestFirst = (files: File[]) =>
    files.toSorted((a, b) => seconds(b) - seconds(a) || comparePaths(relativePath(a), relativePath(b)));

  const shard = (files: File[], index: number, count: number) => {
    const loads = Array.from({ length: count }, () => 0);
    return slowestFirst(files).filter((file) => {
      const lightest = loads.indexOf(Math.min(...loads));
      loads[lightest] += seconds(file);
      return lightest === index - 1;
    });
  };

  return { slowestFirst, shard };
}
