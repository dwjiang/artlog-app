// Re-runs pull request CI that the installed-builds check failed, once the answer may have changed: the App Store
// released a version after the run, or half a day passed (protection for builds through 30 ends on a schedule).
import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { appStoreRelease, type AppStoreRelease } from "./app-store.mts";

// The step name in .github/workflows/ci.yml.
export const compatStep = "Check compatibility with installed app builds";
const dayMs = 24 * 60 * 60 * 1000;
// Well under the weekly schedule because GitHub starts scheduled runs late by varying amounts.
const recheckAfterMs = 12 * 60 * 60 * 1000;

export type CiRun = {
  databaseId: number;
  createdAt: string;
  attempt: number;
  status: string;
  conclusion: string;
  startedAt: string;
  jobs: { steps: { name: string; conclusion: string }[] }[];
};

export function shouldRecheck(run: CiRun, releasedAt: number, now: number): boolean {
  if (run.status !== "completed" || run.conclusion !== "failure") return false;
  const blocked = run.jobs.some(({ steps }) =>
    steps.some((step) => step.name === compatStep && step.conclusion === "failure"),
  );
  const startedAt = Date.parse(run.startedAt);
  return blocked && (startedAt < releasedAt || now - startedAt >= recheckAfterMs);
}

type Pull = { number: number; headRefName: string; headRefOid: string; labels: { name: string }[] };

function github(args: string[], labeler = false) {
  const env = { ...process.env };
  delete env.COMPAT_RECHECK_TOKEN;
  if (labeler) {
    if (!process.env.COMPAT_RECHECK_TOKEN) {
      throw new Error("Set COMPAT_RECHECK_TOKEN or manually toggle the compat-recheck label to start fresh CI.");
    }
    env.GH_TOKEN = process.env.COMPAT_RECHECK_TOKEN;
  }
  return execFileSync("gh", args, { encoding: "utf8", env });
}

// workflow_dispatch doesn't satisfy the required check. Toggle one label to get a fresh pull_request event.
// GITHUB_TOKEN suppresses label events, so only these calls use a separate token.
function triggerFreshCi(pull: Pull, gh: typeof github) {
  const label = "compat-recheck";
  const endpoint = `repos/{owner}/{repo}/issues/${pull.number}/labels`;
  if (pull.labels.some(({ name }) => name === label)) {
    gh(["api", "--method", "DELETE", `${endpoint}/${label}`], true);
    return;
  }
  const labels = "repos/{owner}/{repo}/labels";
  const names = gh(["api", labels, "--paginate", "--jq", ".[].name"], true);
  if (!names.split("\n").includes(label)) gh(["api", labels, "-f", `name=${label}`, "-f", "color=ededed"], true);
  gh(["api", endpoint, "-f", `labels[]=${label}`], true);
}

function latestRun(pull: Pull, gh: typeof github): CiRun | undefined {
  const runs = JSON.parse(
    gh([
      "run",
      "list",
      "--workflow=ci.yml",
      "--event=pull_request",
      `--branch=${pull.headRefName}`,
      `--commit=${pull.headRefOid}`,
      "--limit=1000",
      "--json=databaseId,displayTitle",
    ]),
  ) as { databaseId: number; displayTitle: string }[];
  const latest = runs.find((run) => run.displayTitle.startsWith(`CI #${pull.number} - `));
  if (!latest) return;
  return JSON.parse(
    gh([
      "run",
      "view",
      String(latest.databaseId),
      "--json=databaseId,status,conclusion,startedAt,createdAt,attempt,jobs",
    ]),
  ) as CiRun;
}

export function recheckPulls({ version, releasedAt }: AppStoreRelease, now: number, gh = github) {
  const pulls = JSON.parse(
    gh(["pr", "list", "--state=open", "--limit=200", "--json=number,headRefName,headRefOid,labels"]),
  ) as Pull[];
  const failed: string[] = [];
  for (const pull of pulls) {
    try {
      const run = latestRun(pull, gh);
      if (!run || !shouldRecheck(run, releasedAt, now)) continue;
      // GitHub allows 50 reruns within 30 days of the original attempt.
      if (now - Date.parse(run.createdAt) >= 30 * dayMs || run.attempt > 50) {
        triggerFreshCi(pull, gh);
      } else {
        // Rerun every job, not only the failed one, so all of them test the current base.
        gh(["run", "rerun", String(run.databaseId)]);
      }
      console.log(`Requested CI for #${pull.number} against App Store version ${version}.`);
    } catch (error) {
      failed.push(`#${pull.number} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  if (failed.length > 0) throw new Error(`CI recheck failed for ${failed.join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) recheckPulls(await appStoreRelease(), Date.now());
