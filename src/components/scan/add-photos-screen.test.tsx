import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { randomUUID } from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { AccessibilityInfo, Alert, AppState, type AlertButton } from "react-native";

import { db } from "@/db/client";
import { selectArtworkPhotos } from "@/db/repos/artwork-album";
import { getPendingScan, enqueuePendingScan } from "@/db/repos/pending-scans";
import { insertSavedWork, getSavedWork } from "@/db/repos/saved-works";
import { upsertVisit, upsertVisitsFromRemote } from "@/db/repos/visits";
import { artworkEncounters, artworkPhotos, pendingScans, savedWorks, settings, visits } from "@/db/schema";
import { removePhotoFile } from "@/lib/account/photo-transfer";
import { checkAlbumPhoto } from "@/lib/capture/check-album-photo";
import { readPhotoSession, updatePhotoSession, writePhotoDraft } from "@/lib/capture/photo-draft";
import { CONTRIBUTION_MESSAGES, contributeLabel } from "@/lib/label/contribute";
import { formStateFromFlow } from "@/lib/label/fields";
import { draftFromCandidate } from "@/lib/result/snapshot";
import { dismissToast, useToast } from "@/lib/ui/toast";
import { VisitInProgressError } from "@/lib/venue/use-venue";

import { AddPhotosScreen } from "./add-photos-screen";
import { CaptureContextScreen } from "./capture-context-screen";

const owner = "device:test-installation";
let mockParams: {
  draftId: string;
  title?: string;
  savedId?: string;
  visitId?: string;
};
const mockPush = jest.fn();
const mockBack = jest.fn();
const mockDismissTo = jest.fn();
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (callback: () => void) => jest.requireActual("react").useEffect(callback, [callback]),
  useRouter: () => ({
    dismissTo: mockDismissTo,
    back: () => mockBack(),
  }),
  router: {
    push: (...args: unknown[]) => mockPush(...args),
    back: () => mockBack(),
  },
  useNavigation: () => ({ isFocused: () => true }),
  Stack: { Screen: () => null },
}));
jest.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
let mockCameraAccess = true;
let mockCameraProps: { onStarted: () => void; onError: (error: Error) => void } | undefined;
jest.mock("react-native-vision-camera", () => ({
  useCameraDevices: () => [],
  Camera: (props: NonNullable<typeof mockCameraProps>) => {
    mockCameraProps = props;
    return null;
  },
  useCameraPermission: () => ({ hasPermission: mockCameraAccess, canRequestPermission: false }),
  usePhotoOutput: () => ({}),
}));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock("@/lib/ui/haptics");
jest.mock("@/lib/capture/check-album-photo", () => ({
  checkAlbumPhoto: jest.fn(),
}));
jest.mock("@/lib/label/contribute", () => ({
  ...jest.requireActual<typeof import("@/lib/label/contribute")>("@/lib/label/contribute"),
  contributeLabel: jest.fn(),
  contributionErrorMessage: () => "Index save failed",
}));
jest.mock("@/lib/account/photo-transfer", () => ({
  removePhotoFile: jest.fn(),
}));
jest.mock("@/lib/files/photos", () => ({
  ...jest.requireActual("@/lib/files/photos"),
  captureFileUri: (path: string) => `file:///${path}`,
  persistArtworkPhoto: async (_uri: string, localId: string) => `${localId}.jpg`,
}));
const mockKeepPhotos = jest.fn();
jest.mock("@/lib/files/kept-photos", () => ({
  keepPhotos: (...args: unknown[]) => mockKeepPhotos(...args),
  shrinkLibraryPhoto: async (uri: string) => uri,
}));
jest.mock("@/lib/account/collection-sync", () => ({
  flushJournal: async () => {},
}));
jest.mock("@/lib/venue/venue-db", () => ({
  venueMetadataForIds: async (ids: string[]) =>
    ids[0] === "museum-met"
      ? [
          {
            id: "museum-met",
            key: "k",
            name: "The Met",
            lat: 40.78,
            lng: -73.96,
            website: null,
            region: "new-york",
          },
        ]
      : [],
  venueNameById: async (id: string) => (id === "museum-met" ? "The Met" : undefined),
}));
// A save at the museum starts its visit; the controller is out of scope here, so the visit row is written directly.
const mockVisitForSave = jest.fn();
jest.mock("@/lib/venue/use-venue", () => {
  class MockVisitInProgressError extends Error {
    visit: { localId: string; venueName: string };
    constructor(visit: { localId: string; venueName: string }) {
      super("Another visit is open");
      this.visit = visit;
    }
  }
  return {
    useVenue: () => ({ visit: undefined }),
    visitByDefault: () => true,
    visitForSave: (...args: unknown[]) => mockVisitForSave(...args),
    linkVisitForSave: async (...args: unknown[]) => ({ visit: await mockVisitForSave(...args), outcome: "started" }),
    openVisitLocalId: () => undefined,
    VisitInProgressError: MockVisitInProgressError,
    venueController: { end: jest.fn() },
  };
});
jest.mock("@/lib/convex-client", () => ({
  convex: {
    mutation: async () => ({
      collectionId: "remote",
      updatedAt: 1,
      updatedBy: "device",
    }),
  },
}));
jest.mock("expo-crypto", () => ({ randomUUID: jest.fn(() => "saved-new") }));

