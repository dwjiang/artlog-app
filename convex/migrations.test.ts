import { anyApi, getFunctionName } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { internal } from "./_generated/api";
import * as migrationsModule from "./migrations";
import { deployMigrations, migrations } from "./migrations";
import { harness, type Harness } from "./test.helpers";

const original = [...deployMigrations];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  deployMigrations.splice(0, deployMigrations.length, ...original);
  vi.doUnmock("./migrations");
  vi.useRealTimers();
});

it("runs every migration this module defines on deploy", () => {
  const defined = Object.entries(migrationsModule)
    .filter(([name, value]) => typeof value === "function" && "isMutation" in value && name !== "runAll")
    .map(([name]) => `migrations:${name}`);
  expect(deployMigrations.map((migration) => getFunctionName(migration)).toSorted()).toEqual(defined.toSorted());
});

async function expectCompletion(t: Harness) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const statuses = await t.query(internal.migrations.status, {});
  expect(statuses.map(({ name }) => name).toSorted()).toEqual(deployMigrations.map(getFunctionName).toSorted());
  for (const migration of statuses) expect(migration.state, migration.name).toBe("success");
}

it("runs every deploy migration to completion", async () => {
  const t = harness();
  await expect(t.mutation(internal.migrations.runAll, {})).resolves.toBeNull();
  await expectCompletion(t);
});

async function twoMigrations(beforeSecond?: () => void) {
  const first = migrations.define({ table: "users", batchSize: 1, migrateOne: () => ({ name: "first" }) });
  const second = migrations.define({
    table: "users",
    migrateOne: (_, user) => {
      beforeSecond?.();
      return { name: user.name + " second" };
    },
  });
  vi.doMock("./migrations", () => ({ ...migrationsModule, first, second }));
  deployMigrations.splice(0, deployMigrations.length, anyApi.migrations.first, anyApi.migrations.second);
  const t = harness();
  await t.run(async (ctx) => {
    await ctx.db.insert("users", {});
    await ctx.db.insert("users", {});
  });
  return t;
}

it("keeps errors private and clears a later migration's failure before the retry returns", async () => {
  const t = await twoMigrations(
    vi.fn().mockImplementationOnce(() => {
      throw new Error("private document content");
    }),
  );
  await t.mutation(internal.migrations.runAll, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const statuses = await t.query(internal.migrations.status, {});
  expect(statuses.find(({ name }) => name === "migrations:second")).toEqual({
    name: "migrations:second",
    state: "failed",
    processed: 0,
  });

  await t.mutation(internal.migrations.runAll, {});
  const retry = await t.query(internal.migrations.status, {});
  expect(retry.find(({ name }) => name === "migrations:second")?.state).toBe("success");
  await expectCompletion(t);
});

it("finishes an older deploy's batches before starting a newly appended migration", async () => {
  const t = await twoMigrations();
  const second = deployMigrations.pop()!;
  await t.mutation(internal.migrations.runAll, {});
  expect(await t.query(internal.migrations.status, {})).toMatchObject([{ state: "inProgress" }]);
  deployMigrations.push(second);
  await t.mutation(internal.migrations.runAll, {});
  await expectCompletion(t);
  const users = await t.run((ctx) => ctx.db.query("users").collect());
  expect(users.map((user) => user.name)).toEqual(["first second", "first second"]);
});

it("stops after repeated progress read failures and exposes the failure until retried", async () => {
  const t = await twoMigrations();
  await t.mutation(internal.migrations.runAll, {});
  const read = vi.spyOn(migrations, "getStatus").mockRejectedValue(new Error("private details"));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  read.mockRestore();
  const statuses = await t.query(internal.migrations.status, {});
  expect(statuses).toContainEqual({ name: "migrations:second", state: "failed", processed: 0 });
  await t.mutation(internal.migrations.runAll, {});
  await expectCompletion(t);
});

it("continues an overlapping deploy after a transient progress read failure", async () => {
  const t = await twoMigrations();
  await t.mutation((ctx) => migrations.runOne(ctx, anyApi.migrations.first));
  await t.mutation(internal.migrations.runAll, {});
  const read = vi.spyOn(migrations, "getStatus").mockRejectedValueOnce(new Error("interrupted"));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(read).toHaveBeenCalled();
  const users = await t.run((ctx) => ctx.db.query("users").collect());
  expect(users.map((user) => user.name)).toEqual(["first second", "first second"]);
});

it("exposes a canceled handoff and resumes it only on an explicit retry", async () => {
  const t = await twoMigrations();
  await t.mutation(internal.migrations.runAll, {});
  await t.run(async (ctx) => {
    const handoff = await ctx.db.system.query("_scheduled_functions").unique();
    await ctx.scheduler.cancel(handoff!._id);
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const statuses = await t.query(internal.migrations.status, {});
  expect(statuses).toContainEqual({ name: "migrations:second", state: "canceled", processed: 0 });
  await t.mutation(internal.migrations.runAll, {});
  await expectCompletion(t);
});

it("leaves a canceled series stopped until the next deploy or explicit retry", async () => {
  const t = await twoMigrations();
  await t.mutation(internal.migrations.runAll, {});
  await t.mutation((ctx) => migrations.cancel(ctx, anyApi.migrations.first));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const statuses = await t.query(internal.migrations.status, {});
  expect(statuses.map(({ state }) => state).toSorted()).toEqual(["canceled", "unknown"]);
  await t.mutation(internal.migrations.runAll, {});
  await expectCompletion(t);
});
