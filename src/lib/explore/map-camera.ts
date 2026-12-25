import type { CameraPosition } from "expo-maps";

import { haversineMeters } from "@/lib/venue/resolve";

import type { ExploreMuseum } from "./types";

// Measured on an iPhone 17 Pro: a full-screen map at zoom 11 spans about 0.32 degrees of latitude.
const SPAN_AT_ZOOM_11 = 0.32;
const BAR = 0.12;
const FRAMED = 10;
const FRAME_RADIUS_M = 50_000;

/**
 * Opens around the leading museum: nearest the phone, or the first listing shows without a fix. The map fills `share` of
 * the window's height and is `aspect` times as wide as it is tall.
 */
export function museumMapCamera(museums: ExploreMuseum[], share: number, aspect: number): CameraPosition | undefined {
  const anchor = museums[0];
  if (!anchor) return undefined;
  // Alphabetical order and country membership do not imply geographic proximity.
  const framed = museums
    .map((museum) => ({ museum, distance: haversineMeters(anchor, museum) }))
    .filter(({ distance }) => distance <= FRAME_RADIUS_M)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, FRAMED)
    .map(({ museum }) => museum);
  const lats = framed.map((museum) => museum.lat);
  const lngs = framed.map((museum) => museum.lng);
  const north = Math.max(...lats);
  const west = Math.min(...lngs);
  const east = Math.max(...lngs);
  const span = north - Math.min(...lats);
  // Labels hang below their pins, so the southern edge keeps more room.
  const above = span * 0.1;
  const below = span * 0.3;
  const tall = span + above + below;
  // A degree of longitude is drawn narrower than one of latitude, the more so farther from the equator.
  const wide = (east - west) * 1.2 * Math.cos((north * Math.PI) / 180);
  const bar = BAR / share;
  const mapSpan = Math.max(0.03, tall / (1 - bar), wide / aspect);
  return {
    coordinates: {
      // Centers the museums in the part of the map below the bar.
      latitude: north + above + (mapSpan * bar - tall) / 2,
      longitude: (west + east) / 2,
    },
    zoom: 11 + Math.log2((SPAN_AT_ZOOM_11 * share) / mapSpan),
  };
}
