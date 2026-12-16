import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./convex/test.setup.ts", "./convex/r2.test.setup.ts"],
    include: ["convex/**/*.test.ts"],
    environment: "edge-runtime",
    // Transaction-limit tests write thousands of documents in convex-test; some take over 30 s on CI runners.
    testTimeout: 120_000,
    server: { deps: { inline: ["convex-test", "@convex-dev/migrations", "@convex-dev/rate-limiter"] } },
  },
});
