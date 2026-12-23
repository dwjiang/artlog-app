import { ConvexError } from "convex/values";

import { chooseCrop, RANK_TIMEOUT_MS } from "./crop-choice";
import type { PreparedPainting } from "./stages";

const mockRemove = jest.fn();
jest.mock("@/lib/files/remove-file", () => ({ removeFileIfExists: (uri: string) => mockRemove(uri) }));
const mockReportError = jest.fn();
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));

const crop = (name: string): PreparedPainting => ({
  cropUri: `file:///${name}.jpg`,
  corners: [
    [0.1, 0.1],
    [0.9, 0.1],
    [0.9, 0.9],
    [0.1, 0.9],
  ],
  photoSize: { width: 1200, height: 1600 },
  contentBounds: { x: 0, y: 0, width: 512, height: 512 },
  cropSize: 512,
});
const wholePhoto: PreparedPainting = {
  ...crop("whole"),
  corners: [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ],
};
const phone = crop("phone");
const painting = crop("painting");
const embedder = {
  modelVersion: "test-model",
  embed: jest.fn(async (uri: string) => new Float32Array([uri.includes("phone") ? 0.1234567 : 0.7654321])),
};
const features = { descriptors: new ArrayBuffer(32), keypoints: new ArrayBuffer(16) };
const orb = { extract: jest.fn(async (_uri: string) => ({ ...features, count: 1 })) };
const stages = { embedder, orb };
const alternate = (vector: number[]) => ({ ...features, vector, square: expect.any(Array) });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "debug").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("identifies the crop the ranker picks with its rounded vector, searches the others too and deletes them", async () => {
  const rank = jest.fn(async () => 1);
  expect(await chooseCrop({ candidates: [phone, painting] }, stages, rank)).toEqual({
    painting,
    vector: [0.76543],
    alternates: [alternate([0.12346])],
  });
  expect(rank).toHaveBeenCalledWith([[0.12346], [0.76543]]);
  expect(mockRemove.mock.calls).toEqual([[phone.cropUri]]);
});

it("embeds a lone crop without ranking it", async () => {
  const rank = jest.fn(async () => 0);
  expect(await chooseCrop({ candidates: [phone] }, stages, rank)).toEqual({
    painting: phone,
    vector: [0.12346],
    alternates: [],
  });
  expect(rank).not.toHaveBeenCalled();
  expect(mockRemove).not.toHaveBeenCalled();
});

it("searches the whole photo without offering it to the ranker", async () => {
  const rank = jest.fn(async () => 0);
  const { painting: chosen, alternates } = await chooseCrop(
    { candidates: [painting], wholeFrame: wholePhoto },
    stages,
    rank,
  );
  expect(rank).not.toHaveBeenCalled();
  expect(chosen).toBe(painting);
  // The crop spans the middle 80% of the photo, so the whole photo reaches 64 px past each side of its 512 px square.
  expect(alternates).toEqual([alternate([0.76543])]);
  expect(alternates[0].square.map((point) => point.map(Math.round))).toEqual([
    [-64, -64],
    [576, -64],
    [576, 576],
    [-64, 576],
  ]);
  expect(mockRemove.mock.calls).toEqual([[wholePhoto.cropUri]]);
});

it("identifies the chosen crop alone and reports it when another crop's features fail", async () => {
  const failure = new Error("OpenCV failed");
  orb.extract.mockRejectedValueOnce(failure);
  expect(await chooseCrop({ candidates: [phone, painting] }, stages, undefined)).toMatchObject({
    painting: phone,
    alternates: [],
  });
  expect(mockReportError).toHaveBeenCalledWith(failure, "capture.extract_alternate", { level: "warning" });
  expect(mockRemove.mock.calls).toEqual([[painting.cropUri]]);
});

it.each([
  ["no ranker", undefined],
  ["an index out of range", async () => 5],
  ["a dropped connection", async () => Promise.reject(new Error("Network request failed"))],
  ["a rate limit", async () => Promise.reject(new ConvexError({ code: "rate_limited" }))],
])("keeps the likeliest boundary with %s, silently", async (_case, rank) => {
  expect(await chooseCrop({ candidates: [phone, painting] }, stages, rank)).toMatchObject({
    painting: phone,
    vector: [0.12346],
  });
  expect(mockRemove.mock.calls).toEqual([[painting.cropUri]]);
  expect(mockReportError).not.toHaveBeenCalled();
});

it("keeps the likeliest boundary when ranking outlasts the timeout", async () => {
  jest.useFakeTimers();
  const choice = chooseCrop({ candidates: [phone, painting] }, stages, () => new Promise<number>(() => {}));
  await jest.advanceTimersByTimeAsync(RANK_TIMEOUT_MS);
  expect(await choice).toMatchObject({ painting: phone, vector: [0.12346] });
  expect(mockReportError).not.toHaveBeenCalled();
});

it("waits for what ranking depends on before its timeout starts", async () => {
  jest.useFakeTimers();
  let settle!: () => void;
  const ready = new Promise<void>((done) => {
    settle = done;
  });
  const rank = jest.fn(() => new Promise<number>((done) => setTimeout(() => done(1), RANK_TIMEOUT_MS / 2)));
  const choice = chooseCrop({ candidates: [phone, painting] }, stages, rank, { ready });
  await jest.advanceTimersByTimeAsync(RANK_TIMEOUT_MS);
  expect(rank).not.toHaveBeenCalled();
  settle();
  await jest.advanceTimersByTimeAsync(RANK_TIMEOUT_MS / 2);
  expect(await choice).toMatchObject({ painting, vector: [0.76543] });
});

it("reports an unexpected ranking failure and keeps the likeliest boundary", async () => {
  const failure = new ConvexError({ code: "bad_candidates" });
  expect(
    await chooseCrop({ candidates: [phone, painting] }, stages, async () => Promise.reject(failure)),
  ).toMatchObject({
    painting: phone,
  });
  expect(mockReportError).toHaveBeenCalledWith(failure, "capture.rank_crops", { level: "warning" });
});

it("keeps only the likeliest crop's file when embedding fails", async () => {
  embedder.embed.mockRejectedValueOnce(new Error("model missing"));
  await expect(chooseCrop({ candidates: [phone, painting] }, stages, async () => 1)).rejects.toThrow("model missing");
  expect(mockRemove.mock.calls).toEqual([[painting.cropUri]]);
});
