import { act, render } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import { AppState, Platform, type AppStateStatus } from "react-native";

import { SyncUnavailableError } from "@/lib/network-error";

import {
  CollectionSync,
  flushCollectionMedia,
  flushJournal,
  pauseCollectionSync,
  resumeCollectionSync,
} from "./collection-sync";
import { captureOwner, getLocalOwner, switchOwner } from "./owner-store";
import { requestCollectionSync } from "./sync-events";

const mockAvailableDiskSpace = jest.fn();
jest.mock("expo-file-system", () => ({
  Paths: {
    get availableDiskSpace() {
      return mockAvailableDiskSpace();
    },
  },
}));

const mockRecognition = jest.fn();
const mockAlbums = jest.fn();
const mockGetSavedWork = jest.fn();
const mockSelectPhotos = jest.fn();
const mockUploadPhoto = jest.fn();
jest.mock("./photo-transfer", () => ({
  uploadCollectionPhoto: (...args: unknown[]) => mockUploadPhoto(...args),
  downloadCollectionPhoto: jest.fn(),
  removePhotoFile: jest.fn(),
}));
jest.mock("./recognition-sync", () => ({ syncSavedRecognition: (...args: unknown[]) => mockRecognition(...args) }));
jest.mock("./album-sync", () => ({ syncArtworkAlbums: (...args: unknown[]) => mockAlbums(...args) }));

const mockSync = jest.fn();
const mockPhotos = jest.fn();
const mockClaim = jest.fn();
const mockReportError = jest.fn();
const mockSetSetting = jest.fn();
let mockToken = "token";
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => mockToken }));
jest.mock("./photo-sync", () => ({
  syncCollectionPhotos: (...args: unknown[]) => mockPhotos(...args),
}));
const mockRestore = jest.fn();
jest.mock("./photo-restore", () => ({ restorePhotos: (...args: unknown[]) => mockRestore(...args) }));
let mockAccount: { scope: string; accountId: string | null };
let mockNetwork: (state: { isConnected: boolean }) => void;
let mockForeground: (state: AppStateStatus) => void;
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("convex/react", () => ({
  useQuery: (fn: unknown) =>
    jest.requireActual("convex/server").getFunctionName(fn) === "devices:me" ? { deviceId: "a" } : mockAccount,
}));
jest.mock("expo-network", () => ({
  addNetworkStateListener: (callback: typeof mockNetwork) => {
    mockNetwork = callback;
    return { remove: jest.fn() };
  },
}));
jest.mock("@/lib/convex-client", () => ({
  convex: { mutation: (...args: unknown[]) => mockClaim(...args) },
}));
let mockPending = false;
let mockJournalPending = false;
jest.mock("@/db/repos/artwork-album", () => ({
  albumMediaPending: (...args: unknown[]) => mockAlbumPending(...args),
  selectArtworkPhotos: (...args: unknown[]) => ({ all: () => mockSelectPhotos(...args) }),
}));
const mockAlbumPending = jest.fn((..._args: unknown[]) => mockPending);
jest.mock("@/db/repos/saved-works", () => ({
  getSavedWork: (...args: unknown[]) => mockGetSavedWork(...args),
  listUnsynced: async () => (mockJournalPending ? [{}] : []),
}));
jest.mock("@/db/repos/settings", () => ({
  setSetting: (...args: unknown[]) => mockSetSetting(...args),
}));
jest.mock("@/db/repos/visits", () => ({ listUnsyncedVisits: () => [] }));
const mockClaimLocal = jest.fn();
jest.mock("@/db/repos/journal-claim", () => ({
  claimLocalJournal: (...args: unknown[]) => mockClaimLocal(...args),
}));
jest.mock("./sync", () => ({
  syncJournal: (...args: unknown[]) => mockSync(...args),
}));
jest.mock("@/lib/observability", () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

beforeEach(() => {
  jest.useFakeTimers();
  mockAvailableDiskSpace.mockReset();
  mockSync.mockReset().mockResolvedValue(undefined);
  mockRecognition.mockReset().mockResolvedValue(undefined);
  mockAlbums.mockReset().mockResolvedValue(undefined);
  mockPhotos.mockReset().mockResolvedValue(undefined);
  mockRestore.mockReset().mockResolvedValue(undefined);
  mockClaim.mockReset().mockResolvedValue({ claimId: null, complete: true });
  mockClaimLocal.mockReset().mockResolvedValue(undefined);
  mockReportError.mockReset();
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockAccount = { scope: "account:a,b", accountId: "account" };
  mockToken = "token";
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    mockForeground = listener;
    return { remove: jest.fn() };
  });
  resumeCollectionSync();
});
afterEach(() => {
  pauseCollectionSync();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
const tick = async () => {
  await act(() => jest.advanceTimersByTimeAsync(500));
};

it("syncs on launch, local changes, foreground and reconnect", async () => {
  await render(<CollectionSync />);
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(1);
  requestCollectionSync();
  await tick();
  mockForeground("active");
  await tick();
  mockNetwork({ isConnected: true });
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(4);
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(4);
});

it("keeps syncing notes while a photo transfer runs and retries a failed transfer on its own", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  let finishTransfer!: () => void;
  mockPhotos.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishTransfer = resolve;
      }),
  );
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(1);
  requestCollectionSync();
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(2);
  expect(mockPhotos).toHaveBeenCalledTimes(1);
  mockPhotos.mockRejectedValueOnce(new Error("offline"));
  await act(async () => finishTransfer());
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(2);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(mockPhotos).toHaveBeenCalledTimes(3);
  expect(mockSync).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "transfers crops after an album failure and retains retries (crop failure: %s)",
  async (cropFails) => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("Photo download failed with HTTP 404");
    const cropFailure = new Error("Crop download failed with HTTP 500");
    mockAlbums.mockRejectedValueOnce(failure);
    if (cropFails) mockPhotos.mockRejectedValueOnce(cropFailure);

    await render(<CollectionSync />);
    await tick();
    await tick();

    expect(mockPhotos).toHaveBeenCalledTimes(1);
    expect(mockReportError.mock.calls).toEqual(
      cropFails
        ? [
            [failure, "sync.photos", { data: { stage: "albums" }, alwaysReport: ["album_full"] }],
            [cropFailure, "sync.photos", { data: { stage: "photos", failures: 1 }, alwaysReport: ["album_full"] }],
          ]
        : [[failure, "sync.photos", { data: { stage: "albums", failures: 1 }, alwaysReport: ["album_full"] }]],
    );
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(mockAlbums).toHaveBeenCalledTimes(2);
    expect(mockPhotos).toHaveBeenCalledTimes(2);
  },
);

