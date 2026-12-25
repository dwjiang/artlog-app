import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PixelRatio, Pressable, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { ThemedText as Text, useTextScale } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { playLightHaptic, playSelectionHaptic } from "@/lib/ui/haptics";
import { dropWallPiece, labelRoom, resizeWallLayout, type WallCorner, type Wallpaper } from "@/lib/wall/wall-layout";
import {
  constrainWallPiece,
  wallPieceBounds,
  wallBottom,
  type WallArrangement,
  type WallLayout,
  type WallPiece,
} from "@/shared/wall/arrangement";

import { WallBackdrop } from "./collection-tabs";
import { WallArtwork } from "./wall-artwork";
import { wallpaperInk } from "./wallpaper";

const corners: WallCorner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];
// A drag resting this long, within this many points, previews where every artwork will hang on release.
const DWELL_MS = 200;
const DWELL_SLOP = 6;
const LIFT = 0.03;
// Reanimated's default spring: duration-based springs reach 90% within a third of their duration, which reads as a
// jump when an artwork crosses the wall.
const SPRING = { reduceMotion: ReduceMotion.System };
const PIXEL = PixelRatio.get();
const LABEL = { top: 14, gap: 2, line: 16, maxScale: 1.3 };
// The next artwork may cover this share of a label's last line, about what hangs below the letters' baseline.
const COVERED_LINE = 0.3;

type Placement = Pick<WallLayout, "x" | "y" | "width">;
type Point = { x: number; y: number };
// Only the detector that began a move or resize may finish it, even on the same artwork.
type WallGesture = { kind: "idle" } | { kind: "moving" | WallCorner; id: string };
type ActiveKind = Exclude<WallGesture["kind"], "idle">;

function samePlacement(a: Placement, b: Placement) {
  "worklet";
  return a.x === b.x && a.y === b.y && a.width === b.width;
}

function owns(gesture: SharedValue<WallGesture>, id: string, kind?: ActiveKind) {
  "worklet";
  const current = gesture.get();
  return current.kind !== "idle" && current.id === id && (!kind || current.kind === kind);
}

function startGesture(gesture: SharedValue<WallGesture>, id: string, kind: ActiveKind) {
  "worklet";
  if (gesture.get().kind !== "idle") return false;
  gesture.set({ kind, id });
  return true;
}

function endGesture(gesture: SharedValue<WallGesture>, id: string, kind?: ActiveKind) {
  "worklet";
  if (!owns(gesture, id, kind)) return false;
  gesture.set({ kind: "idle" });
  return true;
}

function snap(points: number) {
  "worklet";
  return Math.round(points * PIXEL) / PIXEL;
}

/** The label lines that stay readable in the room under an artwork: at least one each for the artist and the title. */
function labelLines(room: number, textScale: number) {
  if (room === Infinity) return undefined;
  return Math.max(2, Math.floor((room - LABEL.top - LABEL.gap) / (LABEL.line * textScale) + COVERED_LINE));
}

/** The same objects while a new read of the wall changes nothing, so only the artworks that changed are drawn again. */
function useUnchangedPieces(pieces: WallPiece[]): WallPiece[] {
  const [kept, setKept] = useState(pieces);
  if (pieces === kept) return kept;
  const known = new Map(kept.map((piece) => [piece.localId, piece]));
  const next = pieces.map((piece) => {
    const previous = known.get(piece.localId);
    return previous && JSON.stringify(previous) === JSON.stringify(piece) ? previous : piece;
  });
  if (next.length === kept.length && next.every((piece, index) => piece === kept[index])) return kept;
  setKept(next);
  return next;
}

