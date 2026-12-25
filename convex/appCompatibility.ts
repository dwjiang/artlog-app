import { v } from "convex/values";

import { isIosBuildSupported, parseIosBuild } from "../shared/app-compatibility";
import { env, query, type QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";
import { envList } from "./lib/envList";
import { isSupported } from "./lib/modelVersion";

const latestRaise = (ctx: QueryCtx) => ctx.db.query("minimumIosBuilds").order("desc").first();

// Older releases and the deploy check read only the build minimum.
export const get = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx) => (await latestRaise(ctx))?.build ?? null,
});

// This has to work before sign-in and before any scan or journal data loads.
export const check = query({
  args: { modelVersion: v.string() },
  returns: v.object({
    minimum: v.union(v.string(), v.null()),
    modelSupported: v.boolean(),
    off: v.array(v.string()),
  }),
  handler: async (ctx, { modelVersion }) => ({
    minimum: (await latestRaise(ctx))?.build ?? null,
    modelSupported: isSupported(modelVersion),
    // Each app build ignores the names it does not know.
    off: envList(env.APP_FEATURES_OFF ?? ""),
  }),
});

// The deploy check reads this without credentials to learn when each build stopped being supported.
export const raises = query({
  args: {},
  returns: v.array(v.object({ build: v.string(), raisedAt: v.number() })),
  handler: async (ctx) =>
    (await ctx.db.query("minimumIosBuilds").collect()).map((raise) => ({
      build: raise.build,
      raisedAt: raise._creationTime,
    })),
});

export const raiseMinimum = internalMutation({
  args: { build: v.string() },
  returns: v.string(),
  handler: async (ctx, { build }) => {
    if (!parseIosBuild(build)) throw new Error(`Invalid iOS build ${build}`);
    const current = (await latestRaise(ctx))?.build;
    if (current !== undefined && isIosBuildSupported(current, build)) return current;
    await ctx.db.insert("minimumIosBuilds", { build });
    return build;
  },
});
