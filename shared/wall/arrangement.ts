import type { Infer } from "convex/values";

import type { publicArtwork, wallLayout } from "../social/contracts";
import { wallFrameInset } from "./frames";
import { REFERENCE_WALL_WIDTH, WALL_LABEL_GAP, WALL_SIDE_GAP } from "./spacing";

export type WallLayout = Infer<typeof wallLayout>;
export type WallArrangement = Record<string, WallLayout>;
export type WallPiece = {
  localId: string;
  saveLocalId?: string;
  photoLocalId?: string;
  artwork: Infer<typeof publicArtwork>;
  layout: WallLayout;
  cropPath?: string | null;
  cropAspectRatio?: number;
};

export function wallAspect(piece: Pick<WallPiece, "artwork" | "cropAspectRatio">): number {
  "worklet";
  if (piece.cropAspectRatio && Number.isFinite(piece.cropAspectRatio) && piece.cropAspectRatio > 0) {
    return piece.cropAspectRatio;
  }
  const { width, height } = piece.artwork.media;
  return width > 0 && height > 0 ? width / height : 1;
}

type ArrangementWidth = number | "allWidths";

export function wallPieceBounds(piece: WallPiece, wallWidth: ArrangementWidth) {
  "worklet";
  const { x, y, width, frame } = piece.layout;
  const aspect = wallAspect(piece);
  // A capped border takes a smaller fraction of a wider wall. A portrait is tallest at zero
  // inset, a landscape at the maximum proportional inset. Server edits must clear both extremes.
  const inset =
    wallWidth === "allWidths"
      ? aspect < 1
        ? 0
        : wallFrameInset(frame, width)
      : wallFrameInset(frame, width * wallWidth) / wallWidth;
  return { x, y, width, height: (width - inset * 2) / aspect + inset * 2 };
}

export function wallBottom(pieces: WallPiece[], wallWidth = REFERENCE_WALL_WIDTH): number {
  return Math.max(
    0,
    ...pieces.map((piece) => {
      const bounds = wallPieceBounds(piece, wallWidth);
      return bounds.y + bounds.height;
    }),
  );
}

export function constrainLayout(layout: WallLayout, patch: Partial<WallLayout>): WallLayout {
  "worklet";
  const next = { ...layout, ...patch };
  const width = Math.min(0.9, Math.max(0.16, next.width));
  return {
    ...next,
    width,
    x: Math.max(0.025, Math.min(0.975 - width, next.x)),
    y: Math.max(0.04, Math.min(99, next.y)),
  };
}

type WallBounds = ReturnType<typeof wallPieceBounds>;

function wallSeparation(bounds: WallBounds, other: WallBounds) {
  "worklet";
  return {
    x: Math.max(
      0,
      Math.min(bounds.x + bounds.width + WALL_SIDE_GAP - other.x, other.x + other.width + WALL_SIDE_GAP - bounds.x),
    ),
    y: Math.max(
      0,
      Math.min(bounds.y + bounds.height + WALL_LABEL_GAP - other.y, other.y + other.height + WALL_LABEL_GAP - bounds.y),
    ),
  };
}

function wallOverlap(bounds: WallBounds, other: WallBounds) {
  "worklet";
  // Separation distances keep small escape steps effective even when one artwork contains the other.
  const { x, y } = wallSeparation(bounds, other);
  return x * y;
}

function wallClash(bounds: WallBounds, other: WallBounds) {
  "worklet";
  // Artworks placed exactly a gap apart must not clash through rounding.
  const { x, y } = wallSeparation(bounds, other);
  return x > 1e-6 && y > 1e-6;
}

