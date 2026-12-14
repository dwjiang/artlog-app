// Fails when the working tree's Convex API would break a released app build that production still supports, and
// prints the minimum iOS build that makes the change safe when raising it can. See docs/operations/app-updates.md.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import { build } from "esbuild";

import { parseRelease, production, releaseTagPattern, type Release } from "../release/checks.mts";
import type { FunctionSpec } from "./compatibility.mts";
import { functionReferences, outcome, protection, releaseProblems, type Finding, type Raise } from "./policy.mts";

type Registered = {
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  isPublic?: boolean;
  exportArgs(): string;
  exportReturns(): string;
};

const root = fileURLToPath(new URL("../../", import.meta.url));
// Bundles stay inside the repository so their external imports resolve from its node_modules.
const cache = join(root, "node_modules/.cache/convex-api");
const appStoreLookup = "https://itunes.apple.com/lookup?bundleId=app.artlog.ios&country=us";

const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

function sourceFiles(dir: string, include: (name: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "_generated" ? [] : sourceFiles(path, include);
    return include(name) ? [path] : [];
  });
}

async function functionSpec(convexDir: string, outDir: string): Promise<FunctionSpec[]> {
  // Convex skips files with extra dots, such as tests and convex.config.ts.
  const entryPoints = sourceFiles(convexDir, (name) => name.endsWith(".ts") && name.split(".").length === 2);
  await build({
    entryPoints,
    outdir: outDir,
    outbase: convexDir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    packages: "external",
    format: "esm",
    platform: "node",
    logLevel: "error",
  });
  const specs: FunctionSpec[] = [];
  for (const entry of entryPoints) {
    const path = relative(convexDir, entry).replace(/\.ts$/, "");
    const exports: Record<string, unknown> = await import(pathToFileURL(join(outDir, `${path}.mjs`)).href);
    for (const [name, value] of Object.entries(exports)) {
      if (path === "http" && name === "default") {
        const router = value as { getRoutes(): [string, string][] };
        for (const [routePath, method] of router.getRoutes()) {
          specs.push({ functionType: "HttpAction", method, path: routePath });
        }
        continue;
      }
      if (typeof value !== "function") continue;
      const fn = value as unknown as Registered;
      const functionType = fn.isQuery ? "Query" : fn.isMutation ? "Mutation" : fn.isAction ? "Action" : undefined;
      if (!functionType) continue;
      specs.push({
        identifier: `${path}.js:${name}`,
        functionType,
        visibility: { kind: fn.isPublic ? "public" : "internal" },
        args: JSON.parse(fn.exportArgs()),
        returns: JSON.parse(fn.exportReturns()),
      });
    }
  }
  return specs;
}

function releases(): Release[] {
  const shallow = git(["rev-parse", "--is-shallow-repository"]).trim() === "true";
  const refspec = `+refs/tags/${releaseTagPattern}:refs/tags/${releaseTagPattern}`;
  git(["fetch", "--quiet", ...(shallow ? ["--depth=1"] : []), "origin", refspec]);
  return git(["for-each-ref", "--format=%(refname:lstrip=2)%09%(contents:subject)", `refs/tags/${releaseTagPattern}`])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [tag, message] = line.split("\t");
      return parseRelease(tag, message);
    });
}

async function withRetries<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
    }
  }
}

async function appStoreVersion(): Promise<string> {
  const response = await fetch(appStoreLookup, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`App Store lookup answered ${response.status}`);
  const { results } = (await response.json()) as { results: { version?: string }[] };
  if (!results[0]?.version) throw new Error("App Store lookup did not find Artlog");
  return results[0].version;
}

async function productionRaises(): Promise<Raise[]> {
  const client = new ConvexHttpClient(production.convexUrl, { logger: false });
  // Before the first raise there is nothing to read, including on deployments that predate the raise history.
  if ((await client.query(anyApi.appCompatibility.get, {})) === null) return [];
  return client.query(anyApi.appCompatibility.raises, {});
}

async function releaseSpec(release: Release): Promise<{ spec: FunctionSpec[]; references: Set<string> }> {
  const source = join(cache, release.tag);
  mkdirSync(source, { recursive: true });
  const archive = `${source}.tar`;
  git(["archive", "--format=tar", `--output=${archive}`, release.tag, "convex", "shared", "src"]);
  execFileSync("tar", ["-xf", archive, "-C", source]);
  const appFiles = sourceFiles(join(source, "src"), (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name));
  return {
    spec: await functionSpec(join(source, "convex"), join(source, "bundle")),
    references: functionReferences(appFiles.map((file) => readFileSync(file, "utf8"))),
  };
}

const name = (release: Release) => `Artlog ${release.version} (${release.build})`;

rmSync(cache, { recursive: true, force: true });
const tagged = releases();
const [version, raises] = await Promise.all([withRetries(appStoreVersion), withRetries(productionRaises)]);
const now = Date.now();
const supported = tagged.flatMap((release) => {
  const level = protection(release.build, raises, now);
  return level ? [{ release, protection: level }] : [];
});
const current = await functionSpec(join(root, "convex"), join(cache, "current"));
const findings: Finding[] = [];
for (const { release, protection: level } of supported) {
  const { spec, references } = await releaseSpec(release);
  findings.push({ release, protection: level, problems: releaseProblems(level.level, spec, references, current) });
}

for (const { release, problems } of findings) {
  if (problems.length === 0) continue;
  console.log(`${name(release)} would break:`);
  for (const problem of problems) console.log(`  ${problem}`);
}
const result = outcome(findings, tagged, version);
if (result.kind === "pass") {
  console.log(`Convex API keeps working for ${supported.map(({ release }) => name(release)).join(", ")}.`);
} else if (result.kind === "raise") {
  console.log(
    `The deploy first raises the minimum iOS build to ${result.build}; App Store version ${version} meets it.`,
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `raise-to=${result.build}\n`);
} else {
  for (const reason of result.reasons) console.error(reason);
  console.error(
    "Keep the old API until those builds are unsupported; see docs/operations/app-updates.md. "
      + "Only the user applies the breaking-api label.",
  );
  process.exitCode = 1;
}
