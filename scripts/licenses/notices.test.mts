import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  buildNotices,
  nearestPackageDir,
  npmNotice,
  packageDirsFromSources,
  parsePodfileLock,
  prebuiltNoticesForPod,
  reflow,
} from "./notices.mts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "artlog-notices-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

await test("maps bundled source paths to their package directories", () => {
  const dirs = packageDirsFromSources(
    [
      "/node_modules/expo-router/build/index.js",
      "/node_modules/expo-router/build/link.js",
      "/node_modules/@sentry/core/build/esm/index.js",
      "/node_modules/metro/node_modules/metro-runtime/src/polyfills/require.js",
      "/Users/dev/app/node_modules/react/index.js",
      "/src/app/_layout.tsx",
      "__prelude__",
    ],
    "/Users/dev/app",
  );
  assert.deepEqual(dirs, [
    "/Users/dev/app/node_modules/@sentry/core",
    "/Users/dev/app/node_modules/expo-router",
    "/Users/dev/app/node_modules/metro/node_modules/metro-runtime",
    "/Users/dev/app/node_modules/react",
  ]);
});

await test("reads pod versions and local sources from a Podfile.lock", () => {
  const pods = parsePodfileLock(`PODS:
  - AppAuth (2.1.0):
    - AppAuth/Core (= 2.1.0)
  - AppAuth/Core (2.1.0)
  - ExpoImage (3.0.1):
    - ExpoModulesCore
  - hermes-engine (250829098.0.17):
    - hermes-engine/Pre-built (= 250829098.0.17)
  - Sentry/HybridSDK (8.58.0)

DEPENDENCIES:
  - AppAuth (= 2.1.0)
  - ExpoImage (from \`../node_modules/expo-image/ios/ExpoImage.podspec\`)

SPEC REPOS:
  trunk:
    - AppAuth
    - Sentry

EXTERNAL SOURCES:
  ExpoImage:
    :podspec: "../node_modules/expo-image/ios/ExpoImage.podspec"
  hermes-engine:
    :podspec: "../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec"
    :tag: hermes-2025-08-29-RNv0.86.0

SPEC CHECKSUMS:
  AppAuth: abc

PODFILE CHECKSUM: def

COCOAPODS: 1.16.2
`);
  assert.deepEqual(pods, [
    { name: "AppAuth", version: "2.1.0" },
    { name: "ExpoImage", version: "3.0.1", path: "../node_modules/expo-image/ios/ExpoImage.podspec" },
    {
      name: "hermes-engine",
      version: "250829098.0.17",
      path: "../node_modules/react-native/sdks/hermes-engine/hermes-engine.podspec",
    },
    { name: "Sentry", version: "8.58.0" },
  ]);
});

await test("reads a package's license file, preferring the plain LICENSE", async () => {
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "demo", version: "1.2.3", license: "MIT" }));
  await writeFile(join(dir, "LICENSE-MIT.txt"), "mit variant");
  await writeFile(join(dir, "LICENSE"), "Copyright demo");
  await mkdir(join(dir, "licenses"));
  assert.deepEqual(npmNotice(dir, {}), {
    name: "demo",
    version: "1.2.3",
    license: "MIT",
    source: "npm",
    text: "Copyright demo",
  });
});

await test("requires a verified, version-matched notice when a package ships no license file", async () => {
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "demo", version: "1.2.3", license: "MIT", author: "The maintainer" }),
  );
  const notice = {
    license: "MIT",
    text: "Copyright (c) 2009 The original author\nPermission is hereby granted.",
    url: "https://example.com/demo/1.2.3/LICENSE",
  };
  assert.deepEqual(npmNotice(dir, { "demo@1.2.3": notice }), {
    name: "demo",
    version: "1.2.3",
    source: "npm",
    ...notice,
  });
  assert.throws(() => npmNotice(dir, {}), /Add a verified notice/);
  assert.throws(() => npmNotice(dir, { "demo@1.2.2": notice }), /Add a verified notice/);
  assert.throws(() => npmNotice(dir, { "demo@1.2.3": { ...notice, license: "Apache-2.0" } }), /Add a verified notice/);
});

await test("includes bundled notices and requires a review when the native wrapper version changes", () => {
  const entry = { name: "NativeLibrary", version: "2.0.0", license: "BSD-3-Clause", text: "Copyright native author" };
  const bundles = { Wrapper: { version: "1.0.0", entries: [entry] } };
  assert.deepEqual(prebuiltNoticesForPod({ name: "Wrapper", version: "1.0.0" }, bundles), [
    { ...entry, source: "bundled" },
  ]);
  assert.throws(
    () => prebuiltNoticesForPod({ name: "Wrapper", version: "1.1.0" }, bundles),
    /Review the bundled notices/,
  );
  assert.deepEqual(prebuiltNoticesForPod({ name: "Unbundled", version: "1.0.0" }, bundles), []);
});

await test("finds the package that owns a native source path", async () => {
  await writeFile(join(dir, "package.json"), "{}");
  await mkdir(join(dir, "ios/Sub"), { recursive: true });
  assert.equal(nearestPackageDir(join(dir, "ios/Sub")), dir);
  assert.equal(nearestPackageDir(join(dir, "ios/Missing.podspec")), dir);
});

await test("reflows hard-wrapped lines while keeping paragraphs and list items", () => {
  assert.equal(
    reflow(
      "Copyright (c) 2014 Example and other\ncontributors\n\n   1. Redistributions of source code must retain the above\n      copyright notice.\n   2. Redistributions in binary form must reproduce the above\n      copyright notice.\n\n  (a) You must give any other recipients\n      a copy of this License; and\n  (b) You must cause\r\n",
    ),
    "Copyright (c) 2014 Example and other contributors\n\n1. Redistributions of source code must retain the above copyright notice.\n2. Redistributions in binary form must reproduce the above copyright notice.\n\n(a) You must give any other recipients a copy of this License; and\n(b) You must cause",
  );
});

await test("stores each distinct license text once, sorted by package name without duplicates", () => {
  const notices = buildNotices([
    { name: "zed", version: "1.0.0", license: "MIT", source: "npm", text: "Text A\r\n" },
    { name: "@scope/alpha", version: "2.0.0", license: "MIT", source: "npm", text: "Text A" },
    { name: "Beta", license: "BSD-3-Clause", source: "pod", text: "Text B\n" },
    { name: "zed", version: "1.0.0", license: "MIT", source: "npm", text: "Text A" },
  ]);
  assert.deepEqual(notices, {
    entries: [
      { name: "@scope/alpha", version: "2.0.0", license: "MIT", source: "npm", text: 0 },
      { name: "Beta", license: "BSD-3-Clause", source: "pod", text: 1 },
      { name: "zed", version: "1.0.0", license: "MIT", source: "npm", text: 0 },
    ],
    texts: ["Text A", "Text B"],
  });
});
