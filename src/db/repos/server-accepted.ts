import { isNotNull, or } from "drizzle-orm";

import type { savedWorks, visits } from "@/db/schema";

/**
 * Rows the server has accepted. `syncedBy` survives the pending local edit that clears `syncedAt`; `syncedAt` alone
 * covers rows synced before `syncedBy` was recorded.
 */
export function serverAccepted(table: typeof savedWorks | typeof visits) {
  return or(isNotNull(table.syncedAt), isNotNull(table.syncedBy));
}
