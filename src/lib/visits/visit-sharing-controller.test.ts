import { waitFor } from "@testing-library/react-native";
import { ConvexError } from "convex/values";

import { upsertFromRemote } from "@/db/repos/saved-works";
import { upsertVisitsFromRemote } from "@/db/repos/visits";
import { captureOwner, subscribeOwner, switchOwner } from "@/lib/account/owner-store";
import { onCollectionChange } from "@/lib/account/sync-events";
import { removeUnreferencedPhotos } from "@/lib/files/unreferenced-photos";
import { addBreadcrumb, reportError } from "@/lib/observability";
import { STARTER_WALLS } from "@/shared/wall/defaults";

import { createVisitSharingController } from "./visit-sharing-controller";
import type { ShareState, VisitSharingTransport } from "./visit-sharing-transport";

jest.mock("@/db/repos/saved-works", () => ({ upsertFromRemote: jest.fn(async () => []) }));
jest.mock("@/lib/files/unreferenced-photos", () => ({ removeUnreferencedPhotos: jest.fn(async () => {}) }));
jest.mock("@/db/repos/visits", () => ({ upsertVisitsFromRemote: jest.fn(async () => {}) }));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
const initial: ShareState = {
  audience: "public",
  status: "private",
  postId: null,
  removed: false,
  reflection: "",
  withoutReflection: false,
  saveLocalIds: [],
  revision: 0,
  companions: [],
};
const transport = {
  getState: jest.fn(),
  publish: jest.fn(),
} satisfies VisitSharingTransport;
const flush = jest.fn();
let controller: ReturnType<typeof createVisitSharingController>;
let ids: string[];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  jest.clearAllMocks();
  switchOwner("account:a", "scope-a");
  ids = Array.from({ length: 60 }, (_, i) => `save-${i}`);
  transport.getState.mockReset().mockResolvedValue(initial);
  transport.publish.mockReset().mockResolvedValue({
    ...initial,
    status: "active",
    postId: "post",
    revision: 1,
  });
  flush.mockResolvedValue(undefined);
  controller = createVisitSharingController({
    visitLocalId: "visit",
    saveLocalIds: () => ids,
    transport,
    flush,
    capture: () => ({ ...captureOwner(), token: "token" }),
    subscribeOwner,
  });
  controller.connect();
});
afterEach(() => controller.dispose());

it("selects at most 50 artworks, uses the saved public notes, and allows zero", async () => {
  transport.getState.mockResolvedValue({
    ...initial,
    reflection: "For friends",
  });
  await controller.load();
  expect(controller.getSnapshot().draft?.saveLocalIds).toHaveLength(50);
  expect(controller.getSnapshot().draft?.reflection).toBe("For friends");
  controller.edit({ saveLocalIds: [] });
  await controller.publish();
  expect(transport.publish).toHaveBeenCalledWith(
    {
      audience: "public",
      expectedAudience: "public",
      visitLocalId: "visit",
      saveLocalIds: [],
      reflection: "For friends",
      revision: 0,
      photoSelections: [],
      color: expect.stringMatching(/^#[0-9A-F]{6}$/),
      pattern: expect.any(String),
      companionIds: [],
    },
    expect.anything(),
  );
});

it("starts from the published companions and posts the friends picked, up to ten", async () => {
  const person = (profileId: string) =>
    ({
      profileId,
      name: profileId,
      username: profileId,
      avatar: "vermeer" as const,
      publishedWallCount: 0,
    }) as ShareState["companions"][number];
  transport.getState.mockResolvedValue({ ...initial, status: "active", postId: "post", companions: [person("maya")] });
  await controller.load();
  expect(controller.getSnapshot().draft?.companionIds).toEqual(["maya"]);

  controller.edit({ companionIds: Array.from({ length: 11 }, (_, index) => `friend-${index}`) as never });
  expect(controller.getSnapshot().draft?.companionIds).toEqual(["maya"]);
  controller.edit({ companionIds: ["maya", "jonah"] as never });
  await controller.publish();
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ companionIds: ["maya", "jonah"] }),
    expect.anything(),
  );
});