let toastHook: { result: { current: ReturnType<typeof useToast> } };
const getToast = () => toastHook.result.current;
afterEach(() => dismissToast());

beforeEach(async () => {
  mockCameraAccess = true;
  toastHook = await renderHook(useToast);
  jest.clearAllMocks();
  mockVisitForSave.mockImplementation(async (venueId: never, capturedAt: number) => {
    const visit = {
      localId: "3c9d5f1e-7a2b-4c8d-9e0f-1a2b3c4d5e6f",
      venueId,
      venueName: "The Met",
      startedAt: capturedAt,
      visitedOn: "1970-01-01",
      timeZone: "UTC",
    };
    await upsertVisit(visit);
    return visit;
  });
  for (const table of [artworkPhotos, artworkEncounters, savedWorks, pendingScans, visits, settings]) {
    db.delete(table).run();
  }
  AppState.currentState = "active";
  mockParams = {
    draftId: "saved-artwork",
    savedId: "artwork",
    title: "Water Lilies",
    visitId: "aea0b816-f46f-5312-a657-f92d1af2cb76",
  };
  await upsertVisit({
    localId: "aea0b816-f46f-5312-a657-f92d1af2cb76",
    venueId: "museum-met" as never,
    venueName: "The Met",
    visitedOn: "2026-09-01",
    timeZone: "UTC",
  });
  await upsertVisit({
    localId: "eaebe816-f46f-5312-a657-f92d1af2cb76",
    venueId: "museum-other" as never,
    venueName: "Other museum",
    visitedOn: "2026-09-02",
    timeZone: "UTC",
  });
  await insertSavedWork({
    localId: "artwork",
    title: "Water Lilies",
    artist: "Claude Monet",
    savedAt: 1,
    photoPath: "original.jpg",
    visitLocalId: "aea0b816-f46f-5312-a657-f92d1af2cb76",
    venueId: "museum-met" as never,
  });
  updatePhotoSession(owner, mockParams.draftId, {
    photos: [{ localId: "detail", path: "detail.jpg", kind: "detail", capturedAt: 2 }],
  });
});

it("keeps importing available without a camera shutter when permission is denied", async () => {
  mockCameraAccess = false;
  await render(<AddPhotosScreen />);
  expect(await screen.findByRole("button", { name: "Open Settings" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Import a photo" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Take photo" })).toBeNull();
});

it("shows photo import progress inside the import button", async () => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockReturnValue(new Promise(() => {}));
  await render(<AddPhotosScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Import a photo" }));
  expect(screen.getByRole("button", { name: "Import a photo" })).toBeDisabled();
  expect(announce).toHaveBeenCalledWith("Import a photo. In progress.");
  expect(announce).not.toHaveBeenCalledWith("Take photo. In progress.");
  expect(screen.queryByRole("progressbar", { name: "Adding photos…" })).toBeNull();
  announce.mockRestore();
});

