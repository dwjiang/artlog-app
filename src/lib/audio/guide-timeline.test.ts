import type { GuideSection, GuideSentence } from "../../../convex/lib/validators";
import { guideParts, guideProgress, guideTimeline, sectionAt, sentenceAt } from "./guide-timeline";

const line = (sentence: string, section: GuideSection = "story"): GuideSentence => ({
  sentence,
  factIds: [],
  section,
});

// A 67.4 s Water Lilies recording in the narration voice, with each sentence's start from the provider's word timings.
const waterLilies = [
  line("Claude Monet. Water Lilies. Dated 1906.", "hook"),
  line("Monet called these water lily paintings an obsession, and the canvas shows why.", "hook"),
  line("Clusters of lilies anchor bottom left and top right, framing a watery path between them.", "look"),
  line("The surface mirrors trees and clouds, with no horizon line to ground you.", "look"),
  line("Step closer and the blue dissolves into countless mixed tones, not one flat color.", "look"),
  line("He mixed French ultramarine and cobalt blue on the brush itself, swirling them wet on wet."),
  line("Viridian green appears pure in dark foliage, then blended with synthetic malachite for lighter leaves."),
  line("Cobalt violet stains the water's shadows purple, then jumps straight from the tube onto lily flowers."),
  line("Technical exams reveal he reworked the surface repeatedly, building thick impasto and layered glazes."),
  line("He embraced new chemical pigments to freeze light, color, and reflection on his pond at Giverny."),
  line("This square canvas marks his turn from landscape to pure surface, painted between 1903 and 1908.", "takeaway"),
  line("Every purple accent and blue swirl is a choice he made tube by tube, stroke by stroke.", "takeaway"),
];
const spokenStarts = [0, 4.09, 8.99, 14.46, 19.07, 24.7, 30.54, 36.6, 42.45, 48.93, 54.95, 61.56];

it("places every sentence of a finished render within about a second of where it is spoken", () => {
  const { starts, length } = guideTimeline(waterLilies, 67.42);
  expect(length).toBe(67.42);
  starts.forEach((start, index) => expect(Math.abs(start - spokenStarts[index])).toBeLessThan(1.25));
});

it("estimates a live guide's length from the voice's pace until the real length arrives", () => {
  const live = guideTimeline(waterLilies);
  expect(Math.abs(live.length - 67.42)).toBeLessThan(4);
  expect(guideTimeline(waterLilies, 0).length).toBe(live.length);
  expect(guideTimeline(waterLilies, 80).length).toBe(80);
});

it("gives a sentence with several spoken stops the pauses between them", () => {
  const label = guideTimeline([line("Ann Lee. Tide. Dated 1901.", "hook"), line("Short.")], 10);
  const prose = guideTimeline([line("Ann Lee painted Tide in 1901.", "hook"), line("Short.")], 10);
  expect(label.starts[1]).toBeGreaterThan(prose.starts[1]);
});

it("groups the guide into its sections, each running until the next one starts", () => {
  const { sections, starts, length } = guideTimeline(waterLilies, 67.42);
  expect(sections.map(({ section, title, sentence }) => [section, title, sentence])).toEqual([
    ["hook", "Opening", 0],
    ["look", "Look closer", 2],
    ["story", "The story", 5],
    ["takeaway", "Takeaway", 10],
  ]);
  expect(sections.map(({ start, end }) => [start, end])).toEqual([
    [0, starts[2]],
    [starts[2], starts[5]],
    [starts[5], starts[10]],
    [starts[10], length],
  ]);
});

it("finds the sentence being spoken, holding the first before it starts and the last after it ends", () => {
  const timeline = guideTimeline(waterLilies, 67.42);
  expect(sentenceAt(timeline, -1)).toBe(0);
  expect(sentenceAt(timeline, 0)).toBe(0);
  expect(sentenceAt(timeline, timeline.starts[6])).toBe(6);
  expect(sentenceAt(timeline, timeline.starts[6] - 0.01)).toBe(5);
  expect(sentenceAt(timeline, 500)).toBe(11);
});

it("keeps the selected sentence when iOS rounds its seek position to nanoseconds", () => {
  const timeline = guideTimeline([
    line("Ann Lee painted this harbor.", "hook"),
    line("Find the boat near the edge.", "look"),
    line("She sold it to pay her rent.", "story"),
  ]);
  expect(sentenceAt(timeline, 4.421052631)).toBe(2);
  expect(sentenceAt(timeline, 4.42)).toBe(1);
});

it("names the section being spoken at any position", () => {
  const timeline = guideTimeline(waterLilies, 67.42);
  expect([0, 12, 30, 70].map((position) => sectionAt(timeline, position))).toEqual([
    "hook",
    "look",
    "story",
    "takeaway",
  ]);
});

it("spans a live guide's estimated length until the real length arrives, and never less than what is generated", () => {
  const live = guideProgress({ sentences: waterLilies, duration: 0, availableDuration: 20 });
  expect(live.scale).toBe(guideTimeline(waterLilies).length);
  expect(guideProgress({ sentences: waterLilies, duration: 67.42, availableDuration: 0 }).scale).toBe(67.42);
  expect(guideProgress({ sentences: undefined, duration: 0, availableDuration: 20 })).toEqual({
    timeline: undefined,
    scale: 20,
  });
});

it("cuts the progress span at each section start, the last section running to the end of the span", () => {
  const timeline = guideTimeline(waterLilies, 67.42);
  const parts = guideParts(timeline, 80);
  expect(parts.map(({ start }) => start)).toEqual(timeline.sections.map(({ start }) => start));
  expect(parts.at(-1)?.end).toBe(80);
  expect(guideParts(undefined, 0)).toEqual([{ start: 0, end: 1 }]);
});
