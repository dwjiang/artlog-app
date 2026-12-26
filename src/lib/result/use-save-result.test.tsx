import * as Sentry from "@sentry/react-native";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { Alert, Platform, type AlertButton } from "react-native";

import type { CaptureCompletion } from "@/lib/capture/completion";
import { CONTRIBUTION_MESSAGES } from "@/lib/label/contribute";
import { formStateFromValues } from "@/lib/label/fields";
import { shareSavedLabel } from "@/lib/label/share-saved-label";
import { reportError } from "@/lib/observability";
import { dismissToast, useToast } from "@/lib/ui/toast";
import { VisitInProgressError } from "@/lib/venue/use-venue";

import type { Id } from "../../../convex/_generated/dataModel";
import { saveResult } from "./save";
import { useSaveResult } from "./use-save-result";

jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

jest.mock("@/lib/ui/haptics");
jest.mock("./save", () => ({
  saveResult: jest.fn(),
  saveErrorMessage: () => "Couldn’t save. Try again.",
}));
jest.mock("@/lib/label/share-saved-label", () => ({ shareSavedLabel: jest.fn() }));
const mockAvailableDiskSpace = jest.fn();
jest.mock("expo-file-system", () => ({
  ...jest.requireActual("expo-file-system"),
  Paths: {
    document: jest.requireActual("expo-file-system").Paths.document,
    get availableDiskSpace() {
      return mockAvailableDiskSpace();
    },
  },
}));
const mockDismissTo = jest.fn();
const mockNavigate = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ dismissTo: mockDismissTo, navigate: mockNavigate }) }));
const mockMake = jest.fn();
jest.mock("@/lib/journal/visitless-saves", () => ({ useMakeVisit: () => ({ make: mockMake }) }));
const mockInVisit = jest.fn(() => false);
jest.mock("@/db/repos/artwork-album", () => ({ isArtworkInVisit: () => mockInVisit() }));

let toastHook: { result: { current: ReturnType<typeof useToast> } };
const getToast = () => toastHook.result.current;

const capture = {
  localId: "capture",
  owner: "device:test",
  photoPath: "capture.jpg",
  cropPath: "crop.jpg",
  cropCorners: null,
  capturedAt: 1,
  venueId: "museum-met" as Id<"museums">,
  visitId: null,
  visitLocalId: null,
  descriptors: new ArrayBuffer(0),
  keypoints: new ArrayBuffer(0),
};
const draft = { title: "Water Lilies", artist: "", date: "", medium: "", institution: "" };
const contribution = {
  scanId: "scan-1" as Id<"scans">,
  capture,
  state: formStateFromValues({ title: "Water Lilies", artist: "Claude Monet" }),
};
const outcome = {
  contributionId: "contribution-1" as Id<"contributions">,
  status: "tentative" as const,
};
const saved = {
  localId: "saved-1",
  synced: Promise.resolve(),
  completion: {
    savedId: "saved-1",
    capture: { capturedAt: capture.capturedAt, venueId: capture.venueId, photoIds: [capture.localId] },
    title: "Water Lilies",
    previewPath: null,
  },
};

afterEach(() => dismissToast());

beforeEach(async () => {
  jest.clearAllMocks();
  toastHook = await renderHook(useToast);
  jest.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a completed save", () => {
  async function saveWith(completion: Partial<CaptureCompletion>) {
    jest.mocked(saveResult).mockResolvedValue({
      ...saved,
      completion: { ...saved.completion, ...completion },
      contribution: undefined,
    });
    const hook = await renderHook(useSaveResult);
    await act(() => hook.result.current.save({ capture, draft }));
    return hook;
  }

  it("returns to the camera, where the toast shows the artwork and opens it", async () => {
    await saveWith({ previewPath: "crops/c1.preview.jpg", visitOutcome: "joined" });
    expect(mockDismissTo.mock.calls).toEqual([["/(tabs)/(scan)/scan"]]);
    expect(getToast()).toMatchObject({
      message: "Saved",
      action: { label: "View" },
      image: expect.stringMatching(/crops\/c1\.preview\.jpg$/),
    });
    getToast()?.action?.onPress();
    expect(mockNavigate).toHaveBeenLastCalledWith({ pathname: "/saved/[savedId]", params: { savedId: "saved-1" } });
  });

  it("says when the save started a visit", async () => {
    await saveWith({ visitOutcome: "started" });
    expect(getToast()?.message).toBe("Saved · visit started");
  });

  it("offers to add a save that joined no visit to one", async () => {
    await saveWith({});
    expect(getToast()).toMatchObject({ message: "Saved", action: { label: "Add to visit" } });
    getToast()?.action?.onPress();
    expect(mockMake).toHaveBeenCalledWith(["saved-1"], capture.venueId, saved.completion.capture);
  });

  it("opens an artwork that was already in a visit even when this save joined none", async () => {
    mockInVisit.mockReturnValueOnce(true);
    await saveWith({});
    expect(getToast()?.action?.label).toBe("View");
  });

  it("stays saved and takes no further save, even one without its capture", async () => {
    const hook = await saveWith({});
    await act(() => hook.result.current.save({ capture, draft }));
    await act(() => hook.result.current.save({ draft }));
    expect(saveResult).toHaveBeenCalledTimes(1);
    expect(mockDismissTo).toHaveBeenCalledTimes(1);
    expect(hook.result.current).toMatchObject({ saving: false, savedId: "saved-1", error: undefined });
  });
});

