// Builds origin/main locally, tags the build's commit, and submits it to TestFlight on the production backend.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

import { pushReleaseTag, readIpaVersion } from "./artifacts.mts";
import {
  backendPaths,
  deployedBackendSha,
  migrationProblems,
  parseEnvList,
  production,
  productionEnvProblems,
  releaseTag,
  releaseTagMessage,
  venueProblems,
  type MigrationStatus,
  type VenueBundle,
} from "./checks.mts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = join(root, ".context/testflight");
const usage = "Usage: npm run release:ios [-- --check-only]";

class ReleaseStop extends Error {}

function stop(reason: string): never {
  throw new ReleaseStop(reason);
}

function capture(command: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  try {
    return execFileSync(command, args, {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-5).join("\n");
    stop(`${command} ${args.slice(0, 3).join(" ")} failed${stderr ? `:\n${stderr}` : "."}`);
  }
}

// The development deploy key in .env.local or the shell would override `--prod`.
function productionCliEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        !["CONVEX_DEPLOY_KEY", "CONVEX_DEPLOYMENT", "CONVEX_DEPLOYMENT_TOKEN"].includes(name)
        // A sourced .env.local exports the deploy key's tail as an empty variable the CLI rejects.
        && !(name.startsWith("ey") && value === ""),
    ),
  );
}

function runProduction(envFile: string, name: string, args: unknown): unknown {
  return JSON.parse(
    capture("npx", ["convex", "run", name, JSON.stringify(args), "--prod", "--env-file", envFile], productionCliEnv()),
  );
}

async function runLogged(command: string, args: string[], log: string, onLine?: (line: string) => void) {
  const file = createWriteStream(log);
  const child = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let pending = "";
  const forward = (chunk: Buffer) => {
    file.write(chunk);
    pending += chunk.toString("utf8");
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) onLine?.(line);
  };
  child.stdout.on("data", forward);
  child.stderr.on("data", forward);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (pending) onLine?.(pending);
  await new Promise((resolve) => file.end(resolve));
  if (code !== 0) stop(`${command} ${args[0]} ${args[1] ?? ""} failed; see ${log}`);
}

function checkSource(): string {
  capture("git", ["fetch", "--quiet", "origin", "main"]);
  if (capture("git", ["status", "--porcelain"]).trim()) {
    stop("The working tree has uncommitted or untracked files; a local build packs the working tree, not the commit.");
  }
  const sha = capture("git", ["rev-parse", "HEAD"]).trim();
  if (sha !== capture("git", ["rev-parse", "origin/main"]).trim()) stop("HEAD is not origin/main.");
  return sha;
}

function checkEasEnvironment() {
  const problems = productionEnvProblems(parseEnvList(capture("npx", ["eas-cli", "env:list", "production"])));
  if (problems.length > 0) stop(`EAS production environment: ${problems.join("; ")}`);
}

function checkBackendDeployed(sha: string, envFile: string) {
  const deployed = deployedBackendSha((args) => capture("gh", args));
  if (!deployed) stop("No successful production deploy was found in the last 100 main workflow runs.");
  capture("git", ["fetch", "--quiet", "origin", deployed]);
  const changed = capture("git", ["diff", "--name-only", deployed, sha, "--", ...backendPaths]).trim();
  if (changed) {
    stop(`Production runs the backend from ${deployed.slice(0, 8)}; wait for the deploy of these changes:\n${changed}`);
  }
  const problems = migrationProblems(runProduction(envFile, "migrations:status", {}) as MigrationStatus[]);
  if (problems.length > 0) stop(`Production deploy migrations have not finished: ${problems.join("; ")}`);
}