it.each([
  [false, 0, "under-10-mib"],
  [true, 12 * 1024 * 1024, "10-to-99-mib"],
  [true, "throws", "unavailable"],
])(
  "reports bounded storage for album SQLite open failures (crop failure: %s, space: %s)",
  async (cropFails, space, bucket) => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockAvailableDiskSpace.mockImplementation(() => {
      if (space === "throws") throw new Error("private diagnostic failure");
      return space;
    });
    const nativeError = Object.assign(new Error("Error code 14: unable to open database file"), {
      code: "ERR_INTERNAL_SQLITE_ERROR",
    });
    const failure = new Error("private query and parameters", { cause: nativeError });
    mockAlbums.mockRejectedValueOnce(failure);
    if (cropFails) mockPhotos.mockRejectedValueOnce(new Error("crop failure"));
    await render(<CollectionSync />);
    await tick();
    await tick();
    const albumReport = mockReportError.mock.calls.find(([error]) => error === failure);
    expect(albumReport).toEqual([
      failure,
      "sync.photos",
      cropFails
        ? { data: { stage: "albums", freeStorage: bucket }, alwaysReport: ["album_full"] }
        : { data: { stage: "albums", failures: 1, freeStorage: bucket }, alwaysReport: ["album_full"] },
    ]);
    expect(mockAvailableDiskSpace).toHaveBeenCalledTimes(1);
    expect(mockPhotos).toHaveBeenCalledTimes(1);
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(mockAlbums).toHaveBeenCalledTimes(2);
    expect(mockPhotos).toHaveBeenCalledTimes(2);
  },
);

it("probes storage for matching album SQLite failures on non-iOS platforms", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockAvailableDiskSpace.mockReturnValue(0);
  const failure = Object.assign(new Error("Error code 14: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });
  mockAlbums.mockRejectedValueOnce(failure);
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockAvailableDiskSpace).toHaveBeenCalledTimes(1);
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.photos", {
    data: { stage: "albums", failures: 1, freeStorage: "under-10-mib" },
    alwaysReport: ["album_full"],
  });
  expect(mockPhotos).toHaveBeenCalledTimes(1);
});

it("does not probe storage for album failures with another error code", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const failure = Object.assign(new Error("Error code 14: unable to open database file"), { code: "OTHER" });
  mockAlbums.mockRejectedValueOnce(failure);
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.photos", {
    data: { stage: "albums", failures: 1 },
    alwaysReport: ["album_full"],
  });
  expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
});

