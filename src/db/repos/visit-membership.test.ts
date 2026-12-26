import { db } from "@/db/client";
import { pendingScans, savedWorks, visits } from "@/db/schema";
import { initializeOwner, switchOwner } from "@/lib/account/owner-store";

import { enqueuePendingScan } from "./pending-scans";
import { insertSavedWork, softDeleteSavedWork } from "./saved-works";
import { getVisit, upsertVisit } from "./visits";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const venueId = "museum" as never;
const owner = "account:me";
const visit = (i: number) => ({
  localId: uuid(i),
  venueId,
  venueName: "Musée",
  visitedOn: "2024-02-29",
  timeZone: "UTC",
});
beforeEach(async () => {
  await db.delete(savedWorks);
  await db.delete(pendingScans);
  await db.delete(visits);
  initializeOwner("test-installation");
  switchOwner(owner);
});

it("rejects missing, foreign and venue-mismatched local memberships and preserves the last empty visit", async () => {
  await upsertVisit(visit(1));
  await upsertVisit(visit(2), "account:foreign");
  const work = {
    localId: uuid(3),
    title: "Painting",
    artist: "",
    savedAt: 1,
    visitLocalId: uuid(1),
    venueId,
  };
  for (const change of [
    { visitLocalId: uuid(2) },
    { visitLocalId: uuid(99) },
    { visitLocalId: "" },
    { venueId: "wrong" as never },
  ]) {
    await expect(insertSavedWork({ ...work, ...change })).rejects.toThrow("not_found");
    await expect(
      enqueuePendingScan({
        ...work,
        ...change,
        photoPath: "photo.jpg",
        cropPath: "crop.jpg",
        vector: [],
        descriptors: new ArrayBuffer(0),
        keypoints: new ArrayBuffer(0),
        modelVersion: "v1",
        attemptModelVersion: "v1",
        capturedAt: 1,
        createdAt: 1,
      }),
    ).rejects.toThrow("not_found");
  }
  await insertSavedWork(work);
  await softDeleteSavedWork(work.localId);
  expect(await getVisit(uuid(1))).toMatchObject({ localId: uuid(1) });
});
