export const production = {
  deployment: "prod:admired-goldfinch-660",
  convexUrl: "https://admired-goldfinch-660.convex.cloud",
  siteUrl: "https://admired-goldfinch-660.convex.site",
};

// Directories `npx convex deploy` bundles; the deploy workflow runs whenever they change.
export const backendPaths = ["convex", "shared", "convex.json"];

/** Reads `eas env:list --format short` output into name → value. */
export function parseEnvList(output: string): Map<string, string> {
  const variables = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match) variables.set(match[1], match[2]);
  }
  return variables;
}

export function productionEnvProblems(variables: Map<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, expected] of [
    ["EXPO_PUBLIC_CONVEX_URL", production.convexUrl],
    ["EXPO_PUBLIC_CONVEX_SITE_URL", production.siteUrl],
  ]) {
    if (variables.get(name) !== expected) problems.push(`${name} must be ${expected}`);
  }
  if (!variables.get("EXPO_PUBLIC_SENTRY_DSN")) problems.push("EXPO_PUBLIC_SENTRY_DSN must be set");
  return problems;
}

export type VenueBundle = {
  rows: { id: string; key: string | null }[];
  changeVersion: number;
  deployment: string;
};

/** Compares the bundled venue table with production's museums; production may hold rows added since the export. */
export function venueProblems(bundle: VenueBundle, productionKeys: Map<string, string>, productionVersion: number) {
  const problems: string[] = [];
  if (bundle.rows.length === 0) problems.push("assets/venues.db has no venues");
  if (bundle.deployment !== production.convexUrl) {
    problems.push(`assets/venues.db was exported from ${bundle.deployment}, not ${production.convexUrl}`);
  }
  if (bundle.changeVersion > productionVersion) {
    problems.push(
      `assets/venues.db changeVersion ${bundle.changeVersion} is ahead of production's ${productionVersion}`,
    );
  }
  const mismatched = bundle.rows.filter((row) => productionKeys.get(row.id) !== row.key);
  if (mismatched.length > 0) {
    const examples = mismatched.slice(0, 3).map((row) => row.id);
    problems.push(
      `${mismatched.length} bundled venues are missing or have another key in production (${examples.join(", ")})`,
    );
  }
  return problems;
}

export function releaseTag(build: string) {
  if (!/^\d+$/.test(build)) throw new Error(`Build number ${build} is not an integer`);
  return `ios-build-${build}`;
}

export const releaseTagPattern = "ios-build-*";

export type Release = { tag: string; version: string; build: string };

export const releaseTagMessage = (version: string, build: string) => `Artlog ${version} (${build})`;

export function parseRelease(tag: string, message: string): Release {
  const match = /^Artlog (\S+) \((\d+)\)$/.exec(message);
  if (!match || releaseTag(match[2]) !== tag) {
    throw new Error(`${tag} does not name a build as npm run release:ios does`);
  }
  return { tag, version: match[1], build: match[2] };
}