it("does not start crop transfers after the album request outlives its owner scope", async () => {
  let failAlbum!: (error: Error) => void;
  mockAlbums.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        failAlbum = reject;
      }),
  );
  await render(<CollectionSync />);
  await tick();
  await tick();

  pauseCollectionSync();
  await act(async () => failAlbum(new Error("Photo download failed")));

  expect(mockPhotos).not.toHaveBeenCalled();
});

it.each(["Network request failed", "Photo upload failed with HTTP 429"])(
  "defers crop backups after %s until the transfer queue retries",
  async (message) => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockAlbums.mockRejectedValueOnce(new Error(message));
    await render(<CollectionSync />);
    await tick();
    await tick();
    expect(mockAlbums).toHaveBeenCalledTimes(1);
    expect(mockPhotos).not.toHaveBeenCalled();
    await act(() => jest.advanceTimersByTimeAsync(29_000));
    expect(mockAlbums).toHaveBeenCalledTimes(1);
    expect(mockPhotos).not.toHaveBeenCalled();
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(mockAlbums).toHaveBeenCalledTimes(2);
    expect(mockPhotos).toHaveBeenCalledTimes(1);
  },
);

it("doubles a failing transfer's wait up to 15 minutes, ignores local changes meanwhile, and retries on reconnect", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  await tick();
  mockPending = false;
  mockJournalPending = true;
  mockPhotos.mockRejectedValue(new Error("Photo upload failed with HTTP 500"));
  mockRestore.mockRejectedValue(new Error("Unable to download a file: response has status 503"));
  let attempts = mockPhotos.mock.calls.length;
  // Retries scheduled from a timer can land a millisecond late, so those checks pass a wider window.
  const expectRetryAfter = async (wait: number, window = 1) => {
    await act(() => jest.advanceTimersByTimeAsync(wait - window));
    expect(mockPhotos).toHaveBeenCalledTimes(attempts);
    await act(() => jest.advanceTimersByTimeAsync(window));
    expect(mockPhotos).toHaveBeenCalledTimes(++attempts);
  };
  await flushCollectionMedia();
  expect(mockPhotos).toHaveBeenCalledTimes(++attempts);
  await expectRetryAfter(30_000);
  requestCollectionSync();
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(3);
  await expectRetryAfter(60_000 - 500);
  for (const wait of [120_000, 240_000, 480_000, 900_000]) await expectRetryAfter(wait);
  await expectRetryAfter(900_000);
  const restores = mockRestore.mock.calls.length;
  mockNetwork({ isConnected: true });
  await tick();
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(++attempts);
  expect(mockRestore).toHaveBeenCalledTimes(restores + 1);
  mockPhotos.mockResolvedValue(undefined);
  await expectRetryAfter(900_000, 1_000);
  mockPhotos.mockRejectedValueOnce(new Error("Photo upload failed with HTTP 500"));
  requestCollectionSync();
  await tick();
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(++attempts);
  await expectRetryAfter(30_000, 1_000);
});

it("retries when the server's rate limit allows it, and reports only a queue that gets nothing through", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  await tick();
  const limited = (retryAfter: number) => new ConvexError({ code: "rate_limited", name: "sync", retryAfter });
  mockAlbums.mockRejectedValue(limited(12_000));
  requestCollectionSync();
  await tick();
  await tick();
  let attempts = mockAlbums.mock.calls.length;
  const expectRefusals = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await act(() => jest.advanceTimersByTimeAsync(11_000));
      expect(mockAlbums).toHaveBeenCalledTimes(attempts);
      await act(() => jest.advanceTimersByTimeAsync(1_000));
      expect(mockAlbums).toHaveBeenCalledTimes(++attempts);
    }
  };
  mockAlbums.mockImplementation(async (...args: unknown[]) => {
    (args[3] as () => void)();
    throw limited(12_000);
  });
  await expectRefusals(12);
  expect(mockReportError).not.toHaveBeenCalled();
  mockAlbums.mockReset().mockRejectedValue(limited(12_000));
  attempts = 0;
  await expectRefusals(12);
  expect(mockReportError.mock.calls).toEqual([
    [expect.any(Error), "sync.photos.stuck", expect.objectContaining({ level: "warning" })],
  ]);
  // A call that frees up at once would be the only one, so the wait lets a few accumulate.
  mockAlbums.mockRejectedValue(limited(200));
  await act(() => jest.advanceTimersByTimeAsync(12_000));
  attempts = mockAlbums.mock.calls.length;
  await act(() => jest.advanceTimersByTimeAsync(9_000));
  expect(mockAlbums).toHaveBeenCalledTimes(attempts);
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(mockAlbums).toHaveBeenCalledTimes(++attempts);

  mockAlbums.mockRejectedValue(new ConvexError({ code: "claim_required" }));
  await act(() => jest.advanceTimersByTimeAsync(10_000));
  attempts = mockAlbums.mock.calls.length;
  await act(() => jest.advanceTimersByTimeAsync(29_000));
  expect(mockAlbums).toHaveBeenCalledTimes(attempts);
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(mockAlbums).toHaveBeenCalledTimes(attempts + 1);
});

