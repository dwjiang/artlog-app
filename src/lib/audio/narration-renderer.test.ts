import { getNetworkStateAsync } from "expo-network";

import { OfflineError, isNetworkError } from "@/lib/network-error";
import { reportError } from "@/lib/observability";
import { guideBodyFixture, guideFixture, openingFixture, researchFixture } from "@/shared/audio/guide-fixtures";

import type { ListeningTrack } from "./narration";
import { cachedNarrationUri, createNarrationRenderer as createRenderer } from "./narration-renderer";

const mockFiles = new Map<string, Uint8Array>();
const mockFetch = jest.fn();
// Writes to a file whose name ends with this fail, as a full disk would.
let mockFailingWrite: string | undefined;
let mockListingFails = false;
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("expo-crypto", () => ({ randomUUID: () => "download" }));
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn() }));
jest.mock("expo/fetch", () => ({
  fetch: (...args: unknown[]) => mockFetch(...args),
}));
jest.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}/${name}`;
    }
    get name() {
      return this.uri.split("/").at(-1)!;
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri)?.length ?? 0;
    }
    writeSync(bytes: Uint8Array | string) {
      if (mockFailingWrite && this.uri.endsWith(mockFailingWrite)) throw new Error("Disk full.");
      mockFiles.set(this.uri, typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes);
    }
    textSync() {
      return new TextDecoder().decode(mockFiles.get(this.uri));
    }
    delete() {
      mockFiles.delete(this.uri);
    }
    async move(target: { uri: string }) {
      await Promise.resolve();
      if (!mockFiles.has(this.uri)) throw new Error("Source file is missing.");
      mockFiles.set(target.uri, mockFiles.get(this.uri)!);
      mockFiles.delete(this.uri);
      this.uri = target.uri;
    }
  }
  return {
    Paths: { cache: "file:///cache" },
    Directory: class {
      uri: string;
      constructor(parent: string, name: string) {
        this.uri = `${parent}/${name}`;
      }
      create() {}
      list() {
        if (mockListingFails) throw new Error("Directory unreadable.");
        return [...mockFiles.keys()]
          .filter((uri) => uri.startsWith(`${this.uri}/`))
          .map((uri) => new File(this, uri.slice(this.uri.length + 1)));
      }
    },
    File,
  };
});

const track: ListeningTrack = {
  work: {
    artworkId: "work" as never,
    title: "Lilies",
    artist: "Monet",
    facts: researchFixture,
    opening: openingFixture,
  },
};
const known: ListeningTrack = { work: { ...track.work, renderId: "render-1" } };
const generated = {
  uri: "https://example.test/audio",
  renderId: "render-1",
  sentences: guideFixture,
  live: false,
  facts: researchFixture,
  researchUpdatedAt: 5,
};
function body(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}
type Server = Parameters<typeof createRenderer>;
const createNarrationRenderer = (generate: Server[0], lookUp: Server[1] = async () => null) =>
  createRenderer(generate, lookUp);
const finished = (bytes = [73, 68, 51]) => ({ ok: true, body: body(new Uint8Array(bytes)) });
// A download whose body arrives one chunk at a time, each after `delays[i]` ms, unless the request is aborted.
function trickle(delays: number[], signal: AbortSignal) {
  let sent = 0;
  return {
    ok: true,
    body: new ReadableStream<Uint8Array>({
      pull: (controller) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            controller.enqueue(new Uint8Array(1000).fill(1));
            if (++sent === delays.length) controller.close();
            resolve();
          }, delays[sent]);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
          });
        }),
    }),
  };
}
// Lets pending promise chains, such as the connectivity check, run before the test acts.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => {
  mockFiles.clear();
  mockFailingWrite = undefined;
  mockListingFails = false;
  jest.mocked(reportError).mockClear();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async () => finished());
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: true, isInternetReachable: true });
});
afterEach(() => jest.useRealTimers());

it("has no cached duration source for missing, empty, or superseded audio", async () => {
  expect(await cachedNarrationUri("render-1")).toBeUndefined();
  const first = await createNarrationRenderer(async () => generated).render(track);
  expect(await cachedNarrationUri("render-2")).toBeUndefined();
  mockFiles.set(first.uri, new Uint8Array());
  expect(await cachedNarrationUri("render-1")).toBeUndefined();
});

it("counts audio as cached for its duration only alongside the transcript playback needs", async () => {
  const first = await createNarrationRenderer(async () => generated).render(track);
  mockFiles.delete(first.uri.replace(".mp3", ".json"));
  expect(await cachedNarrationUri("render-1")).toBeUndefined();
});

it("leaves no playable audio behind when its transcript cannot be saved", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  mockFailingWrite = ".json";
  await expect(renderer.render(track)).rejects.toThrow("Disk full.");
  expect(mockFiles.size).toBe(0);
  expect(await cachedNarrationUri("render-1")).toBeUndefined();
  mockFailingWrite = undefined;
  expect((await renderer.render(known)).uri).toBe("file:///cache/narration/render-1.mp3");
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

it("clears partial downloads that an interrupted save left in the cache", async () => {
  const leftover = "file:///cache/narration/render-0-interrupted.partial";
  mockFiles.set(leftover, new Uint8Array([1]));
  const first = await createNarrationRenderer(async () => generated).render(track);
  expect(new Set(mockFiles.keys())).toEqual(new Set([first.uri, first.uri.replace(".mp3", ".json")]));
});

it("still saves the guide when leftover partial downloads cannot be cleared", async () => {
  mockListingFails = true;
  const first = await createNarrationRenderer(async () => generated).render(track);
  expect(await cachedNarrationUri("render-1")).toBe(first.uri);
  expect(reportError).toHaveBeenCalledWith(new Error("Directory unreadable."), "narration.cache", { level: "warning" });
});

it("replays a known render offline without a backend or network request", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const { facts, researchUpdatedAt, ...first } = await renderer.render(track);
  expect(generate).toHaveBeenCalledWith({ artworkId: "work" });
  expect({ facts, researchUpdatedAt }).toEqual({ facts: generated.facts, researchUpdatedAt: 5 });
  generate.mockRejectedValue(new Error("Offline"));
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: false, isInternetReachable: false });
  // A known render already belongs to the track's research, so the replay brings none.
  expect(await renderer.render(known)).toEqual(first);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(first).toEqual({
    uri: "file:///cache/narration/render-1.mp3",
    sentences: generated.sentences,
    renderId: "render-1",
    live: false,
  });
  expect(new Set(mockFiles.keys())).toEqual(new Set([first.uri, first.uri.replace(".mp3", ".json")]));
});

it("plays speech that is still being generated from its playlist without downloading or caching it", async () => {
  const live = { ...generated, uri: "https://example.convex.site/narration-playlist?render=render-1", live: true };
  const renderer = createNarrationRenderer(async () => live);
  expect(await renderer.render(track)).toEqual(live);
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockFiles.size).toBe(0);
  expect(await cachedNarrationUri("render-1")).toBeUndefined();
});

it("plays the server's script when the queued track's opening is out of date", async () => {
  // The track was queued before the work's date was corrected; the server writes from the current record.
  const opening = "Claude Monet. Water Lilies. Circa 1916.";
  const sentences = [{ sentence: opening, factIds: [], section: "hook" as const }, ...guideBodyFixture];
  const live = { ...generated, sentences, live: true };
  expect(await createNarrationRenderer(async () => live).render(track)).toEqual(live);
  const rendered = await createNarrationRenderer(async () => ({ ...generated, sentences })).render(track);
  expect(rendered.sentences).toEqual(sentences);
  // The cached copy keeps its own opening, so a replay of the stale track does not ask the server again.
  const generate = jest.fn(async () => generated);
  expect((await createNarrationRenderer(generate).render(known)).sentences).toEqual(sentences);
  expect(generate).not.toHaveBeenCalled();
});

it("trusts the server's content rules but rejects a script it cannot show", async () => {
  const thin = [{ sentence: openingFixture, factIds: [], section: "hook" as const }, guideBodyFixture[0]];
  const accepted = await createNarrationRenderer(async () => ({ ...generated, sentences: thin, live: true })).render(
    track,
  );
  expect(accepted.sentences).toEqual(thin);
  for (const sentences of [
    [],
    [{ sentence: openingFixture, factIds: [], section: "outro" }],
    [{ sentence: 7, factIds: [], section: "hook" }],
    [{ sentence: openingFixture, factIds: [1], section: "hook" }],
    [{ sentence: openingFixture, section: "hook" }],
    "not a script",
  ]) {
    const renderer = createNarrationRenderer(async () => ({ ...generated, sentences: sentences as never }));
    await expect(renderer.render(track)).rejects.toThrow("Narration transcript is invalid.");
  }
  expect(mockFetch).not.toHaveBeenCalled();
});

it("skips the download when the server names a render that is already on disk", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const first = await renderer.render(track);
  mockFetch.mockClear();
  expect(await renderer.render(track)).toEqual(first);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(mockFetch).not.toHaveBeenCalled();
});

it("does not save a failed or empty download as playable audio", async () => {
  const renderer = createNarrationRenderer(async () => generated);
  mockFetch.mockResolvedValueOnce({ ok: false });
  await expect(renderer.render(track)).rejects.toThrow("download failed");
  mockFetch.mockResolvedValueOnce({ ok: true, body: body() });
  await expect(renderer.render(track)).rejects.toThrow("empty");
  expect(mockFiles.size).toBe(0);
  expect((await renderer.render(track)).uri).toMatch(/\.mp3$/);
});

it("downloads a matching transcript again if the local transcript was corrupted", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const first = await renderer.render(track);
  mockFiles.set(first.uri.replace(".mp3", ".json"), new TextEncoder().encode("invalid json"));
  expect((await renderer.render(known)).sentences).toEqual(generated.sentences);
  expect(generate).toHaveBeenCalledTimes(2);
});

it("replaces cached audio whose transcript lacks the required opening", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const first = await renderer.render(track);
  mockFiles.set(first.uri.replace(".mp3", ".json"), new TextEncoder().encode(JSON.stringify(guideBodyFixture)));
  expect((await renderer.render(known)).sentences[0].sentence).toBe(openingFixture);
  expect(generate).toHaveBeenCalledTimes(2);
});

it("reports generation and download only while that work is happening, and skips both for a local replay", async () => {
  const onStage = jest.fn();
  const generate = jest.fn(async () => {
    expect(onStage).toHaveBeenLastCalledWith("generating");
    return generated;
  });
  mockFetch.mockImplementationOnce(async () => {
    expect(onStage).toHaveBeenLastCalledWith("downloading");
    return finished([1]);
  });
  const renderer = createNarrationRenderer(generate);
  await renderer.render(track, onStage);
  expect(onStage.mock.calls).toEqual([["generating"], ["downloading"]]);
  onStage.mockClear();
  await renderer.render(known, onStage);
  expect(onStage).not.toHaveBeenCalled();
});

it("does not report a download for live speech or a cancelled generation", async () => {
  const onStage = jest.fn();
  await createNarrationRenderer(async () => ({ ...generated, live: true })).render(track, onStage);
  expect(onStage.mock.calls).toEqual([["generating"]]);
  onStage.mockClear();
  const renderer = createNarrationRenderer(async () => {
    renderer.cancel();
    return generated;
  });
  await expect(renderer.render(track, onStage)).rejects.toThrow("cancelled");
  expect(onStage.mock.calls).toEqual([["generating"]]);
});

it("keeps the research a first play's render wrote, which the track did not have", async () => {
  const unresearched: ListeningTrack = { work: { ...track.work, facts: [] } };
  const rendered = await createNarrationRenderer(async () => generated).render(unresearched);
  expect(rendered).toMatchObject({ sentences: guideFixture, facts: researchFixture, researchUpdatedAt: 5 });
});

it("replaces audio rejected by the player without invalidating another cached guide", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const first = await renderer.render(track);
  const other = await createNarrationRenderer(async () => ({ ...generated, renderId: "render-2" })).render(track);

  renderer.invalidate(first.renderId);
  expect(await cachedNarrationUri(first.renderId)).toBeUndefined();
  expect(mockFiles.has(first.uri.replace(".mp3", ".json"))).toBe(false);
  expect(await cachedNarrationUri(other.renderId)).toBe(other.uri);
  mockFetch.mockClear();
  expect(await renderer.render(known)).toEqual({ ...first, facts: generated.facts, researchUpdatedAt: 5 });
  expect(generate).toHaveBeenCalledTimes(2);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it("discards a cancelled download that finishes after a different guide is cached", async () => {
  let finish!: (bytes: Uint8Array) => void;
  mockFetch.mockResolvedValueOnce({
    ok: true,
    body: new ReadableStream<Uint8Array>({
      start: (controller) => {
        finish = (bytes) => {
          controller.enqueue(bytes);
          controller.close();
        };
      },
    }),
  });
  const generate = jest.fn(async () => generated);
  generate.mockResolvedValueOnce({ ...generated, renderId: "old-render" });
  const renderer = createNarrationRenderer(generate);
  const old = renderer.render(track);
  await settle();
  const current = await renderer.render(track);
  finish(new Uint8Array([9]));
  await expect(old).rejects.toThrow("cancelled");
  expect(new Set(mockFiles.keys())).toEqual(new Set([current.uri, current.uri.replace(".mp3", ".json")]));
  expect((await renderer.render(known)).sentences).toEqual(current.sentences);
});

describe("downloading a finished guide on a slow connection", () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick"] }));

  it("keeps a download that takes minutes while bytes keep arriving", async () => {
    // About 1 MB at 260 kbit/s: a chunk every 8 s for over a minute.
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) =>
      trickle(
        Array.from({ length: 10 }, () => 8_000),
        signal,
      ),
    );
    const result = createNarrationRenderer(async () => generated).render(track);
    await jest.advanceTimersByTimeAsync(80_000);
    const rendered = await result;
    expect(rendered.uri).toBe("file:///cache/narration/render-1.mp3");
    expect(mockFiles.get(rendered.uri)).toHaveLength(10_000);
  });

  it("gives up as a connection failure once no bytes arrive for 30 seconds, keeping no partial file", async () => {
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) =>
      trickle([1_000, 40_000], signal),
    );
    const outcome = createNarrationRenderer(async () => generated)
      .render(track)
      .catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(31_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect(isNetworkError(error)).toBe(true);
    expect(mockFiles.size).toBe(0);
  });

  it("gives up after a few minutes even while bytes keep trickling in", async () => {
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) =>
      trickle(
        Array.from({ length: 100 }, () => 20_000),
        signal,
      ),
    );
    const outcome = createNarrationRenderer(async () => generated)
      .render(track)
      .catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(180_000);
    expect(isNetworkError(await outcome)).toBe(true);
    expect(mockFiles.size).toBe(0);
  });

  it("treats a connection lost halfway as a connection failure on a phone in any language", async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(new Error("Die Netzwerkverbindung wurde unterbrochen."));
        else controller.enqueue(new Uint8Array(1000));
        sent = true;
      },
    });
    mockFetch.mockResolvedValue({ ok: true, body });
    const error = await createNarrationRenderer(async () => generated)
      .render(track)
      .catch((cause: unknown) => cause);
    expect(isNetworkError(error)).toBe(true);
    expect(mockFiles.size).toBe(0);
  });

  it("treats a cancelled download as cancelled, not as a connection failure", async () => {
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) =>
      trickle([10_000], signal),
    );
    const renderer = createNarrationRenderer(async () => generated);
    const outcome = renderer.render(track).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(1_000);
    renderer.cancel();
    const error = await outcome;
    expect(error).toEqual(new Error("Narration cancelled."));
    expect(isNetworkError(error)).toBe(false);
  });
});

it("fails fast offline instead of waiting for the server, but still replays cached audio", async () => {
  const generate = jest.fn(async () => generated);
  const renderer = createNarrationRenderer(generate);
  const first = await renderer.render(track);
  jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: false, isInternetReachable: false });
  await expect(renderer.render({ work: { ...track.work, artworkId: "other" as never } })).rejects.toBeInstanceOf(
    OfflineError,
  );
  expect(generate).toHaveBeenCalledTimes(1);
  expect((await renderer.render(known)).uri).toBe(first.uri);
});

it("asks the server when connectivity cannot be checked", async () => {
  jest.mocked(getNetworkStateAsync).mockRejectedValue(new Error("Unavailable"));
  const generate = jest.fn(async () => generated);
  await createNarrationRenderer(generate).render(track);
  expect(generate).toHaveBeenCalledTimes(1);
});

describe("readying the guide up next", () => {
  const other: ListeningTrack = { work: { ...track.work, artworkId: "other" as never } };
  const setup = (lookUp: Server[1] = async () => generated, render: Server[0] = async () => generated) => {
    const generate = jest.fn(render);
    const ask = jest.fn(lookUp);
    return { generate, ask, renderer: createNarrationRenderer(generate, ask) };
  };

  it("plays a readied guide without a connection or a render", async () => {
    const { generate, renderer } = setup();
    renderer.prepare(track);
    await settle();
    jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: false, isInternetReachable: false });
    expect(await renderer.render(track)).toEqual({ ...generated, uri: "file:///cache/narration/render-1.mp3" });
    expect(generate).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  const broken = new Error("[CONVEX Q(narration:finished)] Server Error");
  const refused = new Error("Narration download failed with HTTP 503");

  it.each([
    ["the lookup fails", async () => Promise.reject(broken), [broken]],
    ["nobody has played it", async () => null, []],
    ["its download fails", async () => generated, [refused]],
  ])("tries and reports once when %s, and leaves the guide to its own play", async (_reason, lookUp, reports) => {
    const { generate, ask, renderer } = setup(lookUp);
    mockFetch.mockImplementation(async () => ({ ok: false, status: 503 }));
    for (let report = 0; report < 20; report++) {
      renderer.prepare(track);
      await settle();
    }
    expect(ask).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls.length).toBeLessThanOrEqual(1);
    expect(generate).not.toHaveBeenCalled();
    expect(jest.mocked(reportError).mock.calls.map(([error]) => error)).toEqual(reports);
    mockFetch.mockImplementation(async () => finished());
    expect(await renderer.render(track)).toMatchObject({ renderId: "render-1", live: false });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("asks nothing about a guide already on the phone", async () => {
    const { ask, renderer } = setup();
    await renderer.render(track);
    renderer.prepare(known);
    expect(ask).not.toHaveBeenCalled();
  });

  it("waits for a download under way instead of starting another, and stops it with the play", async () => {
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) => trickle([20], signal));
    const { generate, renderer } = setup();
    renderer.prepare(track);
    await settle();
    expect(await renderer.render(track)).toMatchObject({ renderId: "render-1" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    mockFiles.clear();
    renderer.prepare(track);
    await settle();
    const stopped = renderer.render(track);
    renderer.cancel();
    await expect(stopped).rejects.toThrow("cancelled");
    expect(mockFiles.size).toBe(0);
    expect(generate).not.toHaveBeenCalled();
  });

  it("replaces a download that went silent within seconds of the guide's turn, and reports it", async () => {
    jest.useFakeTimers();
    mockFetch.mockImplementationOnce(async (_uri: string, { signal }: { signal: AbortSignal }) =>
      trickle([10, 60_000], signal),
    );
    const { generate, renderer } = setup();
    renderer.prepare(track);
    await jest.advanceTimersByTimeAsync(2_000);
    const turn = renderer.render(track);
    await jest.advanceTimersByTimeAsync(2_900);
    expect(generate).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(200);
    expect(await turn).toMatchObject({ renderId: "render-1", live: false });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(new Error("Narration download timed out"), "narration.prepare", {
      data: expect.objectContaining({ stage: "ahead", timeout: "idle" }),
    });
  });

  it.each([
    ["another work moves up next", (renderer: ReturnType<typeof createRenderer>) => renderer.prepare(other)],
    ["nothing is up next", (renderer: ReturnType<typeof createRenderer>) => renderer.prepare()],
    ["another work is played", (renderer: ReturnType<typeof createRenderer>) => void renderer.render(other)],
  ])("drops the guide when %s, before or during its download", async (_change, change) => {
    const signals: AbortSignal[] = [];
    const never = () => new Promise<never>(() => {});
    mockFetch.mockImplementation(async (_uri: string, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return trickle([60_000], signal);
    });
    const downloading = setup(async ({ artworkId }) => (artworkId === "work" ? generated : null), never);
    downloading.renderer.prepare(track);
    await settle();
    change(downloading.renderer);
    expect(signals[0].aborted).toBe(true);

    mockFetch.mockClear();
    let answer!: (guide: typeof generated) => void;
    const asking = setup(
      ({ artworkId }) => (artworkId === "work" ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(null)),
      never,
    );
    asking.renderer.prepare(track);
    change(asking.renderer);
    answer(generated);
    await settle();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("asks the server again when iOS emptied the cache during a long pause", async () => {
    const { generate, renderer } = setup();
    renderer.prepare(track);
    await settle();
    mockFiles.clear();
    await renderer.render(track);
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
