import { keepPhotos, keepStoredPhotos, shrinkLibraryPhoto } from "./kept-photos";

const mockExisting = new Set<string>();
const mockEvents: string[] = [];
const mockSizes = new Map<string, { width: number; height: number }>();
const mockResize = jest.fn();
const mockSave = jest.fn();
const mockCreateAsset = jest.fn();
const mockRequestPermissions = jest.fn();
const mockSaveToPhotos = jest.fn();
const mockReportError = jest.fn();
const mockSettings = new Map<string, string>();
const mockHeaderSizes = new Map<string, { width: number; height: number }>();
const mockDecode = jest.fn();
const mockChecked = new Set<string>();
let mockMoveFailure = false;
let mockFolderFailure = false;
jest.mock("@/db/repos/settings", () => ({
  getSetting: async (key: string) => mockSettings.get(key),
  setSetting: async (key: string, value: string) => {
    mockSettings.set(key, value);
  },
  listSettings: async (prefix: string) =>
    [...mockSettings].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
  removeSetting: async (key: string) => {
    mockSettings.delete(key);
  },
}));
jest.mock("./read-image-header", () => ({ readImageHeaderSize: (uri: string) => mockHeaderSizes.get(uri) }));

jest.mock("./photos", () => ({ captureFileUri: (path: string) => `file:///documents/${path}` }));
jest.mock("@/lib/settings/save-to-photos", () => ({ getSaveToPhotos: () => mockSaveToPhotos() }));
jest.mock("@/lib/observability", () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));
jest.mock("expo-media-library", () => ({
  requestPermissionsAsync: (...args: unknown[]) => mockRequestPermissions(...args),
  Asset: { create: (uri: string) => mockCreateAsset(uri) },
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "file:///documents" },
  Directory: class {
    exists = true;
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    listAsRecords() {
      if (mockFolderFailure) throw new Error("Folder unavailable");
      return [...mockExisting].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => ({ uri }));
    }
  },
  File: class {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists() {
      mockChecked.add(this.uri);
      return mockExisting.has(this.uri);
    }
    get size() {
      return 1000;
    }
    get modificationTime() {
      return 123;
    }
    async move(target: { uri: string }, options: unknown) {
      if (mockMoveFailure && options) {
        mockExisting.delete(target.uri);
        throw new Error("Move failed after removing destination");
      }
      mockEvents.push(`move ${this.uri} -> ${target.uri} ${JSON.stringify(options)}`);
      mockExisting.delete(this.uri);
      mockExisting.add(target.uri);
      if (this.uri === shrunk) mockSizes.set(target.uri, { width: 1920, height: 2560 });
      this.uri = target.uri;
    }
    async copy(target: { uri: string }) {
      mockExisting.add(target.uri);
      mockSizes.set(target.uri, mockSizes.get(this.uri)!);
    }
    delete() {
      if (!this.uri.endsWith(".original")) mockEvents.push(`delete ${this.uri}`);
      mockExisting.delete(this.uri);
    }
  },
}));
jest.mock("expo-image-manipulator", () => {
  const image = (size: { width: number; height: number }) => ({ ...size, release: jest.fn(), saveAsync: mockSave });
  return {
    SaveFormat: { JPEG: "jpeg" },
    ImageManipulator: {
      manipulate: (input: string | object) => ({
        renderAsync: async () => {
          if (typeof input === "string") mockDecode(input);
          if (typeof input === "string" && !mockExisting.has(input)) throw new Error("missing file");
          return image(mockSizes.get(input as string) ?? { width: 0, height: 0 });
        },
        resize: (size: object) => {
          mockResize(size);
          return { renderAsync: async () => image({ width: 1, height: 1 }) };
        },
        release: jest.fn(),
      }),
    },
  };
});

const original = "file:///documents/photos/scan.jpeg";
const shrunk = "file:///cache/ImageManipulator/small.jpg";

