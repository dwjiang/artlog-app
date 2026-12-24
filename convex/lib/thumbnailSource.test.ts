import { expect, it } from "vitest";

import { thumbnailLink, thumbnailShowsReference } from "./thumbnailSource";

it.each([
  ["https://museum.example/work.jpg", "https://museum.example/work.jpg", true],
  [
    "https://commons.wikimedia.org/wiki/Special:FilePath/Work.jpg?width=330",
    "https://commons.wikimedia.org/wiki/Special:FilePath/Work.jpg",
    true,
  ],
  [
    "https://www.artic.edu/iiif/2/id/full/843,/0/default.jpg",
    "https://www.artic.edu/iiif/2/id/full/1686,/0/default.jpg",
    true,
  ],
  [
    "https://kokoelma.kansallisgalleria.fi/media-assets/1/jpg/500/9012.jpg",
    "https://kokoelma.kansallisgalleria.fi/media-assets/1/jpg/1000/9012.jpg",
    true,
  ],
  ["https://museum.example/alias.jpg", "https://museum.example/work.jpg", false],
  ["https://museum.example/work.jpg?crop=square", "https://museum.example/work.jpg", false],
  [
    "https://commons.wikimedia.org/wiki/Special:FilePath/Other.jpg?width=330",
    "https://commons.wikimedia.org/wiki/Special:FilePath/Work.jpg",
    false,
  ],
  [
    "https://www.artic.edu/iiif/2/id/0,0,100,100/843,/0/default.jpg",
    "https://www.artic.edu/iiif/2/id/full/1686,/0/default.jpg",
    false,
  ],
])("checks thumbnail %s against reference %s", (thumbnail, reference, expected) => {
  expect(thumbnailShowsReference(thumbnail, reference)).toBe(expected);
});

it.each([
  "Work.jpg",
  "Wer%3F%20A%20%26%20B%2BC%3B%20%22D%22%20%27E%27.tif",
  "Raw%20apostrophe%20l'Enfant%20(1840).png",
  "%E7%9D%A1%E8%93%AE.jpg",
])("links Commons thumbnail %s past its first redirect without touching the file name", (file) => {
  expect(thumbnailLink(`https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=330`)).toBe(
    `https://commons.wikimedia.org/wiki/Special:Redirect/file/${file}?width=330`,
  );
});

it.each([
  "https://images.metmuseum.org/CRDImages/ep/web-large/DT1567.jpg",
  "https://commons.wikimedia.org/wiki/Special:FilePath/Work.jpg",
  "https://commons.wikimedia.org/wiki/Special:Redirect/file/Work.jpg?width=330",
  "https://museum.example/?from=https://commons.wikimedia.org/wiki/Special:FilePath/Work.jpg?width=330",
  "not a url",
])("leaves thumbnail %s alone", (url) => {
  expect(thumbnailLink(url)).toBe(url);
});
