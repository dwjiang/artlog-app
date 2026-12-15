import { db } from "@/db/client";
import { settings } from "@/db/schema";

import type { Id } from "../../../convex/_generated/dataModel";
import {
  hasUnreviewedPhotos,
  keepPhoto,
  readPhotoDraft,
  withPhotoKind,
  writePhotoDraft,
  type DraftPhoto,
} from "./photo-draft";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));

const owner = "device:test-installation";
const full: DraftPhoto = { localId: "full", path: "full.jpg", kind: "full", capturedAt: 1 };
const recognized = {
  title: "Haystacks",
  artist: "Claude Monet",
  objectId: "obj-haystacks" as Id<"objects">,
  artworkId: "art-haystacks" as Id<"artworks">,
};

beforeEach(() => {
  db.delete(settings).run();
});

describe("restoring a photo session", () => {
  it("loads a recognition check that was still running when the session was stored as needing confirmation", () => {
    writePhotoDraft(owner, "capture.jpg", [
      { ...full, review: "checking" },
      { ...full, localId: "conflict", review: "conflict", recognized },
    ]);
    expect(readPhotoDraft(owner, "capture.jpg")).toEqual([
      { ...full, review: "uncertain" },
      { ...full, localId: "conflict", review: "conflict", recognized },
    ]);
  });

  it("drops a review stored on a detail or label photo", () => {
    writePhotoDraft(owner, "capture.jpg", [
      { ...full, kind: "detail", review: "conflict", recognized },
      { ...full, localId: "label", kind: "label", review: "checking" },
    ]);
    expect(readPhotoDraft(owner, "capture.jpg")).toEqual([
      { ...full, kind: "detail" },
      { ...full, localId: "label", kind: "label" },
    ]);
  });
});

describe("changing a photo's kind", () => {
  it("drops the review when a flagged full view becomes a detail or label", () => {
    const flagged: DraftPhoto = { ...full, review: "conflict", recognized };
    expect(withPhotoKind(flagged, "detail")).toEqual({ ...full, kind: "detail" });
    expect(withPhotoKind(flagged, "label")).toEqual({ ...full, kind: "label" });
  });

  it("asks for confirmation when an unchecked photo becomes a full view", () => {
    const detail: DraftPhoto = { ...full, kind: "detail", caption: "Brushwork" };
    expect(withPhotoKind(detail, "full")).toEqual({ ...full, caption: "Brushwork", review: "uncertain" });
  });

  it("keeps a full view's review when its kind is chosen again", () => {
    const flagged: DraftPhoto = { ...full, review: "conflict", recognized };
    expect(withPhotoKind(flagged, "full")).toBe(flagged);
  });
});

it("keeps a reviewed photo with the artwork without the work it was recognized as", () => {
  expect(keepPhoto({ ...full, review: "conflict", recognized, caption: "Left wall" })).toEqual({
    ...full,
    caption: "Left wall",
  });
});

it("blocks saving while any photo still needs review", () => {
  expect(hasUnreviewedPhotos([])).toBe(false);
  expect(hasUnreviewedPhotos([full, { ...full, kind: "detail" }])).toBe(false);
  for (const review of ["checking", "uncertain", "conflict"] as const) {
    expect(hasUnreviewedPhotos([full, { ...full, localId: "other", review }])).toBe(true);
  }
});