it("starts one save for repeated taps while it runs", async () => {
  const { promise, resolve: finish } = Promise.withResolvers<Awaited<ReturnType<typeof saveResult>>>();
  jest.mocked(saveResult).mockReturnValue(promise);
  const hook = await renderHook(useSaveResult);
  let first!: Promise<void>;
  await act(async () => {
    first = hook.result.current.save({ capture, draft });
    void hook.result.current.save({ capture, draft });
  });
  expect(hook.result.current).toMatchObject({ saving: true, savedId: undefined, error: undefined });
  await act(async () => {
    finish({ ...saved, contribution: undefined });
    await first;
  });
  expect(saveResult).toHaveBeenCalledTimes(1);
  expect(hook.result.current).toMatchObject({ saving: false, savedId: "saved-1" });
});

it("asks for the capture before saving without one", async () => {
  const hook = await renderHook(useSaveResult);
  await act(() => hook.result.current.save({ draft }));
  expect(saveResult).not.toHaveBeenCalled();
  expect(hook.result.current).toMatchObject({
    saving: false,
    savedId: undefined,
    error: "Your photo of this scan isn’t on this phone, so it can’t be saved.",
  });
});

it("reports the shared index's answer in toasts, with a retry when the share attempt itself fails", async () => {
  jest.mocked(saveResult).mockImplementation(async () => ({
    ...saved,
    contribution: Promise.reject(new Error("database is locked")),
  }));
  const hook = await renderHook(useSaveResult);
  await act(() => hook.result.current.save({ capture, contribution, draft }));
  expect(hook.result.current.savedId).toBe("saved-1");
  await waitFor(() =>
    expect(getToast()).toMatchObject({
      message: "Couldn’t save to the shared index right now. Your artwork is saved to your collection.",
      action: { label: "Retry" },
    }),
  );
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "result.share");
  jest.mocked(shareSavedLabel).mockResolvedValue({ result: outcome });
  await act(() => getToast()?.action?.onPress());
  expect(shareSavedLabel).toHaveBeenCalledWith(contribution, "saved-1");
  await waitFor(() => expect(getToast()?.message).toBe(CONTRIBUTION_MESSAGES.tentative));
  expect(getToast()?.action).toBeUndefined();
});

it("reports a failed local save while leaving the draft available to retry", async () => {
  const error = new Error("database is locked");
  jest.mocked(saveResult).mockRejectedValue(error);
  const hook = await renderHook(useSaveResult);
  await act(() => hook.result.current.save({ capture, draft }));
  expect(reportError).toHaveBeenCalledWith(error, "result.save");
  expect(hook.result.current).toMatchObject({
    saving: false,
    savedId: undefined,
    error: "Couldn’t save. Try again.",
  });
});

describe("a save that would start a visit while another is open", () => {
  const open = {
    localId: "open-visit",
    venueId: "museum-other" as Id<"museums">,
    venueName: "Neue Galerie",
    startedAt: 0,
    visitedOn: "1970-01-01",
    timeZone: "UTC",
  };
  function answer(text: string) {
    jest.spyOn(Alert, "alert").mockImplementation((_title, _message, buttons?: AlertButton[]) => {
      buttons?.find((button) => button.text === text)?.onPress?.();
    });
  }
  afterEach(() => jest.restoreAllMocks());

  it("saves the artwork alone when the person keeps that visit open", async () => {
    answer("Save Artwork Only");
    jest
      .mocked(saveResult)
      .mockRejectedValueOnce(new VisitInProgressError(open))
      .mockResolvedValueOnce({ ...saved, contribution: undefined });
    const hook = await renderHook(useSaveResult);
    await act(() => hook.result.current.save({ capture, draft }));
    expect(jest.mocked(saveResult).mock.calls.map(([, options]) => options)).toEqual([
      { withoutVisit: false },
      { withoutVisit: true },
    ]);
    expect(hook.result.current).toMatchObject({ saving: false, savedId: "saved-1", error: undefined });
  });

  it("leaves the draft unsaved and without an error when the person cancels", async () => {
    answer("Cancel");
    jest.mocked(saveResult).mockRejectedValue(new VisitInProgressError(open));
    const hook = await renderHook(useSaveResult);
    await act(() => hook.result.current.save({ capture, draft }));
    expect(saveResult).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ saving: false, savedId: undefined, error: undefined });
  });
});

