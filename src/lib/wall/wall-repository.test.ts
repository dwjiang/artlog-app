import { ConvexError } from "convex/values";

import { createWallRepository } from "./wall-repository";
import type { OwnerWall, WallTransport } from "./wall-transport";

const wall: OwnerWall = {
  scope: "account:a:1",
  profileId: "profile-a" as never,
  revision: 1,
  color: "#45524B",
  items: [
    {
      itemId: "item-a" as never,
      placementId: "save-a",
      saveLocalId: "save-a",
      layout: { x: 0, y: 0, width: 1, layer: 0, frame: "black" },
      artwork: {
        title: "Title",
        artist: "Artist",
        media: { kind: "placeholder", width: 1, height: 1 },
      },
    },
  ],
};
const draft = {
  color: "#123456",
  items: wall.items.map(({ placementId, saveLocalId, layout }) => ({
    placementId,
    saveLocalId,
    layout,
  })),
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture() {
  let version = 0;
  let owner = "account:a";
  let { scope } = wall;
  let changed = () => {};
  const transport = {
    getMine: jest.fn().mockResolvedValue(wall),
    setLayout: jest.fn().mockResolvedValue({ ...wall, revision: 2, color: draft.color }),
  } satisfies WallTransport;
  const online = jest.fn().mockResolvedValue(true);
  const repository = createWallRepository({
    transport,
    online,
    capture: () => {
      const captured = version;
      return {
        owner,
        scope,
        token: `token-${owner}`,
        isCurrent: () => captured === version,
      };
    },
    subscribeOwner: (listener) => {
      changed = listener;
      return () => {
        changed = () => {};
      };
    },
  });
  repository.connect();
  return {
    transport,
    online,
    repository,
    switch: () => {
      version++;
      owner = "account:b";
      scope = "account:b:2";
      changed();
    },
  };
}

it("updates acknowledged state only after the server replies", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  expect(repository.getSnapshot().acknowledged).toEqual(wall);
  const pending = deferred<OwnerWall>();
  transport.setLayout.mockReturnValueOnce(pending.promise);
  const publishing = repository.publishLayout();
  expect(repository.getSnapshot()).toMatchObject({
    pending: true,
    acknowledged: wall,
  });
  await Promise.resolve();
  pending.resolve({ ...wall, revision: 2 });
  await publishing;
  expect(repository.getSnapshot()).toMatchObject({
    pending: false,
    layoutDraft: null,
    acknowledged: { revision: 2 },
  });
  expect(transport.setLayout.mock.calls[0][0]).toEqual({
    ...draft,
    scope: wall.scope,
    revision: 1,
  });
  repository.dispose();
});

it("keeps the wall it shows when a read brings back the same one, and takes one that changed, if only its revision", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  transport.getMine.mockResolvedValueOnce(structuredClone(wall));
  await repository.refresh();
  expect(repository.getSnapshot().acknowledged).toBe(wall);
  const reframed = { ...wall, items: [{ ...wall.items[0], layout: { ...wall.items[0].layout, frame: "gilt" } }] };
  transport.getMine.mockResolvedValueOnce(reframed);
  await repository.refresh();
  expect(repository.getSnapshot().acknowledged).toBe(reframed);
  // The server refuses a save that names an older revision.
  transport.getMine.mockResolvedValueOnce({ ...reframed, revision: 5 });
  await repository.refresh();
  repository.setLayoutDraft(draft);
  await repository.publishLayout();
  expect(transport.setLayout).toHaveBeenCalledWith(expect.objectContaining({ revision: 5 }), expect.anything());
  repository.dispose();
});

it("preserves newer edits while an earlier draft is being acknowledged", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  const pending = deferred<OwnerWall>();
  transport.setLayout.mockReturnValueOnce(pending.promise);
  const publishing = repository.publishLayout();
  await Promise.resolve();
  repository.setLayoutDraft({ ...draft, color: "#654321" });
  pending.resolve(wall);
  await publishing;
  expect(repository.getSnapshot().layoutDraft?.color).toBe("#654321");
  repository.dispose();
});

it("leaves drafts in memory offline and never replays publication after reconnect", async () => {
  const { repository, transport, online } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  online.mockResolvedValue(false);
  await expect(repository.publishLayout()).rejects.toThrow("Connect");
  expect(transport.setLayout).not.toHaveBeenCalled();
  online.mockResolvedValue(true);
  await Promise.resolve();
  expect(transport.setLayout).not.toHaveBeenCalled();
  expect(repository.getSnapshot().layoutDraft).toEqual(draft);
  repository.dispose();
});

it("finishes a save whose screen closed, while other screens wait for it and take the saved wall", async () => {
  const closing = fixture();
  await closing.repository.refresh();
  closing.repository.setLayoutDraft(draft);
  const pending = deferred<OwnerWall>();
  closing.transport.setLayout.mockReturnValueOnce(pending.promise);
  const publishing = closing.repository.publishLayout();
  await Promise.resolve();
  await Promise.resolve();
  const { signal } = closing.transport.setLayout.mock.calls[0][1];
  closing.repository.dispose();
  expect(signal.aborted).toBe(false);

  const other = fixture();
  await other.repository.refresh();
  expect(other.repository.getSnapshot()).toMatchObject({ acknowledged: wall, pending: false, savingElsewhere: true });
  const older = deferred<OwnerWall>();
  other.transport.getMine.mockReturnValueOnce(older.promise);
  const reading = other.repository.refresh();
  const saved = { ...wall, revision: 2, color: draft.color };
  pending.resolve(saved);
  await publishing;
  older.resolve(wall);
  await reading;
  expect(other.repository.getSnapshot()).toMatchObject({ acknowledged: saved, savingElsewhere: false });
  other.repository.dispose();
});

