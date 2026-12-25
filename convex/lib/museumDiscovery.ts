import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isVenueOptedOut } from "./venueOptOut";

export function venueByKey(ctx: QueryCtx, key: string) {
  return ctx.db
    .query("museums")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
}

/** The audit hides merged aliases as well, but the schema allows a merge without the flag, so either one hides. */
export const listedInDiscovery = (museum: Doc<"museums">) => !museum.excludedFromDiscovery && !museum.mergedInto;

/** Whether Explore, the download catalog and listing reads may surface the museum. */
export async function isDiscoverable(ctx: QueryCtx, museum: Doc<"museums">): Promise<boolean> {
  return listedInDiscovery(museum) && !(await isVenueOptedOut(ctx, museum));
}
