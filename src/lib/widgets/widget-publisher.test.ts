import type { WidgetArtwork, WidgetPhoto } from "./widget-collection";
import type { WidgetPresentation } from "./widget-layout";
import {
  createWidgetPublisher,
  currentWidgetIndex,
  widgetRotationSeconds,
  type PublishedWidget,
} from "./widget-publisher";
import { defaultWidgetSettings } from "./widget-settings";

type Dependencies = Parameters<typeof createWidgetPublisher>[0];
const art: WidgetArtwork = {
  id: "art",
  title: "Water Lilies",
  artist: "Monet",
  paths: ["photo.jpg"],
};
const photo = (path: string): WidgetPhoto => ({ uri: `file:///shared/${path}`, aspect: 1 });
const ready = { ...art, path: "photo.jpg", ...photo("photo.jpg") };
const deferred = () => {
  let resolve!: (value: WidgetPhoto) => void;
  const promise = new Promise<WidgetPhoto>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** Stands in for the shared directory, which outlives a publisher. */
function widgetFiles({
  currentOwner = () => "one",
  prepare = async (path) => photo(path),
}: Partial<Pick<Dependencies, "currentOwner" | "prepare">> = {}) {
  let widget: PublishedWidget | undefined;
  let entries: WidgetPresentation[] = [];
  const dependencies = {
    build: "40",
    currentOwner,
    read: () => widget,
    readEntries: () => entries,
    prepare: jest.fn(prepare),
    write: jest.fn((next: PublishedWidget, drawn: WidgetPresentation[]) => {
      widget = next;
      entries = drawn;
    }),
    reload: jest.fn(),
    remove: jest.fn(),
    prune: jest.fn(),
  };
  return {
    ...dependencies,
    launch: () => createWidgetPublisher(dependencies),
    urls: () => entries.map(({ url }) => url),
  };
}

afterEach(() => jest.restoreAllMocks());

it("publishes only the latest source when image preparation overlaps", async () => {
  const first = deferred();
  const files = widgetFiles();
  files.prepare.mockReturnValueOnce(first.promise);
  const publisher = files.launch();
  const outdated = publisher.publish("one", [art], defaultWidgetSettings);
  await publisher.publish("one", [{ ...art, id: "new" }], defaultWidgetSettings);
  first.resolve(photo("photo.jpg"));
  expect(await outdated).toBeUndefined();
  expect(files.write).toHaveBeenCalledTimes(1);
  expect(files.urls()).toEqual(["artlog://saved/new"]);
  expect(files.prune).toHaveBeenCalledTimes(1);
});

it("never restores another account’s images after an owner change", async () => {
  const loading = deferred();
  let owner = "one";
  const files = widgetFiles({ currentOwner: () => owner, prepare: () => loading.promise });
  const pending = files.launch().publish("one", [art], defaultWidgetSettings);
  owner = "two";
  loading.resolve(photo("photo.jpg"));
  await pending;
  expect(files.write).not.toHaveBeenCalled();
});

it("replaces deleted or unavailable art with a settings link and clears old images", async () => {
  const files = widgetFiles({ prepare: async () => undefined });
  expect(await files.launch().publish("one", [art], defaultWidgetSettings)).toEqual({ ready: [] });
  expect(files.urls()).toEqual(["artlog://widgets"]);
  expect(files.prune).toHaveBeenCalledWith([]);
});

it("does only the work a change needs", async () => {
  const files = widgetFiles();
  const publisher = files.launch();
  const bare = { ...art, id: "bare", paths: [] };
  const first = await publisher.publish("one", [art, bare], defaultWidgetSettings);
  expect(first).toEqual({ ready: [ready] });
  const again = await publisher.publish("one", [{ ...art }, bare], { ...defaultWidgetSettings });
  expect(again?.ready).toBe(first?.ready);
  expect(files.prepare).toHaveBeenCalledTimes(1);
  expect(files.write).toHaveBeenCalledTimes(1);

  const renamed = { ...art, title: "Nymphéas" };
  await publisher.publish("one", [renamed, bare], defaultWidgetSettings);
  await publisher.publish("one", [renamed, bare], { ...defaultWidgetSettings, color: "sage" });
  expect(files.write).toHaveBeenCalledTimes(3);
  const [, [, paper], [, sage]] = files.write.mock.calls;
  expect(sage).not.toEqual(paper);
  expect(files.prepare).toHaveBeenCalledTimes(1);

  await publisher.publish("one", [{ ...art, paths: ["new.jpg"] }, bare], { ...defaultWidgetSettings, color: "sage" });
  expect(files.prepare.mock.calls.map(([path]) => path)).toEqual(["photo.jpg", "new.jpg"]);
  expect(files.remove).toHaveBeenLastCalledWith(["file:///shared/photo.jpg"]);
});

it("continues an interrupted publish instead of starting over, and deletes copies it no longer needs", async () => {
  const works = ["a", "b", "c"].map((id) => ({ ...art, id, paths: [`${id}.jpg`] }));
  const files = widgetFiles();
  const publisher = files.launch();
  await publisher.publish("one", [art], defaultWidgetSettings);
  files.prepare.mockClear();
  const third = deferred();
  files.prepare
    .mockResolvedValueOnce(photo("a.jpg"))
    .mockResolvedValueOnce(photo("b.jpg"))
    .mockReturnValueOnce(third.promise);
  const interrupted = publisher.publish("one", works, defaultWidgetSettings);
  await new Promise(setImmediate);

  await publisher.publish("one", works.slice(1, 2), defaultWidgetSettings);
  expect(files.prepare.mock.calls.map(([path]) => path)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
  expect(files.remove).toHaveBeenCalledWith(["file:///shared/photo.jpg", "file:///shared/a.jpg"]);
  third.resolve(photo("c.jpg"));
  expect(await interrupted).toBeUndefined();
  expect(files.write).toHaveBeenCalledTimes(2);

  await publisher.publish("one", [art], defaultWidgetSettings);
  expect(files.remove).toHaveBeenLastCalledWith(["file:///shared/b.jpg", "file:///shared/c.jpg"]);
});

it("lets other work run while a long collection is drawn, and stops when its copies are deleted", async () => {
  let now = 0;
  jest.spyOn(performance, "now").mockImplementation(() => (now += 10));
  const files = widgetFiles();
  const publisher = files.launch();
  const pending = publisher.publish("one", [art, { ...art, id: "b" }], defaultWidgetSettings);
  setTimeout(() => publisher.forget(), 0);
  expect(await pending).toBeUndefined();
  expect(files.write).not.toHaveBeenCalled();
});

it("falls back to the full photo only until the crop can be read", async () => {
  const files = widgetFiles();
  files.prepare.mockResolvedValueOnce(undefined);
  const publisher = files.launch();
  const work = { ...art, paths: ["crop.jpg", "photo.jpg"] };
  expect(await publisher.publish("one", [work], defaultWidgetSettings)).toMatchObject({
    ready: [{ path: "photo.jpg" }],
  });
  expect(await publisher.publish("one", [work], defaultWidgetSettings)).toMatchObject({
    ready: [{ path: "crop.jpg" }],
  });
  expect(files.write).toHaveBeenCalledTimes(2);
});

it("cycles all artworks and keeps a single selected painting fixed", () => {
  const interval = widgetRotationSeconds * 1000;
  expect([0, 1, 2, 3, 4, 5].map((time) => currentWidgetIndex(3, time * interval))).toEqual([0, 1, 2, 0, 1, 2]);
  expect(currentWidgetIndex(1, 500 * interval)).toBe(0);
});
