import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";

import type { db } from "./client";
import { migrateDatabase } from "./migrate-database";
import migrations from "./migrations/migrations";
import { findCapturePhoto, selectArtworkPhotos } from "./repos/artwork-album";
import { pendingScansQuery } from "./repos/pending-scans";
import { pendingSavedRecognition } from "./repos/saved-recognition";
import * as schema from "./schema";

let mockDb: typeof db;
jest.mock("./client", () => ({
  get db() {
    return mockDb;
  },
}));

const owner = "device:legacy-installation";
const capturedAt = Date.UTC(2026, 8, 13, 23, 45);
const descriptors = Buffer.from([0, 3, 127, 255]);
const keypoints = Buffer.from([32, 0, 4, 64]);
let directory: string;
let sqlite: Database.Database;

async function upgrade() {
  await migrateDatabase(mockDb);
}

function open() {
  sqlite = new Database(join(directory, "artlog.db"));
  sqlite.pragma("foreign_keys = ON");
  mockDb = drizzle(sqlite, { schema }) as unknown as typeof db;
}

async function seed() {
  const { journal } = migrations;
  await migrate(mockDb, { ...migrations, journal: { ...journal, entries: journal.entries.slice(0, 1) } });
  sqlite
    .prepare(
      `INSERT INTO visits (owner, localId, venueId, venueName, visitedOn, timeZone, startedAt, endedAt)
       VALUES (?, 'visit', 'museum', 'Saved museum', '2026-09-13', 'UTC', ?, ?)`,
    )
    .run(owner, capturedAt - 60_000, capturedAt + 60_000);
  sqlite
    .prepare(
      `INSERT INTO savedWorks (owner, localId, visitLocalId, savedAt, title, artist, photoPath, cropPath)
       VALUES (?, 'saved', 'visit', ?, 'Remembered painting', 'An artist', 'photos/missing-original.jpg', 'crops/saved.jpg')`,
    )
    .run(owner, capturedAt);
  sqlite
    .prepare(
      `INSERT INTO savedWorks (owner, localId, savedAt, title, artist, photoPath, cropPath, deletedAt)
       VALUES (?, 'removed', ?, 'Removed painting', 'An artist', 'photos/removed.jpg', 'crops/removed.jpg', ?)`,
    )
    .run(owner, capturedAt, capturedAt + 1);
  sqlite
    .prepare(
      `INSERT INTO pendingScans
       (owner, localId, photoPath, cropPath, vector, descriptors, keypoints, modelVersion, capturedAt,
        status, attemptModelVersion, attempts, lastError, createdAt, labelPhotoPath, qrUrl)
       VALUES (?, 'pending', 'photos/pending.jpg', 'crops/pending.jpg', '[0.5,1,-0.5]', ?, ?, 'old-model', ?,
         'identifying', 'old-model', 2, 'offline', ?, 'labels/pending.jpg', 'https://museum.example/label')`,
    )
    .run(owner, descriptors, keypoints, capturedAt, capturedAt);
}

beforeEach(() => {
  mkdirSync(".context", { recursive: true });
  directory = mkdtempSync(".context/historical-migrations-");
  open();
});

afterEach(() => {
  jest.restoreAllMocks();
  sqlite.close();
  rmSync(directory, { recursive: true, force: true });
});

it("preserves both legacy saves when the same capture was saved more than once", async () => {
  await seed();
  sqlite
    .prepare("UPDATE pendingScans SET photoPath = 'photos/missing-original.jpg', cropPath = 'crops/saved.jpg'")
    .run();
  sqlite
    .prepare(`INSERT INTO savedWorks (owner, localId, savedAt, title, artist, photoPath, cropPath)
      SELECT owner, 'saved-again', savedAt, 'Second saved description', artist, photoPath, cropPath
      FROM savedWorks WHERE localId = 'saved'`)
    .run();

  await upgrade();

  expect(
    sqlite.prepare("SELECT savedLocalId, path FROM artworkPhotos WHERE deletedAt IS NULL ORDER BY savedLocalId").all(),
  ).toEqual([
    { savedLocalId: "saved", path: "photos/missing-original.jpg" },
    { savedLocalId: "saved-again", path: "photos/missing-original.jpg" },
  ]);
  expect(pendingScansQuery(owner).all()).toEqual([]);
  expect(sqlite.prepare("SELECT title FROM savedWorks WHERE localId = 'saved-again'").get()).toEqual({
    title: "Second saved description",
  });
});

it.each([false, true])(
  "keeps a deleted legacy capture out of the queue, including a shared live save: %s",
  async (hasLiveSave) => {
    await seed();
    sqlite
      .prepare(`UPDATE pendingScans SET photoPath = 'photos/removed.jpg', cropPath = 'crops/removed.jpg',
      status = 'identified', scanId = 'old-scan', reviewedAt = ?`)
      .run(capturedAt);
    if (hasLiveSave) {
      sqlite.prepare("UPDATE savedWorks SET photoPath = 'photos/removed.jpg' WHERE localId = 'saved'").run();
    }

    await upgrade();

    expect(pendingScansQuery(owner).all()).toEqual([]);
    expect(findCapturePhoto("pending", owner)).toMatchObject({
      savedLocalId: hasLiveSave ? "saved" : "removed",
      deletedAt: hasLiveSave ? null : capturedAt + 1,
    });
    expect(selectArtworkPhotos("removed", owner).all()).toEqual([]);
  },
);

it("retains a capture's album link after its photo moves, downloads and is deleted", async () => {
  await seed();
  sqlite
    .prepare("UPDATE pendingScans SET photoPath = 'photos/missing-original.jpg', cropPath = 'crops/saved.jpg'")
    .run();
  await upgrade();
  expect(findCapturePhoto("pending", owner)).toMatchObject({ localId: "saved", savedLocalId: "saved" });
  sqlite
    .prepare(
      "UPDATE artworkPhotos SET savedLocalId = 'removed', path = 'collection-photos/recovered.jpg' WHERE localId = 'saved'",
    )
    .run();
  expect(findCapturePhoto("pending", owner)).toMatchObject({ localId: "saved", savedLocalId: "removed" });
  sqlite.prepare("UPDATE artworkPhotos SET path = NULL, deletedAt = 3000 WHERE localId = 'saved'").run();
  sqlite.prepare("UPDATE savedWorks SET photoPath = NULL, cropPath = NULL").run();
  sqlite.close();
  open();
  await upgrade();

  expect(pendingScansQuery(owner).all()).toEqual([]);
  expect(findCapturePhoto("pending", owner)).toMatchObject({ localId: "saved", deletedAt: 3000 });
  expect(findCapturePhoto("pending", "account:other")).toBeUndefined();
});

it("retains a recovered capture's recognition upload after downloading its photo to a new path", async () => {
  await seed();
  sqlite
    .prepare("UPDATE pendingScans SET photoPath = 'photos/missing-original.jpg', cropPath = 'crops/saved.jpg'")
    .run();
  await upgrade();
  sqlite.prepare("UPDATE artworkPhotos SET path = 'collection-photos/recovered.jpg' WHERE localId = 'saved'").run();
  // The upload waits until the journal sync gives the server the save.
  expect(pendingSavedRecognition(owner)).toEqual([]);
  sqlite.prepare("UPDATE savedWorks SET syncedAt = 1 WHERE localId = 'saved'").run();

  expect(pendingSavedRecognition(owner)).toEqual([{ localId: "saved", sourceLocalId: "pending" }]);
  expect(pendingSavedRecognition("account:other")).toEqual([]);
});
