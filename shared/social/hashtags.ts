export const MAX_POST_TAGS = 30;
export const MAX_TAG_LENGTH = 50;

const TAG_BODY = /^[\p{L}\p{M}\p{N}_]+$/u;
const LETTER = /\p{L}/u;
// A tag starts at the text's start or after a character that can't continue a word: never inside a word, after `/`
// (a URL fragment), after `&` (an HTML entity like `&#39;`) or after another `#`.
const TAG = /(^|[^\p{L}\p{M}\p{N}_/&#])#([\p{L}\p{M}\p{N}_]+)/gu;
const TYPED_TAG = /(?:^|[^\p{L}\p{M}\p{N}_/&#])#([\p{L}\p{M}\p{N}_]*)$/u;
const WORD_REST = /^[\p{L}\p{M}\p{N}_]+/u;

export type TagRange = { start: number; end: number };

/** The start of a tag in stored form, for prefix search; null when no tag can start with `text`. */
export function normalizeTagPrefix(text: string): string | null {
  const prefix = text.normalize("NFC").toLowerCase();
  return TAG_BODY.test(prefix) && prefix.length <= MAX_TAG_LENGTH ? prefix : null;
}

/** The form a tag is stored and matched in, so #Monet and #monet share a page; null when `body` can't be a tag. */
export function normalizeHashtag(body: string): string | null {
  const tag = normalizeTagPrefix(body);
  return tag && LETTER.test(tag) ? tag : null;
}

/** Where `pattern` finds a sign and its word in `text`, for each word that `normalize` accepts. */
export function findWords(text: string, pattern: RegExp, normalize: (word: string) => string | null) {
  return [...text.matchAll(pattern)].flatMap((match) => {
    const word = normalize(match[2]);
    const start = match.index + match[1].length;
    return word ? [{ start, end: start + 1 + match[2].length, word }] : [];
  });
}

export const findHashtags = (text: string) => findWords(text, TAG, normalizeHashtag);

/** The distinct tags a post is indexed under, in order of first use. */
export function extractHashtags(text: string): string[] {
  const tags = new Set(findHashtags(text).map(({ word }) => word));
  return [...tags].slice(0, MAX_POST_TAGS);
}

/** The tag word around `cursor` while it is being typed, from its `#` to the word's end, with the typed part as `query`. */
export function activeHashtag(text: string, cursor: number): (TagRange & { query: string }) | null {
  // Match strings, not text[index]: a letter past U+FFFF takes two indexes, and neither half counts as a letter.
  const before = text.slice(0, cursor);
  const typed = before.match(TYPED_TAG)?.[1];
  if (typed === undefined) return null;
  const rest = text.slice(cursor).match(WORD_REST)?.[0] ?? "";
  return {
    start: before.length - typed.length - 1,
    end: before.length + rest.length,
    query: typed.normalize("NFC").toLowerCase(),
  };
}

/** Puts `word` in place of `range` and the cursor after its trailing space; null if it would exceed the field limit. */
export function completeWord(
  text: string,
  range: TagRange,
  word: string,
  maxLength: number,
): { text: string; cursor: number } | null {
  const before = text.slice(0, range.start) + word;
  const after = text.slice(range.end);
  const spaced = after.startsWith(" ") ? after : ` ${after}`;
  const completed = before + spaced;
  return completed.length <= maxLength ? { text: completed, cursor: before.length + 1 } : null;
}

export const completeHashtag = (text: string, range: TagRange, tag: string, maxLength: number) =>
  completeWord(text, range, `#${tag}`, maxLength);