it("backs up new photos and lets a visit post while a large collection is still downloading", async () => {
  let finish!: () => void;
  mockRestore.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockRestore).toHaveBeenCalledTimes(1);
  const uploads = mockPhotos.mock.calls.length;
  requestCollectionSync();
  await tick();
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(uploads + 1);
  mockJournalPending = true;
  await expect(flushCollectionMedia()).resolves.toBeUndefined();
  expect(mockPhotos).toHaveBeenCalledTimes(uploads + 2);
  // Rows that arrived meanwhile get one more pass once the running one ends, never a second one beside it.
  expect(mockRestore).toHaveBeenCalledTimes(1);
  finish();
  await tick();
  expect(mockRestore).toHaveBeenCalledTimes(2);
  finish();
});

it("asks again every 30 seconds while a failing server still sends some pictures, and less often once it sends none", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const failure = new Error("Unable to download a file: response has status 429");
  mockRestore.mockImplementation(async (...args: unknown[]) => {
    (args[3] as () => void)();
    throw failure;
  });
  await render(<CollectionSync />);
  await tick();
  await tick();
  let attempts = mockRestore.mock.calls.length;
  const expectRetryAfter = async (wait: number) => {
    await act(() => jest.advanceTimersByTimeAsync(wait - 1_000));
    expect(mockRestore).toHaveBeenCalledTimes(attempts);
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(mockRestore).toHaveBeenCalledTimes(++attempts);
  };
  for (let run = 0; run < 12; run++) await expectRetryAfter(30_000);
  expect(mockReportError).not.toHaveBeenCalledWith(expect.anything(), "sync.photos.stuck", expect.anything());
  mockRestore.mockRejectedValue(failure);
  await expectRetryAfter(30_000);
  await expectRetryAfter(60_000);
});

it("starts downloading as soon as the first album rows arrive", async () => {
  await render(<CollectionSync />);
  await tick();
  await tick();
  let onRows!: () => void;
  let finish!: () => void;
  mockAlbums.mockImplementation((...args: unknown[]) => {
    onRows = args[3] as () => void;
    return new Promise<void>((resolve) => (finish = resolve));
  });
  requestCollectionSync();
  await tick();
  await tick();
  const runs = mockRestore.mock.calls.length;
  onRows();
  await tick();
  expect(mockRestore).toHaveBeenCalledTimes(runs + 1);
  finish();
  await tick();
});

it("backs up the registered device before Apple sign-in and switches scope after linking", async () => {
  mockAccount = { scope: "a", accountId: null };
  const screen = await render(<CollectionSync />);
  await tick();
  requestCollectionSync();
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(2);
  expect(mockSync.mock.calls[0][1]).toMatchObject({
    deviceId: "a",
    accountId: null,
  });
  mockAccount = { scope: "account:a,b", accountId: "account" };
  await screen.rerender(<CollectionSync />);
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(3);
});

it("suspends capture scope until the account claim finishes and invalidates it on sign-out", async () => {
  switchOwner("device:test-installation", "anonymous-scope");
  const before = captureOwner();
  let finish!: (value: { claimId: null; complete: boolean }) => void;
  mockClaim.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const screen = await render(<CollectionSync />);
  await tick();
  expect(before.isCurrent()).toBe(false);
  expect(captureOwner().scope).toBeUndefined();
  expect(getLocalOwner()).toBe("device:test-installation");
  await act(async () => finish({ claimId: null, complete: true }));
  expect(getLocalOwner()).toBe("account:account");
  const linked = captureOwner();
  mockAccount = { scope: "anonymous-next", accountId: null };
  await screen.rerender(<CollectionSync />);
  expect(linked.isCurrent()).toBe(false);
  expect(getLocalOwner()).toBe("device:test-installation");
});

