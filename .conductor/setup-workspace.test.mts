import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, test } from "node:test";

const settings = readFileSync(new URL("./settings.toml", import.meta.url), "utf8");
const setup = settings.match(/^setup = '''\n([\s\S]*?)'''/m)?.[1];
const source = new URL("./setup-workspace.sh", import.meta.url).pathname;
let directory: string;
let root: string;
let workspace: string;

beforeEach(() => {
  mkdirSync(".context", { recursive: true });
  directory = mkdtempSync(join(process.cwd(), ".context/setup-test-"));
  root = join(directory, "root");
  workspace = join(directory, "workspace");
  const bin = join(directory, "bin");
  for (const path of [root, workspace, bin]) mkdirSync(path);
  writeFileSync(join(root, ".env.local"), "CONVEX_DEPLOYMENT=dev:example\n");
  const stubs = {
    git: `[ -z "$TEST_MISSING_SOURCE" ] || exit 128
[ "$1 $2" = "show origin/main:.conductor/setup-workspace.sh" ] || exit 2
cat "$TEST_SETUP_SOURCE"`,
    // Setup pipes the script into `sh`, so a command that reads stdin would swallow the rest of it.
    npm: `echo "npm $*" >> "$TEST_CALLS"; cat > /dev/null`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function runSetup(env: Record<string, string> = {}) {
  assert.ok(setup, "Settings must define a setup command");
  const calls = join(directory, "calls.log");
  const result = spawnSync("sh", ["-c", setup], {
    cwd: workspace,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(directory, "bin")}${delimiter}${process.env.PATH}`,
      CONDUCTOR_IS_LOCAL: "1",
      CONDUCTOR_ROOT_PATH: root,
      CONDUCTOR_DEFAULT_BRANCH: "main",
      TEST_CALLS: calls,
      TEST_SETUP_SOURCE: source,
      ...env,
    },
  });
  return { ...result, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

const workspaceEnv = () => join(workspace, ".env.local");

await test("restores the repository's .env.local before installing dependencies", () => {
  const result = runSetup();

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(workspaceEnv(), "utf8"), "CONVEX_DEPLOYMENT=dev:example\n");
  assert.deepEqual(result.calls, ["npm ci --no-audit --no-fund"]);
});

await test("keeps a workspace's own .env.local", () => {
  writeFileSync(workspaceEnv(), "CONVEX_DEPLOYMENT=dev:other\n");

  const result = runSetup();

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(workspaceEnv(), "utf8"), "CONVEX_DEPLOYMENT=dev:other\n");
});

await test("installs the website's packages, which lint needs", () => {
  mkdirSync(join(workspace, "www"));
  writeFileSync(join(workspace, "www/package-lock.json"), "{}\n");

  for (const local of ["0", "1"]) {
    const result = runSetup({ CONDUCTOR_IS_LOCAL: local });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls.slice(-2), [
      "npm ci --prefix www --prefer-offline --no-audit --no-fund",
      "npm ci --no-audit --no-fund",
    ]);
  }
  assert.equal(existsSync(workspaceEnv()), true);
});

await test("copies nothing into cloud workspaces", () => {
  const result = runSetup({ CONDUCTOR_IS_LOCAL: "0" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(workspaceEnv()), false);
  assert.deepEqual(result.calls, ["npm ci --no-audit --no-fund"]);
});

await test("installs dependencies when the default branch has no setup script", () => {
  const result = runSetup({ TEST_MISSING_SOURCE: "1" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(workspaceEnv()), false);
  assert.deepEqual(result.calls, ["npm ci --no-audit --no-fund"]);
});
