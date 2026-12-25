import { relative } from "node:path";

import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { balanceShards } from "./scripts/ci/balance-shards.mts";

const shards = (root: string) =>
  balanceShards<TestSpecification>(
    {
      "convex/narration.test.ts": 16,
      "convex/ingest.test.ts": 11,
      "convex/sharedVisits.test.ts": 10,
      "convex/contributions.test.ts": 9,
      "convex/visitCompanions.test.ts": 9,
      "convex/feedPhotos.test.ts": 6,
      "convex/revert.test.ts": 6,
    },
    0.5,
    (file) => relative(root, file.moduleId),
  );

class SlowestFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    return shards(this.ctx.config.root).slowestFirst(files);
  }

  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    return shards(this.ctx.config.root).shard(files, index, count);
  }
}

export default defineConfig({
  test: {
    setupFiles: ["./convex/test.setup.ts", "./convex/r2.test.setup.ts"],
    include: ["convex/**/*.test.ts"],
    environment: "edge-runtime",
    // Transaction-limit tests write thousands of documents in convex-test; some take over 10 s on CI runners.
    testTimeout: 120_000,
    sequence: { sequencer: SlowestFirstSequencer },
    // Vitest leaves one core idle by default, which only helps on a machine someone is using.
    maxWorkers: process.env.CI ? "100%" : undefined,
    server: { deps: { inline: ["convex-test", "@convex-dev/migrations", "@convex-dev/rate-limiter"] } },
  },
});
