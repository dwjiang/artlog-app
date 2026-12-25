import type { ArtworkEncounter, Visit, SavedWork } from "@/db/schema";
import type { VenueRow } from "@/lib/venue/resolve";

import { groupHistoryByMonth } from "./history";
import { searchVisitSummaries, visitSummaries, visitsAtPlace } from "./visit-summaries";

const visit = (localId: string, visitedOn: string, venueId = "museum"): Visit =>
  ({
    owner: "a",
    localId,
    visitedOn,
    venueId,
    venueName: "Musée d’Orsay",
    timeZone: "Europe/Paris",
    reflection: "private",
    revision: 0,
  }) as Visit;
const work = (localId: string, visitLocalId: string | null, extra = {}): SavedWork =>
  ({
    owner: "a",
    localId,
    visitLocalId,
    title: "Water Lilies",
    artist: "Claude Monet",
    savedAt: 1,
    deletedAt: null,
    ...extra,
  }) as SavedWork;
const metadata = new Map<string, VenueRow>([
  [
    "museum",
    {
      region: "paris",
      city: "Paris",
      cityKey: "paris",
      country: "FR",
      lat: 48.86,
      lng: 2.32,
    } as VenueRow,
  ],
]);
const summaries = () =>
  visitSummaries(
    [visit("old", "2024-01-01"), visit("repeat", "2024-02-29"), visit("new", "2024-02-29", "unmapped")],
    [
      work("painting", "old"),
      work("import", null),
      work("foreign", "old", { owner: "b" }),
      work("deleted", "old", { deletedAt: 1 }),
    ],
    metadata,
    "a",
    [
      {
        owner: "a",
        savedLocalId: "painting",
        visitLocalId: "old",
        deletedAt: null,
      } as ArtworkEncounter,
    ],
  );

it("sorts repeat and empty visits newest first and groups calendar months", () => {
  const rows = summaries();
  expect(rows.map((row) => row.localId)).toEqual(["repeat", "new", "old"]);
  expect(rows.map((row) => row.works.length)).toEqual([0, 0, 1]);
  expect(groupHistoryByMonth(rows).map((group) => group.title)).toEqual(["February 2024", "January 2024"]);
});

it("lists a visit's artworks newest first and ignores links it cannot follow", () => {
  const link = (savedLocalId: string, extra = {}) =>
    ({ owner: "a", savedLocalId, visitLocalId: "old", deletedAt: null, ...extra }) as ArtworkEncounter;
  const [older, tieB, tieA, first, repeated] = [
    work("older", null),
    work("tie-b", null, { savedAt: 2 }),
    work("tie-a", null, { savedAt: 2 }),
    work("repeated", null, { savedAt: 3 }),
    work("repeated", null, { savedAt: 4 }),
  ];
  const [row] = visitSummaries(
    [visit("old", "2024-01-01")],
    [older, tieB, work("deleted", null, { deletedAt: 1 }), tieA, first, repeated],
    metadata,
    "a",
    [
      link("older"),
      link("tie-b"),
      link("tie-a"),
      link("repeated"),
      link("deleted"),
      link("missing"),
      link("older", { deletedAt: 1 }),
      link("older", { owner: "b" }),
    ],
  );
  expect(row.works).toHaveLength(4);
  for (const [index, expected] of [first, tieA, tieB, older].entries()) expect(row.works[index]).toBe(expected);
});

it("searches museum, country, place, date, and saved art while retaining whole visits", () => {
  for (const query of ["orsay", "France", "Paris", "2024-01-01", "Monet"]) {
    expect(searchVisitSummaries(summaries(), query).map((row) => row.localId)).toContain("old");
  }
  expect(searchVisitSummaries(summaries(), "Monet")).toHaveLength(1);
  expect(searchVisitSummaries(summaries(), "private")).toEqual([]);
  expect(searchVisitSummaries(summaries(), "x")).toEqual([]);
});

it("finds a place's visits and keeps visits without place metadata", () => {
  expect(visitsAtPlace(summaries(), "paris")).toHaveLength(2);
  expect(summaries()).toHaveLength(3);
});

it("never includes another owner’s visits", () => {
  expect(visitSummaries([visit("secret", "2024-01-01")], [], metadata, "b")).toEqual([]);
});

it("uses bundled region labels when a museum has no city metadata", () => {
  const rows = visitSummaries(
    [visit("one", "2024-01-01")],
    [],
    new Map([["museum", { region: "new-york", lat: 40, lng: -73 } as VenueRow]]),
    "a",
  );
  expect(rows[0].location).toBe("New York, United States");
  expect(visitsAtPlace(rows, "region:new-york")).toHaveLength(1);
  expect(searchVisitSummaries(rows, "new york")).toHaveLength(1);
});
