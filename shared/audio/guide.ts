import type { FactSheetEntry, GuideSection, GuideSentence } from "../../convex/lib/validators";
import { expandYearEnd } from "../catalog/dates";
import { separateUnspacedCharacters } from "../docent/word-boundaries";

export const GUIDE_MODEL = "deepseek/deepseek-v4.1-flash-1214";
export const GUIDE_SECTIONS = ["hook", "look", "story", "takeaway"] as const satisfies readonly GuideSection[];

// Wikidata summary lines and museum label-value rows restate the opening or read as a catalogue, and so
// does a bare title or caption ("Oil on canvas."); the model pads with them when a stop runs short.
const CATALOGUE_LINE =
  /^(?:label|title|creator|artist|maker|date|inception|material|medium|height|width|dimensions|movement|genre|depicts|location|collection|inventory number|accession number|object number|copyright status|rights|credit line|provenance|classification|culture|period|department)\s*:/i;
const MIN_PROSE_WORDS = 6;
// Captions, label rows and credit lines ("Medium Oil on canvas on board", "Gift of J. Pierpont Morgan, 1907") are
// short and never end like a sentence.
const MAX_CAPTION_WORDS = 12;

// Length thresholds estimate one word per two Han/kana characters rather than treating an unspaced
// paragraph as one word. The batch filter uses the same character ranges and estimate.
const UNSPACED = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/gu;
function wordCount(text: string): number {
  const characters = text.match(UNSPACED)?.length ?? 0;
  if (!characters) return text.trim().split(/\s+/).filter(Boolean).length;
  const otherWords = text.replaceAll(UNSPACED, " ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return otherWords + Math.ceil(characters / 2);
}

export function isCatalogueLine(text: string): boolean {
  const line = text.trim();
  const words = wordCount(line);
  return (
    CATALOGUE_LINE.test(line)
    || words < MIN_PROSE_WORDS
    || (words <= MAX_CAPTION_WORDS && !/[.!?…。！？]["'”’）」』]*$/.test(line))
  );
}

// The guide only ever sees prose.
export function guideResearch(facts: FactSheetEntry[]): FactSheetEntry[] {
  return facts.filter((fact) => !isCatalogueLine(fact.text));
}

// Below two prose facts and twenty-five words of them, the shortest stop could only pad or invent.
// Background explains what a work shows; it cannot stand in for knowing something about the work.
export function narratable(research: readonly { text: string; background?: boolean }[]): boolean {
  const aboutWork = research.filter((fact) => !fact.background);
  return aboutWork.length >= 2 && aboutWork.reduce((words, fact) => words + wordCount(fact.text), 0) >= 25;
}

const SENTENCE_END = /[.!?…]["'”’)]*$/;
// A sentence copied from a caption, or written without a full stop, would run on into the next one.
export const closeSentence = (sentence: string) =>
  !sentence || SENTENCE_END.test(sentence) ? sentence : `${sentence}.`;

export type GuideLine = {
  sentence: string;
  fact_ids: string[];
  support: string;
  section: GuideSection;
};

// The model answers with its plan and then sections; the spoken script is the sections' paragraphs in
// order, each keeping its section, and the plan is only there to steer the writing.
export function parseGuideLines(value: unknown): GuideLine[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const sections = value as Record<string, unknown>;
  const lines: GuideLine[] = [];
  for (const section of GUIDE_SECTIONS) {
    const entries = sections[section];
    if (!Array.isArray(entries)) return null;
    for (const entry of entries) {
      if (
        !entry
        || typeof entry !== "object"
        || typeof entry.sentence !== "string"
        || typeof entry.support !== "string"
        || !Array.isArray(entry.fact_ids)
        || !entry.fact_ids.every((id: unknown) => typeof id === "string")
      ) {
        return null;
      }
      lines.push({
        sentence: closeSentence(entry.sentence.replaceAll(/\s+/g, " ").trim()),
        fact_ids: entry.fact_ids,
        support: entry.support,
        section,
      });
    }
  }
  return lines;
}

// Typography varies between a page and its copy: quote marks, accents, dash and hyphen styles, case and
// spacing. The words must not. NFKD strips accents; these letters have no separate accent to strip.
const FOLDED: Record<string, string> = {
  ø: "o",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
  "×": "x",
};

export function normalizePassage(text: string): string {
  // Quote marks go first: NFKD would split an acute accent typed as an apostrophe ("Monet´s") into a space.
  return text
    .replaceAll(/["'‘’‚‛“”„‟«»‹›´`ʼ]/g, "")
    .normalize("NFKD")
    .replaceAll(/[\p{M}­]/gu, "")
    .toLowerCase()
    .replaceAll(/[øæœßłđðþı×]/g, (letter) => FOLDED[letter])
    .replaceAll(/[‐‑‒–—―-]+/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

// A catalogue's pointer to another entry, figure or footnote, never spoken, so a span may drop it without
// marking the cut: "(see cat. 45)", "(cat. no. 45)", "(figs. 3–4)", "(see fig. 3 and cat. 45)", "[pl. IV]", "[3]".
const REFERENCE_TARGET = String.raw`(?:(?:cat|fig|figure|no|nr|pl|plate|pp?|ill)s?\.?(?:\s*no\.?)?\s*)?(?:\d+[a-z]?|[ivxlc]+)\b`;
const CROSS_REFERENCE = new RegExp(
  String.raw`[([](?:see\s+(?:also\s+)?)?(?:cat|fig|figure|no|nr|pl|plate|pp?|ill)s?\.?(?:\s*no\.?)?\s*(?:\d+[a-z]?|[ivxlc]+)\b(?:\s*(?:[,;–—-]|and|&)\s*${REFERENCE_TARGET})*[)\]]|\[\d+\]`,
  "giu",
);

type Evidence = Map<string, readonly string[]>;
export type GuideFact = Pick<FactSheetEntry, "id" | "text" | "background">;

// An elided word ("qu'en", "l'autel", "dell'arte") reads as one word once its apostrophe is dropped, so a
// span starting or ending inside it would not match whole words; each text is also read with the elision split.
const ELISION = /(?<=\p{L})['’ʼ´](?=\p{L})/gu;
const readings = (text: string) => [text, text.replaceAll(ELISION, " ")];

// Each fact as printed and as read aloud, without its cross-references.
function evidenceOf(facts: readonly GuideFact[]) {
  const evidence: Evidence = new Map(
    facts.map((fact) => [
      fact.id,
      [fact.text, fact.text.replaceAll(CROSS_REFERENCE, " ")].flatMap(readings).map(normalizePassage),
    ]),
  );
  const visible = new Map(evidence);
  for (const fact of facts) if (fact.background) visible.delete(fact.id);
  return (section: GuideSection) => (section === "look" ? visible : evidence);
}

// Clauses split at the span's own punctuation; numeric ranges stay whole so an abbreviated endpoint cannot
// disappear as a short clause. A clause of marks alone ("/") says nothing and is dropped.
function supportParts(support: string): { span: string; clauses: string[] } {
  const marked = support.replaceAll(/-{2,}|\s+-\s+/g, " — ");
  const clauses = marked
    .split(/[.…,;:()[\]]|(?<!\d\s*)[—–]|[—–](?!\s*\d)/)
    .map(normalizePassage)
    .filter((clause) => /[\p{L}\p{N}]/u.test(clause));
  return { span: normalizePassage(marked), clauses };
}

// Whole words only, so "not" is never found inside "notable"; unspaced scripts have character boundaries.
function quotes(texts: readonly string[], passage: string): boolean {
  const escaped = separateUnspacedCharacters(passage).replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, "u");
  return texts.some((text) => pattern.test(separateUnspacedCharacters(text)));
}

function grounded(line: GuideLine, evidence: Evidence): boolean {
  const cited = line.fact_ids.flatMap((id) => evidence.get(id) ?? []);
  return readings(line.support).some((support) => {
    const { span, clauses } = supportParts(support);
    if (span.length >= 8 && quotes(cited, span)) return true;
    return clauses.some((clause) => clause.length >= 8) && clauses.every((clause) => quotes(cited, clause));
  });
}

// A sentence is grounded only if the model can point at the evidence: its support span, or else every
// clause of it, must appear verbatim in a fact it cites. Clauses may skip list items, asides such as a
// catalogue's "(see cat. 45)", or join two passages; paraphrase and invention have no such span.
export function unsupportedLines(lines: GuideLine[], facts: readonly GuideFact[]): GuideLine[] {
  const evidenceFor = evidenceOf(facts);
  return lines.filter((line) => {
    const evidence = evidenceFor(line.section);
    return line.fact_ids.some((id) => !evidence.has(id)) || !grounded(line, evidence);
  });
}

// A span that joins two facts while citing one is still verbatim evidence; citing the fact it quotes
// costs nothing, where a rejection costs another model call.
export function citeQuotedFacts(lines: GuideLine[], facts: readonly GuideFact[]): GuideLine[] {
  const evidenceFor = evidenceOf(facts);
  return lines.map((line) => {
    const evidence = evidenceFor(line.section);
    if (grounded(line, evidence)) return line;
    const quoting = (passage: string) => [...evidence].find(([, texts]) => quotes(texts, passage))?.[0];
    for (const support of readings(line.support)) {
      const { span, clauses } = supportParts(support);
      const whole = span.length >= 8 ? quoting(span) : undefined;
      const ids = whole ? [whole] : clauses.map(quoting);
      if (!clauses.some((clause) => clause.length >= 8) && !whole) continue;
      if (ids.some((id) => id === undefined)) continue;
      return { ...line, fact_ids: [...new Set([...line.fact_ids, ...(ids as string[])])] };
    }
    return line;
  });
}

// Spoken like a wall label, with a pause at each period: "Edward Hopper. Nighthawks. Dated 1942." Only
// a leading year or range, possibly circa, is spoken; the rest of a catalogue date string ("1884–86,
// border added 1888–89") is not speech. Decades, eras, BCE, before or after dates and slash dates
// ("1927/28" may mean either year) would come out wrong as years, so they go unsaid, as does a year the
// title already carries.
const SPOKEN_DATE =
  /^(?:(c|ca|circa|about)\.?\s*)?(\d{4})(?:\s*[–—-]\s*(?:(c|ca|circa|about)\.?\s*)?(\d{1,4}))?(?:,|$)/i;

// A Wikidata item with no usable label is named by its id, which is noise when spoken.
const ITEM_ID = /^Q\d+$/;

export function guideOpening(artwork: { title: string; artist: string; date?: string }): string {
  const label = (value: string) => {
    const text = value.replaceAll(/\s+/g, " ").trim();
    if (!text || ITEM_ID.test(text)) return "";
    return /[.!?]$/.test(text) ? text : `${text}.`;
  };
  const [, circaFirst, first, circaLast, last = ""] = SPOKEN_DATE.exec((artwork.date ?? "").trim()) ?? [];
  const years: string[] = [];
  if (first) {
    // Catalogues abbreviate a range's end ("1665–67", "1898–03"); spoken, both years are whole.
    const end = expandYearEnd(first, last);
    years.push(first);
    if (end > Number(first)) years.push(String(end));
  }
  const spokenDate = years.some((year) => !artwork.title.includes(year))
    ? `${circaFirst || circaLast ? "Circa" : "Dated"} ${years.join(" to ")}.`
    : "";
  return [label(artwork.artist), label(artwork.title), spokenDate].filter(Boolean).join(" ");
}

export function validateGuide(value: unknown, factIds: ReadonlySet<string>, opening: string): GuideSentence[] | null {
  if (
    !Array.isArray(value)
    || value[0]?.sentence !== opening
    || !Array.isArray(value[0]?.factIds)
    || value[0].factIds.length > 0
    || value[0].section !== "hook"
  ) {
    return null;
  }
  const body = validateGuideBody(value.slice(1), factIds);
  if (!body || body.some((line) => line.sentence === opening)) return null;
  // Identification comes from the artwork record; only the researched body needs fact citations.
  const sentences: GuideSentence[] = [{ sentence: opening, factIds: [], section: "hook" }, ...body];
  return sentences.map((line) => line.sentence).join(" ").length <= 4000 ? sentences : null;
}

// Thin research (under eight prose facts) runs shorter: about ten words of script for each fact, plus twenty.
export const THIN_RESEARCH_FACTS = 8;
export const GUIDE_MAX_WORDS = 225;
export function guideWordFloor(factCount: number): number {
  return Math.min(100, 20 + 10 * factCount);
}

// An editor's insertion inside a quote ("[t]he light", "my [most] beautiful") is part of the quote.
const EDITORIAL_INSERT = /\[(?!citation needed\])[\p{L}\p{M}' ]{1,40}\]/gu;

// What is wrong with a script body, said so the writer can fix it on a retry; empty when it is valid.
export function guideBodyProblems(value: unknown, factIds: ReadonlySet<string>): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 24) {
    return ["The script must have 1 to 24 sentences after the opening."];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const entry of value) {
    if (
      !entry
      || typeof entry.sentence !== "string"
      || !GUIDE_SECTIONS.includes(entry.section)
      || !Array.isArray(entry.factIds)
      || entry.factIds.length === 0
      || entry.factIds.some((id: unknown) => typeof id !== "string" || !factIds.has(id))
    ) {
      problems.push("Every sentence needs a section and at least one real fact id.");
      continue;
    }
    const sentence = entry.sentence.replaceAll(/\s+/g, " ").trim();
    // Braces, brackets and tags never belong in speech; they mean JSON or markup leaked into a sentence.
    if (!sentence || sentence.length > 500) {
      problems.push(`"${sentence}" is empty or too long.`);
    } else if (seen.has(sentence)) {
      problems.push(`"${sentence}" is repeated.`);
    } else if (/[{}[\]<>]|\bfact_ids\b/.test(sentence.replaceAll(EDITORIAL_INSERT, ""))) {
      problems.push(`"${sentence}" contains braces, brackets, tags or ids; write it as speech.`);
    } else if (!SENTENCE_END.test(sentence)) {
      problems.push(`"${sentence}" does not end with punctuation.`);
    }
    seen.add(sentence);
    kept.push(sentence);
  }
  const text = kept.join(" ");
  const words = text.split(/\s+/).length;
  const floor = guideWordFloor(factIds.size);
  // Harper reads about 155–165 words a minute: 100–225 words is about 35 to 90 seconds.
  if (words < floor || words > GUIDE_MAX_WORDS) {
    problems.push(`The script has ${words} words after the opening; it needs ${floor} to ${GUIDE_MAX_WORDS}.`);
  }
  if (text.length > 3500) problems.push("The script is longer than 3500 characters.");
  return problems;
}

export function validateGuideBody(value: unknown, factIds: ReadonlySet<string>): GuideSentence[] | null {
  if (guideBodyProblems(value, factIds).length > 0) return null;
  return (value as GuideSentence[]).map((entry) => ({
    sentence: entry.sentence.replaceAll(/\s+/g, " ").trim(),
    factIds: [...new Set<string>(entry.factIds)],
    section: entry.section,
  }));
}
