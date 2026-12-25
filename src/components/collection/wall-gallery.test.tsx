import { act, fireEvent, render as renderView, screen } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";
import { Dimensions, PixelRatio, StyleSheet } from "react-native";
import { GestureHandlerRootView, State, type LegacyPanGesture } from "react-native-gesture-handler";
import {
  createGestureController,
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { playLightHaptic } from "@/lib/ui/haptics";
import { wallPieceBounds, type WallArrangement, type WallPiece } from "@/shared/wall/arrangement";
import { WALL_LABEL_GAP } from "@/shared/wall/spacing";

import * as wallArtwork from "./wall-artwork";
import { WallGallery } from "./wall-gallery";

// Gesture Handler requires a root view above every detector; the collection and profile screens provide it.
const render = (ui: ReactElement) => renderView(ui, { wrapper: GestureHandlerRootView });

jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  cubicBezier: (...points: number[]) => points,
  createAnimatedComponent: (component: unknown) => component,
  default: {
    View: jest.requireActual("react-native").View,
    createAnimatedComponent: (component: unknown) => component,
  },
  ReduceMotion: { System: "system" },
  useAnimatedReaction: (prepare: () => unknown, react: (value: unknown) => void) => {
    jest.requireActual("react").useEffect(() => react(prepare()));
  },
  useAnimatedStyle: (style: () => unknown) => style(),
  useEvent: () => jest.fn(),
  useFrameCallback: () => ({ setActive: () => {} }),
  // Stable across renders, as Reanimated's shared values are.
  useSharedValue: (initial: unknown) => {
    const shared = jest.requireActual("react").useRef(undefined);
    if (!shared.current) {
      let value = initial;
      shared.current = {
        get: () => value,
        set: (next: unknown) => {
          value = next;
        },
      };
    }
    return shared.current;
  },
  withSpring: (value: unknown) => value,
}));
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
jest.mock("@/lib/ui/haptics");
jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///${path}`,
}));

beforeEach(() => {
  jest.clearAllMocks();
});

const piece: WallPiece = {
  localId: "art",
  cropPath: "painting.jpg",
  layout: { x: 0.1, y: 0.1, width: 0.4, layer: 0, frame: "gilt" },
  artwork: {
    title: "Water Lilies",
    artist: "Claude Monet",
    media: { kind: "placeholder", width: 1, height: 1 },
  },
};

