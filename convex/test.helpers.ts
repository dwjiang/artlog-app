/// <reference types="vite/client" />
import { register as registerMigrations } from "@convex-dev/migrations/test";
import { register } from "@convex-dev/rate-limiter/test";
import { convexTest, type TestConvex } from "convex-test";
import type {
  FunctionArgs,
  FunctionReference,
  FunctionReturnType,
  FunctionType,
  FunctionVisibility,
} from "convex/server";
import { v } from "convex/values";
import { vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery } from "./_generated/server";
import { databaseTriggers } from "./lib/databaseTriggers";
import schema from "./schema";

// The glob leaves out the file that calls it.
const modules = { ...import.meta.glob("./**/*.*s"), "./test.helpers.ts": async () => ({ vectorPage }) };

export type Harness = TestConvex<typeof schema>;

export type SignedIn = {
  userId: Id<"users">;
  as: ReturnType<Harness["withIdentity"]>;
};

export function harness(
  options: { transactionLimits?: Parameters<typeof convexTest>[0]["transactionLimits"]; vectorSync?: boolean } = {},
): Harness {
  const { vectorSync, ...limits } = options;
  const testModules = vectorSync
    ? modules
    : {
        ...modules,
        "./vectorSync.ts": async () => ({
          ...(await import("./vectorSync")),
          drain: internalAction({ args: {}, returns: v.number(), handler: async () => 0 }),
        }),
      };
  const t = convexTest({ schema, modules: testModules, ...limits });
  register(t);
  registerMigrations(t);
  const { run } = t;
  t.run = (handler) => run((ctx) => handler(databaseTriggers.wrapDB(ctx)));
  return t;
}

/** Pages through the stored vectors for the search that stands in for Pinecone. */
export const vectorPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ rows: v.array(schema.doc("vectors")), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("vectors").withIndex("by_creation_time").paginate({ cursor, numItems: 100 });
    return { rows: page.page, cursor: page.isDone ? null : page.continueCursor };
  },
});

// Convex Auth encodes the subject as `${userId}|${sessionId}`; getAuthUserId splits on the bar.
export async function signIn(t: Harness): Promise<SignedIn> {
  const userId = await t.run((ctx) => ctx.db.insert("users", { isAnonymous: true }));
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    }),
  );
  return { userId, as: t.withIdentity({ subject: `${userId}|${sessionId}` }) };
}

/** Deletes a save as the app does, by syncing its stored row back with a tombstone. */
export async function removeSave(t: Harness, user: Pick<SignedIn, "as"> & { scope: string }, localId: string) {
  const saves = await t.run((ctx) => ctx.db.query("collections").collect());
  const { visitLocalId, venueId, savedAt, snapshot } = saves.find((save) => save.localId === localId)!;
  await user.as.mutation(api.sync.syncJournal, {
    scope: user.scope,
    since: 0,
    visits: [],
    saves: [{ localId, visitLocalId, venueId, savedAt, snapshot, deletedAt: Date.now() }],
  });
}

/** A registered function's raw handler, which Convex leaves out of its published types. */
export const handlerOf = <Ctx, Ref extends FunctionReference<FunctionType, FunctionVisibility>>(fn: unknown) =>
  (fn as { _handler: (ctx: Ctx, args: FunctionArgs<Ref>) => Promise<FunctionReturnType<Ref>> })._handler;

/** Points error reports at a fetch mock that returns 200, and hands back that mock. */
export function stubSentry() {
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const sentry = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", sentry);
  return sentry;
}

/** Turns text moderation on and answers every check with `flagged`; returns the fetch mock that receives them. */
export function stubModeration(flagged = false) {
  vi.stubEnv("OPENAI_API_KEY", "test-openai-key");
  const moderation = vi.fn<typeof fetch>(async () => Response.json({ results: [{ flagged }] }));
  vi.stubGlobal("fetch", moderation);
  return moderation;
}

// Runs the promotion pass a runner-up resolution queues for its work and venue. Needs fake timers.
export async function promoteGroup(t: Harness, objectId: Id<"objects">, venueId: Id<"museums">): Promise<void> {
  await t.mutation(internal.promotion.findGroupAgreement, { objectId, venueId, cursor: null, witnesses: [] });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
}

const realSetTimeout = globalThis.setTimeout;

/**
 * Runs scheduled functions due by `through` under fake timers, pumping the clock so actions that wait between requests
 * to a host can finish.
 */
export async function runScheduled(t: Harness, through = Date.now() + 10 * 60_000): Promise<void> {
  for (let step = 0; step < 1000; step++) {
    await vi.advanceTimersByTimeAsync(0);
    let finished = false;
    const finishing = t.finishInProgressScheduledFunctions().then(() => {
      finished = true;
    });
    for (let pump = 0; !finished && pump < 1000; pump++) {
      await new Promise((resolve) => realSetTimeout(resolve, 0));
      if (!finished) await vi.advanceTimersByTimeAsync(1000);
    }
    if (!finished) throw new Error("Scheduled worker did not finish");
    await finishing;
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    // A job finishing can start another, which is already under way rather than pending.
    if (jobs.some((job) => job.state.kind === "inProgress")) continue;
    const next = Math.min(...jobs.filter((job) => job.state.kind === "pending").map((job) => job.scheduledTime));
    if (!Number.isFinite(next) || next > through) return;
    if (next <= Date.now()) await vi.advanceTimersToNextTimerAsync();
    else await vi.advanceTimersByTimeAsync(next - Date.now());
  }
  throw new Error("Scheduled functions did not settle");
}
