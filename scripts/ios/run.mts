import { execFileSync, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadProjectEnv } from "@expo/env";

import { buildKey, cachedApp, generatedKeyPath } from "./build-cache.mts";
import { wantsSimulatorApp } from "./run-arguments.mts";

type Simulators = { devices: Record<string, { udid: string; name: string }[]> };

const root = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const args = process.argv.slice(2);

function simulators(): Set<string> {
  const list = execFileSync("xcrun", ["simctl", "list", "devices", "available", "--json"], { encoding: "utf8" });
  const { devices }: Simulators = JSON.parse(list);
  return new Set(Object.values(devices).flatMap((group) => group.flatMap(({ udid, name }) => [udid, name])));
}

// The app config reads these, and Expo loads them before it fingerprints the project.
loadProjectEnv(root, { mode: "development", silent: true });
const key = await buildKey(root);
const app = key && wantsSimulatorApp(args, simulators()) ? cachedApp(key) : undefined;

if (key && !existsSync(join(root, "ios"))) {
  const prebuild = ["expo", "prebuild", "--platform", "ios", ...(app ? ["--no-install"] : [])];
  execFileSync("npx", prebuild, { cwd: root, stdio: "inherit" });
  writeFileSync(generatedKeyPath(root), key);
}

if (app) console.log("Reusing a simulator build with the same native code. Pass --no-build-cache to build again.");
const child = spawn("npx", ["expo", "run:ios", ...args, ...(app ? ["--no-install", "--binary", app] : [])], {
  cwd: root,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
