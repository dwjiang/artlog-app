import { db } from "@/db/client";
import { pendingScans, savedWorks, settings, visits } from "@/db/schema";
import { anonymousOwner, initializeOwner, switchOwner } from "@/lib/account/owner-store";

import { claimLocalJournal } from "./journal-claim";
import { recognitionSyncKey } from "./saved-recognition";
import * as saves from "./saved-works";
import { getSetting, listSettings, setSetting } from "./settings";
import * as visitRepo from "./visits";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
beforeEach(async () => {
  await db.delete(savedWorks);
  await db.delete(pendingScans);
  await db.delete(visits);
  await db.delete(settings);
  initializeOwner("test-installation");
});

it("claims associations, photos and tombstones atomically and safely repeats", async () => {
  const source = anonymousOwner();
  await visitRepo.upsertVisit({
    localId: "e7257140-7164-58eb-88ac-f010276ded02",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
  });
  await saves.insertSavedWork({
    localId: "save",
    visitLocalId: "e7257140-7164-58eb-88ac-f010276ded02",
    venueId: "museum" as never,
    title: "Work",
    artist: "",
    savedAt: 1,
    photoPath: "photo.jpg",
    deletedAt: 2,
  });
  await claimLocalJournal(source, "account:a", "claim");
  await claimLocalJournal(source, "account:a", "claim");
  expect(await saves.getSavedWork("save")).toBeUndefined();
  switchOwner("account:a");
  expect(await saves.getSavedWork("save")).toMatchObject({
    owner: "account:a",
    visitLocalId: "e7257140-7164-58eb-88ac-f010276ded02",
    venueId: "museum" as never,
    photoPath: "photo.jpg",
    deletedAt: 2,
  });
  expect(await visitRepo.getVisit("e7257140-7164-58eb-88ac-f010276ded02")).toMatchObject({
    owner: "account:a",
  });
});