export function WallGallery({
  pieces: currentPieces,
  wallpaper,
  width,
  minHeight,
  editing = false,
  locked = false,
  bottomInset = 0,
  backgroundBottomInset = 0,
  joined = false,
  onSelect,
  onArrange,
  selectedId,
  scrollGesture,
  onDeselect,
  header,
  children,
}: {
  pieces: WallPiece[];
  wallpaper: Wallpaper;
  /** The width artworks hang across, inside the horizontal safe area; the wallpaper runs on to the screen edges. */
  width: number;
  editing?: boolean;
  locked?: boolean;
  selectedId?: string;
  scrollGesture?: ReturnType<typeof Gesture.Native>;
  onDeselect?: () => void;
  minHeight?: number;
  bottomInset?: number;
  backgroundBottomInset?: number;
  joined?: boolean;
  onSelect: (piece: WallPiece) => void;
  // Returns whether the wall saved the arrangement; artworks in an unsaved one glide back.
  onArrange?: (arrangement: WallArrangement) => boolean;
  /** Sits on the wallpaper above the artworks, which keep their positions below it. */
  header?: ReactNode;
  children?: ReactNode;
}) {
  const pieces = useUnchangedPieces(currentPieces);
  // Handlers change whenever any artwork of the collection does; read from here, they redraw nothing on the wall.
  const handlers = useRef({ onSelect, onArrange });
  useEffect(() => {
    handlers.current = { onSelect, onArrange };
  }, [onSelect, onArrange]);
  const labelColor = wallpaperInk(wallpaper.color);
  const { left, right } = useSafeAreaInsets();
  const [headerHeight, setHeaderHeight] = useState(0);
  // Placements the wall has not saved yet: a resting drag's preview, then the release until the save lands.
  const arrangement = useSharedValue<WallArrangement>({});
  const gesture = useSharedValue<WallGesture>({ kind: "idle" });
  // The moving artwork's top-left corner in wall-width units, set as each move starts so the preview never reads an
  // earlier move's position.
  const drag = useSharedValue<Point>({ x: 0, y: 0 });
  const rest = useSharedValue({ id: "", x: 0, y: 0, since: 0, shown: true });
  // Every worklet keeps its own copy of what it captures, so gestures read the artworks from here: captured, a full wall
  // would be copied for each of its artworks again.
  const hung = useSharedValue<WallPiece[]>([]);
  useEffect(() => {
    hung.set(pieces);
  }, [hung, pieces]);
  const preview = useFrameCallback(({ timestamp }) => {
    const active = gesture.get();
    if (active.kind !== "moving") return;
    const current = { id: active.id, ...drag.get() };
    const anchor = rest.get();
    if (anchor.id !== current.id || Math.hypot(current.x - anchor.x, current.y - anchor.y) * width > DWELL_SLOP) {
      rest.set({ ...current, since: timestamp, shown: false });
    } else if (!anchor.shown && timestamp - anchor.since >= DWELL_MS) {
      rest.set({ ...anchor, shown: true });
      const next = dropWallPiece(hung.get(), current.id, current, width);
      const before = arrangement.get();
      if (Object.keys(next).some((id) => id !== current.id && !(before[id] && samePlacement(before[id], next[id])))) {
        scheduleOnRN(playSelectionHaptic);
      }
      arrangement.set(next);
    }
  }, false);
  useEffect(() => {
    preview.setActive(editing && !locked);
  }, [preview, editing, locked]);
  useEffect(() => {
    const saved = Object.fromEntries(pieces.map((piece) => [piece.localId, piece.layout]));
    scheduleOnUI(() => {
      const current = arrangement.get();
      const unsaved = Object.fromEntries(
        Object.entries(current).filter(([id, layout]) => saved[id] && !samePlacement(layout, saved[id])),
      );
      if (Object.keys(unsaved).length < Object.keys(current).length) arrangement.set(unsaved);
    });
  }, [pieces, arrangement]);

  const select = useCallback((piece: WallPiece) => handlers.current.onSelect(piece), []);
  const arrange = useCallback(
    (next: WallArrangement) => {
      if (!handlers.current.onArrange?.(next)) arrangement.set({});
    },
    [arrangement],
  );

  const rooms = pieces.map((piece) => labelRoom(piece, pieces, width) * width);
  // Kept out of the parameters: the React Compiler skips a component with a conditional default.
  const canvasMinHeight = (minHeight ?? (pieces.length > 0 ? 580 : 440)) - (header ? headerHeight : 0);
  return (
    <View style={{ width: left + width + right }}>
      <WallBackdrop wallpaper={wallpaper} joined={joined} bottomInset={backgroundBottomInset} />
      {header && <View onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}>{header}</View>}
      <View
        style={{
          marginLeft: left,
          width,
          height: Math.max(canvasMinHeight, wallBottom(pieces, width) * width + 85) + bottomInset,
        }}
      >
        {editing && selectedId && onDeselect && (
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="Deselect artwork"
            onPress={onDeselect}
          />
        )}
        {pieces.map((piece, index) => (
          <Hanging
            key={piece.localId}
            piece={piece}
            room={rooms[index]}
            hung={hung}
            scrollGesture={scrollGesture}
            width={width}
            editing={editing}
            movable={editing && !locked && !!onArrange}
            selected={selectedId === piece.localId}
            labelColor={labelColor}
            arrangement={arrangement}
            gesture={gesture}
            drag={drag}
            onSelect={select}
            onArrange={arrange}
          />
        ))}
        {children}
      </View>
    </View>
  );
}

