import type { Scheduler } from "convex/server";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";

// Nothing on a named card waits for a model call; prose arrives through the scan subscription.
export async function scheduleMatchFollowUps(
  ctx: { scheduler: Scheduler },
  scan: Pick<Doc<"scans">, "deviceId">,
  artwork: Pick<Doc<"artworks">, "_id">,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.docent.ensure, {
    artworkId: artwork._id,
    deviceId: scan.deviceId,
  });
}
