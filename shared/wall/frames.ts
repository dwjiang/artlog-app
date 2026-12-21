export const WALL_FRAMES = [
  { value: "oak", name: "Natural Oak", color: "#B68B52", width: 9 },
  { value: "walnut", name: "Sculpted Walnut", color: "#49301F", width: 13 },
  { value: "ebonized-oak", name: "Ebonized Oak", color: "#24201B", width: 8 },
  { value: "gilt", name: "Antique Gold", color: "#B58A38", width: 14 },
  { value: "carved-leaf", name: "Carved Leaf", color: "#BB8B3D", width: 24 },
  { value: "aged-silver", name: "Aged Silver", color: "#9C9483", width: 12 },
  { value: "satin-silver-linen", name: "Satin Silver & Linen", color: "#C8C2B5", width: 16 },
  { value: "black", name: "Matte Black", color: "#242323", width: 7 },
  { value: "white", name: "White Float", color: "#F0EDE5", width: 10 },
  { value: "mat", name: "Museum Mat", color: "#EEEAE0", width: 22 },
  { value: "fine-scroll", name: "Fine Scroll", color: "#B58835", width: 18 },
] as const;

export type WallFrame = (typeof WALL_FRAMES)[number]["value"];
// Frames reach their full border width on artworks this many points wide and scale down below it.
export const FULL_FRAME_WIDTH = 166;

export function wallFrameInset(frame: WallFrame, width: number) {
  "worklet";
  const finish = WALL_FRAMES.find((item) => item.value === frame)!;
  return Math.min(finish.width, (finish.width * width) / FULL_FRAME_WIDTH);
}

/** The framed size of a picture as large as fits `room`, keeping the picture's proportions inside the border. */
export function fitWallFrame(frame: WallFrame, aspectRatio: number, room: { width: number; height: number }) {
  const borders = wallFrameInset(frame, FULL_FRAME_WIDTH) * 2;
  const fullHeight = (FULL_FRAME_WIDTH - borders) / aspectRatio + borders;
  // Below the full-width threshold, the picture and its borders scale together.
  const widthAtHeight =
    room.height < fullHeight
      ? (FULL_FRAME_WIDTH * room.height) / fullHeight
      : (room.height - borders) * aspectRatio + borders;
  if (widthAtHeight <= room.width) return { width: widthAtHeight, height: room.height };
  const { width } = room;
  const inset = wallFrameInset(frame, width);
  return { width, height: (width - inset * 2) / aspectRatio + inset * 2 };
}
