import countryCodes from "./countries.json";

export const LIMITS = {
  page: 20,
  maxPage: 50,
  batchRecords: 50,
  batchBytes: 512 * 1024,
  cursorBytes: 8 * 1024,
  note: 20_000,
  snapshot: 10_000,
  typedDetail: 200,
  name: 60,
  bio: 160,
  usernameMin: 3,
  usernameMax: 30,
  searchMax: 100,
  wallItems: 100,
  selectedSaves: 50,
  friends: 200,
  wantToSee: 500,
  companions: 10,
  city: 120,
  reportDetails: 2000,
  feedbackMessage: 2000,
} as const;

export function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
export const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export const isRevision = (value: number) => Number.isSafeInteger(value) && value >= 0;
export const isTimestamp = (value: number) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
export function isTimeZone(value: string): boolean {
  try {
    return value.length <= 100 && !!new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
}
// Hermes takes about 30 times longer to build a formatter than to use one, so a list of dates shares one per zone.
// The zone has to be named: a formatter built without one would keep the phone's old zone after it travels.
const dayFormats = new Map<string, Intl.DateTimeFormat>();
const MAX_DAY_FORMATS = 32;
function dayFormat(timeZone: string): Intl.DateTimeFormat {
  const known = dayFormats.get(timeZone);
  if (known) return known;
  const format = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  if (dayFormats.size >= MAX_DAY_FORMATS) dayFormats.clear();
  dayFormats.set(timeZone, format);
  return format;
}
export function calendarDate(timestamp: number, timeZone: string): string {
  const parts = dayFormat(timeZone).formatToParts(timestamp);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) {
    return false;
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
export function normalizeSearch(value: string): string {
  return value.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase().trim().replaceAll(/\s+/g, " ");
}
/** The normalized people search, or undefined for one the server can't run, so that never leaves the phone. */
export function peopleSearch(query: string): string | undefined {
  const normalized = normalizeSearch(query);
  return query.length <= LIMITS.searchMax
    && !!normalized
    && normalized.length <= LIMITS.searchMax
    && normalized.split(" ").length <= 16
    ? normalized
    : undefined;
}
// ISO 3166-1 assigned alpha-2 codes plus XK, the user-assigned code MapKit and Wikidata emit for Kosovo.
// The seed pipeline reads the same file, so codes it cannot send never reach `invalid_venue`.
const countries = new Set<string>(countryCodes);
export const isCountry = (value: string) => countries.has(value);
