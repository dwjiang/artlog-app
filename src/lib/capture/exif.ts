function coordinate(degrees: unknown, reference: unknown, limit: number): number | undefined {
  if (typeof degrees !== "number" || !Number.isFinite(degrees) || Math.abs(degrees) > limit) return;
  if (reference === "S" || reference === "W") return -Math.abs(degrees);
  if (reference === "N" || reference === "E") return Math.abs(degrees);
  return degrees;
}

function captureTime(value: unknown, offset: unknown): number | undefined {
  if (typeof value !== "string") return;
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) return;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  // Validate calendar fields without the phone's daylight-saving transitions.
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
    || date.getUTCHours() !== hour
    || date.getUTCMinutes() !== minute
    || date.getUTCSeconds() !== second
  ) {
    return;
  }
  const withOffset =
    typeof offset === "string" && /^[+-]\d{2}:\d{2}$/.test(offset)
      ? Date.parse(`${value.slice(0, 10).replaceAll(":", "-")}T${value.slice(11)}${offset}`)
      : NaN;
  // EXIF without an offset is a local wall-clock time, not UTC.
  const timestamp = Number.isFinite(withOffset)
    ? withOffset
    : new Date(year, month - 1, day, hour, minute, second).getTime();
  // Pre-1970 dates come from reset camera clocks or scans; the journal only accepts non-negative timestamps.
  return timestamp >= 0 ? timestamp : undefined;
}

export function extractCaptureMeta(exif: Record<string, unknown> | null | undefined): {
  lat?: number;
  lng?: number;
  capturedAt: number;
} {
  const lat = coordinate(exif?.GPSLatitude, exif?.GPSLatitudeRef, 90);
  const lng = coordinate(exif?.GPSLongitude, exif?.GPSLongitudeRef, 180);
  return {
    ...(lat === undefined ? {} : { lat }),
    ...(lng === undefined ? {} : { lng }),
    capturedAt: captureTime(exif?.DateTimeOriginal, exif?.OffsetTimeOriginal) ?? Date.now(),
  };
}
