import { findHashtags } from "./hashtags";
import { findMentions } from "./mentions";

export type RichSegment = { text: string; tag?: string; mention?: string };

/** Splits text into plain runs, #tags and @handles. Each is found on the whole text, so its word boundaries hold. */
export function richTextSegments(text: string): RichSegment[] {
  // Neither sign can continue the other's word, so tags and mentions never overlap.
  const found = [
    ...findHashtags(text).map(({ word, ...range }) => ({ ...range, link: { tag: word } })),
    ...findMentions(text).map(({ word, ...range }) => ({ ...range, link: { mention: word } })),
  ].sort((a, b) => a.start - b.start);
  const segments: RichSegment[] = [];
  let last = 0;
  for (const { start, end, link } of found) {
    if (start > last) segments.push({ text: text.slice(last, start) });
    segments.push({ text: text.slice(start, end), ...link });
    last = end;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}