it("leaves the claimed owner's persistence to the claim's own transaction and persists it alone without a claim", async () => {
  mockClaim.mockResolvedValueOnce({ claimId: "claim", complete: true });
  const screen = await render(<CollectionSync />);
  await tick();
  expect(mockClaimLocal).toHaveBeenCalledWith("device:test-installation", "account:account", "claim");
  expect(getLocalOwner()).toBe("account:account");
  expect(mockSetSetting).not.toHaveBeenCalledWith("activeJournalOwner", expect.anything());
  mockAccount = { scope: "account:c", accountId: "other" };
  await screen.rerender(<CollectionSync />);
  await tick();
  expect(getLocalOwner()).toBe("account:other");
  expect(mockSetSetting).toHaveBeenCalledWith("activeJournalOwner", "account:other");
});

it.each([undefined, "scope-a"])("invalidates pending account work when auth pauses sync with scope %s", (scope) => {
  switchOwner("account:a", scope);
  const pending = captureOwner();
  pauseCollectionSync();
  expect(pending.isOwnerCurrent()).toBe(false);
  expect(pending.isCurrent()).toBe(false);
  expect(captureOwner().scope).toBeUndefined();
});

const journalReports = () => mockReportError.mock.calls.filter(([, operation]) => operation === "sync.journal");

it("reports a batch the server rejects on its first failure and a few repeats, not on every retry", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const rejected = new ConvexError({ code: "invalid_venue" });
  mockSync.mockRejectedValue(rejected);
  await render(<CollectionSync />);
  await tick();
  // Backoff doubles from 30 s to its 15 minute cap, so an hour and a half covers ten attempts.
  await act(() => jest.advanceTimersByTimeAsync(90 * 60_000));
  expect(mockSync.mock.calls.length).toBeGreaterThanOrEqual(10);
  expect(journalReports().map(([error, , options]) => [error, options.data.failures])).toEqual([
    [rejected, 1],
    [rejected, 5],
  ]);
  expect(journalReports()[0][2].alwaysReport).toContain("invalid_venue");
});

it("keeps a failing batch's backoff and reports across token refreshes and account operations that keep the account", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const rejected = new ConvexError({ code: "invalid_venue" });
  mockSync.mockRejectedValue(rejected);
  const screen = await render(<CollectionSync />);
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(1);
  mockToken = "rotated";
  await screen.rerender(<CollectionSync />);
  pauseCollectionSync();
  resumeCollectionSync();
  await act(() => jest.advanceTimersByTimeAsync(29_000));
  expect(mockSync).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(mockSync).toHaveBeenCalledTimes(2);
  expect(journalReports().map(([error, , options]) => [error, options.data.failures])).toEqual([[rejected, 1]]);
});

it("restarts an in-flight sync with a refreshed token", async () => {
  let finish!: () => void;
  mockSync.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const screen = await render(<CollectionSync />);
  await tick();
  const isCurrent = mockSync.mock.calls[0][2] as () => boolean;
  mockToken = "rotated";
  await screen.rerender(<CollectionSync />);
  expect(isCurrent()).toBe(false);
  await act(async () => finish());
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(2);
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(1);
});

it("reports persistent server failures after transport failures, once until recovery", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const stuckReports = () => mockReportError.mock.calls.filter(([, operation]) => operation === "sync.journal.stuck");
  const retry = async (times: number) => {
    for (let i = 0; i < times; i++) await flushJournal().catch(() => {});
  };
  mockSync.mockRejectedValue(new Error("Network request failed"));
  await render(<CollectionSync />);
  await tick();
  await retry(9);
  expect(mockSync).toHaveBeenCalledTimes(10);
  expect(stuckReports()).toHaveLength(0);

  mockSync.mockRejectedValue(new ConvexError({ code: "claim_required" }));
  await retry(9);
  expect(stuckReports()).toHaveLength(0);
  await retry(1);
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "sync.journal.stuck", {
    level: "warning",
    data: { stage: "sync", failures: 20, code: "claim_required" },
  });
  await retry(3);
  expect(stuckReports()).toHaveLength(1);

  mockSync.mockResolvedValueOnce(undefined);
  await flushJournal();
  await retry(9);
  expect(stuckReports()).toHaveLength(1);
  await retry(1);
  expect(stuckReports()).toHaveLength(2);

  // A large restore is refused again and again, but stores a page each time in between.
  const tooManyCalls = new ConvexError({ code: "rate_limited", name: "sync", retryAfter: 1 });
  mockSync.mockResolvedValueOnce(undefined);
  await flushJournal();
  mockSync.mockImplementation(async (journal: { setCheckpoint: (value: string) => Promise<void> }) => {
    await journal.setCheckpoint("1");
    throw tooManyCalls;
  });
  await retry(12);
  expect(stuckReports()).toHaveLength(2);
  mockSync.mockReset().mockRejectedValue(tooManyCalls);
  await retry(10);
  expect(stuckReports()).toHaveLength(3);
});

