/** The entries of a comma-separated environment variable. */
export function envList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