it("starts a first post on a starter wallpaper, keeps a posted visit's wallpaper, and posts the chosen one", async () => {
  await controller.load();
  expect(STARTER_WALLS).toContainEqual({
    color: controller.getSnapshot().draft?.color,
    pattern: controller.getSnapshot().draft?.pattern,
  });
  controller.dispose();
  transport.getState.mockResolvedValue({ ...initial, status: "active", postId: "post", revision: 2, color: "#4C5B6B" });
  controller.connect();
  await controller.load();
  expect(controller.getSnapshot().draft).toMatchObject({ color: "#4C5B6B", pattern: undefined });
  controller.edit({ color: "#6C2F2B", pattern: "dots" });
  await controller.publish();
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ color: "#6C2F2B", pattern: "dots" }),
    expect.anything(),
  );
});

it("flushes before every request and sends no request when sync fails", async () => {
  flush.mockRejectedValueOnce(new Error("offline"));
  expect(await controller.load()).toBe(false);
  expect(transport.getState).not.toHaveBeenCalled();
  const gate = deferred<void>();
  flush.mockReturnValueOnce(gate.promise);
  const load = controller.load();
  expect(transport.getState).not.toHaveBeenCalled();
  gate.resolve();
  await load;
  expect(transport.getState).toHaveBeenCalledTimes(1);
});

it("clears a failed load's error while its retry runs and after it succeeds", async () => {
  flush.mockRejectedValueOnce(new Error("offline"));
  await controller.load();
  expect(controller.getSnapshot().error).toBeDefined();
  const gate = deferred<void>();
  flush.mockReturnValueOnce(gate.promise);
  const retry = controller.load();
  expect(controller.getSnapshot()).toMatchObject({ busy: true, error: undefined });
  gate.resolve();
  expect(await retry).toBe(true);
  expect(controller.getSnapshot()).toMatchObject({ busy: false, error: undefined });
});

it("posts the notes as the visit last saved them", async () => {
  transport.getState.mockResolvedValueOnce({ ...initial, reflection: "Before" });
  await controller.load();
  transport.getState.mockResolvedValueOnce({ ...initial, reflection: "Edited on the share screen" });
  expect(await controller.publish("Edited on the share screen")).toBe("published");
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ reflection: "Edited on the share screen" }),
    expect.anything(),
  );
});

it("keeps an omitted journal note private through updates and retries unless explicitly included", async () => {
  transport.getState.mockResolvedValue({
    ...initial,
    status: "active",
    postId: "post",
    reflection: "Journal only",
    withoutReflection: true,
    revision: 1,
  });
  await controller.load();
  expect(controller.getSnapshot().draft?.withoutReflection).toBe(true);
  controller.edit({ color: "#45524B" });
  transport.publish.mockRejectedValueOnce(new Error("offline"));
  expect(await controller.publish()).toBe("unconfirmed");
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ withoutReflection: true, color: "#45524B" }),
    expect.anything(),
  );
  controller.edit({ withoutReflection: false });
  expect(await controller.publish()).toBe("published");
  expect(transport.publish).toHaveBeenLastCalledWith(
    expect.objectContaining({ withoutReflection: false, reflection: "Journal only" }),
    expect.anything(),
  );
});

it("honors a note exclusion made on another device while the share form was open", async () => {
  const post = { ...initial, postId: "post", status: "active", revision: 1, reflection: "Journal only" };
  transport.getState.mockResolvedValueOnce(post);
  await controller.load();
  controller.edit({ saveLocalIds: ["save-1"] });
  transport.getState.mockResolvedValueOnce({ ...post, revision: 2, withoutReflection: true });
  expect(await controller.publish()).toBe("published");
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 2, withoutReflection: true, saveLocalIds: ["save-1"] }),
    expect.anything(),
  );
});

it.each([
  { revision: 2, reflection: "A new private note" },
  { revision: 2, reflection: "Original" },
  { revision: 1, reflection: "A new private note" },
])("asks again when an inclusion goes stale at $revision with $reflection", async (change) => {
  const post = {
    ...initial,
    postId: "post",
    status: "active",
    revision: 1,
    reflection: "Original",
    withoutReflection: true,
  };
  transport.getState.mockResolvedValueOnce(post).mockResolvedValue({ ...post, ...change });
  await controller.load();
  controller.edit({ withoutReflection: false, color: "#45524B" });
  expect(await controller.publish()).toBe("failed");
  expect(transport.publish).not.toHaveBeenCalled();
  expect(controller.getSnapshot().draft).toMatchObject({ ...change, withoutReflection: true, color: "#45524B" });
  expect(controller.getSnapshot().error).toMatch(/note/i);
  controller.edit({ withoutReflection: false });
  expect(await controller.publish()).toBe("published");
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ ...change, withoutReflection: false }),
    expect.anything(),
  );
});