it.each([
  [130 * 1024 * 1024, "100-mib-or-more"],
  [NaN, "unavailable"],
  [-1, "unavailable"],
])("adds only a storage bucket to the existing SQLite open-failure report (%s)", async (space, bucket) => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockAvailableDiskSpace.mockReturnValue(space);
  const nativeError = Object.assign(new Error("Error code 14: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });
  const failure = new Error("Database query failed", { cause: nativeError });
  await render(<CollectionSync />);
  await tick();
  mockSync.mockRejectedValueOnce(failure);
  await expect(flushJournal()).rejects.toBe(failure);
  expect(journalReports()).toEqual([
    [
      failure,
      "sync.journal",
      {
        data: { stage: "sync", failures: 1, freeStorage: bucket },
        alwaysReport: ["invalid_visit", "invalid_save", "invalid_venue", "not_found"],
      },
    ],
  ]);
  expect(mockAvailableDiskSpace).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(mockSync).toHaveBeenCalledTimes(3);
});

it("does not probe storage for another SQLite error number", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const failure = Object.assign(new Error("Error code 140: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });
  await render(<CollectionSync />);
  await tick();
  mockSync.mockRejectedValueOnce(failure);
  await expect(flushJournal()).rejects.toBe(failure);
  expect(journalReports()).toHaveLength(1);
  expect(journalReports()[0][2].data).toEqual({ stage: "sync", failures: 1 });
  expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
});

it.each([
  [
    "returning to the foreground",
    () => {
      mockForeground("active");
      return flushJournal();
    },
  ],
  [
    "publishing right after a local change",
    () => {
      mockAlbumPending.mockReturnValueOnce(true).mockReturnValueOnce(false);
      requestCollectionSync();
      return flushCollectionMedia();
    },
  ],
])("syncs once when %s both schedules a sync and flushes it", async (_case, trigger) => {
  await render(<CollectionSync />);
  await tick();
  await tick();
  const requests = [mockClaim, mockSync, mockAlbums, mockPhotos];
  for (const request of requests) request.mockClear();
  await trigger();
  await act(() => jest.advanceTimersByTimeAsync(2_000));
  expect(requests.map((request) => request.mock.calls.length)).toEqual([1, 1, 1, 1]);
});

it.each([0, 600])("syncs again for a change made during a flush that finishes %s ms later", async (remaining) => {
  await render(<CollectionSync />);
  await tick();
  let finish!: () => void;
  mockSync.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  requestCollectionSync();
  const flushed = flushJournal();
  await act(async () => {});
  expect(mockSync).toHaveBeenCalledTimes(2);
  requestCollectionSync();
  await act(() => jest.advanceTimersByTimeAsync(remaining));
  await act(async () => finish());
  await flushed;
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(3);
});

it("rejects flushJournal with the sync failure, keeps the scheduled retry, and reports a paused or backgrounded queue", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  const failure = new Error("Network request failed");
  mockSync.mockRejectedValueOnce(failure);
  requestCollectionSync();
  await expect(flushJournal()).rejects.toBe(failure);
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.journal", {
    data: { stage: "sync", failures: 1 },
    alwaysReport: ["invalid_visit", "invalid_save", "invalid_venue", "not_found"],
  });
  expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
  expect(mockSync).toHaveBeenCalledTimes(2);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(mockSync).toHaveBeenCalledTimes(3);
  await expect(flushJournal()).resolves.toBeUndefined();
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "background",
  });
  await expect(flushJournal()).rejects.toBeInstanceOf(SyncUnavailableError);
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  pauseCollectionSync();
  await expect(flushJournal()).rejects.toBeInstanceOf(SyncUnavailableError);
});

