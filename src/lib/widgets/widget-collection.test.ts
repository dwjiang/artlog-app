import type { ArtworkEncounter, ArtworkPhoto, SavedWork, Visit } from "@/db/schema";

import { widgetArtworkUrl, widgetCollection } from "./widget-collection";
import { defaultWidgetSettings, readWidgetSettings, widgetSettingsKey } from "./widget-settings";

const works = [
  {
    owner: "a",
    localId: "painting",
    title: "Water Lilies",
    artist: "Claude Monet",
    cropPath: "crop.jpg",
    photoPath: "full.jpg",
    deletedAt: null,
  },
  { owner: "b", localId: "private", title: "Another account", deletedAt: null },
  { owner: "a", localId: "deleted", deletedAt: 1 },
] as SavedWork[];
const visits = [
  {
    owner: "a",
    localId: "old",
    venueName: "Old museum",
    visitedOn: "2024-01-02",
  },
  {
    owner: "a",
    localId: "new",
    venueName: "New museum",
    visitedOn: "2026-09-08",
  },
] as Visit[];
const encounters = [
  {
    owner: "a",
    savedLocalId: "painting",
    visitLocalId: "old",
    deletedAt: null,
  },
  {
    owner: "a",
    savedLocalId: "painting",
    visitLocalId: "new",
    deletedAt: null,
  },
] as ArtworkEncounter[];
const photos = [
  {
    owner: "a",
    savedLocalId: "painting",
    kind: "label",
    path: "label.jpg",
    deletedAt: null,
  },
  {
    owner: "b",
    savedLocalId: "painting",
    kind: "full",
    path: "private.jpg",
    deletedAt: null,
  },
] as ArtworkPhoto[];

it("uses the selected encounter for both the memory and the artwork link", () => {
  const all = widgetCollection("a", works, visits, encounters, photos, {
    kind: "collection",
  });
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({
    museum: "New museum",
    visitedOn: "2026-09-08",
    paths: ["crop.jpg", "full.jpg"],
  });
  const [old] = widgetCollection("a", works, visits, encounters, photos, {
    kind: "visit",
    id: "old",
  });
  expect(old.museum).toBe("Old museum");
  expect(widgetArtworkUrl(old)).toBe("artlog://saved/painting?visitId=old");
});

it("orders photos by the shown visit, then capture time, then as stored, and skips rows that do not count", () => {
  const photo = (path: string, visitLocalId: string | null, capturedAt: number, extra = {}) =>
    ({ ...photos[0], kind: "full", path, visitLocalId, capturedAt, ...extra }) as ArtworkPhoto;
  const album = [
    photo("old-visit.jpg", "old", 1),
    photo("late.jpg", "new", 3),
    photo("tie-1.jpg", "new", 2),
    photo("tie-2.jpg", "new", 2),
    photo("tie-1.jpg", "new", 4),
    photo("deleted.jpg", "new", 1, { deletedAt: 1 }),
    photo("detail.jpg", "new", 1, { kind: "detail" }),
    photo("gone.jpg", "new", 1, { savedLocalId: "gone" }),
  ];
  const paths = (source: Parameters<typeof widgetCollection>[5], links = encounters) =>
    widgetCollection("a", works, visits, links, album, source).map((artwork) => artwork.paths);
  expect(paths({ kind: "collection" })).toEqual([
    ["crop.jpg", "tie-1.jpg", "tie-2.jpg", "late.jpg", "old-visit.jpg", "full.jpg"],
  ]);
  expect(paths({ kind: "visit", id: "old" })).toEqual([
    ["crop.jpg", "old-visit.jpg", "tie-1.jpg", "tie-2.jpg", "late.jpg", "full.jpg"],
  ]);
  expect(paths({ kind: "collection" }, [])).toEqual([
    ["crop.jpg", "old-visit.jpg", "tie-1.jpg", "tie-2.jpg", "late.jpg", "full.jpg"],
  ]);
});

it("does work in step with the size of the collection", () => {
  function rowReads(size: number) {
    const reads = jest.fn(Reflect.get);
    const rows = <T extends object>(row: T, fields: (index: number) => Partial<T>) =>
      Array.from({ length: size }, (_, index) => new Proxy({ ...row, ...fields(index) }, { get: reads }));
    widgetCollection(
      "a",
      rows(works[0], (index) => ({ localId: `${index}` })),
      visits,
      rows(encounters[0], (index) => ({ savedLocalId: `${index}` })),
      rows<ArtworkPhoto>({ ...photos[0], kind: "full" }, (index) => ({ savedLocalId: `${index}` })),
      { kind: "collection" },
    );
    return reads.mock.calls.length;
  }
  // Four times the artworks is about four times the reads; matching every artwork with every row would be sixteen.
  expect(rowReads(400)).toBeLessThan(6 * rowReads(100));
});

it("yields nothing for a selected visit or painting that is unavailable", () => {
  expect(
    widgetCollection("a", works, visits, encounters, photos, {
      kind: "artwork",
      id: "deleted",
    }),
  ).toEqual([]);
  expect(
    widgetCollection("a", works, visits, encounters, photos, {
      kind: "artwork",
      id: "private",
    }),
  ).toEqual([]);
  expect(
    widgetCollection(
      "a",
      works,
      visits,
      encounters.map((row) => ({ ...row, deletedAt: 1 })),
      photos,
      { kind: "visit", id: "old" },
    ),
  ).toEqual([]);
});

it("links a widget artwork to its saved page and visit", () => {
  expect(widgetArtworkUrl({ id: "art/1", visitId: "visit 1" })).toBe("artlog://saved/art%2F1?visitId=visit%201");
});

it("round-trips preferences and recovers malformed local settings", () => {
  const selected = {
    source: { kind: "artwork", id: "painting" },
    color: "sage",
    frame: "gilt",
    frameWidth: "wide",
    caption: "none",
  };
  expect(readWidgetSettings(JSON.stringify(selected))).toEqual(selected);
  for (const value of [undefined, "null", "invalid", '{"source":{"kind":"visit"}}']) {
    expect(readWidgetSettings(value)).toEqual(defaultWidgetSettings);
  }
  expect(widgetSettingsKey("account:one")).not.toBe(widgetSettingsKey("account:two"));
});
