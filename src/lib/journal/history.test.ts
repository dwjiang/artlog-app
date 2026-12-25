import {
  filterVisits,
  formatElapsed,
  formatVisitDate,
  formatVisitStart,
  groupHistoryByMonth,
  type JournalVisit,
} from "./history";

const visit = (localId: string, fields: Partial<JournalVisit> = {}): JournalVisit => ({
  visibility: "public" as const,
  owner: "account:me",
  localId,
  venueId: "museum" as never,
  venueName: "Musée d’Orsay",
  visitedOn: "2024-02-29",
  timeZone: "Pacific/Kiritimati",
  city: "París",
  country: "FR",
  startedAt: null,
  endedAt: null,
  reflection: null,
  remoteVisitId: null,
  syncedAt: null,
  syncedBy: null,
  revision: 0,
  deletedAt: null,
  ...fields,
});

it("searches dates and geography and groups months without a phone timezone conversion", () => {
  const rows = [visit("a"), visit("b", { visitedOn: "2024-03-01" })];
  for (const query of ["musee", "paris", "fr", "france", "2024-02-29", "feb 29, 2024", "February"]) {
    expect(filterVisits(rows, query)).toContain(rows[0]);
  }
  expect(groupHistoryByMonth(rows).map(({ title, data }) => [title, data.map((row) => row.localId)])).toEqual([
    ["March 2024", ["b"]],
    ["February 2024", ["a"]],
  ]);
});

it("writes every visit day as month, day and year, or without the year, and nothing for a non-date", () => {
  expect(formatVisitDate("2024-02-29")).toBe("Feb 29, 2024");
  expect(formatVisitDate("2026-10-09")).toBe("Oct 9, 2026");
  expect(formatVisitDate("2026-10-09", { year: false })).toBe("Oct 9");
  for (const value of [undefined, null, "", "2026-02-30", "invalid"]) expect(formatVisitDate(value)).toBe("");
});

it("shows a visit start as a time on its own museum day and as a date afterwards", () => {
  const startedAt = Date.UTC(2026, 8, 18, 21, 10);
  expect(formatVisitStart(startedAt, "America/New_York", Date.UTC(2026, 8, 18, 22))).toBe("5:10 PM");
  expect(formatVisitStart(startedAt, "America/New_York", Date.UTC(2026, 8, 19, 15))).toBe("Sep 18, 2026");
  expect(formatVisitStart(startedAt, "Asia/Tokyo", Date.UTC(2026, 8, 18, 22))).toBe("6:10 AM");
});

it("formats elapsed time in hours and minutes", () => {
  expect(formatElapsed(12 * 60_000)).toBe("12m");
  expect(formatElapsed(83 * 60_000)).toBe("1h 23m");
  expect(formatElapsed(-5)).toBe("0m");
});