beforeEach(() => {
  jest.clearAllMocks();
  mockExisting.clear();
  mockEvents.length = 0;
  mockSizes.clear();
  mockSettings.clear();
  mockHeaderSizes.clear();
  mockChecked.clear();
  mockMoveFailure = false;
  mockFolderFailure = false;
  mockExisting.add(original);
  mockSizes.set(original, { width: 6048, height: 8064 });
  mockSaveToPhotos.mockResolvedValue(true);
  mockRequestPermissions.mockResolvedValue({ granted: true });
  mockCreateAsset.mockImplementation(async (uri: string) => {
    mockEvents.push(`photos ${uri}`);
  });
  mockSave.mockImplementation(async () => {
    mockExisting.add(shrunk);
    return { uri: shrunk };
  });
});

it("adds a saved camera original to Photos before replacing it with a copy at the local retention size", async () => {
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);

  expect(mockRequestPermissions).toHaveBeenCalledWith(true);
  expect(mockResize).toHaveBeenCalledWith({ height: 2560 });
  expect(mockSave).toHaveBeenCalledWith({ format: "jpeg", compress: 0.85 });
  expect(mockEvents).toEqual([`photos ${original}`, `move ${shrunk} -> ${original} {"overwrite":true}`]);
  expect(mockReportError).not.toHaveBeenCalled();
});

it.each([
  ["a wall-label photo", "label", true, true],
  ["the setting is off", "full", false, true],
  ["Photos access is declined", "detail", true, false],
] as const)("shrinks without adding to Photos when %s", async (_, kind, enabled, granted) => {
  mockSaveToPhotos.mockResolvedValue(enabled);
  mockRequestPermissions.mockResolvedValue({ granted });

  await keepPhotos([{ path: "photos/scan.jpeg", kind }]);

  expect(mockCreateAsset).not.toHaveBeenCalled();
  expect(mockEvents).toEqual([`move ${shrunk} -> ${original} {"overwrite":true}`]);
});

it("keeps the full original when Photos fails for a reason other than permission", async () => {
  const failure = new Error("Photos unavailable");
  mockCreateAsset.mockRejectedValue(failure);

  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);

  expect(mockSave).not.toHaveBeenCalled();
  expect(mockEvents).toEqual([]);
  expect(mockExisting.has(original)).toBe(true);
  expect(mockReportError).toHaveBeenCalledWith(failure, "photos.save_original");
});

it("leaves photos already at the kept size alone", async () => {
  mockSizes.set(original, { width: 2560, height: 1920 });

  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);

  expect(mockRequestPermissions).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockEvents).toEqual([]);
});

it("skips a photo deleted before or while it is resized, and still keeps the rest", async () => {
  const other = "file:///documents/photos/other.jpeg";
  mockExisting.add(other);
  mockSizes.set(other, { width: 8064, height: 6048 });
  mockCreateAsset.mockImplementation(async (uri: string) => {
    mockEvents.push(`photos ${uri}`);
    if (uri === other) mockExisting.delete(other);
  });

  await keepPhotos([
    { path: "photos/missing.jpeg", kind: "full" },
    { path: "photos/other.jpeg", kind: "full" },
    { path: "photos/scan.jpeg", kind: "full" },
  ]);

  expect(mockEvents).toEqual([
    `photos ${other}`,
    `delete ${shrunk}`,
    `photos ${original}`,
    `move ${shrunk} -> ${original} {"overwrite":true}`,
  ]);
  expect(mockReportError).not.toHaveBeenCalled();
});

it("shrinks a large library pick and removes the picker's copy, but returns a small pick as is", async () => {
  const pick = "file:///cache/ImagePicker/pick.jpeg";
  mockExisting.add(pick);
  mockSizes.set(pick, { width: 4032, height: 3024 });

  await expect(shrinkLibraryPhoto(pick)).resolves.toBe(shrunk);
  expect(mockResize).toHaveBeenCalledWith({ width: 2560 });
  expect(mockEvents).toEqual([`delete ${pick}`]);
  expect(mockCreateAsset).not.toHaveBeenCalled();

  const small = "file:///cache/ImagePicker/small.jpeg";
  mockExisting.add(small);
  mockSizes.set(small, { width: 1200, height: 900 });
  await expect(shrinkLibraryPhoto(small)).resolves.toBe(small);
});

it("retries a failed resize without adding the original to Photos twice", async () => {
  mockSave.mockRejectedValueOnce(new Error("Resize failed"));
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);
  expect(mockExisting.has(original)).toBe(true);
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);
  expect(mockCreateAsset).toHaveBeenCalledTimes(1);
  expect(mockSave).toHaveBeenCalledTimes(2);
  expect(mockSizes.get(original)).toEqual({ width: 1920, height: 2560 });
});

