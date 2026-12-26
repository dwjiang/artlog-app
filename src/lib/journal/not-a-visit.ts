/** Saves the person said were not a visit, as a JSON array of saved-work ids; only today's are kept. */
export const notAVisitKey = (owner: string) => `notAVisit:${owner}`;

/** Reads a stored JSON array of ids; anything unreadable counts as empty. */
export function parseIdList(value: string | undefined): string[] {
  try {
    const ids: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
