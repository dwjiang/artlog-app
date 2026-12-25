import { ConvexError } from "convex/values";

import { insertSavedWork } from "@/db/repos/saved-works";
import { getSetting, setSetting } from "@/db/repos/settings";
import { flushCollectionMedia } from "@/lib/account/collection-sync";
import { captureOwner, subscribeOwner, switchOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import { publishClaimedWall } from "./claimed-wall";
import { createLocalWallRepository } from "./local-wall-repository";
import { createWallRepository } from "./wall-repository";
import type { LayoutInput, OwnerWall, WallTransport } from "./wall-transport";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/account/collection-sync", () => ({ flushCollectionMedia: jest.fn(async () => {}) }));

const layout = { x: 0, y: 0, width: 0.5, layer: 0, frame: "black" as const };
const emptyWall: OwnerWall = {
  scope: "scope-a",
  profileId: "profile-a" as never,
  revision: 1,
  color: "#CDD0CA",
  items: [],
};
const hungWall: OwnerWall = {
  ...emptyWall,
  items: [
    {
      itemId: "item-a" as never,
      placementId: "account-placement",
      saveLocalId: "account-save",
      layout,
      artwork: {
        title: "The Milkmaid",
        artist: "Johannes Vermeer",
        media: { kind: "placeholder", width: 1, height: 1 },
      },
    },
  ],
};
const guestWall = {
  color: "#6C2F2B",
  items: [
    { placementId: "kept-placement", saveLocalId: "kept", layout },
    { placementId: "deleted-placement", saveLocalId: "deleted", layout },
    { placementId: "deleted-photo-placement", saveLocalId: "kept", photoLocalId: "deleted-photo", layout },
  ],
};

function holdSync() {
  let started!: () => void;
  let finish!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  jest.mocked(flushCollectionMedia).mockImplementationOnce(() => {
    started();
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  return { running, finish: () => finish() };
}

let counter = 0;
async function guestSignsIn() {
  const owner = `account:claimed-${++counter}`;
  switchOwner(owner, "scope-a");
  await insertSavedWork({ localId: "kept", savedAt: 1, title: "Water Lilies", artist: "Claude Monet" }, owner);
  await setSetting(`wall:${owner}`, JSON.stringify(guestWall));
  return owner;
}
async function openWall(transport: WallTransport) {
  const repository = createWallRepository({
    transport,
    capture: () => ({ ...captureOwner(), token: "token" }),
    subscribeOwner,
    online: async () => true,
  });
  repository.connect();
  await repository.refresh();
  return repository;
}
async function signIn(serverWall: OwnerWall) {
  const owner = await guestSignsIn();
  const transport = {
    getMine: jest.fn().mockResolvedValue(serverWall),
    setLayout: jest.fn().mockResolvedValue({ ...serverWall, revision: 2, color: guestWall.color }),
  } satisfies WallTransport;
  return { owner, transport, repository: await openWall(transport) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  jest.clearAllMocks();
});

it("keeps an account wall that already has art and drops the guest one", async () => {
  const { owner, transport, repository } = await signIn(hungWall);
  await publishClaimedWall(repository);
  expect(transport.setLayout).not.toHaveBeenCalled();
  expect(repository.getSnapshot().acknowledged).toEqual(hungWall);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("publishes a stored guest wall whose artworks share a layer, which the server would refuse", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  await insertSavedWork({ localId: "second", savedAt: 2, title: "Haystacks", artist: "Claude Monet" }, owner);
  const second = { placementId: "second-placement", saveLocalId: "second", layout };
  await setSetting(`wall:${owner}`, JSON.stringify({ ...guestWall, items: [...guestWall.items, second] }));
  await publishClaimedWall(repository);
  const [{ items }]: [LayoutInput] = transport.setLayout.mock.lastCall;
  expect(items.map((item) => [item.saveLocalId, item.layout.layer])).toEqual([
    ["kept", 0],
    ["second", 1],
  ]);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("shows the claimed wall without locking it while the account's journal finishes syncing", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  const sync = holdSync();
  const publishing = publishClaimedWall(repository);
  await sync.running;
  expect(repository.getSnapshot()).toMatchObject({ pending: false, layoutDraft: { color: guestWall.color } });
  await repository.refresh();
  expect(transport.setLayout).not.toHaveBeenCalled();

  sync.finish();
  await publishing;
  expect(transport.setLayout).toHaveBeenCalledTimes(1);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("lets an edit during the sync replace the guest wall, even one that takes every piece down", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  const sync = holdSync();
  const publishing = publishClaimedWall(repository);
  await sync.running;
  repository.setLayoutDraft({ color: guestWall.color, items: [] });
  await repository.publishLayout();

  sync.finish();
  await publishing;
  expect(transport.setLayout).toHaveBeenCalledTimes(1);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();

  await repository.refresh();
  await publishClaimedWall(repository);
  expect(transport.setLayout).toHaveBeenCalledTimes(1);
});

it("keeps the guest wall until an edit made during the sync is saved", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  const sync = holdSync();
  const publishing = publishClaimedWall(repository);
  await sync.running;
  repository.setLayoutDraft({
    color: "#45524B",
    items: [{ placementId: "kept-placement", saveLocalId: "kept", layout }],
  });
  transport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  await expect(repository.publishLayout()).rejects.toThrow("Network request failed");

  sync.finish();
  await settle();
  expect(await getSetting(`wall:${owner}`)).toBe(JSON.stringify(guestWall));
  await repository.publishLayout();
  await publishing;
  expect(transport.setLayout).toHaveBeenCalledTimes(2);
  expect(transport.setLayout).toHaveBeenLastCalledWith(
    expect.objectContaining({ color: "#45524B" }),
    expect.anything(),
  );
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("claims the guest wall again on the next read after an edit made during the sync is discarded", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  const sync = holdSync();
  const publishing = publishClaimedWall(repository);
  await sync.running;
  repository.setLayoutDraft({ color: "#45524B", items: [] });
  transport.setLayout.mockRejectedValueOnce(new Error("Network request failed"));
  await expect(repository.publishLayout()).rejects.toThrow("Network request failed");
  sync.finish();
  await settle();
  repository.discardDrafts();
  await publishing;
  expect(await getSetting(`wall:${owner}`)).toBe(JSON.stringify(guestWall));

  await publishClaimedWall(repository);
  expect(transport.setLayout).toHaveBeenLastCalledWith(
    expect.objectContaining({ color: guestWall.color, items: [expect.objectContaining({ saveLocalId: "kept" })] }),
    expect.anything(),
  );
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("shows the claimed wall on every open wall screen while only the first one's publish lands", async () => {
  const { owner, transport, repository: first } = await signIn(emptyWall);
  let server = emptyWall;
  transport.getMine.mockImplementation(async () => server);
  transport.setLayout.mockImplementation(async (input: LayoutInput) => {
    if (input.revision !== server.revision) throw new ConvexError({ code: "conflict" });
    server = {
      ...server,
      revision: server.revision + 1,
      color: input.color,
      items: input.items.map((item) => ({
        ...item,
        itemId: item.placementId as never,
        artwork: hungWall.items[0].artwork,
      })),
    };
    return server;
  });
  const second = await openWall(transport);
  await Promise.all([publishClaimedWall(first), publishClaimedWall(second)]);
  for (const repository of [first, second]) {
    expect(repository.getSnapshot()).toMatchObject({
      pending: false,
      layoutDraft: null,
      acknowledged: { revision: 2, color: guestWall.color, items: [expect.objectContaining({ saveLocalId: "kept" })] },
    });
  }
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("claims a new account's guest wall without waiting for the previous account's claim to stop", async () => {
  const previous = await signIn(emptyWall);
  const sync = holdSync();
  const stale = publishClaimedWall(previous.repository);
  await sync.running;

  const owner = await guestSignsIn();
  await previous.repository.refresh();
  await publishClaimedWall(previous.repository);
  expect(previous.transport.setLayout).toHaveBeenCalledTimes(1);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();

  sync.finish();
  await stale;
  expect(previous.transport.setLayout).toHaveBeenCalledTimes(1);
  expect(await getSetting(`wall:${previous.owner}`)).toBe(JSON.stringify(guestWall));
});

it("keeps the guest wall for the next read when its screen closes during the sync", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  const sync = holdSync();
  const publishing = publishClaimedWall(repository);
  await sync.running;
  repository.dispose();
  sync.finish();
  await publishing;
  expect(transport.setLayout).not.toHaveBeenCalled();
  expect(await getSetting(`wall:${owner}`)).toBe(JSON.stringify(guestWall));
});

it("keeps the guest wall for the next read when publishing fails", async () => {
  const { owner, transport, repository } = await signIn(emptyWall);
  transport.setLayout.mockRejectedValueOnce(new Error("Server unavailable"));
  await publishClaimedWall(repository);
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "wall.claimed.publish", { data: undefined });
  jest.mocked(flushCollectionMedia).mockRejectedValueOnce(new Error("Photo upload failed with HTTP 500"));
  await publishClaimedWall(repository);
  expect(reportError).toHaveBeenLastCalledWith(expect.any(Error), "wall.claimed.publish", {
    data: { step: "flush_media" },
  });
  expect(repository.getSnapshot()).toMatchObject({ layoutDraft: null, pending: false, acknowledged: emptyWall });
  expect(await getSetting(`wall:${owner}`)).toBe(JSON.stringify(guestWall));

  await publishClaimedWall(repository);
  expect(transport.setLayout).toHaveBeenCalledTimes(2);
  expect(await getSetting(`wall:${owner}`)).toBeUndefined();
});

it("never publishes a signed-out owner's wall", async () => {
  switchOwner("device:claimed-guest", "guest-scope");
  await insertSavedWork({ localId: "kept", savedAt: 1, title: "Water Lilies", artist: "Claude Monet" });
  await setSetting("wall:device:claimed-guest", JSON.stringify(guestWall));
  const repository = createLocalWallRepository();
  repository.connect();
  await repository.refresh();
  const before = repository.getSnapshot();
  await publishClaimedWall(repository);
  expect(repository.getSnapshot()).toBe(before);
  expect(await getSetting("wall:device:claimed-guest")).toBe(JSON.stringify(guestWall));
});
