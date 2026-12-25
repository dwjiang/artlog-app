import { makeFunctionReference } from "convex/server";
import { afterEach, vi } from "vitest";

import type { Doc } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { cosine } from "./lib/cosine";
import { searchVectorIndex } from "./lib/vectorSearch";
import { searchRecordId } from "./lib/vectorSyncQueue";

type VectorPage = { rows: Doc<"vectors">[]; cursor: string | null };
const vectorPage = makeFunctionReference<"query", { cursor: string | null }, VectorPage>("test.helpers:vectorPage");

vi.mock("./lib/vectorSearch", () => ({
  searchVectorIndex: vi.fn(async (ctx: ActionCtx, vector: number[], partition: string, limit: number) => {
    // A static import would load lib/r2 before r2.test.setup.ts mocks it.
    const { readVector } = await import("./lib/vectorStore");
    const matches: { id: string; score: number }[] = [];
    let cursor: string | null = null;
    do {
      const page: VectorPage = await ctx.runQuery(vectorPage, { cursor });
      for (const row of page.rows) {
        const values = await readVector(ctx, row);
        if (row.partition === partition) matches.push({ id: searchRecordId(row), score: cosine(vector, values) });
      }
      cursor = page.cursor;
    } while (cursor !== null);
    return matches.sort((a, b) => b.score - a.score).slice(0, limit);
  }),
}));

afterEach(() => vi.mocked(searchVectorIndex).mockReset());
// Vitest's config restores spies, env vars and globals, but not timers or a `vi.fn` a test gave another implementation.
afterEach(() => vi.useRealTimers());