it("keeps an explicit inclusion for the author's own saved edit", async () => {
  const post = {
    ...initial,
    postId: "post",
    status: "active",
    revision: 1,
    reflection: "Original",
    withoutReflection: true,
  };
  transport.getState.mockResolvedValueOnce(post).mockResolvedValueOnce({ ...post, reflection: "Edited here" });
  await controller.load();
  controller.edit({ withoutReflection: false });
  expect(await controller.publish("Edited here")).toBe("published");
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ reflection: "Edited here", withoutReflection: false }),
    expect.anything(),
  );
});

it("preserves selection and reflection on network failure", async () => {
  transport.getState.mockResolvedValue({ ...initial, reflection: "My draft" });
  await controller.load();
  controller.edit({ saveLocalIds: ["save-2"] });
  transport.publish.mockRejectedValueOnce(new Error("Network request failed"));
  expect(await controller.publish()).toBe("unconfirmed");
  expect(controller.getSnapshot()).toMatchObject({
    draft: { saveLocalIds: ["save-2"], reflection: "My draft" },
  });
});

it("keeps the selected artworks and requires review of a changed note after a conflict", async () => {
  transport.getState.mockResolvedValue({ ...initial, reflection: "Keep this" });
  await controller.load();
  controller.edit({ saveLocalIds: [] });
  transport.publish.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  expect(await controller.publish()).toBe("failed");
  expect(controller.getSnapshot().conflict).toBe(true);
  transport.getState.mockResolvedValue({ ...initial, revision: 7, reflection: "Other device" });
  expect(await controller.publish()).toBe("failed");
  expect(controller.getSnapshot().draft?.withoutReflection).toBe(true);
  controller.edit({ withoutReflection: false });
  expect(await controller.publish()).toBe("published");
  expect(controller.getSnapshot().conflict).toBe(false);
  expect(transport.publish).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 7, reflection: "Other device", saveLocalIds: [] }),
    expect.anything(),
  );
});

it("drops the conflict prompt when a later attempt fails for another reason", async () => {
  await controller.load();
  transport.publish.mockRejectedValueOnce(new ConvexError({ code: "conflict" }));
  await controller.publish();
  expect(controller.getSnapshot().conflict).toBe(true);
  transport.getState.mockRejectedValueOnce(new Error("Network request failed"));
  expect(await controller.load()).toBe(false);
  expect(controller.getSnapshot()).toMatchObject({
    conflict: false,
    profileRequired: false,
    error: "The request did not finish. Your draft is kept. Check your connection and try again.",
  });
});

it("keeps asking for a profile while a retry runs and replaces the prompt with the retry's own failure", async () => {
  transport.getState.mockRejectedValueOnce(new ConvexError({ code: "profile_required" }));
  await controller.load();
  expect(controller.getSnapshot().profileRequired).toBe(true);
  const gate = deferred<void>();
  flush.mockReturnValueOnce(gate.promise);
  const retry = controller.load();
  expect(controller.getSnapshot()).toMatchObject({ busy: true, profileRequired: true, error: undefined });
  transport.getState.mockRejectedValueOnce(new Error("Network request failed"));
  gate.resolve();
  expect(await retry).toBe(false);
  expect(controller.getSnapshot()).toMatchObject({ profileRequired: false, error: expect.any(String) });
});

