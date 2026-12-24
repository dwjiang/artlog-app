import { relative } from "node:path";

import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// Seconds each of the slowest files takes on a CI runner. Vitest splits shards by file count, which can put most of
// these in one. A stale number only unbalances the shards; every file still runs in exactly one.
const slowFiles: Record<string, number> = {
  "convex/enrich.test.ts": 24,
  "convex/visitCompanions.test.ts": 22,
  "convex/narration.test.ts": 17,
  "convex/notifications.test.ts": 15,
  "convex/ingest.test.ts": 14,
  "convex/placements.test.ts": 12,
  "convex/visitReactions.test.ts": 11,
  "convex/suggestions.test.ts": 9,
  "convex/sharedVisits.test.ts": 8,
  "convex/contributions.test.ts": 8,
  "convex/revert.test.ts": 7,
  "convex/leaderboards.test.ts": 6,
  "convex/feedPhotos.test.ts": 5,
};

class SlowestFirstSequencer extends BaseSequencer {
  private seconds(file: TestSpecification) {
    return slowFiles[relative(this.ctx.config.root, file.moduleId)] ?? 0.5;
  }

  override async sort(files: TestSpecification[]) {
    // Shards split the suite separately, so ties need an order they all agree on.
    return files.toSorted(
      (a, b) => this.seconds(b) - this.seconds(a) || (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0),
    );
  }

  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const loads = Array.from({ length: count }, () => 0);
    return (await this.sort(files)).filter((file) => {
      const lightest = loads.indexOf(Math.min(...loads));
      loads[lightest] += this.seconds(file);
      return lightest === index - 1;
    });
  }
}

export default defineConfig({
  test: {
    setupFiles: ["./convex/test.setup.ts", "./convex/r2.test.setup.ts"],
    include: ["convex/**/*.test.ts"],
    environment: "edge-runtime",
    // Transaction-limit tests write thousands of documents in convex-test; some take over 30 s on CI runners.
    testTimeout: 120_000,
    sequence: { sequencer: SlowestFirstSequencer },
    // Vitest leaves one core idle by default, which only helps on a machine someone is using.
    maxWorkers: process.env.CI ? "100%" : undefined,
    server: { deps: { inline: ["convex-test", "@convex-dev/migrations", "@convex-dev/rate-limiter"] } },
  },
});
