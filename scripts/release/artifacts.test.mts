import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, test } from "node:test";

import { pushReleaseTag, readIpaVersion } from "./artifacts.mts";

const directory = await mkdtemp(join(tmpdir(), "artlog-release-"));
after(() => rm(directory, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const plist = (version: string, build: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${build}</string>
</dict></plist>`;

await test(
  "reads the app's version and build, not an extension's",
  { skip: process.platform !== "darwin" },
  async () => {
    const app = join(directory, "ipa", "Payload", "Artlog.app");
    await mkdir(join(app, "PlugIns", "Widget.appex"), { recursive: true });
    await writeFile(join(app, "Info.plist"), plist("1.0.4", "31"));
    await writeFile(join(app, "PlugIns", "Widget.appex", "Info.plist"), plist("9.9.9", "99"));
    const ipa = join(directory, "Artlog.ipa");
    execFileSync("zip", ["-qr", ipa, "Payload"], { cwd: join(directory, "ipa") });
    assert.deepEqual(readIpaVersion(ipa), { version: "1.0.4", build: "31" });
  },
);

await test("pushes an annotated release tag once", () => {
  const remote = join(directory, "remote.git");
  const work = join(directory, "work");
  execFileSync("git", ["init", "--quiet", "--bare", remote]);
  execFileSync("git", ["clone", "--quiet", remote, work], { stdio: "ignore" });
  git(work, "config", "user.email", "release@example.com");
  git(work, "config", "user.name", "Release");
  git(work, "commit", "--quiet", "--allow-empty", "--message", "build");
  const sha = git(work, "rev-parse", "HEAD");

  pushReleaseTag({ cwd: work, sha, tag: "ios-build-31", message: "Artlog 1.0.4 (31)" });
  assert.equal(git(remote, "rev-list", "-n", "1", "ios-build-31"), sha);
  assert.equal(git(remote, "tag", "--list", "--format=%(contents:subject)", "ios-build-31"), "Artlog 1.0.4 (31)");
  assert.throws(
    () => pushReleaseTag({ cwd: work, sha, tag: "ios-build-31", message: "again" }),
    /already exists on origin/,
  );
});
