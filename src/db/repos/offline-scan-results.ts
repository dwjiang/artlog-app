import { and, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { offlineScanResults } from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";

export const offlineResultQuery = (localId: string, owner = getLocalOwner()) =>
  db
    .select()
    .from(offlineScanResults)
    .where(and(eq(offlineScanResults.owner, owner), eq(offlineScanResults.localId, localId)));