it("allows posting with an unreadable crop only for the pass that failed to decode it", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  const media = { cropSaveLocalIds: ["save"] };
  const offline = new Error("Network request failed");
  mockPhotos
    .mockImplementationOnce(async ({ onUnreadableCrop }) => {
      onUnreadableCrop("crop.jpg");
      throw new Error("Cannot decode crop");
    })
    .mockRejectedValueOnce(offline);
  await mockAlbumPending.withImplementation(
    (_owner, _media, unreadable) => !(unreadable instanceof Set && unreadable.has("crop.jpg")),
    async () => {
      await expect(flushCollectionMedia(media)).resolves.toBeUndefined();
      await expect(flushCollectionMedia(media)).rejects.toBe(offline);
    },
  );
});

it("lets flushCollectionMedia through a transfer failure unless the caller depends on the missing media", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  const failure = new Error("Photo exceeds the upload limit");
  mockPhotos.mockRejectedValue(failure);
  mockPending = false;
  mockJournalPending = false;
  const before = {
    sync: mockSync.mock.calls.length,
    photos: mockPhotos.mock.calls.length,
  };
  await expect(flushCollectionMedia({ photoLocalIds: ["other"] })).resolves.toBeUndefined();
  expect(mockAlbumPending).toHaveBeenLastCalledWith("account:account", {
    photoLocalIds: ["other"],
  });
  // Nothing pending: no sync round trip is spent on the caller's behalf.
  expect(mockSync).toHaveBeenCalledTimes(before.sync);
  expect(mockPhotos).toHaveBeenCalledTimes(before.photos);
  mockJournalPending = true;
  await expect(flushCollectionMedia({ photoLocalIds: ["other"] })).resolves.toBeUndefined();
  expect(mockSync).toHaveBeenCalledTimes(before.sync + 1);
  expect(mockPhotos).toHaveBeenCalledTimes(before.photos + 1);
  mockPending = true;
  await expect(flushCollectionMedia({ photoLocalIds: ["hung"] })).rejects.toBe(failure);
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.photos", expect.anything());
  expect(mockReportError).not.toHaveBeenCalledWith(expect.anything(), "sync.media_stuck", expect.anything());
  mockPhotos.mockResolvedValue(undefined);
  await expect(flushCollectionMedia({ photoLocalIds: ["hung"] })).rejects.toBeInstanceOf(SyncUnavailableError);
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "sync.media_stuck", {
    level: "warning",
    data: { transfer_failures: 0 },
  });
  mockPhotos.mockImplementationOnce(async () => {
    mockPending = false;
  });
  await expect(flushCollectionMedia({ photoLocalIds: ["hung"] })).resolves.toBeUndefined();
});

it.each([
  ["a rejected batch", new ConvexError({ code: "invalid_save" }), 1],
  ["an offline sync", new Error("Network request failed"), 0],
])("keeps backing up media after %s only when the request reached the server", async (_case, failure, runs) => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  mockSync.mockRejectedValue(failure);
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockPhotos).toHaveBeenCalledTimes(runs);
  expect(mockRecognition).toHaveBeenCalledTimes(runs);
});

it("waits to back up an account's media until its claim finishes", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  switchOwner("device:test-installation", "anonymous-scope");
  mockClaim.mockRejectedValue(new ConvexError({ code: "claim_conflict" }));
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockClaim).toHaveBeenCalledTimes(1);
  expect(mockPhotos).not.toHaveBeenCalled();
  expect(mockRecognition).not.toHaveBeenCalled();
});

it("fails a publish with its rejected journal batch while the media queues keep backing up", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await render(<CollectionSync />);
  await tick();
  await tick();
  const before = { photos: mockPhotos.mock.calls.length, recognition: mockRecognition.mock.calls.length };
  const rejected = new ConvexError({ code: "invalid_save" });
  mockSync.mockRejectedValue(rejected);
  mockJournalPending = true;
  await expect(flushCollectionMedia({ saveLocalIds: ["edited"] })).rejects.toBe(rejected);
  expect(mockPhotos).toHaveBeenCalledTimes(before.photos);
  await tick();
  expect(mockPhotos).toHaveBeenCalledTimes(before.photos + 1);
  expect(mockRecognition).toHaveBeenCalledTimes(before.recognition + 1);
  mockJournalPending = false;
});

it("reports a failed owner persistence without exposing the owner or stopping the sync", async () => {
  const failure = new Error("Database unavailable");
  mockAccount = { scope: "a", accountId: null };
  mockSetSetting.mockRejectedValueOnce(failure);
  await render(<CollectionSync />);
  await tick();
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.persist_owner");
  expect(mockSync).toHaveBeenCalledTimes(1);
});