it("replaces a load in flight so the newer read wins, but never cuts a publish short", async () => {
  const stale = deferred<ShareState>();
  transport.getState.mockReturnValueOnce(stale.promise);
  const first = controller.load();
  await waitFor(() => expect(transport.getState).toHaveBeenCalledTimes(1));
  transport.getState.mockResolvedValue({ ...initial, audience: "friends", revision: 2 });
  expect(await controller.load()).toBe(true);
  stale.resolve({ ...initial, audience: "public", revision: 1 });
  expect(await first).toBe(false);
  expect(controller.getSnapshot()).toMatchObject({ busy: false, acknowledged: { audience: "friends", revision: 2 } });
  expect(reportError).not.toHaveBeenCalled();

  const posting = deferred<ShareState>();
  transport.publish.mockReturnValueOnce(posting.promise);
  const publish = controller.publish();
  await waitFor(() => expect(transport.publish).toHaveBeenCalled());
  expect(await controller.load()).toBe(false);
  expect(transport.getState).toHaveBeenCalledTimes(3);
  posting.resolve({ ...initial, status: "active", postId: "post", revision: 3 });
  expect(await publish).toBe("published");
});

it("reports whether an edit was applied", async () => {
  expect(controller.edit({ audience: "friends" })).toBe(false);
  await controller.load();
  expect(controller.edit({ audience: "friends" })).toBe(true);
  expect(controller.edit({ saveLocalIds: ["foreign-save"] })).toBe(false);
  const gate = deferred<void>();
  flush.mockReturnValueOnce(gate.promise);
  const load = controller.load();
  expect(controller.edit({ audience: "private" })).toBe(false);
  expect(controller.getSnapshot().draft?.audience).toBe("friends");
  gate.resolve();
  await load;
});

it("aborts and clears private state on account changes and discards a late mutation acknowledgement", async () => {
  await controller.load();
  const gate = deferred<ShareState>();
  transport.publish.mockReturnValueOnce(gate.promise);
  const publish = controller.publish();
  await waitFor(() => expect(transport.publish).toHaveBeenCalled());
  const { signal } = transport.publish.mock.calls[0][1];
  switchOwner("account:b", "scope-b");
  expect(signal.aborted).toBe(true);
  gate.resolve({ ...initial, status: "active", revision: 1 });
  expect(await publish).toBe("unconfirmed");
  expect(controller.getSnapshot()).toMatchObject({
    acknowledged: null,
    draft: null,
    busy: false,
  });
  expect(reportError).not.toHaveBeenCalled();
});

it("ignores artworks that are not part of the visit", async () => {
  await controller.load();
  controller.edit({ saveLocalIds: ["foreign-save"] });
  expect(controller.getSnapshot().draft?.saveLocalIds).not.toContain("foreign-save");
});

it("loads an existing share for editing and waits for an acknowledged publish", async () => {
  transport.getState.mockResolvedValue({
    ...initial,
    postId: "post",
    status: "active",
    saveLocalIds: ["save-1"],
    reflection: "Already shared",
    revision: 3,
  });
  await controller.load();
  expect(controller.getSnapshot().draft).toMatchObject({
    saveLocalIds: ["save-1"],
    reflection: "Already shared",
    revision: 3,
  });
  const gate = deferred<ShareState>();
  transport.publish.mockReturnValueOnce(gate.promise);
  const request = controller.publish();
  await waitFor(() => expect(transport.publish).toHaveBeenCalled());
  expect(controller.getSnapshot().acknowledged?.revision).toBe(3);
  gate.resolve({
    ...initial,
    postId: "post",
    status: "active",
    saveLocalIds: ["save-1"],
    reflection: "Already shared",
    revision: 4,
  });
  await request;
  expect(controller.getSnapshot().acknowledged?.revision).toBe(4);
});

it("surfaces profile requirements and refuses anonymous sharing", async () => {
  transport.getState.mockRejectedValueOnce(new ConvexError({ code: "profile_required" }));
  await controller.load();
  expect(controller.getSnapshot().profileRequired).toBe(true);
  switchOwner("device:guest", "guest");
  await controller.load();
  expect(transport.getState).toHaveBeenCalledTimes(1);
});

it("starts from the visit's audience and posts the one chosen", async () => {
  await controller.load();
  expect(controller.getSnapshot().draft?.audience).toBe("public");
  controller.edit({ audience: "friends" });
  const updatedVisit = { localId: "visit", visibility: "friends" };
  transport.publish.mockResolvedValueOnce({ ...initial, audience: "friends", updatedVisit });
  await controller.publish();
  expect(transport.publish).toHaveBeenCalledWith(
    expect.objectContaining({ audience: "friends", expectedAudience: "public" }),
    expect.anything(),
  );
  expect(upsertVisitsFromRemote).toHaveBeenCalledWith([updatedVisit], "account:a");
});

