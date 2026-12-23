import { PRONUNCIATIONS, pronunciationsFor } from "./pronunciations";

it("keeps Robert Henri's surname consistent without changing French first names on other guides", () => {
  const robert = pronunciationsFor("Robert Henri. Snow in New York. Henri painted this in 1902.");
  expect(robert).toContainEqual({ text: "Robert Henri", alias: "Robert Hen-rye" });
  expect(robert.filter(({ text }) => text === "Henri")).toEqual([{ text: "Henri", alias: "Hen-rye" }]);
  const french = pronunciationsFor("Henri Rousseau. The Dream. Robert Henri was his contemporary.");
  expect(french).toContainEqual({ text: "Henri", ipa: "ɑː n ɹ ˈiː" });
});

// Speechify refuses the whole request over one bad entry, so every guide would fail. Its rules and Simba's English phones:
// https://docs.speechify.ai/build/guides/text-to-speech/pronunciation
const VOWELS = "i o u æ ɐ ɑ ɔ ə ɚ ɛ ɜ ɝ ɪ ʊ ʌ ᵻ iː oː uː æː ɑː ɔː ɛː ɜː ɪː aɪ aʊ eɪ iə oʊ ɔɪ".split(" ");
const STRESSED = "ˈaɪ ˈaʊ ˈeɪ ˈi ˈiə ˈiː ˈo ˈoʊ ˈoː ˈu ˈuː ˈæ ˈæː ˈɐ ˈɑ ˈɑː ˈɔ ˈɔː ˈə ˈɛ ˈɛː ˈɜː ˈɪ ˈʊ ˈʌ".split(" ");
const CONSONANTS = "b d f h j k l m n p r s t v w x z ð ŋ ɡ ɹ ɾ ʃ ʒ θ dʒ tʃ".split(" ");
const PHONES = new Set([...VOWELS, ...STRESSED, ...CONSONANTS]);

it("sends only entries Speechify accepts", () => {
  expect(PRONUNCIATIONS.length).toBeLessThanOrEqual(200);
  const texts = PRONUNCIATIONS.map(({ text }) => text.normalize("NFC").toLowerCase());
  expect(texts.filter((text, index) => texts.indexOf(text) !== index)).toEqual([]);
  expect(texts.filter((text) => text !== text.trim() || text.length === 0 || text.length > 64)).toEqual([]);
  const refused = PRONUNCIATIONS.filter((entry) =>
    "ipa" in entry
      ? /\s/.test(entry.text) || !entry.ipa.split(" ").every((phone) => PHONES.has(phone))
      : entry.alias.length === 0 || entry.alias.length > 160,
  );
  expect(refused).toEqual([]);
});

it("stresses exactly one syllable of every phonetic spelling", () => {
  const spelled = PRONUNCIATIONS.flatMap((entry) => ("ipa" in entry ? [entry] : []));
  expect(spelled.filter(({ ipa }) => ipa.split("ˈ").length !== 2)).toEqual([]);
});
