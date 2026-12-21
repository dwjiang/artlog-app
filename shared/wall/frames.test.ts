import { fitWallFrame, wallFrameInset } from "./frames";

const room = { width: 330, height: 280 };

function pictureAspect(frame: Parameters<typeof wallFrameInset>[0], size: { width: number; height: number }) {
  const inset = wallFrameInset(frame, size.width);
  return (size.width - inset * 2) / (size.height - inset * 2);
}

it("frames a wide picture across the whole room", () => {
  const size = fitWallFrame("walnut", 2, room);
  expect(size.width).toBe(room.width);
  expect(size.height).toBeLessThan(room.height);
  expect(pictureAspect("walnut", size)).toBeCloseTo(2);
});

it("frames a tall picture up to the room's height", () => {
  const size = fitWallFrame("oak", 0.75, room);
  expect(size.height).toBeCloseTo(room.height);
  expect(size.width).toBeLessThan(room.width);
  expect(pictureAspect("oak", size)).toBeCloseTo(0.75);
});

it("keeps a picture's proportions when its narrow frame has a thinner border", () => {
  const size = fitWallFrame("gilt", 0.3, room);
  expect(wallFrameInset("gilt", size.width)).toBeLessThan(wallFrameInset("gilt", room.width));
  expect(size.width).toBeLessThan(room.width);
  expect(size.height).toBeCloseTo(room.height);
  expect(pictureAspect("gilt", size)).toBeCloseTo(0.3);
});

it.each([
  { aspect: 0.3, height: 200 },
  { aspect: 2, height: 60 },
])("fits a scaled border at aspect ratio $aspect into $height points", ({ aspect, height }) => {
  const size = fitWallFrame("carved-leaf", aspect, { width: room.width, height });
  expect(size.width).toBeLessThan(room.width);
  expect(size.height).toBeCloseTo(height);
  expect(pictureAspect("carved-leaf", size)).toBeCloseTo(aspect);
});
