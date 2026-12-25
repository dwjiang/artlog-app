import {
  defaultTiming,
  exhibitionDates,
  exhibitionStatus,
  exhibitionsByTiming,
  friendNames,
  isEndingSoon,
  timingWithShows,
} from "./exhibition-timing";
import type { Exhibition, ExploreFriend } from "./types";

const TODAY = "2026-10-04";

function show(id: string, startsOn: string | undefined, endsOn: string): Exhibition {
  return { id, title: id, museumId: "aic", startsOn, endsOn, sourceUrl: "https://museum.example/show", friends: [] };
}

describe("exhibition status", () => {
  it.each([
    ["2026-10-04", "Ends today"],
    ["2026-10-05", "Ends tomorrow"],
    ["2026-10-12", "Ends in 8 days"],
    ["2026-10-18", "Ends in 2 weeks"],
    ["2026-10-24", "Ends in 2 weeks"],
    ["2026-10-25", "Ends in 3 weeks"],
    ["2026-11-03", "Ends in 4 weeks"],
  ])("counts down the last 30 days to a closing on %s", (endsOn, label) => {
    expect(exhibitionStatus(show("a", "2026-07-03", endsOn), TODAY)).toEqual({ tone: "warning", label });
  });

  it("names the opening day of a show that has not opened", () => {
    expect(exhibitionStatus(show("a", "2026-10-17", "2027-02-28"), TODAY)).toEqual({
      tone: "accent",
      label: "Opens Oct 17",
    });
    expect(exhibitionStatus(show("a", "2026-10-05", "2027-02-28"), TODAY).label).toBe("Opens tomorrow");
  });

  it("calls a show that opened in the last 30 days just opened", () => {
    expect(exhibitionStatus(show("a", "2026-09-12", "2027-01-18"), TODAY)).toEqual({
      tone: "muted",
      label: "Just opened",
    });
  });

  it("prefers the countdown for a short show that opened recently", () => {
    expect(exhibitionStatus(show("a", "2026-10-01", "2026-10-10"), TODAY).label).toBe("Ends in 6 days");
  });

  it("treats a show listed only with its closing date as on view", () => {
    expect(exhibitionStatus(show("a", undefined, "2027-01-18"), TODAY)).toEqual({
      tone: "muted",
      label: "Until Jan 18",
    });
    expect(exhibitionStatus(show("a", undefined, "2026-10-12"), TODAY).label).toBe("Ends in 8 days");
  });

  it("says when a show closed, from the day after its last day", () => {
    expect(exhibitionStatus(show("a", "2026-06-01", "2026-10-03"), TODAY)).toEqual({
      tone: "muted",
      label: "Closed Oct 3",
    });
  });

  it.each([
    ["2026-04-17", "2027-10-03", "Until Oct 3"],
    ["2026-04-17", "2027-10-04", "Until Oct 4, 2027"],
    ["2026-04-17", "2028-01-02", "Until Jan 2, 2028"],
    ["2028-01-05", "2028-04-02", "Opens Jan 5, 2028"],
    ["2025-06-01", "2025-10-05", "Closed Oct 5"],
    ["2025-06-01", "2025-10-04", "Closed Oct 4, 2025"],
  ])("gives the year only for a date a year or more away, for a run from %s to %s", (startsOn, endsOn, label) => {
    expect(exhibitionStatus(show("a", startsOn, endsOn), TODAY).label).toBe(label);
  });
});

describe("exhibition dates", () => {
  it("spans the viewing period, or gives only the closing date the museum lists", () => {
    expect(exhibitionDates(show("a", "2026-09-22", "2026-11-20"))).toBe("Sep 22 – Nov 20, 2026");
    expect(exhibitionDates(show("a", undefined, "2027-01-18"))).toBe("Through Jan 18, 2027");
  });

  it("gives the opening year of a run of a year or more", () => {
    expect(exhibitionDates(show("a", "2026-10-17", "2027-02-28"))).toBe("Oct 17 – Feb 28, 2027");
    expect(exhibitionDates(show("a", "2026-04-17", "2028-01-02"))).toBe("Apr 17, 2026 – Jan 2, 2028");
  });
});