// Each artwork hangs where these values say, never where React last laid it out, so a save that changes its layout
// cannot flash it out of place mid-animation.
function usePlacement(layout: WallLayout) {
  const x = useSharedValue(layout.x);
  const y = useSharedValue(layout.y);
  const size = useSharedValue(layout.width);
  const goal = useSharedValue<Placement>({ x: layout.x, y: layout.y, width: layout.width });
  const lift = useSharedValue(0);
  function glide(target: Placement, velocity?: { x: number; y: number }) {
    "worklet";
    goal.set({ x: target.x, y: target.y, width: target.width });
    x.set(withSpring(target.x, { ...SPRING, velocity: velocity?.x ?? 0 }));
    y.set(withSpring(target.y, { ...SPRING, velocity: velocity?.y ?? 0 }));
    size.set(withSpring(target.width, SPRING));
  }
  function jump(target: Placement) {
    "worklet";
    goal.set({ x: target.x, y: target.y, width: target.width });
    x.set(target.x);
    y.set(target.y);
    size.set(target.width);
  }
  return { x, y, size, goal, lift, glide, jump };
}

type HangingPlacement = ReturnType<typeof usePlacement>;

const Hanging = memo(function Hanging({
  piece,
  room,
  hung,
  scrollGesture,
  width,
  editing,
  movable,
  labelColor,
  arrangement,
  gesture,
  drag,
  onSelect,
  onArrange,
  selected,
}: {
  piece: WallPiece;
  /** The points between this artwork and the next one its label would run into. */
  room: number;
  hung: SharedValue<WallPiece[]>;
  scrollGesture?: ReturnType<typeof Gesture.Native>;
  width: number;
  editing: boolean;
  movable: boolean;
  labelColor: string;
  selected: boolean;
  arrangement: SharedValue<WallArrangement>;
  gesture: SharedValue<WallGesture>;
  drag: SharedValue<Point>;
  onSelect: (piece: WallPiece) => void;
  onArrange: (arrangement: WallArrangement) => void;
}) {
  const { layout } = piece;
  const placement = usePlacement(layout);
  const { x, y, size, goal, lift, glide } = placement;
  const origin = useSharedValue({ x: layout.x, y: layout.y });
  const artworkWidth = layout.width * width;
  const artworkHeight = wallPieceBounds(piece, width).height * width;
  const textScale = useTextScale(LABEL.maxScale);
  const lines = labelLines(room, textScale);
  const [artistLines, setArtistLines] = useState(1);
  // A detector that unmounts mid-gesture never finalizes, so its artwork releases the wall here.
  useEffect(
    () => () => {
      scheduleOnUI(endGesture, gesture, piece.localId);
    },
    [gesture, piece.localId],
  );
  useAnimatedReaction(
    () => arrangement.get()[piece.localId] ?? layout,
    (target) => {
      if (!owns(gesture, piece.localId) && !samePlacement(target, goal.get())) glide(target);
    },
  );
  function follow(event: { translationX: number; translationY: number }) {
    "worklet";
    const start = origin.get();
    const next = {
      x: start.x + event.translationX / width,
      y: start.y + event.translationY / width,
    };
    x.set(next.x);
    y.set(next.y);
    drag.set(next);
    return next;
  }
  const pan = Gesture.Pan()
    .withTestId(`move-${piece.localId}`)
    .enabled(movable)
    .minDistance(3)
    // The outer padding belongs to the resize handles; blank wall remains available for scrolling.
    .hitSlop(-22)
    .blocksExternalGesture(...(scrollGesture ? [scrollGesture] : []))
    .onBegin(() => {
      origin.set({ x: x.get(), y: y.get() });
    })
    .onStart((event) => {
      if (!startGesture(gesture, piece.localId, "moving")) return;
      follow(event);
      lift.set(withSpring(1, SPRING));
      scheduleOnRN(playLightHaptic);
      scheduleOnRN(onSelect, piece);
    })
    .onUpdate((event) => {
      if (owns(gesture, piece.localId, "moving")) follow(event);
    })
    .onEnd((event, success) => {
      if (!success || !owns(gesture, piece.localId, "moving")) return;
      const next = dropWallPiece(hung.get(), piece.localId, follow(event), width);
      glide(next[piece.localId] ?? layout, { x: event.velocityX / width, y: event.velocityY / width });
      arrangement.set(next);
      scheduleOnRN(playLightHaptic);
      scheduleOnRN(onArrange, next);
    })
    .onFinalize((_event, success) => {
      if (!endGesture(gesture, piece.localId, "moving")) return;
      lift.set(withSpring(0, SPRING));
      if (!success) {
        glide(layout);
        arrangement.set({});
      }
    });
  const place = useAnimatedStyle(() => ({
    transform: [{ translateX: snap(x.get() * width - 22) }, { translateY: snap(y.get() * width - 22) }],
    zIndex: owns(gesture, piece.localId, "moving") ? 101 : editing && selected ? 100 : layout.layer,
    opacity: owns(gesture, piece.localId, "moving") ? 0.92 : 1,
  }));
  // Sizes the artwork from wall-width units; a lifted artwork grows from its center.
  const grow = useAnimatedStyle(() => {
    const current = size.get();
    const scale = 1 + LIFT * lift.get();
    const { height } = wallPieceBounds({ ...piece, layout: { ...layout, width: current } }, width);
    return {
      transform: [
        { translateX: ((1 - scale) * current * width) / 2 },
        { translateY: ((1 - scale) * height * width) / 2 },
        { scale: current * scale },
      ],
    };
  });
  // Hangs the label under the animated artwork, measured from the artwork's top edge.
  const labelPlace = useAnimatedStyle(() => {
    const current = size.get();
    const scale = 1 + LIFT * lift.get();
    const { height } = wallPieceBounds({ ...piece, layout: { ...layout, width: current } }, width);
    // The frame inset is capped, so scaling the saved artwork differs from recomputing its bounds.
    const renderedHeight = (artworkHeight * current * scale) / layout.width;
    return {
      transform: [
        { translateX: snap(((1 - scale) * current * width) / 2) },
        { translateY: snap(((1 - scale) * height * width) / 2 + renderedHeight) },
      ],
    };
  });
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.hanging, { width: artworkWidth + 44 }, place]}>
        <Pressable
          accessibilityRole={editing && selected ? "adjustable" : "button"}
          accessibilityLabel={`${piece.artwork.title}, ${piece.artwork.artist}`}
          accessibilityState={{ selected: editing && selected }}
          accessibilityHint={
            editing
              ? "Drag to move. Drop on another artwork to swap them. Swipe empty wall space to scroll. Drag any corner to resize. Tap empty wall space to deselect."
              : "Opens artwork details."
          }
          accessibilityValue={
            editing && selected
              ? {
                  min: 16,
                  max: 90,
                  now: Math.round(layout.width * 100),
                  text: `${Math.round(layout.width * 100)} percent wall width`,
                }
              : undefined
          }
          accessibilityActions={
            editing && selected
              ? [
                  { name: "increment", label: "Increase artwork size" },
                  { name: "decrement", label: "Decrease artwork size" },
                  { name: "moveLeft", label: "Move left" },
                  { name: "moveRight", label: "Move right" },
                  { name: "moveUp", label: "Move up" },
                  { name: "moveDown", label: "Move down" },
                ]
              : undefined
          }
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (!movable || !selected) return;
            const patches: Record<string, Partial<WallLayout>> = {
              increment: { width: layout.width + 0.04 },
              decrement: { width: layout.width - 0.04 },
              moveLeft: { x: layout.x - 0.025 },
              moveRight: { x: layout.x + 0.025 },
              moveUp: { y: layout.y - 0.025 },
              moveDown: { y: layout.y + 0.025 },
            };
            if (patches[actionName]) {
              onArrange({ [piece.localId]: constrainWallPiece(piece, patches[actionName], hung.get(), width) });
            }
          }}
          onPress={() => onSelect(piece)}
        >
          <Animated.View style={[styles.scaled, grow]}>
            {/* Renders at the saved size in wall-width units, changing in the same commit as that size. */}
            <View style={[styles.scaled, { transform: [{ scale: 1 / layout.width }] }]}>
              <View style={{ outlineColor: Gallery.accent, outlineWidth: editing && selected ? 1.5 : 0 }}>
                <WallArtwork piece={piece} width={artworkWidth} />
              </View>
            </View>
          </Animated.View>
          {/* iOS blurs text under the artwork's scales even though they cancel out, so the label only translates. Layout
              puts it under the saved artwork; this offset cancels that in the same commit as the saved size. */}
          <Animated.View style={[styles.label, labelPlace]}>
            <View style={[styles.lines, { transform: [{ translateY: -snap(artworkHeight) }] }]}>
              <Text
                maxFontSizeMultiplier={LABEL.maxScale}
                numberOfLines={lines && lines - 1}
                // A missing name measures no lines but still takes up one.
                onTextLayout={(event) => setArtistLines(Math.max(1, event.nativeEvent.lines.length))}
                style={[styles.artist, { color: labelColor }]}
              >
                {piece.artwork.artist}
              </Text>
              <Text
                maxFontSizeMultiplier={LABEL.maxScale}
                numberOfLines={lines && Math.max(1, lines - artistLines)}
                style={[styles.title, { color: labelColor }]}
              >
                {piece.artwork.title}
              </Text>
            </View>
          </Animated.View>
        </Pressable>
        {editing
          && selected
          && corners.map((corner) => (
            <ResizeCorner
              key={corner}
              corner={corner}
              piece={piece}
              wallWidth={width}
              artworkWidth={artworkWidth}
              artworkHeight={artworkHeight}
              enabled={movable}
              pan={pan}
              hung={hung}
              scrollGesture={scrollGesture}
              placement={placement}
              arrangement={arrangement}
              gesture={gesture}
              onArrange={onArrange}
            />
          ))}
      </Animated.View>
    </GestureDetector>
  );
});