it("serializes startup and save requests for the same photo", async () => {
  await Promise.all([
    keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]),
    keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]),
  ]);
  expect(mockCreateAsset).toHaveBeenCalledTimes(1);
  expect(mockSave).toHaveBeenCalledTimes(1);
});

it("restores the original if replacing the app copy fails after removing its destination", async () => {
  mockMoveFailure = true;
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);
  expect(mockExisting.has(original)).toBe(true);
  expect(mockExisting.has(shrunk)).toBe(false);
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "photos.keep");
  mockMoveFailure = false;
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);
  expect(mockCreateAsset).toHaveBeenCalledTimes(1);
  expect(mockSizes.get(original)).toEqual({ width: 1920, height: 2560 });
  expect(mockExisting.has(`${original}.original`)).toBe(false);
});

it("recovers an interrupted file replacement on the next pass", async () => {
  mockExisting.delete(original);
  mockExisting.add(`${original}.original`);
  mockSettings.set("kept-photo:photos/scan.jpeg", "exported");
  await keepPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);
  expect(mockExisting.has(original)).toBe(true);
  expect(mockCreateAsset).not.toHaveBeenCalled();
  expect(mockSizes.get(original)).toEqual({ width: 1920, height: 2560 });
});

it("reports an original held back from Photos so a later pass retries it, without decoding it when its header is readable", async () => {
  mockCreateAsset.mockRejectedValue(new Error("Photos unavailable"));
  mockHeaderSizes.set(original, { width: 6048, height: 8064 });

  await expect(keepStoredPhotos([{ path: "photos/scan.jpeg", kind: "full" }])).resolves.toEqual(
    new Set(["photos/scan.jpeg"]),
  );
  await keepStoredPhotos([{ path: "photos/scan.jpeg", kind: "full" }]);

  expect(mockCreateAsset).toHaveBeenCalledTimes(2);
  expect(mockDecode).not.toHaveBeenCalled();
  expect(mockExisting.has(original)).toBe(true);
});

it("still shrinks a photo that an earlier pass only got as far as adding to Photos", async () => {
  mockSettings.set("kept-photo:photos/scan.jpeg", "exported");
  // The rechecks would open a short list in full anyway, so start them elsewhere.
  const settled = settledPhotos(10);
  mockExisting.add(original);
  jest.spyOn(Math, "random").mockReturnValue(0);

  await keepStoredPhotos([...settled, { path: "photos/scan.jpeg", kind: "full" }]);
  jest.mocked(Math.random).mockRestore();

  expect(mockSizes.get(original)).toEqual({ width: 1920, height: 2560 });
  expect(mockCreateAsset).not.toHaveBeenCalled();
  expect(mockSettings.get("kept-photo:photos/scan.jpeg")).toBe("1000:123");
});

it("settles a photo whose header is within the kept size without decoding it", async () => {
  mockHeaderSizes.set(original, { width: 2560, height: 1920 });

  await expect(keepStoredPhotos([{ path: "photos/scan.jpeg", kind: "full" }])).resolves.toEqual(new Set());

  expect(mockDecode).not.toHaveBeenCalled();
  expect(mockSettings.get("kept-photo:photos/scan.jpeg")).toBe("1000:123");
});

it("forgets receipts for removed photos but keeps those still on the phone or mid-replace", async () => {
  mockExisting.add("file:///documents/photos/swapping.jpeg.original");
  mockSettings.set("kept-photo:photos/scan.jpeg", "1000:123");
  mockSettings.set("kept-photo:photos/swapping.jpeg", "exported");
  mockSettings.set("kept-photo:photos/removed.jpeg", "exported");
  mockSettings.set("existing-photo-originals", "[]");

  await keepStoredPhotos([]);

  expect([...mockSettings.keys()]).toEqual([
    "kept-photo:photos/scan.jpeg",
    "kept-photo:photos/swapping.jpeg",
    "existing-photo-originals",
  ]);
});

