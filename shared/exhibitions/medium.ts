/** The main medium of a show's works, as the listing model judges it; a show without one stays generic. */
export const EXHIBITION_MEDIUMS = [
  "painting",
  "drawing_prints",
  "photography",
  "sculpture_installation",
  "film_video_digital",
  "ceramics_craft",
  "textiles_fashion",
  "design_architecture",
  "sound_performance",
  "science_nature",
  "ancient_archaeology",
  "history_archives",
  "mixed",
] as const;

export type ExhibitionMedium = (typeof EXHIBITION_MEDIUMS)[number];

/** What the model may answer: a medium, or that the page and artist give no clue. */
export const MEDIUM_ANSWERS = [...EXHIBITION_MEDIUMS, "unknown"] as const;

export function isExhibitionMedium(value: unknown): value is ExhibitionMedium {
  return (EXHIBITION_MEDIUMS as readonly unknown[]).includes(value);
}