it("opens artwork without a numbered wall label", async () => {
  const onSelect = jest.fn();
  await render(<WallGallery pieces={[piece]} wallpaper={{ color: "#FCFCF9" }} width={390} onSelect={onSelect} />);
  expect(screen.queryByText("1")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Water Lilies, Claude Monet" }));
  expect(onSelect).toHaveBeenCalledWith(piece);
});

function labelTransforms() {
  const button = screen.getByLabelText("Water Lilies, Claude Monet");
  const transforms: Record<string, unknown>[] = [];
  for (let node = screen.getByText("Claude Monet").parent; node && node !== button; node = node.parent) {
    const { transform } = StyleSheet.flatten(node.props.style) ?? {};
    if (Array.isArray(transform)) transforms.push(...transform);
  }
  return transforms;
}

it("hangs the label under the artwork without scaling its text", async () => {
  await render(<WallGallery pieces={[piece]} wallpaper={{ color: "#FCFCF9" }} width={390} onSelect={jest.fn()} />);
  const transforms = labelTransforms();
  expect(transforms.some((operation) => "scale" in operation)).toBe(false);
  expect(transforms.reduce((sum, operation) => sum + Number(operation.translateY ?? 0), 0)).toBeCloseTo(0);
});

it.each([
  { text: "standard text", fontScale: 1, artistLines: 1, titleLines: 2 },
  { text: "the largest label text", fontScale: 3, artistLines: 1, titleLines: 1 },
  { text: "an artist's name that wraps", fontScale: 1, artistLines: 2, titleLines: 1 },
  { text: "no artist's name", fontScale: 1, artistLines: 0, titleLines: 2 },
])(
  "ends a long title above the artwork hung right below it with $text",
  async ({ fontScale, artistLines, titleLines }) => {
    const window = Dimensions.get("window");
    Dimensions.set({ window: { ...window, fontScale } });
    const title = "The Boulevard Montmartre on a Winter Morning";
    const above = { ...piece, artwork: { ...piece.artwork, title } };
    const { y, height } = wallPieceBounds(above, 390);
    const below = { ...piece, localId: "below", layout: { ...piece.layout, y: y + height + WALL_LABEL_GAP, layer: 1 } };
    try {
      await render(
        <WallGallery pieces={[above, below]} wallpaper={{ color: "#FCFCF9" }} width={390} onSelect={jest.fn()} />,
      );
      const [artist] = screen.getAllByText("Claude Monet");
      await fireEvent(artist, "textLayout", { nativeEvent: { lines: Array.from({ length: artistLines }) } });
      expect(screen.getByText(title)).toHaveProp("numberOfLines", titleLines);
      expect(screen.getByText("Water Lilies")).not.toHaveProp("numberOfLines");
    } finally {
      await act(() => Dimensions.set({ window }));
    }
  },
);

type HostElement = ReturnType<typeof screen.getByRole>;

// How far right of the gallery's left edge a view sits: the offsets and padding of every view around it.
function leftEdge(view: HostElement) {
  let x = 0;
  for (let node: HostElement | null = view; node; node = node.parent) {
    const { left = 0, marginLeft = 0, padding = 0, transform } = StyleSheet.flatten(node.props.style) ?? {};
    const shift = Array.isArray(transform) ? transform.reduce((sum, step) => sum + Number(step.translateX ?? 0), 0) : 0;
    x += Number(left) + Number(marginLeft) + shift + (node === view ? 0 : Number(padding));
  }
  return x;
}

it.each([
  { bars: "the iPhone Duo's rail", left: 0, right: 84 },
  { bars: "the camera housings in landscape", left: 62, right: 62 },
])("hangs artworks clear of $bars while the wallpaper runs under them", async ({ left, right }) => {
  const rightmost = { ...piece, layout: { ...piece.layout, x: 0.5, width: 0.475 } };
  await render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left, right }}>
      <WallGallery pieces={[rightmost]} wallpaper={{ color: "#FCFCF9" }} width={390} onSelect={jest.fn()} />
    </SafeAreaInsetsContext.Provider>,
  );
  const artwork = leftEdge(screen.getByRole("button", { name: "Water Lilies, Claude Monet" }));
  expect(artwork).toBe(left + 195);
  expect(artwork + 0.475 * 390).toBeLessThanOrEqual(left + 390);
  const wallpaper = screen.root!.queryAll(
    (node) => StyleSheet.flatten(node.props.style)?.backgroundColor === "#FCFCF9",
  );
  expect(StyleSheet.flatten(wallpaper[0].parent!.props.style)).toMatchObject({ width: left + 390 + right });
});

it.each([
  { shape: "portrait", aspect: 0.4, start: 0.8, end: 0.4 },
  { shape: "landscape", aspect: 2.5, start: 0.4, end: 0.8 },
])("keeps the label below a resized $shape before and after saving", async ({ aspect, start, end }) => {
  const artwork: WallPiece = {
    ...piece,
    cropAspectRatio: aspect,
    layout: { ...piece.layout, frame: "carved-leaf", width: start },
  };
  const onArrange = jest.fn(() => true);
  const props = {
    wallpaper: { color: "#FCFCF9" },
    width: 390,
    editing: true,
    selectedId: "art",
    onSelect: jest.fn(),
    onArrange,
  };
  const savedHeight = wallPieceBounds(artwork, props.width).height * props.width;
  await render(<WallGallery {...props} pieces={[artwork]} />);
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(getByGestureTestId("resize-art-bottom-right"), [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: (end - start) * props.width, translationY: (end / start - 1) * savedHeight },
      { state: State.END, translationX: (end - start) * props.width, translationY: (end / start - 1) * savedHeight },
    ]),
  );
  expect(onArrange).toHaveBeenCalledWith({ art: { ...artwork.layout, width: expect.closeTo(end) } });
  // Another ink re-evaluates animated styles while the saved layout still has its original dimensions.
  await screen.rerender(<WallGallery {...props} wallpaper={{ color: "#101010" }} pieces={[artwork]} />);
  const transforms = labelTransforms();
  const labelTop = savedHeight + 14 + transforms.reduce((sum, operation) => sum + Number(operation.translateY ?? 0), 0);
  const artworkBottom = savedHeight * (end / start);
  expect(Math.abs(labelTop - artworkBottom - 14)).toBeLessThanOrEqual(1 / PixelRatio.get());
  expect(transforms.some((operation) => "scale" in operation)).toBe(false);

  await screen.rerender(
    <WallGallery {...props} pieces={[{ ...artwork, layout: { ...artwork.layout, width: end } }]} />,
  );
  expect(labelTransforms().reduce((sum, operation) => sum + Number(operation.translateY ?? 0), 0)).toBeCloseTo(0);
});

