import { ConvexError } from "convex/values";

import { db } from "@/db/client";
import {
  discardVisit,
  getVisit,
  upsertVisit,
  upsertVisitsFromRemote,
  markVisitsSynced,
  moveVisit,
} from "@/db/repos/visits";
import { visits } from "@/db/schema";
import { initializeOwner, switchOwner } from "@/lib/account/owner-store";
import { isTransientError, SyncUnavailableError } from "@/lib/network-error";

import { resolveScanVisit } from "./visit-sync";

const mockFlush = jest.fn();
jest.mock("@/lib/account/collection-sync", () => ({
  flushJournal: () => mockFlush(),
}));
jest.mock("@/db/client");
const localId = "7288f45f-956f-5e34-ba13-5a375a2f4d78";
const visit = {
  localId,
  venueId: "museum" as never,
  venueName: "Museum",
  visitedOn: "1970-01-01",
  timeZone: "UTC",
};
beforeEach(async () => {
  await db.delete(visits);
  initializeOwner("test-installation");
  mockFlush.mockReset();
});

it("rejects missing visits before sending anything", async () => {
  await expect(resolveScanVisit("missing")).rejects.toThrow("invalid visit");
  expect(mockFlush).not.toHaveBeenCalled();
});

it("lets a scan go on without a visit that was discarded, before sending anything", async () => {
  await upsertVisit(visit);
  discardVisit(localId);
  await expect(resolveScanVisit(localId)).resolves.toBeUndefined();
  expect(mockFlush).not.toHaveBeenCalled();
});

async function movedSyncedVisit() {
  await upsertVisit(visit);
  const acknowledgement = {
    localId,
    visitId: "remote" as never,
    revision: 0,
    updatedAt: 3,
    updatedBy: "device" as never,
  };
  await markVisitsSynced([acknowledgement]);
  await moveVisit(localId, { ...visit, venueId: "new-museum" as never, venueName: "New Museum" });
  return { ...acknowledgement, revision: 1, updatedAt: 4 };
}

it("lets a scan continue without its visit when the discard arrives during sync", async () => {
  const acknowledgement = await movedSyncedVisit();
  mockFlush.mockImplementation(async () => {
    await markVisitsSynced([acknowledgement]);
    await upsertVisitsFromRemote([
      {
        _id: acknowledgement.visitId,
        _creationTime: 1,
        owner: { kind: "device", deviceId: acknowledgement.updatedBy },
        localId,
        venueId: "new-museum" as never,
        venueName: "New Museum",
        visitedOn: "1970-01-01",
        timeZone: "UTC",
        visibility: "public",
        deletedAt: 3,
        updatedAt: acknowledgement.updatedAt,
        updatedBy: acknowledgement.updatedBy,
        changeVersion: 2,
      },
    ]);
  });
  await expect(resolveScanVisit(localId)).resolves.toBeUndefined();
  expect(mockFlush).toHaveBeenCalledTimes(1);
});

it("syncs a museum edit before returning an existing remote visit for a queued scan", async () => {
  const acknowledgement = await movedSyncedVisit();
  mockFlush.mockImplementation(async () => {
    await markVisitsSynced([acknowledgement]);
  });
  expect(await resolveScanVisit(localId)).toBe("remote");
  expect(await getVisit(localId)).toMatchObject({ venueId: "new-museum", syncedAt: 4 });
  mockFlush.mockClear();
  expect(await resolveScanVisit(localId)).toBe("remote");
  expect(mockFlush).not.toHaveBeenCalled();
});

it("keeps scans retryable if a visit edit is still pending after a sync attempt", async () => {
  await movedSyncedVisit();
  mockFlush.mockResolvedValue(undefined);
  await expect(resolveScanVisit(localId)).rejects.toBeInstanceOf(SyncUnavailableError);
});

it("discards an in-flight result after an account switch", async () => {
  await upsertVisit(visit);
  mockFlush.mockImplementation(async () => {
    switchOwner("account:other");
  });
  await expect(resolveScanVisit(localId)).rejects.toThrow("owner changed");
});

it.each([new ConvexError({ code: "rate_limited" }), new SyncUnavailableError()])(
  "propagates the sync failure %s so the flusher does not count an attempt",
  async (failure) => {
    await upsertVisit(visit);
    mockFlush.mockRejectedValue(failure);
    const error = await resolveScanVisit(localId).catch((cause: unknown) => cause);
    expect(error).toBe(failure);
    expect(isTransientError(error)).toBe(true);
  },
);
