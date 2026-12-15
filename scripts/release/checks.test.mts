import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseEnvList,
  parseRelease,
  production,
  productionEnvProblems,
  releaseTag,
  releaseTagMessage,
  venueProblems,
  type VenueBundle,
} from "./checks.mts";

const envList = `Environment: production
EXPO_PUBLIC_CONVEX_SITE_URL=${production.siteUrl}
EXPO_PUBLIC_CONVEX_URL=${production.convexUrl}
EXPO_PUBLIC_SENTRY_DSN=https://key@example.ingest.sentry.io/1
SENTRY_AUTH_TOKEN=***** (This is a secret env var that can only be accessed on EAS builder)
`;

await test("accepts the production EAS environment", () => {
  assert.deepEqual(productionEnvProblems(parseEnvList(envList)), []);
});

await test("rejects a development backend or a missing Sentry DSN", () => {
  const variables = parseEnvList(envList);
  variables.set("EXPO_PUBLIC_CONVEX_URL", "https://usable-owl-256.convex.cloud");
  variables.delete("EXPO_PUBLIC_SENTRY_DSN");
  assert.deepEqual(productionEnvProblems(variables), [
    `EXPO_PUBLIC_CONVEX_URL must be ${production.convexUrl}`,
    "EXPO_PUBLIC_SENTRY_DSN must be set",
  ]);
});

const bundle: VenueBundle = {
  rows: [
    { id: "m1", key: "met" },
    { id: "m2", key: "moma" },
  ],
  changeVersion: 10,
  deployment: production.convexUrl,
};

await test("accepts a bundle whose venues all exist in production, which may have more", () => {
  const keys = new Map([
    ["m1", "met"],
    ["m2", "moma"],
    ["m3", "new"],
  ]);
  assert.deepEqual(venueProblems(bundle, keys, 12), []);
});

await test("reports missing venues, changed keys, a newer bundle and another deployment", () => {
  const problems = venueProblems(
    { ...bundle, changeVersion: 13, deployment: "https://usable-owl-256.convex.cloud" },
    new Map([["m1", "renamed"]]),
    12,
  );
  assert.deepEqual(problems, [
    `assets/venues.db was exported from https://usable-owl-256.convex.cloud, not ${production.convexUrl}`,
    "assets/venues.db changeVersion 13 is ahead of production's 12",
    "2 bundled venues are missing or have another key in production (m1, m2)",
  ]);
});

await test("rejects an empty bundle", () => {
  assert.deepEqual(venueProblems({ ...bundle, rows: [] }, new Map(), 12), ["assets/venues.db has no venues"]);
});

await test("names release tags by build number and reads the version back from the message", () => {
  assert.equal(releaseTag("31"), "ios-build-31");
  assert.throws(() => releaseTag("1.0.4"));
  assert.deepEqual(parseRelease("ios-build-31", releaseTagMessage("1.0.4", "31")), {
    tag: "ios-build-31",
    version: "1.0.4",
    build: "31",
  });
  assert.throws(() => parseRelease("ios-build-32", releaseTagMessage("1.0.4", "31")), /does not name a build/);
  assert.throws(() => parseRelease("ios-build-31", "1.0.4"), /does not name a build/);
});
