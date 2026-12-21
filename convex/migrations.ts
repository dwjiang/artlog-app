import { Migrations, type MigrationFunctionReference } from "@convex-dev/migrations";
import { getFunctionName } from "convex/server";
import { v } from "convex/values";

import { pickBySeed } from "../shared/pick-by-seed";
import { STARTER_WALLS } from "../shared/wall/defaults";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { internalAction, internalQuery, type MutationCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { reportBackendError } from "./lib/observability";

// Migrations write through the trigger-installing wrapper, so derived fields stay current.
export const migrations = new Migrations<DataModel>(components.migrations, { internalMutation });

// Posts published without a wallpaper get a starter look, as new posts do. A color with no pattern is a chosen plain wall.
export const backfillVisitWallpapers = migrations.define({
  table: "sharedVisits",
  // Post triggers reread the post and its visit, each of which can carry a full-length note.
  batchSize: 25,
  migrateOne: (_, post) => (post.color === undefined ? { ...pickBySeed(post.postId, STARTER_WALLS) } : undefined),
});

// Every production deploy runs these in order once its functions are live; a finished migration never runs again.
// Define each migration in this module and append it here; see docs/operations/production.md.
export const deployMigrations: MigrationFunctionReference[] = [internal.migrations.backfillVisitWallpapers];

const pollMs = 60_000;

// The component owns the batches of one migration. Starting the next one here keeps
// its first batch and the recorded handoff in the same transaction.
async function advance(ctx: MutationCtx, explicit: boolean): Promise<number | null> {
  const statuses = await ctx.runQuery(internal.migrations.status, {}, { useStaleSnapshot: true });
  const pending = statuses.findIndex(({ state }) => state !== "success");
  if (pending < 0) return null;
  let { state } = statuses[pending];
  if (state === "unknown" || (explicit && state !== "inProgress")) {
    ({ state } = await migrations.runOne(ctx, deployMigrations[pending]));
  }
  if (state === "inProgress") return pollMs;
  if (state === "success") return pending + 1 < statuses.length ? 0 : null;
  if (state !== "canceled") await ctx.scheduler.runAfter(0, internal.migrations.reportFailure, {});
  return null;
}

export const runAll = internalMutation({
  args: { check: v.optional(v.union(v.literal("poll"), v.literal("retry"))) },
  returns: v.null(),
  handler: async (ctx, { check }): Promise<null> => {
    const monitor = await ctx.db.query("deployMigrationMonitor").unique();
    if (monitor) {
      if (!check && monitor.jobId) {
        const job = await ctx.db.system.get("_scheduled_functions", monitor.jobId);
        if (job?.state.kind === "pending") await ctx.scheduler.cancel(monitor.jobId);
      }
      await ctx.db.delete("deployMigrationMonitor", monitor._id);
    }
    if (deployMigrations.length === 0) return null;

    let delay: number | null;
    let nextCheck: "poll" | "retry" = "poll";
    try {
      delay = await advance(ctx, !check);
    } catch (error) {
      if (!check) throw error;
      await ctx.scheduler.runAfter(0, internal.migrations.reportFailure, {});
      if (check === "retry") {
        await ctx.db.insert("deployMigrationMonitor", { jobId: null });
        return null;
      }
      delay = pollMs;
      nextCheck = "retry";
    }
    if (delay !== null) {
      const jobId = await ctx.scheduler.runAfter(delay, internal.migrations.runAll, { check: nextCheck });
      await ctx.db.insert("deployMigrationMonitor", { jobId });
    }
    return null;
  },
});

export const reportFailure = internalAction({
  args: {},
  returns: v.null(),
  handler: async () => {
    await reportBackendError(new Error("Deploy migration failed"), "migrations.runAll");
    return null;
  },
});

export const status = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      name: v.string(),
      state: v.union(
        v.literal("inProgress"),
        v.literal("success"),
        v.literal("failed"),
        v.literal("canceled"),
        v.literal("unknown"),
      ),
      processed: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const results = await migrations.getStatus(ctx, { migrations: deployMigrations });
    const byName = new Map(results.map((result) => [result.name, result]));
    const statuses = deployMigrations.map((ref) => {
      const { name, state, processed } = byName.get(getFunctionName(ref))!;
      return { name, state, processed };
    });
    const next = statuses.find(({ state }) => state === "unknown");
    if (next) {
      const monitor = await ctx.db.query("deployMigrationMonitor").unique();
      if (monitor) {
        const job = monitor.jobId && (await ctx.db.system.get("_scheduled_functions", monitor.jobId));
        if (job?.state.kind === "canceled") next.state = "canceled";
        else if (!job || job.state.kind === "failed") next.state = "failed";
      }
    }
    return statuses;
  },
});
