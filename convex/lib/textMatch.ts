import { foldText, normalizeText } from "../../shared/catalog/text";
import { parseYearRange } from "./plausibility";

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);
const NAME_QUALIFIERS: Record<string, string> = {
  elder: "elder",
  younger: "younger",
  jr: "junior",
  junior: "junior",
  sr: "senior",
  senior: "senior",
  ii: "ii",
  iii: "iii",
  iv: "iv",
};

export function tokenSet(value: string): Set<string> {
  return new Set(normalizeText(value).split(" ").filter(Boolean));
}

export function jaccard(a: string, b: string): number {
  const left = tokenSet(a);
  const right = tokenSet(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / (left.size + right.size - shared);
}

// Page titles carry site names and artists around separators: "Artist - Title - Museum".
export function segments(value: string): string[] {
  const parts = value
    .split(/\s+[|\-–—:]\s+|\s*\|\s*|\.\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 1 ? [value, ...parts] : [value];
}

export function titleSimilarity(label: string, page: string): number {
  return Math.max(0, ...segments(page).map((segment) => jaccard(label, segment)));
}

export const TITLE_MATCH_THRESHOLD = 0.6;

const DERIVATIVE_QUALIFIERS = /\b(?:study|studies|sketch|poster|print|copy|after|replica)\b/g;

export function titleQualifiersMatch(a: string, b: string): boolean {
  const qualifiers = (title: string) =>
    new Set(
      (normalizeText(title).match(DERIVATIVE_QUALIFIERS) ?? []).map((term) => (term === "studies" ? "study" : term)),
    );
  const left = qualifiers(a);
  const right = qualifiers(b);
  return left.size === right.size && [...left].every((term) => right.has(term));
}

function letterPairs(value: string): Map<string, number> {
  const compact = normalizeText(value).replaceAll(" ", "");
  const pairs = new Map<string, number>();
  for (let index = 0; index < compact.length - 1; index++) {
    const pair = compact.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  return pairs;
}

// Dice over letter pairs with spaces and punctuation dropped, so a misread "Blochbauer" still meets "Bloch-Bauer".
export function spellingSimilarity(a: string, b: string): number {
  const left = letterPairs(a);
  const right = letterPairs(b);
  let total = 0;
  let shared = 0;
  for (const [pair, count] of left) {
    total += count;
    shared += Math.min(count, right.get(pair) ?? 0);
  }
  for (const count of right.values()) total += count;
  return total === 0 ? 0 : (2 * shared) / total;
}

export function titleMatches(label: string, page: string): boolean {
  return titleQualifiersMatch(label, page) && titleSimilarity(label, page) >= TITLE_MATCH_THRESHOLD;
}

export function exactTitle(label: string, page: string): boolean {
  const wanted = normalizeText(label);
  return wanted !== "" && segments(page).some((segment) => normalizeText(segment) === wanted);
}

export function mentions(text: string, phrase: string): boolean {
  const wanted = normalizeText(phrase);
  return wanted !== "" && ` ${normalizeText(text)} `.includes(` ${wanted} `);
}

function nameTokens(value: string): string[] {
  return normalizeText(value)
    .split(" ")
    .filter((token) => token && !NAME_SUFFIXES.has(token));
}

function personNameTokens(value: string): string[] {
  const parts = value
    .split(",")
    .map((part) => nameTokens(part).filter((token) => token !== "the" && !Object.hasOwn(NAME_QUALIFIERS, token)))
    .filter((part) => part.length);
  // A comma separates family and given names; suffix-only parts have already been removed.
  return parts.length === 2 ? [...parts[1], ...parts[0]] : parts.flat();
}

export function personMatches(a: string, b: string): boolean {
  const qualifier = (name: string) =>
    normalizeText(name)
      .split(" ")
      .map((token) => NAME_QUALIFIERS[token])
      .find(Boolean);
  const [leftQualifier, rightQualifier] = [qualifier(a), qualifier(b)];
  if (leftQualifier && rightQualifier && leftQualifier !== rightQualifier) {
    return false;
  }
  const left = personNameTokens(a);
  const right = personNameTokens(b);
  if (left.length === 0 || right.length === 0) return false;
  if (jaccard(left.join(" "), right.join(" ")) === 1) return true;
  const last = left[left.length - 1];
  if (last !== right[right.length - 1] || last.length < 3) return false;
  if (left.length === 1 || right.length === 1) return true;
  const [first, other] = [left[0], right[0]];
  return (
    first === other
    || (first.length === 1 && other.startsWith(first))
    || (other.length === 1 && first.startsWith(other))
  );
}

// Wall labels often shorten a name to its particle and surname: "Van Gogh" for "Vincent van Gogh".
export function surnameMatches(label: string, name: string): boolean {
  if (personMatches(label, name)) return true;
  const short = personNameTokens(label);
  const full = personNameTokens(name);
  const offset = full.length - short.length;
  return short.length > 1 && offset > 0 && short.every((token, index) => token === full[offset + index]);
}

export function artistMentioned(text: string, artist: string): boolean {
  if (mentions(text, artist)) return true;
  const tokens = nameTokens(artist);
  if (tokens.length < 2) return false;
  const last = tokens[tokens.length - 1];
  const given = tokens.slice(0, -1);
  const initials = given.map((token) => token[0]);
  return [`${last} ${given.join(" ")}`, `${initials.join(" ")} ${last}`, `${initials.join("")} ${last}`].some(
    (variant) => mentions(text, variant),
  );
}

export const HEADING_MARKER = /^#{1,6}[ \t]+/gm;

// Search and extracted reference pages arrive as markdown; search links can identify the artwork. The
// model gets plain prose: quotes must be copied verbatim, and a copy that drops `*` or `[text](url)`
// would not match.
export function plainMarkdown(text: string): string {
  return (
    text
      // Footnote markers ("1916.[[1]](…#cite_note-1)", "[2]", "[citation needed]") sit inside sentences a copy drops them from.
      .replaceAll(
        /\[\[(?:\d+|[a-z])\]\]\((?:[^()]|\([^()]*\))*\)|\[(?:\d+|[a-z]|citation needed|note \d+)\](?!\()/gi,
        "",
      )
      .replaceAll(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
      .replaceAll(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
      .replaceAll(HEADING_MARKER, "")
      .replaceAll(/(\*{1,3})(?=\S)([^*\n]+?)(?<=\S)\1/g, "$2")
      .replaceAll(/(?<![\w_])(_{1,3})(?=\S)([^_\n]+?)(?<=\S)\1(?![\w_])/g, "$2")
      .replaceAll(/\n{3,}/g, "\n\n")
  );
}

const ACCESSION_FIELD = /\b(?:accession|inventory|inv|object)(?:\s+(?:no|number))?[.:\s#]+/;

export function accessionPattern(value: string): RegExp {
  // Bare numbers also occur in dates, dimensions and edition sizes.
  const prefix = /^\d+$/.test(value) ? ACCESSION_FIELD.source : "(^|[^\\p{L}\\p{N}./-])";
  return new RegExp(
    `${prefix}${value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|[./-][\\p{L}\\p{N}])`,
    "iu",
  );
}

export type WorkLabel = { title: string; artist: string; date?: string; accession?: string };

// Words that title many works. A page naming only these doesn't show which work it means.
const GENERIC_TITLE_WORDS = new Set(
  (
    "untitled sans titre ohne titel zonder titel sin titulo sem titulo senza titolo a the of an "
    + "self portrait autoportrait zelfportret selbstbildnis autorretrato autoritratto "
    + "landscape still life nude composition abstract abstraction figure drawing painting"
  ).split(" "),
);
const ARTIST_REACH = 300;
const YEAR_REACH = 100;
const QUALIFIER_REACH = 20;
const MIN_UNDATED_TITLE_WORDS = 3;
const ENTRY_BREAK = /[;!?]|\n\s*\n|(?<!\bca|\bno|\binv|\b\p{L})\.\s+/u;
const METADATA = /\b(?:acquired|acquisition|purchased?|bought|gift|bequest|accession|inventory|inv|object number)\b/;
const YEAR = /(?<!\d[./-])\b(?:1\d{3}|20\d{2})(?:[–—/-](?:\d{4}|\d{2}))?\b(?![./-]\d)/g;
const NUMBERED_VARIANT = /^[ \t(:–—-]*(?:,?\s*(?:no\.?|number|version|part|edition|series|#)\s*)?(?:\d{1,3}|[ivx]+)\b/;

const AUDIO_HEADING = /^#{1,6}[ \t]+audio(?:[ \t]+(?:guide|tour))?[ \t]*$/i;
const RECORDING_SUBTITLE = /^##[ \t]+(?:Gallery[ \t]+\d+\b|.+,[ \t]+(?:ca\.?[ \t]+)?\d{3,4}\b)/i;

export function splitAudioGuide(markdown: string): { script: string; rest: string } {
  const script: string[] = [];
  const rest: string[] = [];
  let audioLevel = 0;
  let afterRecordingTitle = false;
  for (const line of markdown.split(/\r?\n/)) {
    // The Met nests a numbered h1 and sometimes a gallery or artist/date h2 inside Audio.
    const heading = /^(#{1,6})[ \t]+(#?\d+\.)?/.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (AUDIO_HEADING.test(line)) {
        audioLevel = level;
      } else if (level <= audioLevel && !heading[2] && !(afterRecordingTitle && RECORDING_SUBTITLE.test(line))) {
        audioLevel = 0;
      }
    }
    if (line.trim()) afterRecordingTitle = !!heading?.[2];
    (audioLevel ? script : rest).push(line);
  }
  return { script: script.join("\n"), rest: rest.join("\n") };
}

export function beforeRelatedWorks(text: string): string {
  return text.split(/\b(?:related|more)\s+(?:artworks?|works?|objects?)\b/i, 1)[0];
}

export function webMatchCriteria(label: WorkLabel) {
  const title = normalizeText(label.title);
  if (!title || !normalizeText(label.artist)) return null;
  const words = title.split(" ");
  const generic = words.every((word) => GENERIC_TITLE_WORDS.has(word));
  const date = label.date?.trim().replace(/\.+$/, "");
  const years = date ? parseYearRange(date) : null;
  const accession = label.accession ? accessionPattern(foldText(label.accession)) : undefined;
  const undated = !date || /^(?:n\.?d|undated|unknown)$/i.test(date);
  const distinctiveTitle = undated && words.length >= MIN_UNDATED_TITLE_WORDS;
  if (!accession && (generic || (!years && !distinctiveTitle))) return null;
  return { title, words, generic, years, accession };
}

// Adjacent lines may be individual fields of a multiline caption, or entirely different objects.
function captionField(line: string, label: WorkLabel): boolean {
  const value = line.trim();
  if (!value) return false;
  if (normalizeText(value) === normalizeText(label.artist)) return true;
  if (/^(?:ca\.?\s*)?\d{4}(?:[–—/-]\d{2,4})?\.?$/.test(value)) return true;
  const id = value.replace(ACCESSION_FIELD, "");
  return !!label.accession && id === foldText(label.accession);
}

function captionSide(text: string, label: WorkLabel, side: "before" | "after"): string {
  const entries = text.split(ENTRY_BREAK);
  const lines = (side === "before" ? entries.at(-1)! : entries[0]).split("\n");
  if (side === "before") lines.reverse();
  const boundary = lines.findIndex((line, index) => index > 0 && !captionField(line, label));
  if (boundary !== -1) lines.length = boundary;
  return (side === "before" ? lines.reverse() : lines).join("\n");
}

// A range before the artist can be the work's date. A range after their name can be their lifespan.
function withoutLifeDates(text: string, artist: string): string {
  return text
    .replaceAll(/\b(?:born|died|[bd]\.?)\s*\d{4}\b/g, "")
    .replaceAll(/\b\d{4}\s*[–—-]\s*(?:\d{4}\b|(?=\)))/g, (range, index: number, caption: string) =>
      artistMentioned(caption.slice(0, index), artist) ? "" : range,
    );
}

// Use the first year following the title, before acquisition and inventory details. A one-word
// title also needs a direct date ("Harbor, 1994").
function captionYear(before: string, after: string, singleWord: boolean): number | undefined {
  const following = after.slice(0, YEAR_REACH).split(METADATA, 1)[0];
  const [first] = following.matchAll(YEAR);
  if (singleWord && (!first || !/^[\s,"'’”(–—-]*(?:in\s+)?$/.test(following.slice(0, first.index)))) return undefined;
  const year = first?.[0] ?? before.slice(-YEAR_REACH).split(METADATA, 1)[0].match(YEAR)?.at(-1);
  return year ? Number(year.slice(0, 4)) : undefined;
}

function completeTitle(before: string, after: string): boolean {
  const opening = before.match(/(?:^|[\s(])["'‘“«]([^"'‘’“”«»]*)$/u);
  const closing = after.match(/^([^"'‘’“”«»]*)["'’”»](?!\p{L})/u);
  if (opening && closing) return !normalizeText(opening[1]) && !normalizeText(closing[1]);
  // In an Artist, Title, Date caption, words before the next comma still belong to the title.
  return !(/,\s*$/.test(before) && /^[ \t]+\p{L}[\p{L} \t]*,/u.test(after));
}

export function namesWork(text: string, label: WorkLabel): boolean {
  const criteria = webMatchCriteria(label);
  if (!criteria) return false;
  const { title, words, generic, years, accession } = criteria;
  const allowUndated = !accession && !years;

  // Match normalized words while keeping punctuation for accession numbers and caption boundaries.
  const page = foldText(text);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`, "gu");
  for (const match of page.matchAll(pattern)) {
    if (ENTRY_BREAK.test(match[0]) || match[0].includes("\n")) continue;
    const start = match.index;
    const end = start + match[0].length;
    const before = captionSide(page.slice(Math.max(0, start - ARTIST_REACH), start), label, "before");
    const after = captionSide(page.slice(end, end + ARTIST_REACH), label, "after");
    if (NUMBERED_VARIANT.test(after) || !completeTitle(before, after)) continue;
    const suffix = after.match(/^[ \t(:–—-]*(?!after\b)\p{L}+/u)?.[0] ?? "";
    if (!titleQualifiersMatch(title, before.slice(-QUALIFIER_REACH) + match[0] + suffix)) continue;
    if (!artistMentioned(before, label.artist) && !artistMentioned(after, label.artist)) continue;
    if (accession && (accession.test(before) || accession.test(after))) return true;
    if (generic) continue;
    if (allowUndated) return true;
    const year = captionYear(
      withoutLifeDates(before, label.artist),
      withoutLifeDates(after, label.artist),
      words.length === 1,
    );
    if (year && years && years.start <= year && year <= years.end) return true;
  }
  return false;
}
