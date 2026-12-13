// Fails when the working tree's Convex API would break app builds made from <base-ref>.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

import { breakingChanges, type FunctionSpec } from "./compatibility.mts";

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

function moduleFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "_generated" ? [] : moduleFiles(path);
    // Convex skips files with extra dots, such as tests and convex.config.ts.
    return name.endsWith(".ts") && name.split(".").length === 2 ? [path] : [];
  });
}

async function functionSpec(convexDir: string, outDir: string): Promise<FunctionSpec[]> {
  const entryPoints = moduleFiles(convexDir);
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

const base = process.argv[2];
if (!base) {
  console.error("Usage: npm run convex:compat -- <base-ref>");
  process.exit(2);
}

rmSync(cache, { recursive: true, force: true });
const baseSource = join(cache, "base-source");
mkdirSync(baseSource, { recursive: true });
const archive = join(cache, "base.tar");
execFileSync("git", ["archive", "--format=tar", `--output=${archive}`, base, "convex", "shared"], { cwd: root });
execFileSync("tar", ["-xf", archive, "-C", baseSource]);

const before = await functionSpec(join(baseSource, "convex"), join(cache, "base"));
const after = await functionSpec(join(root, "convex"), join(cache, "head"));
const problems = breakingChanges(before, after);
if (problems.length === 0) {
  console.log(`Convex API is compatible with ${base} (${before.length} functions and routes checked).`);
} else {
  console.error(`Convex API changes that break app builds made from ${base}:`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    "Keep the old version until the minimum iOS build no longer uses it; see docs/operations/app-updates.md.",
  );
  process.exitCode = 1;
}