/** Photos an earlier pass settled: at the kept size, with a receipt that matches the file. */
function settledPhotos(count: number) {
  mockExisting.clear();
  return Array.from({ length: count }, (_, index) => {
    const path = `photos/${index}.jpeg`;
    const uri = `file:///documents/${path}`;
    mockExisting.add(uri);
    mockSizes.set(uri, { width: 1920, height: 2560 });
    mockSettings.set(`kept-photo:${path}`, "1000:123");
    return { path, uri, kind: "full" as const };
  });
}

it("checks only a few files of a collection an earlier pass settled", async () => {
  const photos = settledPhotos(200);

  await expect(keepStoredPhotos(photos)).resolves.toEqual(new Set());

  expect(photos.filter(({ uri }) => mockChecked.has(uri))).toHaveLength(3);
  expect(mockSettings.size).toBe(200);
});

it("finds a settled photo that was replaced outside the app once a pass starts near it", async () => {
  const photos = settledPhotos(10);
  const replaced = photos[1]!;
  mockSizes.set(replaced.uri, { width: 6048, height: 8064 });
  mockSettings.set(`kept-photo:${replaced.path}`, "9000:99");
  const random = jest.spyOn(Math, "random");

  random.mockReturnValue(0.5);
  await keepStoredPhotos(photos);
  expect(mockResize).not.toHaveBeenCalled();

  // The last start position wraps round to the first photos.
  random.mockReturnValue(0.99);
  await keepStoredPhotos(photos);
  random.mockRestore();

  expect(mockSizes.get(replaced.uri)).toEqual({ width: 1920, height: 2560 });
  expect(mockSettings.get(`kept-photo:${replaced.path}`)).toBe("1000:123");
});

describe("when a receipt says a photo is settled but its files do not", () => {
  beforeEach(() => jest.spyOn(Math, "random").mockReturnValue(0));
  afterEach(() => jest.mocked(Math.random).mockRestore());

  it("restores the original of a replacement that was interrupted", async () => {
    const photos = settledPhotos(20);
    const { uri } = photos[10]!;
    mockExisting.delete(uri);
    mockExisting.add(`${uri}.original`);

    await keepStoredPhotos(photos);

    expect(mockExisting.has(uri)).toBe(true);
    expect(mockExisting.has(`${uri}.original`)).toBe(false);
  });

  it("removes the original left beside a finished replacement", async () => {
    const photos = settledPhotos(20);
    const { uri } = photos[10]!;
    mockExisting.add(`${uri}.original`);

    await keepStoredPhotos(photos);

    expect(mockExisting.has(uri)).toBe(true);
    expect(mockExisting.has(`${uri}.original`)).toBe(false);
  });

  it("forgets the receipt of a photo whose file is gone, so a restored file is checked again", async () => {
    const photos = settledPhotos(20);
    const { path, uri } = photos[10]!;
    mockExisting.delete(uri);

    await keepStoredPhotos(photos);
    expect(mockSettings.has(`kept-photo:${path}`)).toBe(false);

    mockExisting.add(uri);
    mockSizes.set(uri, { width: 6048, height: 8064 });
    await keepStoredPhotos(photos);
    expect(mockSizes.get(uri)).toEqual({ width: 1920, height: 2560 });
  });
});

it("checks every photo in full and keeps their receipts when a folder cannot be read", async () => {
  const photos = settledPhotos(20);
  for (const { uri } of photos) mockSizes.set(uri, { width: 6048, height: 8064 });
  for (const { path } of photos) mockSettings.set(`kept-photo:${path}`, "9000:99");
  mockFolderFailure = true;

  await expect(keepStoredPhotos(photos)).resolves.toEqual(new Set());

  expect(photos.every(({ uri }) => mockSizes.get(uri)?.height === 2560)).toBe(true);
  expect(mockSettings.size).toBe(20);
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "photos.read_folder", { level: "warning" });
});

it("lets other work run between photos and leaves one deleted meanwhile alone", async () => {
  const photos = settledPhotos(20);
  mockSettings.clear();
  let clock = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (clock += 5));
  const deleted = photos.at(-1)!;
  setTimeout(() => mockExisting.delete(deleted.uri), 0);

  await keepStoredPhotos(photos);
  jest.mocked(performance.now).mockRestore();

  expect(mockExisting.has(deleted.uri)).toBe(false);
  expect(mockSettings.size).toBe(19);
  expect(mockReportError).not.toHaveBeenCalled();
});
