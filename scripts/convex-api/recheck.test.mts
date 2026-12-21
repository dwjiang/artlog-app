import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { compatStep, recheckPulls, shouldRecheck, type CiRun } from "./recheck.mts";

const hour = 60 * 60 * 1000;
const startedAt = Date.UTC(2027, 0, 10, 12);

const run = (steps: Record<string, string>, overrides: Partial<CiRun> = {}): CiRun => ({
  databaseId: 1,
  createdAt: new Date(startedAt).toISOString(),
  attempt: 1,
  status: "completed",
  conclusion: "failure",
  startedAt: new Date(startedAt).toISOString(),
  jobs: [{ steps: Object.entries(steps).map(([name, conclusion]) => ({ name, conclusion })) }],
  ...overrides,
});
const waiting = run({ "Run npm run typecheck": "success", [compatStep]: "failure" });
const releasedBefore = startedAt - hour;

await test("re-checks a pull request blocked by installed builds once the App Store releases a newer version", () => {
  assert.equal(shouldRecheck(waiting, startedAt + hour, startedAt + 2 * hour), true);
});

await test("re-checks a blocked pull request on each scheduled run, when protection for old builds can lapse", () => {
  assert.equal(shouldRecheck(waiting, releasedBefore, startedAt + 11 * hour), false);
  assert.equal(shouldRecheck(waiting, releasedBefore, startedAt + 23 * hour), true);
});

await test("leaves runs that other failures, success, or progress explain", () => {
  const later = startedAt + 48 * hour;
  assert.equal(
    shouldRecheck(run({ "Run npm run typecheck": "failure", [compatStep]: "skipped" }), later, later),
    false,
  );
  assert.equal(shouldRecheck(run({ [compatStep]: "success" }, { conclusion: "success" }), later, later), false);
  assert.equal(shouldRecheck({ ...waiting, status: "in_progress", conclusion: "" }, later, later), false);
});

await test("matches the CI run title and compatibility step", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /run-name: .*CI #\{0\} - \{1\}', github\.event\.pull_request\.number/);
  assert.match(workflow, new RegExp(`- name: ${compatStep}\\n`));
});

const release = { version: "1.2", releasedAt: releasedBefore };
const now = startedAt + 24 * hour;
const pulls = [1, 2].map((number) => ({
  number,
  headRefName: `branch-${number}`,
  headRefOid: `sha-${number}`,
  labels: [],
}));

function ciRuns(args: string[]) {
  const number = args.includes("--commit=sha-1") ? 1 : 2;
  return JSON.stringify([{ databaseId: number, displayTitle: `CI #${number} - change` }]);
}

await test("retries only the latest blocked run for each request sharing a head", () => {
  const attempted: string[] = [];
  const runs = [
    { databaseId: 4, displayTitle: "CI #10 - change" },
    { databaseId: 3, displayTitle: "CI #2 - change" },
    { databaseId: 2, displayTitle: "CI #1 - change" },
    { databaseId: 1, displayTitle: "CI #2 - change" },
  ];
  recheckPulls(release, now, (args) => {
    if (args[0] === "pr") return JSON.stringify([pulls[0], { ...pulls[0], number: 2 }, { ...pulls[0], number: 3 }]);
    if (args[1] === "list") return JSON.stringify(args.includes("--limit=1") ? runs.slice(0, 1) : runs);
    if (args[1] === "view") {
      return JSON.stringify({
        ...waiting,
        databaseId: Number(args[2]),
        conclusion: args[2] === "3" ? "success" : "failure",
      });
    }
    attempted.push(args[2]);
    return "";
  });
  assert.deepEqual(attempted, ["2"]);
});

await test("starts fresh pull request CI when the original run expires or exhausts its reruns", () => {
  const writes: string[][] = [];
  const expired = { ...waiting, createdAt: new Date(now - 30 * 24 * hour).toISOString(), attempt: 30 };
  const exhausted = { ...waiting, attempt: 51 };
  recheckPulls(release, now, (args, labeler) => {
    if (args[0] === "pr") return JSON.stringify([pulls[0], { ...pulls[1], labels: [{ name: "compat-recheck" }] }]);
    if (args[1] === "list") return ciRuns(args);
    if (args[1] === "view") return JSON.stringify(args[2] === "1" ? expired : exhausted);
    assert.ok(labeler);
    if (args.includes("--paginate")) return "breaking-api\n";
    writes.push(args);
    return "";
  });
  assert.deepEqual(writes, [
    ["api", "repos/{owner}/{repo}/labels", "-f", "name=compat-recheck", "-f", "color=ededed"],
    ["api", "repos/{owner}/{repo}/issues/1/labels", "-f", "labels[]=compat-recheck"],
    ["api", "--method", "DELETE", "repos/{owner}/{repo}/issues/2/labels/compat-recheck"],
  ]);
});

await test("continues to the next head when one rerun fails and reports the failed entry", () => {
  const attempted: string[] = [];
  const gh = (args: string[]) => {
    if (args[0] === "pr") return JSON.stringify(pulls);
    if (args[1] === "list") return ciRuns(args);
    if (args[1] === "view") return JSON.stringify({ ...waiting, databaseId: Number(args[2]) });
    assert.deepEqual(args, ["run", "rerun", args[2]]);
    attempted.push(args[2]);
    if (args[2] === "1") throw new Error("already running");
    return "";
  };
  assert.throws(() => recheckPulls(release, now, gh), /#1/);
  assert.deepEqual(attempted, ["1", "2"]);
});
