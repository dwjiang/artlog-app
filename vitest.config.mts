import { relative } from "node:path";

import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { balanceShards } from "./scripts/ci/balance-shards.mts";

const slowFiles: Record<string, number> = {
  "convex/narration.test.ts": 16,
  "convex/ingest.test.ts": 11,
  "convex/sharedVisits.test.ts": 10,
  "convex/contributions.test.ts": 9,
  "convex/visitCompanions.test.ts": 9,
  "convex/feedPhotos.test.ts": 6,
  "convex/revert.test.ts": 6,
  "convex/artists.test.ts": 4,
  "convex/demoActivity.test.ts": 4,
  "convex/catalog.test.ts": 3,
  "convex/exhibitionRefresh.test.ts": 3,
  "convex/exhibitions.test.ts": 3,
  "convex/identify.test.ts": 3,
  "convex/leaderboards.test.ts": 3,
  "convex/tags.test.ts": 3,
  "convex/visitReactions.test.ts": 2,
  "convex/wantToSee.test.ts": 2,
};

class SlowestFirstSequencer extends BaseSequencer {
  private path(file: TestSpecification) {
    return relative(this.ctx.config.root, file.moduleId);
  }

  override async sort(files: TestSpecification[]) {
    const seconds = (file: TestSpecification) => slowFiles[this.path(file)] ?? 0;
    return files.toSorted((a, b) => seconds(b) - seconds(a));
  }

  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const shardOf = balanceShards(slowFiles, count);
    return files.filter((file) => shardOf(this.path(file)) === index);
  }
}

export default defineConfig({
  test: {
    setupFiles: ["./convex/test.setup.ts", "./convex/r2.test.setup.ts"],
    include: ["convex/**/*.test.ts"],
    environment: "edge-runtime",
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
    // Transaction-limit tests write thousands of documents in convex-test; some take over 10 s on CI runners.
    testTimeout: 120_000,
    sequence: { sequencer: SlowestFirstSequencer },
    // Vitest leaves one core idle by default, which only helps on a machine someone is using.
    maxWorkers: process.env.CI ? "100%" : undefined,
    server: { deps: { inline: ["convex-test", "@convex-dev/migrations", "@convex-dev/rate-limiter"] } },
  },
});
