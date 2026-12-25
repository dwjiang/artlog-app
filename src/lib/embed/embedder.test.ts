import { AppState, type AppStateStatus } from "react-native";

import { reportError } from "@/lib/observability";
import model from "@/shared/model/model-version.json";

import type { CoremlEmbed } from "../../../modules/coreml-embed/src";
import { createEmbedder } from "./embedder";
import { STUCK_LOAD_MS, StuckLoadError } from "./stuck-load";

const mockFiles = new Map<string, string>();
const mockWrite = jest.fn((uri: string, text: string) => void mockFiles.set(uri, text));
let mockBuild = "40";

jest.mock("@/lib/observability", () => ({ addBreadcrumb: jest.fn(), reportError: jest.fn() }));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    get platform() {
      return { ios: { buildNumber: mockBuild } };
    },
  },
}));
jest.mock("expo-file-system", () => ({
  Paths: { document: "documents" },
  File: class {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    textSync() {
      return mockFiles.get(this.uri);
    }
    writeSync(text: string) {
      mockWrite(this.uri, text);
    }
    delete() {
      mockFiles.delete(this.uri);
    }
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockBuild = "40";
});

function fakeNative(overrides: Partial<CoremlEmbed> = {}) {
  return {
    modelVersion: model.modelVersion,
    inputSize: model.inputSize,
    embeddingDim: model.embeddingDim,
    weightsSha256: "weights",
    loadAhead: jest.fn().mockResolvedValue(undefined),
    warmUp: jest.fn().mockResolvedValue({ loadMs: 4100, predictMs: 66, alreadyLoaded: false }),
    embed: jest.fn().mockResolvedValue(Array.from({ length: model.embeddingDim }, (_, i) => (i === 0 ? 1 : 0))),
    ...overrides,
  };
}

it("embeds the crop file path and returns a typed array of the model dimension", async () => {
  const native = fakeNative();
  const embedder = createEmbedder(() => native);
  const vector = await embedder.embed("file:///tmp/crops/a%20b.jpg");
  expect(native.embed).toHaveBeenCalledWith("/tmp/crops/a b.jpg");
  expect(vector).toBeInstanceOf(Float32Array);
  expect(vector).toHaveLength(model.embeddingDim);
  expect(vector[0]).toBe(1);
  expect(embedder.modelVersion).toBe(model.modelVersion);
  expect(native.warmUp).not.toHaveBeenCalled();
});

it("rejects a bundled model whose version differs from shared/model/model-version.json, naming both", () => {
  const embedder = createEmbedder(() => fakeNative({ modelVersion: "c-radiov3-b-int8-512-dinov2-v2" }));
  expect(() => embedder.modelVersion).toThrow(
    `Embedding model version mismatch: bundled "c-radiov3-b-int8-512-dinov2-v2", expected "${model.modelVersion}"`,
  );
});

it("explains a build without the model asset", async () => {
  const embedder = createEmbedder(() => fakeNative({ modelVersion: null }));
  await expect(embedder.embed("file:///tmp/crop.jpg")).rejects.toThrow("git lfs pull");
});

it("rejects warm-up when the native module is missing and allows a later retry", async () => {
  const native = fakeNative();
  const loadNative = jest
    .fn()
    .mockImplementationOnce(() => {
      throw new Error("Native module unavailable");
    })
    .mockReturnValue(native);
  const embedder = createEmbedder(loadNative);
  await expect(embedder.warmUp()).rejects.toThrow("Native module unavailable");
  await expect(embedder.warmUp()).resolves.toEqual({
    loadMs: 4100,
    predictMs: 66,
    alreadyLoaded: false,
  });
  expect(native.warmUp).toHaveBeenCalledTimes(1);
});

it("rejects warm-up for a mismatched model version before calling the native model", async () => {
  const native = fakeNative({ modelVersion: "wrong-version" });
  const embedder = createEmbedder(() => native);
  await expect(embedder.warmUp()).rejects.toThrow("Embedding model version mismatch");
  expect(native.warmUp).not.toHaveBeenCalled();
});

it("warms up once for concurrent callers and again after a failure", async () => {
  const warmUp = jest
    .fn()
    .mockRejectedValueOnce(new Error("Neural Engine unavailable"))
    .mockResolvedValue({ loadMs: 4100, predictMs: 66, alreadyLoaded: false });
  const embedder = createEmbedder(() => fakeNative({ warmUp }));
  await expect(embedder.warmUp()).rejects.toThrow("Neural Engine unavailable");
  const [first, second] = await Promise.all([embedder.warmUp(), embedder.warmUp()]);
  expect(first).toBe(second);
  await embedder.warmUp();
  expect(warmUp).toHaveBeenCalledTimes(2);
});

describe("loading the model ahead", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** Each launch is a new process: only the files stay. */
  async function launch(loadAhead: CoremlEmbed["loadAhead"] = async () => {}) {
    const native = fakeNative({ loadAhead: jest.fn(loadAhead) });
    const embedder = createEmbedder(() => native);
    const loading = embedder.loadAhead();
    await Promise.resolve();
    return { native, embedder, loading };
  }
  const neverReturns = () => new Promise<void>(() => {});

  it("happens once per launch, however often the camera starts", async () => {
    const { native, embedder, loading } = await launch();
    await Promise.all([loading, embedder.loadAhead()]);
    await embedder.loadAhead();
    expect(native.loadAhead).toHaveBeenCalledTimes(1);
    expect(native.warmUp).not.toHaveBeenCalled();
    expect((await launch()).native.loadAhead).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("does not make a scan wait for it, not even when it does not return", async () => {
    const { native, embedder } = await launch(neverReturns);
    await expect(embedder.embed("file:///tmp/crop.jpg")).resolves.toHaveLength(model.embeddingDim);
    expect(native.embed).toHaveBeenCalledTimes(1);
  });

  describe("when Core ML holds the scan's own load behind it", () => {
    let changeAppState: (state: AppStateStatus) => void;
    beforeEach(() => {
      const listeners = new Set<(state: AppStateStatus) => void>();
      changeAppState = (state) => listeners.forEach((listener) => listener(state));
      jest.spyOn(AppState, "addEventListener").mockImplementation((_, listener) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      });
    });
    afterEach(() => jest.restoreAllMocks());

    /** A scan whose native call ends only when the test ends it. */
    async function scanBehind(loadAhead?: CoremlEmbed["loadAhead"]) {
      const { native, embedder } = await launch(loadAhead);
      let finish!: () => void;
      const vector = Array.from({ length: model.embeddingDim }, () => 0);
      jest.mocked(native.embed).mockReturnValue(new Promise((resolve) => (finish = () => resolve(vector))));
      const ended = jest.fn();
      void embedder.embed("file:///tmp/crop.jpg").then(
        () => ended("embedded"),
        (error: unknown) => ended(error),
      );
      return { ended, finish };
    }

    it("ends the scan after a while", async () => {
      const { ended } = await scanBehind(neverReturns);
      await jest.advanceTimersByTimeAsync(STUCK_LOAD_MS - 1);
      expect(ended).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(ended).toHaveBeenCalledWith(expect.any(StuckLoadError));
    });

    it("starts the wait over after time in the background, because iOS pauses the load too", async () => {
      const { ended } = await scanBehind(neverReturns);
      await jest.advanceTimersByTimeAsync(STUCK_LOAD_MS - 1);
      changeAppState("background");
      await jest.advanceTimersByTimeAsync(10 * STUCK_LOAD_MS);
      changeAppState("active");
      await jest.advanceTimersByTimeAsync(STUCK_LOAD_MS - 1);
      expect(ended).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(ended).toHaveBeenCalledWith(expect.any(StuckLoadError));
    });

    it("leaves a scan alone once the load has ended, however long the scan takes", async () => {
      let endLoad!: () => void;
      const { ended, finish } = await scanBehind(() => new Promise<void>((resolve) => (endLoad = resolve)));
      endLoad();
      await jest.advanceTimersByTimeAsync(10 * STUCK_LOAD_MS);
      expect(ended).not.toHaveBeenCalled();
      finish();
      await jest.advanceTimersByTimeAsync(0);
      expect(ended).toHaveBeenCalledWith("embedded");
    });
  });

  it("reports a failure once, does not repeat it in this launch, and leaves scans working", async () => {
    const { native, embedder, loading } = await launch(() => Promise.reject(new Error("Core ML load failed")));
    await loading;
    await embedder.loadAhead();
    expect(native.loadAhead).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "embedding.load_ahead", { level: "warning" });
    await expect(embedder.embed("file:///tmp/crop.jpg")).resolves.toHaveLength(model.embeddingDim);
    expect((await launch()).native.loadAhead).toHaveBeenCalledTimes(1);
  });

  it("stops for this app build once the app ended during a load, and says so once", async () => {
    await launch(neverReturns);
    expect(reportError).not.toHaveBeenCalled();

    const { native, embedder } = await launch();
    expect(native.loadAhead).not.toHaveBeenCalled();
    await expect(embedder.embed("file:///tmp/crop.jpg")).resolves.toHaveLength(model.embeddingDim);
    expect((await launch()).native.loadAhead).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "embedding.load_ahead_unfinished", {
      level: "warning",
    });

    mockBuild = "41";
    expect((await launch()).native.loadAhead).toHaveBeenCalledTimes(1);
  });

  it("is on record before the native call starts, and does not start without the record", async () => {
    let recorded = 0;
    await launch(async () => void (recorded = mockFiles.size));
    expect(recorded).toBe(1);

    mockWrite.mockImplementationOnce(() => {
      throw new Error("The disk is full");
    });
    const { native, embedder } = await launch();
    expect(native.loadAhead).not.toHaveBeenCalled();
    await expect(embedder.embed("file:///tmp/crop.jpg")).resolves.toHaveLength(model.embeddingDim);
  });

  it("reports a load that hangs while the app is open", async () => {
    await launch(neverReturns);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "embedding.load_ahead_stalled", expect.anything());
  });
});

it("rejects an embedding of the wrong length", async () => {
  const embedder = createEmbedder(() => fakeNative({ embed: jest.fn().mockResolvedValue([1, 2, 3]) }));
  await expect(embedder.embed("file:///tmp/crop.jpg")).rejects.toThrow(`3 values, expected ${model.embeddingDim}`);
});
