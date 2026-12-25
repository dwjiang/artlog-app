import { guideWordFloor, type GuideLine } from "./guide";
import { guideBodyFixture, openingFixture, researchFixture, sectionedGuide } from "./guide-fixtures";
import {
  checkedDraft,
  clearedSentences,
  GUIDE_EXAMPLES,
  guideCheckRequest,
  guideDraftCost,
  guideMessages,
  guideSchema,
  guideSentences,
  parseGuideDraft,
} from "./guide-writing";

const line = (sentence: string, section: GuideLine["section"] = "story"): GuideLine => ({
  sentence,
  fact_ids: ["f1"],
  support: "water lilies",
  section,
});
const spoken = (paragraph: string) => guideSentences([line(paragraph)]).map(({ sentence }) => sentence);
const facts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `f${index + 1}`, text: `Fact number ${index + 1}.` }));
const cost = (sentences: string[], removed = 0) =>
  guideDraftCost(
    sentences.map((sentence) => ({ sentence, factIds: ["f1"], section: "story" as const })),
    researchFixture,
    removed,
  );

describe("asking for a stop", () => {
  it("shows finished stops as earlier turns and sends only the research the writer may use", () => {
    const { examples, user } = guideMessages(openingFixture, researchFixture);
    expect(examples).toHaveLength(GUIDE_EXAMPLES.length);
    expect(JSON.parse(user)).toMatchObject({
      opening: openingFixture,
      research: researchFixture.map(({ id, text }) => ({ id, text })),
    });
    expect(user).not.toContain("museum.example");
  });

  it("recognizes the same title with a typographic apostrophe", () => {
    const { examples } = guideMessages("Mary Cassatt. The Child’s Bath. Dated 1893.", researchFixture);
    expect(examples.map(({ user }) => JSON.parse(user).opening)).not.toContain(
      "Mary Cassatt. The Child's Bath. Dated 1893.",
    );
  });

  it("tells the writer which facts are background", () => {
    const [own, story] = researchFixture;
    const { research } = JSON.parse(guideMessages(openingFixture, [own, { ...story, background: true }]).user);
    expect(research[0]).not.toHaveProperty("background");
    expect(research[1].background).toBe(true);
  });

  it("asks for a shorter stop when there is less to tell, always above the floor it must clear", () => {
    const length = (count: number) =>
      JSON.parse(guideMessages(openingFixture, facts(count)).user)
        .length.match(/\d+/g)
        .map(Number) as number[];
    for (const count of [2, 4, 7, 8, 20]) expect(length(count)[0]).toBeGreaterThan(guideWordFloor(count));
    expect(length(2)[1]).toBeLessThan(length(8)[0]);
    expect(length(20)).toEqual(length(8));
  });

  it("plans before the first sentence and lets a sentence cite only the facts it was given", () => {
    const thin = guideSchema(facts(2));
    const rich = guideSchema(facts(8));
    expect(Object.keys(thin.properties)).toEqual(["order", "point_at", "last", "hook", "look", "story", "takeaway"]);
    expect(thin.properties.story.items.properties.fact_ids.items.enum).toEqual(["f1", "f2"]);
    expect(rich.properties.story.maxItems).toBeGreaterThan(thin.properties.story.maxItems);
    // A minimum the research cannot fill makes the model stall until its token cap.
    expect(thin.properties.order.minItems).toBe(2);
    for (const section of ["hook", "look", "story", "takeaway"] as const) {
      expect(rich.properties[section].minItems).toBe(1);
    }
  });

  it("points only at facts about the work, however much background there is to tell", () => {
    const [own, ...rest] = facts(3);
    const { properties } = guideSchema([own, ...rest.map((fact) => ({ ...fact, background: true }))]);
    expect(properties.look.items.properties.fact_ids.items.enum).toEqual(["f1"]);
    expect(properties.point_at.items.properties.fact_ids.items.enum).toEqual(["f1"]);
    expect(properties.story.items.properties.fact_ids.items.enum).toEqual(["f1", "f2", "f3"]);
    // The one fact may say nothing about what can be seen.
    expect(properties.look.minItems).toBe(0);
  });

  it("follows its own rules in every example: real citations, copied evidence and no machine phrases", () => {
    for (const { research, answer, opening } of GUIDE_EXAMPLES) {
      const sentences = parseGuideDraft(answer, research, opening)!;
      expect(sentences).not.toBeNull();
      expect(checkedDraft(sentences, sentences, research)?.cost).toBeLessThan(10);
    }
  });
});

