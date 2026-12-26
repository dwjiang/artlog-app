import { getNetworkStateAsync } from "expo-network";

import { setFeaturesOff } from "@/lib/feature-switch";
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
const mockStreams: { length: number; bytes: number[] }[] = [];
jest.mock("../../../modules/audio-seeking/src", () => ({
  createGuideStream: (length: number) => {
    const stream = { length, bytes: [] as number[] };
    mockStreams.push(stream);
    return { append: (bytes: Uint8Array) => stream.bytes.push(...bytes), attach: jest.fn() };
  },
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

describe("hearing a finished guide while it downloads", () => {
  const SECOND = 16_000;
  // A minute of speech whose every byte tells its place, so a gap or a repeat would show.
  const audio = Uint8Array.from({ length: 60 * SECOND }, (_, at) => (at * 31 + (at >> 8)) % 251);
  type Request = { signal: AbortSignal; headers?: { Range?: string } };
  const from = (request: Request) => Number(/bytes=(\d+)-/.exec(request.headers?.Range ?? "")?.[1] ?? 0);
  const lost = () => new Error("fetch failed: The network connection was lost.");

  // Serves the guide at `speed` seconds of speech a second in quarter-second pieces, until `stopAt` bytes of it.
  function link(speed: number, { stopAt = audio.length, end = "error" as "error" | "close" | "silence" } = {}) {
    return async (_uri: string, request: Request) => {
      const start = from(request);
      let at = start;
      const body = new ReadableStream<Uint8Array>(
        {
          pull: (controller) =>
            new Promise<void>((resolve, reject) => {
              request.signal.addEventListener("abort", () => reject(new Error("The operation was aborted.")));
              if (at >= stopAt && stopAt < audio.length) {
                if (end === "silence") return;
                if (end === "close") controller.close();
                else controller.error(lost());
                resolve();
                return;
              }
              setTimeout(() => {
                if (request.signal.aborted) return;
                const piece = audio.subarray(at, Math.min(stopAt, at + (speed * SECOND) / 4));
                at += piece.length;
                controller.enqueue(piece);
                if (at === audio.length) controller.close();
                resolve();
              }, 250);
            }),
        },
        { highWaterMark: 0 },
      );
      const headers = new Headers({ "content-length": String(audio.length - start) });
      if (start === 0) return { ok: true, status: 200, headers, body };
      headers.set("content-range", `bytes ${start}-${audio.length - 1}/${audio.length}`);
      return { ok: true, status: 206, headers, body };
    };
  }
  const uri = "file:///cache/narration/render-1.mp3";
  const wait = (seconds: number) => jest.advanceTimersByTimeAsync(seconds * 1000);
  /** Renders `track` and reports when, in seconds, it could be heard. */
  function listen(renderer: ReturnType<typeof createRenderer>, start?: { position: number; rate: number }) {
    const tapped = Date.now();
    const outcome: { after?: number; guide?: Awaited<ReturnType<typeof renderer.render>>; error?: unknown } = {};
    renderer.render(track, undefined, start).then(
      (guide) => Object.assign(outcome, { guide, after: (Date.now() - tapped) / 1000 }),
      (error: unknown) => Object.assign(outcome, { error, after: (Date.now() - tapped) / 1000 }),
    );
    return outcome;
  }
  beforeEach(() => {
    setFeaturesOff([]);
    mockStreams.length = 0;
    jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick"] });
  });

  it.each([
    ["on a good link, as soon as eight seconds have come", 8, undefined, 1, 1.5],
    ["at double speed, with eight seconds at that speed", 8, { position: 0, rate: 2 }, 2, 2.5],
    ["on a link barely faster than speech, once the rest is sure to come in time", 1.1, undefined, 20, 32],
    ["on a link slower than speech, near the end of the download", 0.5, undefined, 85, 105],
    ["from where the listener left off, once that part has come", 8, { position: 30, rate: 1 }, 4.75, 5.25],
  ])("starts %s", async (_case, speed, start, earliest, latest) => {
    mockFetch.mockImplementation(link(speed));
    const heard = listen(
      createNarrationRenderer(async () => generated),
      start,
    );
    await wait(earliest - 0.01);
    expect(heard.after).toBeUndefined();
    await wait(latest - earliest);
    expect(heard.guide).toMatchObject({ uri, renderId: "render-1", live: false });
    expect(heard.guide?.arriving?.received).toBeLessThan(audio.length);
    // The listener gets there after the bytes do: playback started now never catches up with the download.
    const { position, rate } = start ?? { position: 0, rate: 1 };
    for (let second = 1; heard.guide!.arriving!.received < audio.length; second++) {
      await wait(1);
      expect(heard.guide?.arriving?.received).toBeGreaterThan((position + second * rate) * SECOND);
    }
  });

  it("plays and saves the same single download", async () => {
    mockFetch.mockImplementation(link(8));
    const heard = listen(createNarrationRenderer(async () => generated));
    await wait(2);
    heard.guide!.arriving!.open();
    expect(await cachedNarrationUri("render-1")).toBeUndefined();
    await wait(8);
    expect(await cachedNarrationUri("render-1")).toBe(uri);
    expect(mockFiles.get(uri)).toEqual(audio);
    expect(mockStreams).toEqual([{ length: audio.length, bytes: [...audio] }]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["lost", { end: "error" as const }],
    ["cut short without an error", { end: "close" as const }],
    ["silent", { end: "silence" as const }],
  ])("carries on where it stopped when the connection is %s, without the listener's help", async (_how, { end }) => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND, end }));
    mockFetch.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost());
    mockFetch.mockImplementation(link(8));
    const generate = jest.fn(async () => generated);
    const heard = listen(createNarrationRenderer(generate));
    await wait(2);
    heard.guide!.arriving!.open();
    await wait(25);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([
      0,
      ...Array.from({ length: 3 }, () => 20 * SECOND),
    ]);
    expect(mockFiles.get(uri)).toEqual(audio);
    expect(mockStreams[0].bytes).toEqual([...audio]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("hears nothing twice from a server that starts over instead of continuing", async () => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND + 7 }));
    mockFetch.mockImplementation((address: string, { signal }: Request) => link(8)(address, { signal }));
    const heard = listen(createNarrationRenderer(async () => generated));
    await wait(2);
    heard.guide!.arriving!.open();
    await wait(20);
    expect(mockStreams[0].bytes).toEqual([...audio]);
    expect(mockFiles.get(uri)).toEqual(audio);
  });

  it.each([
    ["answers the wrong part of the file", { "content-range": `bytes 5-${audio.length - 1}/${audio.length}` }],
    ["does not say which part it sent", {}],
  ])("asks for the whole file again when the server %s", async (_case, headers) => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    mockFetch.mockImplementationOnce(async () => ({
      ok: true,
      status: 206,
      headers: new Headers(headers),
      body: body(audio.subarray(5)),
    }));
    mockFetch.mockImplementation(link(8));
    const heard = listen(createNarrationRenderer(async () => generated));
    await wait(2);
    heard.guide!.arriving!.open();
    await wait(20);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([0, 20 * SECOND, 0]);
    expect(mockStreams[0].bytes).toEqual([...audio]);
    expect(mockFiles.get(uri)).toEqual(audio);
  });

  it("does not take a drop for the end when more has come than the server declared", async () => {
    mockFetch.mockImplementationOnce(async (address: string, request: Request) => ({
      ...(await link(8, { stopAt: 30 * SECOND })(address, request)),
      headers: new Headers({ "content-length": String(20 * SECOND) }),
    }));
    mockFetch.mockImplementation(link(8));
    listen(createNarrationRenderer(async () => generated));
    await wait(20);
    expect(mockFiles.get(uri)).toEqual(audio);
  });

  it("starts another guide from its beginning, not from what came of the last one", async () => {
    mockFetch.mockImplementation(link(8));
    const generate = jest.fn(async () => ({ ...generated, renderId: "render-2" })).mockResolvedValueOnce(generated);
    const renderer = createNarrationRenderer(generate);
    listen(renderer);
    await wait(2);
    renderer.cancel();
    listen(renderer);
    await wait(10);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([0, 0]);
    expect(mockFiles.get("file:///cache/narration/render-2.mp3")).toEqual(audio);
  });

  // The phone has a connection as far as it knows, but no request gets an answer.
  const unanswered = (_uri: string, { signal }: Request) =>
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("The operation was aborted.")));
    });

  it("gives a weak signal longer to answer after each miss", async () => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    const asked: number[] = [];
    mockFetch.mockImplementation((address: string, request: Request) => {
      asked.push(Date.now());
      return unanswered(address, request);
    });
    listen(createNarrationRenderer(async () => generated));
    await wait(150);
    // Each attempt's patience and the pause after it.
    const gaps = asked.slice(1).map((at, index) => (at - asked[index]) / 1000);
    expect(gaps.slice(0, 4)).toEqual([10 + 2, 20 + 4, 30 + 4, 30 + 4]);
  });

  it("reconnects after the phone slept through a gap in the signal, without asking for the guide again", async () => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    mockFetch.mockImplementationOnce(unanswered);
    mockFetch.mockImplementation(link(8));
    const generate = jest.fn(async () => generated);
    listen(createNarrationRenderer(generate));
    await wait(5);
    jest.setSystemTime(Date.now() + 5 * 60_000); // Asleep, the clock moves on while no timer runs.
    await wait(30);
    expect(mockFiles.get(uri)).toEqual(audio);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the server refused the rest",
      async () => ({ ok: false, status: 403 }),
      ["Narration download failed with HTTP 403"],
    ],
    ["the signal was lost", async () => Promise.reject(lost()), []],
    ["nothing answered", unanswered, []],
  ])("reports a refusal but not a lost signal when a play ends early because %s", async (_case, answer, reports) => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    mockFetch.mockImplementation(answer);
    const renderer = createNarrationRenderer(async () => generated);
    listen(renderer);
    await wait(35);
    renderer.cancel();
    await wait(300);
    expect(jest.mocked(reportError).mock.calls.map(([error]) => (error as Error).message)).toEqual(reports);
  });

  it("fails at once when the connection is lost before there is sound, and Retry asks only for the rest", async () => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 4 * SECOND }));
    const renderer = createNarrationRenderer(async () => generated);
    const failed = listen(renderer);
    await wait(1);
    expect(isNetworkError(failed.error)).toBe(true);
    expect(mockFiles.size).toBe(0);
    mockFetch.mockImplementation(link(8));
    const heard = listen(renderer);
    await wait(10);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([0, 4 * SECOND]);
    expect(heard.after).toBeLessThan(1.5);
    expect(mockFiles.get(uri)).toEqual(audio);
  });

  it("downloads from the start again after the player rejected what had come", async () => {
    mockFetch.mockImplementation(link(8));
    const renderer = createNarrationRenderer(async () => generated);
    listen(renderer);
    await wait(2);
    renderer.cancel();
    renderer.invalidate("render-1");
    listen(renderer);
    await wait(1);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([0, 0]);
  });

  it("gives up after minutes without a connection, and never asks for another guide itself", async () => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    mockFetch.mockImplementation(async () => ({ ok: false, status: 404 }));
    const generate = jest.fn(async () => generated);
    const heard = listen(createNarrationRenderer(generate));
    await wait(200);
    expect(heard.guide?.arriving?.received).toBe(20 * SECOND);
    const tries = mockFetch.mock.calls.length;
    expect(tries).toBeLessThan(60);
    await wait(600);
    expect(mockFetch).toHaveBeenCalledTimes(tries);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(mockFiles.size).toBe(0);
    expect(jest.mocked(reportError).mock.calls).toEqual([
      [
        new Error("Narration download failed with HTTP 404"),
        "narration.prepare",
        { data: { artworkId: "work", stage: "downloading" } },
      ],
    ]);
  });

  it("stops downloading with the play, and picks the rest up on the next one", async () => {
    mockFetch.mockImplementation(link(2));
    const renderer = createNarrationRenderer(async () => generated);
    listen(renderer);
    await wait(10);
    renderer.cancel();
    await wait(60);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFiles.size).toBe(0);
    const again = listen(renderer);
    await wait(30);
    expect(from(mockFetch.mock.calls[1][1])).toBeGreaterThanOrEqual(19 * SECOND);
    expect(again.after).toBeLessThan(1);
    expect(mockFiles.get(uri)).toEqual(audio);
  });

  it("leaves the connection to the guide being heard, then readies the one up next", async () => {
    mockFetch.mockImplementation(link(2));
    const lookUp = jest.fn(async () => ({ ...generated, renderId: "render-2" }));
    const renderer = createNarrationRenderer(async () => generated, lookUp);
    const other: ListeningTrack = { work: { ...track.work, artworkId: "other" as never } };
    listen(renderer);
    await wait(10);
    renderer.prepare(other);
    expect(lookUp).not.toHaveBeenCalled();
    await wait(25);
    renderer.prepare(other);
    expect(lookUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the one being heard was stopped",
      async (renderer: ReturnType<typeof createRenderer>) => {
        listen(renderer);
        await wait(2);
        renderer.cancel();
      },
    ],
    [
      "a readied one lost its connection and its turn came offline",
      async (renderer: ReturnType<typeof createRenderer>) => {
        renderer.prepare(track);
        await wait(5);
        jest.mocked(getNetworkStateAsync).mockResolvedValue({ isConnected: false, isInternetReachable: false });
        const turn = listen(renderer);
        await wait(1);
        expect(turn.error).toBeInstanceOf(OfflineError);
      },
    ],
  ])("still readies the guide up next after %s", async (_case, happen) => {
    mockFetch.mockImplementationOnce(link(8, { stopAt: 12 * SECOND })).mockRejectedValue(lost());
    const lookUp = jest.fn(async () => generated);
    const renderer = createNarrationRenderer(async () => generated, lookUp);
    await happen(renderer);
    await wait(5);
    lookUp.mockClear();
    renderer.prepare({ work: { ...track.work, artworkId: "other" as never } });
    expect(lookUp).toHaveBeenCalledTimes(1);
  });

  it("starts a guide readied ahead that is still arriving at its turn from what has come", async () => {
    mockFetch.mockImplementation(link(2));
    const generate = jest.fn(async () => generated);
    const renderer = createNarrationRenderer(generate, async () => generated);
    renderer.prepare(track);
    await wait(10);
    const heard = listen(renderer);
    await wait(0.1);
    expect(heard.guide?.arriving?.received).toBeLessThan(audio.length);
    await wait(25);
    expect(mockFiles.get(uri)).toEqual(audio);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    ["switched off", ["guideStreaming"]],
    ["not known to be on", undefined],
  ])("is heard only once it is saved, and starts over after a failure, when that is %s", async (_case, off) => {
    setFeaturesOff(off);
    mockFetch.mockImplementationOnce(link(8, { stopAt: 20 * SECOND }));
    mockFetch.mockImplementation(link(8));
    const generate = jest.fn(async () => generated);
    const renderer = createNarrationRenderer(generate);
    const failed = listen(renderer);
    await wait(60);
    expect(isNetworkError(failed.error)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFiles.size).toBe(0);
    const heard = listen(renderer);
    await wait(7);
    expect(heard.after).toBeUndefined();
    await wait(1);
    expect(heard.guide).toMatchObject({ uri, renderId: "render-1", live: false });
    expect(heard.guide?.arriving).toBeUndefined();
    expect(mockFiles.get(uri)).toEqual(audio);
    expect(mockFetch.mock.calls.map(([, request]) => from(request))).toEqual([0, 0]);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("plays only the saved file in the judges' demo, whose page reads it from the phone", async () => {
    process.env.EXPO_PUBLIC_JUDGES_DEMO = "1";
    try {
      mockFetch.mockImplementation(link(8));
      const heard = listen(createNarrationRenderer(async () => generated));
      await wait(10);
      expect(heard.after).toBeGreaterThan(7);
      expect(heard.guide?.arriving).toBeUndefined();
    } finally {
      delete process.env.EXPO_PUBLIC_JUDGES_DEMO;
    }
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
