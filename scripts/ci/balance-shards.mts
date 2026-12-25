import { createHash } from "node:crypto";

// Decides which shard runs a test file. `slowFiles` holds the seconds each slow file takes on a CI runner; those are
// spread by time, and the rest by a hash of their path. A stale time only unbalances the shards.
//
// A file's shard must not depend on which other files exist. GitHub reruns a failed shard against the latest `main`,
// where a file added since could otherwise move the failing test to a shard that isn't rerun. Editing `slowFiles` still
// moves files.
export function balanceShards(slowFiles: Record<string, number>, count: number): (path: string) => number {
  const loads = Array.from({ length: count }, () => 0);
  const slowFileShards = new Map<string, number>();
  for (const [path, seconds] of Object.entries(slowFiles).toSorted(([, a], [, b]) => b - a)) {
    const lightest = loads.indexOf(Math.min(...loads));
    loads[lightest] += seconds;
    slowFileShards.set(path, lightest + 1);
  }
  return (path) => slowFileShards.get(path) ?? (createHash("sha1").update(path).digest().readUInt32BE() % count) + 1;
}