describe("reading a draft", () => {
  it.each([
    ["He was buried at St. Leonhard in the mountains.", 1],
    ["The banker J. P. Morgan bought it. He kept it at home.", 2],
    ["The sitter is Charles I. He was painted at the palace.", 2],
    ["She left after World War I. You can see the ruins.", 2],
    ["She left after World War I. During the fighting she worked in Paris.", 2],
    ["The war was World War I. Paris was under attack.", 2],
    ["The king was Charles V. Later he gave up the throne.", 2],
    ["His patron was John D. Rockefeller Jr. He bought this in 1910.", 2],
    ["She moved to the U.S. It was her first trip abroad.", 2],
    ["The artist was I. M. Pei. He worked in Paris.", 2],
    ["The portrait was by Charles V. Bond.", 1],
    ["The painting belonged to John I. A. Smith.", 1],
    ["The U.S. Army bought it from her.", 1],
    ["He called it “a pond.” Then he painted it again.", 2],
    ["It is about 3.5 metres wide, i.e. wider than you are tall.", 1],
    ["Do you see the bridge? It is on the left.", 2],
    ["He was born in 1840. 1883 is when he moved here.", 2],
  ])("recognizes spoken sentence boundaries: %s", (paragraph, count) => {
    expect(spoken(paragraph)).toHaveLength(count);
    expect(spoken(paragraph).join(" ")).toBe(paragraph);
  });

  it("rejects a draft whose evidence is not copied from the research", () => {
    const script = guideBodyFixture.map(({ sentence }) => line(sentence));
    expect(parseGuideDraft(sectionedGuide(script), researchFixture, openingFixture)).toHaveLength(
      guideBodyFixture.length,
    );
    script[4].support = "lilies float serenely";
    expect(parseGuideDraft(sectionedGuide(script), researchFixture, openingFixture)).toBeNull();
    expect(parseGuideDraft({ story: [] }, researchFixture, openingFixture)).toBeNull();
  });
});

describe("grounding the spoken paragraphs", () => {
  it("rejects title-only evidence attached to an unrelated fact", () => {
    const { answer, research, opening } = GUIDE_EXAMPLES[0];
    const hook = [{ sentence: "The title of this picture is The Bedroom.", support: "The Bedroom", fact_ids: ["f8"] }];
    expect(parseGuideDraft({ ...answer, hook }, research, opening)).toBeNull();
  });

  it("rejects a repeated multi-sentence opening even with valid evidence", () => {
    const { answer, research, opening } = GUIDE_EXAMPLES[0];
    const hook = [{ ...answer.hook[0], sentence: opening }];
    expect(parseGuideDraft({ ...answer, hook }, research, opening)).toBeNull();
    const story = [{ ...answer.story[0], sentence: `${answer.story[0].sentence} ${opening}` }];
    expect(parseGuideDraft({ ...answer, story }, research, opening)).toBeNull();
  });

  it("allows a title at the end of a sentence when the label contains only that title", () => {
    const { answer, research } = GUIDE_EXAMPLES[0];
    const hook = [{ ...answer.hook[0], sentence: "He called this painting The Bedroom." }];
    expect(parseGuideDraft({ ...answer, hook }, research, "The Bedroom.")).not.toBeNull();
  });

  it("cannot repair a visual claim with a quote about the myth", () => {
    const { answer, research, opening } = GUIDE_EXAMPLES[1];
    const claim = {
      sentence: "You can see Apollo wearing the laurel leaves as a crown.",
      support: "he wore its leaves as a crown",
    };
    for (const fact_ids of [["f1"], ["f6"]]) {
      expect(parseGuideDraft({ ...answer, look: [{ ...claim, fact_ids }] }, research, opening)).toBeNull();
    }
  });
});

describe("checking a draft", () => {
  const verdicts = (...values: string[]) => ({
    sentences: values.map((verdict, index) => ({ n: index + 1, notes_say: "", verdict })),
  });
  const three = guideBodyFixture.slice(0, 3);

  it("asks for a verdict on every sentence against the research alone", () => {
    const { user, schema } = guideCheckRequest(openingFixture, researchFixture, three);
    const { notes, sentences } = JSON.parse(user);
    expect(notes).toEqual(researchFixture.map(({ id, text }) => ({ id, text })));
    expect(sentences[0]).toMatchObject({ section: three[0].section, fact_ids: three[0].factIds });
    expect(sentences.map(({ n }: { n: number }) => n)).toEqual([1, 2, 3]);
    expect(schema.properties.sentences).toMatchObject({ minItems: 3, maxItems: 3 });
  });

  it("identifies background for the checker as well as the writer", () => {
    const { research, opening } = GUIDE_EXAMPLES[1];
    const { user } = guideCheckRequest(opening, research, three);
    expect(JSON.parse(user).notes).toEqual(research);
  });

  it("keeps only the sentences the check found in the research", () => {
    expect(clearedSentences(verdicts("ok", "ok", "ok"), three)).toEqual(three);
    expect(clearedSentences(verdicts("ok", "unsupported", "ok"), three)).toEqual([three[0], three[2]]);
    expect(clearedSentences(verdicts("wrong", "ok", "ok"), three)).toEqual(three.slice(1));
  });

  it("does not take a check that skipped a sentence", () => {
    expect(clearedSentences(verdicts("ok", "ok"), three)).toBeNull();
    expect(clearedSentences({}, three)).toBeNull();
    expect(clearedSentences(null, three)).toBeNull();
  });

  it.each(["hook", "look", "story", "takeaway"])("rejects a draft whose entire %s was cut", (section) => {
    const cleared = guideBodyFixture.filter((line) => line.section !== section);
    expect(checkedDraft(guideBodyFixture, cleared, researchFixture)).toBeNull();
  });

  it("can still tell a subject's story without a visual passage", () => {
    const cleared = guideBodyFixture.filter((line) => line.section !== "look");
    const facts = [...researchFixture, { id: "f3", text: "The gardens opened to the public.", background: true }];
    expect(checkedDraft(guideBodyFixture, cleared, facts)?.body).toEqual(cleared);
  });
});

