// Decides which released app builds a deploy must keep working, and whether raising the minimum iOS build can make
// a breaking change safe. See docs/operations/app-updates.md.
import { compareIosBuilds } from "../../shared/app-compatibility.ts";
import type { Release } from "../release/checks.mts";
import { breakingChanges, type FunctionSpec } from "./compatibility.mts";

export type Raise = { build: string; raisedAt: number };

// Builds through 30 learn about a raised minimum only by polling, and a failed launch query can reach their root error
// page first. They keep everything they call for 30 days after the minimum passes them, then only their queries' shapes.
export const lastPollingBuild = "30";
export const pollingGraceMs = 30 * 24 * 60 * 60 * 1000;
// Polling builds read these with `useQuery` at launch, where a failure replaces the app with the root error page.
const launchQueries = new Set(["accounts.js:me", "devices.js:me", "devices.js:sessionRevoked"]);
// @convex-dev/auth's client calls these by name.
const libraryFunctions = ["auth.js:signIn", "auth.js:signOut"];

/**
 * `full`: every function the build calls and every HTTP route stay compatible. `queries`: launch queries stay, and the
 * build's other queries may be removed but not changed.
 */
export type Protection = { level: "full"; until?: number } | { level: "queries" };

export function protection(build: string, raises: Raise[], now: number): Protection | undefined {
  const excluded = raises
    .toSorted((left, right) => left.raisedAt - right.raisedAt)
    .find((raise) => compareIosBuilds(build, raise.build) < 0);
  if (!excluded) return { level: "full" };
  if (compareIosBuilds(build, lastPollingBuild) > 0) return undefined;
  const until = excluded.raisedAt + pollingGraceMs;
  return now < until ? { level: "full", until } : { level: "queries" };
}

/** Identifiers of the functions app source calls through the generated `api` object. */
export function functionReferences(sources: string[]): Set<string> {
  const references = new Set(libraryFunctions);
  for (const source of sources) {
    for (const [, path] of source.matchAll(/\bapi((?:\.[A-Za-z_$][\w$]*){2,})/g)) {
      const parts = path.slice(1).split(".");
      references.add(`${parts.slice(0, -1).join("/")}.js:${parts.at(-1)}`);
    }
  }
  return references;
}

export function releaseProblems(
  level: Protection["level"],
  released: FunctionSpec[],
  references: Set<string>,
  current: FunctionSpec[],
): string[] {
  const called = released.filter((spec) => !("identifier" in spec) || references.has(spec.identifier));
  if (level === "full") return breakingChanges(called, current);
  const queries = called.filter((spec) => spec.functionType === "Query");
  const removable = new Set(
    queries.flatMap((spec) => ("identifier" in spec && !launchQueries.has(spec.identifier) ? [spec.identifier] : [])),
  );
  return breakingChanges(queries, current, removable);
}

export type Finding = { release: Release; protection: Protection; problems: string[] };

export type Outcome = { kind: "pass" } | { kind: "raise"; build: string } | { kind: "fail"; reasons: string[] };

export function outcome(findings: Finding[], releases: Release[], appStoreVersion: string): Outcome {
  const builds = releases.map((release) => release.build).toSorted(compareIosBuilds);
  // The minimum can require at most the oldest tagged build of the version the App Store offers.
  const [oldestLive] = releases
    .filter((release) => release.version === appStoreVersion)
    .map((release) => release.build)
    .toSorted(compareIosBuilds);
  if (oldestLive === undefined) {
    return {
      kind: "fail",
      reasons: [`App Store version ${appStoreVersion} has no ios-build tag, so its API use is unknown.`],
    };
  }
  const broken = findings.filter((finding) => finding.problems.length > 0);
  if (broken.length === 0) return { kind: "pass" };
  const reasons = broken.flatMap(({ release, protection }) => {
    const name = `Artlog ${release.version} (${release.build})`;
    if (protection.level === "queries") return [`${name} needs its launch queries and its queries' shapes.`];
    if (compareIosBuilds(release.build, lastPollingBuild) <= 0) {
      return [
        protection.until === undefined
          ? `${name} keeps these until 30 days after the minimum iOS build passes it.`
          : `${name} keeps these until ${new Date(protection.until).toISOString().slice(0, 10)}.`,
      ];
    }
    if (compareIosBuilds(release.build, oldestLive) >= 0) {
      return [`${name} is not older than the App Store version, ${appStoreVersion}.`];
    }
    return [];
  });
  if (reasons.length > 0) return { kind: "fail", reasons };
  const newestBroken = broken
    .map((finding) => finding.release.build)
    .toSorted(compareIosBuilds)
    .at(-1)!;
  return { kind: "raise", build: builds.find((build) => compareIosBuilds(build, newestBroken) > 0)! };
}
