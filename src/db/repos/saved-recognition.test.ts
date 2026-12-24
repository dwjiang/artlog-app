import type BetterSqlite3 from "better-sqlite3";

import { db } from "@/db/client";
import { artworkPhotos, pendingScans, savedWorks, settings, type PendingScanStatus } from "@/db/schema";

import { pendingSavedRecognition, recognitionSyncKey } from "./saved-recognition";

jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));

const owner = "account:a";

beforeEach(() => {
  for (const table of [artworkPhotos, savedWorks, pendingScans, settings]) db.delete(table).run();
});

function save(localId: string, savedAt = 1, savedOwner = owner) {
  db.insert(savedWorks).values({ owner: savedOwner, localId, savedAt, title: "", artist: "", syncedAt: 1 }).run();
}

function photo(savedLocalId: string, localId: string, path: string | null = null, savedOwner = owner) {
  db.insert(artworkPhotos)
    .values({ owner: savedOwner, localId, savedLocalId, kind: "full", capturedAt: 1, path })
    .run();
}

function scan(
  localId: string,
  link: { photoPath?: string; savedPhotoLocalId?: string; status?: PendingScanStatus; capturedAt?: number } = {},
  savedOwner = owner,
) {
  const features = { vector: [1], descriptors: new ArrayBuffer(0), keypoints: new ArrayBuffer(0) };
  const row = { photoPath: `${localId}.jpg`, cropPath: "crop.jpg", capturedAt: 1, createdAt: 1, ...features, ...link };
  db.insert(pendingScans)
    .values({ owner: savedOwner, localId, modelVersion: "model", attemptModelVersion: "model", ...row })
    .run();
}

it("finds each unsent save's scan by photo ID, legacy link or path, oldest save first", () => {
  for (const [index, localId] of ["path", "legacy", "sent", "id", "unmatched"].entries()) save(localId, 10 - index);
  photo("id", "photo-id");
  scan("photo-id");
  photo("legacy", "photo-legacy");
  scan("scan-legacy", { savedPhotoLocalId: "photo-legacy" });
  photo("path", "photo-path", "moved.jpg");
  scan("scan-path", { photoPath: "moved.jpg" });
  photo("sent", "photo-sent");
  scan("photo-sent");
  db.insert(settings)
    .values({ key: recognitionSyncKey(owner, "sent"), value: "photo-sent" })
    .run();
  // The legacy link replaces the scan's own ID, and another account's rows never match.
  photo("unmatched", "scan-legacy", "foreign.jpg");
  scan("scan-legacy", { photoPath: "foreign.jpg" }, "account:b");
  save("id", 1, "account:b");
  photo("id", "scan-legacy", null, "account:b");

  const pending = [
    { localId: "id", sourceLocalId: "photo-id" },
    { localId: "legacy", sourceLocalId: "scan-legacy" },
    { localId: "path", sourceLocalId: "scan-path" },
  ];
  expect(pendingSavedRecognition(owner)).toEqual(pending);
  expect(pendingSavedRecognition(owner, "legacy")).toEqual([pending[1]]);
  expect(pendingSavedRecognition(owner, "sent")).toEqual([]);
  expect(pendingSavedRecognition("account:b")).toEqual([{ localId: "id", sourceLocalId: "scan-legacy" }]);
});

it("chooses one scan when several match: first photo, then status, then capture time, whatever the link", () => {
  save("photos");
  photo("photos", "z-first", "first.jpg");
  photo("photos", "a-second");
  scan("a-second", { status: "failed" });
  scan("first-by-path", { photoPath: "first.jpg", status: "queued" });

  save("status");
  photo("status", "by-id", "status.jpg");
  scan("by-id", { photoPath: "status.jpg", status: "queued" });
  scan("identified", { photoPath: "status.jpg", status: "identified", capturedAt: 9 });

  save("time");
  photo("time", "time-photo", "time.jpg");
  scan("later", { savedPhotoLocalId: "time-photo", capturedAt: 3 });
  scan("tied", { photoPath: "time.jpg", capturedAt: 2 });
  scan("earliest", { photoPath: "time.jpg", capturedAt: 1 });

  expect(pendingSavedRecognition(owner)).toEqual([
    { localId: "photos", sourceLocalId: "first-by-path" },
    { localId: "status", sourceLocalId: "identified" },
    { localId: "time", sourceLocalId: "earliest" },
  ]);
});

it.each([undefined, "save"])("never compares every photo with every scan (one save: %s)", (localId) => {
  const { $client: sqlite } = db as unknown as { $client: BetterSqlite3.Database };
  const prepare = jest.spyOn(sqlite, "prepare");
  pendingSavedRecognition(owner, localId);
  const query = prepare.mock.calls[0][0];
  prepare.mockRestore();
  const params = Array.from(query.matchAll(/\?/g), () => owner);
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(params) as { parent: number; detail: string }[];
  // Loops with the same parent are nested in the order listed, so every loop after the first repeats per outer row.
  const loops = plan.filter((step) => /^(SCAN|SEARCH) /.test(step.detail));
  const repeated = loops.filter((loop, index) => loops.findIndex((step) => step.parent === loop.parent) !== index);
  expect(repeated).not.toEqual([]);
  expect(repeated.map((loop) => loop.detail).filter((detail) => /^SCAN|\(owner=\?\)/.test(detail))).toEqual([]);
});