function ResizeCorner({
  corner,
  piece,
  wallWidth,
  artworkWidth,
  artworkHeight,
  enabled,
  pan,
  hung,
  scrollGesture,
  placement,
  arrangement,
  gesture,
  onArrange,
}: {
  corner: WallCorner;
  piece: WallPiece;
  wallWidth: number;
  artworkWidth: number;
  artworkHeight: number;
  enabled: boolean;
  pan: ReturnType<typeof Gesture.Pan>;
  hung: SharedValue<WallPiece[]>;
  scrollGesture?: ReturnType<typeof Gesture.Native>;
  placement: HangingPlacement;
  arrangement: SharedValue<WallArrangement>;
  gesture: SharedValue<WallGesture>;
  onArrange: (arrangement: WallArrangement) => void;
}) {
  const { layout } = piece;
  const left = corner.endsWith("left");
  const top = corner.startsWith("top");
  useEffect(
    () => () => {
      scheduleOnUI(endGesture, gesture, piece.localId, corner);
    },
    [corner, gesture, piece.localId],
  );
  function resized(event: { translationX: number; translationY: number }) {
    "worklet";
    const next = resizeWallLayout(
      layout,
      corner,
      { x: event.translationX / wallWidth, y: event.translationY / wallWidth },
      artworkWidth / artworkHeight,
    );
    const current = { ...layout, x: placement.x.get(), y: placement.y.get(), width: placement.size.get() };
    const constrained = constrainWallPiece({ ...piece, layout: current }, next, hung.get(), wallWidth);
    placement.jump(constrained);
    return constrained;
  }
  const resize = Gesture.Pan()
    .withTestId(`resize-${piece.localId}-${corner}`)
    .enabled(enabled)
    .minDistance(0)
    .blocksExternalGesture(pan, ...(scrollGesture ? [scrollGesture] : []))
    .onStart(() => {
      startGesture(gesture, piece.localId, corner);
    })
    .onUpdate((event) => {
      if (owns(gesture, piece.localId, corner)) resized(event);
    })
    .onEnd((event, success) => {
      if (!success || !owns(gesture, piece.localId, corner)) return;
      const next = { [piece.localId]: resized(event) };
      arrangement.set(next);
      scheduleOnRN(onArrange, next);
    })
    .onFinalize((_event, success) => {
      if (endGesture(gesture, piece.localId, corner) && !success) placement.glide(layout);
    });
  const position = useAnimatedStyle(() => {
    const current = placement.size.get();
    const { height } = wallPieceBounds({ ...piece, layout: { ...layout, width: current } }, wallWidth);
    return {
      opacity: owns(gesture, piece.localId, "moving") ? 0 : 1,
      transform: [{ translateX: left ? 0 : current * wallWidth }, { translateY: top ? 0 : height * wallWidth }],
    };
  });
  return (
    <GestureDetector gesture={resize}>
      <Animated.View accessible={false} testID={`resize-${corner}`} style={[styles.cornerTarget, position]}>
        <View style={styles.cornerDot} />
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  hanging: { position: "absolute", left: 0, top: 0, padding: 22 },
  scaled: { transformOrigin: "top left", pointerEvents: "none" },
  label: { marginTop: LABEL.top, pointerEvents: "none" },
  lines: { gap: LABEL.gap },
  artist: { fontSize: 12, lineHeight: LABEL.line, fontWeight: "600" },
  title: { fontSize: 12, lineHeight: LABEL.line },
  cornerTarget: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  cornerDot: {
    width: 9,
    height: 9,
    backgroundColor: Gallery.paper,
    borderWidth: 1.5,
    borderColor: Gallery.accent,
    borderRadius: 2,
  },
});
