import type { MuseumEntry } from "@/shared/offline/types";
import { encodeOrbFeatures } from "@/shared/orb/features";
import { makeSyntheticPair } from "@/shared/orb/test-fixtures";

import { identifyOffline } from "./identify-offline";
import type { LocalPackage, MuseumDownload } from "./model";

const mockRead = jest.fn();
const mockUnreadable = jest.fn((_entry: unknown) => false);
const mockRecognize = jest.fn();
const mockReportError = jest.fn();
let mockDownloads: Record<string, MuseumDownload> = {};
jest.mock("./storage", () => ({
  museumDownloads: {
    hydrate: async () => {},
    getSnapshot: () => ({ downloads: mockDownloads }),
  },
  readEntries: (...args: unknown[]) => mockRead(...args),
  decodeEntry: (entry: unknown) => {
    if (mockUnreadable(entry)) throw new Error("Invalid string. Length must be a multiple of 4");
    return entry;
  },
}));
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));
jest.mock("@/shared/offline/recognition", () => ({
  ...jest.requireActual("@/shared/offline/recognition"),
  recognizeEntries: (...args: unknown[]) => mockRecognize(...args),
}));

const { modelVersion } = jest.requireActual<{ modelVersion: string }>("@/shared/model/model-version.json");
const capture = {
  vector: [1, 0],
  descriptors: new ArrayBuffer(0),
  keypoints: new ArrayBuffer(0),
  modelVersion,
};
const downloaded = (id: string, packModelVersion = modelVersion): MuseumDownload => ({
  museum: { id } as never,
  status: "ready",
  completed: 1,
  active: {
    manifest: {
      modelVersion: packModelVersion,
      chunks: [{ url: "", size: 1, sha256: "" }],
    },
    folder: `${id}-v1`,
  } as unknown as LocalPackage,
});
const entry = (objectId: string, vector: number[]) =>
  ({
    vectors: [vector],
    candidate: { object: { _id: objectId }, similarity: 0 },
  }) as unknown as MuseumEntry;
const rankedIds = () => (mockRecognize.mock.calls[0][1] as MuseumEntry[]).map((match) => match.candidate.object._id);

beforeEach(() => {
  mockRead.mockReset();
  mockRecognize.mockReset().mockReturnValue(undefined);
  mockUnreadable.mockReset().mockReturnValue(false);
  mockReportError.mockReset();
});
afterEach(() => jest.restoreAllMocks());

it("keeps matching the remaining museums when one downloaded package cannot be read", async () => {
  mockDownloads = {
    damaged: downloaded("damaged"),
    intact: downloaded("intact"),
  };
  mockRead.mockImplementation(async (pack: LocalPackage) => {
    if (pack.folder === "damaged-v1") {
      throw new Error("Unexpected end of JSON input");
    }
    return [entry("obj-intact", [1, 0])];
  });
  mockRecognize.mockReturnValue({ outcome: "confident" });

  expect(await identifyOffline(capture)).toEqual({ outcome: "confident" });
  expect(rankedIds()).toEqual(["obj-intact"]);
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "capture.offline_package_unreadable", {
    level: "warning",
    data: { chunk_count: 1 },
  });
  expect(JSON.stringify(mockReportError.mock.calls)).not.toContain("damaged-v1");
});

it("gives no answer when a shortlisted work cannot be read, because a missing rival can make the wrong work look certain", async () => {
  mockDownloads = { one: downloaded("one") };
  mockRead.mockResolvedValue([
    entry("obj-damaged", [1, 0]),
    entry("obj-damaged-too", [2, 1]),
    entry("obj-rival", [1, 1]),
  ]);
  mockUnreadable.mockImplementation((value) => (value as MuseumEntry).candidate.object._id !== "obj-rival");
  mockRecognize.mockReturnValue({ outcome: "confident" });

  expect(await identifyOffline(capture)).toBeUndefined();
  expect(mockRecognize).not.toHaveBeenCalled();
  expect(mockReportError.mock.calls).toEqual([
    [expect.any(Error), "capture.offline_reference_unreadable", { level: "warning" }],
  ]);
});

it("lets waiting timers run once the JS thread has been held for a frame, and not sooner", async () => {
  mockDownloads = { one: downloaded("one") };
  mockRead.mockResolvedValue([entry("obj-one", [1, 0])]);
  const clock = jest.spyOn(performance, "now").mockReturnValue(0);
  const timer = jest.fn();
  mockRecognize.mockImplementation(async (_payload: unknown, _entries: unknown, pause: () => Promise<void>) => {
    setTimeout(timer, 0);
    clock.mockReturnValue(10);
    await pause();
    expect(timer).not.toHaveBeenCalled();
    clock.mockReturnValue(30);
    await pause();
    expect(timer).toHaveBeenCalledTimes(1);
    // The next frame counts from the pause, not from the start of the scan.
    setTimeout(timer, 0);
    clock.mockReturnValue(40);
    await pause();
    expect(timer).toHaveBeenCalledTimes(1);
  });

  await identifyOffline(capture);
  expect(mockRecognize).toHaveBeenCalledTimes(1);
});

it("lets waiting timers run while the shortlist is unpacked", async () => {
  mockDownloads = { one: downloaded("one") };
  mockRead.mockResolvedValue([entry("obj-one", [1, 0]), entry("obj-two", [1, 1])]);
  let now = 0;
  jest.spyOn(performance, "now").mockImplementation(() => now);
  const timer = jest.fn();
  const timersRunBeforeEach: number[] = [];
  mockUnreadable.mockImplementation(() => {
    timersRunBeforeEach.push(timer.mock.calls.length);
    setTimeout(timer, 0);
    now += 20;
    return false;
  });

  await identifyOffline(capture);
  expect(timersRunBeforeEach).toEqual([0, 1]);
});

it("ranks across every package built for the bundled model and skips the others", async () => {
  mockDownloads = {
    one: downloaded("one"),
    two: downloaded("two"),
    stale: downloaded("stale", "previous-model"),
  };
  mockRead.mockImplementation(async (pack: LocalPackage) => [
    pack.folder === "one-v1" ? entry("obj-far", [0, 1]) : entry("obj-near", [1, 0]),
  ]);

  await identifyOffline(capture);
  expect(rankedIds()).toEqual(["obj-near", "obj-far"]);
  expect(mockRead).toHaveBeenCalledTimes(2);
});

it("ranks only crops with enough features to verify, keeping their scores aligned", async () => {
  mockDownloads = { one: downloaded("one") };
  mockRead.mockResolvedValue([entry("obj-half", [1, 1]), entry("obj-whole-photo", [0, 1])]);
  const sparse = { vector: [1, 0], ...encodeOrbFeatures(makeSyntheticPair({ count: 10 }).query), square: [] };
  const alternate = { vector: [0, 1], ...encodeOrbFeatures(makeSyntheticPair({ count: 120 }).query), square: [] };

  await identifyOffline({ ...capture, alternates: [sparse, alternate] });
  expect(rankedIds()).toEqual(["obj-whole-photo", "obj-half"]);
  expect(mockRecognize.mock.calls[0][0].alternates).toHaveLength(1);
  expect(mockRecognize.mock.calls[0][0].alternates?.[0]).toBe(alternate);
  expect(mockRecognize.mock.calls[0][1][0].candidate.cropScores).toEqual([0, 1]);
});