it("carries the open and hand-ended visits to the account unless the account already has them, and drops dangling ones", async () => {
  const source = anonymousOwner();
  await visitRepo.upsertVisit({
    localId: "e7257140-7164-58eb-88ac-f010276ded02",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
  });
  await visitRepo.upsertVisit({
    localId: "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c",
    venueId: "other" as never,
    venueName: "Other",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
    startedAt: Date.UTC(2026, 8, 1, 10),
    endedAt: Date.UTC(2026, 8, 1, 12),
  });
  await setSetting(`currentVisit:${source}`, "e7257140-7164-58eb-88ac-f010276ded02");
  await setSetting(`endedVisit:${source}`, "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("currentVisit:account:a")).toBe("e7257140-7164-58eb-88ac-f010276ded02");
  expect(await getSetting("endedVisit:account:a")).toBe("0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  expect(await getSetting(`currentVisit:${source}`)).toBeUndefined();
  expect(await getSetting(`endedVisit:${source}`)).toBeUndefined();
  await setSetting(`currentVisit:${source}`, "missing-visit");
  await setSetting(`endedVisit:${source}`, "missing-visit");
  await claimLocalJournal(source, "account:a", "again");
  expect(await getSetting("currentVisit:account:a")).toBe("e7257140-7164-58eb-88ac-f010276ded02");
  expect(await getSetting("endedVisit:account:a")).toBe("0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  expect(await getSetting(`currentVisit:${source}`)).toBeUndefined();
  expect(await getSetting(`endedVisit:${source}`)).toBeUndefined();
});

it("carries the seen visits to the account, merged with the ones the account already opened", async () => {
  const source = anonymousOwner();
  await setSetting(`seenVisits:${source}`, '["opened-anonymously","opened-twice"]');
  await setSetting("seenVisits:account:a", '["opened-twice","opened-signed-in"]');
  await claimLocalJournal(source, "account:a", "claim");
  expect(JSON.parse((await getSetting("seenVisits:account:a"))!)).toEqual([
    "opened-twice",
    "opened-signed-in",
    "opened-anonymously",
  ]);
  expect(await getSetting(`seenVisits:${source}`)).toBeUndefined();
  await setSetting(`seenVisits:${source}`, "not json");
  await claimLocalJournal(source, "account:b", "again");
  expect(JSON.parse((await getSetting("seenVisits:account:b"))!)).toEqual([]);
  expect(await getSetting(`seenVisits:${source}`)).toBeUndefined();
});

it("keeps a hand-picked open visit manual only while it is the account's open visit, replacing a stale flag", async () => {
  const source = anonymousOwner();
  const open = {
    localId: "e7257140-7164-58eb-88ac-f010276ded02",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
    startedAt: Date.UTC(2026, 8, 1, 10),
  };
  await visitRepo.upsertVisit(open);
  await setSetting("manualVisit:account:a", "ended-on-another-iphone");
  await setSetting(`currentVisit:${source}`, open.localId);
  await setSetting(`manualVisit:${source}`, open.localId);
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("currentVisit:account:a")).toBe(open.localId);
  expect(await getSetting("manualVisit:account:a")).toBe(open.localId);
  expect(await getSetting(`manualVisit:${source}`)).toBeUndefined();
  expect(await listSettings("displacedVisit:account:a:")).toEqual([]);

  const other = { ...open, localId: "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c" };
  await visitRepo.upsertVisit(other);
  await setSetting(`currentVisit:${source}`, other.localId);
  await setSetting(`manualVisit:${source}`, other.localId);
  await claimLocalJournal(source, "account:a", "again");
  expect(await getSetting("currentVisit:account:a")).toBe(open.localId);
  expect(await listSettings("displacedVisit:account:a:")).toEqual([expect.objectContaining({ value: other.localId })]);
  expect(await getSetting("manualVisit:account:a")).toBe(open.localId);
  expect(await getSetting(`manualVisit:${source}`)).toBeUndefined();
});

it("carries a pending wrap-up with its visit, replacing an older one the account left here", async () => {
  const source = anonymousOwner();
  await visitRepo.upsertVisit({
    localId: "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c",
    venueId: "museum" as never,
    venueName: "Museum",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
    startedAt: Date.UTC(2026, 8, 1, 10),
    endedAt: Date.UTC(2026, 8, 1, 12),
  });
  await setSetting(`wrapUpVisit:${source}`, "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  await setSetting("wrapUpVisit:account:a", "reviewed-before-sign-out");
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("wrapUpVisit:account:a")).toBe("0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  expect(await getSetting(`wrapUpVisit:${source}`)).toBeUndefined();
  await setSetting(`wrapUpVisit:${source}`, "missing-visit");
  await claimLocalJournal(source, "account:a", "again");
  expect(await getSetting("wrapUpVisit:account:a")).toBe("0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  expect(await getSetting(`wrapUpVisit:${source}`)).toBeUndefined();
});

it("keeps today's not-a-visit answers, merged with the account's", async () => {
  const source = anonymousOwner();
  await setSetting(`notAVisit:${source}`, '["set-aside-anonymously","set-aside-twice"]');
  await setSetting("notAVisit:account:a", '["set-aside-twice","set-aside-signed-in"]');
  await claimLocalJournal(source, "account:a", "claim");
  expect(JSON.parse((await getSetting("notAVisit:account:a"))!)).toEqual([
    "set-aside-twice",
    "set-aside-signed-in",
    "set-aside-anonymously",
  ]);
  expect(await getSetting(`notAVisit:${source}`)).toBeUndefined();
});

it("carries the visit view, museum answers and widget settings, replacing older account values on this iPhone", async () => {
  const source = anonymousOwner();
  const answers = {
    "visit-view": "list",
    venuePick: '{"venueId":"museum","at":1}',
    notHere: '{"museum":2}',
    widgets: '{"source":{"kind":"collection"},"color":"sage"}',
  };
  await setSetting("widgets:account:a", '{"color":"rose"}');
  for (const [key, value] of Object.entries(answers)) await setSetting(`${key}:${source}`, value);
  await claimLocalJournal(source, "account:a", "claim");
  for (const [key, value] of Object.entries(answers)) {
    expect(await getSetting(`${key}:account:a`)).toBe(value);
    expect(await getSetting(`${key}:${source}`)).toBeUndefined();
  }
});

it("keeps uploaded saved-scan recognition marked as uploaded for the account, also when the account marked it already", async () => {
  const source = anonymousOwner();
  await setSetting(recognitionSyncKey(source, "save"), "capture");
  await setSetting(recognitionSyncKey(source, "uploaded-twice"), "capture");
  await setSetting(recognitionSyncKey("account:a", "uploaded-twice"), "capture");
  await claimLocalJournal(source, "account:a", "claim");
  for (const localId of ["save", "uploaded-twice"]) {
    expect(await getSetting(recognitionSyncKey("account:a", localId))).toBe("capture");
    expect(await getSetting(recognitionSyncKey(source, localId))).toBeUndefined();
  }
});

it("persists the account as the active owner with the claimed rows, also when the claim already ran", async () => {
  const source = anonymousOwner();
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("activeJournalOwner")).toBe("account:a");
  await setSetting("activeJournalOwner", source);
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("activeJournalOwner")).toBe("account:a");
});

it("carries queued index shares to the account with their captures", async () => {
  const source = anonymousOwner();
  await setSetting(`pendingShare:${source}:scan-1`, '{"scanId":"scan-1","captureLocalId":"capture"}');
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("pendingShare:account:a:scan-1")).toBe('{"scanId":"scan-1","captureLocalId":"capture"}');
  expect(await getSetting(`pendingShare:${source}:scan-1`)).toBeUndefined();
});

it("carries deferred legacy album recovery to the account without changing its backup", async () => {
  const source = anonymousOwner();
  const recovery = JSON.stringify({ localId: "legacy", path: null, storageId: "original-backup", capturedAt: 100 });
  await setSetting(`albumRecovery:${source}:legacy`, recovery);
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("albumRecovery:account:a:legacy")).toBe(recovery);
  expect(await getSetting(`albumRecovery:${source}:legacy`)).toBeUndefined();
});

