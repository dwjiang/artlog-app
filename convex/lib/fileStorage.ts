import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { withErrorReporting } from "./observability";
import { r2 } from "./r2";

type Reader = Pick<QueryCtx, "db"> | Pick<ActionCtx, "runQuery">;
type Writer = MutationCtx | Pick<ActionCtx, "runMutation">;
type PublicFileSource = { artworkId: Id<"artworks">; render: string } | { venueId: Id<"museums">; version: string };

export const FILE_LEASE_MS = 24 * 60 * 60 * 1000;

export async function fileHash(blob: Blob): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function reserveFile(ctx: MutationCtx, contentType: string, size: number, uploadOwner?: Id<"devices">) {
  return ctx.db.insert("files", {
    contentType,
    size,
    uploadOwner,
    state: "pending",
    refCount: 0,
    ownerPhoto: false,
    contributionCrop: false,
    publicDownload: false,
    expiresAt: Date.now() + FILE_LEASE_MS,
    deleteAttempts: 0,
  });
}

export async function findFile(ctx: Pick<QueryCtx, "db">, id: Id<"files">): Promise<Doc<"files"> | null> {
  return ctx.db.get("files", id);
}

export async function retainFile(ctx: MutationCtx, id: Id<"files">, publicDownload = false) {
  const file = await fileStorage.getMetadata(ctx, id);
  if (!file) throw new ConvexError({ code: "file_missing" });
  await ctx.db.patch("files", file._id, {
    expiresAt: undefined,
    publicDownload: file.publicDownload || publicDownload,
  });
}

export async function revokeFileDownload(ctx: MutationCtx, id: Id<"files">) {
  const file = await findFile(ctx, id);
  if (file?.publicDownload) await ctx.db.patch("files", id, { publicDownload: false });
}

// Convex builds a scheduler per transaction. One start covers every file the transaction released.
const sweepScheduled = new WeakSet<MutationCtx["scheduler"]>();

export async function scheduleFileSweep(ctx: Pick<MutationCtx, "scheduler">): Promise<void> {
  if (sweepScheduled.has(ctx.scheduler)) return;
  sweepScheduled.add(ctx.scheduler);
  await ctx.scheduler.runAfter(0, internal.files.expire, {});
}

export async function queueFileDeletion(ctx: MutationCtx, id: Id<"files">) {
  const file = await findFile(ctx, id);
  if (!file || file.state === "deleting" || file.refCount > 0) return;
  await ctx.db.patch("files", file._id, { state: "deleting", publicDownload: false, expiresAt: Date.now() });
  await scheduleFileSweep(ctx);
}

export const fileStorage = {
  async getMetadata(ctx: Reader, id: Id<"files">): Promise<Doc<"files"> | null> {
    const file = "db" in ctx ? await findFile(ctx, id) : await ctx.runQuery(internal.files.metadata, { id });
    return file?.state === "ready" && (file.refCount > 0 || file.expiresAt === undefined || file.expiresAt > Date.now())
      ? file
      : null;
  },
  async store(ctx: Pick<ActionCtx, "runMutation">, blob: Blob): Promise<Id<"files">> {
    return withErrorReporting("files.store", async () => {
      // An HTTP request body streams once, so the R2 upload would leave nothing to hash.
      const buffered = new Blob([await blob.arrayBuffer()], { type: blob.type || "application/octet-stream" });
      const id = await ctx.runMutation(internal.files.reserve, { contentType: buffered.type, size: buffered.size });
      try {
        await r2.put(id, buffered);
        const sha256 = await fileHash(buffered);
        await ctx.runMutation(internal.files.complete, { id, sha256 });
        return id;
      } catch (error) {
        await ctx.runMutation(internal.files.discard, { id });
        throw error;
      }
    });
  },
  async get(ctx: Reader, id: Id<"files">): Promise<Blob | null> {
    const file = await fileStorage.getMetadata(ctx, id);
    if (!file) return null;
    return withErrorReporting("files.get", () => r2.get(file._id));
  },
  async getUrl(ctx: Reader, id: Id<"files">, source?: PublicFileSource): Promise<string | null> {
    const file = await fileStorage.getMetadata(ctx, id);
    if (!file?.publicDownload) return null;
    // Reactive query results may be cached longer than a signed URL's lifetime.
    return `${env.CONVEX_SITE_URL}/file?${new URLSearchParams({ id, ...source })}`;
  },
  async delete(ctx: Writer, id: Id<"files">): Promise<void> {
    if ("db" in ctx) await queueFileDeletion(ctx, id);
    else await ctx.runMutation(internal.files.discard, { id });
  },
};
