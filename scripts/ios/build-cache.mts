import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const KEPT_BUILDS = 5;
const APP = "Artlog.app";
// Pod installs and Xcode builds write these into the packages themselves.
const GENERATED_SOURCES = [
  "*/expo-sqlite/ios/sqlite3.*",
  "*/expo-modules-jsi/apple/.DerivedData/*",
  "*/expo-modules-jsi/apple/Products/*",
];
const NATIVE_SOURCES = ["swift", "m", "mm", "h", "hpp", "c", "cc", "cpp", "podspec", "rb"];

export const cacheRoot = join(homedir(), "Library/Caches/Artlog/ios-builds");

/** Names the native inputs of a build, or returns null when installed packages carry native edits the name would miss. */
export async function buildKey(projectRoot: string): Promise<string | null> {
  if (hasNativeEditsInPackages(projectRoot)) return null;
  const { createFingerprintAsync } = createRequire(join(projectRoot, "package.json"))("@expo/fingerprint");
  const { hash } = await createFingerprintAsync(projectRoot, { platforms: ["ios"], silent: true });
  const xcode = execFileSync("xcodebuild", ["-version"], { encoding: "utf8" });
  return createHash("sha1").update(hash).update(xcode).digest("hex");
}

// Fingerprints identify installed packages by version. npm writes this lockfile after it finishes extracting them.
export function hasNativeEditsInPackages(projectRoot: string): boolean {
  const packages = join(projectRoot, "node_modules");
  const names = NATIVE_SOURCES.flatMap((extension) => ["-o", "-name", `*.${extension}`]).slice(1);
  const generated = GENERATED_SOURCES.flatMap((path) => ["!", "-path", path]);
  const newer = ["-newer", join(packages, ".package-lock.json"), "-type", "f", ...generated];
  const edited = execFileSync("find", [packages, ...newer, "(", ...names, ")", "-print", "-quit"], {
    encoding: "utf8",
  });
  return edited !== "";
}

export function cachedApp(key: string, root = cacheRoot): string | undefined {
  const entry = join(root, key);
  const app = join(entry, APP);
  if (!existsSync(app)) return undefined;
  const now = new Date();
  utimesSync(entry, now, now);
  return app;
}

export function storeApp(key: string, buildPath: string, { replace = false, root = cacheRoot } = {}): void {
  const entry = join(root, key);
  if (existsSync(entry) && !replace) return;
  mkdirSync(root, { recursive: true });
  const partial = mkdtempSync(join(root, ".partial-"));
  try {
    // Clones the files, so an entry takes no extra space while Xcode keeps the original.
    cpSync(buildPath, join(partial, APP), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    rmSync(entry, { recursive: true, force: true });
    renameSync(partial, entry);
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
  const entries = readdirSync(root).filter((name) => !name.startsWith("."));
  const byNewest = entries.toSorted((a, b) => statSync(join(root, b)).mtimeMs - statSync(join(root, a)).mtimeMs);
  for (const name of byNewest.slice(KEPT_BUILDS)) rmSync(join(root, name), { recursive: true, force: true });
}

/** Records which native inputs `ios/` was generated from, since later config changes leave it stale. */
export const generatedKeyPath = (projectRoot: string) => join(projectRoot, "ios/.artlog-build-key");

type RunOptions = { configuration?: string; buildCache?: boolean };
type Build = { projectRoot: string; fingerprintHash: string; buildPath: string; runOptions: RunOptions };

// Expo's build cache provider. It stores simulator builds but never resolves them, because Expo asks only after
// installing pods; `npm run ios` looks builds up first.
export const calculateFingerprintHash = ({ projectRoot }: { projectRoot: string }) => buildKey(projectRoot);

export const resolveBuildCache = async () => null;

export async function uploadBuildCache({ projectRoot, fingerprintHash, buildPath, runOptions }: Build): Promise<void> {
  if ((runOptions.configuration ?? "Debug") !== "Debug") return;
  try {
    const generated = generatedKeyPath(projectRoot);
    if (!existsSync(generated) || readFileSync(generated, "utf8") !== fingerprintHash) return;
    storeApp(fingerprintHash, buildPath, { replace: runOptions.buildCache === false });
  } catch (error) {
    // A throw here would stop the Metro server that Expo started for this run.
    console.warn("Could not save this iOS build for reuse:", error);
  }
}
