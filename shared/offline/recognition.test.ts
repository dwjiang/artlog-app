import type { Id } from "../../convex/_generated/dataModel";
import model from "../model/model-version.json";
import { encodeOrbFeatures } from "../orb/features";
import { makeSyntheticPair } from "../orb/test-fixtures";
import { rankEntries, recognizeEntries } from "./recognition";
import type { MuseumEntry } from "./types";

const pair = makeSyntheticPair({ seed: 81, count: 120 });
const vector = Array.from({ length: model.embeddingDim }, (_, i) => (i === 0 ? 1 : 0));
const payload = { modelVersion: model.modelVersion, ...encodeOrbFeatures(pair.query) };

function entry(id: string): MuseumEntry {
  return {
    vectors: [vector],
    candidate: {
      object: {
        _id: id as Id<"objects">,
        identityStatus: "established",
        calibratorPenalty: 0,
        rejectionPenalty: 0,
      },
      artwork: {
        _id: `artwork-${id}` as Id<"artworks">,
        title: id,
        artist: "Fixture artist",
        rightsStatus: "public_domain",
      },
      placement: null,
      similarity: 0,
      keypointCount: pair.ref.count,
      inputSize: model.inputSize,
      ...encodeOrbFeatures(pair.ref),
    },
  };
}

it("recognizes an artwork that only another crop of the photo shows", async () => {
  const cut = { ...payload, descriptors: new ArrayBuffer(0), keypoints: new ArrayBuffer(0) };
  const candidates = rankEntries([vector], [entry("one")]);
  expect(await recognizeEntries(cut, candidates)).toBeUndefined();
  const square = [
    [0, 0],
    [model.inputSize, 0],
    [model.inputSize, model.inputSize],
    [0, model.inputSize],
  ];
  expect(await recognizeEntries({ ...cut, alternates: [{ ...payload, square }] }, candidates)).toMatchObject({
    outcome: "confident",
    best: { objectId: "one" },
  });
});

it("does not promote a low-texture work seen only outside the selected crop", async () => {
  const neighbor = entry("neighbor");
  const venueId = "museum" as Id<"museums">;
  const { ref, query } = makeSyntheticPair({ count: 40 });
  Object.assign(neighbor.candidate, encodeOrbFeatures(ref), { keypointCount: ref.count, placement: { venueId } });
  const candidates = rankEntries(
    [
      [0, 1],
      [1, 0],
    ],
    [{ ...neighbor, vectors: [[1, 0]] }],
  );
  const square = [
    [600, 0],
    [1112, 0],
    [1112, 512],
    [600, 512],
  ];
  expect(
    await recognizeEntries(
      {
        modelVersion: model.modelVersion,
        venueId,
        descriptors: new ArrayBuffer(0),
        keypoints: new ArrayBuffer(0),
        alternates: [{ ...encodeOrbFeatures(query), square }],
      },
      candidates,
    ),
  ).toBeUndefined();
});

it("keeps the primary margin across chunks when a rejected crop fills the search pool", async () => {
  const venueId = "museum" as Id<"museums">;
  const { ref } = makeSyntheticPair({ count: 40 });
  const work = (id: string, primary: number, alternate: number) => {
    const work = entry(id);
    work.vectors = [[primary, alternate, Math.sqrt(1 - primary ** 2 - alternate ** 2)]];
    Object.assign(work.candidate, encodeOrbFeatures(ref), { keypointCount: ref.count, placement: { venueId } });
    return work;
  };
  const vectors = [
    [1, 0, 0],
    [0, 1, 0],
  ];
  const first = rankEntries(vectors, [work("one", 0.9, 0), work("two", 0.89, 0)]);
  const others = Array.from({ length: 31 }, (_, i) => work(String(i), 0.25, 0.895));
  const empty = { descriptors: new ArrayBuffer(0), keypoints: new ArrayBuffer(0) };
  const alternate = {
    ...empty,
    square: [
      [0, 0],
      [512, 0],
      [512, 512],
      [0, 512],
    ],
  };
  const scan = { ...empty, venueId, modelVersion: model.modelVersion, alternates: [alternate] };
  expect(await recognizeEntries(scan, first)).toBeUndefined();
  expect(await recognizeEntries(scan, rankEntries(vectors, others, first))).toBeUndefined();
});

it("leaves conflicting artwork identities unresolved offline", async () => {
  const firstChunk = rankEntries([vector], [entry("one")]);
  const candidates = rankEntries([vector], [entry("copy")], firstChunk);
  expect(await recognizeEntries(payload, candidates)).toBeUndefined();
});

it("keeps multiple downloaded objects for the same artwork eligible", async () => {
  const first = entry("one");
  const second = entry("another-object");
  second.candidate.artwork._id = first.candidate.artwork._id;
  const result = await recognizeEntries(payload, rankEntries([vector], [first, second]));
  expect(result?.outcome).toBe("confident");
});

it("rejects incompatible capture models before attempting to decode features", async () => {
  const stale = {
    modelVersion: "obsolete-model",
    descriptors: new ArrayBuffer(1),
    keypoints: new ArrayBuffer(1),
  };
  expect(await recognizeEntries(stale, rankEntries([vector], [entry("one")]))).toBeUndefined();
});

it("gives other work a turn between comparisons without changing the answer", async () => {
  const square = [
    [0, 0],
    [model.inputSize, 0],
    [model.inputSize, model.inputSize],
    [0, model.inputSize],
  ];
  const scan = { ...payload, alternates: [{ ...payload, square }] };
  const other = entry("other");
  Object.assign(other.candidate, encodeOrbFeatures(makeSyntheticPair({ seed: 5, count: 120 }).ref));
  const candidates = rankEntries([vector, vector], [entry("one"), other]);
  const pause = jest.fn(async () => {});
  const result = await recognizeEntries(scan, candidates, pause);
  expect(result).toMatchObject({ outcome: "confident", best: { objectId: "one" } });
  expect(result).toEqual(await recognizeEntries(scan, candidates));
  // Two crops against two references.
  expect(pause).toHaveBeenCalledTimes(4);
});