it("keeps the draft of a save that failed after its screen closed, so it can be retried", async () => {
  const closing = fixture();
  const other = fixture();
  await closing.repository.refresh();
  closing.repository.setLayoutDraft(draft);
  closing.transport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  const publishing = closing.repository.publishLayout();
  closing.repository.dispose();
  await expect(publishing).rejects.toThrow("Network request failed");
  expect(other.repository.getSnapshot().savingElsewhere).toBe(false);

  await closing.repository.publishLayout();
  expect(closing.transport.setLayout).toHaveBeenLastCalledWith(
    { ...draft, scope: wall.scope, revision: 1 },
    expect.anything(),
  );
  expect(other.repository.getSnapshot()).toMatchObject({ acknowledged: { revision: 2 }, savingElsewhere: false });
  other.repository.dispose();
});

it.each([
  ["open", false],
  ["closed", true],
])("clears the wall and cancels a save when the account changes with its screen %s", async (_, closed) => {
  const f = fixture();
  await f.repository.refresh();
  f.repository.setLayoutDraft(draft);
  const pending = deferred<OwnerWall>();
  f.transport.setLayout.mockReturnValueOnce(pending.promise);
  const publishing = f.repository.publishLayout();
  await Promise.resolve();
  await Promise.resolve();
  const context = f.transport.setLayout.mock.calls[0][1];
  if (closed) f.repository.dispose();
  f.switch();
  expect(context.signal.aborted).toBe(true);
  pending.resolve(wall);
  await expect(publishing).rejects.toThrow("cancelled");
  expect(f.repository.getSnapshot()).toMatchObject({
    acknowledged: null,
    layoutDraft: null,
    pending: false,
  });
  f.repository.dispose();
});

it("keeps layout drafts after a conflict", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  transport.setLayout.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  await expect(repository.publishLayout()).rejects.toMatchObject({
    data: { code: "conflict" },
  });
  expect(repository.getSnapshot()).toMatchObject({ layoutDraft: draft });
  repository.dispose();
});

it("keeps a conflicted draft editable and retryable when the latest wall cannot be read", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  transport.setLayout.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  transport.getMine.mockRejectedValueOnce(new Error("Network request failed"));
  await expect(repository.publishLayout()).rejects.toThrow("Network request failed");
  expect(repository.getSnapshot()).toMatchObject({ acknowledged: wall, layoutDraft: draft, pending: false });

  repository.setLayoutDraft({ ...draft, color: "#654321" });
  transport.setLayout.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  transport.getMine.mockResolvedValueOnce({ ...wall, revision: 7 });
  await expect(repository.publishLayout()).rejects.toMatchObject({ data: { code: "conflict" } });
  await repository.publishLayout();
  expect(transport.setLayout.mock.calls.map(([input]) => input.revision)).toEqual([1, 1, 7]);
  expect(repository.getSnapshot()).toMatchObject({ layoutDraft: null, pending: false });
  repository.dispose();
});

it("ignores older reads and rejects reads from a switched account", async () => {
  const f = fixture();
  const first = deferred<OwnerWall>();
  f.transport.getMine.mockReturnValueOnce(first.promise);
  const older = f.repository.refresh();
  await Promise.resolve();
  await Promise.resolve();
  f.transport.getMine.mockResolvedValueOnce({ ...wall, revision: 5 });
  await f.repository.refresh();
  first.resolve(wall);
  await older;
  expect(f.repository.getSnapshot().acknowledged?.revision).toBe(5);
  const pending = deferred<OwnerWall>();
  f.transport.getMine.mockReturnValueOnce(pending.promise);
  const reading = f.repository.refresh();
  await Promise.resolve();
  await Promise.resolve();
  f.switch();
  pending.resolve(wall);
  await expect(reading).rejects.toThrow("cancelled");
  f.repository.dispose();
});

it("does not send a request if the account changes during connectivity checking", async () => {
  const f = fixture();
  await f.repository.refresh();
  f.repository.setLayoutDraft(draft);
  const online = deferred<boolean>();
  f.online.mockReturnValueOnce(online.promise);
  const publishing = f.repository.publishLayout();
  f.switch();
  online.resolve(true);
  await expect(publishing).rejects.toThrow("cancelled");
  expect(f.transport.setLayout).not.toHaveBeenCalled();
  f.repository.dispose();
});

it("keeps the draft’s original layout revision through background refreshes", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft(draft);
  transport.getMine.mockResolvedValueOnce({ ...wall, revision: 7 });
  await repository.refresh();
  await repository.publishLayout();
  expect(transport.setLayout.mock.calls[0][0].revision).toBe(1);
  repository.dispose();
});

it("accepts owner wall items as selections without sending owner response fields in layout writes", async () => {
  const { repository, transport } = fixture();
  await repository.refresh();
  repository.setLayoutDraft({ color: draft.color, items: wall.items });
  await repository.publishLayout();
  expect(transport.setLayout.mock.calls[0][0].items).toEqual(draft.items);
  repository.dispose();
});