export function constrainWallPiece(
  piece: WallPiece,
  patch: Partial<WallLayout>,
  pieces: WallPiece[],
  wallWidth: number,
): WallLayout {
  "worklet";
  const next = constrainLayout(piece.layout, patch);
  const neighbors = pieces
    .filter((other) => other.localId !== piece.localId)
    .map((other) => wallPieceBounds(other, wallWidth));
  const currentBounds = wallPieceBounds(piece, wallWidth);
  const currentOverlaps = neighbors.map((other) => wallOverlap(currentBounds, other));
  const worsensOverlap = (layout: WallLayout) => {
    const bounds = wallPieceBounds({ ...piece, layout }, wallWidth);
    return neighbors.some((other, index) => wallOverlap(bounds, other) > currentOverlaps[index]);
  };
  if (!worsensOverlap(next)) return next;
  // Find the last allowed point along the attempted move or resize, keeping its anchor intact.
  let low = 0;
  let high = 1;
  let clear = piece.layout;
  for (let step = 0; step < 16; step++) {
    const fraction = (low + high) / 2;
    const candidate = {
      ...next,
      x: piece.layout.x + (next.x - piece.layout.x) * fraction,
      y: piece.layout.y + (next.y - piece.layout.y) * fraction,
      width: piece.layout.width + (next.width - piece.layout.width) * fraction,
    };
    if (worsensOverlap(candidate)) {
      high = fraction;
    } else {
      low = fraction;
      clear = candidate;
    }
  }
  return clear;
}

function clearWallLayout(
  piece: WallPiece,
  settled: WallBounds[],
  unsettled: WallBounds[],
  wallWidth: ArrangementWidth,
) {
  "worklet";
  const start = wallPieceBounds(piece, wallWidth);
  let best = piece.layout;
  let bestCost = Infinity;
  for (const other of settled) {
    if (!wallClash(start, other)) continue;
    for (const candidate of [
      { x: other.x - WALL_SIDE_GAP - start.width, y: start.y },
      { x: other.x + other.width + WALL_SIDE_GAP, y: start.y },
      { x: start.x, y: other.y - WALL_LABEL_GAP - start.height },
      { x: start.x, y: other.y + other.height + WALL_LABEL_GAP },
    ]) {
      const layout = constrainLayout(piece.layout, candidate);
      const bounds = { ...start, x: layout.x, y: layout.y };
      if (settled.some((item) => wallClash(bounds, item))) continue;
      // Displacing one more artwork costs as much as moving a full wall width.
      const cost =
        Math.hypot(layout.x - start.x, layout.y - start.y)
        + (unsettled.some((item) => wallClash(bounds, item)) ? 1 : 0);
      if (cost < bestCost) {
        best = layout;
        bestCost = cost;
      }
    }
  }
  if (bestCost < Infinity) return best;
  // The wall always has room below the artworks in the way.
  let { y } = start;
  for (;;) {
    const bounds = { ...start, y };
    const blockers = settled.filter((other) => wallClash(bounds, other));
    if (blockers.length === 0) return constrainLayout(piece.layout, { y });
    y = Math.max(...blockers.map((other) => other.y + other.height + WALL_LABEL_GAP));
  }
}

/**
 * Hangs the placed artworks in order, each moving only as far as the ones before it require, then moves every other
 * artwork they would overlap to its nearest clear spot.
 */
export function arrangeWall(
  pieces: WallPiece[],
  placed: WallArrangement,
  wallWidth: ArrangementWidth,
): WallArrangement {
  "worklet";
  const arrangement: WallArrangement = {};
  const settled: WallBounds[] = [];
  const waiting = pieces
    .filter((piece) => !placed[piece.localId])
    .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
  const settle = (piece: WallPiece) => {
    const bounds = wallPieceBounds(piece, wallWidth);
    let { layout } = piece;
    if (settled.some((other) => wallClash(bounds, other))) {
      const unsettled = waiting
        .filter((other) => other !== piece && !arrangement[other.localId])
        .map((other) => wallPieceBounds(other, wallWidth));
      layout = clearWallLayout(piece, settled, unsettled, wallWidth);
    }
    arrangement[piece.localId] = layout;
    settled.push(wallPieceBounds({ ...piece, layout }, wallWidth));
  };
  for (const id of Object.keys(placed)) {
    const piece = pieces.find((item) => item.localId === id);
    if (piece) settle({ ...piece, layout: placed[id] });
  }
  // Each artwork moves at most once, so the cascade ends.
  let moved = true;
  while (moved) {
    moved = false;
    for (const piece of waiting) {
      const bounds = wallPieceBounds(piece, wallWidth);
      if (arrangement[piece.localId] || !settled.some((other) => wallClash(bounds, other))) continue;
      settle(piece);
      moved = true;
    }
  }
  return arrangement;
}