async function checkVenues(envFile: string) {
  const db = new Database(join(root, "assets/venues.db"), { readonly: true });
  const meta = db.prepare("SELECT changeVersion, deployment FROM meta").get() as Omit<VenueBundle, "rows">;
  const bundle: VenueBundle = { ...meta, rows: db.prepare("SELECT id, key FROM venues").all() as VenueBundle["rows"] };
  db.close();

  const run = (name: string, args: unknown) => runProduction(envFile, name, args);
  // Read the version before paging so the comparison never credits production with rows it has not returned.
  const version = run("venueChanges:latestVersion", {}) as number;
  const keys = new Map<string, string>();
  let cursor: string | undefined;
  for (let page = 0; ; page++) {
    if (page > 1_000) stop("ingest:exportVenues did not finish within 1,000 pages.");
    const result = run("ingest:exportVenues", cursor === undefined ? {} : { cursor }) as {
      page: { _id: string; key: string }[];
      continueCursor: string;
      isDone: boolean;
    };
    for (const museum of result.page) keys.set(museum._id, museum.key);
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  const problems = venueProblems(bundle, keys, version);
  if (problems.length > 0) {
    stop(
      `Venue table: ${problems.join("; ")}. Re-export it from production with export_asset in scripts/data/pipeline/seed_venues.py.`,
    );
  }
  console.log(
    `  ${bundle.rows.length} bundled venues match production (changeVersion ${bundle.changeVersion} ≤ ${version}).`,
  );
}

async function build(sha: string) {
  const short = sha.slice(0, 8);
  const ipa = join(output, `artlog-${short}.ipa`);
  const log = join(output, `build-${short}.log`);
  console.log(`  Building (about 20–30 minutes); log: ${log}`);
  let phase = "";
  await runLogged(
    "npx",
    ["eas-cli", "build", "--platform=ios", "--profile=production", "--local", "--non-interactive", `--output=${ipa}`],
    log,
    (line) => {
      const current = /^\[([A-Z_]+)\]/.exec(line)?.[1];
      if (current && current !== phase) {
        phase = current;
        console.log(`  ${phase}`);
      }
    },
  );
  return ipa;
}

async function submit(ipa: string, sha: string) {
  const log = join(output, `submit-${sha.slice(0, 8)}.log`);
  let url: string | undefined;
  await runLogged(
    "npx",
    ["eas-cli", "submit", "--platform", "ios", "--profile", "production", "--path", ipa, "--non-interactive"],
    log,
    (line) => {
      url ??= /https:\/\/expo\.dev\/\S+\/submissions\/\S+/.exec(line)?.[0];
    },
  );
  return url ?? `see ${log}`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--check-only")) stop(usage);
  const checkOnly = args.includes("--check-only");
  await mkdir(output, { recursive: true });
  const envFile = join(output, "production-target.env");
  await writeFile(envFile, `CONVEX_DEPLOYMENT=${production.deployment}\n`);

  console.log("1. Source is a clean origin/main");
  const sha = checkSource();
  console.log("2. EAS production environment targets production");
  checkEasEnvironment();
  console.log("3. Model assets");
  capture("npm", ["run", "--silent", "model:check"]);
  console.log("4. Production runs this commit's backend and finished its migrations");
  checkBackendDeployed(sha, envFile);
  console.log("5. Bundled venue table matches production (about 1 minute)");
  await checkVenues(envFile);
  if (checkOnly) {
    console.log(`Checks passed for ${sha.slice(0, 8)}; nothing was built.`);
    return;
  }

  console.log("6. Build");
  const ipa = await build(sha);
  const { version, build: buildNumber } = readIpaVersion(ipa);
  if (capture("git", ["rev-parse", "HEAD"]).trim() !== sha || capture("git", ["status", "--porcelain"]).trim()) {
    stop("The checkout changed during the build; nothing was tagged or submitted.");
  }
  const tag = releaseTag(buildNumber);
  console.log(`7. Tag ${tag} (Artlog ${version}) on ${sha.slice(0, 8)}`);
  // Tag before submitting, so every submitted build is traceable to its commit.
  pushReleaseTag({ cwd: root, sha, tag, message: releaseTagMessage(version, buildNumber) });
  console.log("8. Submit to TestFlight");
  const submission = await submit(ipa, sha);
  const megabytes = ((await stat(ipa)).size / 1024 / 1024).toFixed(0);
  console.log(`Submitted Artlog ${version} (${buildNumber}) from ${sha.slice(0, 8)}, ${megabytes} MB, tag ${tag}.`);
  console.log(`Submission: ${submission}`);
  console.log("Apple processes the build in about 10–30 minutes, then sends it to the internal testers.");
}

try {
  await main();
} catch (error) {
  if (!(error instanceof ReleaseStop)) throw error;
  console.error(`Stopped: ${error.message}`);
  process.exitCode = 1;
}
