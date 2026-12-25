import { createHash } from "node:crypto";

import type { WidgetArtwork } from "./widget-collection";
import { defaultWidgetSettings } from "./widget-settings";

type StoredFile = { text: string; modified: number };
const mockDisk = new Map<string, StoredFile>();
let mockClock = 0;
/** Names of files that cannot be written for lack of space. */
const mockFull = new Set<string>();
const mockWritten = jest.fn();
const mockReload = jest.fn();
const mockCopy = jest.fn();
const mockDownload = jest.fn();
const mockDecoded = jest.fn();
const mockCopied = jest.fn();
const mockListed = jest.fn();
const mockDeleting = jest.fn();
/** Holds up a copy while it is made or moved into the shared folder. */
const mockSaving = jest.fn();
const mockMoving = jest.fn();
const mockReportError = jest.fn();
let mockOwner = "one";
const mockConstants = { expoConfig: { version: "1.0.5" }, platform: { ios: { buildNumber: "40" } } };
const mockHash = (value: string) => createHash("sha256").update(value).digest("hex");
const mockStore = (uri: string, text: string) => mockDisk.set(uri, { text, modified: ++mockClock });

jest.mock("@/lib/account/owner-store", () => ({ getLocalOwner: () => mockOwner }));
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
jest.mock("expo-constants", () => ({ __esModule: true, default: mockConstants }));
jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, value: string) => mockHash(value),
}));
jest.mock("expo-widgets", () => ({ widgetsDirectory: "shared" }));
jest.mock("./artlog-widget", () => ({ artlogWidget: { reload: () => mockReload() } }));
jest.mock("expo-asset", () => ({ Asset: { fromModule: () => ({ downloadAsync: () => mockDownload() }) } }));
jest.mock("@/lib/files/local-image", () => ({
  loadLocalImage: async (uri: string) => {
    mockDecoded(uri);
    return { width: 3, height: 2, release() {} };
  },
}));
jest.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: () => ({
      crop() {
        return this;
      },
      resize() {
        return this;
      },
      release() {},
      renderAsync: async () => ({
        release() {},
        saveAsync: async () => {
          await mockSaving();
          mockStore("cache/copy.jpg", "a smaller copy");
          mockCopied();
          return { uri: "cache/copy.jpg" };
        },
      }),
    }),
  },
}));
jest.mock("expo-file-system", () => {
  class Entry {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
  }
  class File extends Entry {
    get exists() {
      return mockDisk.has(this.uri);
    }
    get size() {
      return mockDisk.get(this.uri)?.text.length ?? 0;
    }
    get modificationTime() {
      return mockDisk.get(this.uri)?.modified ?? null;
    }
    textSync() {
      const file = mockDisk.get(this.uri);
      if (!file) throw new Error("No such file");
      return file.text;
    }
    bytesSync() {
      return new TextEncoder().encode(this.textSync());
    }
    writeSync(text: string) {
      if (mockFull.has(this.name)) throw new Error("No space left on device");
      mockWritten(this.name);
      mockStore(this.uri, text);
    }
    delete() {
      mockDeleting();
      if (!mockDisk.delete(this.uri)) throw new Error("No such file");
    }
    async copy(target: File) {
      await mockCopy(this.uri, target.uri);
      if (target.exists) throw new Error("An item with the same name already exists");
      mockStore(target.uri, "");
    }
    async move(target: File) {
      await mockMoving();
      mockStore(target.uri, this.textSync());
      this.delete();
    }
  }
  class Directory extends Entry {
    create() {}
    listAsRecords() {
      mockListed();
      return [...mockDisk.keys()].flatMap((uri) =>
        uri.startsWith(`${this.uri}/`) && !uri.slice(this.uri.length + 1).includes("/") ? [{ uri }] : [],
      );
    }
    list() {
      return this.listAsRecords().map(({ uri }) => new File(uri));
    }
  }
  return { File, Directory, Paths: { document: { uri: "documents" } } };
});

const font = "shared/artlog/space-grotesk-semibold.ttf";
const manifest = "shared/artlog/collection.json";
const record = "shared/artlog/published.json";
const copies = () => [...mockDisk.keys()].filter((uri) => /^shared\/artlog\/[a-f0-9]{64}\.jpg$/.test(uri));
const shown = () =>
  (JSON.parse(mockDisk.get(manifest)!.text).entries as { label: string; small: { image?: { uri: string } } }[]).map(
    ({ label, small }) => ({ title: label.split(".")[0], uri: small.image?.uri }),
  );
const artwork = (id: string, ...paths: string[]): WidgetArtwork => {
  for (const path of paths) mockStore(`documents/${path}`, `the photo at ${path}`);
  return { id, title: id, artist: "Monet", paths };
};

