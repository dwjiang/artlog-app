import { File, Paths } from "expo-file-system";

import { reportError } from "@/lib/observability";

import {
  captureFileUri,
  deleteCapture,
  persistCapture,
  persistLabelPhoto,
  scanDisplayPath,
  scanPreviewPath,
} from "./photos";

jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const mockCreate = jest.fn();
const mockMove = jest.fn();
const mockDelete = jest.fn();
const mockExisting = new Set<string>();
const mockCrop = jest.fn();
const mockSave = jest.fn();
const mockReleaseImage = jest.fn();
const mockReleaseContext = jest.fn();
jest.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: () => ({ crop: mockCrop, release: mockReleaseContext }),
  },
}));
const contentBounds = { x: 0, y: 85, width: 512, height: 341 };
let mockDocumentsUri = "file:///documents/";
let mockUuid = 0;

jest.mock("expo-crypto", () => ({ randomUUID: () => String(++mockUuid) }));

jest.mock("expo-file-system", () => {
  const { Paths } = jest.requireActual<typeof import("expo-file-system")>("expo-file-system");
  class Node {
    uri: string;
    constructor(...parts: (string | Node)[]) {
      this.uri = Paths.join(...parts.map((part) => (typeof part === "string" ? part : part.uri)));
    }
    get exists() {
      return mockExisting.has(this.uri);
    }
  }
  class Directory extends Node {
    create(options: unknown) {
      mockCreate(this.uri, options);
    }
  }
  class File extends Node {
    async move(destination: Node) {
      mockMove(this.uri, destination.uri);
      this.uri = destination.uri;
    }
    delete() {
      mockDelete(this.uri);
      mockExisting.delete(this.uri);
    }
  }
  return {
    Directory,
    File,
    Paths: {
      get document() {
        return new Directory(mockDocumentsUri);
      },
    },
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockMove.mockReset();
  mockExisting.clear();
  mockDocumentsUri = "file:///documents/";
  mockUuid = 0;
  mockCrop.mockReturnValue({
    renderAsync: async () => ({
      saveAsync: mockSave,
      release: mockReleaseImage,
    }),
  });
  mockSave.mockResolvedValue({ uri: "file:///tmp/preview.jpg" });
});

it("uses an existing preview, falling back to the recorded crop for legacy or missing previews", () => {
  const crop = "crops/legacy.jpg";
  expect(scanDisplayPath(crop)).toBe(crop);
  mockExisting.add(captureFileUri(crop));
  expect(scanDisplayPath(crop)).toBe(crop);
  mockExisting.add(captureFileUri(scanPreviewPath(crop)));
  expect(scanDisplayPath(crop)).toBe("crops/legacy.preview.jpg");
});

it.each([
  "photos/5fee61ff-024e-47b0-a1df-bc6354e7cbec.jpg",
  "collection-photos/account%3Aabc-photo-1_2.jpg",
  "photos/a b.jpg",
  "photos/50%.jpg",
  "photos/%2e%2e/x.jpg",
  "photos/café.jpg",
  "photos/a#b?c&d.jpg",
  "photos/a#b.jpg",
  "photos/a?b.jpg",
  "photos/a.jpg\n",
  "photos//x.jpg",
  "photos/../crops/x.jpg",
  "photos/./x.jpg",
  "photos/.hidden.jpg",
  "/photos/x.jpg",
  "file:///old-container/documents/photos/x.jpg",
  "..",
])("gives the stored path %s the address expo-file-system gives it", (path) => {
  expect(captureFileUri(path)).toBe(new File(Paths.document, path).uri);
});

it("moves the photo and crop into documents named by the capture, keeping extensions", async () => {
  const files = await persistCapture({
    photoUri: "file:///tmp/IMG_1.PNG",
    cropUri: "file:///caches/crops/abc.jpg",
    localId: "cap-1",
    contentBounds,
  });
  expect(files).toEqual({
    photoPath: "photos/cap-1.png",
    cropPath: "crops/cap-1.jpg",
  });
  expect(mockCreate.mock.calls).toEqual([
    ["file:///documents/photos", { intermediates: true, idempotent: true }],
    ["file:///documents/crops", { intermediates: true, idempotent: true }],
  ]);
  expect(mockMove.mock.calls).toEqual([
    ["file:///tmp/IMG_1.PNG", "file:///documents/photos/cap-1.png"],
    ["file:///caches/crops/abc.jpg", "file:///documents/crops/cap-1.jpg"],
    ["file:///tmp/preview.jpg", "file:///documents/crops/cap-1.preview.jpg"],
  ]);
});

it.each([
  { x: 0, y: 85, width: 512, height: 341 },
  { x: 85, y: 0, width: 341, height: 512 },
])("stores only the artwork in the preview while retaining the original model file: %j", async (bounds) => {
  const files = await persistCapture({
    photoUri: "file:///tmp/photo.jpg",
    cropUri: "file:///tmp/model.jpg",
    localId: "scan",
    contentBounds: bounds,
  });
  expect(mockCrop).toHaveBeenCalledWith({
    originX: bounds.x,
    originY: bounds.y,
    width: bounds.width,
    height: bounds.height,
  });
  expect(mockMove).toHaveBeenCalledWith("file:///tmp/model.jpg", captureFileUri(files.cropPath));
  expect(mockMove).toHaveBeenCalledWith("file:///tmp/preview.jpg", captureFileUri(scanPreviewPath(files.cropPath)));
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  expect(mockReleaseContext).toHaveBeenCalledTimes(1);
});

it("keeps the scan and uses its model crop when the optional preview hits a full volume", async () => {
  const failure = Object.assign(new Error("Writing image data to the file has failed: The volume is full"), {
    code: "ERR_IMAGE_WRITE_FAILED",
  });
  mockSave.mockRejectedValueOnce(failure);
  const files = await persistCapture({
    photoUri: "file:///tmp/photo.jpg",
    cropUri: "file:///tmp/model.jpg",
    localId: "scan",
    contentBounds,
  });
  expect(files).toEqual({ photoPath: "photos/scan.jpg", cropPath: "crops/scan.jpg" });
  expect(mockMove.mock.calls).toEqual([
    ["file:///tmp/photo.jpg", captureFileUri(files.photoPath)],
    ["file:///tmp/model.jpg", captureFileUri(files.cropPath)],
  ]);
  expect(scanDisplayPath(files.cropPath)).toBe(files.cropPath);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(
    new Error("Optional scan preview skipped: insufficient storage"),
    "capture.preview_storage",
    { level: "warning" },
  );
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  expect(mockReleaseContext).toHaveBeenCalledTimes(1);
});

it("still rejects when a required move fails after the preview is skipped", async () => {
  mockSave.mockRejectedValueOnce(
    Object.assign(new Error("The volume is out of space"), { code: "ERR_IMAGE_WRITE_FAILED" }),
  );
  const moveFailure = new Error("Required photo move failed");
  mockMove.mockImplementationOnce(() => {
    throw moveFailure;
  });
  await expect(
    persistCapture({
      photoUri: "file:///tmp/photo.jpg",
      cropUri: "file:///tmp/model.jpg",
      localId: "scan",
      contentBounds,
    }),
  ).rejects.toBe(moveFailure);
  expect(mockMove).toHaveBeenCalledTimes(1);
});

it("deletes the files already moved into Documents when a later move fails", async () => {
  mockMove.mockImplementation((from: string, to: string) => {
    if (from === "file:///tmp/preview.jpg") throw new Error("Preview move failed");
    mockExisting.add(to);
  });
  await expect(
    persistCapture({
      photoUri: "file:///tmp/photo.jpg",
      cropUri: "file:///tmp/model.jpg",
      localId: "scan",
      contentBounds,
    }),
  ).rejects.toThrow("Preview move failed");
  expect(mockDelete.mock.calls).toEqual([["file:///documents/photos/scan.jpg"], ["file:///documents/crops/scan.jpg"]]);
});

it("does not swallow a preview file write failure with a different cause", async () => {
  const failure = Object.assign(new Error("Writing image data to the file has failed: Permission denied"), {
    code: "ERR_IMAGE_WRITE_FAILED",
  });
  mockSave.mockRejectedValueOnce(failure);
  await expect(
    persistCapture({
      photoUri: "file:///tmp/photo.jpg",
      cropUri: "file:///tmp/model.jpg",
      localId: "scan",
      contentBounds,
    }),
  ).rejects.toBe(failure);
  expect(mockMove).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

it("releases decoded images and leaves capture files in place when preview encoding fails", async () => {
  mockSave.mockRejectedValueOnce(new Error("Encoding failed"));
  await expect(
    persistCapture({
      photoUri: "file:///tmp/photo.jpg",
      cropUri: "file:///tmp/model.jpg",
      localId: "scan",
      contentBounds,
    }),
  ).rejects.toThrow("Encoding failed");
  expect(mockMove).not.toHaveBeenCalled();
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  expect(mockReleaseContext).toHaveBeenCalledTimes(1);
});

it("keeps each offline label photo at a distinct path so a completed read cannot delete a newer shot", async () => {
  await expect(persistLabelPhoto({ photoUri: "file:///tmp/label.jpg", localId: "cap-3" })).resolves.toBe(
    "labels/cap-3-1.jpg",
  );
  await expect(persistLabelPhoto({ photoUri: "file:///tmp/retake.jpg", localId: "cap-3" })).resolves.toBe(
    "labels/cap-3-2.jpg",
  );
  expect(mockCreate).toHaveBeenCalledWith("file:///documents/labels", {
    intermediates: true,
    idempotent: true,
  });
  expect(mockMove).toHaveBeenCalledWith("file:///tmp/label.jpg", "file:///documents/labels/cap-3-1.jpg");
});

it("falls back to .jpg when the source has no extension", async () => {
  const files = await persistCapture({
    photoUri: "file:///tmp/photo",
    cropUri: "file:///tmp/crop",
    localId: "cap-2",
    contentBounds,
  });
  expect(files).toEqual({
    photoPath: "photos/cap-2.jpg",
    cropPath: "crops/cap-2.jpg",
  });
});

it("deletes only the files that still exist", () => {
  mockExisting.add("file:///documents/photos/cap-1.jpg");
  mockExisting.add("file:///documents/labels/cap-1.jpg");
  mockExisting.add("file:///documents/crops/cap-1.preview.jpg");
  deleteCapture({
    photoPath: "photos/cap-1.jpg",
    cropPath: "crops/cap-1.jpg",
    labelPhotoPath: "labels/cap-1.jpg",
  });
  expect(mockDelete.mock.calls).toEqual([
    ["file:///documents/photos/cap-1.jpg"],
    ["file:///documents/crops/cap-1.preview.jpg"],
    ["file:///documents/labels/cap-1.jpg"],
  ]);
  expect(() => deleteCapture({ photoPath: null, cropPath: undefined })).not.toThrow();
});

it("finds persisted files after the app data container moves", async () => {
  const files = await persistCapture({
    photoUri: "file:///tmp/photo.jpg",
    cropUri: "file:///tmp/crop.jpg",
    localId: "cap-1",
    contentBounds,
  });
  mockDocumentsUri = "file:///new-container/documents/";
  // iOS moves the container only between launches, and a launch loads the app's modules again.
  jest.resetModules();
  const relaunched = jest.requireActual<typeof import("./photos")>("./photos");
  expect(relaunched.captureFileUri(files.cropPath)).toBe("file:///new-container/documents/crops/cap-1.jpg");
  mockExisting.add("file:///new-container/documents/photos/cap-1.jpg");
  mockExisting.add("file:///new-container/documents/crops/cap-1.jpg");
  relaunched.deleteCapture(files);
  expect(mockDelete.mock.calls).toEqual([
    ["file:///new-container/documents/photos/cap-1.jpg"],
    ["file:///new-container/documents/crops/cap-1.jpg"],
  ]);
});
