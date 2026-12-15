/**
 * What a show mainly displays, usually its works' medium, as the listing model judges it. A show without one stays
 * generic.
 */
export const EXHIBITION_CATEGORIES = [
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

export type ExhibitionCategory = (typeof EXHIBITION_CATEGORIES)[number];

/** What the model may answer: a category, or that the page and artist give no clue. */
export const CATEGORY_ANSWERS = [...EXHIBITION_CATEGORIES, "unknown"] as const;

export function isExhibitionCategory(value: unknown): value is ExhibitionCategory {
  return (EXHIBITION_CATEGORIES as readonly unknown[]).includes(value);
}