it("carries the private wall to the account, replacing one an earlier claim left unpublished", async () => {
  const source = anonymousOwner();
  await setSetting("wall:account:a", '{"color":"#111111","items":[]}');
  await setSetting(`wall:${source}`, '{"color":"#6C2F2B","items":[]}');
  await claimLocalJournal(source, "account:a", "claim");
  expect(await getSetting("wall:account:a")).toBe('{"color":"#6C2F2B","items":[]}');
  expect(await getSetting(`wall:${source}`)).toBeUndefined();
});

it("hides account rows and suspends edits on sign-out, restores them on sign-in, and never reassigns them", async () => {
  await saves.insertSavedWork({ localId: "save", title: "A", artist: "", savedAt: 1 }, "account:a");
  switchOwner(anonymousOwner());
  expect(await saves.listUnsynced()).toEqual([]);
  expect(await saves.getSavedWork("save")).toBeUndefined();
  await saves.insertSavedWork({
    localId: "save",
    title: "Anonymous",
    artist: "",
    savedAt: 1,
  });
  await claimLocalJournal(anonymousOwner(), "account:b", "b");
  switchOwner("account:b");
  expect((await saves.getSavedWork("save"))?.title).toBe("Anonymous");
  switchOwner("account:a");
  expect((await saves.getSavedWork("save"))?.title).toBe("A");
  expect(await saves.listUnsynced()).toHaveLength(1);
});

it("rejects collisions before moving any rows and enforces owner foreign keys", async () => {
  await saves.insertSavedWork({ localId: "same", title: "A", artist: "", savedAt: 1 }, "account:a");
  await saves.insertSavedWork({
    localId: "same",
    title: "Anonymous",
    artist: "",
    savedAt: 1,
  });
  await setSetting("activeJournalOwner", anonymousOwner());
  await expect(claimLocalJournal(anonymousOwner(), "account:a", "a")).rejects.toThrow("collision");
  expect((await saves.getSavedWork("same"))?.title).toBe("Anonymous");
  expect(await getSetting("activeJournalOwner")).toBe(anonymousOwner());
  await visitRepo.upsertVisit(
    {
      localId: "41ab4ed1-5dcf-560c-bf4c-741d73a7f9d5",
      venueId: "museum" as never,
      venueName: "Museum",
      visitedOn: "2026-09-01",
      timeZone: "UTC",
    },
    "account:a",
  );
  await expect(
    saves.insertSavedWork({
      localId: "wrong",
      visitLocalId: "41ab4ed1-5dcf-560c-bf4c-741d73a7f9d5",
      title: "Wrong",
      artist: "",
      savedAt: 1,
    }),
  ).rejects.toThrow("not_found");
});