it("keeps accessible resizing on the selected wall artwork", async () => {
  const onArrange = jest.fn();
  await render(
    <WallGallery
      pieces={[piece]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      selectedId="art"
      onSelect={jest.fn()}
      onArrange={onArrange}
    />,
  );
  await fireEvent(screen.getByRole("adjustable", { name: "Water Lilies, Claude Monet" }), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(onArrange).toHaveBeenCalledWith({ art: { ...piece.layout, width: 0.44 } });
});

it.each(["top-left", "top-right", "bottom-left", "bottom-right"] as const)(
  "commits a resize from %s only when the drag ends",
  async (corner) => {
    const onArrange = jest.fn();
    await render(
      <WallGallery
        pieces={[piece]}
        wallpaper={{ color: "#FCFCF9" }}
        width={390}
        editing
        selectedId="art"
        onSelect={jest.fn()}
        onArrange={onArrange}
      />,
    );
    const x = corner.endsWith("left") ? -20 : 20;
    const y = corner.startsWith("top") ? -20 : 20;
    await act(() =>
      fireGestureHandler<LegacyPanGesture>(getByGestureTestId(`resize-art-${corner}`), [
        { state: State.BEGAN, translationX: 0, translationY: 0 },
        { state: State.ACTIVE, translationX: x / 2, translationY: y / 2 },
        { state: State.ACTIVE, translationX: x, translationY: y },
        { state: State.END, translationX: x, translationY: y },
      ]),
    );
    expect(onArrange).toHaveBeenCalledTimes(1);
    const next = onArrange.mock.calls[0][0].art;
    expect(next.width).toBeCloseTo(0.4 + 20 / 390);
    expect(next.x).toBeCloseTo(0.1 - (corner.endsWith("left") ? 20 / 390 : 0));
    expect(next.y).toBeCloseTo(0.1 - (corner.startsWith("top") ? 20 / 390 : 0));
  },
);

it("does not save a cancelled resize, and a later drag starts at the original size", async () => {
  const onArrange = jest.fn();
  await render(
    <WallGallery
      pieces={[piece]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      selectedId="art"
      onSelect={jest.fn()}
      onArrange={onArrange}
    />,
  );
  const resize = getByGestureTestId("resize-art-bottom-right");
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(resize, [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: 60, translationY: 60 },
      { state: State.CANCELLED },
    ]),
  );
  expect(onArrange).not.toHaveBeenCalled();
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(resize, [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: 10, translationY: 10 },
      { state: State.END, translationX: 10, translationY: 10 },
    ]),
  );
  expect(onArrange.mock.calls[0][0].art.width).toBeCloseTo(0.4 + 10 / 390);
});

