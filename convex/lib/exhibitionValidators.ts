import { v } from "convex/values";

import { EXHIBITION_CATEGORIES } from "../../shared/exhibitions/category";

export const exhibitionCategory = v.union(...EXHIBITION_CATEGORIES.map((category) => v.literal(category)));

export const exhibitionViewingPeriod = v.object({
  startDate: v.union(v.string(), v.null()),
  endDate: v.string(),
});

const verifiedExhibitionFields = {
  title: v.string(),
  sourceUrl: v.string(),
  sourceSha256: v.string(),
  checkedAt: v.number(),
  timeZone: v.string(),
  viewingPeriods: v.array(exhibitionViewingPeriod),
  /** The show page's own link-preview image, hotlinked from the museum's site. */
  imageUrl: v.optional(v.string()),
  /** Image checks are versioned separately from the captured title/date evidence. */
  imageCheckedAt: v.optional(v.number()),
  /** The model's reading of what the show mainly displays; a judgment, not quoted evidence. */
  category: v.optional(exhibitionCategory),
  /** A one- or two-sentence summary of the show from its pages, by the listing model or by hand. */
  description: v.optional(v.string()),
};

export const verifiedExhibition = v.object(verifiedExhibitionFields);

export const exhibitionImport = v.object({ venueKey: v.string(), ...verifiedExhibitionFields });

export const exhibition = v.object({
  museumId: v.id("museums"),
  /** The museum's region when imported, so Explore can read one region by index. */
  region: v.string(),
  titleKey: v.string(),
  finalEndAt: v.number(),
  // The cutoff clears this independently of imageCheckedAt so unavailable images can still retry.
  imagePending: v.optional(v.literal(true)),
  /** The title without case, accents or punctuation, for search. */
  searchText: v.optional(v.string()),
  ...verifiedExhibitionFields,
});

export const exhibitionBatchResult = v.object({
  inserted: v.number(),
  updated: v.number(),
  unchanged: v.number(),
});

export const exploreRegion = v.object({ region: v.string(), lat: v.number(), lng: v.number() });

export const exploreRegionCatalog = v.object({
  museums: v.array(
    v.object({
      museumId: v.id("museums"),
      name: v.string(),
      city: v.union(v.string(), v.null()),
      lat: v.number(),
      lng: v.number(),
    }),
  ),
  exhibitions: v.array(
    v.object({
      exhibitionId: v.id("exhibitions"),
      museumId: v.id("museums"),
      title: v.string(),
      sourceUrl: v.string(),
      imageUrl: v.optional(v.string()),
      category: v.optional(exhibitionCategory),
      /** Only lookups by ID carry it, so region and museum lists stay small. */
      description: v.optional(v.string()),
      viewingPeriods: v.array(exhibitionViewingPeriod),
    }),
  ),
});

export const exhibitionExport = v.object({
  exhibitionId: v.id("exhibitions"),
  museumId: v.id("museums"),
  region: v.string(),
  finalEndAt: v.number(),
  ...exhibitionImport.fields,
});
