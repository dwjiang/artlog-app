const { relative } = require("node:path");

const { default: Sequencer } = require("@jest/test-sequencer");

const { balanceShards } = require("./scripts/ci/balance-shards.mts");

const slowFiles = {
  "src/components/visits/visit-form-screens.test.tsx": 8,
  "src/components/collection/collection-wall.test.tsx": 6,
  "src/components/explore/explore-screen.test.tsx": 6,
  "src/components/scan/result-screen.test.tsx": 6,
  "src/components/social/profile-setup-screen.test.tsx": 6,
  "src/components/venue/venue-picker-sheet.test.tsx": 6,
  "src/components/visits/visit-detail-screen.test.tsx": 6,
  "src/components/account/welcome-screen.test.tsx": 4,
  "src/components/social/profile-form.test.tsx": 4,
  "src/components/visits/visit-share-flow.test.tsx": 4,
  "shared/orb/match.test.ts": 3,
  "src/components/scan/local-scan-screen.test.tsx": 3,
  "src/components/social/share-profile-screen.test.tsx": 3,
  "src/components/social/visit-reactions.test.tsx": 3,
  "src/db/migrations.test.ts": 3,
  "src/components/collection/identify-artwork-screen.test.tsx": 2,
  "src/components/scan/add-photos-screen.test.tsx": 2,
  "src/components/social/social-screens.test.tsx": 2,
};

module.exports = class BalancedSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    const shardOf = balanceShards(slowFiles, shardCount);
    return tests.filter((test) => shardOf(relative(test.context.config.rootDir, test.path)) === shardIndex);
  }
};