describe("adding to a saved artwork that is almost full", () => {
  /** Fills the artwork, which has one photo already, up to `total`. */
  const storePhotos = (total: number) =>
    db
      .insert(artworkPhotos)
      .values(
        Array.from({ length: total - 1 }, (_, i) => ({
          owner,
          localId: `stored-${i}`,
          savedLocalId: "artwork",
          path: `stored-${i}.jpg`,
          kind: "detail" as const,
          capturedAt: 1,
        })),
      )
      .run();
  const stored = () => selectArtworkPhotos("artwork").all().length;

  it("takes only as many new photos as still fit", async () => {
    storePhotos(98);
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///library.jpg" }],
    } as ImagePicker.ImagePickerResult);
    await render(<AddPhotosScreen />);
    await act(() => mockCameraProps?.onStarted());
    expect(await screen.findByRole("button", { name: "Take photo" })).toBeEnabled();
    await fireEvent.press(screen.getByRole("button", { name: "Import a photo" }));
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ selectionLimit: 1 }));
    expect(await screen.findByText("Photo limit reached. Remove a photo to add another.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Import a photo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "Save 2 photos" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(stored()).toBe(100);
    expect(screen.queryByText(/An artwork holds/)).toBeNull();
  });

  it("says how many photos to remove before a draft that no longer fits can be saved", async () => {
    storePhotos(99);
    writePhotoDraft(owner, "saved-artwork", [
      { localId: "detail", path: "detail.jpg", kind: "detail", capturedAt: 2 },
      { localId: "frame", path: "frame.jpg", kind: "detail", capturedAt: 3 },
    ]);
    await render(<AddPhotosScreen />);
    expect(await screen.findByText("An artwork holds 100 photos. Remove 1 to save.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Import a photo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save 2 photos" })).toBeDisabled();
    await fireEvent.press(screen.getByRole("button", { name: "Review detail photo 2" }));
    await fireEvent.press(screen.getByRole("button", { name: "Remove photo" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(stored()).toBe(100);
  });
});

it("retains an edited visit after leaving the session and saves only new photos to it", async () => {
  const capture = await render(<AddPhotosScreen />);
  await fireEvent.press(
    await screen.findByRole("button", {
      name: "Visit: Sep 1, 2026 · The Met · Change",
    }),
  );
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/capture-context",
    params: {
      draftId: "saved-artwork",
      visitId: "aea0b816-f46f-5312-a657-f92d1af2cb76",
      capturedAt: expect.any(String),
    },
  });
  await capture.unmount();
  const context = await render(<CaptureContextScreen />);
  expect(
    await screen.findByRole("button", {
      name: "The Met · Sep 1, 2026",
      selected: true,
    }),
  ).toBeOnTheScreen();
  await fireEvent.press(await screen.findByRole("button", { name: "Other museum · Sep 2, 2026" }));
  expect(readPhotoSession(owner, "saved-artwork").visit).toEqual({
    kind: "visit",
    localId: "eaebe816-f46f-5312-a657-f92d1af2cb76",
  });
  await context.unmount();
  await render(<AddPhotosScreen />);
  expect(
    await screen.findByRole("button", {
      name: "Visit: Sep 2, 2026 · Other museum · Change",
    }),
  ).toBeOnTheScreen();
  mockBack.mockClear();
  await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(getToast()?.message).toBe("Photo added.");
  expect(mockKeepPhotos).toHaveBeenCalledWith([expect.objectContaining({ path: "detail.jpg" })]);
  expect(selectArtworkPhotos("artwork").all()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: "original.jpg",
        visitLocalId: "aea0b816-f46f-5312-a657-f92d1af2cb76",
      }),
      expect.objectContaining({
        path: "detail.jpg",
        visitLocalId: "eaebe816-f46f-5312-a657-f92d1af2cb76",
      }),
    ]),
  );
});