describe("exhibitions by timing", () => {
  const closed = show("closed", "2026-06-01", "2026-10-03");
  const endingLater = show("ending-later", "2026-08-27", "2026-10-18");
  const endingFirst = show("ending-first", "2026-07-03", "2026-10-12");
  const openedEarlier = show("opened-earlier", "2026-09-12", "2027-01-18");
  const openedLater = show("opened-later", "2026-09-25", "2026-12-12");
  const longRunning = show("long-running", "2026-03-01", "2027-03-01");
  const opensLater = show("opens-later", "2026-10-24", "2027-02-07");
  const opensFirst = show("opens-first", "2026-10-17", "2027-02-28");
  const closingOnly = show("closing-only", undefined, "2026-10-20");
  const all = [
    closed,
    endingLater,
    endingFirst,
    openedEarlier,
    openedLater,
    longRunning,
    opensLater,
    opensFirst,
    closingOnly,
  ];
  const ids = (timing: Parameters<typeof exhibitionsByTiming>[1]) =>
    exhibitionsByTiming(all, timing, TODAY).map((exhibition) => exhibition.id);

  it("counts only shows on view that close within 30 days as ending soon", () => {
    expect(all.filter((exhibition) => isEndingSoon(exhibition, TODAY)).map((exhibition) => exhibition.id)).toEqual([
      "ending-later",
      "ending-first",
      "closing-only",
    ]);
  });

  it("lists the shows opened within the 30 days the status calls just opened, newest first", () => {
    const thirtyDaysIn = show("thirty-days-in", "2026-09-04", "2027-01-18");
    const thirtyOneDaysIn = show("thirty-one-days-in", "2026-09-03", "2027-01-18");
    const opened = exhibitionsByTiming([...all, thirtyDaysIn, thirtyOneDaysIn], "opened", TODAY);
    expect(opened.map((exhibition) => exhibition.id)).toEqual(["opened-later", "opened-earlier", "thirty-days-in"]);
    expect(exhibitionStatus(thirtyDaysIn, TODAY).label).toBe("Just opened");
    expect(exhibitionStatus(thirtyOneDaysIn, TODAY).label).toBe("Until Jan 18");
    expect(exhibitionStatus(openedEarlier, TODAY).label).toBe("Just opened");
  });

  it("lists shows that have not opened yet, soonest first", () => {
    expect(ids("upcoming")).toEqual(["opens-first", "opens-later"]);
  });

  it("lists every show on view, including long runs and closing-only listings, soonest closing first", () => {
    expect(ids("now")).toEqual([
      "ending-first",
      "ending-later",
      "closing-only",
      "opened-later",
      "opened-earlier",
      "long-running",
    ]);
  });

  it("opens on what is on view, even while some of it ends soon, else what opens next", () => {
    expect(defaultTiming(all, TODAY)).toBe("now");
    expect(defaultTiming([closed, longRunning, opensFirst], TODAY)).toBe("now");
    expect(defaultTiming([closed, opensFirst], TODAY)).toBe("upcoming");
    expect(defaultTiming([closed], TODAY)).toBe("now");
  });

  it("points an empty timing at what is on view, else what opens next, and nowhere when nothing is listed", () => {
    expect(timingWithShows([closed, opensFirst], TODAY, "opened")).toBe("upcoming");
    expect(timingWithShows([longRunning, opensFirst], TODAY, "opened")).toBe("now");
    expect(timingWithShows([longRunning], TODAY, "upcoming")).toBe("now");
    expect(timingWithShows([opensFirst], TODAY, "upcoming")).toBeUndefined();
    expect(timingWithShows([closed], TODAY, "now")).toBeUndefined();
  });
});

describe("friend names", () => {
  const friend = (name: string): ExploreFriend => ({ profileId: name, name, avatar: "klee" });

  it.each([
    [["Maya"], "Maya"],
    [["Maya", "Sam"], "Maya and Sam"],
    [["Maya", "Priya", "Sam"], "Maya, Priya and Sam"],
    [["Maya", "Jonah", "Priya", "Sam"], "Maya, Jonah and 2 others"],
  ])("names %j as %s", (names, text) => {
    expect(friendNames(names.map(friend))).toBe(text);
  });
});
