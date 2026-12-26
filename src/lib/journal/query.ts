import { LIMITS, normalizeSearch } from "@/shared/journal/limits";

export function searchTerm(query = ""): string | null {
  const term = normalizeSearch(query);
  return term.length > LIMITS.searchMax ? null : term;
}

export function matchesSearch(fields: (string | null | undefined)[], term: string): boolean {
  const text = normalizeSearch(fields.filter(Boolean).join(" "));
  return term.split(" ").every((word) => text.includes(word));
}
