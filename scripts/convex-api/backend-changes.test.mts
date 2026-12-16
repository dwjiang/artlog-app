import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "scripts/convex-api/backend-changes.sh");
const workflow = ".github/workflows/convex-deploy.yml";

// GitHub's Ubuntu runner includes yq. Local development only needs it for these workflow tests.
const skip = spawnSync("yq", ["--version"]).status !== 0 && "requires yq";

function workflowValue(file: string, expression: string) {
  return execFileSync("yq", ["-er", expression, file], { cwd: root, encoding: "utf8" }).trim();
}

await test("a failed deploy migration prints progress without CLI logs or document content", { skip }, () => {
  const step = workflowValue(workflow, ".jobs.migrate.steps[-1].run");
  const result = spawnSync(
    "bash",
    [
      "-e",
      "-c",
      `
    npx() {
      echo 'private CLI log' >&2
      case "$3" in
        migrations:runAll) echo 'private mutation output' ;;
        migrations:status) echo '[{"name":"migrations:example","state":"failed","processed":2,"error":"private document"}]' ;;
        *) exit 2 ;;
      esac
    }
    sleep() { exit 3; }
    ${step}
  `,
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /migrations:example/);
  assert.doesNotMatch(result.stdout + result.stderr, /private/);
});

async function repository(t: TestContext) {
  const tmp = join(root, ".context/tmp");
  await mkdir(tmp, { recursive: true });
  const cwd = await mkdtemp(join(tmp, "backend-changes-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "CI");
  git("config", "user.email", "ci@example.com");
  await mkdir(join(cwd, ".github/workflows"), { recursive: true });
  await copyFile(join(root, workflow), join(cwd, workflow));
  git("add", ".");
  git("commit", "-qm", "base");
  return { cwd, git };
}

await test("a refreshed merge accepts a new base but rejects a different head", { skip }, async (t) => {
  const { cwd, git } = await repository(t);
  const ci = ".github/workflows/ci.yml";
  // GitHub cancels competing runs before the head check can reject a stale rerun.
  assert.match(workflowValue(ci, ".concurrency.group"), /github\.event\.pull_request\.head\.sha/);
  const ref = workflowValue(ci, ".jobs.ci.steps[0].with.ref");
  assert.match(ref, /github\.run_attempt > 1 && github\.ref/);
  const verify = workflowValue(ci, ".jobs.ci.steps[] | select(.env.PR_HEAD) | .run");
  const check = (head: string) =>
    spawnSync("bash", ["-e", "-c", verify], { cwd, env: { ...process.env, PR_HEAD: head } });
  git("checkout", "-qb", "topic");
  git("commit", "--allow-empty", "-qm", "topic change");
  const head = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  git("commit", "--allow-empty", "-qm", "new base");
  git("merge", "--no-ff", "-qm", "refreshed merge", "topic");
  assert.equal(check(head).status, 0);
  assert.equal(check(git("rev-parse", "HEAD^1")).status, 1);
});

await test("detects superseded backend files in either direction but allows app-only changes", { skip }, async (t) => {
  const { cwd, git } = await repository(t);
  const changes = (ref: string) => execFileSync("bash", [script, ref], { cwd, encoding: "utf8" }).trim();
  await writeFile(join(cwd, "app.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "app only");
  assert.equal(changes("HEAD^1"), "");

  await mkdir(join(cwd, "convex/lib"), { recursive: true });
  await writeFile(join(cwd, "convex/lib/query.ts"), "");
  git("add", ".");
  git("commit", "-qm", "backend");
  assert.equal(changes("HEAD^1"), "convex/lib/query.ts");
  git("checkout", "--quiet", "--detach", "HEAD^1");
  assert.equal(changes("main"), "convex/lib/query.ts");
});
