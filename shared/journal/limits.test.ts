import { calendarDate } from "./limits";

describe("calendarDate", () => {
  it.each([
    ["America/New_York", "2026-03-08T04:59:59.999Z", "2026-03-07"],
    ["America/New_York", "2026-03-08T05:00:00Z", "2026-03-08"],
    // The clocks went forward that night, so the next midnight comes an hour sooner.
    ["America/New_York", "2026-03-09T03:59:59.999Z", "2026-03-08"],
    ["America/New_York", "2026-03-09T04:00:00Z", "2026-03-09"],
    ["Europe/London", "2026-10-24T22:59:59.999Z", "2026-10-24"],
    ["Europe/London", "2026-10-24T23:00:00Z", "2026-10-25"],
    ["Europe/London", "2026-10-25T23:59:59.999Z", "2026-10-25"],
    ["Europe/London", "2026-10-26T00:00:00Z", "2026-10-26"],
    ["Asia/Kolkata", "2026-12-31T18:29:59.999Z", "2026-12-31"],
    ["Asia/Kolkata", "2026-12-31T18:30:00Z", "2027-01-01"],
  ])("turns the day over at midnight in %s (%s)", (timeZone, at, day) => {
    expect(calendarDate(Date.parse(at), timeZone)).toBe(day);
  });

  it("gives every zone its own day in one pass over all of them", () => {
    const at = Date.parse("2026-12-24T11:30:00Z");
    const zones = Intl.supportedValuesOf("timeZone");
    expect(zones.length).toBeGreaterThan(300);
    const expected = zones.map((timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(at));
    expect(zones.map((timeZone) => calendarDate(at, timeZone))).toEqual(expected);
    expect(zones.map((timeZone) => calendarDate(at, timeZone))).toEqual(expected);
  });

  it("keeps rejecting an unknown zone", () => {
    expect(() => calendarDate(0, "Nope/Zone")).toThrow(RangeError);
    expect(calendarDate(0, "UTC")).toBe("1970-01-01");
    expect(() => calendarDate(0, "Nope/Zone")).toThrow(RangeError);
  });
});