it("uploads saved scans on their own queue, so media flushes never wait for them and failures retry alone", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  let failUpload!: (error: Error) => void;
  mockRecognition.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        failUpload = reject;
      }),
  );
  await render(<CollectionSync />);
  await tick();
  await tick();
  expect(mockRecognition).toHaveBeenCalledTimes(1);
  expect(mockPhotos).toHaveBeenCalledTimes(1);
  mockPending = true;
  mockPhotos.mockImplementationOnce(async () => {
    mockPending = false;
  });
  await expect(flushCollectionMedia({ photoLocalIds: ["photo"] })).resolves.toBeUndefined();
  expect(mockPhotos).toHaveBeenCalledTimes(2);
  const failure = new Error("Network request failed");
  await act(async () => failUpload(failure));
  expect(mockReportError).toHaveBeenCalledWith(failure, "sync.recognition", expect.anything());
  await act(() => jest.advanceTimersByTimeAsync(29_000));
  expect(mockRecognition).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(mockRecognition).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "links an uploaded crop only to its source in the current album (changed: %s)",
  async (changed) => {
    mockGetSavedWork.mockResolvedValue({
      photoPath: "old-source.jpg",
      cropPhotoLocalId: "source-photo",
      cropPath: changed ? "new-crop.jpg" : "crop.jpg",
    });
    mockSelectPhotos.mockReturnValue([
      { localId: "source-photo", path: "source.jpg" },
      { localId: "private-photo", path: "other.jpg" },
    ]);
    mockUploadPhoto.mockClear();
    mockPhotos.mockImplementationOnce(
      async (deps: { upload: (id: string, kind: string, path: string) => Promise<unknown> }) => {
        await deps.upload("artwork", "crop", "crop.jpg");
      },
    );
    await render(<CollectionSync />);
    await tick();
    await tick();
    expect(mockUploadPhoto).toHaveBeenCalledWith(
      "token",
      "account:a,b",
      "artwork",
      "crop",
      "crop.jpg",
      expect.any(Function),
      changed ? undefined : "source-photo",
    );
  },
);

it("does not carry an old account's failed request backoff into the next account", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  let fail!: (error: Error) => void;
  mockSync.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
  );
  const screen = await render(<CollectionSync />);
  await tick();
  mockAccount = { scope: "account:next", accountId: "next" };
  await screen.rerender(<CollectionSync />);
  await tick();
  const failure = new Error("Old session failed");
  await act(async () => fail(failure));
  await tick();
  expect(mockSync).toHaveBeenCalledTimes(2);
  expect(mockSync.mock.calls[1][1].owner).toBe("account:next");
  expect(mockReportError).not.toHaveBeenCalledWith(failure, "sync.journal", expect.anything());
});

it("rejects a direct journal flush if its account changes while the request runs", async () => {
  const screen = await render(<CollectionSync />);
  await tick();
  let finish!: () => void;
  mockSync.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const outcome = flushJournal().then(
    () => null,
    (error: unknown) => error,
  );
  await act(async () => {});
  mockAccount = { scope: "account:next", accountId: "next" };
  await screen.rerender(<CollectionSync />);
  await act(async () => finish());
  expect(await outcome).toBeInstanceOf(SyncUnavailableError);
});

it("rejects a media flush if its account changes during a transfer", async () => {
  const screen = await render(<CollectionSync />);
  await tick();
  await tick();
  mockPending = true;
  let finish!: () => void;
  mockPhotos.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const outcome = flushCollectionMedia({ photoLocalIds: ["photo"] }).then(
    () => null,
    (error: unknown) => error,
  );
  await act(async () => {});
  mockAccount = { scope: "account:next", accountId: "next" };
  await screen.rerender(<CollectionSync />);
  await act(async () => finish());
  expect(await outcome).toBeInstanceOf(SyncUnavailableError);
});

it("keeps a linked scope across a token refresh but suspends it again when the account scope changes", async () => {
  const screen = await render(<CollectionSync />);
  await tick();
  expect(captureOwner()).toMatchObject({
    owner: "account:account",
    scope: "account:a,b",
  });
  const linked = captureOwner();
  mockToken = "rotated";
  await screen.rerender(<CollectionSync />);
  expect(linked.isCurrent()).toBe(true);
  expect(captureOwner().scope).toBe("account:a,b");
  mockClaim.mockImplementationOnce(() => new Promise(() => {}));
  mockAccount = { scope: "account:a,b:2", accountId: "account" };
  await screen.rerender(<CollectionSync />);
  await tick();
  expect(linked.isCurrent()).toBe(false);
  expect(captureOwner()).toMatchObject({
    owner: "account:account",
    scope: undefined,
  });
});