it.each([
  [0, "under-10-mib"],
  [10 * 1024 ** 2, "10-to-99-mib"],
  [100 * 1024 ** 2, "100-mib-or-more"],
  [NaN, "unavailable"],
  [-1, "unavailable"],
  [Infinity, "unavailable"],
  [new Error("private probe failure"), "unavailable"],
])("reports only a coarse storage bucket for a SQLite open failure (%s)", async (capacity, bucket) => {
  mockAvailableDiskSpace.mockImplementation(() => {
    if (capacity instanceof Error) throw capacity;
    return capacity;
  });
  const cause = Object.assign(new Error("Error code 14: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });
  const error = new Error("save failed", { cause });
  jest
    .mocked(saveResult)
    .mockReset()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ ...saved, contribution: undefined });
  const hook = await renderHook(useSaveResult);
  const input = { capture, draft: { title: "Private title", artist: "", date: "", medium: "", institution: "" } };
  await act(() => hook.result.current.save(input));
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(error, "result.save", { data: { freeStorage: bucket } });
  expect(mockAvailableDiskSpace).toHaveBeenCalledTimes(1);
  expect(hook.result.current).toMatchObject({ saving: false, savedId: undefined, error: "Couldn’t save. Try again." });
  expect(saveResult).toHaveBeenCalledTimes(1);
  await act(() => hook.result.current.save(input));
  expect(saveResult).toHaveBeenCalledTimes(2);
  expect(hook.result.current.savedId).toBe("saved-1");
  expect(mockAvailableDiskSpace).toHaveBeenCalledTimes(1);
});

it.each(["android", "throws"])("preserves save failure reporting when platform is %s", async (platform) => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, "OS")!;
  const error = Object.assign(new Error("Error code 14: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
  });
  jest.mocked(saveResult).mockReset().mockRejectedValueOnce(error);
  const hook = await renderHook(useSaveResult);
  const report = jest.mocked(reportError).getMockImplementation();
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    get: () => {
      if (platform === "throws") throw new Error("private platform failure");
      return platform;
    },
  });
  // Restore before reporting so the renderer and reporter retain their normal platform.
  jest.mocked(reportError).mockImplementationOnce((...args) => {
    Object.defineProperty(Platform, "OS", descriptor);
    return report?.(...args);
  });
  try {
    await act(() =>
      hook.result.current.save({
        capture,
        draft: { title: "Private title", artist: "", date: "", medium: "", institution: "" },
      }),
    );
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(error, "result.save");
    expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ saving: false, error: "Couldn’t save. Try again." });
    expect(saveResult).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(Platform, "OS", descriptor);
  }
});

it.each([
  ["ERR_OTHER", "Error code 14: unable to open database file"],
  ["ERR_INTERNAL_SQLITE_ERROR", "Error code 140: unable to open database file"],
  ["ERR_INTERNAL_SQLITE_ERROR", "database is locked"],
])("does not probe storage for unrelated save failures (%s, %s)", async (code, message) => {
  const error = Object.assign(new Error(message), { code });
  jest.mocked(saveResult).mockReset().mockRejectedValueOnce(error);
  const hook = await renderHook(useSaveResult);
  await act(() =>
    hook.result.current.save({
      capture,
      draft: { title: "Private title", artist: "", date: "", medium: "", institution: "" },
    }),
  );
  expect(reportError).toHaveBeenCalledWith(error, "result.save");
  expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
});

it("passes only the coarse storage diagnostic through the real save error reporter", async () => {
  mockAvailableDiskSpace.mockReturnValue(123456789);
  const error = Object.assign(new Error("Error code 14: unable to open database file"), {
    code: "ERR_INTERNAL_SQLITE_ERROR",
    photo: "private-photo",
    path: "private-database-path",
  });
  jest.mocked(reportError).mockImplementationOnce(jest.requireActual("@/lib/observability").reportError);
  jest.mocked(saveResult).mockReset().mockRejectedValueOnce(error);
  const hook = await renderHook(useSaveResult);
  await act(() =>
    hook.result.current.save({
      capture,
      draft: { title: "private-title", artist: "", date: "", medium: "", institution: "" },
    }),
  );
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  const [reported, options] = jest.mocked(Sentry.captureException).mock.calls[0];
  expect(options).toEqual({
    level: "error",
    tags: { operation: "result.save", error_code: "ERR_INTERNAL_SQLITE_ERROR" },
    contexts: { operation: { freeStorage: "100-mib-or-more" } },
  });
  expect(reported).not.toHaveProperty("photo");
  expect(reported).not.toHaveProperty("path");
  expect(JSON.stringify(options)).not.toMatch(/123456789|private-/);
});

it("preserves the original save failure when diagnostic inspection throws", async () => {
  const error = Object.defineProperty(new Error("save failed"), "code", {
    get: () => {
      throw new Error("private inspection failure");
    },
  });
  jest.mocked(saveResult).mockReset().mockRejectedValueOnce(error);
  const hook = await renderHook(useSaveResult);
  await act(() =>
    hook.result.current.save({
      capture,
      draft: { title: "Private title", artist: "", date: "", medium: "", institution: "" },
    }),
  );
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(error, "result.save");
  expect(mockAvailableDiskSpace).not.toHaveBeenCalled();
  expect(hook.result.current).toMatchObject({ saving: false, error: "Couldn’t save. Try again." });
  expect(saveResult).toHaveBeenCalledTimes(1);
});