/** Each launch loads the modules again, as the app does. */
function launch() {
  let storage!: typeof import("./widget-storage");
  let createWidgetPublisher!: typeof import("./widget-publisher").createWidgetPublisher;
  jest.isolateModules(() => {
    storage = jest.requireActual("./widget-storage");
    ({ createWidgetPublisher } = jest.requireActual("./widget-publisher"));
  });
  const publisher = createWidgetPublisher({
    build: storage.widgetBuild,
    read: storage.readPublishedWidget,
    readEntries: storage.readWidgetEntries,
    prepare: storage.prepareWidgetPhoto,
    write: storage.writePublishedWidget,
    reload: storage.reloadWidget,
    remove: storage.removeWidgetPhotos,
    prune: storage.pruneWidgetPhotos,
    currentOwner: () => mockOwner,
  });
  const publish = (artworks: WidgetArtwork[]) => publisher.publish(mockOwner, artworks, defaultWidgetSettings);
  return { ...storage, publish };
}

const tick = () => new Promise(setImmediate);
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

beforeEach(() => {
  jest.replaceProperty(globalThis as typeof globalThis & { __DEV__: boolean }, "__DEV__", false);
  mockDisk.clear();
  mockFull.clear();
  mockOwner = "one";
  mockConstants.platform.ios.buildNumber = "40";
  jest.clearAllMocks();
  mockListed.mockReset();
  mockDeleting.mockReset();
  mockSaving.mockReset();
  mockMoving.mockReset();
  mockDownload.mockResolvedValue({ localUri: "cache/font.ttf" });
});

it("copies the widget font once when the widget and the Live Activity ask at the same time", async () => {
  const { prepareWidgetFont } = launch();
  await Promise.all([prepareWidgetFont(), prepareWidgetFont()]);
  expect(mockCopy).toHaveBeenCalledTimes(1);
  expect(mockDisk.has(font)).toBe(true);
});

it("tries again after a failed copy", async () => {
  const { prepareWidgetFont } = launch();
  mockDownload.mockResolvedValueOnce({ localUri: null });
  await expect(prepareWidgetFont()).rejects.toThrow("Widget font is unavailable");
  await prepareWidgetFont();
  expect(mockDisk.has(font)).toBe(true);
});

it("reads and writes nothing for an unchanged collection, on a return to the app or the next launch", async () => {
  const works = [artwork("lilies", "lilies.jpg"), artwork("bridge", "bridge.jpg")];
  const app = launch();
  await app.publish(works);
  expect(shown().map(({ title }) => title)).toEqual(["lilies", "bridge"]);
  // A widget added at any later time finds every painting without the app's help.
  expect(shown().map(({ uri }) => uri)).toEqual(copies());
  jest.clearAllMocks();

  // Saving storage rewrites a photo in place with the same picture.
  mockStore("documents/lilies.jpg", "the same picture, smaller");
  await app.publish(works);
  expect(mockReload).not.toHaveBeenCalled();
  expect(await launch().publish(works)).toEqual({ ready: works.map((work) => expect.objectContaining(work)) });
  expect(mockReload).toHaveBeenCalledTimes(1);
  expect(mockDecoded).not.toHaveBeenCalled();
  expect(mockWritten).not.toHaveBeenCalled();
});

it("copies only an edited crop, and deletes the copy it replaces", async () => {
  const bridge = artwork("bridge", "bridge.jpg");
  await launch().publish([artwork("lilies", "lilies.jpg"), bridge]);
  const [before, kept] = shown();
  mockDecoded.mockClear();

  await launch().publish([artwork("lilies", "lilies-edited.jpg"), bridge]);
  expect(mockDecoded.mock.calls).toEqual([["documents/lilies-edited.jpg"]]);
  expect(shown()[1]).toEqual(kept);
  expect(copies()).toHaveLength(2);
  expect(copies()).not.toContain(before.uri);
});

it.each<[string, () => void]>([
  [
    "the shared folder was emptied",
    () => mockDisk.forEach((_, uri) => uri.startsWith("shared") && mockDisk.delete(uri)),
  ],
  ["the record was cut short", () => mockStore(record, mockDisk.get(record)!.text.slice(0, 40))],
  ["another version of the app wrote the widget", () => mockStore(manifest, "{}")],
])("publishes everything again after %s", async (_reason, damage) => {
  const works = [artwork("lilies", "lilies.jpg"), artwork("bridge", "bridge.jpg")];
  const app = launch();
  await app.publish(works);
  const expected = shown();

  damage();
  await launch().publish(works);
  expect(shown()).toEqual(expected);
  expect(copies()).toEqual(expect.arrayContaining(expected.map(({ uri }) => uri)));
});