it("posts the frames picked for shared artworks and keeps them with the saved artworks", async () => {
  await controller.load();
  expect(controller.getSnapshot().draft?.frames).toBeUndefined();
  const frames = [
    { saveLocalId: "save-0", expectedFrame: "white" as const, frame: "carved-leaf" as const },
    { saveLocalId: "save-1", expectedFrame: "black" as const, frame: "mat" as const },
  ];
  controller.edit({ frames });
  // An artwork left out of the post takes its frame with it.
  controller.edit({ saveLocalIds: ["save-0", "save-2"] });
  const updatedSaves = [{ localId: "save-0", frame: "carved-leaf" }];
  transport.publish.mockResolvedValueOnce({ ...initial, updatedSaves });
  jest.mocked(upsertFromRemote).mockResolvedValueOnce(["old-crop.jpg"]);
  expect(await controller.publish(undefined, ["save-0", "save-2"])).toBe("published");
  expect(transport.publish).toHaveBeenCalledWith(expect.objectContaining({ frames: [frames[0]] }), expect.anything());
  expect(upsertFromRemote).toHaveBeenCalledWith(updatedSaves, "account:a");
  expect(removeUnreferencedPhotos).toHaveBeenCalledWith(["old-crop.jpg"]);
  // The frames now belong to the artworks, so the next update doesn't send them again.
  expect(controller.getSnapshot().draft?.frames).toBeUndefined();
});

it("does not reframe the wall for an artwork whose lead photo no longer shows the crop", async () => {
  await controller.load();
  const keep = { saveLocalId: "save-1", expectedFrame: "black" as const, frame: "mat" as const };
  controller.edit({
    frames: [{ saveLocalId: "save-0", expectedFrame: "white" as const, frame: "black" }, keep],
    photoSelections: [{ saveLocalId: "save-0", photoLocalIds: ["full", "detail"] }],
  });
  controller.edit({ photoSelections: [{ saveLocalId: "save-0", photoLocalIds: ["detail"] }] });
  await controller.publish(undefined, ["save-1"]);
  expect(transport.publish).toHaveBeenCalledWith(expect.objectContaining({ frames: [keep] }), expect.anything());
});

it.each([
  ["crop_changed", "photo changed"],
  ["frame_changed", "frame changed"],
])("refreshes after %s and drops only the stale frame before a retry", async (reason, message) => {
  await controller.load();
  const keep = { saveLocalId: "save-1", expectedFrame: "black" as const, frame: "mat" as const };
  controller.edit({ frames: [{ saveLocalId: "save-0", expectedFrame: "white" as const, frame: "oak" }, keep] });
  const sync = jest.fn();
  const unsubscribe = onCollectionChange(sync);
  transport.publish.mockRejectedValueOnce(new ConvexError({ code: "conflict", reason, saveLocalId: "save-0" }));
  const result = await controller.publish(undefined, ["save-0", "save-1"]);
  unsubscribe();
  expect(result).toBe("failed");
  expect(sync).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toMatchObject({
    error: expect.stringContaining(message),
    draft: { frames: [keep] },
  });
  expect(await controller.publish(undefined, ["save-0", "save-1"])).toBe("published");
  expect(transport.publish).toHaveBeenLastCalledWith(expect.objectContaining({ frames: [keep] }), expect.anything());
});

it("keeps an oversized frame draft and explains how to reduce it", async () => {
  await controller.load();
  const frames = [{ saveLocalId: "save-0", expectedFrame: "white" as const, frame: "oak" as const }];
  controller.edit({ frames });
  transport.publish.mockRejectedValueOnce(new ConvexError({ code: "batch_too_large" }));
  expect(await controller.publish(undefined, ["save-0"])).toBe("failed");
  expect(controller.getSnapshot()).toMatchObject({
    draft: { frames },
    error: expect.stringContaining("fewer artworks"),
  });
  expect(reportError).not.toHaveBeenCalled();
});

