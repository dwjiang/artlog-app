import {
  arrangeWall,
  constrainLayout,
  wallBottom,
  wallPieceBounds,
  type WallArrangement,
  type WallLayout,
  type WallPiece,
} from "@/shared/wall/arrangement";
import { REFERENCE_WALL_WIDTH, WALL_LABEL_GAP, WALL_SIDE_GAP } from "@/shared/wall/spacing";

import type { LayoutInput } from "./wall-transport";

export type WallDraft = Pick<LayoutInput, "color" | "pattern" | "items">;
export type Wallpaper = Pick<WallDraft, "color" | "pattern">;
export type WallPattern = NonNullable<Wallpaper["pattern"]>;
export type WallFrame = WallLayout["frame"];
export type WallCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/** Keeps only the fields the server accepts; the items of a wall it returned carry more. */
export function copyWallDraft(draft: WallDraft): WallDraft {
  return {
    color: draft.color,
    pattern: draft.pattern,
    items: draft.items.map((item) => ({
      placementId: item.placementId,
      saveLocalId: item.saveLocalId,
      photoLocalId: item.photoLocalId,
      layout: { ...item.layout },
    })),
  };
}

/**
 * Where artworks hang after one is dropped: onto another artwork, the two trade places and sizes; elsewhere, the
 * dropped artwork stays where it lands. Either way, artworks in the way move aside.
 */
export function dropWallPiece(
  pieces: WallPiece[],
  id: string,
  position: Pick<WallLayout, "x" | "y">,
  wallWidth: number,
): WallArrangement {
  "worklet";
  const piece = pieces.find((item) => item.localId === id);
  if (!piece) return {};
  const bounds = wallPieceBounds(piece, wallWidth);
  const centerX = position.x + bounds.width / 2;
  const centerY = position.y + bounds.height / 2;
  let target: WallPiece | undefined;
  for (const other of pieces) {
    const slot = wallPieceBounds(other, wallWidth);
    if (
      other.localId !== id
      && centerX >= slot.x
      && centerX <= slot.x + slot.width
      && centerY >= slot.y
      && centerY <= slot.y + slot.height
    ) {
      target = other;
    }
  }
  if (!target) {
    const dropped = constrainLayout(piece.layout, { x: position.x, y: position.y });
    return arrangeWall(pieces, { [id]: dropped }, wallWidth);
  }
  return arrangeWall(
    pieces,
    {
      [id]: { ...piece.layout, x: target.layout.x, y: target.layout.y, width: target.layout.width },
      [target.localId]: { ...target.layout, x: piece.layout.x, y: piece.layout.y, width: piece.layout.width },
    },
    wallWidth,
  );
}

export function resizeWallLayout(
  layout: WallLayout,
  corner: WallCorner,
  translation: { x: number; y: number },
  aspect: number,
): WallLayout {
  "worklet";
  const left = corner.endsWith("left");
  const top = corner.startsWith("top");
  const anchorX = layout.x + (left ? layout.width : 0);
  const anchorY = layout.y + (top ? layout.width / aspect : 0);
  // Project the finger's movement onto the artwork's diagonal to preserve its proportions.
  const delta =
    ((left ? -translation.x : translation.x) + (top ? -translation.y : translation.y) / aspect)
    / (1 + 1 / (aspect * aspect));
  const maxWidth = Math.min(0.9, left ? anchorX - 0.025 : 0.975 - anchorX, top ? (anchorY - 0.04) * aspect : 0.9);
  const minWidth = Math.max(0.16, top ? (anchorY - 99) * aspect : 0.16);
  const width = Math.max(minWidth, Math.min(maxWidth, layout.width + delta));
  return {
    ...layout,
    width,
    x: left ? anchorX - width : anchorX,
    y: top ? anchorY - width / aspect : anchorY,
  };
}

export function nextWallLayout(pieces: WallPiece[], frame: WallFrame, wallWidth = REFERENCE_WALL_WIDTH): WallLayout {
  const index = pieces.length;
  const placements = [
    { x: 0.05, width: 0.52 },
    { x: 0.62, width: 0.3 },
    { x: 0.05, width: 0.24 },
    { x: 0.34, width: 0.4 },
    { x: 0.78, width: 0.18 },
    { x: 0.05, width: 0.6 },
    { x: 0.7, width: 0.26 },
  ];
  const placement = placements[index % placements.length];
  const neighbors = pieces.filter(
    ({ layout }) =>
      placement.x < layout.x + layout.width + WALL_SIDE_GAP && placement.x + placement.width + WALL_SIDE_GAP > layout.x,
  );
  return {
    ...placement,
    y: neighbors.length > 0 ? wallBottom(neighbors, wallWidth) + WALL_LABEL_GAP : index % 2 ? 0.12 : 0.06,
    layer: index,
    frame,
  };
}

/** The clear space under an artwork, down to the next one its label would run into; infinite when none hangs there. */
export function labelRoom(piece: WallPiece, pieces: WallPiece[], wallWidth: number): number {
  const { x, y, width, height } = wallPieceBounds(piece, wallWidth);
  const below = pieces
    .map((other) => wallPieceBounds(other, wallWidth))
    .filter((other) => other.y > y && other.x < x + width && other.x + other.width > x);
  return Math.min(...below.map((other) => other.y)) - (y + height);
}

/** The server refuses a wall where two artworks share a layer, so layers follow the order of the list. */
export function layerByOrder(items: WallDraft["items"]): WallDraft["items"] {
  return items.map((item, layer) => ({ ...item, layout: { ...item.layout, layer } }));
}

export function removeWallPiece(draft: WallDraft, localId: string): WallDraft {
  return { ...draft, items: layerByOrder(draft.items.filter((item) => item.placementId !== localId)) };
}

export function isLightWall(color: string): boolean {
  const rgb = parseInt(color.slice(1), 16);
  return (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114 > 153;
}