it("redraws after an app update without copying photos again, and clears out copies nobody uses", async () => {
  const works = [artwork("lilies", "lilies.jpg")];
  await launch().publish(works);
  mockStore(`shared/artlog/${mockHash("left by an interrupted publish")}.jpg`, "");
  jest.clearAllMocks();

  mockConstants.platform.ios.buildNumber = "41";
  await launch().publish(works);
  expect(mockReload).toHaveBeenCalledTimes(1);
  expect(mockDecoded).not.toHaveBeenCalled();
  expect(copies()).toEqual(shown().map(({ uri }) => uri));
});

it("keeps nothing of the previous account", async () => {
  const works = [artwork("lilies", "lilies.jpg")];
  const app = launch();
  await app.publish(works);
  app.clearWidgetCollection();
  expect(shown()).toEqual([{ title: "Your art here", uri: undefined }]);
  expect(copies()).toEqual([]);
  expect(mockDisk.has(record)).toBe(false);

  // The account changes while a photo is being copied.
  mockCopied.mockImplementationOnce(() => {
    mockOwner = "two";
    app.clearWidgetCollection();
  });
  expect(await app.publish(works)).toBeUndefined();
  expect(copies()).toEqual([]);

  await app.publish([artwork("bridge", "bridge.jpg")]);
  expect(shown()).toEqual([{ title: "bridge", uri: copies()[0] }]);
  expect(copies()).toHaveLength(1);
});

it("keeps no pictures of the previous account when the app closed before it could clear the widget", async () => {
  const lilies = artwork("lilies", "lilies.jpg");
  const app = launch();
  await app.publish([lilies]);
  // The app closes while a second picture waits for a third to be copied, just after the account changed.
  mockSaving.mockResolvedValueOnce(undefined).mockReturnValueOnce(new Promise(() => {}));
  void app.publish([lilies, artwork("poppies", "poppies.jpg"), artwork("haystacks", "haystacks.jpg")]);
  while (copies().length < 2) await tick();

  mockOwner = "two";
  await launch().publish([]);
  expect(copies()).toEqual([]);
  expect(mockDisk.get(record)!.text).not.toContain("lilies");
});

it("shows nothing of the previous account when the app closed while it cleared the widget", async () => {
  const app = launch();
  await app.publish([artwork("lilies", "lilies.jpg")]);
  mockOwner = "two";
  mockDeleting.mockImplementationOnce(() => {
    throw new Error("The app closed");
  });
  expect(() => app.clearWidgetCollection()).toThrow("The app closed");
  expect(shown()).toEqual([{ title: "Your art here", uri: undefined }]);

  await launch().publish([]);
  expect(copies()).toEqual([]);
  expect(mockDisk.get(record)!.text).not.toContain("lilies");
});

it("leaves no copies of a choice that was taken back before it was published", async () => {
  const visit = [artwork("lilies", "lilies.jpg"), artwork("bridge", "bridge.jpg")];
  const others = Array.from({ length: 4 }, (_, index) => artwork(`other-${index}`, `other-${index}.jpg`));
  const app = launch();
  await app.publish(visit);
  mockSaving
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(new Promise(() => {}));
  void app.publish([...visit, ...others]);
  while (copies().length < 4) await tick();
  await app.publish(visit);
  expect(copies()).toHaveLength(2);

  // A copy that was finished later has nobody to delete it until the next launch.
  mockStore(`shared/artlog/${mockHash("finished later")}.jpg`, "");
  await launch().publish(visit);
  expect(new Set(copies())).toEqual(new Set(shown().map(({ uri }) => uri)));
});

it("shows every picture after two updates copied the same photo and the app closed between them", async () => {
  const lilies = artwork("lilies", "lilies.jpg");
  const [first, second] = [gate(), gate()];
  mockSaving.mockReturnValueOnce(first.opened).mockReturnValueOnce(second.opened);
  const app = launch();
  void app.publish([lilies]);
  while (mockSaving.mock.calls.length === 0) await tick();
  void app.publish([{ ...lilies, title: "Water Lilies" }]);
  while (mockSaving.mock.calls.length < 2) await tick();
  first.open();
  while (copies().length === 0) await tick();
  const works = [{ ...lilies, title: "Nymphéas" }];
  await app.publish(works);

  // The second copy has deleted the first and never arrives.
  mockMoving.mockReturnValueOnce(new Promise(() => {}));
  second.open();
  while (copies().length > 0) await tick();
  await launch().publish(works);
  expect(copies()).toEqual(shown().map(({ uri }) => uri));
});

