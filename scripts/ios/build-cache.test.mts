import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { cachedApp, generatedKeyPath, hasNativeEditsInPackages, storeApp, uploadBuildCache } from "./build-cache.mts";

let directory: string;
let root: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "artlog-ios-build-"));
  root = join(directory, "cache");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function write(path: string, contents: string, modified?: Date) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  if (modified) utimesSync(path, modified, modified);
}

function builtApp(contents: string): string {
  const app = join(directory, `build-${contents}/Artlog.app`);
  write(join(app, "Artlog"), contents);
  return app;
}

const binary = (key: string) => readFileSync(join(cachedApp(key, root) ?? "", "Artlog"), "utf8");

await test("returns a stored app only for the same native inputs", () => {
  storeApp("a", builtApp("first"), { root });
  assert.equal(binary("a"), "first");
  assert.equal(cachedApp("b", root), undefined);
});

await test("keeps the stored app unless a build asked to replace it", () => {
  storeApp("a", builtApp("first"), { root });
  storeApp("a", builtApp("second"), { root });
  assert.equal(binary("a"), "first");
  storeApp("a", builtApp("third"), { root, replace: true });
  assert.equal(binary("a"), "third");
});

await test("keeps the five most recently used builds and no partial copies", () => {
  for (const [index, key] of ["a", "b", "c", "d", "e"].entries()) {
    storeApp(key, builtApp(key), { root });
    const used = new Date(Date.now() - (10 - index) * 60_000);
    utimesSync(join(root, key), used, used);
  }
  cachedApp("a", root);
  storeApp("f", builtApp("f"), { root });
  assert.deepEqual(readdirSync(root).toSorted(), ["a", "c", "d", "e", "f"]);
});

await test("notices native files edited after npm installed them", () => {
  const packages = join(directory, "node_modules");
  const installed = new Date(Date.now() - 60_000);
  write(join(packages, "expo-audio/ios/Player.swift"), "", new Date(Date.now() - 120_000));
  write(join(packages, ".package-lock.json"), "{}", installed);
  write(join(packages, "expo-audio/build/index.js"), "");
  write(join(packages, "expo-sqlite/ios/sqlite3.c"), "");
  write(join(packages, "expo-modules-jsi/apple/Products/ExpoModulesJSI.xcframework/ExpoModulesJSI-Swift.h"), "");
  assert.equal(hasNativeEditsInPackages(directory), false);
  write(join(packages, "expo-audio/ios/Player.swift"), "edited");
  assert.equal(hasNativeEditsInPackages(directory), true);
});

await test("does not store a build whose native project predates its inputs", async () => {
  write(generatedKeyPath(directory), "older-key");
  const fingerprintHash = "test-key-that-must-not-be-stored";
  await uploadBuildCache({
    projectRoot: directory,
    fingerprintHash,
    buildPath: builtApp("stale"),
    runOptions: {},
  });
  assert.equal(cachedApp(fingerprintHash), undefined);
  assert.equal(existsSync(generatedKeyPath(directory)), true);
});
