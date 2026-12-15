import { render, screen } from "@testing-library/react-native";

import { Gallery } from "@/constants/theme";

import { ImagePlaceholder, placeholderTone } from "./image-placeholder";

const SHOWS = [
  "Campus Collaborations / Private Lives",
  "Motherboards",
  "Klee Behind the Mask",
  "Dior to McQueen: Fashioning Form",
  "Feel the Beat: Dance in Photographs",
  "Bamboo Art Prize",
  "California Current: Art and Histories from the Bay Area",
  "a small ocean swallowed",
  "Fight and Flight",
  "Colour Matters. The Alchemy of Design",
];

it("keeps the item's pastel when the thumbnail style includes a loading fill", async () => {
  await render(
    <ImagePlaceholder
      subject="artwork"
      seed="Irises"
      label="Irises"
      style={{ width: 56, backgroundColor: Gallery.fill }}
    />,
  );
  expect(screen.getByRole("image", { name: "Irises" })).toHaveStyle({
    width: 56,
    backgroundColor: placeholderTone("Irises").ground,
  });
});

it("gives an item the same theme pastel on every screen", () => {
  const tones = SHOWS.map(placeholderTone);
  expect(SHOWS.map(placeholderTone)).toEqual(tones);
  for (const tone of tones) expect(Gallery.placeholders).toContain(tone);
});

it("spreads a row of shows without pictures across the pastels", () => {
  const tones = new Set(SHOWS.map(placeholderTone));
  expect(tones.size).toBeGreaterThanOrEqual(4);
});