it("keeps a successful post when this phone can't store its frames", async () => {
  const failure = new Error("Storage unavailable");
  jest.mocked(upsertFromRemote).mockRejectedValueOnce(failure);
  await controller.load();
  transport.publish.mockResolvedValueOnce({ ...initial, updatedSaves: [{ localId: "save-0" }] });
  expect(await controller.publish()).toBe("published");
  expect(reportError).toHaveBeenCalledWith(failure, "visit.publish.frames");
});

it("does not replace a freshly narrowed audience without warning", async () => {
  await controller.load();
  transport.getState.mockResolvedValueOnce({ ...initial, audience: "private" });
  expect(await controller.publish()).toBe("failed");
  expect(controller.getSnapshot().conflict).toBe(true);
  expect(transport.publish).not.toHaveBeenCalled();
});

it("keeps a successful post when caching its new visibility fails", async () => {
  const failure = new Error("Storage unavailable");
  jest.mocked(upsertVisitsFromRemote).mockRejectedValueOnce(failure);
  await controller.load();
  controller.edit({ audience: "friends" });
  transport.publish.mockResolvedValueOnce({ ...initial, audience: "friends", updatedVisit: { visibility: "friends" } });
  expect(await controller.publish()).toBe("published");
  expect(controller.getSnapshot().acknowledged?.audience).toBe("friends");
  expect(reportError).toHaveBeenCalledWith(failure, "visit.publish.visibility");
});

it("seeds the requested audience without publishing and preserves subsequent edits and the published audience", async () => {
  controller.dispose();
  transport.getState.mockResolvedValue({ ...initial, audience: "private" });
  controller = createVisitSharingController({
    visitLocalId: "visit",
    initialAudience: "friends",
    saveLocalIds: () => ids,
    transport,
    flush,
    capture: () => ({ ...captureOwner(), token: "token" }),
    subscribeOwner,
  });
  controller.connect();
  await controller.load();
  expect(controller.getSnapshot().draft?.audience).toBe("friends");
  expect(controller.getSnapshot().acknowledged?.audience).toBe("private");
  expect(transport.publish).not.toHaveBeenCalled();
  controller.edit({ audience: "private" });
  await controller.load();
  expect(controller.getSnapshot().draft?.audience).toBe("private");
  transport.publish.mockResolvedValue({ ...initial, audience: "private", revision: 1 });
  await controller.publish();
  expect(transport.publish).toHaveBeenCalledWith(expect.objectContaining({ audience: "private" }), expect.anything());
  expect(controller.getSnapshot().draft?.audience).toBe("private");
});

it("reports publication failures without attaching the selected artwork or reflection", async () => {
  await controller.load();
  const error = new Error("Unexpected server failure");
  transport.publish.mockRejectedValueOnce(error);
  expect(await controller.publish()).toBe("unconfirmed");
  expect(reportError).toHaveBeenCalledWith(error, "visit.sharing.publish", {
    data: { step: "request", timed_out: false, elapsed_ms: expect.any(Number), save_count: 60 },
  });
  expect(controller.getSnapshot().draft).not.toBeNull();
  expect(addBreadcrumb).toHaveBeenCalledWith("visit.sharing.publish.started");
  expect(addBreadcrumb).not.toHaveBeenCalledWith("visit.sharing.publish.completed");
});

it("tells a post that never left the phone from one cut off after it was sent", async () => {
  await controller.load();
  flush.mockRejectedValueOnce(new Error("offline"));
  expect(await controller.publish()).toBe("failed");
  expect(transport.publish).not.toHaveBeenCalled();
  jest.useFakeTimers();
  try {
    transport.publish.mockImplementationOnce(() => new Promise(() => {}));
    const pending = controller.publish();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBe("unconfirmed");
  } finally {
    jest.useRealTimers();
  }
});

it("reports a timed-out load and releases the busy state for retry", async () => {
  jest.useFakeTimers();
  try {
    transport.getState.mockImplementationOnce(() => new Promise(() => {}));
    const pending = controller.load();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBe(false);
    expect(controller.getSnapshot().busy).toBe(false);
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Visit sharing timed out" }),
      "visit.sharing.load",
      { data: { step: "request", timed_out: true, elapsed_ms: 30_000, save_count: 60 } },
    );
  } finally {
    jest.useRealTimers();
  }
});