describe("reopening the session while an import from the last one is still running", () => {
  const albumPaths = () =>
    selectArtworkPhotos("artwork")
      .all()
      .map((photo) => photo.path);
  const draftPhotos = () => readPhotoSession(owner, "saved-artwork").photos;

  /** Starts an import of two full views, leaves during the first check and reopens the session. */
  async function reopenDuringFirstCheck() {
    writePhotoDraft(owner, "saved-artwork", []);
    const checks: ((result: Awaited<ReturnType<typeof checkAlbumPhoto>>) => void)[] = [];
    jest.mocked(checkAlbumPhoto).mockImplementation(() => new Promise((resolve) => checks.push(resolve)));
    jest.mocked(randomUUID).mockReturnValueOnce("photo-1").mockReturnValueOnce("photo-2");
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///library-1.jpg" }, { uri: "file:///library-2.jpg" }],
    } as ImagePicker.ImagePickerResult);
    const first = await render(<AddPhotosScreen />);
    await fireEvent.press(screen.getByRole("button", { name: "Full view" }));
    await fireEvent.press(screen.getByRole("button", { name: "Import a photo" }));
    await waitFor(() => expect(checks).toHaveLength(1));
    await first.unmount();
    const session = await render(<AddPhotosScreen />);
    return { checks, session };
  }

  it("does not bring back photos saved or removed since", async () => {
    const { checks, session } = await reopenDuringFirstCheck();
    await fireEvent.press(await screen.findByRole("button", { name: "Keep with this artwork" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(albumPaths()).toEqual(["original.jpg", "photo-1.jpg"]);
    expect(readPhotoSession(owner, "saved-artwork")).toEqual({ photos: [] });
    await session.unmount();

    await act(async () => checks[0]({ review: undefined }));
    await waitFor(() => expect(checks).toHaveLength(2));
    await render(<AddPhotosScreen />);
    expect(screen.getByText("1 new photo")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Remove photo" }));
    await act(async () => checks[1]({ review: undefined }));
    expect(screen.queryByText(/new photo/)).toBeNull();
    expect(draftPhotos()).toEqual([]);
  });

  it("shows photos as they arrive and keeps what the person decided about earlier ones", async () => {
    const { checks } = await reopenDuringFirstCheck();
    await fireEvent.press(await screen.findByRole("button", { name: "Keep with this artwork" }));
    await fireEvent.changeText(screen.getByLabelText("Photo caption"), "Left wall");
    await act(async () => checks[0]({ review: "conflict" }));
    await waitFor(() => expect(checks).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Keep with this artwork" })).toBeNull();
    expect(screen.getByText("2 new photos")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Save 2 photos" })).toBeDisabled();
    await act(async () => checks[1]({ review: undefined }));
    expect(screen.getByRole("button", { name: "Save 2 photos" })).toBeEnabled();
    expect(draftPhotos()).toEqual([
      expect.objectContaining({ localId: "photo-1", caption: "Left wall" }),
      expect.objectContaining({ localId: "photo-2" }),
    ]);
    expect(draftPhotos().some((photo) => photo.review)).toBe(false);
  });

  it("keeps a photo that arrives during a save for the next one", async () => {
    const { checks } = await reopenDuringFirstCheck();
    updatePhotoSession(owner, "saved-artwork", { visit: { kind: "venue", venueId: "museum-met" as never } });
    let startVisit = () => {};
    mockVisitForSave.mockReturnValueOnce(
      new Promise((resolve) => {
        startVisit = () => resolve({ localId: "aea0b816-f46f-5312-a657-f92d1af2cb76" });
      }),
    );
    await fireEvent.press(await screen.findByRole("button", { name: "Keep with this artwork" }));
    await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
    await act(async () => checks[0]({ review: undefined }));
    await waitFor(() => expect(checks).toHaveLength(2));
    await act(async () => startVisit());
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(albumPaths()).toEqual(["original.jpg", "photo-1.jpg"]);
    expect(draftPhotos().map((photo) => photo.localId)).toEqual(["photo-2"]);
  });
});

it("deletes a removed photo's file on leaving unless a saved artwork still uses it", async () => {
  updatePhotoSession(owner, mockParams.draftId, {
    photos: [
      { localId: "detail", path: "detail.jpg", kind: "detail", capturedAt: 2 },
      { localId: "saved", path: "original.jpg", kind: "full", capturedAt: 1 },
    ],
  });
  const session = await render(<AddPhotosScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Review detail photo 1" }));
  await fireEvent.press(screen.getByRole("button", { name: "Remove photo" }));
  expect(removePhotoFile).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Review full photo 1" }));
  await fireEvent.press(screen.getByRole("button", { name: "Remove photo" }));
  await act(async () => session.unmount());
  expect(jest.mocked(removePhotoFile).mock.calls).toEqual([["detail.jpg"]]);
});

it("saves an unsaved artwork and every added photo directly from the session", async () => {
  await enqueuePendingScan({
    localId: "capture",
    photoPath: "capture.jpg",
    cropPath: "crop.jpg",
    capturedAt: 1,
    status: "queued",
    modelVersion: "m",
    attemptModelVersion: "m",
    vector: [],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    createdAt: 1,
  });
  const capture = (await getPendingScan("capture"))!;
  mockParams = { draftId: capture.photoPath, title: "My edited title" };
  updatePhotoSession(owner, capture.photoPath, {
    visit: { kind: "visit", localId: "eaebe816-f46f-5312-a657-f92d1af2cb76" },
    saveInput: {
      capture,
      draft: { ...draftFromCandidate(), title: "My edited title" },
    },
    photos: [{ localId: "extra", path: "extra.jpg", kind: "detail", capturedAt: 2 }],
  });
  await render(<AddPhotosScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Save 2 photos" }));
  await waitFor(() => expect(mockDismissTo.mock.calls).toEqual([["/(tabs)/(scan)/scan"]]));
  expect((await getSavedWork("saved-new"))?.title).toBe("My edited title");
  expect(
    selectArtworkPhotos("saved-new")
      .all()
      .map((photo) => photo.visitLocalId),
  ).toEqual(["eaebe816-f46f-5312-a657-f92d1af2cb76", "eaebe816-f46f-5312-a657-f92d1af2cb76"]);
  expect(readPhotoSession(owner, capture.photoPath).photos).toEqual([]);
  expect(mockBack).not.toHaveBeenCalled();
});

it("names a chosen visit that has since been deleted instead of calling it the current visit", async () => {
  updatePhotoSession(owner, mockParams.draftId, {
    visit: { kind: "visit", localId: "deleted-visit" },
    photos: [{ localId: "detail", path: "detail.jpg", kind: "detail", capturedAt: 2 }],
  });
  await render(<AddPhotosScreen />);
  expect(await screen.findByRole("button", { name: "Visit: Unavailable · Change" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the photos. Your draft is still here.");
  expect(
    selectArtworkPhotos("artwork")
      .all()
      .map((photo) => photo.path),
  ).toEqual(["original.jpg"]);
});

it("reloads scan bytes from storage for automatic sharing and retries without saving twice", async () => {
  const descriptors = new Uint8Array([1, 2, 3]).buffer;
  const keypoints = new Uint8Array([4, 5]).buffer;
  await enqueuePendingScan({
    localId: "capture",
    photoPath: "capture.jpg",
    cropPath: "crop.jpg",
    capturedAt: 1,
    status: "identified",
    scanId: "scan-1" as never,
    venueId: "museum-met" as never,
    modelVersion: "m",
    attemptModelVersion: "m",
    vector: [],
    descriptors,
    keypoints,
    createdAt: 1,
  });
  const capture = (await getPendingScan("capture"))!;
  const state = formStateFromFlow({
    stage: "verified",
    moderation: "clear",
    evidence: ["ocr"],
    warnings: [],
    updatedAt: 1,
    fields: {
      title: { value: "Water Lilies", evidence: "ocr", locked: false },
      artist: { value: "Claude Monet", evidence: "ocr", locked: false },
    },
  });
  mockParams = { draftId: capture.photoPath, title: "Water Lilies" };
  updatePhotoSession(owner, capture.photoPath, {
    saveInput: {
      capture,
      draft: { ...draftFromCandidate(), title: "Water Lilies" },
      contribution: { scanId: "scan-1" as never, capture, state },
    },
  });
  jest.mocked(contributeLabel).mockRejectedValueOnce(new Error("offline"));
  await render(<AddPhotosScreen />);
  expect(screen.getByText(/Also saves the confirmed label/)).toBeOnTheScreen();
  expect(screen.queryByText("Only you can see these photos.")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
  await waitFor(() => expect(getToast()?.message).toBe("Index save failed. Your artwork is saved to your collection."));
  expect(contributeLabel).toHaveBeenCalledWith(
    expect.objectContaining({
      capture: expect.objectContaining({ descriptors, keypoints }),
    }),
  );
  jest.mocked(contributeLabel).mockResolvedValue({
    contributionId: "contribution-1" as never,
    status: "tentative",
  });
  await act(() => getToast()?.action?.onPress());
  await waitFor(() => expect(getToast()?.message).toBe(CONTRIBUTION_MESSAGES.tentative));
  expect(selectArtworkPhotos("saved-new").all()).toHaveLength(1);
  // The capture was scanned at the Met with no visit yet: the save started one.
  expect(selectArtworkPhotos("saved-new").all()[0].visitLocalId).toBe("3c9d5f1e-7a2b-4c8d-9e0f-1a2b3c4d5e6f");
});

it.each(["no visit", "visit moved by sync"] as const)(
  "keeps the photos private when the notice says so (%s)",
  async (choice) => {
    const otherVisit = "eaebe816-f46f-5312-a657-f92d1af2cb76";
    await enqueuePendingScan({
      localId: "capture",
      photoPath: "capture.jpg",
      cropPath: "crop.jpg",
      capturedAt: 1,
      status: "identified",
      scanId: "scan-1" as never,
      venueId: "museum-met" as never,
      modelVersion: "m",
      attemptModelVersion: "m",
      vector: [],
      descriptors: new ArrayBuffer(0),
      keypoints: new ArrayBuffer(0),
      createdAt: 1,
    });
    const capture = (await getPendingScan("capture"))!;
    const state = formStateFromFlow({
      stage: "verified",
      moderation: "clear",
      evidence: ["ocr"],
      warnings: [],
      updatedAt: 1,
      fields: {
        title: { value: "Water Lilies", evidence: "ocr", locked: false },
        artist: { value: "Claude Monet", evidence: "ocr", locked: false },
      },
    });
    mockParams = { draftId: capture.photoPath, title: "Water Lilies" };
    updatePhotoSession(owner, capture.photoPath, {
      visit: choice === "no visit" ? { kind: "none" } : { kind: "visit", localId: otherVisit },
      saveInput: {
        capture,
        draft: { ...draftFromCandidate(), title: "Water Lilies" },
        contribution: { scanId: "scan-1" as never, capture, state },
      },
    });
    await render(<AddPhotosScreen />);
    expect(await screen.findByText("Only you can see these photos.")).toBeOnTheScreen();
    if (choice === "visit moved by sync") {
      db.update(visits).set({ syncedAt: 1 }).run();
      await act(() =>
        upsertVisitsFromRemote(
          [
            {
              _id: "remote-visit" as never,
              _creationTime: 1,
              owner: { kind: "device", deviceId: "test-installation" as never },
              localId: otherVisit,
              venueId: "museum-met" as never,
              venueName: "The Met",
              visitedOn: "2026-09-02",
              timeZone: "UTC",
              visibility: "private",
              updatedAt: Date.now(),
              updatedBy: "other-phone" as never,
              changeVersion: 2,
            },
          ],
          owner,
        ),
      );
    }
    expect(screen.getByText("Only you can see these photos.")).toBeOnTheScreen();
    expect(screen.queryByText(/Also saves the confirmed label/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Save 1 photo" }));
    await waitFor(() => expect(selectArtworkPhotos("saved-new").all()).toHaveLength(1));
    expect(await getSavedWork("saved-new")).toMatchObject(
      choice === "visit moved by sync"
        ? { venueId: "museum-met", visitLocalId: otherVisit }
        : { venueId: null, visitLocalId: null },
    );
    expect(contributeLabel).not.toHaveBeenCalled();
  },
);

it("saves a conflicting photo as its own artwork in the museum visit the context chip names, dated by the scan rather than the photo", async () => {
  await enqueuePendingScan({
    localId: "capture",
    photoPath: "capture.jpg",
    cropPath: "crop.jpg",
    capturedAt: 1,
    status: "queued",
    venueId: "museum-met" as never,
    modelVersion: "m",
    attemptModelVersion: "m",
    vector: [],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    createdAt: 1,
  });
  const capture = (await getPendingScan("capture"))!;
  mockParams = { draftId: capture.photoPath, title: "Water Lilies" };
  updatePhotoSession(owner, capture.photoPath, {
    saveInput: {
      capture,
      draft: { ...draftFromCandidate(), title: "Water Lilies" },
    },
    photos: [
      {
        localId: "other",
        path: "other.jpg",
        kind: "full",
        capturedAt: 7,
        review: "conflict",
      },
    ],
  });
  await render(<AddPhotosScreen />);
  expect(
    await screen.findByRole("button", {
      name: "Visit: Dec 31, 1969 · The Met · Change",
    }),
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save as a separate artwork" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save as a separate artwork" })).toBeNull());
  expect(mockVisitForSave).toHaveBeenCalledWith("museum-met", 1);
  expect(await getSavedWork("saved-new")).toMatchObject({
    title: "Unidentified artwork",
    savedAt: 7,
    visitLocalId: "3c9d5f1e-7a2b-4c8d-9e0f-1a2b3c4d5e6f",
    venueId: "museum-met",
    venueName: "The Met",
  });
  expect(mockKeepPhotos).toHaveBeenCalledWith([expect.objectContaining({ path: "other.jpg", kind: "full" })]);
  expect(readPhotoSession(owner, capture.photoPath).photos).toEqual([]);
});

it("keeps the museum on a separate artwork saved outside a visit open elsewhere", async () => {
  await enqueuePendingScan({
    localId: "capture",
    photoPath: "capture.jpg",
    cropPath: "crop.jpg",
    capturedAt: 1,
    status: "queued",
    venueId: "museum-met" as never,
    modelVersion: "m",
    attemptModelVersion: "m",
    vector: [],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    createdAt: 1,
  });
  const capture = (await getPendingScan("capture"))!;
  mockParams = { draftId: capture.photoPath, title: "Water Lilies" };
  updatePhotoSession(owner, capture.photoPath, {
    saveInput: { capture, draft: { ...draftFromCandidate(), title: "Water Lilies" } },
    photos: [{ localId: "other", path: "other.jpg", kind: "full", capturedAt: 7, review: "conflict" }],
  });
  mockVisitForSave.mockRejectedValueOnce(
    new VisitInProgressError({ localId: "neue-visit", venueName: "Neue Galerie" } as never),
  );
  const alert = jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons?: AlertButton[]) => {
    buttons?.find((button) => button.text === "Save Artwork Only")?.onPress?.();
  });
  await render(<AddPhotosScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Save as a separate artwork" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save as a separate artwork" })).toBeNull());
  expect(mockVisitForSave).toHaveBeenCalledTimes(1);
  expect(await getSavedWork("saved-new")).toMatchObject({
    visitLocalId: null,
    venueId: "museum-met",
    venueName: "The Met",
  });
  alert.mockRestore();
});

it("waits for the reopened camera to start before taking another photo", async () => {
  await render(<AddPhotosScreen />);
  await act(async () => mockCameraProps?.onStarted());
  expect(screen.getByRole("button", { name: "Take photo" })).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Review detail photo 1" }));
  expect(screen.queryByRole("button", { name: "Take photo" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Back to camera" }));
  expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
  expect(screen.getByRole("progressbar", { name: "Starting camera…" })).toBeOnTheScreen();
  await act(async () => mockCameraProps?.onStarted());
  expect(screen.getByRole("button", { name: "Take photo" })).toBeEnabled();
});

it("keeps a camera failure apart from photo imports", async () => {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: true, assets: null });
  await render(<AddPhotosScreen />);
  await act(async () => mockCameraProps?.onStarted());
  await act(async () => mockCameraProps?.onError(new Error("Camera session failed")));
  expect(screen.getByRole("alert")).toHaveTextContent("Camera unavailable. Add photos from your library.");
  expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Import a photo" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Import a photo" })).toBeEnabled());
  expect(screen.getByRole("alert")).toHaveTextContent("Camera unavailable. Add photos from your library.");
  expect(screen.queryByRole("progressbar", { name: "Starting camera…" })).toBeNull();
  expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
});

it("drops the review when a flagged full view is relabelled as a detail", async () => {
  updatePhotoSession(owner, mockParams.draftId, {
    photos: [{ localId: "other", path: "other.jpg", kind: "full", capturedAt: 2, review: "conflict" }],
  });
  await render(<AddPhotosScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Detail" }));
  expect(screen.queryByRole("button", { name: "Keep with this artwork" })).toBeNull();
  expect(readPhotoSession(owner, mockParams.draftId).photos).toEqual([
    { localId: "other", path: "other.jpg", kind: "detail", capturedAt: 2 },
  ]);
});

it("asks to confirm a photo relabelled as a full view, since it was never checked", async () => {
  await render(<AddPhotosScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Review detail photo 1" }));
  await fireEvent.press(screen.getByRole("button", { name: "Full view" }));
  expect(screen.getByText("We couldn’t confirm that this is the same artwork.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save 1 photo" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Keep with this artwork" }));
  expect(screen.getByRole("button", { name: "Save 1 photo" })).toBeEnabled();
});

it("keeps a camera that failed to start explained after a photo import", async () => {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: true, assets: null });
  await render(<AddPhotosScreen />);
  await act(() => mockCameraProps!.onError(new Error("camera failed")));
  expect(screen.getByRole("alert")).toHaveTextContent("Camera unavailable. Add photos from your library.");
  await fireEvent.press(screen.getByRole("button", { name: "Import a photo" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Import a photo" })).toBeEnabled());
  expect(screen.getByRole("alert")).toHaveTextContent("Camera unavailable. Add photos from your library.");
  expect(screen.queryByRole("progressbar", { name: "Starting camera…" })).toBeNull();
  await act(() => mockCameraProps!.onStarted());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("clears an earlier failure once a separate save succeeds", async () => {
  await enqueuePendingScan({
    localId: "capture",
    photoPath: "capture.jpg",
    cropPath: "crop.jpg",
    capturedAt: 1,
    status: "queued",
    venueId: "museum-met" as never,
    modelVersion: "m",
    attemptModelVersion: "m",
    vector: [],
    descriptors: new ArrayBuffer(0),
    keypoints: new ArrayBuffer(0),
    createdAt: 1,
  });
  const capture = (await getPendingScan("capture"))!;
  mockParams = { draftId: capture.photoPath, title: "Water Lilies" };
  updatePhotoSession(owner, capture.photoPath, {
    saveInput: { capture, draft: { ...draftFromCandidate(), title: "Water Lilies" } },
    photos: [{ localId: "other", path: "other.jpg", kind: "full", capturedAt: 7, review: "conflict" }],
  });
  mockVisitForSave.mockRejectedValueOnce(new Error("disk full"));
  await render(<AddPhotosScreen />);
  await fireEvent.press(await screen.findByRole("button", { name: "Save as a separate artwork" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not save this photo separately. Your draft is still here.",
  );
  await fireEvent.press(screen.getByRole("button", { name: "Save as a separate artwork" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save as a separate artwork" })).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
});
