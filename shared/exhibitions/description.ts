// The model is asked for under 160 characters; the margin keeps a slightly long answer rather than none.
export const MAX_DESCRIPTION_CHARS = 300;

/** A show's description as stored: one line of trimmed text, or undefined when empty, too long or not text. */
export function exhibitionDescription(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replaceAll(/\s+/g, " ").trim();
  return text && text.length <= MAX_DESCRIPTION_CHARS ? text : undefined;
}
