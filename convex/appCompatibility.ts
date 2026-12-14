import { v } from "convex/values";

import { isIosBuildSupported, parseIosBuild } from "../shared/app-compatibility";
import { query, type QueryCtx } from "./_generated/server";
import { internalMutation } from "./functions";

const latestRaise = (ctx: QueryCtx) => ctx.db.query("minimumIosBuilds").order("desc").first();

// Keep this startup contract available independently of authentication and app data schemas.
export const get = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx) => (await latestRaise(ctx))?.build ?? null,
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
