import { compareText } from "@/shared/compare-text";

import type { Exhibition, ExploreFriend } from "./types";

export type ExhibitionTiming = "now" | "opened" | "upcoming";

export const TIMING_OPTIONS: { value: ExhibitionTiming; label: string }[] = [
  { value: "now", label: "Open now" },
  { value: "opened", label: "Just opened" },
  { value: "upcoming", label: "Opening soon" },
];

export const NO_EXHIBITIONS: Record<ExhibitionTiming, string> = {
  now: "No exhibitions on view.",
  opened: "No exhibitions opened in the last 30 days.",
  upcoming: "No upcoming exhibitions listed.",
};

export const timingLabel = (timing: ExhibitionTiming) =>
  TIMING_OPTIONS.find((option) => option.value === timing)!.label;

export const isTiming = (value: unknown): value is ExhibitionTiming =>
  TIMING_OPTIONS.some((option) => option.value === value);

export type ExhibitionStatus = { tone: "warning" | "accent" | "muted"; label: string };

/** Closing countdowns and "ending soon" counts look ahead this far. */
const WINDOW_DAYS = 30;
const JUST_OPENED_DAYS = 30;

const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** "Oct 17" from a calendar date, without a time zone shifting the day. */
export function shortDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(date));
}

const fullDate = (date: string) => `${shortDate(date)}, ${date.slice(0, 4)}`;

/** Whether two calendar dates are so far apart that one without its year, like "Jan 2", reads as a closer day. */
export function isYearApart(a: string, b: string): boolean {
  const [from, to] = a < b ? [a, b] : [b, a];
  return to >= `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`;
}

/** "Oct 17", or "Oct 17, 2028" when that is a year or more from the date it is read against. */
const dateFrom = (reference: string, date: string) => (isYearApart(reference, date) ? fullDate(date) : shortDate(date));

export function isUpcoming(exhibition: Exhibition, today: string): boolean {
  return exhibition.startsOn !== undefined && exhibition.startsOn > today;
}

export function isRunning(exhibition: Exhibition, today: string): boolean {
  return !isUpcoming(exhibition, today) && today <= exhibition.endsOn;
}

export const isClosed = (exhibition: Exhibition, today: string) => today > exhibition.endsOn;

export const isEndingSoon = (exhibition: Exhibition, today: string) =>
  isRunning(exhibition, today) && days(today, exhibition.endsOn) <= WINDOW_DAYS;

/** The one window both the "Just opened" status label and the "Just opened" list use. */
export const isJustOpened = (exhibition: Exhibition, today: string) =>
  isRunning(exhibition, today)
  && exhibition.startsOn !== undefined
  && days(exhibition.startsOn, today) <= JUST_OPENED_DAYS;

/** "Oct 1 – Dec 11, 2026", or "Through Dec 11, 2026" for a show listed only with its closing date. */
export function exhibitionDates({ startsOn, endsOn }: Exhibition): string {
  return startsOn ? `${dateFrom(endsOn, startsOn)} – ${fullDate(endsOn)}` : `Through ${fullDate(endsOn)}`;
}

export function exhibitionStatus(exhibition: Exhibition, today: string): ExhibitionStatus {
  const { startsOn } = exhibition;
  if (startsOn && startsOn > today) {
    return {
      tone: "accent",
      label: days(today, startsOn) === 1 ? "Opens tomorrow" : `Opens ${dateFrom(today, startsOn)}`,
    };
  }
  const left = days(today, exhibition.endsOn);
  if (left < 0) return { tone: "muted", label: `Closed ${dateFrom(today, exhibition.endsOn)}` };
  if (left <= WINDOW_DAYS) {
    const label =
      left === 0
        ? "Ends today"
        : left === 1
          ? "Ends tomorrow"
          : left < 14
            ? `Ends in ${left} days`
            : `Ends in ${Math.floor(left / 7)} weeks`;
    return { tone: "warning", label };
  }
  if (isJustOpened(exhibition, today)) return { tone: "muted", label: "Just opened" };
  return { tone: "muted", label: `Until ${dateFrom(today, exhibition.endsOn)}` };
}

export function exhibitionsByTiming(exhibitions: Exhibition[], timing: ExhibitionTiming, today: string): Exhibition[] {
  if (timing === "upcoming") {
    return exhibitions.filter((exhibition) => isUpcoming(exhibition, today)).sort(byStart);
  }
  const running = exhibitions.filter((exhibition) => isRunning(exhibition, today));
  if (timing === "now") return running.sort(byEnd);
  return running.filter((exhibition) => isJustOpened(exhibition, today)).sort((a, b) => byStart(b, a));
}

/** The timings a page can open on or point to when another has nothing; "Just opened" only narrows "Open now". */
const BROAD_TIMINGS = ["now", "upcoming"] as const;
type BroadTiming = (typeof BROAD_TIMINGS)[number];

export const SEE_TIMING: Record<BroadTiming, string> = {
  now: "See what’s open now",
  upcoming: "See what’s opening soon",
};

/** What's on view, else what opens next, skipping `except`; nothing when neither lists a show. */
export function timingWithShows(
  exhibitions: Exhibition[],
  today: string,
  except?: ExhibitionTiming,
): BroadTiming | undefined {
  return BROAD_TIMINGS.find(
    (timing) => timing !== except && exhibitionsByTiming(exhibitions, timing, today).length > 0,
  );
}

/** Everything on view, which already leads with what closes soonest, else what opens next. */
export const defaultTiming = (exhibitions: Exhibition[], today: string): ExhibitionTiming =>
  timingWithShows(exhibitions, today) ?? "now";

// Only lists of shows with opening dates sort by them.
const byStart = (a: Exhibition, b: Exhibition) => compareText(a.startsOn!, b.startsOn!);
const byEnd = (a: Exhibition, b: Exhibition) => compareText(a.endsOn, b.endsOn);

/** "Maya", "Maya and Sam", "Maya, Priya and Sam", then "Maya, Jonah and 2 others". */
export function friendNames(friends: ExploreFriend[]): string {
  const names = friends.map((friend) => friend.name);
  if (names.length <= 1) return names.join("");
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}