it("deselects from empty wall space and keeps movement accessible without visible corner buttons", async () => {
  const onDeselect = jest.fn();
  const onArrange = jest.fn();
  await render(
    <WallGallery
      pieces={[piece]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      selectedId="art"
      onSelect={jest.fn()}
      onDeselect={onDeselect}
      onArrange={onArrange}
    />,
  );
  await fireEvent(screen.getByRole("adjustable", { name: "Water Lilies, Claude Monet" }), "accessibilityAction", {
    nativeEvent: { actionName: "moveRight" },
  });
  expect(onArrange).toHaveBeenCalledWith({ art: { ...piece.layout, x: 0.125 } });
  expect(screen.queryByRole("button", { name: /Remove|Take off|Artwork size/ })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Deselect artwork" }));
  expect(onDeselect).toHaveBeenCalledTimes(1);
});

it("selects and moves an artwork in one drag, committing the final finger position", async () => {
  const onArrange = jest.fn();
  const onSelect = jest.fn();
  await render(
    <WallGallery
      pieces={[piece]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      onSelect={onSelect}
      onArrange={onArrange}
    />,
  );
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(getByGestureTestId("move-art"), [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: 10, translationY: 15 },
      { state: State.ACTIVE, translationX: 20, translationY: 30 },
      { state: State.END, translationX: 39, translationY: 78 },
    ]),
  );
  expect(onSelect).toHaveBeenCalledWith(piece);
  // One tap as the artwork lifts and one as it lands.
  expect(playLightHaptic).toHaveBeenCalledTimes(2);
  expect(onArrange).toHaveBeenCalledTimes(1);
  expect(onArrange.mock.calls[0][0].art).toMatchObject({ x: 0.2, width: 0.4 });
  expect(onArrange.mock.calls[0][0].art.y).toBeCloseTo(0.3);
});

it("discards a cancelled move and permits a subsequent drag", async () => {
  const onArrange = jest.fn();
  await render(
    <WallGallery
      pieces={[piece]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      onSelect={jest.fn()}
      onArrange={onArrange}
    />,
  );
  const pan = getByGestureTestId("move-art");
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(pan, [
      { state: State.BEGAN },
      { state: State.ACTIVE },
      { state: State.ACTIVE, translationX: 80, translationY: 80 },
      { state: State.CANCELLED },
    ]),
  );
  expect(onArrange).not.toHaveBeenCalled();
  expect(playLightHaptic).toHaveBeenCalledTimes(1);
  await act(() =>
    fireGestureHandler<LegacyPanGesture>(pan, [
      { state: State.BEGAN },
      { state: State.ACTIVE },
      { state: State.END, translationX: 39, translationY: 0 },
    ]),
  );
  expect(onArrange).toHaveBeenCalledWith({ art: { ...piece.layout, x: 0.2 } });
});

describe("one artwork moves or resizes at a time", () => {
  const other = { ...piece, localId: "other", layout: { ...piece.layout, y: 1.2 } };
  const props = { wallpaper: { color: "#FCFCF9" }, width: 390, editing: true };
  const dragOther = () =>
    act(() =>
      fireGestureHandler<LegacyPanGesture>(getByGestureTestId("move-other"), [
        { state: State.BEGAN },
        { state: State.ACTIVE, translationX: 40, translationY: 40 },
        { state: State.END, translationX: 40, translationY: 40 },
      ]),
    );

  it("ignores a second finger dragging another artwork", async () => {
    const onArrange = jest.fn(() => true);
    const onSelect = jest.fn();
    await render(<WallGallery {...props} pieces={[piece, other]} onSelect={onSelect} onArrange={onArrange} />);
    const first = createGestureController("move-art");
    await act(() => {
      first.begin();
      first.activate({ translationX: 10, translationY: 0 });
      first.update({ translationX: 20, translationY: 0 });
    });
    await dragOther();
    await act(() => first.end({ translationX: 39, translationY: 0 }));
    expect(onSelect.mock.calls).toEqual([[piece]]);
    expect(onArrange.mock.calls).toEqual([[{ art: { ...piece.layout, x: 0.2 } }]]);
  });

  it("keeps the first corner's resize when a second corner fails", async () => {
    const onArrange = jest.fn(() => true);
    await render(
      <WallGallery {...props} selectedId="art" pieces={[piece]} onSelect={jest.fn()} onArrange={onArrange} />,
    );
    const first = createGestureController("resize-art-bottom-right");
    const second = createGestureController("resize-art-top-left");
    await act(() => {
      first.begin();
      first.activate();
      first.update({ translationX: 12, translationY: 12 });
      second.begin();
      second.fail();
      first.end({ translationX: 39, translationY: 39 });
    });
    expect(onArrange).toHaveBeenCalledTimes(1);
    expect(onArrange).toHaveBeenCalledWith({ art: { ...piece.layout, width: 0.5 } });
  });

  it("keeps a resizing artwork under the finger when its saved layout changes", async () => {
    const wall = { ...props, selectedId: "art", onSelect: jest.fn(), onArrange: jest.fn(() => true) };
    const view = await render(<WallGallery {...wall} pieces={[piece]} />);
    const resize = createGestureController("resize-art-bottom-right");
    await act(() => {
      resize.begin();
      resize.activate();
      resize.update({ translationX: 39, translationY: 39 });
    });
    const moved = [{ ...piece, layout: { ...piece.layout, x: 0.3 } }];
    await view.rerender(<WallGallery {...wall} pieces={moved} />);
    // Another ink re-evaluates animated styles after the reaction to the new layout.
    await view.rerender(<WallGallery {...wall} wallpaper={{ color: "#101010" }} pieces={moved} />);
    expect(leftEdge(screen.getByRole("adjustable", { name: "Water Lilies, Claude Monet" }))).toBeCloseTo(0.1 * 390);
  });

  it.each([
    { gesture: "move-other", change: "leaves the wall", next: { pieces: [piece] } },
    { gesture: "resize-other-top-left", change: "is deselected", next: { selectedId: undefined } },
  ])("frees the wall for the next drag when the artwork mid-gesture $change", async ({ gesture, next }) => {
    const onArrange = jest.fn(() => true);
    const wall = { ...props, pieces: [piece, other], selectedId: "other", onSelect: jest.fn(), onArrange };
    const view = await render(<WallGallery {...wall} />);
    const stranded = createGestureController(gesture);
    await act(() => {
      stranded.begin();
      stranded.activate();
    });
    await view.rerender(<WallGallery {...wall} {...next} />);
    await act(() =>
      fireGestureHandler<LegacyPanGesture>(getByGestureTestId("move-art"), [
        { state: State.BEGAN },
        { state: State.ACTIVE },
        { state: State.END, translationX: 39, translationY: 0 },
      ]),
    );
    expect(onArrange).toHaveBeenCalledWith({ art: { ...piece.layout, x: 0.2 } });
  });
});

describe("releasing a dragged artwork near a neighbor", () => {
  const neighbor = { ...piece, localId: "neighbor", layout: { ...piece.layout, x: 0.65, width: 0.2 } };
  async function release(gestureId: string, translationX: number, movedTo = neighbor.layout) {
    const onArrange = jest.fn(() => true);
    const wall = (layout: typeof neighbor.layout) => (
      <WallGallery
        pieces={[piece, { ...neighbor, layout }]}
        wallpaper={{ color: "#FCFCF9" }}
        width={390}
        editing
        selectedId="art"
        onSelect={jest.fn()}
        onArrange={onArrange}
      />
    );
    await render(wall(neighbor.layout));
    await screen.rerender(wall(movedTo));
    await act(() =>
      fireGestureHandler<LegacyPanGesture>(getByGestureTestId(gestureId), [
        { state: State.BEGAN },
        { state: State.ACTIVE },
        { state: State.ACTIVE, translationX: translationX / 2, translationY: 0 },
        { state: State.END, translationX, translationY: 0 },
      ]),
    );
    expect(onArrange).toHaveBeenCalledTimes(1);
    return (onArrange.mock.calls[0] as unknown as [WallArrangement])[0];
  }

  it("stops a resize short of the neighbor", async () => {
    const { art } = await release("resize-art-bottom-right", 190);
    expect(art.x + art.width).toBeLessThanOrEqual(neighbor.layout.x - 0.025);
  });

  it("stays where it lands and moves a partly covered neighbor aside", async () => {
    const arrangement = await release("move-art", 120);
    expect(arrangement.art).toEqual({ ...piece.layout, x: expect.closeTo(0.1 + 120 / 390) });
    expect(arrangement.neighbor.x + neighbor.layout.width).toBeLessThanOrEqual(arrangement.art.x - 0.025 + 1e-9);
  });

  it("reckons with where the neighbor hangs now", async () => {
    const { art } = await release("resize-art-bottom-right", 190, { ...neighbor.layout, y: 3 });
    expect(art.x + art.width).toBeGreaterThan(neighbor.layout.x);
  });
});

it("draws only the artworks that a new read of the wall changed, and taps the newest handler", async () => {
  const draws = jest.spyOn(wallArtwork, "WallArtwork");
  const [taps, newestTaps] = [jest.fn(), jest.fn()];
  const wall = (onSelect: (piece: WallPiece) => void, second: Partial<WallPiece> = {}) => (
    <WallGallery
      // A read brings equal artworks in new objects.
      pieces={[
        { ...piece, artwork: { ...piece.artwork } },
        { ...piece, localId: "second", ...second },
      ]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      onSelect={onSelect}
    />
  );
  await render(wall(taps));
  expect(draws).toHaveBeenCalledTimes(2);
  await screen.rerender(wall(newestTaps));
  expect(draws).toHaveBeenCalledTimes(2);
  await screen.rerender(wall(newestTaps, { cropPath: "sharper.jpg" }));
  expect(draws).toHaveBeenCalledTimes(3);
  await fireEvent.press(screen.getAllByRole("button", { name: "Water Lilies, Claude Monet" })[1]);
  expect(taps).not.toHaveBeenCalled();
  expect(newestTaps).toHaveBeenCalledWith(expect.objectContaining({ localId: "second", cropPath: "sharper.jpg" }));
  draws.mockRestore();
});

it("prevents accessible movement and resizing from entering a neighboring artwork", async () => {
  const neighbor = { ...piece, localId: "neighbor", layout: { ...piece.layout, x: 0.53, width: 0.2 } };
  const onArrange = jest.fn();
  await render(
    <WallGallery
      pieces={[piece, neighbor]}
      wallpaper={{ color: "#FCFCF9" }}
      width={390}
      editing
      selectedId="art"
      onSelect={jest.fn()}
      onArrange={onArrange}
    />,
  );
  for (const actionName of ["moveRight", "increment"]) {
    await fireEvent(screen.getByRole("adjustable"), "accessibilityAction", { nativeEvent: { actionName } });
  }
  for (const [{ art }] of onArrange.mock.calls) {
    expect(art.x + art.width).toBeLessThanOrEqual(neighbor.layout.x - 0.025);
  }
});

it.each(["moveDown", "decrement"])("recovers from a taller photo through repeated %s actions", async (actionName) => {
  const taller = { ...piece, cropAspectRatio: 0.4, layout: { ...piece.layout, frame: "black" as const } };
  const below = { ...piece, localId: "below", layout: { ...piece.layout, y: 1.1 } };
  const onArrange = jest.fn();
  function EditableWall() {
    const [pieces, setPieces] = useState([taller, below]);
    return (
      <WallGallery
        pieces={pieces}
        wallpaper={{ color: "#FCFCF9" }}
        width={390}
        editing
        selectedId={actionName === "moveDown" ? "below" : "art"}
        onSelect={jest.fn()}
        onArrange={(arrangement) => {
          onArrange(arrangement);
          setPieces((current) =>
            current.map((item) => ({ ...item, layout: arrangement[item.localId] ?? item.layout })),
          );
          return true;
        }}
      />
    );
  }
  await render(<EditableWall />);
  const [property, start, delta, steps] =
    actionName === "moveDown" ? (["y", 1.1, 0.025, 8] as const) : (["width", 0.4, -0.04, 4] as const);
  for (let step = 0; step < steps; step++) {
    await fireEvent(screen.getByRole("adjustable"), "accessibilityAction", { nativeEvent: { actionName } });
    const [arrangement] = onArrange.mock.calls[step];
    expect(arrangement[actionName === "moveDown" ? "below" : "art"][property]).toBeCloseTo(start + (step + 1) * delta);
  }
});
