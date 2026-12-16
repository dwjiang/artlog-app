import { demoSource, mirrorToDemoPage, nextReport } from "./demo-narration";
import type { Playback } from "./listening-controller";

const mockWrites: [string, string][] = [];

jest.mock("expo-file-system", () => {
  const join = (parts: unknown[]) =>
    parts.map((part) => (typeof part === "string" ? part : (part as { uri: string }).uri)).join("/");
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    writeSync(content: string) {
      mockWrites.push([this.uri, content]);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
  }
  return { File, Directory, Paths: { document: { uri: "file:///app/Documents" } } };
});

const PLAYLIST = "https://site.example/narration-playlist?artworkId=a&render=r";
const status = (patch: Partial<Playback>): Playback => ({
  currentTime: 0,
  duration: 60,
  playing: true,
  isLoaded: true,
  didJustFinish: false,
  playbackRate: 1,
  ...patch,
});

beforeEach(() => {
  mockWrites.length = 0;
});

it("reports starts, pauses, rate changes and seeks, but not playback that keeps pace", () => {
  const started = nextReport(undefined, PLAYLIST, status({ currentTime: 0 }), 0);
  expect(started).toEqual({ source: PLAYLIST, playing: true, position: 0, rate: 1, at: 0, heartbeatMs: 3000 });

  expect(nextReport(started, PLAYLIST, status({ currentTime: 2.4 }), 2_000)).toBeUndefined();
  expect(nextReport(started, PLAYLIST, status({ currentTime: 5 }), 2_000)).toMatchObject({ position: 5 });
  expect(nextReport(started, PLAYLIST, status({ currentTime: 0.5 }), 2_000)).toMatchObject({ position: 0.5 });
  expect(nextReport(started, PLAYLIST, status({ currentTime: 2, playbackRate: 1.5 }), 2_000)).toMatchObject({
    rate: 1.5,
  });

  const paused = nextReport(started, PLAYLIST, status({ currentTime: 2, playing: false, playbackRate: 0 }), 2_000);
  expect(paused).toEqual({ source: PLAYLIST, playing: false, position: 2, rate: 1, at: 2_000, heartbeatMs: 3000 });
  expect(nextReport(paused, PLAYLIST, status({ currentTime: 2, playing: false, playbackRate: 0 }), 60_000)).toBe(
    undefined,
  );
});

it("renews a playing report that keeps pace once its heartbeat is due", () => {
  const started = nextReport(undefined, PLAYLIST, status({ currentTime: 0 }), 0);

  expect(nextReport(started, PLAYLIST, status({ currentTime: 2.9 }), 2_900)).toBeUndefined();
  expect(nextReport(started, PLAYLIST, status({ currentTime: 3 }), 3_000)).toEqual({
    source: PLAYLIST,
    playing: true,
    position: 3,
    rate: 1,
    at: 3_000,
    heartbeatMs: 3000,
  });
});

it("names a cached narration by its path in the app's container and passes playlists through", () => {
  expect(demoSource("file:///app/Library/Caches/narration/render-1.mp3", "file:///app/Documents/")).toBe(
    "Library/Caches/narration/render-1.mp3",
  );
  expect(demoSource(PLAYLIST, "file:///app/Documents/")).toBe(PLAYLIST);
});

it("writes reports to the demo folder and a stopped report once the player goes", () => {
  let emit!: (value: Playback) => void;
  const stop = mirrorToDemoPage(PLAYLIST, {
    addListener: (_event, callback) => {
      emit = callback;
      return { remove: () => undefined };
    },
  });

  emit(status({ currentTime: 0 }));
  emit(status({ currentTime: 0.25 }));
  stop();

  expect(mockWrites.map(([uri]) => uri)).toEqual([
    "file:///app/Documents/judges-demo/narration.json",
    "file:///app/Documents/judges-demo/narration.json",
  ]);
  expect(mockWrites.map(([, content]) => JSON.parse(content))).toEqual([
    expect.objectContaining({ source: PLAYLIST, playing: true, position: 0 }),
    expect.objectContaining({ source: null, playing: false }),
  ]);
});
