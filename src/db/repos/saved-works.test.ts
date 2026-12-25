import type { NewSavedWork } from "@/db/schema";
import { getLocalOwner } from "@/lib/account/owner-store";

import type { Id } from "../../../convex/_generated/dataModel";
import * as repo from "./saved-works";

jest.mock("@/db/client");

function work(localId: string, overrides: Partial<NewSavedWork> = {}): NewSavedWork {
  return {
    localId,
    savedAt: 1,
    title: "Untitled",
    artist: "Unknown",
    cropPath: `crops/${localId}.jpg`,
    photoPath: `photos/${localId}.jpg`,
    ...overrides,
  };
}

beforeAll(async () => {
  await repo.insertSavedWork(
    work("lilies", {
      savedAt: 3,
      title: "Water Lilies",
      artist: "Claude Monet",
      institution: "Musée d'Orsay",
    }),
  );
  await repo.insertSavedWork(work("cotton", { savedAt: 2 }));
  await repo.insertSavedWork(work("gone", { savedAt: 1, title: "Deleted", artist: "Monet" }));
  await repo.softDeleteSavedWork("gone", 10);
});

it("lists only the owner's deletions when reconciling the collection wall", async () => {
  await repo.insertSavedWork(work("other-gone"), "account:other");
  await repo.softDeleteSavedWork("other-gone", 20, "account:other");
  expect((await repo.listDeletedSaveIds()).map((entry) => entry.localId)).toEqual(["gone"]);
});

it("reads only the asked owner's copy of a save that two owners hold", async () => {
  const ours = "artwork-ours" as Id<"artworks">;
  const theirs = "artwork-theirs" as Id<"artworks">;
  await repo.insertSavedWork(work("shared", { title: "Ours", artworkId: ours }));
  await repo.insertSavedWork(work("shared", { title: "Theirs", artworkId: theirs }), "account:reader");
  await repo.insertSavedWork(work("only-theirs", { title: "Theirs alone" }), "account:reader");
  const reader = { owner: "account:reader" };
  const mine = { owner: getLocalOwner() };

  const listed = await repo.listSavedWorks();
  expect(listed).toEqual(listed.map(() => expect.objectContaining(mine)));
  expect(await repo.listSavedWorks(reader.owner)).toEqual([
    expect.objectContaining(reader),
    expect.objectContaining(reader),
  ]);
  const unsynced = await repo.listUnsynced();
  expect(unsynced).toEqual(unsynced.map(() => expect.objectContaining(mine)));
  expect(await repo.selectSavedWork("shared")).toEqual([expect.objectContaining({ ...mine, title: "Ours" })]);
  expect(await repo.selectSavedWork("shared", reader.owner)).toEqual([
    expect.objectContaining({ ...reader, title: "Theirs" }),
  ]);
  expect(await repo.getSavedWork("only-theirs")).toBeUndefined();
  expect(await repo.selectSavedWorkIds(["shared", "only-theirs"], mine.owner)).toEqual([{ localId: "shared" }]);
  expect(await repo.listSavedArtworkIds(mine.owner)).toEqual([{ artworkId: ours }]);
});

it("records sync without touching the snapshot", async () => {
  await repo.markSynced([]);
  await repo.markSynced([
    {
      localId: "lilies",
      revision: 0,
      updatedAt: 5,
      updatedBy: "device" as never,
    },
  ]);
  expect(await repo.getSavedWork("lilies")).toMatchObject({
    syncedAt: 5,
    title: "Water Lilies",
    artist: "Claude Monet",
    institution: "Musée d'Orsay",
    deletedAt: null,
  });
  expect((await repo.getSavedWork("cotton"))?.syncedAt).toBeNull();
});
