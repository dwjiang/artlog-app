import type { MutationCtx } from "../_generated/server";

/** Takes the lease of a worker that runs one at a time, or returns null while another run holds it. */
export async function takeWorkerLease(
  ctx: Pick<MutationCtx, "db">,
  table: "feedPhotoWorker" | "fileSweepWorker",
  duration: number,
): Promise<string | null> {
  const worker = await ctx.db.query(table).first();
  if (worker && worker.leasedUntil > Date.now()) return null;
  const fields = { lease: crypto.randomUUID(), leasedUntil: Date.now() + duration };
  if (worker) await ctx.db.patch(table, worker._id, fields);
  else await ctx.db.insert(table, fields);
  return fields.lease;
}