describe("wording about the research", () => {
  const draftWith = (sentence: string) => {
    const [first, ...rest] = guideBodyFixture;
    const sentences = [{ ...first, sentence }, ...rest];
    return checkedDraft(sentences, sentences, researchFixture);
  };

  it.each([
    "There's nothing in the research that describes what the painting shows.",
    "The notes don't say who planted the lilies, or when the pond was dug.",
    "The notes on this painting do not name the gardener who looked after the pond.",
    "According to the sources, the pond was dug before the lilies were planted.",
    "The source describes a pond with lilies that open in the morning light.",
    "Nobody is named in the facts, so the gardener by the pond stays a stranger.",
    "These sources disagree about the year the lilies were planted in the pond.",
    "The pond was dug before the lilies, as the supplied facts make clear.",
    "We know from the notes that he planted the lilies himself, one spring after another.",
    "From the sources, it's clear that he planted the lilies before he painted them.",
    "The sources give no date for the pond, only the name of the man who dug it.",
    "The notes leave out who planted the lilies, and who looked after them later.",
    "The notes identify the gardener by the pond as his friend from the village.",
    "The sources said that the pond was dug by the painter and his gardener.",
    "The sources are not clear about who planted the lilies beside the bridge.",
    "The facts only cover the second version, the one with the bridge on the left.",
    "When you read the notes, you find out that he planted the lilies himself.",
    "The gardener plays the flute by the pond, but the notes stop before the song ends.",
  ])("never lets the listener hear: %s", (leak) => {
    expect(draftWith(leak)).toBeNull();
  });

  it.each([
    "The candle on the table is the source of all the light you can see in the room.",
    "The source of the light doesn't appear in the picture, only its glow on the water.",
    "The spring under the rocks is the source of the stream that feeds the pond.",
    "The river god leans on his jar, because he guarded the sources of the Nile.",
    "The woman beside the pond reads the notes from the sheet of music in her lap.",
    "The singer looks up while her friend plays the notes on a small wooden flute.",
    "You can almost read the notes of the song in the open book beside the pond.",
  ])("keeps a draft that talks about the picture: %s", (sentence) => {
    expect(draftWith(sentence)).not.toBeNull();
  });
});

describe("choosing between drafts", () => {
  const plain = [
    "You can see the garden twice here, once in the plants and once in the water below them.",
    "He came back to this pond again and again, because the light on it was never the same for long.",
    "If you stand close, the flowers turn into separate marks of paint that you could almost count.",
  ];

  it.each([
    "That's the surprise, and it is one you can see for yourself in the water below the flowers.",
    "It isn't just a pond, and you can see that for yourself in the water below the flowers.",
    "This place tells you everything you need to know about the man who planted the flowers here.",
    "The garden is a testament to the years he spent planting flowers around the water here.",
  ])("prefers plain talk to a phrase people don't say: %s", (tell) => {
    expect(cost(plain)).toBeLessThan(cost([...plain.slice(0, 2), tell]));
  });

  it("prefers its own words to the research's", () => {
    const copied = "The painting shows water lilies and reflections of the garden on the pond, without a horizon.";
    expect(cost(plain)).toBeLessThan(cost([...plain.slice(0, 2), copied]));
  });

  it("counts every stock phrase, not just the first of its kind", () => {
    const once = [...plain, "It isn't just a pond, as you can see from the water below the flowers."];
    const twice = [...once, "He wasn't only a painter, as you can see from the way the garden was laid out."];
    expect(cost(twice) - cost(once)).toBeGreaterThan(30);
  });

  it("prefers new things to saying the same thing again", () => {
    const again = "You can see the garden twice in the water and the plants.";
    const fresh = "The bridge on the left is one he had built after a trip through Holland.";
    const echo = "The bridge on the left was built because the light on it was never the same for long.";
    expect(cost([...plain, fresh])).toBeLessThan(cost([...plain, echo]));
    expect(cost([...plain, fresh])).toBeLessThan(cost([...plain, again]));
  });

  it("prefers a draft the fact check left whole", () => {
    expect(cost(plain)).toBeLessThan(cost(plain, 1));
  });
});
