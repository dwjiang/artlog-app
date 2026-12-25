import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  backendPaths,
  deployedBackendSha,
  migrationProblems,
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

await test("waits for the deploy of every backend change that starts one", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/convex-deploy.yml", import.meta.url), "utf8");
  const deployPaths = [...workflow.matchAll(/^ {6}- "(.+?)(?:\/\*\*)?"$/gm)].map((match) => match[1]);
  // These start a deploy but are not part of the backend it ships.
  const tooling = ["scripts/convex-api", "scripts/release/checks.mts", ".github/workflows/convex-deploy.yml"];
  assert.deepEqual(new Set(deployPaths), new Set([...backendPaths, ...tooling]));
});

await test("uses the deployed backend even when migration polling fails and a revert is queued", () => {
  const runs = [
    { databaseId: 3, headSha: "revert", conclusion: "" },
    { databaseId: 2, headSha: "live", conclusion: "failure" },
    { databaseId: 1, headSha: "old", conclusion: "success" },
  ];
  const sha = deployedBackendSha((args) => {
    if (args[0] === "run") return JSON.stringify(args.includes("--status=success") ? runs.slice(2) : runs);
    if (args[1].includes("/runs/3/")) return JSON.stringify([{ jobs: [] }]);
    assert.match(args[1], /\/runs\/2\/jobs\?filter=all/);
    return JSON.stringify([
      { jobs: [{ name: "migrate", conclusion: "failure" }] },
      { jobs: [{ name: "deploy", conclusion: "success" }] },
    ]);
  });
  assert.equal(sha, "live");
});

await test("does not credit a migration or check job for a skipped deployment", () => {
  const sha = deployedBackendSha((args) =>
    args[0] === "run"
      ? JSON.stringify([{ databaseId: 1, headSha: "skipped" }])
      : JSON.stringify([
          {
            jobs: [
              { name: "check", conclusion: "success" },
              { name: "deploy", conclusion: "skipped" },
            ],
          },
        ]),
  );
  assert.equal(sha, undefined);
});

await test("waits for every deploy migration without printing raw backend errors", () => {
  assert.deepEqual(migrationProblems([{ name: "migrations:a", state: "success" }]), []);
  const failed = { name: "migrations:b", state: "failed", error: "private document content" };
  assert.deepEqual(migrationProblems([{ name: "migrations:a", state: "inProgress" }, failed]), [
    "migrations:a is inProgress",
    "migrations:b is failed",
  ]);
});
