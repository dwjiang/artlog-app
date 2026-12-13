import { execFileSync } from "node:child_process";

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Reads the marketing version and build number from an exported .ipa (macOS: needs unzip and plutil). */
export function readIpaVersion(ipa: string): { version: string; build: string } {
  const entries = execFileSync("unzip", ["-Z1", ipa], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n");
  const plists = entries.filter((entry) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(entry));
  if (plists.length !== 1) throw new Error(`Expected one app Info.plist in ${ipa}, found ${plists.length}`);
  const plist = execFileSync("unzip", ["-p", ipa, plists[0]]);
  const read = (key: string) =>
    execFileSync("plutil", ["-extract", key, "raw", "-o", "-", "-"], { input: plist, encoding: "utf8" }).trim();
  return { version: read("CFBundleShortVersionString"), build: read("CFBundleVersion") };
}

/** Creates an annotated tag on `sha` and pushes it; refuses a tag that already exists locally or on origin. */
export function pushReleaseTag({ cwd, sha, tag, message }: { cwd: string; sha: string; tag: string; message: string }) {
  if (git(cwd, ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]).trim()) {
    throw new Error(`${tag} already exists on origin`);
  }
  git(cwd, ["tag", "--annotate", tag, "--message", message, sha]);
  git(cwd, ["push", "origin", `refs/tags/${tag}`]);
}
