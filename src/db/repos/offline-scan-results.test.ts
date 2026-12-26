import { confidentScan } from "@/components/scan/result/__fixtures__/scan";
import { db } from "@/db/client";
import { offlineScanResults, type NewPendingScan } from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";

import { claimLocalJournal } from "./journal-claim";
import { offlineResultQuery } from "./offline-scan-results";
import { deletePendingScan, enqueuePendingScan, updateFeatures } from "./pending-scans";

jest.mock("@/db/client");
const capture: NewPendingScan = {
  localId: "offline",
  photoPath: "photos/offline.jpg",
  cropPath: "crops/offline.jpg",
  vector: [1],
  descriptors: new ArrayBuffer(0),
  keypoints: new ArrayBuffer(0),
  modelVersion: "m",
  attemptModelVersion: "m",
  capturedAt: 1,
  createdAt: 1,
};
const storeResult = (owner: string) =>
  db.insert(offlineScanResults).values({ owner, localId: capture.localId, result: confidentScan }).run();

it("keeps stored results scoped to their owner and follows a claimed journal", async () => {
  await enqueuePendingScan(capture, "device:offline");
  storeResult("device:offline");
  expect(await offlineResultQuery(capture.localId, "account:someone-else")).toEqual([]);
  await claimLocalJournal("device:offline", "account:offline", "claim");
  expect(await offlineResultQuery(capture.localId, "device:offline")).toEqual([]);
  expect((await offlineResultQuery(capture.localId, "account:offline"))[0].result).toEqual(confidentScan);
  await deletePendingScan(capture.localId, "account:offline");
  expect(await offlineResultQuery(capture.localId, "account:offline")).toEqual([]);
});

it("discards a stored match when a new crop changes the recognition input", async () => {
  await enqueuePendingScan(capture);
  storeResult(getLocalOwner());
  await updateFeatures(capture.localId, {
    vector: [0],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    modelVersion: "m",
  });
  expect(await offlineResultQuery(capture.localId)).toEqual([]);
});
