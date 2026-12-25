const { relative } = require("node:path");

const { default: Sequencer } = require("@jest/test-sequencer");

const { balanceShards } = require("./scripts/ci/balance-shards.mts");

const { shard } = balanceShards(
  {
    "src/components/visits/visit-form-screens.test.tsx": 8,
    "src/components/scan/result-screen.test.tsx": 6,
    "src/components/social/profile-setup-screen.test.tsx": 6,
    "src/components/venue/venue-picker-sheet.test.tsx": 6,
    "src/components/visits/visit-detail-screen.test.tsx": 6,
    "src/components/collection/collection-wall.test.tsx": 5,
    "src/components/explore/explore-screen.test.tsx": 5,
    "src/components/account/welcome-screen.test.tsx": 4,
    "src/components/social/profile-form.test.tsx": 4,
    "src/components/visits/visit-share-flow.test.tsx": 4,
    "src/components/scan/local-scan-screen.test.tsx": 3,
    "src/components/social/visit-reactions.test.tsx": 3,
  },
  0.3,
  (test) => relative(test.context.config.rootDir, test.path),
);

module.exports = class BalancedSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    return shard(tests, shardIndex, shardCount);
  }
};