it.each([
  ["", () => {}],
  [" while another one is too many", () => mockStore(`shared/artlog/${mockHash("too many")}.jpg`, "")],
  [
    " although the shared folder cannot be read",
    () =>
      mockListed.mockImplementationOnce(() => {
        throw new Error("Operation not permitted");
      }),
  ],
])("brings back a copy that is gone%s", async (_, alsoHappens) => {
  const works = [artwork("lilies", "lilies.jpg"), artwork("bridge", "bridge.jpg")];
  await launch().publish(works);
  mockDisk.delete(shown()[1].uri!);
  alsoHappens();
  await launch().publish(works);
  expect(new Set(copies())).toEqual(new Set(shown().map(({ uri }) => uri)));
});

it("keeps the thumbnails of an open visit apart from the widget's copies", async () => {
  const lilies = artwork("lilies", "lilies.jpg");
  const old = `shared/artlog/visit-${mockHash("lilies")}.jpg`;
  mockStore(old, "");
  const app = launch();
  const thumbnails = await app.prepareVisitThumbnails(lilies.paths);
  expect(thumbnails).toEqual([expect.stringMatching(/^shared\/artlog\/visit\/[a-f0-9]{64}\.jpg$/)]);

  await app.publish([lilies]);
  app.pruneVisitThumbnails(thumbnails);
  app.clearWidgetCollection();
  expect(mockDisk.has(thumbnails[0])).toBe(true);
  expect(mockDisk.has(old)).toBe(false);
  await app.publish([lilies]);
  app.pruneVisitThumbnails([]);
  expect(mockDisk.has(thumbnails[0])).toBe(false);
  expect(copies()).toHaveLength(1);

  // An app that closed at the end of its first publish has not deleted the old one yet.
  mockStore(old, "");
  await launch().publish([lilies]);
  expect(mockDisk.has(old)).toBe(false);
});

it("leaves a photo it cannot read out of the visit's thumbnails, and reports one it cannot write", async () => {
  const { paths } = artwork("lilies", "damaged.jpg", "bridge.jpg", "poppies.jpg", "haystacks.jpg");
  const { prepareVisitThumbnails } = launch();
  mockDecoded.mockImplementationOnce(() => {
    throw new Error("Corrupted image data");
  });
  expect(await prepareVisitThumbnails(paths.slice(0, 2))).toHaveLength(1);
  expect(mockReportError).not.toHaveBeenCalled();

  const full = new Error("No space left on device");
  mockSaving.mockRejectedValueOnce(full).mockRejectedValueOnce(new Error("No space left on device"));
  expect(await prepareVisitThumbnails(paths.slice(1))).toHaveLength(1);
  expect(mockReportError.mock.calls).toEqual([[full, "visit.live-activity.thumbnails", { level: "warning" }]]);
});

it("leaves a photo it cannot read out of the widget without calling that a failure", async () => {
  mockDecoded.mockImplementationOnce(() => {
    throw new Error("Corrupted image data");
  });
  const result = await launch().publish([artwork("damaged", "damaged.jpg"), artwork("lilies", "lilies.jpg")]);
  expect(result).toEqual({ ready: [expect.objectContaining({ id: "lilies" })] });
});

it.each([
  ["save", mockSaving],
  ["move", mockMoving],
])("shows the other paintings when a full phone cannot %s a copy, and says so until it can", async (_step, write) => {
  const works = [artwork("lilies", "lilies.jpg"), artwork("bridge", "bridge.jpg")];
  const full = new Error("No space left on device");
  write.mockRejectedValueOnce(full).mockResolvedValueOnce(undefined).mockRejectedValueOnce(full);
  const app = launch();
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await app.publish(works)).toEqual({ ready: [expect.objectContaining({ id: "bridge" })], failure: full });
    expect(shown().map(({ title }) => title)).toEqual(["bridge"]);
  }

  expect(await app.publish(works)).toEqual({ ready: works.map((work) => expect.objectContaining(work)) });
  expect(shown().map(({ title }) => title)).toEqual(["lilies", "bridge"]);
});

it("recovers from a full phone", async () => {
  const works = [artwork("lilies", "lilies.jpg")];
  mockFull.add("collection.json");
  const app = launch();
  await expect(app.publish(works)).rejects.toThrow("No space left on device");
  expect(mockReload).not.toHaveBeenCalled();

  mockFull.clear();
  mockFull.add("published.json");
  await app.publish(works);
  expect(shown()).toEqual([{ title: "lilies", uri: copies()[0] }]);

  // Without the record, the next launch checks the photos but leaves an identical manifest alone.
  mockFull.add("collection.json");
  await expect(launch().publish(works)).resolves.toMatchObject({ ready: [{ id: "lilies" }] });

  // The record goes even when the widget cannot be emptied for the next account.
  mockFull.delete("published.json");
  const next = launch();
  await next.publish(works);
  expect(mockDisk.has(record)).toBe(true);
  expect(() => next.clearWidgetCollection()).toThrow("No space left on device");
  expect(mockDisk.has(record)).toBe(false);
});
